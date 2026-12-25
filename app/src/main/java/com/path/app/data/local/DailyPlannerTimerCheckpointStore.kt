package com.path.app.data.local

import android.content.Context
import android.content.SharedPreferences
import com.path.app.domain.model.DailyPlannerTimerState
import com.path.app.domain.model.DailyTimerPhase
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileOutputStream

/**
 * Tiny, dedicated durable checkpoint for the Daily Planner Pomodoro state.
 * Kept separate from the large 66-entity `path_state_v1.json` snapshot so that:
 * - Every start, pause, resume, reset, task update, and countdown tick persists in < 1 ms.
 * - Writes use unique temp files + `fd.sync()` + atomic rename (and synchronous SharedPreferences
 *   `commit()` mirror on Android devices when `appContext` is provided).
 * - Even if `path_state_v1.json` is missing, stale, or fails to decode, the exact active task,
 *   phase, remaining countdown, session number, accumulated focus seconds, running/paused flag,
 *   timestamp, and task queue order are reliably restored.
 */
@Serializable
data class DailyPlannerTimerCheckpoint(
    val timer: DailyPlannerTimerState,
    val taskFocusedSeconds: Map<String, Int> = emptyMap(),
    val taskCompletedIds: Set<String> = emptySet(),
    val taskCompletedAtById: Map<String, Long> = emptyMap(),
    val taskQueueOrder: List<String> = emptyList(),
    val savedAtMs: Long = 0L,
    val revision: Long = 0L,
)

