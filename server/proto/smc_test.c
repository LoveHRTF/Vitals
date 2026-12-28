// smc_test.c — AppleSMC 原型（按 exelban/stats smc.swift 的实测协议）：
//   selector 恒为 2 (kernelIndex)，操作码在 param.data8:
//     9=readKeyInfo(先查 type/size, result 0x84=key不存在)
//     5=readBytes(input.keyInfo.dataSize 带上)
//     8=readIndex(input.data32=index → output.key=4cc 名字)
//   结构体 84 字节，布局照抄 stats SMCKeyData_t 的 Swift 自然对齐。
// 用法:
//   ./smc_test count          读 #KEY
//   ./smc_test enum           readIndex 枚举全部 key + 读值
//   ./smc_test read <KEY4>    读单个 key
//   ./smc_test fans           FNum + F{i}Ac/Mn/Mx/ID
#include <IOKit/IOKitLib.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdint.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <assert.h>

#pragma pack(push)
#pragma pack(4)
typedef struct {
    uint32_t key;            // 0x00 大端 4cc
    uint8_t  vers[6];        // 0x04 major,minor,build,reserved,release(u16)
    uint8_t  pad0[2];        // 0x0A
    uint16_t p_version;      // 0x0C  pLimitData
    uint16_t p_length;       // 0x0E
    uint32_t cpuPLimit;      // 0x10
    uint32_t gpuPLimit;      // 0x14
    uint32_t memPLimit;      // 0x18
    uint32_t dataSize;       // 0x1C  keyInfo.dataSize
    uint32_t dataType;       // 0x20  keyInfo.dataType (4cc u32)
    uint8_t  dataAttributes; // 0x24
    uint8_t  pad1[3];        // 0x25
    uint16_t padding;        // 0x28
    uint8_t  result;         // 0x2A
    uint8_t  status;         // 0x2B
    uint8_t  data8;          // 0x2C 操作码
    uint8_t  pad2[3];        // 0x2D
    uint32_t data32;         // 0x30
    uint8_t  bytes[32];      // 0x34
} SMCKeyData;                // 0x54 = 84
#pragma pack(pop)
_Static_assert(sizeof(SMCKeyData) == 84, "SMCKeyData must be 84 bytes");

static io_connect_t g_conn = MACH_PORT_NULL;

static uint32_t key4(const char *s) {
    return ((uint32_t)(uint8_t)s[0] << 24) | ((uint32_t)(uint8_t)s[1] << 16) |
           ((uint32_t)(uint8_t)s[2] << 8) | (uint8_t)s[3];
}

static void key4str(uint32_t k, char *out) {
    out[0] = k >> 24; out[1] = k >> 16; out[2] = k >> 8; out[3] = k; out[4] = 0;
}

static int smc_open(void) {
    io_service_t svc = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AppleSMC"));
    if (svc == MACH_PORT_NULL) { fprintf(stderr, "no AppleSMC service\n"); return -1; }
    kern_return_t kr = IOServiceOpen(svc, mach_task_self(), 0, &g_conn);
    IOObjectRelease(svc);
    if (kr != KERN_SUCCESS) { fprintf(stderr, "IOServiceOpen failed kr=%d\n", kr); return -2; }
    return 0;
}

static kern_return_t smc_call(uint32_t selector, SMCKeyData *input, SMCKeyData *output) {
    size_t size = sizeof(SMCKeyData);
    memset(output, 0, sizeof(*output));
    return IOConnectCallStructMethod(g_conn, selector, input, sizeof(SMCKeyData), output, &size);
}

// 完整读一个 key：先 keyInfo(9) 再 bytes(5)。返回 0 ok, 1 not found(0x84), <0 error
static int smc_read_key(const char *name4, uint32_t *dataSize, uint32_t *dataType, uint8_t *bytes) {
    SMCKeyData in, out;
    memset(&in, 0, sizeof(in));
    in.key = key4(name4);
    in.data8 = 9; // readKeyInfo
    kern_return_t kr = smc_call(2, &in, &out);
    if (kr != KERN_SUCCESS) return -(int)kr;
    if (out.result == 0x84) return 1;
    if (out.result != 0) return -2;
    *dataSize = out.dataSize; *dataType = out.dataType;

    memset(&in, 0, sizeof(in));
    in.key = key4(name4);
    in.dataSize = out.dataSize;
    in.dataType = out.dataType;
    in.data8 = 5; // readBytes
    kr = smc_call(2, &in, &out);
    if (kr != KERN_SUCCESS) return -(int)kr;
    if (out.result == 0x84) return 1;
    if (out.result != 0) return -2;
    memcpy(bytes, out.bytes, 32);
    *dataSize = out.dataSize ? out.dataSize : *dataSize;
    return 0;
}

static void type4str(uint32_t t, char *out) {
    out[0] = t >> 24; out[1] = t >> 16; out[2] = t >> 8; out[3] = t; out[4] = 0;
}

