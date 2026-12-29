import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setBody, stubLayout } from "./dom";
import { newScanState, scan, type FieldHandle } from "../../src/content/scan/fields";
import {
  closeDropdown,
  findOptionsContainer,
  fillDropdown,
  harvestOptions,
  listCombobox,
  openDropdown,
  optionElements,
  searchOptions,
  snapshot,
} from "../../src/content/fill/dropdown";
import { abbreviates, fillTypeahead } from "../../src/content/fill/typeahead";
import { fill } from "../../src/content/fill/engine";
import { realClick } from "../../src/content/fill/events";
import { uploadsSettled } from "../../src/content/fill/events";
import { compatibleDoc, documentFits, dropUntaken, fillFile, findDropzones } from "../../src/content/fill/file";
import { fillRadio, fillText, wakeSelect } from "../../src/content/fill/native";
import { dropdownText, readValue } from "../../src/content/fill/verify";

beforeAll(() => {
  stubLayout();
  // happy-dom rejects the case-insensitive attribute flag ([class*=loading i]) that Chrome supports.
  type Queries = Record<string, (s: string) => unknown>;
  for (const [node, m] of [
    [document.body, "querySelectorAll"],
    [document.body, "matches"],
    [document, "querySelectorAll"],
    [document.createDocumentFragment(), "querySelectorAll"],
  ] as const) {
    let proto = Object.getPrototypeOf(node) as Queries;
    while (!Object.hasOwn(proto, m)) proto = Object.getPrototypeOf(proto) as Queries;
    const orig = proto[m];
    proto[m] = function (this: Node, s: string) {
      return orig.call(this, s.replace(/ i\]/g, "]"));
    };
  }
});
beforeEach(() => setBody(""));

/** Select2-like widget: mousedown opens a popup (linked by aria-controls) holding `rows`. */
function select2(rows: string) {
  setBody(`<div><label>Country</label>
    <span role="combobox" aria-haspopup="true" aria-expanded="false" aria-controls="res">Select…</span></div>
    <ul id="res" role="listbox" hidden></ul>`);
  const t = document.querySelector<HTMLElement>("[role=combobox]")!;
  const ul = document.getElementById("res")!;
  t.addEventListener("mousedown", () => {
    t.setAttribute("aria-expanded", "true");
    ul.hidden = false;
    ul.innerHTML = rows;
  });
  t.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    t.setAttribute("aria-expanded", "false");
    ul.hidden = true;
  });
  return { h: scan(newScanState()).handles[0], ul };
}

