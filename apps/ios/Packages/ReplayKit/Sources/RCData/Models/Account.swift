import Foundation

// The person's own account: `packages/contracts/src/http/profile.ts`, `account.ts`, `notifications.ts`.

public struct MyProfile: Codable, Hashable, Sendable {
    public var username: String?
    public var displayName: String
    public var initials: String
    public var bio: String?
    public var countryCode: String?
    public var visibility: ProfileVisibility
    public var avatarUrl: String?
    public var headlineRating: String?
    /// Nil = now.
    public var usernameChangeableAt: Date?
}

/// The body of `PATCH /api/me/profile`: only what changes. `.some(nil)` clears a value.
public struct ProfilePatch: Hashable, Sendable, Encodable {
    public enum Avatar: Hashable, Sendable {
        /// The key of an uploaded picture.
        case upload(key: String)
        case initials
    }

    public var displayName: String?
    public var bio: String??
    public var countryCode: String??
    public var visibility: ProfileVisibility?
    public var avatar: Avatar?

    public init(
        displayName: String? = nil, bio: String?? = nil, countryCode: String?? = nil, visibility: ProfileVisibility? = nil,
        avatar: Avatar? = nil
    ) {
        self.displayName = displayName
        self.bio = bio
        self.countryCode = countryCode
        self.visibility = visibility
        self.avatar = avatar
    }

    private enum Keys: String, CodingKey { case displayName, bio, countryCode, visibility, avatar }
    private enum AvatarKeys: String, CodingKey { case kind, key }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encodeIfPresent(displayName, forKey: .displayName)
        if let bio { try c.encode(bio, forKey: .bio) }
        if let countryCode { try c.encode(countryCode, forKey: .countryCode) }
        try c.encodeIfPresent(visibility, forKey: .visibility)
        if let avatar {
            var a = c.nestedContainer(keyedBy: AvatarKeys.self, forKey: .avatar)
            switch avatar {
            case .upload(let key):
                try a.encode("upload", forKey: .kind)
                try a.encode(key, forKey: .key)
            case .initials: try a.encode("initials", forKey: .kind)
            }
        }
    }
}

/// Where to put a new picture: `PUT` the bytes to `uploadUrl` with exactly `headers`, then patch the profile with `key`.
/// The address belongs to the storage, not to our API: never send the token there.
public struct AvatarUpload: Codable, Hashable, Sendable {
    public var uploadUrl: String
    public var method: String
    public var headers: [String: String]
    public var key: String
    public var publicUrl: String
    public var expiresAt: Date
}

public enum ImageType: String, Codable, Hashable, Sendable {
    case webp = "image/webp"
    case png = "image/png"
    case jpeg = "image/jpeg"
}

public struct UsernameCheck: Codable, Hashable, Sendable {
    public enum Reason: String, UnknownDecodable { case invalid, reserved, taken, cooldown, unknown }
    public var available: Bool
    public var reason: Reason?
    public var suggestion: String?
    public var nextChangeAt: Date?
}

public struct UsernameChanged: Codable, Hashable, Sendable {
    public var username: String
    public var usernameKey: String
    public var nextChangeAt: Date
}

// MARK: - Blocking

public struct BlockedPlayer: Codable, Hashable, Sendable {
    /// Nil when the account is gone.
    public var username: String?
    public var displayName: String
    public var avatarUrl: String?
    public var initials: String
    public var blockedAt: Date
}

public struct PlayerBlocked: Codable, Hashable, Sendable {
    public var username: String
    public var blockedAt: Date
}

// MARK: - Onboarding

/// The body of `PATCH /api/me/onboarding`: only what changes.
public struct OnboardingPatch: Hashable, Sendable, Encodable {
    public var step: OnboardingStep?
    /// `.some(nil)` clears it.
    public var ratingBand: RatingBand??
    public var ratingBandSource: String?
    public var initialRating: Int?
    public var goals: [OnboardingGoal]?
    /// 5, 10 or 20.
    public var dailyMinutes: Int?
    public var timeZone: String?
    /// Ends the onboarding.
    public var complete: Bool

    public init(
        step: OnboardingStep? = nil, ratingBand: RatingBand?? = nil, ratingBandSource: String? = nil, initialRating: Int? = nil,
        goals: [OnboardingGoal]? = nil, dailyMinutes: Int? = nil, timeZone: String? = nil, complete: Bool = false
    ) {
        self.step = step
        self.ratingBand = ratingBand
        self.ratingBandSource = ratingBandSource
        self.initialRating = initialRating
        self.goals = goals
        self.dailyMinutes = dailyMinutes
        self.timeZone = timeZone
        self.complete = complete
    }

