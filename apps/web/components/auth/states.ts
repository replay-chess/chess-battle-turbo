// The board states of the auth screens (phase-11 plan §4 S11–S14; the boards' `state` enums plus the logic's
// `oauth_loading` on sign-up). A plain module so server pages (the /dev/ui/p11 galleries) can read the lists; the
// "use client" forms re-export the types.
export const SIGN_IN_STATES = ["default", "loading", "wrong_password", "unknown_email", "rate_limited", "oauth_loading"] as const;
export type SignInState = (typeof SIGN_IN_STATES)[number];

export const SIGN_UP_STATES = ["default", "loading", "email_taken", "weak_password", "empty_fields", "oauth_loading"] as const;
export type SignUpState = (typeof SIGN_UP_STATES)[number];

export const VERIFY_STATES = ["default", "verifying", "wrong_code", "expired", "resend_cooldown"] as const;
export type VerifyState = (typeof VERIFY_STATES)[number];

export const RESET_STATES = ["default", "sending", "unknown_email", "sent", "saving", "done"] as const;
export type ResetState = (typeof RESET_STATES)[number];
