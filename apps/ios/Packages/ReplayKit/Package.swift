// swift-tools-version: 6.2
import PackageDescription

// Every module of the iOS app (docs/native/ARCHITECTURE.md §2.1). The app target only holds the shell.
//
// Sentry and PostHog are not here on purpose: they are linked by the app target alone, behind `AnalyticsProtocol`.
// macOS is a platform only so that logic can be built and tested fast with `swift test`.

let nuke: Target.Dependency = .product(name: "Nuke", package: "Nuke")
let nukeUI: Target.Dependency = .product(name: "NukeUI", package: "Nuke")
let clerk: Target.Dependency = .product(name: "ClerkKit", package: "clerk-ios")
let snapshots: Target.Dependency = .product(
    name: "SnapshotTesting", package: "swift-snapshot-testing", condition: .when(platforms: [.iOS]))

/// What every feature may use. A feature never depends on another feature.
let core: [Target.Dependency] = ["RCChess", "RCEngine", "RCDesign", "RCBoard", "RCData", "RCRealtime"]

struct Feature {
    let name: String
    var extra: [Target.Dependency] = []
}

let features: [Feature] = [
    Feature(name: "RCFeatureAuth", extra: [clerk]),
    Feature(name: "RCFeatureHome"),
    Feature(name: "RCFeaturePlay"),
    Feature(name: "RCFeatureGame"),
    Feature(name: "RCFeatureTrain"),
    Feature(name: "RCFeatureReview"),
    Feature(name: "RCFeatureCoach"),
    Feature(name: "RCFeatureLearn"),
    Feature(name: "RCFeatureProfile"),
    Feature(name: "RCFeatureSettings", extra: [clerk]),
    Feature(name: "RCFeatureTournaments"),
    Feature(name: "RCFeatureMembership"),
]

let coreTargets: [Target] = [
    .target(name: "RCChess"),
    // The C engine of packages/native-engine, reached through the symlink Sources/CRCEngine/engine.
    .target(
        name: "CRCEngine",
        sources: ["engine/rc_engine.c"],
        publicHeadersPath: "engine/include",
        cSettings: [.unsafeFlags(["-O3"], .when(configuration: .debug))]),
    .target(name: "RCEngine", dependencies: ["CRCEngine", "RCChess"]),
    .target(name: "RCDesign", dependencies: [nuke, nukeUI], resources: [.process("Resources")]),
    .target(name: "RCBoard", dependencies: ["RCChess", "RCDesign"]),
    .target(name: "RCData", dependencies: ["RCChess"]),
    .target(name: "RCRealtime", dependencies: ["RCChess", "RCData"]),
]

let coreTests: [Target] = [
    .target(name: "RCTestSupport", path: "Tests/RCTestSupport"),
    .testTarget(name: "RCChessTests", dependencies: ["RCChess", "RCTestSupport"]),
    .testTarget(name: "RCEngineTests", dependencies: ["RCEngine", "RCChess", "RCTestSupport"]),
    .testTarget(name: "RCDesignTests", dependencies: ["RCDesign", "RCTestSupport", snapshots]),
    .testTarget(name: "RCBoardTests", dependencies: ["RCBoard", "RCChess", "RCDesign", "RCTestSupport", snapshots]),
    .testTarget(name: "RCDataTests", dependencies: ["RCData", "RCChess", "RCTestSupport"]),
    .testTarget(name: "RCRealtimeTests", dependencies: ["RCRealtime", "RCData", "RCChess", "RCTestSupport"]),
]

let featureTargets: [Target] = features.map { .target(name: $0.name, dependencies: core + $0.extra) }
let featureTests: [Target] = features.map {
    .testTarget(
        name: "\($0.name)Tests",
        dependencies: [.target(name: $0.name), "RCTestSupport", snapshots] + core)
}

let package = Package(
    name: "ReplayKit",
    defaultLocalization: "en",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(
            name: "ReplayKit",
            targets: ["RCChess", "RCEngine", "RCDesign", "RCBoard", "RCData", "RCRealtime"] + features.map(\.name)),
    ],
    dependencies: [
        .package(url: "https://github.com/clerk/clerk-ios", exact: "1.8.2"),
        .package(url: "https://github.com/kean/Nuke", exact: "14.0.2"),
        .package(url: "https://github.com/pointfreeco/swift-snapshot-testing", exact: "1.19.7"),
    ],
    targets: coreTargets + coreTests + featureTargets + featureTests,
    swiftLanguageModes: [.v6])
