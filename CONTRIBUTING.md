# Contributing to AutoApply

Bug reports and pull requests are welcome.

## Report a problem

[Open an issue](https://github.com/ExxML/AutoApply/issues) with:

- the job site, and a link to the posting if it's public
- what you expected, and what happened instead
- your browser, AI provider and model

**Issues are public.** Remove your name, contact details and answers from text and screenshots. Never attach a JSON export: it can contain API keys and passwords.

## Set up

You need Node.js 22.13 or later (CI uses 24) and Chrome 120 or later.

```bash
git clone https://github.com/ExxML/AutoApply.git
cd AutoApply
npm install
npm run build
```

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select `dist/`.

| Command             | What it does                                        |
| ------------------- | --------------------------------------------------- |
| `npm run dev`       | Start the Vite development server                   |
| `npm run build`     | Type-check, then build the extension into `dist/`   |
| `npm run lint`      | Check with ESLint and Prettier                      |
| `npm test`          | Run unit tests (Vitest, happy-dom)                  |
| `npm run test:e2e`  | Build, then run browser tests with a mocked Gemini  |
| `npm run test:live` | Build, then run smoke tests against the real Gemini |

## Code map

| Path                       | What's there                                                               |
| -------------------------- | -------------------------------------------------------------------------- |
| `src/background/`          | Service worker. The only code that calls AI providers                      |
| `├ gemini/`, `claude/`     | The two providers: requests, prompts, key rotation, the Claude Code bridge |
| `├ services/`              | AI tasks: map fields, draft essays, tailor résumés, review pages           |
| `└ yolo/`                  | Job sources, queue, scheduling, site accounts, Gmail                       |
| `src/content/`             | Runs in job pages. Never sees API keys or `chrome.storage`                 |
| `├ scan/`                  | Finds fields and their labels, and rejects honeypots (`traps.ts`)          |
| `├ match/`                 | Answers from the profile, without AI                                       |
| `├ fill/`                  | Enters values into native and custom controls, and verifies them           |
| `├ review/`                | The page snapshot for the AI check, and applying its corrections           |
| `├ ui/`                    | Field tags, the corner panel, the fill-one-field card                      |
| `└ yolo/`                  | Moves through an application: sign-in, Next, Submit                        |
| `src/options/`, `popup/`   | Settings pages and toolbar popup (Preact)                                  |
| `src/shared/`              | Schemas, setting defaults (`settings.ts`, `yolo.ts`), storage, messages    |
| `src/offscreen/`, `latex/` | The hidden page YOLO Mode works in, and the LaTeX compiler                 |
| `src/native/`              | The Claude bridge and CAPTCHA helper that run outside the browser          |
| `test/`                    | Unit tests, end-to-end tests and fixture pages                             |
| `tools/`, `scripts/`       | Live-site testing, and generators for bundled files                        |

How a page is filled:

```text
Manual trigger, or a YOLO step
  → Scan fields across frames and shadow DOM; drop honeypots
  → Answer from the profile, saved answers, consent rules and documents
  → Send the remaining questions to the AI in batches
  → Enter the values; draft essays and generate documents
  → Verify what the page shows
  → AI review: correct answers and flag what's unresolved
  → Manual: the user clicks Next or Submit
    YOLO: go to the next page, submit, or hold for review
```

[DECISIONS.md](DECISIONS.md) records why things are built this way. Read the relevant part before changing how something works.

## Pull requests

AutoApply's priorities, in order: never fall for traps set for bots, answer accurately, use few AI tokens, be fast, use few resources.

- **Fix the general case.** Changes must work across job sites, not only the one that showed the bug. There are no per-site form adapters.
- **Don't weaken honeypot protection.** Add new tricks, and real pages that resemble them, to `test/fixtures/trapCases.ts` first.
- **Ask before changing a setting's default.** Open an issue with the old and new values.
- **Use made-up data only**, such as "Ada Lovelace" and "604-555-0142", in code, tests, screenshots and commit messages.
- **Add a test** for each fix, and run `npm run lint`, `npm test` and `npm run test:e2e`.

## Testing

### End-to-end tests

Run `npx playwright install chromium` once. The tests run headless and use ports 5501 and 5502. `test/mockGemini.ts` stands in for Google, including its errors and rate limits.

### Live Gemini tests

These make real requests and are skipped without a key. Set `GEMINI_MODEL` to choose a model.

```bash
GEMINI_API_KEY=your-key npm run test:live
```

In PowerShell, run `$env:GEMINI_API_KEY = "your-key"` first, then `npm run test:live`.

### CAPTCHA helper tests

These briefly block your input and move your real mouse, so they are skipped unless `AA_TAKEOVER=1` is set. CI runs them on Windows, macOS and Linux.

```bash
AA_TAKEOVER=1 npx vitest run test/unit/takeoverHost.test.ts
```

In PowerShell, run `$env:AA_TAKEOVER = "1"` first. On macOS, the click needs the Accessibility permission.

### A fresh install

To see Setup and the default settings, run the extension in a new, empty profile. This PowerShell script builds to a temporary folder, so your own `dist/` isn't touched. **It deletes the previous test profile**, so close that window first.

```powershell
$d = "$env:TEMP\aa-fresh"
Remove-Item $d -Recurse -Force -ErrorAction Ignore
npx vite build --outDir "$d\ext"
$chromium = node -p "require('@playwright/test').chromium.executablePath()"
& $chromium "--user-data-dir=$d\profile" "--load-extension=$d\ext" --no-first-run
```

- To reopen the same profile with its data, leave out the `Remove-Item` and `npx` lines.
- Don't run the Claude bridge or CAPTCHA helper setup from this profile. It would disconnect your regular install until you run setup there again.

### Live job sites

[tools/yolo-sweep](tools/yolo-sweep/README.md) tests AutoApply on real postings. Read its README first: **some options submit real applications.**

## Regenerating bundled files

These files are committed. Regenerate them only when you change what they contain.

| Files                            | Command                                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Screenshots in `docs/store`      | `npm run build`, then `npx playwright test -c scripts/store-images`. The promo tiles are made by hand                             |
| `public/latex`, `public/texlive` | `node scripts/vendor-latex.mjs`. Also test-compiles `test/fixtures/latex`. Set `CHROMIUM` if Playwright's browser isn't available |
| Fortune company list             | `node scripts/update-fortune.mjs`. Company aliases are in `src/background/yolo/`                                                  |

## License

Contributions are licensed under the [GNU General Public License v3.0](LICENSE).
