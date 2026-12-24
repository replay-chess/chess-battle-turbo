// The admin dashboard's activity lines (phase-12 plan §4.10 "Activity rows", §7.3 ADM-2, §10.3, §11.4): one
// `audit_logs` row → `{ kind, message, href }`. Pure and client-safe (the demo route renders the same lines).
//
// The feed reads the categories TOURNAMENT, BILLING, CONTENT, ACCOUNT, MODERATION and SYSTEM (D12-3). Messages use
// public names only — a tournament or legend name, a position title, a username or "a member", a signup path — and
// never an email: anything containing "@" is replaced (the audit writer already refuses emails; this is the second
// guard). Unknown actions render "{Category} · {action}". Every message is at most 160 characters.

import { launchActivityBody } from "@/lib/launch/p12/activity";

export type ActivityKind = "tournament" | "billing" | "positions" | "users" | "legends" | "system" | "moderation";

export type AuditCategoryDb = "ACCOUNT" | "BILLING" | "ADMIN" | "CONTENT" | "TOURNAMENT" | "MODERATION" | "SYSTEM";

/** The categories the feed shows (D12-3); ADMIN (P8's verify trail) stays out. */
export const ACTIVITY_CATEGORIES: readonly AuditCategoryDb[] = ["TOURNAMENT", "BILLING", "CONTENT", "ACCOUNT", "MODERATION", "SYSTEM"];

export type ActivitySource = {
  at: Date;
  category: AuditCategoryDb;
  action: string;
  targetType: string | null;
  targetId: string | null;
  meta: unknown;
  /** The acting user's public username (billing rows: the member the event is about). */
  actorUsername?: string | null;
  /** The username of a `user` target (moderation rows). */
  targetUsername?: string | null;
};

export type ActivityLine = { at: string; kind: ActivityKind; message: string; href: string | null };

export const ACTIVITY_MESSAGE_MAX = 160;

const CATEGORY_LABEL: Record<AuditCategoryDb, string> = {
  ACCOUNT: "Account",
  BILLING: "Billing",
  ADMIN: "Admin",
  CONTENT: "Content",
  TOURNAMENT: "Tournament",
  MODERATION: "Moderation",
  SYSTEM: "System",
};

const KIND_OF_CATEGORY: Record<AuditCategoryDb, ActivityKind> = {
  ACCOUNT: "users",
  BILLING: "billing",
  ADMIN: "system",
  CONTENT: "positions",
  TOURNAMENT: "tournament",
  MODERATION: "moderation",
  SYSTEM: "system",
};

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REF_RE = /^c[a-z0-9]{20,31}$/;

function metaOf(meta: unknown): Record<string, unknown> {
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {};
}

