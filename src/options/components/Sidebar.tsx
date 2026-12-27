import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { unsetFields } from "../../background/services/unsetFields";
import { awaitsReview } from "../../shared/yolo";
import { PROFILE_GROUPS } from "../profileFields";
import { searchSettings } from "../searchIndex";
import { goTo, PAGES, slug, useSections, type Page } from "../sections";
import { onSaved, useSetupSteps, useStored } from "../store";
import { Combobox } from "./controls";

const GROUPS: [string, Page[]][] = [
  ["You", ["profile", "documents", "saved"]],
  ["Applying", ["behavior", "yolo", "ai"]],
  ["Activity", ["applications"]],
  ["System", ["data"]],
  ["Help", ["guide"]],
];

/** 24×24 line drawings. */
const ICONS: Record<Page, string> = {
  setup: "M9 6h12M9 12h12M9 18h12M3 6l1.2 1.2L6.5 5M3 12l1.2 1.2L6.5 11M3 18l1.2 1.2L6.5 17",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 20c1-4 4.5-5 8-5s7 1 8 5",
  documents: "M6 3h8l4 4v14H6ZM14 3v4h4M9 12h6M9 16h6",
  saved: "M6 3h12v18l-6-4-6 4Z",
  behavior: "M4 20l1-4L16 5l3 3L8 19ZM13.5 7.5l3 3",
  yolo: "M13 2 5 14h6l-1 8 8-12h-6Z",
  ai: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM19 16v5M16.5 18.5h5",
  applications: "M3 8h18v12H3ZM9 8V4h6v4M3 13h18",
  guide: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8M12 16.8v0",
  data: "M12 3c4.5 0 8 1.2 8 3s-3.5 3-8 3-8-1.2-8-3 3.5-3 8-3ZM4 6v12c0 1.8 3.5 3 8 3s8-1.2 8-3V6M4 12c0 1.8 3.5 3 8 3s8-1.2 8-3",
};

/** Few panels need no list: they are all in view. */
const MIN_SECTIONS = 3;

function SavedIndicator() {
  const [at, setAt] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => onSaved(setAt), []);
  useEffect(() => {
    if (!at) return;
    const t = setTimeout(() => tick((n) => n + 1), 1600);
    return () => clearTimeout(t);
  }, [at]);
  return (
    <span class={`saved ${Date.now() - at < 1500 ? "show" : ""}`} role="status" aria-live="polite">
      {Date.now() - at < 1500 ? "✓ Saved" : ""}
    </span>
  );
}

/** How many things in a page need the user. */
function Count(props: { n: number; what: string }) {
  return props.n > 0 ? (
    <span class="count" title={`${props.n} ${props.what}`}>
      {props.n}
      <span class="sr-only"> {props.what}</span>
    </span>
  ) : null;
}

function SectionLink(props: { href: string; current: boolean; children: ComponentChildren }) {
  return (
    <a
      href={props.href}
      aria-current={props.current ? "location" : undefined}
      // Already open, a link does nothing: scrolled away from, its section is gone back to.
      onClick={() => location.hash === props.href && goTo(props.href)}
    >
      {props.children}
    </a>
  );
}

/** A page's sections. Stays in place while closed, so that it can fold and unfold (styles.css). */
function Fold(props: { label: string; open: boolean; children: ComponentChildren }) {
  return (
    <div class={`fold ${props.open ? "open" : ""}`}>
      <div>
        <nav class="sections" aria-label={props.label}>
          {props.children}
        </nav>
      </div>
    </div>
  );
}

export function Sidebar({ page, sub }: { page: Page; sub: string }) {
  const steps = useSetupSteps();
  const profile = useStored("profile");
  const applications = useStored("applications");
  const { open, titles, current } = useSections(page);
  const blanks = profile ? [...unsetFields(profile).values()] : [];
  const left = steps?.filter((s) => !s.done).length ?? 0;
  const link = (p: Page) => (
    <>
      <a href={`#/${p}`} class="page-link" aria-current={p === page ? "page" : undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={ICONS[p]} />
        </svg>
        <span>{PAGES[p]}</span>
        {p === "setup" && <Count n={left} what={left === 1 ? "step left" : "steps left"} />}
        {p === "profile" && <Count n={blanks.length} what="blank fields that can block YOLO" />}
        {p === "applications" && (
          <Count n={applications?.filter(awaitsReview).length ?? 0} what="waiting for your review" />
        )}
      </a>
      {p === "profile" ? (
        <Fold label="Profile sections" open={p === open}>
          {PROFILE_GROUPS.map((g) => {
            const n = blanks.filter((b) => b.group === g.id).length;
            return (
              <SectionLink href={`#/profile/${g.id}`} current={p === page && g.id === sub}>
                {g.title}
                {n > 0 && (
                  <span class="blank-dot">
                    {n}
                    <span class="sr-only"> blank</span>
                  </span>
                )}
              </SectionLink>
            );
          })}
        </Fold>
      ) : (
        <Fold label={`${PAGES[p]} sections`} open={p === open && titles[p]!.length >= MIN_SECTIONS}>
          {titles[p]?.map((title) => (
            <SectionLink href={`#/${p}/${slug(title)}`} current={p === page && slug(title) === current}>
              {title}
            </SectionLink>
          ))}
        </Fold>
      )}
    </>
  );
  return (
    <aside>
      <div class="brand">
        <img src="/icons/48.png" alt="" width={28} height={28} /> AutoApply
      </div>
      <div class="settings-search" role="search">
        <Combobox
          label="Search settings"
          placeholder="Search settings"
          value=""
          options={[]}
          find={searchSettings}
          onChange={goTo}
        />
      </div>
      <nav class="pages" aria-label="Settings sections">
        {/* Setup's place depends on what is done: drawn once that has loaded. */}
        {steps && left > 0 && link("setup")}
        {GROUPS.map(([title, pages]) => (
          <div class="page-group">
            <span class="page-group-title">{title}</span>
            {pages.map(link)}
            {title === "Help" && steps && left === 0 && link("setup")}
          </div>
        ))}
      </nav>
      <SavedIndicator />
    </aside>
  );
}
