import Foundation
import Observation

/// The real preferences: shown at once, kept on the disk, sent half a second later as a patch of what changed.
@MainActor @Observable
public final class PreferencesStore: PreferencesStoreProtocol, PersonBound {
    public private(set) var value = Preferences()
    public private(set) var device: DevicePreferences
    public private(set) var sync = PreferencesSync.idle
    public private(set) var knowsConsent = true

    static let sendsAfter = Duration.milliseconds(500)
    static let retries: [Duration] = [.seconds(1), .seconds(3), .seconds(9)]
    static let showsSavedFor = Duration.milliseconds(2600)

    /// What is on the disk for one person.
    private struct Stored: Codable {
        var document: PreferencesDocument
        /// Changes that the server does not have yet.
        var unsent: JSONValue?
    }

    private enum Key { static let device = "rc.device" }
    private static let file = "preferences"

    @ObservationIgnored private let api: any APIClientProtocol
    @ObservationIgnored private let files: UserFiles
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private let consent: ConsentSync
    @ObservationIgnored private var ref: String?
    @ObservationIgnored private var stored = PreferencesStore.nothing
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var savedNote: Task<Void, Never>?

    private static var nothing: Stored { Stored(document: PreferencesDocument(prefs: .object([:]), version: 0)) }

    public init(
        api: any APIClientProtocol, files: UserFiles = .standard, defaults: UserDefaults = .standard,
        clock: any Clock<Duration> = ContinuousClock()
    ) {
        self.api = api
        self.files = files
        self.defaults = defaults
        self.clock = clock
        consent = ConsentSync(api: api, defaults: defaults)
        device = defaults.data(forKey: Key.device).flatMap { try? JSONDecoder.rc().decode(DevicePreferences.self, from: $0) } ?? DevicePreferences()
    }

    // MARK: Changes

    public func update(_ change: (inout Preferences) -> Void) {
        let before = value
        change(&value)
        guard value != before, let old = try? JSONValue(encoding: before), let new = try? JSONValue(encoding: value),
            let patch = Self.sendable(old.changes(to: new), value)
        else { return }
        guard let ref else { return }
        stored.unsent = (stored.unsent ?? .object([:])).merging(patch)
        save(ref)
        schedule(after: Self.sendsAfter)
    }

    /// The answer to the AI question goes up whole, and without its time, which the server sets.
    private static func sendable(_ patch: JSONValue?, _ value: Preferences) -> JSONValue? {
        guard case .object(var sections)? = patch else { return nil }
        if sections.removeValue(forKey: "ai") != nil, value.ai.permission != .unset {
            sections["ai"] = ["permission": .string(value.ai.permission.rawValue), "version": .int(Int64(value.ai.version))]
        }
        if sections.isEmpty { return nil }
        return .object(sections)
    }

    public func updateDevice(_ change: (inout DevicePreferences) -> Void) {
        let before = device
        change(&device)
        device.consent?.replay = false
        guard device != before else { return }
        saveDevice()
        if let choice = device.consent, choice != before.consent { consent.made(choice, by: ref) }
    }

    public func retrySync() { schedule(after: .zero) }

    /// Sends now and returns when it was answered or given up: the app goes to the background, or the person signs out.
    public func flush() async {
        guard stored.unsent != nil else { return }
        schedule(after: .zero)
        await sending?.value
    }

    // MARK: Reading

    /// Asks the server. `version`: only when that is newer than what is here (`prefs:updated` of the socket).
    public func refresh(ifOlderThan version: Int? = nil) async {
        guard let ref else { return }
        if let version, version <= stored.document.version { return }
        guard let document = try? await api.value(.preferences()), ref == self.ref else { return }
        take(document, ref)
    }

    private func take(_ document: PreferencesDocument, _ ref: String) {
        guard document.version >= stored.document.version else { return }
        stored.document = document
        save(ref)
        show()
    }

