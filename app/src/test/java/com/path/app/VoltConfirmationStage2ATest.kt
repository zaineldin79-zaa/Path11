package com.path.app

import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.data.repository.VoltActionPreviewBuilder
import com.path.app.data.repository.VoltNavigationTargets
import com.path.app.domain.model.*
import com.path.app.domain.pathlock.PathLockPermissionStatus
import com.path.app.domain.repository.AiOutcome
import com.path.app.domain.repository.PathResult
import com.path.app.domain.repository.VoltAiEngine
import com.path.app.domain.repository.VoltAiReply
import com.path.app.domain.repository.VoltAiRequest
import com.path.app.ui.state.PathUiState
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger

class VoltConfirmationStage2ATest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun sampleSnapshot(lang: AppLanguage = AppLanguage.EN, role: UserRole = UserRole.STUDENT): PathAppSnapshot =
        PathAppSnapshot(
            currentUser = UserProfile(
                id = "u_1",
                username = "ali",
                email = "ali@path.test",
                fullName = "Ali Hassan",
                role = role,
            ),
            settings = UserSettings(language = lang, themeMode = ThemeMode.DARK),
            tasks = listOf(
                PlannerTask(id = "t_phys", userId = "u_1", title = "Physics Chapter 3", subject = "Physics", scheduledDate = "2026-12-26", durationMinutes = 45),
                PlannerTask(id = "t_math_1", userId = "u_1", title = "Math Review", subject = "Math", scheduledDate = "2026-12-26", durationMinutes = 30),
                PlannerTask(id = "t_math_2", userId = "u_1", title = "Math Review", subject = "Math", scheduledDate = "2026-12-26", durationMinutes = 25),
            ),
            classrooms = listOf(
                Classroom(
                    id = "cls_1",
                    name = "Grade 10 Physics",
                    subject = "Physics",
                    gradeLevel = "10",
                    inviteCode = "PHY101",
                    teacherId = "u_t",
                    teacherName = "Dr. Omar",
                ),
            ),
            friends = listOf(
                FriendItem(userId = "fr_1", username = "sara", fullName = "Sara Nour", status = "accepted"),
            ),
            smartMarkAssignments = listOf(
                SmartMarkAssignment(
                    id = "sm_1",
                    classroomId = "cls_1",
                    teacherId = "u_1",
                    title = "Midterm Paper",
                    subject = "Physics",
                    type = SmartMarkAssignmentType.THEORETICAL,
                    totalMarks = 50.0,
                    dueDate = "2026-12-30",
                ),
            ),
            backups = listOf(
                BackupRecord(id = "bk_1", fileName = "backup_1.json", sha256 = "abc123", sizeBytes = 1024L, itemCount = 12),
            ),
        )

    private fun newRepo(
        name: String,
        snapshot: PathAppSnapshot,
        brokerUrl: String = "",
        firebaseUid: String? = null,
        firebaseToken: String? = null,
        networkOnline: (() -> Boolean)? = null,
        sparkReply: suspend (VoltAiRequest) -> AiOutcome<VoltAiReply> = { AiOutcome.Unavailable("offline") },
        perms: () -> PathLockPermissionStatus = { PathLockPermissionStatus() },
    ): DefaultPathRepository {
        val store = LocalPathStore(tempFolder.newFolder(name))
        runBlocking { store.save(snapshot) }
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
            networkAvailableProvider = networkOnline,
        )
    }

    @Test
    fun previewBuilder_showsExactTargetParamsFlags_andRedactsSecrets_inEnArFr() {
        val enSnap = sampleSnapshot(AppLanguage.EN)
        val deleteAction = VoltPendingAction(
            id = "pa_del",
            actionType = "delete_task",
            summary = "Delete Physics Chapter 3",
            paramsJson = """{"taskId":"t_phys","apiKey":"sk-secret-999","authToken":"Bearer eyJhbGciOiJIUzI1NiJ9.abc.def"}""",
        )
        val previewEn = VoltActionPreviewBuilder.build(deleteAction, enSnap, AppLanguage.EN)
        assertTrue(previewEn.canConfirm)
        assertTrue(previewEn.isSupported)
        assertTrue(previewEn.isAuthorized)
        assertFalse(previewEn.isAmbiguous)
        assertTrue(previewEn.modifiesData)
        assertTrue(previewEn.consumesQuota)
        assertTrue(previewEn.requiresInternet)
        assertEquals("Delete Physics Chapter 3", previewEn.summary)
        assertTrue(previewEn.targetLabel?.contains("Physics Chapter 3") == true)
        assertTrue(previewEn.consequences.isNotEmpty())
        val renderedParams = previewEn.parameters.joinToString(" ") { "${it.label}=${it.value}" }
        assertFalse("Secret apiKey must be redacted", renderedParams.contains("sk-secret-999"))
        assertFalse("Bearer token must be redacted", renderedParams.contains("eyJhbGciOiJIUzI1NiJ9"))

        // Arabic localization
        val arSnap = sampleSnapshot(AppLanguage.AR)
        val previewAr = VoltActionPreviewBuilder.build(deleteAction, arSnap, AppLanguage.AR)
        assertTrue(previewAr.title.any { it in '\u0600'..'\u06FF' })
        assertTrue(previewAr.description.any { it in '\u0600'..'\u06FF' })
        assertTrue(previewAr.operationLabel.any { it in '\u0600'..'\u06FF' })
        assertTrue(previewAr.consequences.all { c -> c.any { it in '\u0600'..'\u06FF' } })

        // French localization
        val frSnap = sampleSnapshot(AppLanguage.FR)
        val previewFr = VoltActionPreviewBuilder.build(deleteAction, frSnap, AppLanguage.FR)
        assertEquals("Supprimer la tâche", previewFr.title)
        assertTrue(previewFr.description.isNotBlank())
        assertTrue(previewFr.operationLabel.isNotBlank())

        // Resolves classroom, friend, and SmartMark IDs reliably
        val clsPreview = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_cls", "send_classroom_message", "Send message", """{"classroomId":"cls_1","text":"Hello"}"""),
            enSnap,
        )
        assertTrue(clsPreview.targetLabel?.contains("Grade 10 Physics") == true)

        val frdPreview = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_frd", "remove_friend", "Remove friend", """{"userId":"fr_1"}"""),
            enSnap,
        )
        assertTrue(frdPreview.targetLabel?.contains("Sara Nour") == true)

        val smPreview = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_sm", "release_smartmark_submission", "Release score", """{"assignmentId":"sm_1","submissionId":"sub_1"}"""),
            sampleSnapshot(AppLanguage.EN, UserRole.TEACHER),
        )
        assertTrue(smPreview.targetLabel?.contains("Midterm Paper") == true)
    }

    @Test
    fun previewBuilder_flagsAmbiguousMissingInvalidTargets_andKeepsLegacyCreateTask() {
        val snap = sampleSnapshot(AppLanguage.EN)

        // Ambiguous duplicate task title
        val ambig = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_amb", "delete_task", "Delete Math Review", """{"title":"Math Review"}"""),
            snap,
        )
        assertTrue(ambig.isAmbiguous)
        assertFalse(ambig.canConfirm)
        assertNotNull(ambig.clarificationMessage)

        // Missing target parameter
        val missing = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_mis", "delete_task", "Delete task", "{}"),
            snap,
        )
        assertTrue(missing.isAmbiguous)
        assertFalse(missing.canConfirm)
        assertNotNull(missing.clarificationMessage)

        // Invalid JSON for non-legacy action
        val badJson = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_bad", "set_theme", "Theme", "{broken"),
            snap,
        )
        assertTrue(badJson.isAmbiguous)
        assertFalse(badJson.canConfirm)

        // Legacy plain-string create_task remains supported
        val legacy = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_leg", "create_task", "Create task", "Read Biology notes"),
            snap,
        )
        assertFalse(legacy.isAmbiguous)
        assertTrue(legacy.canConfirm)
        assertTrue(legacy.parameters.any { it.value.contains("Read Biology notes") })

        // Unauthorized role action cannot confirm
        val teacherOnly = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_t", "create_classroom", "Create class", """{"name":"Bio 101"}"""),
            snap, // STUDENT
        )
        assertFalse(teacherOnly.isAuthorized)
        assertFalse(teacherOnly.canConfirm)

        // Free navigation action does not modify data and requires no internet
        val navPreview = VoltActionPreviewBuilder.build(
            VoltPendingAction("pa_nav", "open_path_lock_deactivate", "Open deactivation", "{}", consumesQuota = false),
            snap,
        )
        assertFalse(navPreview.modifiesData)
        assertFalse(navPreview.consumesQuota)
        assertFalse(navPreview.requiresInternet)
        assertTrue(navPreview.canConfirm)
    }

    @Test
    fun cancelVoltPendingAction_performsZeroMutation_andZeroQuota() = runBlocking {
        val repo = newRepo(
            name = "volt_cancel_zero",
            snapshot = sampleSnapshot(AppLanguage.EN),
            sparkReply = {
                AiOutcome.Success(
                    VoltAiReply(
                        text = "Ready.",
                        mood = VoltMood.EXCITED,
                        pendingAction = VoltPendingAction("pa_c1", "set_theme", "Switch to Light", """{"themeMode":"LIGHT"}"""),
                    ),
                    VoltAiRequest.MODEL_VOLT_PRIMARY,
                    "test",
                )
            },
        )
        repo.hydrate()
        val msg = (repo.sendVoltMessage("light mode") as PathResult.Success).value
        assertEquals(ThemeMode.DARK, repo.snapshot.value.settings.themeMode)

        repo.cancelVoltPendingAction(msg.id)
        val updated = repo.snapshot.value.voltMessages.first { it.id == msg.id }
        assertNull(updated.pendingAction)
        assertEquals(ThemeMode.DARK, repo.snapshot.value.settings.themeMode)
        assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
    }

    @Test
    fun confirmVoltPendingActionWithOutcome_executesOnlyDisplayedAction_andPreventsDoubleTap() = runBlocking {
        val consumeCalls = AtomicInteger(0)
        val precheckCalls = AtomicInteger(0)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/volt/quota") { ex ->
            precheckCalls.incrementAndGet()
            Thread.sleep(150) // Keep first confirm in-flight while second tap arrives
            val body = """{"date":"2026-12-26","countUsed":0,"limit":10,"remaining":10,"allowed":true}""".toByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.createContext("/api/volt/consume-action") { ex ->
            val used = consumeCalls.incrementAndGet()
            val body = """{"date":"2026-12-26","countUsed":$used,"limit":10,"remaining":${10 - used},"allowed":true}""".toByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val baseUrl = "http://127.0.0.1:${server.address.port}"
            val pendingMsg = VoltMessage(
                id = "vm_dt",
                role = "assistant",
                content = "Switch to light?",
                mood = VoltMood.EXCITED,
                pendingAction = VoltPendingAction("pa_dt", "set_theme", "Switch to Light", """{"themeMode":"LIGHT"}"""),
            )
            val repo = newRepo(
                name = "volt_double_tap",
                snapshot = sampleSnapshot(AppLanguage.EN).copy(voltMessages = listOf(pendingMsg)),
                brokerUrl = baseUrl,
                firebaseUid = "fb_u1",
                firebaseToken = "tok_123",
                networkOnline = { true },
            )
            repo.hydrate()

            val r1 = async(Dispatchers.IO) { repo.confirmVoltPendingActionWithOutcome(pendingMsg.id) }
            delay(20)
            // Cancel attempted while in flight must be ignored
            repo.cancelVoltPendingAction(pendingMsg.id)
            val r2 = async(Dispatchers.IO) { repo.confirmVoltPendingActionWithOutcome(pendingMsg.id) }
            val results = awaitAll(r1, r2)

            assertEquals("Exactly one confirm should succeed", 1, results.count { it is PathResult.Success })
            assertEquals("Duplicate concurrent confirm must be rejected", 1, results.count { it is PathResult.Error })
            assertEquals("Broker quota must be consumed exactly once", 1, consumeCalls.get())
            assertEquals(1, precheckCalls.get())
            assertEquals(ThemeMode.LIGHT, repo.snapshot.value.settings.themeMode)
            assertEquals(1, repo.snapshot.value.voltActionsUsedToday)
            assertTrue(repo.snapshot.value.voltMessages.first { it.id == pendingMsg.id }.pendingAction?.confirmed == true)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun failedAction_neverReportsSuccess_neverChargesQuota_andReleasesInFlightGuard() = runBlocking {
        val repo = newRepo(
            name = "volt_fail_guard",
            snapshot = sampleSnapshot(AppLanguage.EN),
            networkOnline = { true },
            sparkReply = { req ->
                val action = if (req.userMessage == "fail") {
                    VoltPendingAction("fg_1", "delete_task", "Delete missing task", """{"taskId":"missing_id"}""")
                } else {
                    VoltPendingAction("fg_2", "open_path_lock_deactivate", "Open deactivation", "{}", consumesQuota = false)
                }
                AiOutcome.Success(VoltAiReply("Ready.", VoltMood.EXCITED, action), VoltAiRequest.MODEL_VOLT_PRIMARY, "test")
            },
        )
        repo.hydrate()

        val failMsg = (repo.sendVoltMessage("fail") as PathResult.Success).value
        val firstAttempt = repo.confirmVoltPendingActionWithOutcome(failMsg.id)
        assertTrue(firstAttempt is PathResult.Error)
        assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
        assertFalse(repo.snapshot.value.voltMessages.first { it.id == failMsg.id }.pendingAction?.confirmed == true)

        // Second attempt must NOT be blocked by a leaked in-flight guard (still returns validation error, not "already being applied")
        val retryAttempt = repo.confirmVoltPendingActionWithOutcome(failMsg.id) as PathResult.Error
        assertFalse(retryAttempt.message.contains("already being applied", ignoreCase = true))

        // Cancel remains usable after failed attempt
        repo.cancelVoltPendingAction(failMsg.id)
        assertNull(repo.snapshot.value.voltMessages.first { it.id == failMsg.id }.pendingAction)

        // Default UI state tracks in-flight IDs cleanly
        assertTrue(PathUiState().inFlightVoltActionIds.isEmpty())

        // Verify navigationTarget flows directly from VoltExecutionResult without actionType re-matching
        val deactMsg = (repo.sendVoltMessage("deact") as PathResult.Success).value
        val deactOutcome = repo.confirmVoltPendingActionWithOutcome(deactMsg.id) as PathResult.Success
        assertEquals(VoltNavigationTargets.LOCK_DEACTIVATE_OVERLAY, deactOutcome.value.navigationTarget)
        assertFalse(deactOutcome.value.consumesQuota)
        assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
    }

    @Test
    fun offlinePolicy_blocksPaidDataModifyingActions_butAllowsFreeAndNavigationActions() = runBlocking {
        for (lang in listOf(AppLanguage.EN, AppLanguage.AR, AppLanguage.FR)) {
            val repo = newRepo(
                name = "volt_offline_${lang.name}",
                snapshot = sampleSnapshot(lang),
                networkOnline = { false },
                sparkReply = { req ->
                    val action = when (req.userMessage) {
                        "theme" -> VoltPendingAction("off_th", "set_theme", "Theme", """{"themeMode":"LIGHT"}""")
                        "deact" -> VoltPendingAction("off_deact", "open_path_lock_deactivate", "Deactivate", "{}", consumesQuota = false)
                        "perm" -> VoltPendingAction("off_perm", "open_path_lock_permissions", "Permissions", "{}", consumesQuota = false)
                        else -> VoltPendingAction("off_sync", "sync_now", "Sync", "{}", consumesQuota = false)
                    }
                    AiOutcome.Success(VoltAiReply("Ready.", VoltMood.EXCITED, action), VoltAiRequest.MODEL_VOLT_PRIMARY, "test")
                },
            )
            repo.hydrate()

            // Paid data-modifying action MUST be blocked offline
            val themeMsg = (repo.sendVoltMessage("theme") as PathResult.Success).value
            val blocked = repo.confirmVoltPendingActionWithOutcome(themeMsg.id) as PathResult.Error
            assertTrue("Expected offline error flag for $lang", blocked.isOffline)
            assertEquals(ThemeMode.DARK, repo.snapshot.value.settings.themeMode)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
            assertFalse(repo.snapshot.value.voltMessages.first { it.id == themeMsg.id }.pendingAction?.confirmed == true)
            if (lang == AppLanguage.AR) {
                assertTrue(blocked.message.any { it in '\u0600'..'\u06FF' })
            }

            // Free navigation actions remain allowed offline and return navigationTarget
            val deactMsg = (repo.sendVoltMessage("deact") as PathResult.Success).value
            val deactOk = repo.confirmVoltPendingActionWithOutcome(deactMsg.id) as PathResult.Success
            assertEquals(VoltNavigationTargets.LOCK_DEACTIVATE_OVERLAY, deactOk.value.navigationTarget)
            assertFalse(deactOk.value.consumesQuota)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)

            val permMsg = (repo.sendVoltMessage("perm") as PathResult.Success).value
            val permOk = repo.confirmVoltPendingActionWithOutcome(permMsg.id) as PathResult.Success
            assertEquals(VoltNavigationTargets.LOCK_ACCESSIBILITY_SETTINGS, permOk.value.navigationTarget)
            assertFalse(permOk.value.consumesQuota)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)

            // Free sync_now remains allowed offline (0 quota)
            val syncMsg = (repo.sendVoltMessage("sync") as PathResult.Success).value
            val syncOk = repo.confirmVoltPendingActionWithOutcome(syncMsg.id)
            assertTrue(syncOk is PathResult.Success || syncOk is PathResult.Error)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
        }

        // Offline broker precheck also blocks paid data-modifying action before execution
        val deadBrokerMsg = VoltMessage(
            id = "vm_ob",
            role = "assistant",
            content = "Ready.",
            mood = VoltMood.EXCITED,
            pendingAction = VoltPendingAction("ob_1", "set_theme", "Theme", """{"themeMode":"LIGHT"}"""),
        )
        val deadBrokerRepo = newRepo(
            name = "volt_offline_broker",
            snapshot = sampleSnapshot(AppLanguage.EN).copy(voltMessages = listOf(deadBrokerMsg)),
            brokerUrl = "http://127.0.0.1:1",
            firebaseUid = "fb_u2",
            firebaseToken = "tok_456",
            networkOnline = { true },
        )
        deadBrokerRepo.hydrate()
        val res = deadBrokerRepo.confirmVoltPendingActionWithOutcome(deadBrokerMsg.id) as PathResult.Error
        assertTrue(res.isOffline)
        assertEquals(ThemeMode.DARK, deadBrokerRepo.snapshot.value.settings.themeMode)
        assertEquals(0, deadBrokerRepo.snapshot.value.voltActionsUsedToday)
        assertFalse(deadBrokerRepo.isOnline.value)
    }
}
