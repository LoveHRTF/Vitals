//! mDNS/Bonjour：LAN 暴露时广播 _vitals._tcp（DESIGN §5；服务名矛盾见 IMPLEMENTATION_PUZZLE P1）。

use mdns_sd::{ServiceDaemon, ServiceInfo};

pub struct MdnsHandle {
    daemon: ServiceDaemon,
    instance: String,
}

impl Drop for MdnsHandle {
    fn drop(&mut self) {
        let _ = self.daemon.unregister(&self.instance);
    }
}

pub fn register(port: u16) -> anyhow::Result<MdnsHandle> {
    let daemon = ServiceDaemon::new()?;
    // 本机 LAN IPv4（en0 优先）
    let ip = std::net::IpAddr::V4(std::net::Ipv4Addr::from(local_ip().unwrap_or([127, 0, 0, 1])));
    // target 固定 vitals.local（About 页对外承诺的就是这个名；机器 hostname 可能千奇百怪）
    let info = ServiceInfo::new(
        "_vitals._tcp.local.",
        "vitals",
        "vitals.local.",
        ip,
        port,
        std::collections::HashMap::<String, String>::new(),
    )?;
    let instance = info.get_fullname().to_string();
    daemon.register(info)?;
    Ok(MdnsHandle { daemon, instance })
}

fn hostname_lower() -> String {
    std::process::Command::new("hostname")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| {
            let s = s.trim().to_lowercase();
            s.strip_suffix(".local").unwrap_or(&s).replace(' ', "-")
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "vitals-mac".into())
}

fn local_ip() -> Option<[u8; 4]> {
    // UDP connect 到公网地址取本地出口 IP（不发包）
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v4) => Some(v4.octets()),
        _ => None,
    }
}