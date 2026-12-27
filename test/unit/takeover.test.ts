// Autofill > Click CAPTCHAs for me: the background's part (background/takeover.ts) with a stand-in helper, where the mouse
// goes (content/yolo/takeover.ts), and the helper's setup command.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aim, giveBack, takeOver, TakeoverError } from "../../src/background/takeover";
import {
  captchaPoint,
  checkBlank,
  frameOrigin,
  needsClick,
  reviveCheck,
  spot,
  takeToCaptcha,
} from "../../src/content/yolo/takeover";
import { takeoverCommand, takeoverInstaller } from "../../src/options/takeoverSetup";
import { installChromeMock } from "./chromeMock";
import { setBody } from "./dom";

const POINT = {
  x: 100,
  y: 200,
  innerWidth: 1000,
  innerHeight: 700,
  outerWidth: 1000,
  outerHeight: 800,
  screenX: 50,
  screenY: 20,
  dpr: 1.5,
  box: false,
};
let calls: string[];
let answers: Record<string, unknown>;
let lost: string | undefined;
let focused: boolean;
let active: number;

beforeEach(() => {
  installChromeMock();
  calls = [];
  answers = {};
  lost = undefined;
  focused = true;
  active = 1;
  Object.assign(chrome.runtime, {
    getPlatformInfo: async () => ({ os: "win" }),
    connectNative: () => {
      let receive: (r: unknown) => void;
      let gone: () => void;
      return {
        onMessage: { addListener: (l: typeof receive) => (receive = l) },
        onDisconnect: { addListener: (l: typeof gone) => (gone = l) },
        disconnect: () => calls.push("disconnect"),
        postMessage: ([name]: string[]) => {
          calls.push(name);
          queueMicrotask(() => {
            if (lost === undefined) return receive(answers[name] ?? { ok: true });
            Object.assign(chrome.runtime, { lastError: { message: lost } });
            gone();
          });
        },
      };
    },
  });
  Object.assign(chrome, {
    tabs: {
      get: async (id: number) => ({ id, windowId: 7, groupId: -1, active: id === active }),
      getZoom: async () => 1,
      query: async () => [{ id: active }],
      update: vi.fn(async (id: number) => {
        calls.push(`tab ${id}`);
        active = id;
      }),
      sendMessage: vi.fn(async () => POINT),
    },
    windows: {
      get: async () => ({ focused, left: 50, top: 20, width: 1000, height: 800 }),
      update: vi.fn(async () => calls.push("focus")),
    },
  });
});

