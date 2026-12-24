import Foundation

/// The shapes of ids in links. They are the web's own patterns; a value that does not match is ignored, as on the web.
enum LinkRules {
    static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: "^(?:\(pattern))$", options: .regularExpression) != nil
    }

    /// A database ref of a game, session or player.
    static func ref(_ v: String?) -> String? { v.flatMap { matches($0, "c[a-z0-9]{20,31}") ? $0 : nil } }
    static func itemKey(_ v: String?) -> String? { v.flatMap { matches($0, "[mpo]_[A-Za-z0-9]{1,24}") ? $0 : nil } }
    static func theme(_ v: String?) -> String? { v.flatMap { matches($0, "(rc:)?[A-Za-z0-9]{2,30}") ? $0 : nil } }

    static func slug(_ v: String?) -> String? {
        v.flatMap { $0.count <= 100 && matches($0, "[a-z0-9]+(?:-[a-z0-9]+)*") ? $0 : nil }
    }

    static func username(_ v: String?) -> String? {
        v.flatMap { matches($0, "[A-Za-z0-9][A-Za-z0-9_]{2,19}") ? $0 : nil }
    }

    static func opponent(_ v: String?) -> String? {
        guard let t = v?.trimmingCharacters(in: .whitespaces), matches(t, "@?[A-Za-z0-9_]{3,20}") else { return nil }
        return String(t.drop { $0 == "@" }).lowercased()
    }

    /// An 8-character Crockford code as people type it: spaces and hyphens dropped, O is 0, I and L are 1. Upper case.
    static func code(_ v: String?) -> String? {
        guard let v else { return nil }
        let plain = v.uppercased().filter { !$0.isWhitespace && $0 != "-" }
            .replacingOccurrences(of: "O", with: "0")
            .replacingOccurrences(of: "I", with: "1")
            .replacingOccurrences(of: "L", with: "1")
        return matches(plain, "[0-9A-HJKMNP-TV-Z]{8}") ? plain : nil
    }

    static func int(_ v: String?, _ range: ClosedRange<Int>) -> Int? {
        guard let v, matches(v, "-?\\d{1,5}"), let n = Int(v), range.contains(n) else { return nil }
        return n
    }

    static func text(_ v: String?, _ length: ClosedRange<Int>) -> String? {
        guard let t = v?.trimmingCharacters(in: .whitespacesAndNewlines), t.count >= length.lowerBound else { return nil }
        return String(t.prefix(length.upperBound))
    }
}

/// The query of a link. The first value of a repeated key counts, as on the web.
struct LinkQuery {
    private var values: [String: String] = [:]

    init(_ components: URLComponents) {
        // "+" means a space in a query string; URLComponents leaves it alone.
        let encoded = components.percentEncodedQuery ?? ""
        for pair in encoded.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map {
                $0.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? ""
            }
            guard let key = parts.first, !key.isEmpty, values[key] == nil else { continue }
            values[key] = parts.count > 1 ? parts[1] : ""
        }
    }

    subscript(_ key: String) -> String? { values[key] }

    func value<T: RawRepresentable>(_ key: String, as type: T.Type = T.self) -> T? where T.RawValue == String {
        values[key].flatMap(T.init(rawValue:))
    }

    func flag(_ key: String) -> Bool { values[key] == "1" }

    func bool(_ key: String) -> Bool? {
        switch values[key] {
        case "1": true
        case "0": false
        default: nil
        }
    }

    func set<T: RawRepresentable & CaseIterable>(_ key: String, of type: T.Type = T.self) -> Set<T> where T.RawValue == String {
        Set((values[key] ?? "").split(separator: ",").compactMap { T(rawValue: $0.trimmingCharacters(in: .whitespaces).lowercased()) })
    }
}

/// Builds "/path?a=b" with the same encoding as the web's `URLSearchParams`.
struct LinkBuilder {
    private let path: String
    private var items: [String] = []

    init(_ segments: String...) {
        path = "/" + segments.map { $0.addingPercentEncoding(withAllowedCharacters: Self.segment) ?? $0 }.joined(separator: "/")
    }

    private static let segment = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~@:")
    private static let value = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._*")

    func adding(_ key: String, _ value: String?) -> LinkBuilder {
        guard let value, !value.isEmpty else { return self }
        var copy = self
        copy.items.append("\(key)=\(value.addingPercentEncoding(withAllowedCharacters: Self.value) ?? "")")
        return copy
    }

    func adding(_ key: String, _ value: Int?) -> LinkBuilder { adding(key, value.map(String.init)) }
    func adding(_ key: String, flag: Bool?) -> LinkBuilder { adding(key, flag.map { $0 ? "1" : "0" }) }
    func adding(_ key: String, if on: Bool) -> LinkBuilder { on ? adding(key, "1") : self }

    var string: String { items.isEmpty ? path : path + "?" + items.joined(separator: "&") }
}
