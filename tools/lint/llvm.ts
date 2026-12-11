import { existsSync } from "node:fs";
import { join } from "node:path";

export type LlvmTool = "clang-format" | "clang-tidy";

export const REQUIRED_LLVM_MAJOR = 23;
export const LLVM_BIN_ENV = "SCX_LLVM_BIN";

function defaultDirectory(): string | null {
  if (process.platform === "win32") return "C:\\Program Files\\LLVM\\bin";

  return process.platform === "darwin" ? "/opt/homebrew/opt/llvm/bin" : null;
}

function executableName(tool: LlvmTool): string {
  return process.platform === "win32" ? `${tool}.exe` : tool;
}

function installHint(): string {
  const command =
    process.platform === "win32" ? "winget install LLVM.LLVM --version 23.1.7" : "brew install llvm";

  return `Install LLVM ${REQUIRED_LLVM_MAJOR} with \`${command}\`, or point ${LLVM_BIN_ENV} at its bin directory.`;
}

/** The override directory if set, otherwise PATH and then the default install directory. */
export function findLlvmTool(tool: LlvmTool): string | null {
  const override = Bun.env[LLVM_BIN_ENV];

  if (override !== undefined && override !== "") {
    const candidate = join(override, executableName(tool));

    return existsSync(candidate) ? candidate : null;
  }

  const onPath = Bun.which(tool);

  if (onPath !== null) return onPath;
  const directory = defaultDirectory();
  const candidate = directory === null ? null : join(directory, executableName(tool));

  return candidate !== null && existsSync(candidate) ? candidate : null;
}

async function majorVersion(path: string): Promise<number | null> {
  const child = Bun.spawn([path, "--version"], { stdout: "pipe", stderr: "pipe" });
  const output = await child.stdout.text();
  await child.exited;
  const match = /version\s+(\d+)\./u.exec(output);

  return match?.[1] === undefined ? null : Number(match[1]);
}

/** Path of a LLVM tool of the required major version. Throws with an install hint otherwise. */
export async function requireLlvmTool(tool: LlvmTool): Promise<string> {
  const path = findLlvmTool(tool);

  if (path === null) throw new Error(`${tool} was not found. ${installHint()}`);
  const major = await majorVersion(path);

  if (major === REQUIRED_LLVM_MAJOR) return path;

  throw new Error(`${tool} at ${path} is version ${major ?? "unknown"}, but ${REQUIRED_LLVM_MAJOR} is required. ${installHint()}`);
}