describe("remote dropdowns (Select2 AJAX)", () => {
  it("an opened list that settles empty gives up without the slow fallback", async () => {
    const { h, ul } = select2(`<li role="option" class="select2-results__message">No results found</li>`);
    const t0 = Date.now();
    expect(await openDropdown(h)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(700);
    expect(ul.hidden).toBe(true);
  });

  it("does not read react-select's notice in an empty listbox as an option", async () => {
    const { h, ul } = select2(`<div class="select__menu-notice select__menu-notice--no-options">Start typing...</div>`);
    expect(await openDropdown(h)).toBeNull();
    expect(ul.hidden).toBe(true);
  });

  it("a short harvest skips a list that is still loading more pages", async () => {
    const { h } = select2(
      `<li role="option">Albania</li><li role="option">Algeria</li><li role="option">Loading more results…</li>`,
    );
    expect(await harvestOptions(h, 400)).toBeNull();
    expect(await harvestOptions(h)).toEqual(["Albania", "Algeria"]);
  });

  it("doesn't take the first page a site adds to its hidden select for the whole list (IBM)", async () => {
    setBody(`<div><label>Study</label><select name="study" hidden><option value=""></option></select>
      <span role="combobox" aria-haspopup="true" aria-expanded="false" aria-controls="res">Select an option</span></div>
      <ul id="res" role="listbox" hidden></ul>`);
    const [ul, select] = [document.getElementById("res")!, document.querySelector("select")!];
    const t = document.querySelector<HTMLElement>("[role=combobox]")!;
    t.addEventListener("mousedown", () => {
      ul.hidden = false;
      ul.innerHTML = `<li role="option">OTHER</li><li role="option">Accounting</li><li role="option">Loading more results…</li>`;
      select.innerHTML = `<option value=""></option><option>OTHER</option><option>Accounting</option>`;
    });
    t.addEventListener("keydown", (e) => e.key === "Escape" && (ul.hidden = true));
    const state = newScanState();
    const h = scan(state).handles.find((x) => x.desc.kind === "dropdown")!;
    expect(h.desc.optionsKnown).toBe(false);
    expect(await harvestOptions(h, 400)).toBeNull();
    const again = scan(state).handles.find((x) => x.desc.kind === "dropdown")!;
    expect([again.desc.optionsKnown, again.desc.options]).toEqual([false, undefined]);
    // Redrawn once the site has the pick.
    select.replaceWith(select.cloneNode(true));
    const redrawn = scan(state).handles.find((x) => x.desc.kind === "dropdown")!;
    expect([redrawn.desc.optionsKnown, redrawn.desc.options]).toEqual([false, undefined]);
  });

  it("waits for the next page while the list says it is loading more (IBM)", async () => {
    const { h, ul } = select2(
      `<li role="option">OTHER</li><li role="option">Accounting</li><li role="option">Loading more results…</li>`,
    );
    ul.style.overflowY = "auto";
    Object.defineProperties(ul, {
      clientHeight: { value: 60 },
      scrollHeight: { get: () => ul.children.length * 30 },
    });
    let asked = false;
    ul.addEventListener("scroll", () => {
      if (asked) return;
      asked = true;
      setTimeout(() => {
        ul.lastElementChild!.remove();
        ul.insertAdjacentHTML("beforeend", `<li role="option">Computer Science</li><li role="option">Design</li>`);
      }, 1200);
    });
    expect(await harvestOptions(h, 3000)).toEqual(["OTHER", "Accounting", "Computer Science", "Design"]);
  });

  it("a dropdown search with no suggestions flags and clears the search box instead of keeping the typed text", async () => {
    setBody(`<div><label>Skills</label><span role="combobox" aria-haspopup="true" aria-expanded="false">
      <input type="search" class="select2-search__field"></span></div>`);
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Python programming", "Python programming", async () => null);
    expect(r.outcome).toBe("flag");
    expect(h.searchInput!.value).toBe("");
  });

  it("picks from a list kept as a tree (HiBob)", async () => {
    setBody(`<label id="l">Country</label><div role="button" id="t" aria-haspopup="true" aria-expanded="false"
      aria-labelledby="l" tabindex="0"><span id="v"></span></div><div id="overlay"></div>`);
    const h = scan(newScanState()).handles[0];
    h.el.addEventListener("click", () => {
      document.getElementById("overlay")!.innerHTML =
        `<input type="search" role="combobox" aria-controls="tree"><div role="tree" id="tree">${["Brazil", "Canada"].map((c) => `<div role="treeitem" aria-selected="false">${c}</div>`).join("")}</div>`;
      for (const o of document.querySelectorAll("[role=treeitem]"))
        o.addEventListener("click", () => {
          document.getElementById("v")!.textContent = o.textContent;
          document.getElementById("overlay")!.innerHTML = "";
        });
    });
    expect(await fillDropdown(h, ["Canada"])).toMatchObject({ outcome: "ok" });
    expect(document.getElementById("v")!.textContent).toBe("Canada");
  });

  it("changes a select that opens on the down arrow alone, its list's rows plain list items (Paylocity)", async () => {
    setBody(`<div id="wrap"><label for="c"><span>Country</span><div id="box" class="pcty-input-select-full-container"
      aria-expanded="false" aria-haspopup="listbox" aria-owns="rows" required><div><div id="shown">United States</div>
      <div><input aria-autocomplete="list" id="c" required type="text"></div></div></div></label></div>`);
    const [box, shown, input] = ["box", "shown", "c"].map((id) => document.getElementById(id)!) as [
      HTMLElement,
      HTMLElement,
      HTMLInputElement,
    ];
    const close = () => (document.getElementById("rows")?.remove(), box.setAttribute("aria-expanded", "false"));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
      if (e.key !== "ArrowDown" || document.getElementById("rows")) return;
      box.setAttribute("aria-expanded", "true");
      const list = document.createElement("div");
      list.id = "rows";
      list.setAttribute("role", "list");
      list.innerHTML = ["Brazil", "Canada", "United States"].map((t) => `<div role="listitem">${t}</div>`).join("");
      for (const row of list.children)
        row.addEventListener("click", () => {
          shown.textContent = "";
          input.value = row.textContent!;
          close();
        });
      box.append(list);
    });
    const [h] = scan(newScanState()).handles;
    expect(h.desc).toMatchObject({ kind: "dropdown", label: "Country", required: true });
    expect(await harvestOptions(h)).toEqual(["Brazil", "Canada", "United States"]);
    expect((await fillDropdown(h, ["Canada"])).outcome).toBe("ok");
    expect(readValue(h)).toBe("Canada");
  });

  it("enters a full date in a combobox that opens a calendar (Eightfold), which empties a month alone", async () => {
    setBody(`<label for="d">Job Start Date</label>
      <input id="d" role="combobox" aria-haspopup="dialog" aria-expanded="false" placeholder="Select date">`);
    const h = scan(newScanState()).handles[0];
    const input = h.el as HTMLInputElement;
    let kept = "";
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && /^\d{4}-\d\d-\d\d$/.test(input.value)) kept = input.value = "01 Jan 2026";
    });
    input.addEventListener("blur", () => (input.value = kept));
    expect(await fillTypeahead(h, "01/2026", "01/2026", async () => null)).toMatchObject({
      outcome: "ok",
      shown: "01 Jan 2026",
    });
  });

  it("takes a pick shown as a chip beside a multi-pick box that keeps the typed text (Oracle), clicking it once", async () => {
    setBody(`<div role="region"><label for="loc">Preferred Location</label><div>
      <input id="loc" name="preferredLocations" role="combobox" aria-autocomplete="list" aria-haspopup="listbox"
        aria-controls="loc-listbox" aria-expanded="false"><ul id="loc-listbox" role="listbox"></ul></div>
      <ul class="pills"></ul></div>`);
    const h = scan(newScanState()).handles.find((x) => x.desc.label === "Preferred Location")!;
    const input = h.el as HTMLInputElement;
    const list = document.getElementById("loc-listbox")!;
    const office = "CAN Toronto (121 Bloor Street East)";
    let clicks = 0;
    input.addEventListener("input", () => {
      input.setAttribute("aria-expanded", "true");
      list.innerHTML = office.toLowerCase().startsWith(input.value.toLowerCase())
        ? `<li role="option">${office}</li>`
        : "";
      list.querySelector("li")?.addEventListener("click", () => {
        clicks++;
        // A click toggles the chip; the typed text stays in the box.
        const pills = document.querySelector(".pills")!;
        pills.innerHTML = pills.innerHTML ? "" : `<li>${office}</li>`;
      });
    });
    const r = await fillTypeahead(h, "CAN Toronto", office, async () => null);
    expect(r).toMatchObject({ outcome: "ok", shown: office });
    expect([clicks, document.querySelector(".pills")!.textContent]).toEqual([1, office]);
  });

  it("enters typed text in a suggest box whose list it can't read, which clears uncommitted text on leaving", async () => {
    // A suggest box with no list it can read: Enter or a pick commits, and leaving the box clears anything else.
    setBody(
      `<div><label for="st">State/Province</label><input id="st" role="combobox" aria-autocomplete="both"></div>`,
    );
    const h = scan(newScanState()).handles[0];
    const input = h.el as HTMLInputElement;
    let committed = "";
    input.addEventListener("keydown", (e) => e.key === "Enter" && (committed = input.value));
    input.addEventListener("blur", () => (input.value = committed));
    const r = await fillTypeahead(h, "British Columbia", "British Columbia", async () => null);
    expect(r).toMatchObject({ outcome: "ok", shown: "British Columbia" });
    expect(input.value).toBe("British Columbia");
  });

  it("reads and picks a UI5 box's suggestions, and the AI picks from its whole list when the answer lists none", async () => {
    // SuccessFactors' new application: <ui5-input show-suggestions>, its box in a shadow root, suggestions light-DOM
    // children worded by a `text` attribute while typed in, the whole list from its arrow button (slot=icon).
    const FACULTIES = ["Bachelor of Applied Science", "Bachelor of Arts", "Bachelor of Science", "Master of Science"];
    setBody(
      `<div id="host" show-suggestions accessible-name="Faculty of Study?"><ui5-button-x slot="icon" ui5-button></ui5-button-x></div>`,
    );
    const host = document.getElementById("host")!;
    const input = host.attachShadow({ mode: "open" }).appendChild(document.createElement("input"));
    input.setAttribute("role", "combobox");
    let picked = "";
    const show = (texts: string[]) => {
      host.querySelectorAll("[ui5-suggestion-item]").forEach((n) => n.remove());
      for (const t of texts) {
        const item = host.appendChild(document.createElement("ui5-suggestion-item-x"));
        item.setAttribute("ui5-suggestion-item", "");
        item.setAttribute("text", t);
        item.addEventListener("click", () => (input.value = picked = t));
      }
    };
    input.addEventListener("input", () =>
      show(input.value ? FACULTIES.filter((f) => f.toLowerCase().includes(input.value.toLowerCase())) : []),
    );
    host.querySelector("[slot=icon]")!.addEventListener("click", () => show(FACULTIES));
    input.addEventListener("blur", () => (input.value = picked)); // anything not picked is dropped
    const h = {
      id: "f1",
      desc: { id: "f1", kind: "typeahead", label: "Faculty of Study?", required: true },
      el: input,
      container: host,
      prefilled: false,
      sensitive: false,
      consent: false,
    } as unknown as FieldHandle;
    // Its whole list reads up front, from its arrow, so the answer is chosen from real options.
    expect(await harvestOptions(h)).toEqual(FACULTIES);
    // Typed, its suggestions are read and the matching one picked.
    expect(await fillTypeahead(h, "Science", "Bachelor of Science", async () => null)).toMatchObject({
      outcome: "ok",
      shown: "Bachelor of Science",
    });
    // An answer none lists: the AI chooses from the whole list.
    picked = input.value = "";
    let offered: string[] = [];
    const r = await fillTypeahead(h, "Computer Science", "Computer Science", async (o) => {
      offered = o;
      return o.indexOf("Bachelor of Science");
    });
    expect(offered).toEqual(FACULTIES);
    expect(r).toMatchObject({ outcome: "ok", shown: "Bachelor of Science" });
    expect(input.value).toBe("Bachelor of Science");
  });

  it("offers the full list of a nested combobox when its exact-date search finds no options", async () => {
    setBody(`<div id="widget"></div><ul role="listbox"><li role="option">Unrelated</li></ul>`);
    const widget = document.getElementById("widget")!;
    const root = widget.attachShadow({ mode: "open" });
    root.innerHTML = `<div id="host"></div><ul id="choices" role="listbox" hidden></ul>`;
    const inner = root.getElementById("host")!.attachShadow({ mode: "open" });
    inner.innerHTML = `<input role="combobox" aria-label="Expected graduation" aria-autocomplete="list"
      aria-controls="choices" aria-expanded="false">`;
    const input = inner.querySelector("input")!;
    const choices = root.getElementById("choices")!;
    const options = ["May–August 2027", "2028 or later"];
    let selected = "";
    input.addEventListener("input", () => {
      choices.hidden = true;
      input.setAttribute("aria-expanded", "false");
    });
    input.addEventListener("blur", () => (input.value = selected));
    input.addEventListener("click", () => {
      choices.hidden = false;
      input.setAttribute("aria-expanded", "true");
      choices.replaceChildren(
        ...options.map((text) => {
          const option = document.createElement("li");
          option.setAttribute("role", "option");
          option.textContent = text;
          option.addEventListener("click", () => {
            input.value = selected = text;
            input.setAttribute("aria-expanded", "false");
            choices.hidden = true;
          });
          return option;
        }),
      );
    });
    const field = scan(newScanState()).handles.find((h) => h.el === input)!;
    const choose = vi.fn(async (labels: string[]) => labels.indexOf("2028 or later"));
    expect(await fillTypeahead(field, "May 2028", "May 2028", choose)).toMatchObject({
      outcome: "ok",
      shown: "2028 or later",
    });
    expect(choose).toHaveBeenCalledExactlyOnceWith(options);
  });

  it("sees a multi-pick's tag inside its component, and never picks it off again (SmartRecruiters)", async () => {
    setBody(`<x-multi aria-label="Preferred language"></x-multi>`);
    const root = document.querySelector("x-multi")!.attachShadow({ mode: "open" });
    root.innerHTML = `<div class="tags"></div><input role="combobox" aria-label="Preferred language" aria-controls="m"
      aria-expanded="false"><div id="m" role="listbox" hidden><div role="option">Anglais / English</div></div>`;
    const [tags, input, menu] = [root.querySelector(".tags")!, root.querySelector("input")!, root.getElementById("m")!];
    input.addEventListener("input", () => {
      menu.hidden = !input.value;
      input.setAttribute("aria-expanded", String(!!input.value));
    });
    let clicks = 0;
    menu.addEventListener("click", () => {
      tags.innerHTML =
        ++clicks % 2 ? `<div class="c-spl-tag" aria-label="Anglais / English">Anglais / English ✕</div>` : "";
      input.value = "";
      menu.hidden = true;
    });
    const h = scan(newScanState()).handles.find((x) => x.el === input)!;
    for (let round = 0; round < 2; round++)
      expect(await fillTypeahead(h, "English", "Anglais / English", async () => 0)).toMatchObject({ outcome: "ok" });
    expect(clicks).toBe(1);
    expect(readValue(h)).toBe("Anglais / English");
    // A part of a pick's word is another answer ("Java" beside "JavaScript").
    expect(await fillTypeahead(h, "Eng", "Eng", async () => null)).toMatchObject({ outcome: "flag" });
  });

  it.each([
    ["There were no results", "SuccessFactors' proficiency"],
    ["Aucun résultat trouvé", "SmartRecruiters in French"],
  ])("reads the whole list when the typed answer finds '%s' (%s)", async (none) => {
    // Its list opens in an overlay its box doesn't name; a status region beside the box says what the search found.
    setBody(`<div><label for="p">Speaking Proficiency</label><div class="sr-only" role="status" id="st"></div>
      <input id="p" role="combobox" aria-controls="p_list" aria-expanded="false" autocomplete="off"></div>
      <div id="menu" class="globalMenu" hidden></div>`);
    const input = document.querySelector("input")!;
    const menu = document.getElementById("menu")!;
    const status = document.getElementById("st")!;
    const LEVELS = ["No Selection", "Beginner", "Fluent", "Intermediate"];
    let picked = "";
    const show = (texts: string[]) => {
      menu.hidden = false;
      input.setAttribute("aria-expanded", "true");
      status.textContent = texts.length ? `${texts.length} results` : none;
      menu.innerHTML = texts.length
        ? texts.map((t) => `<a role="menuitem" class="globalMenuItem">${t}</a>`).join("")
        : `<div role="alert" class="no-results globalMenuItem">${none}</div>`;
      for (const a of menu.querySelectorAll("a"))
        a.addEventListener("click", () => ((input.value = picked = a.textContent!), (menu.hidden = true)));
    };
    input.addEventListener("input", () =>
      show(LEVELS.filter((l) => l.toLowerCase().startsWith(input.value.toLowerCase()))),
    );
    input.addEventListener("click", () => !input.value && show(LEVELS));
    const h = scan(newScanState()).handles.find((x) => x.el === input)!;
    const choose = vi.fn(async () => null);
    expect(await fillTypeahead(h, "Native", "Native", choose)).toMatchObject({ outcome: "ok", shown: "Fluent" });
    expect([picked, choose.mock.calls.length]).toEqual(["Fluent", 0]);
  });

  it("tells a picklist with its own list button from a search box (SuccessFactors)", () => {
    setBody(`<div><label for="g">What is your gender?</label><div><input id="g" role="combobox" aria-label="What is your gender?"
      aria-controls="gl"><button type="button" aria-label="What is your gender?"></button></div></div>
      <div><label for="c">City</label><div><input id="c" role="combobox" aria-label="City"><button>Clear</button></div></div>`);
    const [g, c] = scan(newScanState()).handles;
    expect([listCombobox(g), listCombobox(c)]).toEqual([true, false]);
    // Oracle's: read as a search box, its question was answered blind as "May 2026", none of its choices.
    setBody(`<label for="o">What is your availability for a term start?</label><div><div><input id="o" role="combobox"
      aria-controls="ol"></div><div><button type="button" aria-controls="ol"
      aria-label="Open the drop-down list for What is your availability for a term start?."></button></div></div>`);
    expect(listCombobox(scan(newScanState()).handles[0])).toBe(true);
  });

  it("leaves no answer behind in a picklist only opened to be read (SuccessFactors)", async () => {
    setBody(`<label for="p">Present Employer</label><div><input id="p" role="combobox" aria-label="Present Employer"
      aria-controls="l" aria-expanded="false"><button type="button" aria-label="Present Employer"></button></div>
      <ul id="l" role="listbox" style="display:none"><li role="option">current</li><li role="option">prior</li></ul>`);
    const input = document.querySelector("input")!;
    const list = document.getElementById("l")!;
    const show = (on: boolean) => {
      list.style.display = on ? "block" : "none";
      input.setAttribute("aria-expanded", String(on));
    };
    input.addEventListener("click", () => show(true));
    document.querySelector("button")!.addEventListener("click", () => show(true));
    input.addEventListener("keydown", (e) => e.key === "Escape" && show(false));
    // As the site does: what the box shows is the answer once focus leaves it, unless its list is still open.
    const saved: string[] = [];
    input.addEventListener("blur", () => list.style.display === "none" && saved.push(input.value));
    const h = scan(newScanState()).handles[0];
    expect(await harvestOptions(h)).toEqual(["current", "prior"]);
    input.blur();
    expect(saved).toEqual([]);
    expect(list.style.display).toBe("none");
  });

  it("never reads another picklist's re-rendered list as this one's suggestions (SuccessFactors)", async () => {
    // Both boxes in one table, as SuccessFactors lays out a language row's fields.
    setBody(`<table><tr><td><label for="a">Language</label></td><td><input id="a" role="combobox" aria-controls="la"></td></tr>
      <tr><td><label for="b">Speaking Proficiency</label></td><td><input id="b" role="combobox" aria-controls="lb"></td></tr>
      </table><ul id="la" role="listbox" hidden></ul>`);
    const [, b] = scan(newScanState()).handles;
    b.container = document.querySelector("table")!; // as wide as SuccessFactors' field boxes read
    const before = snapshot();
    const la = document.getElementById("la")!;
    la.innerHTML = `<li role="option">English</li><li role="option">French</li>`;
    la.hidden = false;
    b.el.focus();
    expect(findOptionsContainer(b, before)).toBeNull();
  });

  it("a remote search dropdown picks the AI's choice even if the list closed while it chose, and verifies the pick", async () => {
    // react-select (Greenhouse location): typing lists suggestions; a pick shows in the control and empties the input.
    setBody(`<div><label>Location (City)</label><div class="select__control"><div class="select__value"></div>
      <input role="combobox" aria-haspopup="true" aria-expanded="false" aria-controls="menu"></div></div>
      <div id="menu" role="listbox" hidden></div>`);
    const h = scan(newScanState()).handles[0];
    const menu = document.getElementById("menu")!;
    const input = h.searchInput!;
    input.addEventListener("input", () => {
      menu.hidden = false;
      menu.innerHTML = `<div role="option">Vancouver, British Columbia, Canada</div><div role="option">Vancouver, Washington, United States</div>`;
    });
    // Delegated like React's handlers: a click on a detached option reaches nothing.
    menu.addEventListener("click", (e) => {
      if (!menu.contains(e.target as Node)) return; // happy-dom still bubbles from detached nodes
      h.el.querySelector(".select__value")!.textContent = (e.target as Element).textContent;
      input.value = "";
      menu.hidden = true;
    });
    // Another fill takes focus while the AI chooses: the list closes and its options are gone.
    const close = () => ((menu.hidden = true), (menu.innerHTML = ""));
    const r = await fillTypeahead(h, "Vancouver", "Vancouver", async () => (close(), 0));
    expect(r).toEqual({ outcome: "ok", shown: "Vancouver, British Columbia, Canada" });
    expect(h.el.textContent!.trim()).toBe("Vancouver, British Columbia, Canada");
  });

  it("a Workday prompt reads as empty, opens from its search box, searches on Enter and picks via the row label", async () => {
    // Another field's chips (Skills) are a listbox too; they must not be mistaken for this prompt's results.
    setBody(`<ul role="listbox" aria-label="Skills"><li role="option">Python</li></ul>
      <div><label for="fos">Field of Study</label><div data-automation-id="multiSelectContainer" tabindex="-1">
        <div data-automation-id="multiselectInputContainer">
          <input id="fos" placeholder="Search" enterkeyhint="search" aria-describedby="fos-sr">
          <div id="fos-sr" aria-hidden="true">0 items selected</div></div></div></div>`);
    const h = scan(newScanState()).handles.find((x) => x.desc.label === "Field of Study")!;
    expect(h.desc.kind).toBe("dropdown");
    expect(h.prefilled).toBe(false);
    expect(h.desc.currentValue).toBeUndefined();

    const all = ["Accounting", "Acting", "Computer Engineering", "Computer Science"];
    const input = h.searchInput!;
    let popup: HTMLElement | null = null;
    const show = (rows: string[]) => {
      popup?.remove();
      popup = document.createElement("div");
      popup.setAttribute("role", "listbox");
      popup.innerHTML = rows
        .map(
          (t) =>
            `<div role="option" aria-setsize="${rows.length}"><div data-automation-id="promptOption">${t}</div></div>`,
        )
        .join("");
      document.body.append(popup);
    };
    // Only the search box opens it; only the row's label takes a pick; Enter re-renders the popup with the hits.
    input.addEventListener("click", () => show(all.slice(0, 2)));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") popup?.remove();
      if (e.key !== "Enter") return;
      popup?.remove();
      setTimeout(() => show(all.filter((t) => t.includes(input.value))), 100);
    });
    document.addEventListener("click", (e) => {
      const label = (e.target as Element).closest?.('[data-automation-id="promptOption"]');
      if (!label) return;
      input.insertAdjacentHTML("afterend", `<div>${label.textContent}</div>`);
      popup?.remove();
    });

    expect(await searchOptions(h, "Computer")).toEqual(["Computer Engineering", "Computer Science"]);
    expect(await fillDropdown(h, ["Computer Science"])).toEqual({ outcome: "ok", shown: "Computer Science" });
  });

  it("picks each of several skills by itself in a Workday prompt that adds what it's typed (Gringotts)", async () => {
    setBody(`<div><label for="sk">Type to Add Skills</label><div data-automation-id="multiSelectContainer" tabindex="-1">
        <div data-automation-id="multiselectInputContainer"><input id="sk" placeholder="Search" enterkeyhint="search"></div></div></div>`);
    const h = scan(newScanState()).handles.find((x) => x.desc.label === "Type to Add Skills")!;
    const input = h.searchInput!;
    const listed = ["Java", "JavaScript", "Python"];
    const picks: string[] = [];
    let popup: HTMLElement | null = null;
    const show = (rows: string[]) => {
      popup?.remove();
      popup = document.createElement("div");
      popup.setAttribute("role", "listbox");
      popup.innerHTML = rows
        .map((t) => `<div role="option"><div data-automation-id="promptOption">${t}</div></div>`)
        .join("");
      document.body.append(popup);
    };
    input.addEventListener("click", () => show(["No Items."]));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") popup?.remove();
      const q = input.value;
      if (e.key === "Enter")
        setTimeout(() => show(q.includes("|") ? [q] : [...listed.filter((t) => t.includes(q)), "No Items."]), 50);
    });
    document.addEventListener("click", (e) => {
      const label = (e.target as Element).closest?.('[data-automation-id="promptOption"]');
      if (!label) return;
      picks.push(label.textContent!);
      input.insertAdjacentHTML("afterend", `<div>${label.textContent}</div>`);
      popup?.remove();
    });
    const r = await fill(h, { type: "intended", answer: "JavaScript | Python | Java | COBOL" }, deps());
    expect(r.outcome).toBe("ok");
    expect(picks.sort()).toEqual(listed);
  });

  it("picks a Workday prompt's school worded with a leading 'The' (Humongous)", async () => {
    setBody(`<div><label for="sch">School or University</label><div data-automation-id="multiSelectContainer" tabindex="-1">
        <div data-automation-id="multiselectInputContainer"><input id="sch" placeholder="Search" enterkeyhint="search"></div></div></div>`);
    const h = scan(newScanState()).handles.find((x) => x.desc.label === "School or University")!;
    const input = h.searchInput!;
    let popup: HTMLElement | null = null;
    const show = (rows: string[]) => {
      popup?.remove();
      popup = document.createElement("div");
      popup.setAttribute("role", "listbox");
      popup.innerHTML = rows
        .map((t) => `<div role="option"><div data-automation-id="promptOption">${t}</div></div>`)
        .join("");
      document.body.append(popup);
    };
    input.addEventListener("click", () => show(["No Items."]));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") popup?.remove();
      if (e.key === "Enter")
        setTimeout(
          () => show(["The Massachusetts Institute of Technology", "Massachusetts Northern Institute of Technology"]),
          100,
        );
    });
    document.addEventListener("click", (e) => {
      const label = (e.target as Element).closest?.('[data-automation-id="promptOption"]');
      if (!label) return;
      input.insertAdjacentHTML("afterend", `<div>${label.textContent}</div>`);
      popup?.remove();
    });
    expect(await fillDropdown(h, ["Massachusetts Institute of Technology"])).toMatchObject({ outcome: "ok" });
    expect(h.container.textContent).toContain("The Massachusetts Institute of Technology");
  });

  it("searches a Workday prompt for how they heard when its list shows only categories", async () => {
    setBody(`<div><label for="src">How Did You Hear About Us?</label><div data-automation-id="multiSelectContainer">
      <div data-automation-id="multiselectInputContainer"><input id="src" placeholder="Search" enterkeyhint="search">
      </div></div></div>`);
    const h = scan(newScanState()).handles[0];
    const input = h.searchInput!;
    let popup: HTMLElement | null = null;
    const show = (rows: string[]) => {
      popup?.remove();
      popup = document.createElement("div");
      popup.setAttribute("role", "listbox");
      popup.innerHTML = rows
        .map((t) => `<div role="option"><div data-automation-id="promptOption">${t}</div></div>`)
        .join("");
      document.body.append(popup);
    };
    input.addEventListener("click", () => show(["Company Website", "Job Board"]));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") popup?.remove();
      if (e.key === "Enter") show(["Glassdoor", "LinkedIn"].filter((t) => t.includes(input.value)));
    });
    document.addEventListener("click", (e) => {
      const label = (e.target as Element).closest?.('[data-automation-id="promptOption"]');
      if (!label || label.textContent === "Job Board") return;
      input.insertAdjacentHTML("afterend", `<div>${label.textContent}</div>`);
      popup?.remove();
    });
    const chosen: string[][] = [];
    const d = { ...deps(), choose: async (_: unknown, __: string, o: string[]) => (chosen.push(o), [1]) };
    d.harvested.set(h.id, ["Company Website", "Job Board"]);
    expect(await fill(h, { type: "intended", answer: "LinkedIn", query: "LinkedIn" }, d)).toMatchObject({
      outcome: "ok",
      shown: "LinkedIn",
    });
    expect(chosen).toEqual([]);
  });

  it("picks the job-board category of a flat how-they-heard list for a job board (Clampett's Workday)", async () => {
    setBody(`<div><label>How Did You Hear About Us?</label>
      <div role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="menu">Select One</div></div>
      <ul id="menu" role="listbox" hidden><li role="option">Direct Contact</li><li role="option">Job Board</li>
      <li role="option">Sunlife Career Site</li></ul>`);
    const h = scan(newScanState()).handles[0];
    const ul = document.getElementById("menu")!;
    h.el.addEventListener("mousedown", () => (ul.hidden = false));
    ul.addEventListener("click", (e) => {
      h.el.textContent = (e.target as HTMLElement).textContent;
      ul.hidden = true;
    });
    const d = deps();
    d.harvested.set(h.id, ["Direct Contact", "Job Board", "Sunlife Career Site"]);
    expect(await fill(h, { type: "intended", answer: "LinkedIn" }, d)).toMatchObject({ outcome: "ok" });
    expect(h.el.textContent).toBe("Job Board");
  });

  it("closes a modal menu that hears Escape only from inside it (MUI)", async () => {
    setBody(`<div><label>Where would you like to work from?</label>
      <div role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="menu">Select</div></div>
      <ul id="menu" role="listbox" hidden><li role="option">Remote - Canada</li><li role="option">Vancouver</li></ul>`);
    const h = scan(newScanState()).handles[0];
    const ul = document.getElementById("menu")!;
    h.el.addEventListener("mousedown", () => (ul.hidden = false));
    ul.addEventListener("keydown", (e) => {
      if (e.key === "Escape") ul.hidden = true;
    });
    const c = await openDropdown(h);
    expect(c).toBe(ul);
    await closeDropdown(h, c);
    expect(ul.hidden).toBe(true);
  });

  it("presses no keys into the list a category opened instead of picking", async () => {
    const { h, ul } = select2(`<li role="option">Company Website</li><li role="option">University Co-op</li>`);
    let picked = "";
    let focused = -1;
    ul.addEventListener("click", (e) => {
      // A category opens its own list.
      if ((e.target as Element).textContent === "University Co-op")
        ul.innerHTML = `<li role="option">Science Co-op</li><li role="option">WaterlooWorks</li>`;
    });
    h.el.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") focused++;
      if (e.key === "Enter") picked = ul.querySelectorAll("li")[focused]?.textContent ?? "";
    });
    expect((await fillDropdown(h, ["University Co-op"])).outcome).toBe("failed");
    expect(picked).toBe("");
  });

  it("takes the only choice a picked category lists (an attachment's Category on Pawtucket's Workday)", async () => {
    const { h, ul } = select2(`<li role="option">Recruiting</li>`);
    ul.addEventListener("click", (e) => {
      const t = (e.target as Element).textContent!;
      if (t === "Recruiting") ul.innerHTML = `<li role="option">Candidate Documents</li>`;
      else h.el.textContent = t;
    });
    expect((await fillDropdown(h, ["Recruiting"])).outcome).toBe("ok");
    expect(h.el.textContent).toBe("Candidate Documents");
  });

  it("takes a common plain option in a how-they-heard category's own list, never a referral's", async () => {
    const run = async (category: string, within?: string) => {
      const { h, ul } = select2(`<li role="option">${category}</li><li role="option">Company Website</li>`);
      h.desc.label = "How did you hear about us?";
      ul.addEventListener("click", (e) => {
        const t = (e.target as Element).textContent!;
        if (t === category)
          ul.innerHTML = `<li role="option">Career Fair</li><li role="option">Indeed</li><li role="option">Monster</li>`;
        else h.el.textContent = t;
      });
      // The shown text is the widget's to check (fillDropdown's last step), as for Red Summit Co's "Other": only the pick here.
      const r = await fillDropdown(h, [category], within);
      return [r.outcome === "failed", h.el.textContent];
    };
    expect(await run("Job Board", "LinkedIn")).toEqual([false, "Indeed"]);
    expect(await run("Job Board")).toEqual([false, "Indeed"]);
    expect(await run("Employee Referral")).toEqual([true, "Select…"]);
  });

  it("a list too long to harvest is searched from its popup search box", async () => {
    const { h, ul } = select2(`<li role="option">Aalto University</li><li role="option">Loading more results…</li>`);
    ul.insertAdjacentHTML("beforebegin", `<input type="search" aria-controls="res" hidden>`);
    const box = document.querySelector<HTMLInputElement>("input")!;
    h.el.addEventListener("mousedown", () => (box.hidden = false));
    h.el.addEventListener("click", () => box.focus());
    box.addEventListener("input", () => {
      ul.innerHTML = `<li role="option" class="loading-results">Searching…</li>`;
      const q = box.value;
      setTimeout(() => {
        if (box.value !== q) return;
        const hits = ["Massachusetts Institute of Technology", "Massachusetts Northern Institute of Technology"];
        ul.innerHTML = hits.map((t) => `<li role="option">${t}</li>`).join("");
      }, 1000);
    });
    expect(await searchOptions(h, "Massachusetts")).toEqual([
      "Massachusetts Institute of Technology",
      "Massachusetts Northern Institute of Technology",
    ]);
    expect(ul.hidden).toBe(true);
  });
});

