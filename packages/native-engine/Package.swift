// swift-tools-version: 6.0
import PackageDescription

// The C engine as a Swift module. `CRCEngine` is the only product; its public headers are engine/include.
//
// ReplayKit can use it in two ways, and both compile the same files:
//   - .package(path: "../../../../packages/native-engine") and the product "CRCEngine";
//   - a C target of its own named CRCEngine whose folder links to engine/ (what ReplayKit does today).
// Never copy the sources into apps/ios.

let package = Package(
    name: "native-engine",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "CRCEngine", targets: ["CRCEngine"])],
    targets: [
        .target(name: "CRCEngine", path: "engine", exclude: [], sources: ["rc_engine.c"], publicHeadersPath: "include"),
        .testTarget(name: "CRCEngineTests", dependencies: ["CRCEngine"], path: "Tests/CRCEngineTests"),
    ],
    cLanguageStandard: .gnu11
)
