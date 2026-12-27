package com.path.app

import com.path.app.data.firebase.FullPersonalRestore
import com.path.app.data.firebase.PartialNotificationPreferences
import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.firebase.PathCloudSyncBridge
import com.path.app.data.firebase.PathFirestoreCollabRestorer
import com.path.app.data.firebase.PathFirestoreCollabSync
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.data.repository.VoltActionCatalog
import com.path.app.data.repository.VoltActionExecutor
import com.path.app.data.repository.VoltActionPreviewBuilder
import com.path.app.domain.model.*
import com.path.app.domain.pathlock.PathLockPermissionStatus
import com.path.app.domain.repository.PathResult
import com.path.app.ui.state.AppScreen
import com.path.app.ui.state.PathViewModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.LocalDate

class Stage2CSecurityAndValidationTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun newRepo(
        dir: File,
        snapshot: PathAppSnapshot,
        perms: () -> PathLockPermissionStatus = { PathLockPermissionStatus() },
        networkAvailableProvider: (() -> Boolean)? = null,
    ): DefaultPathRepository {
        val store = LocalPathStore(dir)
        runBlocking { store.save(snapshot) }
        return DefaultPathRepository(
            store = store,
            remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            activeFirebaseUidProvider = { snapshot.currentUser?.id },
            pathLockPermissionCheck = perms,
            networkAvailableProvider = networkAvailableProvider,
        )
    }

    @Test
    fun strictRoleValidation_neverDefaultsNullRoleToStudent() = runBlocking {
        val spec = VoltActionCatalog.specFor("create_task")!!
        assertFalse(VoltActionCatalog.isAuthorized(spec, null))
        assertTrue(VoltActionCatalog.isAuthorized(spec, UserRole.STUDENT))
        assertFalse(VoltActionCatalog.isAuthorized(spec, UserRole.TEACHER))
        assertFalse(VoltActionCatalog.isAuthorized(spec, UserRole.PARENT))

        val nullRoleUser = UserProfile(id = "u_null", username = "norole", email = "n@path.test", fullName = "No Role", role = null)
        val repo = newRepo(tempFolder.newFolder("null_role"), PathAppSnapshot(currentUser = nullRoleUser))
        repo.hydrate()

        val executor = VoltActionExecutor()
        val res = executor.execute(
            VoltPendingAction("a1", "create_task", "Add", """{"title":"Math"}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(res is PathResult.Error)
        assertTrue(repo.snapshot.value.tasks.isEmpty())
        assertTrue(repo.createClassroom("Physics", "Physics", "") is PathResult.Error)
        assertTrue(repo.joinClassroomByCode("ABC123") is PathResult.Error)
    }

    @Test
    fun fabricatedIdsAndSilentFallbacks_areRejectedOrClarified() = runBlocking {
        val student = UserProfile(id = "u_stu", username = "student", email = "s@path.test", fullName = "Student", role = UserRole.STUDENT)
        val today = LocalDate.now().toString()
        val snap = PathAppSnapshot(
            currentUser = student,
            backups = listOf(
                BackupRecord("b1", "backup_1.json", "h1", 10L, 2, createdAt = 100L),
                BackupRecord("b2", "backup_2.json", "h2", 10L, 3, createdAt = 200L),
            ),
            plannerFreedomRewards = listOf(
                PlannerFreedomRewardRecord("r1", "u_stu", today, 15, false),
                PlannerFreedomRewardRecord("r2", "u_stu", today, 30, false),
            ),
            tasks = listOf(
                PlannerTask("t1", "u_stu", "Math Review Ch1", scheduledDate = today, durationMinutes = 60),
                PlannerTask("t2", "u_stu", "Math Review Ch2", scheduledDate = today, durationMinutes = 60),
            ),
            friends = listOf(
                FriendItem("usr_real_hex_123456", "realuser", "Real User", status = "accepted"),
            ),
        )
        val repo = newRepo(tempFolder.newFolder("fallbacks"), snap)
        repo.hydrate()
        val executor = VoltActionExecutor()

        // Fabricated block_user username with no matching real user must fail cleanly
        val badBlock = executor.execute(
            VoltPendingAction("blk_bad", "block_user", "Block ghost", """{"username":"ghost_user"}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(badBlock is PathResult.Error)
        assertTrue(repo.snapshot.value.blockedUsers.isEmpty())

        // Known real user (even with usr_<id> format) can be blocked
        val goodBlock = executor.execute(
            VoltPendingAction("blk_ok", "block_user", "Block real", """{"username":"realuser"}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(goodBlock is PathResult.Success)
        assertEquals("usr_real_hex_123456", repo.snapshot.value.blockedUsers.single().blockedUserId)

        // verify_backup without ID/fileName never silently selects latest backup
        val noBackupId = executor.execute(
            VoltPendingAction("bk_1", "verify_backup", "Verify", "{}"),
            repo.snapshot.value,
            repo,
        )
        assertTrue(noBackupId is PathResult.Error)
        assertTrue((noBackupId as PathResult.Error).message.contains("Multiple", ignoreCase = true))

        // claim_freedom_reward without ID/date never silently selects first reward
        val noRewardId = executor.execute(
            VoltPendingAction("rw_1", "claim_freedom_reward", "Claim", "{}"),
            repo.snapshot.value,
            repo,
        )
        assertTrue(noRewardId is PathResult.Error)
        assertTrue(repo.snapshot.value.plannerFreedomRewards.none { it.claimed })

        // Ambiguous task match asks for clarification instead of picking first
        val ambTask = executor.execute(
            VoltPendingAction("tk_amb", "delete_task", "Delete Math", """{"title":"Math Review"}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(ambTask is PathResult.Error)
        assertTrue((ambTask as PathResult.Error).message.contains("Multiple", ignoreCase = true))
        assertEquals(2, repo.snapshot.value.tasks.size)

        // Parent generate_weekly_parent_report never silently selects first active linked student
        val parent = UserProfile(id = "u_par", username = "parent", email = "p@path.test", fullName = "Parent", role = UserRole.PARENT)
        val parentRepo = newRepo(
            tempFolder.newFolder("parent_fallback"),
            PathAppSnapshot(
                currentUser = parent,
                parentLinks = listOf(
                    ParentChildLink("pl1", "u_s1", "Kid One", "kidone", "active"),
                    ParentChildLink("pl2", "u_s2", "Kid Two", "kidtwo", "active"),
                ),
            ),
        )
        parentRepo.hydrate()
        val noStudentReport = executor.execute(
            VoltPendingAction("pr_1", "generate_weekly_parent_report", "Report", "{}"),
            parentRepo.snapshot.value,
            parentRepo,
        )
        assertTrue(noStudentReport is PathResult.Error)
        assertTrue((noStudentReport as PathResult.Error).message.contains("Multiple", ignoreCase = true))
    }

    @Test
    fun pathLockActivation_neverStoresActiveOnDenialOrMidFlightRevocation() = runBlocking {
        val student = UserProfile(id = "u_stu", username = "student", email = "s@path.test", fullName = "Student", role = UserRole.STUDENT)

        // Denied permission -> error and status != ACTIVE
        val deniedRepo = newRepo(tempFolder.newFolder("lock_denied"), PathAppSnapshot(currentUser = student))
        deniedRepo.hydrate()
        val deniedExec = VoltActionExecutor(pathLockPermissionCheck = { PathLockPermissionStatus(false, false) })
        val deniedRes = deniedExec.execute(
            VoltPendingAction("lk_1", "activate_path_lock", "Activate", "{}"),
            deniedRepo.snapshot.value,
            deniedRepo,
        )
        assertTrue(deniedRes is PathResult.Error)
        assertNotEquals(LockSessionStatus.ACTIVE, deniedRepo.snapshot.value.pathLock.status)

        // Permission revoked between check 1 and check 2 -> never commits ACTIVE
        var calls = 0
        val flakyRepo = newRepo(tempFolder.newFolder("lock_flaky"), PathAppSnapshot(currentUser = student))
        flakyRepo.hydrate()
        val flakyExec = VoltActionExecutor(pathLockPermissionCheck = {
            calls += 1
            if (calls == 1) PathLockPermissionStatus(true, true) else PathLockPermissionStatus(true, false)
        })
        val flakyRes = flakyExec.execute(
            VoltPendingAction("lk_2", "activate_path_lock", "Activate", "{}"),
            flakyRepo.snapshot.value,
            flakyRepo,
        )
        assertTrue(flakyRes is PathResult.Error)
        assertNotEquals(LockSessionStatus.ACTIVE, flakyRepo.snapshot.value.pathLock.status)

        // Healthy permission -> verifies persisted ACTIVE state
        val okRepo = newRepo(tempFolder.newFolder("lock_ok"), PathAppSnapshot(currentUser = student))
        okRepo.hydrate()
        val okExec = VoltActionExecutor(pathLockPermissionCheck = { PathLockPermissionStatus(true, true) })
        val okRes = okExec.execute(
            VoltPendingAction("lk_3", "activate_path_lock", "Activate", "{}"),
            okRepo.snapshot.value,
            okRepo,
        )
        assertTrue(okRes is PathResult.Success)
        assertEquals(LockSessionStatus.ACTIVE, okRepo.snapshot.value.pathLock.status)
    }

    @Test
    fun notificationPreferencesPatch_preservesExistingLocalFieldsWhenCloudDocIsPartial() {
        val localPrefs = NotificationPreferencesRecord(
            userId = "u_1",
            pushEnabled = true,
            inAppEnabled = false,
            homeworkAlerts = false,
            examAlerts = true,
            smartMarkReleases = false,
            challengeInvites = false,
            friendRequests = false,
            classroomChat = false,
            parentLowMarkAlerts = false,
            weeklyDigest = false,
            pathLockEvents = false,
            quietHoursEnabled = true,
            quietStart = "23:15",
            quietEnd = "06:30",
        )
        // Simulate an older cloud doc that only stored pushEnabled & examAlerts
        val patch = PartialNotificationPreferences(
            userId = "u_1",
            pushEnabled = false,
            examAlerts = false,
        )
        val cloudRestore = FullPersonalRestore(
            profile = null,
            settings = null,
            profileVisibility = null,
            allowFriendRequests = null,
            weekStartsOn = null,
            notificationPreferences = null,
            tasks = emptyList(),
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
            notificationPreferencesPatch = patch,
        )
        val merged = requireNotNull(
            PathCloudSyncBridge.mergeFullRestore(
                PathAppSnapshot(notificationPreferences = localPrefs),
                cloudRestore,
                collab = null,
                pendingMutations = emptyList(),
            ).notificationPreferences,
        )

        // Cloud-provided fields updated
        assertEquals(false, merged.pushEnabled)
        assertEquals(false, merged.examAlerts)
        // Missing cloud fields preserved from local user preferences (NOT reset to defaults!)
        assertEquals(false, merged.inAppEnabled)
        assertEquals(false, merged.homeworkAlerts)
        assertEquals(false, merged.smartMarkReleases)
        assertEquals(false, merged.challengeInvites)
        assertEquals(false, merged.friendRequests)
        assertEquals(false, merged.classroomChat)
        assertEquals(false, merged.parentLowMarkAlerts)
        assertEquals(false, merged.weeklyDigest)
        assertEquals(false, merged.pathLockEvents)
        assertEquals(true, merged.quietHoursEnabled)
        assertEquals("23:15", merged.quietStart)
        assertEquals("06:30", merged.quietEnd)
    }

    @Test
    fun taskDurationValidation_rejectsNegativeZeroMalformedAndOutOfRangeValues() = runBlocking {
        val student = UserProfile(id = "u_stu", username = "student", email = "s@path.test", fullName = "Student", role = UserRole.STUDENT)
        val today = LocalDate.now().toString()
        val legacyTask = PlannerTask("legacy_30", "u_stu", "Legacy Reading", scheduledDate = today, durationMinutes = 30)
        val repo = newRepo(tempFolder.newFolder("durations"), PathAppSnapshot(currentUser = student, tasks = listOf(legacyTask)))
        repo.hydrate()
        val executor = VoltActionExecutor()

        // Repository rejects negative, zero, and wildly unreasonable durations
        repo.upsertTask(PlannerTask("bad_neg", "u_stu", "Neg", scheduledDate = today, durationMinutes = -60))
        repo.upsertTask(PlannerTask("bad_zero", "u_stu", "Zero", scheduledDate = today, durationMinutes = 0))
        repo.upsertTask(PlannerTask("bad_huge", "u_stu", "Huge", scheduledDate = today, durationMinutes = 5000))
        assertEquals(listOf("legacy_30"), repo.snapshot.value.tasks.map { it.id })

        // Omitted durationMinutes on create_task defaults to 60 minutes
        val defaultCreate = executor.execute(
            VoltPendingAction("def_60", "create_task", "Default Task", """{"title":"Default Task"}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(defaultCreate is PathResult.Success)
        assertEquals(60, repo.snapshot.value.tasks.first { it.title == "Default Task" }.durationMinutes)

        // Exact same rejected JSON matrix as auth-broker broker.test.mjs
        val rejectedJsonValues = listOf(
            "20", "400", "-60", "-30", "0", "15", "30", "45", "90", "250", "9999",
            "60.0", "120.00", "6e1", "6E1", "6.0e1", "120.5",
            "\"60\"", "\"120\"", "\"180\"", "\"240\"", "\"60.0\"", "\"6e1\"", "\"0x3c\"", "\"+60\"", "\"abc\"", "\"\"",
            "true", "false", "null", "{}", "[]",
        )
        for (raw in rejectedJsonValues) {
            val createRes = executor.execute(
                VoltPendingAction("dt_c_$raw", "create_task", "Bad", """{"title":"Bad","durationMinutes":$raw}"""),
                repo.snapshot.value,
                repo,
            )
            assertTrue("Expected create_task duration $raw to be rejected", createRes is PathResult.Error)

            val updateRes = executor.execute(
                VoltPendingAction("dt_u_$raw", "update_task", "Bad Update", """{"taskId":"legacy_30","title":"Should Not Change","durationMinutes":$raw}"""),
                repo.snapshot.value,
                repo,
            )
            assertTrue("Expected update_task duration $raw to be rejected", updateRes is PathResult.Error)
        }
        // Failed updates must leave existing legacy task completely unchanged
        val untouchedLegacy = repo.snapshot.value.tasks.first { it.id == "legacy_30" }
        assertEquals("Legacy Reading", untouchedLegacy.title)
        assertEquals(30, untouchedLegacy.durationMinutes)

        // VOLT update_task omitting durationMinutes preserves legacy 30-min duration verbatim (no silent normalization!)
        val renameLegacy = executor.execute(
            VoltPendingAction("ren_leg", "update_task", "Rename", """{"taskId":"legacy_30","title":"Legacy Chapter 2"}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(renameLegacy is PathResult.Success)
        val renamedLegacy = repo.snapshot.value.tasks.first { it.id == "legacy_30" }
        assertEquals("Legacy Chapter 2", renamedLegacy.title)
        assertEquals(30, renamedLegacy.durationMinutes)

        // Valid JSON integer 1h..4h increments succeed on both create_task and update_task
        for (mins in listOf(60, 120, 180, 240)) {
            val res = executor.execute(
                VoltPendingAction("ok_$mins", "create_task", "Good $mins", """{"title":"Task $mins","durationMinutes":$mins}"""),
                repo.snapshot.value,
                repo,
            )
            assertTrue(res is PathResult.Success)
        }
        assertEquals(
            listOf(60, 120, 180, 240),
            repo.snapshot.value.tasks.filter { it.title.startsWith("Task ") }.map { it.durationMinutes }.sorted(),
        )

        // Updating an existing task with a valid JSON integer duration updates cleanly
        val validUpdate = executor.execute(
            VoltPendingAction("upd_120", "update_task", "Set 120", """{"taskId":"legacy_30","durationMinutes":120}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(validUpdate is PathResult.Success)
        assertEquals(120, repo.snapshot.value.tasks.first { it.id == "legacy_30" }.durationMinutes)
    }

    @Test
    fun stage2cCorrection_roleFallbacksFailClosedAcrossOnboardingClassroomsAndMessages() {
        // Post-onboarding routing never enters MAIN_SHELL without a valid role
        assertEquals(AppScreen.WELCOME, PathViewModel.resolvePostOnboardingScreen(null))
        assertEquals(
            AppScreen.ONBOARDING_ROLE,
            PathViewModel.resolvePostOnboardingScreen(
                UserProfile("u_no_role", "norole", "n@path.test", "No Role", role = null, onboardingCompleted = true),
            ),
        )
        for (validRole in UserRole.entries) {
            assertEquals(
                AppScreen.MAIN_SHELL,
                PathViewModel.resolvePostOnboardingScreen(
                    UserProfile("u_${validRole.name}", "u", "u@path.test", "U", role = validRole, onboardingCompleted = true),
                ),
            )
        }

        // Strict Firestore role parser rejects missing/invalid/lowercase/whitespace values (never defaults to STUDENT)
        assertEquals(UserRole.STUDENT, PathFirestoreCollabRestorer.parseStrictUserRole("STUDENT"))
        assertEquals(UserRole.TEACHER, PathFirestoreCollabRestorer.parseStrictUserRole("TEACHER"))
        assertEquals(UserRole.PARENT, PathFirestoreCollabRestorer.parseStrictUserRole("PARENT"))
        for (bad in listOf(null, "", "   ", "student", "teacher", "STUDENT ", "ADMIN", "superuser")) {
            assertNull("Expected role ${bad?.let { "\"$it\"" } ?: "null"} to be rejected", PathFirestoreCollabRestorer.parseStrictUserRole(bad))
        }

        // Legacy/malformed ClassroomMessage keeps message visible with nullable senderRole
        val legacyMsg = ClassroomMessage(
            id = "msg_legacy",
            classroomId = "cls_1",
            senderId = "u_old",
            senderName = "Old Sender",
            senderRole = PathFirestoreCollabRestorer.parseStrictUserRole(null),
            text = "Welcome to class!",
        )
        assertNull(legacyMsg.senderRole)
        assertEquals("Welcome to class!", legacyMsg.text)

        // Classroom creator validation requires matching authenticated UID and TEACHER membership
        val validTeacherMember = ClassroomMember("t_1", "teach", "Teacher One", UserRole.TEACHER, 0.0)
        val studentMember = ClassroomMember("t_1", "teach", "Fake Teacher", UserRole.STUDENT, 0.0)
        val baseCls = Classroom(
            id = "cls_1",
            name = "Math",
            subject = "Math",
            inviteCode = "ABC123",
            teacherId = "t_1",
            teacherName = "Teacher One",
            members = listOf(validTeacherMember),
        )
        assertTrue(PathFirestoreCollabSync.validateClassroomCreator("t_1", baseCls) is PathResult.Success)
        assertTrue(PathFirestoreCollabSync.validateClassroomCreator("", baseCls) is PathResult.Error)
        assertTrue(PathFirestoreCollabSync.validateClassroomCreator("other_uid", baseCls) is PathResult.Error)
        assertTrue(PathFirestoreCollabSync.validateClassroomCreator("t_1", baseCls.copy(members = emptyList())) is PathResult.Error)
        assertTrue(PathFirestoreCollabSync.validateClassroomCreator("t_1", baseCls.copy(members = listOf(studentMember))) is PathResult.Error)
    }

    @Test
    fun teacherOwnershipAndStudentMembership_enforcedForClassroomsAndSmartMark() = runBlocking {
        val teacherA = UserProfile(id = "t_a", username = "teachera", email = "a@path.test", fullName = "Teacher A", role = UserRole.TEACHER)
        val teacherB = UserProfile(id = "t_b", username = "teacherb", email = "b@path.test", fullName = "Teacher B", role = UserRole.TEACHER)
        val member = ClassroomMember("usr_real_member", "ali", "Ali", UserRole.STUDENT, 0.0)
        val clsA = Classroom(
            id = "cls_a",
            name = "Physics A",
            subject = "Physics",
            inviteCode = "PHYA1",
            teacherId = "t_a",
            teacherName = "Teacher A",
            members = listOf(member),
        )
        val assignmentA = SmartMarkAssignment(
            id = "sma_a",
            classroomId = "cls_a",
            teacherId = "t_a",
            title = "Lab 1",
            subject = "Physics",
            type = SmartMarkAssignmentType.THEORETICAL,
            totalMarks = 20.0,
            dueDate = LocalDate.now().plusDays(7).toString(),
        )

        // Teacher B cannot create SmartMark or edit mark scheme on Teacher A's classroom/assignment
        val repoB = newRepo(
            tempFolder.newFolder("teacher_b"),
            PathAppSnapshot(currentUser = teacherB, classrooms = listOf(clsA), smartMarkAssignments = listOf(assignmentA)),
        )
        repoB.hydrate()
        assertTrue(
            repoB.createSmartMarkAssignment(assignmentA.copy(id = "sma_b", teacherId = "t_b")) is PathResult.Error,
        )
        assertTrue(repoB.saveSmartMarkMarkScheme("sma_a", emptyList(), "hijack") is PathResult.Error)
        assertTrue(repoB.addSmartMarkSubmission("sma_a", "usr_real_member", "Ali", null) is PathResult.Error)

        // VOLT executor blocks Teacher B from creating SmartMark in Teacher A's classroom
        val voltRes = VoltActionExecutor().execute(
            VoltPendingAction("sm_hijack", "create_smartmark_assignment", "Hijack", """{"classroomId":"cls_a","title":"Steal"}"""),
            repoB.snapshot.value,
            repoB,
        )
        assertTrue(voltRes is PathResult.Error)

        // Teacher A cannot add fabricated stu_ ID or non-member to SmartMark
        val repoA = newRepo(
            tempFolder.newFolder("teacher_a"),
            PathAppSnapshot(currentUser = teacherA, classrooms = listOf(clsA), smartMarkAssignments = listOf(assignmentA)),
        )
        repoA.hydrate()
        assertTrue(repoA.addSmartMarkSubmission("sma_a", "stu_ali", "Ali", null) is PathResult.Error)
        assertTrue(repoA.addSmartMarkSubmission("sma_a", "usr_outsider", "Outsider", null) is PathResult.Error)

        // Valid classroom member succeeds for owner Teacher A
        val validSub = repoA.addSmartMarkSubmission("sma_a", "usr_real_member", "Ali", null)
        assertTrue(validSub is PathResult.Success)
        assertEquals("usr_real_member", (validSub as PathResult.Success).value.studentId)
    }

    @Test
    fun tamperedConsumesQuotaFlag_cannotBypassPreviewOfflineOrQuotaPolicy() = runBlocking {
        val student = UserProfile(id = "u_stu", username = "student", email = "s@path.test", fullName = "Student", role = UserRole.STUDENT)
        val today = LocalDate.now().toString()
        val task = PlannerTask("t_1", "u_stu", "Chemistry Notes", scheduledDate = today, durationMinutes = 60)

        // Tampered paid action pretending consumesQuota = false
        val tamperedDelete = VoltPendingAction(
            id = "act_tampered",
            actionType = "delete_task",
            summary = "Delete Chemistry Notes",
            paramsJson = """{"taskId":"t_1"}""",
            consumesQuota = false,
            sensitive = true,
        )
        val msg = VoltMessage(
            id = "msg_tampered",
            role = "assistant",
            content = "Confirm delete?",
            pendingAction = tamperedDelete,
        )
        val offlineSnap = PathAppSnapshot(
            currentUser = student,
            tasks = listOf(task),
            voltMessages = listOf(msg),
        )

        // Preview must follow canonical catalog: delete_task still consumes quota and requires internet
        val deletePreview = VoltActionPreviewBuilder.build(tamperedDelete, offlineSnap)
        assertTrue(deletePreview.consumesQuota)
        assertTrue(deletePreview.requiresInternet)

        // Offline confirm must block the tampered delete_task without mutating tasks
        val offlineRepo = newRepo(
            tempFolder.newFolder("tampered_quota_offline"),
            offlineSnap,
            networkAvailableProvider = { false },
        )
        offlineRepo.hydrate()
        val offlineConfirm = offlineRepo.confirmVoltPendingActionWithOutcome("msg_tampered")
        assertTrue(offlineConfirm is PathResult.Error)
        assertTrue((offlineConfirm as PathResult.Error).isOffline)
        assertEquals(1, offlineRepo.snapshot.value.tasks.size)

        // Free action with default consumesQuota = true still resolves as free via canonical catalog
        val freeAction = VoltPendingAction(
            id = "act_free",
            actionType = "sync_now",
            summary = "Sync Now",
            paramsJson = "{}",
            consumesQuota = true,
        )
        val freePreview = VoltActionPreviewBuilder.build(freeAction, offlineSnap)
        assertFalse(freePreview.consumesQuota)
        assertFalse(freePreview.requiresInternet)
    }
}