describe("virtualized lists in a visible tab that renders no frames", () => {
  it("reads the whole list though the browser never fires a scroll event", async () => {
    // react-window-like: 8 of 40 rows rendered, re-rendered from scroll. happy-dom, like a tab rendering no frames
    // (CI: a just-opened tab's first 3 s), fires no scroll event when scrollTop changes; no frames come either.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
    const all = Array.from({ length: 40 }, (_, i) => `Country ${i}`);
    setBody(`<div><label>Country</label>
      <div id="ctl" role="combobox" aria-expanded="false" aria-controls="menu" tabindex="0"></div></div>
      <div id="menu" role="listbox" style="overflow-y: auto" hidden></div>`);
    const menu = document.getElementById("menu")!;
    Object.defineProperties(menu, { clientHeight: { value: 240 }, scrollHeight: { value: all.length * 30 } });
    const render = () =>
      (menu.innerHTML = all
        .slice(Math.floor(menu.scrollTop / 30), Math.floor(menu.scrollTop / 30) + 8)
        .map((t) => `<div role="option">${t}</div>`)
        .join(""));
    menu.addEventListener("scroll", render);
    const h = scan(newScanState()).handles[0];
    h.el.addEventListener("mousedown", () => ((menu.hidden = false), render()));
    h.el.addEventListener("keydown", (e) => (e as KeyboardEvent).key === "Escape" && (menu.hidden = true));
    const read = await harvestOptions(h);
    vi.restoreAllMocks();
    expect(read).toEqual(all);
  });
});

describe("native selects too long to scan", () => {
  it("a 300+ option select is filled from the AI's choice among the options containing the query (Lever)", async () => {
    const schools = Array.from({ length: 400 }, (_, i) => `<option>School ${i}</option>`).join("");
    setBody(`<label>School <select><option value="">Click Here</option>${schools}
      <option>Massachusetts Institute of Technology - MIT</option><option>Massachusetts Northern Institute of Technology - MNIT</option>
      </select></label>`);
    const h = scan(newScanState()).handles[0];
    expect(h.desc).toMatchObject({ kind: "select", optionsKnown: false });
    const offered: string[][] = [];
    const deps = {
      documents: [],
      getDocument: async () => null,
      choose: async (_: unknown, __: string, options: string[]) => (offered.push(options), [0]),
      checkedByUs: new Set<Element>(),
      harvested: new Map<string, string[]>(),
      signal: new AbortController().signal,
    };
    const op = { type: "intended", answer: "Massachusetts Institute of Technology", query: "Massachusetts" } as const;
    expect(await fill(h, op, deps)).toMatchObject({ outcome: "ok" });
    expect(offered).toEqual([
      ["Massachusetts Institute of Technology - MIT", "Massachusetts Northern Institute of Technology - MNIT"],
    ]);
    expect((h.el as HTMLSelectElement).value).toBe("Massachusetts Institute of Technology - MIT");
  });

  it("offers options holding the answer's words apart (Parallax's fields of study)", async () => {
    const list = Array.from({ length: 330 }, (_, i) => `<option>Subject ${i}</option>`).join("");
    setBody(`<label>Field of Study <select><option value="">Please Select</option>${list}
      <option>Computer Engineering</option><option>Computer and Information Science</option></select></label>`);
    const h = scan(newScanState()).handles[0];
    const offered: string[][] = [];
    const d = { ...deps(), choose: async (_: unknown, __: string, o: string[]) => (offered.push(o), [0]) };
    expect(await fill(h, { type: "intended", answer: "Computer Science" }, d)).toMatchObject({ outcome: "ok" });
    expect(offered).toEqual([["Computer and Information Science"]]);
  });

  it('a school the list lacks is its "Other" (Litware)', async () => {
    const list = Array.from({ length: 330 }, (_, i) => `<option>College ${i}</option>`).join("");
    const pick = async (label: string) => {
      setBody(`<label>${label} <select><option value="">Please Select</option>${list}
        <option>The Ohio State University - Other</option><option>Other</option></select></label>`);
      const h = scan(newScanState()).handles[0];
      const op = { type: "intended", answer: "Massachusetts Institute of Technology", query: "Massachusetts" } as const;
      const r = await fill(h, op, deps());
      return [r.outcome, (h.el as HTMLSelectElement).value];
    };
    expect(await pick("School/College/University")).toEqual(["ok", "Other"]);
    expect(await pick("Favourite place")).toEqual(["flag", ""]);
  });
});

const deps = () => ({
  documents: [],
  getDocument: async () => null,
  choose: async () => null,
  checkedByUs: new Set<Element>(),
  harvested: new Map<string, string[]>(),
  signal: new AbortController().signal,
});

