import CoreGraphics
import Foundation
import Observation
import RCData

/// What the person typed, against what the server has.
struct ProfileDraft: Equatable {
    enum Picture: Equatable {
        case keep
        case upload(key: String)
        case initials
    }

    var name: String
    var bio: String
    var country: String?
    var visibility: ProfileVisibility
    var picture = Picture.keep

    init(_ profile: MyProfile) {
        name = profile.displayName
        bio = profile.bio ?? ""
        country = profile.countryCode
        visibility = profile.visibility
    }

    /// The same edits on top of what the server has now.
    func moved(from old: MyProfile, to new: MyProfile) -> ProfileDraft {
        let before = ProfileDraft(old)
        var next = ProfileDraft(new)
        if name != before.name { next.name = name }
        if bio != before.bio { next.bio = bio }
        if country != before.country { next.country = country }
        if visibility != before.visibility { next.visibility = visibility }
        next.picture = picture
        return next
    }

    /// A value is checked only after it changed: an old name that breaks the rule must not stop the rest.
    func problems(against saved: MyProfile) -> (name: String?, bio: String?) {
        (ProfileRules.name(name) == saved.displayName ? nil : ProfileRules.nameProblem(name),
         ProfileRules.bio(bio) == (saved.bio ?? "") ? nil : ProfileRules.bioProblem(bio))
    }

    /// Only the changed values. Nil when nothing changed.
    func patch(against saved: MyProfile) -> ProfilePatch? {
        var patch = ProfilePatch()
        let name = ProfileRules.name(name)
        if name != saved.displayName { patch.displayName = name }
        let bio = ProfileRules.bio(bio)
        if bio != (saved.bio ?? "") { patch.bio = .some(bio.isEmpty ? nil : bio) }
        if country != saved.countryCode { patch.countryCode = .some(country) }
        if visibility != saved.visibility { patch.visibility = visibility }
        switch picture {
        case .keep: break
        case .upload(let key): patch.avatar = .upload(key: key)
        case .initials: if saved.avatarUrl != nil { patch.avatar = .initials }
        }
        return patch == ProfilePatch() ? nil : patch
    }
}

@MainActor
@Observable
final class EditProfileModel {
    enum State {
        case loading, failed
        case ready(MyProfile)
    }

    enum Phase { case idle, uploading, saving, saved, failed }

    private(set) var state = State.loading
    private(set) var phase = Phase.idle
    private(set) var uploadProblem: String?
    /// The new picture, as others will see it.
    private(set) var picture: CGImage?
    /// What the server said about a value: a blocked word, for example.
    private(set) var refused: (name: String?, bio: String?)
    var draft: ProfileDraft? {
        didSet {
            guard draft != oldValue else { return }
            if draft?.name != oldValue?.name { refused.name = nil }
            if draft?.bio != oldValue?.bio { refused.bio = nil }
            if phase == .saved || phase == .failed { phase = .idle }
        }
    }

    @ObservationIgnored private let services: AppServices

    init(services: AppServices) { self.services = services }

    var saved: MyProfile? { if case .ready(let profile) = state { profile } else { nil } }
    var patch: ProfilePatch? { saved.flatMap { draft?.patch(against: $0) } }
    var isDirty: Bool { patch != nil }
    /// Leaving now would lose something.
    var hasUnsaved: Bool { isDirty || phase == .uploading }
    var problems: (name: String?, bio: String?) {
        guard let saved, let found = draft?.problems(against: saved) else { return (nil, nil) }
        return (found.name ?? refused.name, found.bio ?? refused.bio)
    }
    var isValid: Bool { problems.name == nil && problems.bio == nil }
    var canSave: Bool { isDirty && isValid && phase != .uploading && phase != .saving }

    var status: String {
        switch phase {
        case .saving: "Saving…"
        case .uploading: "Uploading your photo."
        case .failed: "Couldn't save your changes. Nothing was lost."
        case .idle where !isValid: "Fix the highlighted fields to save."
        case .idle where isDirty: "You have unsaved changes."
        case .saved: "All changes saved."
        case .idle: "No changes yet."
        }
    }

    /// Also each time the page comes back: the username may have been chosen in between, or the visibility changed.
    func load() async {
        guard let saved, let draft else { return await loadFirst() }
        guard phase != .saving, let fresh = try? await services.api.value(.myProfile()), fresh != saved, phase != .saving else { return }
        state = .ready(fresh)
        self.draft = (self.draft ?? draft).moved(from: saved, to: fresh)
    }

    private func loadFirst() async {
        state = .loading
        do {
            show(try await services.api.value(.myProfile()))
        } catch {
            if error.code != .cancelled { state = .failed }
        }
    }

    private func show(_ profile: MyProfile) {
        state = .ready(profile)
        draft = ProfileDraft(profile)
    }

    /// Sends the cropped picture. It becomes the avatar with the next save.
    func upload(_ picture: Data) async {
        guard phase != .uploading, phase != .saving else { return }
        phase = .uploading
        uploadProblem = nil
        do {
            let place = try await services.api.value(.avatarUpload(.jpeg, bytes: picture.count))
            try await services.api.upload(picture, to: place)
            phase = .idle
            self.picture = AvatarImage.decode(picture, maxSide: AvatarImage.side)
            draft?.picture = .upload(key: place.key)
        } catch {
            phase = .idle
            if error.code != .cancelled {
                uploadProblem = error.code == .rateLimited ? "You changed your photo many times. Try again in an hour." : "Upload failed. Try again."
            }
        }
    }

    func reject(_ problem: String) { uploadProblem = problem }

    func useInitials() {
        uploadProblem = nil
        draft?.picture = .initials
    }

    /// True when everything is stored.
    func save() async -> Bool {
        guard canSave, let patch else { return false }
        phase = .saving
        do {
            let answer = try await services.api.value(.updateProfile(patch))
            show(answer)
            phase = .saved
            // The name and the picture of the top bar.
            try? await services.session.refresh()
            return true
        } catch {
            phase = .failed
            if error.code == .validationFailed {
                refused = (error.fields["displayName"], error.fields["bio"])
                if refused.name != nil || refused.bio != nil { phase = .idle }
            }
            return false
        }
    }
}
