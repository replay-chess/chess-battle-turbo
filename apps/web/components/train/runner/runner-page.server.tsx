// The two runner pages' server half (phase-05 plan §5.2 S4/S5 "First paint"): `?s=` resumes through `getSession`
// (404 for another member's ref); otherwise the URL's spec creates or resumes a session through the same service as
// W2 (`openSession`: idempotent by filterKey + ACTIVE < 2 h, counted against the durable `train-session`
// limit). The created session's URL becomes `?s=<ref>` on the client with history.replaceState (no second render; a
// reload resumes). A router prefetch (`Next-Router-Prefetch` / `Purpose: prefetch`) renders the skeleton only and never
// calls the service: a prefetch must never create a session (links to these URLs are prefetch={false} anyway).
import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { SessionCreate, type SessionPayload } from "@repo/contracts/http/train";
import { ApiError } from "@/lib/api/api-error";
import { requestNow } from "@/lib/api/now";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { getSession, openSession } from "@/lib/train/sessions.server";
import { bankSpec, puzzlesSpec, resumeRef, returnPath, specSource, wantsPicker, type SearchParams } from "@/features/train/session-spec";
import { RunnerSkeleton } from "./RunnerSkeleton";
import { SessionError } from "./SessionError";
import { sessionErrorKindOf, type SessionErrorKind } from "./session-error-kind";
import { TrainerRunner } from "./TrainerRunner";
import { OpeningLinesRunner } from "./OpeningLinesRunner";
import { isOpeningSession } from "./opening-line";

export type RunnerRoute = "/train/bank/session" | "/train/puzzles";

/** A router prefetch or a browser speculation (never a real visit). */
export function isPrefetchRequest(h: { get(name: string): string | null }): boolean {
  return h.get("next-router-prefetch") === "1" || /prefetch/i.test(h.get("purpose") ?? "") || /prefetch/i.test(h.get("sec-purpose") ?? "");
}

function errorKind(err: unknown): { kind: SessionErrorKind; retryAfterSec: number | null } | null {
  return err instanceof ApiError ? sessionErrorKindOf(err) : null;
}

/** `?s=<ref>`'s session, once per request (the page and its tab title share it: no extra statement). */
export const sessionByRef = cache(async (ref: string): Promise<SessionPayload> => {
  const viewer = await getViewer();
  if (!viewer) throw new ApiError("not_found");
  return getSession(viewer, ref, await requestNow());
});

/**
 * The runner's tab title, from its session (2026-12-15 staging: an opening-lines session on /train/bank/session read
 * "Mistake Bank Drill"): the resumed session's kind, else the URL's spec. Errors fall back to the route's default.
 */
export async function runnerTitle(route: RunnerRoute, searchParams: SearchParams): Promise<string> {
  const fallback = route === "/train/puzzles" ? "Puzzles" : "Mistake Bank Drill";
  if (isPrefetchRequest(await headers())) return fallback;
  const ref = resumeRef(searchParams);
  try {
    if (ref) {
      const payload = await sessionByRef(ref);
      if (isOpeningSession(payload)) return "Opening Lines";
      return payload.kind === "daily" ? "Today’s Training" : payload.kind === "weakness" ? "Weakness Drill" : fallback;
    }
  } catch {
    return fallback;
  }
  return route === "/train/bank/session" && bankSpec(searchParams).kind === "daily" ? "Today’s Training" : fallback;
}

export async function RunnerPage({ route, searchParams }: { route: RunnerRoute; searchParams: SearchParams }) {
  const h = await headers();
  if (isPrefetchRequest(h)) return <RunnerSkeleton />;
  const viewer = await requireMemberPage({ returnTo: returnPath(route, searchParams) });
  const flags = await getFlags(viewer);
  if (!flags.train) notFound(); // the flag registry: off → /train/** pages 404

  const ref = resumeRef(searchParams);
  const spec = route === "/train/puzzles" ? puzzlesSpec(searchParams) : bankSpec(searchParams);
  let payload: SessionPayload;
  let created = false;
  try {
    const now = await requestNow();
    if (ref) payload = await sessionByRef(ref);
    else ({ payload, created } = await openSession(viewer, SessionCreate.parse(spec), now));
  } catch (err) {
    if (err instanceof ApiError && err.code === "not_found") notFound();
    const e = errorKind(err);
    if (e) return <SessionError kind={e.kind} retryAfterSec={e.retryAfterSec} />;
    throw err;
  }
  // fix-r29: `train_session_created` for a session THIS page created. The runner routes (/train/puzzles,
  // /train/bank/session without a resume ref) open the session during the server render, never through POST
  // /api/train/sessions, whose route was the event's only call site: sessions started from a link were not counted.
  // Never for a resumed or reused ACTIVE session (`created` false), as in the route.
  if (created) {
    const kind = payload.kind;
    const userRef = viewer.ref;
    after(async () => {
      const { captureServerEvent } = await import("@/lib/analytics/server-capture");
      await captureServerEvent("train_session_created", { kind }, userRef);
    });
  }
  // A finished session's resume URL shows its summary (§4.7: /train/session/[ref] does the same).
  if (ref && payload.status !== "active") redirect(`/train/session/${encodeURIComponent(payload.ref)}/summary`);
  // Phase 8 S15: a session of opening lines (`kind: "openings"`, or its practice copy) plays in the line drill.
  if (isOpeningSession(payload)) {
    return <OpeningLinesRunner key={payload.ref} payload={payload} userRef={viewer.ref} source={ref ? "deeplink" : specSource(spec)} created={created} />;
  }
  return (
    <TrainerRunner
      key={payload.ref}
      payload={payload}
      userRef={viewer.ref}
      source={ref ? "deeplink" : specSource(spec)}
      created={created}
      initialThemesOpen={route === "/train/puzzles" && wantsPicker(searchParams)}
    />
  );
}
