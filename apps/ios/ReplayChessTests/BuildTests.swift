import Foundation
import RCData
import RCDesign
import StoreKit
import StoreKitTest
import Testing
import UIKit

@testable import ReplayChessApp

/// The files of this folder that must agree with each other: Info.plist, xcconfig, StoreKit, entitlements, bundles.
@MainActor @Suite("Build")
struct BuildTests {
    private let info = Bundle.main.infoDictionary ?? [:]
    private static let ios = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

    @Test("Info.plist has a complete configuration")
    func config() throws {
        let config = try AppConfig(info: info)
        #expect(config.environment == .dev)
        #expect(config.bundleID == Bundle.main.bundleIdentifier)
        #expect(config.clerkPublishableKey.hasPrefix("pk_test_"))
        #expect(config.linkHosts.first == "www.playchess.tech")
        #expect(config.clientHeader.wholeMatch(of: /ios\/\d+\.\d+\.\d+ \(\d+\)/) != nil)
    }

    @Test("both schemes of R23 open the app")
    func schemes() throws {
        let types = try #require(info["CFBundleURLTypes"] as? [[String: Any]])
        let schemes = types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
        #expect(schemes == ["replaychess", Bundle.main.bundleIdentifier])
    }

    @Test("every configuration's values are complete and only production is production")
    func configurations() throws {
        func file(_ name: String) throws -> String { try String(contentsOf: Self.ios.appending(path: "Config/\(name).xcconfig"), encoding: .utf8) }
        let release = try file("Release")
        #expect(release.contains("RC_API_BASE_URL = https:/$()/www.playchess.tech\n"))
        #expect(!release.contains("pk_test_"))
        #expect(!release.contains("vercel.app"))
        let dev = try file("Dev")
        #expect(!dev.contains("pk_live_"))
        #expect(!dev.contains("ws-chess.playchess.tech"))
    }

    @Test("universal links: www and the dev host, never the bare domain")
    func associatedDomains() throws {
        for (name, extra) in [("ReplayChess", []), ("ReplayChess-Dev", ["replay-chess-dev-replaychess007-1069.vercel.app"])] {
            let data = try Data(contentsOf: Self.ios.appending(path: "ReplayChess/Resources/\(name).entitlements"))
            let plist = try #require(try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
            let domains = try #require(plist["com.apple.developer.associated-domains"] as? [String])
            let links = domains.filter { $0.hasPrefix("applinks:") }.map { $0.dropFirst(9).split(separator: "?")[0] }.map(String.init)
            #expect(links == ["www.playchess.tech"] + extra)
            // Nothing the app does not use (ARCHITECTURE R34).
            #expect(plist["com.apple.developer.usernotifications.time-sensitive"] == nil)
        }
    }

    @Test("no background mode, and no question of the system that the app never asks")
    func permissions() {
        #expect(info["UIBackgroundModes"] == nil)
        #expect(info.keys.filter { $0.hasSuffix("UsageDescription") }.isEmpty)
    }

    @Test("the three products belong to this bundle id")
    func products() throws {
        struct File: Decodable {
            struct Product: Decodable { var productID: String; var displayPrice: String }
            struct Group: Decodable { var subscriptions: [Product] }
            var products: [Product]
            var subscriptionGroups: [Group]
        }
        let file = try JSONDecoder().decode(File.self, from: Data(contentsOf: Self.ios.appending(path: "Config/ReplayChess.storekit")))
        let all = file.subscriptionGroups.flatMap(\.subscriptions) + file.products
        let id = try #require(Bundle.main.bundleIdentifier)
        #expect(Dictionary(uniqueKeysWithValues: all.map { ($0.productID, $0.displayPrice) }) == [
            "\(id).coaching.monthly": "5.00", "\(id).coaching.yearly": "50.00", "\(id).coaching.lifetime": "200.00",
        ])
    }

    @Test("StoreKit reads the file: a free week on both subscriptions, none on lifetime")
    func storeKit() async throws {
        let session = try SKTestSession(contentsOf: Self.ios.appending(path: "Config/ReplayChess.storekit"))
        session.disableDialogs = true
        let id = try #require(Bundle.main.bundleIdentifier)
        let products = try await Product.products(for: ["monthly", "yearly", "lifetime"].map { "\(id).coaching.\($0)" })
        #expect(products.count == 3)
        for product in products {
            let offer = product.subscription?.introductoryOffer
            if product.type == .autoRenewable {
                #expect(offer?.paymentMode == .freeTrial, "\(product.id)")
                #expect(offer?.period.unit == .week, "\(product.id)")
                #expect(offer?.period.value == 1, "\(product.id)")
            } else {
                #expect(product.type == .nonConsumable, "\(product.id)")
                #expect(offer == nil)
            }
        }
    }

    @Test("every font of Info.plist is in the app and loads")
    func fonts() throws {
        let fonts = try #require(info["UIAppFonts"] as? [String])
        #expect(fonts.count == 8)
        for path in fonts {
            #expect(Bundle.main.url(forResource: path, withExtension: nil) != nil, "\(path)")
            let name = String(path.split(separator: "/").last!.dropLast(4))
            #expect(UIFont(name: name, size: 12) != nil, "\(name)")
        }
    }

    @Test("pictures and the privacy manifest are in the app")
    func resources() throws {
        // The launch screen's logo: the design package makes both pictures, 132 pt on both platforms.
        let launch = try #require(UIImage(named: "LaunchMark"))
        #expect(launch.size == CGSize(width: 132, height: 132))
        #expect(launch.imageAsset?.image(with: UITraitCollection(userInterfaceStyle: .light)).pngData()
            != launch.imageAsset?.image(with: UITraitCollection(userInterfaceStyle: .dark)).pngData())
        for mark in RCBrand.allCases {
            #expect(UIImage(named: mark.assetName, in: RCDesignResources.bundle, compatibleWith: nil) != nil, "\(mark)")
        }
        for style in [UIUserInterfaceStyle.light, .dark] {
            func bytes(_ color: UIColor?) -> [Int]? {
                var (r, g, b, a) = (CGFloat.zero, CGFloat.zero, CGFloat.zero, CGFloat.zero)
                guard color?.resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a) == true
                else { return nil }
                return [r, g, b, a].map { Int(($0 * 255).rounded()) }
            }
            #expect(bytes(UIColor(named: "LaunchBackground")) == bytes(UIColor(RCColor.bg)), "launch background")
            #expect(bytes(UIColor(named: "AccentColor")) == bytes(UIColor(RCColor.accent)), "accent")
        }
        let url = try #require(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let plist = try #require(try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
        #expect(plist["NSPrivacyTracking"] as? Bool == false)
    }

    @Test("RCData's cues are RCDesign's sounds and haptics")
    func cues() {
        #expect(Set(SoundCue.allCases.map(\.rawValue)) == Set(RCSound.allCases.map(\.rawValue)))
        #expect(Set(HapticCue.allCases.map(\.rawValue)) == Set(RCHaptic.allCases.map(\.rawValue)))
    }
}