describe("takeOver", () => {
  it("waits for the user to let go of a tab they're dragging", async () => {
    let drags = 2;
    const get = chrome.tabs.get;
    chrome.tabs.get = (async (id: number) => ({ ...(await get(id)), groupId: 5 })) as typeof get;
    Object.assign(chrome, {
      tabGroups: {
        update: async () => {
          if (drags-- > 0) throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
        },
      },
    });
    expect(await takeOver(2)).toMatchObject({ pointed: true, clicked: true });
    expect(drags).toBe(-1);
    await giveBack(2);
  });
  it("blocks input, moves the mouse, shows the tab, then clicks, and returns the user after", async () => {
    expect(await takeOver(2)).toMatchObject({ pointed: true, clicked: true });
    expect(calls).toEqual(["hold", "point", "tab 2", "focus", "point", "click"]);
    await giveBack(3); // another tab's
    await giveBack(2);
    expect(calls.slice(6)).toEqual(["tab 1", "back", "disconnect"]);
    await giveBack(2);
    expect(calls).toHaveLength(9);
  });

  it("leaves a user who moved on where they are", async () => {
    await takeOver(2);
    active = 5;
    await giveBack(2);
    expect(calls.slice(6)).toEqual(["disconnect"]);
    active = 1;
    await takeOver(2);
    focused = false;
    await giveBack(2);
    expect(calls.slice(13)).toEqual(["disconnect"]);
  });

  it("remembers the tab before through a second check in the same tab", async () => {
    await takeOver(2);
    await takeOver(2);
    await giveBack(2);
    expect(calls.slice(-3)).toEqual(["tab 1", "back", "disconnect"]);
    expect(calls.filter((c) => c === "disconnect")).toHaveLength(1);
  });

  it("has another tab's CAPTCHA wait its turn", async () => {
    await takeOver(2);
    const second = takeOver(3);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).not.toContain("tab 3");
    await giveBack(2);
    await second;
    expect(calls).toContain("tab 3");
    await giveBack(3);
  });

  it("doesn't wait on a CAPTCHA whose tab was closed", async () => {
    await takeOver(2);
    const get = chrome.tabs.get;
    chrome.tabs.get = (async (id: number) => (id === 2 ? Promise.reject(new Error("No tab")) : get(id))) as never;
    await takeOver(3);
    expect(calls.slice(6, 8)).toEqual(["disconnect", "hold"]);
    await giveBack(3);
  });

  it("switches nothing when the helper refuses or is missing", async () => {
    answers.hold = { ok: false, why: "fullscreen" };
    await expect(takeOver(2)).rejects.toThrow(/full-screen/);
    lost = "Specified native messaging host not found.";
    await expect(takeOver(2)).rejects.toThrow(/isn't installed/);
    lost = "Access to the specified native messaging host is forbidden.";
    await expect(takeOver(2)).rejects.toThrow(/another copy/);
    Object.assign(chrome.runtime, { connectNative: undefined });
    await expect(takeOver(2)).rejects.toBeInstanceOf(TakeoverError);
    expect(calls.join()).not.toMatch(/tab|focus/);
  });

  it("leaves the click to the user when the helper can't make it", async () => {
    answers.click = { ok: false, why: "permission" };
    expect(await takeOver(2)).toMatchObject({
      pointed: true,
      clicked: false,
      why: expect.stringMatching(/Accessibility/),
    });
    expect(calls).not.toContain("tab 1"); // still on the CAPTCHA
    await giveBack(2);
  });

  it("unblocks at once and says so when the page shows no CAPTCHA", async () => {
    vi.mocked(chrome.tabs.sendMessage).mockResolvedValue(null as never);
    expect(await takeOver(2)).toMatchObject({ pointed: false });
    expect(calls).toEqual(["hold", "tab 2", "focus", "release"]);
    await giveBack(2);
  });

  describe("a checkbox still loading", () => {
    /** Drawn from the nth time it is asked on. */
    const drawn = (from: number) => {
      let n = 0;
      vi.mocked(chrome.tabs.sendMessage).mockImplementation((async (_: number, m: { type: string }) => {
        if (m.type !== "CAPTCHA_DRAWN") return { ...POINT, box: true };
        calls.push("ask");
        return ++n >= from || undefined;
      }) as never);
    };

    it("is waited on before anything is blocked", async () => {
      drawn(4);
      expect(await takeOver(2)).toMatchObject({ pointed: true });
      expect(calls.join(" ")).toBe("ask ask ask ask hold point tab 2 focus ask point click");
      await giveBack(2);
    });

    it("drawn only once shown, gets the mouse and the click only then", async () => {
      vi.useFakeTimers();
      drawn(Infinity);
      vi.mocked(chrome.windows.update).mockImplementation((async () => (calls.push("focus"), drawn(5))) as never);
      const r = takeOver(2);
      await vi.advanceTimersByTimeAsync(7000);
      expect(await r).toMatchObject({ pointed: true });
      expect(calls.slice(calls.indexOf("hold")).join(" ")).toBe("hold tab 2 focus ask ask ask ask ask point click");
      await giveBack(2);
      vi.useRealTimers();
    });

    it("never drawn, leaves the mouse alone, except on the last try", async () => {
      vi.useFakeTimers();
      drawn(Infinity);
      const one = takeOver(2);
      await vi.advanceTimersByTimeAsync(7000);
      expect(await one).toMatchObject({ pointed: false });
      expect(calls).not.toContain("point");
      const last = takeOver(2, 0, "", true);
      await vi.advanceTimersByTimeAsync(7000);
      expect(await last).toMatchObject({ pointed: true });
      await giveBack(2);
      vi.useRealTimers();
    });

    it("that passes by itself meanwhile disturbs no one", async () => {
      drawn(Infinity);
      vi.mocked(chrome.tabs.sendMessage).mockResolvedValueOnce({ ...POINT, box: true } as never);
      setTimeout(() => vi.mocked(chrome.tabs.sendMessage).mockResolvedValue(null as never), 60);
      await expect(takeOver(2)).rejects.toThrow(/passed by itself/);
      expect(calls.join()).not.toMatch(/hold|tab|focus/);
    });
  });

  /** Notes each request to the helper in full. */
  const spyPosts = () => {
    const posted = vi.fn();
    const connect = chrome.runtime.connectNative;
    Object.assign(chrome.runtime, {
      connectNative: (n: string) => {
        const p = connect(n);
        const post = p.postMessage;
        p.postMessage = (m: unknown) => (posted(m), post(m));
        return p;
      },
    });
    return posted;
  };

  it("aims by the browser's account of the window while a hidden tab gives its page's size", async () => {
    const posted = spyPosts();
    vi.mocked(chrome.tabs.sendMessage).mockResolvedValueOnce({ ...POINT, outerHeight: 700 } as never);
    await takeOver(2);
    expect(posted.mock.calls[1][0]).toEqual(["point", 150, 300, 1500, 1050, 150, 320]);
    expect(posted.mock.calls[2][0]).toEqual(posted.mock.calls[1][0]);
    await giveBack(2);
  });

  it("measures an embedded form's CAPTCHA from its frame's place in the page", async () => {
    const posted = spyPosts();
    vi.mocked(chrome.tabs.sendMessage).mockImplementation((async (_: number, m: { type: string }) =>
      m.type === "FRAME_ORIGIN" ? { ...POINT, x: 10, y: 20, dpr: 1 } : { ...POINT, x: 1, y: 2 }) as never);
    await takeOver(2, 9, "https://forms.example/");
    expect(posted.mock.calls[1][0].slice(0, 5)).toEqual(["point", 11, 22, 1000, 700]);
    await giveBack(2);
  });
});

