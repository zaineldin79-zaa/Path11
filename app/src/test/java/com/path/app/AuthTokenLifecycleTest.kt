package com.path.app

import com.path.app.data.local.AuthTokenStore
import com.path.app.data.local.LocalPathStore
import com.path.app.data.local.MobileTokenBundle
import com.path.app.data.remote.MobileRefreshResponse
import com.path.app.data.remote.RemoteAuthResponse
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import com.path.app.domain.model.UserProfile
import com.path.app.domain.model.UserRole
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class AuthTokenLifecycleTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun parseTokenBundle_extractsCompleteBundleAndFallbackToken_andToStringRedactsSecrets() {
        val gateway = RenderPathGateway("https://example.invalid")
        val fullJson = buildJsonObject {
            put("tokenType", "Bearer")
            put("accessToken", "acc_secret_12345")
            put("accessExpiresAt", "2026-12-23T17:15:00Z")
            put("refreshToken", "ref_secret_98765")
            put("refreshExpiresAt", "2027-01-22T17:00:00Z")
            put("familyExpiresAt", "2027-03-23T17:00:00Z")
        }

        val bundle = gateway.parseTokenBundle(fullJson)
        assertNotNull(bundle)
        assertEquals("Bearer", bundle!!.tokenType)
        assertEquals("acc_secret_12345", bundle.accessToken)
        assertEquals("2026-12-23T17:15:00Z", bundle.accessExpiresAt)
        assertEquals("ref_secret_98765", bundle.refreshToken)
        assertEquals("2027-01-22T17:00:00Z", bundle.refreshExpiresAt)
        assertEquals("2027-03-23T17:00:00Z", bundle.familyExpiresAt)

        val printed = bundle.toString()
        assertFalse("toString leaked accessToken", printed.contains("acc_secret_12345"))
        assertFalse("toString leaked refreshToken", printed.contains("ref_secret_98765"))
        assertTrue(printed.contains("***"))

        val legacyJson = buildJsonObject { put("token", "legacy_tok_only") }
        val legacyBundle = gateway.parseTokenBundle(legacyJson)
        assertNotNull(legacyBundle)
        assertEquals("Bearer", legacyBundle!!.tokenType)
        assertEquals("legacy_tok_only", legacyBundle.accessToken)
        assertNull(legacyBundle.refreshToken)

        assertNull(gateway.parseTokenBundle(buildJsonObject { put("accessToken", "   ") }))
    }

    @Test
    fun migrateLegacyAccessToken_verifiesReadBack_rejectsFailure_andNeverOverwritesExisting() {
        val working = InMemoryTokenStore()
        assertFalse(working.migrateLegacyAccessToken("   "))
        assertTrue(working.migrateLegacyAccessToken("legacy_tok_1"))
        assertEquals("legacy_tok_1", working.read()?.accessToken)

        // Newer encrypted bundle must NOT be overwritten by a legacy plaintext token.
        working.save(MobileTokenBundle(accessToken = "new_acc_2", refreshToken = "new_ref_2"))
        assertTrue(working.migrateLegacyAccessToken("legacy_tok_1"))
        assertEquals("new_acc_2", working.read()?.accessToken)
        assertEquals("new_ref_2", working.read()?.refreshToken)

        // Write failure must return false and store nothing.
        val failingSave = InMemoryTokenStore(failSave = true)
        assertFalse(failingSave.migrateLegacyAccessToken("legacy_tok_fail"))
        assertNull(failingSave.read())

        // Corrupt read-back must return false so legacy token is preserved.
        val corruptReadBack = InMemoryTokenStore(corruptReadBack = true)
        assertFalse(corruptReadBack.migrateLegacyAccessToken("legacy_tok_corrupt"))
    }

    @Test
    fun hydrate_migratesLegacyPlaintextToken_stripsDiskOnlyAfterVerifiedSave_preservesUserAndData() = runBlocking {
        val dir = newTempDir()
        try {
            val legacyStore = LocalPathStore(dir)
            val legacyUser = sampleUser("usr_mig", "legacy_student")
            val legacyTask = sampleTask("tsk_1", "Finish algebra homework")
            legacyStore.save(
                PathAppSnapshot(
                    currentUser = legacyUser,
                    sessionToken = "legacy_plain_token_xyz",
                    tasks = listOf(legacyTask),
                )
            )

            val tokenStore = InMemoryTokenStore()
            val repo = DefaultPathRepository(
                store = legacyStore,
                remote = RenderPathGateway("http://127.0.0.1:1"),
                tokenStore = tokenStore,
            )

            repo.hydrate()

            assertEquals("legacy_plain_token_xyz", tokenStore.read()?.accessToken)
            assertNull(repo.snapshot.value.sessionToken)
            assertEquals("legacy_plain_token_xyz", repo.currentAccessToken())
            assertEquals(legacyUser.id, repo.snapshot.value.currentUser?.id)
            assertEquals(listOf(legacyTask), repo.snapshot.value.tasks)

            val rawOnDisk = File(dir, "path_state_v1.json").readText(Charsets.UTF_8)
            assertFalse("Plaintext token remained on disk after verified migration", rawOnDisk.contains("legacy_plain_token_xyz"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun hydrate_whenSecureMigrationFails_preservesPlaintextTokenAndUserData_noSilentLogout() = runBlocking {
        val dir = newTempDir()
        try {
            val legacyStore = LocalPathStore(dir)
            val legacyUser = sampleUser("usr_keep", "safe_student")
            val legacyTask = sampleTask("tsk_keep", "Keep me safe")
            legacyStore.save(
                PathAppSnapshot(
                    currentUser = legacyUser,
                    sessionToken = "legacy_fallback_token_abc",
                    tasks = listOf(legacyTask),
                )
            )

            val failingStore = InMemoryTokenStore(failSave = true)
            val repo = DefaultPathRepository(
                store = legacyStore,
                remote = RenderPathGateway("http://127.0.0.1:1"),
                tokenStore = failingStore,
            )

            repo.hydrate()

            assertEquals("legacy_fallback_token_abc", repo.snapshot.value.sessionToken)
            assertEquals("legacy_fallback_token_abc", repo.currentAccessToken())
            assertEquals(legacyUser.id, repo.snapshot.value.currentUser?.id)
            assertEquals(listOf(legacyTask), repo.snapshot.value.tasks)

            val rawOnDisk = File(dir, "path_state_v1.json").readText(Charsets.UTF_8)
            assertTrue("Legacy plaintext token must stay on disk when migration fails", rawOnDisk.contains("legacy_fallback_token_abc"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun hydrate_whenEncryptedBundleAlreadyExists_doesNotOverwriteWithLegacyToken() = runBlocking {
        val dir = newTempDir()
        try {
            val legacyStore = LocalPathStore(dir)
            legacyStore.save(
                PathAppSnapshot(
                    currentUser = sampleUser("usr_exist", "existing_user"),
                    sessionToken = "stale_legacy_token",
                )
            )

            val tokenStore = InMemoryTokenStore()
            tokenStore.save(MobileTokenBundle(accessToken = "current_encrypted_acc", refreshToken = "current_encrypted_ref"))

            val repo = DefaultPathRepository(
                store = legacyStore,
                remote = RenderPathGateway("http://127.0.0.1:1"),
                tokenStore = tokenStore,
            )
            repo.hydrate()

            assertEquals("current_encrypted_acc", tokenStore.read()?.accessToken)
            assertEquals("current_encrypted_ref", tokenStore.read()?.refreshToken)
            assertNull(repo.snapshot.value.sessionToken)
            val rawOnDisk = File(dir, "path_state_v1.json").readText(Charsets.UTF_8)
            assertFalse(rawOnDisk.contains("stale_legacy_token"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun expiredLegacyAccessTokenWithoutRefreshToken_returns401WithoutClearingUserOrData() = runBlocking {
        val server = MockRefreshServer()
        server.start()
        val dir = newTempDir()
        try {
            val store = LocalPathStore(dir)
            val user = sampleUser("usr_leg", "legacy_exp")
            val task = sampleTask("tsk_leg", "Important notes")
            store.save(PathAppSnapshot(currentUser = user, tasks = listOf(task)))

            val tokenStore = InMemoryTokenStore()
            tokenStore.save(MobileTokenBundle(accessToken = "expired_legacy_only", refreshToken = null))

            val repo = DefaultPathRepository(
                store = store,
                remote = RenderPathGateway(server.baseUrl),
                tokenStore = tokenStore,
            )
            repo.hydrate()

            val res = repo.executeWithAuthRefresh { active ->
                server.gatewayFetchMe(active)
            }

            assertTrue(res is RemoteAuthResponse.Rejected)
            assertEquals(401, (res as RemoteAuthResponse.Rejected).statusCode)
            assertEquals(0, server.refreshCallCount.get())
            assertEquals(user.id, repo.snapshot.value.currentUser?.id)
            assertEquals(listOf(task), repo.snapshot.value.tasks)
        } finally {
            server.stop()
            dir.deleteRecursively()
        }
    }

    @Test
    fun concurrent401s_triggerSingleFlightRefreshOnce_rotateTokens_andAllRequestsSucceed() = runBlocking {
        val server = MockRefreshServer(
            validAccessToken = "acc_rotated_v2",
            expectedRefreshToken = "ref_initial_v1",
            rotatedRefreshToken = "ref_rotated_v2",
            refreshDelayMs = 120L,
        )
        server.start()
        val dir = newTempDir()
        try {
            val store = LocalPathStore(dir)
            val user = sampleUser("usr_sf", "singleflight_user")
            store.save(PathAppSnapshot(currentUser = user))

            val tokenStore = InMemoryTokenStore()
            tokenStore.save(
                MobileTokenBundle(
                    accessToken = "acc_expired_v1",
                    refreshToken = "ref_initial_v1",
                )
            )

            val gateway = RenderPathGateway(server.baseUrl)
            val repo = DefaultPathRepository(store = store, remote = gateway, tokenStore = tokenStore)
            repo.hydrate()

            val results = (1..5).map {
                async {
                    repo.executeWithAuthRefresh { active ->
                        gateway.fetchCurrentUser(active)
                    }
                }
            }.awaitAll()

            assertEquals("Expected exactly 1 refresh call for 5 concurrent 401s", 1, server.refreshCallCount.get())
            assertTrue("All 5 requests should succeed after single-flight rotation", results.all { it is RemoteAuthResponse.Authenticated })
            assertEquals("acc_rotated_v2", tokenStore.read()?.accessToken)
            assertEquals("ref_rotated_v2", tokenStore.read()?.refreshToken)
            assertNull(repo.snapshot.value.sessionToken)
        } finally {
            server.stop()
            dir.deleteRecursively()
        }
    }

    @Test
    fun logout_sendsRefreshTokenEvenWithExpiredAccessToken_thenClearsTokenStoreAndUser() = runBlocking {
        val server = MockRefreshServer()
        server.start()
        val dir = newTempDir()
        try {
            val store = LocalPathStore(dir)
            store.save(PathAppSnapshot(currentUser = sampleUser("usr_out", "logout_user")))

            val tokenStore = InMemoryTokenStore()
            tokenStore.save(
                MobileTokenBundle(
                    accessToken = "expired_acc_tok",
                    refreshToken = "live_ref_tok_to_revoke",
                )
            )

            val repo = DefaultPathRepository(
                store = store,
                remote = RenderPathGateway(server.baseUrl),
                tokenStore = tokenStore,
            )
            repo.hydrate()
            repo.auth.logout()

            assertEquals(1, server.logoutCallCount.get())
            assertEquals("live_ref_tok_to_revoke", server.lastLogoutRefreshToken.get())
            assertEquals("Bearer expired_acc_tok", server.lastLogoutAuthHeader.get())
            assertNull(tokenStore.read())
            assertNull(repo.snapshot.value.sessionToken)
            assertNull(repo.snapshot.value.currentUser)
        } finally {
            server.stop()
            dir.deleteRecursively()
        }
    }

    @Test
    fun refreshRevoked401_clearsTokensWhilePreservingCurrentUserAndLocalTasks() = runBlocking {
        val server = MockRefreshServer(refreshStatusCode = 401)
        server.start()
        val dir = newTempDir()
        try {
            val store = LocalPathStore(dir)
            val user = sampleUser("usr_rev", "revoked_user")
            val task = sampleTask("tsk_rev", "Preserve my local task")
            store.save(PathAppSnapshot(currentUser = user, tasks = listOf(task)))

            val tokenStore = InMemoryTokenStore()
            tokenStore.save(
                MobileTokenBundle(
                    accessToken = "expired_acc_rev",
                    refreshToken = "revoked_ref_secret",
                )
            )

            val gateway = RenderPathGateway(server.baseUrl)
            val repo = DefaultPathRepository(store = store, remote = gateway, tokenStore = tokenStore)
            repo.hydrate()

            val res = repo.executeWithAuthRefresh { active -> gateway.fetchCurrentUser(active) }
            assertTrue(res is RemoteAuthResponse.Rejected)
            assertEquals(401, (res as RemoteAuthResponse.Rejected).statusCode)
            assertFalse("Error message leaked refresh token", res.message.contains("revoked_ref_secret"))

            assertNull("Revoked tokens must be cleared", tokenStore.read())
            assertNull(repo.snapshot.value.sessionToken)
            assertEquals("Local user must be preserved", user.id, repo.snapshot.value.currentUser?.id)
            assertEquals("Local tasks must be preserved", listOf(task), repo.snapshot.value.tasks)
        } finally {
            server.stop()
            dir.deleteRecursively()
        }
    }

    @Test
    fun refreshNetworkErrorOr5xx_preservesExistingTokensUntouched() = runBlocking {
        val server5xx = MockRefreshServer(refreshStatusCode = 503)
        server5xx.start()
        val dir = newTempDir()
        try {
            val store = LocalPathStore(dir)
            val user = sampleUser("usr_5xx", "offline_user")
            store.save(PathAppSnapshot(currentUser = user))

            val tokenStore = InMemoryTokenStore()
            tokenStore.save(MobileTokenBundle(accessToken = "acc_keep_5xx", refreshToken = "ref_keep_5xx"))

            val gateway = RenderPathGateway(server5xx.baseUrl)
            val repo = DefaultPathRepository(store = store, remote = gateway, tokenStore = tokenStore)
            repo.hydrate()

            val res = repo.executeWithAuthRefresh { active -> gateway.fetchCurrentUser(active) }
            assertTrue(res is RemoteAuthResponse.Unreachable)
            assertEquals("acc_keep_5xx", tokenStore.read()?.accessToken)
            assertEquals("ref_keep_5xx", tokenStore.read()?.refreshToken)
            assertEquals(user.id, repo.snapshot.value.currentUser?.id)

            // Also verify direct unreachable server preserves refresh token
            val offlineGateway = RenderPathGateway("http://127.0.0.1:1")
            val offlineRes = offlineGateway.refreshMobileSession("ref_keep_offline")
            assertTrue(offlineRes is MobileRefreshResponse.Unreachable)
            assertFalse((offlineRes as MobileRefreshResponse.Unreachable).reason.contains("ref_keep_offline"))
        } finally {
            server5xx.stop()
            dir.deleteRecursively()
        }
    }

    @Test
    fun localPathStore_loadsPrePhase1ALegacyState_andBackupFileContainsNoTokens() = runBlocking {
        val dir = newTempDir()
        try {
            val legacyJson = """
                {
                  "currentUser": {
                    "id": "usr_old_1",
                    "username": "OldStudent",
                    "email": "old@example.edu",
                    "fullName": "Old Student",
                    "role": "STUDENT"
                  },
                  "sessionToken": "legacy_super_secret_token_999",
                  "unknownLegacyField": {"nested": true},
                  "tasks": [
                    {
                      "id": "t_old_1",
                      "userId": "usr_old_1",
                      "title": "Read chapter 4",
                      "scheduledDate": "2026-12-23",
                      "isRequired": true,
                      "completed": false
                    }
                  ]
                }
            """.trimIndent()
            File(dir, "path_state_v1.json").writeText(legacyJson, Charsets.UTF_8)

            val store = LocalPathStore(dir)
            val loaded = store.load()
            assertEquals("usr_old_1", loaded.currentUser?.id)
            assertEquals("OldStudent", loaded.currentUser?.username)
            assertEquals("legacy_super_secret_token_999", loaded.sessionToken)
            assertEquals(1, loaded.tasks.size)
            assertFalse("Default lock configs should still populate", loaded.pathLock.configs.isEmpty())

            // Even in fallback mode where snapshot.sessionToken is non-null, backups must be token-free.
            val backupRecord = store.createBackupFile(loaded)
            val backupFile = File(dir, "backups/${backupRecord.fileName}")
            assertTrue(backupFile.exists())
            val backupText = backupFile.readText(Charsets.UTF_8)
            assertFalse("Backup JSON leaked sessionToken!", backupText.contains("legacy_super_secret_token_999"))
            val parsedBackup = json.parseToJsonElement(backupText).jsonObject
            assertTrue(
                parsedBackup["sessionToken"] == null ||
                    parsedBackup["sessionToken"]?.jsonPrimitive?.contentOrNull == null
            )
            assertEquals(1, json.decodeFromString<PathAppSnapshot>(backupText).tasks.size)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun gatewayErrorMessages_redactEchoedTokens() = runBlocking {
        val server = MockRefreshServer(echoTokenInError = true)
        server.start()
        try {
            val gateway = RenderPathGateway(server.baseUrl)
            val meRes = gateway.fetchCurrentUser("echoed_access_secret_42")
            assertTrue(meRes is RemoteAuthResponse.Rejected)
            assertFalse(
                "fetchCurrentUser error leaked access token",
                (meRes as RemoteAuthResponse.Rejected).message.contains("echoed_access_secret_42"),
            )

            val refRes = gateway.refreshMobileSession("echoed_refresh_secret_77")
            assertTrue(refRes is MobileRefreshResponse.Revoked)
            assertFalse(
                "refreshMobileSession error leaked refresh token",
                (refRes as MobileRefreshResponse.Revoked).message.contains("echoed_refresh_secret_77"),
            )
        } finally {
            server.stop()
        }
    }

    private fun newTempDir(): File = Files.createTempDirectory("path_phase1a_test_").toFile()

    private fun sampleUser(id: String, username: String) = UserProfile(
        id = id,
        username = username,
        email = "$username@example.edu",
        fullName = username,
        role = UserRole.STUDENT,
        onboardingCompleted = true,
    )

    private fun sampleTask(id: String, title: String, userId: String = "usr_test") = PlannerTask(
        id = id,
        userId = userId,
        title = title,
        scheduledDate = "2026-12-23",
        isRequired = true,
        completed = false,
    )

    private class InMemoryTokenStore(
        private val failSave: Boolean = false,
        private val corruptReadBack: Boolean = false,
    ) : AuthTokenStore {
        private var stored: MobileTokenBundle? = null

        override fun read(): MobileTokenBundle? {
            val current = stored ?: return null
            return if (corruptReadBack) current.copy(accessToken = "corrupted") else current
        }

        override fun save(bundle: MobileTokenBundle): Boolean {
            if (failSave) return false
            stored = bundle
            return if (corruptReadBack) false else true
        }

        override fun clear(): Boolean {
            stored = null
            return true
        }
    }

    private class MockRefreshServer(
        private val validAccessToken: String = "acc_valid_only",
        private val expectedRefreshToken: String = "ref_valid",
        private val rotatedRefreshToken: String = "ref_rotated",
        private val refreshStatusCode: Int = 200,
        private val refreshDelayMs: Long = 0L,
        private val echoTokenInError: Boolean = false,
    ) {
        private val json = Json { ignoreUnknownKeys = true }
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

        val refreshCallCount = AtomicInteger(0)
        val logoutCallCount = AtomicInteger(0)
        val lastLogoutRefreshToken = AtomicReference<String?>(null)
        val lastLogoutAuthHeader = AtomicReference<String?>(null)

        val baseUrl: String get() = "http://127.0.0.1:${server.address.port}"

        fun start() {
            server.createContext("/api/auth/me") { ex ->
                val auth = ex.requestHeaders.getFirst("Authorization").orEmpty()
                val token = auth.removePrefix("Bearer ").trim()
                if (token == validAccessToken) {
                    sendJson(
                        ex,
                        200,
                        buildJsonObject {
                            put("user", userJson("usr_srv", "server_user"))
                        }.toString(),
                    )
                } else {
                    val msg = if (echoTokenInError) "Invalid token $token" else "Token expired"
                    sendJson(ex, 401, buildJsonObject { put("error", msg) }.toString())
                }
            }

            server.createContext("/api/auth/mobile/refresh") { ex ->
                refreshCallCount.incrementAndGet()
                val body = ex.requestBody.readBytes().toString(StandardCharsets.UTF_8)
                val reqObj = json.parseToJsonElement(body).jsonObject
                val presentedRefresh = reqObj["refreshToken"]?.jsonPrimitive?.contentOrNull.orEmpty()
                if (refreshDelayMs > 0) Thread.sleep(refreshDelayMs)

                when {
                    refreshStatusCode != 200 -> {
                        val msg = if (echoTokenInError) "Revoked $presentedRefresh" else "Session revoked"
                        sendJson(ex, refreshStatusCode, buildJsonObject { put("error", msg) }.toString())
                    }
                    presentedRefresh != expectedRefreshToken -> {
                        sendJson(ex, 401, """{"error":"Refresh token replay detected"}""")
                    }
                    else -> {
                        sendJson(
                            ex,
                            200,
                            buildJsonObject {
                                put("tokenType", "Bearer")
                                put("accessToken", validAccessToken)
                                put("accessExpiresAt", "2026-12-23T18:00:00Z")
                                put("refreshToken", rotatedRefreshToken)
                                put("refreshExpiresAt", "2027-01-22T18:00:00Z")
                                put("familyExpiresAt", "2027-03-23T18:00:00Z")
                                put("user", userJson("usr_srv", "server_user"))
                            }.toString(),
                        )
                    }
                }
            }

            server.createContext("/api/auth/mobile/logout") { ex ->
                logoutCallCount.incrementAndGet()
                lastLogoutAuthHeader.set(ex.requestHeaders.getFirst("Authorization"))
                val body = ex.requestBody.readBytes().toString(StandardCharsets.UTF_8)
                if (body.isNotBlank()) {
                    val reqObj = json.parseToJsonElement(body).jsonObject
                    lastLogoutRefreshToken.set(reqObj["refreshToken"]?.jsonPrimitive?.contentOrNull)
                }
                sendJson(ex, 200, """{"ok":true}""")
            }

            server.start()
        }

        fun stop() = server.stop(0)

        suspend fun gatewayFetchMe(token: String): RemoteAuthResponse =
            RenderPathGateway(baseUrl).fetchCurrentUser(token)

        private fun userJson(id: String, username: String) = buildJsonObject {
            put("id", id)
            put("username", username)
            put("displayName", username)
            put("onboardingCompleted", true)
        }

        private fun sendJson(ex: HttpExchange, code: Int, body: String) {
            val bytes = body.toByteArray(StandardCharsets.UTF_8)
            ex.responseHeaders.add("Content-Type", "application/json; charset=utf-8")
            ex.sendResponseHeaders(code, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
    }
}
