# AutoApply Privacy Policy

_Effective date: December 27, 2026_

AutoApply is a Chrome extension that fills in job applications from a profile you create. If you turn on YOLO Mode, it also finds jobs and submits applications for you. This policy explains what data it handles and where that data goes.

**Summary:** AutoApply has no servers, and the developer never receives your data. Your data is stored in your browser. It leaves your device only to go to the AI provider you choose, to the job sites you use or turn on, and, if you use email verification, to and from your own Gmail.

## Data AutoApply handles

- **Your profile:** name, contact details, links, work authorization, education, work experience, skills, job preferences, background questions, references, and optional self-identification answers (such as gender, race/ethnicity, veteran status and disability status).
- **Your documents:** résumés, cover letters, transcripts and other files, and the text extracted from them. Extraction runs in your browser.
- **Saved answers** that you choose to reuse.
- **Your applications:** the jobs you or YOLO Mode applied to, their status, the answers given, and the résumé and cover letter used. Also YOLO Mode's queue of jobs to apply to, and a log of its latest runs for finding problems: how each ended and, if it failed or was blocked, the text of the page it stopped on. The log stays in your browser and isn't in exports. Forgetting or deleting an application removes its details from the log.
- **Pages you apply on:** form fields and what they contain, and the job's title, company, address and description.
- **Site accounts:** the email and password of accounts YOLO Mode creates on job sites, and of any you add.
- **Gmail (optional):** the connection you set up, and the verification emails described below.
- **Settings and Gemini API keys.**

AutoApply does not collect analytics, telemetry, payment information or a history of the sites you visit.

## How data is stored

Your data is stored in your browser's extension storage. Nothing is synced to the developer.

Site passwords and the Gmail connection are encrypted with a key kept in the same browser. This doesn't protect them from someone who can use your browser profile. Other data, including API keys, isn't encrypted by AutoApply.

**Exported backups** are files you save yourself. Unless you clear their checkboxes, they include your API keys, site passwords and Gmail connection in readable form. If you entered a Gmail OAuth client ID and secret, those are always included.

## When data leaves your device

### AI provider

To answer questions, write documents, check filled pages, screen jobs and find its way through an application, AutoApply sends requests to the provider you choose. A request can include:

- the page's questions, options and text, including answers already filled in
- your profile, including self-identification answers, which are used only for matching questions
- your résumé text and saved answers
- the job's title, company, address and description

**Google Gemini:** requests go to Google's Gemini API with your own API key. Google handles them under the [Gemini API Additional Terms of Service](https://ai.google.dev/gemini-api/terms) and the [Google Privacy Policy](https://policies.google.com/privacy). Depending on your account and API tier, Google may use the data to improve its products.

**Claude:** requests go to a small bridge program on your computer, which passes them to your own Claude Code app. Claude Code sends them to Anthropic under your Claude account, without saving the session to disk. AutoApply never sees your Claude sign-in. Anthropic handles them under its [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) and [Privacy Policy](https://www.anthropic.com/legal/privacy), and your Claude privacy settings apply.

If you use both, each receives the requests for its own tasks.

### Employers and application sites

AutoApply enters your answers and attaches your documents on the application page. Sites may receive them as they are entered, before anything is submitted.

- **When you fill a page yourself,** AutoApply never clicks Next or Submit.
- **When YOLO Mode applies, or you use "YOLO apply to job tabs",** AutoApply creates site accounts when needed and submits applications for you, unless you turned on review before submission.

### Job sources

When YOLO Mode looks for jobs, it sends your search queries and locations to the job boards you have turned on (LinkedIn, Indeed, Glassdoor, ZipRecruiter), and reads Jobright, company career sites and GitHub job lists you have added. Requests to Indeed, Jobright and ZipRecruiter include your browser's cookies for those sites, so a site you are signed in to can recognize you. LinkedIn and Glassdoor searches don't include them.

### Gmail

Some sites email a code or link before you can continue. If the matching settings are on, AutoApply looks for that email only while an application is waiting for one. It uses either:

- the unread-mail feed of the Gmail account signed in to this browser, for codes, or
- the Gmail API with read-only access, if you connect it, for codes and links.

Emails are searched in your browser. They are not stored or sent to the AI provider or anyone else. A code is typed into the job site, and a link is opened only if it leads to that job's sites.

You can turn off **Use emailed access codes** and **Open emailed verification links** at any time, and remove a connected app in your [Google Account](https://myaccount.google.com/connections).

## How data is used

AutoApply uses your data only to find jobs and to fill in, submit and keep track of applications. It is not sold, used for advertising, used to decide creditworthiness or lending eligibility, or shared with anyone except as described above.

## Your control

- View, edit or delete your profile, documents, saved answers, applications, site accounts and API keys in the extension's settings.
- Export your data on the **Data** page.
- Uninstall the extension to delete everything it stored in your browser. Files you exported or downloaded stay on your computer.
- The Claude bridge and CAPTCHA helper are separate programs that uninstalling the extension doesn't remove. Each has an **Uninstall** command in the settings, so run it first.

Data already sent to an AI provider, employer or job site is handled under their policies.

## Permissions

- **Access to all sites:** applications can be on any site. AutoApply fills a page only when you ask it to, or when YOLO Mode is applying there.
- **storage, unlimitedStorage:** keep your data in your browser.
- **scripting, tabs, contextMenus:** fill the open tab from the popup, a shortcut or the right-click menu.
- **alarms, notifications, tabGroups:** run YOLO Mode on a timer, tell you when it needs you, and group its tabs.
- **offscreen, declarativeNetRequest:** open applications in a hidden page. Offscreen pages also make résumé PDFs.
- **identity:** sign in to Gmail, if you connect it.
- **debugger:** send real clicks and typing on application pages, only if you turn on **Human-like input**. Chrome requires it to be declared for everyone, and shows a bar while it is in use.
- **nativeMessaging (optional):** talk to the Claude bridge or CAPTCHA helper on your computer. Asked for only when you set one up. The helper receives only screen positions. It blocks input for a moment, without reading or recording it, and clicks the CAPTCHA once.

## Changes

If this policy changes, the updated version will be posted here with a new effective date.

## Contact

Questions or requests: open an issue at <https://github.com/ExxML/AutoApply/issues>. Issues are public, so leave out personal details.
