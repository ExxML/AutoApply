// Runs in the page's own (MAIN) world. In a hidden tab Chrome wakes the page's timers at most once a second, so a
// widget's search debounce or next-page loader would stall a fill the user left running in the background. While a
// fill runs there, short timers are also fired by the content script's unthrottled sleep (fill/events.ts); the
// page's own timer stays as the fallback. Outside a fill, or in a visible tab, nothing changes.
// YOLO's hidden host (an offscreen document's frame) can throttle timers the same way while reporting itself visible.
// The page's own functions are replaced only while a fill runs (in the host, from the start: its pages need them as
// they load): bot checks (CAPTCHAs) take a patched built-in for a sign of automation.
const ao = location.ancestorOrigins;
const inHost = !!ao?.length && ao[ao.length - 1].startsWith("chrome-extension://");
let filling = false;
const w = window as unknown as Record<string, unknown>;
/** name → [our replacement, the page's own] */
const swaps: [string, unknown, unknown][] = [];
const patch = (name: string, fn: unknown) => swaps.push([name, fn, w[name]]);
const swap = (on: boolean) => {
  for (const [name, patched, orig] of swaps)
    if (on) w[name] = patched;
    else if (w[name] === patched) w[name] = orig; // unless the page replaced it meanwhile
};
document.addEventListener("autoapply-fill-start", () => {
  filling = true;
  swap(true);
});
document.addEventListener("autoapply-fill-end", () => {
  filling = false;
  if (!inHost) swap(false);
});

// A hidden YOLO run's page never asks "Leave site?": the run navigates and closes it itself. Chrome shows the prompt
// once the page had a click (real input's count), and it held Oscorp's background tab open, stalling the queue behind it.
// Ours is the page's first beforeunload listener, so the page's own never run; the driver's (content/yolo/driver.ts)
// hears it as autoapply-leaving instead.
let yoloPage = inHost;
document.addEventListener("autoapply-yolo", () => (yoloPage = true));
addEventListener(
  "beforeunload",
  (e) => {
    if (!yoloPage) return;
    e.stopImmediatePropagation();
    document.dispatchEvent(new Event("autoapply-leaving"));
  },
  true,
);

const pending = new Map<string, () => void>();
const set = window.setTimeout;
const clear = window.clearTimeout;
/**
 * When one of the host page's own short timers last ran over 250 ms late. Chrome 156 runs them on time there, so
 * each relayed timer is a round trip through the extension (its pages and service worker) for nothing: a busy page
 * sent thousands a second and froze the popup. Relayed only around a late one, in case Chrome throttles it again.
 */
let lateAt = -Infinity;

patch("setTimeout", function (handler: TimerHandler, ms = 0, ...args: unknown[]) {
  if (!filling || !(document.hidden || inHost) || typeof handler !== "function" || ms >= 1000)
    return set(handler, ms, ...args);
  let done = false;
  const run = () => {
    pending.delete(key);
    if (done) return; // whichever fires first; the page's own timer still measures how late it runs
    done = true;
    (handler as (...a: unknown[]) => void)(...args);
  };
  const t0 = performance.now();
  const id = set(() => {
    if (performance.now() - t0 > ms + 250) lateAt = performance.now();
    run();
  }, ms);
  const key = String(id);
  if (document.hidden || performance.now() - lateAt < 10_000) {
    pending.set(key, run);
    document.dispatchEvent(new CustomEvent("autoapply-timer", { detail: `${key}:${ms}` }));
  }
  return id;
});

function clearTimer(id?: number) {
  pending.delete(String(id));
  clear(id);
}
patch("clearTimeout", clearTimer);

document.addEventListener("autoapply-timer-fire", (e) => pending.get((e as CustomEvent<string>).detail)?.());

