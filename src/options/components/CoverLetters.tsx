// Documents: what shapes every cover letter the AI writes (autofill, YOLO and the popup's Generate).
import { ONE_PAGE_WORDS } from "../../shared/constants";
import type { Profile, Settings } from "../../shared/types";
import { save, useStored } from "../store";
import { NumberInput, TextInput, Toggle } from "./controls";

/** Takes the page's own `useProfile`: a second one could save over an edit of the résumé text still being typed. */
export function CoverLetterPanel(props: { profile: Profile; update: (fn: (p: Profile) => void) => void }) {
  const s = useStored("settings");
  if (!s) return null;
  const set = (patch: Partial<Settings>) => void save({ settings: { ...s, ...patch } });
  return (
    <div class="panel-box">
      <h2>Cover letters</h2>
      <p class="help above">
        Used whenever AI writes a cover letter. Tone and strengths come from{" "}
        <a href="#/profile/essayGuidance">Essay guidance</a>.
      </p>
      <div class="form">
        <TextInput
          label="Cover letter template"
          help="Optional. The AI adapts it to each job."
          value={props.profile.essayGuidance.coverLetterTemplate}
          multiline
          wide="full"
          onInput={(v) => props.update((p) => void (p.essayGuidance.coverLetterTemplate = v))}
        />
        <NumberInput
          label="Cover letter length (words)"
          help="Target when the application gives no limit. 350 words (the default) is about one page."
          value={s.coverLetterDefaultWords}
          min={10}
          max={2000}
          onChange={(coverLetterDefaultWords) => set({ coverLetterDefaultWords })}
        />
        <Toggle
          label="Keep generated cover letters to one page"
          help={`Aims for your cover letter length above, up to ${ONE_PAGE_WORDS} words. If the letter runs past one page, the AI retries shortening it once; if it still doesn’t fit, it gets left for you to upload. When off, your length is always used (the PDF can run several pages).`}
          checked={s.coverLetterOnePage}
          onChange={(coverLetterOnePage) => set({ coverLetterOnePage })}
        />
      </div>
      <details>
        <summary>When AI writes one</summary>
        <ul class="help">
          <li>
            <strong>File uploads:</strong> a cover letter under “Your documents” is used first. Without one, autofill
            writes a PDF if Write cover letters is on in <a href="#/behavior">Autofill</a>. YOLO writes one when it’s
            required, and optional ones if you turn that on in <a href="#/yolo">YOLO Mode</a>.
          </li>
          <li>
            <strong>Text boxes:</strong> autofill writes in them while Draft essays with AI is on in Autofill. YOLO
            always can.
          </li>
          <li>
            <strong>Toolbar popup:</strong> Generate cover letter writes a PDF for the job you have open.
          </li>
        </ul>
      </details>
    </div>
  );
}
