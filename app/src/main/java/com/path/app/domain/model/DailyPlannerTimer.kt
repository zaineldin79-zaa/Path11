package com.path.app.domain.model

import com.path.app.domain.i18n.tx
import kotlinx.serialization.Serializable

/**
 * Task-driven 50/10 Pomodoro + 60-minute long break cycle matching the existing PATH specification
 * (`src/components/planner/PathFocusTimerModal.tsx` and `src/lib/studyPlanApi.ts`:
 *  DEFAULT_FOCUS_MINUTES = 50, DEFAULT_BREAK_MINUTES = 10, FOCUS_EXTENDED_BREAK_MINUTES = 60).
 *
 * Task duration mapping (1-hour increments, 1h..4h):
 * - 1 hour task (60m)  = 1 completed 50m focus session  (50m focus workload)
 * - 2 hour task (120m) = 2 completed 50m focus sessions (100m focus workload)
 * - 3 hour task (180m) = 3 completed 50m focus sessions (150m focus workload)
 * - 4 hour task (240m) = 4 completed 50m focus sessions (200m focus workload)
 * Break time (10m short break and 60m long break) NEVER counts toward a task's focus workload.
 */
@Serializable
enum class DailyTimerPhase {
    FOCUS,
    SHORT_BREAK,
    LONG_BREAK,
}

@Serializable
data class DailyPlannerTimerState(
    val dayStarted: Boolean = false,
    val phase: DailyTimerPhase = DailyTimerPhase.FOCUS,
    val sessionNumber: Int = 1,
    val completedFocusSessions: Int = 0,
    val completedCycles: Int = 0,
    val remainingSeconds: Int = DailyPlannerTimerEngine.FOCUS_DURATION_SECONDS,
    val running: Boolean = false,
    val activeTaskId: String? = null,
    val lastUpdatedAtMs: Long = 0L,
    val dayDate: String = "",
    val totalElapsedDaySeconds: Int = 0,
    val totalFocusSeconds: Int = 0,
    val totalBreakSeconds: Int = 0,
    val lastElapsedRealtimeMs: Long = 0L,
)

data class TaskDrivenAdvanceResult(
    val state: DailyPlannerTimerState,
    val tasks: List<PlannerTask>,
    val focusSecondsEarned: Int,
    val breakSecondsElapsed: Int = 0,
    val completedFocusBlocks: Int,
    val completedLongBreak: Boolean,
    val completedTaskIds: List<String>,
    val phaseChanged: Boolean,
)

object DailyPlannerTimerEngine {
    const val MIN_TASK_HOURS = 1
    const val MAX_TASK_HOURS = 4
    val ALLOWED_TASK_HOURS = listOf(1, 2, 3, 4)
    const val MIN_TASK_MINUTES = 60
    const val MAX_TASK_MINUTES = 240
    val ALLOWED_TASK_MINUTES = setOf(60, 120, 180, 240)

    const val FOCUS_DURATION_MINUTES = 50
    const val SHORT_BREAK_DURATION_MINUTES = 10
    /** Defined in `src/lib/studyPlanApi.ts` (`FOCUS_EXTENDED_BREAK_MINUTES = 60`). */
    const val LONG_BREAK_DURATION_MINUTES = 60
    const val SESSIONS_BEFORE_LONG_BREAK = 4

    const val FOCUS_DURATION_SECONDS = FOCUS_DURATION_MINUTES * 60
    const val SHORT_BREAK_DURATION_SECONDS = SHORT_BREAK_DURATION_MINUTES * 60
    const val LONG_BREAK_DURATION_SECONDS = LONG_BREAK_DURATION_MINUTES * 60

    const val MAX_CATCHUP_SECONDS = 86_400

    fun isExactSpecTaskDuration(durationMinutes: Int): Boolean =
        durationMinutes in ALLOWED_TASK_MINUTES

    fun isValidStoredTaskDuration(durationMinutes: Int): Boolean =
        durationMinutes in 1..MAX_TASK_MINUTES

