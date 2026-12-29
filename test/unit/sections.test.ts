import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setBody, stubLayout } from "./dom";
import {
  addEntries,
  addsToTimeline,
  clearLeftovers,
  describesEntry,
  editInvalidEntries,
  editorEntry,
  filledEditors,
  expandSections,
  moreEntries,
  removeEntryOf,
  resumeEntries,
  saveEntries,
  trimEntries,
} from "../../src/content/fill/sections";
import { newScanState, scan } from "../../src/content/scan/fields";
import type { EntryCounts } from "../../src/shared/types";

beforeAll(stubLayout);
beforeEach(() => setBody(""));

const none: EntryCounts = { experience: 0, education: 0, certifications: 0, languages: 0, projects: 0, websites: 0 };

// Workday "My Experience" (no <form>, buttons without a type): each Add renders a numbered entry asynchronously;
// the first Education entry is always open.
function workdaySection(title: string, open = 0) {
  const entry = (n: number) =>
    `<div role="group"><h5>${title} ${n}</h5>${n > 1 ? "<button>Delete</button>" : ""}<input></div>`;
  return `<div role="group" data-title="${title}"><h4>${title}</h4>${Array.from({ length: open }, (_, i) => entry(i + 1)).join("")}
    <button data-automation-id="add-button">${open ? "Add Another" : "Add"}</button></div>`;
}

function wireAdds() {
  const clicks: Record<string, number> = {};
  for (const g of document.querySelectorAll<HTMLElement>("[data-title]")) {
    const title = g.dataset.title!;
    g.querySelector("button[data-automation-id=add-button]")!.addEventListener("click", (e) => {
      clicks[title] = (clicks[title] ?? 0) + 1;
      const btn = e.currentTarget as HTMLElement;
      setTimeout(() => {
        const n = g.querySelectorAll("h5").length + 1;
        btn.insertAdjacentHTML(
          "beforebegin",
          `<div role="group"><h5>${title} ${n}</h5><button>Delete</button><input></div>`,
        );
        btn.textContent = "Add Another";
      }, 30);
    });
  }
  return clicks;
}

const entries = (title: string) => document.querySelectorAll(`[data-title="${title}"] h5`).length;

