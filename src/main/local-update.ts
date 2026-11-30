import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";

const POLL_INTERVAL = 3000;
export const LOCAL_UPDATE_EXECUTABLE = "AWS Log Explorer.exe";
const pendingSchema = z.object({
  version: z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/),
});

/**
 * Where scripts/local-update.py stages a new local build: the folder that
 * holds `win-unpacked`. Installed copies have no such folder, so they never
 * look for local updates.
 */
export function localUpdateDirectory(options: {
  packaged: boolean;
  platform: string;
  executable: string;
  testDirectory?: string;
}): string | undefined {
  if (options.testDirectory) return options.testDirectory;
  const folder = dirname(options.executable);
  return options.packaged &&
    options.platform === "win32" &&
    basename(folder) === "win-unpacked"
    ? dirname(folder)
    : undefined;
}

/**
 * Installs the staged build once the app has exited: it swaps
 * `win-unpacked-next` in for `win-unpacked`, keeps the old folder as a
 * backup, checks the files listed in `local-update.json`, rolls back on any
 * failure and starts the app again either way. It runs from PowerShell,
 * because the app's own files are locked until it exits.
 */
export const INSTALL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$release = $env:LOCAL_UPDATE_RELEASE
$exe = $env:LOCAL_UPDATE_EXECUTABLE
$target = Join-Path $release 'win-unpacked'
$next = Join-Path $release 'win-unpacked-next'
$pending = Join-Path $release 'local-update.json'
# Windows PowerShell returns a parsed array as one item; the pipe unrolls it.
$arguments = @(ConvertFrom-Json $env:LOCAL_UPDATE_ARGS | ForEach-Object { $_ })
function Log($message) {
  $time = (Get-Date).ToUniversalTime().ToString('s')
  Add-Content -LiteralPath (Join-Path $release 'local-update.log') -Value "$time $message"
}
function Start-App {
  if ($env:LOCAL_UPDATE_NO_LAUNCH) {
    ConvertTo-Json -InputObject @{ args = [object[]]$arguments } |
      Set-Content -LiteralPath (Join-Path $release 'local-update-launched.json')
    return
  }
  $path = Join-Path $target $exe
  $quoted = @($arguments | ForEach-Object { '"' + ($_ -replace '"', '\"') + '"' })
  if ($quoted.Count) { Start-Process -FilePath $path -ArgumentList $quoted -WorkingDirectory $target }
  else { Start-Process -FilePath $path -WorkingDirectory $target }
}
Log "installer for $($env:LOCAL_UPDATE_VERSION) started"
try {
  $app = Get-Process -Id ([int]$env:LOCAL_UPDATE_PID) -ErrorAction SilentlyContinue
  if ($app) { $app.WaitForExit() }
  $manifest = Get-Content -Raw -LiteralPath $pending | ConvertFrom-Json
  if ($manifest.version -ne $env:LOCAL_UPDATE_VERSION) { throw 'another build replaced this one' }
  if (-not (Test-Path -LiteralPath (Join-Path $next $exe))) { throw 'the staged build is missing' }
  $backup = Join-Path $release ('previous-standard-' + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))
  New-Item -ItemType Directory -Path $backup | Out-Null
  # Helper processes of the app can hold its files for a moment.
  $deadline = (Get-Date).AddSeconds(60)
  while ($true) {
    try { Move-Item -LiteralPath $target -Destination (Join-Path $backup 'win-unpacked'); break }
    catch {
      if ((Get-Date) -gt $deadline) { Remove-Item -LiteralPath $backup; throw 'the app folder stayed locked' }
      Start-Sleep -Milliseconds 500
    }
  }
  try {
    Move-Item -LiteralPath $next -Destination $target
    if ($manifest.files) {
      foreach ($file in $manifest.files.PSObject.Properties) {
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $target $file.Name)).Hash.ToLowerInvariant()
        if ($hash -ne $file.Value) { throw "$($file.Name) does not match the staged build" }
      }
    }
  } catch {
    if (Test-Path -LiteralPath $target) { Move-Item -LiteralPath $target -Destination $next }
    Move-Item -LiteralPath (Join-Path $backup 'win-unpacked') -Destination $target
    Remove-Item -LiteralPath $backup
    throw
  }
  Remove-Item -LiteralPath $pending
  Log "installed $($env:LOCAL_UPDATE_VERSION), previous version kept in $backup"
} catch {
  Log "update to $($env:LOCAL_UPDATE_VERSION) failed: $_"
}
Start-App
`;

export interface InstallRequest {
  directory: string;
  version: string;
  pid: number;
  args: string[];
  /** Tests check the result instead of starting the app. */
  launch: boolean;
}

/** Starts the installer, independent of the app that is about to exit. */
export function spawnInstaller(request: InstallRequest): ChildProcess {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    // Editors built on Electron set ELECTRON_RUN_AS_NODE.
    Object.entries(process.env).filter(
      ([name]) => !name.toUpperCase().startsWith("ELECTRON_"),
    ),
  );
  Object.assign(env, {
    LOCAL_UPDATE_RELEASE: request.directory,
    LOCAL_UPDATE_EXECUTABLE: LOCAL_UPDATE_EXECUTABLE,
    LOCAL_UPDATE_VERSION: request.version,
    LOCAL_UPDATE_PID: String(request.pid),
    LOCAL_UPDATE_ARGS: JSON.stringify(request.args),
  });
  if (!request.launch) env.LOCAL_UPDATE_NO_LAUNCH = "1";
  // A script file beside the builds: cmd.exe limits command lines to 8191
  // characters. "start" gives PowerShell a hidden console of its own, outside
  // the job that ends the app's other child processes when it exits.
  const script = join(request.directory, "local-update-install.ps1");
  writeFileSync(script, "﻿" + INSTALL_SCRIPT, "utf8");
  const child = spawn(
    "cmd.exe",
    [
      `/d /c start "" /min powershell.exe -WindowStyle Hidden -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${script}"`,
    ],
    {
      env,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
    },
  );
  child.unref();
  return child;
}

