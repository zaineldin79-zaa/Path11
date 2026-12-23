package com.path.app

import com.path.app.data.firebase.FullCollabRestore
import com.path.app.data.firebase.FullPersonalRestore
import com.path.app.data.firebase.PathCloudSyncBridge
import com.path.app.data.firebase.PathLockCloudPrefs
import com.path.app.data.local.MutationReplayOutcome
import com.path.app.data.local.PathSyncOutbox
import com.path.app.data.local.PendingCloudMutation
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PathSyncOutboxAndMergeTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun outboxDeduplicatesAndPersistsAcrossReload() = runBlocking {
        val dir = tempFolder.newFolder("outbox_persist")
        var now = 1_000L
        val outbox1 = PathSyncOutbox(dir) { now }

        outbox1.enqueue("u1", "task", "t1", "upsert", lastError = "offline")
        now += 500L
        outbox1.enqueue("u1", "task", "t1", "upsert", lastError = "still offline")
        outbox1.enqueue("u1", "study_plan", "p1", "upsert")
        outbox1.enqueue("u2", "task", "t2", "upsert")

        val outbox2 = PathSyncOutbox(dir) { now }
        assertEquals(2, outbox2.pendingCount("u1"))
        assertEquals(1, outbox2.pendingCount("u2"))
        val u1Items = outbox2.listPending("u1")
        assertEquals("still offline", u1Items.first { it.entityId == "t1" }.lastError)
    }

    @Test
    fun outboxStopsOnRetryableAndAppliesExponentialBackoff() = runBlocking {
        val dir = tempFolder.newFolder("outbox_backoff")
        var now = 10_000L
        val outbox = PathSyncOutbox(dir) { now }

        outbox.enqueue("u1", "task", "t1", "upsert")
        outbox.enqueue("u1", "task", "t2", "upsert")
        // Advance past initial 5s backoff
        now += 6_000L

        val visited = mutableListOf<String>()
        val r1 = outbox.flush("u1") { m ->
            visited += m.entityId
            MutationReplayOutcome.RETRYABLE_FAILURE
        }
        // Must break immediately on transient failure so offline periods don't burn retry quota.
        assertEquals(listOf("t1"), visited)
        assertEquals(0, r1.succeeded)
        assertEquals(1, r1.retried)
        assertEquals(2, r1.remaining)

        val t1After = outbox.listPending("u1").first { it.entityId == "t1" }
        assertEquals(1, t1After.attempts)
        assertTrue(t1After.nextRetryAtMs > now + 10_000L)

        // Calling flush again before backoff expires skips t1
        visited.clear()
        val r2 = outbox.flush("u1") { m ->
            visited += m.entityId
            MutationReplayOutcome.SUCCESS
        }
        assertEquals(listOf("t2"), visited)
        assertEquals(1, r2.succeeded)
        assertEquals(1, r2.remaining)
    }

    @Test
    fun outboxMarksPermanentFailureAndIsolatesOwners() = runBlocking {
        val dir = tempFolder.newFolder("outbox_perm")
        val now = 1_000_000L
        val outbox = PathSyncOutbox(dir) { now }

        outbox.enqueue("u1", "smartmark_audit", "a1", "create")
        outbox.enqueue("u2", "task", "t9", "upsert")

        val report = outbox.flush("u1", force = true) {
            MutationReplayOutcome.PERMANENT_FAILURE
        }
        assertEquals(1, report.permanentFailures)
        assertEquals(0, report.remaining)
        assertTrue(outbox.listPending("u1").single().permanentFailure)

        outbox.removeForOwner("u1")
        assertTrue(outbox.listPending("u1").isEmpty())
        assertEquals(1, outbox.pendingCount("u2"))
    }

    @Test
    fun classifyResultDistinguishesPermissionFromOffline() {
        assertEquals(MutationReplayOutcome.SUCCESS, PathCloudSyncBridge.classifyResult(PathResult.Success(Unit)))
        assertEquals(
            MutationReplayOutcome.PERMANENT_FAILURE,
            PathCloudSyncBridge.classifyResult(PathResult.Error("Permission denied by Firestore rules.", isOffline = false)),
        )
        assertEquals(
            MutationReplayOutcome.RETRYABLE_FAILURE,
            PathCloudSyncBridge.classifyResult(PathResult.Error("Network unavailable", isOffline = true)),
        )
        assertEquals(
            MutationReplayOutcome.RETRYABLE_FAILURE,
            PathCloudSyncBridge.classifyResult(PathResult.Error("Deadline exceeded", isOffline = false)),
        )
    }

    @Test
    fun mergeFullRestorePreservesPendingLocalEditsAndDeviceLocalPathLockStatus() {
        val localUser = UserProfile(
            id = "u1",
            username = "ali",
            email = "ali@example.com",
            fullName = "Ali",
            role = UserRole.STUDENT,
            pathPoints = 140.0,
            streakDays = 5,
        )
        val cloudUser = localUser.copy(pathPoints = 120.0, streakDays = 8)

        val localTaskEditedOffline = PlannerTask("t1", "u1", "Offline Updated Title", scheduledDate = "2026-12-23", completed = true)
        val cloudTaskStale = PlannerTask("t1", "u1", "Old Cloud Title", scheduledDate = "2026-12-23", completed = false)
        val cloudOnlyTask = PlannerTask("t2", "u1", "Synced From Other Device", scheduledDate = "2026-12-24")
        val localOnlyDraft = PlannerTask("t3", "u1", "Unsynced Local Draft", scheduledDate = "2026-12-25")

        val local = PathAppSnapshot(
            currentUser = localUser,
            tasks = listOf(localTaskEditedOffline, localOnlyDraft),
            voltActionDate = "2026-12-23",
            voltActionsUsedToday = 4,
            pathLock = PathLockState(
                status = LockSessionStatus.ACTIVE,
                permissionStatus = LockPermissionStatus.GRANTED,
                scheduleEnabled = false,
                scheduleStart = "08:00",
                scheduleEnd = "16:00",
            ),
        )

        val personal = FullPersonalRestore(
            profile = cloudUser,
            settings = null,
            profileVisibility = "friends",
            allowFriendRequests = true,
            weekStartsOn = "sunday",
            notificationPreferences = null,
            tasks = listOf(cloudTaskStale, cloudOnlyTask),
            history = emptyList(),
            focusSessions = emptyList(),
            studyPlans = listOf(StudyPlan("sp1", "u1", "Finals Plan", "2027-01-15", listOf("Math"), 45)),
            studyPlanSubjects = emptyList(),
            studyPlanTopics = emptyList(),
            dismissedSuggestions = emptyList(),
            freedomRewards = emptyList(),
            achievements = emptyList(),
            notifications = emptyList(),
            voltMessages = listOf(VoltMessage("vm1", "assistant", "Restored reply")),
            voltActionDate = "2026-12-23",
            voltActionsUsedToday = 2,
            questionBank = emptyList(),
            revisionRecommendations = emptyList(),
            backups = emptyList(),
            blockedUsers = emptyList(),
            friends = emptyList(),
            sessions = emptyList(),
            pathLockCloudPrefs = PathLockCloudPrefs(
                scheduleEnabled = true,
                scheduleStart = "07:30",
                scheduleEnd = "15:30",
                configsJson = null,
            ),
        )

        val collab = FullCollabRestore(
            classrooms = listOf(Classroom("c1", "Physics", "Science", "12", "ABC123", "t_uid", "Mr. Ray")),
            examSubmissions = emptyList(),
            rankSnapshots = emptyList(),
            rankEvents = emptyList(),
            rankEventViews = emptyList(),
            groups = emptyList(),
            challenges = emptyList(),
            challengeDailyProgress = emptyList(),
            friendRequests = emptyList(),
            smartMarkAssignments = emptyList(),
            smartMarkFiles = emptyList(),
            smartMarkScanOriginals = emptyList(),
            parentLinks = emptyList(),
            parentLowMarkAlerts = emptyList(),
            parentWeeklyReports = emptyList(),
            parentTopThreeAchievements = emptyList(),
            parentConnectionAudit = emptyList(),
            pointLedger = emptyList(),
            studentPointAudit = emptyList(),
        )

        val pending = listOf(
            PendingCloudMutation(ownerUid = "u1", entityType = "task", entityId = "t1", action = "upsert"),
        )

        val merged = PathCloudSyncBridge.mergeFullRestore(local, personal, collab, pending)

        assertEquals(140.0, merged.currentUser!!.pathPoints, 0.001)
        assertEquals(8, merged.currentUser!!.streakDays)
        assertEquals(4, merged.voltActionsUsedToday)
        assertEquals(3, merged.tasks.size)
        // t1 must keep the pending offline local version
        assertEquals("Offline Updated Title", merged.tasks.first { it.id == "t1" }.title)
        assertTrue(merged.tasks.first { it.id == "t1" }.completed)
        // t2 restored from cloud, t3 preserved locally
        assertEquals("Synced From Other Device", merged.tasks.first { it.id == "t2" }.title)
        assertEquals("Unsynced Local Draft", merged.tasks.first { it.id == "t3" }.title)
        // Study plan, VOLT, and classroom restored
        assertEquals(1, merged.studyPlans.size)
        assertEquals(1, merged.voltMessages.size)
        assertEquals(1, merged.classrooms.size)
        // PATH LOCK keeps device-local runtime status + permissionStatus while adopting cloud schedule
        assertEquals(LockSessionStatus.ACTIVE, merged.pathLock.status)
        assertEquals(LockPermissionStatus.GRANTED, merged.pathLock.permissionStatus)
        assertTrue(merged.pathLock.scheduleEnabled)
        assertEquals("07:30", merged.pathLock.scheduleStart)
    }
}
