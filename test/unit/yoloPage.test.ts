import { beforeAll, describe, expect, it, vi } from "vitest";
import { setBody, stubLayout } from "./dom";
import { botWall, captchaShown, embeddedForm, pageFacts } from "../../src/content/yolo/classify";
import { cardText, RE_ALREADY_APPLIED } from "../../src/content/yolo/driver";
import { isVisible, isVisibleAnyOpacity } from "../../src/content/scan/visibility";
import { indeedCardsInPage, parseIndeed } from "../../src/background/yolo/sources";
import {
  confirmation,
  confirmFirst,
  errorPage,
  kindOf,
  lockedOut,
  neverSent,
  securityQuestion,
  refused,
  taken,
  verifyFailed,
} from "../../src/background/yolo/classify";

const classify = (fields: number, hidden = false, requiredFields = 0) =>
  kindOf(pageFacts({ fields, requiredFields }), hidden);
import {
  alertText,
  declineAlertOffer,
  declineProfileSave,
  findApply,
  findNext,
  findSubmit,
  validationErrors,
} from "../../src/content/yolo/nav";
import {
  accountGate,
  findRegister,
  acceptNotices,
  acceptOpenNotice,
  awaitReset,
  dismissAlerts,
  handleAuth,
  handleVerify,
  refusedAccount,
  setLogin,
  signinInstead,
  signupInstead,
  siteKey,
} from "../../src/content/yolo/auth";
import { realFor, setGraded, setRealMode } from "../../src/content/yolo/real";

beforeAll(stubLayout);

describe("French postings", () => {
  const page = (...labels: string[]) =>
    setBody(`<main>${labels.map((l) => `<button type="button">${l}</button>`).join("")}</main>`);
  it("finds the way on, the final Submit and the way in by their French names (Dynacorp)", () => {
    page("Postuler via Indeed", "Précédent", "Enregistrer le brouillon", "Suivant");
    expect(findNext()?.textContent).toBe("Suivant");
    page("Retour", "Soumettre ma candidature");
    expect(findNext()).toBeFalsy();
    expect(findSubmit()?.textContent).toBe("Soumettre ma candidature");
    page("Postuler via LinkedIn", "Postuler maintenant");
    expect(findApply()?.textContent).toBe("Postuler maintenant");
    page("Annuler", "Partager");
    expect(findNext() ?? findSubmit() ?? findApply()).toBeFalsy();
  });

  it("takes the posting's own Apply over one in the site's menus (Torgue's footer)", () => {
    const menu = `<footer><nav><a href="/search/?locale=fr_CA">Postuler</a></nav></footer>`;
    setBody(`<main><button type="button">Postuler maintenant</button></main>${menu}`);
    expect(findApply()?.textContent).toBe("Postuler maintenant");
    // Nor is it the page's Submit, which would make the posting, its cookie boxes and all, a form.
    expect(findSubmit()).toBeNull();
    expect(classify(3)).toBe("job");
    // The only one there is, or a button in the page's sticky footer, is still taken.
    setBody(menu);
    expect(findApply()?.textContent).toBe("Postuler");
    setBody(`<main><a href="/apply">Apply</a></main><footer><button type="button">Apply now</button></footer>`);
    expect(findApply()?.textContent).toBe("Apply now");
  });

  it("reads sent, sent before and closed", () => {
    setBody(`<h1>Merci d’avoir postulé!</h1>`);
    expect(classify(0)).toBe("success");
    setBody(`<p>Une fois que votre candidature a été soumise, vous recevrez un courriel.</p>`);
    expect(classify(0)).not.toBe("success");
    setBody(`<h1>Développeur</h1><p>Ce poste n’est plus disponible.</p>`);
    expect(classify(0)).toBe("closed");
    expect(RE_ALREADY_APPLIED.test("Vous avez déjà postulé")).toBe(true);
    expect(RE_ALREADY_APPLIED.test("Si vous avez déjà postulé, connectez-vous")).toBe(false);
  });
});

