package com.path.app

import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.firebase.PathFirestoreSync
import com.path.app.data.local.AuthTokenStore
import com.path.app.data.local.LocalPathStore
import com.path.app.data.local.MobileTokenBundle
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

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
