//! Wi-Fi 链路信息（FEATURE-ROADMAP R2.3 #15）：CoreWLAN CWWiFiClient，objc 裸 msg_send。
//! macOS 14+ SSID 需定位权限；无权限时 ssid=None（RSSI/速率/信道仍可读，实测 en0 可用）。
//! 5s 慢 tick（链路信息变化慢）。

use std::time::{Duration, Instant};

use libc::{c_char, c_void};

use crate::types::WifiInfo;

const RESCAN: Duration = Duration::from_secs(5);

extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend(receiver: *mut c_void, selector: *mut c_void, ...) -> isize;
}

pub struct WifiCollector {
    cached: Option<WifiInfo>,
    last: Option<Instant>,
    corewlan: bool,
}

impl WifiCollector {
    pub fn new() -> Self {
        // CoreWLAN 类存在性探测（framework 静态链接进二进制，恒可用；保留标志位以防降级）
        let ok = unsafe { !objc_getClass(b"CWWiFiClient\0".as_ptr() as *const c_char).is_null() };
        Self { cached: None, last: None, corewlan: ok }
    }

    pub fn sample(&mut self) -> Option<WifiInfo> {
        let need = match self.last {
            None => true,
            Some(t) => t.elapsed() >= RESCAN,
        };
        if need {
            self.cached = self.read();
            self.last = Some(Instant::now());
        }
        self.cached.clone()
    }

    fn read(&self) -> Option<WifiInfo> {
        if !self.corewlan {
            return None;
        }
        // 对象返回值统一转 *mut c_void（objc_msgSend 声明返回 isize）
        unsafe fn send(receiver: *mut c_void, name: &[u8]) -> *mut c_void {
            let sel = sel_registerName(name.as_ptr() as *const c_char);
            objc_msgSend(receiver, sel) as *mut c_void
        }
        let trace = std::env::var("VITALS_TRACE").is_ok();
        unsafe {
            let cls = objc_getClass(b"CWWiFiClient\0".as_ptr() as *const c_char);
            if trace { eprintln!("[wifi] cls={:p}", cls); }
            if cls.is_null() {
                return None;
            }
            let client = send(cls, b"sharedWiFiClient\0");
            if trace { eprintln!("[wifi] client={:p}", client); }
            if client.is_null() {
                return None;
            }
            // interfaces() -> NSArray<CWWiFiInterface*>
            let ifaces = send(client, b"interfaces\0");
            if trace { eprintln!("[wifi] ifaces={:p}", ifaces); }
            if ifaces.is_null() {
                return None;
            }
            let first = send(ifaces, b"firstObject\0");
            if trace { eprintln!("[wifi] first={:p}", first); }
            if first.is_null() {
                return None;
            }
            // ssid -> NSString*（可能 nil：无定位权限 → 空串）
            let ssid_ptr = send(first, b"ssid\0");
            if trace { eprintln!("[wifi] ssid={:p}", ssid_ptr); }
            let ssid = if ssid_ptr.is_null() {
                String::new()
            } else {
                let cstr = send(ssid_ptr, b"UTF8String\0") as *const c_char;
                if cstr.is_null() {
                    String::new()
                } else {
                    std::ffi::CStr::from_ptr(cstr).to_string_lossy().into_owned()
                }
            };
            // rssiValue -> NSInteger（整数返回，isize 直读）
            if trace { eprintln!("[wifi] rssi…"); }
            let rssi = objc_msgSend(first, sel_registerName(b"rssiValue\0".as_ptr() as *const c_char));
            if rssi == 0 {
                return None; // 无接口/未连接
            }
            // transmitRate -> double：arm64 浮点返回在 d0，isize 读法会拿垃圾 → 同符号 transmute 成 f64 返回
            if trace { eprintln!("[wifi] txrate…"); }
            let txrate: f64 = {
                let addr = objc_msgSend as *const ();
                let f: extern "C" fn(*mut c_void, *mut c_void, ...) -> f64 = std::mem::transmute(addr);
                f(first, sel_registerName(b"transmitRate\0".as_ptr() as *const c_char))
            };
            // wlanChannel -> CWChannel*，channelNumber -> NSInteger
            if trace { eprintln!("[wifi] chan…"); }
            let chan = send(first, b"wlanChannel\0");
            let channel = if chan.is_null() {
                None
            } else {
                let c = objc_msgSend(chan, sel_registerName(b"channelNumber\0".as_ptr() as *const c_char));
                if c <= 0 {
                    None
                } else {
                    Some(c as f64)
                }
            };
            Some(WifiInfo {
                ssid,
                rssi: Some(rssi as f64),
                tx_rate_mbps: if txrate > 0.0 { Some(txrate) } else { None },
                channel,
            })
        }
    }
}