describe("YOLO page kinds", () => {
  it("tells an application sent before from one this run sent", () => {
    expect(RE_ALREADY_APPLIED.test("Share\n You have already applied\nApplied today")).toBe(true);
    expect(RE_ALREADY_APPLIED.test("You already applied for this position")).toBe(true);
    expect(RE_ALREADY_APPLIED.test("Thank you\n\n You have already applied for 2027 Software Developer (R-01)")).toBe(
      true,
    );
    expect(RE_ALREADY_APPLIED.test("You have already applied to 3 jobs")).toBe(false);
    expect(RE_ALREADY_APPLIED.test("If you have already applied, sign in to see its status")).toBe(false);
    const steps = (s: string) => s.split(">").map((k) => `${k}|/path|Heading|3`);
    for (const s of ["unknown>unknown", "success", "job", "job>signin>success"]) expect(neverSent(steps(s))).toBe(true);
    for (const s of ["job>form>success", "signup>success", "job>success", "job>unknown", "captcha>success"])
      expect(neverSent(steps(s))).toBe(false);
  });

  it("tells sign-in from sign-up by password fields and headings", () => {
    setBody(`<h2>Sign In</h2><input data-automation-id="email" type="email"><input data-automation-id="password" type="password">
      <button data-automation-id="signInSubmitButton">Sign In</button><button data-automation-id="createAccountLink">Create Account</button>`);
    expect(classify(1)).toBe("signin");
    setBody(`<h2>Create Account</h2><input type="email"><input type="password"><input type="password">`);
    expect(classify(1)).toBe("signup");
    setBody(`<h2>Create Account</h2><input type="email"><input type="password">`);
    expect(classify(1)).toBe("signup");
    // Ewing's Avature: a login, its own name in a legend, beside the way to register.
    setBody(`<h2>Application Process</h2><h3>Already registered?</h3><fieldset><legend>Login</legend><input name="username">
      <input type="password"><button>Log in</button></fieldset><h3>First time applicant</h3><a href="/r">Create profile</a>`);
    expect(classify(1)).toBe("signin");
    setBody(`<h2>Reset your password</h2><input type="password"><input type="password">`);
    expect(classify(0)).toBe("reset");
    // One headed by the employer's name, before and after it looks the address up (Biffco).
    for (const said of ["", "<p role=alert>We don't recognize this email. <a href=#>Create a new account</a></p>"]) {
      setBody(
        `<h1>Acme Career Center Login</h1><input type="email">${said}<button>Continue</button><p>First time here?</p><button>Sign Up</button>`,
      );
      expect(classify(1)).toBe("signin");
    }
    // Eightfold asks for the address first.
    setBody(
      `<h2>Sign in</h2><input type="email"><button>Continue</button><p>First time here?</p><button>Create an account</button>`,
    );
    expect(classify(1)).toBe("signin");
    setBody(`<h1>Sign Up</h1><input type="email"><button>Continue</button><button>Sign In</button>`);
    expect(classify(1)).toBe("signup");
    // IBM's asks for its ID first, under another heading.
    setBody(`<p>Log in to IBM </p><p>Don’t have an account? <a href="#">Create an IBMid</a></p><input name="username">
      <button>Continue</button><input type="checkbox"><h2>Powered by IBM Security Verify</h2>`);
    expect(classify(2)).toBe("signin");
    // Workday's sign-up still rendering: no fields yet under its "Create Account/Sign In" step.
    setBody(`<h2 data-automation-id="progressBarActiveStep">Create Account/Sign In</h2><p>Create Account</p>`);
    expect(classify(0)).toBe("unknown");
    expect(classify(1)).not.toBe("signin");
  });

  it("knows a page that is only an error (Vehement's SuccessFactors in the hidden frame)", () => {
    const facts = () => pageFacts({ fields: 0, requiredFields: 0 });
    setBody(`<h1>SuccessFactors</h1><p>An error occurred while processing your request. Please go back.</p>`);
    expect(errorPage(facts())).toBe(true);
    setBody(`<p>An error occurred. Please refresh the page and then try again.</p>`);
    expect(errorPage(facts())).toBe(false);
    setBody(`<p>An error occurred while saving.</p><button>Continue</button>`);
    expect(errorPage(facts())).toBe(false);
  });

  it("knows confirmation, closed and bot-wall pages", () => {
    // Ashby's, worded by the employer (Kwik-E).
    setBody(`<h2>Application Success</h2><p>Thank you for your submission to NPX. We can't wait to review it!</p>`);
    expect(classify(0)).toBe("success");
    setBody(`<h1>Thank you for applying!</h1><p>We'll be in touch.</p>`);
    expect(classify(0)).toBe("success");
    // Oracle's, for one sent before (Proseware): its Continue went on to the site's job search.
    setBody(`<h1>Thank you for confirming your job application.</h1><p>You have confirmed your job application.</p>
      <button>Continue</button>`);
    expect(classify(0)).toBe("success");
    // A form that merely mentions it is not done.
    setBody(`<p>Once your application has been submitted, we'll review it.</p><input><input><input>`);
    expect(classify(3)).toBe("form");
    // Nor a step saying when it will be, with few fields (Humongous's Workday, step 4 of 5).
    const step = "Follow the steps until you reach the final page confirming that your application or profile has been";
    setBody(`<h2>Voluntary Disclosures</h2><h3>${step} successfully submitted.</h3>
      <input type="checkbox"><button>Save and Continue</button>`);
    expect(classify(1)).not.toBe("success");
    setBody(`<h2>Once you have successfully applied, we'll email you.</h2>`);
    expect(classify(0)).not.toBe("success");
    // Nor a page speaking of jobs in general (SuccessFactors' profile, and its form with the sections folded), sent or
    // not, nor a form that came back with errors, whatever thanks it shows.
    const intro = `<h2>Co-op Student</h2><p>Your profile will be available to our team, and to managers of any jobs for
      which you have applied. If you do not see a match, you can still save it for later.</p><button>Save</button>`;
    const thanked = "<p>Thank you for applying to Acme.</p>";
    for (const sent of [false, true]) {
      setBody(intro);
      expect(kindOf(pageFacts({ fields: 2, requiredFields: 0 }), false, sent)).not.toBe("success");
      setBody(
        `${thanked}<div role="alert">Please correct the errors below. Field is required.</div><button>Save</button>`,
      );
      expect(kindOf(pageFacts({ fields: 2, requiredFields: 0 }), false, sent)).not.toBe("success");
    }
    for (const line of [
      "You have applied to Data Intern.",
      "Congratulations! You've successfully applied.",
      "Data Intern: you have applied",
    ]) {
      setBody(`<p>${line}</p>`);
      expect(classify(0)).toBe("success");
    }
    // Nor a review step repeating the application's own words, its Submit not pressed yet (Umbrella's Workday).
    const review = `<h2>Review</h2><p>Thank you for applying. Your application has been received by our tools.</p>`;
    setBody(`${review}<button>Back</button><button>Submit</button>`);
    expect(kindOf(pageFacts({ fields: 0, requiredFields: 0 }), false, false)).toBe("form");
    expect(kindOf(pageFacts({ fields: 0, requiredFields: 0 }), false, true)).toBe("success");
    setBody(`${review}<a href="/jobs">Apply</a>`);
    expect(kindOf(pageFacts({ fields: 0, requiredFields: 0 }), false, false)).toBe("success");
    // A confirmation still is, however it goes on.
    setBody(
      `<h1>Application submitted</h1><p>Once again, thank you for applying! If you have questions, write us.</p>`,
    );
    expect(classify(0)).toBe("success");
    setBody(`<p>Your application has been received. When you are invited to interview, we'll email you.</p>`);
    expect(classify(0)).toBe("success");
    setBody(`<h1>This job is no longer accepting applications</h1>`);
    expect(classify(0)).toBe("closed");
    // Workday's, for a posting taken down.
    setBody(`<p>Introduce Yourself</p><p>The page you are looking for doesn't exist.</p>`);
    expect(classify(0)).toBe("closed");
    // Amazon's A to Z.
    setBody(`<h1>Sorry, the job you're looking for is not available</h1><p>Find other opportunities.</p>`);
    expect(classify(0)).toBe("closed");
    setBody(`<h2>Thanks for your interest in Rekall. We are not accepting new applications for this role.</h2>`);
    expect(classify(0)).toBe("closed");
    // UKG's (Red Kettle Co), and a posting closed only to some.
    setBody(`<p>This opportunity is currently not available.</p>`);
    expect(classify(0)).toBe("closed");
    setBody(`<h1>Engineer</h1><p>This role is not available to residents of Quebec.</p>`);
    expect(classify(0)).not.toBe("closed");
    // A challenge page: the user's to pass in a tab, the tab retry's from the hidden frame. A block page: neither.
    setBody(`<h1>Just a moment...</h1>`);
    expect(classify(0)).toBe("captcha");
    expect(classify(0, true)).toBe("blocked");
    setBody(`<h1>Sorry, you have been blocked</h1><p>Attention Required!</p>`);
    expect(classify(0)).toBe("blocked");
    // Ashby's bot score turned it down and left no form: load the page again.
    setBody(
      `<h2>We couldn't submit your application</h2><p>Your application submission was flagged as possible spam.</p>`,
    );
    expect(classify(0)).toBe("flagged");
    // The hidden frame's score won't improve on a reload: the tab retry gets it.
    expect(classify(0, true)).toBe("blocked");
    setBody(`<p>We detected suspicious activity. Please try again.</p>`);
    expect(classify(0)).toBe("flagged");
    // Oscorp's fraud banner on every careers page.
    setBody(`<p>Fraud Alert: Learn how to protect yourself and report suspicious activity here.</p>`);
    expect(classify(0)).toBe("unknown");
  });

  it("quotes a confirmation page's message, else its headings", () => {
    setBody(`<h1>Application received</h1>`);
    const f = pageFacts({ fields: 0, requiredFields: 0 });
    const text = "Careers\nJobs\nThank you for applying!\n  We'll be   in touch.\n\nOpen roles\nFooter";
    expect(confirmation({ ...f, text })).toBe("Thank you for applying! We'll be in touch. Open roles");
    expect(confirmation({ ...f, text: "Careers\nAll done" })).toBe(f.headings);
  });

  it("asks for an emailed code, or a link", () => {
    setBody(`<h2>Verify your email</h2><p>We've sent a code to you.</p><input name="otp_code">`);
    expect(classify(1)).toBe("verify");
    setBody(`<h2>Check your inbox</h2><p>Click the link we emailed you.</p>`);
    expect(classify(0)).toBe("verify");
    setBody(`<h2>Forgot your password?</h2><input type="email"><button>Submit</button>`);
    expect(classify(1)).toBe("verify");
    // Red Harbour Co's Avature opens its reset form in place, under the login's heading, beside a résumé upload.
    setBody(`<h2>Log into your EA Careers account</h2><div>Reset Password</div><p>Enter the email address associated with
      your account, then click Continue. We'll email you a link to reset your password</p><input type="email"><button>Continue</button>
      <h2>First time applicant</h2><input type="file"><button>Upload</button>`);
    expect(classify(2)).toBe("verify");
    // Its sign-up turning away an address it knows: refused, so the password is reset instead.
    setBody(`<h2>Register</h2><div role="alert">There's an existing record with that email.</div>
      <input type="email"><input type="password"><input type="password">`);
    expect(refused(pageFacts({ fields: 3, requiredFields: 3 }))).toBe(true);
    // Amazon's A to Z says it in plain text: only on a sign-in back after one.
    setBody(`<h4>Error</h4><p>The login information you provided appears to be incorrect. Please try again.</p>
      <h1>Enter your password</h1><input type="password"><button>Continue</button>`);
    const again = pageFacts({ fields: 1, requiredFields: 1 });
    expect(refused(again, "signin|/|Enter your password|1")).toBe(true);
    expect(refused(again, "form|/authenticate||1")).toBe(false);
    setBody(`<p>Credentials are case sensitive. Forgot your password?</p><input type="password">`);
    expect(refused(pageFacts({ fields: 1, requiredFields: 1 }), "signin|/||1")).toBe(false);
    // Workday's sign-in refusing an unverified account.
    setBody(`<h2>Sign In</h2><div role="alert">Verify your account before you sign in or request a verification email.</div>
      <input type="email" value="a@b.c"><input type="password"><button>Sign In</button>`);
    expect(classify(1)).toBe("verify");
    // A form that only mentions an email is filled, not waited on.
    setBody(`<p>We'll send a confirmation email once you submit.</p><input><input><input>`);
    expect(classify(3)).toBe("form");
    setBody(`<label>Password <input type="password"></label><p>Incorrect IBMid or password. Please try again!</p>`);
    expect(refused(pageFacts({ fields: 1, requiredFields: 0 }), "signin|/auth||0")).toBe(true);
  });

  it("holds a submission for its emailed link only when the page says it's required", () => {
    const facts = (html: string) => (setBody(html), pageFacts({ fields: 0, requiredFields: 0 }));
    const held = facts(`<h1>Almost done!</h1><p>Please verify your email address to complete your application.</p>`);
    expect(confirmFirst(held)).toBe(true);
    expect(kindOf(held, false)).toBe("verify");
    const thanks = facts(
      `<h1>Thanks for applying!</h1><p>To finish your application, click the link we emailed you.</p>`,
    );
    expect(kindOf(thanks, false)).toBe("verify");
    // A notice about an email is not a hold.
    const notice = facts(`<h1>Thank you for applying!</h1><p>Check your email for a confirmation.</p>`);
    expect(confirmFirst(notice)).toBe(false);
    expect(kindOf(notice, false)).toBe("success");
    expect(confirmFirst(facts(`<p>Verify your email to get job alerts.</p>`))).toBe(false);
    expect(verifyFailed(facts(`<h1>Your email has been verified</h1>`))).toBe(false);
    expect(verifyFailed(facts(`<h1>This link has expired</h1>`))).toBe(true);
    expect(verifyFailed(facts(`<p>Your email could not be verified.</p>`))).toBe(true);
  });

  it("reads a link's result card past a title too long to be its own card", () => {
    // Indeed's card, live: the title link sits in an h2 inside the card's text.
    const card = (title: string) => (
      setBody(
        `<div class="card"><div><h2><a href="/rc/clk?jk=1">${title}</a></h2><div>Buy n Large</div><div>Quebec City, QC</div></div><div>$25.00 an hour · Internship</div></div>`,
      ),
      cardText(document.querySelector("a")!)
    );
    expect(card("Stagiaire en développement logiciel - Software developer Intern/Co-op")).toContain("Buy n Large");
    expect(card("Software Developer Intern, Some Long Team Name Here (Winter 2027)")).toContain("Quebec City");
    expect(card("Software Intern")).toContain("Buy n Large");
  });

  it("reads a fade-in job card the hidden host never painted, but not a hidden one", () => {
    // jobs.sap.com, live: framer-motion holds result cards at opacity 0 until scrolled into view. The layout stub
    // gives opacity 0 no box, so 0.01 stands in for it.
    setBody(`<div style="opacity:0.01"><a id="a" href="/en/jobs/1/intern">Intern</a></div>
      <div aria-hidden="true"><a id="b" href="/en/jobs/2/intern">Intern</a></div>`);
    const [a, b] = ["a", "b"].map((id) => document.getElementById(id)!);
    expect([isVisible(a), isVisibleAnyOpacity(a), isVisibleAnyOpacity(b)]).toEqual([false, true, false]);
  });

  it("tells a bot check standing in for a scraped page from the page itself", () => {
    const page = (title: string, body: string) => ((document.title = title), setBody(body), botWall());
    // Live shapes: Indeed's hidden-frame block, and Cloudflare's interstitial in a tab.
    expect(
      page("Blocked - Indeed.com", "<h1>Request Blocked</h1><p>Your Ray ID for this request is a551aa1e</p>"),
    ).toBe(true);
    expect(page("Just a moment...", "<h1>Additional Verification Required</h1>")).toBe(true);
    expect(page("Security Check - Indeed.com", "<p>Checking</p>")).toBe(true);
    expect(page("x", "<p>Your Ray ID for this request is 8f2c</p>")).toBe(true);
    expect(page("100 Software Intern Jobs in Canada | Indeed", "<a href='/rc/clk?jk=1'>Software Intern</a>")).toBe(
      false,
    );
    expect(page("Unblocked Games Developer Intern - Acme Careers", "<h1>Unblocked Games</h1>")).toBe(false);
  });

  it("reads Indeed's job-card data in a rendered search page, not the script that only names it", () => {
    const data = `window.mosaic.providerData["mosaic-provider-jobcards"]={"metaData":{"mosaicProviderJobCardsModel":{"results":[{"jobkey":"d9f514d9d78b1a2a","displayTitle":"Software Intern","company":"Co","formattedLocation":"Waterloo, ON","pubDate":1793772000000}]}}};`;
    const read = (title: string, body: string) => ((document.title = title), setBody(body), indeedCardsInPage());
    // Live layout, signed in: an earlier, small script names the provider; <script id="mosaic-data"> assigns it.
    const text = read(
      "100 Software Intern Jobs Hiring Now in Canada | Indeed",
      `<script>window.mosaic.setup(["mosaic-provider-jobcards"]);</script><script id="mosaic-data">${data}</script>`,
    );
    expect(text).toContain("d9f514d9d78b1a2a");
    expect(parseIndeed(text!, "ca.indeed.com")).toMatchObject([
      { url: "https://ca.indeed.com/viewjob?jk=d9f514d9d78b1a2a", title: "Software Intern", postedAt: 1793772000000 },
    ]);
    // A bot check is waited out; a loaded page without cards is no results.
    expect(read("Just a moment...", "<p>Checking</p>")).toBeNull();
    expect(read("Indeed", "<p>No jobs</p>")).toBe("");
  });

  it("sees a picture CAPTCHA until its letters are typed (UKG Ready)", () => {
    setBody(`<div class="c-captcha"><img class="c-captcha__image" alt="Captcha" src="/ta/captcha/image?rnd=1">
      <label for="c">Enter Captcha</label><input id="c" type="text"></div>`);
    expect(captchaShown()).toBe(true);
    const box = document.querySelector("input")!;
    box.value = "k7Qp2";
    box.focus();
    expect(captchaShown()).toBe(true);
    box.blur();
    expect(captchaShown()).toBe(false);
    setBody(`<img alt="protected by reCAPTCHA"><label for="n">Name</label><input id="n" type="text">`);
    expect(captchaShown()).toBe(false);
  });

  it("finds a visible CAPTCHA challenge, never the invisible score badge", () => {
    setBody(`<iframe src="https://www.recaptcha.net/recaptcha/enterprise/anchor?ar=1&k=x&size=invisible"></iframe>`);
    expect(captchaShown()).toBe(false);
    setBody(
      `<div style="visibility:hidden"><iframe src="https://www.google.com/recaptcha/api2/bframe?k=x"></iframe></div>`,
    );
    expect(captchaShown()).toBe(false);
    setBody(`<iframe src="https://www.google.com/recaptcha/api2/bframe?k=x"></iframe>`);
    // happy-dom boxes are 100 × 20 (dom.ts): too small for a challenge.
    const f = document.querySelector("iframe")!;
    f.getBoundingClientRect = () => ({
      width: 400,
      height: 580,
      top: 0,
      left: 0,
      right: 400,
      bottom: 580,
      x: 0,
      y: 0,
      toJSON() {},
    });
    expect(captchaShown()).toBe(true);
    expect(classify(1)).toBe("captcha");
    // Once solved, the widget stays but its response token is set.
    document.body.insertAdjacentHTML("beforeend", `<textarea name="g-recaptcha-response">tok</textarea>`);
    expect(captchaShown()).toBe(false);
  });

  it("hands a step graded by an invisible score check from the hidden frame to a tab", () => {
    const form = `<h2>Apply</h2><input><input><input><button type="submit">Submit application</button>`;
    setBody(`${form}<script src="https://www.google.com/recaptcha/enterprise.js?render=k"></script>`);
    expect(classify(3, true)).toBe("blocked");
    expect(classify(3, false)).toBe("form"); // a tab submits as it is
    setBody(
      `${form}<iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox-invisible"></iframe>`,
    );
    expect(classify(3, true)).toBe("blocked");
    setBody(form);
    expect(classify(3, true)).toBe("form");
    // Already sent: never retried, which would apply twice.
    setBody(`<h1>Thank you for applying!</h1><script src="https://www.recaptcha.net/recaptcha/api.js"></script>`);
    expect(classify(0, true)).toBe("success");
  });

  it("hands a page whose bot-detection service set its cookie from the hidden frame to a tab", () => {
    setBody(`<h2>Apply</h2><input><input><input><button type="submit">Submit application</button>`);
    document.cookie = "_abck=x";
    expect(classify(3, true)).toBe("blocked");
    document.cookie = "_abck=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
    document.cookie = "_pxhd=x";
    expect(classify(3, true)).toBe("blocked");
    document.cookie = "_pxhd=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
    expect(classify(3, true)).toBe("form");
  });

  it("uses real input only as set, and only on a graded page", () => {
    setRealMode("clicks");
    setGraded(true);
    expect([realFor("clicks"), realFor("typing")]).toEqual([true, false]);
    setRealMode("both");
    expect([realFor("clicks"), realFor("typing")]).toEqual([true, true]);
    setGraded(false);
    expect([realFor("clicks"), realFor("typing")]).toEqual([false, false]);
    setRealMode("off");
    setGraded(true);
    expect([realFor("clicks"), realFor("typing")]).toEqual([false, false]);
  });

  it("recognizes DataDome's full-page CAPTCHA frame", () => {
    setBody(`<iframe src="about:blank#https://geo.captcha-delivery.com/captcha/?cid=x"></iframe>`);
    const f = document.querySelector("iframe")!;
    f.getBoundingClientRect = () => ({
      width: 1280,
      height: 720,
      top: 0,
      left: 0,
      right: 1280,
      bottom: 720,
      x: 0,
      y: 0,
      toJSON() {},
    });
    expect(captchaShown()).toBe(true);
    // Its pass cookie, set by script, is dropped in the cross-site hidden frame: a tab may not even be shown it.
    expect(classify(0, true)).toBe("blocked");
    expect(classify(0, false)).toBe("captcha");
  });

  it("sees hCaptcha's challenge in its page-sized frame only while shown (Lever)", () => {
    const enclave = (style: string) =>
      `<iframe style="${style}" src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha-enclave.html#frame=en"></iframe>`;
    const big = () => {
      const f = document.querySelector("iframe")!;
      f.getBoundingClientRect = () => ({
        width: 1366,
        height: 900,
        top: 0,
        left: 0,
        right: 1366,
        bottom: 900,
        x: 0,
        y: 0,
        toJSON() {},
      });
    };
    setBody(enclave("visibility:hidden"));
    big();
    expect(captchaShown()).toBe(false);
    setBody(enclave(""));
    big();
    expect(captchaShown()).toBe(true);
  });

  it("does not mistake SmartRecruiters' support chat for an embedded application", () => {
    setBody(
      `<iframe src="https://eu.winstonchat.smartrecruiters.com/v2?parentUrl=https%3A%2F%2Fjobs.smartrecruiters.com%2FWesternDigital%2Fposting"></iframe>`,
    );
    const f = document.querySelector("iframe")!;
    f.getBoundingClientRect = () => ({
      width: 370,
      height: 404,
      top: 0,
      left: 0,
      right: 370,
      bottom: 404,
      x: 0,
      y: 0,
      toJSON() {},
    });
    expect(embeddedForm()).toBeNull();
    expect(pageFacts({ fields: 0, requiredFields: 0 }).embedded).toBe(false);
    setBody(
      `<iframe src="https://jobs.smartrecruiters.com/oneclick-ui/company/WesternDigital/publication/id"></iframe>`,
    );
    const application = document.querySelector("iframe")!;
    application.getBoundingClientRect = f.getBoundingClientRect;
    expect(embeddedForm()).toBe("https://jobs.smartrecruiters.com/oneclick-ui/company/WesternDigital/publication/id");
    // Comeet: its application's frame, not the share buttons' one beside it.
    setBody(
      `<iframe src="https://www.comeet.co/jobs/D7.009/A7.578/social?token=x"></iframe>
       <iframe src="https://www.comeet.co/jobs/D7.009/A7.578/apply?token=x"></iframe>`,
    );
    for (const c of document.querySelectorAll("iframe")) c.getBoundingClientRect = f.getBoundingClientRect;
    expect(embeddedForm()).toBe("https://www.comeet.co/jobs/D7.009/A7.578/apply?token=x");
    // Its page never sizes it in a background tab.
    const small = { ...f.getBoundingClientRect(), height: 100 };
    for (const c of document.querySelectorAll("iframe")) c.getBoundingClientRect = () => small;
    expect(embeddedForm()).toBeNull();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    expect(embeddedForm()).toBe("https://www.comeet.co/jobs/D7.009/A7.578/apply?token=x");
    hidden.mockRestore();
  });

  it("does not take an application's boxes for an emailed code's (Kiroshi's Eightfold)", () => {
    // It marks its boxes one-time-code to keep the browser from filling them.
    setBody(`<h1>Application Form</h1>
      <label>Verify your Email <input id="Contact_Information_VerifyEmail" autocomplete="email"></label>
      <input id="input-4" aria-label="Country code" placeholder="Select country code">
      <input id="Contact_Information_phone" autocomplete="one-time-code">
      <input id="q_city" autocomplete="one-time-code"><button>Submit application</button>`);
    expect(classify(12, false, 8)).toBe("form");
    setBody(`<p>We sent you a code.</p><input autocomplete="one-time-code"><button>Continue</button>`);
    expect(classify(1)).toBe("verify");
    setBody(`<p>Enter the code we sent you.</p><input id="x" name="confirmEmailCode"><button>Continue</button>`);
    expect(classify(5)).toBe("verify");
  });

  it("sends a Cloudflare check in the hidden frame to a tab, where it often passes by itself", () => {
    setBody(`<iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x"></iframe>`);
    const f = document.querySelector("iframe")!;
    f.getBoundingClientRect = () => ({
      width: 300,
      height: 65,
      top: 0,
      left: 0,
      right: 300,
      bottom: 65,
      x: 0,
      y: 0,
      toJSON() {},
    });
    expect(classify(0, true)).toBe("blocked");
    expect(classify(0, false)).toBe("captcha");
  });

  it("tells a posting from a form", () => {
    setBody(`<h1>Software Engineer Intern</h1><p>About the role</p><a href="/apply">Apply now</a>`);
    expect(classify(0)).toBe("job");
    // A real link remains an application entrance even when surrounding job-page chrome has several controls.
    expect(classify(4)).toBe("job");
    // Indeed's posting has a What / Where search box.
    setBody(`<form><input aria-label="What"><input aria-label="Where"></form><button>Apply on company site</button>`);
    expect(classify(2)).toBe("job");
    // A job page can have several scan-visible filters/newsletter controls. Its specific CTA must still open the
    // application; a generic "Apply" at the end of a form does not get this exception.
    setBody(
      `<input aria-label="Keywords"><input aria-label="Location"><input aria-label="Email"><select aria-label="Team"><option>All</option></select><button>Apply to this job</button>`,
    );
    expect(classify(4)).toBe("job");
    // A form action with the same wording must stay a form: its required fields need the normal fill, validation,
    // and (in test builds) dry-run path rather than a navigation click.
    setBody(
      `<form><input required><input required><input required><button type="submit">Apply to this job</button></form>`,
    );
    expect(classify(3, false, 3)).toBe("form");
    setBody(
      `<input aria-required="true"><input aria-required="true"><input aria-required="true"><button type="button">Apply to this job</button>`,
    );
    expect(classify(3, false, 3)).toBe("form");
    // A page-wide form (ASP.NET) makes the posting's own Apply a native submit.
    setBody(
      `<form><input aria-label="Search jobs"><p>About the role</p><button type="submit">Apply to this job</button></form>`,
    );
    expect(classify(1)).toBe("job");
    setBody(`<form><button type="submit">Apply</button></form>`);
    expect(classify(0)).toBe("form");
    setBody(`<h2>Review</h2><button>Submit application</button>`);
    expect(classify(0)).toBe("form");
    setBody(`<h1>Careers</h1>`);
    expect(classify(0)).toBe("unknown");
  });
});

