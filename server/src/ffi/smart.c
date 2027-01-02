// Use the SDK's actual COM layouts. No drive state changes or self-tests.
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/storage/ata/ATASMARTLib.h>
#include <IOKit/storage/nvme/NVMeSMARTLibExternal.h>
#include <string.h>

static bool capable(io_service_t service, CFStringRef key) {
    CFTypeRef value = IORegistryEntryCreateCFProperty(service, key, NULL, 0);
    if (!value) return false;
    bool yes = CFEqual(value, kCFBooleanTrue);
    CFRelease(value);
    return yes;
}

static void **open_interface(io_service_t service, CFUUIDRef type, CFUUIDRef id, IOCFPlugInInterface ***owner) {
    IOCFPlugInInterface **plugin = NULL;
    SInt32 score = 0;
    if (IOCreatePlugInInterfaceForService(service, type, kIOCFPlugInInterfaceID,
                                         &plugin, &score) != kIOReturnSuccess || !plugin)
        return NULL;
    void **result = NULL;
    HRESULT hr = (*plugin)->QueryInterface(plugin, CFUUIDGetUUIDBytes(id), (LPVOID *)&result);
    *owner = plugin;
    return hr == S_OK ? result : NULL;
}

_Static_assert(sizeof(NVMeSMARTData) == 512 && sizeof(ATASMARTData) == 512 &&
               sizeof(ATASMARTDataThresholds) == 512, "unexpected SMART buffer size");

// Return 1 for NVMe, 2 for ATA, 0 for unavailable. Caller supplies zeroed
// buffers. Auxiliary reads are optional and only copied on success.
int vitals_smart(const char *bsd, uint8_t health[512], uint8_t identify[4096],
                 uint8_t thresholds[512], int *failed, int *errors, int64_t *capacity, int64_t *block) {
    io_service_t node = IOServiceGetMatchingService(0, IOBSDNameMatching(0, 0, bsd));
    if (!node) return 0;
    CFStringRef keys[] = {CFSTR("Size"), CFSTR("Preferred Block Size")};
    for (int i = 0; i < 2; i++) {
        CFTypeRef v = IORegistryEntryCreateCFProperty(node, keys[i], NULL, 0);
        if (!v) continue;
        if (CFGetTypeID(v) == CFNumberGetTypeID())
            CFNumberGetValue(v, kCFNumberSInt64Type, i ? block : capacity);
        CFRelease(v);
    }
    int kind = 0;
    while (node) {
        IOCFPlugInInterface **plugin = NULL;
        if (capable(node, CFSTR(kIOPropertyNVMeSMARTCapableKey))) {
            IONVMeSMARTInterface **s = (IONVMeSMARTInterface **)open_interface(
                node, kIONVMeSMARTUserClientTypeID, kIONVMeSMARTInterfaceID, &plugin);
            if (s) {
                NVMeSMARTData data = {0};
                if ((*s)->SMARTReadData(s, &data) == kIOReturnSuccess) {
                    kind = 1;
                    memcpy(health, &data, sizeof data);
                    uint64_t id[512] = {0};
                    if ((*s)->GetIdentifyData(s, id, 0) == kIOReturnSuccess)
                        memcpy(identify, id, sizeof id);
                }
                (*s)->Release(s);
            }
        } else if (capable(node, CFSTR(kIOPropertySMARTCapableKey))) {
            IOATASMARTInterface **s = (IOATASMARTInterface **)open_interface(
                node, kIOATASMARTUserClientTypeID, kIOATASMARTInterfaceID, &plugin);
            if (s) {
                ATASMARTData data = {0};
                if ((*s)->SMARTReadData(s, &data) == kIOReturnSuccess &&
                    (*s)->SMARTValidateReadData(s, &data) == kIOReturnSuccess) {
                    kind = 2;
                    memcpy(health, &data, sizeof data);
                    Boolean exceeded = false;
                    if ((*s)->SMARTReturnStatus(s, &exceeded) == kIOReturnSuccess)
                        *failed = exceeded ? 1 : 0;
                    // ATA summary error log (page 1), lifetime error count at byte 452.
                    if ((data.errorLoggingCapability & 1) && (*s)->SMARTReadLogAtAddress) {
                        uint8_t log[512] = {0};
                        if ((*s)->SMARTReadLogAtAddress(s, 1, log, sizeof log) == kIOReturnSuccess) {
                            uint8_t sum = 0;
                            for (size_t i = 0; i < sizeof log; i++) sum += log[i];
                            if (log[0] == 1 && sum == 0) *errors = log[452] | (log[453] << 8);
                        }
                    }
                    ATASMARTDataThresholds t = {0};
                    if ((*s)->SMARTReadDataThresholds(s, &t) == kIOReturnSuccess)
                        memcpy(thresholds, &t, sizeof t);
                    uint16_t id[256] = {0};
                    UInt32 length = 0;
                    if ((*s)->GetATAIdentifyData(s, id, sizeof id, &length) == kIOReturnSuccess &&
                        length == sizeof id) memcpy(identify, id, sizeof id);
                }
                (*s)->Release(s);
            }
        }
        if (plugin) IODestroyPlugInInterface(plugin);
        io_service_t parent = 0;
        if (!kind) IORegistryEntryGetParentEntry(node, kIOServicePlane, &parent);
        IOObjectRelease(node);
        node = parent;
    }
    return kind;
}
