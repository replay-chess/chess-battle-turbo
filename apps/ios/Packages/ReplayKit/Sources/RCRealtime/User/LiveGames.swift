import RCChess
import RCData

extension RealtimeProtocol {
    /// The games of other people that run now, best first, at most twenty (`live:list`). Ask at most every 15 seconds.
    /// Throws `RealtimeError`; `not_member` leads to the paywall.
    public func liveGames(_ pool: RatingPool? = nil) async throws -> [LiveGameCard] {
        let payload: JSONValue = pool.map { ["timeClass": .string($0.rawValue)] } ?? [:]
        let games = try await request("live:list", payload)["games"]?.arrayValue ?? []
        return games.compactMap { try? $0.decode(LiveGameCard.self) }
    }
}
