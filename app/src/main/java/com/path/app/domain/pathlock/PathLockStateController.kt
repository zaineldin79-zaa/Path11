package com.path.app.domain.pathlock

import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.LockSessionStatus
import com.path.app.domain.model.PathConstants
import com.path.app.domain.scoring.PathScoringEngine

/**
 * Snapshot of real Android permission & Accessibility Service health.
 * Never assumes permissions are granted.
 */
data class PathLockPermissionStatus(
    val accessibilityEnabled: Boolean = false,
    val serviceConnected: Boolean = false,
    val usageAccessGranted: Boolean = false,
    val notificationsGranted: Boolean = false,
)

enum class PathLockHealth {
    INACTIVE,
    SETUP_REQUIRED,
    ACTIVE,
    SERVICE_DISCONNECTED,
    PERMISSION_REVOKED,
}

data class ActivationAttemptResult(
    val allowed: Boolean,
    val newStatus: LockSessionStatus,
    val message: String,
)

data class ParagraphValidationFeedback(
    val isValid: Boolean,
    val matchedPrefixLength: Int,
    val expectedLength: Int,
    val firstMismatchWordIndex: Int? = null,
) {
    val progressFraction: Float
        get() = if (expectedLength <= 0) 0f else (matchedPrefixLength.toFloat() / expectedLength.toFloat()).coerceIn(0f, 1f)
}

/**
 * Pure-Kotlin state & permission evaluation rules for PATH LOCK.
 */
object PathLockStateController {

    const val REVOKED_MESSAGE =
        "Protection paused: Accessibility Service permission was turned off. Re-enable PATH LOCK in Android Settings to resume filtering."

    const val SETUP_REQUIRED_MESSAGE =
        "Enable the PATH LOCK Accessibility Service in Android Settings before activating protection."

    const val ACTIVE_CONNECTED_MESSAGE =
        "Active across Instagram, TikTok, YouTube, Facebook & Snapchat. Private messages and uploads stay available."

    const val ACTIVE_CONNECTING_MESSAGE =
        "Accessibility permission is enabled; waiting for Android to finish binding the PATH LOCK service."

    const val ENABLED_NOT_CONNECTED_MESSAGE =
        "Accessibility Service is enabled, but Android has not finished connecting it yet. Wait a moment and try again."

    fun canActivate(permissions: PathLockPermissionStatus): Boolean =
        permissions.accessibilityEnabled && permissions.serviceConnected

    fun evaluateHealth(
        storedStatus: LockSessionStatus,
        permissions: PathLockPermissionStatus,
    ): PathLockHealth = when {
        storedStatus == LockSessionStatus.ACTIVE && !permissions.accessibilityEnabled ->
            PathLockHealth.PERMISSION_REVOKED
        storedStatus == LockSessionStatus.ACTIVE && !permissions.serviceConnected ->
            PathLockHealth.SERVICE_DISCONNECTED
        storedStatus == LockSessionStatus.ACTIVE ->
            PathLockHealth.ACTIVE
        storedStatus == LockSessionStatus.PERMISSION_REQUIRED && !permissions.accessibilityEnabled ->
            PathLockHealth.PERMISSION_REVOKED
        !permissions.accessibilityEnabled ->
            PathLockHealth.SETUP_REQUIRED
        !permissions.serviceConnected ->
            PathLockHealth.SERVICE_DISCONNECTED
        else ->
            PathLockHealth.INACTIVE
    }

    fun attemptActivation(permissions: PathLockPermissionStatus): ActivationAttemptResult {
        if (!permissions.accessibilityEnabled) {
            return ActivationAttemptResult(
                allowed = false,
                newStatus = LockSessionStatus.PERMISSION_REQUIRED,
                message = SETUP_REQUIRED_MESSAGE,
            )
        }
        if (!permissions.serviceConnected) {
            return ActivationAttemptResult(
                allowed = false,
                newStatus = LockSessionStatus.PERMISSION_REQUIRED,
                message = ENABLED_NOT_CONNECTED_MESSAGE,
            )
        }
        return ActivationAttemptResult(
            allowed = true,
            newStatus = LockSessionStatus.ACTIVE,
            message = ACTIVE_CONNECTED_MESSAGE,
        )
    }