// Some ordinary form widgets reveal their popup in an animation frame (BambooHR's country menu).
// Chrome doesn't deliver frames in an inactive tab. Only back them up during a fill in that tab.
if (!inHost) {
  const requestFrame = window.requestAnimationFrame.bind(window);
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  const backups = new Map<number, number>();
  const clearBackup = (id: number) => {
    const timer = backups.get(id);
    if (timer !== undefined) clearTimer(timer);
    backups.delete(id);
  };
  patch("requestAnimationFrame", function (callback: FrameRequestCallback) {
    if (!filling || !document.hidden) return requestFrame(callback);
    const id = requestFrame((time) => {
      clearBackup(id);
      callback(time);
    });
    backups.set(
      id,
      window.setTimeout(() => {
        backups.delete(id);
        if (!filling || !document.hidden) return;
        cancelFrame(id);
        callback(performance.now());
      }, 16),
    );
    return id;
  });
  patch("cancelAnimationFrame", function (id: number) {
    clearBackup(id);
    cancelFrame(id);
  });
  document.addEventListener("autoapply-fill-end", () => {
    for (const id of backups.keys()) clearBackup(id);
  });
}

// Ashby saves each answer as its own request and keeps only the last of overlapping ones: a fill waits for the ones
// in flight (fill/engine.ts), counted here where the page's own fetch runs.
if (/(^|\.)ashbyhq\.com$/.test(location.hostname)) {
  const f = window.fetch;
  let n = 0;
  const mark = () => document.documentElement?.setAttribute("data-autoapply-net", String(n));
  patch("fetch", function (this: unknown, ...a: Parameters<typeof fetch>) {
    n++;
    mark();
    return f.apply(this, a).finally(() => {
      n--;
      mark();
    });
  });
}
// A page's alert() ("You have Uploaded Resume Successfully." on Hamlin's) blocks the page until someone presses OK, and
// the hidden host's would pop up over whatever the user has open. OK is its only answer, so it is skipped, and the
// driver told what it said (content/yolo/driver.ts).
patch("alert", (text?: unknown) => {
  document.dispatchEvent(new CustomEvent("autoapply-alert", { detail: String(text ?? "") }));
});
if (inHost) swap(true);

