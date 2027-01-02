//! Power: a powermetrics subprocess under sudo.
//! On macOS 27 IOReport has no value API and the PMGR user client needs root, so powermetrics is the only
//! source. A persistent `sudo -n powermetrics --samplers cpu_power,gpu_power -i 1000 -n 999999` is parsed
//! line by line ("CPU power: X mW" / "GPU power:" / "ANE power:").
//! When `sudo -n` fails (no cached credentials), available = false and we retry after 60 s (the user can
//! run `sudo -v` first).

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::types::FanMetrics;

#[derive(Clone, Debug, Default)]
pub struct PowerState {
    pub cpu_w: Option<f64>,
    /// Board power in W (SMC PSTR), from the helper's {"type":"pwr"} broadcast.
    pub board_w: Option<f64>,
    pub gpu_w: Option<f64>,
    pub ane_w: Option<f64>,
    /// HW active frequency (MHz) by cluster letter: "E-Cluster" → 'E'; "P0-Cluster" / "P1-Cluster" → 'P'
    /// (the higher of the two); "S-Cluster" → 'S'. P/E is not hard-coded: cluster names vary by model.
    pub cluster_freq: std::collections::BTreeMap<char, f64>,
    /// Cluster letters already seen in the current sample block, for the max over same-letter clusters.
    /// Cleared when a block starts.
    block_seen: std::collections::BTreeSet<char>,
    /// HW active frequency (MHz) by full cluster name ("E" / "P0" / "P1" / "S"…).
    pub clusters: std::collections::BTreeMap<String, f64>,
    /// CPU index → full cluster name: powermetrics lists the "CPU n frequency" lines of a cluster after its
    /// header. This maps cluster frequencies to core types by CPU index, and does not rely on the cluster
    /// letter happening to match the sysctl name.
    pub cpu_cluster: std::collections::BTreeMap<u32, String>,
    /// The cluster being parsed; "CPU n" lines belong to it.
    cur_cluster: Option<String>,
    /// GPU HW active residency % (= GPU utilisation; the only source on macOS 27).
    pub gpu_util: Option<f64>,
    /// The current sample block had a GPU active residency line, so idle residency is not used to derive it.
    gpu_active_seen: bool,
    /// "CPU Speed Limit" is present: the CPU is being throttled.
    pub throttled: bool,
    pub updated_ms: i64,
    pub available: bool,
    pub detail: String,
}

pub struct PowerManager {
    pub state: Arc<Mutex<PowerState>>,
    /// An external poke (e.g. sudoers was just installed): retry now, not after 60 s.
    pub wake: Arc<tokio::sync::Notify>,
}

