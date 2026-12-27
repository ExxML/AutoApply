// The Profile editor's panels: each title is keyed by the item it starts at, which a renamed path would lose silently.
import { expect, it } from "vitest";
import { PROFILE_GROUPS } from "../../src/options/profileFields";

it("starts every Profile panel at one of its page's items, the first at the top", () => {
  for (const { id, panels, items } of PROFILE_GROUPS) {
    if (!panels) continue;
    const starts = items.map((i) => i.path).filter((p) => p in panels);
    expect(starts, id).toEqual(Object.keys(panels));
    expect(starts[0], id).toBe(items[0].path);
  }
});
