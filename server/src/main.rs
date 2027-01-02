//! vitalsd command line:
//!   vitalsd                        serve on 127.0.0.1:8787
//!   vitalsd --serve [--port P] [--lan] [--bind ADDR] [--token-value T] [--require-token]
//!   vitalsd --install-service [--lan] / --uninstall-service
//!   vitalsd --token                print the access tokens, one per line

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
    let mut require_token = false;
    let mut seed_days: i64 = 30;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--serve" => mode = "serve",
            "--install-service" => mode = "install",
            "--uninstall-service" => mode = "uninstall",
            "--token" => mode = "print-token",
            "--port" => {
                port = args.get(i + 1).and_then(|s| s.parse().ok()).unwrap_or(8787);
                i += 1;
            }
            "--lan" => lan = true,
            "--require-token" => require_token = true,
            "--bind" => {
                bind = args.get(i + 1).cloned();
                i += 1;
            }
            "--token-value" => {
                token = args.get(i + 1).cloned();
                i += 1;
            }
            "--compact" => mode = "compact",
            "--probe-hid" => mode = "probe-hid",
            "--probe" => mode = "probe",
            "--seed-fixture" => {
                // e.g. `--seed-fixture 60d`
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
                require_token,
                on_state: None,
                // The server alone has no settings page; tests set this to act as the app.
                app_key: std::env::var("VITALS_APP_KEY").ok().filter(|k| !k.is_empty()),
            };
            vitalsd::run_serve(opts)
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
            // The first line is the oldest token.
            for t in &c.tokens {
                println!("{}", t.token);
            }
            if c.tokens.is_empty() {
                eprintln!("No access tokens. Generate one in Vitals, in Settings.");
            }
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
            // For diagnosing an unverified Mac model: core topology, HID temperature sensor groups, SMC keys.
            // Needs no root.
            use vitalsd::collectors::cpu;
            use vitalsd::ffi::mach::{sysctl_str, sysctl_u64};
            println!("vitalsd {} (build {})", env!("CARGO_PKG_VERSION"), vitalsd::BUILD_ID);
            println!("model: {}", sysctl_str("hw.model").unwrap_or_default());
            println!("product: {}", vitalsd::collectors::device::product_name());
            println!("chip: {}", sysctl_str("machdep.cpu.brand_string").unwrap_or_default());
            println!("macOS: {}", sysctl_str("kern.osproductversion").unwrap_or_default());
            println!("\n=== sysctl perf levels ===");
            for i in 0..sysctl_u64("hw.nperflevels").unwrap_or(0) {
                println!("  perflevel{}: {:?} ×{}", i,
                    sysctl_str(&format!("hw.perflevel{}.name", i)).unwrap_or_default(),
                    sysctl_u64(&format!("hw.perflevel{}.logicalcpu", i)).unwrap_or(0));
            }
            println!("\n=== device tree /cpus (logical-cpu-id: cluster-type) ===");
            let dt = cpu::dt_cpus();
            if dt.is_empty() {
                println!("  (none readable)");
            } else {
                println!("  {}", dt.iter().map(|c| format!("{}:{}", c.index, c.cluster_type)).collect::<Vec<_>>().join(" "));
            }
            let (types, source) = cpu::topology();
            println!("\n=== core types (CPU index order, from {}) ===", source);
            let mut start = 0;
            for t in &types {
                println!("  cpu{}-{}: {} ({}) ×{}  perflevel{}", start, start + t.count - 1, t.label, t.name, t.count, t.level);
                start += t.count;
            }
            if source != cpu::TOPOLOGY_DT {
                println!("  !! device tree topology unavailable or inconsistent with sysctl — order above is a guess");
            }
            println!("\n=== battery ===");
            let batt = vitalsd::collectors::BattCollector::new();
            match batt.sample() {
                Some(b) => println!("  present={} pct={:?} rate_w={:?}", b.present, b.pct, b.rate_w),
                None if batt.absent() => println!("  no power sources (desktop)"),
                None => println!("  !! IOPSCopyPowerSourcesInfo failed"),
            }
            println!();
            print!("{}", vitalsd::collectors::probe_report());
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