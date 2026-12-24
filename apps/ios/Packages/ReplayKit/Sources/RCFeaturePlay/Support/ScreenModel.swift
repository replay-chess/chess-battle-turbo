import RCData
import SwiftUI

/// Makes a screen's model once, with the app's services, and keeps it as long as the screen lives.
struct ScreenModel<Model, Content: View>: View {
    let make: @MainActor (AppServices, any Navigator) -> Model
    @ViewBuilder let content: (Model) -> Content
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var model: Model?

    var body: some View {
        ZStack {
            if let model { content(model) } else { Color.clear }
        }
        .onAppear { if model == nil { model = make(services, navigator) } }
    }
}
