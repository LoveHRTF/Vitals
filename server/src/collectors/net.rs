//! 网络：getifaddrs 差分。macOS if_data 为 32 位计数器（ifi_ibytes@40 / ifi_obytes@44），
//! 1Hz tick 下 wrapping_sub 差分精确（只要单 tick 不超过 4GB/s）。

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

// struct if_data（net/if_var.h，32 位计数器版）：ibytes@40 obytes@44
const IF_DATA_IBYTES_OFF: usize = 40;
const IF_DATA_OBYTES_OFF: usize = 44;

extern "C" {
    fn getifaddrs(ifap: *mut *mut IfAddrs) -> libc::c_int;
    fn freeifaddrs(ifa: *mut IfAddrs);
}

pub struct NetCollector {
    prev: BTreeMap<String, (u32, u32)>,
}

impl NetCollector {
    pub fn new() -> Self {
        Self { prev: BTreeMap::new() }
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
                    // 过滤：lo0 + 虚拟接口（utun/anpi/gif/stf/pktap/llw/nan/awdl/bridge/ap*）；
                    // 其余接口保留，零流量也报（首 tick 无差分属正常）
                    let virtual_prefixes = ["utun", "anpi", "gif", "stf", "pktap", "llw", "nan", "awdl", "bridge", "ap", "en"];
                    let is_virtual = virtual_prefixes.iter().any(|p| name.starts_with(p)) && !name.starts_with("en");
                    if name != "lo0" && !is_virtual {
                        let data = (*cur).ifa_data;
                        if !data.is_null() {
                            let ib = *(data.add(IF_DATA_IBYTES_OFF) as *const u32);
                            let ob = *(data.add(IF_DATA_OBYTES_OFF) as *const u32);
                            let (rx_mbs, tx_mbs) = if let Some(&(pi, po)) = self.prev.get(&name) {
                                let di = ib.wrapping_sub(pi) as f64;
                                let do_ = ob.wrapping_sub(po) as f64;
                                if dt > 0.0 {
                                    (di / dt / 1e6, do_ / dt / 1e6)
                                } else {
                                    (0.0, 0.0)
                                }
                            } else {
                                (0.0, 0.0)
                            };
                            self.prev.insert(name.clone(), (ib, ob));
                            out.insert(name, IfaceMetrics { rx_mbs, tx_mbs });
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