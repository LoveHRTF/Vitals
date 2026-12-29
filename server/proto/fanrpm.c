// Build: clang -std=c11 -Wall -Wextra -O2 fanrpm.c -framework IOKit -o fanrpm
//
// Provenance（补25 追记）：80 字节 SMCParamStruct / 两遍读（kSMCReadKeyInfo=9 → kSMCReadKey=5，
// selector 2 = kSMCHandleYPCCommand，IOServiceOpen type 0）的公开来源：
//   - danieljustus/symaira-cockpit issue #185 + SMCService.swift / smc/iokit.rs（80 字节布局逐偏移、两遍读）
//     https://github.com/danieljustus/symaira-cockpit/issues/185
//     https://github.com/danieljustus/symaira-cockpit/blob/main/crates/symcockpit-macos/src/smc/iokit.rs
//   - yzddmr6/onepluspad-2pro-macos PR #329（libSMC 符号级：type-0 open、0x50 vs 0xa8 线结构、command@0x2a、index@0x2c、result@0x28，macOS 27.3）
//     https://github.com/yzddmr6/onepluspad-2pro-macos/pull/329
//   对照：exelban/stats 仍是 84 字节 SMCKeyData_t（keyInfo 后多 UInt16 padding → command@44/bytes@52），
//   在 macOS 26/27 上 0xE00002C2——本文件的 80 字节布局才是新 AppleSMCClient 的线格式。
#include <IOKit/IOKitLib.h>
#include <mach/mach_error.h>
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

// Undocumented AppleSMC user client ABI. Only the two read operations are used.
enum { SMC_METHOD = 2, GET_KEY_INFO = 9, READ_BYTES = 5 };
typedef struct {
    uint32_t key;
    uint8_t version[6];
    uint32_t limits[4];
    struct { uint32_t size, type; uint8_t attributes; } info;
    uint8_t result, status, command;
    uint32_t index;
    uint8_t bytes[32];
} Message;
_Static_assert(sizeof(Message) == 80 && offsetof(Message, info) == 28 &&
               offsetof(Message, command) == 42 && offsetof(Message, bytes) == 48,
               "Unexpected SMC ABI layout");

static uint32_t fourcc(const char *s) {
    uint32_t code = 0;
    for (int i = 0; i < 4; i++) code = (code << 8) | (unsigned char)s[i];
    return code;
}

static int decode(uint32_t type, uint32_t size, const uint8_t *bytes, double *value) {
    if (type == fourcc("ui8 ") && size == 1) {
        *value = bytes[0];
    } else if (type == fourcc("flt ") && size == 4) {
        float rpm;
        memcpy(&rpm, bytes, sizeof rpm);
        *value = rpm;
    } else if (type == fourcc("fpe2") && size == 2) {
        *value = (256 * bytes[0] + bytes[1]) / 4.0;
    } else {
        return 0;
    }
    return isfinite(*value) && *value >= 0;
}

static int read_key(io_connect_t connection, const char *key, double *value) {
    Message request = { .key = fourcc(key) };
    for (int pass = 0; pass < 2; pass++) {
        request.command = pass ? READ_BYTES : GET_KEY_INFO;
        Message reply = {0};
        size_t length = sizeof reply;
        kern_return_t kr = IOConnectCallStructMethod(connection, SMC_METHOD,
            &request, sizeof request, &reply, &length);
        if (kr != KERN_SUCCESS || length != sizeof reply || reply.result) {
            fprintf(stderr, "%s command %u failed (IOKit 0x%x, SMC 0x%x, length %zu)\n",
                    key, request.command, kr, reply.result, length);
            return 0;
        }
        if (!pass) {
            if (!reply.info.size || reply.info.size > sizeof reply.bytes) {
                fprintf(stderr, "%s invalid size %u\n", key, reply.info.size);
                return 0;
            }
            request.info = reply.info;
        } else if (!decode(request.info.type, request.info.size, reply.bytes, value)) {
            fprintf(stderr, "%s invalid data (type 0x%08x, size %u)\n",
                    key, request.info.type, request.info.size);
            return 0;
        }
    }
    return 1;
}

int main(int argc, char **argv) {
    int watch = argc == 2 && !strcmp(argv[1], "-w");
    if (argc != 1 && !watch) {
        fprintf(stderr, "Usage: fanrpm [-w]  (-w samples once per second)\n");
        return 2;
    }
    io_service_t service = IOServiceGetMatchingService(kIOMainPortDefault,
                                                       IOServiceMatching("AppleSMC"));
    if (!service) {
        fprintf(stderr, "AppleSMC service unavailable\n");
        return 1;
    }
    io_connect_t connection = 0;
    kern_return_t kr = IOServiceOpen(service, mach_task_self(), 0, &connection);
    IOObjectRelease(service);
    if (kr != KERN_SUCCESS) {
        fprintf(stderr, "AppleSMC IOServiceOpen: %s (0x%x)\n", mach_error_string(kr), kr);
        return 1;
    }
    double count;
    int ok = read_key(connection, "FNum", &count);
    if (ok && (count > 10 || count != (int)count)) {
        fprintf(stderr, "Unexpected FNum: %g\n", count);
        ok = 0;
    }
    while (ok) {
        time_t now = time(NULL);
        char timestamp[32];
        strftime(timestamp, sizeof timestamp, "%Y-%m-%d %H:%M:%S", localtime(&now));
        printf("%s  FNum=%d", timestamp, (int)count);
        for (int i = 0; i < (int)count; i++) {
            char key[] = "F0Ac";
            key[1] += (char)i;
            double rpm;
            if (read_key(connection, key, &rpm)) printf("  %s=%.1f RPM", key, rpm);
            else { printf("  %s=N/A", key); ok = 0; }
        }
        putchar('\n');
        fflush(stdout);
        if (!watch || !count || !ok) break;
        sleep(1);
    }
    IOServiceClose(connection);
    return !ok;
}