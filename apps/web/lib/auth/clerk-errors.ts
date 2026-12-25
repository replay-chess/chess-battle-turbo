// Clerk error mapping for the custom auth flows (phase-11 plan §8.4; S11–S14). Pure and client-safe: it reads a
// thrown value by shape (a Clerk API response error has `errors[]`, `status` and maybe `retryAfter`), so nothing from
// @clerk is imported and the unit tests need no Clerk. Messages never contain the identifier or Clerk's own text;
// telemetry gets `code` only.

export type AuthScreen = "sign-in" | "sign-up" | "verify" | "reset";

/** The board states an error can put a form in (plus `default`, where only a banner shows). */
export type AuthErrorState =
  | "default"
  | "wrong_password"
  | "unknown_email"
  | "rate_limited"
  | "email_taken"
  | "weak_password"
  | "empty_fields"
  | "wrong_code"
  | "expired";

export type AuthErrorField = "email" | "password" | "code";
export type AuthErrorBanner = "rate_limited" | "service" | "info";

/** A link that completes a message ("No account uses this email. <Sign up instead>?"). */
export type AuthErrorLink = { to: "sign-up" | "sign-in" | "reset"; label: string; suffix: string };

export type MappedClerkError = {
  state: AuthErrorState;
  field?: AuthErrorField;
  banner?: AuthErrorBanner;
  message: string;
  link?: AuthErrorLink;
  /** For `rate_limited`: seconds to wait before the controls come back. */
  retryAfterSec?: number;
  /** The account signs in with Google: focus the Google button. */
  oauthOnly?: true;
  /** `session_exists`: no message, go to the target. */
  navigate?: true;
  /** The code for telemetry and Sentry breadcrumbs (a Clerk code, `network_error`, `clerk_unavailable` or `unknown`). */
  code: string;
};

export const DEFAULT_RETRY_AFTER_SEC = 30;
/** `user_locked` countdowns display at most 59:59. */
export const MAX_DISPLAY_RETRY_SEC = 59 * 60 + 59;
/** A sentinel the flows throw when clerk-js has not loaded after CLERK_LOAD_TIMEOUT_MS. */
export const CLERK_UNAVAILABLE = "clerk_unavailable";

export const AUTH_COPY = {
  wrongPassword: "That password isn't right. Try again or reset it.",
  unknownEmail: "No account uses this email.",
  oauthOnlySignIn: "This account uses Google. Continue with Google.",
  oauthOnlyReset: "This account signs in with Google. No password to reset.",
  emailTaken: "An account already uses this email.",
  weakPassword: "Use 8 or more characters. Common passwords aren't allowed.",
  emptyEmail: "Enter your email address.",
  emptyPassword: "Choose a password.",
  wrongCode: "That code doesn't match. Check the latest email and try again.",
  expiredCode: "This code has expired. Send a new one below.",
  codeAttempts: "Too many attempts. Send a new code and try again.",
  captcha: "We couldn't confirm you're not a robot. Try again.",
  service: "Couldn't reach the sign-in service. Check your connection or ad blocker and try again.",
  generic: "Something went wrong. Try again.",
  genericCheck: "Check your email and password.",
} as const;

/** "Too many attempts. Try again in {m:ss}, or reset your password." */
export function rateLimitedMessage(seconds: number): string {
  return `Too many attempts. Try again in ${formatCountdown(seconds)}, or reset your password.`;
}

/** m:ss (0:30, 1:05, 59:59). */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.min(MAX_DISPLAY_RETRY_SEC, Math.ceil(seconds)));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * `Retry-After` as seconds: a number of seconds, or an HTTP date (seconds from `nowMs`). Null when absent or invalid.
 */
export function parseRetryAfter(value: unknown, nowMs: number = Date.now()): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? Math.ceil(value) : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - nowMs) / 1000));
}

type ErrorEntry = { code?: unknown; meta?: Record<string, unknown> | null };
type ErrorShape = {
  errors?: ErrorEntry[];
  status?: unknown;
  retryAfter?: unknown;
  code?: unknown;
  name?: unknown;
  message?: unknown;
};

/** The first Clerk error code, the HTTP status and the retry hint of a thrown value. */
export function readClerkError(err: unknown): { code: string | null; status: number | null; retryAfter: unknown; meta: Record<string, unknown> } {
  if (!err || typeof err !== "object") return { code: null, status: null, retryAfter: null, meta: {} };
  const e = err as ErrorShape;
  const first = Array.isArray(e.errors) ? e.errors[0] : undefined;
  const code = typeof first?.code === "string" ? first.code : typeof e.code === "string" ? e.code : null;
  const status = typeof e.status === "number" ? e.status : null;
  return { code, status, retryAfter: e.retryAfter ?? null, meta: first?.meta && typeof first.meta === "object" ? first.meta : {} };
}

function isNetworkError(err: unknown, code: string | null): boolean {
  if (code === "network_error" || code === CLERK_UNAVAILABLE) return true;
  if (err instanceof TypeError) return true;
  const message = err && typeof err === "object" ? (err as ErrorShape).message : null;
  return typeof message === "string" && /failed to fetch|network ?error|load failed|networkerror/i.test(message);
}

const WEAK_PASSWORD = new Set([
  "form_password_pwned",
  "form_password_length_too_short",
  "form_password_validation_failed",
  "form_password_size_in_bytes_exceeded",
  "form_password_not_strong_enough",
]);

