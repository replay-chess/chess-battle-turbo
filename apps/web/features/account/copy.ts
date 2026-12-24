// Every string of Settings › Account and the Delete account modal (phase-10 plan §4.12, §4.13; boards
// V4SettingsAccount, V4DeleteAccount). Pure: values in, words out (copy.test.ts walks every state). Sentence case,
// no exclamation marks, the domain is playchess.tech (profile copy notes §4.0).
//
// The deletion banner's refund sentence follows the owner's 15-day money-back guarantee (decided with the billing
// provider move; the Terms define it from the first paid charge, once per person). It lives in ONE constant,
// `DELETE_REFUND_NOTE`.
import { USERNAME_COOLDOWN_DAYS } from "@repo/contracts/http/profile.rules";
import { MONEY_BACK_DAYS, SUPPORT_EMAIL } from "@/lib/billing/copy";
import { storeBillingCopy } from "@/lib/billing/stores/copy";
import type { StoreId } from "@/lib/billing/stores/ids";

/** The public profile host the Username row shows. */
export const PROFILE_HOST = "playchess.tech";

/**
 * The deletion banner's refund wording for a paid member: the published Terms' MONEY_BACK_DAYS-day guarantee (P11 Q6;
 * FIX-1 verify-1 m18), not "no refund".
 */
export const DELETE_REFUND_NOTE = `Deleting cancels it now. Paid in the last ${MONEY_BACK_DAYS} days? Ask ${SUPPORT_EMAIL} for a refund first.`;

export type DateFmt = { timeZone?: string; locale?: string };

/** "9 Nov" (day and short month, in the member's zone so server and browser render the same text). */
export function shortDate(iso: string | null | undefined, fmt: DateFmt = {}): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(fmt.locale ?? "en-GB", { day: "numeric", month: "short", timeZone: fmt.timeZone }).format(d);
  } catch {
    return new Intl.DateTimeFormat(fmt.locale ?? "en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
  }
}

export const ACCOUNT_COPY = {
  title: "Account",
  groups: { signIn: "Sign-in", identity: "Identity", privacy: "Privacy", data: "Your data" },
  // Sign-in
  email: "Email",
  change: "Change",
  cancel: "Cancel",
  newEmailLabel: "New email address",
  sendCode: "Send code",
  codeLabel: "Verification code",
  confirm: "Confirm",
  emailInvalid: "Enter an email address like name@example.com.",
  emailTaken: "That email is already used by another account.",
  emailSame: "That is already your email.",
  codeBad: "That code didn't work. Check it or resend.",
  emailGeneric: "Couldn't change your email. Try again.",
  emailChanged: (masked: string) => `Email changed to ${masked}`,
  sentCode: "We sent a 6-digit code to",
  oldKeepsWorking: "Your old address keeps working until you confirm.",
  resend: "Resend",
  resendIn: (sec: number) => `Resend in ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`,
  resendReady: "You can resend the code now.",
  password: "Password",
  passwordSet: "Signs you in with your email address",
  passwordNotSet: "Not set. You sign in with Google.",
  /** No password and no Google account: email codes (verify-1 UI 6: the Google line was shown to them too). */
  passwordNotSetEmailCode: "Not set. You sign in with a code we email you.",
  changePassword: "Change password",
  setPassword: "Set a password",
  google: "Google",
  googleSignedIn: (masked: string) => `Signed in with ${masked}`,
  connected: "Connected",
  loadingClerk: "Loading…",
  // Password dialog
  pwdTitleChange: "Change password",
  pwdTitleSet: "Set a password",
  pwdCurrent: "Current password",
  pwdNew: "New password",
  pwdConfirm: "Repeat the new password",
  pwdHint: "At least 8 characters. Signing in elsewhere ends on your other devices.",
  pwdShort: "Use at least 8 characters.",
  pwdMismatch: "The two passwords don't match.",
  pwdWrong: "That isn't your current password.",
  pwdWeak: "Choose a stronger password: that one has appeared in a data breach or is too common.",
  pwdGeneric: "Couldn't save your password. Try again.",
  pwdSave: "Save password",
  pwdSaved: "Password saved",
  // Identity
  username: "Username",
  usernameRow: (u: string | null) =>
    u ? `${PROFILE_HOST}/@${u} · you can change it once every ${USERNAME_COOLDOWN_DAYS} days` : `Pick a handle for ${PROFILE_HOST}/@you`,
  usernameNewLabel: "New username",
  save: "Save",
  usernameAvailable: "Available",
  usernameTaken: "Taken",
  usernameTakenTry: (s: string) => `Taken. Try ${s}.`,
  usernameReserved: "Reserved",
  usernameInvalid: "3–20 letters, numbers or underscores",
  usernameChecking: "Checking…",
  usernameSameAsNow: "That is your username now.",
  usernameCooldown: (date: string) => `You can change it again on ${date}`,
  usernameRace: "Couldn't update your username. That name was taken a moment ago.",
  usernameGeneric: "Couldn't update your username. Try again.",
  usernameSaved: (u: string) => `Username changed to @${u}`,
  displayAndPhoto: "Display name and photo",
  editProfile: "Edit profile",
  visibility: "Who can see your games",
  visibilityNote: "Private keeps your name and rating visible",
  visibilityEveryone: "Everyone",
  visibilityOnlyMe: "Only me",
  visibilityFailed: "Couldn't change who can see your games. Try again.",
  // Privacy (P11 consent bar)
  cookies: "Cookie settings",
  cookiesNote: "Choose which analytics and replay cookies we may use.",
  ai: "AI coach",
  aiNote: (provider: string) => `The coach may send your questions and game facts to ${provider}, which passes them to an AI model.`,
  aiFailed: "Couldn't change the AI coach setting. Try again.",
  open: "Open",
  // Your data
  download: "Download your data",
  downloadNote: "Games as PGN, reviews and settings as JSON",
  requestExport: "Request export",
  preparing: "Preparing…",
  preparingNote: "Preparing a ZIP of your games (PGN) and settings. We will email a link within an hour.",
  readyNote: (expires: string) => `Your export is ready · Download (expires ${expires})`,
  downloadCta: "Download",
  failedNote: "Your last export didn't finish.",
  expiredNote: "Your last export expired.",
  nextAllowed: (date: string) => `You can request another export on ${date}`,
  exportGeneric: "Couldn't request the export. Try again.",
  deleteAccount: "Delete account",
  deleteNote: "Removes your games, Mistake Bank and linked accounts",
} as const;

