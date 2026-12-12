import { dlopen, FFIType, ptr } from "bun:ffi";

/**
 * Memory and CPU of a process from proc_pid_rusage (libproc), flavor RUSAGE_INFO_V4. phys_footprint is the number Activity Monitor
 * calls "Memory" and the one Xcode's memory gauge shows: dirty and compressed pages the process owns, which is the nearest macOS has
 * to Windows' private working set (README, darwin section).
 */
const RUSAGE_INFO_V4 = 4;
const RUSAGE_SIZE = 296;
const USER_TIME = 16;
const SYSTEM_TIME = 24;
const PHYS_FOOTPRINT = 72;
const LIFETIME_MAX_PHYS_FOOTPRINT = 240;

const system = dlopen("/usr/lib/libSystem.B.dylib", {
  proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
  mach_timebase_info: { args: [FFIType.ptr], returns: FFIType.i32 },
});

export type Rusage = { readonly footprintBytes: number; readonly peakFootprintBytes: number; readonly cpuNs: number };

function timebase(): number {
  const info = new Uint32Array(2);

  system.symbols.mach_timebase_info(ptr(info));

  return (info[0] ?? 1) / (info[1] ?? 1);
}

const NS_PER_TICK = timebase();

/** The process's footprint, its highest footprint since start, and its CPU time (user plus system) in ns; null when the pid is gone. */
export function readRusage(pid: number): Rusage | null {
  const buffer = new BigUint64Array(RUSAGE_SIZE / 8);

  if (system.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V4, ptr(buffer)) !== 0) return null;
  const word = (offset: number): bigint => buffer[offset / 8] ?? 0n;

  return {
    footprintBytes: Number(word(PHYS_FOOTPRINT)),
    peakFootprintBytes: Number(word(LIFETIME_MAX_PHYS_FOOTPRINT)),
    cpuNs: Number(word(USER_TIME) + word(SYSTEM_TIME)) * NS_PER_TICK,
  };
}
