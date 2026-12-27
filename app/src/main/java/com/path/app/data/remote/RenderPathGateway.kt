package com.path.app.data.remote

import com.path.app.BuildConfig
import com.path.app.data.local.MobileTokenBundle
import com.path.app.domain.model.*
import com.path.app.domain.repository.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

sealed interface RemoteAuthResponse {
    data class Authenticated(
        val user: UserProfile,
        val token: String?,
        val refreshToken: String? = null,
        val tokenBundle: MobileTokenBundle? = null,
    ) : RemoteAuthResponse
    data class Rejected(val message: String, val statusCode: Int? = null) : RemoteAuthResponse
    data class Unreachable(val reason: String) : RemoteAuthResponse
}

sealed interface MobileRefreshResponse {
    data class Refreshed(val user: UserProfile, val tokens: MobileTokenBundle) : MobileRefreshResponse
    data class Revoked(val message: String) : MobileRefreshResponse
    data class Unreachable(val reason: String) : MobileRefreshResponse
}

/**
 * HTTPS gateway targeting the existing Render backend (https://path8.onrender.com)
 * using exact routes verified from server route files:
 * - P1 Lazy Dual-Verify login via /api/auth/mobile/login (fallback /api/auth/login)
 * - Registration via /api/auth/mobile/register (fallback /api/auth/register)
 * - Token refresh/logout, password reset, VOLT chat, SmartMark analysis & files, sync ping.
 * Never requests, caches, or exposes legacy password hashes or salts.
 */