    fun durationSecondsFor(phase: DailyTimerPhase): Int = when (phase) {
        DailyTimerPhase.FOCUS -> FOCUS_DURATION_SECONDS
        DailyTimerPhase.SHORT_BREAK -> SHORT_BREAK_DURATION_SECONDS
        DailyTimerPhase.LONG_BREAK -> LONG_BREAK_DURATION_SECONDS
    }

    /** Maps a task's stored durationMinutes to 1..4 hours (defaulting legacy <60m tasks to 1h). */
    fun estimatedHours(task: PlannerTask): Int =
        ((task.durationMinutes.coerceAtLeast(1) + 59) / 60).coerceIn(MIN_TASK_HOURS, MAX_TASK_HOURS)

    fun normalizeDurationMinutes(durationMinutes: Int): Int =
        ((durationMinutes.coerceAtLeast(1) + 59) / 60).coerceIn(MIN_TASK_HOURS, MAX_TASK_HOURS) * 60

    /** Number of 50-minute focus sessions required for this task (1h->1, 2h->2, 3h->3, 4h->4). */
    fun requiredFocusSessions(task: PlannerTask): Int = estimatedHours(task)

    /** Total focus seconds required for this task (sessions * 50 * 60). Breaks never count toward task focus. */
    fun requiredFocusSeconds(task: PlannerTask): Int =
        requiredFocusSessions(task) * FOCUS_DURATION_SECONDS

    fun remainingFocusSeconds(task: PlannerTask): Int =
        (requiredFocusSeconds(task) - task.focusedSeconds).coerceAtLeast(0)

    fun completedFocusSessionsFor(task: PlannerTask): Int =
        (task.focusedSeconds / FOCUS_DURATION_SECONDS).coerceAtMost(requiredFocusSessions(task))

    fun remainingFocusSessionsFor(task: PlannerTask): Int =
        (requiredFocusSessions(task) - completedFocusSessionsFor(task)).coerceAtLeast(0)

    fun hasCompletedRequiredFocus(task: PlannerTask): Boolean =
        task.focusedSeconds >= requiredFocusSeconds(task)

    fun taskFocusProgress(task: PlannerTask): Float {
        val req = requiredFocusSeconds(task).coerceAtLeast(1)
        return (task.focusedSeconds.toFloat() / req.toFloat()).coerceIn(0f, 1f)
    }

    fun nextIncompleteTaskForDay(tasks: List<PlannerTask>, today: String): PlannerTask? =
        tasks.firstOrNull { !it.completed && it.scheduledDate == today }

    /**
     * Starts the student's day on the FIRST incomplete task for [today].
     * Returns [current] unchanged if no incomplete task exists for today.
     */
    fun startDay(
        current: DailyPlannerTimerState,
        tasks: List<PlannerTask>,
        today: String,
        nowMs: Long,
        elapsedRealtimeMs: Long? = null,
    ): DailyPlannerTimerState {
        val firstTask = nextIncompleteTaskForDay(tasks, today) ?: return current
        val safeMono = elapsedRealtimeMs?.coerceAtLeast(0L) ?: 0L
        if (current.dayStarted) {
            if (current.running) return current
            val active = current.activeTaskId
                ?.let { id -> tasks.firstOrNull { it.id == id && !it.completed && it.scheduledDate == today } }
                ?: firstTask
            return current.copy(
                dayStarted = true,
                running = true,
                activeTaskId = active.id,
                lastUpdatedAtMs = nowMs,
                lastElapsedRealtimeMs = safeMono,
                dayDate = current.dayDate.ifBlank { today },
            )
        }
        return DailyPlannerTimerState(
            dayStarted = true,
            phase = DailyTimerPhase.FOCUS,
            sessionNumber = 1,
            completedFocusSessions = 0,
            completedCycles = 0,
            remainingSeconds = FOCUS_DURATION_SECONDS,
            running = true,
            activeTaskId = firstTask.id,
            lastUpdatedAtMs = nowMs,
            lastElapsedRealtimeMs = safeMono,
            dayDate = today,
            totalElapsedDaySeconds = 0,
            totalFocusSeconds = 0,
            totalBreakSeconds = 0,
        )
    }

