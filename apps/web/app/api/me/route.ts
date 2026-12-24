// GET /api/me (plan §7.4 A3, §5.2): the signed-in viewer as MeData. One getViewer() (route() loads it: one statement)
// plus getFlags() (PostHog local evaluation, no network when warm). Declared side effect `provision_user`: a first
// request that beats the Clerk user.created webhook creates the users row (lib/auth/provision-user.ts); a Clerk user
// without a verified email gets 502 upstream_unavailable { provider: "clerk", kind } from the viewer loader.
// Cache tier private-etag: `private, no-cache` + a strong ETag, so a focus refetch with no change is a 304.
// P4 (FIX-1): `entitlement.trial.eligible` also asks the trial ledger (lib/billing/trial-eligibility.ts) while the row
// says eligible, so /pricing never offers a trial the checkout would refuse.
import { DeleteAccountBody } from "@repo/contracts/http/account";
import { accountEndpoints, meEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps, serverBuildId } from "@/lib/api/context";
import { readBodyBounded, route } from "@/lib/api/route";
import { meDataOf } from "@/lib/auth/viewer-dto";
import { storeTokenFor } from "@/lib/billing/stores/token";
import { withLedgerEligibility } from "@/lib/billing/trial-eligibility";
import { getFlags } from "@/lib/flags";

export const dynamic = "force-dynamic";

// ME-1 (GET) needs 10 s, ME-15 (DELETE, phase-10 plan §7.1) 30 s: Vercel's limit is per file, so the larger one.
export const maxDuration = 30;

export const GET = route(meEndpoints.get, async (ctx) => {
  // auth "user": route() answered 401 already when there is no viewer.
  const deps = getRouteDeps();
  // trial.eligible asks the trial ledger (plan 7.2, 8.4.3; FIX-1): one more statement, only while the row says
  // eligible (a never-subscribed non-member); everyone else stays at one statement.
  const viewer = await withLedgerEligibility(ctx.viewer!, deps.trialLedgerProbe, (err) =>
    deps.log("warn", "me.trial_ledger_probe_failed", { requestId: ctx.requestId, error: err instanceof Error ? err.name : "unknown" }),
  );
  // Native 01 B8: `catalogVersion` for the clients that read the catalogue as JSON. The viewer must never fail on it.
  const [flags, catalogVersion] = await Promise.all([
    getFlags(viewer),
    deps.catalogVersion().catch((err: unknown) => {
      deps.log("warn", "me.catalog_version_failed", { requestId: ctx.requestId, error: err instanceof Error ? err.name : "unknown" });
      return null;
    }),
  ]);
  ctx.timing.mark("flags");
  const me = meDataOf(viewer, flags, serverBuildId());
  // Native 02 §9.3: the member's id for App Store and Google Play purchases; absent while the server takes none.
  const storeToken = storeTokenFor(viewer.ref, deps.env);
  return { ...me, ...(storeToken ? { user: { ...me.user, storeToken } } : {}), ...(catalogVersion ? { catalogVersion } : {}) };
});

/**
 * ME-15 `DELETE /api/me` (P10, phase-10 plan §7.1, §8.12): deletes the signed-in member's account. Body `{ confirm }`
 * (the username typed exactly; read here: P1 keeps DELETE registry entries body-less). Clerk step-up first (a
 * verification in the last 10 minutes, `has({ reverification: "strict" })`) → else 403 `reverification_required`, which
 * the client's `useReverification` turns into Clerk's dialog and one retry. Then `deleteAccount` (one transaction):
 * 400 `confirm_mismatch`, 409 with the blocker. 200 `{ deleted: true, emailMasked }`; the client signs out everywhere.
 * 404 while `account-v3` is off for the viewer. `account-danger` 5 / h durable.
 */
export const DELETE = route(
  {
    ...accountEndpoints.meDelete,
    gate: async (viewer) => (await import("@/lib/services/profile")).accountV3For(viewer),
  },
  async (ctx) => {
    const text = await readBodyBounded(ctx.req, accountEndpoints.meDelete.maxBodyBytes ?? 512);
    if (text === null) throw new ApiError("payload_too_large", { details: { limitBytes: 512 } });
    let json: unknown;
    try {
      json = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      throw new ApiError("invalid_json");
    }
    const body = DeleteAccountBody.safeParse(json);
    if (!body.success) {
      const confirmOk = body.error.issues.every((i) => i.path[0] === "appleAuthorizationCode");
      throw new ApiError("validation_failed", { details: confirmOk ? { field: "appleAuthorizationCode" } : { reason: "confirm_mismatch" } });
    }
    const { deleteAccount, requireRecentVerification } = await import("@/lib/services/account-deletion");
    await requireRecentVerification("Confirm it's you to delete your account.");
    let result: Awaited<ReturnType<typeof deleteAccount>>;
    try {
      result = await deleteAccount({
        userId: ctx.viewer!.id,
        source: "user",
        confirm: body.data.confirm,
        appleAuthorizationCode: body.data.appleAuthorizationCode,
        now: ctx.now,
        requestId: ctx.requestId,
        after: ctx.after,
      });
    } catch (err) {
      // §10.1 `account_delete_failed {code}` (S; verify-1 M5): a blocker, a confirmation mismatch or an error. Never the
      // step-up answer above (Clerk's dialog, then one retry) and never an address or a username.
      const code = err instanceof ApiError ? err.code : "internal";
      const viewerRef = ctx.viewer!.ref;
      ctx.after(async () => {
        const { captureAccountServerEvent } = await import("@/lib/account/telemetry.server");
        await captureAccountServerEvent("account_delete_failed", { code }, viewerRef);
      });
      throw err;
    }
    if (!result) throw new ApiError("not_found");
    return { deleted: true as const, emailMasked: result.emailMasked };
  },
);
