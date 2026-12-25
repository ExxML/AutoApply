// What e2e/trapCases.spec.ts bundles into each case's page: the scan, the review's snapshot and YOLO's button finder.
import { pageLayout } from "../../src/content/scan/cover";
import { newScanState, scan } from "../../src/content/scan/fields";
import { seenBox } from "../../src/content/scan/traps";
import { snapshot } from "../../src/content/review/snapshot";
import { findSubmit } from "../../src/content/yolo/nav";
import { defangDeep } from "../../src/shared/injection";

const harness = {
  /** The names of the fields scanned, and all that is read of the page. */
  scan() {
    const state = newScanState();
    const { handles } = scan(state);
    const text = snapshot({
      fieldOf: () => undefined,
      shown: () => "",
      excluded: (el) => state.excluded.get(el),
      unknownState: () => undefined,
    }).text;
    return {
      names: handles.map((h) => h.el.getAttribute("name")),
      why: [...document.querySelectorAll("[name=x]")].map((el) => state.excluded.get(el)),
      // As a request sends it (background/index.ts).
      fields: JSON.stringify(defangDeep(handles.map((h) => h.desc))),
      snapshot: defangDeep(text),
    };
  },
  submit: () => findSubmit()?.id,
  accountBoxes: () =>
    [...document.querySelectorAll("input")].filter((i) => seenBox(i, pageLayout())).map((i) => i.name),
};
export type Harness = typeof harness;
Object.assign(window, { harness });
