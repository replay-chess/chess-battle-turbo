import Foundation
import RCChess

public typealias EngineProtocol = RCChess.EngineProtocol
public typealias EngineSearch = RCChess.EngineSearch
public typealias EngineLine = RCChess.EngineLine
public typealias EngineScore = RCChess.EngineScore
public typealias EngineError = RCChess.EngineError

/// The one container of the app's services. The app creates it; views read it with `@Environment(\.services)` and hand
/// the parts they need to their view model.
@MainActor
public final class AppServices {
    public let config: AppConfig
    public let api: any APIClientProtocol
    public let session: any SessionStoreProtocol
    public let prefs: any PreferencesStoreProtocol
    public let realtime: any RealtimeProtocol
    public let engine: any EngineProtocol
    public let sounds: any SoundPlaying
    public let haptics: any HapticsPlaying
    public let outbox: any OutboxProtocol
    public let writes: any WriteQueueProtocol
    public let analytics: any AnalyticsProtocol
    public let clock: any ServerClock
    public let push: any PushProtocol
    public let system: any SystemStatusProtocol
    /// What a feature keeps on the device for one person: `files.folder("bot-games", of: ref)`. Gone after sign-out.
    public let files: UserFiles
    /// Memberships of the App Store.
    public let purchases: PurchaseCenter

    /// Every part that is left out is the honest "not there" version.
    public init(
        config: AppConfig = .placeholder,
        api: any APIClientProtocol = UnavailableAPIClient(),
        session: (any SessionStoreProtocol)? = nil,
        prefs: (any PreferencesStoreProtocol)? = nil,
        realtime: (any RealtimeProtocol)? = nil,
        engine: any EngineProtocol = UnavailableEngine(),
        sounds: (any SoundPlaying)? = nil,
        haptics: (any HapticsPlaying)? = nil,
        outbox: (any OutboxProtocol)? = nil,
        writes: (any WriteQueueProtocol)? = nil,
        analytics: any AnalyticsProtocol = NoAnalytics(),
        clock: any ServerClock = DeviceClock(),
        push: (any PushProtocol)? = nil,
        system: (any SystemStatusProtocol)? = nil,
        files: UserFiles = .standard,
        store: any StoreClient = UnavailableStore()
    ) {
        self.config = config
        self.api = api
        self.session = session ?? SignedOutSession()
        self.prefs = prefs ?? InMemoryPreferences()
        self.realtime = realtime ?? UnavailableRealtime()
        self.engine = engine
        self.sounds = sounds ?? NoSounds()
        self.haptics = haptics ?? NoHaptics()
        self.outbox = outbox ?? UnavailableOutbox()
        self.writes = writes ?? UnavailableWriteQueue()
        self.analytics = analytics
        self.clock = clock
        self.push = push ?? UnavailablePush()
        self.system = system ?? UnknownSystemStatus()
        self.files = files
        let (outbox, writes) = (self.outbox, self.writes)
        purchases = PurchaseCenter(
            isEnabled: config.storePurchasesEnabled, store: store, api: api, session: self.session, analytics: analytics,
            unlocked: {
                // Answers and changes that a 402 held back.
                await outbox.flush()
                await writes.flush()
            })
    }
}

extension AppConfig {
    /// For previews, tests and views outside the app. Its host never answers.
    public static let placeholder = AppConfig(
        environment: .dev, apiBase: URL(string: "https://replaychess.invalid")!,
        socketURL: URL(string: "wss://replaychess.invalid")!, clerkPublishableKey: "", linkHosts: ["replaychess.invalid"],
        urlScheme: "replaychess", storePurchasesEnabled: false, bundleID: "invalid", version: "0", build: "0")
}
