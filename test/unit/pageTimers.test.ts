import { expect, test, vi } from "vitest";

test("page timers are fired early only during a fill in a hidden tab", async () => {
  const native = window.setTimeout;
  const alert = (window.alert = vi.fn());
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  const requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  });
  const cancelFrame = vi.fn((id: number) => {
    frames.delete(id);
  });
  Object.defineProperties(window, {
    requestAnimationFrame: { value: requestFrame, writable: true, configurable: true },
    cancelAnimationFrame: { value: cancelFrame, writable: true, configurable: true },
  });
  await import("../../src/content/pageTimers");
  expect(window.setTimeout).toBe(native); // patched only during a fill: bot checks look for patched built-ins
  const asked: string[] = [];
  document.addEventListener("autoapply-timer", (e) => asked.push((e as CustomEvent<string>).detail));
  const fire = (detail: string) => document.dispatchEvent(new CustomEvent("autoapply-timer-fire", { detail }));
  Object.defineProperty(document, "hidden", { value: true, configurable: true });

  const idle = vi.fn();
  setTimeout(idle, 300);
  expect(asked).toEqual([]); // no fill running

  document.dispatchEvent(new Event("autoapply-fill-start"));
  window.alert("You have Uploaded Resume Successfully."); // skipped: it would block the page until OK
  expect(alert).not.toHaveBeenCalled();
  const ran = vi.fn();
  const id = setTimeout(ran, 300, "arg");
  expect(asked).toEqual([`${id}:300`]);
  fire(String(id));
  fire(String(id));
  expect(ran).toHaveBeenCalledExactlyOnceWith("arg");

  const cleared = vi.fn();
  const id2 = setTimeout(cleared, 50);
  clearTimeout(id2);
  fire(String(id2));
  setTimeout(vi.fn(), 5000); // long timers are left to the page
  expect(asked).toHaveLength(2);

  document.dispatchEvent(new Event("autoapply-fill-end"));
  expect(window.setTimeout).toBe(native);
  expect(window.alert).toBe(alert);
  await new Promise((r) => setTimeout(r, 350));
  expect(ran).toHaveBeenCalledOnce(); // the page's own fallback timer was cancelled
  expect(cleared).not.toHaveBeenCalled();
  expect(idle).toHaveBeenCalledOnce();

  document.dispatchEvent(new Event("autoapply-fill-start"));
  expect(window.requestAnimationFrame).not.toBe(requestFrame);
  const revealed = vi.fn();
  const frame = window.requestAnimationFrame(revealed);
  expect(asked.at(-1)).toMatch(/:16$/);
  const backupId = () => asked.at(-1)!.split(":")[0];
  fire(backupId());
  fire(backupId());
  expect(revealed).toHaveBeenCalledExactlyOnceWith(expect.any(Number));
  expect(frames.has(frame)).toBe(false);

  const cancelled = vi.fn();
  window.cancelAnimationFrame(window.requestAnimationFrame(cancelled));
  fire(backupId());
  expect(cancelled).not.toHaveBeenCalled();

  const foreground = vi.fn();
  const foregroundId = window.requestAnimationFrame(foreground);
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
  fire(backupId());
  expect(foreground).not.toHaveBeenCalled();
  frames.get(foregroundId)!(12);
  expect(foreground).toHaveBeenCalledExactlyOnceWith(12);

  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  const afterFill = vi.fn();
  const afterFillId = window.requestAnimationFrame(afterFill);
  document.dispatchEvent(new Event("autoapply-fill-end"));
  fire(backupId());
  expect(afterFill).not.toHaveBeenCalled();
  expect(frames.has(afterFillId)).toBe(true);
  expect(window.requestAnimationFrame).toBe(requestFrame);
  expect(window.cancelAnimationFrame).toBe(cancelFrame);
});

test("a dead Cloudflare check is restarted by its own reset, one answered is left alone", () => {
  document.body.innerHTML = `<input name="cf-turnstile-response" id="cf-chl-widget-a1_response">
    <input name="cf-turnstile-response" id="cf-chl-widget-b2_response" value="token">`;
  const reset = vi.fn();
  document.dispatchEvent(new Event("autoapply-check-restart")); // a page without Turnstile
  vi.stubGlobal("turnstile", { reset });
  document.dispatchEvent(new Event("autoapply-check-restart"));
  expect(reset.mock.calls).toEqual([["cf-chl-widget-a1"]]);
  vi.unstubAllGlobals();
});
