package com.path.app

import com.path.app.data.firebase.FullPersonalRestore
import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.firebase.PathCloudSyncBridge
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.model.DailyPlannerTimerEngine
import com.path.app.domain.model.DailyPlannerTimerState
import com.path.app.domain.model.DailyTimerPhase
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import com.path.app.ui.state.SubOverlay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.LocalDate

class DailyPlannerTimerAndTaskRulesTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun newRepo(dir: File): DefaultPathRepository = DefaultPathRepository(
        store = LocalPathStore(dir),
        remote = RenderPathGateway("http://127.0.0.1:1"),
        brokerClient = PathAuthBrokerClient(baseUrl = ""),
    )

    private fun task(
        id: String,
        title: String,
        hours: Int,
        today: String = LocalDate.now().toString(),
        startTime: String? = null,
        completed: Boolean = false,
        focusedSeconds: Int = 0,
        createdAt: Long = 100L,
    ) = PlannerTask(
        id = id,
        userId = "u1",
        title = title,
        subject = title,
        scheduledDate = today,
        startTime = startTime,
        durationMinutes = hours * 60,
        isRequired = true,
        completed = completed,
        focusedSeconds = focusedSeconds,
        createdAt = createdAt,
    )

    @Test
    fun taskDurationRules_enforceOneToFourHourIncrements() = runBlocking {
        val dir = tempFolder.newFolder("duration_bounds")
        val repo = newRepo(dir)
        val today = LocalDate.now().toString()
        repo.hydrate()

        // Below 1h rounds to 1h (60m -> 1 focus session = 50m)
        repo.upsertTask(PlannerTask("low", "u1", "Short", scheduledDate = today, durationMinutes = 20))
        // Above 4h caps to 4h (240m -> 4 focus sessions = 200m)
        repo.upsertTask(PlannerTask("high", "u1", "Huge", scheduledDate = today, durationMinutes = 400))
        // Exact 1..4h stay exact
        repo.upsertTask(task("h1", "One Hour", 1, today))
        repo.upsertTask(task("h2", "Two Hours", 2, today))
        repo.upsertTask(task("h3", "Three Hours", 3, today))
        repo.upsertTask(task("h4", "Four Hours", 4, today))

        val byId = repo.snapshot.value.tasks.associateBy { it.id }
        assertEquals(60, byId.getValue("low").durationMinutes)
        assertEquals(1, DailyPlannerTimerEngine.requiredFocusSessions(byId.getValue("low")))
        assertEquals(240, byId.getValue("high").durationMinutes)
        assertEquals(4, DailyPlannerTimerEngine.requiredFocusSessions(byId.getValue("high")))

        assertEquals(1, DailyPlannerTimerEngine.requiredFocusSessions(byId.getValue("h1")))
        assertEquals(50 * 60, DailyPlannerTimerEngine.requiredFocusSeconds(byId.getValue("h1")))
        assertEquals(2, DailyPlannerTimerEngine.requiredFocusSessions(byId.getValue("h2")))
        assertEquals(100 * 60, DailyPlannerTimerEngine.requiredFocusSeconds(byId.getValue("h2")))
        assertEquals(3, DailyPlannerTimerEngine.requiredFocusSessions(byId.getValue("h3")))
        assertEquals(150 * 60, DailyPlannerTimerEngine.requiredFocusSeconds(byId.getValue("h3")))
        assertEquals(4, DailyPlannerTimerEngine.requiredFocusSessions(byId.getValue("h4")))
        assertEquals(200 * 60, DailyPlannerTimerEngine.requiredFocusSeconds(byId.getValue("h4")))
    }

    @Test
    fun oneHourTask_completesAfterOne50MinFocusSession_thenShortBreak_thenStopsWhenNoMoreTasks() = runBlocking {
        val dir = tempFolder.newFolder("one_hour_task")
        val repo = newRepo(dir)
        val today = LocalDate.now().toString()
        repo.hydrate()

        // Pressing Start My Day with NO tasks must NOT start
        repo.startPlannerDay(nowMs = 1_000_000L)
        assertFalse(repo.snapshot.value.dailyPlannerTimer.dayStarted)
        assertFalse(repo.snapshot.value.dailyPlannerTimer.running)

        repo.upsertTask(task("t1", "Math 1h", 1, today))
        val t0 = 1_000_000L
        repo.startPlannerDay(nowMs = t0)
        assertTrue(repo.snapshot.value.dailyPlannerTimer.dayStarted)
        assertEquals("t1", repo.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertEquals(50 * 60, repo.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // 49m59s: still incomplete
        repo.tickPlannerTimer(nowMs = t0 + (50 * 60 - 1) * 1000L)
        assertFalse(repo.snapshot.value.tasks.first { it.id == "t1" }.completed)

        // 50m00s: task completes, 10m short break starts automatically
        repo.tickPlannerTimer(nowMs = t0 + 50 * 60 * 1000L)
        val t1Done = repo.snapshot.value.tasks.first { it.id == "t1" }
        assertTrue(t1Done.completed)
        assertEquals(50 * 60, t1Done.focusedSeconds)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(10 * 60, repo.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(1, repo.snapshot.value.focusSessions.size)

        // Break ends with no remaining tasks -> stops cleanly
        repo.tickPlannerTimer(nowMs = t0 + 60 * 60 * 1000L)
        assertFalse(repo.snapshot.value.dailyPlannerTimer.running)
        assertNull(repo.snapshot.value.dailyPlannerTimer.activeTaskId)
    }

    @Test
    fun twoHourTask_requiresTwo50MinFocusSessions_breaksDoNotCount() = runBlocking {
        val dir = tempFolder.newFolder("two_hour_task")
        val repo = newRepo(dir)
        val today = LocalDate.now().toString()
        repo.hydrate()

        repo.upsertTask(task("t2h", "Physics 2h", 2, today))
        val t0 = 2_000_000L
        repo.startPlannerDay(nowMs = t0)

        // End of Focus 1 (50m) -> STILL incomplete (50/100m, 1/2 sessions), Short Break 1 starts
        repo.tickPlannerTimer(nowMs = t0 + 50 * 60 * 1000L)
        var t = repo.snapshot.value.tasks.first { it.id == "t2h" }
        assertFalse(t.completed)
        assertEquals(50 * 60, t.focusedSeconds)
        assertEquals(1, DailyPlannerTimerEngine.completedFocusSessionsFor(t))
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)

        // End of Short Break 1 (60m total) -> break did NOT count toward focus; Focus 2 starts on SAME task
        repo.tickPlannerTimer(nowMs = t0 + 60 * 60 * 1000L)
        t = repo.snapshot.value.tasks.first { it.id == "t2h" }
        assertFalse(t.completed)
        assertEquals(50 * 60, t.focusedSeconds)
        assertEquals(DailyTimerPhase.FOCUS, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(2, repo.snapshot.value.dailyPlannerTimer.sessionNumber)
        assertEquals("t2h", repo.snapshot.value.dailyPlannerTimer.activeTaskId)

        // End of Focus 2 (110m total) -> 100m focused -> COMPLETED! Short Break 2 starts
        repo.tickPlannerTimer(nowMs = t0 + 110 * 60 * 1000L)
        t = repo.snapshot.value.tasks.first { it.id == "t2h" }
        assertTrue(t.completed)
        assertEquals(100 * 60, t.focusedSeconds)
        assertEquals(2, DailyPlannerTimerEngine.completedFocusSessionsFor(t))
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)
    }

    @Test
    fun threeHourAndFourHourTasks_andFull50_10_4_60_ContinuousCycle() = runBlocking {
        val dir = tempFolder.newFolder("full_cycle")
        val repo = newRepo(dir)
        val today = LocalDate.now().toString()
        repo.hydrate()

        // Task A = 3h (sessions 1, 2, 3), Task B = 2h (session 4 -> 60m long break -> cycle 2 session 1!)
        repo.upsertTask(task("a", "Chemistry 3h", 3, today, startTime = "08:00"))
        repo.upsertTask(task("b", "Biology 2h", 2, today, startTime = "11:00"))
        val t0 = 5_000_000L
        repo.startPlannerDay(nowMs = t0)
        assertEquals("a", repo.snapshot.value.dailyPlannerTimer.activeTaskId)

        // 3 focus blocks (150m) + 2 short breaks (20m) = 170m -> Task A completes, Task B becomes active, Short Break 3 starts
        repo.tickPlannerTimer(nowMs = t0 + 170 * 60 * 1000L)
        assertTrue(repo.snapshot.value.tasks.first { it.id == "a" }.completed)
        assertFalse(repo.snapshot.value.tasks.first { it.id == "b" }.completed)
        assertEquals(0, repo.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(3, repo.snapshot.value.dailyPlannerTimer.sessionNumber)
        assertEquals("b", repo.snapshot.value.dailyPlannerTimer.activeTaskId)

        // +10m short break + 50m Focus 4 = 230m -> Task B has 50m/100m, 60-minute LONG BREAK starts!
        repo.tickPlannerTimer(nowMs = t0 + 230 * 60 * 1000L)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)
        assertFalse(repo.snapshot.value.tasks.first { it.id == "b" }.completed)
        assertEquals(DailyTimerPhase.LONG_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(4, repo.snapshot.value.dailyPlannerTimer.sessionNumber)
        assertEquals(60 * 60, repo.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // +60m long break = 290m -> Long break credited 0; AUTOMATICALLY resumes Focus 1 of Cycle 2 on Task B!
        repo.tickPlannerTimer(nowMs = t0 + 290 * 60 * 1000L)
        val afterLong = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, afterLong.phase)
        assertEquals(1, afterLong.sessionNumber)
        assertEquals(1, afterLong.completedCycles)
        assertTrue(afterLong.running)
        assertEquals("b", afterLong.activeTaskId)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)

        // +50m Focus 1 (cycle 2) = 340m -> Task B completes (100m/100m)!
        repo.tickPlannerTimer(nowMs = t0 + 340 * 60 * 1000L)
        assertTrue(repo.snapshot.value.tasks.first { it.id == "b" }.completed)
        assertEquals(100 * 60, repo.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)
        assertEquals(5, repo.snapshot.value.focusSessions.size)
    }

    @Test
    fun fourHourTask_hitsLongBreakOnExactCompletion() = runBlocking {
        val dir = tempFolder.newFolder("four_hour_task")
        val repo = newRepo(dir)
        val today = LocalDate.now().toString()
        repo.hydrate()

        repo.upsertTask(task("t4h", "History 4h", 4, today))
        val t0 = 9_000_000L
        repo.startPlannerDay(nowMs = t0)

        // 4 focus sessions (200m) + 3 short breaks (30m) = 230m
        repo.tickPlannerTimer(nowMs = t0 + 230 * 60 * 1000L)
        val done = repo.snapshot.value.tasks.first { it.id == "t4h" }
        assertTrue(done.completed)
        assertEquals(200 * 60, done.focusedSeconds)
        assertEquals(4, DailyPlannerTimerEngine.completedFocusSessionsFor(done))
        assertEquals(DailyTimerPhase.LONG_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(60 * 60, repo.snapshot.value.dailyPlannerTimer.remainingSeconds)
    }

    @Test
    fun creatingTappingAndSkipping_cannotCompleteOrSkipTasks() = runBlocking {
        val dir = tempFolder.newFolder("completion_and_skip")
        val repo = newRepo(dir)
        val today = LocalDate.now().toString()
        repo.hydrate()

        // Passing completed=true and prefilled focusedSeconds on creation must still start incomplete
        repo.upsertTask(task("t1", "First", 1, today, startTime = "08:00", completed = true, focusedSeconds = 9999))
        repo.upsertTask(task("t2", "Second", 2, today, startTime = "09:00"))

        val t1 = repo.snapshot.value.tasks.first { it.id == "t1" }
        assertFalse(t1.completed)
        assertNull(t1.completedAt)
        assertEquals(0, t1.focusedSeconds)

        repo.startPlannerDay(nowMs = 10_000L)
        assertEquals("t1", repo.snapshot.value.dailyPlannerTimer.activeTaskId)

        // Attempting to tap/toggle t1 or skip to t2 must NOT complete t1 or skip it
        repo.toggleTaskCompleted("t1")
        assertFalse(repo.snapshot.value.tasks.first { it.id == "t1" }.completed)
        repo.selectPlannerFocusTask("t2")
        assertEquals("t1", repo.snapshot.value.dailyPlannerTimer.activeTaskId)

        // Raising duration of completed task from 1h to 2h marks it incomplete again until session 2 completes
        repo.tickPlannerTimer(nowMs = 10_000L + 50 * 60 * 1000L)
        val completed = repo.snapshot.value.tasks.first { it.id == "t1" }
        assertTrue(completed.completed)
        repo.upsertTask(completed.copy(durationMinutes = 120))
        val expanded = repo.snapshot.value.tasks.first { it.id == "t1" }
        assertFalse(expanded.completed)
        assertEquals(50 * 60, expanded.focusedSeconds)
    }

    @Test
    fun persistence_reopenDuringFocusAndDuringBreak_noDoubleCount() = runBlocking {
        val dir = tempFolder.newFolder("reopen_persistence")
        val today = LocalDate.now().toString()
        val t0 = 10_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("a", "Algebra 1h", 1, today, startTime = "08:00"))
        repo1.upsertTask(task("b", "Geometry 1h", 1, today, startTime = "09:00"))
        repo1.startPlannerDay(nowMs = t0)
        // Close app during focus at 12m (with 400ms sub-second fraction to test drift/double-count guard)
        repo1.tickPlannerTimer(nowMs = t0 + 12 * 60 * 1000L + 400L, forcePersist = true)

        // Reopen app #1: same timestamp / earlier timestamp must NOT double-count
        val repo2 = newRepo(dir)
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 12 * 60 * 1000L + 400L, forcePersist = true)
        repo2.tickPlannerTimer(nowMs = t0 + 10 * 60 * 1000L, forcePersist = true) // clock skewed backward
        assertEquals(12 * 60, repo2.snapshot.value.tasks.first { it.id == "a" }.focusedSeconds)
        assertEquals(38 * 60, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // Advance into the 10-minute short break (at 54m total: 4m into short break), flush & close
        repo2.tickPlannerTimer(nowMs = t0 + 54 * 60 * 1000L, forcePersist = true)
        assertTrue(repo2.snapshot.value.tasks.first { it.id == "a" }.completed)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo2.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(6 * 60, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(0, repo2.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)

        // Reopen app #2 after break finished + 7m into Focus 2 (67m total)
        val repo3 = newRepo(dir)
        repo3.hydrate()
        repo3.tickPlannerTimer(nowMs = t0 + 67 * 60 * 1000L, forcePersist = true)
        assertEquals(DailyTimerPhase.FOCUS, repo3.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(2, repo3.snapshot.value.dailyPlannerTimer.sessionNumber)
        assertEquals("b", repo3.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertEquals(7 * 60, repo3.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)
        assertEquals(43 * 60, repo3.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // Concurrent tick calls with identical timestamp must not double-count
        listOf(1, 2, 3, 4).map {
            async { repo3.tickPlannerTimer(nowMs = t0 + 68 * 60 * 1000L) }
        }.awaitAll()
        assertEquals(8 * 60, repo3.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)
    }

    @Test
    fun deleteActiveTask_reassignsOrStopsCleanly() = runBlocking {
        val dir = tempFolder.newFolder("delete_active")
        val today = LocalDate.now().toString()
        val repo = newRepo(dir)
        repo.hydrate()
        repo.upsertTask(task("t1", "First", 1, today, startTime = "08:00"))
        repo.upsertTask(task("t2", "Second", 1, today, startTime = "09:00"))
        repo.startPlannerDay(nowMs = 1_000L)
        assertEquals("t1", repo.snapshot.value.dailyPlannerTimer.activeTaskId)

        repo.deleteTask("t1")
        assertEquals("t2", repo.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertTrue(repo.snapshot.value.dailyPlannerTimer.running)

        repo.deleteTask("t2")
        assertNull(repo.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertFalse(repo.snapshot.value.dailyPlannerTimer.running)
    }

    @Test
    fun concurrentBoundaryTicks_doNotDoubleCountOrDuplicateFocusSessions_andStandaloneTimerRemoved() = runBlocking {
        assertTrue(SubOverlay.entries.none { it.name == "FOCUS_TIMER" })
        assertTrue(SubOverlay.entries.any { it.name == "PLANNER" })

        val dir = tempFolder.newFolder("concurrent_boundary")
        val today = LocalDate.now().toString()
        val repo = newRepo(dir)
        repo.hydrate()
        repo.upsertTask(task("t1", "Math 1h", 1, today, startTime = "08:00"))
        repo.upsertTask(task("t2", "English 1h", 1, today, startTime = "09:00"))
        val t0 = 50_000_000L
        repo.startPlannerDay(nowMs = t0)

        // Fire 8 concurrent ticks crossing the exact 50-minute focus boundary simultaneously
        val boundary = t0 + 50 * 60 * 1000L
        (1..8).map {
            async(Dispatchers.Default) { repo.tickPlannerTimer(nowMs = boundary) }
        }.awaitAll()

        val t1 = repo.snapshot.value.tasks.first { it.id == "t1" }
        val t2 = repo.snapshot.value.tasks.first { it.id == "t2" }
        assertTrue(t1.completed)
        assertEquals(50 * 60, t1.focusedSeconds)
        assertFalse(t2.completed)
        assertEquals(0, t2.focusedSeconds)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(10 * 60, repo.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(1, repo.snapshot.value.focusSessions.size)
        assertEquals(1, repo.snapshot.value.dailyPlannerTimer.completedFocusSessions)
    }

    @Test
    fun regression_preHydrationFlush_doesNotWipeTimerOrMoveToNextTask() = runBlocking {
        val dir = tempFolder.newFolder("pre_hydration_flush_bug")
        val today = LocalDate.now().toString()
        val t0 = 100_000_000L

        // Session 1: Create two 1h tasks where the second ID sorts before the first ID lexicographically.
        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_z_first", "First Task 1h", 1, today, createdAt = 1_000L))
        repo1.upsertTask(task("tsk_a_second", "Second Task 1h", 1, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Work 10m, pause for 5m, resume, work 5m more (total focused = 15m, remaining = 35m).
        repo1.togglePlannerTimerPause(nowMs = t0 + 10 * 60 * 1000L)
        repo1.togglePlannerTimerPause(nowMs = t0 + 15 * 60 * 1000L)
        repo1.tickPlannerTimer(nowMs = t0 + 20 * 60 * 1000L, forcePersist = true)

        // Session 2: Simulate cold start where ON_RESUME / ON_STOP flushes BEFORE hydrate() completes.
        val repo2 = newRepo(dir)
        repo2.flushPlannerTimer(nowMs = t0 + 21 * 60 * 1000L)
        repo2.tickPlannerTimer(nowMs = t0 + 21 * 60 * 1000L, forcePersist = true)

        // Now hydrate() finishes — persisted state MUST still be completely intact!
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 22 * 60 * 1000L, forcePersist = true)

        val timer = repo2.snapshot.value.dailyPlannerTimer
        assertTrue(timer.dayStarted)
        assertTrue(timer.running)
        assertEquals(DailyTimerPhase.FOCUS, timer.phase)
        assertEquals("tsk_z_first", timer.activeTaskId)
        assertEquals(1, timer.sessionNumber)
        assertEquals((50 - 17) * 60, timer.remainingSeconds)
        assertEquals(listOf("tsk_z_first", "tsk_a_second"), repo2.snapshot.value.tasks.map { it.id })
        val first = repo2.snapshot.value.tasks.first { it.id == "tsk_z_first" }
        assertFalse(first.completed)
        assertEquals(17 * 60, first.focusedSeconds)
    }

    @Test
    fun regression_reopenDuringPausedFocus_doesNotCountPausedTimeOrReset() = runBlocking {
        val dir = tempFolder.newFolder("reopen_paused_focus")
        val today = LocalDate.now().toString()
        val t0 = 200_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_first", "Math 1h", 1, today, createdAt = 1_000L))
        repo1.upsertTask(task("tsk_second", "Physics 2h", 2, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Focus for 14m, then pause (remaining = 36m).
        repo1.togglePlannerTimerPause(nowMs = t0 + 14 * 60 * 1000L)
        assertFalse(repo1.snapshot.value.dailyPlannerTimer.running)
        assertEquals(36 * 60, repo1.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // Close app completely and wait 45 minutes while paused.
        val repo2 = newRepo(dir)
        repo2.flushPlannerTimer(nowMs = t0 + 59 * 60 * 1000L) // pre-hydration guard check
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 59 * 60 * 1000L, forcePersist = true)

        val timer = repo2.snapshot.value.dailyPlannerTimer
        assertTrue(timer.dayStarted)
        assertFalse(timer.running)
        assertEquals(DailyTimerPhase.FOCUS, timer.phase)
        assertEquals(1, timer.sessionNumber)
        assertEquals("tsk_first", timer.activeTaskId)
        assertEquals(36 * 60, timer.remainingSeconds)
        val first = repo2.snapshot.value.tasks.first { it.id == "tsk_first" }
        assertFalse(first.completed)
        assertEquals(14 * 60, first.focusedSeconds)

        // Resume after reopen: continues from 36m, NOT 50m.
        val resumeAt = t0 + 60 * 60 * 1000L
        repo2.togglePlannerTimerPause(nowMs = resumeAt)
        repo2.tickPlannerTimer(nowMs = resumeAt + 60 * 1000L, forcePersist = true)
        assertEquals(35 * 60, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(15 * 60, repo2.snapshot.value.tasks.first { it.id == "tsk_first" }.focusedSeconds)
        assertEquals("tsk_first", repo2.snapshot.value.dailyPlannerTimer.activeTaskId)
    }

    @Test
    fun regression_reopenDuringRunningFocus_preservesExactTaskPhaseAndRemainingTime() = runBlocking {
        val dir = tempFolder.newFolder("reopen_running_focus")
        val today = LocalDate.now().toString()
        val t0 = 300_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_1", "Biology 2h", 2, today, createdAt = 1_000L))
        repo1.upsertTask(task("tsk_2", "History 1h", 1, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Persist at 18m30s elapsed (31m30s left).
        repo1.tickPlannerTimer(nowMs = t0 + (18 * 60 + 30) * 1000L, forcePersist = true)

        // Close and reopen 2 minutes later (20m30s total elapsed, 29m30s left).
        val repo2 = newRepo(dir)
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + (20 * 60 + 30) * 1000L, forcePersist = true)
        // Duplicate tick with same timestamp must not double-count.
        repo2.tickPlannerTimer(nowMs = t0 + (20 * 60 + 30) * 1000L, forcePersist = true)

        val timer = repo2.snapshot.value.dailyPlannerTimer
        assertTrue(timer.dayStarted)
        assertTrue(timer.running)
        assertEquals(DailyTimerPhase.FOCUS, timer.phase)
        assertEquals(1, timer.sessionNumber)
        assertEquals("tsk_1", timer.activeTaskId)
        assertEquals((50 * 60) - (20 * 60 + 30), timer.remainingSeconds)
        assertEquals(20 * 60 + 30, repo2.snapshot.value.tasks.first { it.id == "tsk_1" }.focusedSeconds)
        assertFalse(repo2.snapshot.value.tasks.first { it.id == "tsk_1" }.completed)
        assertEquals(listOf("tsk_1", "tsk_2"), repo2.snapshot.value.tasks.map { it.id })
    }

    @Test
    fun regression_reopenDuringShortBreak_preservesBreakAndCreditsZeroFocus() = runBlocking {
        val dir = tempFolder.newFolder("reopen_short_break")
        val today = LocalDate.now().toString()
        val t0 = 400_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_1", "Algebra 1h", 1, today, createdAt = 1_000L))
        repo1.upsertTask(task("tsk_2", "English 1h", 1, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Complete Focus 1 (50m) + enter Short Break 1 by 3m (53m total -> 7m left in short break).
        repo1.tickPlannerTimer(nowMs = t0 + 53 * 60 * 1000L, forcePersist = true)

        // Close and reopen 2 minutes later (55m total -> 5m left in short break).
        val repo2 = newRepo(dir)
        repo2.flushPlannerTimer(nowMs = t0 + 55 * 60 * 1000L) // pre-hydration ignored
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 55 * 60 * 1000L, forcePersist = true)

        val timer = repo2.snapshot.value.dailyPlannerTimer
        assertTrue(timer.dayStarted)
        assertTrue(timer.running)
        assertEquals(DailyTimerPhase.SHORT_BREAK, timer.phase)
        assertEquals(1, timer.sessionNumber)
        assertEquals(1, timer.completedFocusSessions)
        assertEquals(5 * 60, timer.remainingSeconds)
        assertEquals("tsk_2", timer.activeTaskId)
        assertTrue(repo2.snapshot.value.tasks.first { it.id == "tsk_1" }.completed)
        assertEquals(0, repo2.snapshot.value.tasks.first { it.id == "tsk_2" }.focusedSeconds)
        assertFalse(repo2.snapshot.value.tasks.first { it.id == "tsk_2" }.completed)
    }

    @Test
    fun regression_reopenDuringLongBreak_preserves60MinBreakAndResumesNextTask() = runBlocking {
        val dir = tempFolder.newFolder("reopen_long_break")
        val today = LocalDate.now().toString()
        val t0 = 500_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        // 4h task fills sessions 1..4 -> triggers 60m long break; second task continues after long break.
        repo1.upsertTask(task("tsk_4h", "Physics 4h", 4, today, createdAt = 1_000L))
        repo1.upsertTask(task("tsk_next", "Chemistry 1h", 1, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        // 4 focus blocks (200m) + 3 short breaks (30m) + 15m into long break = 245m total (45m left in long break).
        repo1.tickPlannerTimer(nowMs = t0 + 245 * 60 * 1000L, forcePersist = true)

        // Close and reopen 10 minutes later (255m total -> 35m left in long break).
        val repo2 = newRepo(dir)
        repo2.flushPlannerTimer(nowMs = t0 + 255 * 60 * 1000L) // pre-hydration ignored
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 255 * 60 * 1000L, forcePersist = true)

        val timer = repo2.snapshot.value.dailyPlannerTimer
        assertTrue(timer.dayStarted)
        assertTrue(timer.running)
        assertEquals(DailyTimerPhase.LONG_BREAK, timer.phase)
        assertEquals(4, timer.sessionNumber)
        assertEquals(4, timer.completedFocusSessions)
        assertEquals(35 * 60, timer.remainingSeconds)
        assertEquals("tsk_next", timer.activeTaskId)
        assertTrue(repo2.snapshot.value.tasks.first { it.id == "tsk_4h" }.completed)
        assertEquals(0, repo2.snapshot.value.tasks.first { it.id == "tsk_next" }.focusedSeconds)

        // Finish remaining 35m of long break -> automatically enters Cycle 2 Focus 1 on tsk_next with 0 focus credited.
        repo2.tickPlannerTimer(nowMs = t0 + 290 * 60 * 1000L, forcePersist = true)
        val afterLong = repo2.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, afterLong.phase)
        assertEquals(1, afterLong.sessionNumber)
        assertEquals(1, afterLong.completedCycles)
        assertEquals("tsk_next", afterLong.activeTaskId)
        assertEquals(50 * 60, afterLong.remainingSeconds)
        assertEquals(0, repo2.snapshot.value.tasks.first { it.id == "tsk_next" }.focusedSeconds)
    }

    @Test
    fun regression_cloudRestoreMerge_preservesFocusedSecondsCreatedAtOrderAndTimerState() {
        val today = LocalDate.now().toString()
        val local = PathAppSnapshot(
            tasks = listOf(
                task("tsk_z_first", "First", 1, today, createdAt = 1_000L, focusedSeconds = 900, completed = false),
                task("tsk_a_second", "Second", 1, today, createdAt = 2_000L, focusedSeconds = 0, completed = false),
                task("tsk_m_done", "Done Locally", 1, today, createdAt = 500L, focusedSeconds = 3_000, completed = true),
            ),
            dailyPlannerTimer = DailyPlannerTimerState(
                dayStarted = true,
                phase = DailyTimerPhase.FOCUS,
                sessionNumber = 2,
                completedFocusSessions = 1,
                remainingSeconds = 2_100,
                running = true,
                activeTaskId = "tsk_z_first",
                lastUpdatedAtMs = 55_000L,
                dayDate = today,
            ),
        )
        // Firestore returns tasks in arbitrary order with focusedSeconds=0 and estimated createdAt.
        val cloudRestore = FullPersonalRestore(
            profile = null,
            settings = null,
            profileVisibility = null,
            allowFriendRequests = null,
            weekStartsOn = null,
            notificationPreferences = null,
            tasks = listOf(
                task("tsk_a_second", "Second", 1, today, createdAt = 999_999L, focusedSeconds = 0, completed = false),
                task("tsk_z_first", "First", 1, today, createdAt = 999_999L, focusedSeconds = 0, completed = false),
                task("tsk_m_done", "Done Locally", 1, today, createdAt = 999_999L, focusedSeconds = 0, completed = false),
            ),
            history = emptyList(),
            focusSessions = emptyList(),
            studyPlans = emptyList(),
            studyPlanSubjects = emptyList(),
            studyPlanTopics = emptyList(),
            dismissedSuggestions = emptyList(),
            freedomRewards = emptyList(),
            achievements = emptyList(),
            notifications = emptyList(),
            voltMessages = emptyList(),
            voltActionDate = "",
            voltActionsUsedToday = 0,
            questionBank = emptyList(),
            revisionRecommendations = emptyList(),
            backups = emptyList(),
            blockedUsers = emptyList(),
            friends = emptyList(),
            sessions = emptyList(),
            pathLockCloudPrefs = null,
        )

        val merged = PathCloudSyncBridge.mergeFullRestore(local, cloudRestore, collab = null, pendingMutations = emptyList())
        assertEquals(listOf("tsk_m_done", "tsk_z_first", "tsk_a_second"), merged.tasks.map { it.id })
        val mergedFirst = merged.tasks.first { it.id == "tsk_z_first" }
        assertEquals(900, mergedFirst.focusedSeconds)
        assertEquals(1_000L, mergedFirst.createdAt)
        assertFalse(mergedFirst.completed)
        val mergedDone = merged.tasks.first { it.id == "tsk_m_done" }
        assertTrue(mergedDone.completed)
        assertEquals(3_000, mergedDone.focusedSeconds)
        // Device-local Daily Planner timer state must remain completely untouched.
        assertEquals(local.dailyPlannerTimer, merged.dailyPlannerTimer)
    }

    @Test
    fun regression_connectivitySyncBeforeHydration_doesNotWipeRunningOrPausedTimer() = runBlocking {
        val dir = tempFolder.newFolder("connectivity_sync_race")
        val today = LocalDate.now().toString()
        val t0 = 600_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_z_first", "Math 1h", 1, today, createdAt = 1_000L))
        repo1.upsertTask(task("tsk_a_second", "Physics 2h", 2, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Run 8 minutes, then leave PATH with process terminated.
        repo1.tickPlannerTimer(nowMs = t0 + 8 * 60 * 1000L, forcePersist = true)

        // Build a repo simulating PathApplication + NetworkConnectivityMonitor firing immediately on cold start.
        val cpStore2 = com.path.app.data.local.DailyPlannerTimerCheckpointStore(dir)
        val repo2 = DefaultPathRepository(
            store = LocalPathStore(dir),
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            timerCheckpoint = cpStore2,
        )
        // Calling syncWithRenderIfAvailable() before hydrate() MUST be deferred and MUST NOT wipe disk state.
        val preSync = repo2.syncWithRenderIfAvailable()
        assertTrue(preSync is com.path.app.domain.repository.PathResult.Error)

        // Now hydrate() completes and catches up 2 more minutes (10m total elapsed, 40m left).
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 10 * 60 * 1000L, forcePersist = true)

        val runningTimer = repo2.snapshot.value.dailyPlannerTimer
        assertTrue(runningTimer.dayStarted)
        assertTrue(runningTimer.running)
        assertEquals("tsk_z_first", runningTimer.activeTaskId)
        assertEquals(DailyTimerPhase.FOCUS, runningTimer.phase)
        assertEquals(1, runningTimer.sessionNumber)
        assertEquals(40 * 60, runningTimer.remainingSeconds)
        assertEquals(10 * 60, repo2.snapshot.value.tasks.first { it.id == "tsk_z_first" }.focusedSeconds)
        assertEquals(listOf("tsk_z_first", "tsk_a_second"), repo2.snapshot.value.tasks.map { it.id })

        // Pause, simulate another cold start with pre-hydration sync call, wait 25m while paused.
        repo2.togglePlannerTimerPause(nowMs = t0 + 10 * 60 * 1000L)
        val repo3 = newRepo(dir)
        val preSyncPaused = repo3.syncWithRenderIfAvailable()
        assertTrue(preSyncPaused is com.path.app.domain.repository.PathResult.Error)
        repo3.hydrate()
        repo3.tickPlannerTimer(nowMs = t0 + 35 * 60 * 1000L, forcePersist = true)

        val pausedTimer = repo3.snapshot.value.dailyPlannerTimer
        assertTrue(pausedTimer.dayStarted)
        assertFalse(pausedTimer.running)
        assertEquals("tsk_z_first", pausedTimer.activeTaskId)
        assertEquals(40 * 60, pausedTimer.remainingSeconds)
        assertEquals(10 * 60, repo3.snapshot.value.tasks.first { it.id == "tsk_z_first" }.focusedSeconds)
        assertFalse(repo3.snapshot.value.tasks.first { it.id == "tsk_z_first" }.completed)
    }

    @Test
    fun regression_corruptedSnapshotJson_stillRestoresFromAtomicTimerCheckpoint() = runBlocking {
        val dir = tempFolder.newFolder("corrupted_snapshot_checkpoint")
        val today = LocalDate.now().toString()
        val t0 = 700_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_first", "Chemistry 1h", 1, today, createdAt = 1_000L))
        repo1.upsertTask(task("tsk_second", "Biology 1h", 1, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        repo1.tickPlannerTimer(nowMs = t0 + 12 * 60 * 1000L, forcePersist = true)

        // Corrupt path_state_v1.json (simulates truncated/incompatible snapshot decode on device).
        File(dir, "path_state_v1.json").writeText("{corrupted-json", Charsets.UTF_8)

        val repo2 = newRepo(dir)
        repo2.hydrate()
        // Timer MUST still be restored from daily_planner_timer_v1.json (NOT reset to 50:00!).
        val restored = repo2.snapshot.value.dailyPlannerTimer
        assertTrue(restored.dayStarted)
        assertTrue(restored.running)
        assertEquals("tsk_first", restored.activeTaskId)
        assertEquals(38 * 60, restored.remainingSeconds)
        assertEquals(DailyTimerPhase.FOCUS, restored.phase)
        assertEquals(1, restored.sessionNumber)

        // Even while tasks are temporarily missing, ticking MUST NOT clear activeTaskId or burn focus time.
        repo2.tickPlannerTimer(nowMs = t0 + 15 * 60 * 1000L, forcePersist = true)
        assertEquals("tsk_first", repo2.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertEquals(38 * 60, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // Once tasks return (e.g., from cloud restore with focusedSeconds=0), checkpoint restores focus & queue order.
        val cp = com.path.app.data.local.DailyPlannerTimerCheckpointStore(dir).load()
        val recoveredSnap = com.path.app.data.local.DailyPlannerTimerCheckpointStore(dir).applyToSnapshot(
            snapshot = PathAppSnapshot(
                tasks = listOf(
                    task("tsk_second", "Biology 1h", 1, today, createdAt = 999L, focusedSeconds = 0),
                    task("tsk_first", "Chemistry 1h", 1, today, createdAt = 999L, focusedSeconds = 0),
                ),
            ),
            checkpoint = cp,
            preserveTimerState = true,
        )
        assertEquals(listOf("tsk_first", "tsk_second"), recoveredSnap.tasks.map { it.id })
        assertEquals(12 * 60, recoveredSnap.tasks.first { it.id == "tsk_first" }.focusedSeconds)
        assertFalse(recoveredSnap.tasks.first { it.id == "tsk_first" }.completed)
        assertEquals("tsk_first", recoveredSnap.dailyPlannerTimer.activeTaskId)
        assertEquals(38 * 60, recoveredSnap.dailyPlannerTimer.remainingSeconds)
    }

    @Test
    fun regression_everyCountdownTickCheckpoints_beforeFiveSecondSnapshotFlush() = runBlocking {
        val dir = tempFolder.newFolder("sub_five_sec_checkpoint")
        val today = LocalDate.now().toString()
        val t0 = 800_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_1", "Algebra 1h", 1, today, createdAt = 1_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Save a copy of path_state_v1.json right at t0 (before the 5s snapshot save interval).
        val snapshotAtStart = File(dir, "path_state_v1.json").readBytes()

        // Advance 3 individual 1-second ticks (none trigger the 5s full snapshot write).
        repo1.tickPlannerTimer(nowMs = t0 + 1_000L)
        repo1.tickPlannerTimer(nowMs = t0 + 2_000L)
        repo1.tickPlannerTimer(nowMs = t0 + 3_000L)

        // Simulate abrupt process kill where path_state_v1.json stayed at t0.
        File(dir, "path_state_v1.json").writeBytes(snapshotAtStart)

        val repo2 = newRepo(dir)
        repo2.hydrate()
        assertEquals(50 * 60 - 3, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(3, repo2.snapshot.value.tasks.first { it.id == "tsk_1" }.focusedSeconds)
        assertEquals("tsk_1", repo2.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertTrue(repo2.snapshot.value.dailyPlannerTimer.running)
    }

    @Test
    fun regression_backgroundPauseAndIntentionalReset_behaveReliablyAcrossReopen() = runBlocking {
        val dir = tempFolder.newFolder("pause_and_reset_checkpoint")
        val today = LocalDate.now().toString()
        val t0 = 900_000_000L

        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("tsk_1", "Math 1h", 1, today, createdAt = 1_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Background flush after 5m running, then return at 7m -> catches up exactly 2m (no double-count).
        repo1.flushPlannerTimer(nowMs = t0 + 5 * 60 * 1000L)
        repo1.flushPlannerTimer(nowMs = t0 + 7 * 60 * 1000L)
        repo1.flushPlannerTimer(nowMs = t0 + 7 * 60 * 1000L)
        assertEquals(43 * 60, repo1.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(7 * 60, repo1.snapshot.value.tasks.first { it.id == "tsk_1" }.focusedSeconds)

        // Pause at 7m, background for 15m, return -> MUST remain paused at 43m.
        repo1.togglePlannerTimerPause(nowMs = t0 + 7 * 60 * 1000L)
        repo1.flushPlannerTimer(nowMs = t0 + 22 * 60 * 1000L)
        assertFalse(repo1.snapshot.value.dailyPlannerTimer.running)
        assertEquals(43 * 60, repo1.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(7 * 60, repo1.snapshot.value.tasks.first { it.id == "tsk_1" }.focusedSeconds)

        // Intentional Reset must persist across reopen (must NOT resurrect old checkpoint).
        repo1.resetPlannerTimer(nowMs = t0 + 23 * 60 * 1000L)
        val repo2 = newRepo(dir)
        repo2.hydrate()
        assertFalse(repo2.snapshot.value.dailyPlannerTimer.dayStarted)
        assertFalse(repo2.snapshot.value.dailyPlannerTimer.running)
        assertEquals(50 * 60, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertNull(repo2.snapshot.value.dailyPlannerTimer.activeTaskId)
    }

    @Test
    fun pomodoroCycle_exactStepByStepTransitions_1_2_3_4_andLongBreakReset() = runBlocking {
        val dir = tempFolder.newFolder("pomodoro_step_by_step")
        val today = LocalDate.now().toString()
        val repo = newRepo(dir)
        repo.hydrate()

        // 5 hours of work across 3 tasks (2h + 1h + 2h) to step through every single focus & break transition.
        repo.upsertTask(task("t1", "Math 2h", 2, today, createdAt = 1_000L))
        repo.upsertTask(task("t2", "English 1h", 1, today, createdAt = 2_000L))
        repo.upsertTask(task("t3", "Physics 2h", 2, today, createdAt = 3_000L))

        var now = 1_000_000L
        repo.startPlannerDay(nowMs = now)

        // Focus 1 (50m) -> 10m SHORT_BREAK (session 1)
        now += 50 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        var t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.SHORT_BREAK, t.phase)
        assertEquals(1, t.sessionNumber)
        assertEquals(1, t.completedFocusSessions)
        assertEquals(10 * 60, t.remainingSeconds)
        assertTrue(t.running)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "t1" }.focusedSeconds)

        // Short break 1 (10m) -> Focus 2 (50m), break credits 0 focus
        now += 10 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, t.phase)
        assertEquals(2, t.sessionNumber)
        assertEquals(50 * 60, t.remainingSeconds)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "t1" }.focusedSeconds)

        // Focus 2 (50m) -> t1 completes (100m/100m), 10m SHORT_BREAK (session 2) MUST NOT be skipped!
        now += 50 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertTrue(repo.snapshot.value.tasks.first { it.id == "t1" }.completed)
        assertEquals(100 * 60, repo.snapshot.value.tasks.first { it.id == "t1" }.focusedSeconds)
        assertEquals(DailyTimerPhase.SHORT_BREAK, t.phase)
        assertEquals(2, t.sessionNumber)
        assertEquals(2, t.completedFocusSessions)
        assertEquals(10 * 60, t.remainingSeconds)
        assertEquals("t2", t.activeTaskId)
        assertEquals(0, repo.snapshot.value.tasks.first { it.id == "t2" }.focusedSeconds)

        // Short break 2 (10m) -> Focus 3 (50m) on t2, break credits 0 focus
        now += 10 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, t.phase)
        assertEquals(3, t.sessionNumber)
        assertEquals(50 * 60, t.remainingSeconds)
        assertEquals("t2", t.activeTaskId)
        assertEquals(0, repo.snapshot.value.tasks.first { it.id == "t2" }.focusedSeconds)

        // Focus 3 (50m) -> t2 completes (50m/50m), 10m SHORT_BREAK (session 3) MUST NOT be skipped!
        now += 50 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertTrue(repo.snapshot.value.tasks.first { it.id == "t2" }.completed)
        assertEquals(DailyTimerPhase.SHORT_BREAK, t.phase)
        assertEquals(3, t.sessionNumber)
        assertEquals(3, t.completedFocusSessions)
        assertEquals(10 * 60, t.remainingSeconds)
        assertEquals("t3", t.activeTaskId)
        assertEquals(0, repo.snapshot.value.tasks.first { it.id == "t3" }.focusedSeconds)

        // Short break 3 (10m) -> Focus 4 (50m) on t3, break credits 0 focus
        now += 10 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, t.phase)
        assertEquals(4, t.sessionNumber)
        assertEquals(50 * 60, t.remainingSeconds)
        assertEquals("t3", t.activeTaskId)
        assertEquals(0, repo.snapshot.value.tasks.first { it.id == "t3" }.focusedSeconds)

        // Focus 4 (50m) -> 60m LONG_BREAK (session 4)
        now += 50 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.LONG_BREAK, t.phase)
        assertEquals(4, t.sessionNumber)
        assertEquals(4, t.completedFocusSessions)
        assertEquals(60 * 60, t.remainingSeconds)
        assertTrue(t.running)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "t3" }.focusedSeconds)
        assertFalse(repo.snapshot.value.tasks.first { it.id == "t3" }.completed)

        // Long break (60m) -> cycle resets to session 1, completedCycles = 1, continues t3 with 0 extra focus credited
        now += 60 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, t.phase)
        assertEquals(1, t.sessionNumber)
        assertEquals(1, t.completedCycles)
        assertEquals(50 * 60, t.remainingSeconds)
        assertTrue(t.running)
        assertEquals("t3", t.activeTaskId)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "t3" }.focusedSeconds)
    }

    @Test
    fun pomodoroCycle_preservedWhenQueueEmptiesAfterShortBreakAndNewTaskAdded() = runBlocking {
        val dir = tempFolder.newFolder("cycle_preserved_after_empty")
        val today = LocalDate.now().toString()
        val repo = newRepo(dir)
        repo.hydrate()

        // Only one 1-hour task initially.
        repo.upsertTask(task("t1", "Algebra 1h", 1, today, createdAt = 1_000L))
        val t0 = 2_000_000L
        repo.startPlannerDay(nowMs = t0)

        // Complete Focus 1 (50m) -> Short Break 1 starts (10m) even though no task remains.
        repo.tickPlannerTimer(nowMs = t0 + 50 * 60 * 1000L, forcePersist = true)
        assertTrue(repo.snapshot.value.tasks.first { it.id == "t1" }.completed)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(1, repo.snapshot.value.dailyPlannerTimer.sessionNumber)
        assertEquals(10 * 60, repo.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertTrue(repo.snapshot.value.dailyPlannerTimer.running)

        // Short Break 1 finishes (60m total) -> stops cleanly, BUT preserves next sessionNumber = 2!
        repo.tickPlannerTimer(nowMs = t0 + 60 * 60 * 1000L, forcePersist = true)
        assertFalse(repo.snapshot.value.dailyPlannerTimer.running)
        assertNull(repo.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertEquals(2, repo.snapshot.value.dailyPlannerTimer.sessionNumber)
        assertEquals(1, repo.snapshot.value.dailyPlannerTimer.completedFocusSessions)

        // Add Task 2 later -> resumes at Session 2 of 4 (NOT reset to Session 1)!
        repo.upsertTask(task("t2", "History 1h", 1, today, createdAt = 2_000L))
        assertEquals("t2", repo.snapshot.value.dailyPlannerTimer.activeTaskId)
        assertEquals(2, repo.snapshot.value.dailyPlannerTimer.sessionNumber)
        repo.togglePlannerTimerPause(nowMs = t0 + 65 * 60 * 1000L)
        assertTrue(repo.snapshot.value.dailyPlannerTimer.running)
        assertEquals(DailyTimerPhase.FOCUS, repo.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(2, repo.snapshot.value.dailyPlannerTimer.sessionNumber)
    }

    @Test
    fun pausedShortAndLongBreaks_surviveReopenWithoutCountingTimeOrConvertingToFocus() = runBlocking {
        val dir = tempFolder.newFolder("paused_breaks_persistence")
        val today = LocalDate.now().toString()
        val t0 = 3_000_000L

        // --- Part A: Paused 10-minute SHORT_BREAK ---
        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.upsertTask(task("t4h", "Physics 4h", 4, today, createdAt = 1_000L))
        repo1.upsertTask(task("tNext", "Biology 1h", 1, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        // Enter Short Break 1 at 50m, let 3m pass (7m left), then PAUSE.
        repo1.tickPlannerTimer(nowMs = t0 + 53 * 60 * 1000L, forcePersist = true)
        repo1.togglePlannerTimerPause(nowMs = t0 + 53 * 60 * 1000L)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo1.snapshot.value.dailyPlannerTimer.phase)
        assertFalse(repo1.snapshot.value.dailyPlannerTimer.running)
        assertEquals(7 * 60, repo1.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // Close and reopen 30 minutes later -> MUST remain paused in SHORT_BREAK with 7m left.
        val repo2 = newRepo(dir)
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 83 * 60 * 1000L, forcePersist = true)
        val pausedShort = repo2.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.SHORT_BREAK, pausedShort.phase)
        assertFalse(pausedShort.running)
        assertEquals(7 * 60, pausedShort.remainingSeconds)
        assertEquals(1, pausedShort.sessionNumber)
        assertEquals(50 * 60, repo2.snapshot.value.tasks.first { it.id == "t4h" }.focusedSeconds)

        // Resume short break and finish remaining 7m -> transitions cleanly to Focus 2, no duplicate transition.
        val resumeShortAt = t0 + 85 * 60 * 1000L
        repo2.togglePlannerTimerPause(nowMs = resumeShortAt)
        repo2.tickPlannerTimer(nowMs = resumeShortAt + 7 * 60 * 1000L, forcePersist = true)
        repo2.tickPlannerTimer(nowMs = resumeShortAt + 7 * 60 * 1000L, forcePersist = true)
        assertEquals(DailyTimerPhase.FOCUS, repo2.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(2, repo2.snapshot.value.dailyPlannerTimer.sessionNumber)
        assertEquals(50 * 60, repo2.snapshot.value.tasks.first { it.id == "t4h" }.focusedSeconds)

        // --- Part B: Paused 60-minute LONG_BREAK ---
        // Advance sessions 2, 3, 4 (3*50m focus + 2*10m short breaks = 170m) + 12m into Long Break = 182m -> 48m left.
        val pauseLongAt = resumeShortAt + (7 + 182) * 60 * 1000L
        repo2.tickPlannerTimer(nowMs = pauseLongAt, forcePersist = true)
        repo2.togglePlannerTimerPause(nowMs = pauseLongAt)
        assertEquals(DailyTimerPhase.LONG_BREAK, repo2.snapshot.value.dailyPlannerTimer.phase)
        assertFalse(repo2.snapshot.value.dailyPlannerTimer.running)
        assertEquals(48 * 60, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // Close and reopen 2 hours later -> MUST remain paused in LONG_BREAK with 48m left.
        val repo3 = newRepo(dir)
        repo3.hydrate()
        repo3.tickPlannerTimer(nowMs = pauseLongAt + 120 * 60 * 1000L, forcePersist = true)
        val pausedLong = repo3.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.LONG_BREAK, pausedLong.phase)
        assertFalse(pausedLong.running)
        assertEquals(48 * 60, pausedLong.remainingSeconds)
        assertEquals(4, pausedLong.sessionNumber)
        assertEquals(0, repo3.snapshot.value.tasks.first { it.id == "tNext" }.focusedSeconds)
    }

    @Test
    fun checkpointTieBreak_neverDowngradesBreakToStaleFocus_andNoDuplicateTransitionOnReopen() = runBlocking {
        val dir = tempFolder.newFolder("checkpoint_tie_break")
        val today = LocalDate.now().toString()
        val t0 = 4_000_000L

        // 1. Direct checkpoint tie-break guard: stale FOCUS at same timestamp must NOT beat SHORT_BREAK or LONG_BREAK.
        val cpStore = com.path.app.data.local.DailyPlannerTimerCheckpointStore(dir)
        val staleFocusSnap = PathAppSnapshot(
            tasks = listOf(task("t1", "Math 1h", 1, today)),
            dailyPlannerTimer = DailyPlannerTimerState(
                dayStarted = true,
                phase = DailyTimerPhase.FOCUS,
                sessionNumber = 1,
                completedFocusSessions = 0,
                remainingSeconds = 0,
                running = true,
                activeTaskId = "t1",
                lastUpdatedAtMs = t0,
                dayDate = today,
            ),
        )
        val shortBreakCp = cpStore.saveFromSnapshot(
            staleFocusSnap.copy(
                dailyPlannerTimer = staleFocusSnap.dailyPlannerTimer.copy(
                    phase = DailyTimerPhase.SHORT_BREAK,
                    sessionNumber = 1,
                    completedFocusSessions = 1,
                    remainingSeconds = 600,
                ),
            ),
            savedAtMs = t0,
        )
        val restoredShort = cpStore.applyToSnapshot(staleFocusSnap, shortBreakCp, preserveTimerState = true)
        assertEquals(DailyTimerPhase.SHORT_BREAK, restoredShort.dailyPlannerTimer.phase)
        assertEquals(600, restoredShort.dailyPlannerTimer.remainingSeconds)

        val longBreakCp = cpStore.saveFromSnapshot(
            staleFocusSnap.copy(
                dailyPlannerTimer = staleFocusSnap.dailyPlannerTimer.copy(
                    phase = DailyTimerPhase.LONG_BREAK,
                    sessionNumber = 4,
                    completedFocusSessions = 4,
                    remainingSeconds = 3600,
                ),
            ),
            savedAtMs = t0,
        )
        val restoredLong = cpStore.applyToSnapshot(staleFocusSnap, longBreakCp, preserveTimerState = true)
        assertEquals(DailyTimerPhase.LONG_BREAK, restoredLong.dailyPlannerTimer.phase)
        assertEquals(3600, restoredLong.dailyPlannerTimer.remainingSeconds)

        // 2. Reopen right after Focus 1 -> Short Break transition: no duplicate transition or duplicate FocusSession.
        val repoDir = tempFolder.newFolder("no_dup_transition_reopen")
        val repo1 = newRepo(repoDir)
        repo1.hydrate()
        repo1.upsertTask(task("a", "Chem 1h", 1, today, createdAt = 1_000L))
        repo1.upsertTask(task("b", "Geo 1h", 1, today, createdAt = 2_000L))
        repo1.startPlannerDay(nowMs = t0)
        repo1.tickPlannerTimer(nowMs = t0 + 50 * 60 * 1000L, forcePersist = true)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo1.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(1, repo1.snapshot.value.focusSessions.size)

        val repo2 = newRepo(repoDir)
        repo2.hydrate()
        repo2.tickPlannerTimer(nowMs = t0 + 50 * 60 * 1000L, forcePersist = true)
        repo2.tickPlannerTimer(nowMs = t0 + 50 * 60 * 1000L + 500L, forcePersist = true)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repo2.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(10 * 60, repo2.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(1, repo2.snapshot.value.dailyPlannerTimer.completedFocusSessions)
        assertEquals(1, repo2.snapshot.value.focusSessions.size)
        assertEquals(0, repo2.snapshot.value.tasks.first { it.id == "b" }.focusedSeconds)
    }

    @Test
    fun elapsedDayTime_tracksFocusAndBothBreaksSeparately_andNeverAddsBreakToTaskWorkload() = runBlocking {
        val dir = tempFolder.newFolder("elapsed_day_time")
        val today = LocalDate.now().toString()
        val repo = newRepo(dir)
        repo.hydrate()

        // 5 hours of tasks so Cycle 2 starts automatically after the 60m long break.
        repo.upsertTask(task("t1", "Math 2h", 2, today, createdAt = 1_000L))
        repo.upsertTask(task("t2", "Physics 3h", 3, today, createdAt = 2_000L))
        var now = 10_000_000L
        repo.startPlannerDay(nowMs = now)

        // Focus 1 (50m): automatically enters 10m SHORT_BREAK without pressing Start.
        now += 50 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        var t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.SHORT_BREAK, t.phase)
        assertTrue(t.running)
        assertEquals(10 * 60, t.remainingSeconds)
        assertEquals(50 * 60, t.totalFocusSeconds)
        assertEquals(0, t.totalBreakSeconds)
        assertEquals(50 * 60, t.totalElapsedDaySeconds)

        // Tick 1 second into the 10-minute short break: 09:59 remaining, break +1s, day +1s, task unchanged.
        now += 1_000L
        repo.tickPlannerTimer(nowMs = now)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.SHORT_BREAK, t.phase)
        assertEquals(9 * 60 + 59, t.remainingSeconds)
        assertEquals("09:59", DailyPlannerTimerEngine.formatCountdown(t.remainingSeconds))
        assertEquals(50 * 60, t.totalFocusSeconds)
        assertEquals(1, t.totalBreakSeconds)
        assertEquals(50 * 60 + 1, t.totalElapsedDaySeconds)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "t1" }.focusedSeconds)

        // Tick remaining 9m59s of Short Break 1 -> automatically starts Focus 2 on t1.
        now += (9 * 60 + 59) * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, t.phase)
        assertEquals(2, t.sessionNumber)
        assertTrue(t.running)
        assertEquals(50 * 60, t.totalFocusSeconds)
        assertEquals(10 * 60, t.totalBreakSeconds)
        assertEquals(60 * 60, t.totalElapsedDaySeconds)
        assertEquals(50 * 60, repo.snapshot.value.tasks.first { it.id == "t1" }.focusedSeconds)

        // Advance through Focus 2 (50m) + SB2 (10m) + Focus 3 (50m) + SB3 (10m) + Focus 4 (50m) = 170m.
        now += 170 * 60 * 1000L
        repo.tickPlannerTimer(nowMs = now, forcePersist = true)
        t = repo.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.LONG_BREAK, t.phase)
        assertTrue(t.running)
        assertEquals(60 * 60, t.remainingSeconds)
        assertEquals(200 * 60, t.totalFocusSeconds)
        assertEquals(30 * 60, t.totalBreakSeconds)
        assertEquals(230 * 60, t.totalElapsedDaySeconds)

        // Close and reopen 25m into the 60m LONG_BREAK -> restores exact phase, 35m left, and elapsed day time.
        val reopenAt = now + 25 * 60 * 1000L
        val repoReopened = newRepo(dir)
        repoReopened.hydrate()
        repoReopened.tickPlannerTimer(nowMs = reopenAt, forcePersist = true)
        t = repoReopened.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.LONG_BREAK, t.phase)
        assertTrue(t.running)
        assertEquals(35 * 60, t.remainingSeconds)
        assertEquals(200 * 60, t.totalFocusSeconds)
        assertEquals(55 * 60, t.totalBreakSeconds)
        assertEquals(255 * 60, t.totalElapsedDaySeconds)
        assertEquals(100 * 60, repoReopened.snapshot.value.tasks.first { it.id == "t2" }.focusedSeconds)

        // Finish remaining 35m of LONG_BREAK -> Cycle 2 Focus 1 auto-starts; total = 290m (200m focus + 90m break).
        repoReopened.tickPlannerTimer(nowMs = reopenAt + 35 * 60 * 1000L, forcePersist = true)
        t = repoReopened.snapshot.value.dailyPlannerTimer
        assertEquals(DailyTimerPhase.FOCUS, t.phase)
        assertEquals(1, t.sessionNumber)
        assertEquals(1, t.completedCycles)
        assertTrue(t.running)
        assertEquals(200 * 60, t.totalFocusSeconds)
        assertEquals(90 * 60, t.totalBreakSeconds)
        assertEquals(290 * 60, t.totalElapsedDaySeconds)
        assertEquals("4:50:00", DailyPlannerTimerEngine.formatElapsedTime(t.totalElapsedDaySeconds))
        assertEquals(100 * 60, repoReopened.snapshot.value.tasks.first { it.id == "t2" }.focusedSeconds)
    }

    @Test
    fun clockSkewAndStuckZero_breakCountdownNeverFreezesSkipsOrDoubleCounts() = runBlocking {
        val today = LocalDate.now().toString()

        // 1. Monotonic clock protects a 10m SHORT_BREAK from BOTH backward and forward wall-clock jumps.
        val dirMono = tempFolder.newFolder("clock_skew_mono")
        var mono = 500_000L
        val repoMono = DefaultPathRepository(
            store = LocalPathStore(dirMono),
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            monotonicClockMs = { mono },
        )
        repoMono.hydrate()
        repoMono.upsertTask(task("t1", "Chem 2h", 2, today))
        var wall = 20_000_000L
        repoMono.startPlannerDay(nowMs = wall)

        // Enter Short Break 1 after 50m monotonic.
        mono += 50 * 60 * 1000L
        wall += 50 * 60 * 1000L
        repoMono.tickPlannerTimer(nowMs = wall, forcePersist = true)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repoMono.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(600, repoMono.snapshot.value.dailyPlannerTimer.remainingSeconds)

        // Wall clock jumps BACKWARD 5 minutes, while monotonic clock advances 10 seconds.
        mono += 10_000L
        wall -= 5 * 60 * 1000L
        repoMono.tickPlannerTimer(nowMs = wall)
        assertEquals(590, repoMono.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(10, repoMono.snapshot.value.dailyPlannerTimer.totalBreakSeconds)

        // Wall clock jumps FORWARD 20 minutes, while monotonic clock advances 5 seconds (must NOT skip break!).
        mono += 5_000L
        wall += 20 * 60 * 1000L
        repoMono.tickPlannerTimer(nowMs = wall)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repoMono.snapshot.value.dailyPlannerTimer.phase)
        assertEquals(585, repoMono.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(15, repoMono.snapshot.value.dailyPlannerTimer.totalBreakSeconds)

        // Simulate device reboot (monotonic resets to 10_000L < lastElapsedRealtimeMs); wall clock advances 30s.
        mono = 10_000L
        wall += 30_000L
        repoMono.tickPlannerTimer(nowMs = wall)
        assertEquals(555, repoMono.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(45, repoMono.snapshot.value.dailyPlannerTimer.totalBreakSeconds)

        // 2. Without monotonic clock (wall-clock fallback), transient backward skew does NOT double-count
        // when real wall time resumes.
        val dirWall = tempFolder.newFolder("clock_skew_wall")
        val repoWall = newRepo(dirWall)
        repoWall.hydrate()
        repoWall.upsertTask(task("t1", "Bio 2h", 2, today))
        var w = 30_000_000L
        repoWall.startPlannerDay(nowMs = w)
        w += 50 * 60 * 1000L
        repoWall.tickPlannerTimer(nowMs = w, forcePersist = true)
        assertEquals(DailyTimerPhase.SHORT_BREAK, repoWall.snapshot.value.dailyPlannerTimer.phase)

        // Transient backward jump by 3 minutes -> must NOT subtract time or move anchor backward.
        repoWall.tickPlannerTimer(nowMs = w - 3 * 60 * 1000L)
        assertEquals(600, repoWall.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(0, repoWall.snapshot.value.dailyPlannerTimer.totalBreakSeconds)
        // Normal wall time resumes +2s past w -> advances EXACTLY 2s (no 3m double-count!).
        repoWall.tickPlannerTimer(nowMs = w + 2_000L)
        assertEquals(598, repoWall.snapshot.value.dailyPlannerTimer.remainingSeconds)
        assertEquals(2, repoWall.snapshot.value.dailyPlannerTimer.totalBreakSeconds)

        // 3. Running timer restored stuck at remainingSeconds == 0 transitions immediately instead of sitting at 00:00.
        val stuck = DailyPlannerTimerState(
            dayStarted = true,
            phase = DailyTimerPhase.FOCUS,
            sessionNumber = 1,
            completedFocusSessions = 0,
            remainingSeconds = 0,
            running = true,
            activeTaskId = "t1",
            lastUpdatedAtMs = 50_000_000L,
            dayDate = today,
        )
        val recovered = DailyPlannerTimerEngine.advanceWithTasks(
            current = stuck,
            tasks = listOf(task("t1", "Bio 2h", 2, today)),
            elapsedSeconds = 0,
            today = today,
            nowMs = 50_000_000L,
        )
        assertEquals(DailyTimerPhase.SHORT_BREAK, recovered.state.phase)
        assertEquals(DailyPlannerTimerEngine.SHORT_BREAK_DURATION_SECONDS, recovered.state.remainingSeconds)
        assertTrue(recovered.state.running)
        assertTrue(recovered.phaseChanged)
        assertEquals(1, recovered.completedFocusBlocks)
    }
}
