// Shared-position copy (phase-09 plan §4.7, §4.8, §5.6, §11.4; DR/V3PositionShare). Buttons in Title Case (DS rule);
// trial wording from Phase 0 ("Start your 7-day free trial", "Your free trial has been used").

/** Phase 8 owns `/legends/positions` (not in this base); until it merges the Legends catalogue is the closest page. */
export const BROWSE_POSITIONS_HREF = "/legends";

export const SHARE_COPY = {
  eyebrow: "Shared position",
  eyebrowFrom: (name: string) => `Shared position · from ${name}`,
  eyebrowPlain: "Shared position",
  anonymous: "a Replay Chess player",
  eyebrowOwner: "Shared by you",
  untitled: "A Shared Position",
  explain: "Play it out from this exact position against a friend or the engine.",
  challenge: "Challenge a Friend",
  playBot: "Play vs Bot",
  creating: "Creating game…",
  createFailed: "Couldn't create the game. Try again.",
  startTrial: "Start 7-Day Free Trial",
  signIn: "Sign In",
  signedOutLine: "Members play shared positions against a friend or the engine. Start your 7-day free trial to play this one.",
  copyLink: "Copy Link",
  linkCopied: "Link Copied",
  copiedStatus: "Link copied to the clipboard.",
  stopSharing: "Stop Sharing",
  report: "Report Position",
  opponent: "Opponent",
  opponentSub: "Friend or engine",
  you: "You",
  notFoundEyebrow: "Not found",
  notFoundTitle: "This Position Isn't Available",
  notFoundBody: "The link may be old, or the person who shared it removed it.",
  browse: "Browse Legend Positions",
  boardLabel: (title: string | null, subtitle: string | null, side: "w" | "b") =>
    [title, subtitle, `${side === "w" ? "White" : "Black"} to move.`].filter(Boolean).join(". ").replace(/\.\./g, "."),
} as const;

/** The paywalled card (§4.7 `paywalled`; §11.4: no "Play vs Bot", no free play). */
export const PAYWALL_COPY = {
  trial_available: { eyebrow: "Members only", body: "Start your 7-day free trial to play this position." },
  trial_used: { eyebrow: "Membership ended", body: "Your free trial has been used. Renew to play this position against a friend or the engine." },
  expired: { eyebrow: "Membership ended", body: "Your membership has ended. Renew to play this position against a friend or the engine." },
  payment_failed: { eyebrow: "Payment issue", body: "Your last payment didn't go through. Update your payment method to play this position." },
  // P10 (phase-10 §11.4): inside a pause window (only reachable with `account-v3` on).
  paused: { eyebrow: "Membership paused", body: "Your membership is paused. Resume it to play this position against a friend or the engine." },
} as const;

/** The report dialog (docs/native/BACKEND-COMPLIANCE.md C14) and the mail a signed-out visitor sends instead. */
export const REPORT_COPY = {
  title: "Report This Position",
  reason: "What is wrong?",
  reasons: { abuse: "The note is offensive", inappropriate_name: "The name is offensive", other: "Something else" },
  note: "Note (optional)",
  send: "Send Report",
  cancel: "Cancel",
  thanks: "Thanks. We review every report.",
  failed: "Couldn't send the report. Try again.",
  gone: "This position is no longer shared.",
  limited: (minutes: number) => `Too many reports. Try again in ${minutes} min.`,
  mailSubject: "Report a shared position",
  mailBody: (link: string) => `I want to report this position: ${link}\n\nWhat is wrong with it:\n`,
} as const;

/** The Share Position dialog (§4.8). */
export const DIALOG_COPY = {
  title: "Share This Position",
  noteLabel: "Note (optional)",
  noteHint: "Links and contact details are removed.",
  notePlaceholder: "Find what I missed",
  create: "Create Link",
  creating: "Creating link…",
  linkLabel: "Link",
  copy: "Copy Link",
  copied: "Link Copied",
  share: "Share…",
  after: "Anyone with the link can see this position. You can stop sharing it at any time.",
  liveGame: "You can share this position after the game ends.",
  illegal: "This position can't be shared.",
  dailyCap: "You've shared 20 positions today. Try again tomorrow.",
  failed: "Couldn't create the link. Try again.",
  menuItem: "Share Position",
} as const;
