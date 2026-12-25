import Foundation

/// Where a link leads.
public enum LinkTarget: Hashable, Sendable {
    case route(AppRoute)
    /// A page of our own site that the app has no screen for: the in-app browser.
    case web(URL)
    /// Somebody else's site: the system browser.
    case external(URL)
}

/// The one mapper from web paths, universal links, pushes and `replaychess://` links to `AppRoute`
/// (ARCHITECTURE §2.2; docs/native/analysis/01 §6.3, 07 §14, 10 §11, 11 §1).
///
/// Bad parameters are ignored one by one, as on the web. An unknown path on our own hosts opens in the in-app browser.
public struct LinkRouter: Sendable {
    public let base: URL
    public let hosts: Set<String>
    /// Our own schemes (ARCHITECTURE R23): "replaychess" and the bundle id.
    public let schemes: Set<String>

    public init(base: URL, hosts: some Sequence<String>, schemes: some Sequence<String>) {
        self.base = base
        self.hosts = Set(hosts.map { $0.lowercased() }).union([base.host()?.lowercased()].compactMap(\.self))
        self.schemes = Set(schemes.map { $0.lowercased() })
    }

    public init(config: AppConfig) {
        self.init(base: config.apiBase, hosts: config.linkHosts, schemes: [config.urlScheme, config.bundleID])
    }

    /// A web path from an answer or a push ("/review/c…?ply=12"), or a full address. Nil when it is neither, or when it
    /// names something that must never be opened as a page ("/api/…").
    public func target(_ link: String) -> LinkTarget? {
        let link = link.trimmingCharacters(in: .whitespacesAndNewlines)
        // "//host" and "/\host" are addresses of other sites in a path's clothes.
        guard !link.hasPrefix("//"), !link.hasPrefix("/\\") else { return nil }
        if link.hasPrefix("/") {
            guard let url = URL(string: link, relativeTo: base)?.absoluteURL else { return nil }
            return target(url)
        }
        guard let url = URL(string: link), url.scheme != nil else { return nil }
        return target(url)
    }

