// What the P10 account and notification handlers get from boot (`deps.account`). It replaced the wave-1 stub module
// (`not-built.ts`, deleted by FIX-1 once every P10 kind had its real handler: verify-1 m16).
import type { KeyRing } from "@repo/contracts/internal/auth";
import type { AccountSettings } from "../../config/env";
import type { ProductEvents } from "../../obs/posthog";
import type { EmailMetricSink } from "../../notify/transport";

export interface AccountDeps {
  settings: AccountSettings;
  /** P10-WP4: the worker's INTERNAL_API_SECRET ring (signs the worker → web internal calls with kid `wk`). */
  keys?: KeyRing;
  /** Test seam for those calls (boot's `fetchImpl` override). */
  fetchImpl?: typeof fetch;
  /** The worker's PostHog events (plan §10.1 server events: notification_sent/_failed, data_export_ready); none = not sent. */
  events?: ProductEvents;
  /**
   * FIX-1 (plan §8.11 REVIEW_READY "no live socket at completion"; verify-1 M7): which of these members have a live
   * socket (the socket's `POST /internal/presence`). Absent, or a failed call, counts everyone as offline.
   */
  online?: (userRefs: readonly string[]) => Promise<Set<string>>;
  /** Test seam only (boot's `notifyScopeUserIds`): the notification drains take only these members' rows. */
  scopeUserIds?: readonly string[];
  /** fix-r27: where the email transport's `email.send` / `email.send_ms` go (the worker's telemetry); none = not sent. */
  metric?: EmailMetricSink;
}
