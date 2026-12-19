package desktop

/*
#include <mach/mach.h>
#include <sys/sysctl.h>

static void sampleHost(uint64_t *busy, uint64_t *total, uint64_t *available) {
    mach_port_t host = mach_host_self();
    host_cpu_load_info_data_t cpu;
    mach_msg_type_number_t count = HOST_CPU_LOAD_INFO_COUNT;
    if (host_statistics(host, HOST_CPU_LOAD_INFO, (host_info_t)&cpu, &count) == KERN_SUCCESS) {
        *busy = (uint64_t)cpu.cpu_ticks[CPU_STATE_USER] + cpu.cpu_ticks[CPU_STATE_NICE] + cpu.cpu_ticks[CPU_STATE_SYSTEM];
        *total = *busy + cpu.cpu_ticks[CPU_STATE_IDLE];
    }
    vm_statistics64_data_t vm;
    count = HOST_VM_INFO64_COUNT;
    if (host_statistics64(host, HOST_VM_INFO64, (host_info64_t)&vm, &count) == KERN_SUCCESS) {
        *available = ((uint64_t)vm.free_count + vm.inactive_count) * vm_kernel_page_size;
    }
    mach_port_deallocate(mach_task_self(),host);
}
*/
import "C"

import "golang.org/x/sys/unix"

func readResources() (cpuTime, *capacity, *capacity) {
	var busy, total C.uint64_t
	available := ^C.uint64_t(0)
	C.sampleHost(&busy, &total, &available)
	size, _ := unix.SysctlUint64("hw.memsize")
	// The root system snapshot is read-only. Report the writable data volume.
	disk := diskUsage("/System/Volumes/Data")
	if disk == nil {
		disk = diskUsage("/")
	}
	return cpuTime{uint64(busy), uint64(total)}, usage(size, uint64(available)), disk
}
