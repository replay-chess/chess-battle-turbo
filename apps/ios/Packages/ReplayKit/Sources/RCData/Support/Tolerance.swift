import Foundation
import os

// Ways to read an answer that is newer than this build (ARCHITECTURE R3): unknown fields are ignored by Codable itself,
// unknown enum values become `.unknown` (UnknownDecodable) or nil (`@Known`), and one broken row leaves its list, not the
// screen (`@Lossy`).

enum ContractLog {
    private static let log = Logger(subsystem: "tech.playchess.app", category: "contract")

    /// A write that the server will never take.
    static func refused(_ what: String, _ error: APIError) {
        log.error("The server refused a \(what, privacy: .public): \(error.code.rawValue, privacy: .public)")
    }

    /// Only the type and the place, never a value.
    static func dropped(_ type: Any.Type, _ error: any Error) {
        let path: String
        switch error {
        case DecodingError.keyNotFound(let key, let c): path = (c.codingPath + [key]).map(\.stringValue).joined(separator: ".")
        case DecodingError.typeMismatch(_, let c), DecodingError.valueNotFound(_, let c), DecodingError.dataCorrupted(let c):
            path = c.codingPath.map(\.stringValue).joined(separator: ".")
        default: path = ""
        }
        log.error("Dropped one \(String(describing: type), privacy: .public) at \(path, privacy: .public)")
    }
}

/// A list of independent rows: a row this build cannot read is left out.
///
///     @Lossy public var rows: [BankRow]
@propertyWrapper
public struct Lossy<Element: Codable & Hashable & Sendable>: Codable, Hashable, Sendable {
    public var wrappedValue: [Element]
    public init(wrappedValue: [Element]) { self.wrappedValue = wrappedValue }

    public init(from decoder: any Decoder) throws {
        wrappedValue = try [Element].decodeRows(from: decoder)
    }

    public func encode(to encoder: any Encoder) throws { try wrappedValue.encode(to: encoder) }
}

/// An enum without an `.unknown` case: a value this build does not know, null and a missing key all read as nil.
@propertyWrapper
public struct Known<Value: RawRepresentable & Hashable & Sendable>: Codable, Hashable, Sendable
where Value.RawValue: Codable & Sendable {
    public var wrappedValue: Value?
    public init(wrappedValue: Value?) { self.wrappedValue = wrappedValue }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        wrappedValue = c.decodeNil() ? nil : (try? c.decode(Value.RawValue.self)).flatMap(Value.init(rawValue:))
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        if let wrappedValue { try c.encode(wrappedValue.rawValue) } else { try c.encodeNil() }
    }
}

extension KeyedDecodingContainer {
    public func decode<Value>(_ type: Known<Value>.Type, forKey key: Key) throws -> Known<Value> {
        try decodeIfPresent(type, forKey: key) ?? Known(wrappedValue: nil)
    }
}

/// Reads and throws away one element of any type.
private struct AnyElement: Decodable {
    init(from decoder: any Decoder) throws {}
}

extension Array where Element: Decodable {
    fileprivate static func decodeRows(from decoder: any Decoder) throws -> [Element] {
        var c = try decoder.unkeyedContainer()
        var rows: [Element] = []
        rows.reserveCapacity(c.count ?? 0)
        while !c.isAtEnd {
            do {
                rows.append(try c.decode(Element.self))
            } catch {
                ContractLog.dropped(Element.self, error)
                _ = try c.decode(AnyElement.self)
            }
        }
        return rows
    }
}

/// An answer whose `data` is a list of rows is read like a `@Lossy` property.
protocol RowList: Decodable {
    static func rows(from decoder: any Decoder) throws -> Self
}

extension Array: RowList where Element: Decodable {
    static func rows(from decoder: any Decoder) throws -> [Element] { try decodeRows(from: decoder) }
}
