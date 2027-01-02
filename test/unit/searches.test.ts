// Job boards are asked only for what was posted since they were last read to the end (background/yolo/searches.ts),
// and what was found before is sifted again..
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { installChromeMock } from "./chromeMock";
import { discover, type DiscoverDeps } from "../../src/background/yolo/discover";
import { defaultYolo, type LeftOut, type QueueItem, type SourceCheck, type Yolo } from "../../src/shared/yolo";

const DAY = 86400e3;
const HOUR = DAY / 24;
const start = Date.UTC(2036, 9, 26, 12);
const yolo: Yolo = {
  ...defaultYolo(),
  queries: ["Software Intern"],
  locations: ["Canada"],
  boards: ["linkedin"],
  feeds: [],
};
const stored = async <T>(key: string) => (await chrome.storage.local.get(key))[key] as T;
const card = (id: number, title = `Software Intern ${id}`, company = "Acme", at = start) =>
  `<li data-entity-urn="urn:li:jobPosting:${id}"><h3 class="base-search-card__title">${title}</h3>
  <h4 class="base-search-card__subtitle">${company}</h4><span class="job-search-card__location">Toronto, ON</span>
  <time datetime="${new Date(at).toISOString().slice(0, 10)}"></time></li>`;
const lever = JSON.stringify(
  Array.from({ length: 9 }, (_, n) => ({ text: `Software Intern ${n}`, hostedUrl: `https://jobs.lever.co/acme/${n}` })),
);

let pages: (Response | string)[];
let board: () => Response;
beforeEach(() => {
  installChromeMock();
  pages = [card(1)];
  board = () => new Response(lever);
  const later = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => later(fn, 0)) as typeof setTimeout);
  onTestFinished(() => void vi.restoreAllMocks());
});

/** One check, and the days each LinkedIn search asked for. */
async function check(now: number, patch: Partial<Yolo> = {}, deps: Partial<DiscoverDeps> = {}) {
  const days: Record<string, number> = {};
  await discover({
    yolo: { ...yolo, ...patch },
    now,
    fetch: async (url) => {
      if (url.startsWith("https://api.lever.co/v0/postings/acme")) return board();
      if (!url.includes("linkedin")) return new Response("", { status: 404 });
      const p = new URL(url).searchParams;
      days[p.get("keywords")!] = Number(p.get("f_TPR")!.slice(1)) / 86400;
      const page = pages[Number(p.get("start")) / 10] ?? "";
      return typeof page === "string" ? new Response(page) : page.clone();
    },
    ...deps,
  }).catch(() => undefined);
  return days["Software Intern"];
}

it("reads back to the last complete check, in whole days, at most as far as Posted within", async () => {
  expect(await check(start)).toBe(14);
  expect(await check(start + HOUR)).toBe(1);
  // The browser was closed: what was posted meanwhile is read too.
  expect(await check(start + HOUR + 3 * DAY)).toBe(3);
  expect(await check(start + 2 * HOUR + 6 * DAY)).toBe(4);
  expect(await check(start + 90 * DAY)).toBe(14);
});

const queued = async () => (await stored<QueueItem[]>("yoloQueue")).map((i) => i.key);
const left = async () => (await stored<LeftOut[]>("yoloLeftOut")).map((l) => l.key).sort();
const group = async () => (await stored<SourceCheck>("yoloSourceCheck")).groups[0];

it("queues a job posted since, and shows how many are new", async () => {
  await check(start);
  expect((await group()).rows[0]).toMatchObject({ found: 1 });
  expect((await group()).rows[0].added).toBeUndefined();
  // LinkedIn shows the last day whole: one of them was seen before.
  pages = [card(1) + card(2, undefined, undefined, start + HOUR)];
  await check(start + HOUR);
  expect(await queued()).toEqual(["lever:1", "lever:2"]);
  expect(await group()).toMatchObject({ found: 2, fresh: 1, queued: 1, rows: [{ found: 2, added: 1 }] });
  pages = [];
  await check(start + 2 * HOUR);
  expect(await group()).toMatchObject({ level: "info", problem: "No new jobs", rows: [{ found: 2, added: 0 }] });
  pages = [new Response("", { status: 403 })];
  await check(start + 3 * HOUR);
  expect(await group()).toMatchObject({ level: "error", problem: "LinkedIn refused the search (HTTP 403)" });
});

it("reaches further back after a search that was refused, cut off or showed nothing", async () => {
  await check(start);
  const late = start + 5 * DAY;
  for (const broken of [[new Response("", { status: 403 })], [card(1), new Response("", { status: 500 })], []]) {
    pages = broken;
    expect(await check(late)).toBe(5);
  }
  pages = [card(1)];
  expect(await check(late)).toBe(5);
  expect(await check(late + HOUR)).toBe(1);
});

it("keeps what a search cut short had found", async () => {
  pages = [card(1) + card(3, "Marketing Intern"), new Response("", { status: 500 })];
  await check(start);
  pages = [card(2), new Response("", { status: 500 })];
  expect(await check(start + HOUR)).toBe(14);
  expect(await queued()).toEqual(["lever:1", "lever:2"]);
  expect(await left()).toEqual(["linkedin:3"]);
  expect((await group()).rows[0]).toMatchObject({ found: 3, added: 1 });
});

