import Foundation
import RCData

extension KeyedDecodingContainer {
    /// The value, or `fallback` when the key is missing or null. Older servers leave new fields out.
    func value<T: Decodable>(_ key: Key, or fallback: @autoclosure () -> T) throws -> T {
        try decodeIfPresent(T.self, forKey: key) ?? fallback()
    }

    /// The value, or nil when it is missing, null or of a shape this build does not know. For parts that a screen can do
    /// without.
    func optional<T: Decodable>(_ key: Key) -> T? {
        (try? decodeIfPresent(T.self, forKey: key)) ?? nil
    }

    /// The items this build can read; the others are left out.
    func items<T: Decodable>(_ key: Key) throws -> [T] {
        try decodeIfPresent([Tolerant<T>].self, forKey: key)?.compactMap(\.value) ?? []
    }
}

/// One item of a list that may hold items this build cannot read.
private struct Tolerant<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: any Decoder) throws { value = try? T(from: decoder) }
}
