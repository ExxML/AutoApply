import { describe, expect, it } from "vitest";
import { yoloLines } from "../../src/popup/Popup";
import type { YoloStatus } from "../../src/shared/yolo";

const at = new Date(2026, 0, 1, 15, 40).getTime();
const time = new Date(at).toLocaleTimeString([], { timeStyle: "short" });
const y: YoloStatus = {
  enabled: true,
  searches: 1,
  attemptedBatch: 2,
  submittedBatch: 1,
  reviewBatch: 0,
  batchSize: 3,
  queued: 12,
  blocked: 2,
  nextCheckAt: at,
  running: null,
  phase: "waiting",
  paused: "",
  pauseReason: "",
  warnings: [],
};

describe("yoloLines", () => {
  it("tells a batch in progress from waiting for the next", () => {
    expect(yoloLines({ ...y, phase: "applying", running: "Acme – SWE" })).toEqual({
      status: "Applying 3 of 3 · 1 submitted",
      job: "Acme – SWE",
      details: ["Total: 12 queued · 2 blocked"],
    });
    expect(yoloLines({ ...y, phase: "finding" }).status).toBe("Finding jobs · 2 of 3 attempted");
    expect(yoloLines({ ...y, paused: "Batch done", pauseReason: "Batch done", queueOnlyBatch: true })).toEqual({
      status: `Waiting · next batch at ${time}`,
      job: "",
      details: ["Last batch (queued jobs): 2 of 3 attempted · 1 submitted", "Total: 12 queued · 2 blocked"],
    });
  });

  it("gives the reason it's paused its own line, and a notice that stops nothing the last", () => {
    const reason = "AI usage limit reached";
    expect(yoloLines({ ...y, phase: "paused", paused: reason, pauseReason: reason })).toEqual({
      status: `Paused · next batch at ${time}`,
      job: "",
      details: [reason, "This batch: 2 of 3 attempted · 1 submitted", "Total: 12 queued · 2 blocked"],
    });
    expect(yoloLines({ ...y, paused: "Reconnect Gmail in Settings" }).details.slice(1)).toEqual([
      "Total: 12 queued · 2 blocked",
      "Reconnect Gmail in Settings",
    ]);
  });

  it("numbers only the batch's own jobs, and never past the batch size", () => {
    const applying = { ...y, phase: "applying" as const, running: "Acme – SWE" };
    expect(yoloLines({ ...applying, attemptedBatch: 0, submittedBatch: 0 }).status).toBe("Applying 1 of 3");
    expect(yoloLines({ ...applying, resumedRun: true }).status).toBe("Applying now · 2 of 3 attempted");
    expect(yoloLines({ ...applying, batchSize: 2 }).status).toBe("Applying now · 2 of 2 attempted");
    expect(yoloLines({ ...applying, tabRun: true }).status).toBe("Applying to a job tab");
  });

  it("leaves out what doesn't apply", () => {
    const empty = {
      ...y,
      batchSize: 0,
      attemptedBatch: 0,
      submittedBatch: 0,
      queued: 0,
      blocked: 0,
      nextCheckAt: null,
    };
    expect(yoloLines(empty)).toEqual({ status: "Waiting", job: "", details: [] });
    expect(yoloLines({ ...y, reviewBatch: 1 }).details[0]).toBe(
      "Last batch: 2 of 3 attempted · 1 submitted, 1 to review",
    );
  });
});
