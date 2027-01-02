// What each job-board search has found, so that a check asks only for what was posted since. Saved jobs go through the
// filters again at every check: one left out may fit by now, its employer's board may answer, or its other link be dead.
import { createStorage } from "../../shared/storage";
import type { Listing, Yolo } from "../../shared/yolo";
import { jobKey } from "./jobKey";

const store = createStorage("background");
const DAY = 86400e3;

/** One posting as a search shows it. By place too: an opening listed in several cities has one link for each. */
export const shownAs = (l: Listing) => `${jobKey(l.url)}|${l.title}|${l.location}`;
export const searchLabel = (q: string, loc: string) => `"${q}"${loc ? ` · ${loc}` : ""}`;

export type Search = ReturnType<Awaited<ReturnType<typeof openSearches>>["open"]>;

export async function openSearches(y: Yolo, now: number) {
  const since = now - y.postedWithinDays * DAY;
  const was = await store.get("yoloSearches");
  const places = y.locations.length ? y.locations : [""];
  const keys = y.boards.flatMap((b) => y.queries.flatMap((q) => places.map((p) => `${b} ${searchLabel(q, p)}`)));
  const next = Object.fromEntries(keys.flatMap((k) => (was[k] ? [[k, was[k]]] : [])));
  return {
    /** A search about to be read. */
    open(board: Yolo["boards"][number], label: string) {
      const key = `${board} ${label}`;
      const before = was[key];
      // New, or read before for a shorter "Posted within".
      const whole = !before?.until || before.from > since;
      const jobs = new Map(
        (before?.jobs ?? []).filter((l) => (l.postedAt ?? l.foundAt) >= since).map((l) => [shownAs(l), l]),
      );
      const search = {
        /** The days of postings to ask for: whole ones, as the boards take them. */
        days: whole
          ? y.postedWithinDays
          : Math.min(y.postedWithinDays, Math.max(1, Math.ceil((now - before.until) / DAY))),
        whole,
        /** What it found before, as far back as the user wants. */
        saved: before && [...jobs.values()],
        /** It showed a posting this time: one that showed none may have been a bot check. */
        answered: false,
        /** Saves a page's postings; gives those not saved before. */
        add(list: Listing[]): Listing[] {
          search.answered ||= list.length > 0;
          return list.filter((l) => {
            const had = jobs.get(shownAs(l));
            // Posted again: its date is the new one.
            if (had) Object.assign(had, l);
            else jobs.set(shownAs(l), { ...l, foundAt: now });
            return !had;
          });
        },
        /** `complete`: read to its end. Otherwise the next check reaches as far back as this one. */
        close(complete: boolean) {
          const read = complete ? { from: whole ? since : Math.max(before.from, since), until: now } : undefined;
          next[key] = { ...(read ?? { from: before?.from ?? 0, until: before?.until ?? 0 }), jobs: [...jobs.values()] };
        },
      };
      return search;
    },
    save: () => store.set({ yoloSearches: next }),
  };
}