class DailyPlannerTimerCheckpointStore(
    private val rootDir: File,
    appContext: Context? = null,
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        prettyPrint = false
    }

    private val checkpointFile: File get() = File(rootDir, FILE_NAME)
    private val prefs: SharedPreferences? = appContext?.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val lock = Any()
    private var lastRevision: Long = 0L

    fun load(): DailyPlannerTimerCheckpoint? = synchronized(lock) {
        val fromFile = readFromFile()
        val fromPrefs = readFromPrefs()
        val best = when {
            fromFile == null -> fromPrefs
            fromPrefs == null -> fromFile
            fromPrefs.revision > fromFile.revision -> fromPrefs
            fromFile.revision > fromPrefs.revision -> fromFile
            fromPrefs.savedAtMs >= fromFile.savedAtMs -> fromPrefs
            else -> fromFile
        }
        if (best != null && best.revision > lastRevision) {
            lastRevision = best.revision
        }
        best
    }

    fun saveFromSnapshot(
        snapshot: PathAppSnapshot,
        savedAtMs: Long = System.currentTimeMillis(),
    ): DailyPlannerTimerCheckpoint = synchronized(lock) {
        val nextRev = lastRevision + 1L
        val checkpoint = DailyPlannerTimerCheckpoint(
            timer = snapshot.dailyPlannerTimer,
            taskFocusedSeconds = snapshot.tasks.associate { it.id to it.focusedSeconds.coerceAtLeast(0) },
            taskCompletedIds = snapshot.tasks.filter { it.completed }.mapTo(LinkedHashSet()) { it.id },
            taskCompletedAtById = snapshot.tasks.mapNotNull { t -> t.completedAt?.let { t.id to it } }.toMap(),
            taskQueueOrder = snapshot.tasks.map { it.id },
            savedAtMs = savedAtMs,
            revision = nextRev,
        )
        writeCheckpoint(checkpoint)
        lastRevision = nextRev
        checkpoint
    }

    fun clear() = synchronized(lock) {
        runCatching { checkpointFile.delete() }
        runCatching { prefs?.edit()?.remove(PREFS_KEY)?.commit() }
        lastRevision = 0L
    }

    /**
     * Reconciles a durable [checkpoint] onto [snapshot] without ever downgrading newer state,
     * dropping accumulated focus seconds, or scrambling the task queue order.
     */
    fun applyToSnapshot(
        snapshot: PathAppSnapshot,
        checkpoint: DailyPlannerTimerCheckpoint?,
        preserveTimerState: Boolean,
    ): PathAppSnapshot {
        if (checkpoint == null) return snapshot

        val nextTasks = if (snapshot.tasks.isEmpty()) {
            snapshot.tasks
        } else {
            val orderIndex = checkpoint.taskQueueOrder.withIndex().associate { (i, id) -> id to i }
            snapshot.tasks.map { task ->
                val cpFocused = checkpoint.taskFocusedSeconds[task.id] ?: 0
                val mergedFocused = maxOf(task.focusedSeconds, cpFocused)
                val cpCompleted = task.id in checkpoint.taskCompletedIds
                val mergedCompleted = task.completed || cpCompleted
                val mergedCompletedAt = if (mergedCompleted) {
                    task.completedAt ?: checkpoint.taskCompletedAtById[task.id]
                } else {
                    null
                }
                task.copy(
                    focusedSeconds = mergedFocused,
                    completed = mergedCompleted,
                    completedAt = mergedCompletedAt,
                )
            }.sortedWith(
                compareBy<PlannerTask>(
                    { orderIndex[it.id] ?: Int.MAX_VALUE },
                    { it.scheduledDate },
                    { it.startTime ?: "99:99" },
                    { it.createdAt },
                    { it.id },
                )
            )
        }

        val nextTimer = normalizeTimerBounds(
            pickNewerTimerState(
                snapTimer = snapshot.dailyPlannerTimer,
                cpTimer = checkpoint.timer,
            )
        )

        return snapshot.copy(
            tasks = nextTasks,
            dailyPlannerTimer = nextTimer,
        )
    }

    /**
     * Picks the newer timer state without ever downgrading a checkpointed SHORT_BREAK or
     * LONG_BREAK back to a stale FOCUS state when timestamps tie.
     */
    private fun pickNewerTimerState(
        snapTimer: DailyPlannerTimerState,
        cpTimer: DailyPlannerTimerState,
    ): DailyPlannerTimerState {
        if (cpTimer.lastUpdatedAtMs > snapTimer.lastUpdatedAtMs) return cpTimer
        if (snapTimer.lastUpdatedAtMs > cpTimer.lastUpdatedAtMs) return snapTimer
        if (cpTimer.dayStarted && !snapTimer.dayStarted) return cpTimer
        if (snapTimer.dayStarted && !cpTimer.dayStarted) return snapTimer
        if (cpTimer.completedCycles > snapTimer.completedCycles) return cpTimer
        if (snapTimer.completedCycles > cpTimer.completedCycles) return snapTimer
        if (cpTimer.completedFocusSessions > snapTimer.completedFocusSessions) return cpTimer
        if (snapTimer.completedFocusSessions > cpTimer.completedFocusSessions) return snapTimer
        if (cpTimer.sessionNumber > snapTimer.sessionNumber) return cpTimer
        if (snapTimer.sessionNumber > cpTimer.sessionNumber) return snapTimer
        val cpIsBreak = cpTimer.phase != DailyTimerPhase.FOCUS
        val snapIsBreak = snapTimer.phase != DailyTimerPhase.FOCUS
        if (cpIsBreak && !snapIsBreak) return cpTimer
        if (snapIsBreak && !cpIsBreak) return snapTimer
        if (cpTimer.totalElapsedDaySeconds > snapTimer.totalElapsedDaySeconds) return cpTimer
        if (snapTimer.totalElapsedDaySeconds > cpTimer.totalElapsedDaySeconds) return snapTimer
        if (cpTimer.phase == snapTimer.phase && cpTimer.remainingSeconds < snapTimer.remainingSeconds) return cpTimer
        return snapTimer
    }

    private fun normalizeTimerBounds(timer: DailyPlannerTimerState): DailyPlannerTimerState {
        val maxSec = com.path.app.domain.model.DailyPlannerTimerEngine.durationSecondsFor(timer.phase)
        val safeSession = timer.sessionNumber.coerceIn(1, com.path.app.domain.model.DailyPlannerTimerEngine.SESSIONS_BEFORE_LONG_BREAK)
        val safeRemaining = timer.remainingSeconds.coerceIn(0, maxSec)
        return if (safeSession == timer.sessionNumber && safeRemaining == timer.remainingSeconds) {
            timer
        } else {
            timer.copy(sessionNumber = safeSession, remainingSeconds = safeRemaining)
        }
    }

    /**
     * Guard helper: returns true when [timer] points to a task ID that isn't present in [tasks] yet
     * (e.g., while cloud sync is still restoring tasks after a corrupted snapshot file).
     */
    fun isWaitingForTaskRecord(timer: DailyPlannerTimerState, tasks: List<PlannerTask>): Boolean {
        val activeId = timer.activeTaskId ?: return false
        if (tasks.any { it.id == activeId }) return false
        return timer.phase == DailyTimerPhase.FOCUS || tasks.isEmpty()
    }

    private fun writeCheckpoint(checkpoint: DailyPlannerTimerCheckpoint) {
        val encoded = json.encodeToString(checkpoint)
        runCatching {
            rootDir.mkdirs()
            val tmp = File(rootDir, "$FILE_NAME.${Thread.currentThread().id}.${System.nanoTime()}.tmp")
            try {
                FileOutputStream(tmp).use { fos ->
                    fos.write(encoded.toByteArray(Charsets.UTF_8))
                    fos.flush()
                    fos.fd.sync()
                }
                if (!tmp.renameTo(checkpointFile)) {
                    FileOutputStream(checkpointFile).use { fos ->
                        fos.write(encoded.toByteArray(Charsets.UTF_8))
                        fos.flush()
                        fos.fd.sync()
                    }
                }
            } finally {
                if (tmp.exists()) tmp.delete()
            }
        }
        // Synchronous commit() mirror for Android devices so immediate kill after ON_PAUSE/pause cannot lose state.
        runCatching {
            prefs?.edit()?.putString(PREFS_KEY, encoded)?.commit()
        }
    }

    private fun readFromFile(): DailyPlannerTimerCheckpoint? {
        if (!checkpointFile.exists()) return null
        return runCatching {
            val raw = checkpointFile.readText(Charsets.UTF_8)
            json.decodeFromString<DailyPlannerTimerCheckpoint>(raw)
        }.getOrNull()
    }

    private fun readFromPrefs(): DailyPlannerTimerCheckpoint? {
        val raw = prefs?.getString(PREFS_KEY, null) ?: return null
        return runCatching {
            json.decodeFromString<DailyPlannerTimerCheckpoint>(raw)
        }.getOrNull()
    }

    companion object {
        private const val FILE_NAME = "daily_planner_timer_v1.json"
        private const val PREFS_NAME = "path_daily_timer_checkpoint_v1"
        private const val PREFS_KEY = "checkpoint_json"
    }
}