    private enum Keys: String, CodingKey {
        case step, ratingBand, ratingBandSource, initialRating, goals, dailyMinutes, timeZone, complete
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encodeIfPresent(step, forKey: .step)
        if let ratingBand { try c.encode(ratingBand, forKey: .ratingBand) }
        try c.encodeIfPresent(ratingBandSource, forKey: .ratingBandSource)
        try c.encodeIfPresent(initialRating, forKey: .initialRating)
        try c.encodeIfPresent(goals, forKey: .goals)
        try c.encodeIfPresent(dailyMinutes, forKey: .dailyMinutes)
        try c.encodeIfPresent(timeZone, forKey: .timeZone)
        if complete { try c.encode(true, forKey: .complete) }
    }
}

public struct OnboardingSaved: Codable, Hashable, Sendable {
    public var onboarding: OnboardingState
    public var timeZone: String
}

// MARK: - Notifications

public struct PushDevice: Codable, Hashable, Sendable, Identifiable {
    public enum Platform: String, UnknownDecodable {
        case web, android, desktop, unknown
        case iosPWA = "ios_pwa"
        case iosApp = "ios_app"
        case androidApp = "android_app"
    }
    public var id: String
    public var platform: Platform
    public var createdAt: Date
    public var lastSuccessAt: Date?
    public var disabled: Bool
    public var endpointHash: String
}

public struct PushDevices: Codable, Hashable, Sendable {
    @Lossy public var items: [PushDevice]
}

/// The body of `POST /api/me/push-devices` (ARCHITECTURE R9).
public struct PushDeviceRegistration: Codable, Hashable, Sendable {
    public enum Environment: String, Codable, Hashable, Sendable { case sandbox, production }
    public private(set) var transport = "apns"
    /// The token in lower-case hex.
    public var token: String
    public var apnsEnv: Environment
    public var appId: String
    /// One id per installation, a lower-case UUID.
    public var deviceId: String
    public var appVersion: String

    public init(token: String, environment: Environment, appId: String, deviceId: String, appVersion: String) {
        self.token = token
        apnsEnv = environment
        self.appId = appId
        self.deviceId = deviceId
        self.appVersion = appVersion
    }
}

public struct PushDeviceRegistered: Codable, Hashable, Sendable {
    public var id: String
    public var nextReminderAt: Date?
}

public struct PushTest: Codable, Hashable, Sendable { public var notificationId: String }

// MARK: - Export and deletion

/// `GET` and `POST /api/me/export`
public struct DataExport: Codable, Hashable, Sendable {
    public enum Status: String, UnknownDecodable { case none, queued, running, ready, failed, expired, unknown }
    public var ref: String?
    public var status: Status
    public var requestedAt: Date?
    public var readyAt: Date?
    public var expiresAt: Date?
    public var nextAllowedAt: Date?
}

/// `GET /api/me/deletion-preview`
public struct DeletionPreview: Codable, Hashable, Sendable {
    public struct Counts: Codable, Hashable, Sendable {
        public var games: Int
        public var mistakes: Int
        public var linkedAccounts: Int
    }

    public struct Membership: Codable, Hashable, Sendable {
        public var active: Bool
        public var inTrial: Bool
        public var periodEnd: Date?
        /// Where it must be cancelled.
        public var managedBy: MembershipManager?
    }

    public enum Blocker: String, UnknownDecodable {
        case unknown
        case inGame = "in_game"
        case lastAdmin = "last_admin"
        case hostingTournament = "hosting_tournament"
    }

    public var username: String
    public var emailMasked: String
    public var counts: Counts
    public var membership: Membership
    public var blockers: [Blocker]
}

public struct AccountDeleted: Codable, Hashable, Sendable {
    public var deleted: Bool
    public var emailMasked: String
}

// MARK: - Endpoints

private let profileCaches = ["/api/me", "/api/players/"]

extension APIRequest where Value == MyProfile {
    public static func myProfile() -> Self { Self(.get, "/api/me/profile") }
    public static func updateProfile(_ patch: ProfilePatch) -> Self {
        Self(.patch, "/api/me/profile", body: patch, cache: .none, invalidates: profileCaches)
    }
}