    fun pause(
        current: DailyPlannerTimerState,
        nowMs: Long,
        elapsedRealtimeMs: Long? = null,
    ): DailyPlannerTimerState =
        current.copy(
            running = false,
            lastUpdatedAtMs = nowMs,
            lastElapsedRealtimeMs = elapsedRealtimeMs?.coerceAtLeast(0L) ?: 0L,
        )

    fun resume(
        current: DailyPlannerTimerState,
        tasks: List<PlannerTask>,
        today: String,
        nowMs: Long,
        elapsedRealtimeMs: Long? = null,
    ): DailyPlannerTimerState {
        if (current.running) return current
        val active = current.activeTaskId
            ?.let { id -> tasks.firstOrNull { it.id == id && !it.completed && it.scheduledDate == today } }
            ?: nextIncompleteTaskForDay(tasks, today)
        // If resuming during a break, allow finishing the break even if awaiting the next task.
        val canRun = active != null || current.phase != DailyTimerPhase.FOCUS
        if (!canRun) return current
        return current.copy(
            dayStarted = true,
            running = true,
            activeTaskId = active?.id,
            lastUpdatedAtMs = nowMs,
            lastElapsedRealtimeMs = elapsedRealtimeMs?.coerceAtLeast(0L) ?: 0L,
            dayDate = current.dayDate.ifBlank { today },
        )
    }

    fun reset(today: String, nowMs: Long = 0L, elapsedRealtimeMs: Long? = null): DailyPlannerTimerState =
        DailyPlannerTimerState(
            dayStarted = false,
            phase = DailyTimerPhase.FOCUS,
            sessionNumber = 1,
            completedFocusSessions = 0,
            completedCycles = 0,
            remainingSeconds = FOCUS_DURATION_SECONDS,
            running = false,
            activeTaskId = null,
            lastUpdatedAtMs = nowMs,
            lastElapsedRealtimeMs = elapsedRealtimeMs?.coerceAtLeast(0L) ?: 0L,
            dayDate = today,
            totalElapsedDaySeconds = 0,
            totalFocusSeconds = 0,
            totalBreakSeconds = 0,
        )

    data class ElapsedDeltaResult(
        val elapsedSeconds: Int,
        val usedMonotonicClock: Boolean,
        val wasCapped: Boolean,
        val needsReanchor: Boolean,
    )

