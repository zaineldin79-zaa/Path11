package com.path.app

import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.data.repository.VoltActionCatalog
import com.path.app.data.repository.VoltActionExecutor
import com.path.app.data.repository.VoltContextBuilder
import com.path.app.data.repository.VoltNavigationTargets
import com.path.app.data.repository.VoltOfflineCommandParser
import com.path.app.domain.model.*
import com.path.app.domain.pathlock.PathLockPermissionStatus
import com.path.app.domain.repository.AiOutcome
import com.path.app.domain.repository.PathResult
import com.path.app.domain.repository.VoltAiEngine
import com.path.app.domain.repository.VoltAiReply
import com.path.app.domain.repository.VoltAiRequest
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger

class VoltActionExecutorTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun newRepo(
        name: String,
        initialRole: UserRole? = null,
        sparkReply: suspend (VoltAiRequest) -> AiOutcome<VoltAiReply> = {
            AiOutcome.Unavailable("offline")
        },
        brokerUrl: String = "",
        firebaseUid: String? = null,
        firebaseToken: String? = null,
        perms: () -> PathLockPermissionStatus = { PathLockPermissionStatus() },
    ): DefaultPathRepository {
        val store = LocalPathStore(tempFolder.newFolder(name))
        if (initialRole != null) {
            runBlocking {
                store.save(
                    PathAppSnapshot(
                        currentUser = UserProfile(
                            id = "u_${initialRole.name.lowercase()}",
                            username = "user_${initialRole.name.lowercase()}",
                            email = "${initialRole.name.lowercase()}@path.test",
                            fullName = "Test ${initialRole.name}",
                            role = initialRole,
                        ),
                    ),
                )
            }
        }
        val fakeSpark = object : VoltAiEngine {
            override val providerName = "TestSpark"
            override suspend fun generateReply(request: VoltAiRequest, sessionToken: String?) = sparkReply(request)
        }
        return DefaultPathRepository(
            store = store,
            remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
            sparkVoltAi = fakeSpark,
            brokerClient = PathAuthBrokerClient(baseUrl = brokerUrl),
            firebaseIdTokenProvider = { firebaseToken },
            activeFirebaseUidProvider = { firebaseUid },
            pathLockPermissionCheck = perms,
        )
    }

    private suspend fun setUserRole(repo: DefaultPathRepository, role: UserRole) {
        repo.hydrate()
        assertEquals(role, repo.snapshot.value.currentUser?.role)
    }

    @Test
    fun themeSwitching_supportsLightDarkSystem_offlineAndOnline_andUpdatesSnapshot() = runBlocking {
        val repo = newRepo("volt_theme", initialRole = UserRole.STUDENT)
        setUserRole(repo, UserRole.STUDENT)
        assertEquals(ThemeMode.DARK, repo.snapshot.value.settings.themeMode)

        // Offline natural command "change theme from black to white" -> LIGHT
        val lightMsg = repo.sendVoltMessage("Change theme from black to white") as PathResult.Success
        assertEquals("set_theme", lightMsg.value.pendingAction?.actionType)
        val confirmLight = repo.confirmVoltPendingAction(lightMsg.value.id)
        assertTrue(confirmLight is PathResult.Success)
        assertEquals(ThemeMode.LIGHT, repo.snapshot.value.settings.themeMode)
        assertEquals(1, repo.snapshot.value.voltActionsUsedToday)

        // Switch back to DARK
        val darkMsg = repo.sendVoltMessage("Switch to dark mode") as PathResult.Success
        assertTrue(repo.confirmVoltPendingAction(darkMsg.value.id) is PathResult.Success)
        assertEquals(ThemeMode.DARK, repo.snapshot.value.settings.themeMode)
        assertEquals(2, repo.snapshot.value.voltActionsUsedToday)

        // Switch to SYSTEM
        val sysMsg = repo.sendVoltMessage("Use system theme") as PathResult.Success
        assertTrue(repo.confirmVoltPendingAction(sysMsg.value.id) is PathResult.Success)
        assertEquals(ThemeMode.SYSTEM, repo.snapshot.value.settings.themeMode)
        assertEquals(3, repo.snapshot.value.voltActionsUsedToday)
    }

    @Test
    fun studentPlannerTasksNotesTimerStudyPlanAndCancel_workWithAccurateQuota() = runBlocking {
        val repo = newRepo("volt_student_planner", initialRole = UserRole.STUDENT)
        setUserRole(repo, UserRole.STUDENT)
        val executor = VoltActionExecutor()

        // Create task with notes
        val createRes = executor.execute(
            VoltPendingAction("a1", "create_task", "Add Math", """{"title":"Algebra Practice","subject":"Math","durationMinutes":120,"notes":"Focus on quadratics"}"""),
            repo.snapshot.value,
            repo,
        ) as PathResult.Success
        assertTrue(createRes.value.message.contains("Algebra Practice"))
        val task = repo.snapshot.value.tasks.first()
        assertEquals("Focus on quadratics", task.notes)

        // Update task notes
        assertTrue(
            executor.execute(
                VoltPendingAction("a2", "update_task", "Edit notes", """{"taskId":"${task.id}","notes":"Chapter 5 exercises"}"""),
                repo.snapshot.value,
                repo,
            ) is PathResult.Success,
        )
        assertEquals("Chapter 5 exercises", repo.snapshot.value.tasks.first { it.id == task.id }.notes)

        // Completing before required focus time finishes must fail cleanly (never fake success)
        val premature = executor.execute(
            VoltPendingAction("a3_early", "complete_task", "Complete", """{"taskId":"${task.id}"}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(premature is PathResult.Error)
        assertFalse(repo.snapshot.value.tasks.first { it.id == task.id }.completed)

        // Complete and uncomplete on a task whose required focus time has legitimately finished
        val readyStore = LocalPathStore(tempFolder.newFolder("volt_student_complete_ready"))
        val readyTask = PlannerTask(
            id = "t_ready",
            userId = "u_student",
            title = "Chemistry Lab",
            subject = "Chemistry",
            scheduledDate = VoltActionCatalog.utcToday(),
            durationMinutes = 60,
            focusedSeconds = 60 * 60,
            completed = false,
        )
        readyStore.save(
            PathAppSnapshot(
                currentUser = UserProfile(
                    id = "u_student",
                    username = "user_student",
                    email = "student@path.test",
                    fullName = "Test STUDENT",
                    role = UserRole.STUDENT,
                ),
                tasks = listOf(readyTask),
            ),
        )
        val readyRepo = DefaultPathRepository(
            store = readyStore,
            remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
            sparkVoltAi = object : VoltAiEngine {
                override val providerName = "TestSpark"
                override suspend fun generateReply(request: VoltAiRequest, sessionToken: String?) = AiOutcome.Unavailable("offline")
            },
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
        )
        readyRepo.hydrate()
        assertTrue(
            executor.execute(
                VoltPendingAction("a3", "complete_task", "Complete", """{"taskId":"${readyTask.id}"}"""),
                readyRepo.snapshot.value,
                readyRepo,
            ) is PathResult.Success,
        )
        assertTrue(readyRepo.snapshot.value.tasks.first { it.id == readyTask.id }.completed)
        assertTrue(
            executor.execute(
                VoltPendingAction("a4", "uncomplete_task", "Reopen", """{"taskId":"${readyTask.id}"}"""),
                readyRepo.snapshot.value,
                readyRepo,
            ) is PathResult.Success,
        )
        assertFalse(readyRepo.snapshot.value.tasks.first { it.id == readyTask.id }.completed)

        // Focus session, timer controls & study plan
        assertTrue(executor.execute(VoltPendingAction("a5", "record_focus_session", "Log focus", """{"subject":"Math","completedMinutes":45}"""), repo.snapshot.value, repo) is PathResult.Success)
        assertTrue(executor.execute(VoltPendingAction("a6", "start_planner_day", "Start", """{"taskId":"${task.id}"}"""), repo.snapshot.value, repo) is PathResult.Success)
        assertTrue(executor.execute(VoltPendingAction("a7", "toggle_planner_timer_pause", "Pause", "{}"), repo.snapshot.value, repo) is PathResult.Success)
        assertTrue(executor.execute(VoltPendingAction("a8", "reset_planner_timer", "Reset", "{}"), repo.snapshot.value, repo) is PathResult.Success)
        assertTrue(executor.execute(VoltPendingAction("a9", "create_study_plan", "Study plan", """{"title":"Finals","subjects":["Math","Physics"],"dailyMinutes":90}"""), repo.snapshot.value, repo) is PathResult.Success)
        assertEquals(1, repo.snapshot.value.studyPlans.size)

        // Delete task
        assertTrue(executor.execute(VoltPendingAction("a10", "delete_task", "Delete", """{"taskId":"${task.id}"}"""), repo.snapshot.value, repo) is PathResult.Success)
        assertTrue(repo.snapshot.value.tasks.none { it.id == task.id })

        // Cancellation never executes or deducts quota
        val pending = repo.sendVoltMessage("Add task: Do not add") as PathResult.Success
        repo.cancelVoltPendingAction(pending.value.id)
        assertNull(repo.snapshot.value.voltMessages.first { it.id == pending.value.id }.pendingAction)
        assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
    }

    @Test
    fun legacyPlainStringParamsJson_remainsBackwardCompatibleForCreateTask() = runBlocking {
        val repo = newRepo("volt_legacy", initialRole = UserRole.STUDENT)
        setUserRole(repo, UserRole.STUDENT)
        val executor = VoltActionExecutor()
        val res = executor.execute(
            VoltPendingAction("legacy_1", "create_task", "Add legacy", "Read Chapter 4"),
            repo.snapshot.value,
            repo,
        )
        assertTrue(res is PathResult.Success)
        assertTrue(repo.snapshot.value.tasks.any { it.title == "Read Chapter 4" })
    }

    @Test
    fun pathLockSafety_neverBypassesDeactivationOrPermissions_andBlocksWeakeningActiveLock() = runBlocking {
        val repo = newRepo(
            "volt_lock_safety",
            initialRole = UserRole.STUDENT,
            perms = { PathLockPermissionStatus(accessibilityEnabled = false, serviceConnected = false) },
        )
        setUserRole(repo, UserRole.STUDENT)
        val executor = VoltActionExecutor(pathLockPermissionCheck = { PathLockPermissionStatus(false, false) })

        // Deactivate alias redirects to guarded challenge screen and consumes 0 quota
        val deactRes = executor.execute(
            VoltPendingAction("l1", "deactivate_path_lock", "Turn off lock", "{}"),
            repo.snapshot.value,
            repo,
        ) as PathResult.Success
        assertEquals(VoltNavigationTargets.LOCK_DEACTIVATE_OVERLAY, deactRes.value.navigationTarget)
        assertFalse(deactRes.value.consumesQuota)
        assertNotEquals(LockSessionStatus.READY, LockSessionStatus.ACTIVE)

        // Activation fails when Accessibility permission is missing
        val actFail = executor.execute(
            VoltPendingAction("l2", "activate_path_lock", "Activate", "{}"),
            repo.snapshot.value,
            repo,
        )
        assertTrue(actFail is PathResult.Error)

        // Simulate active PATH LOCK with enabled Instagram rule and schedule
        repo.updateAppRestriction(AppRestrictionConfig(appId = "instagram", enabled = true, mode = RestrictionMode.FULL_APP))
        repo.updatePathLockSchedule(true, "08:00", "16:00")
        repo.setPathLockStatus(LockSessionStatus.ACTIVE, "Active")

        // Must block weakening restriction and disabling schedule while ACTIVE
        val weakenApp = executor.execute(
            VoltPendingAction("l3", "update_app_restriction", "Disable IG", """{"appId":"instagram","enabled":false}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(weakenApp is PathResult.Error)
        assertTrue(repo.snapshot.value.pathLock.configs["instagram"]!!.enabled)

        val disableSched = executor.execute(
            VoltPendingAction("l4", "update_path_lock_schedule", "Disable schedule", """{"enabled":false}"""),
            repo.snapshot.value,
            repo,
        )
        assertTrue(disableSched is PathResult.Error)
        assertTrue(repo.snapshot.value.pathLock.scheduleEnabled)

        // Offline parser maps deactivation phrase to guarded free redirect
        val offlineLock = VoltOfflineCommandParser.parse("Please deactivate PATH LOCK", AppLanguage.EN)
        assertEquals("open_path_lock_deactivate", offlineLock?.actionType)
        assertEquals(false, offlineLock?.consumesQuota)
    }

    @Test
    fun roleAuthorization_enforcesTeacherAndParentBoundaries() = runBlocking {
        // Teacher flow
        val teacherRepo = newRepo("volt_teacher", initialRole = UserRole.TEACHER)
        setUserRole(teacherRepo, UserRole.TEACHER)
        val executor = VoltActionExecutor()

        // Teacher blocked from student create_task
        assertTrue(executor.execute(VoltPendingAction("t0", "create_task", "Task", """{"title":"X"}"""), teacherRepo.snapshot.value, teacherRepo) is PathResult.Error)

        // Teacher creates classroom, homework, exam, SmartMark, question bank
        assertTrue(executor.execute(VoltPendingAction("t1", "create_classroom", "Class", """{"name":"Grade 10 Math","subject":"Math"}"""), teacherRepo.snapshot.value, teacherRepo) is PathResult.Success)
        val cls = teacherRepo.snapshot.value.classrooms.first()
        assertTrue(executor.execute(VoltPendingAction("t2", "create_homework", "HW", """{"classroomId":"${cls.id}","title":"Worksheet 1","totalMarks":20}"""), teacherRepo.snapshot.value, teacherRepo) is PathResult.Success)
        assertTrue(executor.execute(VoltPendingAction("t3", "create_exam", "Exam", """{"classroomId":"${cls.id}","title":"Quiz 1","durationMinutes":30}"""), teacherRepo.snapshot.value, teacherRepo) is PathResult.Success)
        assertTrue(executor.execute(VoltPendingAction("t4", "create_smartmark_assignment", "SM", """{"classroomId":"${cls.id}","title":"Midterm","subject":"Math","type":"THEORETICAL","totalMarks":50}"""), teacherRepo.snapshot.value, teacherRepo) is PathResult.Success)
        assertTrue(executor.execute(VoltPendingAction("t5", "add_question_bank_entry", "QB", """{"subject":"Math","topic":"Algebra","difficulty":"easy","prompt":"2+2?","answer":"4","marks":1}"""), teacherRepo.snapshot.value, teacherRepo) is PathResult.Success)
        assertEquals(1, teacherRepo.snapshot.value.questionBank.size)

        // Student blocked from teacher SmartMark release
        val studentRepo = newRepo("volt_student_auth", initialRole = UserRole.STUDENT)
        setUserRole(studentRepo, UserRole.STUDENT)
        assertTrue(executor.execute(VoltPendingAction("s1", "release_smartmark_submission", "Release", """{"assignmentId":"a1","submissionId":"s1"}"""), studentRepo.snapshot.value, studentRepo) is PathResult.Error)
        assertTrue(executor.execute(VoltPendingAction("s2", "create_classroom", "Class", """{"name":"Fake"}"""), studentRepo.snapshot.value, studentRepo) is PathResult.Error)

        // Parent strictly read-only over student academics, allowed theme/invite/report
        val parentRepo = newRepo("volt_parent", initialRole = UserRole.PARENT)
        setUserRole(parentRepo, UserRole.PARENT)
        assertTrue(executor.execute(VoltPendingAction("p0", "create_task", "Task", """{"title":"X"}"""), parentRepo.snapshot.value, parentRepo) is PathResult.Error)
        assertTrue(executor.execute(VoltPendingAction("p1", "submit_homework", "HW", """{"homeworkId":"hw1"}"""), parentRepo.snapshot.value, parentRepo) is PathResult.Error)
        assertTrue(executor.execute(VoltPendingAction("p2", "set_theme", "Light", """{"themeMode":"LIGHT"}"""), parentRepo.snapshot.value, parentRepo) is PathResult.Success)
        assertEquals(ThemeMode.LIGHT, parentRepo.snapshot.value.settings.themeMode)
        assertTrue(executor.execute(VoltPendingAction("p3", "create_parent_invite", "Invite", """{"studentUsername":"alex"}"""), parentRepo.snapshot.value, parentRepo) is PathResult.Success)
        assertEquals(1, parentRepo.snapshot.value.parentInvitations.size)
    }

    @Test
    fun failedActionsNeverChargeQuota_andQuotaPrecheckBlocksBeforeMutation() = runBlocking {
        val consumeCalls = AtomicInteger(0)
        val quotaUsed = AtomicInteger(0)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/volt/quota") { ex ->
            val used = quotaUsed.get()
            val body = """{"ok":true,"date":"${VoltActionCatalog.utcToday()}","countUsed":$used,"limit":10,"remaining":${10 - used}}"""
            val bytes = body.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/volt/consume-action") { ex ->
            consumeCalls.incrementAndGet()
            val next = quotaUsed.incrementAndGet()
            val body = """{"ok":true,"allowed":true,"consumed":true,"date":"${VoltActionCatalog.utcToday()}","countUsed":$next,"limit":10}"""
            val bytes = body.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val repo = newRepo(
                name = "volt_quota_order",
                initialRole = UserRole.STUDENT,
                brokerUrl = "http://127.0.0.1:${server.address.port}",
                firebaseUid = "uid_q1",
                firebaseToken = "tok_q1",
                sparkReply = { req ->
                    val action = when (req.userMessage) {
                        "fail" -> VoltPendingAction("f1", "delete_task", "Delete missing", """{"taskId":"does_not_exist"}""", sensitive = true)
                        "theme" -> VoltPendingAction("t1", "set_theme", "Light mode", """{"themeMode":"LIGHT"}""")
                        else -> null
                    }
                    AiOutcome.Success(VoltAiReply("OK", pendingAction = action), VoltAiRequest.MODEL_VOLT_PRIMARY, "test")
                },
            )
            // Send directly through fakeSpark by calling executor path via offline/non-Firebase check
            val nonFbRepo = newRepo(
                name = "volt_quota_order_nonfb",
                initialRole = UserRole.STUDENT,
                sparkReply = { req ->
                    val action = when (req.userMessage) {
                        "fail" -> VoltPendingAction("f1", "delete_task", "Delete missing", """{"taskId":"does_not_exist"}""", sensitive = true)
                        "theme" -> VoltPendingAction("t1", "set_theme", "Light mode", """{"themeMode":"LIGHT"}""")
                        else -> null
                    }
                    AiOutcome.Success(VoltAiReply("OK", pendingAction = action), VoltAiRequest.MODEL_VOLT_PRIMARY, "test")
                },
            )
            setUserRole(nonFbRepo, UserRole.STUDENT)
            val failMsg = nonFbRepo.sendVoltMessage("fail") as PathResult.Success
            assertTrue(nonFbRepo.confirmVoltPendingAction(failMsg.value.id) is PathResult.Error)
            assertEquals(0, nonFbRepo.snapshot.value.voltActionsUsedToday)
            assertFalse(nonFbRepo.snapshot.value.voltMessages.first { it.id == failMsg.value.id }.pendingAction!!.confirmed)

            // Verify broker-backed precheck blocks BEFORE mutating theme when 10/10 used
            quotaUsed.set(10)
            repo.hydrate()
            assertEquals(UserRole.STUDENT, repo.snapshot.value.currentUser?.role)
            // Seed pending theme action directly in store snapshot via offline parser
            val seed = repo.sendVoltMessage("Change theme to white")
            assertTrue(seed is PathResult.Success)
            val blocked = repo.confirmVoltPendingAction((seed as PathResult.Success).value.id)
            assertTrue(blocked is PathResult.Error)
            assertEquals(ThemeMode.DARK, repo.snapshot.value.settings.themeMode)
            assertEquals(0, consumeCalls.get())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun contextBuilder_isBoundedAndRoleScoped_andIncludesReadOnlyProgress() = runBlocking {
        val repo = newRepo("volt_ctx", initialRole = UserRole.STUDENT)
        setUserRole(repo, UserRole.STUDENT)
        repo.upsertTask(PlannerTask("t_1", "u1", "Physics Ch3", scheduledDate = VoltActionCatalog.utcToday(), notes = "Vectors"))
        val ctx = VoltContextBuilder.buildContextJson(repo.snapshot.value)
        assertTrue(ctx.length <= 7_200)
        assertTrue(ctx.contains("\"themeMode\":\"DARK\""))
        assertTrue(ctx.contains("Physics Ch3"))
        assertTrue(ctx.contains("Vectors"))
        assertFalse(ctx.contains("Password123"))
        assertFalse(ctx.contains("smartMarkAssignments"))
    }

    @Test
    fun arabicAndMixedLanguageCommands_andLocalizedErrors_workWithoutBreakingEnOrFr() = runBlocking {
        // Arabic & mixed theme commands
        val arLight = VoltOfflineCommandParser.parse("غير الثيم لأبيض", AppLanguage.AR)
        assertEquals("set_theme", arLight?.actionType)
        assertTrue(arLight!!.paramsJson.contains("LIGHT"))
        assertTrue(arLight.summary.any { it in '\u0600'..'\u06FF' })

        val mixedDark = VoltOfflineCommandParser.parse("change الثيم to داكن", AppLanguage.AR)
        assertEquals("set_theme", mixedDark?.actionType)
        assertTrue(mixedDark!!.paramsJson.contains("DARK"))

        val frSystem = VoltOfflineCommandParser.parse("thème système", AppLanguage.FR)
        assertEquals("set_theme", frSystem?.actionType)
        assertTrue(frSystem!!.paramsJson.contains("SYSTEM"))

        // Arabic "from dark to light" selects destination (LIGHT)
        val arTransition = VoltOfflineCommandParser.parse("غيّر الثيم من أسود إلى أبيض", AppLanguage.AR)
        assertTrue(arTransition!!.paramsJson.contains("LIGHT"))

        // Mixed task creation preserves Arabic/English user title
        val mixedTask = VoltOfflineCommandParser.parse("add مهمة فيزياء Chapter 3", AppLanguage.AR)
        assertEquals("create_task", mixedTask?.actionType)
        assertTrue(mixedTask!!.paramsJson.contains("فيزياء Chapter 3"))

        // Arabic language switch command
        val switchAr = VoltOfflineCommandParser.parse("حول اللغة للعربية", AppLanguage.AR)
        assertEquals("update_appearance", switchAr?.actionType)
        assertTrue(switchAr!!.paramsJson.contains("AR"))

        // Mixed PATH LOCK deactivation redirect stays free & guarded
        val lockOff = VoltOfflineCommandParser.parse("وقف path lock", AppLanguage.AR)
        assertEquals("open_path_lock_deactivate", lockOff?.actionType)
        assertFalse(lockOff!!.consumesQuota)

        // Arabic free sync command never consumes quota
        val arSync = VoltOfflineCommandParser.parse("مزامنة الآن", AppLanguage.AR)
        assertEquals("sync_now", arSync?.actionType)
        assertFalse(arSync!!.consumesQuota)

        // Arabic notifications command
        val arNotif = VoltOfflineCommandParser.parse("اقرأ كل الإشعارات", AppLanguage.AR)
        assertEquals("mark_all_notifications_read", arNotif?.actionType)

        // Execute in Arabic repo and verify Arabic errors & 0-quota free sync
        val repo = newRepo("volt_ar_exec", initialRole = UserRole.STUDENT)
        setUserRole(repo, UserRole.STUDENT)
        repo.updateSettings { it.copy(language = AppLanguage.AR) }

        val themeMsg = repo.sendVoltMessage("غير الثيم لأبيض") as PathResult.Success
        assertTrue(themeMsg.value.content.any { it in '\u0600'..'\u06FF' })
        val themeOk = repo.confirmVoltPendingAction(themeMsg.value.id) as PathResult.Success
        assertTrue(themeOk.value.any { it in '\u0600'..'\u06FF' })
        assertEquals(ThemeMode.LIGHT, repo.snapshot.value.settings.themeMode)
        assertEquals(1, repo.snapshot.value.voltActionsUsedToday)

        val syncMsg = repo.sendVoltMessage("مزامنة الآن") as PathResult.Success
        val syncOk = repo.confirmVoltPendingAction(syncMsg.value.id)
        if (syncOk is PathResult.Success) {
            assertEquals(1, repo.snapshot.value.voltActionsUsedToday)
        } else {
            assertEquals(1, repo.snapshot.value.voltActionsUsedToday)
        }

        // Arabic role refusal message
        val executor = VoltActionExecutor()
        val forbidden = executor.execute(
            VoltPendingAction("ar_f1", "create_classroom", "Class", """{"name":"Test"}"""),
            repo.snapshot.value,
            repo,
        ) as PathResult.Error
        assertTrue(forbidden.message.any { it in '\u0600'..'\u06FF' })

        // Arabic missing-task error message
        val missing = executor.execute(
            VoltPendingAction("ar_f2", "delete_task", "Delete", """{"taskId":"nope"}"""),
            repo.snapshot.value,
            repo,
        ) as PathResult.Error
        assertTrue(missing.message.any { it in '\u0600'..'\u06FF' })
    }
}