it("gives the helper page pixels and the window's own guess on screen", () => {
  // 100 px of browser above the page; a 150% screen.
  expect(aim(POINT, 1, false)).toEqual([150, 300, 1500, 1050, 150, 320]);
  expect(aim(POINT, 1, true).slice(4)).toEqual([225, 480]);
  // Zoomed to 150% on a 100% screen: the page is 1050 logical pixels tall.
  expect(aim({ ...POINT, outerWidth: 1500, outerHeight: 1150 }, 1.5, true).slice(4)).toEqual([200, 420]);
  // A window with 4 px borders, and one with a side panel.
  expect(aim({ ...POINT, outerWidth: 1008, outerHeight: 804 }, 1, false).slice(4)).toEqual([154, 320]);
  expect(aim({ ...POINT, outerWidth: 1400 }, 1, false).slice(4)).toEqual([150, 320]);
});

describe("where the mouse goes", () => {
  const frame = (src: string, w: number, h: number, at = 0) => {
    const f = document.createElement("iframe");
    f.setAttribute("src", `about:blank#${src}`);
    f.getBoundingClientRect = () => new DOMRect(at, at, w, h);
    Object.defineProperty(f, "clientWidth", { value: w });
    Object.defineProperty(f, "clientHeight", { value: h });
    f.scrollIntoView = () => undefined;
    document.body.append(f);
    return f;
  };

  it("on the checkbox of a one-row widget, else in the middle", async () => {
    expect(spot({ width: 304, height: 78 }, true)).toEqual({ x: 26, y: 39 });
    expect(spot({ width: 158, height: 138 }, true)).toEqual({ x: 26, y: 36 });
    expect(spot({ width: 400, height: 580 }, true)).toEqual({ x: 200, y: 290 });
    expect(spot({ width: 60, height: 60 }, false)).toEqual({ x: 30, y: 30 });
    setBody("");
    expect(await captchaPoint(false)).toBeNull();
    frame("https://www.google.com/recaptcha/api2/anchor?size=normal", 304, 78, 10);
    expect(needsClick()).toBe(true);
    expect(await captchaPoint(false)).toMatchObject({ x: 36, y: 49 });
  });

  it("lets Cloudflare's check try by itself first", () => {
    setBody("");
    frame("https://challenges.cloudflare.com/turnstile/x", 300, 65);
    expect(needsClick()).toBe(false);
  });

  it("finds an embedded form's frame by its site, else the largest", () => {
    setBody("");
    frame("ad", 100, 100, 1);
    frame("form", 600, 900, 50);
    expect(frameOrigin("https://jobs.example/form")).toMatchObject({ x: 50, y: 50 });
  });
});