describe("addEntries", () => {
  it("adds past jobs to the previous employment, not to the time at this employer (Central Perk)", async () => {
    const own = "Work Experience with Central Perk";
    setBody(workdaySection(own) + workdaySection("Previous Employment"));
    wireAdds();
    await addEntries({ ...none, experience: 2 }, new AbortController().signal);
    expect([entries(own), entries("Previous Employment")]).toEqual([0, 2]);
  });

  it("trims parsed entries whose Cancel names them (Dayforce)", async () => {
    const entry = (what: string, k: number, n: number) => `<form><input><button type="submit">Update</button>
      <button type="reset" aria-label="Cancel ${what} History record ${k} of ${n} changes">Cancel</button></form>`;
    setBody(`<div>${entry("Education", 1, 1)}</div><button type="button">Add Employment History</button>
      <div>${[1, 2, 3].map((k) => entry("Employment", k, 3)).join("")}</div><button type="reset">Cancel</button>`);
    for (const b of document.querySelectorAll("form [type=reset]"))
      b.addEventListener("click", () => b.closest("form")!.remove());
    expect(resumeEntries().map((e) => `${e.kind} ${e.n}`)).toEqual([
      "education 1",
      "experience 1",
      "experience 2",
      "experience 3",
    ]);
    await trimEntries({ ...none, experience: 2, education: 1 }, () => false, new AbortController().signal);
    expect(resumeEntries().map((e) => `${e.kind} ${e.n}`)).toEqual(["education 1", "experience 1", "experience 2"]);
  });

  it("takes no whole form for a past job, around its uploaded résumé's Remove (Paylocity)", () => {
    const ask = (...labels: string[]) => labels.map((l) => `<label>${l} <input></label>`).join("");
    const job = `<div>${ask("Company Name (required)", "Position")}<button>Delete This Work History</button></div>`;
    const own = `${ask("First Name (required)", "Last Name", "Postal Code")}<div>resume.pdf <button>Remove</button></div>`;
    setBody(`<form>${own}${ask("Company you work for now")}</form>`);
    expect(resumeEntries()).toEqual([]);
    setBody(`<form>${own}</form><section>${job}${job}</section>`);
    expect(resumeEntries().map((e) => `${e.kind} ${e.n}`)).toEqual(["experience 1", "experience 2"]);
  });

  it("deletes parsed entries saved as tiles, answering the site's question, but not ours (Dayforce)", async () => {
    const tile = (k: number, text: string) =>
      `<div class="t"><b>${text}</b><button type="button" aria-label="Delete Employment History record ${k} of 3"></button></div>`;
    const none0 = () => false;
    const want = { ...none, experience: 1 };
    setBody(`<div id="s"><button type="button">Add Employment History</button></div>`);
    await trimEntries(want, none0, new AbortController().signal); // the first pass: nothing there yet
    const s = document.getElementById("s")!;
    s.insertAdjacentHTML(
      "beforeend",
      `<form><input value="Intern"><input value="Acme"><button type="submit" aria-label="Update Employment History record 1 of 1">Update</button></form>`,
    );
    s.querySelector("form")!.addEventListener("submit", (e) => (e.preventDefault(), s.querySelector("form")!.remove()));
    await saveEntries([s.querySelector<HTMLElement>("form button")!]);
    s.insertAdjacentHTML(
      "beforeend",
      tile(1, "Flutter, Dart") + tile(2, "Intern Acme Jan 2026") + tile(3, "DataCraft"),
    );
    for (const b of s.querySelectorAll(".t button"))
      b.addEventListener("click", () => {
        document.body.insertAdjacentHTML(
          "beforeend",
          `<div role="dialog"><p>Delete this item from your work history?</p><button>Cancel</button><button>OK</button></div>`,
        );
        document.querySelector("[role=dialog] button + button")!.addEventListener("click", () => {
          document.querySelector("[role=dialog]")!.remove();
          b.parentElement!.remove();
        });
      });
    await trimEntries(want, none0, new AbortController().signal);
    expect([...s.querySelectorAll(".t")].map((t) => t.textContent)).toEqual(["Intern Acme Jan 2026"]);
  });

  it("saves a parsed entry its Cancel won't take out, to delete it (Dayforce)", async () => {
    setBody(`<div id="s"><button type="button">Add Employment History</button><form><input type="text">
      <input type="text" value="Flutter"><input type="date" value="2024-12-01"><input type="date" value="2024-01-01">
      <button type="submit" aria-label="Update Employment History record 1 of 1">Update</button>
      <button type="reset" aria-label="Cancel Employment History record 1 of 1 changes">Cancel</button></form></div>`);
    const form = document.querySelector("form")!;
    form.addEventListener("reset", (e) => e.preventDefault());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = [...form.querySelectorAll("input")].map((i) => i.value);
      if (v.some((x) => !x) || v[3] <= v[2]) return;
      form.outerHTML = `<p>${v[1]}<button type="button" aria-label="Delete Employment History record 1 of 1"></button></p>`;
      document.querySelector("p button")!.addEventListener("click", () => document.querySelector("p")!.remove());
    });
    await trimEntries(none, () => true, new AbortController().signal);
    expect(document.getElementById("s")!.children).toHaveLength(1);
  });

  it("tells a past job's description from an essay question", () => {
    setBody(`<div><label>Job title<input></label><label>Company<input></label><label>Description<textarea id="d"></textarea></label></div>
      <div><label>Current company<input></label><label>Why us?<textarea id="w"></textarea></label></div>
      <section><label>Summary<textarea id="s"></textarea></label><label>Phone<input></label></section>`);
    const is = (id: string, label: string) => describesEntry(document.getElementById(id)!, label);
    expect([is("d", "Description"), is("w", "Why us?"), is("s", "Summary")]).toEqual([true, false, false]);
  });

  it("empties what a parser left beside our answers (Dayforce)", () => {
    setBody(`<button type="button">Add Employment History</button><form><input type="text" value="Acme"><input type="text">
      <textarea>Found players aged 17-20</textarea><button type="submit" aria-label="Update Employment History record 1 of 1">Update</button>
      <button type="reset" aria-label="Cancel Employment History record 1 of 1 changes">Cancel</button></form><textarea>Mine</textarea>`);
    clearLeftovers(new Set([document.querySelector("input")!]));
    const boxes = document.querySelectorAll<HTMLInputElement>("input,textarea");
    expect([...boxes].map((b) => b.value)).toEqual(["Acme", "", "", "Mine"]);
  });

  it("finds the Save of an editor the page opened itself, once we filled it (HiBob)", () => {
    const editor = (id: string) => `<div id="${id}"><span>${id}</span><button type="button" disabled>Add</button><div>
      <input value="x"><button type="button" aria-label="Open calendar"></button>
      <button type="button">Cancel</button><button type="button">Save</button></div></div>`;
    setBody(`${editor("education")}${editor("experience")}
      <div role="dialog"><input><button type="button">Accept all</button><button type="button">Save</button></div>
      <form><input><button type="button">Cancel</button><button type="button">Save</button><button>Submit</button></form>`);
    const ours = (box: Element) => !!box.querySelector("#education input") || !!box.closest("#education,form");
    expect(filledEditors(ours).map((b) => b.closest("[id]")?.id)).toEqual(["education"]);
  });

  it("takes a bare Update beside Cancel as an entry's Save (Workable), not one alone", () => {
    const editor = (id: string, cancel: string) =>
      `<div id="${id}"><input value="x"><div>${cancel}<button type="button">Update</button></div></div>`;
    setBody(`<form>${editor("job", '<button type="button">Cancel</button>')}</form>${editor("list", "")}`);
    expect(filledEditors(() => true).map((b) => b.closest("[id]")?.id)).toEqual(["job"]);
  });

  it("opens one editor at a time and says which entry it is for, the ones before it saved as cards (Workable)", async () => {
    // Both under one "Profile" heading; Add is off while an editor is open; a saved entry keeps a "Delete …" link.
    setBody(
      `<h2>Profile</h2>${["education", "experience"]
        .map((k) => `<div data-ui="${k}"><p>${k}</p><button type="button" aria-label="Add ${k}">+ Add</button></div>`)
        .join("")}`,
    );
    const box = document.querySelector<HTMLElement>("[data-ui=experience]")!;
    const add = box.querySelector("button")!;
    let cards = 0;
    add.addEventListener("click", () => {
      if (box.querySelector("input")) return;
      add.insertAdjacentHTML(
        "afterend",
        `<div class="ed"><label>Title <input></label><p><button type="button">Update</button><button type="button">Cancel</button></p></div>`,
      );
      const ed = box.querySelector(".ed")!;
      ed.querySelector("button")!.addEventListener("click", () => {
        ed.outerHTML = `<div class="card">Job ${++cards}<a role="button" aria-label="Delete Job ${cards}"></a></div>`;
      });
    });
    const want = { ...none, experience: 2 };
    const go = new AbortController().signal;
    const first = await addEntries(want, go);
    expect(first).toHaveLength(1);
    expect(editorEntry(box.querySelector("input")!)).toBeNull(); // the first: read as such already
    expect(scan(newScanState()).handles[0].desc).toMatchObject({ label: "Title", section: "Work Experience" });
    const saved = await saveEntries(first);
    expect(moreEntries(want, saved)).toBe(true);
    const second = await addEntries(want, go);
    expect(editorEntry(box.querySelector("input")!)).toEqual({ kind: "experience", n: 2 });
    expect(moreEntries(want, await saveEntries(second))).toBe(false);
    expect(await addEntries(want, go)).toEqual([]);
    expect(cards).toBe(2);
  });

  it("takes a link as an editor's Save beside a Cancel link (Taleo), not a job's Save link", () => {
    setBody(`<a href="#" id="job">Save</a><div id="well"><input value="x"><a href="#" aria-label="Save">Save</a>
      <a href="#" aria-label="Cancel">Cancel</a></div>`);
    expect(filledEditors((box) => !!box.querySelector("input")).map((b) => b.closest("[id]")?.id)).toEqual(["well"]);
  });

  it("counts and saves entries in forms of their own, each named by its Update (Dayforce)", async () => {
    setBody(
      `<div id="s"><div><h2>Employment History</h2></div><button type="button">Add Employment History</button></div>`,
    );
    const updated: string[] = [];
    let adds = 0;
    document.querySelector("button")!.addEventListener("click", () => {
      adds++;
      // New ones go on top; every name says how many there are.
      document
        .getElementById("s")!
        .insertAdjacentHTML("beforeend", `<form><input><button type="submit">Update</button></form>`);
      const forms = [...document.querySelectorAll("form")];
      forms.forEach((f, i) =>
        f
          .querySelector("button")!
          .setAttribute("aria-label", `Update Employment History record ${i + 1} of ${forms.length}`),
      );
      forms.at(-1)!.addEventListener("submit", (e) => (e.preventDefault(), updated.push("saved")));
    });
    const saves = await addEntries({ ...none, experience: 2 }, new AbortController().signal);
    expect([adds, saves.length]).toEqual([2, 2]);
    // The next pass adds no more: Acme Labs went in three times.
    expect(await addEntries({ ...none, experience: 2 }, new AbortController().signal)).toEqual([]);
    expect(adds).toBe(2);
    await saveEntries(saves);
    expect(updated).toEqual(["saved", "saved"]);
  });

  it("opens only the entries the profile has", async () => {
    setBody(
      `<h3>My Experience</h3>${workdaySection("Work Experience")}${workdaySection("Education", 1)}` +
        `${workdaySection("Certifications")}${workdaySection("Languages")}<h4>Resume/CV</h4><button>Select files</button>`,
    );
    const clicks = wireAdds();
    await addEntries({ ...none, experience: 2, education: 1, languages: 1 }, new AbortController().signal);
    expect([entries("Work Experience"), entries("Education"), entries("Certifications"), entries("Languages")]).toEqual(
      [2, 1, 0, 1],
    );
    expect(clicks).toEqual({ "Work Experience": 2, Languages: 1 });
  });

  it("labels each new entry's fields with its numbered section", async () => {
    setBody(workdaySection("Work Experience"));
    wireAdds();
    await addEntries({ ...none, experience: 2 }, new AbortController().signal);
    expect(scan(newScanState()).handles.map((h) => h.desc.section)).toEqual(["Work Experience 1", "Work Experience 2"]);
  });

  it("counts rows numbered first, with Delete links, and adds only the missing ones", async () => {
    // SuccessFactors: "1. Language Skills" with a Delete link; each resumed run counted no rows and added another.
    const row = (n: number) => `<div><h4>${n}. Language Skills</h4><a href="#" role="link">Delete</a></div>`;
    setBody(`<section><h3>Language Skills</h3><button id="add">Add</button>${row(1)}<div id="rows"></div></section>`);
    let added = 1;
    document
      .getElementById("add")!
      .addEventListener("click", () => document.getElementById("rows")!.insertAdjacentHTML("beforeend", row(++added)));
    await addEntries({ ...none, languages: 2 }, new AbortController().signal);
    expect(added).toBe(2);
    await addEntries({ ...none, languages: 2 }, new AbortController().signal); // a resumed run adds none
    expect(added).toBe(2);
  });

  it("counts rows by their icon Delete named through aria-labelledby (SuccessFactors' classic profile)", async () => {
    const row = (n: number, lang: string) =>
      `<div><div id="d${n}" class="displayNone">Delete</div><div class="sr-only">Entry ${n}</div>
        <h4><span id="t${n}">${lang}</span></h4><a role="button" aria-labelledby="d${n} t${n}" class="sapIcon"></a>
        <label for="l${n}">Language</label><input id="l${n}" value="${lang}"></div>`;
    setBody(`<section><h3>Language Skills</h3><a role="button" id="add">+ Add Another</a>
      ${row(1, "English")}${row(2, "Mandarin")}</section>`);
    let clicks = 0;
    document.getElementById("add")!.addEventListener("click", () => clicks++);
    await addEntries({ ...none, languages: 2 }, new AbortController().signal);
    expect(clicks).toBe(0);
  });

  it("deletes the one row around a field, never a row holding several Deletes", async () => {
    const row = (n: number, lang: string) =>
      `<div id="r${n}"><div id="d${n}" class="displayNone">Delete</div><h4><span id="t${n}">${lang}</span></h4>
        <a role="button" aria-labelledby="d${n} t${n}"></a><label for="l${n}">Language</label><input id="l${n}"></div>`;
    setBody(`<section><h3>Language Skills</h3>${row(1, "English")}${row(2, "Mandarin")}</section>`);
    for (const a of document.querySelectorAll("a"))
      a.addEventListener("click", () => a.closest("div[id^=r]")!.remove());
    expect(await removeEntryOf(document.getElementById("l2")!)).toBe(true);
    expect([...document.querySelectorAll("input")].map((i) => i.id)).toEqual(["l1"]);
    setBody(`<div><a role="button">Delete</a><a role="button">Delete</a><input id="x"></div>`);
    expect(await removeEntryOf(document.getElementById("x")!)).toBe(false);
  });

  it("adds to a section that already has entries", async () => {
    setBody(workdaySection("Education", 1));
    wireAdds();
    await addEntries({ ...none, education: 3 }, new AbortController().signal);
    expect(entries("Education")).toBe(3);
  });

  it("does nothing when the profile has no entries", async () => {
    setBody(workdaySection("Work Experience"));
    const clicks = wireAdds();
    await addEntries(none, new AbortController().signal);
    expect(clicks).toEqual({});
  });

  it("never repeats an Add click that added nothing countable", async () => {
    setBody(`<form><h4>Work Experience</h4><button type="button" id="b">Add</button></form>`);
    let clicks = 0;
    document.getElementById("b")!.addEventListener("click", () => clicks++);
    await addEntries({ ...none, experience: 3 }, new AbortController().signal);
    expect(clicks).toBe(1);
  });

  it("never clicks an Add button that would submit its form", async () => {
    setBody(`<form><h4>Work Experience</h4><button id="b">Add</button></form>`);
    let clicks = 0;
    document.getElementById("b")!.addEventListener("click", () => clicks++);
    await addEntries({ ...none, experience: 1 }, new AbortController().signal);
    expect(clicks).toBe(0);
  });

  it("ignores Add buttons of unrelated sections", async () => {
    setBody(
      `<form><h4>Skills</h4><button type="button" id="b">Add</button><h4>Work Experience</h4><button type="button" id="f">Add file</button></form>`,
    );
    let clicks = 0;
    for (const b of document.querySelectorAll("button")) b.addEventListener("click", () => clicks++);
    await addEntries({ ...none, experience: 1 }, new AbortController().signal);
    expect(clicks).toBe(0);
  });
});

