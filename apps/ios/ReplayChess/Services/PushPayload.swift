import Foundation

/// The `rc` part of a notification (docs/native/analysis/10 §9.5).
struct PushPayload: Hashable, Sendable {
    let id: String
    let kind: String
    /// "/review/c…"
    let url: String
    /// Proves to `POST /api/push/clicked` that the tap belongs to a notification we sent.
    let sig: String?

    init?(_ userInfo: [AnyHashable: Any]) {
        guard let rc = userInfo["rc"] as? [String: Any], let id = rc["id"] as? String, let url = rc["url"] as? String else { return nil }
        self.id = id
        kind = rc["kind"] as? String ?? ""
        self.url = url
        sig = rc["sig"] as? String
    }
}