export const DELETE_COPY = {
  eyebrow: "Can't be undone",
  title: "Delete your account?",
  titleDeleted: "Account deleted",
  intro: (u: string) => `This deletes ${u} and everything in it:`,
  games: (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "game" : "games"} and their coach reviews`,
  mistakes: (n: number) =>
    `${n.toLocaleString("en-GB")} ${n === 1 ? "position" : "positions"} in your Mistake Bank and your weakness profile`,
  links: "Links to Chess.com and Lichess (your accounts there are untouched)",
  downloadFirst: "Download your data first",
  activeSubStrong: "Your membership is active.",
  activeSubNote: DELETE_REFUND_NOTE,
  trialStrong: "Your trial ends now",
  trialNote: "and you won't be charged.",
  /** A store goes on billing after the deletion, a trial included; its page is where to cancel. */
  inStore: (store: StoreId) => ({ ...storeBillingCopy(store).deletion, link: storeBillingCopy(store).manage, href: storeBillingCopy(store).href }),
  membershipLink: "Membership",
  blocker: {
    in_game: "Finish or resign your game first.",
    last_admin: "You are the last admin. Make someone else an admin first.",
    hosting_tournament: "You host an upcoming tournament. Cancel it or hand it over first.",
  },
  confirmLabelBefore: "Type",
  confirmLabelAfter: "to confirm",
  hintEmpty: "Case-sensitive, exactly as shown.",
  hintMismatch: "Doesn't match yet. It is case-sensitive.",
  hintMatch: "Matches. The button is now active.",
  keep: "Keep my account",
  delete: "Delete account",
  deleting: "Deleting…",
  tryAgain: "Try again",
  error: "Something went wrong and nothing was deleted. Try again, or contact support.",
  loadError: "Couldn't load what your account holds. Try again.",
  deleted: (masked: string) =>
    masked
      ? `Your account is deleted. We have emailed a confirmation to ${masked}. Backups clear within 30 days.`
      : "Your account is deleted. We have emailed you a confirmation. Backups clear within 30 days.",
  goHome: "Go to ReplayChess",
  close: "Close",
} as const;

export type DeleteBlocker = keyof typeof DELETE_COPY.blocker;