// SuccessFactors: every section but the first collapsed (display:none, Add button included) behind a type=submit
// toggle in its <h2>; Add (a div[role=button] behind an icon-font glyph) appends a row with its own Remove.
describe("expandSections", () => {
  function successFactors() {
    const section = (title: string, body: string) =>
      `<div><h2><button aria-expanded="false">${title}</button></h2><div style="display:none">${body}</div></div>`;
    setBody(
      `<form>${section("Profile Information", "<label>First Name <input></label>")}` +
        `${section("Work Experience", `<div role="button" id="add"><span role="presentation">\uE1F6</span> Add</div>`)}` +
        `${section("Benefits", "<p>Free lunch</p>")}</form>`,
    );
    const opened: string[] = [];
    for (const t of document.querySelectorAll<HTMLButtonElement>("h2 button"))
      t.addEventListener("click", (e) => {
        e.preventDefault();
        opened.push(t.textContent!);
        t.setAttribute("aria-expanded", "true");
        t.parentElement!.nextElementSibling!.removeAttribute("style");
      });
    const add = document.getElementById("add")!;
    add.addEventListener("click", () =>
      add.insertAdjacentHTML("beforebegin", `<div><input><div role="button">Remove</div></div>`),
    );
    return opened;
  }

  it("opens the collapsed sections holding fields, then adds entries to them", async () => {
    const opened = successFactors();
    await expandSections(new AbortController().signal);
    await addEntries({ ...none, experience: 2 }, new AbortController().signal);
    expect(opened).toEqual(["Profile Information", "Work Experience"]);
    expect(scan(newScanState()).handles.map((h) => h.desc.label)).toHaveLength(3);
  });
});

