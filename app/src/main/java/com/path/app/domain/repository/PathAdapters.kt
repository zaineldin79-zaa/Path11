package com.path.app.domain.repository

import com.path.app.domain.model.*

/**
 * Outcome for live AI invocations (VOLT & SmartMark).
 * Never synthesizes fake grading drafts or pretends offline templates are Gemini output.
 */
sealed interface AiOutcome<out T> {
    data class Success<T>(val data: T, val modelId: String, val provider: String) : AiOutcome<T>
    data class Unavailable(val reason: String, val requiresSparkOrBackend: Boolean = true) : AiOutcome<Nothing>
    data class Error(val message: String) : AiOutcome<Nothing>
}

data class VoltAiRequest(
    val userMessage: String,
    val conversationHistory: List<VoltMessage>,
    val attachment: VoltAttachmentMeta? = null,
    val attachmentText: String? = null,
    val language: AppLanguage = AppLanguage.EN,
    val actionsUsedToday: Int = 0,
    val preferredModelId: String = MODEL_VOLT_PRIMARY,
) {
    companion object {
        const val MODEL_VOLT_PRIMARY = "gemini-4-hydrogen"
        const val MODEL_VOLT_FAST = "gemini-3.5-flash-lite"
    }
}

data class VoltAiReply(
    val text: String,
    val mood: VoltMood = VoltMood.RESPONDING,
    val pendingAction: VoltPendingAction? = null,
    val latencyMs: Long = 0L,
)

data class SmartMarkAiRequest(
    val assignment: SmartMarkAssignment,
    val submission: SmartMarkSubmission,
    val extractedSubmissionText: String,
    val language: AppLanguage = AppLanguage.EN,
    val preferredModelId: String = VoltAiRequest.MODEL_VOLT_PRIMARY,
)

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