    private func show() {
        let all = stored.unsent.map(stored.document.prefs.merging) ?? stored.document.prefs
        if let next = try? all.decode(Preferences.self), next != value { value = next }
    }

    // MARK: Sending

    private func schedule(after delay: Duration) {
        timer?.cancel()
        guard ref != nil, stored.unsent != nil else { return }
        if sync != .saving { sync = .saving }
        guard delay > .zero else {
            startSending()
            return
        }
        timer = Task { [clock] in
            guard (try? await clock.sleep(for: delay)) != nil else { return }
            startSending()
        }
    }

    private func startSending() {
        guard sending == nil, let ref else { return }
        sending = Task {
            await send(ref)
            guard !Task.isCancelled else { return }
            sending = nil
            if ref == self.ref, stored.unsent != nil, sync == .saving { startSending() }
        }
    }

    private func send(_ ref: String) async {
        var attempt = 0
        while let patch = stored.unsent, ref == self.ref {
            do throws(APIError) {
                let document = try await api.value(.patchPreferences(patch, baseVersion: stored.document.version))
                guard ref == self.ref, !Task.isCancelled else { return }
                // What changed while this was on its way stays for the next round.
                stored.unsent = Self.rest(of: stored.unsent, after: patch)
                stored.document = document
                save(ref)
                show()
                if stored.unsent == nil { showSaved() }
                attempt = 0
            } catch {
                guard ref == self.ref, !Task.isCancelled else { return }
                if [400, 413, 422].contains(error.status) {
                    // The server will never take this change: go back to what it has.
                    stored.unsent = Self.rest(of: stored.unsent, after: patch)
                    save(ref)
                    show()
                    sync = .failed
                    return
                }
                let repeats = error.isTransient || error.code == .rateLimited
                guard repeats, attempt < Self.retries.count else {
                    sync = .failed
                    return
                }
                guard (try? await clock.sleep(for: error.retryAfter ?? Self.retries[attempt])) != nil else { return }
                attempt += 1
            }
        }
    }

    /// `now` without the leaves that were sent and did not change again.
    private static func rest(of now: JSONValue?, after sent: JSONValue) -> JSONValue? {
        guard case .object(let all)? = now, case .object(let done) = sent else {
            if now == sent { return nil }
            return now
        }
        var left: [String: JSONValue] = [:]
        for (key, value) in all {
            if let before = done[key] {
                if let more = rest(of: value, after: before) { left[key] = more }
            } else {
                left[key] = value
            }
        }
        if left.isEmpty { return nil }
        return .object(left)
    }

    private func showSaved() {
        sync = .saved
        savedNote?.cancel()
        savedNote = Task { [clock] in
            guard (try? await clock.sleep(for: Self.showsSavedFor)) != nil else { return }
            if sync == .saved { sync = .idle }
        }
    }

    // MARK: The person

    public func personChanged(_ ref: String?) async {
        timer?.cancel()
        sending?.cancel()
        sending = nil
        self.ref = ref
        stored = ref.flatMap { files.read(Stored.self, Self.file, of: $0) } ?? Self.nothing
        sync = .idle
        value = Preferences()
        show()
        knowsConsent = ref == nil || device.consent != nil
        guard ref != nil else { return }
        Task {
            await refresh()
            defer { if ref == self.ref { knowsConsent = true } }
            guard let ref, ref == self.ref else { return }
            schedule(after: .zero)
            if let account = await consent.signedIn(ref, device: device.consent), ref == self.ref {
                device.consent = account
                saveDevice()
            }
        }
    }

    public func finish() async {
        await flush()
        if let ref { await consent.sendWaiting(device.consent, of: ref) }
    }

    public func forget(_ ref: String) async {
        files.remove(Self.file, of: ref)
        consent.forget(ref)
    }

    // MARK: Disk

    private func save(_ ref: String) { try? files.write(stored, Self.file, of: ref) }

    private func saveDevice() {
        if let data = try? JSONEncoder.rc().encode(device) { defaults.set(data, forKey: Key.device) }
    }
}