extension APIRequest where Value == AvatarUpload {
    public static func avatarUpload(_ type: ImageType, bytes: Int) -> Self {
        Self(.post, "/api/me/avatar/upload-url", body: AvatarUploadBody(contentType: type, bytes: bytes), cache: .none)
    }
}

extension APIRequest where Value == UsernameCheck {
    public static func usernameAvailability(_ name: String) -> Self {
        Self(.get, "/api/usernames/availability", query: [("u", name)], cache: .none)
    }
}

extension APIRequest where Value == UsernameChanged {
    public static func changeUsername(_ name: String) -> Self {
        Self(.patch, "/api/me/username", body: ["username": name], cache: .none, invalidates: profileCaches)
    }
}

extension APIRequest where Value == [BlockedPlayer] {
    public static func blockedPlayers(cursor: String? = nil, limit: Int = 20) -> Self {
        Self(.get, "/api/me/blocks", query: Query().with("cursor", cursor).with("limit", limit), cache: .none)
    }
}

extension APIRequest where Value == PlayerBlocked {
    public static func block(_ username: String) -> Self {
        Self(.post, "/api/me/blocks", body: ["username": username], cache: .none, invalidates: ["/api/players/", "/api/me/players/"])
    }
}

extension APIRequest where Value == OnboardingSaved {
    public static func updateOnboarding(_ patch: OnboardingPatch) -> Self {
        Self(.patch, "/api/me/onboarding", body: patch, cache: .none, invalidates: ["/api/me", "/api/home", "/api/train/"])
    }
}

extension APIRequest where Value == PushDevices {
    public static func pushDevices() -> Self { Self(.get, "/api/me/push-subscriptions", cache: .none) }
}

extension APIRequest where Value == PushDeviceRegistered {
    public static func registerPushDevice(_ device: PushDeviceRegistration) -> Self {
        Self(.post, "/api/me/push-devices", body: device, cache: .none)
    }
}

extension APIRequest where Value == PushTest {
    /// Sends a test notification to one device. `id` comes from the list or from registering.
    public static func testPush(_ id: String) -> Self {
        Self(.post, "/api/me/push-subscriptions/\(id.pathSegment)/test", cache: .none)
    }
}

extension APIRequest where Value == NoContent {
    public static func unblock(_ username: String) -> Self {
        Self(.delete, "/api/me/blocks/\(username.pathSegment)", cache: .none, invalidates: ["/api/players/", "/api/me/players/"])
    }

    /// This installation gets no more notifications.
    public static func removePushDevice(deviceId: String) -> Self {
        Self(.delete, "/api/me/push-devices", query: [("deviceId", deviceId)], cache: .none)
    }

    /// Removes another device from the list.
    public static func removePushSubscription(_ id: String) -> Self {
        Self(.delete, "/api/me/push-subscriptions/\(id.pathSegment)", cache: .none)
    }

    /// Tells the server that a notification was tapped. `sig` is the payload's.
    public static func pushClicked(id: String, sig: String) -> Self {
        Self(.post, "/api/push/clicked", body: ["id": id, "sig": sig], access: .open, cache: .none)
    }
}

extension APIRequest where Value == DataExport {
    public static func dataExport() -> Self { Self(.get, "/api/me/export") }
    /// 403 `reverification_required` asks for the password again first.
    public static func requestDataExport(key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/me/export", idempotencyKey: key, cache: .none, invalidates: ["/api/me/export"])
    }
}

extension APIRequest where Value == Data {
    /// The finished export, a ZIP. The server redirects to the storage; the token is not sent there.
    public static func downloadDataExport() -> Self {
        Self(.get, "/api/me/export/download", cache: .none, timeout: .seconds(120))
    }
}

extension APIRequest where Value == DeletionPreview {
    public static func deletionPreview() -> Self { Self(.get, "/api/me/deletion-preview", cache: .none) }
}

extension APIRequest where Value == AccountDeleted {
    /// `username` is what the person typed to confirm. `appleAuthorizationCode` lets the server revoke Sign in with Apple.
    /// 403 `reverification_required` asks for the password again first.
    public static func deleteAccount(confirm username: String, appleAuthorizationCode: String? = nil) -> Self {
        Self(.delete, "/api/me", body: DeleteAccountBody(confirm: username, appleAuthorizationCode: appleAuthorizationCode), cache: .none)
    }
}

// MARK: - Bodies

private struct AvatarUploadBody: Encodable {
    var contentType: ImageType
    var bytes: Int
}

private struct DeleteAccountBody: Encodable {
    var confirm: String
    var appleAuthorizationCode: String?
}
