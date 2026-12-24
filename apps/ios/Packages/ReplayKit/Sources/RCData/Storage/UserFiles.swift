import Foundation

/// Where the app keeps what must survive a restart and belongs to one person: unsent answers, settings. A folder per
/// `user.ref` in Application Support, not part of a device backup. At sign-out the whole folder goes.
public struct UserFiles: Sendable {
    let root: URL

    public init(root: URL) { self.root = root }

    public static var standard: UserFiles {
        UserFiles(root: URL.applicationSupportDirectory.appending(path: "people", directoryHint: .isDirectory))
    }

    public func read<Value: Decodable>(_ type: Value.Type, _ name: String, of ref: String) -> Value? {
        guard let data = try? Data(contentsOf: file(name, ref)) else { return nil }
        return try? JSONDecoder.rc().decode(type, from: data)
    }

    /// Returns after the file is on the disk; the old one stays when writing fails.
    public func write(_ value: some Encodable, _ name: String, of ref: String) throws {
        try make(folder(ref))
        try JSONEncoder.rc().encode(value).write(
            to: file(name, ref), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    public func remove(_ name: String, of ref: String) { try? FileManager.default.removeItem(at: file(name, ref)) }

    /// A folder of a feature's own inside the person's, for example `BotGameFiles(folder: files.folder("bot-games", of: ref))`.
    public func folder(_ name: String, of ref: String) -> URL {
        try? make(folder(ref))
        return folder(ref).appending(path: name, directoryHint: .isDirectory)
    }

    /// Everything of one person.
    public func removeAll(of ref: String) { try? FileManager.default.removeItem(at: folder(ref)) }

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

/// Removes the person's folder at sign-out, after everybody who writes to it: also what features keep there, and the folder
/// itself, whose name says who used the app.
@MainActor
final class PersonFolder: PersonBound {
    private let files: UserFiles
    init(_ files: UserFiles) { self.files = files }

    func personChanged(_ ref: String?) async {}
    func forget(_ ref: String) async { files.removeAll(of: ref) }
}
