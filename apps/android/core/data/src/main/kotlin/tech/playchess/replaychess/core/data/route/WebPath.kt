package tech.playchess.replaychess.core.data.route

/**
 * The web path of a route: for share links, for `returnTo`, and for state that outlives the app. [RouteParser] reads it
 * back. Null for screens that have no address on the web.
 */
val AppRoute.webPath: String?
    get() = when (this) {
        AppRoute.Home -> "/home"
        is AppRoute.Coach -> WebAddress.of("coach", query = listOf("q" to question, "from" to source))
        is AppRoute.Search -> null

        is AppRoute.Play -> WebAddress.of("play", query = setup.toQuery())
        is AppRoute.Queue -> WebAddress.of(
            "play",
            "online",
            query = listOf("tc" to clock.key, "color" to color?.key, "pos" to start?.key, "rated" to rated?.asFlag()),
        )
        is AppRoute.ChallengeShare -> WebAddress.of("play", "friend", code)
        is AppRoute.ChallengeInvite -> WebAddress.of("join", code)
        is AppRoute.LegendGame -> WebAddress.of(
            "play",
            "legend",
            positionSlug,
            query = listOf(
                "entry" to entry.key,
                "color" to when (color) {
                    ColorChoice.White -> "w"
                    ColorChoice.Black -> "b"
                    ColorChoice.Random, null -> null
                },
            ),
        )
        is AppRoute.Game -> WebAddress.of("game", ref)
        is AppRoute.SharedPosition -> WebAddress.of("s", code)
        is AppRoute.Tournaments ->
            WebAddress.of("tournaments", query = listOf("tab" to tab?.key, "t" to selected, "cancelled" to cancelled))
        is AppRoute.Tournament -> WebAddress.of("t", slug, query = listOf("view" to view?.key))
        is AppRoute.TournamentJoin -> WebAddress.of(
            "t",
            slug,
            "join",
            query = listOf("c" to inviteCode, "i" to inviter, "autojoin" to "1".takeIf { autoJoin }),
        )
        is AppRoute.TournamentInvite -> WebAddress.of("join-tournament", code, query = listOf("i" to inviter))
        is AppRoute.TournamentResults -> WebAddress.of("t", slug, "results", query = listOf("c" to inviteCode))

        AppRoute.Train -> "/train"
        is AppRoute.MistakeBank ->
            WebAddress.of("train", "bank", query = listOf("view" to view?.key) + filter.toQuery() + ("sel" to selected))
        is AppRoute.TrainSession -> start.webPath
        is AppRoute.SessionSummary -> WebAddress.of("train", "session", ref, "summary", query = listOf("n" to gradedHere))
        is AppRoute.WeaknessProfile -> when (val slug = drill) {
            null -> WebAddress.of("train", "weakness", query = listOf("tab" to tab?.key, "from" to source))
            else -> WebAddress.of("train", "weakness", slug, query = listOf("from" to source))
        }

        is AppRoute.Learn -> when (val at = section) {
            is LearnSection.Legends -> WebAddress.of("legends", query = listOf("q" to at.query, "era" to at.era?.key))
            is LearnSection.Positions ->
                WebAddress.of("legends", "positions", query = listOf("p" to at.selected, "t" to at.themes.csv()))
            is LearnSection.Openings -> when (val eco = at.eco) {
                null -> WebAddress.of("openings", query = listOf("q" to at.query))
                else -> WebAddress.of("openings", "eco", eco.toString(), query = listOf("q" to at.query))
            }
            LearnSection.LegendsGuide -> "/learn/legends"
            LearnSection.OpeningsGuide -> "/learn/openings"
        }
        is AppRoute.Legend -> WebAddress.of("legends", slug)
        is AppRoute.LegendPosition -> WebAddress.of("legends", "positions", slug)
        is AppRoute.Opening -> WebAddress.of("openings", slug)
        is AppRoute.OpeningDrill -> WebAddress.of("learn", "openings", "drill", slug)
        is AppRoute.Lesson -> WebAddress.of("learn", "lessons", slug, query = listOf("from" to source?.key))

        is AppRoute.Games -> WebAddress.of(
            "games",
            query = listOf(
                "q" to filter.query,
                "result" to filter.results.map { it.key }.csv(),
                "tc" to filter.speeds.map { it.key }.csv(),
                "moments" to "1".takeIf { filter.withMoments },
                "source" to filter.source?.key,
                "tournament" to filter.tournament,
            ),
        )
        is AppRoute.Review -> WebAddress.of(
            "review",
            ref,
            query = listOf("from" to source, "tab" to tab?.key, "ply" to ply, "m" to moment),
        )
        is AppRoute.ReviewComplete -> WebAddress.of("review", ref, "complete")
        is AppRoute.ReviewShare -> WebAddress.of("review", ref, "share")
        is AppRoute.SharedReview -> WebAddress.of("r", code)
        is AppRoute.LegendCompare -> WebAddress.of("review", ref, "legend", query = listOf("tab" to tab?.key, "ply" to ply))
        is AppRoute.ReviewCoach -> WebAddress.of(
            "review",
            ref,
            "coach",
            query = listOf("ply" to ply, "explain" to "1".takeIf { explain }, "q" to question, "from" to source),
        )
        is AppRoute.Practice -> WebAddress.of(
            "practice",
            query = when (val from = start) {
                is PracticeStart.Game -> listOf("game" to from.gameRef, "ply" to from.ply)
                is PracticeStart.Position -> listOf("position" to from.positionRef)
                is PracticeStart.Fen -> listOf("fen" to from.fen)
            } + ("from" to source),
        )

        is AppRoute.Profile -> WebAddress.of("profile", query = listOf("tab" to tab?.key, "pool" to pool?.key))
        is AppRoute.Player -> WebAddress.of("@$username", query = listOf("tab" to tab?.key, "pool" to pool?.key))
        is AppRoute.PlayerByRef -> WebAddress.of("profile", ref)
        AppRoute.ProfileEdit -> "/profile/edit"
        AppRoute.Settings -> "/settings"
        is AppRoute.SettingsDetail -> WebAddress.of("settings", section.key)
        AppRoute.AccountMenu, AppRoute.BlockedPlayers, AppRoute.PrivacyChoices, is AppRoute.Report,
        is AppRoute.NotFound, AppRoute.Offline, is AppRoute.NotificationPrompt,
        -> null
        is AppRoute.Paywall -> WebAddress.of(
            "pricing",
            query = listOf("reason" to reason.key.takeIf { reason != PaywallReason.Required }, "returnTo" to returnTo),
        )

        is AppRoute.SignIn -> WebAddress.of("sign-in", query = listOf("returnTo" to returnTo))
        is AppRoute.SignUp -> WebAddress.of("sign-up", query = listOf("returnTo" to returnTo))
        AppRoute.ResetPassword -> "/reset-password"
        is AppRoute.Onboarding -> when (val at = step) {
            null -> "/onboarding"
            else -> WebAddress.of("onboarding", at.key)
        }

        is AppRoute.Help -> WebAddress.of("help", fragment = anchor)
        is AppRoute.Contact -> WebAddress.of("contact", query = listOf("topic" to topic?.key, "ref" to reference))
        AppRoute.HowWeGrade -> "/how-we-grade"
        is AppRoute.Legal -> "/${document.key}"
    }

