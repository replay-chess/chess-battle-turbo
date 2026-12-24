import CoreGraphics
import RCDesign
import SwiftUI

#if canImport(UIKit)
import UIKit

/// Pictures of RCDesign's catalogue as plain bitmaps.
@MainActor
enum AssetPictures {
    /// The bitmap as it is in the catalogue.
    static func bitmap(_ name: String) -> CGImage? {
        UIImage(named: name, in: RCDesignResources.bundle, compatibleWith: nil)?.cgImage
    }

    /// A vector picture drawn at a size in pixels.
    static func vector(_ name: String, side: Int) -> CGImage? {
        guard let picture = UIImage(named: name, in: RCDesignResources.bundle, compatibleWith: nil) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        let box = CGRect(x: 0, y: 0, width: side, height: side)
        return UIGraphicsImageRenderer(bounds: box, format: format).image { _ in picture.draw(in: box) }.cgImage
    }
}
#else
import AppKit

@MainActor
enum AssetPictures {
    static func bitmap(_ name: String) -> CGImage? {
        guard let picture = RCDesignResources.bundle.image(forResource: name) else { return nil }
        var box = CGRect(x: 0, y: 0, width: RCPiece.masterPixels, height: RCPiece.masterPixels)
        return picture.cgImage(forProposedRect: &box, context: nil, hints: nil)
    }

    static func vector(_ name: String, side: Int) -> CGImage? {
        guard let picture = RCDesignResources.bundle.image(forResource: name) else { return nil }
        return BoardBitmaps.draw(width: side, height: side) { context in
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
            picture.draw(
                in: CGRect(x: 0, y: 0, width: side, height: side), from: .zero, operation: .sourceOver, fraction: 1,
                respectFlipped: true, hints: [.interpolation: NSImageInterpolation.high.rawValue])
            NSGraphicsContext.restoreGraphicsState()
        }
    }
}
#endif
