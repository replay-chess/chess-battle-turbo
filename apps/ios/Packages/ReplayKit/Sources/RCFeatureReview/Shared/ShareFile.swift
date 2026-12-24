import Foundation
import RCData
import RCDesign
import SwiftUI

/// Something for the system's share sheet: a file, or a link with a line of text.
struct ShareItem: Identifiable {
    let id = UUID()
    var items: [Any]

    init(file: URL) { items = [file] }
    init(link: URL, text: String) { items = [text, link] }
}

extension View {
    /// Opens the system's share sheet for `item`.
    func shareSheet(_ item: Binding<ShareItem?>) -> some View {
        sheet(item: item) { item in
            #if os(iOS)
            ActivityView(items: item.items).presentationDetents([.medium, .large]).ignoresSafeArea()
            #else
            EmptyView()
            #endif
        }
    }
}

#if os(iOS)
private struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif

/// Files that are made to be shared. They hold a person's games, so they live with that person's other files and the last
/// ones are gone when the next is made.
@MainActor
enum SharedFiles {
    static func write(_ data: Data, named name: String, services: AppServices) throws -> URL {
        let folder = services.files.folder("shared-files", of: services.session.me?.user.ref ?? "guest")
        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: name)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return file
    }
}
