import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { unsetFields } from "../../background/services/unsetFields";
import { Icon } from "../../shared/icons";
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
        <Icon name={p} />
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
