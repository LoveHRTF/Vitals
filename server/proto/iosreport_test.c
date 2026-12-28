// iosreport_test.c — IOReport 原型：macOS 27 上 IOReport 只存在于 dyld 缓存
// (/usr/lib/libIOReport.dylib)，磁盘无文件 → 必须 dlopen + dlsym。
// 用法: ./iosreport_test [采样秒数，默认3]
#include <IOKit/IOKitLib.h>
#include <CoreFoundation/CoreFoundation.h>
#include <mach/mach.h>
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct _IOReportSubscription *IOReportSubscriptionRef;
typedef struct _IOReportChannel *IOReportChannelRef;

static CFStringRef (*p_IOReportCreateSubscription)(task_t, const CFDictionaryRef *, IOReportSubscriptionRef *, UInt32);
static CFArrayRef  (*p_IOReportCopyChannelsInGroup)(CFStringRef, IOReportSubscriptionRef, UInt32, UInt32, CFArrayRef);
static CFArrayRef  (*p_IOReportCreateUpdates)(IOReportSubscriptionRef, CFDictionaryRef *, CFArrayRef, UInt32);
static UInt64      (*p_IOReportChannelCopyValue)(IOReportChannelRef, CFDictionaryRef, UInt32);
static CFStringRef (*p_IOReportChannelGetName)(IOReportChannelRef);
static CFStringRef (*p_IOReportChannelGetGroup)(IOReportChannelRef);
static CFStringRef (*p_IOReportChannelGetUnitLabel)(IOReportChannelRef);
static CFIndex     (*p_IOReportChannelGetNumChannels)(IOReportChannelRef);

static void *g_io = NULL;

static void *sym(const char *name) {
    void *s = dlsym(g_io, name);
    if (!s) { fprintf(stderr, "missing symbol %s\n", name); exit(1); }
    return s;
}

static CFStringRef cf(const char *s) { return CFStringCreateWithCString(kCFAllocatorDefault, s, kCFStringEncodingUTF8); }

static void cstr(CFStringRef s, char *buf, size_t n) {
    if (!s) { snprintf(buf, n, "(null)"); return; }
    if (!CFStringGetCString(s, buf, n, kCFStringEncodingUTF8)) snprintf(buf, n, "?");
}

int main(int argc, char **argv) {
    int sample_secs = argc > 1 ? atoi(argv[1]) : 3;
    g_io = dlopen("/usr/lib/libIOReport.dylib", RTLD_NOW | RTLD_LOCAL);
    if (!g_io) { fprintf(stderr, "dlopen failed: %s\n", dlerror()); return 1; }
    printf("libIOReport loaded: %p\n", g_io);
    p_IOReportCreateSubscription = sym("IOReportCreateSubscription");
    p_IOReportCopyChannelsInGroup = sym("IOReportCopyChannelsInGroup");
    p_IOReportCreateUpdates = sym("IOReportCreateUpdates");
    p_IOReportChannelCopyValue = sym("IOReportChannelCopyValue");
    p_IOReportChannelGetName = sym("IOReportChannelGetName");
    p_IOReportChannelGetGroup = sym("IOReportChannelGetGroup");
    p_IOReportChannelGetUnitLabel = sym("IOReportChannelGetUnitLabel");
    p_IOReportChannelGetNumChannels = sym("IOReportChannelGetNumChannels");

    IOReportSubscriptionRef sub = NULL;
    CFStringRef err = p_IOReportCreateSubscription(mach_task_self(), NULL, &sub, 0);
    if (err) { char b[256]; cstr(err, b, sizeof(b)); printf("subscription ERROR: %s\n", b); return 1; }
    printf("subscription OK: %p\n", (void *)sub);

    const char *groups[] = {
        "CPU Stats", "GPU Stats", "Energy Model", "ANE Stats", "Thermal", "TPMI",
        "PPS", "SIRIKIT", "DISPLAY", "AppleSmartBattery", "SMC", "IfaceStats",
        "USB", "PROF", "Wi-Fi", "Audio", "backlight", "Storage", "TEE", "ANST2",
        "AppleH13IC", "SPU", "D13", "SIE", "Clock", "PMU", "t6000", "AGX",
        "GPU Performance Statistic", "Energy_Dynamic", "Energy Static", NULL
    };

    CFMutableArrayRef all_channels = CFArrayCreateMutable(kCFAllocatorDefault, 0, &kCFTypeArrayCallBacks);
    for (int g = 0; groups[g]; g++) {
        CFArrayRef chans = p_IOReportCopyChannelsInGroup(cf(groups[g]), sub, 0, 0, NULL);
        if (!chans) { printf("group '%s': (none)\n", groups[g]); continue; }
        CFIndex n = CFArrayGetCount(chans);
        printf("group '%s': %ld channels\n", groups[g], (long)n);
        for (CFIndex i = 0; i < n; i++) {
            IOReportChannelRef ch = (IOReportChannelRef)CFArrayGetValueAtIndex(chans, i);
            char name[128], grp[128], unit[64];
            cstr(p_IOReportChannelGetName(ch), name, sizeof(name));
            cstr(p_IOReportChannelGetGroup(ch), grp, sizeof(grp));
            cstr(p_IOReportChannelGetUnitLabel(ch), unit, sizeof(unit));
            printf("  [%ld] '%s' group='%s' unit='%s' num=%ld\n", (long)i, name, grp, unit, (long)p_IOReportChannelGetNumChannels(ch));
            CFArrayAppendValue(all_channels, ch);
        }
        CFRelease(chans);
    }

    printf("\n--- sampling (2 rounds, %ds apart) ---\n", sample_secs);
    CFDictionaryRef delta1 = NULL, delta2 = NULL;
    CFArrayRef up1 = p_IOReportCreateUpdates(sub, &delta1, all_channels, 0);
    printf("updates1=%p delta1=%p\n", (void *)up1, (void *)delta1);
    sleep(sample_secs);
    CFArrayRef up2 = p_IOReportCreateUpdates(sub, &delta2, all_channels, 0);
    printf("updates2=%p delta2=%p count=%ld\n", (void *)up2, (void *)delta2, up2 ? (long)CFArrayGetCount(up2) : -1);

    CFIndex nch = CFArrayGetCount(all_channels);
    for (CFIndex i = 0; i < nch; i++) {
        IOReportChannelRef ch = (IOReportChannelRef)CFArrayGetValueAtIndex(all_channels, i);
        char name[128]; cstr(p_IOReportChannelGetName(ch), name, sizeof(name));
        UInt64 v1 = p_IOReportChannelCopyValue(ch, delta1, 0);
        UInt64 v2 = p_IOReportChannelCopyValue(ch, delta2, 0);
        printf("  ch[%ld] '%s': v1=%llu v2=%llu delta=%lld\n", (long)i, name, v1, v2, (long long)(v2 - v1));
    }
    if (delta2) {
        CFIndex dn = CFDictionaryGetCount(delta2);
        printf("delta2 keys=%ld\n", (long)dn);
        const void **keys = calloc(dn, sizeof(void *));
        CFDictionaryGetKeysAndValues(delta2, keys, NULL);
        for (CFIndex i = 0; i < dn; i++) {
            char kb[128]; cstr((CFStringRef)keys[i], kb, sizeof(kb));
            const void *val = NULL; CFDictionaryGetValueIfPresent(delta2, keys[i], &val);
            printf("  delta key '%s' -> %p\n", kb, val);
        }
        free(keys);
    }
    return 0;
}