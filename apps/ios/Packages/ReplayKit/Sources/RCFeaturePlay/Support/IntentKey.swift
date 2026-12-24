import RCData

/// One Idempotency-Key for one thing the person wants: a second tap after a lost connection repeats the first request, so
/// the server never makes two games. Another choice, or a success, starts a new one.
struct IntentKey {
    private var intent: AnyHashable?
    private var key = ""

    mutating func key(for wanted: some Hashable) -> String {
        let wanted = AnyHashable(wanted)
        if intent != wanted {
            intent = wanted
            key = .idempotencyKey()
        }
        return key
    }

    mutating func finish() { intent = nil }
}
