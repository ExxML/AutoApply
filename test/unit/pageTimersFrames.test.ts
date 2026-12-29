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
  // Marked for one load: idle time and what comes into view too. Phenom draws a posting (Best For You's) in them.
  const io = window.IntersectionObserver;
  sessionStorage.setItem("autoapply-frames", "once");
  vi.resetModules();
  await import("../../src/content/pageTimers");
  expect(sessionStorage.getItem("autoapply-frames")).toBe("used");
  expect(window.IntersectionObserver).not.toBe(io);
  const el = document.body.appendChild(document.createElement("div"));
  // Empty until drawn, yet in view.
  el.getBoundingClientRect = () => new DOMRect(0, 0, 100, 0);
  el.getClientRects = () => [el.getBoundingClientRect()] as unknown as DOMRectList;
  const seen = await new Promise((r) => new IntersectionObserver((e) => r(e[0].isIntersecting)).observe(el));
  expect(seen).toBe(true);
  const idle = vi.fn();
  window.requestIdleCallback(idle);
  await vi.waitFor(() => expect(idle).toHaveBeenCalledOnce());
  sessionStorage.clear();
});
