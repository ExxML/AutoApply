import {
  hasReviewRules,
  SOURCE_GROUPS,
  SOURCE_NAMES,
  type SubmissionReview as Policy,
  type Yolo,
} from "../../shared/yolo";
import fortune from "../../background/yolo/fortune.json";
import { NumberInput, SelectInput, TagInput, Toggle } from "./controls";

export function SubmissionReview({ y, set }: { y: Yolo; set: (p: Partial<Yolo>) => void }) {
  const r = y.submissionReview;
  const update = (patch: Partial<Policy>) => set({ submissionReview: { ...r, ...patch } });
  const rules = [
    ...r.sources.map((s) => SOURCE_NAMES[s]),
    ...(r.fortune === "off" ? [] : [`US Fortune ${r.fortune}`]),
    ...(r.companies.some((c) => c.trim()) ? ["your company list"] : []),
    ...(r.guessedAnswers ? ["guessed or screening-policy answers"] : []),
  ];
  return (
    <div class="panel-box">
      <h2>Review before submission</h2>
      <p class="help above">YOLO can fill applications and leave the final Submit to you.</p>
      <div class="form">
        <SelectInput
          label="Require my review"
          value={r.mode}
          options={[
            ["off", "Off — submit automatically"],
            ["all", "All applications"],
            ["matching", "Matching applications"],
          ]}
          help="Applies to applications started next. Ones already waiting for you stay yours to submit."
          onChange={(mode) => update({ mode: mode as Policy["mode"] })}
        />
        {r.mode !== "off" && (
          <NumberInput
            label="Maximum pending reviews"
            value={r.maxPending}
            min={1}
            max={50}
            onChange={(maxPending) => update({ maxPending })}
            help="At this many, YOLO stops applying until you submit or dismiss one. It still finds jobs."
          />
        )}
      </div>
      {r.mode !== "off" && (
        <>
          <p class={`review-summary${r.mode === "matching" && !hasReviewRules(r) ? " err" : ""}`} role="status">
            {r.mode === "all"
              ? "Every YOLO application will wait for your review."
              : hasReviewRules(r)
                ? `Review when any rule matches: ${rules.join("; ")}. Other applications submit automatically.`
                : "Select at least one review rule. New applications are paused until you do."}
          </p>
          {r.mode === "matching" && (
            <div class="panel-part">
              <h3>Review an application when any of these match</h3>
              <fieldset class="field review-sources">
                <legend>It was found through</legend>
                {SOURCE_GROUPS.map((s) => (
                  <label class="review-check" key={s}>
                    <input
                      type="checkbox"
                      checked={r.sources.includes(s)}
                      onChange={(e) =>
                        update({
                          sources: e.currentTarget.checked ? [...r.sources, s] : r.sources.filter((x) => x !== s),
                        })
                      }
                    />{" "}
                    {SOURCE_NAMES[s]}
                  </label>
                ))}
              </fieldset>
              <div class="form">
                <SelectInput
                  label="Company ranking"
                  value={r.fortune}
                  options={[
                    ["off", "No ranking rule"],
                    ["500", "US Fortune 500"],
                    ["1000", "US Fortune 1000 (includes Fortune 500)"],
                  ]}
                  help={`The ${fortune.year} US list, verified ${fortune.verifiedAt}.`}
                  onChange={(fortune) => update({ fortune: fortune as Policy["fortune"] })}
                />
                <TagInput
                  label="Also review these companies"
                  value={r.companies}
                  onChange={(companies) => update({ companies })}
                  help="Full company names, such as Google or Stripe."
                />
                <Toggle
                  label="Review whenever YOLO guesses an answer"
                  checked={r.guessedAnswers}
                  onChange={(guessedAnswers) => update({ guessedAnswers })}
                  help="Best guesses and screening-policy answers. Uses inactive tabs for all applications, but no extra AI."
                />
              </div>
              <details>
                <summary>How rules match</summary>
                <ul class="help">
                  <li>A job found through several sources needs review when any of them is checked.</li>
                  <li>
                    The ranking includes subsidiaries and brands with verified aliases. Ownership is never guessed, so
                    add other subsidiaries to your company list.
                  </li>
                  <li>Company names match in full or by a verified alias, never by part of a word.</li>
                  <li>Essays and cover letters drafted from your profile don’t count as guesses.</li>
                  <li>
                    The guess rule fills every application in an inactive tab, so one can be handed to you after a late
                    guess without being filled twice.
                  </li>
                </ul>
              </details>
            </div>
          )}
          <div class="panel-part">
            <h3>Reviewing</h3>
            <p class="help">
              Open <a href="#/applications">Applications</a> → Ready for your review to check answers and files, then
              submit with the site’s own button. Keep the review tabs open: refreshing or closing them, or restarting
              Chrome, may lose answers and uploads.
            </p>
            <details>
              <summary>Where filled applications wait</summary>
              <ul class="help">
                <li>In inactive tabs, in an “AutoApply Review” tab group.</li>
                <li>Each uses one of its batch’s applications.</li>
                <li>One whose tab was lost still counts as pending. Use Refill for review to fill it again.</li>
              </ul>
            </details>
          </div>
        </>
      )}
    </div>
  );
}
