import Foundation

/// Files of the repository, read from disk by tests: golden vectors, web sources to compare with, fixtures.
///
/// Works on the Mac and in the simulator (which sees the Mac's disk), not on a device.
public enum RepoFiles {
    /// The repository's root folder.
    public static let root: URL = {
        var url = URL(filePath: #filePath)  // apps/ios/Packages/ReplayKit/Tests/RCTestSupport/RepoFiles.swift
        for _ in 0..<7 { url.deleteLastPathComponent() }
        return url
    }()

    public struct Missing: Error, CustomStringConvertible {
        public let path: String
        public var description: String { "No file at \(path) in the repository" }
    }

    /// "docs/native/analysis/04-chess-vectors.json"
    public static func data(_ path: String) throws -> Data {
        let url = root.appending(path: path)
        guard FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) else { throw Missing(path: path) }
        return try Data(contentsOf: url)
    }

    public static func text(_ path: String) throws -> String { String(decoding: try data(path), as: UTF8.self) }

    public static func json<T: Decodable>(_ type: T.Type = T.self, _ path: String) throws -> T {
        try JSONDecoder().decode(type, from: data(path))
    }

    /// Where a test target keeps its reference pictures: `apps/ios/Snapshots/<target>`. Give it to
    /// `verifySnapshot(snapshotDirectory:)`; inside a test target the pictures would be warnings of the package build.
    public static func snapshots(_ target: String) -> String {
        root.appending(path: "apps/ios/Snapshots/\(target)").path(percentEncoded: false)
    }

    /// The strings of a TypeScript constant: `export const NAME = ["a", "b"] as const`. For tests that keep Swift enums
    /// equal to the web's lists.
    public static func strings(ofConstant name: String, in path: String) throws -> [String] {
        let source = try text(path)
        let pattern = "(?:const|type) \(name)\\b[^=]*=\\s*([^;]*);"
        guard let range = source.range(of: pattern, options: .regularExpression) else { throw Missing(path: "\(path)#\(name)") }
        return source[range].matches(of: #/"([^"]*)"/#).map { String($0.1) }
    }
}
