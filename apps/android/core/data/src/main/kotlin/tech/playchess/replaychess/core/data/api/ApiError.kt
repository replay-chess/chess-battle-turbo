package tech.playchess.replaychess.core.data.api

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

/** Why a call failed. [code] and [reason] are open sets: always handle a value you do not know. */
data class ApiError(
    val code: String,
    /** The server's sentence. Safe to log, not made for people: screens have their own copy. */
    val message: String = "",
    /** HTTP status, or 0 when no answer came. */
    val status: Int = 0,
    /** Field name to message, for forms. */
    val fields: Map<String, String> = emptyMap(),
    val details: JsonObject? = null,
    val retryAfterSeconds: Int? = null,
    /** Show it as "Reference: …" where the specs ask for it. */
    val requestId: String? = null,
) {
    /** `details.reason`, such as `trial_available` on a 402. */
    val reason: String?
        get() = detail("reason")

    fun detail(name: String): String? =
        runCatching { details?.get(name)?.jsonPrimitive?.contentOrNull }.getOrNull()

    /** The request never got an answer: the server may or may not have done the work. */
    val isConnectionProblem: Boolean
        get() = code == ApiErrorCode.NETWORK || code == ApiErrorCode.TIMEOUT || code == ApiErrorCode.OFFLINE
}

class ApiException(val error: ApiError, cause: Throwable? = null) :
    Exception("${error.code} (${error.status}) ${error.requestId.orEmpty()}".trim(), cause)

/** `01` section 3.1, then the codes the app makes itself. */
object ApiErrorCode {
    const val INVALID_JSON = "invalid_json"
    const val VALIDATION_FAILED = "validation_failed"
    const val UNAUTHORIZED = "unauthorized"
    const val SUBSCRIPTION_REQUIRED = "subscription_required"
    const val PAYMENT_UPDATE_REQUIRED = "payment_update_required"
    const val FORBIDDEN = "forbidden"
    const val REVERIFICATION_REQUIRED = "reverification_required"
    const val NOT_FOUND = "not_found"
    const val CONFLICT = "conflict"
    const val ALREADY_SUBSCRIBED = "already_subscribed"
    const val IN_FLIGHT = "in_flight"
    const val GONE = "gone"
    const val PRECONDITION_FAILED = "precondition_failed"
    const val PAYLOAD_TOO_LARGE = "payload_too_large"
    const val IDEMPOTENCY_KEY_REUSED = "idempotency_key_reused"
    const val ILLEGAL_POSITION = "illegal_position"
    const val ILLEGAL_MOVES = "illegal_moves"
    const val RATE_LIMITED = "rate_limited"
    const val FAIR_USE_LIMIT = "fair_use_limit"
    const val INTERNAL = "internal"
    const val UPSTREAM_UNAVAILABLE = "upstream_unavailable"
    const val MAINTENANCE = "maintenance"
    const val NOT_CONFIGURED = "not_configured"
    const val UNAVAILABLE = "unavailable"

    /** 426: this version of the app is too old (ruling R10). */
    const val CLIENT_UPGRADE_REQUIRED = "client_upgrade_required"

    /** The connection failed. */
    const val NETWORK = "network"
    const val TIMEOUT = "timeout"

    /** The phone has no network: nothing was sent. */
    const val OFFLINE = "offline"

    /** The answer has a shape this version cannot read. */
    const val CONTRACT_MISMATCH = "contract_mismatch"
}
