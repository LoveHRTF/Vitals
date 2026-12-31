//! Wi-Fi link information: CoreWLAN CWWiFiClient through raw objc msg_send.
//! From macOS 14 the SSID needs the Location permission; without it the SSID is empty, while RSSI, rate and
//! channel stay readable. Refreshed every 5 s (link information changes slowly).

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
        // CoreWLAN is linked into the binary, so the class always exists; the flag stays as a guard.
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
        // objc_msgSend is declared to return isize; object results are cast to *mut c_void.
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
            // ssid -> NSString*; nil without the Location permission → empty string.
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
            // rssiValue -> NSInteger
            if trace { eprintln!("[wifi] rssi…"); }
            let rssi = objc_msgSend(first, sel_registerName(b"rssiValue\0".as_ptr() as *const c_char));
            if rssi == 0 {
                return None; // no interface, or not connected
            }
            // transmitRate -> double. On arm64 a float result is in d0, so reading it as isize gives garbage:
            // call the same symbol through a pointer typed to return f64.
            if trace { eprintln!("[wifi] txrate…"); }
            let txrate: f64 = {
                let addr = objc_msgSend as *const ();
                let f: extern "C" fn(*mut c_void, *mut c_void, ...) -> f64 = std::mem::transmute(addr);
                f(first, sel_registerName(b"transmitRate\0".as_ptr() as *const c_char))
            };
            // wlanChannel -> CWChannel*, channelNumber -> NSInteger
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