// SmartRecruiters: shadow-DOM buttons and headings whose text comes through <slot>s; each Add opens an editor beside
// the heading's wrapper with its own Save (type=button); Save turns it into a card with "Delete experience …".
function srButton(host: Element, text: string, onClick: () => void) {
  const b = host.attachShadow({ mode: "open" });
  b.innerHTML = `<button type="button"><slot></slot></button>`;
  host.textContent = text;
  b.querySelector("button")!.addEventListener("click", onClick);
}
function smartRecruiters() {
  setBody(`<form><section id="exp"><div><h3>Experience</h3><x-btn id="add"></x-btn></div><div id="list"></div></section>
    <section><h3>Message to the Hiring Team</h3><textarea></textarea></section>
    <x-btn id="next"></x-btn><button>Save and continue</button></form>`);
  const list = document.getElementById("list")!;
  const saved: string[] = [];
  srButton(document.getElementById("add")!, "Add", () => {
    const editor = document.createElement("div");
    editor.innerHTML = `<label>Title <input class="title"></label><x-btn class="cancel"></x-btn><x-btn class="save"></x-btn>`;
    list.append(editor);
    srButton(editor.querySelector(".cancel")!, "Cancel", () => editor.remove());
    srButton(editor.querySelector(".save")!, "Save", () => {
      const title = editor.querySelector<HTMLInputElement>(".title")!.value;
      saved.push(title);
      editor.outerHTML = `<div><b>${title}</b><button aria-label="Delete experience ${title}"></button></div>`;
    });
  });
  let next = 0;
  srButton(document.getElementById("next")!, "Next", () => next++);
  return { saved, nexts: () => next };
}

