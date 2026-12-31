// The P10 account paths for api() (phase-10 plan §7.1, §5.1): players, the own profile, usernames, push, blocks,
// export and deletion, and the membership reads and actions. Same rule as ./endpoints.ts (each path is a literal that
// must equal its registry entry's `path` type; endpoints-account.test.ts checks it at runtime), kept out of the shared
// map for the reason ./endpoints-learn.ts gives: `endpoints.ts` ships with every route's chunks, so paths only the
// profile, settings and membership islands call would cost every route's bundle budget. These ship only with their
// callers. Several registry entries share a path (GET/PATCH /api/me/profile, GET/POST /api/me/push-subscriptions,
// GET/POST /api/me/export, POST/DELETE /api/subscription/change-plan, DELETE /api/me next to P1's GET): one key each.
import type { EndpointById, EndpointId } from "@repo/contracts/http/registry";

type PathOf<I extends EndpointId> = EndpointById<I>["path"];

type AccountPathTypes = {
  player: PathOf<"players.get">;
  playerRatingHistory: PathOf<"players.ratingHistory">;
  playerGames: PathOf<"players.games">;
  playerStats: PathOf<"players.stats">;
  playerMilestones: PathOf<"players.milestones">;
  playerSearch: PathOf<"players.search">;
  playerViewer: PathOf<"players.viewer">;
  mePlayerSearch: PathOf<"me.players.search">;
  meRatingHistory: PathOf<"me.ratingHistory">;
  meStats: PathOf<"me.stats">;
  meMilestones: PathOf<"me.milestones">;
  meProfile: PathOf<"me.profile.get">;
  meAvatarUploadUrl: PathOf<"me.avatar.uploadUrl">;
  usernameAvailability: PathOf<"usernames.availability">;
  meUsername: PathOf<"me.username.update">;
  pushSubscriptions: PathOf<"me.push.list">;
  pushSubscription: PathOf<"me.push.delete">;
  pushSubscriptionTest: PathOf<"me.push.test">;
  emailUnsubscribe: PathOf<"email.unsubscribe">;
  pushClicked: PathOf<"push.clicked">;
  meBlocks: PathOf<"me.blocks.create">;
  meBlock: PathOf<"me.blocks.delete">;
  meGamesReviewBatch: PathOf<"me.games.reviewBatch">;
  meGamesExportPgn: PathOf<"me.games.exportPgn">;
  meExport: PathOf<"me.export.get">;
  meExportDownload: PathOf<"me.export.download">;
  meDeletionPreview: PathOf<"me.deletionPreview">;
  meDelete: PathOf<"me.delete">;
  billingMembership: PathOf<"billing.membership">;
  billingDetails: PathOf<"billing.details">;
  billingInvoice: PathOf<"billing.invoice">;
  billingPortal: PathOf<"billing.portal">;
  changePlan: PathOf<"subscription.changePlan">;
  changePlanPreview: PathOf<"subscription.changePlan.preview">;
  cancelSubscription: PathOf<"subscription.cancel">;
  resumeSubscription: PathOf<"subscription.resume">;
  pauseSubscription: PathOf<"subscription.pause">;
  paymentMethod: PathOf<"subscription.paymentMethod">;
};

export const accountPaths = {
  player: "/api/players/{username}",
  playerRatingHistory: "/api/players/{username}/rating-history",
  playerGames: "/api/players/{username}/games",
  playerStats: "/api/players/{username}/stats",
  playerMilestones: "/api/players/{username}/milestones",
  playerSearch: "/api/players/search",
  playerViewer: "/api/players/{username}/me",
  mePlayerSearch: "/api/me/players/search",
  meRatingHistory: "/api/me/rating-history",
  meStats: "/api/me/stats",
  meMilestones: "/api/me/milestones",
  meProfile: "/api/me/profile",
  meAvatarUploadUrl: "/api/me/avatar/upload-url",
  usernameAvailability: "/api/usernames/availability",
  meUsername: "/api/me/username",
  pushSubscriptions: "/api/me/push-subscriptions",
  pushSubscription: "/api/me/push-subscriptions/{id}",
  pushSubscriptionTest: "/api/me/push-subscriptions/{id}/test",
  emailUnsubscribe: "/api/email/unsubscribe",
  pushClicked: "/api/push/clicked",
  meBlocks: "/api/me/blocks",
  meBlock: "/api/me/blocks/{username}",
  meGamesReviewBatch: "/api/me/games/review-batch",
  meGamesExportPgn: "/api/me/games/export.pgn",
  meExport: "/api/me/export",
  meExportDownload: "/api/me/export/download",
  meDeletionPreview: "/api/me/deletion-preview",
  meDelete: "/api/me",
  billingMembership: "/api/billing/membership",
  billingDetails: "/api/billing/details",
  billingInvoice: "/api/billing/invoices/{paymentId}",
  billingPortal: "/api/billing/portal",
  changePlan: "/api/subscription/change-plan",
  changePlanPreview: "/api/subscription/change-plan/preview",
  cancelSubscription: "/api/subscription/cancel",
  resumeSubscription: "/api/subscription/resume",
  pauseSubscription: "/api/subscription/pause",
  paymentMethod: "/api/subscription/payment-method",
} as const satisfies AccountPathTypes;

/** The registry id of each path (the test's source of truth). */
export const ACCOUNT_ENDPOINT_IDS = {
  player: "players.get",
  playerRatingHistory: "players.ratingHistory",
  playerGames: "players.games",
  playerStats: "players.stats",
  playerMilestones: "players.milestones",
  playerSearch: "players.search",
  playerViewer: "players.viewer",
  mePlayerSearch: "me.players.search",
  meRatingHistory: "me.ratingHistory",
  meStats: "me.stats",
  meMilestones: "me.milestones",
  meProfile: "me.profile.get",
  meAvatarUploadUrl: "me.avatar.uploadUrl",
  usernameAvailability: "usernames.availability",
  meUsername: "me.username.update",
  pushSubscriptions: "me.push.list",
  pushSubscription: "me.push.delete",
  pushSubscriptionTest: "me.push.test",
  emailUnsubscribe: "email.unsubscribe",
  pushClicked: "push.clicked",
  meBlocks: "me.blocks.create",
  meBlock: "me.blocks.delete",
  meGamesReviewBatch: "me.games.reviewBatch",
  meGamesExportPgn: "me.games.exportPgn",
  meExport: "me.export.get",
  meExportDownload: "me.export.download",
  meDeletionPreview: "me.deletionPreview",
  meDelete: "me.delete",
  billingMembership: "billing.membership",
  billingDetails: "billing.details",
  billingInvoice: "billing.invoice",
  billingPortal: "billing.portal",
  changePlan: "subscription.changePlan",
  changePlanPreview: "subscription.changePlan.preview",
  cancelSubscription: "subscription.cancel",
  resumeSubscription: "subscription.resume",
  pauseSubscription: "subscription.pause",
  paymentMethod: "subscription.paymentMethod",
} as const satisfies Record<keyof typeof accountPaths, EndpointId>;
