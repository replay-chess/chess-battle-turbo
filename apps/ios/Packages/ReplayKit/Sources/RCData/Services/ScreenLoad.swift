import Foundation
import Observation
import SwiftUI

/// What one screen shows from one GET: the copy on the device at once, then the server's answer. A failed refresh keeps what
/// is on the screen (docs/native/analysis/07 §1.5, §1.6).
///
///     @State private var home: ScreenLoad<Home>        // ScreenLoad(services.api) { .home() }
///     …
///     .follows(home)                                    // loads on appearing, on coming back, on return to the front
///
/// `value` nil with an `error`: the first load failed, show `LoadFailure(home, "your home page")`.
@MainActor @Observable
public final class ScreenLoad<Value: Codable & Sendable> {
    public private(set) var response: APIResponse<Value>?
    /// Why the last load failed; nil after one that worked.
    public private(set) var error: APIError?
    /// Failed loads in a row.
    public private(set) var failures = 0
    public private(set) var isLoading = false

    public var value: Value? { response?.value }
    /// The last answer is older than the connection: show the "Offline" chip beside what is on the device.
    public var isOffline: Bool { error?.isConnectivity == true }

    @ObservationIgnored private let api: any APIClientProtocol
    @ObservationIgnored private let request: @MainActor () -> APIRequest<Value>
    @ObservationIgnored private let now: () -> ContinuousClock.Instant
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var isShown = false
    @ObservationIgnored private var isStale = false
    @ObservationIgnored private var lastChange: ContinuousClock.Instant?
    @ObservationIgnored private var waiting: Task<Void, Never>?

    /// The least time between two loads that events ask for; the last event always gets one.
    private static var eventPause: Duration { .seconds(30) }

    /// `request` is made again for each load, so it may follow what the person chose.
    public init(
        _ api: any APIClientProtocol, now: @escaping () -> ContinuousClock.Instant = { .now },
        _ request: @escaping @MainActor () -> APIRequest<Value>
    ) {
        self.api = api
        self.now = now
        self.request = request
    }

    /// Asks the server, or takes an answer that is young enough. `fresh`: always asks. Returns when the answer is there.
    public func load(fresh: Bool = false) async {
        if !fresh, let task { return await task.value }
        turn += 1
        let turn = turn
        isLoading = true
        if fresh { isStale = false }
        let request = fresh ? request().reloading() : request()
        // On its own, so that a view that goes away does not cut it off.
        let task = Task {
            if response == nil, let stored = await api.cached(request), response == nil, turn == self.turn { response = stored }
            do throws(APIError) {
                let answer = try await api.send(request)
                guard turn == self.turn else { return }
                response = answer
                error = nil
                failures = 0
            } catch {
                guard turn == self.turn else { return }
                if error.code != .cancelled {
                    self.error = error
                    failures += 1
                }
            }
            isLoading = false
            self.task = nil
        }
        self.task = task
        await task.value
    }

    /// The screen came into view, or the app came back to the front.
    public func appeared() async {
        isShown = true
        await load(fresh: isStale)
    }

    public func disappeared() {
        isShown = false
        if waiting != nil {
            waiting?.cancel()
            waiting = nil
            isStale = true
        }
    }

    /// An event says that the server has something new: at most one load in 30 seconds, and none for a screen out of view.
    public func changed() {
        guard isShown else { return isStale = true }
        guard waiting == nil else { return }
        let next = lastChange.map { $0.advanced(by: Self.eventPause) } ?? now()
        waiting = Task { [weak self] in
            if let self, next > self.now() { try? await Task.sleep(for: self.now().duration(to: next)) }
            guard let self, !Task.isCancelled else { return }
            lastChange = self.now()
            waiting = nil
            await load(fresh: true)
        }
    }

    /// Changes what is shown at once; the next answer replaces it.
    public func edit(_ change: (inout Value) -> Void) {
        guard var value = response?.value else { return }
        change(&value)
        response?.value = value
    }

