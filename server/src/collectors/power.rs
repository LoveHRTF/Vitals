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
                if let Some((cpu, gpu, ane)) = parse_line(&line) {
                    let mut s = state.lock().unwrap();
                    if let Some(v) = cpu {
                        s.cpu_w = Some(v);
                    }
                    if let Some(v) = gpu {
                        s.gpu_w = Some(v);
                    }
                    if let Some(v) = ane {
                        s.ane_w = Some(v);
                    }
                    s.updated_ms = chrono::Utc::now().timestamp_millis();
                    s.available = true;
                }
            }
            Ok(None) => return Ok(()), // EOF：进程结束
            Err(e) => return Err(e.into()),
        }
    }
}

/// 解析 powermetrics 行 → (cpu_w, gpu_w, ane_w) 的 Some/None 增量
fn parse_line(line: &str) -> Option<(Option<f64>, Option<f64>, Option<f64>)> {
    let mW = |s: &str| -> Option<f64> {
        // "CPU power: 1234 mW" / "GPU power: 56 mW" / "ANE power: 7 mW"
        let idx = s.find(" mW")?;
        let num_str = s[..idx].rsplit(|c: char| !c.is_ascii_digit() && c != '.' && c != '-').next()?;
        num_str.parse::<f64>().ok().map(|v| v / 1000.0)
    };
    let mut cpu = None;
    let mut gpu = None;
    let mut ane = None;
    // 实测 macOS 27 输出是 "CPU Power: 3233 mW"（大写 P）——大小写不敏感匹配
    let lower = line.to_ascii_lowercase();
    if lower.contains("cpu power:") {
        cpu = mW(line);
    } else if lower.contains("gpu power:") {
        gpu = mW(line);
    } else if lower.contains("ane power:") {
        ane = mW(line);
    } else if lower.contains("combined power") {
        // "Combined Power (CPU + GPU + ANE): X mW" — 不用，自己加
        return None;
    } else {
        return None;
    }
    if cpu.is_none() && gpu.is_none() && ane.is_none() {
        return None;
    }
    Some((cpu, gpu, ane))
}