// The host renders no frames, so Chrome never has idle time to give: a page hydrating from an idle callback (Remix:
// Greenhouse's job boards) would never get its event handlers, and every dropdown stays dead. Run them on a timer.
// Animation frames never come either, and resize and intersection observers, which report from the rendering steps,
// never call back: a virtualized list (Workday's "How did you hear about us?") keeps two rows in a 1 px box forever.
// Stand-ins: a timer for frames, and observers that measure when observing starts and after the DOM changes.
// A YOLO tab loaded again to draw its page (below) gets the idle time and observers too: Phenom draws a posting
// (Best For You's) in them, and a hidden tab has neither.
const frames = inHost ? undefined : framesFromStart();
if (inHost || frames === "once") {
  window.requestIdleCallback = ((cb: IdleRequestCallback) =>
    window.setTimeout(
      () => cb({ didTimeout: false, timeRemaining: () => 50 }),
      1,
    )) as typeof window.requestIdleCallback;
  window.cancelIdleCallback = (id: number) => window.clearTimeout(id);
}
if (inHost) {
  window.requestAnimationFrame = (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16);
  window.cancelAnimationFrame = (id: number) => window.clearTimeout(id);
}
if (inHost || frames === "once") {
  type Watch = {
    el: Element;
    last: string;
    key: (r: DOMRect, el: Element) => string;
    entry: (el: Element, r: DOMRect) => object;
    /** Its observer's callback. */
    report: (entries: object[]) => void;
  };
  const watches = new Set<Watch>();
  let checking = false;
  const check = () => {
    if (checking || !watches.size) return; // no timer per DOM change while nothing is observed
    checking = true;
    window.setTimeout(() => {
      checking = false;
      // One call for all of an observer's changes, as the browser's: Los Pollos's step bar looks for the first step in view
      // among them, and told of each step alone it drew itself again without end, freezing the page.
      const due = new Map<Watch["report"], object[]>();
      for (const w of watches) {
        const r = w.el.getBoundingClientRect();
        const k = w.key(r, w.el);
        if (k === w.last) continue;
        w.last = k;
        due.set(w.report, [...(due.get(w.report) ?? []), w.entry(w.el, r)]);
      }
      for (const [report, entries] of due) report(entries);
    }, 30);
  };
  new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true });
  addEventListener("scroll", check, true);

  /** One stand-in observer: its targets' watches, reported to `cb` when `key` of their box changes. */
  const observer = (key: Watch["key"], entry: (el: Element, r: DOMRect) => object) =>
    class {
      readonly root = null;
      readonly rootMargin = "0px";
      readonly thresholds = [0];
      private mine = new Map<Element, Watch>();
      private report: Watch["report"];
      constructor(cb: (entries: object[], o: unknown) => void) {
        this.report = (entries) => cb(entries, this);
      }
      observe(el: Element) {
        if (this.mine.has(el)) return;
        const w: Watch = { el, last: "", key, entry, report: this.report };
        this.mine.set(el, w);
        watches.add(w);
        check();
      }
      unobserve(el: Element) {
        const w = this.mine.get(el);
        if (w) watches.delete(w);
        this.mine.delete(el);
      }
      disconnect() {
        for (const w of this.mine.values()) watches.delete(w);
        this.mine.clear();
      }
      takeRecords() {
        return [];
      }
    };
  /** How much of it is in view; an empty one there counts whole, as the browser's does (Phenom's widgets, undrawn). */
  const shown = (r: DOMRect, el: Element) => {
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    if (w < 0 || h < 0 || !el.getClientRects().length) return 0;
    return r.width * r.height ? (w * h) / (r.width * r.height) : 1;
  };
  window.ResizeObserver = observer(
    (r) => `${r.width}x${r.height}`,
    (target, r) => {
      const size = [{ inlineSize: r.width, blockSize: r.height }];
      return { target, contentRect: r, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size };
    },
  ) as unknown as typeof ResizeObserver;
  window.IntersectionObserver = observer(
    (r, el) => String(shown(r, el) > 0),
    (target, r) => {
      const ratio = shown(r, target);
      const rootBounds = new DOMRect(0, 0, innerWidth, innerHeight);
      return {
        target,
        time: performance.now(),
        boundingClientRect: r,
        rootBounds,
        intersectionRect: r,
        isIntersecting: ratio > 0,
        intersectionRatio: ratio,
      };
    },
  ) as unknown as typeof IntersectionObserver;
}

// Greenhouse's embed script reads the page's address from window.top, the extension's page in the host: reading it
// throws, so a company page embedding a Greenhouse form (Encom's) never shows it. Give it the frame's own address,
// the top it would be in a tab.
if (inHost) {
  const own = (h: unknown) => {
    if (h && typeof h === "object") (h as { currentLocation: () => Location }).currentLocation = () => location;
  };
  let gh: unknown;
  Object.defineProperty(window, "Grnhse", {
    configurable: true,
    get: () => gh,
    set(v: unknown) {
      gh = v;
      if (!v || typeof v !== "object" || Object.getOwnPropertyDescriptor(v, "UriHelper")?.get) return;
      let helper = (v as { UriHelper?: unknown }).UriHelper;
      own(helper);
      Object.defineProperty(v, "UriHelper", {
        configurable: true,
        enumerable: true,
        get: () => helper,
        set(h: unknown) {
          helper = h;
          own(h);
        },
      });
    },
  });
}

// The host frame is a third-party context: Chrome drops a cookie its page sets unless it is SameSite=None; Secure, and
// pages that test for cookies first refuse to go on (SuccessFactors' Apply did nothing). Mark the page's own so they keep.
if (inHost && location.protocol === "https:") {
  const jar = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get() {
      return jar.get!.call(this);
    },
    set(v: string) {
      jar.set!.call(this, `${String(v).replace(/;\s*samesite\s*=[^;]*/gi, "")}; SameSite=None; Secure`);
    },
  });
}

