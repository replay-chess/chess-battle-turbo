import PhotosUI
import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// `.profileEdit` (`11` §10.7, D4:ProfileEdit).
struct EditProfileScreen: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var model: EditProfileModel?
    @State private var picked: PhotosPickerItem?
    @State private var photo: PickedPhoto?
    /// The chosen photo is on its way out of the library, perhaps from iCloud.
    @State private var isReading = false
    @State private var isChoosingCountry = false
    @State private var asksToLeave = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s24) {
                switch model?.state {
                case .loading, nil:
                    RCSkeletonGroup {
                        VStack(alignment: .leading, spacing: RCSpacing.s16) {
                            RCSkeleton(width: 84, height: 84, isCircle: true)
                            ForEach(0..<4, id: \.self) { _ in RCSkeleton(height: 72) }
                        }
                    }
                case .failed: RCErrorState("Couldn't Load Your Profile", message: "Check your connection and try again.") { await model?.load() }
                case .ready(let saved): if let model { form(model, saved).disabled(model.phase == .saving) }
                }
            }
            .frame(maxWidth: 600, alignment: .leading)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s16)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { if let model, model.saved != nil { footer(model) } }
        .topBarTitle("Edit Profile")
        .topBarBack(action: leave)
        .task {
            let model = model ?? EditProfileModel(services: services)
            self.model = model
            await model.load()
        }
        .rcDialog(
            isPresented: $asksToLeave, title: "Leave Without Saving?", message: "Your changes will be lost.", confirm: "Leave", cancel: "Keep Editing"
        ) { navigator.pop() }
        .rcSheet(isPresented: $isChoosingCountry, title: "Country", height: .large) {
            CountryList(selection: model?.draft?.country) {
                model?.draft?.country = $0
                isChoosingCountry = false
            }
        }
        .onChange(of: picked) { Task { await open() } }
        #if os(iOS)
        .fullScreenCover(item: $photo) { photo in
            PhotoCropper(photo: photo) { data in
                self.photo = nil
                guard let data else {
                    model?.reject(Self.unreadable)
                    return
                }
                Task { await model?.upload(data) }
            } cancel: {
                self.photo = nil
            }
        }
        #endif
    }

    /// Asks before typed text is lost.
    private var leave: (@MainActor () -> Void)? {
        guard model?.hasUnsaved == true else { return nil }
        return { asksToLeave = true }
    }

    /// The picker runs outside the app: no permission is needed, and only the chosen photo arrives (compliance D11).
    private func open() async {
        guard let picked else { return }
        self.picked = nil
        isReading = true
        defer { isReading = false }
        guard let data = try? await picked.loadTransferable(type: Data.self), let image = await AvatarImage.read(data) else {
            model?.reject(Self.unreadable)
            return
        }
        photo = PickedPhoto(image: image)
    }

    private static let unreadable = "This picture can't be read. Choose another one."

    // MARK: - The form

    @ViewBuilder private func form(_ model: EditProfileModel, _ saved: MyProfile) -> some View {
        @Bindable var model = model
        let draft = model.draft ?? ProfileDraft(saved)
        let problems = model.problems
        if saved.username == nil {
            RCBanner(
                "Friends find you by it.", title: "Pick your profile link first.", kind: .info,
                action: (title: "Choose a Username", run: { navigator.push(.settings(.account)) }))
        }
        pictureRow(model, draft)
        RCField("Display name", hint: "Shown on your profile and next to your clock. \(ProfileRules.name(draft.name).count) / \(ProfileRules.nameMax)", error: problems.name) {
            RCTextField("", text: text(\.name)).autocorrectionDisabled()
                #if os(iOS)
                .textContentType(.nickname)
                #endif
                .accessibilityIdentifier("edit-name")
        }
        if let username = saved.username {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: "Username").rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                Text(verbatim: "@\(username)").rcTextStyle(RCType.input).foregroundStyle(RCColor.text)
                RCButton("Change in Account Settings", trailingIcon: .forward, kind: .text) { navigator.push(.settings(.account)) }
            }
        }
        RCField("Bio", hint: "A line about how you play. No links.", error: problems.bio) {
            RCTextArea("I like quiet positions and loud endgames.", text: text(\.bio), limit: ProfileRules.bioMax)
        }
        RCField("Country") {
            Button { isChoosingCountry = true } label: {
                HStack {
                    Text(verbatim: draft.country.map { Countries.name($0) ?? $0 } ?? "Not shown").rcTextStyle(RCType.input)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    RCIcon.disclosure.scaled(size: RCSize.iconControl)
                }
                .foregroundStyle(RCColor.text)
                .padding(.horizontal, RCSpacing.s12)
                .frame(minHeight: RCSize.touchTarget)
                .background(RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.borderInput, lineWidth: RCStroke.hairline) }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Country, \(draft.country.map { Countries.name($0) ?? $0 } ?? "not shown")")
        }
        VStack(alignment: .leading, spacing: RCSpacing.s4) {
            Text(verbatim: "Who can see your games").rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            RCRadioRow("Everyone", note: "Your games, stats and milestones are on your page.", isOn: draft.visibility == .public) {
                model.draft?.visibility = .public
            }
            RCRadioRow("Only Me", note: "Others see your name and rating.", isOn: draft.visibility == .private) { model.draft?.visibility = .private }
        }
        previews(draft, saved)
    }

    private func text(_ path: WritableKeyPath<ProfileDraft, String>) -> Binding<String> {
        Binding { model?.draft?[keyPath: path] ?? "" } set: { model?.draft?[keyPath: path] = $0 }
    }

    private func pictureRow(_ model: EditProfileModel, _ draft: ProfileDraft) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            let layout = textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s12)) : AnyLayout(HStackLayout(spacing: RCSpacing.s16))
            layout {
                avatar(draft, size: 84).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    let title = model.phase == .uploading ? "Uploading…" : isReading ? "Opening…" : "Choose Photo"
                    PhotosPicker(selection: $picked, matching: .images, photoLibrary: .shared()) { PickerLabel(title: title) }
                    .buttonStyle(.plain)
                    .disabled(isReading || model.phase == .uploading || model.phase == .saving)
                    if hasPicture(draft) { RCButton("Use Initials", kind: .text) { model.useInitials() } }
                }
            }
            if let problem = model.uploadProblem { RCBanner(problem, kind: .bad) }
        }
    }

    private func hasPicture(_ draft: ProfileDraft) -> Bool {
        switch draft.picture {
        case .keep: model?.saved?.avatarUrl != nil
        case .upload: true
        case .initials: false
        }
    }

    @ViewBuilder private func avatar(_ draft: ProfileDraft, size: CGFloat) -> some View {
        let name = ProfileRules.name(draft.name)
        let seed = services.session.me?.user.ref
        switch draft.picture {
        case .upload:
            if let image = model?.picture {
                Image(decorative: image, scale: 1).resizable().scaledToFill().frame(width: size, height: size).clipShape(.circle)
            }
        case .keep: RCAvatarView(name, seed: seed, url: model?.saved?.avatarUrl.flatMap(URL.init(string:)), size: size)
        case .initials: RCAvatarView(name, seed: seed, size: size)
        }
    }

    // MARK: - How it looks

    private func previews(_ draft: ProfileDraft, _ saved: MyProfile) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: "How others see you").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            RCCard {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    HStack(spacing: RCSpacing.s12) {
                        avatar(draft, size: RCSize.avatarL)
                        VStack(alignment: .leading, spacing: RCSpacing.s2) {
                            Text(verbatim: ProfileRules.name(draft.name)).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                            let facts = [saved.headlineRating, draft.country.flatMap(Countries.name)].compactMap { $0 }
                            if !facts.isEmpty {
                                Text(verbatim: facts.joined(separator: " · ")).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    let bio = ProfileRules.bio(draft.bio)
                    if !bio.isEmpty, draft.visibility == .public {
                        Text(verbatim: bio).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    }
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func footer(_ model: EditProfileModel) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            // Large letters: the page needs the room, and the button's look says the same.
            if !textSize.isAccessibilitySize || model.phase == .failed {
                Text(verbatim: model.status).rcTextStyle(RCType.ui).foregroundStyle(model.phase == .failed ? RCColor.bad : RCColor.textSoft)
                    .accessibilityIdentifier("edit-status")
            }
            RCButton("Save Changes", size: .large, fills: true, isLoading: model.phase == .saving, loadingTitle: "Saving…") {
                Task {
                    if await model.save() { toasts?.show("Profile saved", kind: .success) }
                }
            }
            .disabled(!model.canSave && model.phase != .saving)
        }
        .frame(maxWidth: 600)
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s12)
        .frame(maxWidth: .infinity)
        .background(RCColor.bg, ignoresSafeAreaEdges: .bottom)
        .overlay(alignment: .top) { RCRule(RCColor.border) }
    }
}

/// Looks like a small secondary `RCButton`; the picker takes a label, not a button.
private struct PickerLabel: View {
    let title: String

    var body: some View {
        Text(verbatim: title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
            .padding(.horizontal, RCSpacing.s16)
            .frame(minHeight: RCSize.touchTarget)
            .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
            .contentShape(.rect)
    }
}

private struct CountryList: View {
    let selection: String?
    let choose: @MainActor (String?) -> Void
    @State private var query = ""

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCSearchField("Search countries", text: $query)
            let found = Countries.search(query)
            LazyVStack(spacing: 0) {
                if query.isEmpty { RCMenuRow("Not Shown", isOn: selection == nil) { choose(nil) } }
                ForEach(found) { country in RCMenuRow(country.name, isOn: country.id == selection) { choose(country.id) } }
            }
            if found.isEmpty { Text(verbatim: "No country matches “\(query)”.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft) }
        }
    }
}