    public func target(_ url: URL) -> LinkTarget? {
        guard let scheme = url.scheme?.lowercased() else { return nil }
        if schemes.contains(scheme) {
            // replaychess://review/c… and replaychess:///review/c… are both "/review/c…".
            guard var c = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return nil }
            c.percentEncodedPath = (c.percentEncodedHost.map { $0.isEmpty ? "" : "/" + $0 } ?? "") + c.percentEncodedPath
            c.percentEncodedHost = nil
            c.scheme = nil
            return c.string.flatMap { $0.hasPrefix("/") ? target($0) : target("/" + $0) }
        }
        guard scheme == "https" || scheme == "http" else {
            return ["mailto", "itms-apps"].contains(scheme) ? .external(url) : nil
        }
        guard let host = url.host()?.lowercased() else { return nil }
        guard hosts.contains(host) else { return .external(url) }
        guard let c = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return nil }

        let path = c.percentEncodedPath.split(separator: "/").map { $0.removingPercentEncoding ?? String($0) }
        if let first = path.first, ["api", ".well-known", "_next", "sso-callback", "callback"].contains(first) { return nil }
        if path == ["help"], let part = LinkRules.slug(c.fragment) { return .route(.helpPart(part)) }
        if let route = Self.route(path, LinkQuery(c)) { return .route(route) }
        return .web(url)
    }

    /// Only the route, for payload links that must stay inside the app.
    public func route(_ link: String) -> AppRoute? {
        if case .route(let r) = target(link) { r } else { nil }
    }

    // MARK: - The table

    static func route(_ path: [String], _ q: LinkQuery) -> AppRoute? {
        guard let first = path.first else { return .home }
        let rest = Array(path.dropFirst())
        if first.hasPrefix("@") {
            guard rest.isEmpty, let name = LinkRules.username(String(first.dropFirst())) else { return nil }
            return .player(username: name, tab: q.value("tab"))
        }
        switch first {
        case "home": return rest.isEmpty ? .home : nil
        case "play": return play(rest, q)
        case "queue": return rest.isEmpty ? queue(q) : nil
        case "challenge": return rest == ["new"] ? hub(q, tab: .friend) : nil
        case "join": return single(rest, LinkRules.code).map { .join(code: $0) }
        case "s": return single(rest, LinkRules.code).map { .sharedPosition(code: $0) }
        case "game": return single(rest, LinkRules.ref).map { .game(ref: $0) }
        case "tournaments", "t", "join-tournament": return tournaments(first, rest, q)
        case "train": return train(rest, q)
        case "legends", "openings", "learn": return learn(first, rest, q)
        case "games": return rest.isEmpty ? .games(gamesFilter(q)) : nil
        case "review": return review(rest, q)
        case "analysis": return single(rest, LinkRules.ref).map { .review(ReviewLink(ref: $0)) }
        case "practice": return rest.isEmpty ? practice(q) : nil
        case "coach": return rest.isEmpty ? .coach(coachLink(nil, q)) : nil
        case "profile": return profile(rest, q)
        case "u", "p": return single(rest, LinkRules.username).map { .player(username: $0, tab: q.value("tab")) }
        case "settings": return settings(rest)
        case "membership": return rest.isEmpty ? .membership : nil
        // Never a web checkout in the app (ARCHITECTURE R11).
        case "checkout": return .membership
        case "pricing": return rest.isEmpty ? .paywall(q["reason"] == "ended" ? .expired : .trialAvailable) : nil
        case "sign-in": return .signIn
        case "sign-up": return .signUp
        case "reset-password": return .resetPassword
        case "onboarding": return rest.isEmpty ? .onboarding() : single(rest) { OnboardingStep(rawValue: $0) }.map { .onboarding($0) }
        case "native":
            return rest == ["lichess"] ? .lichessCallback(code: q["code"], state: q["state"], error: q["error"]) : nil
        // The fallback address of the Lichess answer, replaychess://lichess.
        case "lichess": return rest.isEmpty ? .lichessCallback(code: q["code"], state: q["state"], error: q["error"]) : nil
        case "help": return rest.isEmpty ? .help : nil
        case "contact": return rest.isEmpty ? .contact : nil
        case "how-we-grade": return rest.isEmpty ? .howWeGrade : nil
        default: return rest.isEmpty ? LegalPage(rawValue: first).map { .legal($0) } : nil
        }
    }

    private static func single<T>(_ rest: [String], _ read: (String) -> T?) -> T? {
        rest.count == 1 ? read(rest[0]) : nil
    }

    // MARK: Play

    private static func play(_ rest: [String], _ q: LinkQuery) -> AppRoute? {
        if rest.isEmpty { return hub(q) }
        if rest == ["online"] { return queue(q) }
        guard rest.count == 2 else { return nil }
        switch rest[0] {
        case "friend": return LinkRules.code(rest[1]).map { .challenge(code: $0) }
        case "legend":
            guard let slug = LinkRules.slug(rest[1]) else { return nil }
            let color: ColorChoice? = q["color"] == "w" ? .white : q["color"] == "b" ? .black : nil
            return .legendStart(slug: slug, entry: q.value("entry"), color: color)
        default: return nil
        }
    }

    private static func hub(_ q: LinkQuery, tab: PlayTab? = nil) -> AppRoute {
        let opponent = LinkRules.opponent(q["opponent"])
        return .play(PlayHubLink(
            tab: tab ?? q.value("tab") ?? (opponent == nil ? nil : .friend),
            position: LinkRules.slug(q["position"]), opening: LinkRules.slug(q["opening"]),
            timeControl: q["tc"].flatMap(TimeControl.init(link:)), color: q.value("color"),
            strength: q["strength"].flatMap(Int.init).flatMap(BotStrength.init(rawValue:)), friendStart: q.value("from"),
            friendRated: q.bool("rated"), onlinePosition: q.value("pos"), opponent: opponent))
    }

    /// The queue, or the hub's Online tab when the time control or a choice is not valid.
    private static func queue(_ q: LinkQuery) -> AppRoute {
        func choice<T: RawRepresentable>(_ key: String, _ fallback: T) -> T? where T.RawValue == String {
            (q[key] ?? "").isEmpty ? fallback : q.value(key)
        }
        guard let tc = q["tc"].flatMap(TimeControl.init(link:)), let pos = choice("pos", OnlinePosition.legend),
            let color = choice("color", ColorChoice.random)
        else { return .play(PlayHubLink(tab: .online)) }
        return .queue(QueueLink(timeControl: tc, position: pos, color: color))
    }

    // MARK: Tournaments

    private static func tournaments(_ first: String, _ rest: [String], _ q: LinkQuery) -> AppRoute? {
        let inviter = LinkRules.text(q["i"], 1...64)
        switch first {
        case "tournaments":
            if rest.isEmpty { return .tournaments(tab: q.value("tab"), selected: LinkRules.slug(q["t"])) }
            return single(rest, LinkRules.slug).map { .tournament(slug: $0) }
        case "join-tournament":
            return single(rest, LinkRules.code).map { .tournamentInvite(code: $0, inviter: inviter) }
        default:
            guard let slug = LinkRules.slug(rest.first) else { return nil }
            let code = LinkRules.code(q["c"])
            switch rest.dropFirst().first {
            case nil: return .tournament(slug: slug, view: q.value("view"), code: code)
            case "join" where rest.count == 2: return .tournamentJoin(slug: slug, code: code, inviter: inviter)
            case "results" where rest.count == 2: return .tournamentResults(slug: slug)
            default: return nil
            }
        }
    }

    // MARK: Train

    private static func train(_ rest: [String], _ q: LinkQuery) -> AppRoute? {
        switch rest.first {
        case nil: return .train
        case "bank" where rest.count == 1:
            return .mistakeBank(BankLink(
                view: q.value("view"), theme: LinkRules.theme(q["theme"]), phase: q.value("phase"), source: q.value("source")))
        case "bank" where rest == ["bank", "session"]: return .trainSession(bankSession(q))
        case "puzzles" where rest.count == 1:
            if let ref = LinkRules.ref(q["s"]) { return .trainSession(.resume(ref)) }
            return .trainSession(.puzzles(
                theme: LinkRules.theme(q["theme"]), count: LinkRules.int(q["n"], 1...10), picker: q.flag("pick"),
                source: q.value("source") ?? .nav))
        case "session" where rest.count == 2: return LinkRules.ref(rest[1]).map { .trainSession(.resume($0)) }
        case "session" where rest.count == 3 && rest[2] == "summary":
            return LinkRules.ref(rest[1]).map { .trainSummary(ref: $0, graded: LinkRules.int(q["n"], 0...40)) }
        case "weakness" where rest.count == 1: return .weaknessProfile
        case "weakness" where rest.count == 2: return LinkRules.slug(rest[1]).map { .weaknessDrill(pattern: $0) }
        default: return nil
        }
    }

    /// A port of `bankSpec()` in `apps/web/features/train/session-spec.ts`: the first of plan, card, cards, game and
    /// filter that is valid decides.
    private static func bankSession(_ q: LinkQuery) -> TrainSessionLink {
        if let ref = LinkRules.ref(q["s"]) { return .resume(ref) }
        if q.flag("plan") { return .daily }
        let from: SessionSource? = q.value("from")
        if let card = LinkRules.itemKey(q["card"]) { return .cards([card], source: from ?? .solveOne) }
        var cards: [String] = []
        for raw in (q["cards"] ?? "").split(separator: ",") {
            if let key = LinkRules.itemKey(raw.trimmingCharacters(in: .whitespaces)), !cards.contains(key) { cards.append(key) }
        }
        if !cards.isEmpty { return .cards(Array(cards.prefix(20)), source: from ?? .bank) }
        if let game = LinkRules.ref(q["game"]) { return .game(game, source: from ?? .reviewComplete) }
        let theme = LinkRules.theme(q["theme"])
        let phase: GamePhase? = q.value("phase")
        let source: BankSource? = q.value("source")
        let practice = q.flag("practice")
        guard theme != nil || phase != nil || source != nil || practice else { return .due(source: from ?? .hub) }
        return .filter(theme: theme, phase: phase, source: source, practice: practice, from: from ?? .bank)
    }

    // MARK: Learn

    private static func learn(_ first: String, _ rest: [String], _ q: LinkQuery) -> AppRoute? {
        switch (first, rest.count) {
        case ("legends", 0): return .legends
        case ("legends", 1): return rest[0] == "positions" ? .legendPositions : catalogueSlug(rest[0]).map { .legend(slug: $0) }
        case ("legends", 2): return rest[0] == "positions" ? catalogueSlug(rest[1]).map { .legendPosition(slug: $0) } : nil
        case ("openings", 0): return .openings
        case ("openings", 1): return catalogueSlug(rest[0]).map { .opening(slug: $0) }
        case ("openings", 2):
            let letter = rest[1].lowercased()
            return rest[0] == "eco" && LinkRules.matches(letter, "[a-e]") ? .openingsFamily(letter) : nil
        case ("learn", 0): return .legends
        case ("learn", 1):
            switch rest[0] {
            case "legends": return .legendsGuide
            case "openings": return .openingsGuide
            default: return nil
            }
        case ("learn", 2): return rest[0] == "lessons" ? LinkRules.slug(rest[1]).map { .lesson(slug: $0, from: q.value("from")) } : nil
        case ("learn", 3):
            if rest[0] == "lessons", rest[2] == "complete" { return LinkRules.slug(rest[1]).map { .lessonComplete(slug: $0) } }
            if rest[0] == "openings", rest[1] == "drill" { return LinkRules.slug(rest[2]).map { .openingDrill(slug: $0) } }
            return nil
        default: return nil
        }
    }

    /// A catalogue slug. Old addresses carry a database ref here; the web redirects those, so they stay with the browser.
    private static func catalogueSlug(_ v: String) -> String? {
        LinkRules.matches(v, "c[a-z0-9]{24}") ? nil : LinkRules.slug(v)
    }

    // MARK: Review and coach

    private static func gamesFilter(_ q: LinkQuery) -> GamesFilter {
        GamesFilter(
            search: LinkRules.text(q["q"], 2...40), results: q.set("result"), speeds: q.set("tc"),
            momentsOnly: ["1", "true", "yes", "on", "y", "enabled"].contains((q["moments"] ?? "").lowercased()),
            source: q.value("source"), tournament: LinkRules.slug(q["tournament"]?.lowercased()))
    }

    private static func review(_ rest: [String], _ q: LinkQuery) -> AppRoute? {
        guard let ref = LinkRules.ref(rest.first) else { return nil }
        guard rest.count <= 2 else { return nil }
        switch rest.dropFirst().first {
        case nil:
            return .review(ReviewLink(
                ref: ref, tab: q.value("tab"), ply: LinkRules.int(q["ply"], -1...9999),
                moment: LinkRules.int(q["m"], 1...3).map { $0 - 1 }, from: q.value("from")))
        case "complete": return .reviewComplete(ref: ref)
        case "share": return .reviewShare(ref: ref)
        case "legend": return .legendCompare(ref: ref, tab: q.value("tab"), ply: LinkRules.int(q["ply"], 0...9999))
        case "coach": return .coach(coachLink(ref, q))
        default: return nil
        }
    }

    private static func coachLink(_ ref: String?, _ q: LinkQuery) -> CoachLink {
        CoachLink(
            gameRef: ref, ply: ref == nil ? nil : LinkRules.int(q["ply"], 0...9999), explain: ref != nil && q.flag("explain"),
            question: LinkRules.text(q["q"], 1...CoachLink.maxQuestion), from: q.value("from"))
    }

    /// Exactly one source, as `PracticeQuery` demands.
    private static func practice(_ q: LinkQuery) -> AppRoute? {
        guard [q["game"], q["position"], q["fen"]].compactMap(\.self).count == 1 else { return nil }
        if let ref = LinkRules.ref(q["game"]) { return .practice(.game(ref: ref, ply: LinkRules.int(q["ply"], 0...1200))) }
        if let ref = LinkRules.ref(q["position"]) { return .practice(.position(ref)) }
        if let fen = LinkRules.text(q["fen"], 10...120) { return .practice(.fen(fen)) }
        return nil
    }

    // MARK: Profile and settings

    private static func profile(_ rest: [String], _ q: LinkQuery) -> AppRoute? {
        if rest.isEmpty { return .profile(tab: q.value("tab")) }
        if rest == ["edit"] { return .profileEdit }
        return single(rest, LinkRules.ref).map { .playerRef($0) }
    }

    private static func settings(_ rest: [String]) -> AppRoute? {
        if rest.isEmpty { return .settings() }
        if rest == ["membership"] { return .membership }
        return single(rest) { SettingsSection(rawValue: $0) }.map { .settings($0) }
    }
}
