import Foundation

/// A string enum of the API. A value this build does not know decodes to `.unknown`, never to an error: the server may
/// add values, and store apps live for months (ARCHITECTURE R3).
public protocol UnknownDecodable: RawRepresentable, Codable, Hashable, Sendable where RawValue == String {
    static var unknown: Self { get }
}

extension UnknownDecodable {
    public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

extension JSONDecoder {
    /// The decoder of every API model: dates are ISO 8601 with or without fractions of a second.
    public static func rc() -> JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let c = try decoder.singleValueContainer()
            let s = try c.decode(String.self)
            guard let date = Date(rcISO: s) else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "Not an ISO 8601 date: \(s)")
            }
            return date
        }
        return d
    }
}

extension JSONEncoder {
    /// The encoder of every API body: dates as "2026-12-24T09:15:02.123Z".
    public static func rc() -> JSONEncoder {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .custom { date, encoder in
            var c = encoder.singleValueContainer()
            try c.encode(date.rcISO)
        }
        return e
    }
}

extension Date {
    public init?(rcISO string: String) {
        let withFraction = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        if let d = (try? withFraction.parse(string)) ?? (try? Date.ISO8601FormatStyle().parse(string)) {
            self = d
        } else {
            return nil
        }
    }

    /// "2026-12-24T09:15:02.123Z"
    public var rcISO: String { formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
}
