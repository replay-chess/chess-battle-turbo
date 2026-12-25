import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Which square of a picture stays: a zoom from 1 (the short side fills the square) and how far the picture was moved,
/// in points of the box on the screen.
struct SquareCrop: Equatable {
    static let maxZoom = 5.0

    /// In pixels.
    let size: CGSize
    /// The side of the square on the screen.
    let box: CGFloat
    private(set) var zoom = 1.0
    private(set) var offset = CGSize.zero

    init(size: CGSize, box: CGFloat) {
        self.size = size
        self.box = box
    }

    /// The picture on the screen.
    var shown: CGSize {
        let scale = box / max(1, min(size.width, size.height)) * zoom
        return CGSize(width: size.width * scale, height: size.height * scale)
    }

    mutating func setZoom(_ value: Double) {
        let next = min(max(value, 1), Self.maxZoom)
        // The middle of the square stays where it is.
        let ratio = next / zoom
        zoom = next
        move(to: CGSize(width: offset.width * ratio, height: offset.height * ratio))
    }

    /// The square never shows an empty edge.
    mutating func move(to next: CGSize) {
        let room = CGSize(width: max(0, (shown.width - box) / 2), height: max(0, (shown.height - box) / 2))
        offset = CGSize(width: min(max(next.width, -room.width), room.width), height: min(max(next.height, -room.height), room.height))
    }

    /// The square in the picture's pixels.
    var rect: CGRect {
        let scale = size.width / shown.width
        let side = box * scale
        return CGRect(
            x: (size.width - side) / 2 - offset.width * scale, y: (size.height - side) / 2 - offset.height * scale, width: side, height: side)
    }
}

enum AvatarImage {
    static let side = 256

    /// Any picture the system can read, upright and not larger than needed.
    static func decode(_ data: Data, maxSide: Int = 1600) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(
            source, 0,
            [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: maxSide,
            ] as CFDictionary)
    }

    /// `decode` beside the main thread: a photo of 48 megapixels takes a while.
    static func read(_ data: Data) async -> CGImage? {
        await Task.detached(priority: .userInitiated) { decode(data) }.value
    }

    /// 256 × 256 JPEG without the place and the camera of the original.
    static func jpeg(_ image: CGImage, _ rect: CGRect) -> Data? {
        guard let square = image.cropping(to: rect.integral.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))),
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return nil }
        let all = CGRect(x: 0, y: 0, width: side, height: side)
        // Behind a transparent picture.
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(all)
        context.interpolationQuality = .high
        context.draw(square, in: all)
        let out = NSMutableData()
        guard let small = context.makeImage(),
              let target = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(target, small, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
        return CGImageDestinationFinalize(target) ? out as Data : nil
    }
}
