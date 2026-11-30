import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_UPDATE_EXECUTABLE,
  LocalUpdates,
  localUpdateDirectory,
  spawnInstaller,
} from "../src/main/local-update";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "local-update-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));
const announce = (content: unknown, age = 0) => {
  const path = join(directory, "local-update.json");
  const at = new Date(Date.now() - age);
  return writeFile(
    path,
    typeof content === "string" ? content : JSON.stringify(content),
  ).then(() => utimes(path, at, at));
};

const stage = async (content: string) => {
  await mkdir(join(directory, "win-unpacked-next"), { recursive: true });
  await writeFile(
    join(directory, "win-unpacked-next", LOCAL_UPDATE_EXECUTABLE),
    content,
  );
};

describe("local updates", () => {
  it.runIf(process.platform === "win32")(
    "looks only beside a packaged win-unpacked folder",
    () => {
      const executable = "D:\\app\\release\\win-unpacked\\AWS Log Explorer.exe";
      const base = { packaged: true, platform: "win32", executable };
      expect(localUpdateDirectory(base)).toBe("D:\\app\\release");
      expect(
        localUpdateDirectory({ ...base, packaged: false }),
      ).toBeUndefined();
      expect(
        localUpdateDirectory({ ...base, platform: "linux" }),
      ).toBeUndefined();
      expect(
        localUpdateDirectory({
          ...base,
          executable:
            "C:\\Program Files\\AWS Log Explorer\\AWS Log Explorer.exe",
        }),
      ).toBeUndefined();
    },
  );

  it("offers a staged build until it is installed, also after a long time", async () => {
    const changes = vi.fn();
    const updates = new LocalUpdates(directory, "0.1.1", changes);
    expect(await updates.check()).toBeNull();
    await stage("old");
    await announce({ version: "0.1.2" }, 24 * 3600_000);
    expect(await updates.check()).toBe("0.1.2");
    await announce({ version: "0.1.3" });
    await updates.check();
    await rm(join(directory, "local-update.json"));
    await updates.check();
    expect(changes.mock.calls).toEqual([["0.1.2"], ["0.1.3"], [null]]);
  });

  it("ignores the running version, a missing staged build and damaged files", async () => {
    const spawn = vi.fn();
    const updates = new LocalUpdates(directory, "0.1.1", () => {}, { spawn });
    await announce({ version: "0.1.2" });
    expect(await updates.check()).toBeNull();
    await stage("new");
    for (const content of [
      { version: "0.1.1" },
      { version: "../evil" },
      "{",
      { version: "0.1.2", padding: "x".repeat(5000) },
    ]) {
      await announce(content);
      expect(
        await updates.check(),
        JSON.stringify(content).slice(0, 40),
      ).toBeNull();
      expect(await updates.install(1, [])).toBe(false);
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(
      await new LocalUpdates(undefined, "0.1.1", () => {}).install(1, []),
    ).toBe(false);
  });

  it("starts one installer for the app and stops it when the app stays open", async () => {
    const kill = vi.fn();
    const spawn = vi.fn(() => ({ kill }) as never);
    const updates = new LocalUpdates(directory, "0.1.1", () => {}, {
      spawn,
      launch: false,
    });
    await stage("new");
    await announce({ version: "0.1.2" });
    expect(await updates.install(42, ["--flag"])).toBe(true);
    expect(await updates.install(42, ["--flag"])).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith({
      directory,
      version: "0.1.2",
      pid: 42,
      args: ["--flag"],
      launch: false,
    });
    updates.cancelInstall();
    expect(kill).toHaveBeenCalledTimes(1);
  });

  describe.runIf(process.platform === "win32")("installer", () => {
    const sha = (text: string) =>
      createHash("sha256").update(text).digest("hex");
    const run = async (files: Record<string, string>) => {
      await mkdir(join(directory, "win-unpacked"), { recursive: true });
      await writeFile(
        join(directory, "win-unpacked", LOCAL_UPDATE_EXECUTABLE),
        "old",
      );
      await stage("new");
      await announce({ version: "0.1.2", files });
      // The app has exited: no process has this ID.
      spawnInstaller({
        directory,
        version: "0.1.2",
        pid: 2 ** 30,
        args: ["--a b", "--c"],
        launch: false,
      });
      // The installer outlives its starter; its result shows it finished.
      await vi.waitFor(
        () => readFile(join(directory, "local-update-launched.json"), "utf8"),
        { timeout: 25000, interval: 200 },
      );
      const launched = JSON.parse(
        await readFile(join(directory, "local-update-launched.json"), "utf8"),
      );
      expect(launched.args).toEqual(["--a b", "--c"]);
      return readFile(
        join(directory, "win-unpacked", LOCAL_UPDATE_EXECUTABLE),
        "utf8",
      );
    };

    it("swaps the staged build in, keeps a backup and starts the app", async () => {
      expect(await run({ [LOCAL_UPDATE_EXECUTABLE]: sha("new") })).toBe("new");
      const names = await readdir(directory);
      expect(names).not.toContain("win-unpacked-next");
      expect(names).not.toContain("local-update.json");
      const backup = names.find((name) =>
        name.startsWith("previous-standard-"),
      )!;
      expect(
        await readFile(
          join(directory, backup, "win-unpacked", LOCAL_UPDATE_EXECUTABLE),
          "utf8",
        ),
      ).toBe("old");
      expect(
        await readFile(join(directory, "local-update.log"), "utf8"),
      ).toMatch(/installed 0\.1\.2/);
    }, 30000);

    it("rolls back a build that does not match and still starts the app", async () => {
      expect(await run({ [LOCAL_UPDATE_EXECUTABLE]: sha("other") })).toBe(
        "old",
      );
      const names = await readdir(directory);
      expect(names).toContain("win-unpacked-next");
      expect(names).toContain("local-update.json");
      expect(names.some((name) => name.startsWith("previous-standard-"))).toBe(
        false,
      );
      expect(
        await readFile(join(directory, "local-update.log"), "utf8"),
      ).toMatch(/failed/);
    }, 30000);
  });
});
