package com.path.app.domain.repository

import com.path.app.domain.model.*

/**
 * Structured error categories for VOLT requests so UI and logs distinguish
 * auth, quota, in-flight, timeout, malformed output, and provider outages cleanly.
 */
enum class VoltErrorKind {
    AUTH_REQUIRED,
    FORBIDDEN,
    NOT_FOUND,
    RATE_LIMITED,
    REQUEST_IN_FLIGHT,
    TIMEOUT,
    NETWORK,
    MISSING_CONFIG,
    PROVIDER_AUTH_ERROR,
    MODEL_NOT_FOUND,
    PROVIDER_BAD_REQUEST,
    SAFETY_BLOCKED,
    EMPTY_RESPONSE,
    MALFORMED_OUTPUT,
    PROVIDER_UNAVAILABLE,
    UNKNOWN,
}

/**
 * Outcome for live AI invocations (VOLT & SmartMark).
 * Never synthesizes fake grading drafts or pretends offline templates are Gemini output.
 */
sealed interface AiOutcome<out T> {
    data class Success<T>(val data: T, val modelId: String, val provider: String) : AiOutcome<T>
    data class Unavailable(
        val reason: String,
        val requiresSparkOrBackend: Boolean = true,
        val errorKind: VoltErrorKind? = null,
        val requestId: String? = null,
    ) : AiOutcome<Nothing>
    data class Error(
        val message: String,
        val errorKind: VoltErrorKind? = null,
        val requestId: String? = null,
    ) : AiOutcome<Nothing>
}

data class VoltAiRequest(
    val userMessage: String,
    val conversationHistory: List<VoltMessage>,
    val attachment: VoltAttachmentMeta? = null,
    val attachmentText: String? = null,
    val language: AppLanguage = AppLanguage.EN,
    val actionsUsedToday: Int = 0,
    val preferredModelId: String = MODEL_VOLT_PRIMARY,
    val contextJson: String? = null,
) {
    /** Returns a bounded recent conversation slice (current conversation only) to keep token usage low. */
    fun trimmedHistory(
        maxMessages: Int = MAX_HISTORY_MESSAGES,
        maxCharsPerMessage: Int = MAX_HISTORY_ITEM_CHARS,
    ): List<VoltMessage> = conversationHistory
        .filter { it.content.isNotBlank() }
        .takeLast(maxMessages.coerceAtLeast(0))
        .map { msg ->
            if (msg.content.length <= maxCharsPerMessage) msg
            else msg.copy(content = msg.content.take(maxCharsPerMessage))
        }

    companion object {
        /**
         * Official Gemini 2.5 Flash-Lite API ID. Not used with Firebase AI Logic
         * because Firebase AI Logic designates gemini-3.5-flash-lite as its replacement.
         */
        const val MODEL_GEMINI_2_5_FLASH_LITE = "gemini-2.5-flash-lite"

        /**
         * Verified active Flash-Lite primary model for VOLT:
         * `POST /v1beta/models/gemini-3.5-flash-lite:generateContent`
         */
        const val MODEL_VOLT_PRIMARY = "gemini-3.5-flash-lite"
        const val MODEL_VOLT_FAST = "gemini-3.5-flash-lite"
        const val MODEL_VOLT_FALLBACK = "gemini-4-hydrogen"

        const val MAX_HISTORY_MESSAGES = 12
        const val MAX_HISTORY_ITEM_CHARS = 1_200
        const val MAX_ATTACHMENT_PROMPT_CHARS = 12_000
    }
}

data class VoltAiReply(
    val text: String,
    val mood: VoltMood = VoltMood.RESPONDING,
    val pendingAction: VoltPendingAction? = null,
    val latencyMs: Long = 0L,
    val serverActionDate: String? = null,
    val serverActionsUsedToday: Int? = null,
)

data class SmartMarkAiRequest(
    val assignment: SmartMarkAssignment,
    val submission: SmartMarkSubmission,
    val extractedSubmissionText: String,
    val language: AppLanguage = AppLanguage.EN,
    val preferredModelId: String = MODEL_SMARTMARK_PRIMARY,
) {
    companion object {
        const val MODEL_SMARTMARK_PRIMARY = "gemini-4-hydrogen"
        const val MODEL_SMARTMARK_FAST = "gemini-3.5-flash-lite"
    }
}

data class SmartMarkAiDraft(
    val questionResults: List<SmartMarkQuestionResult>,
    val totalSuggestedMarks: Double,
    val teacherSummaryNote: String,
    val latencyMs: Long = 0L,
)

interface VoltAiEngine {
    val providerName: String
    suspend fun generateReply(request: VoltAiRequest, sessionToken: String?): AiOutcome<VoltAiReply>
}

interface SmartMarkAiEngine {
    val providerName: String
    suspend fun evaluateSubmission(request: SmartMarkAiRequest, sessionToken: String?): AiOutcome<SmartMarkAiDraft>
}

/**
 * Swappable cloud sync adapter (Render backend today, Firebase Spark Firestore once accepted,
 * or Postgres/Supabase later) with zero UI dependency.
 */
interface CloudSyncAdapter {
    val backendName: String
    val isConfigured: Boolean
    suspend fun ping(): Boolean
    suspend fun pushMutation(receipt: OfflineSyncReceipt, sessionToken: String?): PathResult<String>
    suspend fun pullSnapshotHint(sessionToken: String?): PathResult<Int>
}
