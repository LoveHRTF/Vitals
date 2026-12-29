//! vitalsd CLI。模式：
//!   vitalsd                        内嵌服务（127.0.0.1:8787）
//!   vitalsd --serve [--port P] [--lan] [--bind ADDR] [--token T] [--hub-url URL]
//!   vitalsd --hub [--port P]       多 Mac 聚合 hub
//!   vitalsd --agent <url> [--agent-token T] [--host-id ID]
//!   vitalsd --install-service [--lan] / --uninstall-service
//!   vitalsd --token                打印当前 token

fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "vitalsd=info,warn".into()),
        )
        .init();

    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut mode = "serve";
    let mut port: u16 = 0;
    let mut lan = false;
    let mut bind: Option<String> = None;
    let mut token: Option<String> = None;
    let mut agent_url: Option<String> = None;
    let mut host_id: Option<String> = None;
    let mut hub_url: Option<String> = None;
    let mut seed_days: i64 = 30;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--serve" => mode = "serve",
            "--hub" => mode = "hub",
            "--agent" => {
                mode = "agent";
                agent_url = args.get(i + 1).cloned();
                i += 1;
            }
            "--install-service" => mode = "install",
            "--uninstall-service" => mode = "uninstall",
            "--token" => mode = "print-token",
            "--port" => {
                port = args.get(i + 1).and_then(|s| s.parse().ok()).unwrap_or(8787);
                i += 1;
            }
            "--lan" => lan = true,
            "--bind" => {
                bind = args.get(i + 1).cloned();
                i += 1;
            }
            "--token-value" => {
                token = args.get(i + 1).cloned();
                i += 1;
            }
            "--agent-token" => {
                token = args.get(i + 1).cloned();
                i += 1;
            }
            "--host-id" => {
                host_id = args.get(i + 1).cloned();
                i += 1;
            }
            "--hub-url" => {
                hub_url = args.get(i + 1).cloned();
                i += 1;
            }
            "--compact" => mode = "compact",
            "--probe-hid" => mode = "probe-hid",
            "--probe" => mode = "probe",
            "--seed-fixture" => {
                // 合成历史数据（TEST-PLAN §2）：--seed-fixture 60d
                let spec = args.get(i + 1).cloned().unwrap_or_else(|| "30d".into());
                let days: i64 = spec.trim_end_matches('d').parse().unwrap_or(30);
                mode = "seed";
                seed_days = days.max(1);
                i += 1;
            }
            other => {
                eprintln!("unknown arg: {}", other);
                std::process::exit(2);
            }
        }
        i += 1;
    }

    match mode {
        "serve" => {
            let opts = vitalsd::ServeOpts {
                port: if port == 0 { 8787 } else { port },
                lan,
                bind,
                token,
                hub_url,
            };
            vitalsd::run_serve(opts)
        }
        "hub" => vitalsd::run_hub(if port == 0 { 8788 } else { port }),
        "agent" => {
            let url = agent_url.ok_or_else(|| anyhow::anyhow!("--agent needs a url"))?;
            vitalsd::run_agent(url, token, host_id, port)
        }
        "install" => {
            vitalsd::service::install(lan)?;
            println!("LaunchAgent installed: ~/Library/LaunchAgents/dev.vitals.server.plist");
            Ok(())
        }
        "uninstall" => {
            vitalsd::service::uninstall()?;
            println!("LaunchAgent removed.");
            Ok(())
        }
        "print-token" => {
            let c = vitalsd::Config::load();
            println!("{}", c.token);
            Ok(())
        }
        "seed" => {
            vitalsd::seed::run_seed(seed_days)?;
            println!("seeded {}d fixture into vitals.db", seed_days);
            Ok(())
        }
        "compact" => {
            let db_path = vitalsd::app_support_dir()?.join("vitals.db");
            let db = vitalsd::store::Db::open(&db_path)?;
            let retention = vitalsd::config::Config::load().log_retention_days as i64;
            db.compact(retention)?;
            println!("compaction done (retention {}d)", retention);
            Ok(())
        }
        "probe" => {
            // 新机型排查用：核心拓扑 + HID 温度传感器分组 + SMC 键。不需要 root。
            println!("model: {}", vitalsd::ffi::mach::sysctl_str("hw.model").unwrap_or_default());
            println!("chip: {}", vitalsd::ffi::mach::sysctl_str("machdep.cpu.brand_string").unwrap_or_default());
            println!("\n=== core types (CPU index order) ===");
            for t in vitalsd::collectors::cpu::core_types() {
                println!("  {} ({}) ×{}  perflevel{}", t.label, t.name, t.count, t.level);
            }
            println!("\n=== HID temperature sensors ===");
            let mut tc = vitalsd::collectors::TempCollector::new();
            for t in tc.sample() {
                println!("  [{}] {} = {:.1}", t.group, t.name, t.temp_c);
            }
            println!("\n=== SMC ===");
            print!("{}", vitalsd::collectors::smc::probe_report());
            Ok(())
        }
        "probe-hid" => {
            use vitalsd::ffi::cf::*;
            use vitalsd::ffi::iokit::*;
            unsafe {
                let client = IOHIDEventSystemClientCreate(std::ptr::null_mut());
                if client.is_null() {
                    println!("no HID client");
                    return Ok(());
                }
                let svcs = IOHIDEventSystemClientCopyServices(client);
                if svcs.is_null() {
                    println!("no services");
                    return Ok(());
                }
                let n = CFArrayGetCount(svcs);
                println!("total HID services: {}", n);
                for i in 0..n {
                    let svc = CFArrayGetValueAtIndex(svcs, i);
                    if svc.is_null() { continue; }
                    let mut row = String::new();
                    for prop in ["Product", "Transport", "PrimaryUsage", "PrimaryUsagePage", "VendorID"] {
                        let k = cfstr(prop);
                        let p = IOHIDServiceClientCopyProperty(svc, k);
                        CFRelease(k);
                        if !p.is_null() {
                            let val = if prop == "PrimaryUsage" || prop == "PrimaryUsagePage" || prop == "VendorID" {
                                let mut v: i64 = 0;
                                CFNumberGetValue(p, 3, &mut v as *mut i64 as *mut libc::c_void);
                                format!("0x{:x}", v)
                            } else {
                                let s = cf_to_string(p);
                                s
                            };
                            CFRelease(p);
                            row.push_str(&format!("{}={} ", prop, val));
                        }
                    }
                    println!("[{}] {}", i, row);
                }
                CFRelease(svcs);
            }
            println!("\n=== SMC probe ===");
            print!("{}", vitalsd::collectors::smc::probe_report());
            println!("\n=== IOReport fan probe ===");
            print!("{}", unsafe { vitalsd::collectors::smc::probe_ioreport_fan() });
            Ok(())
        }
        _ => Ok(()),
    }
}