    /// Forgets everything, before `request` asks for something else.
    public func reset() {
        turn += 1
        task = nil
        (response, error, failures, isLoading) = (nil, nil, 0, false)
    }
}

extension View {
    /// Loads when the screen appears, when its tab or the app comes back, when the connection returns and when training answers
    /// were counted.
    public func follows<Value>(_ load: ScreenLoad<Value>) -> some View { modifier(FollowsLoad(load: load)) }
}

private struct FollowsLoad<Value: Codable & Sendable>: ViewModifier {
    let load: ScreenLoad<Value>
    @Environment(\.services) private var services
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        let isShown = isActive && phase != .background
        content
            .task(id: isShown) {
                if isShown { await load.appeared() } else { load.disappeared() }
            }
            .onDisappear { load.disappeared() }
            // The server counted graded answers: the plan, the bank and Home have new numbers.
            .task { for await _ in services.outbox.receipts() { load.changed() } }
            .onChange(of: services.realtime.status) { old, new in
                if new == .live, old != .live, load.error != nil { Task { await load.load(fresh: true) } }
            }
    }
}

// MARK: - Words

/// What a screen says when its first load failed (07 §1.5).
public struct LoadFailure: Hashable, Sendable {
    public var title: String
    public var message: String
    public var isOffline: Bool
    /// The server asked to wait this long.
    public var wait: Duration?

    /// - Parameters:
    ///   - object: "your home page", for "Couldn’t load your home page".
    ///   - failures: how often it failed in a row.
    public init(_ error: APIError, object: String, failures: Int = 1) {
        isOffline = [.offline, .network].contains(error.code)
        guard !isOffline else {
            (title, message) = ("Needs a connection", "This loads when you’re back online.")
            return
        }
        title = "Couldn’t load \(object)"
        if error.code == .rateLimited, let retryAfter = error.retryAfter {
            wait = retryAfter
            message = "That was a lot at once. Take a short break."
            return
        }
        let isAgain = failures > 1
        let isServer = (error.status ?? 0) >= 500 || error.code == .contractMismatch
        message =
            switch (error.code == .timeout, isAgain) {
            case (true, false): "It took too long to answer. Trying again usually fixes it."
            case (true, true): "Still too slow. Try again in a minute."
            case (false, false): "Trying again usually fixes it."
            case (false, true) where isServer: "Still not working. We’ve been notified and are looking at it."
            case (false, true): "Still not working. Try again in a minute."
            }
        if isAgain, let id = error.requestID { message += "\nEvent ID \(id.prefix(8))" }
    }

    /// Nil while there is something to show, or while the first load runs.
    @MainActor
    public init?<Value>(_ load: ScreenLoad<Value>, _ object: String) {
        guard load.value == nil, let error = load.error else { return nil }
        self.init(error, object: object, failures: load.failures)
    }
}

/// The card in place of a member's screen (ARCHITECTURE R12). No price and no word about the website.
public struct MemberGate: Hashable, Sendable {
    public var title: String
    public var message: String
    public var button: String

    /// `offer`: what the screen gives a member, one sentence. `keep`: "training", for "Renew to keep training."
    public init(_ reason: PaywallReason, offer: String, keep: String) {
        let saved = "Your games, reviews and Mistake Bank are saved."
        switch reason {
        case .trialAvailable:
            (title, message, button) = ("Coaching Needs a Membership", offer, "See Membership")
        case .trialUsed, .expired:
            (title, message, button) = ("Your Membership Has Ended", "Renew to keep \(keep). \(saved)", "Renew Membership")
        case .paymentFailed:
            (title, message, button) = (
                "Your Last Payment Didn’t Go Through", "Update your payment method to keep \(keep). \(saved)", "Update Payment Method"
            )
        case .paused:
            (title, message, button) = ("Your Membership Is Paused", "Resume it to keep \(keep). \(saved)", "Resume Membership")
        }
    }
}
