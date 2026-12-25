import Foundation
import Observation
import OSLog
import RCData
import UIKit
import UserNotifications

/// Remote notifications: the permission, this device's token on our server, and taps
/// (docs/native/analysis/10 §9.5 "Client rules").
@MainActor @Observable
final class PushCenter: NSObject, PushProtocol {
    private(set) var permission = PushPermission.notDetermined
    private(set) var isRegistered = false
    private(set) var nextReminderAt: Date?

    /// Opens the path of a tapped notification.
    @ObservationIgnored var onOpen: (String) -> Void = { _ in }
    /// Whether a notification that arrives while the app is open may show a banner.
    @ObservationIgnored var showsBanner: (String) -> Bool = { _ in true }

    @ObservationIgnored private var api: (any APIClientProtocol)?
    @ObservationIgnored private var session: (any SessionStoreProtocol)?
    @ObservationIgnored private var config: AppConfig?
    @ObservationIgnored private var token: String?
    /// The server answered that it cannot take tokens; asked again at the next launch, not before.
    @ObservationIgnored private var isRefused = false
    /// The request that tells the server about this device.
    @ObservationIgnored private var registering: Task<Void, Never>?
    @ObservationIgnored private let defaults: UserDefaults
    /// What happened, never who or which token.
    private static let log = Logger(subsystem: "tech.playchess.app", category: "push")

    private static let wishKey = "push.enabled"

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    func start(api: any APIClientProtocol, session: any SessionStoreProtocol, config: AppConfig) {
        self.api = api
        self.session = session
        self.config = config
    }

    // MARK: PushProtocol

    func enable() async -> PushPermission {
        let center = UNUserNotificationCenter.current()
        await readPermission()
        if permission == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
            await readPermission()
        }
        guard permission == .allowed else { return permission }
        defaults.set(true, forKey: Self.wishKey)
        isRefused = false
        UIApplication.shared.registerForRemoteNotifications()
        await register()
        return permission
    }

    func disable() async {
        defaults.set(false, forKey: Self.wishKey)
        await detach()
        UIApplication.shared.unregisterForRemoteNotifications()
    }

    func detach() async {
        isRegistered = false
        // The server must not hear of this device after it was told to forget it.
        await registering?.value
        guard let api, session?.isSignedIn == true else { return }
        _ = try? await api.send(.removePushDevice(deviceId: deviceID))
    }

    // MARK: Life of the app

    func becameActive() async {
        await readPermission()
        guard permission == .allowed else { return }
        try? await UNUserNotificationCenter.current().setBadgeCount(0)
        guard defaults.bool(forKey: Self.wishKey) else { return }
        // Apple's rule: ask at every launch, the token can change. The answer comes to `received(token:)`.
        if token == nil { UIApplication.shared.registerForRemoteNotifications() } else { await register() }
    }

    func viewerChanged() async {
        isRegistered = false
        await register()
    }

    func received(token data: Data) {
        token = data.map { String(format: "%02x", $0) }.joined()
        isRegistered = false
        Task { await register() }
    }

    private func readPermission() async {
        permission = switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: .allowed
        case .denied: .denied
        default: .notDetermined
        }
    }

    /// Tells the server about this device when somebody is signed in, wants notifications and it does not know yet.
    private func register() async {
        while let registering { await registering.value }
        guard let api, let config, let token, !isRegistered, !isRefused, permission == .allowed,
            defaults.bool(forKey: Self.wishKey), let viewer = session?.me?.user.ref
        else { return }
        #if DEBUG
        let environment = PushDeviceRegistration.Environment.sandbox
        #else
        let environment = PushDeviceRegistration.Environment.production
        #endif
        let device = PushDeviceRegistration(
            token: token, environment: environment, appId: config.bundleID, deviceId: deviceID, appVersion: config.version)
        let task = Task {
            defer { registering = nil }
            do throws(APIError) {
                let answer = try await api.value(.registerPushDevice(device))
                // The viewer may have changed while the answer was on its way.
                guard session?.me?.user.ref == viewer else { return }
                (isRegistered, nextReminderAt) = (true, answer.nextReminderAt)
                Self.log.notice("the server knows this device")
            } catch {
                // Cancelled: the person signed out. That says nothing about the next one.
                isRefused = !error.isTransient && error.code != .cancelled
                Self.log.error("the server did not take this device: \(error.code.rawValue, privacy: .public)")
            }
        }
        registering = task
        await task.value
    }

    /// One id for this app on this device, lower case.
    private var deviceID: String {
        let service = config?.bundleID ?? "ReplayChess"
        if let known = Keychain.string("push.device", service: service) { return known }
        let new = UUID().uuidString.lowercased()
        Keychain.set(new, "push.device", service: service)
        return new
    }

    // MARK: Taps

    fileprivate func opened(_ payload: PushPayload) {
        onOpen(payload.url)
        guard let api, let sig = payload.sig else { return }
        Task {
            _ = try? await api.send(
                APIRequest<NoContent>(.post, "/api/push/clicked", body: ["id": payload.id, "sig": sig], access: .open, cache: .none))
        }
    }

    fileprivate func options(for payload: PushPayload?) -> UNNotificationPresentationOptions {
        payload.map { showsBanner($0.url) } ?? true ? [.banner, .list, .sound] : [.list]
    }
}

extension PushCenter: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let payload = PushPayload(notification.request.content.userInfo)
        return await options(for: payload)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
            let payload = PushPayload(response.notification.request.content.userInfo)
        else { return }
        await opened(payload)
    }
}
