import { describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import { dirname, join } from "node:path";
import { writeDashboard } from "./open";

const posixOnly = test.skipIf(process.platform === "win32");

describe("writeDashboard", () => {
  posixOnly("keeps the page private, even over an older world-readable copy", async () => {
    const pkg = `wrapped-open-test-${process.pid}`;
    const dir = join(os.tmpdir(), pkg);
    try {
      await mkdir(dir, { mode: 0o755 });
      await writeFile(join(dir, "dashboard-2026.html"), "old", { mode: 0o644 });

      const path = await writeDashboard(pkg, 2026, "<html>");

      expect(path).toBe(join(dir, "dashboard-2026.html"));
      expect(await readFile(path, "utf8")).toBe("<html>");
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  posixOnly("uses a fresh private folder when the name is taken by a symlink or file", async () => {
    for (const kind of ["symlink", "file"] as const) {
      const pkg = `wrapped-open-test-${process.pid}-${kind}`;
      const taken = join(os.tmpdir(), pkg);
      const target = await mkdtemp(join(os.tmpdir(), "wrapped-open-target-"));
      let written: string | undefined;
      try {
        if (kind === "symlink") await symlink(target, taken);
        else await writeFile(taken, "");

        written = await writeDashboard(pkg, 2026, "<html>");

        expect(written.startsWith(join(os.tmpdir(), `${pkg}-`))).toBe(true);
        expect((await stat(dirname(written))).mode & 0o777).toBe(0o700);
        expect((await lstat(taken)).isDirectory()).toBe(false);
      } finally {
        if (written) await rm(dirname(written), { recursive: true, force: true });
        await rm(taken, { force: true });
        await rm(target, { recursive: true, force: true });
      }
    }
  });
});
