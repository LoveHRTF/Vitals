//! Network: getifaddrs deltas. The macOS if_data counters are 32-bit (ifi_ibytes@40 / ifi_obytes@44);
//! a wrapping_sub delta at the 1 Hz tick is exact as long as an interface moves less than 4 GB per tick.

use std::collections::BTreeMap;

use crate::types::IfaceMetrics;

#[repr(C)]
struct IfAddrs {
    ifa_next: *mut IfAddrs,
    ifa_name: *const libc::c_char,
    ifa_flags: u32,
    ifa_addr: *mut libc::sockaddr,
    ifa_netmask: *mut libc::sockaddr,
    ifa_dstaddr: *mut libc::sockaddr,
    ifa_data: *mut libc::c_void,
}

// struct if_data (net/if_var.h); 32-bit counter layout as observed on macOS 27:
// mtu@8 baudrate@16 ipackets@20 ierrors@24 opackets@28 oerrors@32 collisions@36
// ibytes@40 obytes@44 imcasts@48 omcasts@52 iqdrops@56
const IF_DATA_IERRORS_OFF: usize = 24;
const IF_DATA_OERRORS_OFF: usize = 32;
const IF_DATA_COLLISIONS_OFF: usize = 36;
const IF_DATA_IBYTES_OFF: usize = 40;
const IF_DATA_OBYTES_OFF: usize = 44;
const IF_DATA_IQDROPS_OFF: usize = 56;

/// Cumulative per-interface counters; they wrap at u32.
#[derive(Clone, Copy)]
struct Counters {
    ib: u32,
    ob: u32,
    ie: u32,
    oe: u32,
    iq: u32,
    col: u32,
}

extern "C" {
    fn getifaddrs(ifap: *mut *mut IfAddrs) -> libc::c_int;
    fn freeifaddrs(ifa: *mut IfAddrs);
}

pub struct NetCollector {
    prev: BTreeMap<String, Counters>,
    tcp_cache: u32,
    tcp_last: Option<std::time::Instant>,
}

impl NetCollector {
    pub fn new() -> Self {
        Self { prev: BTreeMap::new(), tcp_cache: 0, tcp_last: None }
    }

    /// Number of ESTABLISHED TCP connections, from `lsof -iTCP -sTCP:ESTABLISHED`, cached for 10 s.
    /// On macOS 27 netstat prints an empty TCP table when stdout is not a tty, so lsof is used instead.
    /// lsof sees sockets from the user-process side, so the count is slightly below the kernel table.
    pub fn tcp_established(&mut self) -> u32 {
        let need = match self.tcp_last {
            None => true,
            Some(t) => t.elapsed() >= std::time::Duration::from_secs(10),
        };
        if need {
            self.tcp_last = Some(std::time::Instant::now());
            if let Ok(out) = std::process::Command::new("/usr/sbin/lsof")
                .args(["-nP", "-iTCP", "-sTCP:ESTABLISHED"])
                .output()
            {
                let text = String::from_utf8_lossy(&out.stdout);
                // The first line is the header.
                self.tcp_cache = text.lines().skip(1).filter(|l| l.contains("(ESTABLISHED)")).count() as u32;
            }
        }
        self.tcp_cache
    }

    pub fn sample(&mut self, dt: f64) -> BTreeMap<String, IfaceMetrics> {
        let mut out = BTreeMap::new();
        unsafe {
            let mut head: *mut IfAddrs = std::ptr::null_mut();
            if getifaddrs(&mut head) != 0 {
                return out;
            }
            let mut cur = head;
            while !cur.is_null() {
                let next = (*cur).ifa_next;
                if !(*cur).ifa_name.is_null() {
                    let name = std::ffi::CStr::from_ptr((*cur).ifa_name).to_string_lossy().into_owned();
                    // Skip lo0 and the virtual interfaces. Every other interface is reported, even with no traffic.
                    let virtual_prefixes = ["utun", "anpi", "gif", "stf", "pktap", "llw", "nan", "awdl", "bridge", "ap", "en"];
                    let is_virtual = virtual_prefixes.iter().any(|p| name.starts_with(p)) && !name.starts_with("en");
                    if name != "lo0" && !is_virtual {
                        let data = (*cur).ifa_data;
                        if !data.is_null() {
                            let cur_c = Counters {
                                ib: *(data.add(IF_DATA_IBYTES_OFF) as *const u32),
                                ob: *(data.add(IF_DATA_OBYTES_OFF) as *const u32),
                                ie: *(data.add(IF_DATA_IERRORS_OFF) as *const u32),
                                oe: *(data.add(IF_DATA_OERRORS_OFF) as *const u32),
                                iq: *(data.add(IF_DATA_IQDROPS_OFF) as *const u32),
                                col: *(data.add(IF_DATA_COLLISIONS_OFF) as *const u32),
                            };
                            let (rx_mbs, tx_mbs, rx_err, tx_err, rx_drop, tx_drop) =
                                if let Some(&p) = self.prev.get(&name) {
                                    let di = cur_c.ib.wrapping_sub(p.ib) as f64;
                                    let do_ = cur_c.ob.wrapping_sub(p.ob) as f64;
                                    if dt > 0.0 {
                                        (
                                            di / dt / 1e6,
                                            do_ / dt / 1e6,
                                            cur_c.ie.wrapping_sub(p.ie) as f64 / dt,
                                            cur_c.oe.wrapping_sub(p.oe) as f64 / dt,
                                            cur_c.iq.wrapping_sub(p.iq) as f64 / dt,
                                            cur_c.col.wrapping_sub(p.col) as f64 / dt,
                                        )
                                    } else {
                                        (0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                                    }
                                } else {
                                    (0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                                };
                            self.prev.insert(name.clone(), cur_c);
                            out.insert(name, IfaceMetrics { rx_mbs, tx_mbs, rx_err_ps: rx_err, tx_err_ps: tx_err, rx_drop_ps: rx_drop, tx_drop_ps: tx_drop });
                        }
                    }
                }
                cur = next;
            }
            freeifaddrs(head);
        }
        out
    }
}