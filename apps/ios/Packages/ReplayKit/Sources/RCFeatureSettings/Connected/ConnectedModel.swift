import Foundation
import Observation
import RCData

/// Linked accounts, their imports, and linking and unlinking them.
@MainActor @Observable
final class ConnectedModel {
    enum State: Equatable { case loading, loaded, failed }

    private(set) var state = State.loading
    private(set) var accounts: [LinkedAccount] = []
    /// A sync was asked for and its run is not in an answer yet.
    private(set) var starting: Set<ChessProvider> = []
    private(set) var linkedNow: Set<ChessProvider> = []

    // Chess.com
    var typed = "" { didSet { if typed != oldValue { found = nil; formError = nil } } }
    private(set) var found: AccountLookup?
    private(set) var isLookingUp = false
    private(set) var isLinking = false
    private(set) var formError: String?
    /// When Chess.com may be asked again.
    private(set) var formRetryAt: Date?

    // Lichess
    private(set) var isConnecting = false
    private(set) var lichessError: String?

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let lichess = LichessSignIn()
    /// Shows a short message.
    @ObservationIgnored var say: @MainActor (String, Bool) -> Void = { _, _ in }

    init(services: AppServices) {
        self.services = services
    }

    var now: Date { services.clock.now }
    var isImporting: Bool { !starting.isEmpty || accounts.contains { $0.run?.status.isActive == true || [.queued, .syncing].contains($0.status) } }

    func account(_ provider: ChessProvider) -> LinkedAccount? { accounts.first { $0.provider == provider } }

    // MARK: - Reading

    func load() async {
        if state != .loaded, let copy = await services.api.cached(.accounts())?.value { show(copy) }
        do {
            show(try await services.api.value(.accounts().reloading()))
        } catch {
            if error.code != .cancelled, state != .loaded { state = .failed }
        }
    }

    /// While games come in: fast at first, then every ten seconds, for ten minutes at most.
    func follow() async {
        let start = now
        var wait = [3, 3, 5].makeIterator()
        while isImporting, now.timeIntervalSince(start) < 600 {
            try? await Task.sleep(for: .seconds(wait.next() ?? 10))
            if Task.isCancelled { return }
            await poll()
        }
    }

    func poll() async {
        // This request also makes the server go on with an import that waits.
        let status = try? await services.api.value(.importStatus().reloading())
        let before = accounts
        guard let fresh = try? await services.api.value(.accounts().reloading()) else { return }
        for provider in starting {
            let run = status?.runs.first { $0.provider == provider }
            if run?.status.isActive != true { starting.remove(provider) }
        }
        show(fresh)
        for old in before where old.run?.status.isActive == true {
            guard let new = account(old.provider), new.run?.status.isActive != true, new.run?.status == .done else { continue }
            let count = max(0, new.importedCount - old.importedCount + (old.run?.imported ?? 0))
            say(count == 1 ? "Sync finished · 1 new game" : "Sync finished · \(ConnectedCard.number(count)) new games", true)
            try? await services.session.refresh()
        }
    }

    private func show(_ answer: LinkedAccounts) {
        accounts = answer.items
        state = .loaded
    }

    // MARK: - Chess.com

    static func isUsername(_ text: String) -> Bool { text.wholeMatch(of: /[A-Za-z0-9_-]{3,25}/) != nil }

    /// The name inside a pasted profile link, or the text itself.
    static func username(in text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let last = trimmed.contains("chess.com/") ? trimmed.split(separator: "/").last.map(String.init) ?? trimmed : trimmed
        return last.hasPrefix("@") ? String(last.dropFirst()) : last
    }

    func lookUp() async {
        let name = Self.username(in: typed)
        guard !isLookingUp, !isLinking else { return }
        guard Self.isUsername(name) else {
            formError = "Chess.com usernames are 3–25 letters, digits, - or _."
            return
        }
        formError = nil
        isLookingUp = true
        defer { isLookingUp = false }
        do {
            let answer = try await services.api.value(.lookUpChessCom(name))
            guard Self.username(in: typed) == name else { return }
            found = answer
        } catch {
            fail(error, name: name)
        }
    }

    func forgetFound() { found = nil }

    func link() async {
        guard let found, !isLinking else { return }
        isLinking = true
        defer { isLinking = false }
        do {
            let answer = try await services.api.value(.linkChessCom(found.profile.username, context: .settings))
            typed = ""
            await take(answer)
        } catch {
            self.found = nil
            fail(error, name: found.profile.displayUsername)
        }
    }