describe("fill engine", () => {
  it("takes a location list's catch-all when the place isn't on it (Tessier)", async () => {
    setBody(`<label id="ql">Where are you currently located within the United Kingdom?</label>
      <div role="combobox" aria-labelledby="ql" aria-controls="lb" aria-expanded="false" tabindex="0">Select...</div>
      <div role="listbox" id="lb">${["England", "Scotland", "Wales", "Other"].map((o) => `<div role="option">${o}</div>`).join("")}</div>`);
    const box = document.querySelector("[role=combobox]")!;
    for (const o of document.querySelectorAll("[role=option]"))
      o.addEventListener("click", () => (box.textContent = o.textContent));
    const h = scan(newScanState()).handles[0];
    const op = { type: "intended", answer: "Nelson, British Columbia, Canada", query: "Nelson" } as const;
    expect(await fill(h, op, deps())).toMatchObject({ outcome: "ok" });
    expect(box.textContent).toBe("Other");
  });

  it("clicks Yes/No toggle pills even though they default to type=submit (Ashby)", async () => {
    setBody(`<div><label>Willing to relocate?</label><div>
      <button aria-pressed="false">Yes</button><button aria-pressed="false">No</button></div></div>`);
    for (const b of document.querySelectorAll("button"))
      b.addEventListener("click", () => b.setAttribute("aria-pressed", "true"));
    const h = scan(newScanState()).handles[0];
    expect(await fill(h, { type: "options", texts: ["Yes"] }, deps())).toMatchObject({ outcome: "ok" });
    expect(document.querySelector("button")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("picks a Workable radio, whose role=radio wrapper holds the state", async () => {
    const opt = (v: string) =>
      `<div role="radio" aria-checked="false"><label><input type="radio" name="q" aria-hidden="true"><span>${v}</span></label></div>`;
    setBody(
      `<span id="ql">Eligible?</span><fieldset role="radiogroup" aria-labelledby="ql">${opt("YES")}${opt("NO")}</fieldset>`,
    );
    // Workable keeps its hidden radio unchecked and marks the wrapper instead.
    for (const input of document.querySelectorAll("input"))
      input.addEventListener("click", (e) => {
        e.preventDefault();
        input.closest("[role=radio]")!.setAttribute("aria-checked", "true");
      });
    const h = scan(newScanState()).handles[0];
    expect(await fill(h, { type: "options", texts: ["YES"] }, deps())).toMatchObject({ outcome: "ok" });
    expect(readValue(h)).toBe("YES");
  });

  it("a refused click fails that field instead of rejecting the whole fill", async () => {
    setBody(`<div role="radiogroup" aria-label="Relocate?">
      <a href="/next"><span role="radio" aria-checked="false">Yes</span></a><span role="radio" aria-checked="false">No</span></div>`);
    const h = scan(newScanState()).handles[0];
    await expect(fill(h, { type: "options", texts: ["Yes"] }, deps())).resolves.toMatchObject({ outcome: "failed" });
  });
});

describe("read-only input dropdowns (Workable)", () => {
  it("verifies the pick from the trigger input's own value", async () => {
    setBody(`<div><label><span id="l">Notice period</span>
      <input role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="lb" aria-labelledby="l" readonly placeholder="Select an option…"></label>
      <ul id="lb" role="listbox" hidden></ul></div>`);
    const input = document.querySelector("input")!;
    const lb = document.getElementById("lb")!;
    input.addEventListener("mousedown", () => {
      input.setAttribute("aria-expanded", "true");
      lb.hidden = false;
      lb.innerHTML = `<li role="option">Available immediately</li><li role="option">1 week</li>`;
      for (const o of lb.children)
        o.addEventListener("click", () => {
          input.value = o.textContent!;
          lb.hidden = true;
        });
    });
    const h = scan(newScanState()).handles[0];
    expect(h.desc.kind).toBe("dropdown");
    expect(await fillDropdown(h, ["Available immediately"])).toMatchObject({ outcome: "ok" });
  });
});

describe("slow typeahead suggestions", () => {
  it("waits past the usual timeout while the field shows a loading spinner (Lever)", async () => {
    setBody(`<div><label for="loc">Current location</label><input id="loc" role="combobox">
      <div class="loading" hidden>Loading</div><div id="res"></div></div>`);
    const input = document.querySelector("input")!;
    const spinner = document.querySelector<HTMLElement>(".loading")!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    input.addEventListener("input", () => {
      spinner.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        spinner.hidden = true;
        document.getElementById("res")!.innerHTML = `<div role="option">Nelson, BC, CAN</div>`;
      }, 2600);
    });
    document.getElementById("res")!.addEventListener("click", (e) => {
      input.value = (e.target as HTMLElement).textContent!;
    });
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Nelson", "Nelson, BC, CAN", async () => 0);
    expect(r).toMatchObject({ outcome: "ok", shown: "Nelson, BC, CAN" });
  }, 10_000);
});

describe("icon-only triggers (intl-tel-input's country flag)", () => {
  it("reads the pick from the list's selected option, and presses no keys after a click that took", async () => {
    setBody(`<div class="iti"><div><div role="combobox" aria-label="Country for phone number" aria-owns="cl" aria-controls="cl"
        aria-expanded="false" tabindex="0"><div class="flag"></div></div>
      <ul id="cl" role="listbox" hidden>
        <li role="option" aria-selected="true">United States<span>+1</span></li>
        <li role="option" aria-selected="false">Canada<span>+1</span></li>
        <li role="option" aria-selected="false">Chile<span>+56</span></li>
        <li role="option" aria-selected="false">China<span>+86</span></li></ul></div></div>`);
    const t = document.querySelector<HTMLElement>("[role=combobox]")!;
    const ul = document.getElementById("cl")!;
    const opts = [...ul.children] as HTMLElement[];
    const pick = (o: Element) => opts.forEach((x) => x.setAttribute("aria-selected", String(x === o)));
    const show = (on: boolean) => {
      ul.hidden = !on;
      t.setAttribute("aria-expanded", String(on));
    };
    t.addEventListener("click", () => show(!!ul.hidden));
    for (const o of opts)
      o.addEventListener("click", () => {
        pick(o);
        show(false);
      });
    // As intl-tel-input: an arrow key on the closed box reopens it and moves on from the pick; Enter takes it.
    let at = 0;
    t.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") at = Math.min(opts.length - 1, at + 1);
      else if (e.key === "Enter") pick(opts[at]);
      show(e.key === "ArrowDown");
    });
    const h = scan(newScanState()).handles.find((x) => x.el === t)!;
    expect(dropdownText(h)).toBe("United States+1");
    expect(await fillDropdown(h, ["Canada+1"])).toMatchObject({ outcome: "ok", shown: "Canada+1" });
    expect(opts.map((o) => o.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false"]);
  });
});

describe("multi-pick boxes given their whole answer (select2 chips)", () => {
  it("takes off the picks outside it by their chips' remove buttons, never a remove-all", async () => {
    setBody(`<div><label id="q">Please select your area of specialization</label>
      <select multiple hidden><option>Robotics</option><option>Embedded Systems</option><option>None of the above</option></select>
      <span class="select2-selection select2-selection--multiple" role="combobox" aria-haspopup="true"
        aria-expanded="false" aria-labelledby="q" tabindex="0"><ul class="rendered"></ul>
        <span class="remove-all" role="button" aria-label="Remove all items">×</span></span></div>`);
    const ul = document.querySelector(".rendered")!;
    const picked = ["Embedded Systems", "None of the above"];
    const render = () => {
      ul.innerHTML = picked
        .map(
          (t) =>
            `<li title="${t}"><span class="choice__remove" role="button" aria-label="Remove ${t}">×</span>${t}</li>`,
        )
        .join("");
      for (const r of ul.querySelectorAll(".choice__remove"))
        r.addEventListener("click", () => {
          picked.splice(picked.indexOf(r.parentElement!.title), 1);
          render();
        });
    };
    render();
    let cleared = false;
    document.querySelector(".remove-all")!.addEventListener("click", () => (cleared = true));
    const h = scan(newScanState()).handles.find((x) => x.el.matches(".select2-selection"))!;
    const all = ["Robotics", "Embedded Systems", "None of the above"];
    expect(await fillDropdown(h, ["Embedded Systems"], undefined, all)).toMatchObject({ outcome: "ok" });
    expect(picked).toEqual(["Embedded Systems"]);
    expect(cleared).toBe(false);
  });
});

describe("a list slow to load (Umbrella's Workday)", () => {
  /** A prompt whose popup says it is busy for `ms` at each opening and search, its list gone meanwhile. */
  function prompt(ms: number, opened = false) {
    setBody(`<form><div><label for="i">Field of Study</label><div role="combobox" aria-haspopup="listbox" id="w">
      <input id="i" enterkeyhint="search" placeholder="Search"></div></div></form><div id="pop" hidden></div>`);
    const [pop, input] = [document.querySelector<HTMLElement>("#pop")!, document.querySelector("input")!];
    const all = ["Accounting", "Biology", "Computer Science", "Dance"];
    const show = (rows: string[]) => {
      pop.hidden = false;
      pop.removeAttribute("aria-busy");
      pop.innerHTML = `<div role="listbox">${rows.map((r) => `<div role="option">${r}</div>`).join("")}</div>`;
      for (const o of pop.querySelectorAll<HTMLElement>("[role=option]"))
        o.addEventListener("click", () => {
          input.value = o.textContent!;
          pop.hidden = true;
        });
    };
    const load = (rows: string[]) => {
      pop.hidden = false;
      pop.innerHTML = "";
      pop.setAttribute("aria-busy", "true");
      setTimeout(() => show(rows), ms);
    };
    // Its whole list can still arrive while the search is typed, and stays a moment after Enter.
    if (opened) input.addEventListener("input", () => pop.hidden && show(all));
    else input.addEventListener("click", () => pop.hidden && load(all));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") pop.hidden = true;
      if (e.key === "Enter") setTimeout(() => load(all.filter((r) => r.includes(input.value))), 30);
    });
    return scan(newScanState()).handles[0];
  }

  it("waits for the list a popup says it is fetching", async () => {
    const c = await openDropdown(prompt(2200));
    expect(c && optionElements(c)).toHaveLength(4);
  });

  it("doesn't take the list a search is about to replace for its answer", async () => {
    const offered: string[][] = [];
    const h = prompt(900, true);
    await fillTypeahead(h, "Computer Science", "Computer Sci. (BSc)", async (o) => {
      offered.push(o);
      return null;
    });
    expect(offered).toEqual([]); // its one result, taken without the AI
    expect(h.searchInput!.value).toBe("Computer Science");
  });
});

describe("text fills", () => {
  it("leaves a date in parts once, when it is whole (Workday)", async () => {
    const parts = ["Month", "Day", "Year"].map((n) => `<input role="spinbutton" aria-label="${n}">`);
    setBody(`<div role="group" id="d">${parts.join("/")}</div>`);
    const box = document.getElementById("d")!;
    const sections = [...box.querySelectorAll("input")];
    // It commits what it holds whenever focus leaves it for elsewhere.
    const saved: string[] = [];
    box.addEventListener("focusout", (e) => {
      if (!box.contains(e.relatedTarget as Node | null)) saved.push(sections.map((s) => s.value).join("/"));
    });
    const h = { el: sections[0], sections, desc: { kind: "date", label: "Date" } } as unknown as FieldHandle;
    expect(await fillText(h, "2026-12-24")).toMatchObject({ outcome: "ok" });
    expect([...new Set(saved)]).toEqual(["12/24/2026"]);
  });

  it("ends on a key released, for a box that is checked on keyup alone (intl-tel-input)", async () => {
    setBody(`<label for="p">Phone</label><input id="p" type="tel">`);
    const el = document.querySelector("input")!;
    let seen = "";
    el.addEventListener("keyup", () => (seen = el.value));
    const h = scan(newScanState()).handles[0];
    expect(await fillText(h, "+1 236-555-0100")).toMatchObject({ outcome: "ok" });
    expect(seen).toBe("+1 236-555-0100");
  });

  it("keeps a draft's paragraphs apart in a one-line box, and as they are in a textarea (Amber Meadow Co)", async () => {
    setBody(`<label>Why us? <input></label><label>Why you? <textarea></textarea></label>`);
    const [one, area] = scan(newScanState()).handles;
    await fillText(one, "I enjoy it.\n\nI've built two.");
    await fillText(area, "I enjoy it.\n\nI've built two.");
    expect(document.querySelector("input")!.value).toBe("I enjoy it. I've built two.");
    expect(document.querySelector("textarea")!.value).toBe("I enjoy it.\n\nI've built two.");
  });

  it("accepts a date the widget reformats (SmartRecruiters)", async () => {
    setBody(`<label>To <input id="to"></label>`);
    const input = document.querySelector("input")!;
    input.addEventListener("input", () => {
      const m = /^(\d{4})-(\d{2})$/.exec(input.value);
      if (m) input.value = `${m[2]}/${m[1]}`;
    });
    const h = scan(newScanState()).handles[0];
    expect(await fill(h, { type: "text", value: "2026-08" }, deps())).toMatchObject({
      outcome: "ok",
      shown: "08/2026",
    });
  });

  it("gives a date in numbers to a widget that misreads a month's name (SmartRecruiters)", async () => {
    setBody(`<label>From <input id="from" placeholder="Pick a date"></label>`);
    const input = document.querySelector("input")!;
    // Its month-year picker reads "1/2026" or "2026-01" as January 2026, and any month's name as August 2027.
    const read = () => {
      const v = input.value;
      if (!v) return;
      const num = /^(\d{1,2})\/(\d{4})$/.exec(v);
      const iso = /^(\d{4})-(\d{2})$/.exec(v);
      input.value = num ? `${num[1].padStart(2, "0")}/${num[2]}` : iso ? `${iso[2]}/${iso[1]}` : "08/2027";
    };
    input.addEventListener("change", read);
    input.addEventListener("blur", read);
    const h = scan(newScanState()).handles[0];
    expect(await fill(h, { type: "text", value: "January 2026" }, deps())).toMatchObject({
      outcome: "ok",
      shown: "01/2026",
    });
  });
});

