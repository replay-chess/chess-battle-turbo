package tech.playchess.replaychess.feature.auth

import tech.playchess.replaychess.feature.auth.onboarding.LichessGateway
import tech.playchess.replaychess.feature.auth.signin.AuthGateway

/** Stand-ins for the services outside of the app. Only a debug build binds one, and it has them only in fixture mode. */
internal interface AuthDoubles {
    val auth: AuthGateway?
    val lichess: LichessGateway?
}
