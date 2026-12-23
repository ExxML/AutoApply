import { expect, test, vi } from "vitest";

// Its own file: the page script patches the window once.
test("a run's background tab goes where its blocked popup was to", async () => {
  const open = vi.fn(() => null);
  window.open = open;
  let hear: ((e: unknown) => void) | undefined;
  vi.stubGlobal("navigation", { addEventListener: (_: string, f: typeof hear) => (hear = f) });
  await import("../../src/content/pageTimers");
  const goes = (sameDocument = false) => {
    const preventDefault = vi.fn();
    hear?.({ cancelable: true, destination: { sameDocument }, preventDefault });
    return !preventDefault.mock.calls.length;
  };
  document.dispatchEvent(new Event("autoapply-yolo"));
  expect(window.open).toBe(open); // patched only while the run works: bot checks look for patched built-ins
  document.dispatchEvent(new Event("autoapply-fill-start"));
  expect(goes()).toBe(true);
  // Glassdoor's Apply: a blank popup, its address (given to the tab when the popup was blocked), then a search page.
  expect(window.open("about:blank")).toBeNull();
  expect(goes(true)).toBe(true);
  expect(goes()).toBe(true);
  expect(goes()).toBe(false);
  document.dispatchEvent(new Event("autoapply-fill-end"));
  expect(window.open).toBe(open);
  vi.unstubAllGlobals();
});
