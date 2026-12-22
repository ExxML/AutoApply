// @vitest-environment node
// The CAPTCHA helper (src/native/takeover.*) for real, on a desktop: it moves and clicks the mouse and blocks input for
// moments, so only with AA_TAKEOVER=1 (CI's "helper" job, on every OS).
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type BrowserContext } from "@playwright/test";
import { afterEach, expect, it } from "vitest";
import { aim, TAKEOVER_HOST } from "../../src/background/takeover";
import { takeoverInstaller } from "../../src/options/takeoverSetup";

const os = process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux";

/** The helper as the setup command leaves it, except that Windows isn't told of it. */
function install(): string {
  const dir = mkdtempSync(join(tmpdir(), "aa helper-"));
  if (os === "win") {
    copyFileSync(resolve(__dirname, "../../src/native/takeover.cs"), join(dir, "takeover.cs"));
    const command = /-Command '(.+)'/.exec(takeoverInstaller("win", "x"))![1];
    execFileSync("powershell", ["-NoProfile", "-Command", command], { env: { ...process.env, AA_HELPER: dir } });
    return join(dir, "takeover.exe");
  }
  const browser = join(dir, os === "mac" ? "Library/Application Support/Google/Chrome" : ".config/google-chrome");
  mkdirSync(browser, { recursive: true });
  const script = join(dir, "install.sh");
  writeFileSync(script, takeoverInstaller(os, "x"));
  execFileSync("sh", [script], { env: { ...process.env, HOME: dir } });
  return JSON.parse(readFileSync(join(browser, "NativeMessagingHosts/com.autoapply.takeover.json"), "utf8")).path;
}

function cursor(): number[] {
  const out =
    os === "win"
      ? execFileSync("powershell", [
          "-NoProfile",
          "-Command",
          `Add-Type 'using System.Runtime.InteropServices; public class C { public struct P { public int X, Y; } [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool GetCursorPos(out P p); }'; [void][C]::SetProcessDPIAware(); $p = New-Object C+P; [void][C]::GetCursorPos([ref]$p); "$($p.X),$($p.Y)"`,
        ])
      : os === "mac"
        ? execFileSync("osascript", [
            "-l",
            "JavaScript",
            "-e",
            `ObjC.import("Cocoa"); const p = $.CGEventGetLocation($.CGEventCreate(null)); p.x + "," + p.y`,
          ])
        : execFileSync("python3", [
            "-c",
            `import ctypes as c
x=c.CDLL("libX11.so.6"); x.XOpenDisplay.restype=c.c_void_p; d=c.c_void_p(x.XOpenDisplay(None)); x.XDefaultRootWindow.restype=c.c_long
v=[c.c_long() for _ in range(2)]+[c.c_int() for _ in range(5)]
x.XQueryPointer(d,c.c_long(x.XDefaultRootWindow(d)),*[c.byref(i) for i in v]); print(v[2].value,v[3].value,sep=",")`,
          ]);
  return out.toString().trim().split(",").map(Number);
}

let stop: () => unknown = () => {};
afterEach(() => stop());

function start(path: string) {
  const p = spawn(path);
  stop = () => void p.kill();
  let buf = Buffer.alloc(0);
  let got: (r: unknown) => void;
  p.stderr.on("data", (d: Buffer) => console.error(d.toString()));
  p.stdout.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    if (buf.length < 4 || buf.length < 4 + buf.readUInt32LE(0)) return;
    const reply = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString());
    buf = buf.subarray(4 + buf.readUInt32LE(0));
    got(reply);
  });
  const closed = new Promise<void>((r) => p.on("close", () => r()));
  const ask = (...m: unknown[]) =>
    new Promise((resolve, reject) => {
      got = resolve;
      void closed.then(() => reject(new Error("the helper stopped")));
      const body = Buffer.from(JSON.stringify(m));
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      p.stdin.write(Buffer.concat([head, body]));
    });
  return { p, ask, closed };
}

