package com.path.app

import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.data.repository.VoltActionCatalog
import com.path.app.data.repository.VoltActionExecutor
import com.path.app.data.repository.VoltActionPreviewBuilder
import com.path.app.data.repository.VoltActionVerificationPolicy
import com.path.app.data.repository.VoltContextBuilder
import com.path.app.data.repository.VoltNavigationTargets
import com.path.app.data.repository.VoltSyncCategory
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.Classroom
import com.path.app.domain.model.ClassroomMember
import com.path.app.domain.model.NotificationItem
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import com.path.app.domain.model.SmartMarkAssignment
import com.path.app.domain.model.SmartMarkAssignmentType
import com.path.app.domain.model.UserProfile
import com.path.app.domain.model.UserRole
import com.path.app.domain.model.UserSettings
import com.path.app.domain.model.VoltMessage
import com.path.app.domain.model.VoltPendingAction
import com.path.app.domain.model.VoltSyncStatus
import com.path.app.domain.repository.PathResult
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress

class Stage2ECapabilitiesTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun startMockBroker(
        handler: (path: String, body: String) -> Pair<Int, String> = { _, _ -> 404 to """{"error":"not_found"}""" },
    ): Pair<HttpServer, String> {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { ex ->
            val path = ex.requestURI.path
            val body = ex.requestBody.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val (code, resp) = handler(path, body)
            val bytes = resp.toByteArray(Charsets.UTF_8)
            ex.responseHeaders.add("Content-Type", "application/json; charset=utf-8")
            ex.sendResponseHeaders(code, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
        return server to "http://127.0.0.1:${server.address.port}"
    }

    private fun newRepo(
        name: String,
        initial: PathAppSnapshot,
        brokerUrl: String = "http://127.0.0.1:1",
    ): DefaultPathRepository {
        val dir = tempFolder.newFolder(name)
        val store = LocalPathStore(dir)
        runBlocking { store.save(initial) }
        val repo = DefaultPathRepository(
            store = store,
            remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = brokerUrl),
            firebaseIdTokenProvider = { null },
            activeFirebaseUidProvider = { null },
            networkAvailableProvider = { true },
        )
        runBlocking { repo.hydrate() }
        return repo
    }

    private fun studentUser(id: String = "uid_stu_1", lang: AppLanguage = AppLanguage.EN) = UserProfile(
        id = id,
        username = "sara",
        email = "sara@example.com",
        fullName = "Sara Nour",
        role = UserRole.STUDENT,
        onboardingCompleted = true,
        language = lang,
        pathPoints = 240.0,
        streakDays = 5,
    )

    private fun teacherUser(id: String = "uid_tch_1", lang: AppLanguage = AppLanguage.EN) = UserProfile(
        id = id,
        username = "mr_omar",
        email = "omar@example.com",
        fullName = "Mr. Omar",
        role = UserRole.TEACHER,
        onboardingCompleted = true,
        language = lang,
    )

    private fun parentUser(id: String = "uid_par_1", lang: AppLanguage = AppLanguage.EN) = UserProfile(
        id = id,
        username = "parent_ali",
        email = "ali@example.com",
        fullName = "Ali Parent",
        role = UserRole.PARENT,
        onboardingCompleted = true,
        language = lang,
    )

    private fun sampleClassroom(teacherId: String = "uid_tch_1", studentId: String = "uid_stu_1") = Classroom(
        id = "cls_math",
        name = "Grade 10 Math",
        subject = "Math",
        inviteCode = "MATH10",
        teacherId = teacherId,
        teacherName = "Mr. Omar",
        members = listOf(
            ClassroomMember(teacherId, "mr_omar", "Mr. Omar", UserRole.TEACHER),
            ClassroomMember(studentId, "sara", "Sara Nour", UserRole.STUDENT),
        ),
    )

    private fun sampleAssignment(teacherId: String = "uid_tch_1") = SmartMarkAssignment(
        id = "sma_1",
        classroomId = "cls_math",
        teacherId = teacherId,
        title = "Algebra Quiz",
        subject = "Math",
        type = SmartMarkAssignmentType.THEORETICAL,
        totalMarks = 20.0,
        dueDate = "2026-12-30",
    )

    @Test
    fun `catalog and verification policy contain all 71 canonical actions and 12 new aliases`() {
        assertEquals(71, VoltActionCatalog.specs.size)
        assertEquals(71, VoltActionVerificationPolicy.categories.size)
        assertEquals(VoltActionCatalog.specs.keys, VoltActionVerificationPolicy.categories.keys)

        assertEquals(VoltSyncCategory.FIRESTORE_PERSONAL, VoltActionVerificationPolicy.categoryFor("clear_volt_history"))
        assertEquals(VoltSyncCategory.NAVIGATION_ONLY, VoltActionVerificationPolicy.categoryFor("navigate_to_screen"))
        assertEquals(VoltSyncCategory.NAVIGATION_ONLY, VoltActionVerificationPolicy.categoryFor("query_path_summary"))
        assertEquals(VoltSyncCategory.FIRESTORE_COLLAB, VoltActionVerificationPolicy.categoryFor("create_challenge_from_template"))
        assertEquals(VoltSyncCategory.FIRESTORE_COLLAB, VoltActionVerificationPolicy.categoryFor("add_smartmark_submission"))
        assertEquals(VoltSyncCategory.FIRESTORE_COLLAB, VoltActionVerificationPolicy.categoryFor("attach_smartmark_file_metadata"))

        assertEquals("add_smartmark_submission", VoltActionCatalog.canonicalize("submit_smartmark"))
        assertEquals("add_smartmark_submission", VoltActionCatalog.canonicalize("create_smartmark_submission"))
        assertEquals("attach_smartmark_file_metadata", VoltActionCatalog.canonicalize("attach_smartmark_file"))
        assertEquals("clear_volt_history", VoltActionCatalog.canonicalize("clear_chat_history"))
        assertEquals("clear_volt_history", VoltActionCatalog.canonicalize("clear_conversation"))
        assertEquals("navigate_to_screen", VoltActionCatalog.canonicalize("open_screen"))
        assertEquals("navigate_to_screen", VoltActionCatalog.canonicalize("go_to_screen"))
        assertEquals("navigate_to_screen", VoltActionCatalog.canonicalize("open_tab"))
        assertEquals("query_path_summary", VoltActionCatalog.canonicalize("get_summary"))
        assertEquals("query_path_summary", VoltActionCatalog.canonicalize("read_summary"))
        assertEquals("create_challenge_from_template", VoltActionCatalog.canonicalize("launch_challenge_template"))
        assertEquals("create_challenge_from_template", VoltActionCatalog.canonicalize("start_challenge_template"))
    }

    @Test
    fun `clear_volt_history clears messages without quota and warns in preview`() = runBlocking {
        val action = VoltPendingAction(
            id = "act_clr",
            actionType = "clear_volt_history",
            summary = "Clear history",
            paramsJson = "{}",
            consumesQuota = false,
            sensitive = true,
        )
        val snap = PathAppSnapshot(
            currentUser = studentUser(),
            settings = UserSettings(language = AppLanguage.EN),
            voltMessages = listOf(
                VoltMessage(id = "m1", role = "user", content = "Hi"),
                VoltMessage(id = "m2", role = "assistant", content = "Ready", pendingAction = action),
            ),
        )
        val preview = VoltActionPreviewBuilder.build(action, snap, AppLanguage.EN)
        assertTrue(preview.canConfirm)
        assertTrue(preview.sensitive)
        assertFalse(preview.consumesQuota)
        assertTrue(preview.consequences.any { it.contains("permanently cleared", ignoreCase = true) })

        val repo = newRepo("clr_repo", snap)
        val res = repo.confirmVoltPendingActionWithOutcome("m2")
        assertTrue(res is PathResult.Success)
        val out = (res as PathResult.Success).value
        assertFalse(out.consumesQuota)
        assertTrue(out.localVerified)
        assertEquals(0, repo.snapshot.value.voltMessages.size)
        assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
    }

    @Test
    fun `navigate_to_screen and query_path_summary are read-only, free, localized, and role-scoped`() = runBlocking {
        val snap = PathAppSnapshot(
            currentUser = studentUser(lang = AppLanguage.AR),
            settings = UserSettings(language = AppLanguage.AR),
            tasks = listOf(PlannerTask(id = "t1", userId = "uid_stu_1", title = "Read", durationMinutes = 60, scheduledDate = "2026-12-26")),
            notifications = listOf(NotificationItem(id = "n1", userId = "uid_stu_1", type = "alert", title = "Alert", body = "Check", read = false)),
            classrooms = listOf(sampleClassroom()),
        )
        val repo = newRepo("nav_query_repo", snap)
        val executor = VoltActionExecutor()

        val navOk = executor.execute(
            VoltPendingAction("a1", "navigate_to_screen", "Open planner", """{"destination":"planner"}"""),
            snap, repo, "2026-12-26",
        )
        assertTrue(navOk is PathResult.Success)
        val navVal = (navOk as PathResult.Success).value
        assertEquals(VoltNavigationTargets.screenTarget("planner"), navVal.navigationTarget)
        assertFalse(navVal.consumesQuota)
        assertEquals(VoltSyncStatus.NOT_APPLICABLE, navVal.syncStatusOverride)

        val navDenied = executor.execute(
            VoltPendingAction("a2", "navigate_to_screen", "Open SmartMark", """{"destination":"smartmark"}"""),
            snap, repo, "2026-12-26",
        )
        assertTrue(navDenied is PathResult.Error)

        val navDeactivateBlocked = executor.execute(
            VoltPendingAction("a3", "navigate_to_screen", "Bypass lock", """{"destination":"lock_deactivate"}"""),
            snap, repo, "2026-12-26",
        )
        assertTrue(navDeactivateBlocked is PathResult.Error)

        val queryAr = executor.execute(
            VoltPendingAction("a4", "query_path_summary", "Summary", """{"topic":"tasks"}"""),
            snap, repo, "2026-12-26",
        )
        assertTrue(queryAr is PathResult.Success)
        val queryVal = (queryAr as PathResult.Success).value
        assertFalse(queryVal.consumesQuota)
        assertEquals(VoltSyncStatus.NOT_APPLICABLE, queryVal.syncStatusOverride)
        assertTrue(queryVal.message.contains("المهام"))

        val queryFrDenied = executor.execute(
            VoltPendingAction("a5", "query_path_summary", "Summary", """{"topic":"pending_grading"}"""),
            snap, repo, "2026-12-26",
        )
        assertTrue(queryFrDenied is PathResult.Error)

        val previewParentBad = VoltActionPreviewBuilder.build(
            VoltPendingAction("a6", "navigate_to_screen", "Open planner", """{"destination":"planner"}"""),
            snap.copy(currentUser = parentUser()),
            AppLanguage.FR,
        )
        assertFalse(previewParentBad.canConfirm)
    }

    @Test
    fun `create_challenge_from_template resolves real template, rejects ambiguity, and exposes templates to student context`() = runBlocking {
        val snap = PathAppSnapshot(
            currentUser = studentUser(),
            settings = UserSettings(language = AppLanguage.EN),
        )
        val ctx = VoltContextBuilder.buildContextJson(snap)
        assertTrue(ctx.contains("challengeTemplates"))
        assertTrue(ctx.contains("tpl_week_7"))

        val repo = newRepo("tpl_repo", snap)
        val executor = VoltActionExecutor()

        // Ambiguous match ("Day" matches 1-Day Charge, 3-Day Focus, 7-Day Summit, 14-Day Builder, 30-Day Mastery)
        val ambPreview = VoltActionPreviewBuilder.build(
            VoltPendingAction("p1", "create_challenge_from_template", "Start", """{"templateTitle":"Day"}"""),
            snap,
            AppLanguage.EN,
        )
        assertFalse(ambPreview.canConfirm)
        assertTrue(ambPreview.isAmbiguous)

        val res = executor.execute(
            VoltPendingAction("c1", "create_challenge_from_template", "Start", """{"templateId":"tpl_week_7","title":"Exam Week Sprint"}"""),
            snap, repo, "2026-12-26",
        )
        assertTrue(res is PathResult.Success)
        val created = repo.snapshot.value.challenges.single()
        assertEquals("Exam Week Sprint", created.title)
        assertEquals("1v1v1", created.format)
        assertEquals(7, created.durationDays)
    }

    @Test
    fun `attachSmartMarkFile enforces teacher role, assignment ownership, safe filenames, and size limits`() = runBlocking {
        val assignment = sampleAssignment(teacherId = "uid_tch_owner")
        val cls = sampleClassroom(teacherId = "uid_tch_owner")

        val studentRepo = newRepo(
            "sm_stu",
            PathAppSnapshot(currentUser = studentUser(), classrooms = listOf(cls), smartMarkAssignments = listOf(assignment)),
        )
        val stuAttempt = studentRepo.attachSmartMarkFile("sma_1", "mark_scheme", "rubric.pdf", "application/pdf", 1024)
        assertTrue(stuAttempt is PathResult.Error)

        val otherTeacherRepo = newRepo(
            "sm_other_tch",
            PathAppSnapshot(currentUser = teacherUser("uid_tch_other"), classrooms = listOf(cls), smartMarkAssignments = listOf(assignment)),
        )
        val otherAttempt = otherTeacherRepo.attachSmartMarkFile("sma_1", "mark_scheme", "rubric.pdf", "application/pdf", 1024)
        assertTrue(otherAttempt is PathResult.Error)

        val ownerRepo = newRepo(
            "sm_owner_tch",
            PathAppSnapshot(currentUser = teacherUser("uid_tch_owner"), classrooms = listOf(cls), smartMarkAssignments = listOf(assignment)),
        )
        val urlAttempt = ownerRepo.attachSmartMarkFile("sma_1", "mark_scheme", "https://evil.example/rubric.pdf", "application/pdf", 1024)
        assertTrue(urlAttempt is PathResult.Error)

        val travAttempt = ownerRepo.attachSmartMarkFile("sma_1", "mark_scheme", "../rubric.pdf", "application/pdf", 1024)
        assertTrue(travAttempt is PathResult.Error)

        val badExtAttempt = ownerRepo.attachSmartMarkFile("sma_1", "mark_scheme", "script.exe", "application/octet-stream", 1024)
        assertTrue(badExtAttempt is PathResult.Error)

        val okRes = ownerRepo.attachSmartMarkFile("sma_1", "mark_scheme", "rubric.pdf", "application/pdf", 2048)
        assertTrue(okRes is PathResult.Success)
        assertEquals(1, ownerRepo.snapshot.value.smartMarkFiles.size)

        val executor = VoltActionExecutor()
        val voltRes = executor.execute(
            VoltPendingAction(
                "sm_f1",
                "attach_smartmark_file_metadata",
                "Attach rubric metadata",
                """{"assignmentId":"sma_1","role":"rubric","fileName":"grading_guide.docx","mimeType":"application/vnd.openxmlformats-officedocument.wordprocessingml.document","sizeBytes":4096}""",
            ),
            ownerRepo.snapshot.value,
            ownerRepo,
            "2026-12-26",
        )
        assertTrue(voltRes is PathResult.Success)
        assertTrue((voltRes as PathResult.Success).value.message.contains("No binary file was uploaded"))
        assertEquals(2, ownerRepo.snapshot.value.smartMarkFiles.size)

        val preview = VoltActionPreviewBuilder.build(
            VoltPendingAction(
                "sm_f2",
                "attach_smartmark_file_metadata",
                "Attach rubric",
                """{"assignmentId":"sma_1","role":"rubric","fileName":"rubric.pdf","sizeBytes":2048}""",
            ),
            ownerRepo.snapshot.value,
            AppLanguage.EN,
        )
        assertTrue(preview.canConfirm)
        assertTrue(preview.consequences.any { it.contains("no binary file is uploaded", ignoreCase = true) })
    }

    @Test
    fun `add_smartmark_submission validates real classroom membership and rejects placeholder ids`() = runBlocking {
        val cls = sampleClassroom()
        val assignment = sampleAssignment()

        val stuSnap = PathAppSnapshot(
            currentUser = studentUser("uid_stu_1"),
            classrooms = listOf(cls),
            smartMarkAssignments = listOf(assignment),
        )
        val stuRepo = newRepo("sms_stu", stuSnap)
        val executor = VoltActionExecutor()

        val badSelf = executor.execute(
            VoltPendingAction("s0", "add_smartmark_submission", "Submit", """{"assignmentId":"sma_1","studentId":"uid_other"}"""),
            stuSnap, stuRepo, "2026-12-26",
        )
        assertTrue(badSelf is PathResult.Error)

        val badUrl = executor.execute(
            VoltPendingAction("s1", "add_smartmark_submission", "Submit", """{"assignmentId":"sma_1","fileName":"https://cdn.fake/work.pdf"}"""),
            stuSnap, stuRepo, "2026-12-26",
        )
        assertTrue(badUrl is PathResult.Error)

        val okSelf = executor.execute(
            VoltPendingAction("s2", "add_smartmark_submission", "Submit", """{"assignmentId":"sma_1","fileName":"sara_quiz.pdf"}"""),
            stuSnap, stuRepo, "2026-12-26",
        )
        assertTrue(okSelf is PathResult.Success)
        assertEquals(1, stuRepo.snapshot.value.smartMarkAssignments.single().submissions.size)

        val tchSnap = PathAppSnapshot(
            currentUser = teacherUser("uid_tch_1"),
            classrooms = listOf(cls),
            smartMarkAssignments = listOf(assignment),
        )
        val tchRepo = newRepo("sms_tch", tchSnap)

        val fakeStu = executor.execute(
            VoltPendingAction("t1", "add_smartmark_submission", "Submit", """{"assignmentId":"sma_1","studentId":"stu_fake"}"""),
            tchSnap, tchRepo, "2026-12-26",
        )
        assertTrue(fakeStu is PathResult.Error)

        val okTch = executor.execute(
            VoltPendingAction("t2", "add_smartmark_submission", "Submit", """{"assignmentId":"sma_1","studentName":"Sara Nour","fileName":"scan_1.jpg"}"""),
            tchSnap, tchRepo, "2026-12-26",
        )
        assertTrue(okTch is PathResult.Success)
        assertEquals(1, tchRepo.snapshot.value.smartMarkAssignments.single().submissions.size)
    }

    @Test
    fun `send_classroom_message and create_homework preserve safe attachmentName metadata and reject URLs`() = runBlocking {
        val cls = sampleClassroom()
        val tchSnap = PathAppSnapshot(currentUser = teacherUser("uid_tch_1"), classrooms = listOf(cls))
        val repo = newRepo("att_repo", tchSnap)
        val executor = VoltActionExecutor()

        val badMsg = executor.execute(
            VoltPendingAction("m1", "send_classroom_message", "Msg", """{"classroomId":"cls_math","attachmentName":"https://evil.example/a.pdf"}"""),
            tchSnap, repo, "2026-12-26",
        )
        assertTrue(badMsg is PathResult.Error)

        val okMsg = executor.execute(
            VoltPendingAction("m2", "send_classroom_message", "Msg", """{"classroomId":"cls_math","attachmentName":"notes_ch3.pdf"}"""),
            tchSnap, repo, "2026-12-26",
        )
        assertTrue(okMsg is PathResult.Success)
        assertEquals("notes_ch3.pdf", repo.snapshot.value.classrooms.single().messages.single().attachmentName)

        val badHw = executor.execute(
            VoltPendingAction("h1", "create_homework", "HW", """{"classroomId":"cls_math","title":"HW 1","attachmentName":"../bad.pdf"}"""),
            repo.snapshot.value, repo, "2026-12-26",
        )
        assertTrue(badHw is PathResult.Error)

        val okHw = executor.execute(
            VoltPendingAction("h2", "create_homework", "HW", """{"classroomId":"cls_math","title":"HW 1","attachmentName":"worksheet_1.docx"}"""),
            repo.snapshot.value, repo, "2026-12-26",
        )
        assertTrue(okHw is PathResult.Success)
        assertEquals("worksheet_1.docx", repo.snapshot.value.classrooms.single().homework.single().attachmentName)
    }

    @Test
    fun `cancel leaves state untouched and broker failure blocks quota-consuming action without mutating state`() = runBlocking {
        val action = VoltPendingAction(
            id = "act_tpl_cancel",
            actionType = "create_challenge_from_template",
            summary = "Start 7-day challenge",
            paramsJson = """{"templateId":"tpl_week_7"}""",
            consumesQuota = true,
        )
        val snap = PathAppSnapshot(
            currentUser = studentUser(),
            voltMessages = listOf(VoltMessage(id = "msg_c", role = "assistant", content = "Ready", pendingAction = action)),
        )
        val repo = newRepo("cancel_repo", snap)
        repo.cancelVoltPendingAction("msg_c")
        assertTrue(repo.snapshot.value.challenges.isEmpty())
        assertNull(repo.snapshot.value.voltMessages.single().pendingAction)

        val (server, url) = startMockBroker { _, _ -> 429 to """{"error":"quota_exceeded","message":"Limit reached"}""" }
        try {
            val dir = tempFolder.newFolder("quota_fail_repo")
            val store = LocalPathStore(dir)
            val qSnap = PathAppSnapshot(
                currentUser = studentUser(),
                voltMessages = listOf(VoltMessage(id = "msg_q", role = "assistant", content = "Ready", pendingAction = action.copy(id = "act_q"))),
            )
            store.save(qSnap)
            val qRepo = DefaultPathRepository(
                store = store,
                remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
                brokerClient = PathAuthBrokerClient(baseUrl = url),
                firebaseIdTokenProvider = { "valid_token" },
                activeFirebaseUidProvider = { "uid_stu_1" },
                networkAvailableProvider = { true },
            )
            qRepo.hydrate()
            val res = qRepo.confirmVoltPendingActionWithOutcome("msg_q")
            assertTrue(res is PathResult.Error)
            assertTrue(qRepo.snapshot.value.challenges.isEmpty())
        } finally {
            server.stop(0)
        }
    }
}