describe("entry editors with their own Save (SmartRecruiters)", () => {
  it("opens one editor per profile entry, saves only those, and never presses Next", async () => {
    const sr = smartRecruiters();
    const saves = await addEntries({ ...none, experience: 2 }, new AbortController().signal);
    expect(saves).toHaveLength(2);
    const titles = [...document.querySelectorAll<HTMLInputElement>(".title")];
    titles[0].value = "Software Engineer Intern";
    titles[1].value = "Lab Assistant Intern";
    // The two editors share one heading: their fields are numbered as separate entries for the AI.
    expect(
      scan(newScanState())
        .handles.filter((h) => h.desc.label === "Title")
        .map((h) => h.desc.section),
    ).toEqual(["Experience 1", "Experience 2"]);
    await saveEntries(saves);
    expect(sr.saved).toEqual(["Software Engineer Intern", "Lab Assistant Intern"]);
    expect(sr.nexts()).toBe(0);
    // A second fill finds the saved entries and adds no more.
    expect(await addEntries({ ...none, experience: 2 }, new AbortController().signal)).toEqual([]);
    expect(document.querySelectorAll(".title")).toHaveLength(0);
  });
});

/**
 * Oracle's "Work and education" timeline: while an entry is open its buttons and the entries saved are hidden, and its
 * editor's save reads like the button that opened it, typeless though the whole application is one form.
 */
