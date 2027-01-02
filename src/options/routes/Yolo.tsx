import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { NumberInput, SelectInput, TagInput, TextInput, Toggle } from "../components/controls";
import { save, useStored } from "../store";
import { isErr, send, type Responses } from "../../shared/messages";
import { SubmissionReview } from "../components/SubmissionReview";
import { normalize } from "../../shared/normalize";
import { monthSet } from "../../shared/availability";
import { formatDateTime } from "../../shared/time";
import {
  accountLabel,
  MAX_BATCH_APPLICATIONS,
  SOURCE_NAMES,
  type AddedPlacement,
  type Board,
  type QueueSort,
  type Yolo as YoloConfig,
} from "../../shared/yolo";
import { PLACEMENT_NAMES } from "../components/QueuedJobs";

const BOARD_NAMES: Record<Board, string> = {
  linkedin: "LinkedIn",
  indeed: "Indeed",
  glassdoor: "Glassdoor",
  ziprecruiter: "ZipRecruiter",
};
/** As shown: the boards that need no sign-in first. */
const BOARD_ORDER: Board[] = ["linkedin", "glassdoor", "ziprecruiter", "indeed"];
const SORT_NAMES: [QueueSort, string][] = [
  ["newest", "Newest posted first"],
  ["oldest", "Oldest posted first"],
  ["foundFirst", "First found first"],
  ["foundLast", "Last found first"],
  ["random", "Random"],
];

