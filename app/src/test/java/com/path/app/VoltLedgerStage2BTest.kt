package com.path.app

import com.path.app.data.firebase.FirebaseSessionProvider
import com.path.app.data.firebase.FirebaseSessionState
import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import com.path.app.domain.model.UserProfile
import com.path.app.domain.model.UserRole
import com.path.app.domain.model.UserSettings
import com.path.app.domain.model.VoltMessage
import com.path.app.domain.model.VoltPendingAction
import com.path.app.domain.repository.PathResult
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger

class VoltLedgerStage2BTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun startMockServer(handler: (path: String, body: String) -> Pair<Int, String>): Pair<HttpServer, String> {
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
        tokenProvider: suspend () -> String? = { "fake_fb_token" },
    ): Pair<LocalPathStore, DefaultPathRepository> {
        val store = LocalPathStore(tempFolder.newFolder(name))
        runBlocking { store.save(initial) }
        val repo = DefaultPathRepository(
            store = store,
            remote = RenderPathGateway(baseUrl = "http://127.0.0.1:1", voltBaseUrl = "http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = baseUrl),
            firebaseIdTokenProvider = tokenProvider,
            activeFirebaseUidProvider = { "usr_1" },
            networkAvailableProvider = online,
        )
        return store to repo
    }

    @Test
    fun `server-managed confirm executes canonical server params and charges exactly one quota`() = runBlocking {
        val confirmCalls = AtomicInteger(0)
        val completeCalls = AtomicInteger(0)
        val (server, url) = startMockServer { path, _ ->
            when (path) {
                "/api/volt/actions/confirm" -> {
                    confirmCalls.incrementAndGet()
                    200 to """{"ok":true,"actionId":"vact_111111111111111111111111","actionType":"create_task","paramsJson":"{\"title\":\"Server Canonical Title\"}","payloadHash":"${"a".repeat(64)}","consumesQuota":true,"sensitive":false,"status":"executing","executionToken":"vexec_tok1","quotaDate":"2026-12-26","executionLeaseExpiresAtMs":9999999999999,"expiresAtMs":9999999999999}"""
                }
                "/api/volt/actions/complete" -> {
                    completeCalls.incrementAndGet()
                    200 to """{"ok":true,"alreadyCompleted":false,"actionId":"vact_111111111111111111111111","status":"succeeded","quotaConsumed":true,"date":"2026-12-26","countUsed":3,"limit":15,"quotaEventId":"vact_111111111111111111111111"}"""
                }
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_111111111111111111111111",
                actionType = "create_task",
                summary = "Create task Client Title",
                paramsJson = """{"title":"Client Title"}""",
                consumesQuota = true,
                payloadHash = "a".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (_, repo) = newRepo("confirm_ok", baseSnapshot(action), url)
            repo.hydrate()

            val res = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(res is PathResult.Success)
            val outcome = (res as PathResult.Success).value
            assertTrue(outcome.consumesQuota)
            assertEquals(1, confirmCalls.get())
            assertEquals(1, completeCalls.get())

            val snap = repo.snapshot.value
            assertEquals("Server Canonical Title", snap.tasks.single().title)
            assertEquals("2026-12-26", snap.voltActionDate)
            assertEquals(3, snap.voltActionsUsedToday)
            val updated = snap.voltMessages.single().pendingAction!!
            assertTrue(updated.confirmed)
            assertEquals("succeeded", updated.serverStatus)
            assertNull(updated.executionToken)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `network failure during complete marks reconciliation_required and never claims success`() = runBlocking {
        val (server, url) = startMockServer { path, _ ->
            when (path) {
                "/api/volt/actions/confirm" ->
                    200 to """{"ok":true,"actionId":"vact_222222222222222222222222","actionType":"create_task","paramsJson":"{\"title\":\"Uncertain Task\"}","payloadHash":"${"b".repeat(64)}","consumesQuota":true,"sensitive":false,"status":"executing","executionToken":"vexec_tok2","quotaDate":"2026-12-26","executionLeaseExpiresAtMs":9999999999999,"expiresAtMs":9999999999999}"""
                "/api/volt/actions/complete" ->
                    503 to """{"ok":false,"error":"temporary outage"}"""
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_222222222222222222222222",
                actionType = "create_task",
                summary = "Create Uncertain Task",
                paramsJson = """{"title":"Uncertain Task"}""",
                consumesQuota = true,
                payloadHash = "b".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (_, repo) = newRepo("complete_503", baseSnapshot(action), url)
            repo.hydrate()

            val res = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(res is PathResult.Error)
            assertTrue((res as PathResult.Error).isOffline)

            val updated = repo.snapshot.value.voltMessages.single().pendingAction!!
            assertFalse(updated.confirmed)
            assertEquals("reconciliation_required", updated.serverStatus)
            assertEquals("vexec_tok2", updated.executionToken)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `hydrate promotes interrupted executing action to reconciliation_required and blocks blind replay`() = runBlocking {
        val confirmCalls = AtomicInteger(0)
        val (server, url) = startMockServer { path, _ ->
            when (path) {
                "/api/volt/actions/confirm" -> {
                    confirmCalls.incrementAndGet()
                    200 to """{}"""
                }
                "/api/volt/actions/vact_333333333333333333333333" ->
                    200 to """{"ok":true,"action":{"actionId":"vact_333333333333333333333333","actionType":"create_task","status":"failed","payloadHash":"${"c".repeat(64)}","consumesQuota":true,"sensitive":false,"expiresAtMs":9999999999999,"createdAtMs":1,"updatedAtMs":2,"quotaConsumed":false,"quotaDate":"2026-12-26","countUsedAfter":1,"failureReason":"timeout"}}"""
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_333333333333333333333333",
                actionType = "create_task",
                summary = "Interrupted Task",
                paramsJson = """{"title":"Interrupted Task"}""",
                consumesQuota = true,
                payloadHash = "c".repeat(64),
                serverStatus = "executing",
                executionToken = "vexec_old",
                serverManaged = true,
            )
            val (_, repo) = newRepo("hydrate_recovery", baseSnapshot(action), url)
            repo.hydrate()

            assertEquals("reconciliation_required", repo.snapshot.value.voltMessages.single().pendingAction!!.serverStatus)

            val replayRes = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(replayRes is PathResult.Error)
            assertEquals(0, confirmCalls.get())

            val recRes = repo.reconcileVoltAction("msg_1")
            assertTrue(recRes is PathResult.Success)
            val afterRec = repo.snapshot.value.voltMessages.single().pendingAction!!
            assertEquals("failed", afterRec.serverStatus)
            assertFalse(afterRec.confirmed)
            assertNull(afterRec.executionToken)
            assertEquals(0, repo.snapshot.value.tasks.size)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `offline paid modification is blocked before any server request or mutation`() = runBlocking {
        val hits = AtomicInteger(0)
        val (server, url) = startMockServer { _, _ ->
            hits.incrementAndGet()
            200 to """{}"""
        }
        try {
            val action = VoltPendingAction(
                id = "vact_444444444444444444444444",
                actionType = "create_task",
                summary = "Offline Task",
                paramsJson = """{"title":"Offline Task"}""",
                consumesQuota = true,
                payloadHash = "d".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (_, repo) = newRepo("offline_paid", baseSnapshot(action), url, online = { false })
            repo.hydrate()

            val res = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(res is PathResult.Error)
            assertTrue((res as PathResult.Error).isOffline)
            assertEquals(0, hits.get())
            assertEquals(0, repo.snapshot.value.tasks.size)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `cancel calls server ledger and preserves card if server reports executing`() = runBlocking {
        var cancelMode = "executing"
        val (server, url) = startMockServer { path, body ->
            if (path == "/api/volt/actions/cancel") {
                val parsed = Json.parseToJsonElement(body).jsonObject
                assertEquals("vact_555555555555555555555555", parsed["actionId"]?.jsonPrimitive?.content)
                if (cancelMode == "executing") {
                    409 to """{"ok":false,"errorCode":"ACTION_IN_PROGRESS","actionStatus":"executing","error":"Executing"}"""
                } else {
                    200 to """{"ok":true,"alreadyCancelled":false,"actionId":"vact_555555555555555555555555","status":"cancelled","quotaConsumed":false}"""
                }
            } else {
                404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_555555555555555555555555",
                actionType = "create_task",
                summary = "Cancelable Task",
                paramsJson = """{"title":"Cancelable Task"}""",
                consumesQuota = true,
                payloadHash = "e".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (store, repo) = newRepo("cancel_test", baseSnapshot(action), url)
            repo.hydrate()

            repo.cancelVoltPendingAction("msg_1")
            assertEquals("executing", repo.snapshot.value.voltMessages.single().pendingAction?.serverStatus)

            store.save(baseSnapshot(action.copy(serverStatus = "pending")))
            repo.hydrate()
            cancelMode = "allow"
            repo.cancelVoltPendingAction("msg_1")
            assertNull(repo.snapshot.value.voltMessages.single().pendingAction)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `local execution failure calls complete with failed outcome and charges zero quota`() = runBlocking {
        var reportedOutcome: String? = null
        val (server, url) = startMockServer { path, body ->
            when (path) {
                "/api/volt/actions/confirm" ->
                    200 to """{"ok":true,"actionId":"vact_666666666666666666666666","actionType":"delete_task","paramsJson":"{\"taskId\":\"missing_id\"}","payloadHash":"${"f".repeat(64)}","consumesQuota":true,"sensitive":true,"status":"executing","executionToken":"vexec_tok6","quotaDate":"2026-12-26","executionLeaseExpiresAtMs":9999999999999,"expiresAtMs":9999999999999}"""
                "/api/volt/actions/complete" -> {
                    reportedOutcome = Json.parseToJsonElement(body).jsonObject["outcome"]?.jsonPrimitive?.content
                    200 to """{"ok":true,"alreadyCompleted":false,"actionId":"vact_666666666666666666666666","status":"failed","quotaConsumed":false,"date":"2026-12-26","countUsed":0,"limit":15,"quotaEventId":null}"""
                }
                else -> 404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_666666666666666666666666",
                actionType = "delete_task",
                summary = "Delete missing task",
                paramsJson = """{"taskId":"missing_id"}""",
                consumesQuota = true,
                sensitive = true,
                payloadHash = "f".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            // Seed a real task so preview resolves without ambiguity, then confirm with server returning a missing taskId.
            val seedTask = PlannerTask(
                id = "t_existing",
                userId = "usr_1",
                title = "Existing Task",
                subject = "Math",
                scheduledDate = "2026-12-26",
                durationMinutes = 30,
            )
            val (_, repo) = newRepo(
                "exec_fail",
                baseSnapshot(action.copy(paramsJson = """{"taskId":"t_existing"}"""), tasks = listOf(seedTask)),
                url,
            )
            repo.hydrate()

            val res = repo.confirmVoltPendingActionWithOutcome("msg_1")
            assertTrue(res is PathResult.Error)
            assertEquals("failed", reportedOutcome)
            val after = repo.snapshot.value.voltMessages.single().pendingAction!!
            assertEquals("failed", after.serverStatus)
            assertFalse(after.confirmed)
            assertNull(after.executionToken)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `cancelVoltPendingActionWithOutcome surfaces broker errors instead of swallowing and daily limit is 15`() = runBlocking {
        assertEquals(15, com.path.app.domain.model.PathConstants.VOLT_ACTION_DAILY_LIMIT)
        var mode = "server_error"
        val (server, url) = startMockServer { path, _ ->
            if (path == "/api/volt/actions/cancel") {
                when (mode) {
                    "server_error" -> 503 to """{"ok":false,"error":"temporary outage"}"""
                    "ok" -> 200 to """{"ok":true,"alreadyCancelled":false,"actionId":"vact_777777777777777777777777","status":"cancelled","quotaConsumed":false}"""
                    else -> 404 to """{"error":"not found"}"""
                }
            } else {
                404 to """{"error":"not found"}"""
            }
        }
        try {
            val action = VoltPendingAction(
                id = "vact_777777777777777777777777",
                actionType = "create_task",
                summary = "Cancel outcome test",
                paramsJson = """{"title":"Cancel outcome test"}""",
                consumesQuota = true,
                payloadHash = "7".repeat(64),
                serverStatus = "pending",
                serverManaged = true,
            )
            val (_, repoNoToken) = newRepo("cancel_no_token", baseSnapshot(action), url, tokenProvider = { null })
            repoNoToken.hydrate()
            val noTokenRes = repoNoToken.cancelVoltPendingActionWithOutcome("msg_1")
            assertTrue(noTokenRes is PathResult.Error)
            assertEquals("pending", repoNoToken.snapshot.value.voltMessages.single().pendingAction?.serverStatus)

            val (_, repo) = newRepo("cancel_outcome", baseSnapshot(action), url)
            repo.hydrate()
            val errRes = repo.cancelVoltPendingActionWithOutcome("msg_1")
            assertTrue(errRes is PathResult.Error)
            assertTrue((errRes as PathResult.Error).isOffline)
            assertEquals("pending", repo.snapshot.value.voltMessages.single().pendingAction?.serverStatus)

            mode = "ok"
            val okRes = repo.cancelVoltPendingActionWithOutcome("msg_1")
            assertTrue(okRes is PathResult.Success)
            assertNull(repo.snapshot.value.voltMessages.single().pendingAction)
            assertEquals(0, repo.snapshot.value.voltActionsUsedToday)
        } finally {
            server.stop(0)
        }
    }
}
