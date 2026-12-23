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

    fun validateDeactivationParagraph(typed: String, language: AppLanguage): Boolean {
        val expected = when (language) {
            AppLanguage.AR -> PathConstants.DEACTIVATION_PARAGRAPH_AR
            AppLanguage.FR -> PathConstants.DEACTIVATION_PARAGRAPH_FR
            AppLanguage.EN -> PathConstants.DEACTIVATION_PARAGRAPH_EN
        }
        return typed.trim().replace(Regex("\\s+"), " ") == expected.trim().replace(Regex("\\s+"), " ")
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
