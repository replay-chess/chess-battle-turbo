// Reads the text of pictures with the Mac's own recogniser. Nothing leaves the machine.
//   ocr <file.png[@x,y,w,h]>…   one JSON line per argument: {"path":…, "lines":[{"text","conf","x","y","w","h"}]} in pixels.
//   With @x,y,w,h only that part is read; boxes still count from the picture's corner.
import CoreGraphics
import Foundation
import ImageIO
import Vision

for argument in CommandLine.arguments.dropFirst() {
    let parts = argument.split(separator: "@", maxSplits: 1).map(String.init)
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: parts[0]) as CFURL, nil),
        var image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else {
        FileHandle.standardError.write(Data("cannot read \(parts[0])\n".utf8))
        exit(1)
    }
    var origin = CGPoint.zero
    if parts.count == 2 {
        let n = parts[1].split(separator: ",").compactMap { Double($0) }
        let area = CGRect(x: n[0], y: n[1], width: n[2], height: n[3]).integral.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
        image = image.cropping(to: area)!
        origin = area.origin
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["en-US"]
    request.minimumTextHeight = 0
    try VNImageRequestHandler(cgImage: image).perform([request])
    let (w, h) = (Double(image.width), Double(image.height))
    let lines: [[String: Any]] = (request.results ?? []).compactMap { seen in
        guard let best = seen.topCandidates(1).first else { return nil }
        let b = seen.boundingBox
        return [
            "text": best.string, "conf": Double(best.confidence),
            "x": origin.x + b.minX * w, "y": origin.y + (1 - b.maxY) * h, "w": b.width * w, "h": b.height * h,
        ]
    }
    let data = try JSONSerialization.data(withJSONObject: ["path": argument, "lines": lines])
    print(String(decoding: data, as: UTF8.self))
}
