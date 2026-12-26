package com.path.app

import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.firebase.PathCloudSyncBridge
import com.path.app.data.local.LocalPathStore
import com.path.app.data.local.MutationReplayOutcome
import com.path.app.data.local.PathSyncOutbox
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.data.repository.VoltActionCatalog
import com.path.app.data.repository.VoltActionExecutor
import com.path.app.data.repository.VoltActionVerificationPolicy
import com.path.app.data.repository.VoltSyncCategory
import com.path.app.data.repository.VoltSyncCollector
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.BackupRecord
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import com.path.app.domain.model.UserProfile
import com.path.app.domain.model.UserRole
import com.path.app.domain.model.UserSettings
import com.path.app.domain.model.VoltMessage
import com.path.app.domain.model.VoltPendingAction
import com.path.app.domain.model.VoltSyncStatus
import com.path.app.domain.repository.PathResult
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger

class Stage2DVerificationAndSyncTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun startMockServer(
        handler: (path: String, body: String) -> Pair<Int, String>,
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

    private fun baseSnapshot(
        action: VoltPendingAction,
        language: AppLanguage = AppLanguage.EN,
        tasks: List<PlannerTask> = emptyList(),
        backups: List<BackupRecord> = emptyList(),
    ): PathAppSnapshot = PathAppSnapshot(
        currentUser = UserProfile(
            id = "usr_1",
            username = "sara",
            email = "sara@example.com",
            fullName = "Sara Nour",
            role = UserRole.STUDENT,
            onboardingCompleted = true,
            language = language,
        ),
        settings = UserSettings(language = language),
        tasks = tasks,
        backups = backups,
        voltMessages = listOf(
            VoltMessage(
                id = "msg_1",
                role = "assistant",
                content = "Prepared action",
                pendingAction = action,
            ),
        ),
    )

    private fun newRepo(
        name: String,
        initial: PathAppSnapshot,
        baseUrl: String,
        online: () -> Boolean = { true },
        hasSession: Boolean = true,
        tokenProvider: suspend () -> String? = { if (hasSession) "fake_fb_token" else null },
    ): Pair<LocalPathStore, DefaultPathRepository> {
        val dir = tempFolder.newFolder(name)
        val store = LocalPathStore(dir)
        runBlocking { store.save(initial) }
        val repo = DefaultPathRepository(
            store = store,
            remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = baseUrl),
            firebaseIdTokenProvider = tokenProvider,
            activeFirebaseUidProvider = { if (hasSession) "usr_1" else null },
            networkAvailableProvider = online,
        )
        return store to repo
    }

    @Test
    fun `verification policy covers all 71 canonical actions with exact parity`() {
        assertEquals(71, VoltActionCatalog.specs.size)
        assertEquals(71, VoltActionVerificationPolicy.categories.size)
        assertEquals(VoltActionCatalog.specs.keys, VoltActionVerificationPolicy.categories.keys)

        assertEquals(VoltSyncCategory.NAVIGATION_ONLY, VoltActionVerificationPolicy.categoryFor("open_path_lock_deactivate"))
        assertEquals(VoltSyncCategory.NAVIGATION_ONLY, VoltActionVerificationPolicy.categoryFor("open_path_lock_permissions"))
        assertEquals(VoltSyncCategory.LOCAL_DEVICE, VoltActionVerificationPolicy.categoryFor("verify_backup"))
        assertEquals(VoltSyncCategory.SYNC_COMMAND, VoltActionVerificationPolicy.categoryFor("sync_now"))
        assertEquals(VoltSyncCategory.BROKER_BACKED, VoltActionVerificationPolicy.categoryFor("generate_weekly_parent_report"))
        assertEquals(VoltSyncCategory.FIRESTORE_PERSONAL, VoltActionVerificationPolicy.categoryFor("create_task"))
        assertEquals(VoltSyncCategory.FIRESTORE_COLLAB, VoltActionVerificationPolicy.categoryFor("create_classroom"))
    }

    @Test
    fun `resolveSyncStatus derives honest sync states strictly from evidence`() {
        val okCollector = VoltSyncCollector().apply { recordSuccess() }
        val pendingCollector = VoltSyncCollector().apply {
            recordSuccess()
            recordQueuedOffline("network timeout")
        }
        val failedCollector = VoltSyncCollector().apply {
            recordSuccess()
            recordQueuedOffline("transient error")
            recordPermanentFailure("PERMISSION_DENIED")
        }
        val emptyCollector = VoltSyncCollector()

        // Never SYNCED without confirmed remote write
        assertEquals(
            VoltSyncStatus.LOCAL_ONLY,
            VoltActionVerificationPolicy.resolveSyncStatus("create_task", true, hasCloudSession = true, emptyCollector.snapshot()),
        )
        assertEquals(
            VoltSyncStatus.LOCAL_ONLY,
            VoltActionVerificationPolicy.resolveSyncStatus("create_task", true, hasCloudSession = false, okCollector.snapshot()),
        )
        // Confirmed write with cloud session -> SYNCED
        assertEquals(
            VoltSyncStatus.SYNCED,
            VoltActionVerificationPolicy.resolveSyncStatus("create_task", true, hasCloudSession = true, okCollector.snapshot()),
        )
        // Offline / retryable failure dominates success -> SYNC_PENDING
        assertEquals(
            VoltSyncStatus.SYNC_PENDING,
            VoltActionVerificationPolicy.resolveSyncStatus("create_task", true, hasCloudSession = true, pendingCollector.snapshot()),
        )
        // Permanent rejection dominates retryable and success -> SYNC_FAILED
        assertEquals(
            VoltSyncStatus.SYNC_FAILED,
            VoltActionVerificationPolicy.resolveSyncStatus("create_task", true, hasCloudSession = true, failedCollector.snapshot()),
        )
        // Unverified local state overrides everything -> VERIFICATION_PENDING
        assertEquals(
            VoltSyncStatus.VERIFICATION_PENDING,
            VoltActionVerificationPolicy.resolveSyncStatus(
                "create_task",
                localVerified = false,
                hasCloudSession = true,
                snapshot = okCollector.snapshot(),
                overrideStatus = VoltSyncStatus.SYNCED,
            ),
        )
        // Navigation-only actions report NOT_APPLICABLE
        assertEquals(
            VoltSyncStatus.NOT_APPLICABLE,
            VoltActionVerificationPolicy.resolveSyncStatus("open_path_lock_deactivate", true, hasCloudSession = true, emptyCollector.snapshot()),
        )
    }

    @Test
    fun `outbox flags Firestore permission denials as permanent failures without spinning retries`() = runBlocking {
        val permErr = PathResult.Error("PERMISSION_DENIED: Missing or insufficient permissions.", isOffline = false)
        val offlineErr = PathResult.Error("Network unavailable", isOffline = true)

        assertEquals(MutationReplayOutcome.PERMANENT_FAILURE, PathCloudSyncBridge.classifyResult(permErr))
        assertEquals(MutationReplayOutcome.RETRYABLE_FAILURE, PathCloudSyncBridge.classifyResult(offlineErr))

        val outbox = PathSyncOutbox(tempFolder.newFolder("outbox_stage2d"))
        val permItem = outbox.enqueue(
            ownerUid = "usr_1",
            entityType = "task",
            entityId = "t_perm",
            action = "upsert",
            lastError = permErr.message,
            permanentFailure = true,
        )
        assertTrue(permItem.permanentFailure)
        assertEquals(1, permItem.attempts)

        val retryItem = outbox.enqueue(
            ownerUid = "usr_1",
            entityType = "task",
            entityId = "t_retry",
            action = "upsert",
            lastError = offlineErr.message,
            permanentFailure = false,
        )
        assertFalse(retryItem.permanentFailure)
        assertEquals(0, retryItem.attempts)

        // Pending count excludes permanent failures so UI doesn't claim they will auto-retry
        assertEquals(1, outbox.pendingCount("usr_1"))

        val replayed = mutableListOf<String>()
        val report = outbox.flush("usr_1", force = true) { mut ->
            replayed += mut.entityId
            MutationReplayOutcome.SUCCESS
        }
        assertEquals(listOf("t_retry"), replayed)
        assertEquals(1, report.succeeded)
        assertEquals(0, report.remaining)
    }

    @Test
    fun `verify_backup returning false fails honestly and charges zero quota`() = runBlocking {
        var completeBody: String? = null
        val (server, url) = startMockServer { path, body ->
            when (path) {
                "/api/volt/actions/confirm" ->
                    200 to """{"ok":true,"actionId":"vact_bk1111111111111111111111","actionType":"verify_backup","paramsJson":"{\"backupId\":\"bk_bad\"}","payloadHash":"${"1".repeat(64)}","consumesQuota":true,"sensitive":false,"status":"executing","executionToken":"vexec_bk","quotaDate":"2026-12-26","executionLeaseExpiresAtMs":9999999999999,"expiresAtMs":9999999999999}"""
                "/api/volt/actions/complete" -> {
                    completeBody = body
                    200 to """{"ok":true,"alreadyCompleted":false,"actionId":"vact_bk1111111111111111111111","status":"failed","quotaConsumed":false,"date":"2026-12-26","countUsed":0,"limit":10,"quotaEventId":null,"syncStatus":"local_only","localVerified":false,"cloudVerified":false}"""
                }
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val badBackup = BackupRecord(
                id = "bk_bad",
                fileName = "missing_backup.json",
                sha256 = "deadbeef",
                sizeBytes = 128L,
                itemCount = 1,
                createdAt = 100L,
            )
            val action = VoltPendingAction(
                id = "vact_bk1111111111111111111111",
                actionType = "verify_backup",
                summary = "Verify missing backup",
                paramsJson = """{"backupId":"bk_bad"}""",
                consumesQuota = true,
                payloadHash = "1".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (_, repo) = newRepo("verify_backup_fail", baseSnapshot(action, backups = listOf(badBackup)), url)
            repo.hydrate()

            val res = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(res is PathResult.Error)
            assertNotNull(completeBody)
            val sent = Json.parseToJsonElement(completeBody!!).jsonObject
            assertEquals("failed", sent["outcome"]?.jsonPrimitive?.content)
            assertEquals(false, sent["localVerified"]?.jsonPrimitive?.booleanOrNull)
            assertEquals(false, sent["cloudVerified"]?.jsonPrimitive?.booleanOrNull)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
            assertFalse(repo.snapshot.value.voltMessages.single().pendingAction!!.confirmed)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `server-managed confirm sends honest local_only verification flags when no Firestore write occurred`() = runBlocking {
        var sentCompleteJson: String? = null
        val confirmCalls = AtomicInteger(0)
        val (server, url) = startMockServer { path, body ->
            when (path) {
                "/api/volt/actions/confirm" -> {
                    confirmCalls.incrementAndGet()
                    200 to """{"ok":true,"actionId":"vact_sync11111111111111111111","actionType":"create_task","paramsJson":"{\"title\":\"Honest Sync Task\"}","payloadHash":"${"2".repeat(64)}","consumesQuota":true,"sensitive":false,"status":"executing","executionToken":"vexec_s1","quotaDate":"2026-12-26","executionLeaseExpiresAtMs":9999999999999,"expiresAtMs":9999999999999}"""
                }
                "/api/volt/actions/complete" -> {
                    sentCompleteJson = body
                    200 to """{"ok":true,"alreadyCompleted":false,"actionId":"vact_sync11111111111111111111","status":"succeeded","quotaConsumed":true,"date":"2026-12-26","countUsed":1,"limit":10,"quotaEventId":"vact_sync11111111111111111111","syncStatus":"local_only","localVerified":true,"cloudVerified":false}"""
                }
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_sync11111111111111111111",
                actionType = "create_task",
                summary = "Create Honest Sync Task",
                paramsJson = """{"title":"Honest Sync Task"}""",
                consumesQuota = true,
                payloadHash = "2".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (_, repo) = newRepo("honest_local_only", baseSnapshot(action), url)
            repo.hydrate()

            val res = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(res is PathResult.Success)
            val outcome = (res as PathResult.Success).value
            assertEquals(VoltSyncStatus.LOCAL_ONLY, outcome.syncStatus)
            assertTrue(outcome.localVerified)
            assertFalse(outcome.cloudVerified)
            assertTrue(outcome.message.contains("Verified locally", ignoreCase = true))

            val sent = Json.parseToJsonElement(sentCompleteJson!!).jsonObject
            assertEquals("succeeded", sent["outcome"]?.jsonPrimitive?.content)
            assertEquals("local_only", sent["syncStatus"]?.jsonPrimitive?.content)
            assertEquals(true, sent["localVerified"]?.jsonPrimitive?.booleanOrNull)
            assertEquals(false, sent["cloudVerified"]?.jsonPrimitive?.booleanOrNull)

            // Duplicate confirmation rejected with no extra server hit or duplicate task
            val dup = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(dup is PathResult.Error)
            assertEquals(1, confirmCalls.get())
            assertEquals(1, repo.snapshot.value.tasks.size)
            assertEquals(1, repo.snapshot.value.voltActionsUsedToday)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `lost completion response blocks replay and reconcile restores server sync metadata without re-executing`() = runBlocking {
        val confirmCalls = AtomicInteger(0)
        val (server, url) = startMockServer { path, _ ->
            when (path) {
                "/api/volt/actions/confirm" -> {
                    confirmCalls.incrementAndGet()
                    200 to """{"ok":true,"actionId":"vact_rec111111111111111111111","actionType":"create_task","paramsJson":"{\"title\":\"Recovered Task\"}","payloadHash":"${"3".repeat(64)}","consumesQuota":true,"sensitive":false,"status":"executing","executionToken":"vexec_r1","quotaDate":"2026-12-26","executionLeaseExpiresAtMs":9999999999999,"expiresAtMs":9999999999999}"""
                }
                "/api/volt/actions/complete" ->
                    503 to """{"ok":false,"error":"connection dropped"}"""
                "/api/volt/actions/vact_rec111111111111111111111" ->
                    200 to """{"ok":true,"action":{"actionId":"vact_rec111111111111111111111","actionType":"create_task","status":"succeeded","payloadHash":"${"3".repeat(64)}","consumesQuota":true,"sensitive":false,"expiresAtMs":9999999999999,"createdAtMs":1,"updatedAtMs":2,"quotaConsumed":true,"quotaDate":"2026-12-26","countUsedAfter":4,"failureReason":null,"syncStatus":"synced","localVerified":true,"cloudVerified":true}}"""
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_rec111111111111111111111",
                actionType = "create_task",
                summary = "Create Recovered Task",
                paramsJson = """{"title":"Recovered Task"}""",
                consumesQuota = true,
                payloadHash = "3".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (_, repo) = newRepo("lost_complete", baseSnapshot(action), url)
            repo.hydrate()

            val first = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(first is PathResult.Error)
            val afterDrop = repo.snapshot.value.voltMessages.single().pendingAction!!
            assertFalse(afterDrop.confirmed)
            assertEquals("reconciliation_required", afterDrop.serverStatus)
            assertEquals(VoltSyncStatus.RECONCILIATION_REQUIRED, afterDrop.syncStatus)
            assertEquals("vexec_r1", afterDrop.executionToken)

            // Blind retry blocked
            val replay = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(replay is PathResult.Error)
            assertEquals(1, confirmCalls.get())
            assertEquals(1, repo.snapshot.value.tasks.size)

            // Reconcile adopts server truth + verification metadata without re-running task creation
            val rec = repo.reconcileVoltAction("msg_1")
            assertTrue(rec is PathResult.Success)
            val recOutcome = (rec as PathResult.Success).value
            assertEquals(VoltSyncStatus.SYNCED, recOutcome.syncStatus)
            assertTrue(recOutcome.localVerified)
            assertTrue(recOutcome.cloudVerified)
            assertTrue(recOutcome.message.contains("Synced to cloud", ignoreCase = true))

            val afterRec = repo.snapshot.value.voltMessages.single().pendingAction!!
            assertTrue(afterRec.confirmed)
            assertEquals("succeeded", afterRec.serverStatus)
            assertEquals(VoltSyncStatus.SYNCED, afterRec.syncStatus)
            assertTrue(afterRec.cloudVerified)
            assertNull(afterRec.executionToken)
            assertEquals(1, repo.snapshot.value.tasks.size)
            assertEquals(4, repo.snapshot.value.voltActionsUsedToday)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `legacy path offline failure on consumeVoltAction marks reconciliation_required and blocks replay`() = runBlocking {
        val consumeCalls = AtomicInteger(0)
        val (server, url) = startMockServer { path, _ ->
            when (path) {
                "/api/volt/quota" ->
                    200 to """{"date":"2026-12-26","countUsed":0,"limit":10}"""
                "/api/volt/consume-action" -> {
                    consumeCalls.incrementAndGet()
                    503 to """{"error":"broker unreachable"}"""
                }
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val legacyAction = VoltPendingAction(
                id = "legacy_act_1",
                actionType = "create_task",
                summary = "Legacy Task",
                paramsJson = """{"title":"Legacy Task"}""",
                consumesQuota = true,
                serverManaged = false,
            )
            val (_, repo) = newRepo("legacy_consume_drop", baseSnapshot(legacyAction), url)
            repo.hydrate()

            val first = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(first is PathResult.Error)
            assertTrue((first as PathResult.Error).isOffline)

            val after = repo.snapshot.value.voltMessages.single().pendingAction!!
            assertFalse(after.confirmed)
            assertEquals("reconciliation_required", after.serverStatus)
            assertEquals(VoltSyncStatus.RECONCILIATION_REQUIRED, after.syncStatus)
            assertTrue(after.localVerified)
            assertFalse(after.cloudVerified)
            assertEquals(1, repo.snapshot.value.tasks.size)
            assertEquals(1, consumeCalls.get())

            // Re-running confirm must NOT duplicate the local task
            val retry = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(retry is PathResult.Error)
            assertEquals(1, repo.snapshot.value.tasks.size)
            assertEquals(1, consumeCalls.get())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `start_planner_day fails when no incomplete task exists and guard-rail navigation reports NOT_APPLICABLE`() = runBlocking {
        val student = UserProfile(id = "u_stu", username = "student", email = "s@path.test", fullName = "Student", role = UserRole.STUDENT)
        val repo = DefaultPathRepository(
            store = LocalPathStore(tempFolder.newFolder("start_day_empty")),
            remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            activeFirebaseUidProvider = { null },
        )
        repo.hydrate()
        val snap = repo.snapshot.value.copy(currentUser = student, tasks = emptyList())
        val exec = VoltActionExecutor()

        val startRes = exec.execute(
            VoltPendingAction("st_1", "start_planner_day", "Start Day", "{}"),
            snap,
            repo,
        )
        assertTrue(startRes is PathResult.Error)

        val navDeact = exec.execute(
            VoltPendingAction("nav_1", "open_path_lock_deactivate", "Deactivate", "{}"),
            snap,
            repo,
        )
        assertTrue(navDeact is PathResult.Success)
        val navVal = (navDeact as PathResult.Success).value
        assertFalse(navVal.consumesQuota)
        assertEquals(VoltSyncStatus.NOT_APPLICABLE, navVal.syncStatusOverride)

        val navPerm = exec.execute(
            VoltPendingAction("nav_2", "open_path_lock_permissions", "Permissions", "{}"),
            snap,
            repo,
        )
        assertTrue(navPerm is PathResult.Success)
        assertEquals(VoltSyncStatus.NOT_APPLICABLE, (navPerm as PathResult.Success).value.syncStatusOverride)
    }

    @Test
    fun `localized sync suffixes cover EN AR FR for every VoltSyncStatus`() {
        val arabicRegex = Regex("[\\u0600-\\u06FF]")
        for (status in VoltSyncStatus.entries) {
            val en = VoltActionVerificationPolicy.localizedSyncSuffix(AppLanguage.EN, status)
            val ar = VoltActionVerificationPolicy.localizedSyncSuffix(AppLanguage.AR, status)
            val fr = VoltActionVerificationPolicy.localizedSyncSuffix(AppLanguage.FR, status)
            if (status == VoltSyncStatus.NOT_APPLICABLE) {
                assertEquals("", en)
                assertEquals("", ar)
                assertEquals("", fr)
            } else {
                assertTrue("Empty EN suffix for $status", en.isNotBlank())
                assertTrue("Missing Arabic script for $status: $ar", arabicRegex.containsMatchIn(ar))
                assertTrue("Empty FR suffix for $status", fr.isNotBlank())
            }
        }
        assertEquals(VoltSyncStatus.SYNCED, VoltSyncStatus.fromWireValue("synced"))
        assertEquals(VoltSyncStatus.RECONCILIATION_REQUIRED, VoltSyncStatus.fromWireValue("reconciliation_required"))
        assertNull(VoltSyncStatus.fromWireValue("unknown_status"))
    }
}