/**
 * Offers a build that scripts/local-update.py staged beside the app. The
 * staged build stays on disk, so the offer survives restarts of the app and
 * of the computer until it is installed or replaced.
 */
export class LocalUpdates {
  version: string | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private installer: ChildProcess | undefined;
  constructor(
    private readonly directory: string | undefined,
    private readonly currentVersion: string,
    private readonly onChange: (version: string | null) => void,
    private readonly options: {
      launch?: boolean;
      spawn?: (request: InstallRequest) => ChildProcess;
    } = {},
  ) {}
  async start(): Promise<void> {
    if (!this.directory || this.timer) return;
    this.timer = setInterval(() => void this.check(), POLL_INTERVAL);
    this.timer.unref();
    await this.check();
  }
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
  async check(): Promise<string | null> {
    const version = await this.read();
    if (version !== this.version) {
      this.version = version;
      this.onChange(version);
    }
    return version;
  }
  /** Starts the installer, which waits for this app to exit; false when no build is staged. */
  async install(pid: number, args: string[]): Promise<boolean> {
    const version = await this.check();
    if (!version || this.installer) return Boolean(version && this.installer);
    this.installer = (this.options.spawn ?? spawnInstaller)({
      directory: this.directory!,
      version,
      pid,
      args,
      launch: this.options.launch ?? true,
    });
    return true;
  }
  /** The app stays open after all: the installer must not wait for it. */
  cancelInstall(): void {
    this.installer?.kill();
    this.installer = undefined;
  }
  private async read(): Promise<string | null> {
    if (!this.directory) return null;
    const path = join(this.directory, "local-update.json");
    try {
      const { size } = await stat(path);
      if (size > 4096) return null;
      const { version } = pendingSchema.parse(
        JSON.parse(await readFile(path, "utf8")),
      );
      const staged = await stat(
        join(this.directory, "win-unpacked-next", LOCAL_UPDATE_EXECUTABLE),
      );
      return version === this.currentVersion || !staged.isFile()
        ? null
        : version;
    } catch {
      return null;
    }
  }
}