it("sifts again what it found before, reading only what is new", async () => {
  const quiet = (patch: Partial<Yolo> = {}, deps: Partial<DiscoverDeps> = {}) => ((pages = []), check(start + HOUR, patch, deps)); // prettier-ignore
  pages = [card(1) + card(6, "Ohjelmistokehittäjä harjoittelija", "Nobody") + card(3, "Marketing Intern")];
  board = () => new Response("", { status: 503 });
  await check(start, {}, { titles: async () => null });
  expect(await queued()).toEqual([]);
  // Acme's board answers again, and the AI.
  board = () => new Response(lever);
  const asked: string[] = [];
  expect(await quiet({}, { titles: async (t) => (asked.push(...t), new Set()) })).toBe(1);
  expect(asked).toEqual(["Ohjelmistokehittäjä harjoittelija", "Marketing Intern"]);
  expect(await queued()).toEqual(["lever:1"]);
  // A filter takes effect on them, both ways.
  await chrome.storage.local.set({ yoloQueue: [] });
  expect(await quiet({ excludeTitleWords: ["software"] })).toBe(1);
  expect(await queued()).toEqual([]);
  expect(await left()).toEqual(["linkedin:1", "linkedin:3", "linkedin:6"]);
  expect(await quiet({ aiRelevanceCheck: false })).toBe(1);
  expect(await queued()).toEqual(["lever:1"]);
  // Applied to, and the application deleted since.
  const [sent] = await stored<QueueItem[]>("yoloQueue");
  await chrome.storage.local.set({ yoloQueue: [], applications: [{ ...sent, mode: "yolo", status: "submitted", at: start }] }); // prettier-ignore
  await quiet();
  expect(await queued()).toEqual([]);
  await chrome.storage.local.set({ applications: [] });
  await quiet();
  expect(await queued()).toEqual(["lever:1"]);
});

it("tries a job's other listing once the one it chose turned out dead", async () => {
  const only = { boards: ["linkedin" as const], feeds: [] };
  // Two listings of one job, each found on a posting of its own.
  board = () =>
    new Response(JSON.stringify([{ text: "Software Intern", hostedUrl: "https://jobs.lever.co/acme/first" }]));
  pages = [card(1, "Software Intern") + card(2, "Software Intern")];
  await check(start, only);
  expect(await queued()).toEqual(["lever:first"]);
  const [dead] = await stored<QueueItem[]>("yoloQueue");
  await chrome.storage.local.set({ yoloQueue: [], applications: [{ ...dead, mode: "yolo", status: "skipped", at: start }] }); // prettier-ignore
  board = () =>
    new Response(JSON.stringify([{ text: "Software Intern", hostedUrl: "https://jobs.lever.co/acme/second" }]));
  pages = [];
  expect(await check(start + HOUR, only)).toBe(1);
  expect(await queued()).toEqual(["lever:second"]);
});

it("reads in full only a new search, or one read for a shorter time", async () => {
  await check(start);
  const later = start + HOUR;
  for (const patch of [
    { excludeTitleWords: ["senior"] },
    { skipCompanies: ["Contoso"] },
    { remoteOk: false },
    { unclearTitles: "apply" as const },
    { queries: ["Software Intern", "Data Intern"] },
    { postedWithinDays: 7 },
  ])
    expect(await check(later, patch), JSON.stringify(patch)).toBe(1);
  // Its jobs of the second week are gone.
  expect(await check(later)).toBe(14);
  expect(await check(later)).toBe(1);
  expect(await check(later, { postedWithinDays: 30 })).toBe(30);
  // A search the user removed is forgotten.
  await check(later, { queries: ["Data Intern"] });
  expect(Object.keys(await stored<object>("yoloSearches"))).toEqual(['linkedin "Data Intern" · Canada']);
  expect(await check(later)).toBe(14);
});

it("saves nothing once the user cleared the found jobs", async () => {
  await discover({ yolo, now: start, fetch: async () => new Response(card(1)), cancelled: () => true });
  expect(await stored("yoloSearches")).toBeUndefined();
});

it("keeps saved jobs until they're older than Posted within", async () => {
  pages = [
    card(1) +
      card(3, "Marketing Intern") +
      card(4, "Civil Engineer Intern", "Acme", start - 10 * DAY) +
      card(5, "Sales Intern").replace(/<time.*<\/time>/, ""),
  ];
  await check(start);
  expect(await left()).toEqual(["linkedin:3", "linkedin:4", "linkedin:5"]);
  pages = [card(1)];
  await check(start + 6 * DAY);
  expect(await left()).toEqual(["linkedin:3", "linkedin:5"]);
  // Posted again, it is as new as its new date.
  pages = [card(3, "Marketing Intern", "Acme", start + 12 * DAY)];
  await check(start + 12 * DAY);
  pages = [];
  await check(start + 20 * DAY);
  expect(await left()).toEqual(["linkedin:3"]);
});
