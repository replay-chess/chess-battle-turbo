import Foundation
import Nuke
import Testing
import UIKit
import os

@testable import ReplayChessApp

@Suite("Pictures")
struct PictureTests {
    /// Answers when the test says so.
    private final class Loader: DataLoading {
        private struct Loaded: Cancellable { func cancel() {} }
        private let answer = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(uncheckedState: nil)
        private let picture: Data
        init(_ picture: Data) { self.picture = picture }

        var isAsked: Bool { answer.withLockUnchecked { $0 != nil } }
        func release() { answer.withLockUnchecked { $0 }?() }

        func loadData(
            with request: URLRequest, didReceiveData: @escaping @Sendable (Data, URLResponse) -> Void,
            completion: @escaping @Sendable ((any Error)?) -> Void
        ) -> any Cancellable {
            let (url, picture) = (request.url!, picture)
            answer.withLockUnchecked {
                $0 = {
                    didReceiveData(picture, URLResponse(url: url, mimeType: "image/png", expectedContentLength: picture.count, textEncodingName: nil))
                    completion(nil)
                }
            }
            return Loaded()
        }
    }

    @MainActor @Test("a picture that is still on its way at sign-out is not kept for the next person", arguments: [false, true])
    func late(signsOut: Bool) async throws {
        let loader = Loader(UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { $0.fill(CGRect(x: 0, y: 0, width: 4, height: 4)) })
        let pipeline = ImagePipeline {
            $0.dataLoader = loader
            $0.imageCache = ImageCache()
        }
        let request = ImageRequest(url: URL(string: "https://pictures.example/a.png")!)
        let loading = Task { try? await pipeline.image(for: request) }
        for _ in 0..<2000 where !loader.isAsked { try await Task.sleep(for: .milliseconds(5)) }
        #expect(loader.isAsked)
        if signsOut { await Pictures.close(pipeline) }
        loader.release()
        let picture = await loading.value
        try await Task.sleep(for: .milliseconds(100))
        // Without the sign-out it is there: the test sees what it looks for.
        #expect((picture == nil) == signsOut)
        #expect((pipeline.cache.cachedImage(for: request) == nil) == signsOut)
    }
}
