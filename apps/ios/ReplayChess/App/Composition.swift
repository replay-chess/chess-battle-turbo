import Foundation
import RCChess
import RCData
import RCEngine
import RCFeatureAuth
import RCRealtime
import UserNotifications
import os

/// The parts of the app that somebody must keep, and that views do not see.
@MainActor
struct AppParts {
    var services: AppServices
    /// The stores behind the services. Nil for services that were made by hand.
    var data: DataLayer?
    #if DEBUG
    /// Signs in with a one-time ticket; whoever is there leaves first. Nil in fixture mode.
    var signIn: (@MainActor (_ ticket: String) async throws -> Void)?
    #endif
}

/// Chooses the real parts of the app. This is the only place that knows which class stands behind a protocol. The socket is
/// opened and closed by `UserEvents`, which `AppModel` keeps.
@MainActor
enum Composition {
    static func parts(config: AppConfig, options: LaunchOptions, push: PushCenter) -> AppParts {
        let feedback = Feedback()
        // One engine for the whole app: it takes its memory with the first search and gives it back by itself.
        let engine = ChessEngine()
        #if DEBUG
        let parts =
            if let scenario = options.fixtures {
                fixtures(scenario, config: config, asksConsent: options.asksConsent, engine: engine, feedback: feedback)
            } else {
                live(config: config, push: push, engine: engine, feedback: feedback)
            }
        #else
        let parts = live(config: config, push: push, engine: engine, feedback: feedback)
        #endif
        feedback.follow(parts.services.prefs)
        return parts
    }

    private static func live(config: AppConfig, push: PushCenter, engine: ChessEngine, feedback: Feedback) -> AppParts {
        let auth = ClerkAuthProvider(publishableKey: config.clerkPublishableKey)
        let data = DataLayer(config: config, auth: auth)
        let realtime = RealtimeConnection(config: config, api: data.api)
        let services = AppServices(
            config: config, api: data.api, session: data.session, prefs: data.prefs, realtime: realtime, engine: engine,
            sounds: feedback.sounds, haptics: feedback.haptics, outbox: data.outbox, writes: data.writes,
            analytics: Telemetry(config: config), clock: realtime.serverClock, push: push, system: data.system,
            files: data.files)

        // The first answer sets the server clock, until the socket measures it.
        let (clock, time) = (realtime.serverClock, realtime.time)
        data.api.onServerDate { date, roundTrip in
            let now = time.nowMs
            // The header counts whole seconds: in the middle of one is the best guess.
            clock.seed(serverNow: Milliseconds(date.timeIntervalSince1970 * 1000) + 500, sentAt: now - Milliseconds(roundTrip / .milliseconds(1)), receivedAt: now)
        }
        data.session.onSignOut(
            before: { await push.detach() },
            after: {
                // What was shown to the last person: notifications that lie there, pictures.
                UNUserNotificationCenter.current().removeAllDeliveredNotifications()
                await Pictures.forget()
            })
        data.listen(to: realtime)
        data.start()
        #if DEBUG
        let signIn: @MainActor @Sendable (String) async throws -> Void = { ticket in
            while data.session.state == .restoring { try await Task.sleep(for: .milliseconds(20)) }
            await data.session.signOut()
            try await auth.signIn(ticket: ticket)
        }
        if let ticket = ProcessInfo.processInfo.environment["RC_SIGN_IN_TICKET"] {
            Task {
                do { try await signIn(ticket) } catch {
                    Logger(subsystem: config.bundleID, category: "debug").error("Sign-in by ticket failed: \(String(describing: type(of: error)), privacy: .public)")
                }
            }
        }
        return AppParts(services: services, data: data, signIn: signIn)
        #else
        return AppParts(services: services, data: data)
        #endif
    }

    #if DEBUG
    /// Recorded answers under the real stores, the scripts of the scenario under the real connection, a clock that stands
    /// still, and the real engine, sounds and haptics. Nothing leaves the device.
    private static func fixtures(_ scenario: String, config: AppConfig, asksConsent: Bool, engine: ChessEngine, feedback: Feedback) -> AppParts {
        // The people of the fixtures live in London, whatever the clock of this Mac says.
        setenv("TZ", "Europe/London", 1)
        NSTimeZone.resetSystemTimeZone()
        let data: FixtureData
        // A scenario that does not exist is a mistake in the launch arguments.
        do { data = try FixtureData(scenario, config: config) } catch { fatalError("-RCFixtures \(scenario): \(error)") }
        let (layer, moment) = (data.layer, DebugMoment.current)
        let realtime = RealtimeConnection.fixtures(scenario)
        let services = AppServices(
            config: config, api: layer.api, session: moment?.session ?? layer.session, prefs: layer.prefs, realtime: realtime,
            engine: engine, sounds: feedback.sounds, haptics: feedback.haptics, outbox: layer.outbox, writes: layer.writes,
            clock: FrozenClock(data.transport.now + (moment == .closedLate ? 3600 : 0)),
            push: FixturePush(answer: moment == .pushDenied ? .denied : .allowed), system: moment?.system ?? layer.system,
            files: layer.files)
        Pictures.useFixtures()
        data.layer.listen(to: realtime)
        data.start()
        DebugMoment.endSession(of: data)
        if asksConsent {
            // The account of the scenario has an answer that this device takes over: only after that the question is open again.
            Task {
                while data.transport.person.signedIn, !data.transport.requests.contains("GET /api/consent") {
                    try? await Task.sleep(for: .milliseconds(20))
                }
                try? await Task.sleep(for: .milliseconds(200))
                data.layer.prefs.updateDevice { $0.consent = nil }
            }
        }
        return AppParts(services: services, data: data.layer)
    }
    #endif
}
