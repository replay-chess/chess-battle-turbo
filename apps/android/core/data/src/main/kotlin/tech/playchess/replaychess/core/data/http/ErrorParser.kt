package tech.playchess.replaychess.core.data.http

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.RcJson

/** Reads the three kinds of failed answers (`01` section 3): the envelope, the old `{"error":"text"}`, and no JSON at all. */
internal object ErrorParser {
    fun parse(status: Int, body: String, requestId: String?, retryAfter: String?): ApiError {
        val seconds = retryAfter?.trim()?.toIntOrNull()
        return when (val error = (json(body) as? JsonObject)?.get("error")) {
            is JsonObject -> ApiError(
                code = error.text("code")?.takeIf(KNOWN::contains) ?: codeOf(status),
                message = error.text("message").orEmpty(),
                status = status,
                fields = (error["fields"] as? JsonObject).orEmpty()
                    .mapNotNull { (name, value) -> (value as? JsonPrimitive)?.contentOrNull?.let { name to it } }.toMap(),
                details = error["details"] as? JsonObject,
                retryAfterSeconds = (error["retryAfterSec"] as? JsonPrimitive)?.intOrNull ?: seconds,
                requestId = error.text("requestId") ?: requestId,
            )
            is JsonPrimitive -> ApiError(codeOf(status), error.contentOrNull.orEmpty(), status, retryAfterSeconds = seconds, requestId = requestId)
            // Not from our routes: a page of the web host.
            else -> ApiError(
                code = if (status == 404) ApiErrorCode.NOT_FOUND else if (status == 426) codeOf(status) else ApiErrorCode.INTERNAL,
                status = status,
                retryAfterSeconds = seconds,
                requestId = requestId,
            )
        }
    }

    private fun json(body: String): JsonElement? = runCatching { RcJson.parseToJsonElement(body) }.getOrNull()

    private fun JsonObject.text(name: String): String? = (get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** The code when the server gives none, or one from the future. */
    fun codeOf(status: Int): String = when (status) {
        400 -> ApiErrorCode.VALIDATION_FAILED
        401 -> ApiErrorCode.UNAUTHORIZED
        402 -> ApiErrorCode.SUBSCRIPTION_REQUIRED
        403 -> ApiErrorCode.FORBIDDEN
        404 -> ApiErrorCode.NOT_FOUND
        409 -> ApiErrorCode.CONFLICT
        410 -> ApiErrorCode.GONE
        412 -> ApiErrorCode.PRECONDITION_FAILED
        413 -> ApiErrorCode.PAYLOAD_TOO_LARGE
        422 -> ApiErrorCode.VALIDATION_FAILED
        426 -> ApiErrorCode.CLIENT_UPGRADE_REQUIRED
        429 -> ApiErrorCode.RATE_LIMITED
        502 -> ApiErrorCode.UPSTREAM_UNAVAILABLE
        503, 504 -> ApiErrorCode.UNAVAILABLE
        else -> ApiErrorCode.INTERNAL
    }

    private val KNOWN = with(ApiErrorCode) {
        setOf(
            INVALID_JSON, VALIDATION_FAILED, UNAUTHORIZED, SUBSCRIPTION_REQUIRED, PAYMENT_UPDATE_REQUIRED, FORBIDDEN,
            REVERIFICATION_REQUIRED, NOT_FOUND, CONFLICT, ALREADY_SUBSCRIBED, IN_FLIGHT, GONE, PRECONDITION_FAILED,
            PAYLOAD_TOO_LARGE, IDEMPOTENCY_KEY_REUSED, ILLEGAL_POSITION, ILLEGAL_MOVES, RATE_LIMITED, FAIR_USE_LIMIT, INTERNAL,
            UPSTREAM_UNAVAILABLE, MAINTENANCE, NOT_CONFIGURED, UNAVAILABLE, CLIENT_UPGRADE_REQUIRED,
        )
    }
}
