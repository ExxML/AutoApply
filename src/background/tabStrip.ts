import { serial } from "./yolo/applicationStore";

/** YOLO's tab groups, one of each per window. */
export const GROUPS = {
  /** The job being applied for. */
  running: "AutoApply",
  /** Tabs stopped until the user does something there: a CAPTCHA, or a step YOLO couldn't finish. */
  waiting: "AutoApply Needs You",
  /** Filled applications for the user to submit. */
  review: "AutoApply Review",
} as const;
export type Group = (typeof GROUPS)[keyof typeof GROUPS];

/** Chrome refuses every edit to its tabs while the user drags one: tries again until they let go. */
export async function whenTabsFree<T>(edit: () => Promise<T>, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100)))
    try {
      return await edit();
    } catch (e) {
      if (Date.now() > end || !/cannot be edited right now/i.test((e as Error)?.message ?? "")) throw e;
    }
}

/**
 * Chrome freezes a collapsed group's tabs within seconds (tab.frozen), stopping the page's own scripts mid-application
 * (Greenhouse's school search never answered).
 */
export async function expandGroup(groupId = -1) {
  if (groupId >= 0) await whenTabsFree(() => chrome.tabGroups.update(groupId, { collapsed: false }));
}

const joining = serial();
/**
 * Puts the tab in its window's group of that name, made if there is none. Only the review group may be collapsed: it
 * starts so, unless the user is on the tab. Never throws: the tab works as well outside a group.
 */
export const joinGroup = (tabId: number, title: Group) =>
  joining(async () => {
    const { windowId, active } = await chrome.tabs.get(tabId);
    const [group] = await chrome.tabGroups.query({ title, windowId });
    const groupId = await whenTabsFree(() =>
      chrome.tabs.group({ tabIds: tabId, ...(group ? { groupId: group.id } : { createProperties: { windowId } }) }),
    );
    if (!group)
      await whenTabsFree(() =>
        chrome.tabGroups.update(groupId, { title, collapsed: title === GROUPS.review && !active }),
      );
    else if (title !== GROUPS.review) await expandGroup(groupId);
  }).catch(() => undefined);

/** Leaves the tab to the user, outside YOLO's groups. */
export const leaveGroup = (tabId: number) => chrome.tabs.ungroup(tabId).catch(() => undefined);
