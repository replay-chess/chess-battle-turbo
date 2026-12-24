#!/usr/bin/env swift
// zoom.swift in.png out.png x y width height factor: cuts a part (in pixels) and enlarges it without smoothing.
import CoreGraphics
import Foundation
import ImageIO

let a = CommandLine.arguments
guard a.count == 8, let x = Int(a[3]), let y = Int(a[4]), let w = Int(a[5]), let h = Int(a[6]), let f = Int(a[7]),
    let source = CGImageSourceCreateWithURL(URL(filePath: a[1]) as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
    let part = image.cropping(to: CGRect(x: x, y: y, width: w, height: h)),
    let context = CGContext(
        data: nil, width: part.width * f, height: part.height * f, bitsPerComponent: 8, bytesPerRow: 0,
        space: part.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
else {
    FileHandle.standardError.write(Data("usage: zoom.swift in.png out.png x y width height factor\n".utf8))
    exit(1)
}
context.interpolationQuality = .none
context.draw(part, in: CGRect(x: 0, y: 0, width: part.width * f, height: part.height * f))
let out = CGImageDestinationCreateWithURL(URL(filePath: a[2]) as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(out, context.makeImage()!, nil)
exit(CGImageDestinationFinalize(out) ? 0 : 1)
