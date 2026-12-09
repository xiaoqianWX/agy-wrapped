import { chmod, lstat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";

/**
 * Write the dashboard to a private per-user temp folder and return its path.
 * The page lists project paths and session titles, and on Linux /tmp is shared
 * between users, so the folder is 0700 and the file 0600 (no-ops on Windows).
 */
export async function writeDashboard(packageName: string, year: number, html: string): Promise<string> {
  const dir = await privateDir(packageName);
  const path = join(dir, `dashboard-${year}.html`);
  await writeFile(path, html, { mode: 0o600 });
  await chmod(path, 0o600); // writeFile keeps the mode of a file left by an older version
  return path;
}

async function privateDir(packageName: string): Promise<string> {
  const dir = join(os.tmpdir(), packageName);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info = await lstat(dir);
    if (info.isDirectory() && (process.getuid === undefined || info.uid === process.getuid())) {
      await chmod(dir, 0o700);
      return dir;
    }
  } catch {
    // handled below
  }
  // Another user, a symlink or a file holds that name in a shared temp folder: use a fresh private one.
  return mkdtemp(join(os.tmpdir(), `${packageName}-`));
}

/** Open a URL or file with the system handler. */
export async function openExternal(target: string): Promise<boolean> {
  const command =
    process.platform === "darwin"
      ? ["open", target]
      : process.platform === "win32"
      ? // `start` is a cmd builtin and treats "&" as a separator; this handler takes the target verbatim.
        ["rundll32", "url.dll,FileProtocolHandler", target]
      : ["xdg-open", target];

  try {
    const proc = Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
    await proc.exited;
    return proc.exitCode === 0;
  } catch {
    return false;
  }
}
