// The push sender of a worker (docs/native R9; 10-play-tournaments-social.md §9.5): one sender per transport, picked by
// the device's `transport`. Each transport is optional: a worker without APNs or FCM keys sends to browsers exactly as
// before, and the dispatcher leaves the devices it cannot reach alone (`supports`: no send, no failure counted).
import type { PushTransport } from "@repo/contracts/http/notifications.plain";
import type { AccountSettings, AppEnvName } from "../config/env";
import { ApnsSender } from "./apns";
import { FcmSender } from "./fcm";
import { WebPushSender, type PushContent, type PushDevice, type PushSender, type PushSendStatus } from "./webpush";

export class CompositePushSender implements PushSender {
  constructor(private readonly senders: Readonly<Partial<Record<PushTransport, PushSender>>>) {}

  supports(device: PushDevice): boolean {
    return this.senders[device.transport ?? "webpush"] !== undefined;
  }

  send(device: PushDevice, content: PushContent, opts?: { truncated?: boolean }): Promise<PushSendStatus> {
    const sender = this.senders[device.transport ?? "webpush"];
    if (!sender) return Promise.resolve({ status: null, error: "transport_not_configured", ours: true });
    return sender.send(device, content, opts);
  }
}

/** The sender for these settings; null when no transport is configured or the click secret is missing. */
export function pushSenderFor(settings: AccountSettings, appEnv: AppEnvName, opts: { fetchImpl?: typeof fetch } = {}): PushSender | null {
  const { pushClickSecret, vapid, apns, fcm } = settings;
  if (!pushClickSecret || !(vapid || apns || fcm)) return null;
  const fetchOpt = opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {};
  return new CompositePushSender({
    ...(vapid ? { webpush: new WebPushSender({ vapid, pushClickSecret, appEnv, ...fetchOpt }) } : {}),
    ...(apns ? { apns: new ApnsSender({ apns, pushClickSecret }) } : {}),
    ...(fcm ? { fcm: new FcmSender({ fcm, pushClickSecret, ...fetchOpt }) } : {}),
  });
}