function oracle({ shown = true, valid = true } = {}) {
  setBody(`<form id="application" method="post"><input aria-label="City"><h3>Work and Education</h3><div class="timeline-container">
    <div class="actions"><button type="button">Add Experience</button><button type="button">Add Education</button></div>
    <div class="timeline"></div><div class="editor"></div></div><button type="button">Submit</button></form>`);
  const [form, actions, timeline, editor] = ["form", ".actions", ".timeline", ".editor"].map((q) =>
    document.querySelector<HTMLElement>(q)!,
  );
  const saved: string[] = [];
  let sent = 0;
  form.addEventListener("submit", (e) => (e.defaultPrevented ? 0 : sent++));
  actions.querySelectorAll("button").forEach((add, i) =>
    add.addEventListener("click", () => {
      actions.hidden = timeline.hidden = true;
      editor.innerHTML = `<div><label>${i ? "School" : "Employer Name"} <input></label></div>
        <div class="footer"><button class="cancel">Cancel</button><button class="save">${add.textContent}</button></div>`;
      editor.querySelector(".save")!.addEventListener("click", () => {
        if (!valid) return;
        saved.push(add.textContent!);
        editor.innerHTML = "";
        actions.hidden = timeline.hidden = false;
        // Drawn once checked, with an Edit and a Remove only while pointed at.
        setTimeout(() => {
          if (shown)
            timeline.insertAdjacentHTML(
              "beforeend",
              `<div class="beautiful-timeline-item beautiful-timeline-item--${i ? "educations" : "experiences"}__${saved.length}"
                data-profile-item-tile="true" role="group">Entry</div>`,
            );
        }, 300);
      });
    }),
  );
  return { saved, sent: () => sent };
}
/** The fill's passes: open what's missing, save it, and again while more is wanted. */
async function passes(want: EntryCounts) {
  const places: unknown[] = [];
  for (let i = 0; i < 10; i++) {
    const saves = await addEntries(want, new AbortController().signal);
    places.push(...saves.map(() => editorEntry(document.querySelector("label input")!)?.n));
    if (!moreEntries(want, await saveEntries(saves))) break;
  }
  return places;
}

