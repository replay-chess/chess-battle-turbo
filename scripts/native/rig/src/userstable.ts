import { call } from "./api";
import { Session } from "./clerk";
import { log, print } from "./env";
import { readLock, warnAboutPlaywright } from "./locks";
import { LETTERS, useOf } from "./users";

const SHOWN_WHEN_OFF = ["account-v3", "admin-v3", "launch-edge"];

export async function usersTable(offline: boolean): Promise<void> {
  warnAboutPlaywright();
  const rows = new Map<string, string[]>();
  const off = new Map<string, number>();
  let read = 0;
  const one = async (letter: string) => {
    const lock = readLock(letter);
    const busy = lock ? `BUSY: ${lock.what} (${Math.round((Date.now() - lock.since) / 60_000)} min)` : "";
    if (offline) return void rows.set(letter, [letter, useOf(letter), "", "", "", busy]);
    let s: Session | null = null;
    try {
      s = await Session.open(letter);
      const r = await call(s, "GET", "/api/me");
      const me = r.json?.data;
      if (!me?.user) return void rows.set(letter, [letter, useOf(letter), `HTTP ${r.status}`, "", "", busy]);
      read++;
      for (const [flag, on] of Object.entries(me.flags)) if (!on) off.set(flag, (off.get(flag) ?? 0) + 1);
      const trial = me.entitlement.trial;
      const state = me.entitlement.member ? me.entitlement.state : `non-member (${trial.eligible ? "trial available" : "trial used"})`;
      rows.set(letter, [letter, useOf(letter), state + (me.user.role === "admin" ? ", admin" : ""), me.user.onboarded ? "done" : `at ${me.onboarding?.step ?? "?"}`, `${me.badges?.bankDue ?? "-"}`, busy]);
    } catch (err) {
      rows.set(letter, [letter, useOf(letter), (err as Error).message.slice(0, 60), "", "", busy]);
    } finally {
      await s?.close();
    }
  };
  const queue = [...LETTERS];
  await Promise.all(Array.from({ length: offline ? 1 : 3 }, async () => {
    for (let l = queue.shift(); l; l = queue.shift()) await one(l);
  }));
  const head = ["user", "tonight", "membership", "onboarding", "due", "now"];
  const all = [head, ...LETTERS.map((l) => rows.get(l)!)];
  const width = head.map((_, i) => Math.max(...all.map((r) => r[i]!.length)));
  for (const r of all) print(r.map((c, i) => c.padEnd(width[i]!)).join("  ").trimEnd());
  if (offline) return;
  const everywhere = [...off].filter(([, n]) => n === read).map(([f]) => f);
  const some = [...off].filter(([, n]) => n < read).map(([f, n]) => `${f} (${n} of ${read})`);
  print(`\nflags off for every user read: ${everywhere.join(", ") || "none"}${some.length ? `\nflags off for some: ${some.join(", ")}` : ""}`);
  if (everywhere.some((f) => SHOWN_WHEN_OFF.includes(f) && f === "account-v3")) {
    log("account-v3 off: delete account, export, username, pause and payment method answer 404 on dev");
  }
}
