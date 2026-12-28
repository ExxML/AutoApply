// What every finished YOLO run came to, for whoever debugs YOLO (.claude/skills/yolo-sweep). The Applications list keeps
// only a job's latest outcome, so a rerun hides a failure and Forget drops it. Never shown to the user nor exported.
import { createStorage } from "../../shared/storage";
import type { Application } from "../../shared/yolo";
import { serial } from "./applicationStore";
import type { Run } from "./runner";

const store = createStorage("background");
const writes = serial();
const MAX_ATTEMPTS = 300;

/** `run`: null when a browser restart lost it. `again`: the user started this run again. */
export const logAttempt = (a: Application, run: Run | null, again: boolean) =>
  writes(async () => {
    const log = await store.get("yoloAttempts");
    const { key, company, title, status, reason, at } = a;
    const failed = status === "failed" || status === "blocked";
    const first = !again && !log.some((x) => x.key === key);
    const entry = {
      key,
      company,
      title,
      status,
      reason,
      at,
      first,
      site: run?.page?.site ?? "",
      steps: run?.steps ?? [],
    };
    await store.set({
      yoloAttempts: [...log, { ...entry, page: failed ? (run?.page?.text ?? "") : "" }].slice(-MAX_ATTEMPTS),
    });
  });

/** The user forgot these applications: nothing that names the job or shows its pages stays, only that a run ended so. */
export const forgetAttempts = (keys: string[]) =>
  writes(async () => {
    const log = await store.get("yoloAttempts");
    if (!log.some((x) => keys.includes(x.key))) return;
    await store.set({
      yoloAttempts: log.map((x) =>
        keys.includes(x.key)
          ? {
              ...x,
              key: "",
              company: "",
              title: "",
              reason: "",
              site: "",
              page: "",
              steps: x.steps.map((s) => s.split("|")[0]),
            }
          : x,
      ),
    });
  });