describe("locked accounts", () => {
  it("knows a site locking the account from one guessing at a refused password", () => {
    setBody("<h1>This Account Is Locked</h1><p>Please check your email for further instructions.</p>");
    expect(lockedOut("verify", pageFacts({ fields: 0, requiredFields: 0 }))).toBe(true);
    const signin = (said: string) => {
      setBody(`<h1>Sign In</h1><div role="alert">${said}</div><input type="email"><input type="password">`);
      return lockedOut("signin", pageFacts({ fields: 2, requiredFields: 2 }));
    };
    expect(signin("Your account has been temporarily locked.")).toBe(true);
    expect(signin("Too many failed login attempts. Try again later.")).toBe(true);
    // Workday, for any refused password; UKG, for its network.
    expect(signin("Wrong email address or password, or your account might be locked.")).toBe(false);
    expect(signin("Too many attempts were detected from this network.")).toBe(false);
    // Said in plain text, where a sign-in led; not in a posting, nor in a sign-in's own small print.
    const plain = "<h1>Sorry</h1><p>Your account has been locked. Try again in 30 minutes.</p>";
    setBody(plain);
    const facts = pageFacts({ fields: 0, requiredFields: 0 });
    expect(lockedOut("unknown", facts, "signin|/login|2")).toBe(true);
    expect(lockedOut("unknown", facts, "job|/")).toBe(false);
    expect(lockedOut("job", facts, "signin|/login|2")).toBe(false);
    setBody(
      `<h1>Sign In</h1><p>After too many failed login attempts it locks.</p><input type="email"><input type="password">`,
    );
    expect(lockedOut("signin", pageFacts({ fields: 2, requiredFields: 2 }), "signin|/login|2")).toBe(false);
    // A form's own words are no lock.
    setBody(`<h1>Apply</h1><div role="alert">Your account is locked to this email</div><input><input><input><input>`);
    expect(lockedOut("form", pageFacts({ fields: 4, requiredFields: 4 }))).toBe(false);
  });
});