describe("an entry's save worded as the button that opened it (Oracle)", () => {
  it("saves each entry, its kinds in turn, and never sends the application's form", async () => {
    const { saved, sent } = oracle();
    const want = { ...none, experience: 2, education: 1 };
    expect(await passes(want)).toEqual([1, 2, 1]); // which job or degree each is for
    expect(saved).toEqual(["Add Experience", "Add Experience", "Add Education"]);
    expect(sent()).toBe(0);
    // A later pass over the same page adds none, nor may the AI review.
    await passes(want);
    expect(saved).toHaveLength(3);
    const [add, , send] = document.querySelectorAll("button");
    expect([addsToTimeline(add), addsToTimeline(send)]).toEqual([true, false]);
  }, 15_000);

  it("saves entries listed as tiles, one at a time", async () => {
    setBody(`<form><h3>Languages</h3><div class="item"><ul></ul>
      <div class="add"><button type="button">Add Language</button></div><div class="content"></div></div></form>`);
    const [tiles, add, content] = ["ul", ".add", ".content"].map((q) => document.querySelector<HTMLElement>(q)!);
    let n = 0;
    add.firstElementChild!.addEventListener("click", () => {
      add.hidden = true;
      content.innerHTML = `<label>Language <input></label><div class="footer"><button>Cancel</button><button>Add Language</button></div>`;
      content.querySelectorAll("button")[1].addEventListener("click", () => {
        tiles.insertAdjacentHTML(
          "beforeend",
          `<li>Language ${++n}<button type="button" aria-label="Delete"></button></li>`,
        );
        content.innerHTML = "";
        add.hidden = false;
      });
    });
    await passes({ ...none, languages: 2 });
    await passes({ ...none, languages: 2 });
    expect(n).toBe(2);
  }, 15_000);

  it("waits for a timeline still being drawn before it counts", async () => {
    const { saved } = oracle();
    const timeline = document.querySelector(".timeline")!;
    setTimeout(() => {
      timeline.innerHTML = `<div class="beautiful-timeline-item beautiful-timeline-item--experiences__1">Entry</div>`;
    }, 600);
    await passes({ ...none, experience: 1 });
    expect(saved).toEqual([]);
  });

  it("adds no entry twice where the page doesn't show the one saved", async () => {
    history.replaceState(null, "", "/unshown");
    const { saved } = oracle({ shown: false });
    await passes({ ...none, experience: 2 });
    await passes({ ...none, experience: 2 });
    expect(saved).toEqual(["Add Experience"]);
    history.replaceState(null, "", "/");
  }, 15_000);

  it("leaves an entry the page refuses open, to be saved once it is filled", async () => {
    const { saved } = oracle({ valid: false });
    await passes({ ...none, experience: 1 });
    expect(saved).toEqual([]);
    const ours = (box: Element) => !!box.querySelector(".editor input, label input");
    expect(filledEditors(ours).map((b) => b.className)).toEqual(["save"]);
  });

  it("takes no opener beside a page's own Cancel for one", () => {
    setBody(`<form><label>City <input value="x"></label><p><button type="button">Cancel</button>
      <button type="button">Add Experience</button></p></form>`);
    expect(filledEditors(() => true)).toEqual([]);
  });
});

describe("entries the site marks invalid (Oracle's imported profile)", () => {
  it("opens an invalid tile's editor through its Edit, and returns that editor's Save", async () => {
    const tile = (cls: string) =>
      `<article class="apply-flow-profile-item-tile ${cls}"><div role="group" aria-label="Computer Science Massachusetts Institute of Technology">
        <span>Computer Science</span><span>Fields to fix: 1</span><button aria-label="Edit"></button><button aria-label="Delete"></button></div></article>`;
    setBody(`<h2>Education</h2>${tile("apply-flow-profile-item-tile--invalid")}${tile("")}
      <div class="input-row input-row--invalid"><label for="x">City</label><input id="x"><button>Edit</button></div>
      <button>Next</button>`);
    const edited: number[] = [];
    document.querySelectorAll("article").forEach((a, i) =>
      a.querySelector("button")!.addEventListener("click", () => {
        edited.push(i);
        a.insertAdjacentHTML(
          "beforeend",
          `<div><div role="radiogroup" aria-label="Degree"></div><button>Save</button></div>`,
        );
      }),
    );
    let fieldEdits = 0;
    document.querySelector(".input-row button")!.addEventListener("click", () => fieldEdits++);
    const saves = await editInvalidEntries(new AbortController().signal);
    // Only the invalid tile, never a field row or the valid one.
    expect([edited, fieldEdits, saves.map((b) => b.textContent)]).toEqual([[0], 0, ["Save"]]);
    expect(await editInvalidEntries(new AbortController().signal)).toEqual([]);
  });
});

// Breezy: entries named only by placeholders, each with a Delete link; work and education share one section.
const breezyEntry = (job: boolean, company = "") =>
  `<li><input placeholder="${job ? "Company" : "School"}" value="${company}"><input placeholder="${job ? "Title" : "Field of Study"}">` +
  `<span>Start date</span><input type="date" placeholder="Company"><a href="" class="del">Delete</a></li>`;
function breezy(jobs: string[], schools = 1) {
  setBody(`<div class="section"><h3>Work History</h3><ul>${jobs.map((c) => breezyEntry(true, c)).join("")}</ul>
    <a href="">Add Position</a><h3>Education</h3><ul>${Array.from({ length: schools }, () => breezyEntry(false)).join("")}</ul>
    <a href="">Add Education</a></div>`);
  for (const a of document.querySelectorAll<HTMLElement>(".del"))
    a.addEventListener("click", (e) => {
      e.preventDefault();
      a.closest("li")!.remove();
    });
}
const companies = () =>
  [...document.querySelectorAll<HTMLInputElement>("[placeholder=Company]:not([type])")].map((i) => i.value);
const signal = () => new AbortController().signal;

