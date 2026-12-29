// chrome.storage.session holds 10 MB for the whole browser session: a long YOLO batch's PDFs filled it.
import { beforeEach, expect, it } from "vitest";
import { installChromeMock } from "./chromeMock";
import { isFull, session } from "../../src/shared/storage";

const LIMIT = 10_000;
const doc = (n: number) => ({ meta: { id: `tailor-${n}`, uploadedAt: n }, base64: "A".repeat(1000) });
const keys = async () => Object.keys(await chrome.storage.session.get(null));

beforeEach(() => {
  installChromeMock();
  const area = chrome.storage.session;
  const set = area.set.bind(area);
  area.set = async (items: Record<string, unknown>) => {
    const all = { ...(await area.get(null)), ...items };
    if (JSON.stringify(all).length > LIMIT)
      throw new Error("Session storage quota bytes exceeded. Values were not stored.");
    await set(items);
  };
});

it("drops the documents of jobs done with, oldest first, and stores what didn't fit", async () => {
  await session.set("yoloUploads", { run: "a", ids: ["tailor-2"] });
  for (let n = 1; n <= 30; n++) {
    await session.set(`tailordoc:tailor-${n}`, doc(n));
    await session.set(`docjob:tailor-${n}`, { company: "Acme" });
    await session.set(`tailored:digest${n}`, { meta: { id: `tailor-${n}` }, tailored: true });
  }
  const left = await keys();
  // The run's own, and the newest: a document just made is stored before anything refers to it.
  expect(left).toEqual(expect.arrayContaining(["yoloUploads", "tailordoc:tailor-2", "tailordoc:tailor-30"]));
  expect(left).not.toContain("tailordoc:tailor-1");
  expect(left).not.toContain("docjob:tailor-1");
  // Its kept result would name a document that is gone.
  expect(left).not.toContain("tailored:digest1");
});

it("says so when nothing is left to drop", async () => {
  const e = await session.set("yoloRun", "x".repeat(LIMIT)).catch((e: unknown) => e);
  expect(isFull(e)).toBe(true);
});
