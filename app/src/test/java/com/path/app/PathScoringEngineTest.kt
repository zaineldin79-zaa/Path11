package com.path.app

import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.PathConstants
import com.path.app.domain.model.PlannerDailyHistory
import com.path.app.domain.scoring.PathScoringEngine
import org.junit.Assert.*
import org.junit.Test

class PathScoringEngineTest {

    @Test
    fun autoPoints_formula_clamps_rounds_and_addsFirstSubmissionBonus() {
        val exact = PathScoringEngine.calculateAutoPoints(45.0, 50.0, isFirstSubmission = false)
        assertEquals(90.0, exact.basePoints, 0.001)
        assertEquals(0.0, exact.bonusPoints, 0.001)
        assertEquals(90.0, exact.finalPoints, 0.001)

        val bonus = PathScoringEngine.calculateAutoPoints(100.0, 100.0, isFirstSubmission = true)
        assertEquals(100.0, bonus.basePoints, 0.001)
        assertEquals(10.0, bonus.bonusPoints, 0.001)
        assertEquals(110.0, bonus.finalPoints, 0.001)

        val clamped = PathScoringEngine.calculateAutoPoints(150.0, 100.0, isFirstSubmission = false)
        assertEquals(100.0, clamped.basePoints, 0.001)
    }

    @Test
    fun challengeScoring_computesRequiredCompletionAndConsistency() {
        val history = listOf(
            PlannerDailyHistory("2026-12-21", requiredTotal = 4, requiredCompleted = 4, onScheduleCompleted = 3, completionPercent = 100.0, focusMinutes = 60),
            PlannerDailyHistory("2026-12-22", requiredTotal = 4, requiredCompleted = 2, onScheduleCompleted = 2, completionPercent = 50.0, focusMinutes = 30),
        )
        val result = PathScoringEngine.calculateChallengeScore(history)
        assertEquals(75.0, result.avgCompletionPercent, 0.001)
        assertEquals(62.5, result.onScheduleConsistencyPercent, 0.001)
        assertEquals(68.75, result.totalScore, 0.001)
    }

    @Test
    fun lowMarkAlert_triggersStrictlyBelow50Percent() {
        assertTrue(PathScoringEngine.evaluateLowMarkAlert(49.9, 100.0))
        assertFalse(PathScoringEngine.evaluateLowMarkAlert(50.0, 100.0))
    }

    @Test
    fun voltExtractionCap_truncatesAt40000Chars() {
        val longText = "A".repeat(45_000)
        val (capped, truncated) = PathScoringEngine.truncateExtractedText(longText)
        assertTrue(truncated)
        assertEquals(PathConstants.MAX_EXTRACTED_TEXT_CHARS, capped.length)
    }

    @Test
    fun deactivationParagraph_validatesExactEnAndArCopy() {
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_EN, AppLanguage.EN))
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_AR, AppLanguage.AR))
        assertFalse(PathScoringEngine.validateDeactivationParagraph("I understand", AppLanguage.EN))
    }
}
