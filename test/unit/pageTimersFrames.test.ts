import { expect, test, vi } from "vitest";

test("a background tab marked by its YOLO run gets animation frames from the start (UKG)", async () => {
  // Chrome delivers none to a hidden tab.
  const requestFrame = vi.fn(() => 1);
  Object.defineProperty(window, "requestAnimationFrame", { value: requestFrame, writable: true, configurable: true });
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  await import("../../src/content/pageTimers");
  expect(window.requestAnimationFrame).toBe(requestFrame); // no mark: the page keeps its own

  sessionStorage.setItem("autoapply-frames", "1");
  vi.resetModules();
  await import("../../src/content/pageTimers");
  expect(window.requestAnimationFrame).not.toBe(requestFrame);
  const shown = vi.fn();
  window.requestAnimationFrame(shown);
  await vi.waitFor(() => expect(shown).toHaveBeenCalledOnce());
  sessionStorage.clear();
});