    /**
     * Safely computes whole elapsed seconds since the previous timer anchor.
     * - Prefers monotonic `elapsedRealtimeMs` within the same device boot so NTP/wall-clock jumps
     *   (forward or backward) never freeze, skip, or double-count a focus or break countdown.
     * - Seamlessly falls back to wall-clock `nowMs` after a device reboot or in JVM tests.
     * - Re-anchors safely if wall clock jumps backward instead of stalling the countdown.
     */
    fun computeElapsedDelta(
        current: DailyPlannerTimerState,
        nowMs: Long,
        elapsedRealtimeMs: Long? = null,
    ): ElapsedDeltaResult {
        if (!current.running) {
            return ElapsedDeltaResult(0, usedMonotonicClock = false, wasCapped = false, needsReanchor = false)
        }
        val validMono = elapsedRealtimeMs != null && elapsedRealtimeMs > 0L
        val canUseMono = validMono &&
            current.lastElapsedRealtimeMs > 0L &&
            elapsedRealtimeMs!! >= current.lastElapsedRealtimeMs

        if (canUseMono) {
            val rawSec = (elapsedRealtimeMs!! - current.lastElapsedRealtimeMs) / 1000L
            val wasCapped = rawSec > MAX_CATCHUP_SECONDS
            return ElapsedDeltaResult(
                elapsedSeconds = rawSec.coerceIn(0L, MAX_CATCHUP_SECONDS.toLong()).toInt(),
                usedMonotonicClock = true,
                wasCapped = wasCapped,
                needsReanchor = false,
            )
        }

        // First anchor (or reboot where elapsedRealtime reset below lastElapsedRealtimeMs).
        if (current.lastUpdatedAtMs <= 0L) {
            return ElapsedDeltaResult(0, usedMonotonicClock = false, wasCapped = false, needsReanchor = true)
        }
        // Backward wall-clock jump (e.g., transient NTP skew or stale sample): keep the existing anchor
        // intact so returning to real wall time never double-counts focus or break seconds.
        // Real Android devices stay immune to permanent wall-clock shifts via monotonic elapsedRealtimeMs.
        if (nowMs < current.lastUpdatedAtMs) {
            return ElapsedDeltaResult(0, usedMonotonicClock = false, wasCapped = false, needsReanchor = false)
        }
        val rawSec = (nowMs - current.lastUpdatedAtMs) / 1000L
        val wasCapped = rawSec > MAX_CATCHUP_SECONDS
        // If we just migrated from a rebooted monotonic clock with elapsed==0, refresh mono anchor.
        val monoNeedsInit = validMono && current.lastElapsedRealtimeMs > 0L && elapsedRealtimeMs!! < current.lastElapsedRealtimeMs
        return ElapsedDeltaResult(
            elapsedSeconds = rawSec.coerceIn(0L, MAX_CATCHUP_SECONDS.toLong()).toInt(),
            usedMonotonicClock = false,
            wasCapped = wasCapped,
            needsReanchor = monoNeedsInit && rawSec == 0L,
        )
    }

