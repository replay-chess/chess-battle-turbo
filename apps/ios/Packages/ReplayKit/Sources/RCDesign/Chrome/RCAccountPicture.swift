import NukeUI
import SwiftUI

struct RCAccountPicture: View {
    let name: String?
    let imageURL: URL?

    var body: some View {
        ZStack {
            Circle().fill(RCColor.fill)
            if let imageURL {
                LazyImage(url: imageURL) { state in
                    if let image = state.image {
                        image.resizable().scaledToFill()
                    } else {
                        fallback
                    }
                }
            } else {
                fallback
            }
        }
        .frame(width: RCSize.avatarS, height: RCSize.avatarS)
        .clipShape(.circle)
        .overlay { Circle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
    }

    @ViewBuilder private var fallback: some View {
        if let name {
            // A picture, not text to read: it does not grow with the text size.
            Text(verbatim: rcInitials(name)).font(RCType.overline.fixedFont()).foregroundStyle(RCColor.textSoft)
        } else {
            RCIcon.tabProfile.view(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft)
        }
    }
}
