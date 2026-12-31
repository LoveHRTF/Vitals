//! libdispatch FFI: the memory-pressure dispatch source. The source type is a special pointer constant, the
//! levels are a bit mask (NORMAL = 0x01, WARN = 0x02, CRITICAL = 0x04), and the handler is set with
//! set_event_handler_f.

use libc::{c_char, c_void};
use std::sync::Arc;

pub type DispatchObject = *mut c_void;
pub type DispatchQueue = *mut c_void;
pub type DispatchSource = *mut c_void;

extern "C" {
    pub fn dispatch_queue_create(label: *const c_char, attr: *const c_void) -> DispatchQueue;
    pub fn dispatch_source_create(
        type_: *const c_void,
        handle: u64,
        mask: u64,
        queue: DispatchQueue,
    ) -> DispatchSource;
    pub fn dispatch_source_set_event_handler_f(
        source: DispatchSource,
        queue: DispatchQueue,
        handler: extern "C" fn(DispatchSource, *mut c_void),
        context: *mut c_void,
    );
    pub fn dispatch_source_get_data(source: DispatchSource) -> u64;
    pub fn dispatch_source_get_mask(source: DispatchSource) -> u64;
    pub fn dispatch_resume(source: DispatchSource);
    pub fn dispatch_source_cancel(source: DispatchSource);
    pub fn dispatch_release(obj: DispatchObject);

    // DISPATCH_SOURCE_TYPE_MEMORYPRESSURE expands to the address of this symbol.
    static _dispatch_source_type_memorypressure: [u8; 64];
}

pub const DISPATCH_MEMORYPRESSURE_NORMAL: u64 = 0x01;
pub const DISPATCH_MEMORYPRESSURE_WARN: u64 = 0x02;
pub const DISPATCH_MEMORYPRESSURE_CRITICAL: u64 = 0x04;

/// Levels the handler stores. 0 = no event yet, or back to normal.
pub const LEVEL_WARN: u64 = 1;
pub const LEVEL_CRITICAL: u64 = 2;

pub struct MemoryPressureSource {
    source: DispatchSource,
    queue: DispatchQueue,
    /// The level reported by the last handler call; 0 = no event yet.
    pub level: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

// SAFETY: the dispatch source and queue are owned handles (plain pointers), so moving them between threads is safe.
unsafe impl Send for MemoryPressureSource {}
unsafe impl Sync for MemoryPressureSource {}

impl MemoryPressureSource {
    /// Creates and resumes the source. The handler context points to the `level` AtomicU64.
    pub fn new(level: std::sync::Arc<std::sync::atomic::AtomicU64>) -> Option<Self> {
        unsafe {
            let queue = dispatch_queue_create(b"dev.vitals.memp\0".as_ptr() as *const c_char, std::ptr::null());
            if queue.is_null() {
                return None;
            }
            let type_ptr = std::ptr::addr_of!(_dispatch_source_type_memorypressure) as *const c_void;
            let mask = DISPATCH_MEMORYPRESSURE_NORMAL | DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL;
            let source = dispatch_source_create(type_ptr, 0, mask, queue);
            if source.is_null() {
                return None;
            }
            let ctx = Arc::as_ptr(&level) as *mut std::sync::atomic::AtomicU64 as *mut c_void;
            dispatch_source_set_event_handler_f(source, queue, mempressure_handler, ctx);
            dispatch_resume(source);
            Some(Self { source, queue, level })
        }
    }
}

impl Drop for MemoryPressureSource {
    fn drop(&mut self) {
        unsafe {
            dispatch_source_cancel(self.source);
            dispatch_release(self.source);
            dispatch_release(self.queue);
        }
    }
}

extern "C" fn mempressure_handler(source: DispatchSource, ctx: *mut c_void) {
    if ctx.is_null() {
        return;
    }
    let level = ctx as *mut std::sync::atomic::AtomicU64;
    let data = unsafe { dispatch_source_get_data(source) };
    // Reduce the bit mask to its highest level: critical > warn > normal.
    let norm = if data & DISPATCH_MEMORYPRESSURE_CRITICAL != 0 {
        LEVEL_CRITICAL
    } else if data & DISPATCH_MEMORYPRESSURE_WARN != 0 {
        LEVEL_WARN
    } else {
        0
    };
    unsafe { (*level).store(norm, std::sync::atomic::Ordering::Relaxed) };
}