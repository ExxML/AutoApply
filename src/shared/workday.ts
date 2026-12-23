/**
 * The company whose Workday an address is on: named by its host (acme.wd5.myworkdayjobs.com) or, on the hosts every
 * company shares, by its path (wd5.myworkday.com/acme/, wd1.myworkdaysite.com/en-US/recruiting/acme/).
 */
export function workdayTenant({ hostname, pathname }: Pick<URL, "hostname" | "pathname">): string {
  const own = hostname.split(".")[0];
  const inPath = pathname.split("/").find((s) => s && !/^([a-z]{2}-[a-z]{2}|recruiting)$/i.test(s));
  return ((/^wd\d*$/i.test(own) && inPath) || own).toLowerCase();
}
