// `rig smoke`: every endpoint the native apps brought, then the most used older ones, with a Bearer token only. Each
// answer is checked against the endpoint's contract of this worktree. It takes back what it makes (one push device, one
// shared review, one shared position) and clears the user's bio, so it takes only spare letters.
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { call, errorCode, type ApiResult } from "./api";
import { closeAllSessions, Session } from "./clerk";
import { log, LOCAL, print } from "./env";

type Def = { id: string; method: string; path: string; response?: { safeParse(v: unknown): { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } } }; responseFormat?: string };
type Expect = number | { status: number; code: string };
const REGISTRY = path.resolve(import.meta.dirname, "../../../../packages/contracts/src/http/registry/index.ts");

const shape = (v: unknown): string =>
  Array.isArray(v) ? `[${v.length}]` : v && typeof v === "object" ? `{${Object.keys(v).slice(0, 9).join(", ")}${Object.keys(v).length > 9 ? ", …" : ""}}` : String(v);

export async function smoke(letter: string, admin: string): Promise<number> {
  const { HTTP_ENDPOINTS } = (await import(pathToFileURL(REGISTRY).href)) as { HTTP_ENDPOINTS: Def[] };
  const defs = new Map(HTTP_ENDPOINTS.map((d) => [d.id, d]));
  const me = await Session.open(letter);
  const boss = await Session.open(admin);
  let failed = 0;
  let count = 0;

  async function hit(id: string, given: { who?: Session | null; params?: Record<string, string>; query?: string; body?: unknown; expect?: Expect; note?: string; idem?: boolean } = {}): Promise<any> {
    const def = defs.get(id);
    if (!def) throw new Error(`no endpoint ${id} in the registry`);
    const url = def.path.replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent(given.params?.[k] ?? "missing")) + (given.query ? `?${given.query}` : "");
    const want = typeof given.expect === "object" ? given.expect : { status: given.expect ?? 200, code: null };
    let r: ApiResult;
    try {
      r = await call(given.who === undefined ? me : given.who, def.method, url, given.body, { "x-rc-client": "ios/1.0.0 (1)", ...(given.idem ? { "Idempotency-Key": randomUUID() } : {}) });
    } catch (e) {
      failed++;
      print(`FAIL ${def.method} ${url} ${(e as Error).message}`);
      return null;
    }
    const problems: string[] = [];
    if (r.status !== want.status) problems.push(`expected ${want.status}`);
    if (want.code && !errorCode(r).startsWith(want.code)) problems.push(`expected ${want.code}`);
    const payload = def.responseFormat === "legacy" ? r.json : r.json?.data;
    if (r.status < 300 && r.status !== 204 && def.response) {
      const parsed = def.response.safeParse(payload);
      if (!parsed.success) problems.push(`contract: ${parsed.error!.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    }
    count++;
    if (problems.length) failed++;
    print(`${problems.length ? "FAIL" : "ok  "} ${def.method} ${url} ${r.status} ${r.ms}ms ${r.headers.get("x-rc-served-by") ?? "site"} ${r.status >= 400 ? errorCode(r) : r.status === 204 ? "" : shape(payload)}${given.note ? `  (${given.note})` : ""}${problems.length ? `  << ${problems.join(", ")}` : ""}`);
    return payload;
  }

  print(`-- new endpoints, ${LOCAL ? "local server" : "deployed dev site"}, user ${letter}, admin ${admin}`);
  for (const platform of ["ios", "android"]) await hit("help.content", { who: null, query: `platform=${platform}` });
  for (const id of ["terms", "privacy", "cookies", "licenses", "delete-account"]) await hit("legal.content", { who: null, params: { id }, query: "platform=ios" });
  const legends = await hit("catalog.legends", { who: null });
  const legend = (legends?.items ?? legends?.legends ?? legends)?.[0]?.slug;
  if (legend) await hit("catalog.legends.get", { who: null, params: { slug: legend } });
  const lessons = await hit("catalog.lessons.list", { who: null });
  const lesson = (lessons?.items ?? lessons?.lessons)?.[0]?.slug;
  if (lesson) await hit("learn.lessons.get", { params: { slug: lesson } });
  const hub = await hit("play.hub");
  if (hub?.positions?.[0]) await hit("play.legend.resume", { params: { slug: hub.positions[0].slug } });
  const profile = await hit("me.profile.get", { note: "for the next one" });
  await hit("me.profile.overview", profile?.username ? {} : { expect: { status: 404, code: "not_found/no_username" }, note: "this user has no username yet" });
  await hit("me.blocks.list");
  await hit("train.prefs.get");
  const deviceId = randomUUID();
  await hit("me.pushDevices.create", { body: { transport: "apns", token: "ab".repeat(32), apnsEnv: "sandbox", appId: "tech.playchess.app", deviceId, appVersion: "1.0.0" }, expect: 201 });
  await hit("me.pushDevices.delete", { query: `deviceId=${deviceId}`, expect: 204 });
  await hit("accounts.preview", { params: { provider: "chesscom" }, query: "username=hikaru" });
  await hit("accounts.lichess.exchange", {
    body: { code: "not-a-real-code", codeVerifier: "a".repeat(64), redirectUri: "tech.playchess.app:/lichess", context: "settings" },
    idem: true,
    expect: { status: 502, code: "upstream_unavailable" },
    note: "a made-up code: Lichess refuses it",
  });
  await hit("billing.iap.apple", { body: { signedTransaction: `${"a".repeat(40)}.${"b".repeat(40)}.${"c".repeat(40)}` }, idem: true, expect: { status: 400, code: "" }, note: "a made-up transaction" });
  await hit("billing.iap.google", { body: { productId: "coaching", purchaseToken: "x".repeat(40) }, idem: true, expect: { status: 503, code: "" }, note: "Google is not configured here" });
  const ref = (await call(me, "GET", "/api/me")).json?.data?.user?.ref;
  if (ref) await hit("admin.users.clearProfile", { who: boss, params: { ref }, body: { fields: ["bio"] }, idem: true, note: `bio of ${letter}, was ${profile?.bio ? "set" : "empty"}` });
  await hit("admin.users.clearProfile", { params: { ref: ref ?? "x" }, body: { fields: ["bio"] }, idem: true, expect: { status: 403, code: "forbidden" }, note: "not an admin" });
  // A shared position: the admin switches it off (once), then nobody can open it.
  const shared = await hit("shared-positions.create", { body: { fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2" }, expect: 201, idem: true, note: "for the next ones" });
  if (shared?.code) {
    const params = { code: shared.code as string };
    await hit("admin.shares.takeDown", { params, idem: true, expect: { status: 403, code: "forbidden" }, note: "not an admin" });
    const first = await hit("admin.shares.takeDown", { who: boss, params, idem: true });
    const again = await hit("admin.shares.takeDown", { who: boss, params, idem: true, note: "a repeat" });
    if (first?.takenDown !== true || again?.takenDown !== false) {
      failed++;
      print(`FAIL take-down answered ${first?.takenDown}, then ${again?.takenDown}; expected true, then false`);
    }
    await hit("shared-positions.get", { who: null, params, expect: { status: 410, code: "gone" }, note: "after the take-down" });
  }
  await hit("webhook.appStore", { who: null, body: { signedPayload: "a.b.c" }, expect: { status: 401, code: "" }, note: "forged" });
  await hit("webhook.googlePlay", { who: null, body: { message: {} }, expect: { status: 503, code: "not_configured" }, note: "Google is not configured here" });

  const games = await hit("me.games", { query: "limit=30" });
  const reviewed = (games ?? []).find((g: any) => g.analysisStatus === "done");
  if (!reviewed) log("no reviewed game: run `rig seed` for this user first; the review and share calls are left out");
  else {
    const p = { ref: reviewed.ref };
    await hit("review.completeView", { params: p });
    await hit("review.get", { params: p });
    const share = await hit("share.create", { params: p, body: { showUsername: false }, expect: 201, idem: true });
    if (share?.code) {
      await hit("share.get", { who: null, params: { code: share.code } });
      await call(me, "DELETE", `/api/share/${share.code}`);
      await hit("share.get", { who: null, params: { code: share.code }, query: `t=${Date.now()}`, expect: { status: 410, code: "gone" }, note: "after the owner turned it off" });
    }
  }

  print("-- the most used older endpoints");
  const queries: Record<string, string> = { "tournaments.list": "tab=upcoming", "catalog.openings.index": "family=b", "coach.context": "scope=general" };
  for (const id of ["me.get", "home.get", "me.preferences.get", "train.today", "train.bank", "train.themes", "train.weakness.get", "billing.membership", "accounts.list", "import.status", "tournaments.list", "catalog.openings.index", "coach.context", "socket-token.get", "me.badges", "me.stats", "health.get"])
    await hit(id, { query: queries[id] });

  await closeAllSessions();
  print(`${failed ? "FAIL" : "PASS"} ${count - failed} of ${count}`);
  return failed ? 1 : 0;
}
