// The `admin_action` server event (phase-12 plan §10.1): one per admin write, from `after()`, `distinct_id` = the
// admin's public ref, validated against the `@repo/analytics` registry first (closed property sets: the audit action,
// the entity kind, the FIELD NAMES an edit touched, never values, never a ref of the edited row). Skipped when no
// PostHog key is configured; the e2e PostHog sink receives it through POSTHOG_HOST like every other server event.
// Never throws. P12-C2's tournament writes use the same function.
import "server-only";
import { adminServerEvents, type ADMIN_ACTIONS, type ADMIN_ENTITIES } from "@repo/analytics";
import { revalidateCatalog } from "@/lib/catalog/revalidate";

export type AdminAction = (typeof ADMIN_ACTIONS)[number];
export type AdminEntity = (typeof ADMIN_ENTITIES)[number];
export type AdminActionProps = { action: AdminAction; entity: AdminEntity; fields: readonly string[]; ok: boolean };
export type AdminActionSink = (props: AdminActionProps & { app_env: string }, distinctId: string) => void;

type Capturer = {
  capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void;
  flush(): Promise<void>;
};

let capturer: Capturer | null | undefined;
let sink: AdminActionSink | null = null;

/** Test seam: records the events instead of sending them; returns a restore function. */
export function setAdminActionSink(next: AdminActionSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, { host: process.env.POSTHOG_HOST || "https://us.i.posthog.com", flushAt: 1, flushInterval: 0, disableGeoip: true });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/** Field names only (camelCase keys), de-duplicated, at most 16 (the registry's bounds). */
export function fieldNames(fields: readonly string[]): string[] {
  return Array.from(new Set(fields.filter((f) => /^[a-z][A-Za-z0-9]{0,39}$/.test(f)))).slice(0, 16);
}

/** Sends one `admin_action`. Call it inside `after()`. Never throws; an event that fails its schema is dropped. */
export async function captureAdminAction(props: AdminActionProps, distinctId: string): Promise<void> {
  try {
    const parsed = adminServerEvents.admin_action.safeParse({ ...props, fields: fieldNames(props.fields) });
    if (!parsed.success) return;
    const properties = { ...parsed.data, app_env: appEnv() };
    if (sink) {
      sink(properties, distinctId);
      return;
    }
    const client = await getCapturer();
    if (!client) return;
    client.capture({ distinctId, event: "admin_action", properties });
    await client.flush();
  } catch {
    // Telemetry never fails an admin write.
  }
}

/** The Data Cache tag of ADM-1's tiles (lib/data/admin/metrics.ts re-exports it). */
export const ADMIN_METRICS_TAG = "admin:metrics";

/**
 * What every admin write does after it committed (§7.3): purge the cache tags (P8's `revalidateCatalog`, which also
 * takes the `admin:*` tags), mark the dashboard tiles stale, and send `admin_action { ok: true }`. Call it after the
 * transaction (the audit row is written inside it), from the handler itself.
 *
 * The purge runs IN the handler, not in `after()`: Next flushes the tags a route handler revalidated when its response
 * is produced, and route()'s `after()` starts its task on the next macrotask (lib/api/context.ts `scheduleAfter`), so a
 * `revalidateTag` from there is never flushed (measured on `next start`: the public position page stayed a HIT with
 * the old blurb). `revalidateCatalog` is synchronous and never throws; only the event waits for `after()`.
 */
export function afterAdminWrite(
  ctx: { after: (task: () => unknown) => void; viewer: { ref: string } | null },
  write: { action: AdminAction; entity: AdminEntity; fields: readonly string[]; tags?: readonly string[] },
): void {
  const distinctId = ctx.viewer?.ref;
  revalidateCatalog([...(write.tags ?? []), ADMIN_METRICS_TAG]);
  if (distinctId) ctx.after(() => captureAdminAction({ action: write.action, entity: write.entity, fields: write.fields, ok: true }, distinctId));
}

/** `admin_action { ok: false }` for a write that failed after validation (a 4xx/5xx the admin saw). Never throws. */
export function afterAdminWriteFailed(
  ctx: { after: (task: () => unknown) => void; viewer: { ref: string } | null },
  write: { action: AdminAction; entity: AdminEntity; fields: readonly string[] },
): void {
  const distinctId = ctx.viewer?.ref;
  if (!distinctId) return;
  ctx.after(() => captureAdminAction({ ...write, ok: false }, distinctId));
}