    private func fail(_ error: APIError, name: String) {
        formRetryAt = nil
        switch error.code {
        case .cancelled: return
        case .notFound: formError = "No Chess.com player called “\(name)”. Check the spelling; it is the name in your Chess.com profile link."
        case .validationFailed: formError = "Chess.com usernames are 3–25 letters, digits, - or _."
        case .rateLimited:
            formRetryAt = now.addingTimeInterval(TimeInterval((error.retryAfter ?? .seconds(60)).components.seconds))
        case .conflict where error.reason == "profile_closed": formError = "This Chess.com account is closed, so its games can't be imported."
        case .conflict where error.reason == "linked_elsewhere": formError = "This Chess.com account is linked to another ReplayChess account."
        case .conflict where error.reason == "already_linked":
            formError = "You already linked a different Chess.com account. Disconnect it first."
        case .offline: formError = "You are offline. Try again when you have a connection."
        default: formError = "Chess.com didn't respond. Try again."
        }
    }

    // MARK: - Lichess

    func connectLichess() async {
        guard !isConnecting else { return }
        lichessError = nil
        isConnecting = true
        defer { isConnecting = false }
        do {
            let exchange = try await lichess.exchange(for: services.config, context: .settings)
            await take(try await services.api.value(.linkLichess(exchange)))
        } catch let failure as LichessSignIn.Failure {
            lichessError = switch failure {
            case .cancelled, .denied: "Lichess sign-in was cancelled, so nothing was linked. You can try again."
            case .stale: "The Lichess sign-in expired, so nothing was linked. Try again."
            case .unreachable: "Lichess didn't respond, so nothing was linked. Try again."
            }
        } catch let error as APIError {
            lichessError = switch (error.code, error.reason) {
            case (.conflict, "linked_elsewhere"): "This Lichess account is linked to another ReplayChess account."
            case (.conflict, "already_linked"): "You already linked a different Lichess account. Disconnect it first."
            case (.rateLimited, _): "Too many attempts. Wait a minute, then try again."
            case (.offline, _): "You are offline, so nothing was linked. Try again when you have a connection."
            default: "Lichess didn't respond, so nothing was linked. Try again."
            }
        } catch {
            lichessError = "Lichess didn't respond, so nothing was linked. Try again."
        }
    }

    private func take(_ answer: AccountLinked) async {
        found = nil
        accounts.removeAll { $0.provider == answer.account.provider }
        var account = answer.account
        account.run = answer.run ?? account.run
        accounts.append(account)
        linkedNow.insert(account.provider)
        let name = account.provider.title
        say(account.totalRatedGames.map { "\(name) linked · importing \(ConnectedCard.number($0)) games" } ?? "\(name) linked", true)
        try? await services.session.refresh()
    }

    // MARK: - A linked account

    func sync(_ provider: ChessProvider) async {
        guard !starting.contains(provider) else { return }
        starting.insert(provider)
        do {
            // After a failure the same run goes on where it stopped.
            let failed = account(provider)?.run.flatMap { $0.status == .failed ? $0.ref : nil }
            let answer = try await services.api.value(failed.map(APIRequest.retryImport) ?? .syncAccount(provider))
            if let index = accounts.firstIndex(where: { $0.provider == provider }) {
                accounts[index].run = answer.run
                accounts[index].status = .syncing
                accounts[index].lastError = nil
            }
            starting.remove(provider)
        } catch {
            starting.remove(provider)
            switch error.code {
            case .cancelled: break
            case .conflict, .rateLimited: await load()
            case .subscriptionRequired: say("Importing starts when your trial begins.", false)
            default: say("Couldn't start the sync. Try again.", false)
            }
        }
    }

    func setAutoImport(_ provider: ChessProvider, _ isOn: Bool) async {
        guard let index = accounts.firstIndex(where: { $0.provider == provider }), accounts[index].autoImport != isOn else { return }
        accounts[index].autoImport = isOn
        do {
            _ = try await services.api.value(.setAutoImport(provider, isOn, timeZone: TimeZone.current.identifier))
        } catch {
            guard let index = accounts.firstIndex(where: { $0.provider == provider }) else { return }
            accounts[index].autoImport = !isOn
            say("Couldn't save the setting", false)
        }
    }

    func unlink(_ provider: ChessProvider, deleteGames: Bool) async -> Bool {
        do {
            _ = try await services.api.value(.unlinkAccount(provider, deleteGames: deleteGames))
            accounts.removeAll { $0.provider == provider }
            linkedNow.remove(provider)
            say("\(provider.title) disconnected. \(deleteGames ? "Imported games are being removed." : "Imported games kept.")", true)
            try? await services.session.refresh()
            return true
        } catch {
            say("Couldn't disconnect. Try again.", false)
            return false
        }
    }
}