private val SessionStart.webPath: String?
    get() = when (this) {
        is SessionStart.Resume -> WebAddress.of("train", "session", sessionRef)
        is SessionStart.Daily -> bank("plan" to "1")
        is SessionStart.Cards -> when (cardRefs.size) {
            1 -> bank("card" to cardRefs.single(), "from" to source.key.takeIf { source != SessionSource.SolveOne })
            else -> bank("cards" to cardRefs.csv(), "from" to source.key.takeIf { source != SessionSource.Bank })
        }
        is SessionStart.Game -> bank("game" to gameRef, "from" to source.key.takeIf { source != SessionSource.ReviewComplete })
        is SessionStart.Bank -> {
            val usual = if (practice || !filter.isEmpty) SessionSource.Bank else SessionSource.Hub
            WebAddress.of(
                "train",
                "bank",
                "session",
                query = filter.toQuery() +
                    listOf("practice" to "1".takeIf { practice }, "from" to source.key.takeIf { source != usual }),
            )
        }
        is SessionStart.Puzzles -> WebAddress.of(
            "train",
            "puzzles",
            query = listOf(
                "theme" to theme,
                "n" to count,
                "pick" to "1".takeIf { pickTheme },
                "source" to source.key.takeIf { source != SessionSource.Nav },
            ),
        )
        // The web starts these with a button, not with an address.
        is SessionStart.Weakness, is SessionStart.Openings, is SessionStart.Again -> null
    }

private fun bank(vararg query: Pair<String, Any?>) = WebAddress.of("train", "bank", "session", query = query.toList())

private fun BankFilter.toQuery(): List<Pair<String, Any?>> =
    listOf("theme" to theme, "phase" to phase?.key, "source" to source?.key)

private fun PlaySetup.toQuery(): List<Pair<String, Any?>> = listOf(
    "tab" to tab?.key,
    "position" to position,
    "tc" to clock?.key,
    "color" to color?.key,
    "strength" to botStrength,
    "from" to friendStart?.key,
    "rated" to rated?.asFlag(),
    "pos" to onlineStart?.key,
    "opponent" to opponent,
    "opening" to opening,
    "src" to source,
)

private fun Boolean.asFlag() = if (this) "1" else "0"

private fun List<String>.csv(): String? = takeIf(List<String>::isNotEmpty)?.joinToString(",")
