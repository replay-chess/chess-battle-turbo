/// Short lines about a position or a game, in the web's words.
public enum GameText {
    /// "King selected · castling long is legal", or nil when the piece on `square` is not a king that can castle now.
    public static func castlingHint(_ chess: Chess, selected square: Square) -> String? {
        guard chess[square] == Piece(chess.turn, .king) else { return nil }
        let castling = Set(chess.legalMoves(from: square).compactMap(\.castling))
        switch (castling.contains(.kingside), castling.contains(.queenside)) {
        case (true, true): return "King selected · castling both ways is legal"
        case (false, true): return "King selected · castling long is legal"
        case (true, false): return "King selected · castling short is legal"
        case (false, false): return nil
        }
    }

    /// "Only kings left", "King and knight vs king".
    public static func material(_ fen: String) -> String {
        var pieces: [Side: [String]] = [:]
        for piece in FEN.pieces(fen).values where piece.kind != .king {
            pieces[piece.side, default: []].append(piece.kind.name)
        }
        let white = pieces[.white, default: []].sorted()
        let black = pieces[.black, default: []].sorted()
        guard !white.isEmpty || !black.isEmpty else { return "Only kings left" }
        let sides = white.count >= black.count ? [white, black] : [black, white]
        let text = sides.map { (["king"] + $0).joined(separator: " and ") }.joined(separator: " vs ")
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    /// Two letters for a player without a picture: "martin_k" → "MK", "knightowl_88" → "KN".
    public static func initials(_ name: String) -> String {
        let words = name.split { $0.isWhitespace || "_.-".contains($0) }.filter { $0.contains(where: \.isLetter) }
        if words.count >= 2 { return "\(words[0].prefix(1))\(words[1].prefix(1))".uppercased() }
        return (words.first.map { String($0.prefix(2)) } ?? "?").uppercased()
    }

    /// Time to look at a start position before the first move: 30 s unless it is the normal one.
    public static func studySeconds(startFEN: String) -> Int {
        let position = FEN.tokens(String(FEN.trimmed(startFEN))).prefix(4)
        return position == FEN.tokens(FEN.initial).prefix(4) ? 0 : 30
    }

    /// "11.Bxb5+" or "11…Nbd7" for a ply counted from White's first move of the game (1).
    public static func numbered(_ san: String, ply: Int) -> String {
        "\((ply - 1) / 2 + 1)\(ply % 2 == 1 ? "." : "…")\(san)"
    }

    /// "Took back 11.Bxb5+ and 11…Nbd7." `firstPly` counts from 1 at the start position, `startPly` plies came before.
    public static func tookBack(_ sans: [String], firstPly: Int, startPly: Int) -> String {
        guard !sans.isEmpty else { return "Took back your last move." }
        let moves = sans.enumerated().map { numbered($1, ply: startPly + firstPly + $0) }
        return "Took back \(moves.joined(separator: " and "))."
    }

    /// "a", "a and b", "a, b and c"
    static func list(_ items: [String]) -> String {
        guard let last = items.last, items.count > 1 else { return items.first ?? "" }
        return "\(items.dropLast().joined(separator: ", ")) and \(last)"
    }
}