describe("security questions", () => {
  it("leaves an account's security question to the user (Dayforce's reset), not a code box or a form's question", () => {
    const facts = (html: string, fields: number) => (setBody(html), pageFacts({ fields, requiredFields: 0 }));
    const asked = `<h1>Reset Password</h1><label>In what city or town did your mother and father meet? <input></label><button>Next</button>`;
    // As Chrome reads it, the heading on a line of its own.
    const page = { ...facts(asked, 1), text: "Reset Password\nIn what city or town did your mother and father meet?" };
    expect(securityQuestion("verify", page)).toBe("In what city or town did your mother and father meet?");
    expect(securityQuestion("form", facts(asked, 1))).toBe("");
    const code = `<h1>Reset Password</h1><p>A verification code/link was sent to the email.</p><label>Verification code <input></label>`;
    expect(securityQuestion("verify", facts(code, 1))).toBe("");
  });
});

describe("YOLO buttons", () => {
  it("sends a sign-up page with no password box, only at a sign-up address (Nakatomi's UKG)", () => {
    const page = `<button>Sign in</button><input type="text"><button type="submit">Create account</button>`;
    setBody(page);
    vi.stubGlobal("location", { pathname: "/PAS5000PASON/AuthCode/Register" });
    expect(findRegister()?.textContent).toBe("Create account");
    setBody(`${page}<button>Submit application</button>`);
    expect(findRegister()).toBeNull();
    setBody(page);
    vi.stubGlobal("location", { pathname: "/jobs/1/apply" });
    expect(findRegister()).toBeNull();
    vi.unstubAllGlobals();
  });

  it("finishes a required privacy notice already opened by filling", async () => {
    setBody(`<form aria-hidden="true">
      <button type="button" aria-haspopup="dialog">Read and accept the data privacy statement.</button>
      <button type="submit">Create Account</button>
    </form>
    <div role="dialog" aria-labelledby="notice-title">
      <h2 id="notice-title">Data Privacy Consent Statement</h2>
      <button type="button" id="accept">Accept</button>
      <button type="button">Decline</button>
    </div>
    <button type="button" id="unrelated">Accept</button>`);
    const accept = vi.fn(() => {
      document.querySelector('[role="dialog"]')!.remove();
      document.querySelector("form")!.removeAttribute("aria-hidden");
    });
    const unrelated = vi.fn();
    document.getElementById("accept")!.addEventListener("click", accept);
    document.getElementById("unrelated")!.addEventListener("click", unrelated);

    await acceptNotices();

    expect(accept).toHaveBeenCalledOnce();
    expect(unrelated).not.toHaveBeenCalled();
    expect(isVisible(document.querySelector('button[type="submit"]')!)).toBe(true);
  });

  it("accepts a privacy notice the page puts over itself, never one asking questions or for cookies", async () => {
    // Kiroshi's Eightfold, once a résumé is chosen.
    const dialog = (title: string, body = "") => `<input id="name"><div role="dialog" aria-label="${title}">
      <p>Please confirm you agree to the Data Privacy Policy</p>${body}<button>Cancel</button><button id="ok">I Agree</button></div>`;
    const agree = vi.fn(() => document.querySelector('[role="dialog"]')!.remove());
    const show = (html: string) => {
      setBody(html);
      document.getElementById("ok")!.addEventListener("click", agree);
    };
    show(dialog("Cookies and data privacy"));
    expect(await acceptOpenNotice()).toBe(false);
    show(dialog("Data Privacy Agreement", `<input type="checkbox">`));
    expect(await acceptOpenNotice()).toBe(false);
    expect(agree).not.toHaveBeenCalled();
    show(dialog("Data Privacy Agreement"));
    expect(await acceptOpenNotice()).toBe(true);
    expect(agree).toHaveBeenCalledOnce();
  });

  it("answers No to saving the application's changes to the account, asked on Submit (UKG)", () => {
    const modal = (q: string, extra = "") =>
      `<div role="dialog"><p>${q}</p>${extra}<button>Yes</button><button>No</button></div>`;
    const pressed: string[] = [];
    const show = (html: string) => {
      setBody(html);
      for (const b of document.querySelectorAll("button"))
        b.addEventListener("click", () => pressed.push(b.textContent!));
    };
    show(modal("You have made changes to your documents. Would you like to save these changes to your presence?"));
    expect(declineProfileSave()).toBe(true);
    expect(declineProfileSave()).toBe(false); // once per dialog
    show(modal("Are you a former employee?"));
    expect(declineProfileSave()).toBe(false);
    show(modal("Save these changes to your profile?", "<input>"));
    expect(declineProfileSave()).toBe(false);
    expect(pressed).toEqual(["No"]);
  });

  it("presses OK on message boxes that only inform, however many are stacked (Nova Scotia's SuccessFactors)", async () => {
    const pressed: string[] = [];
    const box = (text: string, buttons: string[], more = "") =>
      `<div role="dialog"><h2>ALERT</h2><button aria-label="Close"></button><div role="alert">${text}</div>${more}${buttons.map((b) => `<button>${b}</button>`).join("")}</div>`;
    const show = (html: string) => {
      setBody(`<input value="6045550142"><button>Save</button>${html}`);
      for (const b of document.querySelectorAll<HTMLElement>("[role=dialog] button"))
        b.addEventListener("click", () => {
          pressed.push(b.textContent!);
          b.closest("[role=dialog]")!.remove();
        });
    };
    const phone = "Warning: Please ensure the Phone Number is 10 digits with no spaces.";
    show(box(phone, ["OK"]) + box(phone, ["OK"]));
    expect(await dismissAlerts()).toBe(true);
    expect(pressed).toEqual(["OK", "OK"]);
    // A question, a form, or word that the application was sent stays.
    for (const html of [
      box("Withdraw your application?", ["OK", "Cancel"]),
      box("Confirm your phone", ["OK"], "<input>"),
      box("Thank you for applying!", ["OK"]),
      box("You have already applied for this job.", ["OK"]),
      "",
    ]) {
      show(html);
      expect(await dismissAlerts()).toBe(false);
    }
    expect(pressed).toHaveLength(2);
  });

  it("declines a job alert offered over the posting, its pre-ticked box unticked first (Glassdoor)", () => {
    setBody(`<button data-test="applyButton">Apply on employer site</button>
    <dialog open aria-modal="true">
      <h2>You're all set to apply – take a moment to set yourself up for an easier search</h2>
      <label>Desired job title <input type="text" value="Software Engineer Intern"></label>
      <label><input type="checkbox" checked data-test="notify-me-checkbox-input">
        Notify me when new Software Engineer Intern, Summer 2027 - Toronto, Canada jobs in Toronto are available.</label>
      <button data-test="skip-info-gathering">Skip for now</button><button data-test="b-update-info-gathering">Update</button>
    </dialog>`);
    const box = document.querySelector<HTMLInputElement>("[type=checkbox]")!;
    const order: string[] = [];
    box.addEventListener("click", () => order.push(`box ${box.checked}`));
    document.querySelector("[data-test=skip-info-gathering]")!.addEventListener("click", () => order.push("skip"));
    document
      .querySelector("[data-test=b-update-info-gathering]")!
      .addEventListener("click", () => order.push("update"));
    expect(declineAlertOffer()).toBe(true);
    expect(order).toEqual(["box false", "skip"]);
    expect(declineAlertOffer()).toBe(false); // once per dialog

    // Its other wording (an alert already saved: no box), and none that is the application's own.
    setBody(`<div role="dialog"><p>Update your preferences to see jobs that are tailored to your interests.</p>
      <button>Skip for now</button><button>Update</button></div>`);
    expect(declineAlertOffer()).toBe(true);
    setBody(`<div role="dialog"><input required><label><input type="checkbox" checked> Get job alerts</label>
      <button>Submit application</button><button>No thanks</button></div>`);
    expect(declineAlertOffer()).toBe(false);
    setBody(`<div role="dialog"><p>Join our talent community</p><button>Not now</button></div>`);
    expect(declineAlertOffer()).toBe(false);
  });

  it("prefers Workday's own controls, Apply Manually first", () => {
    setBody(`<button data-automation-id="adventureButton">Apply</button>
      <div role="dialog"><a data-automation-id="autofillWithResume" href="#">Autofill with Resume</a>
      <a data-automation-id="applyManually" href="#">Apply Manually</a></div>`);
    expect(findApply()?.dataset.automationId).toBe("applyManually");
    setBody(`<button data-automation-id="pageFooterNextButton">Save and Continue</button><button>Back</button>`);
    expect(findNext()?.textContent).toBe("Save and Continue");
  });

  it("starts as a first-time applicant beside a login it has no account for", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: async () => null } });
    // Red Harbour Co's Avature: a login, and a résumé upload for first-time applicants.
    setBody(`<form><input name="username"><input type="password"><button>Log in</button></form>
      <form><input type="file" name="resumeFile"><button type="button">Continue</button></form>`);
    let filled = 0;
    let pressed = false;
    document.querySelectorAll("button")[1].addEventListener("click", () => (pressed = true));
    expect(await handleAuth("signin", async () => void filled++)).toEqual({ ok: true });
    expect([filled, pressed]).toEqual([1, true]);
    // Trantor's shows its Continue once its cookies are declined and a way to give the résumé is picked.
    setBody(`<form><input name="username"><input type="password"><button>Log in</button></form>
      <a role="button" tabindex="0" href="#">From Device</a><a role="button" tabindex="0" href="#">Without Resume</a>
      <form id="f"><input type="file" name="resumeFile"></form>
      <div role="dialog" id="c"><p>About cookies</p><button>Accept all</button><button>Decline Optional Cookies</button></div>`);
    let sent = false;
    document
      .querySelector("#c button + button")!
      .addEventListener("click", () => document.querySelector("#c")!.remove());
    document.querySelector("a")!.addEventListener("click", () => {
      if (document.querySelector("#c")) return;
      document.querySelector("#f")!.insertAdjacentHTML("beforeend", `<button type="button">Continue</button>`);
      document.querySelector("#f button")!.addEventListener("click", () => (sent = true));
    });
    expect(await handleAuth("signin", async () => undefined)).toEqual({ ok: true });
    expect(sent).toBe(true);
    setBody(`<form><input name="username"><input type="password"><button>Log in</button></form>`);
    expect(await handleAuth("signin", async () => undefined)).toEqual({ fail: "Needs an account it can't create" });
    // Yoyodyne's Avature: "Don't have a profile yet? … Create profile".
    setBody(`<form><input name="username"><input type="password"><button>Log in</button></form>
      <p>Don't have a profile yet? Create your profile here.</p><a href="#">Create profile</a>`);
    let toSignup = false;
    document.querySelector("a")!.addEventListener("click", () => (toSignup = true));
    expect(await handleAuth("signin", async () => undefined)).toEqual({ ok: true });
    expect(toSignup).toBe(true);
    // iCIMS' login.icims.com: an account exists for the address, no sign-up offered: reset through the inbox.
    setBody(`<form><input name="username"><input type="password"><button>Continue</button></form>
      <a href="#">Forgot password?</a>`);
    let forgot = false;
    document.querySelector("a")!.addEventListener("click", () => (forgot = true));
    expect(await handleAuth("signin", async () => undefined)).toEqual({ ok: true });
    expect(forgot).toBe(true);
    vi.unstubAllGlobals();
  });

  it("signs up through SuccessFactors' \"Don't have an account yet?\" with no account held, never a reset", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: async () => null } });
    vi.stubGlobal("location", { href: "https://career5.successfactors.eu/careers?company=atlascopcoP" });
    setBody(`<h1>Sign In</h1><input name="username" aria-label="Email"><input type="password">
      <button type="submit">Sign In</button><a href="#">Forgot your password?</a><a href="#">Don’t have an account yet?</a>`);
    const pressed: string[] = [];
    for (const a of document.querySelectorAll("a")) a.addEventListener("click", () => pressed.push(a.textContent!));
    expect(await handleAuth("signin", async () => undefined)).toEqual({ ok: true });
    expect(pressed).toEqual(["Don’t have an account yet?"]);
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("signs up past a sign-in's CAPTCHA with no account there (Cyberlife's SuccessFactors)", async () => {
    const page = `<h2>Career Opportunities: Sign In</h2><input type="text" name="username"><input type="password">
      <button>Sign In</button><a href="#new">Create an account</a>`;
    let stored: object | null = null;
    vi.stubGlobal("chrome", { runtime: { sendMessage: async () => stored } });
    setBody(page);
    expect((await signupInstead())?.textContent).toBe("Create an account");
    stored = { email: "me@x.com", password: "x" };
    expect(await signupInstead()).toBeNull();
    // A sign-up form's own button is no way past its CAPTCHA.
    stored = null;
    setBody(`<h2>Create Account</h2><input type="password"><button>Create Account</button>`);
    expect(await signupInstead()).toBeNull();
    vi.unstubAllGlobals();
  });

  it("signs up again once when SuccessFactors refuses the password held, then resets it", async () => {
    // Duff: an account saved before its emailed passcode was entered never existed; the reset sent nothing.
    sessionStorage.clear();
    const sent: { type: string; create?: boolean; event?: string }[] = [];
    // The worker's record of the account (background/yolo/accounts.ts).
    let known = { refused: false, exists: false };
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (m: (typeof sent)[number]) => {
          sent.push(m);
          if (m.event && m.event !== "reset") known = { refused: true, exists: known.exists || m.event === "taken" };
          if (m.event) return {};
          if (m.create) known.refused = false;
          return { email: "me@x.com", password: "Aa1!aaaaaaaaaaaaaa", created: !!m.create, ...known };
        },
      },
    });
    vi.stubGlobal("location", { href: "https://career5.successfactors.eu/career?company=Duff" });
    const signin = () => {
      setBody(`<h2>Career Opportunities: Sign In</h2><input type="email"><input type="password"><button>Sign In</button>
        <a href="#">Forgot your password?</a><p>Not a registered user yet?</p><a href="#">Create an account</a>`);
      const pressed: string[] = [];
      for (const a of document.querySelectorAll("a")) a.addEventListener("click", () => pressed.push(a.textContent!));
      return pressed;
    };
    let pressed = signin();
    expect(await refusedAccount("signin")).toEqual({ ok: true });
    expect(pressed).toEqual(["Create an account"]);
    // Its sign-up makes a new password rather than going back to the sign-in for the stored one.
    setBody(`<h2>Career Opportunities: Create an Account</h2><p>Already a registered user? <a href="#">Please sign in</a></p>
      <input type="email"><input type="password"><input type="password"><button>Create Account</button>`);
    let back = false;
    document.querySelector("a")!.addEventListener("click", () => (back = true));
    expect(await handleAuth("signup", async () => undefined)).toEqual({ ok: true });
    expect([back, sent.at(-1)?.create]).toEqual([false, true]);
    // Refused again soon after: the password reset, as everywhere else.
    pressed = signin();
    expect(await refusedAccount("signin")).toEqual({ ok: true });
    expect(pressed).toEqual(["Forgot your password?"]);
    // UKG's too (Red Anchor Co): its account waits on the Register page's CAPTCHA.
    sessionStorage.clear();
    vi.stubGlobal("location", { href: "https://signin-ca.ultipro.ca/u/login?state=x" });
    setBody(`<h1>Welcome, come on in!</h1><input id="username"><input type="password"><button>Sign in</button>
      <a href="#">Forgot password?</a><p>Don't have an account?</p><a href="#">Sign up</a>`);
    pressed = [];
    for (const a of document.querySelectorAll("a")) a.addEventListener("click", () => pressed.push(a.textContent!));
    expect(await refusedAccount("signin")).toEqual({ ok: true });
    expect(pressed).toEqual(["Sign up"]);
    // Dayforce's: a sign-up it turned down left its password behind, and its reset has a CAPTCHA (Hooli).
    sessionStorage.clear();
    vi.stubGlobal("location", { href: "https://dfid.dayforcehcm.com/globalidentity/account/login" });
    setBody(`<h1>Sign In</h1><input type="email"><input type="password"><button>Sign In</button>
      <a href="#">Forgot Password?</a><p>Don't have an account?<a href="#">Create one now.</a></p>`);
    pressed = [];
    for (const a of document.querySelectorAll("a")) a.addEventListener("click", () => pressed.push(a.textContent!));
    expect(await refusedAccount("signin")).toEqual({ ok: true });
    expect(pressed).toEqual(["Create one now."]);
    // That sign-up refused too: the address has an account after all, reset from its sign-in, never signed up a third time.
    setBody(`<h1>Create Your Account</h1><div role="alert">Registration failed. Try again using a different email address and/or password.</div>
      <input type="email"><input type="password"><input type="password"><button>Create Account</button><a href="#">Sign In</a>`);
    expect(taken(pageFacts({ fields: 7, requiredFields: 7 }))).toBe(true);
    pressed = [];
    document.querySelector("a")!.addEventListener("click", () => pressed.push("Sign In"));
    expect(await refusedAccount("signup", true)).toEqual({ ok: true });
    expect(pressed).toEqual(["Sign In"]);
    expect(sent.at(-1)).toMatchObject({ type: "YOLO_ACCOUNT", event: "taken" });
    // Taleo's, whose only way back says so (Nuka).
    setBody(`<h1>New User Registration</h1><div role="alert">The action cannot be completed. This user name cannot be used to create a new candidate record.</div>
      <a href="#">Forgot your user name?</a><a href="#">Back to login page</a>
      <input type="text"><input type="password"><input type="password"><button>Register</button>`);
    expect(taken(pageFacts({ fields: 5, requiredFields: 5 }))).toBe(true);
    pressed = [];
    for (const a of document.querySelectorAll("a")) a.addEventListener("click", () => pressed.push(a.textContent!));
    expect(await refusedAccount("signup", true)).toEqual({ ok: true });
    expect(pressed).toEqual(["Back to login page"]);
    setBody(`<h1>Sign In</h1><input type="email"><input type="password"><button>Sign In</button>
      <a href="#">Forgot Password?</a><p>Don't have an account?<a href="#">Create one now.</a></p>`);
    pressed = [];
    for (const a of document.querySelectorAll("a")) a.addEventListener("click", () => pressed.push(a.textContent!));
    expect(await handleAuth("signin", async () => undefined)).toEqual({ ok: true });
    expect(pressed).toEqual(["Forgot Password?"]);
    expect((document.querySelector("[type=password]") as HTMLInputElement).value).toBe("");
    // Its application opens on the two ways in, with no field yet; a posting offering the same beside Apply isn't one.
    setBody(
      `<h1>Already Have an Account?</h1><button>Sign In</button><p>Don't have an account? <a href="#">Create one now.</a></p>`,
    );
    expect(accountGate()?.textContent).toBe("Sign In");
    setBody(`<h1>Software Intern</h1><button>Apply</button><p>Already have an account?</p><button>Sign In</button>`);
    expect(accountGate()).toBeNull();
    // Refused on some earlier job, no account known there: signed up again, that password never tried.
    sessionStorage.clear();
    known = { refused: true, exists: false };
    setBody(`<h1>Sign In</h1><input type="email"><input type="password"><button>Sign In</button>
      <a href="#">Forgot Password?</a><p>Don't have an account?<a href="#">Create one now.</a></p>`);
    pressed = [];
    for (const a of document.querySelectorAll("a,button"))
      a.addEventListener("click", () => pressed.push(a.textContent!));
    expect(await handleAuth("signin", async () => undefined)).toEqual({ ok: true });
    expect(pressed).toEqual(["Create one now."]);
    expect((document.querySelector("[type=password]") as HTMLInputElement).value).toBe("");
    // A sign-in that asks for the address first: its reset is on the password's page.
    sessionStorage.clear();
    known = { refused: true, exists: true };
    setBody(`<h1>Sign In</h1><input type="email"><button>Continue</button>`);
    pressed = [];
    document.querySelector("button")!.addEventListener("click", () => pressed.push("Continue"));
    expect(await handleAuth("signin", async () => undefined)).toEqual({ ok: true });
    expect(pressed).toEqual(["Continue"]);
    expect(document.querySelector("input")!.value).toBe("me@x.com");
    // Other sites: the reset straight away.
    sessionStorage.clear();
    vi.stubGlobal("location", { href: "https://jobs.example.com/login" });
    pressed = signin();
    expect(await refusedAccount("signin")).toEqual({ ok: true });
    expect(pressed).toEqual(["Forgot your password?"]);
    // A CAPTCHA turned down says nothing of the password; an account left alone for now is not touched at all.
    sent.length = 0;
    setBody(`<h1>Sign In</h1><div role="alert">Incorrect CAPTCHA, try again.</div><input type="email">
      <input type="password"><button>Sign In</button><a href="#">Forgot your password?</a>`);
    await refusedAccount("signin");
    expect(sent.filter((m) => m.event === "refused")).toEqual([]);
    vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ held: "locked" }) } });
    pressed = signin();
    expect(await handleAuth("signin", async () => undefined)).toEqual({ held: "locked" });
    expect(await handleAuth("signup", async () => undefined)).toEqual({ held: "locked" });
    expect(await refusedAccount("signin")).toEqual({ held: "locked" });
    expect(pressed).toEqual([]);
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("signs in with the address alone where the site emails a code, not a password (Los Pollos's Eightfold)", async () => {
    sessionStorage.clear();
    setBody(`<h1>Sign Up</h1><div role="alert">An account already exists with this email.</div><input type="email">
      <button>Continue</button><button>Sign In</button>`);
    let pressed = "";
    for (const b of document.querySelectorAll("button")) b.addEventListener("click", () => (pressed = b.textContent!));
    expect(await refusedAccount("signup")).toEqual({ ok: true });
    expect(pressed).toBe("Sign In");
  });

  it("signs in from a sign-up when the site's password is held (Central Perk's SuccessFactors)", async () => {
    sessionStorage.clear();
    const account = { email: "me@x.com", password: "Aa1!aaaaaaaaaaaaaa", created: false };
    vi.stubGlobal("chrome", { runtime: { sendMessage: async () => account } });
    setBody(`<h2>Career Opportunities: Create an Account</h2><p>Already a registered user? <a href="#">Please sign in</a></p>
      <input type="email"><input type="password"><input type="password"><button>Create Account</button>`);
    let back = false;
    document.querySelector("a")!.addEventListener("click", () => (back = true));
    expect(await handleAuth("signup", async () => undefined)).toEqual({ ok: true });
    expect(back).toBe(true);
    expect(await signinInstead()).not.toBeNull();
    // Not while its own sign-up is under way: the form is back with errors, no account made.
    await setLogin();
    expect(await signinInstead()).toBeNull();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("clicks an agreement's documents before ticking it, without opening them (Dayforce)", async () => {
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: async () => ({ email: "me@x.com", password: "Aa1!aaaaaaaaaaaaaa", created: true }) },
    });
    sessionStorage.clear();
    setBody(`<h2>Create Your Account</h2><input type="email"><input type="password"><input type="password">
      <a href="https://x.com/privacy" target="_blank">Global Privacy Statement</a><a href="https://x.com/terms" target="_blank">Terms of Use</a>
      <input type="checkbox" aria-label="I agree to the Terms of Use, I clicked the links above and reviewed these documents.">
      <button>Create Account</button>`);
    const read = new Set<string>();
    const clicks: Event[] = [];
    for (const a of document.querySelectorAll("a"))
      a.addEventListener("click", (e) => (read.add(a.textContent!), clicks.push(e)));
    let ticked: boolean | undefined;
    document.querySelector("[type=checkbox]")!.addEventListener("click", () => (ticked = read.size === 2));
    expect(await handleAuth("signup", async () => undefined)).toEqual({ ok: true });
    expect(ticked).toBe(true);
    expect(clicks.map((e) => e.defaultPrevented)).toEqual([true, true]);
    // Ticked by the fill before them, as its component says and the box drawn inside it doesn't.
    clicks.length = 0;
    const box = document.querySelector<HTMLInputElement>("[type=checkbox]")!;
    const host = document.createElement("evr-checkbox");
    box.replaceWith(host);
    host.setAttribute("checkedstate", "checked");
    host.attachShadow({ mode: "open" }).append(box);
    box.checked = false;
    const toggled = vi.fn();
    box.addEventListener("click", toggled);
    expect(await handleAuth("signup", async () => undefined)).toEqual({ ok: true });
    expect([clicks.length, toggled.mock.calls.length]).toEqual([2, 0]);
    vi.unstubAllGlobals();
  });

  it("sends a reset email, never the Sign In beside it, and follows its link from the sign-in after", async () => {
    const sent: { type: string; since?: number; want?: string }[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (m: (typeof sent)[number]) =>
          m.type === "YOLO_CREDENTIAL"
            ? { email: "me@x.com", password: "Aa1!aaaaaaaaaaaaaa", created: true }
            : (sent.push(m), { link: `${location.origin}/#reset-link` }),
      },
    });
    sessionStorage.clear();
    // Workday's Forgot Password: its Sign In link is the lowest button.
    setBody(`<h2>Forgot Password</h2><input type="email" data-automation-id="email">
      <button data-automation-id="resetPasswordButton">Reset Password</button><button data-automation-id="signInLink">Sign In</button>`);
    const pressed: string[] = [];
    for (const b of document.querySelectorAll("button"))
      b.addEventListener("click", () => pressed.push(b.textContent!));
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect(pressed).toEqual(["Reset Password"]);
    expect(document.querySelector("input")!.value).toBe("me@x.com");
    expect(sent).toEqual([]);
    // Taleo's (Nuka).
    sessionStorage.clear();
    setBody(`<h1>Forgot Your Password?</h1><label for="u-userName">User Name</label><input id="u-userName">
      <label for="u-email">Email Address</label><input id="u-email"><input type="button" value="OK"><input type="button" value="Cancel">`);
    for (const b of document.querySelectorAll<HTMLInputElement>("[type=button]"))
      b.addEventListener("click", () => pressed.push(b.value));
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect(pressed).toEqual(["Reset Password", "OK"]);
    expect([...document.querySelectorAll("input")].map((i) => i.value).slice(0, 2)).toEqual(["me@x.com", "me@x.com"]);
    // Back at Sign In: the emailed link, once; a sign-in nobody asked an email for signs in as before.
    const t = Date.now();
    expect(await awaitReset()).toEqual({ ok: true });
    expect(sent).toEqual([{ type: "YOLO_WAIT_EMAIL", since: expect.any(Number), want: "link" }]);
    expect(sent[0].since).toBeLessThanOrEqual(t - 60_000);
    expect(location.hash).toBe("#reset-link");
    expect(await awaitReset()).toBeNull();
    // Or still on its form, saying the email is on its way: only an email since it was asked for, not the last 15 min's.
    sent.length = 0;
    document.querySelector("input")!.value = "";
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    const asked = Date.now();
    expect(await handleVerify(asked - 15 * 60_000, "me@x.com")).toEqual({ ok: true });
    expect(sent[0].since).toBeGreaterThanOrEqual(asked - 61_000);
    // A reset link's page: its own Reset Password saves the new password.
    setBody(`<h2>Reset Password</h2><input type="password"><input type="password"><button>Reset Password</button>`);
    let saved = false;
    document.querySelector("button")!.addEventListener("click", () => (saved = true));
    sent.length = 0;
    expect(await handleAuth("reset", async () => undefined)).toEqual({ ok: true });
    expect(saved).toBe(true);
    vi.unstubAllGlobals();
  });

  it("follows the emailed link when a sign-in says to verify the new account (Woodgrove)", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ link: `${location.origin}/#verify-link` }) } });
    sessionStorage.clear();
    setBody(`<p role="alert">An email has been sent to you. Please verify your account.</p>
      <input type="text" data-automation-id="email"><input type="password"><button>Sign In</button>`);
    expect(classify(2)).toBe("verify");
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect(location.hash).toBe("#verify-link");
    expect(document.querySelector("input")!.value).toBe("");
    vi.unstubAllGlobals();
  });

  it("asks for the reset email an 'account already exists' page offers, then follows its link (Dharma)", async () => {
    const sent: string[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (m: { type: string }) => (sent.push(m.type), { link: `${location.origin}/#exists-link` }),
      },
    });
    sessionStorage.clear();
    setBody(`<h2>Career Opportunities: Create an Account</h2><p>There is already an account with the email me@x.com.
      Click Sign In to sign in to the account, or Send Password Reset Email if you have forgotten your password.</p>
      <button>Sign In</button><button>Send Password Reset Email</button>`);
    expect(classify(0)).toBe("verify");
    const pressed: string[] = [];
    for (const b of document.querySelectorAll("button"))
      b.addEventListener("click", () => pressed.push(b.textContent!));
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect([pressed, sent]).toEqual([["Send Password Reset Email"], []]);
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect([pressed.length, sent, location.hash]).toEqual([1, ["YOLO_WAIT_EMAIL"], "#exists-link"]);
    // Amazon's, before it sends a code.
    sessionStorage.clear();
    setBody(`<h1>Verify your email</h1><p>Select an email address to receive a verification code.</p>
      <label><input type="radio" checked> m******e@x.com</label><button>Send code</button><button>Back</button>`);
    expect(classify(1)).toBe("verify");
    for (const b of document.querySelectorAll("button"))
      b.addEventListener("click", () => pressed.push(b.textContent!));
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect([pressed.at(-1), sent.length]).toEqual(["Send code", 1]);
    // IBM's ways to verify: the emailed code, the one the run can enter.
    const card = (name: string, what: string) =>
      `<fieldset style="cursor:pointer"><div style="cursor:pointer"><h4>${name}</h4><p>${what}</p></div></fieldset>`;
    setBody(`<h1>Multifactor authentication enrollment</h1><p>Choose a verification method.</p>
      ${card("Authenticator app", "A time-based one-time passcode (TOTP) from an app.")}
      ${card("Email", "A one-time access code sent to your email address.")}`);
    expect(classify(0)).toBe("verify");
    for (const f of document.querySelectorAll("fieldset"))
      f.addEventListener("click", () => pressed.push(f.querySelector("h4")!.textContent!));
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect([pressed.at(-1), sent.length]).toEqual(["Email", 1]);
    const enroll = `<h1>Multifactor authentication enrollment for email</h1><input type="email" value="me@x.com">
      <p>This email address is used for two-step verification. An OTP is sent to your email.</p>`;
    setBody(`${enroll}<button>Send code</button><button>Use another method</button>`);
    expect(classify(1)).toBe("verify");
    setBody(`<h1>Two-Factor Authentication Engineer Intern</h1><a href="/apply">Apply now</a>`);
    expect(classify(0)).toBe("job");
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("tells a dialog asking for an emailed code from a notice over the form (Massive Dynamic's Eightfold)", () => {
    const form = `<h1>Application Form</h1><div role="alert">Verify your identity to review and update your profile.</div>
      <label>First name <input></label><label>Last name <input></label><label>Email <input type="email" value="me@x.com"></label>
      <button>Submit application</button>`;
    setBody(form);
    expect(classify(16)).toBe("form");
    const dialog = (html: string) => setBody(`${form}<div role="dialog" aria-modal="true">${html}</div>`);
    dialog(`<h2>Verify your email</h2><input type="email" readonly value="me@x.com"><button>Send code</button>`);
    expect(classify(17)).toBe("verify");
    const boxes = [1, 2, 3, 4, 5, 6].map((n) => `<input autocomplete="off" aria-label="Digit ${n} of 6">`).join("");
    dialog(`<h2>Check your email</h2><p>Enter one-time code</p><div>${boxes}</div><button>Verify</button>`);
    expect(classify(22)).toBe("verify");
    expect(pageFacts({ fields: 22, requiredFields: 0 }).codeInput).toBe(true);
    // The application itself in a dialog, a word about email in it, is a form.
    setBody(`<div role="dialog" aria-modal="true"><p>We will send a confirmation email.</p><input><input><input>
      <button>Submit application</button></div>`);
    expect(classify(3)).toBe("form");
  });

  it("stops waiting for a code once the page took the last one (Proseware's Oracle)", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: () => new Promise(() => undefined) } });
    setBody(`<h2>Confirm Your Identity</h2><input autocomplete="one-time-code"><button>Verify</button>`);
    const done = handleVerify(0, "me@x.com");
    setBody(`<h2>You already applied for this job.</h2><button>Confirm</button>`);
    expect(await done).toEqual({ ok: true });
    vi.unstubAllGlobals();
  });

  it("signs up again, once, when the password reset's email never comes (Red Meadow Co's Workday)", async () => {
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: async () => ({ error: { kind: "other", message: "No verification email arrived" } }) },
    });
    sessionStorage.clear();
    setBody(`<h2>Forgot Password</h2><input type="email"><button>Reset Password</button>
      <button data-automation-id="createAccountLink">Create Account</button>`);
    const pressed: string[] = [];
    for (const b of document.querySelectorAll("button"))
      b.addEventListener("click", () => pressed.push(b.textContent!));
    const ask = () => ((document.querySelector("input")!.value = ""), handleVerify(0, "me@x.com"));
    await ask();
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect(pressed).toEqual(["Reset Password", "Create Account"]);
    await ask();
    expect(await handleVerify(0, "me@x.com")).toEqual({ fail: "No verification email arrived" });
    // An email nobody asked a reset for: the user's, as before.
    sessionStorage.clear();
    expect(await handleVerify(0, "me@x.com")).toEqual({ fail: "No verification email arrived" });
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("types an emailed code one character per box when the page splits it", async () => {
    const asked: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: async (m: { since: number }) => (asked.push(m.since), { code: "482913" }) },
    });
    // Oracle Recruiting's "Confirm your identity".
    const boxes = [1, 2, 3, 4, 5, 6]
      .map(
        (n) => `<input id="pin-code-${n}" inputmode="numeric" aria-label="Enter verification code digit ${n} of six.">`,
      )
      .join("");
    setBody(`<h2>Confirm your identity</h2><p>The verification code was sent to this email address.</p>
      <div>${boxes}</div><button>Verify</button>`);
    const t = Date.now();
    expect(await handleVerify(t - 15 * 60_000, "me@x.com")).toEqual({ ok: true });
    expect([...document.querySelectorAll("input")].map((i) => i.value).join(",")).toBe("4,8,2,9,1,3");
    // Only a code sent as the page showed: an earlier attempt's is spent (Queen Consol's, 10 minutes before).
    expect(asked[0]).toBeGreaterThanOrEqual(t - 61_000);
    // One box takes the whole code.
    setBody(
      `<h2>Verify your email</h2><input name="otp_code"><input name="email" value="me@x.com"><button>Verify</button>`,
    );
    expect(await handleVerify(0, "me@x.com")).toEqual({ ok: true });
    expect(document.querySelector("input")!.value).toBe("482913");
    vi.unstubAllGlobals();
  });

  it("skips third-party sign-ins and back buttons, and takes the form's own submit", () => {
    setBody(`<button>Apply with LinkedIn</button><button>Apply</button>`);
    expect(findApply()?.textContent).toBe("Apply");
    setBody(`<h2>Data Consent</h2><button>I Accept</button>`);
    expect(findNext()?.textContent).toBe("I Accept");
    setBody(`<button>Back</button><button>Continue</button>`);
    expect(findNext()?.textContent).toBe("Continue");
    setBody(`<button>Next →</button>`);
    expect(findNext()?.textContent).toBe("Next →");
    // The progress bar's step, not a way on (Best For You's review page).
    setBody(`<ul><li role="button"><a><span>Review</span></a></li></ul><button>Submit</button>`);
    expect(findNext()).toBeNull();
    setBody(`<button>Review</button>`);
    expect(findNext()?.textContent).toBe("Review");
    // Beside a Submit it only asks a chat assistant for advice (Oracle); alone, or while Submit is off, it is the way on.
    setBody(`<button>Submit</button><button>Review application</button>`);
    expect([findNext(), findSubmit()?.textContent]).toEqual([null, "Submit"]);
    for (const submit of ["", "<button disabled>Submit</button>"]) {
      setBody(`${submit}<button>Review application</button>`);
      expect(findNext()?.textContent).toBe("Review application");
    }
    // iCIMS' first step, with the login inside the form.
    setBody(`<input type="submit" value="Submit Profile">`);
    expect(findNext()).not.toBeNull();
    setBody(`<button>Save as draft</button><button type="submit">Submit application</button>`);
    expect(findSubmit()?.textContent).toBe("Submit application");
    setBody(`<button disabled>Submit</button>`);
    expect(findSubmit()).toBeNull();
  });

  it("finds Apply buttons worded as their sites word them", () => {
    for (const label of [
      "Apply for this job online",
      "Apply to this job →",
      "Apply for this opportunity",
      "Apply Today",
    ]) {
      setBody(`<h1>Software Developer Co-op</h1><a href="/apply">${label}</a>`);
      expect(findApply()?.textContent, label).toBe(label);
    }
    // Dayforce's choice after Apply: read as an unknown page, it took half a minute and an AI call.
    setBody(`<button>Apply without an Account</button><h2>Already Have an Account?</h2><button>Sign In</button>`);
    expect(findApply()?.textContent).toBe("Apply without an Account");
    expect(classify(0)).toBe("job");
    setBody(`<button>Apply filters</button>`);
    expect(findApply()).toBeNull();
  });

  it("finds an Apply that is a clickable div or a link without an href", () => {
    setBody(`<h1>Software Developer Co-op</h1><a class="button apply">Apply to this job</a>`);
    expect(findApply()?.tagName).toBe("A");
    setBody(`<div class="apply-btn" style="cursor:pointer"><span>Apply to this job</span></div>`);
    expect(findApply()?.textContent).toBe("Apply to this job");
    // A section heading or plain text with the same words is not a control.
    setBody(`<h2>Apply for this job</h2><div>Apply for this job</div>`);
    expect(findApply()).toBeNull();
  });

  it("reads validation messages", () => {
    setBody(
      `<div role="alert">Saved</div><div class="field-error">This field is required</div><input aria-invalid="true">`,
    );
    expect(validationErrors().map((e) => e.tagName)).toEqual(["DIV", "INPUT"]);
    // A loading notice is no answer (IBM's login).
    setBody(`<div role="alert">Active loading indicator Please wait</div><div role="alert">Uploading...</div>
      <div role="alert">Sending verification email</div>
      <div role="alert">Please wait while we create your IBMid.</div>
      <div role="alert">Please enter your password</div>`);
    const none = document.createElement("div");
    none.setAttribute("role", "alert");
    none.textContent = "Section has no errors";
    expect(alertText()).toBe("Please enter your password");
    expect(validationErrors()).toHaveLength(1);
    document.body.append(none);
    expect(validationErrors()).toHaveLength(1);
  });

  it("keys site accounts per Workday tenant", () => {
    expect(siteKey()).toBe(location.hostname.replace(/^www\./, ""));
  });

  it("keys SuccessFactors accounts per company, which its later pages may leave out of the address", () => {
    expect(siteKey("https://career4.successfactors.com/career?company=Primatech&career_job_req_id=54593")).toBe(
      "sf:career4.successfactors.com:primatech",
    );
    expect(siteKey("https://career4.successfactors.com/career?company=acuitybrands")).toBe(
      "sf:career4.successfactors.com:acuitybrands",
    );
    expect(siteKey("https://career4.successfactors.com/career?_s.crb=x")).toBe(
      "sf:career4.successfactors.com:acuitybrands",
    );
    // Never known: no other company's account (the bare host's held one).
    sessionStorage.clear();
    expect(siteKey("https://career4.successfactors.com/career?_s.crb=x")).toBe("sf:career4.successfactors.com:");
    expect(siteKey("https://jobs.lever.co/x/1?company=y")).toBe("jobs.lever.co");
    expect(siteKey("https://wd3.myworkdaysite.com/en-US/recruiting/bellows/Bellows/login")).toBe("workday:bellows");
  });
});

