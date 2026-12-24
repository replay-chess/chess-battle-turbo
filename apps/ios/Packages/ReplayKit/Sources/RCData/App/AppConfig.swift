import Foundation

/// Which backend a build talks to.
public enum AppEnvironment: String, Sendable, CaseIterable {
    case dev
    case production
}

/// Everything that differs between Debug, Staging and Release. The values come from `apps/ios/Config/*.xcconfig` through
/// Info.plist; no other code reads Info.plist for them.
public struct AppConfig: Hashable, Sendable {
    public var environment: AppEnvironment
    /// "https://www.playchess.tech". Never the apex: it redirects and drops the token (ARCHITECTURE R15).
    public var apiBase: URL
    /// "wss://…"
    public var socketURL: URL
    public var clerkPublishableKey: String
    /// Hosts whose https links are ours. The first one is the public site, used for links the user shares.
    public var linkHosts: [String]
    public var urlScheme: String
    /// False hides every price and every buy button (ARCHITECTURE R11, `RC_STORE_PURCHASES`).
    public var storePurchasesEnabled: Bool
    public var sentryDSN: String?
    public var postHogKey: String?
    public var postHogHost: URL?
    public var bundleID: String
    public var version: String
    public var build: String

    public init(
        environment: AppEnvironment, apiBase: URL, socketURL: URL, clerkPublishableKey: String, linkHosts: [String],
        urlScheme: String, storePurchasesEnabled: Bool, sentryDSN: String? = nil, postHogKey: String? = nil,
        postHogHost: URL? = nil, bundleID: String, version: String, build: String
    ) {
        self.environment = environment
        self.apiBase = apiBase
        self.socketURL = socketURL
        self.clerkPublishableKey = clerkPublishableKey
        self.linkHosts = linkHosts
        self.urlScheme = urlScheme
        self.storePurchasesEnabled = storePurchasesEnabled
        self.sentryDSN = sentryDSN
        self.postHogKey = postHogKey
        self.postHogHost = postHogHost
        self.bundleID = bundleID
        self.version = version
        self.build = build
    }

    /// The `x-rc-client` header of every request, "ios/1.0.0 (1)" (ARCHITECTURE R10).
    public var clientHeader: String { "ios/\(version) (\(build))" }

    /// The public page of a path, for sharing and for the in-app browser.
    public func webURL(_ path: String) -> URL {
        URL(string: path, relativeTo: apiBase)?.absoluteURL ?? apiBase
    }
}

public enum AppConfigError: Error, Hashable, Sendable {
    case missing(String)
    case invalid(String)
}

#if DEBUG
extension AppConfig {
    /// The same build with another server (`-RCServer`): "local" is scripts/native/dev-server.sh on this Mac, nil and "dev"
    /// are what the build says. The local server has the database, the accounts and the live games of dev, so only the
    /// address of the API changes (docs/native/BACKEND.md section 1). Another name throws.
    public func using(server: String?) throws(AppConfigError) -> AppConfig {
        switch server {
        case nil, "dev": return self
        case "local":
            var config = self
            config.apiBase = URL(string: "http://localhost:3100")!
            return config
        default: throw .invalid("-RCServer")
        }
    }
}
#endif

extension AppConfig {
    /// Info.plist keys.
    public enum Key {
        public static let environment = "RCEnvironment"
        public static let apiBase = "RCAPIBaseURL"
        public static let socketURL = "RCSocketURL"
        public static let clerkPublishableKey = "RCClerkPublishableKey"
        public static let linkHosts = "RCLinkHosts"
        public static let urlScheme = "RCURLScheme"
        public static let storePurchases = "RCStorePurchases"
        public static let sentryDSN = "RCSentryDSN"
        public static let postHogKey = "RCPostHogKey"
        public static let postHogHost = "RCPostHogHost"
    }

    /// Reads Info.plist. A missing or broken required value is a build mistake, so it throws instead of guessing.
    public init(info: [String: Any]) throws(AppConfigError) {
        func optional(_ key: String) -> String? {
            guard let s = info[key] as? String else { return nil }
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        func required(_ key: String) throws(AppConfigError) -> String {
            guard let v = optional(key) else { throw .missing(key) }
            return v
        }
        func url(_ key: String, scheme: String) throws(AppConfigError) -> URL {
            let raw = try required(key)
            guard let u = URL(string: raw), let host = u.host() else { throw .invalid(key) }
            if u.scheme == scheme { return u }
            #if DEBUG
            // A backend on this Mac (Config/Local.example.xcconfig): "http" for "https", "ws" for "wss".
            if ["localhost", "127.0.0.1"].contains(host), u.scheme == String(scheme.dropLast()) { return u }
            #endif
            throw .invalid(key)
        }

        guard let environment = AppEnvironment(rawValue: try required(Key.environment)) else { throw .invalid(Key.environment) }
        let hosts = try required(Key.linkHosts).split(separator: " ").map { $0.lowercased() }
        let key = try required(Key.clerkPublishableKey)
        guard key.hasPrefix("pk_test_") || key.hasPrefix("pk_live_") else { throw .invalid(Key.clerkPublishableKey) }
        self.init(
            environment: environment,
            apiBase: try url(Key.apiBase, scheme: "https"),
            socketURL: try url(Key.socketURL, scheme: "wss"),
            clerkPublishableKey: key,
            linkHosts: hosts,
            urlScheme: try required(Key.urlScheme),
            storePurchasesEnabled: ["YES", "TRUE", "1"].contains(optional(Key.storePurchases)?.uppercased() ?? ""),
            sentryDSN: optional(Key.sentryDSN),
            postHogKey: optional(Key.postHogKey),
            postHogHost: optional(Key.postHogHost).flatMap(URL.init(string:)),
            bundleID: try required("CFBundleIdentifier"),
            version: try required("CFBundleShortVersionString"),
            build: try required("CFBundleVersion"))
    }
}