describe("dates split into Month / Day / Year boxes (Workday)", () => {
  const box = (part: string) =>
    `<div><input type="text" role="spinbutton" aria-label="${part}" inputmode="numeric" value=""></div>`;
  it("reads them as one date question and types each part into its box", async () => {
    setBody(`<div><label id="g-label">What is your expected graduation date?</label>
      <div role="group" aria-labelledby="g-label">${box("Month")}${box("Year")}</div></div>
      <div><label id="s-label">Earliest start date</label>
      <div role="group" aria-labelledby="s-label">${box("Month")}${box("Day")}${box("Year")}</div></div>`);
    const [grad, start] = scan(newScanState()).handles;
    expect(scan(newScanState()).handles).toHaveLength(2);
    expect(grad.desc).toMatchObject({
      kind: "date",
      label: "What is your expected graduation date?",
      placeholder: "MM/YYYY",
    });
    expect(start.desc.placeholder).toBe("MM/DD/YYYY");
    expect(await fill(grad, { type: "text", value: "April 2028" }, deps())).toMatchObject({
      outcome: "ok",
      shown: "04/2028",
    });
    expect(await fill(start, { type: "text", value: "2027-01-01" }, deps())).toMatchObject({
      outcome: "ok",
      shown: "01/01/2027",
    });
    expect(readValue(start)).toBe("01/01/2027");
  });

  it("reads the question above and types a day-first date in its own order (Rippling)", async () => {
    const part = (p: string, ph: string) =>
      `<div><input type="text" role="spinbutton" aria-label="${p}" placeholder="${ph}" value=""></div>`;
    setBody(`<form><div><div><p>What is your name?</p></div><div><div><input type="text"></div></div></div>
      <div><div><p>When could you start?</p></div><div><div><div><div>
      ${part("day", "DD")}<p>/</p>${part("month", "MM")}<p>/</p>${part("year", "YYYY")}</div></div></div></div></div></form>`);
    const h = scan(newScanState()).handles.find((x) => x.desc.kind === "date")!;
    expect(h.desc).toMatchObject({ label: "When could you start?", placeholder: "DD/MM/YYYY" });
    expect(await fill(h, { type: "text", value: "01/09/2027" }, deps())).toMatchObject({ outcome: "ok" });
    const shown = () => [...document.querySelectorAll<HTMLInputElement>("[role=spinbutton]")].map((i) => i.value);
    expect(shown()).toEqual(["01", "09", "2027"]);
    expect(await fill(h, { type: "text", value: "2027-09-01" }, deps())).toMatchObject({ outcome: "ok" });
    expect(shown()).toEqual(["01", "09", "2027"]);
  });

  it("types the month again when the page drops it as the year goes in (Workday)", async () => {
    setBody(`<div><label id="g-label">From</label>
      <div role="group" aria-labelledby="g-label">${box("Month")}${box("Year")}</div></div>`);
    const [month, year] = document.querySelectorAll("input");
    let had = false;
    year.addEventListener("input", () => {
      if (had || !year.value) return;
      had = true;
      month.value = "";
    });
    const [from] = scan(newScanState()).handles;
    expect(await fill(from, { type: "text", value: "2026-01" }, deps())).toMatchObject({ outcome: "ok" });
    expect([month.value, year.value]).toEqual(["01", "2026"]);
  });

  it("takes its question from the legend when the boxes are named by their value", async () => {
    setBody(`<h4>Education 1</h4><fieldset><legend><label>When do you expect to complete your degree program?<abbr aria-hidden="true">*</abbr></label></legend>
      <div aria-hidden="true" id="v">current value is MM/YYYY</div>
      <div role="group" aria-labelledby="v">${box("Month")}${box("Year")}</div></fieldset>`);
    const [h] = scan(newScanState()).handles;
    expect(h.desc.label).toMatch(/^When do you expect to complete your degree program\?/);
    expect(h.desc.section).toBe("Education 1");
  });

  it("types only the year into a lone Year box", async () => {
    setBody(`<div><label id="f-label">From</label><div role="group" aria-labelledby="f-label">${box("Year")}</div></div>
      <div><label id="t-label">To (Actual or Expected)</label><div role="group" aria-labelledby="t-label">${box("Year")}</div></div>`);
    const [, to] = scan(newScanState()).handles;
    expect(to.desc).toMatchObject({ kind: "date", label: "To (Actual or Expected)", placeholder: "YYYY" });
    expect(await fill(to, { type: "text", value: "April 2028" }, deps())).toMatchObject({
      outcome: "ok",
      shown: "2028",
    });
    expect(await fill(to, { type: "text", value: "2029" }, deps())).toMatchObject({ outcome: "ok", shown: "2029" });
  });
});

describe("a year picker (react-datepicker, Best For You)", () => {
  it("is asked by its own label and given only the year", async () => {
    setBody(`<span role="alert" id="r">Date picker opened. No date currently selected.</span><label for="y">From</label>
      <input id="y" aria-labelledby="r">`);
    const input = document.querySelector("input")!;
    input.addEventListener("blur", () => /^\d{4}$/.test(input.value) || (input.value = ""));
    const [h] = scan(newScanState()).handles;
    expect(h.desc.label).toBe("From");
    expect(await fill(h, { type: "text", value: "September 2023" }, deps())).toMatchObject({
      outcome: "ok",
      shown: "2023",
    });
  });
});

describe("an email address with a tag", () => {
  it("is typed without it where the page takes no plus sign (Best For You)", async () => {
    setBody(`<label for="e">Email address</label><input id="e" type="email">`);
    const input = document.querySelector("input")!;
    const [h] = scan(newScanState()).handles;
    const email = () => fill(h, { type: "text", value: "me+jobs@x.com" }, deps());
    expect((await email()).outcome).toBe("ok");
    expect(input.value).toBe("me+jobs@x.com");
    input.setAttribute("aria-invalid", "true"); // marked while it was still empty
    input.value = "";
    const check = () => input.setAttribute("aria-invalid", String(input.value.includes("+")));
    input.addEventListener("input", check);
    expect(await email()).toMatchObject({ outcome: "ok", shown: "me@x.com" });
    expect(input.value).toBe("me@x.com");
    // One refused only once the form was sent.
    input.removeEventListener("input", check);
    input.value = "me+jobs@x.com";
    input.setAttribute("aria-invalid", "true");
    await email();
    expect(input.value).toBe("me@x.com");
  });
});

describe("slotted options (SmartRecruiters' spl-select)", () => {
  it("reads options slotted into a listbox from the light DOM, their role in their own shadow root", () => {
    setBody(`<x-select><x-option>May 2028</x-option><x-option>May 2029</x-option></x-select>`);
    const host = document.querySelector("x-select")!;
    host.attachShadow({ mode: "open" }).innerHTML = `<div role="listbox"><slot></slot></div>`;
    for (const o of document.querySelectorAll("x-option"))
      o.attachShadow({ mode: "open" }).innerHTML = `<div role="option"><slot></slot></div>`;
    const lb = host.shadowRoot!.querySelector<HTMLElement>("[role=listbox]")!;
    expect(optionElements(lb).map((o) => o.textContent)).toEqual(["May 2028", "May 2029"]);
  });
});

describe("select2 3.x AJAX search over a hidden input (legacy Greenhouse's school)", () => {
  it("types into its search box once it takes focus, and picks from the results for the whole query", async () => {
    setBody(`<div class="field"><label for="school">School *</label><input type="hidden" id="school" aria-required="true">
      <div class="select2-container" id="s2id_school"><a class="select2-choice"><span class="select2-chosen"
        id="select2-chosen-1">Select a School</span></a><label for="s2id_autogen1" class="select2-offscreen">School</label>
        <input class="select2-focusser select2-offscreen" type="text" aria-labelledby="select2-chosen-1"
          id="s2id_autogen1"></div></div>`);
    const hidden = document.getElementById("school") as HTMLInputElement;
    const focusser = document.getElementById("s2id_autogen1") as HTMLInputElement;
    const chosen = document.getElementById("select2-chosen-1")!;
    const schools = ["Massachusetts College of Art", "Massachusetts Institute of Technology", "Merrimack College"];
    let drop: HTMLElement | null = null;
    // The first key opens the list, moves to its search box and is typed there; results come after a short delay,
    // the first ones for that one key.
    focusser.addEventListener("input", () => {
      if (drop) return;
      drop = document.createElement("div");
      drop.innerHTML = `<input class="select2-input" type="text"><ul class="select2-results" role="listbox"></ul>`;
      document.body.append(drop);
      const search = drop.querySelector("input")!;
      const ul = drop.querySelector("ul")!;
      const show = () => {
        const hits = schools.filter((t) => t.toLowerCase().includes(search.value.toLowerCase()));
        ul.innerHTML = hits
          .map(
            (t) =>
              `<li class="select2-result select2-result-selectable"><div class="select2-result-label" role="option">${t}</div></li>`,
          )
          .join("");
        ul.querySelectorAll("li").forEach((li) =>
          li.addEventListener("mouseup", () => {
            hidden.value = li.textContent!;
            chosen.textContent = li.textContent!;
            drop?.remove();
          }),
        );
      };
      search.value = focusser.value;
      focusser.value = "";
      search.focus();
      ul.innerHTML = `<li class="select2-no-results">Please enter 1 or more character</li>`;
      setTimeout(show, 10);
      let t: ReturnType<typeof setTimeout>;
      search.addEventListener("input", () => (clearTimeout(t), (t = setTimeout(show, 300))));
    });
    const h = scan(newScanState()).handles[0];
    expect(h.desc).toMatchObject({ kind: "typeahead", label: "School", required: true });
    const op = {
      type: "intended",
      answer: "Massachusetts Institute of Technology",
      query: "Massachusetts Institute of Technology",
    } as const;
    expect(await fill(h, op, deps())).toMatchObject({ outcome: "ok", shown: "Massachusetts Institute of Technology" });
    expect(hidden.value).toBe("Massachusetts Institute of Technology");
  });
});

describe("clicks", () => {
  it("land inside a custom element's shadow root, where its listener is (SmartRecruiters)", () => {
    setBody(`<x-option></x-option>`);
    const host = document.querySelector<HTMLElement>("x-option")!;
    const sr = host.attachShadow({ mode: "open" });
    sr.innerHTML = `<style></style><div role="option">Nelson</div>`;
    let clicked = 0;
    sr.querySelector("div")!.addEventListener("click", () => clicked++);
    realClick(host);
    expect(clicked).toBe(1);
  });
});

describe("listbox kept inside the widget (Spacely)", () => {
  it("reads a closed list as no value", () => {
    setBody(`<div data-testid="Select"><button type="button" aria-haspopup="listbox"><div>Select answer</div>
      <span id="sel"></span></button><div role="listbox" style="display:none"><div role="option">Yes</div>
      <div role="option">No</div></div></div>`);
    const el = document.querySelector<HTMLElement>("[data-testid=Select]")!;
    const h = { el, desc: { kind: "dropdown" } } as unknown as FieldHandle;
    expect(dropdownText(h)).toBe("Select answer");
    document.getElementById("sel")!.textContent = "Yes";
    expect(dropdownText(h)).toBe("Select answer Yes");
  });
});

describe("typeahead verification", () => {
  it("does not take the typed query left in the box for the pick", async () => {
    setBody(`<div><label for="c">City</label><input id="c" role="combobox"><div id="res"></div></div>`);
    const input = document.querySelector("input")!;
    input.addEventListener("input", () => {
      document.getElementById("res")!.innerHTML = `<div role="option">Nelson, BC, Canada</div>`;
    });
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Nelson", "Nelson, BC, Canada", async () => 0);
    expect(r.outcome).toBe("mismatch");
  });

  it("picks from a suggestion grid that keeps only the pick's leading part (Oracle)", async () => {
    setBody(`<div><label for="c">City</label><input id="c" role="combobox" aria-controls="g" aria-expanded="false">
      <div role="grid" id="g"></div></div><div><label for="r">Province</label><input id="r" value="BC"></div>`);
    const input = document.querySelector<HTMLInputElement>("#c")!;
    const grid = document.getElementById("g")!;
    input.addEventListener("input", () => {
      input.setAttribute("aria-expanded", "true");
      grid.innerHTML = `<div role="row"><div role="gridcell">Nelson Twp, BC</div></div>
        <div role="row"><div role="gridcell">Nelson, BC</div></div>`;
    });
    grid.addEventListener("click", () => {
      input.value = "Nelson";
      input.setAttribute("aria-expanded", "false");
      grid.replaceChildren();
    });
    const [h, region] = scan(newScanState()).handles;
    const r = await fillTypeahead(h, "Nelson", "Nelson, BC", async () => null);
    expect(r).toMatchObject({ outcome: "ok", shown: "Nelson, BC" });
    // The province the city set, as a code: kept, not typed over.
    expect(await fillTypeahead(region, "British Columbia", "British Columbia", async () => null)).toMatchObject({
      outcome: "ok",
      shown: "BC",
    });
    expect(
      ["QC", "ON", "NL", "CA"].map((c, i) =>
        abbreviates(c, ["Quebec", "Ontario", "Newfoundland and Labrador", "California"][i]),
      ),
    ).toEqual([true, true, true, true]);
    expect([
      abbreviates("BC", "Alberta"),
      abbreviates("bc", "British Columbia"),
      abbreviates("Nelson", "Nelson"),
    ]).toEqual([false, false, false]);
  });

  it("searches a City field for the city only, never the country", async () => {
    setBody(`<div><label for="c">City</label><input id="c" role="combobox"><div id="res"></div></div>`);
    const input = document.querySelector("input")!;
    input.addEventListener("input", () => {
      document.getElementById("res")!.innerHTML = /^canada/i.test(input.value)
        ? `<div role="option">Canada Creek, NS</div>`
        : "";
    });
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Nelson", "Nelson, British Columbia, Canada", async () => 0);
    expect(input.value).not.toMatch(/canada/i);
    expect(r.shown ?? "").not.toMatch(/canada/i);
  });

  it("fails instead of marking a cleared selection for review", async () => {
    setBody(`<div><label for="c">City</label><input id="c" role="combobox"><div id="res"></div></div>`);
    const input = document.querySelector("input")!;
    input.addEventListener("input", () => {
      document.getElementById("res")!.innerHTML = `<div role="option">Nelson, BC, Canada</div>`;
    });
    document.getElementById("res")!.addEventListener("click", () => {
      // Some async widgets clear their search box before they commit the selected value.
      input.value = "";
      document.getElementById("res")!.replaceChildren();
    });
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Nelson", "Nelson, BC, Canada", async () => 0);
    expect(r).toMatchObject({ outcome: "failed" });
  });

  it("reads the pick shown beside an emptied search box (react-select without classes, Fontaine)", async () => {
    setBody(`<div><label for="c">Country</label><div><div><div class="css-1-placeholder">Select</div><div>
      <input id="c" aria-autocomplete="list"></div></div><div id="menu"></div></div></div>`);
    const input = document.querySelector("input")!;
    input.addEventListener("input", () => {
      document.getElementById("menu")!.innerHTML =
        `<div id="react-select-2-option-38"><svg><title>Canada</title></svg><span>Canada</span><span>+1</span></div>`;
      document.getElementById("react-select-2-option-38")!.addEventListener("click", () => {
        input.value = "";
        document.getElementById("menu")!.innerHTML = "";
        document
          .querySelector(".css-1-placeholder")!
          .replaceWith(Object.assign(document.createElement("div"), { textContent: "Canada+1" }));
      });
    });
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Canada", "Canada", async () => null);
    expect(r).toMatchObject({ outcome: "ok", shown: "Canada+1" });
  });
});

