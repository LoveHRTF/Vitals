//! vitals-helper — root LaunchDaemon（DESIGN「特权助手」，补22）。
//!
//! 以 root 身份跑两件事，通过 unix socket `/var/run/vitals-helper.sock`（0666）广播 JSON 行：
//! 1. powermetrics 流：`--samplers cpu_power,gpu_power,ane_power -i 1000` 逐行 `{"pm":"..."}`；
//! 2. SMC 风扇尝试：Generation-4 AppleSMCClient（AppleSMCKeysEndpoint/SMCEndpoint1）open +
//!    selector sweep 读 F0Ac/F1Ac/F2Ac；通 → `{"type":"fans","fans":[{name,rpm,inferred:false}]}`。
//!
//! 协议：newline-delimited JSON；客户端连上即收全量广播。攻击面最小：只 spawn powermetrics、
//! 只读 SMC key，不开 shell。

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

// ---- IOKit ----
#[repr(C)]
struct SmcKeyIn {
    key: [u8; 4],
    pad: [u8; 76],
}

fn try_smc_fans(clients: &Clients) {
    // 走 lib 的 iokit ffi（依赖边让 build.rs 的 IOKit framework 链接传播到本 bin）
    use vitalsd::ffi::iokit::{IOConnectCallStructMethod, IOServiceNameMatching, IOServiceOpen};
    let names: [&[u8]; 3] = [b"SMCEndpoint1\0", b"AppleSMC\0", b"AppleSMCKeysEndpoint\0"];
    let keys: [[u8; 4]; 3] = [*b"F0Ac", *b"F1Ac", *b"F2Ac"];
    for name in names {
        let svc = unsafe { IOServiceNameMatching(name.as_ptr() as *const i8) };
        if svc == 0 {
            continue;
        }
        let mut conn: u32 = 0;
        let kr = unsafe { IOServiceOpen(svc, 0, 0, &mut conn) };
        if kr != 0 {
            continue;
        }
        let mut rpms: Vec<u32> = Vec::new();
        for (ki, key) in keys.iter().enumerate() {
            let mut found: Option<u32> = None;
            for sel in 0..8u32 {
                let mut inp = SmcKeyIn { key: *key, pad: [0; 76] };
                let mut out = [0u8; 80];
                let mut sz: usize = 80;
                let kr2 = unsafe {
                    IOConnectCallStructMethod(
                        conn,
                        sel,
                        (&inp as *const SmcKeyIn).cast::<std::ffi::c_void>(),
                        std::mem::size_of::<SmcKeyIn>(),
                        out.as_mut_ptr().cast::<std::ffi::c_void>(),
                        &mut sz,
                    )
                };
                if kr2 != 0 {
                    continue;
                }
                // 响应里找 plausible rpm：f32 LE 或 u32 LE，0 < rpm < 8000
                for off in [8usize, 12, 16, 24] {
                    if off + 4 > sz.min(80) {
                        continue;
                    }
                    let f = f32::from_le_bytes([out[off], out[off + 1], out[off + 2], out[off + 3]]);
                    if f > 0.0 && f < 8000.0 {
                        found = Some(f as u32);
                        break;
                    }
                    let u = u32::from_le_bytes([out[off], out[off + 1], out[off + 2], out[off + 3]]);
                    if u > 0 && u < 8000 {
                        found = Some(u);
                        break;
                    }
                }
                if found.is_some() {
                    break;
                }
            }
            if let Some(r) = found {
                rpms.push(r);
            } else if ki == 0 {
                break; // 第一个 key 都读不到 → 这条路不通
            }
        }
        if rpms.is_empty() {
            continue;
        }
        let mut fans = Vec::new();
        for (i, r) in rpms.iter().enumerate() {
            fans.push(serde_json::json!({ "name": format!("Fan {}", i), "rpm": r, "inferred": false }));
        }
        broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "fans", "fans": fans })));
        return;
    }
}

fn spawn_powermetrics(clients: &Clients) {
    let clients = clients.clone();
    std::thread::spawn(move || {
        loop {
            let child = std::process::Command::new("/usr/bin/powermetrics")
                .args(["--samplers", "cpu_power,gpu_power,ane_power", "-i", "1000", "-n", "999999999"])
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .spawn();
            let mut child = match child {
                Ok(c) => c,
                Err(_) => {
                    std::thread::sleep(Duration::from_secs(5));
                    continue;
                }
            };
            let stdout = child.stdout.take().unwrap();
            let reader = std::io::BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => broadcast(&clients, &format!("{}\n", serde_json::json!({ "pm": line }))),
                    Err(_) => break,
                }
            }
            let _ = child.wait();
            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

fn main() {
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
                        let _ = s.set_nonblocking(true);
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
        std::thread::spawn(move || loop {
            try_smc_fans(&clients);
            std::thread::sleep(Duration::from_secs(5));
        });
    }
    // 主线程睡死（launchd KeepAlive 管生命周期）
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}