    /**
     * Advances the task-driven Pomodoro cycle by [elapsedSeconds] phase by phase so that:
     * - Focus sessions credit ONLY the active task AND add to totalFocusSeconds + totalElapsedDaySeconds.
     * - Short breaks (10m) follow focus sessions 1, 2, and 3; they add to totalBreakSeconds +
     *   totalElapsedDaySeconds and credit ZERO focus time to any task.
     * - Long break (60m) follows focus session 4; it adds to totalBreakSeconds +
     *   totalElapsedDaySeconds and credits ZERO focus time to any task.
     * - After ANY break (including the 60m long break), the cycle AUTOMATICALLY continues
     *   with the next incomplete task for [today] until no incomplete tasks remain.
     * - Advances `lastUpdatedAtMs` (and `lastElapsedRealtimeMs` when monotonic clock is active)
     *   by exact whole seconds to eliminate drift and prevent double-counting on reopen.
     */
    fun advanceWithTasks(
        current: DailyPlannerTimerState,
        tasks: List<PlannerTask>,
        elapsedSeconds: Int,
        today: String,
        nowMs: Long,
        elapsedRealtimeMs: Long? = null,
        usedMonotonicClock: Boolean = false,
        wasCapped: Boolean = false,
    ): TaskDrivenAdvanceResult {
        val stuckAtZero = current.running && current.remainingSeconds <= 0
        if (!current.running || (elapsedSeconds <= 0 && !stuckAtZero)) {
            return TaskDrivenAdvanceResult(
                state = current,
                tasks = tasks,
                focusSecondsEarned = 0,
                breakSecondsElapsed = 0,
                completedFocusBlocks = 0,
                completedLongBreak = false,
                completedTaskIds = emptyList(),
                phaseChanged = false,
            )
        }

        var state = current
        val mutableTasks = tasks.toMutableList()
        val completedTaskIds = mutableListOf<String>()
        var remaining = elapsedSeconds.coerceAtLeast(0)
        var totalFocusEarned = 0
        var totalBreakElapsed = 0
        var completedFocusBlocks = 0
        var completedLongBreak = false
        var phaseChanged = false

        // Guarantee an immediate transition if a restored running timer sat at remainingSeconds == 0.
        if (remaining == 0 && state.remainingSeconds <= 0 && state.running) {
            if (state.phase == DailyTimerPhase.FOCUS) completedFocusBlocks += 1
            if (state.phase == DailyTimerPhase.LONG_BREAK) completedLongBreak = true
            state = transitionAfterPhaseComplete(state, mutableTasks, today)
            phaseChanged = true
        }

        while (remaining > 0 && state.running) {
            val phaseLeft = state.remainingSeconds.coerceAtLeast(0)
            if (phaseLeft == 0) {
                val transitioned = transitionAfterPhaseComplete(state, mutableTasks, today)
                if (state.phase == DailyTimerPhase.FOCUS) completedFocusBlocks += 1
                if (state.phase == DailyTimerPhase.LONG_BREAK) completedLongBreak = true
                state = transitioned
                phaseChanged = true
                continue
            }

            val step = minOf(remaining, phaseLeft)

            if (state.phase == DailyTimerPhase.FOCUS) {
                val focusResult = applyFocusChunk(
                    tasks = mutableTasks,
                    activeTaskId = state.activeTaskId,
                    seconds = step,
                    today = today,
                    nowMs = nowMs,
                )
                totalFocusEarned += focusResult.creditedSeconds
                completedTaskIds += focusResult.completedIds
                state = state.copy(
                    activeTaskId = focusResult.nextActiveTaskId,
                    totalFocusSeconds = state.totalFocusSeconds + step,
                    totalElapsedDaySeconds = state.totalElapsedDaySeconds + step,
                )
            } else {
                // Short (10m) and Long (60m) breaks count toward total elapsed day time,
                // never toward any task's required focus workload.
                totalBreakElapsed += step
                state = state.copy(
                    totalBreakSeconds = state.totalBreakSeconds + step,
                    totalElapsedDaySeconds = state.totalElapsedDaySeconds + step,
                )
            }

            remaining -= step
            val nextPhaseLeft = phaseLeft - step
            state = state.copy(remainingSeconds = nextPhaseLeft)

            if (nextPhaseLeft == 0) {
                if (state.phase == DailyTimerPhase.FOCUS) {
                    completedFocusBlocks += 1
                } else if (state.phase == DailyTimerPhase.LONG_BREAK) {
                    completedLongBreak = true
                }
                state = transitionAfterPhaseComplete(state, mutableTasks, today)
                phaseChanged = true
            }
        }

        val nextWallTimestamp = if (state.running && !wasCapped && !usedMonotonicClock && current.lastUpdatedAtMs > 0L && elapsedSeconds > 0) {
            current.lastUpdatedAtMs + elapsedSeconds * 1000L
        } else {
            nowMs
        }
        val safeMonoNow = elapsedRealtimeMs?.coerceAtLeast(0L) ?: 0L
        val nextMonoTimestamp = when {
            !state.running || wasCapped || elapsedRealtimeMs == null -> safeMonoNow
            usedMonotonicClock && current.lastElapsedRealtimeMs > 0L && elapsedSeconds > 0 ->
                current.lastElapsedRealtimeMs + elapsedSeconds * 1000L
            else -> safeMonoNow
        }

        return TaskDrivenAdvanceResult(
            state = state.copy(
                lastUpdatedAtMs = nextWallTimestamp,
                lastElapsedRealtimeMs = nextMonoTimestamp,
            ),
            tasks = mutableTasks,
            focusSecondsEarned = totalFocusEarned,
            breakSecondsElapsed = totalBreakElapsed,
            completedFocusBlocks = completedFocusBlocks,
            completedLongBreak = completedLongBreak,
            completedTaskIds = completedTaskIds.distinct(),
            phaseChanged = phaseChanged,
        )
    }