describe("a Cloudflare check the page moved, dead and blank (UKG's sign-up)", () => {
  let blank: boolean;
  let restarts: number;
  let tab: boolean;
  const restarted = () => void restarts++;
  beforeEach(() => {
    blank = true;
    restarts = 0;
    tab = true;
    setBody("");
    const f = document.createElement("iframe");
    f.setAttribute("src", "about:blank#https://challenges.cloudflare.com/turnstile/x");
    f.getBoundingClientRect = () => new DOMRect(0, 0, 300, 65);
    document.body.append(f);
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockImplementation(() => tab);
    chrome.runtime.sendMessage = (async () => ({ blank })) as never;
    document.addEventListener("autoapply-check-restart", restarted);
    return () => {
      reviveCheck(() => true); // ends the last test's watch
      document.removeEventListener("autoapply-check-restart", restarted);
      vi.useRealTimers();
      vi.restoreAllMocks();
    };
  });

  it("is restarted, and its frame gone meanwhile doesn't read as passed", async () => {
    let gone = false;
    const cleared = reviveCheck(() => gone);
    await vi.advanceTimersByTimeAsync(3000);
    expect(restarts).toBe(0); // one still loading is blank for a moment
    await vi.advanceTimersByTimeAsync(2000);
    expect(restarts).toBe(1);
    [blank, gone] = [false, true];
    expect(cleared()).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(cleared()).toBe(true);
  });

  it("is restarted again when showing its tab moves it, three times at most", async () => {
    blank = false;
    reviveCheck(() => false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(restarts).toBe(0); // a live one is left alone
    [blank, tab] = [true, false];
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(6000);
    expect(restarts).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(restarts).toBe(3);
  });

  it("shows no text in its own frame, where a live one always does", () => {
    const { happyDOM } = window as unknown as { happyDOM: { setURL(u: string): void } };
    const before = location.href;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(10);
    const dead = `<div><div style="display:none"><span>Verifying...</span></div></div>`;
    setBody(dead);
    expect(checkBlank()).toBe(false); // not Cloudflare's frame
    happyDOM.setURL("https://challenges.cloudflare.com/turnstile/f/av0");
    expect(checkBlank()).toBe(true);
    setBody(dead.replace(' style="display:none"', ""));
    expect(checkBlank()).toBe(false);
    happyDOM.setURL(before);
  });
});

describe("the helper's setup command", () => {
  it.each(["win", "mac", "linux"] as const)("%s: decodes to an installer with this extension's ID", (os) => {
    const script = takeoverInstaller(os, "abcdefghijklmnopabcdefghijklmnop");
    const b64 = /'([A-Za-z0-9+/=]{100,})'/.exec(takeoverCommand(os, "abcdefghijklmnopabcdefghijklmnop"))![1];
    expect(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))).toBe(script);
    expect(script).toContain('"allowed_origins":["chrome-extension://abcdefghijklmnopabcdefghijklmnop/"]');
    expect(script).toContain("AutoApply's CAPTCHA helper");
    // The heredoc (or here-string) around the helper ends only where meant.
    expect(script.split("\n").filter((l) => l === "AUTOAPPLY_HOST" || l.startsWith("'@"))).toHaveLength(1);
  });
});

describe("waiting on the user", () => {
  const sent: string[] = [];
  let shown: boolean;
  beforeEach(() => {
    sent.length = 0;
    shown = true;
    setBody("<p>check</p>");
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    chrome.runtime.sendMessage = (async (m: { type: string }) => {
      sent.push(m.type);
      return { shown, pointed: true };
    }) as never;
    return () => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    };
  });
  const run = (cleared: () => boolean) => {
    const t0 = Date.now();
    return takeToCaptcha(cleared).then((r) => [r, Math.round((Date.now() - t0) / 1000)]);
  };

  it("gives 10 s for a click", async () => {
    const r = run(() => false);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await r).toEqual(["left", 10]);
    expect(sent).toEqual(["CAPTCHA_TAKEOVER", "CAPTCHA_DONE"]);
  });

  it("gives a press on the page 2 min more, and ends once it clears", async () => {
    let ok = false;
    const r = run(() => ok);
    await vi.advanceTimersByTimeAsync(1000);
    const e = new Event("pointerdown");
    Object.defineProperty(e, "isTrusted", { value: true });
    window.dispatchEvent(e);
    await vi.advanceTimersByTimeAsync(60_000);
    ok = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await r).toEqual(["cleared", 61]);
  });

  it("ends as soon as the user leaves the tab", async () => {
    const r = run(() => false);
    await vi.advanceTimersByTimeAsync(2000);
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await r)[0]).toBe("left");
  });

  it("does nothing more when it wasn't taken (the setting off, no helper)", async () => {
    shown = false;
    expect(await run(() => false)).toEqual(["off", 0]);
    expect(sent).toEqual(["CAPTCHA_TAKEOVER"]);
  });
});
