import Foundation
import PostHog
import RCData
import Sentry
import os

/// Error reports (Sentry) and product analytics (PostHog). No other file knows these SDKs.
///
/// Sentry runs whenever the build has a DSN, without a name, an email or an id of the person. PostHog is not even
/// started before the person allows it (docs/native/analysis/11 §13). Nothing records the screen (ARCHITECTURE R32).
final class Telemetry: AnalyticsProtocol {
    private struct State {
        var ref: String?
        var analytics = false
        var startedPostHog = false
    }

    private let config: AppConfig
    private let state = OSAllocatedUnfairLock(initialState: State())

    @MainActor
    init(config: AppConfig) {
        self.config = config
        startSentry()
    }

    func capture(_ event: String, _ properties: [String: JSONValue]) {
        guard state.withLock({ $0.analytics }) else { return }
        PostHogSDK.shared.capture(event, properties: properties.compactMapValues(\.analyticsValue))
    }

    func screen(_ name: String) {
        guard state.withLock({ $0.analytics }) else { return }
        PostHogSDK.shared.screen(name)
    }

    func identify(_ ref: String?) {
        let (allowed, before) = state.withLock { s in
            defer { s.ref = ref }
            return (s.analytics, s.ref)
        }
        guard allowed, ref != before else { return }
        if let ref { PostHogSDK.shared.identify(ref) } else { PostHogSDK.shared.reset() }
    }

    func setConsent(_ consent: DevicePreferences.Consent?) {
        let analytics = consent?.analytics ?? false
        let (before, ref) = state.withLock { s in
            defer { s.analytics = analytics }
            return (s.analytics, s.ref)
        }
        if analytics != before { setAnalytics(analytics, ref: ref) }
    }

    func report(_ error: any Error, context: String) {
        guard config.sentryDSN != nil, let known = ReportableError(error) else { return }
        SentrySDK.capture(error: known.error) { scope in
            scope.setTag(value: context, key: "context")
            if let code = known.code { scope.setTag(value: code, key: "code") }
            if let request = known.requestID { scope.setTag(value: request, key: "request_id") }
        }
    }

    // MARK: SDKs

    private func setAnalytics(_ on: Bool, ref: String?) {
        guard let key = config.postHogKey else { return }
        if on {
            let first = state.withLock { s in
                defer { s.startedPostHog = true }
                return !s.startedPostHog
            }
            if first {
                let options = PostHogConfig(projectToken: key, host: config.postHogHost?.absoluteString ?? PostHogConfig.defaultHost)
                // Screens and events are sent by the app itself; nothing is collected behind its back.
                options.captureScreenViews = false
                options.captureApplicationLifecycleEvents = false
                options.enableSwizzling = false
                options.capturePushNotificationSubscriptions = false
                options.capturePushNotificationOpened = false
                options.sessionReplay = false
                options.surveys = false
                options.preloadFeatureFlags = false
                options.sendFeatureFlagEvent = false
                options.personProfiles = .identifiedOnly
                PostHogSDK.shared.setup(options)
            }
            PostHogSDK.shared.optIn()
            PostHogSDK.shared.register(["app_env": config.environment.rawValue, "platform": "ios"])
            if let ref { PostHogSDK.shared.identify(ref) }
        } else {
            // Withdrawn: the id is forgotten first, then nothing more is sent.
            PostHogSDK.shared.reset()
            PostHogSDK.shared.optOut()
        }
    }

    @MainActor
    private func startSentry() {
        guard let dsn = config.sentryDSN else { return }
        SentrySDK.start { [config] options in
            options.dsn = dsn
            options.environment = config.environment.rawValue
            options.releaseName = "\(config.bundleID)@\(config.version)+\(config.build)"
            options.sendDefaultPii = false
            options.tracesSampleRate = 0
            // No automatic trail: addresses can hold share codes.
            options.enableSwizzling = false
            options.enableNetworkBreadcrumbs = false
            options.enableCaptureFailedRequests = false
            options.sessionReplay.onErrorSampleRate = 0
            options.sessionReplay.sessionSampleRate = 0
        }
    }
}

/// An error as it may leave the device: codes, never messages or details, because those can hold what a person typed.
struct ReportableError {
    let error: NSError
    var code: String?
    var requestID: String?

    /// Nil for what is not a fault of the app: no connection, a cancelled task.
    init?(_ error: any Error) {
        if error is CancellationError { return nil }
        if let api = error as? APIError {
            guard !api.isConnectivity, api.code != .cancelled else { return nil }
            self.error = NSError(domain: "APIError", code: api.status ?? 0)
            code = api.code.rawValue
            requestID = api.requestID
        } else {
            let ns = error as NSError
            self.error = NSError(domain: ns.domain, code: ns.code)
        }
    }
}

extension JSONValue {
    /// Analytics properties are flat: a list or an object is left out.
    fileprivate var analyticsValue: Any? {
        switch self {
        case .bool(let v): v
        case .int(let v): v
        case .double(let v): v
        case .string(let v): v
        case .null, .array, .object: nil
        }
    }
}
