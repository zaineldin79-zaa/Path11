package com.path.app

import com.path.app.data.firebase.FirebaseSessionProvider
import com.path.app.data.firebase.FirebaseSessionState
import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.UserProfile
import com.path.app.domain.model.UserRole
import com.path.app.domain.repository.PathResult
import com.path.app.ui.state.AppScreen
import com.path.app.ui.state.PathViewModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

class SessionPersistenceTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun onboardedUser(
        id: String = "uid_persisted_1",
        username: String = "alexpath",
        role: UserRole = UserRole.STUDENT,
    ) = UserProfile(
        id = id,
        username = username,
        email = "alex@example.com",
        fullName = "Alex Path",
        role = role,
        language = AppLanguage.EN,
        goals = listOf("focus"),
        discoverySource = "friend",
        screenTimeGuessMinutes = 180,
        personalizationStep = "complete",
        onboardingCompleted = true,
    )

    @Test
    fun hydrate_restoresOnboardedUserFromFirestoreWhenLocalFileMissing() = runBlocking {
        val dir = tempFolder.newFolder("missing_local")
        val fetchCount = AtomicInteger(0)
        val cloudUser = onboardedUser()
        val repo = DefaultPathRepository(
            store = LocalPathStore(dir),
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            sessionProvider = FirebaseSessionProvider {
                FirebaseSessionState.Authenticated(
                    uid = cloudUser.id,
                    displayName = cloudUser.fullName,
                    email = cloudUser.email,
                    providers = listOf("google.com"),
                )
            },
            sessionProfileFetcher = { uid ->
                fetchCount.incrementAndGet()
                assertEquals(cloudUser.id, uid)
                PathResult.Success(cloudUser)
            },
        )

        repo.hydrate()

        val restored = repo.snapshot.value.currentUser
        assertNotNull(restored)
        assertEquals(cloudUser.id, restored?.id)
        assertTrue(restored?.onboardingCompleted == true)
        assertEquals(1, fetchCount.get())
        assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(restored))

        // Confirm restored profile was persisted locally for instant offline restart next time.
        val reloaded = LocalPathStore(dir).load()
        assertEquals(cloudUser.id, reloaded.currentUser?.id)
        assertTrue(reloaded.currentUser?.onboardingCompleted == true)
    }

    @Test
    fun hydrate_recoversFromCorruptedLocalSnapshotUsingFirebaseSession() = runBlocking {
        val dir = tempFolder.newFolder("corrupt_local")
        File(dir, "path_state_v1.json").writeText("{corrupted-json", Charsets.UTF_8)
        val cloudUser = onboardedUser(id = "uid_broker_42", username = "samira", role = UserRole.TEACHER)
        val repo = DefaultPathRepository(
            store = LocalPathStore(dir),
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            sessionProvider = FirebaseSessionProvider {
                FirebaseSessionState.Authenticated(
                    uid = cloudUser.id,
                    displayName = cloudUser.fullName,
                    providers = listOf("password"),
                )
            },
            sessionProfileFetcher = { PathResult.Success(cloudUser) },
        )

        repo.hydrate()

        val restored = repo.snapshot.value.currentUser
        assertEquals(cloudUser.id, restored?.id)
        assertEquals(UserRole.TEACHER, restored?.role)
        assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(restored))
    }

    @Test
    fun hydrate_usesLocalOnboardedUserImmediatelyWithoutCloudFetch() = runBlocking {
        val dir = tempFolder.newFolder("cached_local")
        val localStore = LocalPathStore(dir)
        val cachedUser = onboardedUser()
        localStore.save(PathAppSnapshot(currentUser = cachedUser))
        val fetchCount = AtomicInteger(0)

        val repo = DefaultPathRepository(
            store = localStore,
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            sessionProvider = FirebaseSessionProvider {
                FirebaseSessionState.Authenticated(uid = cachedUser.id)
            },
            sessionProfileFetcher = {
                fetchCount.incrementAndGet()
                PathResult.Success(cachedUser)
            },
        )

        repo.hydrate()

        assertEquals(0, fetchCount.get())
        assertEquals(cachedUser.id, repo.snapshot.value.currentUser?.id)
        assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(repo.snapshot.value.currentUser))
    }

    @Test
    fun hydrate_mergesCompletedCloudProfileWhenLocalCopyIsStale() = runBlocking {
        val dir = tempFolder.newFolder("stale_local")
        val localStore = LocalPathStore(dir)
        val staleLocal = UserProfile(
            id = "uid_stale",
            username = "alexpath",
            email = "alex@example.com",
            fullName = "Alex Path",
            role = UserRole.STUDENT,
            language = AppLanguage.EN,
            personalizationStep = "q2",
            onboardingCompleted = false,
        )
        localStore.save(PathAppSnapshot(currentUser = staleLocal))
        val cloudCompleted = onboardedUser(id = "uid_stale")

        val repo = DefaultPathRepository(
            store = localStore,
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            sessionProvider = FirebaseSessionProvider {
                FirebaseSessionState.Authenticated(uid = "uid_stale")
            },
            sessionProfileFetcher = { PathResult.Success(cloudCompleted) },
        )

        repo.hydrate()

        val merged = repo.snapshot.value.currentUser
        assertNotNull(merged)
        assertTrue(merged?.onboardingCompleted == true)
        assertEquals("complete", merged?.personalizationStep)
        assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(merged))
    }

    @Test
    fun hydrate_replacesMismatchedLocalUserWithActiveFirebaseUser() = runBlocking {
        val dir = tempFolder.newFolder("mismatch_local")
        val localStore = LocalPathStore(dir)
        localStore.save(PathAppSnapshot(currentUser = onboardedUser(id = "uid_old", username = "olduser")))
        val activeCloudUser = onboardedUser(id = "uid_active", username = "newuser", role = UserRole.PARENT)

        val repo = DefaultPathRepository(
            store = localStore,
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            sessionProvider = FirebaseSessionProvider {
                FirebaseSessionState.Authenticated(uid = activeCloudUser.id)
            },
            sessionProfileFetcher = { PathResult.Success(activeCloudUser) },
        )

        repo.hydrate()

        assertEquals("uid_active", repo.snapshot.value.currentUser?.id)
        assertEquals(UserRole.PARENT, repo.snapshot.value.currentUser?.role)
        assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(repo.snapshot.value.currentUser))
    }

    @Test
    fun hydrate_retainsAuthenticatedFallbackWhenOfflineAndLocalMissing() = runBlocking {
        val dir = tempFolder.newFolder("offline_fallback")
        val repo = DefaultPathRepository(
            store = LocalPathStore(dir),
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            sessionProvider = FirebaseSessionProvider {
                FirebaseSessionState.Authenticated(
                    uid = "uid_offline_1",
                    displayName = "Omar Hassan",
                    email = "omar@example.com",
                )
            },
            sessionProfileFetcher = { PathResult.Error("Offline", isOffline = true) },
        )

        repo.hydrate()

        val user = repo.snapshot.value.currentUser
        assertNotNull(user)
        assertEquals("uid_offline_1", user?.id)
        // Must NOT drop back to WELCOME/Get Started while Firebase Auth holds a valid session.
        assertTrue(PathViewModel.resolvePostAuthScreen(user) != AppScreen.WELCOME)
    }

    @Test
    fun hydrate_clearsStaleLocalUserWhenFirebaseSignedOutAndNoLegacyToken() = runBlocking {
        val dir = tempFolder.newFolder("signed_out")
        val localStore = LocalPathStore(dir)
        localStore.save(PathAppSnapshot(currentUser = onboardedUser()))

        val repo = DefaultPathRepository(
            store = localStore,
            remote = RenderPathGateway("http://127.0.0.1:1"),
            brokerClient = PathAuthBrokerClient(baseUrl = ""),
            sessionProvider = FirebaseSessionProvider { FirebaseSessionState.SignedOut },
        )

        repo.hydrate()

        assertNull(repo.snapshot.value.currentUser)
        assertEquals(AppScreen.WELCOME, PathViewModel.resolvePostAuthScreen(repo.snapshot.value.currentUser))
    }

    @Test
    fun localPathStore_roundTripsUserProfileAndOnboardingStateAcrossRestart() = runBlocking {
        val dir = tempFolder.newFolder("roundtrip")
        val store = LocalPathStore(dir)
        val user = onboardedUser()
        store.save(PathAppSnapshot(currentUser = user))

        val loaded = LocalPathStore(dir).load()
        assertEquals(user.id, loaded.currentUser?.id)
        assertEquals(user.role, loaded.currentUser?.role)
        assertEquals(user.language, loaded.currentUser?.language)
        assertTrue(loaded.currentUser?.onboardingCompleted == true)
        assertEquals("complete", loaded.currentUser?.personalizationStep)
        assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(loaded.currentUser))
    }
}