describe("a code asked for by ADP", () => {
  it("is typed in a box only its label names, where nothing else is asked", () => {
    setBody(
      `<p>Please check your email for the security code</p><label for="input">Passcode</label><input id="input" name="x">`,
    );
    expect(pageFacts({ fields: 1, requiredFields: 0 }).codeInput).toBe(true);
    expect(classify(1)).toBe("verify");
    setBody(`<label for="a">Passcode</label><input id="a"><label for="b">First name</label><input id="b">`);
    expect(pageFacts({ fields: 2, requiredFields: 0 }).codeInput).toBe(false);
    setBody(`<label for="a">Postal code</label><input id="a">`);
    expect(pageFacts({ fields: 1, requiredFields: 0 }).codeInput).toBe(false);
  });

  it("is sent to the run's email, not the phone, when it asks where", async () => {
    sessionStorage.clear();
    const sent: unknown[] = [];
    vi.stubGlobal("chrome", { runtime: { sendMessage: async (m: unknown) => (sent.push(m), null) } });
    const page = (first: string, second: string) =>
      setBody(`<button id="bg">Continue</button><div role="dialog"><h2>Get your verification code</h2>
        <p>Where would you like to receive a verification code?</p>
        <label><input type="radio" name="r"> ${first}</label><label><input type="radio" name="r"> ${second}</label>
        <button id="send">Send</button></div>`);
    for (const shown of ["ada+jobs@example.com", "a•••@example.com"]) {
      sessionStorage.clear();
      page("+1-604-555-0142", shown);
      let picked = "";
      document
        .querySelector("#send")!
        .addEventListener("click", () => (picked = document.querySelector("input:checked")!.parentElement!.innerText));
      expect(await handleVerify(0, "ada+jobs@example.com")).toEqual({ ok: true });
      expect(picked.trim()).toBe(shown);
    }
    expect(sent).toEqual([]);
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });
});

