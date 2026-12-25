import Foundation
import Observation
import RCData

/// Settings, Account: the profile's name and visibility, the export, and the way to sign in.
@MainActor @Observable
final class AccountModel {
    private(set) var profile: MyProfile?
    private(set) var export: DataExport?
    private(set) var failed = false
    private(set) var methods: SignInMethods
    private(set) var isChangingVisibility = false
    private(set) var isRequesting = false
    private(set) var isDownloading = false
    private(set) var exportProblem: String?
    /// The ZIP on this device, ready for the share sheet.
    var file: ExportFile?

    let stepUp: StepUp
    let security: any AccountSecurity
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored var say: @MainActor (String, Bool) -> Void = { _, _ in }

    struct ExportFile: Identifiable, Equatable {
        var url: URL
        var id: URL { url }
    }

    init(services: AppServices, security: (any AccountSecurity)? = nil) {
        self.services = services
        let security = security ?? Self.security(email: services.session.me?.user.email)
        self.security = security
        stepUp = StepUp(security: security)
        methods = security.methods
    }

    private static func security(email: String?) -> any AccountSecurity {
        #if DEBUG
        // Clerk is not configured with recorded answers.
        if LaunchOptions(arguments: ProcessInfo.processInfo.arguments).usesFixtures { return FixtureAccountSecurity(email: email) }
        #endif
        return ClerkAccountSecurity()
    }

    var email: String? { methods.email ?? services.session.me?.user.email }

    func load() async {
        methods = security.methods
        let api = services.api
        if profile == nil { profile = await api.cached(.myProfile())?.value }
        async let export = try? api.value(.dataExport().reloading())
        do {
            profile = try await api.value(.myProfile().reloading())
            failed = false
        } catch {
            if error.code != .cancelled { failed = profile == nil }
        }
        self.export = await export ?? self.export
    }

    // MARK: - Who can see

    func setVisibility(_ visibility: ProfileVisibility) async {
        // One at a time: the last answer must be about the last choice.
        guard let before = profile, before.visibility != visibility, !isChangingVisibility else { return }
        isChangingVisibility = true
        defer { isChangingVisibility = false }
        profile?.visibility = visibility
        do {
            profile = try await services.api.value(.updateProfile(ProfilePatch(visibility: visibility)))
        } catch {
            profile?.visibility = before.visibility
            say("Couldn't change who can see your games. Try again.", false)
        }
    }

    // MARK: - Username

    /// Nil when it worked, else what to say.
    func changeUsername(to name: String) async -> UsernameProblem? {
        do {
            let answer = try await services.api.value(.changeUsername(name))
            profile?.username = answer.username
            profile?.usernameChangeableAt = answer.nextChangeAt
            say("Username changed to @\(answer.username)", true)
            try? await services.session.refresh()
            return nil
        } catch {
            return switch error.code {
            case .conflict: .race
            case .forbidden where error.reason == "cooldown":
                .cooldown(error.details?["until"]?.stringValue.flatMap { try? Date($0, strategy: .iso8601) })
            case .offline: .offline
            default: .other
            }
        }
    }

    enum UsernameProblem: Equatable {
        case race, offline, other
        case cooldown(Date?)

        var words: String {
            switch self {
            case .race: "Couldn't update your username. That name was taken a moment ago."
            case .cooldown(let until): "You can change it again on \(AccountText.day(until))"
            case .offline: "You are offline. Try again when you have a connection."
            case .other: "Couldn't update your username. Try again."
            }
        }
    }

    func checkUsername(_ name: String) async throws(APIError) -> UsernameCheck {
        try await services.api.value(.usernameAvailability(name))
    }

    // MARK: - Email and password

    func emailChanged() async {
        methods = security.methods
        say("Email changed to \(SettingsSummary.masked(email: email ?? ""))", true)
        // The server hears of it from Clerk a moment later.
        try? await Task.sleep(for: .seconds(3))
        try? await services.session.refresh()
    }

    func passwordSaved() {
        methods = security.methods
        say("Password saved", true)
    }

    // MARK: - Export

    func requestExport() async {
        guard !isRequesting else { return }
        isRequesting = true
        exportProblem = nil
        defer { isRequesting = false }
        do {
            export = try await stepUp.run("download your data") { try await services.api.value(.requestDataExport()) }
        } catch SecurityFailure.cancelled {
            exportProblem = StepUp.notDone
        } catch let error as APIError where error.code == .conflict || error.code == .rateLimited {
            // One is running, or the last one was made today.
            export = (try? await services.api.value(.dataExport().reloading())) ?? export
        } catch {
            exportProblem = "Couldn't request the export. Try again."
        }
    }

    var isPreparing: Bool { export?.status == .queued || export?.status == .running }

    /// Asks every ten seconds, later every thirty, for half an hour.
    func followExport() async {
        var count = 0
        while isPreparing, count < 65 {
            try? await Task.sleep(for: .seconds(count < 6 ? 10 : 30))
            if Task.isCancelled { return }
            count += 1
            export = (try? await services.api.value(.dataExport().reloading())) ?? export
        }
    }

    func download() async {
        guard !isDownloading, let ref = services.session.me?.user.ref else { return }
        isDownloading = true
        exportProblem = nil
        defer { isDownloading = false }
        do {
            let data = try await services.api.data(.downloadDataExport()).value
            let folder = services.files.folder("export", of: ref)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let url = folder.appending(path: "ReplayChess-data.zip")
            try data.write(to: url, options: .atomic)
            file = ExportFile(url: url)
        } catch {
            exportProblem = "Couldn't download the file. Try again."
        }
    }

    /// The copy for the share sheet is not kept.
    func removeFile() {
        if let ref = services.session.me?.user.ref { try? FileManager.default.removeItem(at: services.files.folder("export", of: ref)) }
    }

    var exportNote: String {
        guard let export else { return "Games as PGN, reviews and settings as JSON" }
        let next = export.nextAllowedAt.flatMap { $0 > services.clock.now ? "You can request another export on \(AccountText.day($0))." : nil }
        return switch export.status {
        case .queued, .running: "Preparing a ZIP of your games (PGN) and settings. We will email a link within an hour."
        case .ready: "Your export is ready. The file stays until \(AccountText.day(export.expiresAt))."
        case .failed: "Your last export didn't finish. " + (next ?? "Games as PGN, reviews and settings as JSON.")
        case .expired: "Your last export expired. " + (next ?? "Games as PGN, reviews and settings as JSON.")
        case .none, .unknown: next ?? "Games as PGN, reviews and settings as JSON"
        }
    }

    var canRequestExport: Bool {
        guard let export else { return true }
        return !isPreparing && export.status != .ready && (export.nextAllowedAt ?? .distantPast) <= services.clock.now
    }
}
