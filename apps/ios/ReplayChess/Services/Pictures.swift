import Foundation
import Nuke

/// The pictures that views load from an address (`LazyImage`, `RCAvatarView`).
enum Pictures {
    /// At sign-out: the pictures that the last person saw, and those that are still on their way. The next person gets a
    /// pipeline of their own; the old one is stopped before the stores are emptied, so that nothing comes back into them.
    static func forget() async {
        let old = ImagePipeline.shared
        ImagePipeline.shared = ImagePipeline(configuration: old.configuration)
        await close(old)
        DataLoader.sharedUrlCache.removeAllCachedResponses()
    }

    /// Stops what is on its way and empties the cache.
    static func close(_ pipeline: ImagePipeline) async {
        pipeline.invalidate()
        // After the invalidation, which runs on the same actor.
        await Task { @ImagePipelineActor in }.value
        pipeline.cache.removeAll()
    }

    #if DEBUG
    /// Fixture mode: "fixture://images/avatar-vera" is a file of packages/native-fixtures/images, and there is no network.
    static func useFixtures() {
        ImagePipeline.shared = ImagePipeline { $0.dataLoader = FixturePictures() }
    }
    #endif
}

#if DEBUG
private struct FixturePictures: DataLoading {
    private struct Loaded: Cancellable { func cancel() {} }

    func loadData(
        with request: URLRequest, didReceiveData: @escaping @Sendable (Data, URLResponse) -> Void,
        completion: @escaping @Sendable ((any Error)?) -> Void
    ) -> any Cancellable {
        if let url = request.url, url.scheme == "fixture", url.host() == "images",
            let file = Bundle.main.url(forResource: url.lastPathComponent, withExtension: "jpg", subdirectory: "images"),
            let data = try? Data(contentsOf: file)
        {
            didReceiveData(data, URLResponse(url: url, mimeType: "image/jpeg", expectedContentLength: data.count, textEncodingName: nil))
            completion(nil)
        } else {
            completion(URLError(.resourceUnavailable))
        }
        return Loaded()
    }
}
#endif
