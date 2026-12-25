package com.path.app.domain.pathlock

/**
 * Action produced by [PathLockEnforcementController] after classifying a screen event.
 */
enum class EnforcementAction {
    /** Do nothing (lock inactive, allowed screen, or ambiguous fail-open screen). */
    NONE,

    /** Return the user in-app to the social media app's own Home / safe feed (never Android launcher). */
    RETURN_TO_APP_HOME,

    /** Restricted feed repeated during the return transition cooldown; skip to avoid event loops. */
    SUPPRESSED_DUPLICATE,
}

/**
 * Explicit, side-effect-free enforcement directive ensuring PATH LOCK never exits the social app
 * to the Android launcher, never displays an overlay, never navigates to PATH, never redirects
 * to messages, and always stays active & monitoring.
 */
data class EnforcementDecision(
    val action: EnforcementAction,
    val usesAndroidHomeAction: Boolean = false,
    val exitsSocialApp: Boolean = false,
    val showOverlay: Boolean = false,
    val navigateToPath: Boolean = false,
    val redirectToMessages: Boolean = false,
    val keepLockActive: Boolean = true,
    val keepMonitoring: Boolean = true,
    val guardKey: String? = null,
    val reason: String,
)

/**
 * Pure-Kotlin enforcement guard for PATH LOCK across all five supported social apps:
 * Instagram Reels, TikTok For You & Following, YouTube Shorts, Facebook Reels, and Snapchat Spotlight.
 *
 * Guarantees:
 * - Confident [LockDecision.BLOCK_DISTRACTION] triggers [EnforcementAction.RETURN_TO_APP_HOME].
 * - Never calls GLOBAL_ACTION_HOME or closes the social app to the Android launcher.
 * - Never displays an overlay, dialog, banner, image, buttons, or warning message.
 * - Never navigates to PATH or attempts to redirect to messages.
 * - Keeps PATH LOCK active and the Accessibility Service connected and monitoring.
 * - Suppresses duplicate trailing accessibility events for the same restricted feed within
 *   [cooldownMs] so in-app navigation animations cannot create an event loop.
 * - Resets immediately when the user moves to an allowed/verified Home screen or lock stops.
 * - Re-enforces automatically after [cooldownMs] if the user remains on or reopens restricted content.
 */
class PathLockEnforcementController(
    private val cooldownMs: Long = DEFAULT_COOLDOWN_MS,
) {
    private var activeGuardKey: String? = null
    private var hasEnforced: Boolean = false
    private var lastEnforcedAtMs: Long = 0L

    fun isGuardActive(): Boolean = activeGuardKey != null

    fun currentGuardKey(): String? = activeGuardKey

    fun reset() {
        activeGuardKey = null
        hasEnforced = false
        lastEnforcedAtMs = 0L
    }

    /**
     * Clears the active enforcement guard if [guardKey] matches the most recent trigger.
     * Used when an in-app navigation step fails so the next event can retry immediately
     * instead of stalling for [cooldownMs].
     */
    fun clearGuardIfMatches(guardKey: String?) {
        if (guardKey != null && activeGuardKey == guardKey) {
            reset()
        }
    }

    fun evaluate(
        lockActive: Boolean,
        packageName: String,
        classification: ClassificationResult,
        nowMs: Long,
    ): EnforcementDecision {
        if (!lockActive) {
            reset()
            return EnforcementDecision(
                action = EnforcementAction.NONE,
                keepLockActive = false,
                keepMonitoring = true,
                reason = "PATH LOCK is not active.",
            )
        }

        if (classification.decision != LockDecision.BLOCK_DISTRACTION) {
            // Reset guard immediately whenever the user navigates to an allowed or verified Home screen.
            reset()
            return EnforcementDecision(
                action = EnforcementAction.NONE,
                keepLockActive = true,
                keepMonitoring = true,
                reason = classification.reason,
            )
        }

        val platformKey = classification.platformId ?: packageName
        val categoryKey = classification.category ?: "feed"
        val key = "$platformKey:$categoryKey"

        val elapsed = nowMs - lastEnforcedAtMs
        val isDuplicateWithinCooldown =
            hasEnforced && activeGuardKey == key && elapsed >= 0L && elapsed < cooldownMs

        if (isDuplicateWithinCooldown) {
            return EnforcementDecision(
                action = EnforcementAction.SUPPRESSED_DUPLICATE,
                guardKey = key,
                keepLockActive = true,
                keepMonitoring = true,
                reason = "Suppressed duplicate enforcement event for $key during in-app Home return.",
            )
        }

        activeGuardKey = key
        hasEnforced = true
        lastEnforcedAtMs = nowMs
        return EnforcementDecision(
            action = EnforcementAction.RETURN_TO_APP_HOME,
            usesAndroidHomeAction = false,
            exitsSocialApp = false,
            guardKey = key,
            keepLockActive = true,
            keepMonitoring = true,
            reason = "Restricted short-form video detected ($key) — returning to app Home feed.",
        )
    }

    companion object {
        const val DEFAULT_COOLDOWN_MS = 1_500L
    }
}