    private fun transitionAfterPhaseComplete(
        state: DailyPlannerTimerState,
        tasks: List<PlannerTask>,
        today: String,
    ): DailyPlannerTimerState {
        val nextTaskId = state.activeTaskId
            ?.takeIf { id -> tasks.any { it.id == id && !it.completed && it.scheduledDate == today } }
            ?: nextIncompleteTaskForDay(tasks, today)?.id

        val safeSession = state.sessionNumber.coerceIn(1, SESSIONS_BEFORE_LONG_BREAK)
        return when (state.phase) {
            DailyTimerPhase.FOCUS -> {
                val nextCompleted = state.completedFocusSessions + 1
                if (safeSession >= SESSIONS_BEFORE_LONG_BREAK) {
                    state.copy(
                        phase = DailyTimerPhase.LONG_BREAK,
                        sessionNumber = SESSIONS_BEFORE_LONG_BREAK,
                        completedFocusSessions = nextCompleted,
                        remainingSeconds = LONG_BREAK_DURATION_SECONDS,
                        activeTaskId = nextTaskId,
                        running = true,
                    )
                } else {
                    state.copy(
                        phase = DailyTimerPhase.SHORT_BREAK,
                        sessionNumber = safeSession,
                        completedFocusSessions = nextCompleted,
                        remainingSeconds = SHORT_BREAK_DURATION_SECONDS,
                        activeTaskId = nextTaskId,
                        running = true,
                    )
                }
            }
            DailyTimerPhase.SHORT_BREAK -> {
                val nextSession = (safeSession + 1).coerceIn(1, SESSIONS_BEFORE_LONG_BREAK)
                if (nextTaskId == null) {
                    // Preserve the 4-session cycle even when all current tasks are done so adding
                    // another task later continues at the next session instead of resetting to 1.
                    state.copy(
                        phase = DailyTimerPhase.FOCUS,
                        sessionNumber = nextSession,
                        remainingSeconds = FOCUS_DURATION_SECONDS,
                        activeTaskId = null,
                        running = false,
                    )
                } else {
                    state.copy(
                        phase = DailyTimerPhase.FOCUS,
                        sessionNumber = nextSession,
                        remainingSeconds = FOCUS_DURATION_SECONDS,
                        activeTaskId = nextTaskId,
                        running = true,
                    )
                }
            }
            DailyTimerPhase.LONG_BREAK -> {
                val nextCycles = state.completedCycles + 1
                if (nextTaskId == null) {
                    state.copy(
                        phase = DailyTimerPhase.FOCUS,
                        sessionNumber = 1,
                        completedCycles = nextCycles,
                        remainingSeconds = FOCUS_DURATION_SECONDS,
                        activeTaskId = null,
                        running = false,
                    )
                } else {
                    // Automatically continue with remaining tasks after the 60-minute long break.
                    state.copy(
                        phase = DailyTimerPhase.FOCUS,
                        sessionNumber = 1,
                        completedCycles = nextCycles,
                        remainingSeconds = FOCUS_DURATION_SECONDS,
                        activeTaskId = nextTaskId,
                        running = true,
                    )
                }
            }
        }
    }

    private data class FocusChunkResult(
        val creditedSeconds: Int,
        val nextActiveTaskId: String?,
        val completedIds: List<String>,
    )

    private fun applyFocusChunk(
        tasks: MutableList<PlannerTask>,
        activeTaskId: String?,
        seconds: Int,
        today: String,
        nowMs: Long,
    ): FocusChunkResult {
        if (seconds <= 0) {
            return FocusChunkResult(0, activeTaskId, emptyList())
        }
        var remaining = seconds
        var credited = 0
        val completedIds = mutableListOf<String>()
        var currentTargetId = activeTaskId

        while (remaining > 0) {
            var idx = tasks.indexOfFirst { it.id == currentTargetId && !it.completed && it.scheduledDate == today }
            if (idx == -1) {
                idx = tasks.indexOfFirst { !it.completed && it.scheduledDate == today }
            }
            if (idx == -1) {
                currentTargetId = null
                break
            }

            val task = tasks[idx]
            currentTargetId = task.id
            val required = requiredFocusSeconds(task)
            val needed = (required - task.focusedSeconds).coerceAtLeast(0)
            if (needed == 0) {
                tasks[idx] = task.copy(completed = true, completedAt = task.completedAt ?: nowMs)
                completedIds += task.id
                currentTargetId = nextIncompleteTaskForDay(tasks, today)?.id
                continue
            }

            val credit = minOf(remaining, needed)
            val nextFocused = task.focusedSeconds + credit
            val finished = nextFocused >= required
            tasks[idx] = task.copy(
                focusedSeconds = nextFocused,
                completed = finished,
                completedAt = if (finished) nowMs else null,
            )
            remaining -= credit
            credited += credit
            if (finished) {
                completedIds += task.id
                currentTargetId = nextIncompleteTaskForDay(tasks, today)?.id
            }
        }

        return FocusChunkResult(credited, currentTargetId, completedIds)
    }

