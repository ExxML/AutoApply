// Site accounts and the Gmail token through an export: decrypted by one browser, encrypted by another with its own key.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeMock, installIndexedDbMock } from "./chromeMock";

let accountStates: typeof import("../../src/background/yolo/accounts").accountStates;
let exportAccounts: typeof import("../../src/background/yolo/accounts").exportAccounts;
let importAccounts: typeof import("../../src/background/yolo/accounts").importAccounts;
let updateAccount: typeof import("../../src/background/yolo/accounts").updateAccount;
let importRefreshToken: typeof import("../../src/background/yolo/gmail").importRefreshToken;
let refreshToken: typeof import("../../src/background/yolo/gmail").refreshToken;
let getAccount: typeof import("../../src/background/yolo/vault").getAccount;
let saveAccount: typeof import("../../src/background/yolo/vault").saveAccount;

/** An empty key database, and a restarted worker: vault.ts holds the key in memory. */
async function loseKey() {
  installIndexedDbMock();
  vi.resetModules();
  ({ accountStates, exportAccounts, importAccounts, updateAccount } =
    await import("../../src/background/yolo/accounts"));
  ({ importRefreshToken, refreshToken } = await import("../../src/background/yolo/gmail"));
  ({ getAccount, saveAccount } = await import("../../src/background/yolo/vault"));
}

/** A new browser: empty storage and no key. */
async function newBrowser() {
  installChromeMock();
  await loseKey();
}
beforeEach(newBrowser);

describe("account backups", () => {
  it("moves logins, with what is known against them, to a browser with another key", async () => {
    await saveAccount("a.test", "ada@example.com", "made-up-1", 5, "Acme");
    await saveAccount("b.test", "ada@example.com", "made-up-2", 6);
    await updateAccount("b.test", { refused: true, resetAt: 7 });
    await updateAccount("c.test", { exists: true });
    await importRefreshToken("token");
    const { accounts, unreadable } = await exportAccounts();
    const gmail = await refreshToken();
    expect(unreadable).toEqual([]);

    await newBrowser();
    expect(await refreshToken()).toBe("");
    await importAccounts(JSON.parse(JSON.stringify(accounts)));
    await importRefreshToken(gmail);
    expect(await getAccount("a.test")).toEqual({ email: "ada@example.com", password: "made-up-1" });
    expect(await getAccount("b.test")).toEqual({ email: "ada@example.com", password: "made-up-2" });
    expect(await accountStates()).toMatchObject({
      "b.test": { refused: true, resetAt: 7 },
      "c.test": { exists: true },
    });
    expect(await refreshToken()).toBe("token");
    expect((await exportAccounts()).accounts).toEqual(accounts);
    expect(accounts["a.test"].login?.company).toBe("Acme");
    expect(accounts["b.test"].login?.company).toBeUndefined();
  });

  it("never replaces a login this browser has, nor what is known against it", async () => {
    await saveAccount("a.test", "ada@example.com", "current");
    await updateAccount("a.test", { refused: true });
    await importAccounts({ "a.test": { login: { email: "ada@example.com", password: "older", createdAt: 1 } } });
    expect((await getAccount("a.test"))?.password).toBe("current");
    expect((await accountStates())["a.test"].refused).toBe(true);
  });

  it("names the sites whose password can't be decrypted instead of exporting them without it", async () => {
    await saveAccount("a.test", "ada@example.com", "made-up-1");
    await loseKey();
    expect(await exportAccounts()).toEqual({ accounts: {}, unreadable: ["a.test"] });
  });
});
