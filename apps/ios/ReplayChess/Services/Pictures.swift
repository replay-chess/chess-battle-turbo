import Foundation
import Nuke

/// The pictures that views load from an address (`LazyImage`, `RCAvatarView`).
enum Pictures {
    /// At sign-out: the pictures that the last person saw.
    static func forget() {
        ImagePipeline.shared.cache.removeAll()
        DataLoader.sharedUrlCache.removeAllCachedResponses()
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
