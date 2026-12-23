package com.path.app.data.firebase

import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.ThinkingLevel
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.ai.type.thinkingConfig
import com.path.app.domain.model.*
import com.path.app.domain.repository.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

private const val AI_TAG = "PathAiLogic"

/**
 * Live Firestore sync adapter reporting Spark provisioning status.
 */
class FirebaseSparkCloudSyncAdapter(
    private val personalSync: PathFirestoreSync? = null,
) : CloudSyncAdapter {
    override val backendName: String = "Firebase Firestore (Spark)"
    override val isConfigured: Boolean
        get() = personalSync != null

    override suspend fun ping(): Boolean = personalSync?.activeUid() != null

    override suspend fun pushMutation(receipt: OfflineSyncReceipt, sessionToken: String?): PathResult<String> {
        val sync = personalSync ?: return PathResult.Error("Firestore sync unavailable.", isOffline = true)
        val uid = sync.activeUid() ?: return PathResult.Error("Sign in to sync with Firestore.", isOffline = true)
        return when (
            val r = sync.syncOwnedListItem(
                subcollection = "syncReceipts",
                docId = receipt.id,
                data = mapOf(
                    "clientMutationId" to receipt.clientMutationId,
                    "entityType" to receipt.entityType,
                    "entityId" to receipt.entityId,
                    "action" to receipt.action,
                    "synced" to true,
                    "userId" to uid,
                ),
            )
        ) {
            is PathResult.Success -> PathResult.Success(receipt.id)
            is PathResult.Error -> r
        }
    }

    override suspend fun pullSnapshotHint(sessionToken: String?): PathResult<Int> {
        val sync = personalSync ?: return PathResult.Error("Firestore sync unavailable.", isOffline = true)
        val uid = sync.activeUid() ?: return PathResult.Error("Sign in to sync with Firestore.", isOffline = true)
        return when (val r = sync.pullPersonalSnapshot(uid)) {
            is PathResult.Success -> PathResult.Success(r.value.tasks.size + r.value.focusSessions.size)
            is PathResult.Error -> r
        }
    }
}

/**
 * Live Firebase AI Logic engine for AI VOLT using Gemini 4 Hydrogen (primary)
 * with automatic failover to Gemini 3.5 Flash-Lite on transient errors.
 * Uses App Check automatically — zero API keys on device, zero fake responses.
 */
class FirebaseSparkVoltAiEngine : VoltAiEngine {
    override val providerName: String = "Firebase AI Logic (Spark)"

