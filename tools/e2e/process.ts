import { dlopen, FFIType, ptr } from "bun:ffi";
import { readlinkSync, realpathSync } from "node:fs";

/**
 * Ends a process that a test knows only by its id. The system gives the id of a process that ended to a later one, which may be any
 * program of the computer's owner, so the program is looked at first.
 */

const WINDOWS = process.platform === "win32";
const LONGEST_PATH = 32_768;
const STILL_RUNS = 258;

/** PROCESS_TERMINATE, PROCESS_QUERY_LIMITED_INFORMATION and SYNCHRONIZE. */
const ACCESS = 0x10_10_01;

const kernel32 = WINDOWS
  ? dlopen("kernel32.dll", {
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
      QueryFullProcessImageNameW: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      WaitForSingleObject: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u32 },
      TerminateProcess: { args: [FFIType.u64, FFIType.u32], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    }).symbols
  : undefined;

const system = process.platform === "darwin" ? dlopen("/usr/lib/libSystem.B.dylib", { proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } }).symbols : undefined;

function isSameFile(one: string, other: string): boolean {
  const plain = (path: string): string => {
    try {
      const real = realpathSync.native(path);

      return WINDOWS ? real.toLowerCase() : real;
    } catch {
      return path;
    }
  };

  return plain(one) === plain(other);
}

/** Calls `use` with a handle of the process when it runs `program`. While the handle is open nobody else gets the id. */
function withOwn(pid: number, program: string, use: (handle: bigint) => void): boolean {
  const handle = kernel32?.OpenProcess(ACCESS, 0, pid) ?? 0n;

  if (kernel32 === undefined || handle === 0n) return false;

  try {
    const path = new Uint16Array(LONGEST_PATH);
    const length = new Uint32Array([path.length]);

    if (kernel32.WaitForSingleObject(handle, 0) !== STILL_RUNS || kernel32.QueryFullProcessImageNameW(handle, 0, ptr(path), ptr(length)) === 0) return false;

    if (!isSameFile(new TextDecoder("utf-16le").decode(path.subarray(0, length[0])), program)) return false;
    use(handle);

    return true;
  } finally {
    kernel32.CloseHandle(handle);
  }
}

/** The program of a process (macOS and Linux). Undefined: it ended, or is not ours to ask about. */
function programOf(pid: number): string | undefined {
  if (system === undefined) {
    try {
      return readlinkSync(`/proc/${pid}/exe`);
    } catch {
      return undefined;
    }
  }

  const path = new Uint8Array(4096);
  const length = system.proc_pidpath(pid, ptr(path), path.length);

  return length > 0 ? new TextDecoder().decode(path.subarray(0, length)) : undefined;
}

/** Whether the process runs now and is that program. */
export function runs(pid: number, program: string): boolean {
  if (WINDOWS) return withOwn(pid, program, () => undefined);
  const path = programOf(pid);

  return path !== undefined && isSameFile(path, program);
}

/** Ends the process when it is that program. Says whether it was. */
export function endProcess(pid: number, program: string): boolean {
  if (WINDOWS) return withOwn(pid, program, (handle) => void kernel32?.TerminateProcess(handle, 1));

  if (!runs(pid, program)) return false;

  try {
    return process.kill(pid);
  } catch {
    // It ended between the look and the kill.
    return false;
  }
}
