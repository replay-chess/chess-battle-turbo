import Foundation

/// Where the app keeps what must survive a restart and belongs to one person: unsent answers, settings. A folder per
/// `user.ref` in Application Support, not part of a device backup. At sign-out the whole folder goes, and nothing makes it
/// again before the person is back: a feature that is a moment late writes nothing.
public struct UserFiles: Sendable {
    let root: URL
    private let gone = Gone()

    public init(root: URL) { self.root = root }

    public static let standard = UserFiles(root: URL.applicationSupportDirectory.appending(path: "people", directoryHint: .isDirectory))

    public func read<Value: Decodable>(_ type: Value.Type, _ name: String, of ref: String) -> Value? {
        guard let data = try? Data(contentsOf: file(name, ref)) else { return nil }
        return try? JSONDecoder.rc().decode(type, from: data)
    }

    /// Returns after the file is on the disk; the old one stays when writing fails. It fails for somebody who signed out.
    public func write(_ value: some Encodable, _ name: String, of ref: String) throws {
        let data = try JSONEncoder.rc().encode(value)
        try gone.unless(ref) {
            try make(folder(ref))
            try data.write(to: file(name, ref), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    public func remove(_ name: String, of ref: String) { try? FileManager.default.removeItem(at: file(name, ref)) }

    /// A folder of a feature's own inside the person's, for example `BotGameFiles(folder: files.folder("bot-games", of: ref))`.
    /// The person's folder is there until they sign out; make only your own in it, so that you never make theirs again.
    public func folder(_ name: String, of ref: String) -> URL {
        try? gone.unless(ref) { try make(folder(ref)) }
        return folder(ref).appending(path: name, directoryHint: .isDirectory)
    }

    /// Everything of one person. Nothing is written for them until `welcome`.
    public func removeAll(of ref: String) { gone.add(ref) { try? FileManager.default.removeItem(at: folder(ref)) } }

    /// The person is here (again).
    func welcome(_ ref: String) {
        gone.remove(ref)
        try? make(folder(ref))
    }

    private func make(_ folder: URL) throws {
        guard !FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) else { return }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var folder = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
    }

    private func folder(_ ref: String) -> URL { root.appending(path: ref.pathSegment, directoryHint: .isDirectory) }
    private func file(_ name: String, _ ref: String) -> URL { folder(ref).appending(path: name + ".json", directoryHint: .notDirectory) }
}

/// Who signed out since the app started. It holds its lock while a file is written, so that a folder cannot be removed in
/// between and come back.
private final class Gone: @unchecked Sendable {
    private let lock = NSLock()
    private var refs: Set<String> = []

    func unless(_ ref: String, _ write: () throws -> Void) throws {
        try lock.withLock {
            guard !refs.contains(ref) else { throw CocoaError(.fileWriteNoPermission) }
            try write()
        }
    }
    func add(_ ref: String, _ remove: () -> Void) {
        lock.withLock {
            refs.insert(ref)
            remove()
        }
    }
    func remove(_ ref: String) { _ = lock.withLock { refs.remove(ref) } }
}

/// Makes the person's folder at sign-in and removes it at sign-out: also what features keep there, and the folder itself,
/// whose name says who used the app. The first of the parts: the others may write from the start, and not after the end.
@MainActor
final class PersonFolder: PersonBound {
    private let files: UserFiles
    init(_ files: UserFiles) { self.files = files }

    func personChanged(_ ref: String?) async { if let ref { files.welcome(ref) } }
    func forget(_ ref: String) async { files.removeAll(of: ref) }
}
