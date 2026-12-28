// The settings pages, the open page's sections (its panels), and jumps to a section or one setting in it.
import { useEffect, useRef, useState } from "preact/hooks";
import { normalize } from "../shared/normalize";
import { isLoading } from "./store";

/** Each page's route and name. */
export const PAGES = {
  setup: "Setup",
  profile: "Profile",
  documents: "Documents",
  saved: "Saved Answers",
  behavior: "Autofill",
  yolo: "YOLO Mode",
  ai: "AI",
  applications: "Applications",
  data: "Data",
  guide: "Guide",
};
export type Page = keyof typeof PAGES;

export const slug = (s: string) => normalize(s).replace(/ /g, "-");

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const heads = () => all("main .panel-box h2");
/** The part of the page a slug names: a panel by its title, else a setting by its label. */
const find = (name: string) =>
  [...heads(), ...all("main :is(label, .label, legend, h3, summary, button)")].find(
    (e) => slug(e.textContent!) === name,
  );

/** Where the last jump ended: a short last section can't reach the top, where scrolling would mark it current. */
let landed = { name: "", y: -1 };

function land(el: HTMLElement) {
  for (let d = el.closest("details"); d; d = d.parentElement!.closest("details")) d.open = true;
  const head = el.matches("h2");
  const box = head ? el : (el.closest<HTMLElement>(".field, .row") ?? el);
  box.scrollIntoView({ block: head ? "start" : "center" });
  // A setting that can't be changed now has no control to focus: it is focused itself.
  let focus = head ? null : box.querySelector<HTMLElement>(":is(input, select, textarea, button):enabled");
  if (!focus) {
    focus = box;
    if (!box.matches("button, summary")) box.tabIndex = -1;
  }
  focus.focus({ preventScroll: true });
  if (!head)
    box.animate([{ background: "color-mix(in srgb, var(--accent) 28%, transparent)" }, { background: "transparent" }], {
      duration: 2000,
      easing: "ease-in",
    });
  const panel = el.closest(".panel-box")?.querySelector("h2");
  landed = { name: panel ? slug(panel.textContent!) : "", y: scrollY };
  dispatchEvent(new Event("scroll"));
}

const FALL_BACK_MS = 600;
const GIVE_UP_MS = 3000;
let timer = 0;
/** Goes to what a hash names after its page, once the page has drawn it: the setting, or else its section. */
function jump(hash: string, opening = false) {
  clearTimeout(timer);
  const [, page, ...rest] = hash.split("/");
  const names = page === "setup" ? [] : rest.slice(page === "profile" ? 1 : 0).filter(Boolean);
  // A reload keeps the place the browser restores.
  if (!names.length) return opening ? undefined : scrollTo(0, 0);
  const start = Date.now();
  const step = () => {
    const waited = Date.now() - start;
    const el = find(names.at(-1)!) ?? (waited > FALL_BACK_MS && names.length > 1 ? find(names[0]) : undefined);
    if (el) land(el);
    else if (waited < GIVE_UP_MS) timer = window.setTimeout(step, 50);
  };
  step();
}

/** Opens a hash; one already open has no hashchange, so it is jumped to again. */
export function goTo(href: string) {
  if (location.hash === href) jump(href.slice(1));
  else location.hash = href;
}

/** Follows the hash: a page opens at its top, or at the section or setting named. */
export function useJump(hash: string) {
  const opened = useRef(false);
  useEffect(() => {
    jump(hash, !opened.current);
    opened.current = true;
    return () => clearTimeout(timer);
  }, [hash]);
}

/** Long enough for a panel just drawn to start reading what it shows. */
const SETTLE_MS = 50;

/**
 * Each page's section titles as last drawn, which page's to unfold, and which section is in view (by its slug).
 * `open` follows `page` once that page has drawn, so one list folds as the next, already whole, unfolds.
 */
export function useSections(page: Page) {
  const [drawn, setDrawn] = useState<{ open?: Page; titles: Partial<Record<Page, string[]>> }>({ titles: {} });
  const [current, setCurrent] = useState("");
  useEffect(() => {
    const spy = () => {
      const passed = heads().filter((h) => h.getBoundingClientRect().top < 120);
      const at = scrollY === landed.y ? landed.name : "";
      setCurrent(at || slug((passed.at(-1) ?? heads()[0])?.textContent ?? ""));
    };
    const read = () => {
      // Still loading.
      if (!document.querySelector("main h1")) return;
      if (isLoading()) return settle();
      const titles = heads().map((h) => h.textContent!);
      setDrawn((old) =>
        old.open === page && old.titles[page]?.join("\n") === titles.join("\n")
          ? old
          : { open: page, titles: { ...old.titles, [page]: titles } },
      );
      spy();
    };
    let settling = 0;
    const settle = () => {
      clearTimeout(settling);
      settling = window.setTimeout(read, SETTLE_MS);
    };
    landed = { name: "", y: -1 };
    const watch = new MutationObserver(settle);
    watch.observe(document.querySelector("main")!, { childList: true, subtree: true });
    addEventListener("scroll", spy, { passive: true });
    settle();
    return () => {
      watch.disconnect();
      clearTimeout(settling);
      removeEventListener("scroll", spy);
    };
  }, [page]);
  return { ...drawn, current };
}
