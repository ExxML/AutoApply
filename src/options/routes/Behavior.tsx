import { NumberInput, SelectInput, TagInput, Toggle } from "../components/controls";
import { TakeoverSetup } from "../components/Takeover";
import { save, useStored } from "../store";
import type { Settings } from "../../shared/types";

type Bool = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];
type Num = { [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings];

const RESUME_HELP: Record<Settings["resumeUpload"], string> = {
  variants: "The résumé in Documents that best fits the job. Fast, no AI.",
  tailor: "Your LaTeX résumé, tailored to the job. Slower, uses AI.",
  flag: "Résumé uploads are left for you.",
};

export function Behavior() {
  const s = useStored("settings");
  if (!s) return <p>Loading…</p>;
  const set = (patch: Partial<Settings>) => void save({ settings: { ...s, ...patch } });
  const toggle = (k: Bool, label: string, help: string) => (
    <Toggle label={label} help={help} checked={s[k]} onChange={(v) => set({ [k]: v })} />
  );
  const number = (k: Num, label: string, help: string, min: number, max: number) => (
    <NumberInput label={label} help={help} value={s[k]} min={min} max={max} onChange={(v) => set({ [k]: v })} />
  );
  return (
    <section class="panels">
      <h1>Autofill</h1>
      <p class="intro">
        How AutoApply fills applications. <a href="#/yolo">YOLO Mode</a> has its own résumé, cover letter and AI review
        settings.
      </p>
      <div class="panel-box">
        <h2>Filling</h2>
        <div class="form">
          {toggle(
            "overwritePrefilled",
            "Overwrite pre-filled fields",
            "Off: fields that already have a value are left alone.",
          )}
          {toggle(
            "reviewFills",
            "Double-check answers with AI",
            "After a manual fill, AI corrects mistakes and fills missed fields. Slower, and uses more AI.",
          )}
          {toggle(
            "postingRequests",
            "Follow instructions in the job posting",
            "Some postings ask every applicant for something, like a certain word in the cover letter, to see who read them. On: AI puts it in your answers, or the panel tells you if it can’t. Uses a little more AI.",
          )}
          {toggle(
            "showBadges",
            "Highlight fields on the page",
            "Colored outlines and tags on each field. The AutoApply panel lists them either way.",
          )}
          {toggle(
            "learnPrompts",
            "Offer to save my answers",
            "When you answer a field AutoApply couldn't, offer to remember it.",
          )}
        </div>
      </div>
      <div class="panel-box">
        <h2>Documents and essays</h2>
        <div class="form">
          <SelectInput
            label="Upload résumés"
            help={RESUME_HELP[s.resumeUpload]}
            value={s.resumeUpload}
            options={[
              ["variants", "Best-fitting résumé"],
              ["tailor", "AI tailor"],
              ["flag", "Leave for me"],
            ]}
            onChange={(v) => set({ resumeUpload: v as Settings["resumeUpload"] })}
          />
          {toggle(
            "coverLetterPdfs",
            "Write cover letters",
            "When Documents has no cover letter, AI writes one for the job from your template. Off: left for you.",
          )}
          {toggle(
            "draftEssays",
            "Draft essays with AI",
            "Drafts open-ended answers, marked “AI draft – review”. Off: left for you.",
          )}
        </div>
      </div>
      <div class="panel-box">
        <h2>Consents</h2>
        <p class="help above">
          Your <a href="#/profile/background">Profile consent settings</a> come first where they match a question; Unset
          ones are left for you.
        </p>
        <div class="form">
          {toggle(
            "autoAcceptAcknowledgements",
            "Auto-accept required consents",
            "Privacy notices, terms and attestations needed to apply. Off: left for you.",
          )}
          <SelectInput
            label="Optional consents"
            help="Such as text messages about your application."
            value={s.optionalConsents}
            options={[
              ["decline", "Auto-decline"],
              ["accept", "Auto-accept"],
              ["ask", "Leave for me"],
            ]}
            onChange={(v) => set({ optionalConsents: v as Settings["optionalConsents"] })}
          />
        </div>
      </div>
      <div class="panel-box">
        <h2>Sites and CAPTCHAs</h2>
        <div class="form">
          <TagInput
            label="Excluded sites"
            help="AutoApply does nothing on these sites, e.g. mail.google.com."
            value={s.excludedHosts}
            onChange={(v) =>
              set({
                excludedHosts: v.map((h) =>
                  h
                    .toLowerCase()
                    .replace(/^https?:\/\//, "")
                    .replace(/\/.*$/, ""),
                ),
              })
            }
          />
          {toggle(
            "captchaTakeover",
            "Click CAPTCHAs for me",
            "Brings the CAPTCHA's tab forward and clicks it with your mouse, blocking input for an instant. You solve any puzzle. Off: YOLO notifies you instead.",
          )}
        </div>
        <details>
          <summary>How clicking CAPTCHAs works</summary>
          <ul class="help">
            <li>It happens when a page AutoApply is applying on, filling or searching needs a CAPTCHA.</li>
            <li>Your mouse moves onto the CAPTCHA and clicks once. Mouse, keyboard and touch are blocked meanwhile.</li>
            <li>
              Once it's solved, or after 10 seconds without a click (2 minutes for a puzzle), you're back where you
              were.
            </li>
            <li>It never interrupts a full-screen app.</li>
            <li>When off, click YOLO's desktop notification to open the CAPTCHA's tab.</li>
          </ul>
        </details>
      </div>
      {s.captchaTakeover && <TakeoverSetup />}
      <details class="panel-box">
        <summary>
          <h2>Advanced</h2>
          <span class="muted">AI request limits</span>
        </summary>
        <p class="help above">The defaults suit most people.</p>
        <div class="form">
          {number(
            "maxFieldsPerRequest",
            "Fields per AI request",
            "Larger pages are split into parallel requests of this size.",
            1,
            200,
          )}
          {number(
            "requestTimeoutMs",
            "AI request timeout (ms)",
            "Essays get twice this, and Claude twice again.",
            1000,
            120000,
          )}
          {number(
            "reviewTimeoutMs",
            "AI review timeout (ms)",
            "For double-checking a page and YOLO's AI navigation. Claude gets twice this. If time runs out, the page isn't double-checked.",
            // Higher than storage allows: shorter reviews mostly time out, which skips them without an error.
            60000,
            600000,
          )}
          {number("maxConcurrentRequests", "Parallel AI requests", "How many AI calls may run at once.", 1, 16)}
        </div>
      </details>
    </section>
  );
}
