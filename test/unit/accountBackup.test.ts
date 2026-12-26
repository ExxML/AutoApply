// Site accounts and the Gmail token through an export: decrypted by one browser, encrypted by another with its own key.
import { beforeEach, describe, expect, it } from "vitest";
import { installChromeMock, installIndexedDbMock } from "./chromeMock";
import { accountStates, exportAccounts, importAccounts, updateAccount } from "../../src/background/yolo/accounts";
import { importRefreshToken, refreshToken } from "../../src/background/yolo/gmail";
import { deleteDeviceKey, getAccount, saveAccount } from "../../src/background/yolo/vault";

/** A new browser: empty storage and no key. */
async function newBrowser() {
  installChromeMock();
  installIndexedDbMock();
  await deleteDeviceKey();
}
beforeEach(newBrowser);

describe("account backups", () => {
  it("moves logins, with what is known against them, to a browser with another key", async () => {
    await saveAccount("a.test", "ada@example.com", "made-up-1", 5);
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
    await deleteDeviceKey();
    expect(await exportAccounts()).toEqual({ accounts: {}, unreadable: ["a.test"] });
  });
});
