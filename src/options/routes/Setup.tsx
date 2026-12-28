import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { unsetFields } from "../../background/services/unsetFields";
import { ClaudeConnect, ClaudeModels, ProviderPicker } from "../components/Claude";
import { Keys } from "../components/Keys";
import { ModelPicker } from "../components/ModelPicker";
import { Prefill } from "../components/Prefill";
import { ESSENTIALS, missingEssentials, PROFILE_GROUPS } from "../profileFields";
import { store, useSetupSteps, useStored } from "../store";
import { DocumentUpload } from "./Documents";
import { PRACTICE_URL } from "./Guide";
import { ProfilePanels } from "./Profile";

/** After the steps that count: practice, and where to go next. */
const TRY = 4;

/** `step`: 0 is the welcome; undefined, wherever the user got to. */
export function Setup({ step }: { step?: number }) {
  const steps = useSetupSteps();
  const practiced = useStored("practiceOpened");
  const start = steps && (steps.some((x) => x.done) ? steps.findIndex((x) => !x.done) + 1 || TRY : 0);
  // Only on the way in: finishing a step must not turn the page on its user.
  useLayoutEffect(() => {
    if (step === undefined && start !== undefined) location.replace(`#/setup/${start}`);
  }, [step, start]);
  if (!steps || practiced === undefined || step === undefined) return <p>Loading…</p>;
  if (step === 0) return <Welcome />;
  const s = Math.min(step, TRY);
  const left = steps.filter((x) => !x.done);
  return (
    // Profile fields are drawn as on the Profile page.
    <section class={s === 3 ? "panels profile" : "panels"}>
      <h1>Setup</h1>
      <p class={left.length ? "intro" : "intro ok"}>
        {left.length
          ? `${steps.length - left.length} of ${steps.length} done. Left: ${left.map((x) => x.title).join(", ")}.`
          : "✓ You're all set. Open a job application and click Fill this page in the AutoApply popup."}
      </p>
      <ol class="steps">
        {[...steps, { title: "Try it", done: practiced }].map(({ title, done }, i) => (
          <li class={`${i + 1 === s ? "current" : ""} ${done ? "done" : ""}`}>
            <a href={`#/setup/${i + 1}`} aria-current={i + 1 === s ? "step" : undefined}>
              <span class="step-mark">{done ? "✓" : i + 1}</span>
              {title}
            </a>
          </li>
        ))}
      </ol>
      {s === 1 && <ConnectAi done={steps[0].done} />}
      {s === 2 && <AddResume />}
      {s === 3 && <YourProfile />}
      {s === TRY && <TryIt ai={steps[0].done} />}
      <div class="row wizard-nav">
        <a class="btn" href={`#/setup/${s - 1}`}>
          Back
        </a>
        {s < TRY && (
          <a class="btn primary" href={`#/setup/${s + 1}`}>
            {steps[s - 1].done ? "Continue" : "Skip for now"}
          </a>
        )}
      </div>
    </section>
  );
}

function Welcome() {
  return (
    <section class="panels">
      <h1>Welcome to AutoApply</h1>
      <p class="intro">It fills in job applications from your profile. You check them and submit.</p>
      <div class="panel-box">
        <h2>How it works</h2>
        <ol class="trio">
          <li>
            <span class="step-mark">1</span>
            <b>Fill</b>
            <span>Open a job application and click Fill this page. Your details, résumé and essay drafts go in.</span>
          </li>
          <li>
            <span class="step-mark">2</span>
            <b>Check</b>
            <span>Colored tags show where each answer came from and which fields need you.</span>
          </li>
          <li>
            <span class="step-mark">3</span>
            <b>Submit</b>
            <span>You click Next and Submit yourself. An optional mode, YOLO, can find jobs and apply for you.</span>
          </li>
        </ol>
      </div>
      <div class="panel-box">
        <h2>What you need</h2>
        <ul class="plain-list">
          <li>
            <b>An AI provider:</b> a free Google Gemini key, or your Claude Pro or Max plan.
          </li>
          <li>
            <b>Your résumé</b> as a PDF. AI can fill in much of your profile from it.
          </li>
        </ul>
        <p class="help">
          Your data stays in this browser. What an application needs goes only to the AI provider you choose and the job
          sites you apply on.
        </p>
      </div>
      <div class="row wizard-nav">
        <a class="btn primary" href="#/setup/1">
          Get started
        </a>
      </div>
    </section>
  );
}

function ConnectAi({ done }: { done: boolean }) {
  const claude = useStored("settings")?.aiProvider === "claude";
  const keys = useStored("apiKeys");
  const model = useStored("selectedModel");
  const noModel = !claude && !!keys?.length && model === null;
  const [open, setOpen] = useState(false);
  // Stays open once a model is picked, to show whether it works.
  useEffect(() => {
    if (noModel) setOpen(true);
  }, [noModel]);
  return (
    <>
      <ProviderPicker />
      {claude ? <ClaudeConnect /> : <Keys />}
      {(done || noModel) && (
        <details class="change-model" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>
            {noModel
              ? "Choose a model"
              : claude
                ? "Change models (optional)"
                : `Change model (optional): using ${model}`}
          </summary>
          {claude ? <ClaudeModels /> : <ModelPicker />}
        </details>
      )}
    </>
  );
}

