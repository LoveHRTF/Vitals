// memp_test.c — memory pressure dispatch source（DISPATCH_SOURCE_TYPE_MEMORYPRESSURE 是特殊指针常量）
// + vm_statistics64 字段 dump + 逐核负载
#include <dispatch/dispatch.h>
#include <mach/mach.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/sysctl.h>

static volatile int g_fired = 0;

int main(void) {
    dispatch_queue_t q = dispatch_queue_create("vit.memp", NULL);

    printf("--- memory pressure source ---\n");
    dispatch_source_t s = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
                                                 DISPATCH_MEMORYPRESSURE_NORMAL | DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL,
                                                 q);
    if (!s) { printf("create FAILED\n"); }
    else {
        printf("created: %p mask=%lx\n", (void *)s, dispatch_source_get_mask(s));
        dispatch_source_set_event_handler(s, ^{
            uintptr_t data = dispatch_source_get_data(s);
            const char *lvl = data & DISPATCH_MEMORYPRESSURE_CRITICAL ? "critical" :
                              data & DISPATCH_MEMORYPRESSURE_WARN ? "warn" : "normal";
            printf("FIRED data=0x%lx (%s)\n", (unsigned long)data, lvl);
            g_fired = 1;
        });
        dispatch_resume(s);
        printf("resumed, waiting 2s...\n");
        sleep(2);
        printf("fired=%d (未触发也正常，pressure 没变化就不推)\n", g_fired);
    }

    printf("\n--- vm_statistics64 raw dump (page=16KB on AS) ---\n");
    vm_statistics64_data_t vm;
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    kern_return_t kr = host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&vm, &count);
    printf("kr=%d count=%u sizeof=%zu\n", kr, count, sizeof(vm));
    integer_t *p = (integer_t *)&vm;
    int n = sizeof(vm_statistics64_data_t) / sizeof(integer_t);
    for (int i = 0; i < n; i++) printf("vmstat[%2d] = %d\n", i, p[i]);

    printf("\n--- per-core CPU load ---\n");
    natural_t cpu_count = 0;
    processor_info_array_t info = NULL;
    mach_msg_type_number_t info_count = 0;
    kr = host_processor_info(mach_host_self(), PROCESSOR_CPU_LOAD_INFO, &cpu_count, &info, &info_count);
    printf("cpus=%u kr=%d info_count=%u\n", cpu_count, kr, info_count);
    processor_cpu_load_info_t loads = (processor_cpu_load_info_t)info;
    for (natural_t i = 0; i < cpu_count; i++) {
        printf("cpu%02u user=%-10u sys=%-10u idle=%-10u nice=%u\n", i,
               loads[i].cpu_ticks[CPU_STATE_USER], loads[i].cpu_ticks[CPU_STATE_SYSTEM],
               loads[i].cpu_ticks[CPU_STATE_IDLE], loads[i].cpu_ticks[CPU_STATE_NICE]);
    }
    return 0;
}