//! 功耗：powermetrics 子进程（sudo，DESIGN §4 兜底采样器）。
//! macOS 27 上 IOReport 无值 API、PMGR user client 需 root → powermetrics 是唯一无 sudo 之外路径。
//! 持久进程 `sudo -n powermetrics --samplers cpu_power,gpu_power -i 1000 -n 999999`，
//! 逐行解析 "CPU power: X mW" / "GPU power:" / "ANE power:"。
//! sudo -n 失败（无缓存凭据）→ available=false，60s 后重试（用户可先 `sudo -v`）。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[derive(Clone, Debug, Default)]
pub struct PowerState {
    pub cpu_w: Option<f64>,
    pub gpu_w: Option<f64>,
    pub ane_w: Option<f64>,
    /// P 簇 HW active frequency（MHz，P0/P1 取大）
    pub freq_p_mhz: Option<f64>,
    /// E 簇 HW active frequency（MHz）
    pub freq_e_mhz: Option<f64>,
    /// GPU HW active residency %（= GPU 利用率，macOS 27 唯一路径）
    pub gpu_util: Option<f64>,
    /// CPU Speed Limit 出现 → 正在降频
    pub throttled: bool,
    pub updated_ms: i64,
    pub available: bool,
    pub detail: String,
}

pub struct PowerManager {
    pub state: Arc<Mutex<PowerState>>,
    /// 外部 poke（如刚装好 sudoers）→ 立刻重试而非等 60s
    pub wake: Arc<tokio::sync::Notify>,
}

impl PowerManager {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(PowerState { available: false, detail: "not started".into(), ..Default::default() })),
            wake: Arc::new(tokio::sync::Notify::new()),
        }
    }

    /// 启动后台功耗采集任务。
    pub fn spawn(self) -> Arc<Mutex<PowerState>> {
        let state_out = self.state.clone();
        let state = self.state;
        let wake = self.wake.clone();
        tokio::spawn(async move {
            loop {
                let st = {
                    let mut s = state.lock().unwrap();
                    s.available = false;
                    s.detail = "starting powermetrics…".into();
                    s.clone()
                };
                let _ = st;
                match run_powermetrics(&state).await {
                    Ok(()) => {
                        // 进程正常结束（被杀等）→ 60s 后重启
                        let mut s = state.lock().unwrap();
                        s.available = false;
                        s.detail = "powermetrics exited; retrying in 60s".into();
                    }
                    Err(e) => {
                        let mut s = state.lock().unwrap();
                        s.available = false;
                        s.detail = format!("powermetrics unavailable: {} — run `sudo -v` to cache credentials, or enable passwordless sudo", e);
                    }
                }
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                    _ = wake.notified() => {}
                }
            }
        });
        state_out
    }
}