static double decode(const char *type, const uint8_t *b, uint32_t size) {
    uint16_t u16 = (b[0] << 8) | b[1];
    int16_t s16 = (int16_t)u16;
    if (!strcmp(type, "ui8"))  return b[0];
    if (!strcmp(type, "ui16")) return u16;
    if (!strcmp(type, "ui32")) return (double)(((uint32_t)b[0] << 24) | ((uint32_t)b[1] << 16) | ((uint32_t)b[2] << 8) | b[3]);
    if (!strcmp(type, "sp1e")) return u16 / 16384.0;
    if (!strcmp(type, "sp3c")) return u16 / 4096.0;
    if (!strcmp(type, "sp4b")) return u16 / 2048.0;
    if (!strcmp(type, "sp5a")) return u16 / 1024.0;
    if (!strcmp(type, "sp69")) return u16 / 512.0;
    if (!strcmp(type, "sp78")) return s16 / 256.0;
    if (!strcmp(type, "sp87")) return s16 / 128.0;
    if (!strcmp(type, "sp96")) return s16 / 64.0;
    if (!strcmp(type, "spa5")) return u16 / 32.0;
    if (!strcmp(type, "spb4")) return s16 / 16.0;
    if (!strcmp(type, "spf0")) return (double)s16;
    if (!strcmp(type, "flt ")) { float f; memcpy(&f, b, 4); return f; }
    if (!strcmp(type, "fpe2")) return (double)((b[0] << 6) + (b[1] >> 2));
    if (!strcmp(type, "fp2e")) { double m = (double)(int8_t)b[0]; double e = (double)((int8_t)(b[1] << 4) >> 4); return m * pow(2.0, e); }
    (void)size;
    return NAN;
}

static int read_value(const char *name4, double *out, char *type_out) {
    uint32_t size = 0, dtype = 0;
    uint8_t bytes[32] = {0};
    int rc = smc_read_key(name4, &size, &dtype, bytes);
    if (rc != 0) return rc;
    char t[5]; type4str(dtype, t);
    if (type_out) strcpy(type_out, t);
    if (size == 0) return -3;
    int allzero = 1; for (int i = 0; i < 32; i++) if (bytes[i]) { allzero = 0; break; }
    if (allzero) return -4;
    *out = decode(t, bytes, size);
    return 0;
}

int main(int argc, char **argv) {
    if (smc_open() != 0) return 1;
    const char *mode = argc > 1 ? argv[1] : "count";

    if (!strcmp(mode, "count")) {
        double v; char t[5];
        int rc = read_value("#KEY", &v, t);
        printf("#KEY rc=%d type='%s' value=%.0f\n", rc, t, v);
    } else if (!strcmp(mode, "read") && argc > 2) {
        double v; char t[5];
        int rc = read_value(argv[2], &v, t);
        printf("%s rc=%d type='%s' value=%.4f\n", argv[2], rc, t, v);
    } else if (!strcmp(mode, "enum")) {
        // 枚举全部 key（readIndex），并读值
        double count = 0; char t[5];
        if (read_value("#KEY", &count, t) != 0) { printf("no #KEY\n"); return 1; }
        printf("key count = %.0f\n", count);
        SMCKeyData in, out;
        int found = 0;
        for (uint32_t i = 0; i < (uint32_t)count; i++) {
            memset(&in, 0, sizeof(in));
            in.data8 = 8; // readIndex
            in.data32 = i;
            kern_return_t kr = smc_call(2, &in, &out);
            if (kr != KERN_SUCCESS || out.result != 0) continue;
            char name[5]; key4str(out.key, name);
            double v; char vt[5] = "?";
            int rc = read_value(name, &v, vt);
            printf("KEY %-4s type=%-5s rc=%d val=%.4f\n", name, vt, rc, rc == 0 ? v : 0.0);
            found++;
        }
        printf("TOTAL: %d\n", found);
    } else if (!strcmp(mode, "fans")) {
        double n; char t[5];
        if (read_value("FNum", &n, t) != 0) { printf("no FNum (无风扇?)\n"); return 0; }
        printf("FNum = %.0f\n", n);
        char kf[5];
        for (int i = 0; i < (int)n; i++) {
            // stats 协议: F{i}Ac (实际RPM) / F{i}Mn / F{i}Mx / F{i}ID，i 为单个数字字符
            double v = 0, vmn = 0, vmx = 0; char t2[5] = "?", t3[5] = "?";
            kf[0] = 'F'; kf[1] = (char)('0' + i); kf[2] = 'A'; kf[3] = 'c'; kf[4] = 0;
            int rc = read_value(kf, &v, t2);
            char kmn[5] = {'F', (char)('0' + i), 'M', 'n', 0};
            char kmx[5] = {'F', (char)('0' + i), 'M', 'x', 0};
            read_value(kmn, &vmn, t3); read_value(kmx, &vmx, t3);
            printf("fan %d: '%s' rc=%d type=%s val=%.0f | min=%.0f max=%.0f\n", i, kf, rc, t2, v, vmn, vmx);
        }
    }
    return 0;
}