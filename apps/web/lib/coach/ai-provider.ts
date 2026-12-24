// Who receives the text the AI coach sends (docs/native/BACKEND-COMPLIANCE.md C5). The privacy policy
// (content/legal/privacy.ts) and the question members are asked before anything is sent (features/coach/
// AiPermissionDialog.tsx) print the same name. No imports: client modules read it.
//
// The apps' consent sheets name the same company. A change of the company, or of what is sent, raises
// AI_PERMISSION_VERSION (@repo/contracts/http/preferences.plain), so every earlier answer is asked again.
export const AI_PROVIDER = {
  name: "OpenRouter",
  /** The section of the privacy policy that says what is sent and to whom. */
  privacyHref: "/privacy#ai-coach",
} as const;
