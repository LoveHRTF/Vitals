//! Advertises `_vitals._tcp` over mDNS/Bonjour while LAN access is on.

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
    let ip = std::net::IpAddr::V4(std::net::Ipv4Addr::from(local_ip().unwrap_or([127, 0, 0, 1])));
    // The target is always vitals.local: that is the name the About page promises, whatever the machine's hostname is.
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

fn local_ip() -> Option<[u8; 4]> {
    // `connect` on a UDP socket sends no packet; it only selects the outbound local address.
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v4) => Some(v4.octets()),
        _ => None,
    }
}