describe("how-heard typeaheads", () => {
  it('pick "Other" when the profile\'s source lists nothing (1Password)', async () => {
    setBody(`<div><label for="c">What brought you to this job posting</label><input id="c" role="combobox">
      <div id="res"></div></div>`);
    const input = document.querySelector("input")!;
    let picked = "";
    input.addEventListener("input", () => {
      const hits = ["LinkedIn Jobs", "Other", "Otta"].filter((o) =>
        o.toLowerCase().startsWith(input.value.toLowerCase()),
      );
      document.getElementById("res")!.innerHTML = hits.map((o) => `<div role="option">${o}</div>`).join("");
      for (const o of document.querySelectorAll("[role=option]"))
        o.addEventListener("click", () => (input.value = picked = o.textContent!));
    });
    // Text that picks nothing is cleared.
    input.addEventListener("blur", () => (input.value = picked));
    const h = scan(newScanState()).handles[0];
    const r = await fill(h, { type: "intended", answer: "Company website" }, deps());
    expect(r).toMatchObject({ outcome: "ok", shown: "Other" });
  });
});

describe("slotted dropdown values", () => {
  it("reads a shadow-root trigger's value through its slot (SmartRecruiters' phone country)", () => {
    setBody(`<x-select><span slot="p">+1</span></x-select>`);
    const host = document.querySelector("x-select")!;
    host.attachShadow({ mode: "open" }).innerHTML =
      `<button role="combobox" aria-haspopup="listbox" aria-label="Country code"><!--lit--><slot name="p"></slot></button>`;
    const [h] = scan(newScanState()).handles;
    expect(h.desc).toMatchObject({ kind: "dropdown", label: "Country code", currentValue: "+1" });
  });
});