function AddResume() {
  const uploaded = useStored("documentsIndex")?.some((d) => d.isPrimaryResume);
  return (
    <div class="panel-box">
      <h2>Upload your résumé (PDF)</h2>
      <p class="help above">
        AutoApply attaches it to applications, and its AI reads it to answer questions and write essays.
      </p>
      <DocumentUpload />
      {uploaded && (
        <>
          <p>
            <span class="ok">✓ Résumé added.</span> Next, let AI copy its details into your profile, to save you typing.
            You choose what to keep.
          </p>
          <Prefill />
        </>
      )}
    </div>
  );
}

function YourProfile() {
  const profile = useStored("profile");
  if (!profile) return <p>Loading…</p>;
  const missing = missingEssentials(profile);
  const blanks = [...unsetFields(profile).values()];
  return (
    <>
      <p class={missing.length ? "intro" : "intro ok"} role="status">
        {missing.length
          ? `Nearly every application asks for these. Still blank: ${missing.join(", ")}.`
          : "✓ Essentials done."}
      </p>
      <ProfilePanels spec={ESSENTIALS} />
      <div class="panel-box">
        <h2>The rest of your profile</h2>
        <p class="help above">
          Fill these in when you can. A question about a blank field is left for you, and in YOLO Mode it can block the
          application. The numbers are blank fields.
        </p>
        <ul class="section-links">
          {PROFILE_GROUPS.map((g) => {
            const n = blanks.filter((b) => b.group === g.id).length;
            return (
              <li>
                <a href={`#/profile/${g.id}`}>{g.title}</a>
                {n > 0 && (
                  <span class="count">
                    {n}
                    <span class="sr-only"> blank</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

/** Whether AutoApply's icon is on the toolbar; undefined until known. */
function usePinned() {
  const [pinned, setPinned] = useState<boolean>();
  useEffect(() => {
    const read = () => void chrome.action.getUserSettings().then((s) => setPinned(s.isOnToolbar));
    read();
    // Chrome 130; before that, on coming back to the page.
    chrome.action.onUserSettingsChanged?.addListener(read);
    addEventListener("focus", read);
    return () => {
      chrome.action.onUserSettingsChanged?.removeListener(read);
      removeEventListener("focus", read);
    };
  }, []);
  return pinned;
}

function TryIt({ ai }: { ai: boolean }) {
  const pinned = usePinned();
  return (
    <>
      <div class="panel-box">
        <h2>Pin AutoApply</h2>
        {pinned ? (
          <p class="ok" role="status">
            ✓ Pinned. Click its icon on the toolbar to open the popup.
          </p>
        ) : (
          <p>
            Click the puzzle piece at the right of your browser's toolbar, then the pin (or eye) beside AutoApply. Its
            icon opens the popup, where every fill starts.
          </p>
        )}
      </div>
      <div class="panel-box">
        <h2>Practice on a made-up application</h2>
        <p class="help above">It is a real form for a made-up job. Its Submit button sends nothing.</p>
        <ol class="plain-list">
          <li>Open the practice application below.</li>
          <li>
            Open the AutoApply popup and click <b>Fill this page</b>.
          </li>
          <li>
            Check the colored tags and the panel in the corner.{" "}
            <a href="#/guide/what-the-colors-mean">What they mean</a>
          </li>
        </ol>
        <div class="row">
          <a
            class="btn primary"
            href={PRACTICE_URL}
            target="_blank"
            rel="noreferrer"
            onClick={() => void store.set({ practiceOpened: true })}
          >
            Open practice application
          </a>
        </div>
        {!ai && (
          <p class="help">
            Without AI, only simple fields such as your name are filled. <a href="#/setup/1">Connect AI</a> for the
            rest.
          </p>
        )}
      </div>
      <div class="panel-box">
        <h2>Two ways to apply</h2>
        <div class="two-ways">
          <div>
            <h3>Fill applications yourself</h3>
            <p>Find a job, fill each page with AutoApply, check it, and submit. Best to start with.</p>
            <a href="#/guide/how-a-fill-works">How a fill works</a>
          </div>
          <div>
            <h3>Let YOLO Mode apply</h3>
            <p>
              It finds jobs that match your searches and <b>submits applications for you</b>. It stays off until you
              turn it on in the popup.
            </p>
            <a href="#/guide/yolo-mode">Before you turn it on</a>
          </div>
        </div>
      </div>
      <p>
        The <a href="#/guide">Guide</a> explains the popup, the colors and every settings page. It's always in the
        sidebar.
      </p>
    </>
  );
}
