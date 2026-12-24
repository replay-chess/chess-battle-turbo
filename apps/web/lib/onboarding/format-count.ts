// 12345 → "12,345": the Link and Confirm steps' game counts. Its own module so neither step loads the other's view
// helpers for it (ci-resume, the onboarding First Load JS budgets).
export function formatCount(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString("en-US");
}