export type MapOptions = {
  nowMs?: number;
  /** Owner decision Q9: Clerk's enumeration protection is on → one generic message, `unknown_email` unreachable. */
  enumerationProtection?: boolean;
};

/** Maps a thrown Clerk error to the screen's board state, field, banner and copy (plan §8.4). */
export function mapClerkError(err: unknown, screen: AuthScreen, options: MapOptions = {}): MappedClerkError {
  const { code, status, retryAfter, meta } = readClerkError(err);
  const c = code ?? "";

  if (c === "session_exists" || c === "identifier_already_signed_in") return { state: "default", message: "", navigate: true, code: c };

  if (c === "user_locked") {
    const lockout = parseRetryAfter(meta.lockout_expires_in_seconds as unknown, options.nowMs);
    const seconds = Math.min(MAX_DISPLAY_RETRY_SEC, lockout ?? DEFAULT_RETRY_AFTER_SEC);
    return { state: "rate_limited", banner: "rate_limited", message: rateLimitedMessage(seconds), retryAfterSec: seconds, code: c };
  }
  if (status === 429 || c === "too_many_requests" || c === "rate_limit_exceeded") {
    const seconds = Math.min(MAX_DISPLAY_RETRY_SEC, parseRetryAfter(retryAfter, options.nowMs) ?? DEFAULT_RETRY_AFTER_SEC);
    return {
      state: "rate_limited",
      banner: "rate_limited",
      message: rateLimitedMessage(seconds),
      retryAfterSec: seconds,
      code: c || "too_many_requests",
    };
  }

  if (screen === "verify" || screen === "reset") {
    if (c === "form_code_incorrect") return { state: "wrong_code", field: "code", message: AUTH_COPY.wrongCode, code: c };
    if (c === "verification_expired") return { state: "expired", field: "code", message: AUTH_COPY.expiredCode, code: c };
    if (c === "verification_failed") {
      return { state: "rate_limited", banner: "rate_limited", message: AUTH_COPY.codeAttempts, code: c };
    }
  }

  if (screen === "sign-in") {
    if (c === "form_password_incorrect") {
      return options.enumerationProtection
        ? { state: "wrong_password", field: "password", message: AUTH_COPY.genericCheck, code: c }
        : { state: "wrong_password", field: "password", message: AUTH_COPY.wrongPassword, code: c };
    }
    if (c === "form_identifier_not_found") {
      return options.enumerationProtection
        ? { state: "wrong_password", field: "password", message: AUTH_COPY.genericCheck, code: c }
        : {
            state: "unknown_email",
            field: "email",
            message: AUTH_COPY.unknownEmail,
            link: { to: "sign-up", label: "Sign up instead", suffix: "?" },
            code: c,
          };
    }
    if (c === "strategy_for_user_invalid") {
      return { state: "default", field: "password", message: AUTH_COPY.oauthOnlySignIn, oauthOnly: true, code: c };
    }
  }

  if (screen === "reset") {
    if (c === "form_identifier_not_found") {
      return options.enumerationProtection
        ? { state: "default", banner: "info", message: AUTH_COPY.generic, code: c }
        : {
            state: "unknown_email",
            field: "email",
            message: AUTH_COPY.unknownEmail,
            link: { to: "sign-up", label: "Create one", suffix: "?" },
            code: c,
          };
    }
    // Core 2 refused the reset sign-in itself (`strategy_for_user_invalid`); Core 3 creates the sign-in and its
    // `resetPasswordEmailCode.sendCode()` finds no reset factor (`factor_not_found`): the account has no password.
    if (c === "strategy_for_user_invalid" || c === "factor_not_found") {
      return { state: "default", field: "email", message: AUTH_COPY.oauthOnlyReset, oauthOnly: true, code: c };
    }
  }

  if (screen === "sign-up" || screen === "reset") {
    if (WEAK_PASSWORD.has(c)) return { state: "weak_password", field: "password", message: AUTH_COPY.weakPassword, code: c };
  }

  if (screen === "sign-up") {
    if (c === "form_identifier_exists") {
      return {
        state: "email_taken",
        field: "email",
        message: AUTH_COPY.emailTaken,
        link: { to: "sign-in", label: "Sign in instead", suffix: "." },
        code: c,
      };
    }
    if (c === "form_param_nil" || c === "form_param_missing") {
      const param = typeof meta.param_name === "string" ? meta.param_name : "";
      return param === "password"
        ? { state: "empty_fields", field: "password", message: AUTH_COPY.emptyPassword, code: c }
        : { state: "empty_fields", field: "email", message: AUTH_COPY.emptyEmail, code: c };
    }
    if (c === "captcha_invalid" || c === "captcha_missing_token" || c === "captcha_unavailable") {
      return { state: "default", banner: "service", message: AUTH_COPY.captcha, code: c };
    }
  }

  if (isNetworkError(err, code)) {
    return { state: "default", banner: "service", message: AUTH_COPY.service, code: code === CLERK_UNAVAILABLE ? CLERK_UNAVAILABLE : "network_error" };
  }
  return { state: "default", banner: "service", message: AUTH_COPY.generic, code: c && /^[a-z][a-z0-9_]{0,63}$/.test(c) ? c : "unknown" };
}
