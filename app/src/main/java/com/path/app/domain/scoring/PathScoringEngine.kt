package com.path.app.domain.scoring

import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.PathConstants
import com.path.app.domain.model.PlannerDailyHistory
import kotlin.math.roundToInt

data class AutoPointsCalculation(
    val basePoints: Double,
    val bonusPoints: Double,
    val finalPoints: Double,
)

data class ChallengeScoreResult(
    val avgCompletionPercent: Double,
    val onScheduleConsistencyPercent: Double,
    val totalScore: Double,
)

/**
 * Pure Kotlin scoring rules matching server/autoPoints.ts, server/challengeScoring.ts,
 * server/parentHelpers.ts, and server/voltAttachments.ts 1:1.
 */
object PathScoringEngine {

    fun calculateAutoPoints(
        marksEarned: Double,
        totalMarks: Double,
        isFirstSubmission: Boolean = false,
    ): AutoPointsCalculation {
        if (totalMarks <= 0.0) {
            return AutoPointsCalculation(0.0, if (isFirstSubmission) PathConstants.FIRST_SUBMISSION_BONUS_POINTS else 0.0, if (isFirstSubmission) PathConstants.FIRST_SUBMISSION_BONUS_POINTS else 0.0)
        }
        val raw = (marksEarned / totalMarks) * 100.0
        val clamped = raw.coerceIn(0.0, 100.0)
        val roundedBase = (clamped * 100.0).roundToInt() / 100.0
        val bonus = if (isFirstSubmission) PathConstants.FIRST_SUBMISSION_BONUS_POINTS else 0.0
        val final = ((roundedBase + bonus) * 100.0).roundToInt() / 100.0
        return AutoPointsCalculation(
            basePoints = roundedBase,
            bonusPoints = bonus,
            finalPoints = final,
        )
    }

    fun calculateChallengeScore(history: List<PlannerDailyHistory>): ChallengeScoreResult {
        if (history.isEmpty()) return ChallengeScoreResult(0.0, 0.0, 0.0)
        var totalCompletion = 0.0
        var totalConsistency = 0.0
        history.forEach { day ->
            if (day.requiredTotal > 0) {
                val completion = (day.requiredCompleted.toDouble() / day.requiredTotal.toDouble()).coerceIn(0.0, 1.0) * 100.0
                val consistency = (day.onScheduleCompleted.toDouble() / day.requiredTotal.toDouble()).coerceIn(0.0, 1.0) * 100.0
                totalCompletion += completion
                totalConsistency += consistency
            }
        }
        val avgComp = ((totalCompletion / history.size) * 100.0).roundToInt() / 100.0
        val avgCons = ((totalConsistency / history.size) * 100.0).roundToInt() / 100.0
        val combined = (((avgComp + avgCons) / 2.0) * 100.0).roundToInt() / 100.0
        return ChallengeScoreResult(avgComp, avgCons, combined)
    }

    fun evaluateLowMarkAlert(marksEarned: Double, totalMarks: Double): Boolean {
        if (totalMarks <= 0.0) return false
        val pct = (marksEarned / totalMarks) * 100.0
        return pct < PathConstants.LOW_MARK_THRESHOLD_PERCENT
    }

    fun truncateExtractedText(text: String): Pair<String, Boolean> {
        return if (text.length > PathConstants.MAX_EXTRACTED_TEXT_CHARS) {
            text.take(PathConstants.MAX_EXTRACTED_TEXT_CHARS) to true
        } else {
            text to false
        }
    }

    fun normalizeDeactivationText(raw: String): String {
        val cleaned = raw
            // Strip zero-width, BOM, soft hyphen, and directional mark characters
            .replace(Regex("[\u200B\u200C\u200D\u200E\u200F\u061C\u2060\uFEFF\u00AD]"), "")
            // Normalize Arabic tatweel and optional short vowel diacritics
            .replace(Regex("[\u0640\u064B-\u065F\u0670]"), "")
            // Normalize curly / smart apostrophes and prime marks from mobile keyboards
            .replace(Regex("[\u2018\u2019\u02BC\u2032\u0060]"), "'")
            // Normalize smart double quotes
            .replace(Regex("[\u201C\u201D\u2033]"), "\"")
            // Normalize NBSP and narrow/thin spaces to standard ASCII space
            .replace(Regex("[\u00A0\u2007\u2009\u202F]"), " ")
            // Collapse all whitespace including line breaks
            .replace(Regex("\\s+"), " ")
            .trim()
        return cleaned
    }

    fun validateDeactivationParagraph(typed: String, language: AppLanguage): Boolean {
        val expected = when (language) {
            AppLanguage.AR -> PathConstants.DEACTIVATION_PARAGRAPH_AR
            AppLanguage.FR -> PathConstants.DEACTIVATION_PARAGRAPH_FR
            AppLanguage.EN -> PathConstants.DEACTIVATION_PARAGRAPH_EN
        }
        return normalizeDeactivationText(typed) == normalizeDeactivationText(expected)
    }

    fun isValidDurationPresetOrRange(days: Int): Boolean =
        days in PathConstants.MIN_CHALLENGE_DAYS..PathConstants.MAX_CHALLENGE_DAYS

    fun canUseVoltAction(usedToday: Int): Boolean =
        usedToday < PathConstants.VOLT_ACTION_DAILY_LIMIT

    fun formatMinutes(minutes: Int): String {
        val h = minutes / 60
        val m = minutes % 60
        return when {
            h > 0 && m > 0 -> "${h}h ${m}m"
            h > 0 -> "${h}h"
            else -> "${m}m"
        }
    }
}