    fun formatCountdown(totalSeconds: Int): String {
        val clamped = totalSeconds.coerceAtLeast(0)
        val mm = clamped / 60
        val ss = clamped % 60
        return "%02d:%02d".format(mm, ss)
    }

    fun formatElapsedTime(totalSeconds: Int): String {
        val clamped = totalSeconds.coerceAtLeast(0)
        val hh = clamped / 3600
        val mm = (clamped % 3600) / 60
        val ss = clamped % 60
        return if (hh > 0) "%d:%02d:%02d".format(hh, mm, ss) else "%02d:%02d".format(mm, ss)
    }

    fun formatMinutes(seconds: Int): String {
        val mins = (seconds.coerceAtLeast(0)) / 60
        return "${mins}m"
    }

    fun formatFocusedMinutes(seconds: Int): String = formatMinutes(seconds)

    fun formatDurationLabel(task: PlannerTask, lang: AppLanguage): String {
        val hrs = estimatedHours(task)
        return if (hrs == 1) {
            lang.tx("1 hr", "ساعة واحدة", "1 h")
        } else {
            lang.tx("$hrs hrs", "$hrs ساعات", "$hrs h")
        }
    }

    fun phaseProgress(state: DailyPlannerTimerState): Float {
        val total = durationSecondsFor(state.phase).coerceAtLeast(1)
        return ((total - state.remainingSeconds).toFloat() / total.toFloat()).coerceIn(0f, 1f)
    }

    fun phaseLabel(phase: DailyTimerPhase, lang: AppLanguage): String = when (phase) {
        DailyTimerPhase.FOCUS -> lang.tx("Focus Session", "جلسة تركيز", "Session Focus")
        DailyTimerPhase.SHORT_BREAK -> lang.tx("Short Break (10m)", "استراحة قصيرة (10 د)", "Pause courte (10 min)")
        DailyTimerPhase.LONG_BREAK -> lang.tx("Long Break (60m)", "استراحة طويلة (60 د)", "Pause longue (60 min)")
    }

    fun sessionLabel(state: DailyPlannerTimerState, lang: AppLanguage): String = when (state.phase) {
        DailyTimerPhase.FOCUS -> lang.tx(
            "Session ${state.sessionNumber} of $SESSIONS_BEFORE_LONG_BREAK",
            "الجلسة ${state.sessionNumber} من $SESSIONS_BEFORE_LONG_BREAK",
            "Session ${state.sessionNumber} sur $SESSIONS_BEFORE_LONG_BREAK",
        )
        DailyTimerPhase.SHORT_BREAK -> lang.tx(
            "Short break after session ${state.sessionNumber} of $SESSIONS_BEFORE_LONG_BREAK",
            "استراحة قصيرة بعد الجلسة ${state.sessionNumber} من $SESSIONS_BEFORE_LONG_BREAK",
            "Pause courte après session ${state.sessionNumber} sur $SESSIONS_BEFORE_LONG_BREAK",
        )
        DailyTimerPhase.LONG_BREAK -> lang.tx(
            "Long break · 4 of 4 focus sessions complete",
            "استراحة طويلة · اكتملت 4 من 4 جلسات",
            "Pause longue · 4 sur 4 terminées",
        )
    }
}
