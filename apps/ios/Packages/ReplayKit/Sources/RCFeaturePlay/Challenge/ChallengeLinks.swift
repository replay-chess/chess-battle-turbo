import RCData

/// What the hub knows about a link that was just made and the server does not repeat: the address with its host, and for
/// whom it is. In memory only. A code belongs to the person who made it, so somebody else who signs in never asks for it.
@MainActor
final class ChallengeLinks {
    static let shared = ChallengeLinks()

    private var urls: [String: String] = [:]
    private var opponents: [String: String] = [:]

    func remember(_ created: ChallengeCreated, opponent: String?) {
        urls[created.code] = created.url
        opponents[created.code] = opponent
    }

    func url(_ code: String) -> String? { urls[code] }
    func opponent(_ code: String) -> String? { opponents[code] }
}