function QueueOrder(props: { y: YoloConfig; set: (p: Partial<YoloConfig>) => void }) {
  const { y, set } = props;
  const move = (i: number, to: number) => {
    const o = y.sourceOrder.slice();
    [o[i], o[to]] = [o[to], o[i]];
    set({ sourceOrder: o });
  };
  return (
    <div class="panel-box">
      <h2>Queue order</h2>
      <p class="help above">Which waiting job YOLO applies to next. Jobs it must retry always go first.</p>
      <div class="form">
        <SelectInput
          label="Apply order"
          help="Newest first gets you in early. Jobs with no posting date count as posted when found."
          value={y.queueSort}
          options={SORT_NAMES}
          onChange={(v) => set({ queueSort: v as QueueSort })}
        />
        <SelectInput
          label="Jobs you queue"
          help="Where jobs you add under Applications › Queued jobs go."
          value={y.addedPlacement}
          options={PLACEMENT_NAMES}
          onChange={(v) => set({ addedPlacement: v as AddedPlacement })}
        />
        <Toggle
          label="Rank by source first"
          help="Applies to every job from your top source before any from the next. Turn on to set the order."
          checked={y.queueBySource}
          onChange={(queueBySource) => set({ queueBySource })}
        />
        {y.queueBySource && (
          <ol class="order" aria-label="Source order">
            {y.sourceOrder.map((g, i) => (
              <li>
                <span>{SOURCE_NAMES[g]}</span>
                <button
                  type="button"
                  class="btn small"
                  disabled={i === 0}
                  aria-label={`Move ${SOURCE_NAMES[g]} up`}
                  onClick={() => move(i, i - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="btn small"
                  disabled={i === y.sourceOrder.length - 1}
                  aria-label={`Move ${SOURCE_NAMES[g]} down`}
                  onClick={() => move(i, i + 1)}
                >
                  ↓
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

/** An account the user made on a site themselves, so YOLO signs in instead of signing up. */
function AddAccount(props: { email: string; onAdded: () => void; onClose: () => void }) {
  const blank = { url: "", company: "", email: props.email, password: "" };
  const [form, setForm] = useState(blank);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  // autofocus is ignored on inputs added after load: the first empty field.
  useLayoutEffect(() => ref.current?.querySelector<HTMLInputElement>("input:invalid")?.focus(), []);
  const add = async (e: Event) => {
    e.preventDefault();
    if (adding) return;
    setAdding(true);
    setError("");
    await send({ type: "YOLO_ADD_ACCOUNT", ...form })
      .then((r) => (isErr(r) ? setError(r.error.message) : props.onAdded()))
      .catch(() => setError("Couldn't save it. Try again."))
      .finally(() => setAdding(false));
  };
  return (
    <form
      ref={ref}
      id="add-account"
      class="add-account"
      aria-label="Add an account you created yourself"
      onSubmit={(e) => void add(e)}
      onKeyDown={(e) => e.key === "Escape" && props.onClose()}
    >
      <div class="row">
        {(
          [
            ["url", "Sign-in page link", "url", "off"],
            ["company", "Company", "text", "organization"],
            ["email", "Email", "email", "off"],
            ["password", "Password", "password", "new-password"],
          ] as const
        ).map(([k, label, type, autocomplete]) => (
          <input
            type={type}
            required={k !== "company"}
            autocomplete={autocomplete}
            placeholder={label}
            aria-label={label}
            aria-describedby="add-account-help"
            value={form[k]}
            onInput={(e) => setForm({ ...form, [k]: e.currentTarget.value })}
          />
        ))}
        <button type="submit" class="btn small primary" disabled={adding}>
          {adding ? "Adding…" : "Add"}
        </button>
        <button type="button" class="btn small" onClick={props.onClose}>
          Cancel
        </button>
      </div>
      <p class="help" id="add-account-help">
        An account you created yourself, so YOLO signs in instead of signing up. The sign-in page link and the company
        name the account. For Workday, any page of that company's Workday works and the company can be left empty.
      </p>
      {error && (
        <p role="alert" class="err">
          {error}
        </p>
      )}
    </form>
  );
}

/** The saved accounts, with adding one at the top: the table can run long. */
function SiteAccounts(props: { email: string }) {
  const [adding, setAdding] = useState(false);
  // Remounts Accounts after an add, so its list reloads.
  const [added, setAdded] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = () => {
    setAdding(false);
    toggle.current?.focus();
  };
  return (
    <>
      <div class="section-heading">
        <h3>Site accounts</h3>
        <button
          type="button"
          class="btn small"
          ref={toggle}
          title="Save an account you created on a site yourself, so YOLO signs in instead of signing up"
          aria-expanded={adding}
          aria-controls="add-account"
          onClick={() => {
            if (adding) return close();
            setAdding(true);
            setConfirm(false);
          }}
        >
          Add account
        </button>
      </div>
      <p class="help above">
        Passwords are encrypted with a key that never leaves this browser. Exports include them, readable, unless you
        clear that checkbox on the <a href="#/data">Data</a> page.
      </p>
      {adding ? (
        <AddAccount
          email={props.email}
          onClose={close}
          onAdded={() => {
            setAdded(added + 1);
            setConfirm(true);
            close();
          }}
        />
      ) : (
        confirm && (
          <p role="status" class="ok">
            Account added.
          </p>
        )
      )}
      <Accounts key={added} />
    </>
  );
}

function Accounts() {
  const [rows, setRows] = useState<Responses["YOLO_ACCOUNTS"]>([]);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const load = () => void send({ type: "YOLO_ACCOUNTS" }).then(setRows);
  useEffect(load, []);
  if (!rows.length) return <p class="muted">None yet. YOLO creates one when a site requires it (Workday does).</p>;
  const nq = normalize(q);
  // The key too: messages name an account by it.
  const found = rows
    .map((a) => ({ ...a, ...accountLabel(a.site, a.company) }))
    .filter((a) => [a.name, a.detail, a.site, a.email].some((s) => normalize(s).includes(nq)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return (
    <>
      <input
        type="search"
        class="search"
        placeholder="Search by company, site, or email"
        aria-label="Search site accounts"
        value={q}
        onInput={(e) => setQ(e.currentTarget.value)}
      />
      {found.length === 0 ? (
        <p class="muted">No matches.</p>
      ) : (
        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Email</th>
                <th>Created</th>
                <th>Password</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {found.map((a) => (
                <tr key={a.site}>
                  <td>
                    {a.name}
                    {a.detail && <div class="muted">{a.detail}</div>}
                  </td>
                  <td>{a.email}</td>
                  <td class="muted">{formatDateTime(a.createdAt)}</td>
                  <td>
                    {a.refused && (
                      <p class="muted">The site refused it. YOLO will reset it, or add the right one above.</p>
                    )}
                    {shown[a.site] ? (
                      <code>{shown[a.site]}</code>
                    ) : (
                      <button
                        type="button"
                        class="btn small"
                        aria-label={`Reveal password for ${a.name}`}
                        onClick={async () => {
                          const r = await send({ type: "YOLO_REVEAL", site: a.site });
                          setShown({ ...shown, [a.site]: isErr(r) ? r.error.message : r.password });
                        }}
                      >
                        Reveal
                      </button>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      class="btn small danger"
                      aria-label={`Forget ${a.name}`}
                      onClick={() => void send({ type: "YOLO_DELETE_ACCOUNT", site: a.site }).then(load)}
                    >
                      Forget
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Gmail(props: { y: YoloConfig; set: (p: Partial<YoloConfig>) => void }) {
  const state = useStored("yoloState");
  const [error, setError] = useState("");
  const redirect = chrome.identity?.getRedirectURL() ?? "";
  // Gmail can be disconnected from Google's side: ask once per visit. Later failures arrive through yoloState.
  const ready = !!(props.y.gmailClientId && props.y.gmailClientSecret);
  useEffect(() => {
    if (ready) void send({ type: "YOLO_GMAIL_CHECK" });
  }, []);
  const status = error || (state?.gmailNeedsAuth ? "Gmail needs to be reconnected." : "");
  return (
    <>
      <div class="row">
        <button
          type="button"
          class="btn"
          disabled={!ready}
          onClick={async () => {
            const r = await send({ type: "YOLO_GMAIL_CONNECT" });
            setError(isErr(r) ? r.error.message : "");
          }}
        >
          Connect Gmail
        </button>
        <span class={status ? "err" : state?.gmailConnected ? "ok" : "muted"} role="status">
          {status || (state?.gmailConnected ? "Connected." : ready ? "" : "Not set up (optional)")}
        </span>
      </div>
      <p class="help">
        Read-only. Verification links need it. Without it, codes still work if the YOLO email’s Gmail is signed in to
        this browser.
      </p>
      <details>
        <summary>How emailed links are opened</summary>
        <ul class="help">
          <li>Only when an account or a submitted application won’t go through until the link is opened.</li>
          <li>
            Only links to the job’s own sites, or a mail service’s click-tracking link that lands there. It needs Gmail
            connected.
          </li>
        </ul>
      </details>
      <details>
        <summary>Set up Gmail (once, about 5 minutes)</summary>
        <ol class="help">
          <li>In Google Cloud Console, create a project and enable the Gmail API.</li>
          <li>OAuth consent screen: External.</li>
          <li>
            Branding: any app name, and any email for the support and developer contacts (only you can use this app, as
            it needs your client ID and secret). No logo: that needs Google’s review. Homepage{" "}
            <code>https://exxml.github.io/AutoApply</code>; privacy policy{" "}
            <code>https://exxml.github.io/AutoApply/PRIVACY</code>.
          </li>
          <li>
            Audience → Publish app: while it’s in Testing, Google ends the sign-in every 7 days. Skip verification.
          </li>
          <li>
            Credentials → Create OAuth client ID → Web application, with this authorized redirect URI:{" "}
            <code>{redirect}</code>
          </li>
          <li>
            Paste the client ID and secret below, press Connect Gmail and sign in with the account the YOLO email
            arrives in. Google calls the app unverified: choose Advanced → Go to (your app).
          </li>
          <li>If this extension’s folder moves, its redirect URI changes: update it in the client.</li>
        </ol>
        <div class="form">
          <TextInput
            label="Gmail OAuth client ID"
            value={props.y.gmailClientId}
            onInput={(v) => props.set({ gmailClientId: v.trim() })}
            placeholder="1234-abc.apps.googleusercontent.com"
          />
          <TextInput
            label="Gmail OAuth client secret"
            type="password"
            value={props.y.gmailClientSecret}
            onInput={(v) => props.set({ gmailClientSecret: v.trim() })}
            placeholder="GOCSPX-…"
            help="Keeps YOLO connected through extension reloads and browser restarts."
          />
        </div>
      </details>
    </>
  );
}

const RESUME_HELP: Record<YoloConfig["resumeUpload"], string> = {
  variants: "The résumé in Documents that best fits the job. Fast, no AI.",
  tailor:
    "Your LaTeX résumé, tailored to the job. Slower, uses AI. If tailoring fails, the untailored version is sent.",
};

const PLEDGE_NAMES: [YoloConfig["aiPledges"], string][] = [
  ["accept", "Accept for me"],
  ["ask", "Leave for me"],
];
const PLEDGE_HELP: Record<YoloConfig["aiPledges"], string> = {
  accept:
    "Some forms make you certify that no AI helped with the application, or ask if it did. YOLO answers as if none did, which isn’t true of what it fills in. If found out, you could be disqualified.",
  ask: "Some forms make you certify that no AI helped with the application, or ask if it did. YOLO doesn’t submit those: the application is marked Blocked, and you answer after clicking Resume.",
};

const PARTIAL_NAMES: [YoloConfig["partialAvailability"], string][] = [
  ["apply", "Apply"],
  ["start", "Apply if I’m free at the start"],
  ["skip", "Skip"],
];
const PARTIAL_HELP: Record<YoloConfig["partialAvailability"], string> = {
  apply: "Skips a job only if you aren’t free for any of it. You miss the fewest jobs.",
  start: "You must be free in the month the job starts or the month after, even if you can’t stay to the end.",
  skip: "You must be free for the whole job. You may miss jobs whose dates are flexible.",
};

const UNCLEAR_NAMES: [YoloConfig["unclearTitles"], string][] = [
  ["apply", "Apply unless clearly different"],
  ["only", "Apply only if clearly a match"],
  ["skip", "Skip"],
];
const UNCLEAR_HELP: Record<YoloConfig["unclearTitles"], string> = {
  apply:
    "Titles that may or may not fit, like “Engineering Intern”. YOLO reads the posting and skips only clearly different jobs. You miss the fewest jobs, but some won’t fit.",
  only: "Titles that may or may not fit, like “Engineering Intern”. YOLO reads the posting and applies only if it clearly fits. Fewer poor fits, but you may miss jobs with vague postings.",
  skip: "Titles that may or may not fit, like “Engineering Intern”. YOLO skips them all, and “Check job titles with AI” has no effect. Fewest poor fits, but you miss the most jobs.",
};

/** Whether the job's dates are checked against the Profile's, and how strictly. */
function AvailabilityFilter(props: { y: YoloConfig; set: (p: Partial<YoloConfig>) => void }) {
  const { y, set } = props;
  const profile = useStored("profile");
  const unset =
    !!profile && !profile.preferences.earliestStartDate && !profile.preferences.availableUntil && !monthSet(profile);
  return (
    <div class="panel-part">
      <div class="form">
        <Toggle
          label="Skip jobs outside my availability"
          help="Compares the job’s dates with your Profile. If they’re missing or unclear, YOLO applies."
          checked={y.skipOutsideAvailability}
          onChange={(skipOutsideAvailability) => set({ skipOutsideAvailability })}
        />
        {y.skipOutsideAvailability && (
          <SelectInput
            label="Jobs that partly fit my availability"
            help={PARTIAL_HELP[y.partialAvailability]}
            value={y.partialAvailability}
            options={PARTIAL_NAMES}
            onChange={(v) => set({ partialAvailability: v as YoloConfig["partialAvailability"] })}
          />
        )}
      </div>
      {y.skipOutsideAvailability && unset && (
        <p class="help" role="status">
          Nothing is skipped yet: set your start date, end date or available months in <a href="#/profile">Profile</a>.
        </p>
      )}
      <details>
        <summary>How dates are checked</summary>
        <ul class="help">
          <li>
            The job’s dates are compared with Earliest start date, Available until and Available months in your{" "}
            <a href="#/profile">Profile</a>.
          </li>
          <li>
            Clear dates in the title, like “January–April 2027”, are checked while searching. Otherwise YOLO reads the
            description when it opens the job, with at most one small AI call.
          </li>
          <li>If a job offers several terms, one that fits is enough.</li>
          <li>
            “Summer” with no year means the next summer after the job was posted. “Winter 2027” can mean early 2027 or
            the winter that starts in December 2027.
          </li>
          <li>
            Jobs skipped for their description are listed in <a href="#/applications">Applications</a>, where you can
            choose Apply anyway. If your availability changes, YOLO can apply to them the next time it finds them.
          </li>
          <li>Jobs you queue yourself are never skipped.</li>
        </ul>
      </details>
    </div>
  );
}

const REAL_INPUT_NAMES: [YoloConfig["realInput"], string][] = [
  ["off", "Off"],
  ["clicks", "Clicks"],
  ["typing", "Typing"],
  ["both", "Both"],
];
/** What each choice does, and what it costs. */
const REAL_INPUT_HELP: Record<YoloConfig["realInput"], string> = {
  off: "Fastest, with no debugging bar. Bot checks can tell, and may score the application lower.",
  clicks:
    "Real mouse movement and Next/Submit clicks: what bot checks weigh most. Chrome’s debugging bar shows about 3–5 seconds per press.",
  typing:
    "Real keystrokes in text answers, about 60 ms per character. Chrome’s debugging bar shows while the page is filled. Clicks stay script-made.",
  both: "Real typing and clicks. The most human-looking and the slowest: Chrome’s debugging bar shows for the whole fill and submit.",
};

export function Yolo() {
  const y = useStored("yolo");
  const state = useStored("yoloState");
  if (!y) return <p>Loading…</p>;
  const set = (patch: Partial<YoloConfig>) => void save({ yolo: { ...y, ...patch } });
  const urls = (v: string[]) => v.filter((u) => /^https?:\/\//i.test(u));
  const indeed = y.boards.includes("indeed");
  return (
    <section class="yolo panels">
      <h1>YOLO Mode</h1>
      <p class="intro">
        Finds new jobs that match your searches and applies to them for you. Turn it on or off in the toolbar popup, and
        see everything it did in <a href="#/applications">Applications</a>.
      </p>
      <details class="intro-details">
        <summary>How YOLO works</summary>
        <ul class="help">
          <li>
            On a timer, it checks your sources for new jobs, adds the ones that match to a queue, then applies to the
            next ones in it.
          </li>
          <li>It creates site accounts when needed, fills every field and submits, unless you ask to review first.</li>
          <li>Where your profile has no answer, it makes its best guess. Applications lists the answers it guessed.</li>
          <li>It works in a hidden page. Applications that may need your review use inactive tabs.</li>
        </ul>
      </details>

      <div class="panel-box">
        <h2>Schedule</h2>
        <p class="help above">Each batch looks for new jobs, then applies to the next ones in the queue.</p>
        <div class="form">
          <NumberInput
            label="Run a batch every (minutes)"
            value={y.intervalMin}
            min={5}
            max={1440}
            onChange={(intervalMin) => set({ intervalMin })}
          />
          <NumberInput
            label="Applications per batch"
            help={`Number of applications attempted (submitted or not). Skipped jobs don't count. At most ${Math.floor(1440 / y.intervalMin) * y.batchSize} a day on this schedule.`}
            value={y.batchSize}
            min={0}
            max={MAX_BATCH_APPLICATIONS}
            onChange={(batchSize) => set({ batchSize })}
          />
        </div>
        <p class="help">
          Higher numbers use more AI and make it likelier that a job site flags your account. If a batch is still
          running when the next batch is due, the next one starts counting from zero and any jobs left stay in the
          queue.
        </p>
      </div>

      <div class="panel-box">
        <h2>Jobs to find</h2>
        <p class="help above">
          YOLO queues a job if its title matches a search query and no filter below rules it out. If a detail is missing
          or unclear, the job is kept. Unclear titles have their own setting below.
        </p>
        <div class="form">
          <TagInput
            label="Search queries"
            help="Job titles to look for, e.g. “software intern”. A job’s title must have every word of at least one query, or a synonym."
            value={y.queries}
            onChange={(queries) => set({ queries })}
          />
          <TagInput
            label="Locations"
            help="Countries, states, provinces or cities, e.g. Canada or Seattle. A city includes its whole state or province. Empty: anywhere."
            value={y.locations}
            onChange={(locations) => set({ locations })}
          />
          <TagInput
            label="Skip titles with"
            help="Skips every job with one of these words or phrases in its title, e.g. senior. Whole words only."
            value={y.excludeTitleWords}
            onChange={(excludeTitleWords) => set({ excludeTitleWords })}
          />
          <TagInput
            label="Skip companies"
            help="Full company names, e.g. Contoso. Also skips “Contoso Inc.”, but not “Contoso Robotics”."
            value={y.skipCompanies}
            onChange={(skipCompanies) => set({ skipCompanies })}
          />
          <NumberInput
            label="Posted within (days)"
            help="Skips older jobs. Jobs with no posting date are kept. The first check reads this far back; later ones read only what’s new."
            value={y.postedWithinDays}
            min={1}
            max={90}
            onChange={(postedWithinDays) => set({ postedWithinDays })}
          />
          <Toggle
            label="Include remote jobs"
            help="Off: skips jobs whose only location is “Remote”. “Remote in Canada” still counts as Canada."
            checked={y.remoteOk}
            onChange={(remoteOk) => set({ remoteOk })}
          />
        </div>
        <details>
          <summary>How matching works</summary>
          <ul class="help">
            <li>
              <strong>Search queries:</strong> word order and plurals don’t matter. “Intern” also finds Co-op, Student
              and Trainee. “Software” also finds Backend, Full Stack and DevOps.
            </li>
            <li>
              <strong>Developer:</strong> also finds software engineers, like “Cloud Engineer”, but not other engineers,
              like “Civil Engineer”.
            </li>
            <li>
              <strong>Skip titles with:</strong> capitals don’t matter, and punctuation separates words. “lead” skips
              “Intern, Lead Generation” but not “Leadership”. “phd” skips “Intern (BS/MS/PhD)”.
            </li>
            <li>
              <strong>Locations:</strong> if a job lists several places, one match is enough. A city includes its state
              or province so that nearby towns aren’t missed.
            </li>
            <li>
              <strong>Places with the same name:</strong> “London” finds every London. For one, enter “London, ON” or
              “London, UK”. Use full names, not codes like “CA”.
            </li>
            <li>
              <strong>Posted within:</strong> YOLO remembers the jobs each search found, and checks them again whenever
              you change a filter. Only a new search, or a longer Posted within, is read from the start.
            </li>
            <li>
              <strong>Jobs left out</strong> are listed with the reason in <a href="#/applications">Applications</a> →
              Last source check. You can still queue or open them there.
            </li>
          </ul>
        </details>
        <AvailabilityFilter y={y} set={set} />
        <div class="panel-part">
          <div class="form">
            <Toggle
              label="Check job titles with AI"
              help="Finds jobs whose titles mean the same as a search query in other words or another language. Only adds jobs, never removes any."
              checked={y.aiRelevanceCheck}
              onChange={(aiRelevanceCheck) => set({ aiRelevanceCheck })}
            />
            <SelectInput
              label="Jobs with unclear titles"
              help={UNCLEAR_HELP[y.unclearTitles]}
              value={y.unclearTitles}
              options={UNCLEAR_NAMES}
              onChange={(v) => set({ unclearTitles: v as YoloConfig["unclearTitles"] })}
            />
            <Toggle
              label="Skip jobs I’m not eligible for"
              help="Skips a job if its posting requires a citizenship, security clearance, degree or graduation date your Profile says you don’t have. If unclear, YOLO applies."
              checked={y.skipIneligible}
              onChange={(skipIneligible) => set({ skipIneligible })}
            />
          </div>
          <details>
            <summary>How these are checked</summary>
            <ul class="help">
              <li>
                <strong>AI title check:</strong> only new titles that match no search query are sent, 100 at a time.
                Jobs it finds count as unclear titles.
              </li>
              <li>
                <strong>Unclear titles</strong>, unless skipped, are applied to last. If the posting can’t be read or
                the AI doesn’t answer, YOLO applies.
              </li>
              <li>
                <strong>Changing “Jobs with unclear titles”:</strong> “Skip” moves these jobs from the queue to Jobs
                left out. If you change it back, the next source check queues those it still finds. Jobs skipped by
                “Apply only if clearly a match” are checked again.
              </li>
              <li>
                <strong>Eligibility:</strong> YOLO reads the posting when it opens the job. Most postings need no AI,
                the rest one small call.
              </li>
              <li>
                Preferred requirements, “no visa sponsorship” and fields you left blank in your{" "}
                <a href="#/profile">Profile</a> never cause a skip.
              </li>
              <li>
                Skipped jobs are listed in <a href="#/applications">Applications</a> with the sentence that ruled them
                out. You can choose Apply anyway there. If you change your Profile or search queries, YOLO checks them
                again.
              </li>
            </ul>
          </details>
        </div>
      </div>

      <div class="panel-box">
        <h2>Where to look</h2>
        <div class="panel-part">
          <h3>Job boards</h3>
          <div class="form boards">
            {BOARD_ORDER.map((b) => (
              <div>
                <Toggle
                  label={BOARD_NAMES[b]}
                  help={
                    b === "indeed" ? "Needs you signed in to indeed.com. May ask you to pass a bot check." : undefined
                  }
                  checked={y.boards.includes(b)}
                  onChange={(on) => set({ boards: on ? [...y.boards, b] : y.boards.filter((x) => x !== b) })}
                />
                {b === "indeed" && indeed && state?.indeedSignedOut && (
                  <p class="err" role="status">
                    Indeed answered as signed out at the last check. Sign in to indeed.com in this browser to get its
                    jobs.
                  </p>
                )}
                {b === "indeed" && indeed && !state?.indeedSignedOut && state?.indeedBlocked && (
                  <p class="err" role="status">
                    Indeed showed a bot check at the last check, so it added no jobs. Tick it on indeed.com in this
                    browser, and YOLO reads Indeed at the next check.
                  </p>
                )}
              </div>
            ))}
            <div>
              <Toggle
                label="Jobright"
                help="Your recommendations there. Needs you signed in to jobright.ai."
                checked={y.jobright.length > 0}
                onChange={(on) => set({ jobright: on ? ["recommendations"] : [] })}
              />
              {y.jobright.length > 0 && state?.jobrightSignedOut && (
                <p class="err" role="status">
                  Jobright answered as signed out at the last check. Sign in to jobright.ai in this browser to get its
                  jobs.
                </p>
              )}
            </div>
          </div>
          <details>
            <summary>About Indeed and Jobright</summary>
            <ul class="help">
              <li>
                <strong>Indeed</strong> is searched as you. When it asks for a bot check, YOLO opens that search in a
                tab in front, notifies you, and holds off applying until you tick it there (up to 10 minutes).
              </li>
              <li>
                <strong>Jobright</strong> gives the jobs at jobright.ai/jobs/recommend, chosen by the roles and places
                in your Jobright preferences instead of your search queries. Your other filters still apply.
              </li>
            </ul>
          </details>
        </div>
        <div class="panel-part">
          <h3>Your own sources</h3>
          <div class="form">
            <TagInput
              label="GitHub job lists"
              help="Raw links to a listings.json (SimplifyJobs format) or a README with a job table."
              value={y.feeds}
              onChange={(v) => set({ feeds: urls(v) })}
            />
            <TagInput
              label="Company career sites"
              help="Links to the exact page that lists a company’s jobs, not its homepage."
              value={y.careerSites}
              onChange={(v) => set({ careerSites: urls(v) })}
            />
          </div>
          <details>
            <summary>Which career sites work</summary>
            <ul class="help">
              <li>Workday, Greenhouse, Lever, Ashby and SmartRecruiters job pages are read in full.</li>
              <li>
                Any other page is opened once in a hidden page, and the job links on it are read. YOLO doesn’t click
                through it or go to its next pages.
              </li>
              <li>
                For those, use a search results link with <code>{"{q}"}</code> where the query goes, e.g.{" "}
                <code>{"https://jobs.example.com/search?q={q}"}</code>.
              </li>
            </ul>
          </details>
        </div>
      </div>

      <QueueOrder y={y} set={set} />

      <div class="panel-box">
        <h2>Filling applications</h2>
        <p class="help above">
          For YOLO’s applications only. The ones you fill yourself follow <a href="#/behavior">Autofill</a>.
        </p>
        <div class="form">
          <SelectInput
            label="Upload résumés"
            help={RESUME_HELP[y.resumeUpload]}
            value={y.resumeUpload}
            options={[
              ["variants", "Best-fitting résumé"],
              ["tailor", "AI tailor"],
            ]}
            onChange={(v) => set({ resumeUpload: v as YoloConfig["resumeUpload"] })}
          />
          <Toggle
            label="Write optional cover letters"
            help="When Documents has none, AI writes the cover letters a job requires. On: optional ones too."
            checked={y.optionalCoverLetters}
            onChange={(optionalCoverLetters) => set({ optionalCoverLetters })}
          />
          <SelectInput
            label="Promises that no AI was used"
            help={PLEDGE_HELP[y.aiPledges]}
            value={y.aiPledges}
            options={PLEDGE_NAMES}
            onChange={(v) => set({ aiPledges: v as YoloConfig["aiPledges"] })}
          />
          <Toggle
            label="Double-check answers with AI"
            help="Corrects mistakes on each filled page before going on. Slower, and uses more AI."
            checked={y.reviewFills}
            onChange={(reviewFills) => set({ reviewFills })}
          />
          <Toggle
            label="Follow instructions in the job posting"
            help="Some postings ask every applicant for something, like a certain word in the cover letter, to see who read them. On: AI puts it in an answer. If it can’t, the application is marked Blocked and shows you the instruction. Uses a little more AI."
            checked={y.postingRequests}
            onChange={(postingRequests) => set({ postingRequests })}
          />
          <Toggle
            label="Use AI navigation when stuck"
            help="AI finds the next step when YOLO can’t, such as an unusual Apply button. Slower, and uses more AI."
            checked={y.aiNavigation}
            onChange={(aiNavigation) => set({ aiNavigation })}
          />
        </div>
        <p class="help">
          Double-checking and navigation use the review model under <a href="#/ai">AI</a>.
        </p>
      </div>

      <SubmissionReview y={y} set={set} />

      <div class="panel-box">
        <h2>Accounts and email</h2>
        <p class="help above">Many sites want an account or a verified email before you can apply.</p>
        <div class="form">
          <TextInput
            label="YOLO email"
            type="email"
            value={y.email}
            onInput={(email) => set({ email: email.trim() })}
            help="For site accounts and YOLO’s applications. Empty: your profile’s email."
          />
        </div>
        <div class="panel-part">
          <h3>Email verification</h3>
          <div class="form">
            <Toggle
              label="Use emailed access codes"
              help="Reads a code the site emailed and types it in. Off: those applications are left for you."
              checked={y.emailCodes}
              onChange={(emailCodes) => set({ emailCodes })}
            />
            <Toggle
              label="Open emailed verification links"
              help="Only when the application is blocked on one, and only links to the job’s own sites. Off: left for you."
              checked={y.verifyLinks}
              onChange={(verifyLinks) => set({ verifyLinks })}
            />
          </div>
          <Gmail y={y} set={set} />
        </div>
        <div class="panel-part">
          <SiteAccounts email={y.email} />
        </div>
      </div>

      <details class="panel-box">
        <summary>
          <h2>Advanced</h2>
          <span class="muted">Bot checks and jobs already applied to</span>
        </summary>
        <p class="help above">The defaults suit most people.</p>
        <div class="panel-part">
          <h3>Bot checks</h3>
          <div class="form">
            <Toggle
              label="Retry in a background tab"
              help="When a site doesn’t work in YOLO’s hidden page or shows a CAPTCHA there, tries again in an inactive tab."
              checked={y.tabFallback}
              onChange={(tabFallback) => set({ tabFallback })}
            />
            <SelectInput
              label="Human-like input on bot-checked pages"
              help={REAL_INPUT_HELP[y.realInput]}
              value={y.realInput}
              options={REAL_INPUT_NAMES}
              onChange={(v) => set({ realInput: v as YoloConfig["realInput"] })}
            />
          </div>
          <details>
            <summary>How background tabs work</summary>
            <ul class="help">
              <li>
                They open in an “AutoApply” tab group and close when done. Later jobs on those sites start in one.
              </li>
              <li>Tabs waiting for you, such as at a CAPTCHA, move to an “AutoApply Blocked” group.</li>
              <li>Both groups stay expanded, as the browser freezes the pages in a collapsed one.</li>
            </ul>
          </details>
          <details>
            <summary>How human-like input works</summary>
            <ul class="help">
              <li>
                It’s used only on pages a bot check grades (an invisible CAPTCHA or bot-detection service), and only in
                a tab, never the hidden page.
              </li>
              <li>
                AutoApply drives Chrome’s debugger there, so the check sees a person’s events, not a script’s. Long
                answers are pasted in one go, as a person would.
              </li>
              <li>
                Chrome shows “AutoApply started debugging this browser” on every window meanwhile, until 3 seconds after
                the last click or key. Pressing Cancel on that bar stops it for that job.
              </li>
            </ul>
          </details>
        </div>
        <div class="panel-part">
          <h3>Already applied</h3>
          <div class="form">
            <Toggle
              label="Re-apply to jobs I submitted myself"
              help="Off: YOLO skips jobs you applied to after an AutoApply fill. Jobs you add on the Applications page are always skipped."
              checked={y.reapplyManual}
              onChange={(reapplyManual) => set({ reapplyManual })}
            />
            <Toggle
              label="Warn me on jobs already applied to"
              help="The AutoApply panel says so when you fill a job YOLO submitted, or one you added on the Applications page."
              checked={y.warnOnYoloApplied}
              onChange={(warnOnYoloApplied) => set({ warnOnYoloApplied })}
            />
          </div>
        </div>
      </details>
    </section>
  );
}