/** A display string from meta, or null; anything that looks like an email is dropped. */
function text(value: unknown, max = 100): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/\s+/g, " ").trim();
  if (!t || t.includes("@")) return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function count(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function fieldsOf(meta: Record<string, unknown>): string[] {
  return Array.isArray(meta.fields) ? meta.fields.filter((f): f is string => typeof f === "string" && /^[A-Za-z]{1,40}$/.test(f)) : [];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A username, or "a member" (never an email, never a name). */
function who(username: string | null | undefined, fallback = "a member"): string {
  const u = text(username ?? null, 24);
  return u ?? fallback;
}

/** Field names → the words the feed uses ("bio", "portrait", "FEN"). */
const FIELD_WORDS: Record<string, string> = {
  bio: "bio",
  name: "name",
  era: "era",
  style: "style",
  profilePhotoUrl: "portrait",
  portraitSource: "portrait source",
  portraitLicence: "portrait licence",
  fen: "FEN",
  title: "title",
  blurb: "blurb",
  year: "year",
  legendRef: "legend",
  heroSide: "side",
  status: "status",
};

function fieldWords(fields: string[]): string | null {
  const words = Array.from(new Set(fields.map((f) => FIELD_WORDS[f]).filter((w): w is string => Boolean(w))));
  if (!words.length) return null;
  if (words.length === 1) return words[0]!;
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function tournamentHref(meta: Record<string, unknown>, targetId: string | null): string | null {
  const slug = typeof meta.slug === "string" ? meta.slug : targetId;
  return slug && SLUG_RE.test(slug) ? `/t/${slug}` : null;
}

function selectHref(base: string, targetId: string | null): string | null {
  return targetId && REF_RE.test(targetId) ? `${base}?selected=${targetId}` : base;
}

function clamp(message: string): string {
  const m = message.replace(/[^\S\n]+/g, " ").trim();
  return m.length > ACTIVITY_MESSAGE_MAX ? `${m.slice(0, ACTIVITY_MESSAGE_MAX - 1)}…` : m;
}

function line(row: ActivitySource): { kind: ActivityKind; message: string; href: string | null } {
  const meta = metaOf(row.meta);
  const fallback = { kind: KIND_OF_CATEGORY[row.category], message: `${CATEGORY_LABEL[row.category]} · ${row.action}`, href: null };
  switch (row.action) {
    // ── Tournaments (§10.3) ────────────────────────────────────────────────────────────────────────────────────
    case "tournament.created":
    case "tournament.updated":
    case "tournament.cancelled":
    case "tournament.duplicated":
    case "tournament.started":
    case "tournament.delayed":
    case "tournament.finalized":
    case "tournament.ended": {
      const name = text(meta.name) ?? "A tournament";
      const players = count(meta.players);
      const verb = {
        "tournament.created": "created",
        "tournament.updated": "edited",
        "tournament.cancelled": "cancelled",
        "tournament.duplicated": "duplicated",
        "tournament.started": "started",
        "tournament.delayed": "delayed",
        "tournament.finalized": "finished",
        "tournament.ended": "ended",
      }[row.action];
      const tail = players !== null && row.action !== "tournament.created" ? ` · ${plural(players, "player")}` : "";
      return { kind: "tournament", message: `${name} ${verb}${tail}`, href: tournamentHref(meta, row.targetId) };
    }
    // ── Billing (§10.3; usernames or "a member") ─────────────────────────────────────────────────────────────────
    case "billing.payment_failed":
      return { kind: "billing", message: `Payment failed for ${who(row.actorUsername)} · retrying`, href: null };
    case "billing.refund":
      return { kind: "billing", message: `Refund issued to ${who(row.actorUsername)}`, href: null };
    case "billing.dispute":
      return { kind: "billing", message: `Payment dispute opened by ${who(row.actorUsername)}`, href: null };
    case "billing.duplicate_trial_cancelled":
      return { kind: "billing", message: `Duplicate trial cancelled for ${who(row.actorUsername)}`, href: null };
    // ── Content: positions ───────────────────────────────────────────────────────────────────────────────────────
    case "admin.position_created":
    case "admin.position_updated":
    case "admin.position_archived": {
      const title = text(meta.title, 80);
      const quoted = title ? `“${title}”` : "A position";
      const fields = fieldsOf(meta);
      let verb: string;
      if (row.action === "admin.position_created") verb = meta.status === "published" ? "published" : "created as a draft";
      else if (row.action === "admin.position_archived") verb = "archived";
      else if (fields.includes("status") && meta.status === "published") verb = "published";
      else if (fields.includes("status") && meta.status === "draft") verb = "moved to drafts";
      else verb = fieldWords(fields) ? `${fieldWords(fields)} edited` : "edited";
      return { kind: "positions", message: `${quoted} ${verb}`, href: selectHref("/admin/positions", row.targetId) };
    }
    // ── Content: legends ─────────────────────────────────────────────────────────────────────────────────────────
    case "admin.legend_created":
    case "admin.legend_updated":
    case "admin.legend_portrait_replaced": {
      const name = text(meta.name, 80) ?? "A legend";
      const words = fieldWords(fieldsOf(meta).filter((f) => !["profilePhotoUrl", "portraitSource", "portraitLicence"].includes(f)));
      const message =
        row.action === "admin.legend_created"
          ? `${name} added`
          : row.action === "admin.legend_portrait_replaced"
            ? `${name} portrait replaced`
            : `${name} ${words ?? "details"} edited`;
      return { kind: "legends", message, href: selectHref("/admin/legends", row.targetId) };
    }
    // ── Accounts ─────────────────────────────────────────────────────────────────────────────────────────────────
    case "account.created": {
      // Plan §4.10: never a `/try` path (verify-1 UI finding 14); the line then names no source.
      const raw = text(meta.signupSource, 120);
      const source = raw && !/^\/try(\/|$)/.test(raw) ? raw : null;
      return { kind: "users", message: source ? `New sign-up from ${source}` : "New sign-up", href: null };
    }
    case "account.deleted":
      return { kind: "users", message: "A member deleted their account", href: null };
    case "account.username_changed":
      return { kind: "users", message: `${who(row.actorUsername, "A member")} changed their username`, href: null };
    // ── Moderation ───────────────────────────────────────────────────────────────────────────────────────────────
    case "moderation.report_resolved": {
      const target = text(meta.targetType, 20)?.toLowerCase().replace(/_/g, " ") ?? "content";
      const action = meta.action === "dismiss" ? "dismissed" : "actioned";
      return { kind: "moderation", message: `Report on a ${target} ${action}`, href: "/admin/reports" };
    }
    case "moderation.user_suspended": {
      const suspended = meta.suspended !== false;
      return {
        kind: "moderation",
        message: `${who(row.targetUsername, "A member")} ${suspended ? "suspended" : "unsuspended"}`,
        href: null,
      };
    }
    case "moderation.user_renamed":
      return { kind: "moderation", message: `A member was renamed to ${who(row.targetUsername, "a new username")}`, href: null };
    case "moderation.profile_cleared":
      return { kind: "moderation", message: `Profile details of ${who(row.targetUsername, "a member")} were cleared`, href: null };
    case "moderation.share_taken_down":
      return { kind: "moderation", message: "A shared position was taken down", href: null };
    default:
      break;
  }
  // ── System (free-form operator lines carry their own message) ──────────────────────────────────────────────────
  if (row.category === "SYSTEM") {
    // P13 adapter AD-1 (phase-13 plan §4 S4): the launch and backup rows (launch.data_migrated, launch.opened,
    // backup.completed / failed / restore_drill, …) have their own wording; the feed draws the time and kind itself,
    // so the line is the adapter's body ("Nightly backup OK · 18.2 MB · 41 s").
    const launch = launchActivityBody({ category: row.category, action: row.action, at: row.at, meta });
    if (launch) return { kind: "system", message: launch, href: null };
    const message = text(meta.message, ACTIVITY_MESSAGE_MAX);
    if (message) return { kind: "system", message, href: null };
    // A data backfill's run row (scripts/backfill/*: counts only): "Backfill usernames applied · 12 changed"
    // (verify-1 UI finding 14: it read "System · backfill.usernames").
    const backfill = /^backfill\.([a-z0-9_-]{1,40})$/.exec(row.action);
    if (backfill) {
      const changed = typeof meta.changed === "number" && Number.isFinite(meta.changed) ? ` · ${Math.max(0, Math.round(meta.changed))} changed` : "";
      return { kind: "system", message: `Backfill ${backfill[1]!.replace(/[_-]/g, " ")} applied${changed}`, href: null };
    }
  }
  if (row.category === "CONTENT" && row.targetType === "legend") return { ...fallback, kind: "legends" };
  return fallback;
}

/** One feed line (ADM-2's `ActivityRow`). */
export function formatActivity(row: ActivitySource): ActivityLine {
  const { kind, message, href } = line(row);
  const safe = message.includes("@") ? `${CATEGORY_LABEL[row.category]} · ${row.action.replace(/@/g, "")}` : message;
  return { at: row.at.toISOString(), kind, message: clamp(safe), href };
}
