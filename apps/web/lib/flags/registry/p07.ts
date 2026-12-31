// Phase 7 feature flags (phase-07 plan §7.11; interface check §1, §6). Client-safe data: no imports, no env reads.
//
// Each flag needs a PostHog flag of the same key. On dev `coach`, `review-llm-text`, `coach-feedback` and `coach-voice`
// are turned on per user in PostHog for the owner and the E2E members only (random sign-ups must not spend the dev
// OpenRouter key, critique-feasibility SEC-3); e2e runs turn them on with FLAGS_OVERRIDE. Every flag is off by default
// everywhere, so a build with P7 behaves exactly as before until a flag is turned on. Flags never gate authorisation:
// every coach route still checks membership and ownership (arch §3.5.2). The worker's kill switch is the env switch
// REVIEW_LLM_TEXT, not a flag.
//
// Not created (interface check §6): the plan's multivariate `coach-thinking-mode` (the registry is boolean only) is the
// boolean `coach-reasoning`; `coach-prewarm` (a `max_tokens: 0` cache pre-warm) has no OpenRouter equivalent.

export const P07_FLAGS = {
  /**
   * Off: every `/api/coach/*` route answers 404, `/review/[ref]/coach` and `/coach` 404, and the entry points (Review
   * "Ask the coach", the `A` shortcut, palette Ask, the compare and game-over rows, the trainer menu item) are hidden.
   */
  coach: { default: { dev: false, test: false, production: false, local: false } },
  /**
   * Off: the review page never enqueues REVIEW_TEXT (the jobs it would queue carry `llm: false` → templates) and the
   * review shows no "writing…" state. P3's template text stays.
   */
  "review-llm-text": { default: { dev: false, test: false, production: false, local: false } },
  /**
   * FIX-C D: reasoning continuity in the coach's tool loop (replaces the plan's A/B `coach-thinking-mode`). The effort
   * is NOT behind this flag: every chat request sends `reasoning: {effort: COACH_EFFORT}` (hint wording:
   * COACH_TEXT_EFFORT). On: the assistant turn's `reasoning_details` go back unchanged in the next tool round (plan
   * D14); keep it on for models that need their reasoning back after a tool call. Off: they are stripped from the
   * follow-up request (fewer input tokens).
   */
  "coach-reasoning": { default: { dev: false, test: false, production: false, local: false } },
  /** The "What would {legend} play?" chip on legend games (OQ3; P8 supplies the legend games). */
  "coach-legend-chip": { default: { dev: false, test: false, production: false, local: false } },
  /** The answer's ⋯ "Report a wrong answer" and thumbs (CO-7). */
  "coach-feedback": { default: { dev: false, test: false, production: false, local: false } },
  /** LLM wording for CO-6 level-2 hints (template wording when off). */
  "coach-hint-llm": { default: { dev: false, test: false, production: false, local: false } },
  /** Listen (Web Speech) on coach answers. */
  "coach-voice": { default: { dev: false, test: false, production: false, local: false } },
} as const;
