// Which deployment is this? One rule for the web provider's adapter and the stores: the live one takes only live money.
// Pure (the env object is passed in).
export function isProductionApp(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.APP_ENV?.trim() === "production" || env.NEXT_PUBLIC_APP_ENV?.trim() === "production";
}
