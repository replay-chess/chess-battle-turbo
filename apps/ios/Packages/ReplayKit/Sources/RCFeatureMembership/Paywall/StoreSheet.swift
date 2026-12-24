import RCData
import StoreKit
import SwiftUI

extension View {
    /// The App Store's own sheet for changing or cancelling a subscription. When it closes, the server looks at it again.
    func storeSubscriptions(isPresented: Binding<Bool>, onClosed: @escaping @MainActor () async -> Void = {}) -> some View {
        modifier(StoreSubscriptions(isPresented: isPresented, onClosed: onClosed))
    }
}

private struct StoreSubscriptions: ViewModifier {
    @Binding var isPresented: Bool
    let onClosed: @MainActor () async -> Void
    @Environment(\.services) private var services

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .manageSubscriptionsSheet(isPresented: $isPresented)
            .onChange(of: isPresented) { _, isOpen in
                guard !isOpen else { return }
                Task {
                    await services.purchases.recheck()
                    await onClosed()
                }
            }
        #else
        content
        #endif
    }
}