/// 装 /etc/sudoers.d/vitals-powermetrics（免密 /usr/bin/powermetrics）。
/// osascript "with administrator privileges" → macOS 原生密码授权弹窗。同步阻塞，调用方放 spawn_blocking。
pub fn install_sudoers() -> anyhow::Result<String> {
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("LOGNAME"))
        .unwrap_or_else(|_| "root".into());
    let script = format!(
        "do shell script \"echo '{} ALL=(root) NOPASSWD: /usr/bin/powermetrics' > /etc/sudoers.d/vitals-powermetrics && chmod 440 /etc/sudoers.d/vitals-powermetrics\" with administrator privileges with prompt \"Vitals 需要以 root 运行 powermetrics 来读取 CPU/GPU/ANE 功耗。\"",
        user
    );
    let out = std::process::Command::new("/usr/bin/osascript").arg("-e").arg(&script).output()?;
    if !out.status.success() {
        anyhow::bail!("授权未完成: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(format!("{} 已获免密 powermetrics（/etc/sudoers.d/vitals-powermetrics）", user))
}

/// 撤掉 sudoers 条目（同样走管理员弹窗）。
pub fn revoke_sudoers() -> anyhow::Result<String> {
    let script = "do shell script \"rm -f /etc/sudoers.d/vitals-powermetrics\" with administrator privileges with prompt \"Vitals: 移除免密 powermetrics sudo。\"";
    let out = std::process::Command::new("/usr/bin/osascript").arg("-e").arg(script).output()?;
    if !out.status.success() {
        anyhow::bail!("撤销未完成: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok("已移除免密 powermetrics sudo".into())
}

async fn run_powermetrics(state: &Arc<Mutex<PowerState>>) -> anyhow::Result<()> {
    let mut child = Command::new("/usr/bin/sudo")
        .args(["-n", "/usr/bin/powermetrics", "--samplers", "cpu_power,gpu_power", "-i", "1000", "-n", "999999"])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;

    // sudo -n 失败时进程立刻退出，stderr 有提示
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let mut reader = BufReader::new(stdout).lines();
    let mut err_reader = BufReader::new(stderr).lines();

    // 先探一下进程是否活着（sudo 密码错误会快速失败）
    tokio::time::sleep(Duration::from_millis(300)).await;
    match child.try_wait()? {
        Some(status) if !status.success() => {
            let mut err_msg = String::new();
            while let Ok(Some(line)) = err_reader.next_line().await {
                err_msg.push_str(&line);
                err_msg.push(' ');
            }
            anyhow::bail!("exit {}: {}", status, err_msg.trim());
        }
        _ => {}
    }

    {
        let mut s = state.lock().unwrap();
        s.available = true;
        s.detail = "powermetrics running (sudo)".into();
    }

    // 持续读 stdout 解析
    loop {
        match reader.next_line().await {
            Ok(Some(line)) => {
                let mut s = state.lock().unwrap();
                if parse_line(&mut s, &line) {
                    s.updated_ms = chrono::Utc::now().timestamp_millis();
                    s.available = true;
                }
            }
            Ok(None) => return Ok(()), // EOF：进程结束
            Err(e) => return Err(e.into()),
        }
    }
}

/// 冒号后取第一个数（"X: 1234 MHz" / "X:   5.90%" / "X: 3233 mW"）
fn num_after_colon(s: &str) -> Option<f64> {
    let idx = s.find(':')?;
    let rest = &s[idx + 1..];
    let num_str: String = rest
        .chars()
        .skip_while(|c| !c.is_ascii_digit() && *c != '-' && *c != '.')
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    num_str.parse::<f64>().ok()
}

/// 解析一行 powermetrics 输出，就地更新 state。返回是否有有效字段被写入。
/// 实测 macOS 27 输出 "CPU Power: 3233 mW"（大写 P）——全部大小写不敏感。
fn parse_line(s: &mut PowerState, line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    // 新采样块开始 → 重置节流标志（"CPU Speed Limit" 只在降频时出现）
    if lower.contains("sampled system activity") {
        s.throttled = false;
        return false;
    }
    if lower.contains("cpu power:") {
        if let Some(v) = num_after_colon(line) {
            s.cpu_w = Some(v / 1000.0);
            return true;
        }
        return false;
    }
    if lower.contains("gpu power:") {
        if let Some(v) = num_after_colon(line) {
            s.gpu_w = Some(v / 1000.0);
            return true;
        }
        return false;
    }
    if lower.contains("ane power:") {
        if let Some(v) = num_after_colon(line) {
            s.ane_w = Some(v / 1000.0);
            return true;
        }
        return false;
    }
    if lower.contains("combined power") {
        return false; // 不用聚合值，自己加
    }
    if lower.contains("e-cluster hw active frequency:") {
        if let Some(v) = num_after_colon(line) {
            s.freq_e_mhz = Some(v);
            return true;
        }
        return false;
    }
    if lower.contains("p0-cluster hw active frequency:") || lower.contains("p1-cluster hw active frequency:") {
        if let Some(v) = num_after_colon(line) {
            s.freq_p_mhz = Some(s.freq_p_mhz.map_or(v, |old| old.max(v)));
            return true;
        }
        return false;
    }
    if lower.contains("gpu hw active residency:") {
        if let Some(v) = num_after_colon(line) {
            s.gpu_util = Some(v);
            return true;
        }
        return false;
    }
    if lower.contains("speed limit") {
        s.throttled = true;
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_power_freq_residency_throttle() {
        let mut s = PowerState::default();
        assert!(parse_line(&mut s, "*** Sampled system activity (Mon Dec 28 2026) (1011ms elapsed) ***"));
        assert!(parse_line(&mut s, "E-Cluster HW active frequency: 1806 MHz"));
        assert_eq!(s.freq_e_mhz, Some(1806.0));
        assert!(parse_line(&mut s, "P0-Cluster HW active frequency: 3453 MHz"));
        assert!(parse_line(&mut s, "P1-Cluster HW active frequency: 3270 MHz"));
        assert_eq!(s.freq_p_mhz, Some(3453.0));
        assert!(parse_line(&mut s, "CPU Power: 999 mW"));
        assert_eq!(s.cpu_w, Some(0.999));
        assert!(parse_line(&mut s, "GPU Power: 71 mW"));
        assert_eq!(s.gpu_w, Some(0.071));
        assert!(parse_line(&mut s, "ANE Power: 0 mW"));
        assert_eq!(s.ane_w, Some(0.0));
        assert!(parse_line(&mut s, "GPU HW active residency:   5.90% (338 MHz: 5.7% ...)"));
        assert_eq!(s.gpu_util, Some(5.9));
        assert!(!s.throttled);
        assert!(parse_line(&mut s, "CPU Speed Limit: 50% (actual: 45%)"));
        assert!(s.throttled);
        // 新采样块重置
        parse_line(&mut s, "*** Sampled system activity ***");
        assert!(!s.throttled);
    }
}