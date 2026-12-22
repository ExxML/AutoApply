// The one-time terminal command that installs the Claude bridge (src/native) and registers it with the browsers.
import { BRIDGE_HOST } from "../background/claude/bridge";
import hostPs1 from "../native/host.ps1?raw";
import hostSh from "../native/host.sh?raw";
import { pasteCommand, registerUnix, registerWin, removeCommand, type NativeHost, type SetupOs } from "./nativeSetup";

const NOT_FOUND =
  "Claude Code isn't installed (or isn't on PATH): install it from https://code.claude.com/docs/en/setup, sign in, then run this again.";
const DONE = "AutoApply can now use Claude Code. Go back to AutoApply and click Test connection.";

const WIN_DIR = "$env:LOCALAPPDATA\\AutoApply\\claude-bridge";
const UNIX_DIR = "$HOME/.autoapply/claude-bridge";
const HOST: NativeHost = {
  name: BRIDGE_HOST,
  description: "AutoApply bridge to Claude Code",
  winDir: WIN_DIR,
  unixDir: UNIX_DIR,
};

/** The readable installer script (shown under "What this runs"). */
export function installerScript(os: SetupOs, id: string): string {
  if (os === "win")
    return [
      `$c = (Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source`,
      `if (-not $c) { Write-Host "${NOT_FOUND}" -ForegroundColor Red } else {`,
      `  $d = "${WIN_DIR}"`,
      `  New-Item -ItemType Directory -Force $d | Out-Null`,
      `  [IO.File]::WriteAllText("$d\\host.ps1", @'\n${hostPs1.replace(/\r?\n$/, "")}\n'@)`,
      `  [IO.File]::WriteAllText("$d\\host.cmd", '@powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0host.ps1"')`,
      `  [IO.File]::WriteAllText("$d\\claude-path.txt", $c)`,
      ...registerWin(HOST, id, "host.cmd"),
      `  Write-Host "${DONE}" -ForegroundColor Green`,
      `}`,
    ].join("\n");
  return [
    `set -e`,
    `c=$(command -v claude || true)`,
    `if [ -z "$c" ]; then echo "${NOT_FOUND}"; exit 1; fi`,
    `d="${UNIX_DIR}"`,
    `mkdir -p "$d"`,
    `cat > "$d/host.sh" <<'AUTOAPPLY_HOST'\n${hostSh.replace(/\r?\n$/, "")}\nAUTOAPPLY_HOST`,
    `chmod +x "$d/host.sh"`,
    `printf %s "$c" > "$d/claude-path"`,
    ...registerUnix(HOST, os, id, "host.sh"),
    `echo "${DONE}"`,
  ].join("\n");
}

export const setupCommand = (os: SetupOs, id: string) => pasteCommand(os, installerScript(os, id));
export const uninstallCommand = (os: SetupOs) => removeCommand(os, HOST);
