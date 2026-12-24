package tech.playchess.replaychess.core.data.service

/** What differs between the builds of the app. Filled from `BuildConfig` by `:app`. */
data class AppConfig(
    /** Origin of the API and of web links, without a slash at the end. */
    val siteOrigin: String,
    /** Origin of the socket, `wss://…`. */
    val socketOrigin: String,
    /** Public by design. The secret key never belongs in an app. */
    val clerkPublishableKey: String,
    /** `dev` or `production`: the tag for telemetry. */
    val environment: String,
    val versionName: String,
    val versionCode: Int,
    /** False hides every price and every buy button (ruling R11). */
    val storePurchases: Boolean,
    /** Where the API answers. Another one than [siteOrigin] only in a debug start against the local server. */
    val apiOrigin: String = siteOrigin,
) {
    /** Value of the `x-rc-client` header (ruling R10). */
    val clientHeader: String get() = "android/$versionName ($versionCode)"
}

/** How this start of the app was asked to behave. Always empty in a release build. */
class LaunchOptions {
    /** Name of a scenario in `packages/native-fixtures`: answers come from files and nothing goes to a server. */
    @Volatile
    var fixtures: String? = null

    /** Name of a socket script of that scenario that starts by itself, such as `live-middlegame`. */
    @Volatile
    var socketScript: String? = null

    /** Origin of another API server for this start, such as the local one (`docs/native/BACKEND.md` section 1). */
    @Volatile
    var apiOrigin: String? = null

    /** How the store of a scenario behaves, such as `pending` or `failed`. Null: it sells everything, with a trial. */
    @Volatile
    var store: String? = null

    /** The time at which every scenario plays: the server's clock stands still there. Null with a real server. */
    val frozenNow: Long? get() = if (fixtures == null) null else FIXTURE_TIME

    private companion object {
        /** 2026-12-24T18:30:00Z. */
        const val FIXTURE_TIME = 1_798_137_000_000L
    }
}
