/** Chrome refuses every edit to its tabs while the user drags one: tries again until they let go. */
export async function whenTabsFree<T>(edit: () => Promise<T>, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100)))
    try {
      return await edit();
    } catch (e) {
      if (Date.now() > end || !/cannot be edited right now/i.test((e as Error)?.message ?? "")) throw e;
    }
}
