import { useEffect, useRef, useState } from "preact/hooks";
import { pointAt } from "../../content/yolo/takeover";
import { sleep } from "../../content/fill/events";
import { isErr, send, type Message } from "../../shared/messages";
import { save, useStored } from "../store";
import type { SetupOs } from "../nativeSetup";
import { takeoverCommand, takeoverInstaller, takeoverUninstall } from "../takeoverSetup";

type Check = { state: "busy" | "ok" | "err"; text: string } | null;

/** Setting up and testing the CAPTCHA helper, under its setting in Behavior. */
export function TakeoverSetup() {
  const ready = useStored("takeoverReady");
  /** Set up when the page opened: a test passing now keeps the page still, its target under the mouse. */
  const wasReady = useRef<boolean>();
  wasReady.current ??= ready;
  const [os, setOs] = useState<SetupOs | "unsupported">();
  const [copied, setCopied] = useState(false);
  const [check, setCheck] = useState<Check>(null);
  const spot = useRef<HTMLDivElement>(null);
  const clicked = useRef(false);
  const test = async (restarted?: boolean) => {
    setCheck({ state: "busy", text: "Testing…" });
    clicked.current = false;
    const r = await send({ type: "TAKEOVER_TEST", restarted });
    if (isErr(r)) return setCheck({ state: "err", text: `✗ ${r.error.message}` });
    // The click can reach the page a moment after the helper's answer.
    for (let i = 0; i < 20 && !r.wayland && !clicked.current; i++) await sleep(50);
    if (!r.wayland && !clicked.current)
      return setCheck({ state: "err", text: "✗ The helper clicked, but missed the target. Test again." });
    await save({ takeoverReady: true });
    setCheck({
      state: "ok",
      text: r.wayland
        ? "✓ Connected. Linux Wayland lets no app move the mouse or block input: AutoApply brings the CAPTCHA's tab forward and you move the mouse and click."
        : `✓ Working: the helper clicked the target. Input was blocked for ${r.ms} ms.`,
    });
  };
  useEffect(() => {
    void chrome.runtime
      .getPlatformInfo()
      .then(({ os }) => setOs(os === "win" || os === "mac" || os === "linux" ? os : "unsupported"));
    // The test's target stands in for a CAPTCHA (background/takeover.ts asks where it is).
    const onMessage = (msg: Message, _: unknown, reply: (r: unknown) => void) => {
      if (msg.type !== "CAPTCHA_POINT" || !spot.current) return false;
      void pointAt(spot.current, false, msg.shown).then(reply);
      return true;
    };
    chrome.runtime.onMessage.addListener(onMessage);
    // Reopened by the restart that finishes connecting (background nativeRestart): finish the test begun before it.
    if (location.search === "?takeover-restarted") {
      history.replaceState(null, "", location.pathname + location.hash);
      void test(true);
    }
    return () => chrome.runtime.onMessage.removeListener(onMessage);
  }, []);
  if (!os) return null;
  if (os === "unsupported") return <p class="err">This needs Windows, macOS or Linux.</p>;
  const id = chrome.runtime.id;
  const command = takeoverCommand(os, id);

  const start = async () => {
    // First, inside the click: Chrome only shows the permission prompt for a user gesture.
    const granted = await chrome.permissions.request({ permissions: ["nativeMessaging"] }).catch(() => false);
    if (!granted) return setCheck({ state: "err", text: "✗ AutoApply needs that permission to reach the helper." });
    await test();
  };
  const install = (
    <>
      Paste this into {os === "win" ? "PowerShell" : "Terminal"} and press Enter:
      <pre class="cmd">{command}</pre>
      <button
        type="button"
        class="btn small"
        onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true))}
      >
        {copied ? "Copied" : "Copy command"}
      </button>
      <details>
        <summary>What this runs</summary>
        <pre class="cmd tall">{takeoverInstaller(os, id)}</pre>
      </details>
      <details>
        <summary>Uninstall</summary>
        <pre class="cmd">{takeoverUninstall(os)}</pre>
      </details>
    </>
  );
  return (
    <section class="panel-box">
      <h2>CAPTCHA helper</h2>
      <p>
        Browsers don't let extensions move the mouse, so a small helper on this computer does it. It only holds input,
        moves, and clicks the mouse: it never types or records anything.
      </p>
      <ol class="claude-steps">
        <li>
          <b>Install the helper.</b>{" "}
          {wasReady.current ? (
            <details>
              <summary>Installed. Show the command again</summary>
              {install}
            </details>
          ) : (
            install
          )}
        </li>
        <li>
          <b>Test it.</b> Your mouse jumps to the target below and clicks it. The first time, the browser asks to let
          AutoApply talk to apps on this computer, and AutoApply may restart and reopen this page.
          <div class="row">
            <div class="takeover-spot" ref={spot} aria-hidden="true" onClick={(e) => (clicked.current ||= e.isTrusted)}>
              +
            </div>
            <button
              type="button"
              class="btn primary small"
              disabled={check?.state === "busy"}
              onClick={() => void start()}
            >
              {ready ? "Test again" : "Test"}
            </button>
          </div>
          {check ? (
            <p class={check.state === "err" ? "err" : check.state === "ok" ? "ok" : "muted"} role="status">
              {check.text}
            </p>
          ) : (
            ready && <p class="ok">✓ Set up</p>
          )}
        </li>
      </ol>
    </section>
  );
}
