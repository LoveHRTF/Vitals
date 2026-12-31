//! vitals-helper: root LaunchDaemon.
//!
//! Broadcasts newline-delimited JSON on the unix socket `/var/run/vitals-helper.sock` (0666):
//! 1. the powermetrics stream (`--samplers cpu_power,gpu_power,ane_power -i 1000`), one `{"pm":"..."}` per line;
//! 2. SMC, every 1 s: fans `{"type":"fans","fans":[…]}` and board power `{"type":"pwr","board_w":w}`.
//!    The main process can read SMC from user space itself; these two are a fallback.
//!
//! Every client gets every line. The helper only spawns powermetrics and reads SMC keys; it never runs a shell.

use std::io::{BufRead, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const SOCK: &str = "/var/run/vitals-helper.sock";

type Clients = Arc<Mutex<Vec<UnixStream>>>;

fn broadcast(clients: &Clients, line: &str) {
    let mut guard = clients.lock().unwrap();
    let mut kept: Vec<UnixStream> = Vec::with_capacity(guard.len());
    for mut s in guard.drain(..) {
        if s.write_all(line.as_bytes()).and_then(|_| s.flush()).is_ok() {
            kept.push(s);
        }
    }
    *guard = kept;
}

use vitalsd::collectors::smc::{read_board_power, read_fans, Smc};

/// One long-lived SMC connection per thread. Reopening it every tick leaks connections until the
/// kernel's SMC client table is full and every call hangs.
fn smc_conn(slot: &mut Option<Smc>) -> Option<&mut Smc> {
    if slot.is_none() {
        *slot = Smc::open();
    }
    slot.as_mut()
}

fn try_smc_fans(clients: &Clients, slot: &mut Option<Smc>) {
    let Some(smc) = smc_conn(slot) else { return };
    // Some(empty) means FNum = 0 (a fanless model): still broadcast it, so clients can tell "no fans" from "not read".
    if let Some(fans) = read_fans(smc) {
        let list: Vec<serde_json::Value> = fans
            .iter()
            .map(|f| serde_json::json!({ "name": f.name, "rpm": f.rpm, "inferred": false }))
            .collect();
        broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "fans", "fans": list })));
    }
}

fn smc_board_pwr(clients: &Clients, slot: &mut Option<Smc>) {
    let Some(smc) = smc_conn(slot) else { return };
    if let Some(w) = read_board_power(smc) {
        broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "pwr", "board_w": w })));
    }
}

fn spawn_powermetrics(clients: &Clients) {
    let clients = clients.clone();
    std::thread::spawn(move || {
        // Some OS versions and models reject a sampler, and powermetrics then exits with an error.
        // If it exits at once without printing a line, retry with the next sampler set.
        const SAMPLERS: [&str; 2] = ["cpu_power,gpu_power,ane_power", "cpu_power,gpu_power"];
        let mut which = 0;
        loop {
            let started = std::time::Instant::now();
            let mut got_output = false;
            let child = std::process::Command::new("/usr/bin/powermetrics")
                .args(["--samplers", SAMPLERS[which], "-i", "1000", "-n", "999999999"])
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn();
            let mut child = match child {
                Ok(c) => c,
                Err(_) => {
                    std::thread::sleep(Duration::from_secs(5));
                    continue;
                }
            };
            if let Some(stderr) = child.stderr.take() {
                let samplers = SAMPLERS[which];
                std::thread::spawn(move || {
                    for line in std::io::BufReader::new(stderr).lines().map_while(Result::ok).take(20) {
                        eprintln!("vitals-helper: powermetrics ({samplers}): {line}");
                    }
                });
            }
            let stdout = child.stdout.take().unwrap();
            let reader = std::io::BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        got_output = true;
                        broadcast(&clients, &format!("{}\n", serde_json::json!({ "pm": line })))
                    }
                    Err(_) => break,
                }
            }
            let status = child.wait();
            if !got_output && started.elapsed() < Duration::from_secs(3) {
                eprintln!("vitals-helper: powermetrics exited at once ({status:?}) with samplers {}; trying the other set", SAMPLERS[which]);
                which = (which + 1) % SAMPLERS.len();
            }
            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

fn main() {
    // `--probe` prints the machine diagnostic and exits. It binds no socket and needs no root.
    if std::env::args().any(|a| a == "--probe") {
        print!("{}", vitalsd::collectors::probe_report());
        return;
    }
    let _ = std::fs::remove_file(SOCK);
    let listener = match UnixListener::bind(SOCK) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("vitals-helper: bind {SOCK}: {e}");
            std::process::exit(1);
        }
    };
    let _ = std::fs::set_permissions(SOCK, std::fs::Permissions::from_mode(0o666));

    let clients: Clients = Arc::new(Mutex::new(Vec::new()));
    {
        let clients = clients.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                match stream {
                    Ok(s) => {
                        // Keep the stream blocking. broadcast uses write_all, and a non-blocking socket returns WouldBlock
                        // once the client's kernel buffer is full, which silently drops the client. With blocking writes
                        // a slow client only slows the broadcast.
                        clients.lock().unwrap().push(s);
                    }
                    Err(_) => {}
                }
            }
        });
    }
    spawn_powermetrics(&clients);
    {
        let clients = clients.clone();
        std::thread::spawn(move || {
            let mut conn: Option<Smc> = None;
            loop {
                smc_board_pwr(&clients, &mut conn);
                std::thread::sleep(Duration::from_secs(1));
            }
        });
    }
    {
        let clients = clients.clone();
        std::thread::spawn(move || {
            let mut conn: Option<Smc> = None;
            loop {
                try_smc_fans(&clients, &mut conn);
                std::thread::sleep(Duration::from_secs(1));
            }
        });
    }
    // Park the main thread; launchd KeepAlive owns the process lifetime.
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}