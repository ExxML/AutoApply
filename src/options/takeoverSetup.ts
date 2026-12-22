// The one-time terminal command that installs the CAPTCHA helper (src/native/takeover.*) and registers it.
import { TAKEOVER_HOST } from "../background/takeover";
import hostCs from "../native/takeover.cs?raw";
import hostJs from "../native/takeover.js?raw";
import hostPy from "../native/takeover.py?raw";
import { pasteCommand, registerUnix, registerWin, removeCommand, type NativeHost, type SetupOs } from "./nativeSetup";

const HOST: NativeHost = {
  name: TAKEOVER_HOST,
  description: "AutoApply CAPTCHA helper",
  winDir: "$env:LOCALAPPDATA\\AutoApply\\captcha-helper",
  unixDir: "$HOME/.autoapply/captcha-helper",
};
const DONE = "The CAPTCHA helper is installed. Go back to AutoApply and click Test.";

/** The readable installer script (shown under "What this runs"). */
export function takeoverInstaller(os: SetupOs, id: string): string {
  if (os === "win")
    return [
      `& {`,
      `  $d = "${HOST.winDir}"`,
      `  New-Item -ItemType Directory -Force $d | Out-Null`,
      `  Remove-Item "$d\\takeover.exe" -Force -ErrorAction SilentlyContinue`,
      `  [IO.File]::WriteAllText("$d\\takeover.cs", @'\n${hostCs.replace(/\r?\n$/, "")}\n'@)`,
      // Windows PowerShell, whichever PowerShell this is pasted into: the newer one can't compile programs.
      `  $env:AA_HELPER = $d`,
      `  powershell -NoProfile -Command 'Add-Type -Path $env:AA_HELPER\\takeover.cs -OutputAssembly $env:AA_HELPER\\takeover.exe -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms,System.Drawing'`,
      `  if (-not (Test-Path "$d\\takeover.exe")) { Write-Host "Windows couldn't build the helper (see above)." -ForegroundColor Red; return }`,
      ...registerWin(HOST, id, "takeover.exe"),
      `  Write-Host "${DONE}" -ForegroundColor Green`,
      `}`,
    ].join("\n");
  const [file, source] = os === "mac" ? ["takeover.js", hostJs] : ["takeover.py", hostPy];
  return [
    `set -e`,
    ...(os === "linux"
      ? [`command -v python3 > /dev/null || { echo "Install python3, then run this again."; exit 1; }`]
      : []),
    `d="${HOST.unixDir}"`,
    `mkdir -p "$d"`,
    `cat > "$d/${file}" <<'AUTOAPPLY_HOST'\n${source.replace(/\r?\n$/, "")}\nAUTOAPPLY_HOST`,
    `chmod +x "$d/${file}"`,
    ...registerUnix(HOST, os, id, file),
    `echo "${DONE}"`,
  ].join("\n");
}

export const takeoverCommand = (os: SetupOs, id: string) => pasteCommand(os, takeoverInstaller(os, id));
export const takeoverUninstall = (os: SetupOs) => removeCommand(os, HOST);
