// What YOLO knows of a site account besides its password (vault.ts), kept across jobs so that no account gets locked:
// a password the site refused is never tried again, a reset is asked for once a day, and an account the site locked or
// that only the user can fix is left alone, the queue's other jobs for it waiting. Dayforce, one account for all its
// employers, locked it after three jobs had each tried a password it had refused (2026-12-23).
import { createStorage } from "../../shared/storage";
import type { AccountBackup, AccountState, QueueItem } from "../../shared/yolo";
import { getAccount, saveAccount } from "./vault";

const store = createStorage("background");
const HOUR = 3600_000;
/** Longer than the locks seen (Dayforce's and Workday's: 30 minutes). */
export const LOCK_MS = HOUR;
export const RESET_MS = 24 * HOUR;

export const accountStates = () => store.get("accountState");

export async function updateAccount(key: string, patch: Partial<AccountState>) {
  const all = await accountStates();
  all[key] = { ...{ resetAt: 0, resetFor: "", until: 0, why: "" }, ...all[key], ...patch };
  await store.set({ accountState: all });
}

/** Its password works, was replaced by the user, or is gone: nothing known against it. */
export async function clearAccount(key: string) {
  const { [key]: old, ...rest } = await accountStates();
  if (old) await store.set({ accountState: rest });
}

/** Every site account for an export, and the sites left out because this browser can't decrypt their password. */
export async function exportAccounts() {
  const [vault, states] = [await store.get("vault"), await accountStates()];
  const accounts: Record<string, AccountBackup> = {};
  const unreadable: string[] = [];
  for (const site of new Set([...Object.keys(vault), ...Object.keys(states)])) {
    const login = await getAccount(site).catch(() => null);
    if (vault[site] && !login) unreadable.push(site);
    else
      accounts[site] = {
        ...(login ? { login: { ...login, createdAt: vault[site].createdAt, company: vault[site].company } } : {}),
        ...(states[site] ? { state: states[site] } : {}),
      };
  }
  return { accounts, unreadable };
}

/**
 * An export's accounts, each with what was known against it, so a password refused there isn't tried here. A site with
 * a login here keeps it: the export's may be from before a password reset, and trying it could lock the account.
 */
export async function importAccounts(accounts: Record<string, AccountBackup>) {
  const vault = await store.get("vault");
  for (const [site, { login, state }] of Object.entries(accounts)) {
    if (vault[site]) continue;
    // Its state first: no run may see the password without what is known against it.
    await clearAccount(site);
    if (state) await updateAccount(site, state);
    if (login) await saveAccount(site, login.email, login.password, login.createdAt, login.company);
  }
}

/** Why the account is left alone for now, else "". `user`: the user started this run, so it goes on unless it's locked. */
export const heldFor = (s: AccountState | undefined, user = false): string =>
  s && s.until > Date.now() && (s.locked || !user) ? s.why : "";

/**
 * Whether a queued job waits for its account: one that came to its sign-in before (`account`). Not by its site alone:
 * many Dayforce and Workday jobs take applications without an account.
 */
export const jobWaits = (i: QueueItem, states: Record<string, AccountState>) =>
  !!i.account && !!heldFor(states[i.account]);
