import { ClaudeConnect, ClaudeModels, ProviderPicker } from "../components/Claude";
import { Keys } from "../components/Keys";
import { ModelPicker } from "../components/ModelPicker";
import { Prefill } from "../components/Prefill";
import { DocumentUpload } from "./Documents";
import { useSetupSteps, useStored } from "../store";

export function Setup({ step }: { step: number }) {
  const claude = useStored("settings")?.aiProvider === "claude";
  const docs = useStored("documentsIndex") ?? [];
  const steps = useSetupSteps();
  if (!steps) return <p>Loading…</p>;
  const left = steps.filter((x) => !x.done);
  const s = Math.min(Math.max(step, 1), 4);
  const go = (n: number) => (location.hash = `#/setup/${n}`);
  return (
    <section class="panels">
      <h1>Setup</h1>
      <p class={left.length ? "intro" : "intro ok"}>
        {left.length
          ? `${steps.length - left.length} of ${steps.length} done. Left: ${left.map((x) => x.title).join(", ")}.`
          : "✓ You're all set. Open a job application and it will fill automatically."}
      </p>
      <ol class="steps">
        {steps.map(({ title, done }, i) => (
          <li class={`${i + 1 === s ? "current" : ""} ${done ? "done" : ""}`}>
            <a href={`#/setup/${i + 1}`} aria-current={i + 1 === s ? "step" : undefined}>
              <span class="step-mark">{done ? "✓" : i + 1}</span>
              {title}
            </a>
          </li>
        ))}
      </ol>
      {s === 1 && (
        <>
          <ProviderPicker />
          {claude ? <ClaudeConnect /> : <Keys />}
        </>
      )}
      {s === 2 && (claude ? <ClaudeModels /> : <ModelPicker />)}
      {s === 3 && (
        <div class="panel-box">
          <h2>Upload your résumé (PDF)</h2>
          <p class="help above">
            It is attached to résumé fields automatically, and its text helps the AI answer questions.
          </p>
          <DocumentUpload />
          {docs.some((d) => d.isPrimaryResume) && <Prefill />}
        </div>
      )}
      {s === 4 && (
        <div class="panel-box">
          <h2>Complete your profile</h2>
          <p class="help above">
            The more you fill in, the fewer fields need you. Every field explains how it is used.
          </p>
          <a class="btn primary" href="#/profile/personal">
            Open the profile editor
          </a>
        </div>
      )}
      <div class="row wizard-nav">
        <button type="button" class="btn" disabled={s === 1} onClick={() => go(s - 1)}>
          Back
        </button>
        {s < 4 && (
          <button type="button" class="btn primary" onClick={() => go(s + 1)}>
            {steps[s - 1].done ? "Continue" : "Skip for now"}
          </button>
        )}
      </div>
    </section>
  );
}
