// P5 · Clerk production instance (plan §8.1 P5, Path T). Every item is a Clerk dashboard setting with no read API this
// tooling may use without a live secret key, so each is an owner tick (the owner checks it in the replaychess007
// workspace). The session-token template the code reads is stated in the tick text so the owner compares it exactly.
import { tickParts } from "./context";
import { defineCheck, result } from "./types";

export const SESSION_TOKEN_TEMPLATE = '{"md": "{{user.public_metadata}}", "ini": "{{user.first_name}}", "usn": "{{user.username}}"}';

const TICKS = [
  { id: "P5.workspace", what: "instance t0wy2xb4vvpw is in the replaychess007 Clerk workspace (Path T)" },
  { id: "P5.session-token", what: `session token template is exactly ${SESSION_TOKEN_TEMPLATE}` },
  { id: "P5.paths", what: "paths /sign-in, /sign-up; after sign-in /home; after sign-up /onboarding" },
  { id: "P5.email-code", what: "email verification by code" },
  { id: "P5.bot-protection", what: "bot protection and attack protection ON" },
  { id: "P5.google-oauth", what: "Google OAuth with the production credentials" },
  { id: "P5.allowed-origins", what: "allowed origins https://www.playchess.tech, https://playchess.tech, https://next.playchess.tech" },
  { id: "P5.webhooks", what: "webhook endpoints: only the rehearsal one before the window" },
] as const;

export default defineCheck({
  id: "P5",
  title: "Clerk production instance (workspace, token template, paths, verification, protection, OAuth, origins, webhooks)",
  kind: "owner",
  ticks: TICKS,
  async run(ctx) {
    return result(tickParts(ctx, TICKS));
  },
});
