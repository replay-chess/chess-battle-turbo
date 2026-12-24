import CryptoKit
import Foundation

/// The answers that stay on this device, in one folder per person (docs/native/analysis/01 §5.4). A person's answers are
/// only ever read with that person's own token, and they are gone after sign-out.
///
/// A file's modification date says when the server last confirmed the answer.
actor ResponseCache {
    enum Scope: Hashable, Sendable {
        case everybody
        /// The user's id in Clerk.
        case person(String)

        var folder: String {
            switch self {
            case .everybody: "public"
            case .person(let id): "u-" + ResponseCache.hash(id)
            }
        }
    }

    struct Key: Hashable, Sendable {
        let name: String
        init(path: String, query: [(name: String, value: String)]) {
            let all = path + "?" + query.map { "\($0.name)=\($0.value)" }.joined(separator: "&")
            name = String(ResponseCache.readable(path).prefix(150)) + "~" + ResponseCache.hash(all)
        }
    }

    struct Entry: Codable, Sendable {
        var etag: String?
        var storedAt: Date
        var body: Data
    }

    struct Found: Sendable {
        var entry: Entry
        /// When the server last said that this is right; a very old date after a change.
        var confirmedAt: Date
    }

    static let maxFiles = 300

    private let root: URL
    private let now: @Sendable () -> Date
    /// Answers that the server does not want on a disk: they live as long as the process.
    private var memory: [Scope: [String: Found]] = [:]
    private var writes = 0

    init(root: URL, now: @escaping @Sendable () -> Date = { Date() }) {
        self.root = root
        self.now = now
    }

    func find(_ key: Key, in scope: Scope) -> Found? {
        if let found = memory[scope]?[key.name] { return found }
        let file = file(key, scope)
        guard let data = try? Data(contentsOf: file), let entry = try? PropertyListDecoder().decode(Entry.self, from: data),
            let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        else { return nil }
        return Found(entry: entry, confirmedAt: date)
    }

    /// `counts` is asked here and not by the caller: between a sign-out and `removePeople` nothing may slip through.
    func store(_ entry: Entry, for key: Key, in scope: Scope, onDisk: Bool, while counts: @Sendable () -> Bool = { true }) {
        guard counts() else { return }
        guard onDisk else {
            memory[scope, default: [:]][key.name] = Found(entry: entry, confirmedAt: now())
            return
        }
        memory[scope]?[key.name] = nil
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        guard let data = try? encoder.encode(entry) else { return }
        let folder = folder(scope)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = file(key, scope)
        do { try data.write(to: file, options: .atomic) } catch { return }
        setDate(now(), of: file)
        writes += 1
        if writes % 50 == 1 { prune(folder) }
    }

    /// The server answered 304.
    func confirm(_ key: Key, in scope: Scope) {
        if memory[scope]?[key.name] != nil {
            memory[scope]?[key.name]?.confirmedAt = now()
        } else {
            setDate(now(), of: file(key, scope))
        }
    }

    func remove(_ key: Key, in scope: Scope) {
        memory[scope]?[key.name] = nil
        try? FileManager.default.removeItem(at: file(key, scope))
    }

    func markStale(_ pathPrefixes: [String]) {
        let prefixes = pathPrefixes.map(Self.readable)
        func isMeant(_ name: String) -> Bool { prefixes.contains { name.hasPrefix($0) } }
        for (scope, entries) in memory {
            for name in entries.keys where isMeant(name) { memory[scope]?[name]?.confirmedAt = .distantPast }
        }
        for folder in contents(root) {
            for file in contents(folder) where isMeant(file.lastPathComponent) { setDate(Date(timeIntervalSince1970: 0), of: file) }
        }
    }

    /// Everything that belongs to a person, whoever it was.
    func removePeople() {
        memory = memory.filter { $0.key == .everybody }
        for folder in contents(root) where folder.lastPathComponent != Scope.everybody.folder {
            try? FileManager.default.removeItem(at: folder)
        }
    }

    // MARK: Files

    private func folder(_ scope: Scope) -> URL { root.appending(path: scope.folder, directoryHint: .isDirectory) }
    private func file(_ key: Key, _ scope: Scope) -> URL { folder(scope).appending(path: key.name, directoryHint: .notDirectory) }

    private func contents(_ folder: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
    }

    private func setDate(_ date: Date, of file: URL) {
        try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: file.path(percentEncoded: false))
    }

    private func prune(_ folder: URL) {
        let files = contents(folder)
        guard files.count > Self.maxFiles else { return }
        let dated = files.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
        for (file, _) in dated.sorted(by: { $0.1 < $1.1 }).prefix(files.count - Self.maxFiles) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    private static func readable(_ path: String) -> String { path.replacingOccurrences(of: "/", with: "_") }

    static func hash(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
    }
}
