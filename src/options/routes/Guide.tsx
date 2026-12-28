import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../../shared/icons";
import { PAGES, type Page } from "../sections";

/** docs/practice.html, on GitHub Pages: extensions can't fill their own pages. */
export const PRACTICE_URL = "https://exxml.github.io/AutoApply/docs/practice.html";

/** The badges of content/index.ts, by their colors (content/ui/styles.css). */
const COLORS: [color: string, tag: string, meaning: string][] = [
  ["green", "✓", "Filled from your profile or a saved answer."],
  ["blue", "AI", "Answered by AI. Point at the tag to see why."],
  ["purple", "AI draft", "Written by AI. Read it and make it yours. Click the tag to save it for later applications."],
  [
    "orange",
    "Check",
    "Filled, but AutoApply isn't sure, or chose the answer likeliest to meet the job's requirements.",
  ],
  ["yellow", "Needs you", "Left for you: your profile has no answer, or it's one only you should give."],
  ["red", "Failed", "AutoApply couldn't enter its answer. Fill it in yourself."],
];

const PAGE_HELP: Record<Exclude<Page, "guide" | "setup">, string> = {
  profile:
    "Your answers: contact details, education, experience, preferences. The more you fill in, the less is left for you.",
  documents: "Résumés, cover letters and transcripts to upload, and AI tailoring of your résumé.",
  saved: "Answers you saved from applications, reused when a question comes up again.",
  behavior: "What happens when you fill a page: résumé choice, essays, consents, sites to skip.",
  yolo: "Which jobs YOLO looks for, how often it applies, and which applications wait for your review.",
  ai: "Your AI provider, keys and models.",
  applications: "Every application, submitted by you or YOLO: its status, its answers, and what needs you.",
  data: "Back up everything to a file, or restore it in another browser.",
};

const COMMANDS: [name: string, does: string][] = [
  ["_execute_action", "Open the popup"],
  ["fill-page", "Fill this page"],
  ["fill-field", "Fill only the field you're in"],
  ["toggle-overlay", "Open or close the panel on the page"],
];

function Shortcuts() {
  const [keys, setKeys] = useState<Record<string, string>>({});
  useEffect(() => {
    const read = () =>
      void chrome.commands
        .getAll()
        .then((all) => setKeys(Object.fromEntries(all.map((c) => [c.name ?? "", c.shortcut ?? ""]))));
    read();
    // Back from changing them.
    addEventListener("focus", read);
    return () => removeEventListener("focus", read);
  }, []);
  return (
    <dl class="guide-rows">
      {COMMANDS.map(([name, does]) => (
        <div>
          <dt>{keys[name] ? <kbd>{keys[name]}</kbd> : <span class="muted">Not set</span>}</dt>
          <dd>{does}</dd>
        </div>
      ))}
      <div>
        <dt>
          <kbd>Right-click</kbd>
        </dt>
        <dd>
          Choose <b>Fill with AutoApply…</b> on any field, and tell the AI what to write if you like
        </dd>
      </div>
    </dl>
  );
}

function Marked(props: { n: number; children: ComponentChildren }) {
  return (
    <div class="marked">
      <span class="step-mark">{props.n}</span>
      <div>{props.children}</div>
    </div>
  );
}

/** The popup drawn with its own styles (popup/Popup.tsx), for show: the list beside it says the same in words. */
function PopupPicture() {
  return (
    <div class="popup" aria-hidden="true" inert>
      <Marked n={1}>
        <div class="popup-head">
          <div class="brand">
            <img src="/icons/48.png" alt="" width={24} height={24} /> AutoApply
          </div>
          <div class="links">
            {(["profile", "applications", "guide", "settings"] as const).map((name) => (
              <span>
                <Icon name={name} />
              </span>
            ))}
          </div>
        </div>
      </Marked>
      <div class="host">jobs.example.com</div>
      <Marked n={2}>
        <span class="btn primary">Fill this page</span>
      </Marked>
      <Marked n={3}>
        <div class="tabs-row">
          <span class="btn">Generate résumé</span>
          <span class="btn">Generate cover letter</span>
        </div>
      </Marked>
      <Marked n={4}>
        <div class="yolo">
          <span class="yolo-head">
            YOLO Mode <span class="switch" />
          </span>
        </div>
      </Marked>
      <Marked n={5}>
        <span class="btn">YOLO apply to job tabs</span>
      </Marked>
    </div>
  );
}