class RenderPathGateway(
    private val baseUrl: String = BuildConfig.PATH_RENDER_API_BASE.trimEnd('/'),
    private val voltBaseUrl: String = BuildConfig.PATH_AUTH_BROKER_BASE.trim().trimEnd('/'),
) : CloudSyncAdapter, VoltAiEngine, SmartMarkAiEngine {

    private val json = Json { ignoreUnknownKeys = true }
    private val mediaJson = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(7, TimeUnit.SECONDS)
        .readTimeout(18, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()
    private val voltClient = client.newBuilder()
        .readTimeout(45, TimeUnit.SECONDS)
        .build()

    override val backendName: String = "Render ($baseUrl)"
    override val providerName: String = "Path11 VOLT AI Gateway"
    override val isConfigured: Boolean = baseUrl.startsWith("https://")
    internal val configuredVoltBaseUrl: String get() = voltBaseUrl

    override suspend fun ping(): Boolean = healthCheck()

    suspend fun healthCheck(): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url("$baseUrl/api/health").get().build()
            client.newCall(req).execute().use { it.isSuccessful }
        }.getOrDefault(false)
    }

    suspend fun checkUsernameAvailable(username: String): PathResult<Boolean> = withContext(Dispatchers.IO) {
        runCatching {
            val encoded = URLEncoder.encode(username.trim(), "UTF-8")
            val req = Request.Builder().url("$baseUrl/api/auth/check-username?username=$encoded").get().build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use PathResult.Error("Could not check username availability.")
                val obj = json.parseToJsonElement(resp.body?.string().orEmpty()).jsonObject
                PathResult.Success(obj["available"]?.jsonPrimitive?.booleanOrNull == true)
            }
        }.getOrElse { PathResult.Error("Render backend unreachable.", isOffline = true) }
    }

    suspend fun login(username: String, password: String, deviceId: String = "android"): RemoteAuthResponse =
        withContext(Dispatchers.IO) {
            val mobilePayload = buildJsonObject {
                put("username", username.trim())
                put("password", password)
                put("deviceId", deviceId)
                put("platform", "android")
            }.toString()
            val primary = postAuth("$baseUrl/api/auth/mobile/login", mobilePayload)
            if (primary is RemoteAuthResponse.Rejected && primary.message.contains("Cannot POST", ignoreCase = true)) {
                val webPayload = buildJsonObject {
                    put("username", username.trim())
                    put("password", password)
                }.toString()
                return@withContext postAuth("$baseUrl/api/auth/login", webPayload)
            }
            primary
        }

    suspend fun signup(
        username: String,
        email: String?,
        fullName: String,
        password: String,
        deviceId: String = "android",
    ): RemoteAuthResponse = withContext(Dispatchers.IO) {
        val mobilePayload = buildSignupPayload(
            username = username,
            recoveryEmail = email,
            fullName = fullName,
            password = password,
            deviceId = deviceId,
            includeDeviceFields = true,
        )
        val primary = postAuth("$baseUrl/api/auth/mobile/register", mobilePayload)
        if (primary is RemoteAuthResponse.Rejected && primary.message.contains("Cannot POST", ignoreCase = true)) {
            val webPayload = buildSignupPayload(
                username = username,
                recoveryEmail = email,
                fullName = fullName,
                password = password,
                deviceId = deviceId,
                includeDeviceFields = false,
            )
            return@withContext postAuth("$baseUrl/api/auth/register", webPayload)
        }
        primary
    }

    internal fun buildSignupPayload(
        username: String,
        recoveryEmail: String?,
        fullName: String,
        password: String,
        deviceId: String = "android",
        includeDeviceFields: Boolean = true,
    ): String = buildJsonObject {
        val cleanUser = username.trim()
        val cleanEmail = recoveryEmail?.trim().orEmpty()
        val cleanName = fullName.trim()
        put("username", cleanUser)
        // Single-field native registration: mirror password into confirmPassword so
        // server/mobileAuth.ts and server.ts do not reject with "Passwords do not match."
        put("password", password)
        put("confirmPassword", password)
        if (cleanName.isNotEmpty()) {
            put("fullName", cleanName)
            put("displayName", cleanName)
        }
        // recoveryEmail is strictly optional — only transmit when non-blank
        if (cleanEmail.isNotEmpty()) {
            put("recoveryEmail", cleanEmail)
        }
        if (includeDeviceFields) {
            put("deviceId", deviceId)
            put("deviceLabel", "Android (PATH)")
            put("platform", "android")
        }
    }.toString()

    suspend fun refreshMobileSession(
        refreshToken: String,
        deviceLabel: String = "Android (PATH)",
    ): MobileRefreshResponse = withContext(Dispatchers.IO) {
        if (refreshToken.isBlank()) {
            return@withContext MobileRefreshResponse.Revoked("Your session has expired. Please sign in again.")
        }
        runCatching {
            val payload = buildJsonObject {
                put("refreshToken", refreshToken)
                put("deviceLabel", deviceLabel)
            }.toString()
            val req = Request.Builder()
                .url("$baseUrl/api/auth/mobile/refresh")
                .post(payload.toRequestBody(mediaJson))
                .build()
            client.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                when {
                    resp.isSuccessful -> {
                        val obj = json.parseToJsonElement(body).jsonObject
                        val userObj = obj["user"]?.jsonObject
                            ?: return@use MobileRefreshResponse.Revoked("Invalid session refresh response.")
                        val bundle = parseTokenBundle(obj)
                            ?: return@use MobileRefreshResponse.Revoked("Session refresh returned incomplete credentials.")
                        MobileRefreshResponse.Refreshed(parsePublicUser(userObj), bundle)
                    }
                    resp.code == 401 || resp.code == 403 -> {
                        MobileRefreshResponse.Revoked(
                            sanitizeAuthMessage(extractError(body, "Your session has expired. Please sign in again."), refreshToken)
                        )
                    }
                    else -> {
                        MobileRefreshResponse.Unreachable("Session refresh temporarily unavailable (HTTP ${resp.code}).")
                    }
                }
            }
        }.getOrElse {
            MobileRefreshResponse.Unreachable("Unable to reach server to refresh session.")
        }
    }

    suspend fun logout(sessionToken: String?, refreshToken: String? = null) = withContext(Dispatchers.IO) {
        if (sessionToken.isNullOrBlank() && refreshToken.isNullOrBlank()) return@withContext
        runCatching {
            val payload = buildJsonObject {
                if (!refreshToken.isNullOrBlank()) {
                    put("refreshToken", refreshToken)
                }
            }.toString()
            val builder = Request.Builder()
                .url("$baseUrl/api/auth/mobile/logout")
                .post(payload.toRequestBody(mediaJson))
            if (!sessionToken.isNullOrBlank()) {
                builder.header("Authorization", "Bearer $sessionToken")
            }
            client.newCall(builder.build()).execute().close()
        }
    }

    suspend fun fetchCurrentUser(sessionToken: String): RemoteAuthResponse = withContext(Dispatchers.IO) {
        if (sessionToken.isBlank()) return@withContext RemoteAuthResponse.Rejected("Missing session token.", statusCode = 401)
        runCatching {
            val req = Request.Builder()
                .url("$baseUrl/api/auth/me")
                .header("Authorization", "Bearer $sessionToken")
                .get()
                .build()
            client.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    return@use RemoteAuthResponse.Rejected(
                        message = sanitizeAuthMessage(extractError(body, "Session expired or invalid."), sessionToken),
                        statusCode = resp.code,
                    )
                }
                val obj = json.parseToJsonElement(body).jsonObject
                val userEl = obj["user"]
                val userObj = userEl?.takeUnless { it is JsonNull }?.jsonObject
                    ?: return@use RemoteAuthResponse.Rejected("No authenticated user returned.", statusCode = resp.code)
                RemoteAuthResponse.Authenticated(parsePublicUser(userObj), sessionToken)
            }
        }.getOrElse {
            RemoteAuthResponse.Unreachable("Render backend unreachable.")
        }
    }

    suspend fun updateOnboardingLanguage(sessionToken: String, language: AppLanguage): RemoteAuthResponse =
        patchAccount(
            path = "/api/account/personalization/language",
            sessionToken = sessionToken,
            payload = buildJsonObject { put("language", language.name.lowercase()) }.toString(),
        )

    suspend fun updateUserRole(sessionToken: String, role: UserRole): RemoteAuthResponse =
        patchAccount(
            path = "/api/account/user-type",
            sessionToken = sessionToken,
            payload = buildJsonObject { put("userType", role.name.lowercase()) }.toString(),
        )

    suspend fun updateGoals(sessionToken: String, goals: List<String>): RemoteAuthResponse {
        val validGoals = goals.map { it.trim() }.filter { it in VALID_GOAL_IDS }.distinct()
        if (validGoals.isEmpty()) {
            return RemoteAuthResponse.Rejected("Please select at least one valid goal.")
        }
        return patchAccount(
            path = "/api/account/personalization/goals",
            sessionToken = sessionToken,
            payload = buildJsonObject {
                putJsonArray("goals") { validGoals.forEach { add(it) } }
            }.toString(),
        )
    }

    suspend fun updateDiscoverySource(sessionToken: String, source: String): RemoteAuthResponse =
        patchAccount(
            path = "/api/account/personalization/discovery-source",
            sessionToken = sessionToken,
            payload = buildJsonObject {
                put("discoverySource", toServerDiscoverySource(source))
            }.toString(),
        )

    suspend fun updateScreenTimeEstimate(sessionToken: String, guessMinutes: Int): RemoteAuthResponse =
        patchAccount(
            path = "/api/account/personalization/estimate",
            sessionToken = sessionToken,
            payload = buildJsonObject {
                put("estimatedScreenTimeMinutes", normalizeScreenTimeEstimate(guessMinutes))
            }.toString(),
        )

    suspend fun updateScreenTimeResult(
        sessionToken: String,
        permissionStatus: String?,
        actualMinutes: Int?,
        period: String?,
        complete: Boolean,
    ): RemoteAuthResponse {
        val normalizedStatus = normalizePermissionStatus(permissionStatus, actualMinutes)
        return patchAccount(
            path = "/api/account/personalization/screen-time",
            sessionToken = sessionToken,
            payload = buildJsonObject {
                put("permissionStatus", normalizedStatus)
                put("complete", complete)
                if (normalizedStatus == "granted" && actualMinutes != null) {
                    put("actualScreenTimeMinutes", actualMinutes.coerceIn(0, 1440))
                    put("period", period?.trim().takeUnless { it.isNullOrEmpty() }?.take(64) ?: "Previous 7 days")
                }
            }.toString(),
        )
    }

    suspend fun requestPasswordReset(emailOrUsername: String): PathResult<String> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = buildJsonObject {
                put("identifier", emailOrUsername.trim())
                put("email", emailOrUsername.trim())
            }.toString()
            val req = Request.Builder()
                .url("$baseUrl/api/auth/forgot-password")
                .post(payload.toRequestBody(mediaJson))
                .build()
            client.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    PathResult.Success("Password reset request sent to the Render backend.")
                } else {
                    val err = extractError(resp.body?.string().orEmpty(), "Could not start password reset.")
                    PathResult.Error(err)
                }
            }
        }.getOrElse {
            PathResult.Error("Render backend unreachable. Connect to the internet to send a password reset email.", isOffline = true)
        }
    }

    override suspend fun pushMutation(receipt: OfflineSyncReceipt, sessionToken: String?): PathResult<String> =
        withContext(Dispatchers.IO) {
            if (sessionToken.isNullOrBlank()) {
                return@withContext PathResult.Error("Sign in online to synchronize pending changes.", isOffline = true)
            }
            if (!healthCheck()) {
                return@withContext PathResult.Error("Render backend unreachable.", isOffline = true)
            }
            PathResult.Success("Backend reachable for ${receipt.entityType}:${receipt.action}")
        }

    override suspend fun pullSnapshotHint(sessionToken: String?): PathResult<Int> = withContext(Dispatchers.IO) {
        if (sessionToken.isNullOrBlank()) return@withContext PathResult.Error("Not signed in online.", isOffline = true)
        runCatching {
            val req = Request.Builder()
                .url("$baseUrl/api/notifications/unread-count")
                .header("Authorization", "Bearer $sessionToken")
                .get()
                .build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use PathResult.Error("Session expired or unauthorized.")
                val obj = json.parseToJsonElement(resp.body?.string().orEmpty()).jsonObject
                val count = obj["unreadCount"]?.jsonPrimitive?.intOrNull ?: obj["count"]?.jsonPrimitive?.intOrNull ?: 0
                PathResult.Success(count)
            }
        }.getOrElse { PathResult.Error("Render backend unreachable.", isOffline = true) }
    }

    override suspend fun generateReply(request: VoltAiRequest, sessionToken: String?): AiOutcome<VoltAiReply> =
        withContext(Dispatchers.IO) {
            if (sessionToken.isNullOrBlank()) {
                return@withContext AiOutcome.Unavailable(
                    when (request.language) {
                        AppLanguage.AR -> "سجّل الدخول إلى PATH لاستخدام ردود AI VOLT المباشرة."
                        AppLanguage.FR -> "Connectez-vous à PATH pour utiliser les réponses en direct d'AI VOLT."
                        AppLanguage.EN -> "Sign in to PATH to use live AI VOLT replies."
                    }
                )
            }
            val isAllowedVoltHost = voltBaseUrl.startsWith("https://") ||
                voltBaseUrl.startsWith("http://127.0.0.1") ||
                voltBaseUrl.startsWith("http://10.0.2.2")
            if (!isAllowedVoltHost) {
                return@withContext AiOutcome.Unavailable(
                    "VOLT backend URL is not configured securely."
                )
            }
            val start = System.currentTimeMillis()
            runCatching {
                val trimmedHistory = request.trimmedHistory()
                val payload = buildJsonObject {
                    put("message", request.userMessage)
                    put("language", request.language.name.lowercase())
                    if (trimmedHistory.isNotEmpty()) {
                        putJsonArray("history") {
                            trimmedHistory.forEach { msg ->
                                addJsonObject {
                                    put("role", if (msg.role == "assistant") "assistant" else "user")
                                    put("content", msg.content)
                                }
                            }
                        }
                    }
                    request.contextJson?.takeIf { it.isNotBlank() }?.let { ctxStr ->
                        runCatching { json.parseToJsonElement(ctxStr) }.getOrNull()?.let { parsedCtx ->
                            put("context", parsedCtx)
                        }
                    }
                    request.attachment?.let { att ->
                        put("attachmentName", att.fileName)
                        put("attachmentText", request.attachmentText.orEmpty().take(PathConstants.MAX_EXTRACTED_TEXT_CHARS))
                    }
                }.toString()
                val req = Request.Builder()
                    .url("${voltBaseUrl.trim().trimEnd('/')}/api/volt/chat")
                    .header("Authorization", "Bearer $sessionToken")
                    .post(payload.toRequestBody(mediaJson))
                    .build()
                voltClient.newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        val fallbackErr = "VOLT backend returned HTTP ${resp.code}."
                        val err = extractError(body, fallbackErr)
                        val errorCode = extractErrorCode(body)
                        val requestId = extractRequestId(body)
                        return@use when {
                            resp.code == 401 -> AiOutcome.Error(
                                message = formatVoltAuthError(request.language, isForbidden = false),
                                errorKind = VoltErrorKind.AUTH_REQUIRED,
                                requestId = requestId,
                            )
                            resp.code == 403 -> AiOutcome.Error(
                                message = formatVoltAuthError(request.language, isForbidden = true),
                                errorKind = VoltErrorKind.FORBIDDEN,
                                requestId = requestId,
                            )
                            resp.code == 404 -> AiOutcome.Error(
                                message = formatVoltNotFoundError(request.language),
                                errorKind = VoltErrorKind.NOT_FOUND,
                                requestId = requestId,
                            )
                            resp.code == 429 && errorCode == "REQUEST_IN_FLIGHT" -> AiOutcome.Error(
                                message = formatVoltInFlightError(request.language),
                                errorKind = VoltErrorKind.REQUEST_IN_FLIGHT,
                                requestId = requestId,
                            )
                            resp.code == 429 -> {
                                val retryAfterSec = resp.header("Retry-After")?.trim()?.toIntOrNull()?.takeIf { it > 0 }
                                AiOutcome.Error(
                                    message = formatVoltQuotaError(request.language, retryAfterSec),
                                    errorKind = VoltErrorKind.RATE_LIMITED,
                                    requestId = requestId,
                                )
                            }
                            resp.code == 400 -> AiOutcome.Error(
                                message = err,
                                errorKind = mapVoltErrorKind(errorCode, resp.code),
                                requestId = requestId,
                            )
                            resp.code in setOf(502, 503, 504) -> AiOutcome.Unavailable(
                                reason = err,
                                errorKind = mapVoltErrorKind(errorCode, resp.code),
                                requestId = requestId,
                            )
                            else -> AiOutcome.Error(
                                message = err,
                                errorKind = mapVoltErrorKind(errorCode, resp.code),
                                requestId = requestId,
                            )
                        }
                    }
                    val obj = json.parseToJsonElement(body).jsonObject
                    val assistantObj = obj["assistantMessage"]?.takeUnless { it is JsonNull }?.jsonObject
                    val rawReplyText = assistantObj?.get("content")?.jsonPrimitive?.contentOrNull
                        ?: obj["reply"]?.jsonPrimitive?.contentOrNull
                        ?: obj["message"]?.jsonObject?.get("content")?.jsonPrimitive?.contentOrNull
                        ?: obj["content"]?.jsonPrimitive?.contentOrNull
                        ?: return@use AiOutcome.Error(
                            message = when (request.language) {
                                AppLanguage.AR -> "أعاد خادم AI VOLT رداً فارغاً."
                                AppLanguage.FR -> "Le serveur AI VOLT a renvoyé une réponse vide."
                                AppLanguage.EN -> "Empty reply from VOLT backend."
                            },
                            errorKind = VoltErrorKind.EMPTY_RESPONSE,
                        )
                    val pendingObj = assistantObj?.get("action")?.takeUnless { it is JsonNull }?.let { it as? JsonObject }
                        ?: obj["pendingAction"]?.takeUnless { it is JsonNull }?.let { it as? JsonObject }
                    val pending = pendingObj?.let { p ->
                        val rawType = (p["actionType"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                        if (rawType.isEmpty()) return@let null
                        val payloadHash = (p["payloadHash"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                        val serverActionId = (p["id"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                            ?: (p["actionId"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                        if (payloadHash != null && serverActionId == null) {
                            return@use AiOutcome.Unavailable(
                                reason = when (request.language) {
                                    AppLanguage.AR -> "وصلت استجابة غير مكتملة من خادم AI VOLT (معرّف الإجراء مفقود). يرجى المحاولة مرة أخرى."
                                    AppLanguage.FR -> "Réponse incomplète du serveur AI VOLT (identifiant d'action manquant). Veuillez réessayer."
                                    AppLanguage.EN -> "Received an incomplete pending action from the VOLT backend (missing action ID). Please try again."
                                },
                                errorKind = VoltErrorKind.MALFORMED_OUTPUT,
                            )
                        }
                        val expiresAtMs = (p["expiresAtMs"] as? JsonPrimitive)?.longOrNull
                        val serverStatus = (p["status"] as? JsonPrimitive)?.contentOrNull?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
                        val titleText = (p["title"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                        val paramsJsonText = when (val rawParams = p["paramsJson"]) {
                            is JsonObject -> rawParams.toString()
                            is JsonPrimitive -> rawParams.contentOrNull?.takeIf { it.isNotBlank() }
                            else -> null
                        } ?: titleText ?: "{}"
                        VoltPendingAction(
                            id = serverActionId ?: "vact_srv",
                            actionType = rawType,
                            summary = (p["summary"] as? JsonPrimitive)?.contentOrNull
                                ?: titleText
                                ?: when (request.language) {
                                    AppLanguage.AR -> "تطبيق التغيير المقترح"
                                    AppLanguage.FR -> "Appliquer la modification proposée"
                                    AppLanguage.EN -> "Apply suggested change"
                                },
                            paramsJson = paramsJsonText,
                            sensitive = (p["sensitive"] as? JsonPrimitive)?.booleanOrNull ?: false,
                            consumesQuota = (p["consumesQuota"] as? JsonPrimitive)?.booleanOrNull ?: true,
                            payloadHash = payloadHash,
                            expiresAtMs = expiresAtMs,
                            serverStatus = serverStatus ?: if (payloadHash != null) "pending" else null,
                            serverManaged = payloadHash != null,
                        )
                    }
                    // Client-side defense-in-depth: never display a misleading "Confirm" prompt without a real pending action object.
                    val replyText = if (pending == null && looksLikeFakeConfirmation(rawReplyText)) {
                        when (request.language) {
                            AppLanguage.AR -> "لم يتم إنشاء بطاقة إجراء معلقة لهذا الطلب، لذا لا يوجد شيء جاهز للتأكيد بعد. يرجى توضيح التغيير المطلوب."
                            AppLanguage.FR -> "Aucune action en attente n'a été créée pour cette demande, rien n'est donc prêt à confirmer. Précisez la modification souhaitée."
                            AppLanguage.EN -> "No pending action card was created for this request, so nothing is ready to confirm yet. Please clarify the exact change you want."
                        }
                    } else {
                        rawReplyText
                    }
                    val quotaObj = obj["actionQuota"]?.takeUnless { it is JsonNull }?.jsonObject
                    val serverDate = quotaObj?.get("date")?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
                    val serverUsed = quotaObj?.get("used")?.jsonPrimitive?.intOrNull
                    val mood = parseVoltMood(
                        raw = assistantObj?.get("mood")?.jsonPrimitive?.contentOrNull,
                        hasPending = pending != null,
                    )
                    AiOutcome.Success(
                        data = VoltAiReply(
                            text = replyText,
                            mood = mood,
                            pendingAction = pending,
                            latencyMs = System.currentTimeMillis() - start,
                            serverActionDate = serverDate,
                            serverActionsUsedToday = serverUsed,
                        ),
                        modelId = obj["model"]?.jsonPrimitive?.contentOrNull ?: request.preferredModelId,
                        provider = "render",
                    )
                }
            }.getOrElse { ex ->
                val isTimeout = ex is java.net.SocketTimeoutException
                val isMalformed = ex is kotlinx.serialization.SerializationException || ex is IllegalArgumentException
                AiOutcome.Unavailable(
                    reason = when {
                        isTimeout -> when (request.language) {
                            AppLanguage.AR -> "انتهت مهلة انتظار رد Gemini. يرجى المحاولة مرة أخرى."
                            AppLanguage.FR -> "Délai dépassé en attendant Gemini. Veuillez réessayer."
                            AppLanguage.EN -> "VOLT timed out waiting for Gemini. Please try again."
                        }
                        isMalformed -> when (request.language) {
                            AppLanguage.AR -> "وصلت استجابة غير صالحة من خادم AI VOLT. يرجى المحاولة مرة أخرى."
                            AppLanguage.FR -> "Réponse invalide reçue du serveur AI VOLT. Veuillez réessayer."
                            AppLanguage.EN -> "Received a malformed response from the VOLT backend. Please try again."
                        }
                        else -> when (request.language) {
                            AppLanguage.AR -> "تعذر الاتصال بخادم AI VOLT حالياً. يرجى المحاولة مرة أخرى بعد قليل."
                            AppLanguage.FR -> "Serveur AI VOLT inaccessible pour le moment. Veuillez réessayer."
                            AppLanguage.EN -> "VOLT backend unreachable (${ex.message ?: "network error"}). Please try again shortly."
                        }
                    },
                    errorKind = when {
                        isTimeout -> VoltErrorKind.TIMEOUT
                        isMalformed -> VoltErrorKind.MALFORMED_OUTPUT
                        else -> VoltErrorKind.NETWORK
                    },
                )
            }
        }

    override suspend fun evaluateSubmission(
        request: SmartMarkAiRequest,
        sessionToken: String?,
    ): AiOutcome<SmartMarkAiDraft> = withContext(Dispatchers.IO) {
        if (sessionToken.isNullOrBlank()) {
            return@withContext AiOutcome.Unavailable(
                "Sign in online to run SmartMark AI grading on Render, or accept Firebase Spark for Firebase AI Logic."
            )
        }
        val start = System.currentTimeMillis()
        runCatching {
            val payload = buildJsonObject {
                put("studentId", request.submission.studentId)
                put("submissionId", request.submission.id)
                put("extractedText", request.extractedSubmissionText.take(PathConstants.MAX_EXTRACTED_TEXT_CHARS))
                put("language", request.language.name.lowercase())
            }.toString()
            val req = Request.Builder()
                .url("$baseUrl/api/smartmark/assignments/${request.assignment.id}/submit")
                .header("Authorization", "Bearer $sessionToken")
                .post(payload.toRequestBody(mediaJson))
                .build()
            client.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val err = extractError(body, "SmartMark backend returned HTTP ${resp.code}.")
                    return@use if (resp.code == 503 || resp.code == 502) AiOutcome.Unavailable(err) else AiOutcome.Error(err)
                }
                val obj = json.parseToJsonElement(body).jsonObject
                val resultsArr = obj["questionResults"]?.jsonArray ?: JsonArray(emptyList())
                val qResults = resultsArr.mapNotNull { el ->
                    val q = el.jsonObject
                    SmartMarkQuestionResult(
                        questionId = q["questionId"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null,
                        studentAnswer = q["studentAnswer"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        aiSuggestedMarks = q["aiSuggestedMarks"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
                        finalMarks = q["finalMarks"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
                        maxMarks = q["maxMarks"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
                        feedback = q["feedback"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    )
                }
                val total = obj["aiTotalMarks"]?.jsonPrimitive?.doubleOrNull ?: qResults.sumOf { it.aiSuggestedMarks }
                AiOutcome.Success(
                    data = SmartMarkAiDraft(
                        questionResults = qResults,
                        totalSuggestedMarks = total,
                        teacherSummaryNote = obj["teacherNote"]?.jsonPrimitive?.contentOrNull ?: "AI draft ready for teacher review.",
                        latencyMs = System.currentTimeMillis() - start,
                    ),
                    modelId = obj["model"]?.jsonPrimitive?.contentOrNull ?: request.preferredModelId,
                    provider = "render",
                )
            }
        }.getOrElse { ex ->
            AiOutcome.Unavailable("SmartMark AI backend unreachable (${ex.message ?: "timeout"}). No fake grade was generated.")
        }
    }

    suspend fun fetchWeeklyParentReport(sessionToken: String?): PathResult<ParentWeeklyReportRecord> =
        withContext(Dispatchers.IO) {
            if (sessionToken.isNullOrBlank()) return@withContext PathResult.Error("Offline — showing local weekly report.", isOffline = true)
            runCatching {
                val req = Request.Builder()
                    .url("$baseUrl/api/parent/reports/weekly")
                    .header("Authorization", "Bearer $sessionToken")
                    .get()
                    .build()
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use PathResult.Error("Weekly report endpoint returned HTTP ${resp.code}.")
                    val obj = json.parseToJsonElement(resp.body?.string().orEmpty()).jsonObject
                    val report = ParentWeeklyReportRecord(
                        id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "pwr_remote",
                        studentId = obj["studentId"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        weekStartDate = obj["weekStartDate"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        weekEndDate = obj["weekEndDate"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        totalFocusMinutes = obj["totalFocusMinutes"]?.jsonPrimitive?.intOrNull ?: 0,
                        requiredCompletionPercent = obj["requiredCompletionPercent"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
                        averageMarkPercent = obj["averageMarkPercent"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
                        lowMarkCount = obj["lowMarkCount"]?.jsonPrimitive?.intOrNull ?: 0,
                        summaryText = obj["summaryText"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    )
                    PathResult.Success(report)
                }
            }.getOrElse { PathResult.Error("Render backend unreachable.", isOffline = true) }
        }

    fun smartMarkFileUrl(fileId: String): String = "$baseUrl/api/smartmark/files/$fileId/download"

    private fun postAuth(url: String, payload: String): RemoteAuthResponse = runCatching {
        val req = Request.Builder()
            .url(url)
            .post(payload.toRequestBody(mediaJson))
            .build()
        client.newCall(req).execute().use { resp ->
            val body = resp.body?.string().orEmpty()
            if (resp.isSuccessful) {
                val obj = json.parseToJsonElement(body).jsonObject
                val userObj = obj["user"]?.jsonObject ?: return@use RemoteAuthResponse.Rejected("Invalid server response.", statusCode = resp.code)
                val bundle = parseTokenBundle(obj)
                RemoteAuthResponse.Authenticated(
                    user = parsePublicUser(userObj),
                    token = bundle?.accessToken,
                    refreshToken = bundle?.refreshToken,
                    tokenBundle = bundle,
                )
            } else {
                val err = extractError(body, "Invalid username or password.")
                RemoteAuthResponse.Rejected(err, statusCode = resp.code)
            }
        }
    }.getOrElse {
        RemoteAuthResponse.Unreachable("Render backend unreachable.")
    }

    internal fun parseTokenBundle(obj: JsonObject): MobileTokenBundle? {
        val accessToken = obj["accessToken"]?.jsonPrimitive?.contentOrNull
            ?: obj["token"]?.jsonPrimitive?.contentOrNull
            ?: return null
        if (accessToken.isBlank()) return null
        return MobileTokenBundle(
            tokenType = obj["tokenType"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: "Bearer",
            accessToken = accessToken,
            accessExpiresAt = obj["accessExpiresAt"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() },
            refreshToken = obj["refreshToken"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() },
            refreshExpiresAt = obj["refreshExpiresAt"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() },
            familyExpiresAt = obj["familyExpiresAt"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() },
        )
    }

    private fun sanitizeAuthMessage(message: String, secret: String?): String =
        if (!secret.isNullOrBlank() && message.contains(secret)) {
            message.replace(secret, "[redacted]")
        } else {
            message
        }

    private fun extractError(body: String, fallback: String): String = runCatching {
        val obj = json.parseToJsonElement(body).jsonObject
        obj["error"]?.jsonPrimitive?.contentOrNull ?: obj["message"]?.jsonPrimitive?.contentOrNull ?: fallback
    }.getOrDefault(fallback)

    private fun extractErrorCode(body: String): String? = runCatching {
        json.parseToJsonElement(body).jsonObject["errorCode"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    }.getOrNull()

    private fun extractRequestId(body: String): String? = runCatching {
        json.parseToJsonElement(body).jsonObject["requestId"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    }.getOrNull()

    private suspend fun patchAccount(path: String, sessionToken: String, payload: String): RemoteAuthResponse =
        withContext(Dispatchers.IO) {
            if (sessionToken.isBlank()) return@withContext RemoteAuthResponse.Rejected("Missing session token.", statusCode = 401)
            runCatching {
                val req = Request.Builder()
                    .url("$baseUrl$path")
                    .header("Authorization", "Bearer $sessionToken")
                    .patch(payload.toRequestBody(mediaJson))
                    .build()
                client.newCall(req).execute().use { resp ->
                    val body = resp.body?.string().orEmpty()
                    if (resp.isSuccessful) {
                        val obj = json.parseToJsonElement(body).jsonObject
                        val userObj = obj["user"]?.jsonObject
                            ?: return@use RemoteAuthResponse.Rejected("Invalid server response.", statusCode = resp.code)
                        RemoteAuthResponse.Authenticated(parsePublicUser(userObj), sessionToken)
                    } else {
                        RemoteAuthResponse.Rejected(
                            message = sanitizeAuthMessage(extractError(body, "Account update failed (HTTP ${resp.code})."), sessionToken),
                            statusCode = resp.code,
                        )
                    }
                }
            }.getOrElse {
                RemoteAuthResponse.Unreachable("Render backend unreachable.")
            }
        }

    internal fun parsePublicUser(obj: JsonObject): UserProfile {
        val role = when (obj["userType"]?.jsonPrimitive?.contentOrNull ?: obj["role"]?.jsonPrimitive?.contentOrNull) {
            "teacher" -> UserRole.TEACHER
            "parent" -> UserRole.PARENT
            "student" -> UserRole.STUDENT
            else -> null
        }
        val lang = when (obj["language"]?.jsonPrimitive?.contentOrNull) {
            "ar" -> AppLanguage.AR
            "fr" -> AppLanguage.FR
            "en" -> AppLanguage.EN
            else -> null
        }
        val step = obj["personalizationStep"]?.jsonPrimitive?.contentOrNull
        val goals = obj["personalGoals"]?.jsonArray
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            ?.filter { it.isNotBlank() }
            .orEmpty()
        val discovery = fromServerDiscoverySource(obj["discoverySource"]?.jsonPrimitive?.contentOrNull)
        val estimate = obj["estimatedScreenTimeMinutes"]?.jsonPrimitive?.intOrNull
        val actual = obj["actualScreenTimeMinutes"]?.jsonPrimitive?.intOrNull
        val permStatus = obj["screenTimePermissionStatus"]?.jsonPrimitive?.contentOrNull
        val period = obj["screenTimePeriod"]?.jsonPrimitive?.contentOrNull
        val score = obj["score"]?.jsonPrimitive?.doubleOrNull ?: 0.0
        val avatarUrl = obj["avatarUrl"]?.jsonPrimitive?.contentOrNull
        val completed = when {
            step != null -> step == "complete"
            else -> obj["onboardingCompleted"]?.jsonPrimitive?.booleanOrNull == true
        }
        return UserProfile(
            id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "usr_remote",
            username = obj["username"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            email = obj["recoveryEmail"]?.jsonPrimitive?.contentOrNull
                ?: obj["email"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            fullName = obj["displayName"]?.jsonPrimitive?.contentOrNull
                ?: obj["fullName"]?.jsonPrimitive?.contentOrNull
                ?: obj["username"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            role = role,
            language = lang,
            goals = goals,
            discoverySource = discovery,
            screenTimeGuessMinutes = estimate,
            actualDailyScreenMinutes = actual,
            screenTimePermissionStatus = permStatus,
            screenTimePeriod = period,
            avatarDataUrl = avatarUrl,
            personalizationStep = step,
            onboardingCompleted = completed,
            pathPoints = score,
        )
    }

    companion object {
        internal val VALID_GOAL_IDS = setOf(
            "reduce_scrolling",
            "study_teaching_productivity",
            "focus_concentration",
            "better_habits",
            "time_management",
            "all",
        )

        private val SERVER_DISCOVERY_SOURCE_IDS = setOf(
            "friend_family",
            "instagram",
            "tiktok",
            "youtube",
            "facebook",
            "search_engine",
            "school_work",
            "app_store",
            "online_ad",
            "influencer",
            "website_article",
            "other",
            "skipped",
        )

        internal fun toServerDiscoverySource(raw: String): String {
            val mapped = when (raw.trim().lowercase()) {
                "friend" -> "friend_family"
                "teacher_school" -> "school_work"
                "search" -> "search_engine"
                else -> raw.trim().lowercase()
            }
            return if (mapped in SERVER_DISCOVERY_SOURCE_IDS) mapped else "other"
        }

        internal fun fromServerDiscoverySource(raw: String?): String? {
            val clean = raw?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
            return when (clean) {
                "friend_family" -> "friend"
                "school_work" -> "teacher_school"
                "search_engine" -> "search"
                else -> clean
            }
        }

        internal fun normalizeScreenTimeEstimate(raw: Int): Int =
            ((raw.coerceIn(0, 1440) + 15) / 30) * 30

        internal fun normalizePermissionStatus(raw: String?, actualMinutes: Int?): String =
            when (raw?.trim()?.lowercase()) {
                "granted" -> if (actualMinutes != null) "granted" else "skipped"
                "denied" -> "denied"
                "unavailable" -> "unavailable"
                "skipped" -> "skipped"
                else -> if (actualMinutes != null) "granted" else "skipped"
            }

        internal fun formatVoltQuotaError(language: AppLanguage, retryAfterSeconds: Int?): String = when (language) {
            AppLanguage.AR -> if (retryAfterSeconds != null) {
                "وصل AI VOLT إلى حد الاستخدام المؤقت. حاول مجدداً بعد $retryAfterSeconds ثانية."
            } else {
                "وصل AI VOLT إلى حد الاستخدام المؤقت. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى."
            }
            AppLanguage.FR -> if (retryAfterSeconds != null) {
                "AI VOLT a atteint une limite temporaire. Réessayez dans ${retryAfterSeconds}s."
            } else {
                "AI VOLT a atteint une limite d'utilisation temporaire. Veuillez patienter un instant et réessayer."
            }
            AppLanguage.EN -> if (retryAfterSeconds != null) {
                "AI VOLT hit a temporary usage limit. Please try again in ${retryAfterSeconds}s."
            } else {
                "AI VOLT hit a temporary usage limit. Please wait a moment and try again."
            }
        }

        internal fun formatVoltAuthError(language: AppLanguage, isForbidden: Boolean): String = when {
            isForbidden -> when (language) {
                AppLanguage.AR -> "لا تملك صلاحية تنفيذ هذا الطلب عبر AI VOLT."
                AppLanguage.FR -> "Vous n'avez pas l'autorisation d'effectuer cette demande avec AI VOLT."
                AppLanguage.EN -> "You don't have permission to complete this request with AI VOLT."
            }
            else -> when (language) {
                AppLanguage.AR -> "انتهت جلستك أو يتعذر التحقق منها. يرجى تسجيل الدخول مجدداً لاستخدام AI VOLT."
                AppLanguage.FR -> "Votre session a expiré ou n'a pas pu être vérifiée. Reconnectez-vous pour utiliser AI VOLT."
                AppLanguage.EN -> "Your sign-in session could not be verified. Please sign in again to use AI VOLT."
            }
        }

        internal fun formatVoltNotFoundError(language: AppLanguage): String = when (language) {
            AppLanguage.AR -> "مسار خدمة AI VOLT (/api/volt/chat) غير متاح على خادم Path11 بعد (HTTP 404). يرجى إعادة نشر أحدث إصدار من auth-broker."
            AppLanguage.FR -> "Le point d'accès AI VOLT (/api/volt/chat) est introuvable sur Path11 (HTTP 404). Veuillez redéployer auth-broker."
            AppLanguage.EN -> "AI VOLT endpoint (/api/volt/chat) was not found on Path11 (HTTP 404). Please redeploy the latest auth-broker update."
        }

        internal fun formatVoltInFlightError(language: AppLanguage): String = when (language) {
            AppLanguage.AR -> "لا يزال AI VOLT يعمل على طلبك السابق. يرجى الانتظار لحظة ثم المحاولة مرة أخرى."
            AppLanguage.FR -> "AI VOLT traite encore votre demande précédente. Patientez un instant puis réessayez."
            AppLanguage.EN -> "AI VOLT is still working on your previous request. Please wait a moment and try again."
        }

        internal fun mapVoltErrorKind(errorCode: String?, statusCode: Int): VoltErrorKind = when (errorCode?.trim()?.uppercase()) {
            "MISSING_API_KEY" -> VoltErrorKind.MISSING_CONFIG
            "PROVIDER_AUTH_ERROR" -> VoltErrorKind.PROVIDER_AUTH_ERROR
            "MODEL_NOT_FOUND" -> VoltErrorKind.MODEL_NOT_FOUND
            "PROVIDER_BAD_REQUEST", "VALIDATION_ERROR" -> VoltErrorKind.PROVIDER_BAD_REQUEST
            "RATE_LIMITED" -> VoltErrorKind.RATE_LIMITED
            "REQUEST_IN_FLIGHT" -> VoltErrorKind.REQUEST_IN_FLIGHT
            "TIMEOUT" -> VoltErrorKind.TIMEOUT
            "NETWORK_ERROR" -> VoltErrorKind.NETWORK
            "EMPTY_RESPONSE" -> VoltErrorKind.EMPTY_RESPONSE
            "SAFETY_BLOCKED" -> VoltErrorKind.SAFETY_BLOCKED
            "MALFORMED_OUTPUT" -> VoltErrorKind.MALFORMED_OUTPUT
            "PROVIDER_UNAVAILABLE" -> VoltErrorKind.PROVIDER_UNAVAILABLE
            "ATTACHMENT_FORBIDDEN" -> VoltErrorKind.FORBIDDEN
            else -> when (statusCode) {
                400 -> VoltErrorKind.PROVIDER_BAD_REQUEST
                401 -> VoltErrorKind.AUTH_REQUIRED
                403 -> VoltErrorKind.FORBIDDEN
                404 -> VoltErrorKind.NOT_FOUND
                429 -> VoltErrorKind.RATE_LIMITED
                502, 503, 504 -> VoltErrorKind.PROVIDER_UNAVAILABLE
                else -> VoltErrorKind.UNKNOWN
            }
        }

        private val FAKE_CONFIRMATION_RE = Regex(
            """(?:i['’]?(?:ve| have)\s+prepared\s+(?:this|the|your)\s+action|ready\s+(?:for|to)\s+confirm|tap\s+confirm|press\s+confirm|click\s+confirm|please\s+confirm\s+(?:this|the|below)|confirm\s+below|تم\s+تجهيز\s+(?:هذا\s+)?الإجراء|جاهز\s+للتأكيد|اضغط\s+(?:على\s+)?تأكيد|يرجى\s+التأكيد|pr[êe]t\s+[àa]\s+confirmer|appuyez\s+sur\s+confirmer|veuillez\s+confirmer\s+(?:cette\s+action|ci-dessous))""",
            RegexOption.IGNORE_CASE,
        )

        internal fun looksLikeFakeConfirmation(text: String): Boolean = FAKE_CONFIRMATION_RE.containsMatchIn(text)

        internal fun parseVoltMood(raw: String?, hasPending: Boolean): VoltMood = when (raw?.trim()?.lowercase()) {
            "greeting" -> VoltMood.GREETING
            "thinking" -> VoltMood.THINKING
            "responding" -> VoltMood.RESPONDING
            "excited" -> VoltMood.EXCITED
            "celebrating" -> VoltMood.CELEBRATING
            "idle" -> VoltMood.IDLE
            else -> if (hasPending) VoltMood.EXCITED else VoltMood.RESPONDING
        }
    }
}