    /**
     * Checks whether a persisted ACTIVE lock must be downgraded because Accessibility was revoked.
     * Returns null when no status change is required.
     */
    fun checkPermissionRevocation(
        storedStatus: LockSessionStatus,
        permissions: PathLockPermissionStatus,
    ): Pair<LockSessionStatus, String>? {
        return if (storedStatus == LockSessionStatus.ACTIVE && !permissions.accessibilityEnabled) {
            LockSessionStatus.PERMISSION_REQUIRED to REVOKED_MESSAGE
        } else {
            null
        }
    }

    fun expectedParagraph(language: AppLanguage): String = when (language) {
        AppLanguage.AR -> PathConstants.DEACTIVATION_PARAGRAPH_AR
        AppLanguage.FR -> PathConstants.DEACTIVATION_PARAGRAPH_FR
        AppLanguage.EN -> PathConstants.DEACTIVATION_PARAGRAPH_EN
    }

    fun paragraphFeedback(typed: String, language: AppLanguage): ParagraphValidationFeedback {
        val normTyped = PathScoringEngine.normalizeDeactivationText(typed)
        val normExpected = PathScoringEngine.normalizeDeactivationText(expectedParagraph(language))
        val isValid = normTyped == normExpected
        val minLen = minOf(normTyped.length, normExpected.length)
        var matched = 0
        while (matched < minLen && normTyped[matched] == normExpected[matched]) {
            matched++
        }
        val mismatchWord = if (!isValid && normTyped.isNotEmpty() && matched < normExpected.length) {
            normExpected.substring(0, matched).count { it == ' ' } + 1
        } else if (!isValid && normTyped.length > normExpected.length) {
            normExpected.count { it == ' ' } + 1
        } else {
            null
        }
        return ParagraphValidationFeedback(
            isValid = isValid,
            matchedPrefixLength = matched,
            expectedLength = normExpected.length,
            firstMismatchWordIndex = mismatchWord,
        )
    }
}

/**
 * Pure-Kotlin state machine for the PATH LOCK deactivation challenge:
 * 1) User enters valid paragraph -> submit button becomes enabled.
 * 2) User submits valid text -> 10-second countdown starts while PATH LOCK remains ACTIVE.
 * 3) Only when countdown hits 0 does [completed] flip to true so deactivation executes.
 */
data class DeactivationChallengeState(
    val language: AppLanguage = AppLanguage.EN,
    val typed: String = "",
    val countdownActive: Boolean = false,
    val countdownRemainingSeconds: Int = PathConstants.DEACTIVATION_COUNTDOWN_SECONDS,
    val completed: Boolean = false,
) {
    val feedback: ParagraphValidationFeedback
        get() = PathLockStateController.paragraphFeedback(typed, language)

    val paragraphValid: Boolean
        get() = feedback.isValid

    val canStartCountdown: Boolean
        get() = paragraphValid && !countdownActive && !completed

    fun onTypedChanged(newText: String): DeactivationChallengeState {
        // Prevent altering the verified paragraph mid-countdown (or reset countdown safely).
        return if (countdownActive) {
            this
        } else {
            copy(typed = newText, completed = false)
        }
    }

    fun startCountdown(): DeactivationChallengeState {
        if (!canStartCountdown) return this
        return copy(
            countdownActive = true,
            countdownRemainingSeconds = PathConstants.DEACTIVATION_COUNTDOWN_SECONDS,
            completed = false,
        )
    }

    fun tickSecond(): DeactivationChallengeState {
        if (!countdownActive || completed) return this
        val next = (countdownRemainingSeconds - 1).coerceAtLeast(0)
        return if (next == 0) {
            copy(
                countdownActive = false,
                countdownRemainingSeconds = 0,
                completed = true,
            )
        } else {
            copy(countdownRemainingSeconds = next)
        }
    }

    fun cancelCountdown(): DeactivationChallengeState =
        copy(
            countdownActive = false,
            countdownRemainingSeconds = PathConstants.DEACTIVATION_COUNTDOWN_SECONDS,
            completed = false,
        )
}