it.runIf(process.env.AA_TAKEOVER)(
  "installs, blocks input, moves the mouse, unblocks and stops with the browser",
  async () => {
    const { p, ask, closed } = start(install());
    expect(await ask("nonsense")).toEqual({ ok: false, why: "unknown" });
    const t0 = performance.now();
    expect(await ask("hold")).toEqual({ ok: true });
    const held = performance.now();
    // No browser page is this size, so the guess on screen is used.
    expect(await ask("point", 1, 1, 7, 7, 321.4, 234)).toEqual({ ok: true });
    expect(await ask("release")).toEqual({ ok: true });
    console.log(`${os}: hold ${Math.round(held - t0)} ms, then ${Math.round(performance.now() - held)} ms`);
    expect(cursor()).toEqual([321, 234]);
    expect(await ask("back")).toEqual({ ok: true });
    // Never held for long: 1 to 2 s after a hold with nothing following, it lets go by itself (or by ending).
    await ask("hold");
    await Promise.race([closed, new Promise((r) => setTimeout(r, 2500))]);
    p.stdin.end();
    await closed;
  },
  60_000,
);

/** Asks the helper through the browser, as AutoApply does: on macOS it only clicks for the browser that started it. */
async function connect(context: BrowserContext, profile: string, path: string) {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const origin = `chrome-extension://${new URL(sw.url()).host}`;
  const hosts = join(profile, "NativeMessagingHosts");
  mkdirSync(hosts, { recursive: true });
  writeFileSync(
    join(hosts, `${TAKEOVER_HOST}.json`),
    JSON.stringify({ name: TAKEOVER_HOST, description: "test", path, type: "stdio", allowed_origins: [`${origin}/`] }),
  );
  // A page, not the worker, which the browser may stop.
  const page = await context.newPage();
  await page.goto(`${origin}/page.html`);
  await page.evaluate((n) => void Object.assign(window, { port: chrome.runtime.connectNative(n) }), TAKEOVER_HOST);
  return (...m: unknown[]) =>
    page.evaluate(
      (m) =>
        new Promise((resolve, reject) => {
          const { port } = window as unknown as { port: chrome.runtime.Port };
          port.onMessage.addListener(resolve);
          port.onDisconnect.addListener(() => reject(new Error(chrome.runtime.lastError?.message)));
          port.postMessage(m);
        }),
      m,
    );
}

it.runIf(process.env.AA_TAKEOVER)(
  "clicks a real browser's page once, where it aimed, and never without aiming",
  async () => {
    const path = install();
    const dir = mkdtempSync(join(tmpdir(), "aa-browser-"));
    const ext = join(dir, "extension");
    const profile = join(dir, "profile");
    mkdirSync(ext);
    writeFileSync(join(ext, "sw.js"), "");
    writeFileSync(join(ext, "page.html"), "");
    writeFileSync(
      join(ext, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "Helper test",
        version: "1",
        permissions: ["nativeMessaging"],
        background: { service_worker: "sw.js" },
      }),
    );
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: false,
      viewport: null,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    stop = () => context.close();
    // Windows finds helpers through the registry, where the user's own is: started directly there.
    const helper = os === "win" ? start(path) : undefined;
    if (helper) stop = () => (helper.p.kill(), context.close());
    const ask = helper?.ask ?? (await connect(context, profile, path));

    const page = context.pages()[0];
    await page.setContent('<button style="position:fixed;left:200px;top:150px;width:40px;height:40px">x</button>');
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      for (const type of ["pointerdown", "pointerup", "click", "contextmenu"])
        addEventListener(type, (e) => seen.push(`${type} ${(e.target as Element).tagName} ${e.isTrusted}`), true);
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    await page.bringToFront();
    // A browser just started drops input until it has drawn the page: seconds on a busy machine.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const at = await page.evaluate(() => ({
      box: false,
      x: 220,
      y: 170,
      innerWidth,
      innerHeight,
      outerWidth,
      outerHeight,
      screenX,
      screenY,
      dpr: devicePixelRatio,
    }));

    const point = () => ask("point", ...aim(at, 1, os === "linux"));
    // Nothing aimed at, or let go since: no click.
    expect(await ask("hold")).toEqual({ ok: true });
    expect(await ask("click")).toEqual({ ok: false, why: "expired" });
    expect(await ask("hold")).toEqual({ ok: true });
    await point();
    expect(await ask("release")).toEqual({ ok: true });
    expect(await ask("click")).toEqual({ ok: false, why: "expired" });
    await page.waitForTimeout(300);
    expect(await seen()).toEqual([]);

    expect(await ask("hold")).toEqual({ ok: true });
    await point();
    expect(await ask("click")).toEqual({ ok: true });
    await page.waitForTimeout(500); // long enough for a second click to show
    expect(await seen()).toEqual(["pointerdown BUTTON true", "pointerup BUTTON true", "click BUTTON true"]);
  },
  60_000,
);
