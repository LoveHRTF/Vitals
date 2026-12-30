//! vitals-helper — root LaunchDaemon（DESIGN「特权助手」，补22）。
//!
//! 以 root 身份跑两件事，通过 unix socket `/var/run/vitals-helper.sock`（0666）广播 JSON 行：
//! 1. powermetrics 流：`--samplers cpu_power,gpu_power,ane_power -i 1000` 逐行 `{"pm":"..."}`；
//! 2. SMC：风扇 `{"type":"fans","fans":[…]}` 与板级功率 `{"type":"pwr","board_w":w}`，各 1s。
//!    主进程现在自己也能读 SMC（用户态可读），这两路广播只是它读不到时的后备。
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

// ---- SMC（实现在 lib：vitalsd::collectors::smc，80 字节协议；主进程用的是同一份）----
use vitalsd::collectors::smc::{read_board_power, read_fans, Smc};

/// 每线程长期持有一条 SMC 连接（不要每 tick 重开：连接泄漏会让内核 SMC client 饱和后全 hang）
fn smc_conn(slot: &mut Option<Smc>) -> Option<&mut Smc> {
    if slot.is_none() {
        *slot = Smc::open();
    }
    slot.as_mut()
}

fn try_smc_fans(clients: &Clients, slot: &mut Option<Smc>) {
    let Some(smc) = smc_conn(slot) else { return };
    // Some(空) = FNum 0 = 无风扇机型，也要广播（让客户端知道是"没有风扇"而不是"没读到"）
    if let Some(fans) = read_fans(smc) {
        let list: Vec<serde_json::Value> = fans
            .iter()
            .map(|f| serde_json::json!({ "name": f.name, "rpm": f.rpm, "inferred": false }))
            .collect();
        broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "fans", "fans": list })));
    }
}

/// 板级整机功率（SMC PSTR，缺省回落 PDTR），1s 广播 {"type":"pwr","board_w"}
fn smc_board_pwr(clients: &Clients, slot: &mut Option<Smc>) {
    let Some(smc) = smc_conn(slot) else { return };
    if let Some(w) = read_board_power(smc) {
        broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "pwr", "board_w": w })));
    }
}

fn spawn_powermetrics(clients: &Clients) {
    let clients = clients.clone();
    std::thread::spawn(move || {
        // 有的系统版本 / 机型不认某个采样器，powermetrics 会直接报错退出。
        // 一启动就退出（没出过一行）时换下一组采样器再试，并把它的报错写进日志。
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
    // `vitals-helper --probe`：打印整机诊断后退出（不绑 socket，不需要 root）——机型、HID 温度传感器、
    // SMC、每块盘的 diskutil / 访达口径可用空间、powermetrics 支持的采样器（sudo 下再加一段实测）。
    // 随 App 一起分发，别的机器上传感器不全 / 容量不对时让用户跑这一条。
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
                        // 补26：别设 nonblocking——broadcast 用同步 write_all，nonblocking 下客户端
                        // 内核缓冲一满就 WouldBlock → 客户端被静默踢掉（功耗冻住盲窗的根因）。
                        // 阻塞写：慢客户端只拖慢广播，不被丢弃。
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
                // 补27d：SMC 读通后 5s 是补22 死路时期的重试遗留值；一轮 4 key×两遍 struct call 毫秒级，跟功耗对齐 1s
                std::thread::sleep(Duration::from_secs(1));
            }
        });
    }
    // 主线程睡死（launchd KeepAlive 管生命周期）
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}