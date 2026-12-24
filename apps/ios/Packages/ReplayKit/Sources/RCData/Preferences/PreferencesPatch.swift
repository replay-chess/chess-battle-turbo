import Foundation

// The preferences on the wire: a patch holds only the leaves that changed (docs/native/analysis/11 §2.1), so two devices
// never overwrite each other's other settings, and settings that this build does not know stay as they are.

/// `GET` and `PATCH /api/me/preferences`
struct PreferencesDocument: Codable, Hashable, Sendable {
    /// Kept as JSON: a newer server may know more than `Preferences`.
    var prefs: JSONValue
    var version: Int
    var updatedAt: Date?
}

extension APIRequest where Value == PreferencesDocument {
    static func preferences() -> Self { Self(.get, "/api/me/preferences", cache: .revalidate) }

    static func patchPreferences(_ patch: JSONValue, baseVersion: Int) -> Self {
        Self(
            .patch, "/api/me/preferences", body: JSONValue.object(["patch": patch, "baseVersion": .int(Int64(baseVersion))]),
            cache: .none)
    }
}

extension JSONValue {
    /// The leaves of `next` that are different here. A leaf that is gone becomes null. Nil when nothing changed.
    func changes(to next: JSONValue) -> JSONValue? {
        guard case .object(let old) = self, case .object(let new) = next else {
            // Not `? nil :`, which would be JSON's null.
            if self == next { return nil }
            return next
        }
        var patch: [String: JSONValue] = [:]
        for key in Set(old.keys).union(new.keys) {
            if let change = (old[key] ?? .null).changes(to: new[key] ?? .null) { patch[key] = change }
        }
        if patch.isEmpty { return nil }
        return .object(patch)
    }

    /// Lays `patch` over this value, leaf by leaf.
    func merging(_ patch: JSONValue) -> JSONValue {
        guard case .object(let changes) = patch else { return patch }
        var result = objectValue ?? [:]
        for (key, change) in changes { result[key] = (result[key] ?? .null).merging(change) }
        return .object(result)
    }
}