/**
 * A YOLO run's background tab whose page stayed blank without its first animation frame (UKG's web components show
 * themselves in one): the run marked the tab and loaded it again (content/yolo/driver.ts), patched from its start.
 */
function framesFromStart(): "1" | "once" | undefined {
  try {
    const mark = sessionStorage.getItem("autoapply-frames");
    if (!document.hidden || (mark !== "1" && mark !== "once")) return;
    if (mark === "once") sessionStorage.setItem("autoapply-frames", "used");
    return mark;
  } catch {
    // no storage for this page
  }
}
if (frames) {
  filling = true;
  swap(true);
}

// Anti-clickjacking (OWASP's, on SuccessFactors career sites) hides the body unless the page is the top window, which
// it never is in the host: the run saw a blank page. Its style goes once the page is parsed.
if (inHost)
  document.addEventListener("DOMContentLoaded", () => document.querySelector("style#antiClickjack")?.remove());

// A Cloudflare check that died (content/yolo/takeover.ts, reviveCheck) starts afresh, for the user to answer.
document.addEventListener("autoapply-check-restart", () => {
  const { turnstile } = window as { turnstile?: { reset(id?: string): void } };
  for (const t of document.querySelectorAll<HTMLInputElement>('[name="cf-turnstile-response"]'))
    if (!t.value) turnstile?.reset(t.id.replace(/_response$/, "") || undefined);
});

/** When a blank popup's next address was set (performance.now()), or 0 for a blank popup still waiting for one. */
let popupAt: number | undefined;
/**
 * A blank popup gets its address next (Glassdoor's: about:blank, then its link to the employer), and the page may move
 * itself on a moment later (Glassdoor to a search page, 0.1 s on), which would cancel it: the popup's address stands.
 */
function holdPopupAddress() {
  navigation.addEventListener("navigate", (e) => {
    if (popupAt === undefined || e.destination.sameDocument || !e.cancelable) return;
    if (!popupAt) popupAt = performance.now();
    else if (performance.now() - popupAt < 3000) e.preventDefault();
  });
}
// A run's background tab: its presses are no user gesture, so the browser blocks the popup, and the page (Glassdoor)
// gives the address to its own tab instead. One opened with its address goes there too.
document.addEventListener(
  "autoapply-yolo",
  () => {
    if (inHost) return;
    const open = window.open;
    patch("open", (url?: string | URL, ...rest: [string?, string?]) => {
      const popup = open.call(window, url, ...rest);
      const u = String(url ?? "");
      if (!popup && u && u !== "about:blank") location.href = u;
      else if (!popup) popupAt = 0;
      return popup;
    });
    if (filling) swap(true);
    holdPopupAddress();
  },
  { once: true },
);

// In the hidden host, a page's popup (an "Apply" that opens the ATS in a new window) would be a visible tab: it
// loads in the same frame instead. The frame's name (src/offscreen/host.ts) tells it from other extensions' frames.
if (inHost && ao.length === 1 && window.name === "autoapply-yolo") {
  window.open = ((url?: string | URL) => {
    const u = String(url ?? "");
    if (u && u !== "about:blank") location.href = u;
    else popupAt = 0;
    return window;
  }) as typeof window.open;
  holdPopupAddress();
  // So does a form or link aimed at the top window, which the host is (SuccessFactors' Apply posts to its career site
  // with target="_top", and nothing happened).
  const here = (el: HTMLFormElement | HTMLAnchorElement | null) => {
    if (el && /^_(top|parent)$/i.test(el.target)) el.target = "_self";
  };
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function (this: HTMLFormElement) {
    here(this);
    return submit.call(this);
  };
  document.addEventListener("submit", (e) => here(e.target as HTMLFormElement), true);
  document.addEventListener("click", (e) => here((e.target as Element).closest?.("a[target]") ?? null), true);
}

export {};
