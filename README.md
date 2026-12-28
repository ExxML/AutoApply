<div align="center" markdown="1">

<img src="public/icons/128.png" alt="AutoApply icon" width="96" height="96">

# AutoApply

A Chrome extension that fills in job applications from your profile, using Google Gemini or Claude for the questions your profile can't answer directly.

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/bhonoldmpmcmajclbndlpkijmnklgnlf?style=flat&logo=googlechrome&logoColor=white&label=Chrome%20Web%20Store)](https://chromewebstore.google.com/detail/autoapply/bhonoldmpmcmajclbndlpkijmnklgnlf)
[![CI](https://img.shields.io/github/actions/workflow/status/ExxML/AutoApply/ci.yml?branch=main&label=CI)](https://github.com/ExxML/AutoApply/actions/workflows/ci.yml)
[![No telemetry](https://img.shields.io/badge/Telemetry-None-2E7D32?style=flat)](PRIVACY.md)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-orange.svg)](LICENSE)

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/autoapply/bhonoldmpmcmajclbndlpkijmnklgnlf)** · [User guide](docs/guide.md) · [Contributing](CONTRIBUTING.md)

<img src="docs/store/1-autofill.png" alt="A job application filled in one click, with every answer marked" width="49%">
<img src="docs/store/2-yolo-mode.png" alt="YOLO Mode applying to jobs in the background" width="49%">

</div>

## Two ways to use it

|                                         | Manual autofill                           | YOLO Mode                                                        |
| --------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------- |
| **What it does**                        | Fills the application page you have open  | Finds matching jobs and applies to them in the background        |
| **What starts it**                      | You click **Fill this page**              | A timer, once you turn it on                                     |
| **Who clicks Next and Submit**          | You, always                               | AutoApply, unless you choose to review applications first        |
| **Questions your profile can't answer** | Left for you, or marked for you to check  | Best guess, listed with the application                          |
| **Good for**                            | Jobs you care about, and learning the app | Applying to many jobs, once your profile gives the right answers |

## Features

- **Works across job sites.** It reads each form's labels and meaning, so it isn't limited to a list of supported sites.
- **Shows its work.** Every filled field gets a color that says where the answer came from and whether to check it.
- **Writes and tailors.** It drafts essay answers and cover letters, and can tailor a LaTeX résumé to each job.
- **Checks itself.** A second AI pass compares the filled page with your profile and fixes mistakes.
- **Avoids traps.** It skips hidden honeypot fields and ignores page text written to trick AI tools.
- **Finds jobs.** YOLO Mode searches LinkedIn, Indeed, Glassdoor, ZipRecruiter, Jobright, company career sites and GitHub job lists.
- **Keeps track.** The Applications page lists what was sent, what failed and what needs you.

## Quick start

1. [Install AutoApply](https://chromewebstore.google.com/detail/autoapply/bhonoldmpmcmajclbndlpkijmnklgnlf). You need Chrome 120 or later. Other Chromium browsers may work, but aren't tested.
2. Follow **Setup**, which opens by itself: connect an AI provider, add your résumé and fill in your profile.
3. Try the [practice application](https://exxml.github.io/AutoApply/docs/practice.html). It is made up and sends nothing.
4. Open a real application and click **Fill this page** in the AutoApply popup.
5. Check the answers, then click the site's Next or Submit yourself. Fill again on each new page.

AutoApply tags every field it handles:

| Tag                  | Meaning                                                            |
| -------------------- | ------------------------------------------------------------------ |
| Green **✓**          | Filled from your profile or a saved answer                         |
| Blue **AI**          | Answered by AI. Point at the tag to see why                        |
| Purple **AI draft**  | Written by AI. Read it and make it yours                           |
| Orange **Check**     | Filled, but unsure, or chosen to meet the job's requirements       |
| Yellow **Needs you** | Left for you: no answer in your profile, or only you should answer |
| Red **Failed**       | AutoApply couldn't enter the answer                                |

Keyboard shortcuts:

| Shortcut        | Action                                 |
| --------------- | -------------------------------------- |
| **Alt+Shift+S** | Open the popup                         |
| **Alt+Shift+F** | Fill this page                         |
| **Alt+Shift+G** | Fill only the field you're in          |
| **Alt+Shift+E** | Expand or collapse the panel on a page |

Change them at `chrome://extensions/shortcuts`.

## AI providers

AutoApply is free. It uses your own AI account:

| Provider          | What you need                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------- |
| **Google Gemini** | A free API key from [Google AI Studio](https://aistudio.google.com/apikey)                              |
| **Claude**        | A Claude Pro or Max plan and [Claude Code](https://code.claude.com/docs/en/setup) installed. No API key |
| **Both**          | Gemini fills forms, and Claude does the writing and checking, so your Claude plan's limits last longer  |

Answers found in your profile or saved answers don't use AI. See [AI setup](docs/guide.md#ai-setup) for the steps, and for what happens when you reach a usage limit.

## Before you turn on YOLO Mode

> **YOLO Mode submits real applications in your name**, and guesses answers your profile doesn't cover. Review before submission is off until you turn it on.

1. Fill a few applications yourself, and fix what comes out wrong in your **Profile**.
2. Add search queries and locations under **YOLO Mode → Jobs to find**.
3. Fill in the Profile fields marked with a dot. If an application requires one that is blank, YOLO sets the application aside instead of guessing.
4. For your first runs, set **YOLO Mode → Review before submission** to **All applications**.

Then turn it on in the popup. See [YOLO Mode](docs/guide.md#yolo-mode) in the guide.

## Privacy

- Your profile, documents and history stay in your browser. There is no AutoApply server, account or telemetry.
- To answer questions, AutoApply sends your profile, résumé text and the application's questions to the AI provider you chose.
- Employers' sites get what you or YOLO Mode enter there. YOLO Mode also sends your searches to the job sites you turn on.
- Exported backups include readable API keys and passwords unless you leave them out. Keep those files private.

The [privacy policy](PRIVACY.md) has the details, including why each browser permission is needed.

## Limitations

- **AI makes mistakes.** Check answers before you submit, and look over the ones YOLO Mode guessed.
- **CAPTCHA puzzles** are yours to solve.
- **Government ID and payment fields** are always left for you.
- **LinkedIn Easy Apply** isn't supported. Use the employer's own posting.
- **Some unusual controls**, such as custom calendars, may need to be filled by hand.
- **YOLO Mode** runs only while your browser is open.

## Help and documentation

- [User guide](docs/guide.md): AI setup, résumés, YOLO Mode, backups and [troubleshooting](docs/guide.md#troubleshooting). The extension also has a short **Guide** page.
- [Issues](https://github.com/ExxML/AutoApply/issues): report a bug or a site that fills badly. Leave out personal details.
- [Contributing](CONTRIBUTING.md): development setup, code map and tests.
- [Decisions](DECISIONS.md): why the code works the way it does.

## Build from source

You need Node.js 22.13 or later.

```bash
git clone https://github.com/ExxML/AutoApply.git
cd AutoApply
npm install
npm run build
```

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the `dist/` folder. Pull requests are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[GNU General Public License v3.0](LICENSE)
