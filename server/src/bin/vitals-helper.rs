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

// ---- IOKit / SMC ----
fn fourcc(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | (s[3] as u32)
}

/// AppleSMCClient 实际 ABI（80B Message，**非** Stats 的 84B SMCKeyData_t）：
/// key@0(LE u32)、version[6]@4、limits[4]@12、info{size@28,type@32,attr@36}、
/// result@40、status@41、command@42、index@44、bytes@48。
/// 与 Stats 的差异：Stats 在 keyInfo 后多一个 padding:UInt16，把 result 推到 42、command(data8) 推到 44、
/// bytes 推到 52、总长 84；真实客户端 command 在 42、result 在 40、bytes 在 48、总长 80。
/// Stats 布局在 macOS 27 上返回 0xE00002C2（invalid argument）。
/// 两步：command=9 GET_KEY_INFO 取 info.size/type，command=5 READ_BYTES 取值（info 回填进请求）。
fn smc_read_key(conn: u32, key: &[u8; 4]) -> Option<(u32, u32, [u8; 32])> {
    use vitalsd::ffi::iokit::IOConnectCallStructMethod;
    let ki = fourcc(key);
    let mut req = [0u8; 80];
    req[0..4].copy_from_slice(&ki.to_le_bytes());
    let mut info_size: u32 = 0;
    let mut info_type: u32 = 0;
    for (pass, command) in [9u8, 5].into_iter().enumerate() {
        req[42] = command; // GET_KEY_INFO=9, READ_BYTES=5
        let mut reply = [0u8; 80];
        let mut len = 80usize;
        let kr = unsafe {
            IOConnectCallStructMethod(conn, 2, req.as_ptr().cast(), 80, reply.as_mut_ptr().cast(), &mut len)
        };
        if kr != 0 || len != 80 || reply[40] != 0 {
            return None; // reply.result != 0（含 0x84 key 不存在）
        }
        if pass == 0 {
            info_size = u32::from_le_bytes([reply[28], reply[29], reply[30], reply[31]]);
            info_type = u32::from_le_bytes([reply[32], reply[33], reply[34], reply[35]]);
            if info_size == 0 || info_size > 32 {
                return None;
            }
            req[28..32].copy_from_slice(&info_size.to_le_bytes());
            req[32..36].copy_from_slice(&info_type.to_le_bytes());
        } else {
            let mut bytes = [0u8; 32];
            bytes[..info_size as usize].copy_from_slice(&reply[48..48 + info_size as usize]);
            return Some((info_size, info_type, bytes));
        }
    }
    None
}

fn smc_decode(dtype: u32, bytes: &[u8]) -> Option<f64> {
    let t = dtype.to_be_bytes(); // 4-char 大端，如 "flt "
    let b0 = bytes[0];
    let b1 = *bytes.get(1).unwrap_or(&0);
    if t == *b"flt " {
        Some(f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64)
    } else if t == *b"ui8 " {
        Some(b0 as f64)
    } else if t == *b"ui16" {
        Some((((b0 as u16) << 8) | b1 as u16) as f64)
    } else if t == *b"ui32" {
        Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64)
    } else if t == *b"sp78" {
        Some((((b0 as u16) << 8) | b1 as u16) as f64 / 256.0)
    } else if t == *b"fpe2" || t == *b"fp2e" {
        Some((256.0 * b0 as f64 + b1 as f64) / 4.0)
    } else {
        None
    }
}

/// 补27c：AppleSMC 连接每线程持有一条、读失败不重开——之前每 tick IOServiceOpen 不 close，
/// 十几分钟泄漏上千连接后内核 SMC client 饱和，IOConnectCallStructMethod 全 hang（风扇/PSTR 停播）。
fn smc_open_conn(conn: &mut u32) -> bool {
    use vitalsd::ffi::iokit::{io_matching_services, mach_task_self, IOServiceOpen};
    if *conn != 0 {
        return true;
    }
    let svcs = io_matching_services("AppleSMC");
    if svcs.is_empty() {
        return false;
    }
    let task = unsafe { mach_task_self() };
    for &svc in &svcs {
        let mut c: u32 = 0;
        if unsafe { IOServiceOpen(svc, task, 0, &mut c) } == 0 {
            *conn = c;
            return true;
        }
    }
    false
}

fn try_smc_fans(clients: &Clients, conn: &mut u32) {
    // Stats 路径：IOServiceMatching("AppleSMC") → mach_task_self + type 0 open（probe6 证实可开，
    // 而 NULL task 在 macOS 27 上给 0xE00002C2）。
    if !smc_open_conn(conn) {
        return;
    }
    // 补29：FNum 是风扇数的权威键——0 = fanless（MacBook Air 全系），显式广播空列表，
    // 前端按硬件事实藏卡，不再靠 model 前缀猜。FNum 读不到时回落 F0Ac..F3Ac 盲探。
    let fnum = smc_read_key(*conn, &[b'F', b'N', b'u', b'm'])
        .and_then(|(_, t, b)| smc_decode(t, &b))
        .map(|v| v as u32)
        .unwrap_or(0);
    if fnum == 0 {
        broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "fans", "fans": [] })));
        return;
    }
    let mut fans = Vec::new();
    for i in 0..fnum.min(4) {
        let key: [u8; 4] = [b'F', b'0' + (i as u8), b'A', b'c'];
        if let Some((_, dtype, bytes)) = smc_read_key(*conn, &key) {
            if let Some(rpm) = smc_decode(dtype, &bytes) {
                // 0.0 是真实读数（低温零转速模式），不能滤掉——否则风扇一停转 UI 就冻结在旧值。
                if rpm >= 0.0 && rpm < 10000.0 {
                    fans.push(serde_json::json!({
                        "name": format!("Fan {}", i),
                        "rpm": rpm as u32,
                        "inferred": false
                    }));
                }
            }
        }
    }
    if fans.is_empty() {
        return;
    }
    broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "fans", "fans": fans })));
}


/// 补27：板级整机功率 = SMC PSTR（'flt '，瓦）。1s 线程广播 {"type":"pwr","board_w"}。
/// PSTR 在 macOS 27 活着（pass0 GET_KEY_INFO 回 type='flt '/size=4；pass1 READ_BYTES 数据在 data[0..4]，
/// 该遍 reply 的 size/type 字段不回传、恒 0——读数据别信那两个字段）。普通用户态即可 open。
fn smc_board_pwr(clients: &Clients, conn: &mut u32) {
    if !smc_open_conn(conn) {
        return;
    }
    let key: [u8; 4] = [b'P', b'S', b'T', b'R'];
    if let Some((_, dtype, bytes)) = smc_read_key(*conn, &key) {
        if let Some(w) = smc_decode(dtype, &bytes) {
            if w.is_finite() && w > 0.0 && w < 2000.0 {
                broadcast(clients, &format!("{}\n", serde_json::json!({ "type": "pwr", "board_w": w })));
            }
        }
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
            let mut conn: u32 = 0;
            loop {
                smc_board_pwr(&clients, &mut conn);
                std::thread::sleep(Duration::from_secs(1));
            }
        });
    }
    {
        let clients = clients.clone();
        std::thread::spawn(move || {
            let mut conn: u32 = 0;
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