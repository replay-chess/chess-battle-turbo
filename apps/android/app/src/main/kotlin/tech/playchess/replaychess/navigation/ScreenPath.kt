package tech.playchess.replaychess.navigation

import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.data.route.webPath

/**
 * The name of a screen for analytics: its web path without anything that names a person, a game or a search, such as
 * `/review/[ref]`. A screen without a web path gets one below `/app`.
 */
internal val AppRoute.screenPath: String
    get() {
        val path = webPath ?: return "/app/" + label.lowercase().replace(' ', '-')
        return path.substringBefore('?').substringBefore('#').split('/').joinToString("/") { part ->
            if (part.isEmpty() || part in FixedParts) part else "[ref]"
        }
    }

/** The words of our addresses. Whatever is not here is left out, so a new address can never give anything away. */
private val FixedParts = setOf(
    "home", "coach", "play", "online", "friend", "legend", "queue", "challenge", "new", "join", "s", "game", "tournaments", "t", "join-tournament", "results",
    "train", "bank", "weakness", "session", "summary", "puzzles", "openings", "learn", "legends", "positions", "position", "eco", "practice", "drill",
    "lessons", "review", "complete", "share", "compare", "r", "games", "analysis", "u", "p", "profile", "edit", "settings", "board",
    "pieces", "sounds", "training", "appearance", "notifications", "account", "connected", "membership", "pricing", "sign-in",
    "sign-up", "reset-password", "onboarding", "help", "contact", "how-we-grade", "privacy", "terms", "cookies", "licenses",
)