    private val primaryModel by lazy {
        Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = VoltAiRequest.MODEL_VOLT_PRIMARY,
            generationConfig = generationConfig {
                temperature = 0.6f
                maxOutputTokens = 1024
                thinkingConfig = thinkingConfig { thinkingLevel = ThinkingLevel.LOW }
            },
        )
    }

    private val fallbackModel by lazy {
        Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = VoltAiRequest.MODEL_VOLT_FAST,
            generationConfig = generationConfig {
                temperature = 0.6f
                maxOutputTokens = 1024
                thinkingConfig = thinkingConfig { thinkingLevel = ThinkingLevel.MINIMAL }
            },
        )
    }

    override suspend fun generateReply(request: VoltAiRequest, sessionToken: String?): AiOutcome<VoltAiReply> {
        val prompt = buildVoltPrompt(request)
        val started = System.currentTimeMillis()
        return try {
            val text = withTimeout(25_000L) {
                streamText(primaryModel, prompt)
            }
            if (text.isBlank()) {
                return AiOutcome.Error("VOLT received an empty response. Please try again.")
            }
            AiOutcome.Success(
                data = VoltAiReply(
                    text = text.trim(),
                    mood = inferVoltMood(text),
                    latencyMs = System.currentTimeMillis() - started,
                ),
                modelId = VoltAiRequest.MODEL_VOLT_PRIMARY,
                provider = providerName,
            )
        } catch (e: TimeoutCancellationException) {
            tryFallback(prompt, started)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isPermanentClientError(e)) {
                Log.w(AI_TAG, "VOLT permanent AI error: ${e.message}")
                AiOutcome.Error(e.localizedMessage ?: "AI request was rejected.")
            } else {
                Log.w(AI_TAG, "VOLT primary model transient error; trying fallback: ${e.message}")
                tryFallback(prompt, started)
            }
        }
    }

    private suspend fun tryFallback(prompt: String, started: Long): AiOutcome<VoltAiReply> = try {
        val text = withTimeout(35_000L) {
            streamText(fallbackModel, prompt)
        }
        if (text.isBlank()) {
            AiOutcome.Error("VOLT received an empty response. Please try again.")
        } else {
            AiOutcome.Success(
                data = VoltAiReply(
                    text = text.trim(),
                    mood = inferVoltMood(text),
                    latencyMs = System.currentTimeMillis() - started,
                ),
                modelId = VoltAiRequest.MODEL_VOLT_FAST,
                provider = providerName,
            )
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.e(AI_TAG, "VOLT fallback model failed: ${e.message}")
        AiOutcome.Unavailable(
            reason = e.localizedMessage ?: "AI VOLT is temporarily unavailable. Check your connection.",
            requiresSparkOrBackend = false,
        )
    }

    private suspend fun streamText(
        model: com.google.firebase.ai.GenerativeModel,
        prompt: String,
    ): String {
        val sb = StringBuilder()
        model.generateContentStream(prompt).collect { chunk ->
            chunk.text?.let { sb.append(it) }
        }
        return sb.toString()
    }

    private fun buildVoltPrompt(req: VoltAiRequest): String {
        val langHint = when (req.language) {
            AppLanguage.AR -> "Respond clearly in Arabic."
            AppLanguage.FR -> "Respond clearly in French."
            AppLanguage.EN -> "Respond clearly in English."
        }
        val history = req.conversationHistory.takeLast(8).joinToString("\n") {
            "${it.role.uppercase()}: ${it.content.take(500)}"
        }
        val attach = if (!req.attachmentText.isNullOrBlank()) {
            "\nAttached document text (${req.attachment?.fileName.orEmpty()}):\n${req.attachmentText.take(4000)}"
        } else ""
        return """
            You are VOLT, the concise, encouraging study assistant inside PATH.
            $langHint
            Never invent scores, grades, or completed tasks.
            $history
            $attach
            USER: ${req.userMessage}
        """.trimIndent()
    }

    private fun inferVoltMood(text: String): VoltMood = when {
        text.contains("congrat", ignoreCase = true) || text.contains("awesome", ignoreCase = true) -> VoltMood.CELEBRATING
        text.contains("great", ignoreCase = true) || text.contains("ready", ignoreCase = true) -> VoltMood.EXCITED
        else -> VoltMood.RESPONDING
    }
}

/**
 * Live Firebase AI Logic engine for teacher-operated SmartMark structured grading drafts.
 * Produces structured JSON validated by Schema.obj(); teacher always reviews & releases.
 */
class FirebaseSparkSmartMarkAiEngine : SmartMarkAiEngine {
    override val providerName: String = "Firebase AI Logic (Spark)"

    private val smartMarkSchema = Schema.obj(
        mapOf(
            "teacherSummaryNote" to Schema.string("Concise teacher-facing grading summary."),
            "totalSuggestedMarks" to Schema.double("Total suggested score across all questions."),
            "results" to Schema.array(
                Schema.obj(
                    mapOf(
                        "questionId" to Schema.string("Exact question ID from the rubric."),
                        "studentAnswer" to Schema.string("Brief excerpt of the student's answer."),
                        "aiSuggestedMarks" to Schema.double("Marks awarded between 0 and maxMarks."),
                        "maxMarks" to Schema.double("Maximum marks for this question."),
                        "feedback" to Schema.string("Constructive rubric-aligned feedback."),
                    ),
                ),
            ),
        ),
    )