export function Guide() {
  return (
    <section class="panels guide">
      <h1>Guide</h1>
      <p class="intro">How AutoApply works, and where everything is.</p>

      <div class="panel-box">
        <h2>How a fill works</h2>
        <ol class="plain-list">
          <li>Open a job application, at the page with the form.</li>
          <li>
            Open the AutoApply popup and click <b>Fill this page</b>. Nothing is filled until you do.
          </li>
          <li>
            Check the answers. The panel in the corner lists the fields that need you: click one to go to it. Your own
            edits are never overwritten.
          </li>
          <li>
            Click the site's Next or Submit yourself: a fill you start never does. On the next page of the application,
            fill again.
          </li>
        </ol>
        <p>
          New here?{" "}
          <a href={PRACTICE_URL} target="_blank" rel="noreferrer">
            Practice on a made-up application
          </a>
          . It sends nothing.
        </p>
      </div>

      <div class="panel-box">
        <h2>What the colors mean</h2>
        <p class="help above">Each field AutoApply handles gets an outline and a tag.</p>
        <dl class="guide-rows">
          {COLORS.map(([color, tag, meaning]) => (
            <div>
              <dt>
                <span class={`fill-tag ${color}`}>{tag}</span>
              </dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div class="panel-box">
        <h2>The popup</h2>
        <p class="help above">Click AutoApply's icon on the toolbar to open it.</p>
        <div class="popup-tour">
          <PopupPicture />
          <ol class="plain-list">
            <li>
              The icons open your <b>profile</b>, your <b>applications</b>, this <b>Guide</b> and <b>Settings</b>. Point
              at one for its name.
            </li>
            <li>
              <b>Fill this page</b> fills the application in the open tab.
            </li>
            <li>
              <b>Generate résumé</b> and <b>cover letter</b> make one for the open job, for you to attach. Résumés need
              a LaTeX one in <a href="#/documents/ai-tailoring">Documents</a>.
            </li>
            <li>
              <b>YOLO Mode</b> turns automatic applying on or off, and shows what it's doing. While it's on, you can
              also start a batch right away.
            </li>
            <li>
              <b>YOLO apply to job tabs</b> applies to every job posting open in this window, and submits. It works with
              YOLO Mode off.
            </li>
          </ol>
        </div>
      </div>

      <div class="panel-box">
        <h2>YOLO Mode</h2>
        <p>
          On a timer, it finds jobs that match your searches, fills in their applications and{" "}
          <b>submits them for you</b>. It makes its best guess at questions your profile doesn't cover. Before you turn
          it on in the popup:
        </p>
        <ol class="plain-list">
          <li>
            Fill a few applications yourself, and fix what comes out wrong in your <a href="#/profile">Profile</a>.
          </li>
          <li>
            Add <a href="#/yolo/jobs-to-find">search queries and locations</a>. It needs at least one query.
          </li>
          <li>
            Fill in the Profile fields marked with a dot. If an application requires one that's blank, YOLO marks it
            Blocked instead of guessing.
          </li>
          <li>
            For your first runs, set <a href="#/yolo/review-before-submission">Review before submission</a> to All
            applications, so nothing is sent until you've seen it.
          </li>
        </ol>
        <p>
          Results are in <a href="#/applications">Applications</a>. <b>Blocked</b> means it needs something from you:
          the reason says what, and Resume picks it up again.
        </p>
      </div>

      <div class="panel-box">
        <h2>Settings pages</h2>
        <p class="help above">To find one setting, use Search settings at the top of the sidebar.</p>
        <dl class="guide-rows wide">
          {(Object.keys(PAGE_HELP) as (keyof typeof PAGE_HELP)[]).map((p) => (
            <div>
              <dt>
                <a href={`#/${p}`}>{PAGES[p]}</a>
              </dt>
              <dd>{PAGE_HELP[p]}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div class="panel-box">
        <h2>Shortcuts</h2>
        <Shortcuts />
        <div class="row">
          <button
            type="button"
            class="btn"
            // Pages can't link to browser pages.
            onClick={() => void chrome.tabs.create({ url: "chrome://extensions/shortcuts" })}
          >
            Change shortcuts
          </button>
        </div>
      </div>
    </section>
  );
}
