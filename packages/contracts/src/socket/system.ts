// System events (phase-11 plan §7.2, §7.5; D10, D17). `system:notice` tells every open tab about a maintenance
// window: the socket server sends it to EVERY socket (members, user-room-only `ent=false` sockets and spectators) when
// an ops broadcast of type `notice` arrives (./internal.ts BroadcastBody), and the client puts it into
// `qk.system.notice()`. `null` clears the notice. It is not an `/internal/emit` event: only the signed `ops` broadcast
// can send it.
import { z } from "zod";
import { SystemNoticeV1 } from "../http/system";

export const SystemNoticeEvent = SystemNoticeV1.nullable();
export type SystemNoticeEvent = z.infer<typeof SystemNoticeEvent>;

/** System events by wire name (registered in ./registry.ts SYSTEM_EVENT_SPECS). */
export const SYSTEM_EVENTS = {
  "system:notice": SystemNoticeEvent,
} as const;
export type SystemEventName = keyof typeof SYSTEM_EVENTS;

/**
 * Serialised size budgets. A notice at every field's maximum (40-character id, 200-character message, a 200-character
 * status URL, two offset times, all four areas) is ≈ 600 B; it is sent rarely (an ops action), so it gets its own.
 */
export const SYSTEM_EVENT_BUDGETS = {
  "system:notice": 640,
} as const satisfies Record<SystemEventName, number>;