    private val primaryModel by lazy {
        Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = VoltAiRequest.MODEL_VOLT_PRIMARY,
            generationConfig = generationConfig {
                temperature = 0.2f
                maxOutputTokens = 4096
                responseMimeType = "application/json"
                responseSchema = smartMarkSchema
                thinkingConfig = thinkingConfig { thinkingLevel = ThinkingLevel.LOW }
            },
        )
    }

    private val fallbackModel by lazy {
        Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = VoltAiRequest.MODEL_VOLT_FAST,
            generationConfig = generationConfig {
                temperature = 0.2f
                maxOutputTokens = 4096
                responseMimeType = "application/json"
                responseSchema = smartMarkSchema
                thinkingConfig = thinkingConfig { thinkingLevel = ThinkingLevel.MINIMAL }
            },
        )
    }

    override suspend fun evaluateSubmission(
        request: SmartMarkAiRequest,
        sessionToken: String?,
    ): AiOutcome<SmartMarkAiDraft> {
        if (request.extractedSubmissionText.isBlank()) {
            return AiOutcome.Error("Add extracted student answer text before running AI draft grading.")
        }
        val prompt = buildGradingPrompt(request)
        val started = System.currentTimeMillis()
        return try {
            val raw = withTimeout(25_000L) {
                primaryModel.generateContent(prompt).text.orEmpty()
            }
            parseDraft(raw, request, VoltAiRequest.MODEL_VOLT_PRIMARY, started)
        } catch (e: TimeoutCancellationException) {
            tryFallback(prompt, request, started)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isPermanentClientError(e)) {
                AiOutcome.Error(e.localizedMessage ?: "SmartMark AI grading request was rejected.")
            } else {
                tryFallback(prompt, request, started)
            }
        }
    }

    private suspend fun tryFallback(
        prompt: String,
        request: SmartMarkAiRequest,
        started: Long,
    ): AiOutcome<SmartMarkAiDraft> = try {
        val raw = withTimeout(35_000L) {
            fallbackModel.generateContent(prompt).text.orEmpty()
        }
        parseDraft(raw, request, VoltAiRequest.MODEL_VOLT_FAST, started)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.e(AI_TAG, "SmartMark fallback failed: ${e.message}")
        AiOutcome.Unavailable(
            reason = e.localizedMessage ?: "SmartMark AI grading is temporarily unavailable.",
            requiresSparkOrBackend = false,
        )
    }

    private fun parseDraft(
        rawJson: String,
        request: SmartMarkAiRequest,
        modelId: String,
        started: Long,
    ): AiOutcome<SmartMarkAiDraft> {
        return try {
            val obj = JSONObject(rawJson)
            val resultsJson = obj.optJSONArray("results")
            val maxByQ = request.assignment.questions.associate { it.id to it.maxMarks }
            val parsed = buildList {
                if (resultsJson != null) {
                    for (i in 0 until resultsJson.length()) {
                        val row = resultsJson.optJSONObject(i) ?: continue
                        val qId = row.optString("questionId")
                        val maxM = (maxByQ[qId] ?: row.optDouble("maxMarks", 1.0)).coerceAtLeast(0.0)
                        val suggested = row.optDouble("aiSuggestedMarks", 0.0).coerceIn(0.0, maxM)
                        add(
                            SmartMarkQuestionResult(
                                questionId = qId,
                                studentAnswer = row.optString("studentAnswer"),
                                aiSuggestedMarks = suggested,
                                finalMarks = suggested,
                                maxMarks = maxM,
                                feedback = row.optString("feedback"),
                                overriddenByTeacher = false,
                            ),
                        )
                    }
                }
            }
            val total = if (parsed.isNotEmpty()) {
                parsed.sumOf { it.aiSuggestedMarks }.coerceIn(0.0, request.assignment.totalMarks)
            } else {
                obj.optDouble("totalSuggestedMarks", 0.0).coerceIn(0.0, request.assignment.totalMarks)
            }
            AiOutcome.Success(
                data = SmartMarkAiDraft(
                    questionResults = parsed,
                    totalSuggestedMarks = total,
                    teacherSummaryNote = obj.optString("teacherSummaryNote"),
                    latencyMs = System.currentTimeMillis() - started,
                ),
                modelId = modelId,
                provider = providerName,
            )
        } catch (e: Exception) {
            AiOutcome.Error("SmartMark AI returned an unexpected response format. Please retry.")
        }
    }

    private fun buildGradingPrompt(req: SmartMarkAiRequest): String {
        val rubric = req.assignment.questions.joinToString("\n") { q ->
            "- id=${q.id}, Q${q.number} (${q.maxMarks} marks): ${q.prompt}\n  Expected: ${q.expectedAnswer}"
        }
        return """
            You are SmartMark, an assistant generating DRAFT grading strictly for teacher review.
            Assignment: ${req.assignment.title} (${req.assignment.subject}, total ${req.assignment.totalMarks} marks)
            Mark Scheme Summary: ${req.assignment.markSchemeSummary}
            Rubric:
            $rubric
            Student Submission (${req.submission.studentName}):
            ${req.extractedSubmissionText.take(6000)}
            Score fairly against the rubric and never exceed each question's maxMarks.
        """.trimIndent()
    }
}

private fun isPermanentClientError(e: Exception): Boolean {
    val msg = e.message.orEmpty()
    return msg.contains("400") || msg.contains("403") || msg.contains("INVALID_ARGUMENT") || msg.contains("PERMISSION_DENIED")
}
