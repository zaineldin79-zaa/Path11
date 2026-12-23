package com.path.app

import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.firebase.PathFirestoreSync
import com.path.app.data.local.AuthTokenStore
import com.path.app.data.local.LocalPathStore
import com.path.app.data.local.MobileTokenBundle
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.repository.PathResult
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

class FirebaseAuthAndSyncTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun sanitizeUsername_enforcesRulesFormat() {
        assertEquals("alexmorgan", PathFirestoreSync.sanitizeUsername("Alex.Morgan!", "uid123"))
        val short = PathFirestoreSync.sanitizeUsername("ab", "UID_998877")
        assertTrue(short.length >= 3 && short.matches(Regex("^[a-z0-9]{3,24}$")))
        val long = PathFirestoreSync.sanitizeUsername("A".repeat(40), "uid1")
        assertEquals(24, long.length)
    }

    @Test
    fun defaultAuthBrokerBase_targetsNewRenderDeployment() {
        assertEquals("https://path11-npen.onrender.com", BuildConfig.PATH_AUTH_BROKER_BASE)
        val defaultClient = PathAuthBrokerClient()
        assertEquals("https://path11-npen.onrender.com", defaultClient.configuredBaseUrl)
        assertTrue(defaultClient.isConfigured)
    }

    @Test
    fun authBrokerClient_requiresHttpsOrLoopback() {
        assertFalse(PathAuthBrokerClient(baseUrl = "").isConfigured)
        assertFalse(PathAuthBrokerClient(baseUrl = "http://example.com").isConfigured)
        assertTrue(PathAuthBrokerClient(baseUrl = "https://auth.example.com").isConfigured)
        assertTrue(PathAuthBrokerClient(baseUrl = "http://127.0.0.1:8787").isConfigured)
        assertTrue(PathAuthBrokerClient(baseUrl = "http://10.0.2.2:8787").isConfigured)
    }

    @Test
    fun authBrokerClient_unconfiguredFailsGracefullyWithoutFakeAuth() = runBlocking {
        val client = PathAuthBrokerClient(baseUrl = "")
        val loginRes = client.login("student1", "secret123")
        assertTrue(loginRes is PathResult.Error && loginRes.isOffline)
        val regRes = client.register("student1", "secret123", "Student One", null)
        assertTrue(regRes is PathResult.Error && regRes.isOffline)
        val resetRes = client.requestPasswordReset("student1")
        assertTrue(resetRes is PathResult.Error && resetRes.isOffline)
    }

    @Test
    fun authBrokerClient_routesAllAuthEndpointsToConfiguredBroker() = runBlocking {
        val seenPaths = Collections.synchronizedList(mutableListOf<String>())
        val seenAuthHeader = Collections.synchronizedList(mutableListOf<String?>())
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { ex ->
            seenPaths += ex.requestURI.path
            seenAuthHeader += ex.requestHeaders.getFirst("Authorization")
            val body = when (ex.requestURI.path) {
                "/auth/register", "/auth/login" ->
                    """{"customToken":"tok-123","user":{"id":"u1","username":"student1","fullName":"Student One","recoveryEmail":"","authProviders":["password"]}}"""
                "/auth/forgot-password" ->
                    """{"ok":true,"message":"Reset instructions sent if configured."}"""
                "/auth/set-password" ->
                    """{"ok":true,"username":"student1","authProviders":["google.com","password"],"hasPassword":true}"""
                else -> """{"error":"unexpected"}"""
            }
            val bytes = body.toByteArray(Charsets.UTF_8)
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val baseUrl = "http://127.0.0.1:${server.address.port}"
            val client = PathAuthBrokerClient(baseUrl = baseUrl)

            val reg = client.register("student1", "Password123!", "Student One", null)
            assertTrue(reg is PathResult.Success)
            val login = client.login("student1", "Password123!")
            assertTrue(login is PathResult.Success)
            val forgot = client.requestPasswordReset("student1")
            assertTrue(forgot is PathResult.Success)
            val setPw = client.setPasswordForCurrentUser("fb-id-token", "student1", "Password123!", null)
            assertTrue(setPw is PathResult.Success)

            assertEquals(
                listOf("/auth/register", "/auth/login", "/auth/forgot-password", "/auth/set-password"),
                seenPaths,
            )
            assertEquals("Bearer fb-id-token", seenAuthHeader[3])
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun repositoryAuth_doesNotFallbackToLegacyBackendWhenBrokerUnavailable() = runBlocking {
        val legacyHits = AtomicInteger(0)
        val legacyServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        legacyServer.createContext("/") { ex ->
            legacyHits.incrementAndGet()
            val bytes = """{"error":"should not be called"}""".toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(500, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        legacyServer.start()

        val unavailableBroker = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        unavailableBroker.createContext("/") { ex ->
            val bytes = "Service Unavailable".toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(503, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        unavailableBroker.start()

        val closedPort = ServerSocket(0).use { it.localPort }

        try {
            val legacyGateway = RenderPathGateway("http://127.0.0.1:${legacyServer.address.port}")
            val repo503 = DefaultPathRepository(
                store = LocalPathStore(tempFolder.newFolder("path_store_503")),
                remote = legacyGateway,
                brokerClient = PathAuthBrokerClient(baseUrl = "http://127.0.0.1:${unavailableBroker.address.port}"),
            )

            val login503 = repo503.auth.login("student1", "Password123!") as PathResult.Error
            assertTrue(login503.isOffline)
            assertTrue(login503.message.contains("503"))

            val signup503 = repo503.auth.signup("student1", "", "Student One", "Password123!") as PathResult.Error
            assertTrue(signup503.isOffline)
            assertTrue(signup503.message.contains("503"))

            val reset503 = repo503.auth.requestPasswordReset("student1") as PathResult.Error
            assertTrue(reset503.isOffline)
            assertTrue(reset503.message.contains("503"))

            val repoDown = DefaultPathRepository(
                store = LocalPathStore(tempFolder.newFolder("path_store_down")),
                remote = legacyGateway,
                brokerClient = PathAuthBrokerClient(baseUrl = "http://127.0.0.1:$closedPort"),
            )
            val loginDown = repoDown.auth.login("student1", "Password123!") as PathResult.Error
            assertTrue(loginDown.isOffline)
            assertTrue(loginDown.message.contains("PATH Auth Broker"))

            assertEquals(0, legacyHits.get())
        } finally {
            legacyServer.stop(0)
            unavailableBroker.stop(0)
        }
    }

    @Test
    fun deleteLocalAccountData_clearsSecureTokenStore() = runBlocking {
        var cleared = false
        val fakeTokens = object : AuthTokenStore {
            private var bundle: MobileTokenBundle? = MobileTokenBundle("access-abc", "refresh-xyz")
            override fun save(bundle: MobileTokenBundle): Boolean {
                this.bundle = bundle
                return true
            }
            override fun read(): MobileTokenBundle? = bundle
            override fun clear(): Boolean {
                bundle = null
                cleared = true
                return true
            }
            override fun migrateLegacyAccessToken(legacyAccessToken: String): Boolean = true
        }
        val repo = DefaultPathRepository(
            store = LocalPathStore(tempFolder.newFolder("path_store_test")),
            remote = RenderPathGateway(),
            tokenStore = fakeTokens,
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
        )
        repo.deleteLocalAccountData()
        assertTrue(cleared)
        assertNull(fakeTokens.read())
        assertNull(repo.snapshot.value.currentUser)
    }
}
