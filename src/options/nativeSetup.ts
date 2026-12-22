// What the setup commands of AutoApply's native messaging hosts share (claudeSetup.ts, takeoverSetup.ts): registering
// a host with the browsers, and commands that survive being pasted into any shell.
import { toBase64 } from "../shared/base64";

export type SetupOs = "win" | "mac" | "linux";

export interface NativeHost {
  name: string;
  /** No apostrophe: it sits in single-quoted shell strings. */
  description: string;
  /** Where its files go, as each shell writes it. */
  winDir: string;
  unixDir: string;
}

const WIN_KEYS = ["Google\\Chrome", "Microsoft\\Edge", "Chromium", "BraveSoftware\\Brave-Browser"];
const winKeys = WIN_KEYS.map((k) => `'${k}'`).join(", ");
/** Each browser's user-level NativeMessagingHosts parent; only the ones that exist get the manifest. */
const BROWSER_DIRS: Record<"mac" | "linux", string[]> = {
  mac: ["Google/Chrome", "Microsoft Edge", "Chromium", "BraveSoftware/Brave-Browser"].map(
    (b) => `$HOME/Library/Application Support/${b}`,
  ),
  linux: ["google-chrome", "microsoft-edge", "chromium", "BraveSoftware/Brave-Browser"].map(
    (b) => `$HOME/.config/${b}`,
  ),
};

const manifest = (host: NativeHost, id: string, path: string) =>
  JSON.stringify({
    name: host.name,
    description: host.description,
    path,
    type: "stdio",
    allowed_origins: [`chrome-extension://${id}/`],
  });

/** Installer lines, inside a block, that register `$d\file` for the extension `id`. */
export const registerWin = (host: NativeHost, id: string, file: string) => [
  // Windows allows a path relative to the manifest
  `  [IO.File]::WriteAllText("$d\\${host.name}.json", '${manifest(host, id, file)}')`,
  `  foreach ($b in ${winKeys}) {`,
  `    reg add "HKCU\\Software\\$b\\NativeMessagingHosts\\${host.name}" /ve /d "$d\\${host.name}.json" /f | Out-Null`,
  `  }`,
];

/** The same for `$d/file` on macOS and Linux. */
export const registerUnix = (host: NativeHost, os: "mac" | "linux", id: string, file: string) => [
  `m='${manifest(host, id, "__PATH__")}'`,
  `for b in ${BROWSER_DIRS[os].map((p) => `"${p}"`).join(" ")}; do`,
  `  if [ -d "$b" ]; then`,
  `    mkdir -p "$b/NativeMessagingHosts"`,
  `    printf '%s' "$m" | sed "s#__PATH__#$d/${file}#" > "$b/NativeMessagingHosts/${host.name}.json"`,
  `  fi`,
  `done`,
];

/** What the user pastes: the installer, encoded so no shell (PowerShell, bash, zsh, fish) mangles its quoting. */
export function pasteCommand(os: SetupOs, script: string): string {
  const b64 = toBase64(new TextEncoder().encode(script));
  return os === "win"
    ? `iex ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))`
    : `printf '%s' '${b64}' | base64 --decode | sh`;
}

export function removeCommand(os: SetupOs, host: NativeHost): string {
  if (os === "win")
    return `Remove-Item -Recurse -Force "${host.winDir}" -ErrorAction SilentlyContinue; foreach ($b in ${winKeys}) { reg delete "HKCU\\Software\\$b\\NativeMessagingHosts\\${host.name}" /f 2>&1 | Out-Null }`;
  return `rm -rf "${host.unixDir}" ${BROWSER_DIRS[os].map((p) => `"${p}/NativeMessagingHosts/${host.name}.json"`).join(" ")}`;
}
