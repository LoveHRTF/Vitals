//! 功耗：powermetrics 子进程（sudo，DESIGN §4 兜底采样器）。
//! macOS 27 上 IOReport 无值 API、PMGR user client 需 root → powermetrics 是唯一无 sudo 之外路径。
//! 持久进程 `sudo -n powermetrics --samplers cpu_power,gpu_power -i 1000 -n 999999`，
//! 逐行解析 "CPU power: X mW" / "GPU power:" / "ANE power:"。
//! sudo -n 失败（无缓存凭据）→ available=false，60s 后重试（用户可先 `sudo -v`）。

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::types::FanMetrics;

#[derive(Clone, Debug, Default)]
pub struct PowerState {
    pub cpu_w: Option<f64>,
    /// 板级功率（SMC PSTR，W；helper {"type":"pwr"} 广播）
    pub board_w: Option<f64>,
    pub gpu_w: Option<f64>,
    pub ane_w: Option<f64>,
    /// 各簇 HW active frequency（MHz），键 = 簇名首字母（"E-Cluster" → 'E'，"P0-Cluster"/"P1-Cluster"
    /// → 'P' 取大，"S-Cluster" → 'S'）。不写死 P/E：簇名随机型变。
    pub cluster_freq: std::collections::BTreeMap<char, f64>,
    /// 当前采样块内已见过的簇（同类型多簇取大用；新块开始时清空）
    block_seen: std::collections::BTreeSet<char>,
    /// 各簇 HW active frequency（MHz），键 = 簇全名（"E" / "P0" / "P1" / "S"…）
    pub clusters: std::collections::BTreeMap<String, f64>,
    /// CPU 序号 → 所在簇全名：powermetrics 在每个簇头后面列出该簇的 "CPU n frequency" 行。
    /// 有了它，簇频率就能按 CPU 序号对到核心类型上，不依赖簇名字母与 sysctl 名字碰巧相同。
    pub cpu_cluster: std::collections::BTreeMap<u32, String>,
    /// 正在解析的簇（"CPU n" 行归它）
    cur_cluster: Option<String>,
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
                // 补22：优先 root 特权助手 socket（零弹窗、单实例）；没有/连不上回落 sudo -n 子进程
                // 补26：helper 广播是同步阻塞写、写失败即丢客户端——app 侧连接会被悄悄踢掉（EOF）。
                // 以前 EOF 返回 Ok → helper_ok=true → 跳过子进程回落干等 60s 重连 = 功耗冻住盲窗。
                // 现在短命连接/EOF 一律算失败：立刻落 sudo -n 子进程兜底，60s 后再试 socket。
                let mut helper_ok = false;
                if std::path::Path::new(HELPER_SOCK).exists() {
                    let t0 = std::time::Instant::now();
                    let r = run_helper(&state).await;
                    helper_data_clear(&state);
                    helper_ok = r.is_ok() && t0.elapsed().as_secs() >= 10;
                }
                if !helper_ok {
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

/// 补22：特权助手 unix socket（root LaunchDaemon vitals-helper 广播 powermetrics 行 + SMC 风扇）
pub const HELPER_SOCK: &str = "/var/run/vitals-helper.sock";

/// helper 读到的真实风扇（root daemon 读 SMC）。
/// None = helper 没数据（没装/没连上/断了）→ 走温度推断；
/// Some(空) = helper 明确报告 FNum=0（无风扇机型）→ 不推断、前端藏卡；
/// Some(非空) = 真实转速。
static HELPER_FANS: OnceLock<Mutex<Option<Vec<FanMetrics>>>> = OnceLock::new();

fn helper_fans_slot() -> &'static Mutex<Option<Vec<FanMetrics>>> {
    HELPER_FANS.get_or_init(|| Mutex::new(None))
}

pub fn helper_fans() -> Option<Vec<FanMetrics>> {
    helper_fans_slot().lock().unwrap().clone()
}

/// helper 连接断开 → 清掉它给的数据，免得抱着最后一次读数当实时值
fn helper_data_clear(state: &Arc<Mutex<PowerState>>) {
    *helper_fans_slot().lock().unwrap() = None;
    state.lock().unwrap().board_w = None;
}

fn helper_fans_set(v: &serde_json::Value) {
    let Some(arr) = v.as_array() else { return };
    let mut out = Vec::new();
    for f in arr {
        let name = f.get("name").and_then(|n| n.as_str()).unwrap_or("Fan").to_string();
        let rpm = f.get("rpm").and_then(|n| n.as_f64()).unwrap_or(0.0) as u32;
        out.push(FanMetrics { name, rpm, inferred: false });
    }
    // 补29：空列表也照替——helper 广播 fans:[] = FNum 0 = fanless，推断风扇须让位藏卡
    {
        *helper_fans_slot().lock().unwrap() = Some(out);
    }
}

/// 极简 base64（plist 过 osascript 用）
fn b64_encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// 装 root LaunchDaemon（补22）：helper 二进制进 /Library/PrivilegedHelperTools +
/// com.vitals.helper.plist + launchctl bootstrap。一次管理员弹窗，之后零弹窗。
pub fn install_helper() -> anyhow::Result<String> {
    let exe = std::env::current_exe()?;
    // App bundle：Contents/MacOS/vitalsd → Contents/Resources/…；tauri 对 "../…" 资源保留相对路径
    // （Resources/_up_/target/release/vitals-helper），dev 树回落 target/release/vitals-helper
    let base = exe.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| std::path::PathBuf::from("/"));
    let candidates = [
        base.join("../Resources/vitals-helper"),
        base.join("../Resources/_up_/target/release/vitals-helper"),
        base.join("vitals-helper"),
        base.join("../../target/release/vitals-helper"),
    ];
    let src = candidates.iter().find(|p| p.exists()).cloned()
        .unwrap_or_else(|| candidates[0].clone());
    if !src.exists() {
        anyhow::bail!("helper 二进制不存在: {}", src.display());
    }
    let plist = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n\
<dict>\n\
<key>Label</key><string>com.vitals.helper</string>\n\
<key>ProgramArguments</key><array><string>/Library/PrivilegedHelperTools/vitals-helper</string></array>\n\
<key>RunAtLoad</key><true/>\n\
<key>KeepAlive</key><true/>\n\
</dict>\n\
</plist>\n";
    // plist 走 base64（内含双引号，直接嵌入 osascript do shell script 字符串会破坏语法）
    let b64 = b64_encode(plist.as_bytes());
    let script = format!(
        "do shell script \"mkdir -p /Library/PrivilegedHelperTools /Library/LaunchDaemons && cp '{}' /Library/PrivilegedHelperTools/vitals-helper && chown root:wheel /Library/PrivilegedHelperTools/vitals-helper && chmod 755 /Library/PrivilegedHelperTools/vitals-helper && printf '%s' '{}' | base64 -D > /Library/LaunchDaemons/com.vitals.helper.plist && chown root:wheel /Library/LaunchDaemons/com.vitals.helper.plist && chmod 644 /Library/LaunchDaemons/com.vitals.helper.plist && (launchctl bootstrap system /Library/LaunchDaemons/com.vitals.helper.plist 2>/dev/null || launchctl load -w /Library/LaunchDaemons/com.vitals.helper.plist 2>/dev/null || true) && launchctl kickstart -k system/com.vitals.helper\" with administrator privileges with prompt \"Vitals 安装 root 特权助手：功耗/频率/GPU 利用率/ANE + SMC 风扇深度指标，装完零弹窗。\"",
        src.display(),
        b64
    );
    let out = std::process::Command::new("/usr/bin/osascript").arg("-e").arg(&script).output()?;
    if !out.status.success() {
        anyhow::bail!("授权未完成: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok("特权助手已安装（com.vitals.helper root LaunchDaemon）".into())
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

/// 连 root 特权助手 socket（补22）：收 {"pm": line} 喂 parse_line，{"fans": [...]} 存真实风扇。
async fn run_helper(state: &Arc<Mutex<PowerState>>) -> anyhow::Result<()> {
    let stream = tokio::net::UnixStream::connect(HELPER_SOCK).await?;
    let (rd, mut wr) = stream.into_split();
    let mut lines = BufReader::new(rd).lines();
    {
        let mut s = state.lock().unwrap();
        s.available = true;
        s.detail = "vitals-helper root daemon".into();
    }
    let _ = wr.write_all(b"{\"hello\":true}\n").await;
    loop {
        // 补26：读 watchdog——helper 静默 >10s 视为死连接（被踢/半开），返回 Err 落子进程兜底
        let next = match tokio::time::timeout(Duration::from_secs(10), lines.next_line()).await {
            Ok(v) => v,
            Err(_) => anyhow::bail!("helper silent >10s"),
        };
        match next {
            Ok(Some(line)) => {
                let v: serde_json::Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                if let Some(pm) = v.get("pm").and_then(|p| p.as_str()) {
                    let mut s = state.lock().unwrap();
                    if parse_line(&mut s, pm) {
                        s.updated_ms = chrono::Utc::now().timestamp_millis();
                        s.available = true;
                    }
                }
                if let Some(f) = v.get("fans") {
                    helper_fans_set(f);
                }
                if v.get("type").and_then(|t| t.as_str()) == Some("pwr") {
                    if let Some(w) = v.get("board_w").and_then(|w| w.as_f64()) {
                        let mut s = state.lock().unwrap();
                        s.board_w = Some(w);
                    }
                }
            }
            Ok(None) => return Ok(()),
            Err(e) => return Err(e.into()),
        }
    }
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

/// 功率行 → 瓦。单位按行内实际写的认：`mW`（现状）/ `W` / `uW`，不假定一定是 mW。
fn watts_after_colon(s: &str) -> Option<f64> {
    let v = num_after_colon(s)?;
    let idx = s.find(':')?;
    let unit: String = s[idx + 1..]
        .trim_start()
        .chars()
        .skip_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-' || c.is_whitespace())
        .take_while(|c| c.is_ascii_alphabetic())
        .collect();
    Some(match unit.to_ascii_lowercase().as_str() {
        "w" => v,
        "uw" => v / 1e6,
        _ => v / 1000.0, // mW（缺省）
    })
}

/// "E-Cluster HW active frequency: …" / "P0-Cluster …" / "S-Cluster …" → 簇全名（"E" / "P0" / "S"）
fn cluster_name(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    let idx = lower.find("-cluster hw active frequency:")?;
    let name = line[..idx].trim();
    if name.is_empty() { None } else { Some(name.to_ascii_uppercase()) }
}

/// "CPU 12 frequency: 4607 MHz" → 12
fn cpu_index(lower: &str) -> Option<u32> {
    let rest = lower.trim_start().strip_prefix("cpu ")?;
    let (num, tail) = rest.split_once(' ')?;
    if !tail.starts_with("frequency:") {
        return None;
    }
    num.parse().ok()
}

/// 某一级核心（perflevel）的簇频率：取该级所含 CPU 所在各簇的最大值。
/// powermetrics 没给 "CPU n" 行时回落到按簇名首字母 = 核心类型标签匹配。
pub fn level_freq(types: &[crate::types::CoreType], ps: &PowerState, level: u32) -> Option<f64> {
    if !ps.cpu_cluster.is_empty() {
        let mut best: Option<f64> = None;
        let mut start = 0u32;
        for t in types {
            if t.level == level {
                for (_, cluster) in ps.cpu_cluster.range(start..start + t.count) {
                    if let Some(f) = ps.clusters.get(cluster) {
                        best = Some(best.map_or(*f, |b| b.max(*f)));
                    }
                }
            }
            start += t.count;
        }
        return best;
    }
    let label = types.iter().find(|t| t.level == level)?.label.chars().next()?;
    ps.cluster_freq.get(&label).copied()
}

/// 解析一行 powermetrics 输出，就地更新 state。返回是否有有效字段被写入。
/// 实测 macOS 27 输出 "CPU Power: 3233 mW"（大写 P）——全部大小写不敏感。
fn parse_line(s: &mut PowerState, line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    // 新采样块开始 → 重置节流标志（"CPU Speed Limit" 只在降频时出现）
    if lower.contains("sampled system activity") {
        s.throttled = false;
        s.block_seen.clear();
        s.cur_cluster = None;
        return false;
    }
    if let Some(cpu) = cpu_index(&lower) {
        if let Some(c) = s.cur_cluster.clone() {
            s.cpu_cluster.insert(cpu, c);
        }
        return false;
    }
    if lower.contains("cpu power:") {
        if let Some(w) = watts_after_colon(line) {
            s.cpu_w = Some(w);
            return true;
        }
        return false;
    }
    if lower.contains("gpu power:") {
        if let Some(w) = watts_after_colon(line) {
            s.gpu_w = Some(w);
            return true;
        }
        return false;
    }
    if lower.contains("ane power:") {
        if let Some(w) = watts_after_colon(line) {
            s.ane_w = Some(w);
            return true;
        }
        return false;
    }
    if lower.contains("combined power") {
        return false; // 不用聚合值，自己加
    }
    if let Some(name) = cluster_name(line) {
        let Some(letter) = name.chars().find(|c| c.is_ascii_alphabetic()) else { return false };
        s.cur_cluster = Some(name.clone());
        if let Some(v) = num_after_colon(line) {
            s.clusters.insert(name, v);
            // 同一采样块内同类型多簇（P0/P1）取大；新块的第一条直接覆盖（旧代码跨块取 max，频率只升不降）
            let cur = if s.block_seen.contains(&letter) { s.cluster_freq.get(&letter).copied() } else { None };
            s.cluster_freq.insert(letter, cur.map_or(v, |old| old.max(v)));
            s.block_seen.insert(letter);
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
        // 采样块头只重置节流标志，不算有效字段 → false
        assert!(!parse_line(&mut s, "*** Sampled system activity (Mon Dec 28 2026) (1011ms elapsed) ***"));
        assert!(parse_line(&mut s, "E-Cluster HW active frequency: 1806 MHz"));
        assert_eq!(s.cluster_freq.get(&'E'), Some(&1806.0));
        assert!(parse_line(&mut s, "P0-Cluster HW active frequency: 3453 MHz"));
        assert!(parse_line(&mut s, "P1-Cluster HW active frequency: 3270 MHz"));
        assert_eq!(s.cluster_freq.get(&'P'), Some(&3453.0));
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
        // 新块里频率下降要能跟着降（旧代码跨块取 max，只升不降）
        assert!(parse_line(&mut s, "P0-Cluster HW active frequency: 1200 MHz"));
        assert_eq!(s.cluster_freq.get(&'P'), Some(&1200.0));
    }

    fn feed(text: &str) -> PowerState {
        let mut s = PowerState::default();
        for line in text.lines() {
            parse_line(&mut s, line);
        }
        s
    }
    fn types(spec: &[(&str, u32, u32)]) -> Vec<crate::types::CoreType> {
        spec.iter().map(|(l, n, lv)| crate::types::CoreType { label: l.to_string(), name: l.to_string(), count: *n, level: *lv }).collect()
    }

    #[test]
    fn real_m5_max_sample_block() {
        // 本机实采（Mac17,14，macOS 27.2，特权助手转发的 powermetrics 原文）
        let s = feed(include_str!("fixtures/powermetrics_m5_max_macos27.txt"));
        assert_eq!(s.cpu_w, Some(17.177));
        assert_eq!(s.gpu_w, Some(64.409)); // GPU 段里的那一行在后，以它为准
        assert_eq!(s.ane_w, Some(0.0));
        assert_eq!(s.gpu_util, Some(99.12));
        assert!(!s.throttled);
        assert_eq!(s.clusters.get("P0"), Some(&2033.0));
        assert_eq!(s.clusters.get("P1"), Some(&1708.0));
        assert_eq!(s.clusters.get("S"), Some(&4290.0));
        // CPU 0–5 → P0，6–11 → P1，12–17 → S
        assert_eq!(s.cpu_cluster.len(), 18);
        assert_eq!(s.cpu_cluster[&0], "P0");
        assert_eq!(s.cpu_cluster[&11], "P1");
        assert_eq!(s.cpu_cluster[&12], "S");
        // 拓扑：序号 0–11 是 Performance（perflevel1），12–17 是 Super（perflevel0）
        let t = types(&[("P", 12, 1), ("S", 6, 0)]);
        assert_eq!(level_freq(&t, &s, 0), Some(4290.0));
        assert_eq!(level_freq(&t, &s, 1), Some(2033.0)); // P0 / P1 取大
        assert_eq!(level_freq(&t, &s, 2), None);
    }

    #[test]
    fn line_shapes_across_chips_and_macos_versions() {
        // 行的形状照公开贴出的 powermetrics 原文写（数值是编的）。
        // M1 / macOS 12：多出 "X-Cluster Power"、"DRAM Power"、"Package Power"，没有 "Combined Power"，
        // idle 行在 active 行前面。
        let s = feed("*** Sampled system activity (Fri Nov 10 12:37:08 2023 +0100) (104.51ms elapsed) ***\n\
            **** Processor usage ****\n\
            E-Cluster Power: 105 mW\nE-Cluster HW active frequency: 1483 MHz\n\
            E-Cluster HW active residency:  48.84% (600 MHz:   0% 972 MHz:  40%)\nE-Cluster idle residency:  51.16%\n\
            E-Cluster instructions retired: 8.64749e+07\n\
            CPU 0 frequency: 1392 MHz\nCPU 0 idle residency:  79.26%\nCPU 0 active residency:  20.74% (600 MHz:   0%)\n\
            CPU 1 frequency: 1503 MHz\nCPU 2 frequency: 1305 MHz\nCPU 3 frequency: 1490 MHz\n\
            P-Cluster Power: 842 mW\nP-Cluster HW active frequency: 2247 MHz\n\
            CPU 4 frequency: 2636 MHz\nCPU 5 frequency: 2734 MHz\nCPU 6 frequency: 2507 MHz\nCPU 7 frequency: 2618 MHz\n\
            ANE Power: 0 mW\nDRAM Power: 220 mW\nCPU Power: 947 mW\nGPU Power: 153 mW\nPackage Power: 1473 mW\n");
        assert_eq!((s.cpu_w, s.gpu_w, s.ane_w), (Some(0.947), Some(0.153), Some(0.0)));
        let m1 = types(&[("E", 4, 1), ("P", 4, 0)]);
        assert_eq!((level_freq(&m1, &s, 0), level_freq(&m1, &s, 1)), (Some(2247.0), Some(1483.0)));

        // M3 Max / M2 Pro：多出 "Online" 和 "down residency" 行；Pro/Max 是 E + P0 + P1 三个簇
        let s = feed("E-Cluster Online: 100%\nE-Cluster HW active frequency: 1100 MHz\nE-Cluster down residency:   0.00%\n\
            CPU 0 frequency: 1090 MHz\nCPU 0 down residency:   0.00%\nCPU 1 frequency: 1090 MHz\nCPU 2 frequency: 1090 MHz\nCPU 3 frequency: 1090 MHz\n\
            P0-Cluster Online: 100%\nP0-Cluster HW active frequency: 3000 MHz\nCPU 4 frequency: 3000 MHz\nCPU 5 frequency: 3000 MHz\n\
            P1-Cluster HW active frequency: 3600 MHz\nCPU 6 frequency: 3600 MHz\nCPU 7 frequency: 3600 MHz\n");
        assert_eq!((level_freq(&m1, &s, 0), level_freq(&m1, &s, 1)), (Some(3600.0), Some(1100.0)));

        // M1 / M2 Ultra：E0, P0, P1, E1, P2, P3 六个簇，E 核分在 CPU 0–1 和 10–11
        let s = feed("E0-Cluster HW active frequency: 1000 MHz\nCPU 0 frequency: 1000 MHz\nCPU 1 frequency: 1000 MHz\n\
            P0-Cluster HW active frequency: 2000 MHz\nCPU 2 frequency: 1 MHz\nCPU 3 frequency: 1 MHz\nCPU 4 frequency: 1 MHz\nCPU 5 frequency: 1 MHz\n\
            P1-Cluster HW active frequency: 2100 MHz\nCPU 6 frequency: 1 MHz\nCPU 7 frequency: 1 MHz\nCPU 8 frequency: 1 MHz\nCPU 9 frequency: 1 MHz\n\
            E1-Cluster HW active frequency: 1300 MHz\nCPU 10 frequency: 1300 MHz\nCPU 11 frequency: 1300 MHz\n\
            P2-Cluster HW active frequency: 3100 MHz\nCPU 12 frequency: 1 MHz\nCPU 13 frequency: 1 MHz\nCPU 14 frequency: 1 MHz\nCPU 15 frequency: 1 MHz\n\
            P3-Cluster HW active frequency: 2900 MHz\nCPU 16 frequency: 1 MHz\nCPU 17 frequency: 1 MHz\nCPU 18 frequency: 1 MHz\nCPU 19 frequency: 1 MHz\n");
        let ultra = types(&[("E", 2, 1), ("P", 8, 0), ("E", 2, 1), ("P", 8, 0)]);
        assert_eq!(s.clusters.len(), 6);
        assert_eq!((level_freq(&ultra, &s, 0), level_freq(&ultra, &s, 1)), (Some(3100.0), Some(1300.0)));

        // 基础款 M5：macOS 26.0/26.1 的簇名是 E + P，26.4 起是 E + S；sysctl 那边的名字是 Super。
        // 两种簇名都要对到 S 这一级 —— 靠 "CPU n" 行，不靠首字母。
        let m5 = types(&[("E", 6, 1), ("S", 4, 0)]);
        for fast in ["P", "S"] {
            let s = feed(&format!("E-Cluster HW active frequency: 1200 MHz\nCPU 0 frequency: 1 MHz\nCPU 5 frequency: 1 MHz\n\
                {fast}-Cluster HW active frequency: 4100 MHz\nCPU 6 frequency: 1 MHz\nCPU 9 frequency: 1 MHz\n"));
            assert_eq!((level_freq(&m5, &s, 0), level_freq(&m5, &s, 1)), (Some(4100.0), Some(1200.0)), "{fast}-Cluster");
        }
        // M5 Pro / Max 刚上市时的簇名据报是 M0 / M1 + P（"P" 是 Super 核！）
        let m5max = types(&[("P", 12, 1), ("S", 6, 0)]);
        let s = feed("M0-Cluster HW active frequency: 2000 MHz\nCPU 0 frequency: 1 MHz\nM1-Cluster HW active frequency: 1700 MHz\nCPU 6 frequency: 1 MHz\n\
            P-Cluster HW active frequency: 4300 MHz\nCPU 12 frequency: 1 MHz\n");
        assert_eq!((level_freq(&m5max, &s, 0), level_freq(&m5max, &s, 1)), (Some(4300.0), Some(2000.0)));

        // M6 三级：E 0–5、S 6–7、P 8–11（文本输出没有公开样本，簇名是按前几代的规律假设的）
        let m6 = types(&[("E", 6, 2), ("S", 2, 0), ("P", 4, 1)]);
        let s = feed("E-Cluster HW active frequency: 1500 MHz\nCPU 0 frequency: 1 MHz\n\
            S-Cluster HW active frequency: 4200 MHz\nCPU 6 frequency: 1 MHz\nP-Cluster HW active frequency: 3100 MHz\nCPU 8 frequency: 1 MHz\n");
        assert_eq!((level_freq(&m6, &s, 0), level_freq(&m6, &s, 1), level_freq(&m6, &s, 2)), (Some(4200.0), Some(3100.0), Some(1500.0)));
    }

    #[test]
    fn cluster_frequency_follows_cpu_indices_not_names() {
        // 簇名与核心类型标签对不上也没关系：按 "CPU n" 行归属
        let s = feed("X0-Cluster HW active frequency: 1000 MHz\nCPU 0 frequency: 990 MHz\nCPU 1 frequency: 990 MHz\n\
                      Y-Cluster HW active frequency: 3000 MHz\nCPU 2 frequency: 2990 MHz\nCPU 3 frequency: 2990 MHz\n");
        let t = types(&[("E", 2, 1), ("P", 2, 0)]);
        assert_eq!(level_freq(&t, &s, 0), Some(3000.0));
        assert_eq!(level_freq(&t, &s, 1), Some(1000.0));
        // 没有 "CPU n" 行：回落到簇名首字母 = 标签
        let s = feed("E-Cluster HW active frequency: 1100 MHz\nP-Cluster HW active frequency: 3200 MHz\n");
        assert!(s.cpu_cluster.is_empty());
        assert_eq!(level_freq(&t, &s, 0), Some(3200.0));
        assert_eq!(level_freq(&t, &s, 1), Some(1100.0));
        // "CPU n active residency" 之类的行不算
        assert_eq!(cpu_index("cpu 3 active residency:  12.00%"), None);
        assert_eq!(cpu_index("cpu power: 3233 mw"), None);
        assert_eq!(cpu_index("cpu 17 frequency: 4607 mhz"), Some(17));
    }

    #[test]
    fn parses_other_cluster_names_and_units() {
        let mut s = PowerState::default();
        // 无 E 核机型：S 簇 + P 簇，不能被当成 P/E
        assert!(parse_line(&mut s, "S-Cluster HW active frequency: 4100 MHz"));
        assert!(parse_line(&mut s, "P0-Cluster HW active frequency: 2900 MHz"));
        assert_eq!(s.cluster_freq.get(&'S'), Some(&4100.0));
        assert_eq!(s.cluster_freq.get(&'P'), Some(&2900.0));
        assert_eq!(s.cluster_freq.get(&'E'), None);
        // 单位按行内写的认
        assert!(parse_line(&mut s, "CPU Power: 12.5 W"));
        assert_eq!(s.cpu_w, Some(12.5));
        assert!(parse_line(&mut s, "GPU Power: 2500 mW"));
        assert_eq!(s.gpu_w, Some(2.5));
        // 簇功率行不是 CPU 总功率
        let before = s.cpu_w;
        parse_line(&mut s, "S-Cluster Power: 900 mW");
        assert_eq!(s.cpu_w, before);
    }
}