import Foundation

/// The nine time controls of the app. The raw value is the API's and the link's form.
public enum TimeControl: String, CaseIterable, Codable, Hashable, Sendable {
    case m1i0 = "1+0"
    case m2i1 = "2+1"
    case m3i0 = "3+0"
    case m3i2 = "3+2"
    case m5i0 = "5+0"
    case m5i3 = "5+3"
    case m10i0 = "10+0"
    case m15i10 = "15+10"
    case m30i0 = "30+0"

    public var minutes: Int { Int(rawValue.split(separator: "+")[0]) ?? 0 }
    public var increment: Int { Int(rawValue.split(separator: "+")[1]) ?? 0 }

    /// Reads a link parameter: "5+3", or "5 3" when a query decoder turned the plus into a space.
    public init?(link raw: String) {
        let parts = raw.split(whereSeparator: \.isWhitespace).joined(separator: "+")
        self.init(rawValue: parts)
    }
}

public enum PlayTab: String, CaseIterable, Codable, Hashable, Sendable {
    case legend, bot, friend, online
}

public enum ColorChoice: String, CaseIterable, Codable, Hashable, Sendable {
    case white, random, black
}

public enum BotStrength: Int, CaseIterable, Codable, Hashable, Sendable {
    case s400 = 400
    case s800 = 800
    case s1200 = 1200
    case s1600 = 1600
    case s2000 = 2000
}

/// Where a friend game starts.
public enum FriendStart: String, CaseIterable, Codable, Hashable, Sendable {
    case start, legend
}

/// What an online game starts from.
public enum OnlinePosition: String, CaseIterable, Codable, Hashable, Sendable {
    case legend, start
}
