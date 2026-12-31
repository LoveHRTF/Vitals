//! LaunchAgent autostart: `~/Library/LaunchAgents/dev.vitals.server.plist`. Used by
//! `vitalsd --install-service` / `--uninstall-service` and by the app's autostart switch.

use std::process::Command;

const LABEL: &str = "dev.vitals.server";

fn plist_path() -> anyhow::Result<std::path::PathBuf> {
    let home = std::env::var("HOME")?;
    Ok(std::path::PathBuf::from(home).join("Library/LaunchAgents").join(format!("{}.plist", LABEL)))
}

fn exe_path() -> anyhow::Result<String> {
    let exe = std::env::current_exe()?;
    Ok(exe.to_string_lossy().into_owned())
}

fn plist_xml(exe: &str, lan: bool) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{exe}</string>
        <string>--serve</string>{lan_arg}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>StandardOutPath</key>
    <string>{home}/Library/Logs/vitalsd.out.log</string>
    <key>StandardErrorPath</key>
    <string>{home}/Library/Logs/vitalsd.err.log</string>
    <key>Nice</key>
    <integer>1</integer>
</dict>
</plist>
"#,
        label = LABEL,
        exe = exe,
        lan_arg = if lan { "\n        <string>--lan</string>" } else { "" },
        home = std::env::var("HOME").unwrap_or_else(|_| "~".into()),
    )
}

pub fn install(lan: bool) -> anyhow::Result<()> {
    let exe = exe_path()?;
    let path = plist_path()?;
    std::fs::create_dir_all(path.parent().unwrap())?;
    std::fs::write(&path, plist_xml(&exe, lan))?;
    // `bootstrap` is the current launchctl verb; fall back to the legacy `load` when it fails.
    let uid = unsafe { libc::getuid() };
    let boot = Command::new("launchctl")
        .args(["bootstrap", &format!("gui/{}", uid), path.to_str().unwrap()])
        .status();
    match boot {
        Ok(s) if s.success() => {}
        _ => {
            let _ = Command::new("launchctl")
                .args(["load", "-w", path.to_str().unwrap()])
                .status();
        }
    }
    Ok(())
}

pub fn uninstall() -> anyhow::Result<()> {
    let path = plist_path()?;
    let uid = unsafe { libc::getuid() };
    let _ = Command::new("launchctl")
        .args(["bootout", &format!("gui/{}/{}", uid, LABEL)])
        .status();
    let _ = Command::new("launchctl").args(["unload", path.to_str().unwrap()]).status();
    if path.exists() {
        std::fs::remove_file(&path)?;
    }
    Ok(())
}

pub fn is_installed() -> bool {
    plist_path().map(|p| p.exists()).unwrap_or(false)
}