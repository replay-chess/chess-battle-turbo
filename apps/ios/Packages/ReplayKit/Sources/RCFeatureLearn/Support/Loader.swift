import Foundation
import RCData
import RCDesign
import SwiftUI

/// One thing of the catalogue on a screen: the copy on the device at once, then the server's answer. A refresh that fails
/// leaves what is shown.
@MainActor @Observable
final class Loader<Value: Decodable & Sendable> {
    private(set) var value: Value?
    private(set) var meta: JSONValue?
    /// Of the last try. With a `value` it is only a note, without one it is the screen.
    private(set) var error: APIError?
    private(set) var isLoading = false

    /// The last try found no connection.
    var isOffline: Bool { error?.isConnectivity ?? false }

    func load(_ request: APIRequest<Value>, from api: any APIClientProtocol, reload: Bool = false) async {
        isLoading = true
        defer { isLoading = false }
        if value == nil, let stored = await api.cached(request) { show(stored) }
        do {
            show(try await api.send(reload ? request.reloading() : request))
            error = nil
        } catch {
            if error.code != .cancelled { self.error = error }
        }
    }

    private func show(_ answer: APIResponse<Value>) {
        value = answer.value
        meta = answer.meta
    }
}

/// Reads what a legend's lessons, an opening or a list needs with the person's catalogue version, and again after a change
/// of it.
struct CatalogTask: ViewModifier {
    let id: AnyHashable
    let work: @MainActor () async -> Void

    func body(content: Content) -> some View { content.task(id: id) { await work() } }
}

extension View {
    func catalogTask(_ parts: AnyHashable..., work: @escaping @MainActor () async -> Void) -> some View {
        modifier(CatalogTask(id: AnyHashable(parts), work: work))
    }
}

/// How this screen speaks about an answer that did not come.
struct LoadFailure {
    var title: String
    /// When the server did not answer although there is a connection.
    var message: String

    @MainActor @ViewBuilder
    func view(_ error: APIError, retry: @escaping @MainActor () async -> Void) -> some View {
        if error.isConnectivity {
            RCErrorState("You’re Offline", message: "This page isn’t on your device yet. Connect to the internet and try again.", art: .offline, retry: retry)
                .onReconnect(retry)
        } else if error.code == .rateLimited || error.code == .fairUseLimit {
            RCErrorState("Too Many Requests", message: "Wait a moment, then try again.", retry: retry)
        } else {
            RCErrorState(title, message: message, retry: retry)
        }
    }
}