describe("file uploads", () => {
  const meta = {
    id: "cv",
    label: "CV",
    kind: "resume",
    fileName: "Ada.pdf",
    mimeType: "application/pdf",
    size: 1,
    isPrimaryResume: true,
    uploadedAt: 0,
  } as const;

  it.each(["%PDF-new", "%PDF-longer-content"])(
    "replaces changed content with the same filename: %s",
    async (content) => {
      setBody(`<label for="r">Resume</label><input type="file" id="r">`);
      const input = document.querySelector<HTMLInputElement>("input")!;
      const dt = new DataTransfer();
      dt.items.add(new File(["%PDF-old"], meta.fileName, { type: meta.mimeType }));
      input.files = dt.files;
      const events: string[] = [];
      for (const type of ["input", "change"]) input.addEventListener(type, () => events.push(type));
      const [h] = scan(newScanState()).handles;

      expect(await fillFile(h, meta, btoa(content))).toMatchObject({ outcome: "ok", shown: meta.fileName });
      expect(await input.files![0].text()).toBe(content);
      expect(events).toEqual(["input", "change"]);
    },
  );

  it("attaches no file the page's attachments table lists already (Taleo)", async () => {
    const page = (row: string) => {
      setBody(`<div class="attach"><label for="f">Select the file to attach</label><input type="file" id="f"></div>
        <table><tr>${row}</tr></table>`);
      const input = document.querySelector<HTMLInputElement>("#f")!;
      const desc = { kind: "file", label: "Select the file to attach" };
      return { h: { el: input, container: input.parentElement!, desc } as unknown as FieldHandle, input };
    };
    const cell = (t: string) => `<td>${t}</td>`;
    const listed = page(cell(meta.fileName) + cell("24/Dec/2026") + cell("<a href='#'>Delete</a>"));
    expect(await fillFile(listed.h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok", shown: meta.fileName });
    expect(listed.input.files).toHaveLength(0);
    // Another file's row, or a mere mention.
    for (const row of [cell("Transcript.pdf") + cell("<a href='#'>Delete</a>"), cell(meta.fileName)]) {
      const { h, input } = page(row);
      await fillFile(h, meta, btoa("%PDF"));
      expect(input.files).toHaveLength(1);
    }
  });

  it("replaces another file through the dialog its Edit document opens (SuccessFactors)", async () => {
    setBody(`<div class="attach"><label>Resume/Cover Letter</label><span id="f">Old_Letter.pdf</span>
      <span role="button" tabindex="0" aria-label="Edit document Old_Letter.pdf Opens a dialog"></span></div>`);
    document.querySelector("[role=button]")!.addEventListener("click", () => {
      document.body.insertAdjacentHTML(
        "beforeend",
        `<div role="dialog"><span id="u">Upload from Device</span><input type="file" aria-labelledby="u"></div>`,
      );
      document.querySelector("input")!.addEventListener("change", (e) => {
        document.getElementById("f")!.textContent = (e.target as HTMLInputElement).files![0].name;
        document.querySelector("[role=dialog]")!.remove();
      });
    });
    const box = document.querySelector<HTMLElement>(".attach")!;
    const h = { el: box, container: box, desc: { kind: "file", label: "Resume/Cover Letter" } } as FieldHandle;
    expect(await fillFile(h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
    expect(box.textContent).toContain(meta.fileName);
  });

  it("matches a file to accepted extensions written without their dots (Dayforce)", () => {
    expect(compatibleDoc(meta, [], "doc,docx,pdf,rtf")).toBe(meta);
    expect(compatibleDoc(meta, [], "doc,docx")).toBeNull();
  });

  it("presses an upload dialog's Done, shown once its uploader has the file and swapped its input (HiBob)", async () => {
    setBody(`<div id="c"><div>Resume</div><div>Upload your resume</div><button type="button">Add file</button></div>`);
    let done = 0;
    document.querySelector("button")!.addEventListener("click", () => {
      document.body.insertAdjacentHTML(
        "beforeend",
        `<div role="dialog"><h2>Add document</h2><input type="file" class="uppy-Dashboard-input" hidden><button type="button" hidden>Done</button></div>`,
      );
      const d = document.querySelector("[role=dialog]")!;
      d.querySelector("input")!.addEventListener("change", (e) => {
        const name = (e.target as HTMLInputElement).files![0].name;
        (e.target as HTMLElement).outerHTML = `<input type="file">`;
        setTimeout(() => d.querySelector("button")!.removeAttribute("hidden"), 100);
        d.querySelector("button")!.addEventListener("click", () => {
          done++;
          d.remove();
          document.getElementById("c")!.append(name);
        });
      });
    });
    const state = newScanState();
    const [h] = findDropzones(scan(state).handles, state);
    expect(h.desc.label).toMatch(/^Resume/);
    expect(await fillFile(h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
    expect(done).toBe(1);
  });

  it("leaves the pattern alone that a page copies for each upload (Taleo)", async () => {
    setBody(`<div id="c">Attachment <input type="file" name="attachment_template" aria-label="attachment_template">
      <button type="button">Browse</button></div>`);
    document.querySelector("button")!.addEventListener("click", () => {
      const copy = document.createElement("input");
      Object.assign(copy, { type: "file", name: "attachment0" });
      document.getElementById("c")!.append(copy);
    });
    const { handles } = scan(newScanState());
    expect(handles).toEqual([]);
    const c = document.getElementById("c")!;
    const h = { desc: { label: "Attachment", kind: "file" }, el: c, container: c } as unknown as (typeof handles)[0];
    await fillFile(h, meta, btoa("%PDF"));
    const [pattern, copy] = document.querySelectorAll("input");
    expect([pattern.files!.length, copy.files!.length]).toEqual([0, 1]);
  });

  it("doesn't repeat an upload whose page left by itself to parse it (Taleo)", async () => {
    const page = () => {
      setBody(`<label for="cv">Upload resume</label><input type="file" id="cv">`);
      return scan(newScanState()).handles[0];
    };
    const files = () => document.querySelector("input")!.files!.length;
    const upload = async () => {
      expect(await fillFile(page(), meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
      return files();
    };
    expect(await upload()).toBe(1);
    uploadsSettled(); // Next pressed: its page came back with an error and an empty box
    dispatchEvent(new Event("pagehide"));
    expect(await upload()).toBe(1);
    dispatchEvent(new Event("pagehide"));
    expect(await upload()).toBe(0);
    sessionStorage.clear();
  });

  it("presses an upload dialog's own Upload after choosing the file (SuccessFactors)", async () => {
    setBody(`<div role="dialog"><h2>Upload Resume</h2><label for="f">Choose File</label>
      <input type="file" id="f" aria-label="To choose a file from your computer press Spacebar">
      <button type="button">Upload</button><button type="button">Cancel</button></div>`);
    const pressed: string[] = [];
    for (const b of document.querySelectorAll("button"))
      b.addEventListener("click", () => pressed.push(b.textContent!));
    const [h] = scan(newScanState()).handles;

    expect(await fillFile(h, meta, btoa("%PDF-new"))).toMatchObject({ outcome: "ok" });
    expect(pressed).toEqual(["Upload"]);
  });

  it("attaches through the button beside a bare document link, which opens a dialog (Lucerne's SuccessFactors)", async () => {
    const row = (id: string, name: string, required: boolean) =>
      `<div id="${id}"><a class="link attachment_lg" aria-required="${required}" href="javascript:void(0);" aria-label="Upload ${name}"><span>Upload ${name}</span></a>
        <div><span>Your ${name} is not on file.</span><div><a class="link" role="button" tabindex="0">Click here to attach your ${name}</a></div></div></div>`;
    setBody(`<table><tr><td>${row("r", "Resume", true)}${row("c", "Cover Letter", false)}</td></tr></table>`);
    document.querySelector("#r [role=button]")!.addEventListener("click", () => {
      const d = document.createElement("div");
      d.setAttribute("role", "dialog");
      d.innerHTML = `<h2>Upload Resume</h2><input type="file" aria-label="To choose a file from your computer press Spacebar">
        <button type="button">Upload</button><button type="button">Cancel</button>`;
      document.body.append(d);
      d.querySelector("button")!.addEventListener("click", () => {
        document.querySelector("#r")!.innerHTML = `<a>${d.querySelector("input")!.files![0].name}</a>`;
        d.remove();
      });
    });
    const state = newScanState();
    const drops = findDropzones(scan(state).handles, state);
    expect(drops.map((h) => [h.el.id, h.desc.required])).toEqual([
      ["r", true],
      ["c", false],
    ]);
    expect(await fillFile(drops[0], meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
    expect(document.querySelector("#r")!.textContent).toBe(meta.fileName);
  });

  it("keeps an identical file without repeating its upload events", async () => {
    setBody(`<label for="r">Resume</label><input type="file" id="r">`);
    const input = document.querySelector<HTMLInputElement>("input")!;
    const dt = new DataTransfer();
    const original = new File(["%PDF-same"], meta.fileName, { type: meta.mimeType });
    dt.items.add(original);
    input.files = dt.files;
    const events: string[] = [];
    for (const type of ["input", "change"]) input.addEventListener(type, () => events.push(type));
    const [h] = scan(newScanState()).handles;

    expect(await fillFile(h, meta, btoa("%PDF-same"))).toMatchObject({ outcome: "ok" });
    expect(input.files![0]).toBe(original);
    expect(events).toEqual([]);
  });

  it("uploads again a file its hidden input kept but the page never took (Graphic Design Inst's Workday)", async () => {
    setBody(`<div data-automation-id="formField-resume"><label for="u">Resume</label>
      <div id="box">Drop files here<input id="u" type="file" style="display:none"></div></div>`);
    const h = scan(newScanState()).handles.find((x) => x.desc.kind === "file")!;
    expect(await fillFile(h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" }); // before the page listened
    let took = 0;
    document.getElementById("u")!.addEventListener("change", () => took++);
    dropUntaken(h);
    await fillFile(h, meta, btoa("%PDF"));
    expect(took).toBe(1);
    // Shown by the page: taken, and left alone.
    document.getElementById("box")!.append(meta.fileName);
    dropUntaken(h);
    await fillFile(h, meta, btoa("%PDF"));
    expect(took).toBe(1);
  });

  it("replaces an unreadable selected file instead of assuming its contents match", async () => {
    setBody(`<label for="r">Resume</label><input type="file" id="r">`);
    const input = document.querySelector<HTMLInputElement>("input")!;
    const dt = new DataTransfer();
    const original = new File(["%PDF-old"], meta.fileName, { type: meta.mimeType });
    original.arrayBuffer = async () => {
      throw new DOMException("File unavailable", "NotReadableError");
    };
    dt.items.add(original);
    input.files = dt.files;
    const [h] = scan(newScanState()).handles;

    expect(await fillFile(h, meta, btoa("%PDF-new"))).toMatchObject({ outcome: "ok" });
    expect(await input.files![0].text()).toBe("%PDF-new");
  });

  it("count as done when the widget lists the file inside its shadow root (SmartRecruiters)", async () => {
    setBody(`<div><label for="r">Resume</label><x-drop><input type="file" id="r"></x-drop></div>`);
    const drop = document.querySelector("x-drop")!;
    const list = drop.attachShadow({ mode: "open" });
    list.innerHTML = `<style>.ok::after{content:"uploaded"}</style><slot></slot>`;
    const input = document.querySelector<HTMLInputElement>("input")!;
    // The widget takes the file, empties its input and shows the name in its shadow root.
    input.addEventListener("change", () => {
      const name = input.files![0].name;
      input.value = "";
      list.append(Object.assign(document.createElement("span"), { textContent: name }));
    });
    const h = scan(newScanState()).handles[0];
    expect(await fillFile(h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
  });

  it("finds a résumé and a cover letter upload side by side, whatever shallow field the page also has (Palmer Tech)", () => {
    // SuccessFactors' quick apply: a language menu near the top, the form itself nested far deeper.
    const up = (doc: string, name: string) => `<div class="attachmentField"><label>${doc}</label>
      <div class="attachmentBtn"><strong> Uploading...</strong>${name} <span role="button" aria-label="${doc} ${name}"></span></div></div>`;
    const deep = (html: string) => "<div>".repeat(12) + html + "</div>".repeat(12);
    setBody(`<div id="page"><div><label for="lang">Language</label><select id="lang"><option>English</option></select></div>
      ${deep(`${"<div>".repeat(5)}<label for="mail">Email</label><input id="mail">${"</div>".repeat(5)}
        <div class="attachmentFlexContainer">${up("* Resume/CV", "Upload a Resume")}${up("Cover Letter", "Attach a Cover Letter")}${up("Additional Document", "Add a Document")}</div>
        <div class="attachment-note">You can attach supporting documents later.</div>`)}
      </div>`);
    const st = newScanState();
    const { handles } = scan(st);
    expect(handles.find((h) => h.desc.label === "Language")!.container.id).not.toBe("page");
    const zones = findDropzones(handles, st);
    // Vehement's "Additional Document" too, where the transcript goes.
    const docs = ["Resume/CV", "Cover Letter", "Additional Document"];
    expect(zones.map((z) => docs.filter((d) => z.desc.label.includes(d)))).toEqual(docs.map((d) => [d]));
  });

  it("set a dropzone's input kept on <body> without opening the file picker (Dropzone.js, Arasaka)", async () => {
    setBody(`<div class="upload-area"><button type="button">Upload Resume</button><span>PDF or DOCX</span></div>`);
    const input = Object.assign(document.createElement("input"), { type: "file" });
    document.body.append(input);
    let picker = false;
    input.addEventListener("click", (e) => (picker = !e.defaultPrevented));
    document.querySelector("button")!.addEventListener("click", () => input.click());
    input.addEventListener("change", () => (document.querySelector("span")!.textContent = input.files![0].name));
    const st = newScanState();
    const [h] = findDropzones(scan(st).handles, st);
    expect(await fillFile(h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
    expect(picker).toBe(false);
  });

  it("attaches a legacy Greenhouse résumé through its Attach box, whose file input sits in a separate upload form", async () => {
    setBody(`<form id="application_form"><div class="field" id="resume_fieldset" aria-required="true">
      <label id="resume_label">Resume/CV <span class="asterisk">*</span></label><div class="attach-or-paste">
      <div class="link-container"><button type="button" data-source="attach">Attach</button> or <a href="#">enter manually</a></div>
      <span class="filename"></span></div></div></form>
      <form id="s3_upload_for_resume" style="display:none"><input type="file" name="file"></form>`);
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    document.querySelector("button")!.addEventListener("click", () => input.click());
    input.addEventListener("change", () => (document.querySelector(".filename")!.textContent = input.files![0].name));
    const st = newScanState();
    const [h] = findDropzones(scan(st).handles, st);
    expect(h.desc).toMatchObject({ kind: "file", required: true });
    expect(h.desc.label).toMatch(/^Resume\/CV/);
    expect(await fillFile(h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
  });

  it("puts the transcript after the résumé in one upload for both (Slate Rock's Workday)", async () => {
    setBody(`<div role="group" aria-labelledby="t"><h4 id="t">Resume / Transcript</h4><div class="up"><label for="f">Upload a file (5MB max)</label>
      <input id="f" type="file" multiple required><ul></ul></div></div>`);
    const input = document.querySelector("input")!;
    const names = () => [...document.querySelectorAll("li")].map((l) => l.textContent);
    input.addEventListener("change", () =>
      document.querySelector("ul")!.insertAdjacentHTML("beforeend", `<li>${input.files![0].name}</li>`),
    );
    const [h] = scan(newScanState()).handles;
    expect(h.desc.section).toBe("Resume / Transcript");
    const transcript = { ...meta, id: "t", kind: "transcript" as const, fileName: "Transcript.pdf" };
    const documents = [meta, transcript];
    const r = await fill(
      h,
      { type: "file", documentId: meta.id },
      {
        ...deps(),
        documents,
        getDocument: async (id) => ({ meta: documents.find((d) => d.id === id)!, base64: btoa(id) }),
      },
    );
    expect(r).toMatchObject({ outcome: "ok", docId: meta.id });
    expect(names()).toEqual([meta.fileName, "Transcript.pdf"]);
  });

  it("takes only the documents an upload's own words ask for", () => {
    const upload = (html: string) => {
      setBody(html);
      return scan(newScanState()).handles.find((h) => h.desc.kind === "file")!;
    };
    // Primatech's cover letter got the transcript; a résumé box must never get a cover letter, nor the reverse.
    const cover = upload(`<div><h4>Cover Letter</h4><p>Complement your resume with a cover letter.</p>
      <label for="c">All files will be replaced on each upload</label><input id="c" type="file"></div>`);
    expect(["cover_letter", "resume", "transcript"].map((k) => documentFits(cover, k as "resume"))).toEqual([
      true,
      false,
      false,
    ]);
    const resume = upload(`<label for="r">Resume/CV</label><input id="r" type="file">`);
    expect(documentFits(resume, "resume")).toBe(true);
    expect(documentFits(resume, "cover_letter")).toBe(false);
    expect(documentFits(resume, "transcript")).toBe(false);
    const transcript = upload(`<label for="t">Upload transcript</label><input id="t" type="file">`);
    expect(documentFits(transcript, "transcript")).toBe(true);
    expect(documentFits(transcript, "resume")).toBe(false);
    // An upload naming no document takes what was chosen for it, as before.
    const any = upload(`<label for="a">Attachments</label><input id="a" type="file">`);
    expect(documentFits(any, "transcript")).toBe(true);
  });

  it("refuses to upload a document the field doesn't ask for", async () => {
    setBody(`<label for="c">Cover letter</label><input id="c" type="file">`);
    const h = scan(newScanState()).handles[0];
    const transcript = { ...meta, id: "t", kind: "transcript" as const, fileName: "Transcript.pdf" };
    const r = await fill(h, { type: "file", documentId: "t" }, {
      documents: [transcript],
      getDocument: async () => ({ meta: transcript, base64: btoa("%PDF") }),
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof fill>[2]);
    expect(r.outcome).toBe("flag");
    expect((h.el as HTMLInputElement).files?.length ?? 0).toBe(0);
  });

  it("leaves any field inside a component on a step not shown, and reads a UI5 Select's options", async () => {
    // SuccessFactors keeps earlier steps, hidden, on the page: "Identifies as Indigenous?" was asked for on a later one.
    setBody(`<section style="display:none"><ui5-input-x id="old" accessible-name="Identifies as Indigenous?"></ui5-input-x></section>
      <section><ui5-select-x id="yrs"><ui5-option-x ui5-option>Native</ui5-option-x><ui5-option-x ui5-option>1 year</ui5-option-x>
      <ui5-option-x ui5-option>3 years</ui5-option-x></ui5-select-x></section>`);
    const old = document
      .getElementById("old")!
      .attachShadow({ mode: "open" })
      .appendChild(document.createElement("input"));
    old.setAttribute("aria-label", "Identifies as Indigenous?");
    const box = document
      .getElementById("yrs")!
      .attachShadow({ mode: "open" })
      .appendChild(document.createElement("div"));
    box.setAttribute("role", "combobox");
    box.setAttribute("aria-label", "Years of Experience");
    box.tabIndex = 0;
    const { handles } = scan(newScanState());
    expect(handles.some((h) => h.el === old)).toBe(false);
    const h = handles.find((x) => x.el === box) ?? ({ el: box, desc: { kind: "dropdown" } } as unknown as FieldHandle);
    expect(await harvestOptions(h)).toEqual(["Native", "1 year", "3 years"]);
  });

  it("leaves an uploader on a step not shown, which a later step keeps on the page", () => {
    // SuccessFactors' wizard keeps step 1's résumé uploader, hidden, under step 2: filled there, it asked to overwrite
    // the application with the résumé.
    setBody(`<section id="s1" style="display:none"><h3>Resume</h3><ui5-file-uploader-x id="u1"></ui5-file-uploader-x></section>
      <section id="s2"><h3>Cover Letter</h3><ui5-file-uploader-x id="u2"></ui5-file-uploader-x></section>`);
    const inputs = ["u1", "u2"].map((id) =>
      document
        .getElementById(id)!
        .attachShadow({ mode: "open" })
        .appendChild(Object.assign(document.createElement("input"), { type: "file" })),
    );
    const files = scan(newScanState()).handles.filter((h) => h.desc.kind === "file");
    expect(files.map((h) => h.el)).toEqual([inputs[1]]);
  });

  it("names a UI5 uploader's shadow input, labelled only by its tooltip, from the box around it", () => {
    // Primatech's Job-Specific step: "All files will be replaced on each upload" is the input's title; the box says what
    // it takes. Read as the tooltip, the review asked for a transcript in the cover letter's uploader.
    setBody(`<div class="block"><h4>Cover Letter</h4>
      <p>Complement your resume with a cover letter that describes your interest for the job.</p>
      <div><ui5-file-uploader-x id="up"></ui5-file-uploader-x><ui5-button-x role="button">Browse</ui5-button-x></div></div>`);
    const input = document
      .getElementById("up")!
      .attachShadow({ mode: "open" })
      .appendChild(Object.assign(document.createElement("input"), { type: "file" }));
    input.title = "All files will be replaced on each upload";
    const st = newScanState();
    const { handles } = scan(st);
    const h = handles.find((x) => x.el === input) ?? {
      id: "u",
      desc: { id: "u", kind: "file", label: input.title, required: false },
      el: input,
      container: input,
      prefilled: false,
      sensitive: false,
      consent: false,
    };
    expect(findDropzones(handles.includes(h as FieldHandle) ? handles : [...handles, h as FieldHandle], st)).toEqual(
      [],
    );
    expect(h.desc.label).toMatch(/^Cover Letter Complement your resume/);
  });

  it("attaches a résumé through a bare Browse button whose input is hidden (SuccessFactors' UI5 uploader, Primatech)", async () => {
    setBody(`<div class="sapMVBox"><h3>Resume</h3>
      <p>Automatically prefill your application by uploading your resume. Supported format: .pdf, .doc, .docx</p>
      <div class="sapUiFup"><form style="display:none"><input type="file" tabindex="-1"></form>
      <button type="button" class="sapMBtn"><span>Browse</span></button><span class="name"></span></div></div>`);
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    let uploaded = "";
    input.addEventListener("change", () => (uploaded = input.files![0].name));
    const st = newScanState();
    const { handles } = scan(st);
    expect(findDropzones(handles, st)).toHaveLength(0); // no pseudo field: the scanned input is the field
    const [h] = handles;
    expect(h.desc).toMatchObject({ kind: "file", label: expect.stringMatching(/^Resume Automatically prefill/) });
    expect(await fillFile(h, meta, btoa("%PDF"))).toMatchObject({ outcome: "ok" });
    expect(uploaded).toBe(meta.fileName);
  });
});

describe("place typeaheads", () => {
  it("search again by the place name when the full place finds nothing (SmartRecruiters)", async () => {
    setBody(`<div><label for="o">Office location</label><input id="o" role="combobox"><div id="res"></div></div>`);
    const input = document.querySelector("input")!;
    const res = document.getElementById("res")!;
    input.addEventListener("input", () => {
      res.innerHTML =
        input.value === "Vancouver"
          ? `<div role="option">Vancouver, British Columbia, Canada</div>`
          : `<div role="option">Cannot find your city? Click here to fill in manually</div>`;
    });
    res.addEventListener("click", (e) => (input.value = (e.target as HTMLElement).textContent!));
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Vancouver, BC", "Vancouver, BC", async () => 0);
    expect(r).toMatchObject({ outcome: "ok", shown: "Vancouver, British Columbia, Canada" });
    expect(input.value).toBe("Vancouver, British Columbia, Canada");
  });

  it("pick a place from a plain list beside the box, which keeps its coordinates (legacy Greenhouse)", async () => {
    setBody(`<div class="field"><label for="loc">Location (City) *</label>
      <input id="loc" name="job_application[location]"><input type="hidden" name="job_application[latitude]">
      <ul class="pelias-results" style="display:none"></ul></div>`);
    const input = document.querySelector<HTMLInputElement>("#loc")!;
    const lat = document.querySelector<HTMLInputElement>("[type=hidden]")!;
    const ul = document.querySelector("ul")!;
    input.addEventListener("input", () => {
      ul.innerHTML =
        input.value.length > 2 ? "<li>Nelson, British Columbia, Canada</li><li>Nelson, Washington</li>" : "";
      ul.style.display = ul.innerHTML ? "" : "none";
      ul.querySelectorAll("li").forEach((li) =>
        li.addEventListener(
          "mousedown",
          () => ((input.value = li.textContent!), (lat.value = "49.1"), (ul.style.display = "none")),
        ),
      );
    });
    const h = scan(newScanState()).handles[0];
    expect(h.desc.kind).toBe("typeahead");
    const r = await fillTypeahead(h, "Nelson", "Nelson, British Columbia, Canada", async () => null);
    expect(r).toMatchObject({ outcome: "ok", shown: "Nelson, British Columbia, Canada" });
    expect(lat.value).toBe("49.1");
  });

  it("search by the country when the picker lists only countries (Wonka)", async () => {
    setBody(`<div><label for="o">Location</label><input id="o" role="combobox"><div id="res"></div></div>`);
    const input = document.querySelector("input")!;
    const res = document.getElementById("res")!;
    input.addEventListener("input", () => {
      res.innerHTML = /^canada$/i.test(input.value) ? `<div role="option">Canada</div>` : "";
    });
    res.addEventListener("click", (e) => (input.value = (e.target as HTMLElement).textContent!));
    const h = scan(newScanState()).handles[0];
    const r = await fillTypeahead(h, "Nelson", "Nelson, British Columbia, Canada", async () => 0);
    expect(r).toMatchObject({ outcome: "ok", shown: "Canada" });
  }, 15000);
});

describe("typeText", () => {
  it("follows focus onward to a popup's box, never to another field", async () => {
    const { typeText } = await import("../../src/content/fill/events");
    setBody(`<input id="prev"><input id="cur"><input id="next"><input id="popup" style="display:none">`);
    const [prev, cur, next, popup] = ["prev", "cur", "next", "popup"].map(
      (id) => document.getElementById(id) as HTMLInputElement,
    );
    cur.focus();
    // A page handing focus back to an earlier field mid-word (Eightfold's selects in the hidden frame).
    cur.addEventListener("input", () => prev.focus(), { once: true });
    await typeText(cur, "Asian", 0);
    expect([prev.value, cur.value]).toEqual(["", "Asian"]);
    cur.value = "";
    cur.focus();
    // Or on to the next field (Eightfold's Consolidated Messenger form).
    cur.addEventListener("input", () => next.focus(), { once: true });
    await typeText(cur, "Not a veteran", 0);
    expect([cur.value, next.value]).toEqual(["Not a veteran", ""]);
    cur.value = "";
    cur.focus();
    // select2 3.x moves focus, with the first key, to its list's search box.
    cur.addEventListener(
      "input",
      () => {
        popup.style.display = "";
        popup.focus();
      },
      { once: true },
    );
    await typeText(cur, "MIT", 0);
    expect([cur.value, popup.value]).toEqual(["M", "IT"]);
  });
});

describe("showsWord", () => {
  it("reads a short answer as picked only when the box shows it as a word", async () => {
    const { showsWord } = await import("../../src/content/fill/dropdown");
    expect(showsWord("No", "No")).toBe(true);
    expect(showsWord("No ×", "No")).toBe(true);
    expect(showsWord("NoRemove", "No")).toBe(true);
    expect(showsWord("Not applicable", "No")).toBe(false);
    expect(showsWord("None", "No")).toBe(false);
    expect(showsWord("Yes, I am", "Yes")).toBe(true);
    expect(showsWord("Canada (+1)", "+1")).toBe(true);
  });
});

describe("fillCheckboxGroup exact", () => {
  it("unticks boxes the page ticked only when the answer is the whole set", async () => {
    const { fillCheckboxGroup } = await import("../../src/content/fill/native");
    setBody(`<fieldset><legend>Contact methods</legend>
      <label><input type="checkbox" name="m" value="e"> Email</label>
      <label><input type="checkbox" name="m" value="s" checked> SMS</label></fieldset>`);
    const h = scan(newScanState()).handles[0];
    await fillCheckboxGroup(h, ["Email"], new Set());
    expect((h.members as HTMLInputElement[]).map((m) => m.checked)).toEqual([true, true]);
    await fillCheckboxGroup(h, ["Email"], new Set(), true);
    expect((h.members as HTMLInputElement[]).map((m) => m.checked)).toEqual([true, false]);
  });
});

describe("ARIA menu selects", () => {
  it("picks from a button's role=menu items (BambooHR's fab-Select), once adopted by the review", async () => {
    const { fillDropdown } = await import("../../src/content/fill/dropdown");
    setBody(`<label for="sel">Province *</label>
      <div class="fab-Select"><button type="button" aria-haspopup="true" aria-expanded="false" aria-label="Province –Select–"><span>–Select–</span></button>
      <select id="sel" aria-hidden="true" hidden><option value=""></option><option>Alberta</option><option>British Columbia</option></select></div>
      <div role="menu" id="menu" hidden></div>`);
    const b = document.querySelector("button")!;
    const menu = document.getElementById("menu")!;
    b.addEventListener("click", () => {
      b.setAttribute("aria-expanded", "true");
      menu.hidden = false;
      menu.innerHTML = `<div role="menuitem">Alberta</div><div role="menuitem">British Columbia</div>`;
      for (const o of menu.children)
        o.addEventListener("click", () => {
          b.querySelector("span")!.textContent = o.textContent;
          menu.hidden = true;
          b.setAttribute("aria-expanded", "false");
        });
    });
    const state = newScanState();
    state.adopted.set(b, { kind: "dropdown", label: "Province", required: true });
    const h = scan(state).handles.find((x) => x.el === b)!;
    expect(h.desc.label).toBe("Province");
    expect(await fillDropdown(h, ["British Columbia"])).toMatchObject({ outcome: "ok" });
    expect(b.textContent).toContain("British Columbia");
  });

  it("scans one its label names through the hidden select, and reads its menu before mapping (Contoso)", async () => {
    const { harvestOptions } = await import("../../src/content/fill/dropdown");
    setBody(`<div><label for="educationLevelId">Highest Education Obtained<span aria-hidden="true"> *</span></label></div>
      <div data-fabric-component="Select"><div><div><button type="button" aria-haspopup="true" aria-expanded="false"
        data-menu-id="fab-menu40" aria-label="Highest Education Obtained –Select–"><div>–Select–</div></button></div></div>
      <select id="educationLevelId" aria-hidden="true" required style="opacity:0;height:0;width:0;position:absolute"><option value=""></option></select></div>`);
    const b = document.querySelector("button")!;
    // Live, its menu showed about 400 ms after the latest click.
    let timer: ReturnType<typeof setTimeout> | undefined;
    b.addEventListener("click", () => {
      if (b.getAttribute("aria-expanded") === "true") {
        b.setAttribute("aria-expanded", "false");
        document.getElementById("fab-menu40")?.remove();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        b.setAttribute("aria-expanded", "true");
        const menu = Object.assign(document.createElement("div"), { id: "fab-menu40" });
        menu.setAttribute("role", "menu");
        menu.innerHTML = ["GED or Equivalent", "High School", "Some College"]
          .map((t) => `<div role="menuitem">${t}</div>`)
          .join("");
        // A list that scrolls, read within the budget once open: the budget used to count the slow opening too.
        menu.style.overflowY = "auto";
        Object.defineProperties(menu, { scrollHeight: { value: 400 }, clientHeight: { value: 200 } });
        document.body.append(menu);
      }, 400);
    });
    const h = scan(newScanState()).handles.find((x) => x.el === b)!;
    expect([h.desc.kind, h.desc.label, h.desc.required]).toEqual(["dropdown", "Highest Education Obtained", true]);
    expect(await harvestOptions(h, 400)).toEqual(["GED or Equivalent", "High School", "Some College"]);
  });
});

describe("haltFill (overlay Stop)", () => {
  it("throws on the next write and ends a fill's waits, but not a non-fill wait", async () => {
    const { dispatching, haltFill, waitFor } = await import("../../src/content/fill/events");
    const fillWait = waitFor(() => false, 60_000);
    const submitWait = waitFor(() => document.body.dataset.done, 200, false);
    haltFill(true);
    try {
      expect(await fillWait).toBeNull();
      expect(await waitFor(() => false, 60_000)).toBeNull();
      expect(() => dispatching(() => 1)).toThrow("Stopped");
      document.body.dataset.done = "yes";
      expect(await submitWait).toBe("yes");
    } finally {
      haltFill(false);
      delete document.body.dataset.done;
    }
    expect(dispatching(() => 1)).toBe(1);
  });
});

describe("a dropdown filled from the one before it", () => {
  const form = `<select id="how"><option value="">Please Select</option><option value="b">Job Board</option></select>
    <select id="source" required><option value="">Please Select</option></select>`;
  const at = (id: string) => document.getElementById(id) as HTMLSelectElement;

  it("gets its choices by choosing the one before it again (Parallax)", async () => {
    setBody(form);
    at("how").value = "b";
    // Bound late, as the page did, and only to a change of value.
    let held = "b";
    at("how").addEventListener("change", () => {
      if (at("how").value === held) return;
      held = at("how").value;
      if (held) at("source").insertAdjacentHTML("beforeend", '<option value="1">LinkedIn</option>');
    });
    expect(await wakeSelect(at("source"))).toBe(true);
    expect(at("how").value).toBe("b");
  });

  it("leaves one whose neighbour isn't answered alone", async () => {
    setBody(form);
    const changed = vi.fn();
    at("how").addEventListener("change", changed);
    expect(await wakeSelect(at("source"))).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("choices and dates that take only a person's way in", () => {
  it("presses a radio's label when the page cancels a click on the radio it hides (Bootstrap)", async () => {
    setBody(`<fieldset><legend>May we text you?</legend>
      <label class="btn"><input type="radio" name="sms" value="true" required> Yes</label>
      <label class="btn"><input type="radio" name="sms" value="false" required> No</label></fieldset>`);
    for (const i of document.querySelectorAll("input"))
      i.addEventListener("click", (e) => (e.stopPropagation(), e.preventDefault()));
    for (const l of document.querySelectorAll("label"))
      l.addEventListener("click", (e) => (e.preventDefault(), (l.querySelector("input")!.checked = true)));
    const h = scan(newScanState()).handles[0];
    expect(await fillRadio(h, "No")).toMatchObject({ outcome: "ok" });
    expect(document.querySelector<HTMLInputElement>("input:checked")!.value).toBe("false");
  });

  /** A readonly box, its calendar beside it, each arrow named by the month it leads to. */
  const calendar = (attrs = "required") => {
    setBody(`<div><label for="d">When can you start?</label><div><input id="d" class="form-input-date" readonly ${attrs}
      placeholder="December 28, 2026"></div><div role="tooltip" id="cal"></div></div>`);
    const M = ["January", "February", "March", "April", "May", "June"];
    let at = -1; // December 2026
    const name = (i: number) => (i < 0 ? `${["November", "December"][i + 2]} 2026` : `${M[i]} 2027`);
    const draw = () => {
      const day = (n: number, other = "") => `<button type="button" class="day ${other}">${n}</button>`;
      document.querySelector("#cal")!.innerHTML = `<button type="button" aria-label="${name(at - 1)}"></button>
        <label aria-live="polite">${name(at)}</label><button type="button" aria-label="${name(at + 1)}"></button>
        ${day(1, "day--not-this-month")}${Array.from({ length: 30 }, (_, i) => day(i + 1)).join("")}`;
      const [back, on, ...days] = document.querySelectorAll<HTMLElement>("#cal button");
      back.onclick = () => (at--, draw());
      on.onclick = () => (at++, draw());
      for (const d of days)
        d.onclick = () => {
          const month = d.className.includes("not-this") ? "WRONG" : name(at).split(" ")[0];
          document.querySelector<HTMLInputElement>("#d")!.value = `${month} ${d.textContent}, ${name(at).slice(-4)}`;
        };
    };
    draw();
  };
  it("picks the day in the calendar of a required date box that takes no typing", async () => {
    calendar();
    const [h] = scan(newScanState()).handles;
    expect(await fillText(h, "2027-05-01")).toMatchObject({ outcome: "ok", shown: "May 1, 2027" });
  });
  it("leaves alone a readonly date nothing requires, or that holds one", () => {
    calendar("");
    expect(scan(newScanState()).handles).toHaveLength(0);
    calendar(`required value="May 1, 2027"`);
    expect(scan(newScanState()).handles).toHaveLength(0);
  });

  it("types a date the way the page's error asks for it (Cornerstone)", async () => {
    setBody(
      `<label for="d">Start Date</label><div><input id="d" type="text" required><span class="p-calendar"></span><div></div></div>`,
    );
    const el = document.querySelector("input")!;
    el.addEventListener("focusout", () => {
      if (/^\d\d\/\d{4}$/.test(el.value)) return void el.setAttribute("aria-invalid", "false");
      el.value = "";
      el.setAttribute("aria-invalid", "true");
      el.parentElement!.lastElementChild!.innerHTML = `<p role="alert">Please enter a valid date in the format of mm/yyyy.</p>`;
    });
    const h = scan(newScanState()).handles[0];
    expect(await fillText(h, "2026-01")).toMatchObject({ outcome: "ok" });
    expect(el.value).toBe("01/2026");
  });
});

describe("react-select with several picks (ADP)", () => {
  /** ADP's: its class names carry no "select__", its picks show as chips beside the box, and its list leaves them out. */
  function office(options: string[], several = true) {
    setBody(`<form><label for="q">Which Microsoft Office applications are you proficient in? (Select all that apply.)*</label>
      <div class="css-b62m3t-container"><div class="MDFSelectBox__control">
      <div class="MDFSelectBox__value-container${several ? " MDFSelectBox__value-container--is-multi" : ""}">
      <div class="MDFSelectBox__input-container"><input id="q" class="MDFSelectBox__input" type="text" role="combobox"
        aria-autocomplete="list" aria-haspopup="true" aria-expanded="false" required></div></div></div></div></form>`);
    const box = document.querySelector<HTMLInputElement>("#q")!;
    const picked: string[] = [];
    const close = () => {
      document.querySelector("#q-list")?.remove();
      box.setAttribute("aria-expanded", "false");
    };
    const draw = () => {
      close();
      const left = options.filter((o) => !picked.includes(o) && o.toLowerCase().includes(box.value.toLowerCase()));
      const rows = left.map((o) => `<div role="option">${o}</div>`).join("") || "<div>No options</div>";
      const list = `<div id="q-list" role="listbox" class="MDFSelectBox__menu-list" aria-multiselectable="${several}">${rows}</div>`;
      document.querySelector(".css-b62m3t-container")!.insertAdjacentHTML("beforeend", list);
      box.setAttribute("aria-expanded", "true");
      box.setAttribute("aria-controls", "q-list");
      for (const o of document.querySelectorAll("#q-list [role=option]"))
        o.addEventListener("click", () => {
          picked.push(o.textContent!);
          const chip = `<div class="MDFSelectBox__multi-value"><div class="MDFSelectBox__multi-value__label">${o.textContent}</div></div>`;
          document.querySelector(".MDFSelectBox__input-container")!.insertAdjacentHTML("beforebegin", chip);
          box.value = "";
          close();
        });
    };
    box.addEventListener("input", draw);
    box.addEventListener("mousedown", draw);
    box.addEventListener("blur", () => {
      box.value = "";
      close();
    });
    return picked;
  }
  const deps = {
    signal: new AbortController().signal,
    documents: [],
    getDocument: async () => null,
    harvested: new Map(),
    checkedByUs: new Set<Element>(),
    choose: async (_h: FieldHandle, a: string, o: string[]) => {
      const i = o.findIndex((x) => a.includes(x));
      return i < 0 ? null : [i];
    },
  } as unknown as Parameters<typeof fill>[2];
  const apps = ["Microsoft Word", "Microsoft Excel", "Microsoft PowerPoint", "Microsoft Outlook"];

  it("picks each one by itself, and leaves those picked already", async () => {
    const picked = office(apps);
    const [h] = scan(newScanState()).handles;
    const r = await fill(h, { type: "intended", answer: "Microsoft Excel, Microsoft Word" }, deps);
    expect(r).toMatchObject({ outcome: "ok" });
    expect([...picked].sort()).toEqual(["Microsoft Excel", "Microsoft Word"]);
    const all = { type: "intended", answer: "Microsoft Excel | Microsoft Word | Microsoft PowerPoint" } as const;
    expect(await fill(h, all, deps)).toMatchObject({ outcome: "ok" });
    expect(await fill(h, all, deps)).toMatchObject({ outcome: "ok" });
    expect([...picked].sort()).toEqual(["Microsoft Excel", "Microsoft PowerPoint", "Microsoft Word"]);
  }, 15_000);

  it("keeps an option whole when its own text holds a comma", async () => {
    const picked = office(["Vancouver, BC", "Victoria, BC"]);
    const [h] = scan(newScanState()).handles;
    expect(await fill(h, { type: "intended", answer: "Vancouver, BC" }, deps)).toMatchObject({ outcome: "ok" });
    expect(picked).toEqual(["Vancouver, BC"]);
  });

  it("takes one pick where the box takes one", async () => {
    const picked = office(["Vancouver, BC", "Victoria, BC"], false);
    const [h] = scan(newScanState()).handles;
    await fill(h, { type: "intended", answer: "Vancouver, BC" }, deps);
    expect(picked).toEqual(["Vancouver, BC"]);
  });
});