impl PowerManager {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(PowerState { available: false, detail: "not started".into(), ..Default::default() })),
            wake: Arc::new(tokio::sync::Notify::new()),
        }
    }

    pub fn spawn(self) -> Arc<Mutex<PowerState>> {
        let state_out = self.state.clone();
        let state = self.state;
        let wake = self.wake.clone();
        tokio::spawn(async move {
            loop {
                {
                    let mut s = state.lock().unwrap();
                    s.available = false;
                    s.detail = "starting powermetrics…".into();
                }
                // Prefer the root helper socket (no prompt, single instance); fall back to a `sudo -n` subprocess.
                // The helper drops a client whose write fails, so this side can be disconnected silently (EOF).
                // A short-lived connection or an EOF therefore counts as a failure: start the subprocess now and try
                // the socket again in 60 s. Otherwise power data would freeze for the whole wait.
                let mut helper_ok = false;
                // The helper is connected but its powermetrics prints nothing (HelperPmSilent): keep that reason for the
                // diagnostics, so the error of the sudo fallback below does not replace it.
                let mut helper_pm_silent: Option<String> = None;
                if std::path::Path::new(HELPER_SOCK).exists() {
                    let t0 = std::time::Instant::now();
                    let r = run_helper(&state).await;
                    helper_data_clear(&state);
                    helper_ok = r.is_ok() && t0.elapsed().as_secs() >= 10;
                    if let Err(e) = &r {
                        if e.downcast_ref::<HelperPmSilent>().is_some() {
                            helper_pm_silent = Some(e.to_string());
                        }
                    }
                }
                if !helper_ok {
                    // A newly installed helper should take over even when the sudo
                    // fallback is still streaming. Its child uses kill_on_drop.
                    let result = tokio::select! {
                        _ = wake.notified() => continue,
                        result = run_powermetrics(&state) => result,
                    };
                    match result {
                        Ok(()) => {
                            let mut s = state.lock().unwrap();
                            s.available = false;
                            s.detail = "powermetrics exited; retrying in 60s".into();
                        }
                        Err(e) => {
                            let mut s = state.lock().unwrap();
                            s.available = false;
                            s.detail = match &helper_pm_silent {
                                Some(h) => format!("{}; sudo fallback also unavailable: {}", h, e),
                                None => format!("powermetrics unavailable: {} — run `sudo -v` to cache credentials, or enable passwordless sudo", e),
                            };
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

/// Unix socket of the privileged helper (the root LaunchDaemon vitals-helper), which broadcasts powermetrics
/// lines and SMC fans.
pub const HELPER_SOCK: &str = "/var/run/vitals-helper.sock";

/// The fans read by the helper (the root daemon reads SMC).
/// None: no data from the helper (not installed, not connected, or disconnected) → infer from temperature.
/// Some(empty): the helper reports FNum = 0 (a fanless model) → no inference; the front end hides the card.
/// Some(non-empty): real rpm.
static HELPER_FANS: OnceLock<Mutex<Option<Vec<FanMetrics>>>> = OnceLock::new();

fn helper_fans_slot() -> &'static Mutex<Option<Vec<FanMetrics>>> {
    HELPER_FANS.get_or_init(|| Mutex::new(None))
}

pub fn helper_fans() -> Option<Vec<FanMetrics>> {
    helper_fans_slot().lock().unwrap().clone()
}

/// The helper connection closed: clear its data, so the last reading is not shown as live.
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
        out.push(FanMetrics { name, rpm });
    }
    // Replace even with an empty list: fans:[] from the helper means FNum = 0 (fanless), and inferred fans must give way.
    {
        *helper_fans_slot().lock().unwrap() = Some(out);
    }
}

/// Minimal base64, used to pass the plist through osascript.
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

async fn bounded_install(command: &mut Command, limit: Duration) -> anyhow::Result<std::process::Output> {
    let child = command.kill_on_drop(true).stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped()).spawn()?;
    Ok(tokio::time::timeout(limit, child.wait_with_output()).await
        .map_err(|_| anyhow::anyhow!("helper installation timed out"))??)
}

/// Installs the root LaunchDaemon: the helper binary goes to /Library/PrivilegedHelperTools, plus
/// com.vitals.helper.plist and `launchctl bootstrap`. One administrator prompt, none afterwards.
pub async fn install_helper() -> anyhow::Result<String> {
    static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = INSTALL.try_lock().map_err(|_| anyhow::anyhow!("installation already running"))?;
    let exe = std::env::current_exe()?;
    // App bundle: Contents/MacOS/vitalsd → Contents/Resources/…. Tauri keeps the relative path of "../…"
    // resources (Resources/_up_/target/release/vitals-helper). A dev tree falls back to target/release/vitals-helper.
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
    // The plist goes through base64: its double quotes would break the osascript `do shell script` string.
    let b64 = b64_encode(plist.as_bytes());
    // Pass the path as an argument, including when the app lives under a directory
    // containing spaces or quotes. RunAtLoad starts a freshly bootstrapped daemon.
    let script = format!(r#"on run argv
set sourceFile to quoted form of (item 1 of argv)
do shell script "set -e; mkdir -p /Library/PrivilegedHelperTools /Library/LaunchDaemons; /usr/bin/install -o root -g wheel -m 755 " & sourceFile & " /Library/PrivilegedHelperTools/vitals-helper; printf '%s' '{b64}' | /usr/bin/base64 -D > /Library/LaunchDaemons/com.vitals.helper.plist; chown root:wheel /Library/LaunchDaemons/com.vitals.helper.plist; chmod 644 /Library/LaunchDaemons/com.vitals.helper.plist; if /bin/launchctl print system/com.vitals.helper >/dev/null 2>&1; then /bin/launchctl kickstart -k system/com.vitals.helper; else /bin/launchctl bootstrap system /Library/LaunchDaemons/com.vitals.helper.plist; fi" with administrator privileges with prompt "Vitals — Install privileged helper"
end run"#);
    let mut command = Command::new("/usr/bin/osascript");
    command.arg("-e").arg(script).arg(src);
    let out = bounded_install(&mut command, Duration::from_secs(120)).await?;
    if !out.status.success() {
        anyhow::bail!("授权未完成: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    // Bootstrap can return before the daemon has created its socket. Do not
    // wake the collector too early and strand it in the 60-second retry delay.
    tokio::time::timeout(Duration::from_secs(5), async {
        while tokio::net::UnixStream::connect(HELPER_SOCK).await.is_err() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }).await.map_err(|_| anyhow::anyhow!("helper did not start in time"))?;
    Ok("特权助手已安装（com.vitals.helper root LaunchDaemon）".into())
}

/// Installs /etc/sudoers.d/vitals-powermetrics (passwordless /usr/bin/powermetrics) through the native
/// administrator prompt (osascript "with administrator privileges"). Blocking: call it from spawn_blocking.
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

/// Removes the sudoers entry, also through the administrator prompt.
pub fn revoke_sudoers() -> anyhow::Result<String> {
    let script = "do shell script \"rm -f /etc/sudoers.d/vitals-powermetrics\" with administrator privileges with prompt \"Vitals: 移除免密 powermetrics sudo。\"";
    let out = std::process::Command::new("/usr/bin/osascript").arg("-e").arg(script).output()?;
    if !out.status.success() {
        anyhow::bail!("撤销未完成: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok("已移除免密 powermetrics sudo".into())
}

/// The helper's SMC broadcasts (fans / pwr) keep arriving, but its powermetrics stream has had no line for
/// this long. This happens when powermetrics cannot start under the helper (it is restarted every 5 s):
/// for example, one sampler that this macOS does not know makes the whole command exit. Without this check
/// the connection looks healthy while CPU/GPU/ANE power, cluster frequencies and GPU utilisation are all empty.
const HELPER_PM_SILENCE: Duration = Duration::from_secs(20);

#[derive(Debug)]
struct HelperPmSilent;

impl std::fmt::Display for HelperPmSilent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "vitals-helper is connected but its powermetrics stream has been silent for {}s (powermetrics failed to start under the helper?)", HELPER_PM_SILENCE.as_secs())
    }
}

impl std::error::Error for HelperPmSilent {}

/// Connects to the helper socket: {"pm": line} feeds parse_line, {"fans": [...]} stores the real fans.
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
    // When the last powermetrics line arrived, whether or not it parsed into a field.
    let mut last_pm = std::time::Instant::now();
    loop {
        if last_pm.elapsed() >= HELPER_PM_SILENCE {
            return Err(HelperPmSilent.into());
        }
        // Read watchdog: a helper silent for more than 10 s is a dead connection (dropped or half-open).
        // Return Err so that the subprocess fallback starts.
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
                    last_pm = std::time::Instant::now();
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

    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let mut reader = BufReader::new(stdout).lines();
    let mut err_reader = BufReader::new(stderr).lines();

    // When `sudo -n` fails the process exits at once with a message on stderr: check that it is still alive.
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

    loop {
        match reader.next_line().await {
            Ok(Some(line)) => {
                let mut s = state.lock().unwrap();
                if parse_line(&mut s, &line) {
                    s.updated_ms = chrono::Utc::now().timestamp_millis();
                    s.available = true;
                }
            }
            Ok(None) => return Ok(()), // EOF: the process ended
            Err(e) => return Err(e.into()),
        }
    }
}

/// The sampler names listed under "The following samplers are supported by --samplers:" in `powermetrics --help`.
/// One unknown name in `--samplers` makes the whole command exit with "unrecognized sampler", and the
/// supported set differs between macOS versions (bandwidth and smc were removed that way).
fn samplers_in_help(help: &str) -> Vec<String> {
    help.lines()
        .skip_while(|l| !l.contains("samplers are supported by --samplers"))
        .skip(1)
        .take_while(|l| !l.contains("sampler groups"))
        .filter_map(|l| l.split_whitespace().next())
        .map(|s| s.to_string())
        .collect()
}

/// Diagnostic output: which samplers the powermetrics on this machine supports, and whether the helper is
/// present. As root it also takes one sample and lists the fields the parser recognised.
pub fn probe_report() -> String {
    let mut out = String::new();
    out.push_str(&format!("helper socket {}: {}\n", HELPER_SOCK, if std::path::Path::new(HELPER_SOCK).exists() { "present" } else { "absent" }));
    match super::command::run("/usr/bin/powermetrics", &["--help"], Duration::from_secs(5)) {
        Ok(o) => {
            let samplers = samplers_in_help(&String::from_utf8_lossy(&o.stdout));
            out.push_str(&format!("samplers supported: {}\n", if samplers.is_empty() { "(could not parse --help)".to_string() } else { samplers.join(" ") }));
            for need in ["cpu_power", "gpu_power", "ane_power"] {
                if !samplers.is_empty() && !samplers.iter().any(|s| s == need) {
                    out.push_str(&format!("  !! sampler {} is not supported here\n", need));
                }
            }
        }
        Err(e) => out.push_str(&format!("powermetrics --help failed: {}\n", e)),
    }
    if unsafe { libc::geteuid() } != 0 {
        out.push_str("(not root: run this probe with sudo to include a live powermetrics sample)\n");
        return out;
    }
    // Try both sampler sets: the helper's (with ane_power) and the sudo fallback's.
    for samplers in ["cpu_power,gpu_power,ane_power", "cpu_power,gpu_power"] {
        match super::command::run("/usr/bin/powermetrics", &["--samplers", samplers, "-i", "500", "-n", "1"], Duration::from_secs(15)) {
            Ok(o) => {
                let text = String::from_utf8_lossy(&o.stdout);
                let mut st = PowerState::default();
                let recognised: Vec<&str> = text.lines().filter(|l| parse_line(&mut st, l)).collect();
                out.push_str(&format!(
                    "--samplers {}: exit {:?}, {} lines, {} recognised → cpu={:?}W gpu={:?}W ane={:?}W clusters={:?} gpu_util={:?}%\n",
                    samplers, o.status.code(), text.lines().count(), recognised.len(), st.cpu_w, st.gpu_w, st.ane_w, st.clusters, st.gpu_util
                ));
                // The raw lines about power / frequency / residency (no process table), to show what the parser missed.
                for l in text.lines().filter(|l| {
                    let low = l.to_ascii_lowercase();
                    low.contains("power") || low.contains("cluster") || low.contains("gpu") || low.contains("sampled system activity")
                }) {
                    out.push_str(&format!("  | {}\n", l.chars().take(120).collect::<String>()));
                }
            }
            Err(e) => out.push_str(&format!("--samplers {}: failed: {}\n", samplers, e)),
        }
    }
    out
}

/// The first number after the colon ("X: 1234 MHz" / "X:   5.90%" / "X: 3233 mW").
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

/// Power line → watts. The unit is read from the line (`mW` today, `W`, `uW`); mW is not assumed.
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
        _ => v / 1000.0, // mW (the default)
    })
}

/// "E-Cluster HW active frequency: …" / "P0-Cluster …" / "S-Cluster …" → the full cluster name ("E" / "P0" / "S").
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

/// Cluster frequency of one core level (perflevel): the maximum over the clusters that hold its CPUs.
/// Without "CPU n" lines from powermetrics, falls back to cluster letter = core type label.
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

/// Parses one line of powermetrics output into `s`. Returns whether a field was written.
/// macOS 27 prints "CPU Power: 3233 mW" (capital P), so every match is case-insensitive.
fn parse_line(s: &mut PowerState, line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    // A new sample block resets the throttle flag ("CPU Speed Limit" appears only while throttled).
    if lower.contains("sampled system activity") {
        s.throttled = false;
        s.block_seen.clear();
        s.cur_cluster = None;
        s.gpu_active_seen = false;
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
        return false; // the combined value is not used
    }
    if let Some(name) = cluster_name(line) {
        let Some(letter) = name.chars().find(|c| c.is_ascii_alphabetic()) else { return false };
        s.cur_cluster = Some(name.clone());
        if let Some(v) = num_after_colon(line) {
            s.clusters.insert(name, v);
            // Same-letter clusters (P0 / P1) in one sample block: take the max. The first line of a new block
            // overwrites; a max across blocks would only ever rise.
            let cur = if s.block_seen.contains(&letter) { s.cluster_freq.get(&letter).copied() } else { None };
            s.cluster_freq.insert(letter, cur.map_or(v, |old| old.max(v)));
            s.block_seen.insert(letter);
            return true;
        }
        return false;
    }
    // macOS 14 and later print "GPU HW active residency:"; macOS 13 and earlier have no "HW"
    // ("GPU active residency:", in public output from Mac13,1 / 22F82). Both are accepted.
    if lower.contains("gpu hw active residency:") || lower.contains("gpu active residency:") {
        if let Some(v) = num_after_colon(line) {
            s.gpu_util = Some(v);
            s.gpu_active_seen = true;
            return true;
        }
        return false;
    }
    // Fallback: when the sample block has no active residency line, derive it from "GPU idle residency: 92.85%".
    // In every known version the active line precedes the idle line, so machines that print it never get here.
    if lower.contains("gpu idle residency:") {
        if !s.gpu_active_seen {
            if let Some(idle) = num_after_colon(line).filter(|v| (0.0..=100.0).contains(v)) {
                s.gpu_util = Some(((100.0 - idle) * 100.0).round() / 100.0);
                return true;
            }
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

    #[tokio::test]
    async fn helper_authorization_has_a_deadline_and_reports_failures() {
        let mut slow = Command::new("/bin/sleep");
        slow.arg("15");
        let error = bounded_install(&mut slow, Duration::from_millis(50)).await.unwrap_err();
        assert!(error.to_string().contains("timed out"));
        let failed = bounded_install(&mut Command::new("/usr/bin/false"), Duration::from_secs(3)).await.unwrap();
        assert!(!failed.status.success());
    }

    #[test]
    fn parses_power_freq_residency_throttle() {
        let mut s = PowerState::default();
        // A block header only resets state; it is not a field → false.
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
        // A new sample block resets it.
        parse_line(&mut s, "*** Sampled system activity ***");
        assert!(!s.throttled);
        // A lower frequency in a new block must be followed (a max across blocks would only rise).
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
        // Captured on this machine (Mac17,14, macOS 27.2): raw powermetrics text forwarded by the helper.
        let s = feed(include_str!("fixtures/powermetrics_m5_max_macos27.txt"));
        assert_eq!(s.cpu_w, Some(17.177));
        assert_eq!(s.gpu_w, Some(64.409)); // the line in the GPU section comes later and wins
        assert_eq!(s.ane_w, Some(0.0));
        assert_eq!(s.gpu_util, Some(99.12));
        assert!(!s.throttled);
        assert_eq!(s.clusters.get("P0"), Some(&2033.0));
        assert_eq!(s.clusters.get("P1"), Some(&1708.0));
        assert_eq!(s.clusters.get("S"), Some(&4290.0));
        // CPU 0–5 → P0, 6–11 → P1, 12–17 → S
        assert_eq!(s.cpu_cluster.len(), 18);
        assert_eq!(s.cpu_cluster[&0], "P0");
        assert_eq!(s.cpu_cluster[&11], "P1");
        assert_eq!(s.cpu_cluster[&12], "S");
        // Topology: indexes 0–11 are Performance (perflevel1), 12–17 are Super (perflevel0).
        let t = types(&[("P", 12, 1), ("S", 6, 0)]);
        assert_eq!(level_freq(&t, &s, 0), Some(4290.0));
        assert_eq!(level_freq(&t, &s, 1), Some(2033.0)); // the higher of P0 / P1
        assert_eq!(level_freq(&t, &s, 2), None);
    }

    #[test]
    fn line_shapes_across_chips_and_macos_versions() {
        // The line shapes follow publicly posted powermetrics output (the values are made up).
        // M1 / macOS 12: extra "X-Cluster Power", "DRAM Power" and "Package Power" lines, no "Combined Power",
        // and the idle line precedes the active line.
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

        // M3 Max / M2 Pro: extra "Online" and "down residency" lines; Pro / Max have three clusters, E + P0 + P1.
        let s = feed("E-Cluster Online: 100%\nE-Cluster HW active frequency: 1100 MHz\nE-Cluster down residency:   0.00%\n\
            CPU 0 frequency: 1090 MHz\nCPU 0 down residency:   0.00%\nCPU 1 frequency: 1090 MHz\nCPU 2 frequency: 1090 MHz\nCPU 3 frequency: 1090 MHz\n\
            P0-Cluster Online: 100%\nP0-Cluster HW active frequency: 3000 MHz\nCPU 4 frequency: 3000 MHz\nCPU 5 frequency: 3000 MHz\n\
            P1-Cluster HW active frequency: 3600 MHz\nCPU 6 frequency: 3600 MHz\nCPU 7 frequency: 3600 MHz\n");
        assert_eq!((level_freq(&m1, &s, 0), level_freq(&m1, &s, 1)), (Some(3600.0), Some(1100.0)));

        // M1 / M2 Ultra: six clusters E0, P0, P1, E1, P2, P3; the E cores are CPUs 0–1 and 10–11.
        let s = feed("E0-Cluster HW active frequency: 1000 MHz\nCPU 0 frequency: 1000 MHz\nCPU 1 frequency: 1000 MHz\n\
            P0-Cluster HW active frequency: 2000 MHz\nCPU 2 frequency: 1 MHz\nCPU 3 frequency: 1 MHz\nCPU 4 frequency: 1 MHz\nCPU 5 frequency: 1 MHz\n\
            P1-Cluster HW active frequency: 2100 MHz\nCPU 6 frequency: 1 MHz\nCPU 7 frequency: 1 MHz\nCPU 8 frequency: 1 MHz\nCPU 9 frequency: 1 MHz\n\
            E1-Cluster HW active frequency: 1300 MHz\nCPU 10 frequency: 1300 MHz\nCPU 11 frequency: 1300 MHz\n\
            P2-Cluster HW active frequency: 3100 MHz\nCPU 12 frequency: 1 MHz\nCPU 13 frequency: 1 MHz\nCPU 14 frequency: 1 MHz\nCPU 15 frequency: 1 MHz\n\
            P3-Cluster HW active frequency: 2900 MHz\nCPU 16 frequency: 1 MHz\nCPU 17 frequency: 1 MHz\nCPU 18 frequency: 1 MHz\nCPU 19 frequency: 1 MHz\n");
        let ultra = types(&[("E", 2, 1), ("P", 8, 0), ("E", 2, 1), ("P", 8, 0)]);
        assert_eq!(s.clusters.len(), 6);
        assert_eq!((level_freq(&ultra, &s, 0), level_freq(&ultra, &s, 1)), (Some(3100.0), Some(1300.0)));

        // Base M5: the cluster names are E + P on macOS 26.0 / 26.1 and E + S from 26.4; the sysctl name is Super.
        // Both must map to the S level, through the "CPU n" lines and not through the first letter.
        let m5 = types(&[("E", 6, 1), ("S", 4, 0)]);
        for fast in ["P", "S"] {
            let s = feed(&format!("E-Cluster HW active frequency: 1200 MHz\nCPU 0 frequency: 1 MHz\nCPU 5 frequency: 1 MHz\n\
                {fast}-Cluster HW active frequency: 4100 MHz\nCPU 6 frequency: 1 MHz\nCPU 9 frequency: 1 MHz\n"));
            assert_eq!((level_freq(&m5, &s, 0), level_freq(&m5, &s, 1)), (Some(4100.0), Some(1200.0)), "{fast}-Cluster");
        }
        // M5 Pro / Max at launch reportedly used M0 / M1 + P, where "P" is the Super cores.
        let m5max = types(&[("P", 12, 1), ("S", 6, 0)]);
        let s = feed("M0-Cluster HW active frequency: 2000 MHz\nCPU 0 frequency: 1 MHz\nM1-Cluster HW active frequency: 1700 MHz\nCPU 6 frequency: 1 MHz\n\
            P-Cluster HW active frequency: 4300 MHz\nCPU 12 frequency: 1 MHz\n");
        assert_eq!((level_freq(&m5max, &s, 0), level_freq(&m5max, &s, 1)), (Some(4300.0), Some(2000.0)));

        // M6, three levels: E 0–5, S 6–7, P 8–11. No text sample is public; the cluster names are assumed from
        // the earlier generations.
        let m6 = types(&[("E", 6, 2), ("S", 2, 0), ("P", 4, 1)]);
        let s = feed("E-Cluster HW active frequency: 1500 MHz\nCPU 0 frequency: 1 MHz\n\
            S-Cluster HW active frequency: 4200 MHz\nCPU 6 frequency: 1 MHz\nP-Cluster HW active frequency: 3100 MHz\nCPU 8 frequency: 1 MHz\n");
        assert_eq!((level_freq(&m6, &s, 0), level_freq(&m6, &s, 1), level_freq(&m6, &s, 2)), (Some(4200.0), Some(3100.0), Some(1500.0)));
    }

    #[test]
    fn real_base_chip_block_on_macos_14() {
        // Publicly posted output (Mac14,2, macOS 14.4 / 23E214, a comment on philipturner/applegpuinfo#6), cut
        // down to the processor and GPU sections. The base M2 has the same two clusters as the M1 (E + P, 4 cores
        // each) and the same output shape; this is the closest real sample to "M1 + macOS 14". The three lines of
        // each CPU come in the order frequency → active residency → idle residency.
        let s = feed(include_str!("fixtures/powermetrics_m2_macos14.txt"));
        assert_eq!((s.cpu_w, s.gpu_w, s.ane_w), (Some(0.79), Some(0.004), Some(0.0)));
        assert_eq!(s.gpu_util, Some(7.15)); // the later idle residency line must not change it
        assert!(!s.throttled);
        assert_eq!(s.clusters.get("E"), Some(&1053.0));
        assert_eq!(s.clusters.get("P"), Some(&831.0));
        assert_eq!(s.clusters.len(), 2);
        assert_eq!(s.cpu_cluster.len(), 8);
        assert_eq!((s.cpu_cluster[&0].as_str(), s.cpu_cluster[&3].as_str()), ("E", "E"));
        assert_eq!((s.cpu_cluster[&4].as_str(), s.cpu_cluster[&7].as_str()), ("P", "P"));
        // M1 / base M2 topology: CPUs 0–3 are E (perflevel1), 4–7 are P (perflevel0).
        let t = types(&[("E", 4, 1), ("P", 4, 0)]);
        assert_eq!((level_freq(&t, &s, 0), level_freq(&t, &s, 1)), (Some(831.0), Some(1053.0)));
    }

    #[test]
    fn sampler_list_from_help_text() {
        // This section of `powermetrics --help` on this machine (macOS 27.2). A copy posted publicly in December
        // 2023 (laixintao/mactop#1) lists the same ten names; its ane_power description lacks "dedicated rail".
        let help = "    SIGINT/SIGTERM/SIGHUP   stop sampling and exit\n\n\
            The following samplers are supported by --samplers:\n\n\
            \x20   tasks             per task cpu usage and wakeup stats\n\
            \x20   battery           battery and backlight info\n\
            \x20   network           network usage info\n\
            \x20   disk              disk usage info\n\
            \x20   interrupts        interrupt distribution\n\
            \x20   cpu_power         cpu power and frequency info\n\
            \x20   thermal           thermal pressure notifications\n\
            \x20   sfi               selective forced idle information\n\
            \x20   gpu_power         gpu power and frequency info\n\
            \x20   ane_power         dedicated rail ane power and frequency info\n\n\
            and the following sampler groups are supported by --samplers:\n\n\
            \x20   all           tasks,battery,network,disk,interrupts,cpu_power,thermal,sfi,gpu_power,ane_power\n";
        assert_eq!(
            samplers_in_help(help),
            ["tasks", "battery", "network", "disk", "interrupts", "cpu_power", "thermal", "sfi", "gpu_power", "ane_power"]
        );
        assert!(samplers_in_help("usage: something else").is_empty());
    }

    #[test]
    fn gpu_utilisation_across_wordings() {
        // macOS 13.4 (Mac13,1 / 22F82, output posted in ultralytics/ultralytics#2854): no "HW".
        let s = feed("*** Sampled system activity (Sat Jul 15 09:25:35 2023 -0500) (503.21ms elapsed) ***\n\
            **** GPU usage ****\n\
            GPU active frequency: 1197 MHz\n\
            GPU active residency:  70.74% (389 MHz: .47% 486 MHz:   0% 648 MHz: 5.0% 778 MHz: 2.0% 972 MHz: 6.9% 1296 MHz:  56%)\n\
            GPU requested frequency: (389 MHz:   0% 486 MHz:   0% 648 MHz: 4.9% 778 MHz: 3.5% 972 MHz: 5.0% 1296 MHz:  57%)\n\
            GPU idle residency:  29.26%\n\
            GPU Power: 12802 mW\n");
        assert_eq!(s.gpu_util, Some(70.74));
        assert_eq!(s.gpu_w, Some(12.802));
        // Only an idle line (an unknown wording): derive 100 − idle.
        let mut s = feed("*** Sampled system activity ***\nGPU idle residency:  92.85%\nGPU Power: 4 mW\n");
        assert_eq!(s.gpu_util, Some(7.15));
        // The next sample block has an active line: it wins, and the idle line no longer overrides it.
        for l in ["*** Sampled system activity ***", "GPU HW active residency:  13.05% (338 MHz:  13%)", "GPU idle residency:  86.95%"] {
            parse_line(&mut s, l);
        }
        assert_eq!(s.gpu_util, Some(13.05));
        // The idle residency lines of clusters and single CPUs are not about the GPU.
        let before = s.gpu_util;
        parse_line(&mut s, "*** Sampled system activity ***");
        parse_line(&mut s, "E-Cluster idle residency:  42.15%");
        parse_line(&mut s, "CPU 0 idle residency:  83.44%");
        assert_eq!(s.gpu_util, before);
    }

    #[test]
    fn cluster_frequency_follows_cpu_indices_not_names() {
        // Cluster names that do not match the core type labels are fine: the "CPU n" lines decide.
        let s = feed("X0-Cluster HW active frequency: 1000 MHz\nCPU 0 frequency: 990 MHz\nCPU 1 frequency: 990 MHz\n\
                      Y-Cluster HW active frequency: 3000 MHz\nCPU 2 frequency: 2990 MHz\nCPU 3 frequency: 2990 MHz\n");
        let t = types(&[("E", 2, 1), ("P", 2, 0)]);
        assert_eq!(level_freq(&t, &s, 0), Some(3000.0));
        assert_eq!(level_freq(&t, &s, 1), Some(1000.0));
        // No "CPU n" lines: fall back to cluster letter = label.
        let s = feed("E-Cluster HW active frequency: 1100 MHz\nP-Cluster HW active frequency: 3200 MHz\n");
        assert!(s.cpu_cluster.is_empty());
        assert_eq!(level_freq(&t, &s, 0), Some(3200.0));
        assert_eq!(level_freq(&t, &s, 1), Some(1100.0));
        // Lines such as "CPU n active residency" do not count.
        assert_eq!(cpu_index("cpu 3 active residency:  12.00%"), None);
        assert_eq!(cpu_index("cpu power: 3233 mw"), None);
        assert_eq!(cpu_index("cpu 17 frequency: 4607 mhz"), Some(17));
    }

    #[test]
    fn parses_other_cluster_names_and_units() {
        let mut s = PowerState::default();
        // No E cores: an S cluster and a P cluster must not be taken as P/E.
        assert!(parse_line(&mut s, "S-Cluster HW active frequency: 4100 MHz"));
        assert!(parse_line(&mut s, "P0-Cluster HW active frequency: 2900 MHz"));
        assert_eq!(s.cluster_freq.get(&'S'), Some(&4100.0));
        assert_eq!(s.cluster_freq.get(&'P'), Some(&2900.0));
        assert_eq!(s.cluster_freq.get(&'E'), None);
        // The unit is read from the line.
        assert!(parse_line(&mut s, "CPU Power: 12.5 W"));
        assert_eq!(s.cpu_w, Some(12.5));
        assert!(parse_line(&mut s, "GPU Power: 2500 mW"));
        assert_eq!(s.gpu_w, Some(2.5));
        // A cluster power line is not the total CPU power.
        let before = s.cpu_w;
        parse_line(&mut s, "S-Cluster Power: 900 mW");
        assert_eq!(s.cpu_w, before);
    }
}