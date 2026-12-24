import RCChess
import RCData

/// Bot games of a person without a membership (ARCHITECTURE R22): they live in the person's own folder on this device, the
/// server never hears of them. The Play hub writes the game, the game screen finds it there under its ref.
@MainActor
struct DeviceGames {
    static let folder = "bot-games"
    /// Never a server's ref.
    static let prefix = "device-"

    let store: any BotGameStore
    let now: Milliseconds

    init(store: any BotGameStore, now: Milliseconds) {
        self.store = store
        self.now = now
    }

    init?(_ services: AppServices) {
        guard let user = services.session.me?.user.ref else { return nil }
        self.init(store: BotGameFiles(folder: services.files.folder(Self.folder, of: user)), now: Milliseconds(services.clock.nowMs))
    }

    /// Writes a new game and returns its ref.
    func start(human: Side, strength: BotStrength, tc: TimeControl, startFEN: String = FEN.initial, id: String) -> String {
        let game = BotGameSnapshot(
            ref: Self.prefix + id, startFEN: startFEN, human: human, botElo: strength.rawValue, clock: tc.setting, isOnServer: false)
        store.save(BotGameJournal(rev: 0, moves: [], clocksMs: [], startedAt: now, updatedAt: now, deviceGame: game), for: game.ref)
        return game.ref
    }

    /// The newest game that is not over.
    var unfinished: BotGameSnapshot? {
        store.refs().compactMap(store.journal).filter { $0.pendingComplete == nil && $0.deviceGame != nil && $0.deviceGame?.end == nil }
            .max { $0.updatedAt < $1.updatedAt }?.deviceGame
    }
}