// iCIMS: each entry a fieldset with its own "Experience (n)" legend and, past the first, a Delete that hides it; an
// "Add more (Experience)" follows each.
function icims(n: number) {
  setBody(
    Array.from(
      { length: n },
      (_, i) => `<div><fieldset><legend>Experience (${i + 1})</legend>${
        i ? `<div><a href="javascript:void(0)" role="button" aria-label="Delete Experience (${i + 1})"></a></div>` : ""
      }<label for="e${i}">Employer</label><input id="e${i}" value="Parsed ${i + 1}"></fieldset>
      <div><a href="javascript:void(0)">Add more (Experience)</a></div></div>`,
    ).join(""),
  );
  for (const a of document.querySelectorAll<HTMLElement>("[aria-label^=Delete]"))
    a.addEventListener("click", () => (a.closest("fieldset")!.style.display = "none"));
}

describe("résumé entries a site's parser wrote", () => {
  it("finds each work and education entry by its Delete, numbered per kind", () => {
    breezy(["Checkers", "Acme Labs", "Nelson"]);
    const es = resumeEntries();
    expect(es.map((e) => `${e.kind} ${e.n}`)).toEqual(["experience 1", "experience 2", "experience 3", "education 1"]);
    // Each job is its <li>; the lone school runs to its list, up to the Add link.
    expect(es.map((e) => e.box.tagName)).toEqual(["LI", "LI", "LI", "UL"]);
  });

  it("reads an entry's kind from its labels (Avature), else its Delete's words and number (iCIMS)", () => {
    setBody(`<div><label for="t1">Position Title *</label><input id="t1"><label for="c1">Company *</label><input id="c1">
        <button type="button">REMOVE</button></div>
      <div><label for="t2">Position Title *</label><input id="t2"><label for="c2">Company *</label><input id="c2">
        <button type="button">REMOVE</button></div>
      <button type="button">ADD ANOTHER</button>
      <div><label for="s1">Institution/Program *</label><input id="s1"><button type="button">REMOVE</button></div>
      <button type="button">ADD ANOTHER</button>
      <div><label for="cv">Resume</label><input id="cv" type="file"><button type="button">Remove</button></div>
      <button type="button">Delete File</button>`);
    expect(resumeEntries().map((e) => `${e.kind} ${e.n}`)).toEqual(["experience 1", "experience 2", "education 1"]);
    icims(3);
    const es = resumeEntries();
    expect(es.map((e) => `${e.kind} ${e.n}`)).toEqual(["experience 2", "experience 3"]);
    expect(es.map((e) => e.box.tagName)).toEqual(["FIELDSET", "FIELDSET"]);
  });

  it("deletes the entries past the profile's, latest first, and keeps ours", async () => {
    breezy(["Checkers", "Acme Labs", "Nelson", "StepTracker"], 2);
    const mine = document.querySelectorAll("li")[3];
    await trimEntries({ ...none, experience: 2, education: 1 }, (box) => box === mine, signal());
    expect(companies()).toEqual(["Checkers", "Acme Labs", "StepTracker"]);
    expect(document.querySelectorAll("[placeholder=School]")).toHaveLength(1);
  });

  it("deletes every entry of a kind the profile has none of, and nothing when counts fit", async () => {
    breezy(["Checkers"], 1);
    await trimEntries({ ...none, experience: 1, education: 1 }, () => false, signal());
    expect(companies()).toEqual(["Checkers"]);
    await trimEntries({ ...none, education: 1 }, () => false, signal());
    expect(companies()).toEqual([]);
  });

  it("deletes by the number the page gives each entry, the first having no Delete (iCIMS)", async () => {
    icims(4);
    await trimEntries({ ...none, experience: 2 }, () => false, signal());
    expect([...document.querySelectorAll("fieldset")].map((f) => f.style.display)).toEqual(["", "", "none", "none"]);
  });
});

describe("javascript: links (iCIMS Add More)", () => {
  it("cancels the javascript: URL after the page's onclick ran, only for our clicks", async () => {
    const { dispatching } = await import("../../src/content/fill/events");
    setBody(`<a href="javascript:void(0)"><span>Add More (Education)</span></a><a href="#x">Other</a>`);
    const [js, hash] = document.querySelectorAll("a");
    let seenPrevented: boolean | undefined;
    js.addEventListener("click", (e) => (seenPrevented = e.defaultPrevented));
    const click = (el: Element, ours: boolean) => {
      const ev = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
      if (ours) dispatching(() => el.dispatchEvent(ev));
      else el.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(click(js.querySelector("span")!, true)).toBe(true);
    expect(seenPrevented).toBe(false);
    expect(click(js, false)).toBe(false);
    expect(click(hash, true)).toBe(false);
  });
});