it("never takes a step that still asks for agreement as the confirmation its legal text mentions (Cornerstone)", () => {
  const step = (box: string) =>
    setBody(`<h2>Applicant's statement</h2><p>I understand that an application submitted with false information is void.</p>
      ${box}<button type="button">Back</button><button type="button">Next</button>`);
  step(`<label><input type="checkbox" required> I agree</label>`);
  expect(kindOf(pageFacts({ fields: 1, requiredFields: 1 }), false, false)).toBe("form");
  // A confirmation offering more, nothing of it required, is one still.
  setBody(
    `<h2>Thank you!</h2><p>Your application has been submitted.</p><input aria-label="Get job alerts"><button>Next</button>`,
  );
  expect(classify(1)).toBe("success");
});

it("fills the sign-up after a login it only passed by, never signing in with a password no site has (Avature)", async () => {
  sessionStorage.clear();
  let made: object | null = null;
  const sendMessage = async (m: { type: string; create?: boolean }) =>
    m.type === "YOLO_CREDENTIAL" && m.create
      ? (made = { email: "ada@example.com", password: "pw", created: true })
      : made;
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const login = `<input name="username" aria-label="Email"><input type="password" aria-label="Password"><button type="button">Log in</button>`;
  setBody(`<h2>Create an account using any of the following options:</h2><form>${login}</form>
    <form><input type="file" aria-label="Upload file"><button type="button">Continue</button></form>`);
  expect(await handleAuth("signup", async () => undefined)).toEqual({ ok: true });
  setBody(`<h1>Register</h1><button type="button">Log in</button><form><input type="password" aria-label="Password">
    <input type="password" aria-label="Password confirmation"><button type="button">Continue</button></form>`);
  expect(await signinInstead()).toBeNull();
  // An account the site did get is signed in to.
  sessionStorage.clear();
  expect((await signinInstead())?.textContent).toBe("Log in");
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it("signs in with the account's login on a page that also offers ways to sign up (Avature)", async () => {
  sessionStorage.clear();
  const account = { email: "ada@example.com", password: "pw", created: false, refused: false };
  vi.stubGlobal("chrome", { runtime: { sendMessage: async () => account } });
  setBody(`<h2>Create an account using any of the following options:</h2><form>
    <input name="username" aria-label="Email"><input type="password" aria-label="Password"><button>Log in</button></form>
    <form><input type="file" aria-label="Upload file"><button type="button">Continue</button></form>`);
  let sent: string[] = [];
  document.querySelector("button")!.addEventListener("click", (e) => {
    e.preventDefault();
    sent = [...document.querySelector("form")!.querySelectorAll("input")].map((i) => i.value);
  });
  expect(await handleAuth("signup", async () => undefined)).toEqual({ ok: true });
  expect(sent).toEqual(["ada@example.com", "pw"]);
  // A password the site refused is never sent again.
  sent = [];
  Object.assign(account, { refused: true, exists: true });
  await handleAuth("signup", async () => undefined);
  expect(sent).toEqual([]);
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
