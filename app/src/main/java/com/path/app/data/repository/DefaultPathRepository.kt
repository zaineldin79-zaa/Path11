package com.path.app.data.repository

import android.content.Context
import com.path.app.data.android.PathLockRuntimeStore
import com.path.app.data.firebase.FirebaseSparkSmartMarkAiEngine
import com.path.app.data.firebase.FirebaseSparkVoltAiEngine
import com.path.app.data.firebase.FirebaseSessionProvider
import com.path.app.data.firebase.FirebaseSessionState
import com.path.app.data.firebase.GoogleCredentialHelper
import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.firebase.PathCloudSyncBridge
import com.path.app.data.firebase.PathFirestoreCollabRestorer
import com.path.app.data.firebase.PathFirestoreCollabSync
import com.path.app.data.firebase.PathFirestoreRestorer
import com.path.app.data.firebase.PathFirestoreSync
import com.path.app.data.firebase.buildGoogleUserProfile
import com.path.app.data.local.AuthTokenStore
import com.path.app.data.local.DailyPlannerTimerCheckpointStore
import com.path.app.data.local.LocalPathStore
import com.path.app.data.local.MobileTokenBundle
import com.path.app.data.local.MutationReplayOutcome
import com.path.app.data.local.PathSyncOutbox
import com.path.app.data.remote.MobileRefreshResponse
import com.path.app.data.remote.RemoteAuthResponse
import com.path.app.data.remote.RenderPathGateway
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.repository.*
import com.path.app.domain.scoring.PathScoringEngine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.time.LocalDate
import java.util.UUID
import kotlin.coroutines.coroutineContext

/**
 * Clean Firebase-agnostic repository combining atomic local persistence of all 66 entities
 * with Dual Auth (Google Sign-In + Auth Broker), full Firestore Spark sync/restore, durable
 * offline retry outbox, and live Firebase AI Logic.
 */
class DefaultPathRepository(
    private val store: LocalPathStore,
    private val remote: RenderPathGateway,
    private val sparkVoltAi: VoltAiEngine = FirebaseSparkVoltAiEngine(),
    private val sparkSmartMarkAi: SmartMarkAiEngine = FirebaseSparkSmartMarkAiEngine(),
    private val tokenStore: AuthTokenStore? = null,
    private val brokerClient: PathAuthBrokerClient = PathAuthBrokerClient(),
    private val firestoreSync: PathFirestoreSync? = null,
    private val collabSync: PathFirestoreCollabSync? = null,
    private val appContext: Context? = null,
    private val personalRestorer: PathFirestoreRestorer? = null,
    private val collabRestorer: PathFirestoreCollabRestorer? = null,
    private val outbox: PathSyncOutbox? = null,
    private val sessionProvider: FirebaseSessionProvider? = null,
    private val sessionProfileFetcher: (suspend (String) -> PathResult<UserProfile?>)? = null,
    private val timerCheckpoint: DailyPlannerTimerCheckpointStore = DailyPlannerTimerCheckpointStore(store.storageRoot, appContext),
    private val monotonicClockMs: () -> Long? = {
        if (appContext != null) runCatching { android.os.SystemClock.elapsedRealtime() }.getOrNull() else null
    },
    private val firebaseIdTokenProvider: suspend () -> String? = {
        GoogleCredentialHelper.currentIdToken()
    },
    private val activeFirebaseUidProvider: () -> String? = {
        firestoreSync?.activeUid()
    },
    private val pathLockPermissionCheck: (() -> com.path.app.domain.pathlock.PathLockPermissionStatus)? = null,
    private val networkAvailableProvider: (() -> Boolean)? = null,
) : PathDataRepository {

    private val voltExecutor = VoltActionExecutor(pathLockPermissionCheck = pathLockPermissionCheck)

    private val mutex = Mutex()
    private val refreshMutex = Mutex()
    private val voltConfirmMutex = Mutex()
    private val clearVoltHistoryMutex = Mutex()
    private val inFlightVoltActionIds = mutableSetOf<String>()
    private val _snapshot = MutableStateFlow(
        PathAppSnapshot(
            achievements = PathConstants.DEFAULT_ACHIEVEMENTS,
            pathLock = PathLockState(configs = PathConstants.defaultLockConfigs()),
        )
    )
    override val snapshot: StateFlow<PathAppSnapshot> = _snapshot.asStateFlow()

    private val _isOnline = MutableStateFlow(false)
    override val isOnline: StateFlow<Boolean> = _isOnline.asStateFlow()

    fun setNetworkOnline(online: Boolean) {
        _isOnline.value = online
    }

    override val auth: AuthRepository = object : AuthRepository {
        override suspend fun login(username: String, password: String): PathResult<UserProfile> {
            val cleanUser = username.trim().lowercase()
            if (cleanUser.length < 3 || password.length < 4) {
                return PathResult.Error("Please enter a valid username and password.")
            }
            if (brokerClient.isConfigured) {
                return when (val bRes = brokerClient.login(cleanUser, password)) {
                    is PathResult.Success -> completeBrokerSignIn(bRes.value)
                    is PathResult.Error -> {
                        if (bRes.isOffline) _isOnline.value = false
                        bRes
                    }
                }
            }
            return when (val resp = remote.login(cleanUser, password)) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    val sessionRec = UserSessionRecord(
                        id = "ses_${uid()}",
                        userId = resp.user.id,
                        deviceLabel = "Android (PATH)",
                        isCurrent = true,
                    )
                    val mobileRec = MobileAuthSessionRecord(
                        id = "mses_${uid()}",
                        userId = resp.user.id,
                        deviceId = "android",
                        tokenFamilyId = "fam_${uid()}",
                    )
                    val persistedPlaintextToken = persistTokenBundle(resp)
                    mutate {
                        it.copy(
                            currentUser = resp.user,
                            sessionToken = persistedPlaintextToken,
                            sessions = listOf(sessionRec) + it.sessions.map { s -> s.copy(isCurrent = false) },
                            mobileAuthSessions = listOf(mobileRec) + it.mobileAuthSessions,
                            notificationPreferences = it.notificationPreferences ?: NotificationPreferencesRecord(resp.user.id),
                            settings = resp.user.language?.let { l -> it.settings.copy(language = l) } ?: it.settings,
                        )
                    }
                    PathResult.Success(resp.user)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    // Only allow offline resume for an already-cached authenticated user on this device.
                    val existing = _snapshot.value.currentUser
                    if (existing != null && existing.username.equals(cleanUser, ignoreCase = true)) {
                        PathResult.Success(existing)
                    } else {
                        PathResult.Error(
                            "Could not reach https://path8.onrender.com (${resp.reason}). Check your connection and try again.",
                            isOffline = true,
                        )
                    }
                }
            }
        }

        override suspend fun signup(
            username: String,
            email: String,
            fullName: String,
            password: String,
        ): PathResult<UserProfile> {
            val validated = when (val check = com.path.app.domain.auth.PathAuthValidator.validateRegistration(username, email, fullName, password)) {
                is PathResult.Success -> check.value
                is PathResult.Error -> return check
            }

            if (brokerClient.isConfigured) {
                return when (val bRes = brokerClient.register(validated.username, validated.password, validated.fullName, validated.recoveryEmail)) {
                    is PathResult.Success -> completeBrokerSignIn(bRes.value)
                    is PathResult.Error -> bRes
                }
            }

            return when (val resp = remote.signup(validated.username, validated.recoveryEmail, validated.fullName, validated.password)) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    val profile = resp.user.copy(
                        fullName = resp.user.fullName.takeIf { it.isNotBlank() && !it.equals(resp.user.username, true) }
                            ?: validated.fullName,
                        email = resp.user.email.ifBlank { validated.recoveryEmail.orEmpty() },
                    )
                    val persistedPlaintextToken = persistTokenBundle(resp)
                    mutate {
                        it.copy(
                            currentUser = profile,
                            sessionToken = persistedPlaintextToken,
                            notificationPreferences = NotificationPreferencesRecord(profile.id),
                        )
                    }
                    PathResult.Success(profile)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    PathResult.Error(
                        "Cannot create a verified account while https://path8.onrender.com is unreachable. Please retry when online.",
                        isOffline = true,
                    )
                }
            }
        }

        override suspend fun requestPasswordReset(emailOrUsername: String): PathResult<String> {
            if (emailOrUsername.isBlank()) return PathResult.Error("Enter your email or username.")
            val res = if (brokerClient.isConfigured) {
                brokerClient.requestPasswordReset(emailOrUsername)
            } else {
                remote.requestPasswordReset(emailOrUsername)
            }
            if (res is PathResult.Success) {
                mutate { snap ->
                    val rec = PasswordResetRecord(
                        id = "pwr_${uid()}",
                        userId = snap.currentUser?.id ?: "pending",
                        emailHint = emailOrUsername.trim().take(24),
                    )
                    snap.copy(passwordResets = listOf(rec) + snap.passwordResets)
                }
            }
            return res
        }

        override suspend fun signInWithGoogle(idToken: String): PathResult<UserProfile> {
            val fbUser = when (val authRes = GoogleCredentialHelper.signInFirebaseWithGoogleIdToken(idToken)) {
                is PathResult.Success -> authRes.value
                is PathResult.Error -> return authRes
            }
            _isOnline.value = true
            val cloudExisting = (firestoreSync?.fetchUserProfile(fbUser.uid) as? PathResult.Success)?.value
            val localExisting = _snapshot.value.currentUser?.takeIf { it.id == fbUser.uid }
            val merged = buildGoogleUserProfile(
                firebaseUser = fbUser,
                existing = cloudExisting ?: localExisting,
            )
            val providers = GoogleCredentialHelper.currentProviders()
            syncOrEnqueue("user", merged.id, "upsert") {
                firestoreSync?.upsertUserProfile(
                    profile = merged,
                    authProviders = if (providers.isNotEmpty()) providers else listOf("google.com"),
                    hasPassword = providers.any { it == "password" },
                    profileVisibility = _snapshot.value.profileVisibility,
                    allowFriendRequests = _snapshot.value.allowFriendRequests,
                ) ?: PathResult.Success(Unit)
            }
            mutate { snap ->
                snap.copy(
                    currentUser = merged,
                    notificationPreferences = snap.notificationPreferences ?: NotificationPreferencesRecord(merged.id),
                    settings = merged.language?.let { l -> snap.settings.copy(language = l) } ?: snap.settings,
                )
            }
            flushPendingOutbox()
            pullCloudDataIntoLocal(merged.id)
            return PathResult.Success(merged)
        }

        override suspend fun linkGoogleAccount(idToken: String): PathResult<String> =
            GoogleCredentialHelper.linkGoogleCredentialToCurrentUser(idToken)

        override suspend fun linkUsernamePassword(
            username: String,
            password: String,
            recoveryEmail: String?,
        ): PathResult<String> {
            val idToken = GoogleCredentialHelper.currentIdToken()
                ?: return PathResult.Error("Sign in first before linking a password.")
            val res = brokerClient.setPasswordForCurrentUser(idToken, username, password, recoveryEmail)
            if (res is PathResult.Success) {
                val cur = _snapshot.value.currentUser
                if (cur != null) {
                    val updated = cur.copy(username = username.trim().lowercase(), email = recoveryEmail?.trim().orEmpty().ifBlank { cur.email })
                    mutate { it.copy(currentUser = updated) }
                    firestoreSync?.upsertUserProfile(
                        profile = updated,
                        authProviders = (GoogleCredentialHelper.currentProviders() + "password").distinct(),
                        hasPassword = true,
                        profileVisibility = _snapshot.value.profileVisibility,
                        allowFriendRequests = _snapshot.value.allowFriendRequests,
                    )
                }
            }
            return res
        }

        override fun currentAuthProviders(): List<String> = GoogleCredentialHelper.currentProviders()

        override suspend fun logout() {
            val bundle = tokenStore?.read()
            val accessToken = bundle?.accessToken ?: _snapshot.value.sessionToken
            val refreshToken = bundle?.refreshToken
            if (!accessToken.isNullOrBlank() || !refreshToken.isNullOrBlank()) {
                remote.logout(accessToken, refreshToken)
            }
            tokenStore?.clear()
            GoogleCredentialHelper.signOutAll(appContext)
            mutate { snap ->
                snap.copy(
                    currentUser = null,
                    sessionToken = null,
                    sessions = snap.sessions.map { it.copy(isCurrent = false) },
                )
            }
        }

        override suspend fun updateOnboardingLanguage(language: AppLanguage): PathResult<UserProfile> {
            val current = _snapshot.value.currentUser ?: return PathResult.Error("Not signed in.")
            val token = currentAccessToken()
            val localUpdated = current.copy(
                language = language,
                personalizationStep = if (current.personalizationStep == "complete") "complete" else current.role?.let { "q3" } ?: "q1",
            )
            mutate {
                it.copy(
                    currentUser = localUpdated,
                    settings = it.settings.copy(language = language),
                ).withSyncReceipt("user", localUpdated.id, "update_language", synced = false)
            }
            if (hasFirebaseSession()) {
                syncProfileToFirestore(localUpdated)
                return PathResult.Success(localUpdated)
            }
            if (token.isNullOrBlank()) return PathResult.Success(localUpdated)
            return when (val resp = executeWithAuthRefresh { active -> remote.updateOnboardingLanguage(active, language) }) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    val merged = mergeRemoteUser(localUpdated, resp.user)
                    applySyncedUser(merged, setOf("update_language"))
                    PathResult.Success(merged)
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    PathResult.Success(localUpdated)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
            }
        }

        override suspend fun updateUserRole(role: UserRole): PathResult<UserProfile> {
            val current = _snapshot.value.currentUser ?: return PathResult.Error("Not signed in.")
            val token = currentAccessToken()
            val localUpdated = current.copy(
                role = role,
                personalizationStep = if (current.personalizationStep == "complete") "complete" else "q3",
            )
            mutate {
                it.copy(currentUser = localUpdated)
                    .withSyncReceipt("user", localUpdated.id, "update_role", synced = false)
            }
            if (hasFirebaseSession()) {
                syncProfileToFirestore(localUpdated)
                return PathResult.Success(localUpdated)
            }
            if (token.isNullOrBlank()) return PathResult.Success(localUpdated)
            return when (val resp = executeWithAuthRefresh { active -> remote.updateUserRole(active, role) }) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    val merged = mergeRemoteUser(localUpdated, resp.user)
                    applySyncedUser(merged, setOf("update_role"))
                    PathResult.Success(merged)
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    PathResult.Success(localUpdated)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
            }
        }

        override suspend fun updateGoals(goals: List<String>): PathResult<UserProfile> {
            val current = _snapshot.value.currentUser ?: return PathResult.Error("Not signed in.")
            val token = currentAccessToken()
            val localUpdated = current.copy(goals = goals)
            mutate {
                it.copy(currentUser = localUpdated)
                    .withSyncReceipt("user", localUpdated.id, "update_goals", synced = false)
            }
            if (hasFirebaseSession()) {
                syncProfileToFirestore(localUpdated)
                return PathResult.Success(localUpdated)
            }
            if (token.isNullOrBlank()) return PathResult.Success(localUpdated)
            return when (val resp = executeWithAuthRefresh { active -> remote.updateGoals(active, goals) }) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    val merged = mergeRemoteUser(localUpdated, resp.user)
                    applySyncedUser(merged, setOf("update_goals"))
                    PathResult.Success(merged)
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    PathResult.Success(localUpdated)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
            }
        }

        override suspend fun updateDiscoverySource(source: String): PathResult<UserProfile> {
            val current = _snapshot.value.currentUser ?: return PathResult.Error("Not signed in.")
            val token = currentAccessToken()
            val localUpdated = current.copy(
                discoverySource = source,
                personalizationStep = when {
                    current.personalizationStep == "complete" -> "complete"
                    current.role == UserRole.STUDENT -> "q4"
                    current.role != null -> "complete"
                    else -> current.personalizationStep
                },
                onboardingCompleted = current.onboardingCompleted || (current.role != null && current.role != UserRole.STUDENT),
            )
            mutate {
                it.copy(currentUser = localUpdated)
                    .withSyncReceipt("user", localUpdated.id, "update_discovery", synced = false)
            }
            if (hasFirebaseSession()) {
                syncProfileToFirestore(localUpdated)
                return PathResult.Success(localUpdated)
            }
            if (token.isNullOrBlank()) return PathResult.Success(localUpdated)
            return when (val resp = executeWithAuthRefresh { active -> remote.updateDiscoverySource(active, source) }) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    val merged = mergeRemoteUser(localUpdated, resp.user)
                    applySyncedUser(merged, setOf("update_discovery"))
                    PathResult.Success(merged)
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    PathResult.Success(localUpdated)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
            }
        }

        override suspend fun updateScreenTimeEstimate(guessMinutes: Int, actualMinutes: Int?): PathResult<UserProfile> {
            val current = _snapshot.value.currentUser ?: return PathResult.Error("Not signed in.")
            val token = currentAccessToken()
            val normalizedGuess = RenderPathGateway.normalizeScreenTimeEstimate(guessMinutes)
            val permStatus = if (actualMinutes != null) "granted" else current.screenTimePermissionStatus
            val period = if (actualMinutes != null) "Previous 7 days" else current.screenTimePeriod
            val localUpdated = current.copy(
                screenTimeGuessMinutes = normalizedGuess,
                actualDailyScreenMinutes = actualMinutes ?: current.actualDailyScreenMinutes,
                screenTimePermissionStatus = permStatus,
                screenTimePeriod = period,
                personalizationStep = if (current.personalizationStep == "complete") "complete" else "screen_time_intro",
            )
            mutate {
                it.copy(currentUser = localUpdated)
                    .withSyncReceipt("user", localUpdated.id, "update_screen_time", synced = false)
            }
            if (hasFirebaseSession()) {
                syncProfileToFirestore(localUpdated)
                return PathResult.Success(localUpdated)
            }
            if (token.isNullOrBlank()) return PathResult.Success(localUpdated)
            return when (val resp = executeWithAuthRefresh { active -> remote.updateScreenTimeEstimate(active, normalizedGuess) }) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    var merged = mergeRemoteUser(localUpdated, resp.user)
                    if (actualMinutes != null) {
                        val stResp = executeWithAuthRefresh { active ->
                            remote.updateScreenTimeResult(
                                sessionToken = active,
                                permissionStatus = "granted",
                                actualMinutes = actualMinutes,
                                period = period,
                                complete = false,
                            )
                        }
                        if (stResp is RemoteAuthResponse.Authenticated) {
                            merged = mergeRemoteUser(merged, stResp.user)
                        }
                    }
                    applySyncedUser(merged, setOf("update_screen_time"))
                    PathResult.Success(merged)
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    PathResult.Success(localUpdated)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
            }
        }

        override suspend fun completeOnboarding(
            permissionStatus: String?,
            actualMinutes: Int?,
            period: String?,
        ): PathResult<UserProfile> {
            val current = _snapshot.value.currentUser ?: return PathResult.Error("Not signed in.")
            val token = currentAccessToken()
            val effectiveActual = actualMinutes ?: current.actualDailyScreenMinutes
            val effectiveStatus = RenderPathGateway.normalizePermissionStatus(
                permissionStatus ?: current.screenTimePermissionStatus,
                effectiveActual,
            )
            val effectivePeriod = if (effectiveStatus == "granted") {
                period ?: current.screenTimePeriod ?: "Previous 7 days"
            } else current.screenTimePeriod
            val localUpdated = current.copy(
                actualDailyScreenMinutes = effectiveActual,
                screenTimePermissionStatus = effectiveStatus,
                screenTimePeriod = effectivePeriod,
                personalizationStep = "complete",
                onboardingCompleted = true,
            )
            mutate {
                it.copy(currentUser = localUpdated)
                    .withSyncReceipt("user", localUpdated.id, "complete_onboarding", synced = false)
            }
            if (hasFirebaseSession()) {
                syncProfileToFirestore(localUpdated)
                return PathResult.Success(localUpdated)
            }
            if (token.isNullOrBlank()) return PathResult.Success(localUpdated)
            return when (
                val resp = executeWithAuthRefresh { active ->
                    remote.updateScreenTimeResult(
                        sessionToken = active,
                        permissionStatus = effectiveStatus,
                        actualMinutes = effectiveActual,
                        period = effectivePeriod,
                        complete = true,
                    )
                }
            ) {
                is RemoteAuthResponse.Authenticated -> {
                    _isOnline.value = true
                    val merged = mergeRemoteUser(localUpdated, resp.user)
                    applySyncedUser(merged, setOf("complete_onboarding"))
                    PathResult.Success(merged)
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    PathResult.Success(localUpdated)
                }
                is RemoteAuthResponse.Rejected -> PathResult.Error(resp.message)
            }
        }
    }

    override suspend fun hydrate() {
        mutex.withLock {
            val loaded = store.load()
            val legacyToken = loaded.sessionToken
            val migratedSnapshot = if (!legacyToken.isNullOrBlank() && tokenStore != null) {
                // Write encrypted, read back, and verify before clearing legacy plaintext token.
                val migrated = tokenStore.migrateLegacyAccessToken(legacyToken)
                if (migrated) {
                    val stripped = loaded.copy(sessionToken = null)
                    val clearedOnDisk = store.stripLegacySessionToken()
                    if (clearedOnDisk) stripped else loaded
                } else {
                    // Secure migration failed: preserve legacy token and all local data. Never log out.
                    loaded
                }
            } else {
                loaded
            }

            val checkpoint = timerCheckpoint.load()
            val checkpointApplied = timerCheckpoint.applyToSnapshot(
                snapshot = migratedSnapshot,
                checkpoint = checkpoint,
                preserveTimerState = false,
            )
            val restoredSnapshot = restoreFirebaseSessionIfNeeded(checkpointApplied)
            // Stage 2B crash/restart recovery: never silently assume an interrupted executing action succeeded
            // or blindly re-execute it. Promote to reconciliation_required until checked with the server.
            var recoveredInterrupted = false
            val recoveryMessages = restoredSnapshot.voltMessages.map { msg ->
                val act = msg.pendingAction
                if (act != null && !act.confirmed && act.serverStatus == "executing") {
                    recoveredInterrupted = true
                    msg.copy(pendingAction = act.copy(serverStatus = "reconciliation_required"))
                } else {
                    msg
                }
            }
            val recoveredSnapshot = if (recoveredInterrupted) {
                val updated = restoredSnapshot.copy(voltMessages = recoveryMessages)
                store.save(updated)
                updated
            } else {
                restoredSnapshot
            }
            val pendingFromOutbox = recoveredSnapshot.currentUser?.id?.let { outbox?.pendingCount(it) } ?: 0
            _snapshot.value = if (pendingFromOutbox > 0) {
                recoveredSnapshot.copy(pendingSyncCount = maxOf(recoveredSnapshot.pendingSyncCount, pendingFromOutbox))
            } else recoveredSnapshot
            appContext?.let { ctx ->
                PathLockRuntimeStore.saveStatus(ctx, _snapshot.value.pathLock.status)
            }
            networkAvailableProvider?.let { _isOnline.value = it() }
            isHydrated = true
        }
    }

    private suspend fun restoreFirebaseSessionIfNeeded(base: PathAppSnapshot): PathAppSnapshot {
        val provider = sessionProvider ?: if (firestoreSync != null) {
            FirebaseSessionProvider { GoogleCredentialHelper.awaitRestoredFirebaseSession() }
        } else {
            return base
        }

        return when (val fbSession = provider.awaitRestoredSession()) {
            is FirebaseSessionState.Unavailable -> base
            is FirebaseSessionState.SignedOut -> {
                val hasLegacySession = !tokenStore?.read()?.accessToken.isNullOrBlank() ||
                    !base.sessionToken.isNullOrBlank()
                if (!hasLegacySession && base.currentUser != null) {
                    base.copy(currentUser = null)
                } else {
                    base
                }
            }
            is FirebaseSessionState.Authenticated -> {
                val matchingLocal = base.currentUser?.takeIf { it.id == fbSession.uid }
                val needsCloudFetch = matchingLocal == null ||
                    !matchingLocal.onboardingCompleted ||
                    matchingLocal.role == null

                val fetcher = sessionProfileFetcher
                    ?: firestoreSync?.let { sync -> { uid: String -> sync.fetchUserProfile(uid) } }
                val cloudProfile = if (needsCloudFetch && fetcher != null) {
                    kotlinx.coroutines.withTimeoutOrNull(4_000L) {
                        (fetcher(fbSession.uid) as? PathResult.Success)?.value
                    }
                } else null

                val restoredUser = when {
                    cloudProfile != null && matchingLocal != null -> mergeRestoredProfile(matchingLocal, cloudProfile)
                    cloudProfile != null -> cloudProfile
                    matchingLocal != null -> matchingLocal
                    else -> buildFallbackSessionProfile(fbSession)
                }

                val updated = base.copy(
                    currentUser = restoredUser,
                    notificationPreferences = base.notificationPreferences
                        ?: NotificationPreferencesRecord(restoredUser.id),
                    settings = restoredUser.language?.let { l -> base.settings.copy(language = l) }
                        ?: base.settings,
                )
                if (updated.currentUser != base.currentUser) {
                    runCatching { store.save(updated) }
                }
                if (cloudProfile != null) {
                    _isOnline.value = true
                }
                updated
            }
        }
    }

    private fun mergeRestoredProfile(local: UserProfile, cloud: UserProfile): UserProfile {
        val onboardingDone = cloud.onboardingCompleted || local.onboardingCompleted
        return cloud.copy(
            id = local.id,
            username = cloud.username.ifBlank { local.username },
            email = cloud.email.ifBlank { local.email },
            fullName = cloud.fullName.ifBlank { local.fullName },
            role = cloud.role ?: local.role,
            language = cloud.language ?: local.language,
            goals = cloud.goals.ifEmpty { local.goals },
            discoverySource = cloud.discoverySource ?: local.discoverySource,
            screenTimeGuessMinutes = cloud.screenTimeGuessMinutes ?: local.screenTimeGuessMinutes,
            actualDailyScreenMinutes = cloud.actualDailyScreenMinutes ?: local.actualDailyScreenMinutes,
            screenTimePermissionStatus = cloud.screenTimePermissionStatus ?: local.screenTimePermissionStatus,
            screenTimePeriod = cloud.screenTimePeriod ?: local.screenTimePeriod,
            avatarDataUrl = cloud.avatarDataUrl ?: local.avatarDataUrl,
            personalizationStep = if (onboardingDone) "complete" else cloud.personalizationStep ?: local.personalizationStep,
            onboardingCompleted = onboardingDone,
            pathPoints = maxOf(cloud.pathPoints, local.pathPoints),
            streakDays = maxOf(cloud.streakDays, local.streakDays),
        )
    }

    private fun buildFallbackSessionProfile(session: FirebaseSessionState.Authenticated): UserProfile {
        val rawBase = session.displayName ?: session.email?.substringBefore('@') ?: "student"
        val safeUsername = PathFirestoreSync.sanitizeUsername(rawBase, session.uid)
        return UserProfile(
            id = session.uid,
            username = safeUsername,
            email = session.email.orEmpty(),
            fullName = session.displayName.orEmpty().ifBlank { safeUsername },
            avatarDataUrl = session.photoUrl,
        )
    }

    override suspend fun updateSettings(transform: (UserSettings) -> UserSettings) {
        mutate { it.copy(settings = transform(it.settings)).withSyncReceipt("user_settings", it.currentUser?.id ?: "local", "update") }
        if (hasFirebaseSession()) {
            val s = _snapshot.value
            val uid = firestoreSync?.activeUid() ?: return
            syncOrEnqueue("settings", uid, "update") {
                firestoreSync.syncSettings(s.settings, s.profileVisibility, s.allowFriendRequests, s.weekStartsOn)
            }
        }
    }

    override suspend fun updateProfile(fullName: String, email: String, avatarDataUrl: String?) {
        var updatedProfile: UserProfile? = null
        mutate { snap ->
            val u = snap.currentUser ?: return@mutate snap
            val next = u.copy(
                fullName = fullName.trim().ifBlank { u.fullName },
                email = email.trim(),
                avatarDataUrl = avatarDataUrl ?: u.avatarDataUrl,
            )
            updatedProfile = next
            snap.copy(currentUser = next).withSyncReceipt("users", u.id, "update_profile")
        }
        if (hasFirebaseSession()) updatedProfile?.let { syncProfileToFirestore(it) }
    }

    override suspend fun updatePrivacy(visibility: String, allowFriendRequests: Boolean, weekStartsOn: String) {
        mutate { snap ->
            snap.copy(
                profileVisibility = visibility,
                allowFriendRequests = allowFriendRequests,
                weekStartsOn = weekStartsOn,
            ).withSyncReceipt("user_settings", snap.currentUser?.id ?: "local", "update_privacy")
        }
        if (hasFirebaseSession()) {
            val s = _snapshot.value
            val uid = firestoreSync?.activeUid() ?: return
            syncOrEnqueue("settings", uid, "update_privacy") {
                firestoreSync.syncSettings(s.settings, s.profileVisibility, s.allowFriendRequests, s.weekStartsOn)
            }
            s.currentUser?.let { syncProfileToFirestore(it) }
        }
    }

    override suspend fun updateNotificationPreferences(prefs: NotificationPreferencesRecord) {
        mutate { it.copy(notificationPreferences = prefs).withSyncReceipt("notification_preferences", prefs.userId, "update") }
        if (hasFirebaseSession()) {
            syncOrEnqueue("notification_preferences", prefs.userId, "update") {
                firestoreSync?.syncNotificationPreferences(prefs) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun revokeSession(sessionId: String) {
        mutate { snap -> snap.copy(sessions = snap.sessions.filterNot { it.id == sessionId }) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("session", sessionId, "delete") {
                firestoreSync?.deleteOwnedListItem("sessions", sessionId) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun revokeOtherSessions() {
        val removedIds = _snapshot.value.sessions.filterNot { it.isCurrent }.map { it.id }
        mutate { snap -> snap.copy(sessions = snap.sessions.filter { it.isCurrent }) }
        if (hasFirebaseSession()) {
            removedIds.forEach { id ->
                syncOrEnqueue("session", id, "delete") {
                    firestoreSync?.deleteOwnedListItem("sessions", id) ?: PathResult.Success(Unit)
                }
            }
        }
    }

    override suspend fun deleteLocalAccountData() {
        val oldUid = firestoreSync?.activeUid() ?: _snapshot.value.currentUser?.id
        if (oldUid != null) outbox?.removeForOwner(oldUid)
        tokenStore?.clear()
        timerCheckpoint.clear()
        GoogleCredentialHelper.signOutAll(appContext)
        mutate {
            PathAppSnapshot(
                achievements = PathConstants.DEFAULT_ACHIEVEMENTS,
                pathLock = PathLockState(configs = PathConstants.defaultLockConfigs()),
            )
        }
    }

    @Volatile
    private var isHydrated: Boolean = false
    private var lastTimerDiskPersistMs: Long = 0L

    override suspend fun upsertTask(task: PlannerTask) {
        if (task.durationMinutes <= 0 || task.durationMinutes > 720) {
            return
        }
        var savedTask: PlannerTask? = null
        mutate { snap ->
            val existing = snap.tasks.firstOrNull { it.id == task.id }
            val normalizedDuration = DailyPlannerTimerEngine.normalizeDurationMinutes(task.durationMinutes)
            val normalized = if (existing == null) {
                // Creating a task must never mark it completed. Duration is 1h..4h in 1-hour increments.
                task.copy(
                    durationMinutes = normalizedDuration,
                    focusedSeconds = 0,
                    completed = false,
                    completedAt = null,
                )
            } else {
                val safeFocused = existing.focusedSeconds.coerceAtLeast(0)
                val draft = task.copy(
                    durationMinutes = normalizedDuration,
                    focusedSeconds = safeFocused,
                )
                val isDone = DailyPlannerTimerEngine.hasCompletedRequiredFocus(draft)
                draft.copy(
                    completed = isDone,
                    completedAt = if (isDone) (existing.completedAt ?: System.currentTimeMillis()) else null,
                )
            }.also { savedTask = it }
            val next = (snap.tasks.filterNot { it.id == normalized.id } + normalized)
                .sortedWith(compareBy({ it.scheduledDate }, { it.startTime ?: "99:99" }, { it.createdAt }, { it.id }))
            val today = LocalDate.now().toString()
            val nextTimer = if (
                snap.dailyPlannerTimer.dayStarted &&
                snap.dailyPlannerTimer.activeTaskId == null &&
                !normalized.completed &&
                normalized.scheduledDate == today
            ) {
                snap.dailyPlannerTimer.copy(activeTaskId = DailyPlannerTimerEngine.nextIncompleteTaskForDay(next, today)?.id)
            } else {
                snap.dailyPlannerTimer
            }
            val updated = snap.copy(
                tasks = next,
                dailyPlannerTimer = nextTimer,
            )
                .let(::recomputeHistoryAndAchievements)
                .withSyncReceipt("planner_tasks", normalized.id, "upsert")
            timerCheckpoint.saveFromSnapshot(updated, savedAtMs = updated.dailyPlannerTimer.lastUpdatedAtMs)
            updated
        }
        val persisted = savedTask ?: task
        if (hasFirebaseSession()) {
            syncOrEnqueue("task", persisted.id, "upsert") {
                firestoreSync?.upsertTask(persisted) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun toggleTaskCompleted(taskId: String) {
        var toggled: PlannerTask? = null
        var newReward: PlannerFreedomRewardRecord? = null
        mutate { snap ->
            val target = snap.tasks.firstOrNull { it.id == taskId } ?: return@mutate snap
            // Tapping/toggling cannot complete a task unless its required focus work has finished.
            if (!target.completed && !DailyPlannerTimerEngine.hasCompletedRequiredFocus(target)) {
                return@mutate snap
            }
            val next = snap.tasks.map { t ->
                if (t.id == taskId) {
                    val done = if (t.completed) false else DailyPlannerTimerEngine.hasCompletedRequiredFocus(t)
                    t.copy(completed = done, completedAt = if (done) System.currentTimeMillis() else null).also { toggled = it }
                } else t
            }
            val updated = snap.copy(tasks = next).let(::recomputeHistoryAndAchievements)
            val today = LocalDate.now().toString()
            val todayTasks = updated.tasks.filter { it.scheduledDate == today && it.isRequired }
            val allDone = todayTasks.isNotEmpty() && todayTasks.all { it.completed }
            val existingReward = updated.plannerFreedomRewards.any { it.date == today }
            val nextRewards = if (allDone && !existingReward) {
                val r = PlannerFreedomRewardRecord("frw_${uid()}", updated.currentUser?.id ?: "local", today).also { newReward = it }
                listOf(r) + updated.plannerFreedomRewards
            } else updated.plannerFreedomRewards
            val finalSnap = updated.copy(plannerFreedomRewards = nextRewards).withSyncReceipt("planner_tasks", taskId, "toggle")
            timerCheckpoint.saveFromSnapshot(finalSnap, savedAtMs = finalSnap.dailyPlannerTimer.lastUpdatedAtMs)
            finalSnap
        }
        if (hasFirebaseSession() && toggled != null) {
            toggled?.let { t -> syncOrEnqueue("task", t.id, "upsert") { firestoreSync?.upsertTask(t) ?: PathResult.Success(Unit) } }
            newReward?.let { r -> syncOrEnqueue("freedom_reward", r.id, "upsert") { firestoreSync?.upsertFreedomReward(r) ?: PathResult.Success(Unit) } }
            val hist = _snapshot.value.history
            syncOrEnqueue("history", "latest", "upsert") { firestoreSync?.syncHistory(hist) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun deleteTask(taskId: String) {
        mutate { snap ->
            val remaining = snap.tasks.filterNot { it.id == taskId }
            val today = LocalDate.now().toString()
            val nextTimer = if (snap.dailyPlannerTimer.activeTaskId == taskId) {
                val fallbackId = DailyPlannerTimerEngine.nextIncompleteTaskForDay(remaining, today)?.id
                val keepRunning = snap.dailyPlannerTimer.running &&
                    (fallbackId != null || snap.dailyPlannerTimer.phase != DailyTimerPhase.FOCUS)
                snap.dailyPlannerTimer.copy(
                    activeTaskId = fallbackId,
                    running = keepRunning,
                )
            } else {
                snap.dailyPlannerTimer
            }
            val finalSnap = snap.copy(tasks = remaining, dailyPlannerTimer = nextTimer)
                .let(::recomputeHistoryAndAchievements)
                .withSyncReceipt("planner_tasks", taskId, "delete")
            timerCheckpoint.saveFromSnapshot(finalSnap, savedAtMs = finalSnap.dailyPlannerTimer.lastUpdatedAtMs)
            finalSnap
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("task", taskId, "delete") {
                firestoreSync?.deleteTask(taskId) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun dismissPlannerSuggestion(suggestionKey: String) {
        var created: PlannerDismissedSuggestionRecord? = null
        mutate { snap ->
            val rec = PlannerDismissedSuggestionRecord("pds_${uid()}", snap.currentUser?.id ?: "local", suggestionKey).also { created = it }
            snap.copy(plannerDismissedSuggestions = listOf(rec) + snap.plannerDismissedSuggestions)
        }
        if (hasFirebaseSession()) created?.let { r ->
            syncOrEnqueue("dismissed_suggestion", r.id, "upsert") {
                firestoreSync?.upsertDismissedSuggestion(r) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun claimFreedomReward(rewardId: String) {
        var updated: PlannerFreedomRewardRecord? = null
        mutate { snap ->
            snap.copy(
                plannerFreedomRewards = snap.plannerFreedomRewards.map {
                    if (it.id == rewardId) it.copy(claimed = true).also { r -> updated = r } else it
                },
            )
        }
        if (hasFirebaseSession()) updated?.let { r ->
            syncOrEnqueue("freedom_reward", r.id, "upsert") {
                firestoreSync?.upsertFreedomReward(r) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun recordFocusSession(subject: String, plannedMinutes: Int, completedMinutes: Int, completed: Boolean) {
        val now = System.currentTimeMillis()
        var createdSession: FocusSession? = null
        mutate { snap ->
            val session = FocusSession(
                id = "foc_${uid()}",
                userId = snap.currentUser?.id ?: "local",
                subject = subject.ifBlank { "Focus Session" },
                plannedMinutes = plannedMinutes,
                completedMinutes = completedMinutes,
                completed = completed,
                startedAt = now - completedMinutes * 60_000L,
                endedAt = now,
            ).also { createdSession = it }
            snap.copy(focusSessions = listOf(session) + snap.focusSessions)
                .let(::recomputeHistoryAndAchievements)
                .withSyncReceipt("study_focus_sessions", session.id, "create")
        }
        if (hasFirebaseSession()) createdSession?.let { s ->
            syncOrEnqueue("focus_session", s.id, "upsert") { firestoreSync?.syncFocusSession(s) ?: PathResult.Success(Unit) }
            val hist = _snapshot.value.history
            syncOrEnqueue("history", "latest", "upsert") { firestoreSync?.syncHistory(hist) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun startPlannerDay(taskId: String?, nowMs: Long) {
        val today = LocalDate.now().toString()
        val monoMs = monotonicClockMs()
        kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
            mutex.withLock {
                val snap = _snapshot.value
                // Task-driven: always starts the FIRST incomplete task for today (cannot start empty day).
                val nextTimer = DailyPlannerTimerEngine.startDay(snap.dailyPlannerTimer, snap.tasks, today, nowMs, monoMs)
                val updated = snap.copy(dailyPlannerTimer = nextTimer)
                _snapshot.value = updated
                timerCheckpoint.saveFromSnapshot(updated, savedAtMs = nowMs)
                store.save(updated)
                lastTimerDiskPersistMs = nowMs
            }
        }
    }

    override suspend fun togglePlannerTimerPause(nowMs: Long) {
        val today = LocalDate.now().toString()
        val monoMs = monotonicClockMs()
        val createdSessions = mutableListOf<FocusSession>()
        val completedTasksToSync = mutableListOf<PlannerTask>()
        var newReward: PlannerFreedomRewardRecord? = null

        kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
            mutex.withLock {
                if (!isHydrated) return@withLock
                val snap = _snapshot.value
                val timer = snap.dailyPlannerTimer
                if (timer.running) {
                    val caughtUp = advanceTimerLocked(snap, today, nowMs, monoMs, createdSessions, completedTasksToSync)
                    newReward = caughtUp.newReward
                    val paused = caughtUp.snapshot.copy(
                        dailyPlannerTimer = DailyPlannerTimerEngine.pause(caughtUp.snapshot.dailyPlannerTimer, nowMs, monoMs),
                    )
                    _snapshot.value = paused
                    timerCheckpoint.saveFromSnapshot(paused, savedAtMs = nowMs)
                    store.save(paused)
                } else {
                    val resumed = snap.copy(
                        dailyPlannerTimer = DailyPlannerTimerEngine.resume(timer, snap.tasks, today, nowMs, monoMs),
                    )
                    _snapshot.value = resumed
                    timerCheckpoint.saveFromSnapshot(resumed, savedAtMs = nowMs)
                    store.save(resumed)
                }
                lastTimerDiskPersistMs = nowMs
            }
        }

        if (hasFirebaseSession()) {
            syncTimerOutcomes(completedTasksToSync, createdSessions, newReward)
        }
    }

    override suspend fun resetPlannerTimer(nowMs: Long) {
        val today = LocalDate.now().toString()
        val monoMs = monotonicClockMs()
        kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
            mutex.withLock {
                val updated = _snapshot.value.copy(dailyPlannerTimer = DailyPlannerTimerEngine.reset(today, nowMs, monoMs))
                _snapshot.value = updated
                timerCheckpoint.saveFromSnapshot(updated, savedAtMs = nowMs)
                store.save(updated)
                lastTimerDiskPersistMs = nowMs
            }
        }
    }

    override suspend fun selectPlannerFocusTask(taskId: String) {
        val today = LocalDate.now().toString()
        mutex.withLock {
            val snap = _snapshot.value
            // Never skip unfinished tasks: keep the first incomplete task active when running the day queue.
            val currentActive = snap.dailyPlannerTimer.activeTaskId
                ?.let { id -> snap.tasks.firstOrNull { it.id == id && !it.completed && it.scheduledDate == today } }
            if (currentActive != null) return@withLock
            val nextTask = DailyPlannerTimerEngine.nextIncompleteTaskForDay(snap.tasks, today) ?: return@withLock
            val updated = snap.copy(dailyPlannerTimer = snap.dailyPlannerTimer.copy(activeTaskId = nextTask.id))
            _snapshot.value = updated
            timerCheckpoint.saveFromSnapshot(updated, savedAtMs = updated.dailyPlannerTimer.lastUpdatedAtMs)
            store.save(updated)
        }
    }

    private data class TimerAdvanceLockedResult(
        val snapshot: PathAppSnapshot,
        val phaseChanged: Boolean,
        val completedTaskIds: List<String>,
        val newReward: PlannerFreedomRewardRecord?,
        val mutated: Boolean,
    )

    private fun advanceTimerLocked(
        snap: PathAppSnapshot,
        today: String,
        nowMs: Long,
        monoMs: Long?,
        createdSessions: MutableList<FocusSession>,
        completedTasksToSync: MutableList<PlannerTask>,
    ): TimerAdvanceLockedResult {
        val timer = snap.dailyPlannerTimer
        if (!timer.running) {
            return TimerAdvanceLockedResult(snap, false, emptyList(), null, mutated = false)
        }
        // Hold activeTaskId & remainingSeconds intact if the task list is still recovering after a corrupted snapshot.
        if (timerCheckpoint.isWaitingForTaskRecord(timer, snap.tasks)) {
            return TimerAdvanceLockedResult(snap, false, emptyList(), null, mutated = false)
        }
        val delta = DailyPlannerTimerEngine.computeElapsedDelta(timer, nowMs, monoMs)
        val stuckAtZero = timer.remainingSeconds <= 0
        if (delta.needsReanchor && !stuckAtZero) {
            val initialized = snap.copy(
                dailyPlannerTimer = timer.copy(
                    lastUpdatedAtMs = nowMs,
                    lastElapsedRealtimeMs = monoMs?.coerceAtLeast(0L) ?: 0L,
                ),
            )
            return TimerAdvanceLockedResult(initialized, false, emptyList(), null, mutated = true)
        }
        if (delta.elapsedSeconds <= 0 && !stuckAtZero) {
            return TimerAdvanceLockedResult(snap, false, emptyList(), null, mutated = false)
        }

        val activeTaskBefore = snap.tasks.firstOrNull { it.id == timer.activeTaskId }
        val adv = DailyPlannerTimerEngine.advanceWithTasks(
            current = timer,
            tasks = snap.tasks,
            elapsedSeconds = delta.elapsedSeconds,
            today = today,
            nowMs = nowMs,
            elapsedRealtimeMs = monoMs,
            usedMonotonicClock = delta.usedMonotonicClock,
            wasCapped = delta.wasCapped,
        )

        repeat(adv.completedFocusBlocks) {
            val session = FocusSession(
                id = "foc_${uid()}",
                userId = snap.currentUser?.id ?: "local",
                subject = activeTaskBefore?.subject?.ifBlank { activeTaskBefore.title } ?: "Daily Planner Focus",
                plannedMinutes = DailyPlannerTimerEngine.FOCUS_DURATION_MINUTES,
                completedMinutes = DailyPlannerTimerEngine.FOCUS_DURATION_MINUTES,
                completed = true,
                startedAt = nowMs - DailyPlannerTimerEngine.FOCUS_DURATION_SECONDS * 1000L,
                endedAt = nowMs,
            )
            createdSessions += session
        }

        var updated = snap.copy(
            tasks = adv.tasks,
            dailyPlannerTimer = adv.state,
            focusSessions = createdSessions + snap.focusSessions,
        )

        var newReward: PlannerFreedomRewardRecord? = null
        val shouldRecompute = adv.completedTaskIds.isNotEmpty() || createdSessions.isNotEmpty()
        if (shouldRecompute) {
            updated = recomputeHistoryAndAchievements(updated)
            val todayReq = updated.tasks.filter { it.scheduledDate == today && it.isRequired }
            val allDone = todayReq.isNotEmpty() && todayReq.all { it.completed }
            val existingReward = updated.plannerFreedomRewards.any { it.date == today }
            if (allDone && !existingReward) {
                val r = PlannerFreedomRewardRecord("frw_${uid()}", updated.currentUser?.id ?: "local", today).also { newReward = it }
                updated = updated.copy(plannerFreedomRewards = listOf(r) + updated.plannerFreedomRewards)
            }
            completedTasksToSync += updated.tasks.filter { it.id in adv.completedTaskIds }
        }
        return TimerAdvanceLockedResult(updated, adv.phaseChanged, adv.completedTaskIds, newReward, mutated = true)
    }

    private suspend fun syncTimerOutcomes(
        completedTasksToSync: List<PlannerTask>,
        createdSessions: List<FocusSession>,
        newReward: PlannerFreedomRewardRecord?,
    ) {
        completedTasksToSync.forEach { t ->
            syncOrEnqueue("task", t.id, "upsert") { firestoreSync?.upsertTask(t) ?: PathResult.Success(Unit) }
        }
        createdSessions.forEach { s ->
            syncOrEnqueue("focus_session", s.id, "upsert") { firestoreSync?.syncFocusSession(s) ?: PathResult.Success(Unit) }
        }
        newReward?.let { r ->
            syncOrEnqueue("freedom_reward", r.id, "upsert") { firestoreSync?.upsertFreedomReward(r) ?: PathResult.Success(Unit) }
        }
        if (completedTasksToSync.isNotEmpty() || createdSessions.isNotEmpty()) {
            val hist = _snapshot.value.history
            syncOrEnqueue("history", "latest", "upsert") { firestoreSync?.syncHistory(hist) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun tickPlannerTimer(nowMs: Long, forcePersist: Boolean) {
        val today = LocalDate.now().toString()
        val monoMs = monotonicClockMs()
        val createdSessions = mutableListOf<FocusSession>()
        val completedTasksToSync = mutableListOf<PlannerTask>()
        var newReward: PlannerFreedomRewardRecord? = null

        mutex.withLock {
            // Never tick or overwrite path_state_v1.json before hydrate() has loaded persisted state.
            if (!isHydrated) return@withLock
            val snap = _snapshot.value
            val result = advanceTimerLocked(snap, today, nowMs, monoMs, createdSessions, completedTasksToSync)
            newReward = result.newReward
            if (!result.mutated) return@withLock

            _snapshot.value = result.snapshot
            // Persist tiny atomic timer checkpoint on EVERY mutated tick so even instant process death loses <= 1s.
            timerCheckpoint.saveFromSnapshot(result.snapshot, savedAtMs = nowMs)
            val shouldPersist = forcePersist ||
                result.phaseChanged ||
                result.completedTaskIds.isNotEmpty() ||
                createdSessions.isNotEmpty() ||
                lastTimerDiskPersistMs == 0L ||
                (nowMs - lastTimerDiskPersistMs) >= 5_000L
            if (shouldPersist) {
                store.save(result.snapshot)
                lastTimerDiskPersistMs = nowMs
            }
        }

        if (hasFirebaseSession()) {
            syncTimerOutcomes(completedTasksToSync, createdSessions, newReward)
        }
    }

    override suspend fun flushPlannerTimer(nowMs: Long) {
        kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
            tickPlannerTimer(nowMs = nowMs, forcePersist = true)
        }
    }

    override suspend fun createStudyPlan(title: String, examDate: String, subjects: List<String>, dailyMinutes: Int) {
        val today = LocalDate.now()
        val planId = "sp_${uid()}"
        val subjectRecords = subjects.map { name ->
            StudyPlanSubjectRecord("sps_${uid()}", planId, name.trim())
        }
        val topicRecords = subjectRecords.map { sRec ->
            StudyPlanTopicRecord("spt_${uid()}", sRec.id, planId, "Core Review & Practice")
        }
        val items = subjects.mapIndexed { idx, subj ->
            StudyPlanItem(
                id = "spi_${uid()}",
                subject = subj,
                topic = "Core Review & Practice",
                scheduledDate = today.plusDays(idx.toLong()).toString(),
                durationMinutes = dailyMinutes.coerceAtLeast(15),
            )
        }
        var createdPlan: StudyPlan? = null
        mutate { snap ->
            val plan = StudyPlan(
                id = planId,
                userId = snap.currentUser?.id ?: "local",
                title = title.trim().ifBlank { "Study Plan" },
                examDate = examDate,
                subjects = subjects,
                dailyMinutes = dailyMinutes,
                items = items,
            ).also { createdPlan = it }
            snap.copy(
                studyPlans = listOf(plan) + snap.studyPlans,
                studyPlanSubjects = subjectRecords + snap.studyPlanSubjects,
                studyPlanTopics = topicRecords + snap.studyPlanTopics,
            ).withSyncReceipt("study_plans", planId, "create")
        }
        if (hasFirebaseSession()) createdPlan?.let { p ->
            syncOrEnqueue("study_plan", p.id, "upsert") {
                firestoreSync?.syncStudyPlan(p, subjectRecords, topicRecords) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun toggleStudyPlanItem(planId: String, itemId: String) {
        var updatedPlan: StudyPlan? = null
        mutate { snap ->
            val plans = snap.studyPlans.map { p ->
                if (p.id != planId) p
                else p.copy(items = p.items.map { i -> if (i.id == itemId) i.copy(completed = !i.completed) else i }).also { updatedPlan = it }
            }
            snap.copy(studyPlans = plans)
        }
        if (hasFirebaseSession()) updatedPlan?.let { p ->
            syncOrEnqueue("study_plan", p.id, "upsert") {
                firestoreSync?.upsertStudyPlanFull(p) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun toggleStudyPlanTopic(topicId: String) {
        var updatedTopic: StudyPlanTopicRecord? = null
        mutate { snap ->
            snap.copy(
                studyPlanTopics = snap.studyPlanTopics.map {
                    if (it.id == topicId) it.copy(completed = !it.completed).also { t -> updatedTopic = t } else it
                },
            )
        }
        if (hasFirebaseSession()) updatedTopic?.let { t ->
            syncOrEnqueue("study_plan_topic", t.id, "upsert") {
                firestoreSync?.upsertStudyPlanTopic(t) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun createClassroom(name: String, subject: String, gradeLevel: String): PathResult<Classroom> {
        val user = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (user.role != UserRole.TEACHER) {
            return PathResult.Error("Only teachers can create classrooms.")
        }
        if (name.isBlank()) return PathResult.Error("Classroom name is required.")
        val code = UUID.randomUUID().toString().replace("-", "").take(6).uppercase()
        val clsId = "cls_${uid()}"
        val cls = Classroom(
            id = clsId,
            name = name.trim(),
            subject = subject.trim().ifBlank { "General" },
            gradeLevel = gradeLevel.trim(),
            inviteCode = code,
            teacherId = user.id,
            teacherName = user.fullName.ifBlank { user.username },
            members = listOf(
                ClassroomMember(user.id, user.username, user.fullName.ifBlank { user.username }, UserRole.TEACHER, user.pathPoints)
            ),
        )
        val inv = ClassroomInvitationRecord("cinv_${uid()}", clsId, code, user.id)
        mutate {
            it.copy(
                classrooms = listOf(cls) + it.classrooms,
                classroomInvitations = listOf(inv) + it.classroomInvitations,
            ).withSyncReceipt("classrooms", clsId, "create")
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("classroom", clsId, "create") {
                collabSync?.createClassroom(cls, inv) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(cls)
    }

    override suspend fun joinClassroomByCode(code: String): PathResult<Classroom> {
        val normalized = code.trim().uppercase()
        val user = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (hasFirebaseSession() && collabSync != null) {
            when (val remoteJoin = collabSync.joinClassroomByCode(normalized, user)) {
                is PathResult.Success -> {
                    coroutineContext[VoltSyncCollector]?.recordSuccess()
                    val joined = remoteJoin.value
                    mutate { snap ->
                        snap.copy(
                            classrooms = (listOf(joined) + snap.classrooms.filterNot { it.id == joined.id }),
                        ).withSyncReceipt("classroom_members", joined.id, "join", synced = true)
                    }
                    return PathResult.Success(joined)
                }
                is PathResult.Error -> {
                    if (!remoteJoin.isOffline) return remoteJoin
                    coroutineContext[VoltSyncCollector]?.recordQueuedOffline(remoteJoin.message)
                }
            }
        }
        val validInvite = _snapshot.value.classroomInvitations.firstOrNull { it.code.equals(normalized, true) && !it.revoked }
        val found = if (validInvite != null) {
            _snapshot.value.classrooms.firstOrNull { it.id == validInvite.classroomId }
        } else {
            _snapshot.value.classrooms.firstOrNull { it.inviteCode.equals(normalized, true) }
        } ?: return PathResult.Error("No classroom found with code $normalized. Sync online to fetch remote classrooms.")
        if (found.members.size >= PathConstants.MAX_CLASSROOM_MEMBERS) {
            return PathResult.Error("Classroom has reached the maximum of ${PathConstants.MAX_CLASSROOM_MEMBERS} members.")
        }
        val userRole = user.role ?: return PathResult.Error("Account role is missing. Please complete your account setup.")
        val member = ClassroomMember(user.id, user.username, user.fullName.ifBlank { user.username }, userRole, user.pathPoints)
        val updated = if (found.members.any { it.userId == user.id }) found else found.copy(members = found.members + member)
        mutate { snap ->
            snap.copy(
                classrooms = snap.classrooms.map { if (it.id == found.id) updated else it },
                classroomInvitations = snap.classroomInvitations.map {
                    if (it.id == validInvite?.id) it.copy(useCount = it.useCount + 1) else it
                },
            ).withSyncReceipt("classroom_members", found.id, "join")
        }
        return PathResult.Success(updated)
    }

    override suspend fun regenerateClassroomInvite(classroomId: String): PathResult<ClassroomInvitationRecord> {
        val user = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        val oldCode = _snapshot.value.classrooms.firstOrNull { it.id == classroomId }?.inviteCode
        val code = UUID.randomUUID().toString().replace("-", "").take(6).uppercase()
        val rec = ClassroomInvitationRecord("cinv_${uid()}", classroomId, code, user.id)
        mutate { snap ->
            snap.copy(
                classrooms = snap.classrooms.map { if (it.id == classroomId) it.copy(inviteCode = code) else it },
                classroomInvitations = listOf(rec) + snap.classroomInvitations.map {
                    if (it.classroomId == classroomId) it.copy(revoked = true) else it
                },
            )
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("classroom", classroomId, "invite_regen") {
                collabSync?.regenerateClassroomInvite(classroomId, oldCode, rec) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(rec)
    }

    override suspend fun revokeClassroomInvite(invitationId: String) {
        val targetCode = _snapshot.value.classroomInvitations.firstOrNull { it.id == invitationId }?.code
        mutate { snap ->
            snap.copy(classroomInvitations = snap.classroomInvitations.map { if (it.id == invitationId) it.copy(revoked = true) else it })
        }
        if (hasFirebaseSession() && !targetCode.isNullOrBlank()) {
            syncOrEnqueue("classroom_invite_revoke", targetCode, "revoke") {
                collabSync?.revokeClassroomInvite(targetCode) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun sendClassroomMessage(classroomId: String, text: String, attachmentName: String?) {
        val clean = text.trim()
        if (clean.isEmpty() && attachmentName == null) return
        var createdMsg: ClassroomMessage? = null
        mutate { snap ->
            val u = snap.currentUser ?: return@mutate snap
            val senderRole = u.role ?: return@mutate snap
            val msg = ClassroomMessage(
                id = "msg_${uid()}",
                classroomId = classroomId,
                senderId = u.id,
                senderName = u.fullName.ifBlank { u.username },
                senderRole = senderRole,
                text = clean,
                attachmentName = attachmentName,
            ).also { createdMsg = it }
            val att = attachmentName?.let {
                StorageAttachmentRecord("att_${uid()}", u.id, "classroom_message", msg.id, it, "application/octet-stream", 0L)
            }
            snap.copy(
                classrooms = snap.classrooms.map { if (it.id == classroomId) it.copy(messages = it.messages + msg) else it },
                storageAttachments = if (att != null) listOf(att) + snap.storageAttachments else snap.storageAttachments,
            ).withSyncReceipt("classroom_messages", msg.id, "create")
        }
        if (hasFirebaseSession()) createdMsg?.let { m ->
            syncOrEnqueue("classroom_message", m.id, "create") { collabSync?.sendClassroomMessage(m) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun createHomework(
        classroomId: String,
        title: String,
        description: String,
        dueDate: String,
        totalMarks: Double,
        attachmentName: String?,
    ) {
        var createdHw: HomeworkItem? = null
        mutate { snap ->
            val u = snap.currentUser ?: return@mutate snap
            if (u.role != UserRole.TEACHER) return@mutate snap
            val cls = snap.classrooms.firstOrNull { it.id == classroomId } ?: return@mutate snap
            if (cls.teacherId != u.id) return@mutate snap
            val hw = HomeworkItem(
                id = "hw_${uid()}",
                classroomId = classroomId,
                title = title.trim(),
                description = description.trim(),
                dueDate = dueDate,
                totalMarks = totalMarks.coerceAtLeast(1.0),
                attachmentName = attachmentName,
            ).also { createdHw = it }
            val att = if (attachmentName != null && u != null) {
                StorageAttachmentRecord("att_${uid()}", u.id, "homework", hw.id, attachmentName, "application/octet-stream", 0L)
            } else null
            snap.copy(
                classrooms = snap.classrooms.map { if (it.id == classroomId) it.copy(homework = listOf(hw) + it.homework) else it },
                storageAttachments = if (att != null) listOf(att) + snap.storageAttachments else snap.storageAttachments,
            ).withSyncReceipt("homework_assignments", hw.id, "create")
        }
        if (hasFirebaseSession()) createdHw?.let { hw ->
            syncOrEnqueue("homework", hw.id, "create") { collabSync?.createHomework(hw) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun submitHomework(classroomId: String, homeworkId: String, earnedMarks: Double?, isFirstSubmission: Boolean) {
        val beforeLedgerIds = _snapshot.value.pointLedger.mapTo(HashSet()) { it.id }
        val beforeAuditIds = _snapshot.value.studentPointAudit.mapTo(HashSet()) { it.id }
        val beforeAlertIds = _snapshot.value.parentLowMarkAlerts.mapTo(HashSet()) { it.id }
        val beforeEventIds = _snapshot.value.classroomRankEvents.mapTo(HashSet()) { it.id }
        val beforeTop3Ids = _snapshot.value.parentTopThreeAchievements.mapTo(HashSet()) { it.id }
        mutate { snap ->
            val u = snap.currentUser ?: return@mutate snap
            val cls = snap.classrooms.firstOrNull { it.id == classroomId } ?: return@mutate snap
            val hw = cls.homework.firstOrNull { it.id == homeworkId } ?: return@mutate snap
            val updatedHw = hw.copy(mySubmitted = true, submittedCount = hw.submittedCount + 1, myMarksEarned = earnedMarks)
            val updatedCls = cls.copy(homework = cls.homework.map { if (it.id == homeworkId) updatedHw else it })
            var updatedSnap = snap.copy(classrooms = snap.classrooms.map { if (it.id == classroomId) updatedCls else it })
            if (earnedMarks != null) {
                updatedSnap = awardPointsWithAudit(
                    snap = updatedSnap,
                    studentId = u.id,
                    studentName = u.fullName.ifBlank { u.username },
                    sourceType = "homework",
                    sourceId = hw.id,
                    classroomId = classroomId,
                    earnedMarks = earnedMarks,
                    totalMarks = hw.totalMarks,
                    title = hw.title,
                    requestFirstBonus = isFirstSubmission,
                )
            }
            recomputeHistoryAndAchievements(updatedSnap).withSyncReceipt("homework_submissions", hw.id, "submit")
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("homework_submission", "$classroomId:$homeworkId", "submit") {
                collabSync?.submitHomework(classroomId, homeworkId, earnedMarks) ?: PathResult.Success(Unit)
            }
            syncAwardEffects(beforeLedgerIds, beforeAuditIds, beforeAlertIds, beforeEventIds, beforeTop3Ids, classroomId)
        }
    }

    override suspend fun createExam(classroomId: String, title: String, dueDate: String, durationMinutes: Int, questions: List<ExamQuestion>) {
        if (durationMinutes !in 5..300) return
        var createdExam: ExamItem? = null
        mutate { snap ->
            val u = snap.currentUser ?: return@mutate snap
            if (u.role != UserRole.TEACHER) return@mutate snap
            val cls = snap.classrooms.firstOrNull { it.id == classroomId } ?: return@mutate snap
            if (cls.teacherId != u.id) return@mutate snap
            val total = questions.sumOf { it.marks }.ifZero(100.0)
            val exam = ExamItem(
                id = "ex_${uid()}",
                classroomId = classroomId,
                title = title.trim(),
                dueDate = dueDate,
                durationMinutes = durationMinutes,
                totalMarks = total,
                questions = questions,
            ).also { createdExam = it }
            snap.copy(classrooms = snap.classrooms.map { if (it.id == classroomId) it.copy(exams = listOf(exam) + it.exams) else it })
                .withSyncReceipt("exams", exam.id, "create")
        }
        if (hasFirebaseSession()) createdExam?.let { ex ->
            syncOrEnqueue("exam", ex.id, "create") { collabSync?.createExam(ex) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun submitExam(classroomId: String, examId: String, answers: Map<String, String>): PathResult<ExamSubmissionRecord> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        val cls = _snapshot.value.classrooms.firstOrNull { it.id == classroomId } ?: return PathResult.Error("Classroom not found.")
        val exam = cls.exams.firstOrNull { it.id == examId } ?: return PathResult.Error("Exam not found.")

        val autoMarks = exam.questions.sumOf { q ->
            if (q.isMcq && q.correctAnswer.isNotBlank() && answers[q.id]?.trim().equals(q.correctAnswer.trim(), ignoreCase = true)) q.marks else 0.0
        }
        val allMcq = exam.questions.isNotEmpty() && exam.questions.all { it.isMcq }
        val rec = ExamSubmissionRecord(
            id = "exsub_${uid()}",
            examId = examId,
            classroomId = classroomId,
            studentId = u.id,
            studentName = u.fullName.ifBlank { u.username },
            answers = answers,
            marksEarned = autoMarks,
            totalMarks = exam.totalMarks,
            graded = allMcq,
        )
        val beforeLedgerIds = _snapshot.value.pointLedger.mapTo(HashSet()) { it.id }
        val beforeAuditIds = _snapshot.value.studentPointAudit.mapTo(HashSet()) { it.id }
        val beforeAlertIds = _snapshot.value.parentLowMarkAlerts.mapTo(HashSet()) { it.id }
        val beforeEventIds = _snapshot.value.classroomRankEvents.mapTo(HashSet()) { it.id }
        val beforeTop3Ids = _snapshot.value.parentTopThreeAchievements.mapTo(HashSet()) { it.id }
        mutate { snap ->
            val isFirst = snap.examSubmissions.none { it.examId == examId }
            val updatedCls = cls.copy(exams = cls.exams.map { if (it.id == examId) it.copy(submitted = true, marksEarned = if (allMcq) autoMarks else null) else it })
            var next = snap.copy(
                classrooms = snap.classrooms.map { if (it.id == classroomId) updatedCls else it },
                examSubmissions = listOf(rec) + snap.examSubmissions,
            )
            if (allMcq) {
                next = awardPointsWithAudit(next, u.id, rec.studentName, "exam", examId, classroomId, autoMarks, exam.totalMarks, exam.title, isFirst)
            }
            next.withSyncReceipt("exam_submissions", rec.id, "submit")
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("exam_submission", rec.id, "submit") {
                collabSync?.submitExam(rec, cls.teacherId) ?: PathResult.Success(Unit)
            }
            if (allMcq) {
                syncAwardEffects(beforeLedgerIds, beforeAuditIds, beforeAlertIds, beforeEventIds, beforeTop3Ids, classroomId)
            }
        }
        return PathResult.Success(rec)
    }

    override suspend fun gradeExamSubmission(submissionId: String, manualMarks: Double): PathResult<ExamSubmissionRecord> {
        val existing = _snapshot.value.examSubmissions.firstOrNull { it.id == submissionId } ?: return PathResult.Error("Submission not found.")
        val clamped = manualMarks.coerceIn(0.0, existing.totalMarks)
        val updated = existing.copy(marksEarned = clamped, graded = true)
        val beforeLedgerIds = _snapshot.value.pointLedger.mapTo(HashSet()) { it.id }
        val beforeAuditIds = _snapshot.value.studentPointAudit.mapTo(HashSet()) { it.id }
        val beforeAlertIds = _snapshot.value.parentLowMarkAlerts.mapTo(HashSet()) { it.id }
        val beforeEventIds = _snapshot.value.classroomRankEvents.mapTo(HashSet()) { it.id }
        val beforeTop3Ids = _snapshot.value.parentTopThreeAchievements.mapTo(HashSet()) { it.id }
        mutate { snap ->
            var next = snap.copy(examSubmissions = snap.examSubmissions.map { if (it.id == submissionId) updated else it })
            val isFirst = snap.firstSubmissionBonuses.none { it.sourceType == "exam" && it.sourceId == existing.examId }
            next = awardPointsWithAudit(next, existing.studentId, existing.studentName, "exam", existing.examId, existing.classroomId, clamped, existing.totalMarks, "Exam Graded", isFirst)
            next.withSyncReceipt("exam_submissions", submissionId, "grade")
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("exam_submission_grade", submissionId, "grade") {
                collabSync?.gradeExamSubmission(existing.classroomId, submissionId, clamped) ?: PathResult.Success(Unit)
            }
            syncAwardEffects(beforeLedgerIds, beforeAuditIds, beforeAlertIds, beforeEventIds, beforeTop3Ids, existing.classroomId)
        }
        return PathResult.Success(updated)
    }

    override suspend fun markRankEventViewed(eventId: String) {
        val classroomId = _snapshot.value.classroomRankEvents.firstOrNull { it.id == eventId }?.classroomId
        mutate { snap ->
            val u = snap.currentUser ?: return@mutate snap
            if (snap.classroomRankEventViews.any { it.eventId == eventId && it.viewerUserId == u.id }) return@mutate snap
            snap.copy(classroomRankEventViews = snap.classroomRankEventViews + ClassroomRankEventViewRecord(eventId, u.id))
        }
        if (hasFirebaseSession() && !classroomId.isNullOrBlank()) {
            syncOrEnqueue("rank_event_view", "$classroomId:$eventId", "view") {
                collabSync?.markRankEventViewed(classroomId, eventId) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun addFriend(username: String): PathResult<FriendItem> {
        val clean = username.trim().lowercase()
        if (clean.length < 3) return PathResult.Error("Enter a valid username.")
        if (_snapshot.value.blockedUsers.any { it.blockedUsername.equals(clean, true) }) {
            return PathResult.Error("Unblock @$clean before sending a friend request.")
        }
        val me = _snapshot.value.currentUser
        val remoteUid = if (hasFirebaseSession() && collabSync != null) {
            (collabSync.lookupUidByUsername(clean) as? PathResult.Success)?.value
        } else null
        val targetId = remoteUid ?: "fr_${uid()}"
        val friend = FriendItem(targetId, clean, username.trim(), status = "pending")
        mutate { it.copy(friends = listOf(friend) + it.friends.filterNot { f -> f.userId == targetId }).withSyncReceipt("friendships", friend.userId, "request") }
        if (hasFirebaseSession()) {
            if (remoteUid != null && me != null) {
                syncOrEnqueue("friend_request_send", remoteUid, "create") {
                    collabSync?.sendFriendRequest(remoteUid, me.username, clean) ?: PathResult.Success(Unit)
                }
            }
            syncOrEnqueue("friend", friend.userId, "upsert") {
                firestoreSync?.upsertFriendRecord(friend) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(friend)
    }

    override suspend fun respondFriendRequest(userId: String, accept: Boolean) {
        mutate { snap ->
            val next = if (accept) snap.friends.map { if (it.userId == userId) it.copy(status = "accepted") else it }
            else snap.friends.filterNot { it.userId == userId }
            snap.copy(friends = next).withSyncReceipt("friendships", userId, if (accept) "accept" else "reject")
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("friend_request_respond", userId, if (accept) "accept" else "reject") {
                collabSync?.respondFriendRequest(userId, accept) ?: PathResult.Success(Unit)
            }
            if (accept) {
                _snapshot.value.friends.firstOrNull { it.userId == userId }?.let { f ->
                    syncOrEnqueue("friend", userId, "upsert") { firestoreSync?.upsertFriendRecord(f) ?: PathResult.Success(Unit) }
                }
            } else {
                syncOrEnqueue("friend", userId, "delete") { firestoreSync?.deleteOwnedListItem("friends", userId) ?: PathResult.Success(Unit) }
            }
        }
    }

    override suspend fun removeFriend(userId: String) {
        mutate { snap -> snap.copy(friends = snap.friends.filterNot { it.userId == userId }) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("friend_request_remove", userId, "delete") {
                collabSync?.removeFriendRequest(userId) ?: PathResult.Success(Unit)
            }
            syncOrEnqueue("friend", userId, "delete") {
                firestoreSync?.deleteOwnedListItem("friends", userId) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun blockUser(userId: String, username: String, reason: String) {
        var created: BlockedUserRecord? = null
        mutate { snap ->
            val me = snap.currentUser?.id ?: "local"
            val rec = BlockedUserRecord("blk_${uid()}", me, userId, username.trim().lowercase(), reason.trim()).also { created = it }
            snap.copy(
                blockedUsers = listOf(rec) + snap.blockedUsers.filterNot { it.blockedUserId == userId },
                friends = snap.friends.filterNot { it.userId == userId },
            )
        }
        if (hasFirebaseSession()) created?.let { rec ->
            syncOrEnqueue("blocked_user", userId, "upsert") {
                firestoreSync?.upsertBlockedUser(rec) ?: PathResult.Success(Unit)
            }
            syncOrEnqueue("friend", userId, "delete") {
                firestoreSync?.deleteOwnedListItem("friends", userId) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun unblockUser(userId: String) {
        mutate { snap -> snap.copy(blockedUsers = snap.blockedUsers.filterNot { it.blockedUserId == userId }) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("blocked_user", userId, "delete") {
                firestoreSync?.deleteOwnedListItem("blockedUsers", userId) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun createGroup(name: String, description: String): PathResult<StudyGroup> {
        val user = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (name.isBlank()) return PathResult.Error("Group name is required.")
        val code = UUID.randomUUID().toString().replace("-", "").take(6).uppercase()
        val grpId = "grp_${uid()}"
        val group = StudyGroup(grpId, name.trim(), description.trim(), code, user.id, listOf(user.fullName.ifBlank { user.username }))
        val inv = GroupInvitationRecord("ginv_${uid()}", grpId, code, user.id)
        mutate {
            it.copy(
                groups = listOf(group) + it.groups,
                groupInvitations = listOf(inv) + it.groupInvitations,
            ).withSyncReceipt("groups", grpId, "create")
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("group", grpId, "create") {
                collabSync?.createGroup(group, inv) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(group)
    }

    override suspend fun joinGroupByCode(code: String): PathResult<StudyGroup> {
        val user = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        val norm = code.trim().uppercase()
        if (hasFirebaseSession() && collabSync != null) {
            when (val remoteRes = collabSync.joinGroupByCode(norm, user)) {
                is PathResult.Success -> {
                    coroutineContext[VoltSyncCollector]?.recordSuccess()
                    val joined = remoteRes.value
                    mutate { snap ->
                        snap.copy(groups = listOf(joined) + snap.groups.filterNot { it.id == joined.id })
                    }
                    return PathResult.Success(joined)
                }
                is PathResult.Error -> {
                    if (!remoteRes.isOffline) return remoteRes
                    coroutineContext[VoltSyncCollector]?.recordQueuedOffline(remoteRes.message)
                }
            }
        }
        val inv = _snapshot.value.groupInvitations.firstOrNull { it.code.equals(norm, true) && !it.revoked }
        val found = (if (inv != null) _snapshot.value.groups.firstOrNull { it.id == inv.groupId } else _snapshot.value.groups.firstOrNull { it.inviteCode.equals(norm, true) })
            ?: return PathResult.Error("Group code not found locally. Sync online to fetch remote groups.")
        val display = user.fullName.ifBlank { user.username }
        val updated = if (found.memberNames.contains(display)) found else found.copy(memberNames = found.memberNames + display)
        mutate { snap -> snap.copy(groups = snap.groups.map { if (it.id == found.id) updated else it }) }
        return PathResult.Success(updated)
    }

    override suspend fun regenerateGroupInvite(groupId: String): PathResult<GroupInvitationRecord> {
        val user = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        val oldCode = _snapshot.value.groups.firstOrNull { it.id == groupId }?.inviteCode
        val code = UUID.randomUUID().toString().replace("-", "").take(6).uppercase()
        val rec = GroupInvitationRecord("ginv_${uid()}", groupId, code, user.id)
        mutate { snap ->
            snap.copy(
                groups = snap.groups.map { if (it.id == groupId) it.copy(inviteCode = code) else it },
                groupInvitations = listOf(rec) + snap.groupInvitations.map { if (it.groupId == groupId) it.copy(revoked = true) else it },
            )
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("group", groupId, "invite_regen") {
                collabSync?.regenerateGroupInvite(groupId, oldCode, rec) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(rec)
    }

    override suspend fun createChallenge(title: String, format: String, durationDays: Int, participantNames: List<String>): PathResult<ChallengeItem> {
        if (!PathScoringEngine.isValidDurationPresetOrRange(durationDays)) {
            return PathResult.Error("Duration must be between ${PathConstants.MIN_CHALLENGE_DAYS} and ${PathConstants.MAX_CHALLENGE_DAYS} days.")
        }
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        val score = PathScoringEngine.calculateChallengeScore(_snapshot.value.history)
        val self = ChallengeParticipant(u.id, u.fullName.ifBlank { u.username }, score.avgCompletionPercent, score.onScheduleConsistencyPercent, score.totalScore)
        val others = participantNames.filter { it.isNotBlank() }.take(PathConstants.MAX_CHALLENGE_PARTICIPANTS - 1)
            .mapIndexed { idx, name -> ChallengeParticipant("p_${idx}_${uid()}", name.trim()) }
        val start = LocalDate.now()
        val chlId = "chl_${uid()}"
        val challenge = ChallengeItem(chlId, title.trim().ifBlank { "Focus Challenge" }, format, durationDays, start.toString(), start.plusDays(durationDays.toLong()).toString(), participants = listOf(self) + others, dailyHistory = _snapshot.value.history.take(durationDays))
        val pChl = PlannerChallengeRecord("pchl_${uid()}", challenge.title, u.id, durationDays, start.toString(), start.plusDays(durationDays.toLong()).toString())
        val pParts = challenge.participants.map { PlannerChallengeParticipantRecord("pcp_${uid()}", pChl.id, it.userId, it.displayName, it.avgCompletionPercent, it.onScheduleConsistencyPercent) }
        val daily = _snapshot.value.history.take(durationDays).map { h ->
            ChallengeDailyProgressRecord("cdp_${uid()}", chlId, u.id, h.date, h.requiredTotal, h.requiredCompleted, h.onScheduleCompleted, h.completionPercent)
        }
        mutate {
            it.copy(
                challenges = listOf(challenge) + it.challenges,
                plannerChallenges = listOf(pChl) + it.plannerChallenges,
                plannerChallengeParticipants = pParts + it.plannerChallengeParticipants,
                challengeDailyProgress = daily + it.challengeDailyProgress,
            ).withSyncReceipt("challenges", chlId, "create")
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("challenge", chlId, "create") { collabSync?.createChallenge(challenge) ?: PathResult.Success(Unit) }
            daily.forEach { d ->
                syncOrEnqueue("challenge_daily_progress", d.id, "upsert") {
                    collabSync?.recordChallengeDailyProgress(d) ?: PathResult.Success(Unit)
                }
            }
        }
        return PathResult.Success(challenge)
    }

    override suspend fun createSmartMarkAssignment(assignment: SmartMarkAssignment): PathResult<SmartMarkAssignment> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (u.role != UserRole.TEACHER) return PathResult.Error("SmartMark is strictly Teacher-operated.")
        val cls = _snapshot.value.classrooms.firstOrNull { it.id == assignment.classroomId }
            ?: return PathResult.Error("Classroom not found for SmartMark assignment.")
        if (cls.teacherId != u.id) {
            return PathResult.Error("Only the classroom owner can create SmartMark assignments for this classroom.")
        }
        val audit = SmartMarkAuditEntry("aud_${uid()}", assignment.id, null, u.id, u.fullName.ifBlank { u.username }, "created", note = "Created SmartMark ${assignment.type.name} assignment")
        val stored = assignment.copy(teacherId = u.id, auditLog = listOf(audit))
        mutate { it.copy(smartMarkAssignments = listOf(stored) + it.smartMarkAssignments).withSyncReceipt("smartmark_assignments", stored.id, "create") }
        if (hasFirebaseSession()) {
            val memberUids = cls.members.map { it.userId }
            syncOrEnqueue("smartmark_assignment", stored.id, "upsert") {
                collabSync?.upsertSmartMarkAssignment(stored, memberUids) ?: PathResult.Success(Unit)
            }
            syncOrEnqueue("smartmark_audit", audit.id, "create") {
                collabSync?.recordSmartMarkAudit(audit) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(stored)
    }

    override suspend fun saveSmartMarkMarkScheme(assignmentId: String, questions: List<SmartMarkQuestion>, summary: String): PathResult<SmartMarkAssignment> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (u.role != UserRole.TEACHER) return PathResult.Error("Only teachers can edit mark schemes.")
        val existing = _snapshot.value.smartMarkAssignments.firstOrNull { it.id == assignmentId } ?: return PathResult.Error("Assignment not found.")
        if (existing.teacherId != u.id) return PathResult.Error("Only the assignment owner can edit its mark scheme.")
        val total = questions.sumOf { it.maxMarks }.ifZero(existing.totalMarks)
        val updated = existing.copy(questions = questions, markSchemeSummary = summary.trim(), totalMarks = total)
        val audit = SmartMarkAuditEntry("aud_${uid()}", assignmentId, null, u.id, u.fullName.ifBlank { u.username }, "mark_scheme_updated", note = "Saved ${questions.size} rubric questions ($total marks)")
        mutate { snap -> snap.copy(smartMarkAssignments = snap.smartMarkAssignments.map { if (it.id == assignmentId) updated.copy(auditLog = listOf(audit) + it.auditLog) else it }) }
        if (hasFirebaseSession()) {
            val memberUids = _snapshot.value.classrooms.firstOrNull { it.id == updated.classroomId }?.members?.map { it.userId }.orEmpty()
            syncOrEnqueue("smartmark_assignment", updated.id, "upsert") {
                collabSync?.upsertSmartMarkAssignment(updated, memberUids) ?: PathResult.Success(Unit)
            }
            syncOrEnqueue("smartmark_audit", audit.id, "create") {
                collabSync?.recordSmartMarkAudit(audit) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(updated)
    }

    override suspend fun attachSmartMarkFile(assignmentId: String, role: String, fileName: String, mimeType: String, sizeBytes: Long, localPath: String?): PathResult<SmartMarkFileRecord> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (u.role != UserRole.TEACHER) {
            return PathResult.Error("Only teachers can attach SmartMark files.")
        }
        val assignment = _snapshot.value.smartMarkAssignments.firstOrNull { it.id == assignmentId }
            ?: return PathResult.Error("Assignment not found.")
        if (assignment.teacherId != u.id) {
            return PathResult.Error("Only the assignment owner can attach SmartMark files.")
        }
        if (sizeBytes < 0L || sizeBytes > PathConstants.SMARTMARK_MAX_FILE_BYTES) {
            return PathResult.Error("File exceeds the 10 MB SmartMark limit.")
        }
        val rawName = fileName.trim()
        if (rawName.isEmpty() ||
            Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(rawName) ||
            rawName.contains(":") ||
            rawName.contains("..")
        ) {
            return PathResult.Error("Invalid file name. URLs and path traversal are not allowed.")
        }
        val cleanName = rawName.substringAfterLast('/').substringAfterLast('\\').trim()
        if (cleanName.isEmpty() || cleanName == "." || cleanName == "..") {
            return PathResult.Error("Invalid file name.")
        }
        val ext = cleanName.substringAfterLast('.', "").lowercase()
        if (ext.isNotEmpty() && ext !in PathConstants.SMARTMARK_ALLOWED_EXTENSIONS) {
            return PathResult.Error("Unsupported file type .$ext. Allowed: PDF, PNG, JPG, JPEG, DOC, DOCX.")
        }
        val rec = SmartMarkFileRecord("smf_${uid()}", assignmentId, role, cleanName, mimeType, sizeBytes, localPath = localPath)
        mutate { snap ->
            snap.copy(
                smartMarkFiles = listOf(rec) + snap.smartMarkFiles,
                smartMarkAssignments = snap.smartMarkAssignments.map {
                    if (it.id == assignmentId) it.copy(attachedFileNames = it.attachedFileNames + cleanName) else it
                },
            )
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("smartmark_file", rec.id, "create") {
                collabSync?.recordSmartMarkFileMetadata(rec) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(rec)
    }

    override suspend fun addSmartMarkSubmission(assignmentId: String, studentId: String, studentName: String, fileName: String?, scanPages: List<SmartMarkScanOriginalRecord>): PathResult<SmartMarkSubmission> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        val assignment = _snapshot.value.smartMarkAssignments.firstOrNull { it.id == assignmentId }
            ?: return PathResult.Error("Assignment not found.")
        val cls = _snapshot.value.classrooms.firstOrNull { it.id == assignment.classroomId }
            ?: return PathResult.Error("Classroom not found for this SmartMark assignment.")
        val cleanStudentId = studentId.trim()
        if (cleanStudentId.isEmpty() || cleanStudentId.startsWith("stu_")) {
            return PathResult.Error("Select a real student who belongs to this classroom.")
        }
        val isOwnerTeacher = u.role == UserRole.TEACHER && assignment.teacherId == u.id && cls.teacherId == u.id
        val isSelfStudent = u.role == UserRole.STUDENT && u.id == cleanStudentId
        if (!isOwnerTeacher && !isSelfStudent) {
            return PathResult.Error("You do not have permission to add this SmartMark submission.")
        }
        val member = cls.members.firstOrNull { it.userId == cleanStudentId }
            ?: return PathResult.Error("Student is not a member of this classroom.")
        val resolvedName = member.fullName.ifBlank { member.username }.ifBlank { studentName.trim() }
        val total = assignment.totalMarks
        val sub = SmartMarkSubmission("sms_${uid()}", assignmentId, member.userId, resolvedName, fileName, totalMarks = total)
        val stampedPages = scanPages.map { it.copy(assignmentId = assignmentId, submissionId = sub.id) }
        mutate { snap ->
            snap.copy(
                smartMarkAssignments = snap.smartMarkAssignments.map { a ->
                    if (a.id == assignmentId) a.copy(submissions = listOf(sub) + a.submissions) else a
                },
                smartMarkScanOriginals = stampedPages + snap.smartMarkScanOriginals,
            )
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("smartmark_submission", sub.id, "upsert") {
                collabSync?.upsertSmartMarkSubmission(sub, assignment.teacherId) ?: PathResult.Success(Unit)
            }
            if (assignment.teacherId == u.id) {
                stampedPages.forEach { pg ->
                    syncOrEnqueue("smartmark_scan", pg.id, "create") {
                        collabSync?.recordSmartMarkScanMetadata(pg) ?: PathResult.Success(Unit)
                    }
                }
            }
        }
        return PathResult.Success(sub)
    }

    override suspend fun runSmartMarkAiGrade(assignmentId: String, submissionId: String, extractedText: String): PathResult<SmartMarkSubmission> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (u.role != UserRole.TEACHER) return PathResult.Error("Only teachers can run SmartMark AI grading.")
        val assignment = _snapshot.value.smartMarkAssignments.firstOrNull { it.id == assignmentId } ?: return PathResult.Error("Assignment not found.")
        if (assignment.teacherId != u.id) return PathResult.Error("Only the assignment owner can run SmartMark AI grading.")
        val sub = assignment.submissions.firstOrNull { it.id == submissionId } ?: return PathResult.Error("Submission not found.")
        val req = SmartMarkAiRequest(assignment, sub, extractedText.take(PathConstants.MAX_EXTRACTED_TEXT_CHARS), _snapshot.value.settings.language)
        val token = currentAccessToken()

        // Try live Firebase AI Logic first when signed into Firebase; fall back to Render AI (never fake grades!)
        val outcome = if (hasFirebaseSession()) {
            when (val fb = sparkSmartMarkAi.evaluateSubmission(req, token)) {
                is AiOutcome.Success -> fb
                is AiOutcome.Error -> fb
                is AiOutcome.Unavailable -> remote.evaluateSubmission(req, token)
            }
        } else {
            when (val srv = remote.evaluateSubmission(req, token)) {
                is AiOutcome.Success -> srv
                is AiOutcome.Error -> srv
                is AiOutcome.Unavailable -> sparkSmartMarkAi.evaluateSubmission(req, token)
            }
        }

        return when (outcome) {
            is AiOutcome.Success -> {
                val draft = outcome.data
                val updated = sub.copy(
                    status = SmartMarkSubmissionStatus.AI_GRADED,
                    aiTotalMarks = draft.totalSuggestedMarks,
                    finalTotalMarks = draft.totalSuggestedMarks,
                    questionResults = draft.questionResults,
                    teacherNote = draft.teacherSummaryNote,
                )
                val audit = SmartMarkAuditEntry("aud_${uid()}", assignmentId, submissionId, u.id, u.fullName.ifBlank { u.username }, "ai_graded", newMarks = draft.totalSuggestedMarks, note = "Live AI draft (${outcome.provider} · ${outcome.modelId})")
                mutate { snap ->
                    snap.copy(
                        smartMarkAssignments = snap.smartMarkAssignments.map { a ->
                            if (a.id != assignmentId) a else a.copy(submissions = a.submissions.map { if (it.id == submissionId) updated else it }, auditLog = listOf(audit) + a.auditLog)
                        },
                        voltUsageEvents = listOf(VoltUsageEventRecord("vue_${uid()}", u.id, outcome.modelId, "smartmark", extractedText.length, draft.teacherSummaryNote.length, draft.latencyMs)) + snap.voltUsageEvents,
                    )
                }
                if (hasFirebaseSession()) {
                    syncOrEnqueue("smartmark_submission", updated.id, "upsert") {
                        collabSync?.upsertSmartMarkSubmission(updated, assignment.teacherId) ?: PathResult.Success(Unit)
                    }
                    syncOrEnqueue("smartmark_audit", audit.id, "create") {
                        collabSync?.recordSmartMarkAudit(audit) ?: PathResult.Success(Unit)
                    }
                }
                PathResult.Success(updated)
            }
            is AiOutcome.Unavailable -> PathResult.Error(outcome.reason, isOffline = true)
            is AiOutcome.Error -> PathResult.Error(outcome.message)
        }
    }

    override suspend fun overrideSmartMarkScore(assignmentId: String, submissionId: String, newMarks: Double, teacherNote: String): PathResult<SmartMarkSubmission> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (u.role != UserRole.TEACHER) return PathResult.Error("Only teachers can edit SmartMark grades.")
        val assignment = _snapshot.value.smartMarkAssignments.firstOrNull { it.id == assignmentId } ?: return PathResult.Error("Assignment not found.")
        if (assignment.teacherId != u.id) return PathResult.Error("Only the assignment owner can override scores.")
        val sub = assignment.submissions.firstOrNull { it.id == submissionId } ?: return PathResult.Error("Submission not found.")
        val clamped = newMarks.coerceIn(0.0, assignment.totalMarks)
        val updated = sub.copy(status = SmartMarkSubmissionStatus.TEACHER_REVIEWED, finalTotalMarks = clamped, teacherNote = teacherNote.trim())
        val audit = SmartMarkAuditEntry("aud_${uid()}", assignmentId, submissionId, u.id, u.fullName.ifBlank { u.username }, "manual_override", sub.finalTotalMarks, clamped, teacherNote.trim().ifBlank { "Manual teacher correction" })
        mutate { snap ->
            snap.copy(smartMarkAssignments = snap.smartMarkAssignments.map { a ->
                if (a.id != assignmentId) a else a.copy(submissions = a.submissions.map { if (it.id == submissionId) updated else it }, auditLog = listOf(audit) + a.auditLog)
            })
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("smartmark_submission", updated.id, "upsert") {
                collabSync?.upsertSmartMarkSubmission(updated, assignment.teacherId) ?: PathResult.Success(Unit)
            }
            syncOrEnqueue("smartmark_audit", audit.id, "create") {
                collabSync?.recordSmartMarkAudit(audit) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(updated)
    }

    override suspend fun releaseSmartMarkSubmission(assignmentId: String, submissionId: String): PathResult<SmartMarkSubmission> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (u.role != UserRole.TEACHER) return PathResult.Error("Only teachers can release SmartMark results.")
        val assignment = _snapshot.value.smartMarkAssignments.firstOrNull { it.id == assignmentId } ?: return PathResult.Error("Assignment not found.")
        if (assignment.teacherId != u.id) return PathResult.Error("Only the assignment owner can release results.")
        val cls = _snapshot.value.classrooms.firstOrNull { it.id == assignment.classroomId }
        val sub = assignment.submissions.firstOrNull { it.id == submissionId } ?: return PathResult.Error("Submission not found.")
        if (cls != null && cls.members.none { it.userId == sub.studentId }) {
            return PathResult.Error("Cannot release SmartMark result or award points to a non-member.")
        }
        val finalMarks = sub.finalTotalMarks ?: sub.aiTotalMarks ?: 0.0
        val updated = sub.copy(status = SmartMarkSubmissionStatus.RELEASED, releasedAt = System.currentTimeMillis(), finalTotalMarks = finalMarks)
        val audit = SmartMarkAuditEntry("aud_${uid()}", assignmentId, submissionId, u.id, u.fullName.ifBlank { u.username }, "released", newMarks = finalMarks, note = "Released to student & parent.")
        val beforeLedgerIds = _snapshot.value.pointLedger.mapTo(HashSet()) { it.id }
        val beforeAuditIds = _snapshot.value.studentPointAudit.mapTo(HashSet()) { it.id }
        val beforeAlertIds = _snapshot.value.parentLowMarkAlerts.mapTo(HashSet()) { it.id }
        val beforeEventIds = _snapshot.value.classroomRankEvents.mapTo(HashSet()) { it.id }
        val beforeTop3Ids = _snapshot.value.parentTopThreeAchievements.mapTo(HashSet()) { it.id }
        mutate { snap ->
            val isFirst = snap.firstSubmissionBonuses.none { it.sourceType == "smartmark" && it.sourceId == assignmentId }
            var next = snap.copy(
                smartMarkAssignments = snap.smartMarkAssignments.map { a ->
                    if (a.id != assignmentId) a else a.copy(submissions = a.submissions.map { if (it.id == submissionId) updated else it }, auditLog = listOf(audit) + a.auditLog)
                },
                notifications = listOf(NotificationItem("ntf_${uid()}", sub.studentId, "smartmark_release", "SmartMark Result Released", "${assignment.title}: $finalMarks / ${assignment.totalMarks}")) + snap.notifications,
            )
            next = awardPointsWithAudit(next, sub.studentId, sub.studentName, "smartmark", assignmentId, assignment.classroomId, finalMarks, assignment.totalMarks, "SmartMark: ${assignment.title}", isFirst)
            next
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("smartmark_submission", updated.id, "upsert") {
                collabSync?.upsertSmartMarkSubmission(updated, assignment.teacherId) ?: PathResult.Success(Unit)
            }
            syncOrEnqueue("smartmark_audit", audit.id, "create") {
                collabSync?.recordSmartMarkAudit(audit) ?: PathResult.Success(Unit)
            }
            syncAwardEffects(beforeLedgerIds, beforeAuditIds, beforeAlertIds, beforeEventIds, beforeTop3Ids, assignment.classroomId)
        }
        return PathResult.Success(updated)
    }

    override suspend fun addQuestionBankEntry(entry: QuestionBankEntry) {
        mutate { it.copy(questionBank = listOf(entry) + it.questionBank) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("question_bank", entry.id, "upsert") {
                firestoreSync?.upsertQuestionBankEntry(entry) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun toggleRevisionRecommendation(id: String) {
        var updated: RevisionRecommendation? = null
        mutate { snap ->
            snap.copy(
                revisionRecommendations = snap.revisionRecommendations.map {
                    if (it.id == id) it.copy(completed = !it.completed).also { r -> updated = r } else it
                },
            )
        }
        if (hasFirebaseSession()) updated?.let { r ->
            syncOrEnqueue("revision_rec", r.id, "upsert") {
                firestoreSync?.upsertRevisionRecommendation(r) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun createParentInvite(studentUsername: String): PathResult<ParentInvitation> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (studentUsername.isBlank()) return PathResult.Error("Enter the student's username.")
        val invite = ParentInvitation("pinv_${uid()}", UUID.randomUUID().toString().replace("-", "").take(6).uppercase(), u.id, studentUsername.trim().lowercase(), System.currentTimeMillis() + PathConstants.PARENT_INVITE_EXPIRATION_MS, "pending")
        val audit = ParentConnectionAuditRecord("pca_${uid()}", u.id, studentUsername.trim().lowercase(), "invited", "24h code generated")
        mutate { it.copy(parentInvitations = listOf(invite) + it.parentInvitations, parentConnectionAudit = listOf(audit) + it.parentConnectionAudit) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("parent_invite", invite.code, "create") {
                collabSync?.createParentInvitation(invite) ?: PathResult.Success(Unit)
            }
            syncOrEnqueue("parent_connection_audit", audit.id, "create") {
                collabSync?.createParentConnectionAudit(audit, inviteCode = invite.code) ?: PathResult.Success(Unit)
            }
        }
        return PathResult.Success(invite)
    }

    override suspend fun approveParentInvite(code: String): PathResult<ParentChildLink> {
        val u = _snapshot.value.currentUser ?: return PathResult.Error("Sign in required.")
        if (hasFirebaseSession() && collabSync != null) {
            when (val remoteRes = collabSync.approveParentInvite(code, u)) {
                is PathResult.Success -> {
                    coroutineContext[VoltSyncCollector]?.recordSuccess()
                    val link = remoteRes.value
                    mutate { snap -> snap.copy(parentLinks = listOf(link) + snap.parentLinks.filterNot { it.id == link.id }) }
                    return PathResult.Success(link)
                }
                is PathResult.Error -> {
                    if (!remoteRes.isOffline) return remoteRes
                    coroutineContext[VoltSyncCollector]?.recordQueuedOffline(remoteRes.message)
                }
            }
        }
        val inv = _snapshot.value.parentInvitations.firstOrNull { it.code.equals(code.trim(), true) } ?: return PathResult.Error("Invite code not found.")
        if (inv.expiresAt < System.currentTimeMillis()) return PathResult.Error("This invitation expired after 24 hours.")
        val link = ParentChildLink("plink_${uid()}", u.id, u.fullName.ifBlank { u.username }, u.username, "active", u.pathPoints, u.streakDays, weeklyFocusMinutes = _snapshot.value.focusSessions.sumOf { it.completedMinutes })
        val audit = ParentConnectionAuditRecord("pca_${uid()}", inv.parentId, u.id, "approved", "Student approved parent link")
        mutate { snap ->
            snap.copy(
                parentLinks = listOf(link) + snap.parentLinks,
                parentInvitations = snap.parentInvitations.map { if (it.id == inv.id) it.copy(status = "accepted") else it },
                parentConnectionAudit = listOf(audit) + snap.parentConnectionAudit,
            )
        }
        return PathResult.Success(link)
    }

    override suspend fun revokeParentLink(linkId: String) {
        var createdAudit: ParentConnectionAuditRecord? = null
        mutate { snap ->
            val link = snap.parentLinks.firstOrNull { it.id == linkId } ?: return@mutate snap
            val suffix = "_${link.studentId}"
            val parsedParentId = if (linkId.startsWith("plink_") && linkId.endsWith(suffix)) {
                linkId.removePrefix("plink_").removeSuffix(suffix)
            } else {
                snap.currentUser?.id ?: "local"
            }
            val audit = ParentConnectionAuditRecord("pca_${uid()}", parsedParentId, link.studentId, "revoked", "Parent access revoked").also { createdAudit = it }
            snap.copy(parentLinks = snap.parentLinks.filterNot { it.id == linkId }, parentConnectionAudit = listOf(audit) + snap.parentConnectionAudit)
        }
        if (hasFirebaseSession()) {
            syncOrEnqueue("parent_link_revoke", linkId, "revoke") {
                collabSync?.revokeParentLink(linkId) ?: PathResult.Success(Unit)
            }
            createdAudit?.let { a ->
                syncOrEnqueue("parent_connection_audit", a.id, "create") {
                    collabSync?.createParentConnectionAudit(a) ?: PathResult.Success(Unit)
                }
            }
        }
    }

    override suspend fun acknowledgeLowMarkAlert(alertId: String) {
        mutate { snap -> snap.copy(parentLowMarkAlerts = snap.parentLowMarkAlerts.map { if (it.id == alertId) it.copy(acknowledged = true) else it }) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("parent_alert_ack", alertId, "ack") {
                collabSync?.acknowledgeLowMarkAlert(alertId) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun generateWeeklyParentReport(studentId: String): PathResult<ParentWeeklyReportRecord> {
        val token = currentAccessToken()
        val remoteRes = if (!hasFirebaseSession()) remote.fetchWeeklyParentReport(token) else PathResult.Error("Using Firestore", isOffline = true)
        if (remoteRes is PathResult.Success) {
            mutate { it.copy(parentWeeklyReports = listOf(remoteRes.value) + it.parentWeeklyReports) }
            return remoteRes
        }
        // Honest local aggregation from on-device history & ledger (zero fabricated marks)
        val snap = _snapshot.value
        val today = LocalDate.now()
        val start = today.minusDays(6).toString()
        val weekHist = snap.history.filter { it.date >= start }
        val avgComp = if (weekHist.isEmpty()) 0.0 else weekHist.map { it.completionPercent }.average()
        val effectiveStudentId = studentId.ifBlank { snap.currentUser?.id.orEmpty() }
        val ledger = snap.pointLedger.filter { it.studentId == effectiveStudentId || effectiveStudentId.isBlank() }
        val avgMark = if (ledger.isEmpty()) 0.0 else ledger.map { if (it.totalMarks > 0) (it.marksEarned / it.totalMarks) * 100.0 else 0.0 }.average()
        val focusMin = snap.focusSessions.sumOf { it.completedMinutes }
        val lowCount = snap.parentLowMarkAlerts.count { !it.acknowledged }
        val report = ParentWeeklyReportRecord(
            id = "pwr_${uid()}",
            studentId = effectiveStudentId,
            weekStartDate = start,
            weekEndDate = today.toString(),
            totalFocusMinutes = focusMin,
            requiredCompletionPercent = avgComp,
            averageMarkPercent = avgMark,
            lowMarkCount = lowCount,
            summaryText = "Weekly summary: $focusMin focus min · ${"%.0f".format(avgComp)}% task completion · ${"%.0f".format(avgMark)}% avg mark.",
        )
        if (hasFirebaseSession() && brokerClient.isConfigured) {
            val idToken = firebaseIdTokenProvider()?.takeIf { it.isNotBlank() }
            if (!idToken.isNullOrBlank()) {
                when (val brokerRes = brokerClient.generateWeeklyParentReport(idToken, effectiveStudentId)) {
                    is PathResult.Success -> {
                        coroutineContext[VoltSyncCollector]?.recordSuccess()
                        mutate { it.copy(parentWeeklyReports = listOf(brokerRes.value) + it.parentWeeklyReports.filterNot { r -> r.id == brokerRes.value.id }) }
                        return brokerRes
                    }
                    is PathResult.Error -> {
                        if (!brokerRes.isOffline) return brokerRes
                        coroutineContext[VoltSyncCollector]?.recordQueuedOffline(brokerRes.message)
                    }
                }
            }
        }
        mutate { it.copy(parentWeeklyReports = listOf(report) + it.parentWeeklyReports) }
        return PathResult.Success(report)
    }

    override suspend fun sendVoltMessage(text: String, attachment: VoltAttachmentMeta?, extractedText: String?): PathResult<VoltMessage> {
        val clean = text.trim()
        if (clean.isEmpty() && attachment == null) return PathResult.Error("Write a message or attach a file.")
        val todayUtc = VoltActionCatalog.utcToday()
        val userMsg = VoltMessage("vm_${uid()}", "user", clean.ifBlank { "Attached ${attachment?.fileName}" }, attachment = attachment)
        val snap = _snapshot.value
        val usedToday = if (snap.voltActionDate == todayUtc) snap.voltActionsUsedToday else 0
        val historyForAi = snap.voltMessages
            .takeLast(VoltAiRequest.MAX_HISTORY_MESSAGES)
            .map { msg ->
                val act = msg.pendingAction
                if (msg.role == "assistant" && act != null && act.confirmed) {
                    msg.copy(content = "${msg.content}\n[Action confirmed and applied: ${act.actionType}]")
                } else {
                    msg
                }
            }
        val contextScope = VoltContextBuilder.selectContextScope(clean, historyForAi)
        val contextJson = VoltContextBuilder.buildContextJson(snap, contextScope)
        val req = VoltAiRequest(
            userMessage = clean,
            conversationHistory = historyForAi,
            attachment = attachment,
            attachmentText = extractedText?.take(PathConstants.MAX_EXTRACTED_TEXT_CHARS),
            language = snap.settings.language,
            actionsUsedToday = usedToday,
            contextJson = contextJson,
        )
        val token = currentAccessToken()
        val hasFb = hasFirebaseSession()

        // 1) Route authenticated Firebase sessions directly to Path11 /api/volt/chat with the
        //    verified Firebase ID token so client-side Firebase AI Logic errors cannot block it.
        val liveOutcome = if (hasFb) {
            val idToken = firebaseIdTokenProvider()?.takeIf { it.isNotBlank() }
            remote.generateReply(req, idToken)
        } else {
            when (val srv = remote.generateReply(req, token)) {
                is AiOutcome.Success -> srv
                is AiOutcome.Error -> srv
                is AiOutcome.Unavailable -> sparkVoltAi.generateReply(req, token)
            }
        }

        var effectiveDate = todayUtc
        var effectiveUsed = usedToday
        val assistantMsg = when (liveOutcome) {
            is AiOutcome.Success -> {
                _isOnline.value = true
                liveOutcome.data.serverActionDate?.let { effectiveDate = it }
                liveOutcome.data.serverActionsUsedToday?.let { effectiveUsed = it.coerceIn(0, PathConstants.VOLT_ACTION_DAILY_LIMIT) }
                val usage = VoltUsageEventRecord("vue_${uid()}", snap.currentUser?.id ?: "local", liveOutcome.modelId, if (attachment != null) "multimodal" else "chat", clean.length + (extractedText?.length ?: 0), liveOutcome.data.text.length, liveOutcome.data.latencyMs)
                mutate { it.copy(voltMessages = it.voltMessages + userMsg, voltUsageEvents = listOf(usage) + it.voltUsageEvents) }
                VoltMessage("vm_${uid()}", "assistant", liveOutcome.data.text, liveOutcome.data.mood, pendingAction = liveOutcome.data.pendingAction)
            }
            is AiOutcome.Error -> {
                mutate { it.copy(voltMessages = it.voltMessages + userMsg) }
                if (hasFirebaseSession()) {
                    syncOrEnqueue("volt_message", userMsg.id, "upsert") { firestoreSync?.syncVoltMessageFull(userMsg) ?: PathResult.Success(Unit) }
                }
                return PathResult.Error(liveOutcome.message)
            }
            is AiOutcome.Unavailable -> {
                // Report API/connectivity failures transparently — never silently fall back to an offline command parser.
                mutate { it.copy(voltMessages = it.voltMessages + userMsg) }
                if (hasFirebaseSession()) {
                    syncOrEnqueue("volt_message", userMsg.id, "upsert") { firestoreSync?.syncVoltMessageFull(userMsg) ?: PathResult.Success(Unit) }
                }
                if (liveOutcome.errorKind == VoltErrorKind.NETWORK || liveOutcome.errorKind == VoltErrorKind.TIMEOUT) {
                    _isOnline.value = false
                }
                val isConnectivityIssue = liveOutcome.errorKind == null ||
                    liveOutcome.errorKind == VoltErrorKind.NETWORK ||
                    liveOutcome.errorKind == VoltErrorKind.TIMEOUT ||
                    liveOutcome.errorKind == VoltErrorKind.PROVIDER_UNAVAILABLE ||
                    liveOutcome.errorKind == VoltErrorKind.MISSING_CONFIG
                return PathResult.Error(liveOutcome.reason, isOffline = isConnectivityIssue)
            }
        }
        mutate { it.copy(voltMessages = it.voltMessages + assistantMsg, voltActionDate = effectiveDate, voltActionsUsedToday = effectiveUsed) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("volt_message", userMsg.id, "upsert") { firestoreSync?.syncVoltMessageFull(userMsg) ?: PathResult.Success(Unit) }
            syncOrEnqueue("volt_message", assistantMsg.id, "upsert") { firestoreSync?.syncVoltMessageFull(assistantMsg) ?: PathResult.Success(Unit) }
        }
        return PathResult.Success(assistantMsg)
    }

    private fun voltInternetRequiredMessage(lang: AppLanguage): String = lang.tx(
        "Internet connection is required for this action. Connect and try again — no data was changed and no quota was used.",
        "يلزم الاتصال بالإنترنت لتنفيذ هذا الإجراء. اتصل وحاول مجدداً — لم تتغير أي بيانات ولم يُخصم أي رصيد.",
        "Une connexion Internet est requise pour cette action. Reconnectez-vous et réessayez — aucune donnée modifiée, 0 quota utilisé.",
    )

    override suspend fun confirmVoltPendingAction(messageId: String): PathResult<String> =
        when (val r = confirmVoltPendingActionWithOutcome(messageId)) {
            is PathResult.Success -> PathResult.Success(r.value.message)
            is PathResult.Error -> r
        }

    override suspend fun confirmVoltPendingActionWithOutcome(messageId: String): PathResult<VoltConfirmationOutcome> {
        val initialLang = _snapshot.value.settings.language
        val claimed = voltConfirmMutex.withLock {
            if (messageId in inFlightVoltActionIds) {
                false
            } else {
                inFlightVoltActionIds.add(messageId)
                true
            }
        }
        if (!claimed) {
            return PathResult.Error(
                initialLang.tx(
                    "This action is already being applied. Please wait.",
                    "جارٍ تنفيذ هذا الإجراء بالفعل. يرجى الانتظار.",
                    "Cette action est déjà en cours d'exécution. Veuillez patienter.",
                ),
            )
        }

        try {
            val todayUtc = VoltActionCatalog.utcToday()
            val snap = _snapshot.value
            val lang = snap.settings.language
            val msg = snap.voltMessages.firstOrNull { it.id == messageId }
                ?: return PathResult.Error(lang.tx("Action not found.", "تعذر العثور على الإجراء.", "Action introuvable."))
            val action = msg.pendingAction
                ?: return PathResult.Error(lang.tx("No pending action.", "لا يوجد إجراء معلق.", "Aucune action en attente."))
            if (action.confirmed) {
                return PathResult.Error(lang.tx("Action already applied.", "تم تنفيذ هذا الإجراء بالفعل.", "Action déjà appliquée."))
            }

            // Stage 2B: Enforce terminal / uncertain statuses before any network call or mutation.
            when (action.serverStatus) {
                "expired" -> return PathResult.Error(
                    lang.tx(
                        "This pending action has expired. Ask VOLT to create a new one.",
                        "انتهت صلاحية هذا الإجراء المعلق. اطلب من VOLT إنشاء إجراء جديد.",
                        "Cette action en attente a expiré. Demandez à VOLT d'en créer une nouvelle.",
                    ),
                )
                "cancelled" -> return PathResult.Error(
                    lang.tx(
                        "This action was cancelled.",
                        "تم إلغاء هذا الإجراء.",
                        "Cette action a été annulée.",
                    ),
                )
                "succeeded" -> return PathResult.Error(
                    lang.tx(
                        "Action already applied.",
                        "تم تنفيذ هذا الإجراء بالفعل.",
                        "Action déjà appliquée.",
                    ),
                )
                "failed" -> return PathResult.Error(
                    lang.tx(
                        "This action previously failed and cannot be replayed. Ask VOLT to try again.",
                        "فشل هذا الإجراء سابقاً ولا يمكن إعادة تشغيله. اطلب من VOLT المحاولة مجدداً.",
                        "Cette action a échoué précédemment et ne peut pas être rejouée. Demandez à VOLT de réessayer.",
                    ),
                )
                "executing", "reconciliation_required" -> return PathResult.Error(
                    lang.tx(
                        "Execution status is uncertain. Tap Check Status to verify with the server before retrying.",
                        "حالة تنفيذ الإجراء غير مؤكدة. اضغط على «تحقق من الحالة» للتأكد من الخادم قبل إعادة المحاولة.",
                        "L'état d'exécution est incertain. Appuyez sur Vérifier le statut avant de réessayer.",
                    ),
                )
            }

            val canonicalType = VoltActionCatalog.canonicalize(action.actionType)
            val spec = VoltActionCatalog.specFor(canonicalType)
                ?: return PathResult.Error(
                    lang.tx(
                        "Unsupported VOLT action: ${action.actionType}",
                        "إجراء VOLT غير مدعوم: ${action.actionType}",
                        "Action VOLT non prise en charge : ${action.actionType}",
                    ),
                )
            if (!VoltActionCatalog.isAuthorized(spec, snap.currentUser?.role)) {
                return PathResult.Error(
                    lang.tx(
                        "You do not have permission to perform this action with your account role.",
                        "ليس لديك صلاحية لتنفيذ هذا الإجراء بنوع حسابك الحالي.",
                        "Vous n'avez pas l'autorisation d'exécuter cette action avec votre rôle.",
                    ),
                )
            }

            // Validate structured preview state before any network call or mutation.
            val preview = VoltActionPreviewBuilder.build(action, snap, lang)
            if (preview.isAmbiguous) {
                return PathResult.Error(
                    preview.clarificationMessage ?: lang.tx(
                        "This action is missing required details. Please clarify before confirming.",
                        "هذا الإجراء ينقصه تفاصيل مطلوبة. يرجى التوضيح قبل التأكيد.",
                        "Des détails requis manquent pour cette action. Veuillez préciser avant de confirmer.",
                    ),
                )
            }

            val consumesQuota = spec.consumesQuota
            val requiresInternet = consumesQuota

            // Stage 2A/2B offline policy: all quota-consuming actions strictly require internet and server authorization.
            if (requiresInternet && networkAvailableProvider != null && !networkAvailableProvider.invoke()) {
                _isOnline.value = false
                return PathResult.Error(voltInternetRequiredMessage(lang), isOffline = true)
            }

            var effectiveDate = todayUtc
            var currentUsed = if (snap.voltActionDate == todayUtc) snap.voltActionsUsedToday else 0
            if (consumesQuota && !PathScoringEngine.canUseVoltAction(currentUsed)) {
                return PathResult.Error(
                    lang.tx(
                        "Daily VOLT action limit (${PathConstants.VOLT_ACTION_DAILY_LIMIT}/day) reached.",
                        "تم الوصول إلى الحد اليومي لإجراءات VOLT (${PathConstants.VOLT_ACTION_DAILY_LIMIT} يومياً).",
                        "Limite quotidienne d'actions VOLT (${PathConstants.VOLT_ACTION_DAILY_LIMIT}/jour) atteinte.",
                    ),
                )
            }

            val hasConfiguredBrokerSession = hasFirebaseSession() && brokerClient.isConfigured
            val idToken = if (hasConfiguredBrokerSession) {
                firebaseIdTokenProvider()?.takeIf { it.isNotBlank() }
            } else null
            if (requiresInternet && hasConfiguredBrokerSession && idToken == null) {
                return PathResult.Error(
                    lang.tx(
                        "Please sign in online to verify your session before running this action.",
                        "يرجى تسجيل الدخول عبر الإنترنت للتحقق من جلستك قبل تنفيذ هذا الإجراء.",
                        "Veuillez vous connecter en ligne pour vérifier votre session avant d'exécuter cette action.",
                    ),
                )
            }

            // Stage 2B: Server-managed pending-action ledger path (confirm -> persist executing -> execute -> complete).
            if (action.serverManaged && hasConfiguredBrokerSession && (idToken != null || requiresInternet)) {
                val expectedHash = action.payloadHash?.trim()?.takeIf { it.isNotEmpty() }
                    ?: return PathResult.Error(
                        lang.tx(
                            "Action integrity proof is missing. Ask VOLT to propose the action again.",
                            "بيانات التحقق من سلامة الإجراء مفقودة. اطلب من VOLT اقتراح الإجراء مجدداً.",
                            "La preuve d'intégrité de l'action est manquante. Demandez à VOLT de reproposer l'action.",
                        ),
                    )
                val activeToken = idToken
                    ?: return PathResult.Error(voltInternetRequiredMessage(lang), isOffline = true)

                val claimRes = brokerClient.confirmVoltAction(
                    firebaseIdToken = activeToken,
                    actionId = action.id,
                    payloadHash = expectedHash,
                    paramsJson = action.paramsJson,
                )
                val claim = when (claimRes) {
                    is com.path.app.data.firebase.VoltBrokerResult.Success -> {
                        _isOnline.value = true
                        claimRes.value
                    }
                    is com.path.app.data.firebase.VoltBrokerResult.Error -> {
                        if (claimRes.isOffline) _isOnline.value = false
                        val nextStatus = mapServerErrorToStatus(claimRes.errorCode, claimRes.actionStatus)
                        if (nextStatus != null || (claimRes.date != null && claimRes.countUsed != null)) {
                            mutate { cur ->
                                cur.copy(
                                    voltActionDate = claimRes.date ?: cur.voltActionDate,
                                    voltActionsUsedToday = claimRes.countUsed ?: cur.voltActionsUsedToday,
                                    voltMessages = cur.voltMessages.map { m ->
                                        if (m.id == messageId && m.pendingAction != null) {
                                            m.copy(
                                                pendingAction = m.pendingAction.copy(
                                                    serverStatus = nextStatus ?: m.pendingAction.serverStatus,
                                                    confirmed = nextStatus == "succeeded",
                                                ),
                                            )
                                        } else m
                                    },
                                )
                            }
                        }
                        val errText = if (claimRes.isOffline && requiresInternet) {
                            voltInternetRequiredMessage(lang)
                        } else {
                            localizeLedgerError(lang, claimRes.errorCode, claimRes.message)
                        }
                        return PathResult.Error(errText, isOffline = claimRes.isOffline)
                    }
                }

                // Persist server-issued canonical fields & executing state BEFORE running local mutation.
                val serverDate = claim.quotaDate.ifBlank { todayUtc }
                val executingAction = action.copy(
                    actionType = claim.actionType,
                    paramsJson = claim.paramsJson,
                    payloadHash = claim.payloadHash,
                    consumesQuota = claim.consumesQuota,
                    sensitive = claim.sensitive,
                    serverStatus = "executing",
                    executionToken = claim.executionToken,
                )
                mutate { cur ->
                    cur.copy(
                        voltMessages = cur.voltMessages.map { m ->
                            if (m.id == messageId) m.copy(pendingAction = executingAction) else m
                        },
                    )
                }

                // Execute strictly using the server-verified canonical actionType and paramsJson
                // while capturing real cloud write evidence for Stage 2D verification.
                val syncCollector = VoltSyncCollector()
                val execOutcome = withContext(syncCollector) {
                    voltExecutor.execute(executingAction, snap, this@DefaultPathRepository, serverDate)
                }
                if (execOutcome is PathResult.Error) {
                    val failReport = brokerClient.completeVoltAction(
                        firebaseIdToken = activeToken,
                        actionId = claim.actionId,
                        executionToken = claim.executionToken,
                        outcome = "failed",
                        failureReason = execOutcome.message,
                        syncStatus = VoltSyncStatus.LOCAL_ONLY.toWireValue(),
                        localVerified = false,
                        cloudVerified = false,
                    )
                    when (failReport) {
                        is com.path.app.data.firebase.VoltBrokerResult.Success -> {
                            _isOnline.value = true
                            val done = failReport.value
                            mutate { cur ->
                                cur.copy(
                                    voltActionDate = done.date.ifBlank { cur.voltActionDate },
                                    voltActionsUsedToday = done.countUsed,
                                    voltMessages = cur.voltMessages.map { m ->
                                        if (m.id == messageId) {
                                            m.copy(
                                                pendingAction = executingAction.copy(
                                                    serverStatus = "failed",
                                                    executionToken = null,
                                                    confirmed = false,
                                                    syncStatus = VoltSyncStatus.LOCAL_ONLY,
                                                    localVerified = false,
                                                    cloudVerified = false,
                                                ),
                                            )
                                        } else m
                                    },
                                )
                            }
                        }
                        is com.path.app.data.firebase.VoltBrokerResult.Error -> {
                            if (failReport.isOffline) _isOnline.value = false
                            mutate { cur ->
                                cur.copy(
                                    voltMessages = cur.voltMessages.map { m ->
                                        if (m.id == messageId) {
                                            m.copy(
                                                pendingAction = executingAction.copy(
                                                    serverStatus = "reconciliation_required",
                                                    confirmed = false,
                                                    syncStatus = VoltSyncStatus.RECONCILIATION_REQUIRED,
                                                    localVerified = false,
                                                    cloudVerified = false,
                                                ),
                                            )
                                        } else m
                                    },
                                )
                            }
                        }
                    }
                    return execOutcome
                }

                val execRes = (execOutcome as PathResult.Success).value
                val syncEvidence = syncCollector.snapshot()
                val resolvedSyncStatus = VoltActionVerificationPolicy.resolveSyncStatus(
                    actionType = claim.actionType,
                    localVerified = execRes.localVerified,
                    hasCloudSession = hasFirebaseSession(),
                    snapshot = syncEvidence,
                    overrideStatus = execRes.syncStatusOverride,
                )
                val cloudVerified = resolvedSyncStatus == VoltSyncStatus.SYNCED
                val ledgerOutcome = if (execRes.localVerified) "succeeded" else "reconciliation_required"
                val completeRes = brokerClient.completeVoltAction(
                    firebaseIdToken = activeToken,
                    actionId = claim.actionId,
                    executionToken = claim.executionToken,
                    outcome = ledgerOutcome,
                    syncStatus = resolvedSyncStatus.toWireValue(),
                    localVerified = execRes.localVerified,
                    cloudVerified = cloudVerified,
                )
                return when (completeRes) {
                    is com.path.app.data.firebase.VoltBrokerResult.Success -> {
                        _isOnline.value = true
                        val done = completeRes.value
                        val resolvedDate = done.date.ifBlank { serverDate }
                        val resolvedUsed = done.countUsed
                        val charged = done.quotaConsumed
                        val finalSyncStatus = VoltSyncStatus.fromWireValue(done.syncStatus) ?: resolvedSyncStatus
                        val finalCloudVerified = finalSyncStatus == VoltSyncStatus.SYNCED && (done.cloudVerified ?: cloudVerified)
                        val updatedMsg = msg.copy(
                            pendingAction = executingAction.copy(
                                confirmed = done.status == "succeeded",
                                serverStatus = done.status.ifBlank { "succeeded" },
                                executionToken = null,
                                syncStatus = finalSyncStatus,
                                localVerified = execRes.localVerified,
                                cloudVerified = finalCloudVerified,
                                lastSyncError = syncEvidence.lastError,
                            ),
                            mood = if (done.status == "succeeded") VoltMood.CELEBRATING else msg.mood,
                        )
                        val usageRec = if (charged && !done.alreadyCompleted) {
                            VoltActionUsageRecord(
                                done.quotaEventId ?: "vau_${uid()}",
                                snap.currentUser?.id ?: "local",
                                resolvedDate,
                                claim.actionType,
                                resolvedUsed,
                            )
                        } else null
                        mutate { cur ->
                            cur.copy(
                                voltActionDate = if (resolvedDate.isNotBlank()) resolvedDate else cur.voltActionDate,
                                voltActionsUsedToday = if (charged || resolvedDate == cur.voltActionDate) resolvedUsed else cur.voltActionsUsedToday,
                                voltActionUsage = if (usageRec != null) listOf(usageRec) + cur.voltActionUsage else cur.voltActionUsage,
                                voltMessages = cur.voltMessages.map { if (it.id == messageId) updatedMsg else it },
                            )
                        }
                        if (hasFirebaseSession() &&
                            claim.actionType != "clear_volt_history" &&
                            _snapshot.value.voltMessages.any { it.id == messageId }
                        ) {
                            val safeSyncMsg = updatedMsg.copy(pendingAction = updatedMsg.pendingAction?.copy(executionToken = null))
                            syncOrEnqueue("volt_message", safeSyncMsg.id, "upsert") {
                                firestoreSync?.syncVoltMessageFull(safeSyncMsg) ?: PathResult.Success(Unit)
                            }
                        }
                        val syncSuffix = VoltActionVerificationPolicy.localizedSyncSuffix(lang, finalSyncStatus)
                        val quotaSuffix = if (charged) {
                            lang.tx(
                                " ($resolvedUsed/${PathConstants.VOLT_ACTION_DAILY_LIMIT} actions used).",
                                " ($resolvedUsed/${PathConstants.VOLT_ACTION_DAILY_LIMIT} إجراءات مستخدمة).",
                                " ($resolvedUsed/${PathConstants.VOLT_ACTION_DAILY_LIMIT} actions utilisées).",
                            )
                        } else {
                            lang.tx(" (0 quota used).", " (بدون خصم من الرصيد).", " (0 quota utilisé).")
                        }
                        PathResult.Success(
                            VoltConfirmationOutcome(
                                message = "${execRes.message}$syncSuffix$quotaSuffix",
                                navigationTarget = execRes.navigationTarget,
                                consumesQuota = charged,
                                syncStatus = finalSyncStatus,
                                localVerified = execRes.localVerified,
                                cloudVerified = finalCloudVerified,
                            ),
                        )
                    }
                    is com.path.app.data.firebase.VoltBrokerResult.Error -> {
                        if (completeRes.isOffline) _isOnline.value = false
                        val uncertainStatus = mapServerErrorToStatus(completeRes.errorCode, completeRes.actionStatus)
                            ?: "reconciliation_required"
                        mutate { cur ->
                            cur.copy(
                                voltMessages = cur.voltMessages.map { m ->
                                    if (m.id == messageId) {
                                        m.copy(
                                            pendingAction = executingAction.copy(
                                                confirmed = false,
                                                serverStatus = uncertainStatus,
                                                executionToken = if (completeRes.isOffline) claim.executionToken else null,
                                                syncStatus = VoltSyncStatus.RECONCILIATION_REQUIRED,
                                                localVerified = execRes.localVerified,
                                                cloudVerified = false,
                                                lastSyncError = syncEvidence.lastError ?: completeRes.message,
                                            ),
                                        )
                                    } else m
                                },
                            )
                        }
                        PathResult.Error(
                            lang.tx(
                                "Connection dropped while finalizing this action on the server. Tap Check Status to verify before retrying.",
                                "انقطع الاتصال أثناء تأكيد نتيجة الإجراء على الخادم. اضغط على «تحقق من الحالة» للتأكد قبل إعادة المحاولة.",
                                "Connexion interrompue pendant la validation finale sur le serveur. Appuyez sur Vérifier le statut avant de réessayer.",
                            ),
                            isOffline = completeRes.isOffline,
                        )
                    }
                }
            }

            // Legacy / offline free-action path (kept for Stage 1/2A compatibility & offline read-only/free actions).
            if (consumesQuota && idToken != null) {
                when (val precheck = brokerClient.fetchVoltQuota(idToken)) {
                    is PathResult.Success -> {
                        _isOnline.value = true
                        if (precheck.value.date.isNotBlank()) effectiveDate = precheck.value.date
                        currentUsed = precheck.value.countUsed
                        if (!precheck.value.allowed || !PathScoringEngine.canUseVoltAction(currentUsed)) {
                            mutate { it.copy(voltActionDate = effectiveDate, voltActionsUsedToday = currentUsed) }
                            return PathResult.Error(
                                lang.tx(
                                    "Daily VOLT action limit (${PathConstants.VOLT_ACTION_DAILY_LIMIT}/day) reached.",
                                    "تم الوصول إلى الحد اليومي لإجراءات VOLT (${PathConstants.VOLT_ACTION_DAILY_LIMIT} يومياً).",
                                    "Limite quotidienne d'actions VOLT (${PathConstants.VOLT_ACTION_DAILY_LIMIT}/jour) atteinte.",
                                ),
                            )
                        }
                    }
                    is PathResult.Error -> {
                        if (precheck.isOffline) {
                            _isOnline.value = false
                            if (requiresInternet) {
                                return PathResult.Error(voltInternetRequiredMessage(lang), isOffline = true)
                            }
                        } else {
                            return PathResult.Error(precheck.message)
                        }
                    }
                }
            }

            // Execute the validated, typed action FIRST while capturing real sync evidence.
            val legacyCollector = VoltSyncCollector()
            val execOutcome = withContext(legacyCollector) {
                voltExecutor.execute(action, snap, this@DefaultPathRepository, effectiveDate)
            }
            val execRes = when (execOutcome) {
                is PathResult.Success -> execOutcome.value
                is PathResult.Error -> return execOutcome
            }
            val legacyEvidence = legacyCollector.snapshot()
            val legacySyncStatus = VoltActionVerificationPolicy.resolveSyncStatus(
                actionType = spec.actionType,
                localVerified = execRes.localVerified,
                hasCloudSession = hasFirebaseSession(),
                snapshot = legacyEvidence,
                overrideStatus = execRes.syncStatusOverride,
            )
            val legacyCloudVerified = legacySyncStatus == VoltSyncStatus.SYNCED

            // Deduct quota strictly AFTER successful execution, and only for quota-consuming actions.
            val chargeQuota = consumesQuota && execRes.consumesQuota && execRes.localVerified
            var finalUsed = currentUsed
            if (chargeQuota) {
                finalUsed = currentUsed + 1
                if (idToken != null) {
                    when (val qRes = brokerClient.consumeVoltAction(idToken, spec.actionType)) {
                        is PathResult.Success -> {
                            _isOnline.value = true
                            if (qRes.value.date.isNotBlank()) effectiveDate = qRes.value.date
                            finalUsed = qRes.value.countUsed
                        }
                        is PathResult.Error -> {
                            if (qRes.isOffline) _isOnline.value = false
                            // Mark reconciliation_required so retries never duplicate the already-applied local mutation.
                            mutate { cur ->
                                cur.copy(
                                    voltMessages = cur.voltMessages.map { m ->
                                        if (m.id == messageId && m.pendingAction != null) {
                                            m.copy(
                                                pendingAction = m.pendingAction.copy(
                                                    confirmed = false,
                                                    serverStatus = "reconciliation_required",
                                                    syncStatus = VoltSyncStatus.RECONCILIATION_REQUIRED,
                                                    localVerified = execRes.localVerified,
                                                    cloudVerified = false,
                                                    lastSyncError = qRes.message,
                                                ),
                                            )
                                        } else m
                                    },
                                )
                            }
                            if (qRes.isOffline) {
                                return PathResult.Error(
                                    lang.tx(
                                        "Action applied locally, but connection dropped while recording quota. Do not re-run until status is verified.",
                                        "تم تطبيق الإجراء محلياً، لكن انقطع الاتصال أثناء تسجيل الرصيد. لا تعِد التنفيذ قبل التحقق من الحالة.",
                                        "Action appliquée localement, mais connexion perdue pendant le quota. Ne relancez pas avant vérification.",
                                    ),
                                    isOffline = true,
                                )
                            }
                            return PathResult.Error(qRes.message)
                        }
                    }
                }
            }

            val updatedMsg = msg.copy(
                pendingAction = action.copy(
                    confirmed = execRes.localVerified,
                    syncStatus = legacySyncStatus,
                    localVerified = execRes.localVerified,
                    cloudVerified = legacyCloudVerified,
                    lastSyncError = legacyEvidence.lastError,
                ),
                mood = if (execRes.localVerified) VoltMood.CELEBRATING else msg.mood,
            )
            val usageRec = if (chargeQuota) {
                VoltActionUsageRecord("vau_${uid()}", snap.currentUser?.id ?: "local", effectiveDate, spec.actionType, finalUsed)
            } else null
            mutate { cur ->
                cur.copy(
                    voltActionDate = if (chargeQuota) effectiveDate else cur.voltActionDate,
                    voltActionsUsedToday = if (chargeQuota) finalUsed else cur.voltActionsUsedToday,
                    voltActionUsage = if (usageRec != null) listOf(usageRec) + cur.voltActionUsage else cur.voltActionUsage,
                    voltMessages = cur.voltMessages.map { if (it.id == messageId) updatedMsg else it },
                )
            }
            if (hasFirebaseSession() &&
                spec.actionType != "clear_volt_history" &&
                _snapshot.value.voltMessages.any { it.id == messageId }
            ) {
                syncOrEnqueue("volt_message", updatedMsg.id, "upsert") { firestoreSync?.syncVoltMessageFull(updatedMsg) ?: PathResult.Success(Unit) }
            }
            val syncSuffix = VoltActionVerificationPolicy.localizedSyncSuffix(lang, legacySyncStatus)
            val quotaSuffix = if (chargeQuota) {
                lang.tx(
                    " ($finalUsed/${PathConstants.VOLT_ACTION_DAILY_LIMIT} actions used).",
                    " ($finalUsed/${PathConstants.VOLT_ACTION_DAILY_LIMIT} إجراءات مستخدمة).",
                    " ($finalUsed/${PathConstants.VOLT_ACTION_DAILY_LIMIT} actions utilisées).",
                )
            } else {
                lang.tx(" (0 quota used).", " (بدون خصم من الرصيد).", " (0 quota utilisé).")
            }
            return PathResult.Success(
                VoltConfirmationOutcome(
                    message = "${execRes.message}$syncSuffix$quotaSuffix",
                    navigationTarget = execRes.navigationTarget,
                    consumesQuota = chargeQuota,
                    syncStatus = legacySyncStatus,
                    localVerified = execRes.localVerified,
                    cloudVerified = legacyCloudVerified,
                ),
            )
        } finally {
            voltConfirmMutex.withLock {
                inFlightVoltActionIds.remove(messageId)
            }
        }
    }

    override suspend fun cancelVoltPendingAction(messageId: String) {
        val canCancel = voltConfirmMutex.withLock { messageId !in inFlightVoltActionIds }
        if (!canCancel) return
        val snap = _snapshot.value
        val msg = snap.voltMessages.firstOrNull { it.id == messageId } ?: return
        val action = msg.pendingAction ?: return
        if (action.confirmed) return
        if (action.serverStatus in setOf("executing", "reconciliation_required", "succeeded")) return

        if (action.serverManaged && hasFirebaseSession() && brokerClient.isConfigured) {
            val idToken = firebaseIdTokenProvider()?.takeIf { it.isNotBlank() } ?: return
            when (val res = brokerClient.cancelVoltAction(idToken, action.id)) {
                is com.path.app.data.firebase.VoltBrokerResult.Success -> {
                    _isOnline.value = true
                }
                is com.path.app.data.firebase.VoltBrokerResult.Error -> {
                    if (res.isOffline) {
                        _isOnline.value = false
                        return
                    }
                    when (res.errorCode) {
                        "ACTION_CANCELLED" -> Unit
                        "ACTION_EXPIRED" -> {
                            mutate { cur ->
                                cur.copy(
                                    voltMessages = cur.voltMessages.map { m ->
                                        if (m.id == messageId && m.pendingAction != null) {
                                            m.copy(pendingAction = m.pendingAction.copy(serverStatus = "expired", executionToken = null))
                                        } else m
                                    },
                                )
                            }
                            return
                        }
                        "ACTION_IN_PROGRESS", "RECONCILIATION_REQUIRED", "ACTION_ALREADY_USED" -> {
                            val st = mapServerErrorToStatus(res.errorCode, res.actionStatus)
                            if (st != null) {
                                mutate { cur ->
                                    cur.copy(
                                        voltMessages = cur.voltMessages.map { m ->
                                            if (m.id == messageId && m.pendingAction != null) {
                                                m.copy(pendingAction = m.pendingAction.copy(serverStatus = st, confirmed = st == "succeeded"))
                                            } else m
                                        },
                                    )
                                }
                            }
                            return
                        }
                        else -> return
                    }
                }
            }
        }

        var updatedMsg: VoltMessage? = null
        mutate { cur ->
            cur.copy(
                voltMessages = cur.voltMessages.map {
                    if (it.id == messageId) it.copy(pendingAction = null).also { m -> updatedMsg = m } else it
                },
            )
        }
        if (hasFirebaseSession()) updatedMsg?.let { m ->
            syncOrEnqueue("volt_message", m.id, "upsert") { firestoreSync?.syncVoltMessageFull(m) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun reconcileVoltAction(messageId: String): PathResult<VoltConfirmationOutcome> {
        val snap = _snapshot.value
        val lang = snap.settings.language
        val msg = snap.voltMessages.firstOrNull { it.id == messageId }
            ?: return PathResult.Error(lang.tx("Action not found.", "تعذر العثور على الإجراء.", "Action introuvable."))
        val action = msg.pendingAction
            ?: return PathResult.Error(lang.tx("No pending action.", "لا يوجد إجراء معلق.", "Aucune action en attente."))
        if (!action.serverManaged || !hasFirebaseSession() || !brokerClient.isConfigured) {
            return PathResult.Error(
                lang.tx(
                    "Server verification is not available for this action.",
                    "التحقق من الخادم غير متاح لهذا الإجراء.",
                    "La vérification serveur n'est pas disponible pour cette action.",
                ),
            )
        }
        val idToken = firebaseIdTokenProvider()?.takeIf { it.isNotBlank() }
            ?: return PathResult.Error(voltInternetRequiredMessage(lang), isOffline = true)

        return when (val res = brokerClient.fetchVoltActionStatus(idToken, action.id)) {
            is com.path.app.data.firebase.VoltBrokerResult.Success -> {
                _isOnline.value = true
                val remote = res.value
                val terminal = remote.status in setOf("succeeded", "failed", "cancelled", "expired")
                val resolvedSyncStatus = VoltSyncStatus.fromWireValue(remote.syncStatus) ?: when (remote.status) {
                    "succeeded" -> action.syncStatus ?: VoltSyncStatus.LOCAL_ONLY
                    "reconciliation_required", "executing" -> VoltSyncStatus.RECONCILIATION_REQUIRED
                    else -> VoltSyncStatus.LOCAL_ONLY
                }
                val resolvedLocalVerified = remote.localVerified ?: (remote.status == "succeeded" || action.localVerified)
                val resolvedCloudVerified = resolvedSyncStatus == VoltSyncStatus.SYNCED && (remote.cloudVerified ?: action.cloudVerified)
                val updatedMsg = msg.copy(
                    pendingAction = action.copy(
                        serverStatus = remote.status,
                        confirmed = remote.status == "succeeded",
                        executionToken = if (terminal) null else action.executionToken,
                        syncStatus = resolvedSyncStatus,
                        localVerified = resolvedLocalVerified,
                        cloudVerified = resolvedCloudVerified,
                    ),
                    mood = if (remote.status == "succeeded") VoltMood.CELEBRATING else msg.mood,
                )
                mutate { cur ->
                    cur.copy(
                        voltActionDate = remote.quotaDate ?: cur.voltActionDate,
                        voltActionsUsedToday = remote.countUsedAfter ?: cur.voltActionsUsedToday,
                        voltMessages = cur.voltMessages.map { if (it.id == messageId) updatedMsg else it },
                    )
                }
                if (terminal &&
                    hasFirebaseSession() &&
                    _snapshot.value.voltMessages.any { it.id == messageId }
                ) {
                    val safeSyncMsg = updatedMsg.copy(pendingAction = updatedMsg.pendingAction?.copy(executionToken = null))
                    syncOrEnqueue("volt_message", safeSyncMsg.id, "upsert") {
                        firestoreSync?.syncVoltMessageFull(safeSyncMsg) ?: PathResult.Success(Unit)
                    }
                }
                val message = when (remote.status) {
                    "succeeded" -> lang.tx(
                        "Server confirmed this action succeeded.",
                        "أكد الخادم نجاح هذا الإجراء.",
                        "Le serveur a confirmé la réussite de cette action.",
                    ) + VoltActionVerificationPolicy.localizedSyncSuffix(lang, resolvedSyncStatus)
                    "failed" -> lang.tx(
                        "Server confirmed this action failed (0 quota used).",
                        "أكد الخادم فشل هذا الإجراء (0 من الرصيد مستخدم).",
                        "Le serveur a confirmé l'échec de cette action (0 quota utilisé).",
                    )
                    "cancelled" -> lang.tx(
                        "This action was cancelled (0 quota used).",
                        "تم إلغاء هذا الإجراء (0 من الرصيد مستخدم).",
                        "Cette action a été annulée (0 quota utilisé).",
                    )
                    "expired" -> lang.tx(
                        "This action expired before completing (0 quota used).",
                        "انتهت صلاحية هذا الإجراء قبل اكتماله (0 من الرصيد مستخدم).",
                        "Cette action a expiré avant son exécution (0 quota utilisé).",
                    )
                    else -> lang.tx(
                        "Server status is still uncertain (${remote.status}). Do not re-run until resolved.",
                        "حالة الإجراء على الخادم لا تزال غير مؤكدة (${remote.status}). لا تعِد التنفيذ حتى تتضح الحالة.",
                        "Le statut serveur reste incertain (${remote.status}). Ne relancez pas avant résolution.",
                    )
                }
                PathResult.Success(
                    VoltConfirmationOutcome(
                        message = message,
                        consumesQuota = remote.quotaConsumed,
                        syncStatus = resolvedSyncStatus,
                        localVerified = resolvedLocalVerified,
                        cloudVerified = resolvedCloudVerified,
                    ),
                )
            }
            is com.path.app.data.firebase.VoltBrokerResult.Error -> {
                if (res.isOffline) _isOnline.value = false
                PathResult.Error(
                    if (res.isOffline) voltInternetRequiredMessage(lang) else localizeLedgerError(lang, res.errorCode, res.message),
                    isOffline = res.isOffline,
                )
            }
        }
    }

    private fun mapServerErrorToStatus(errorCode: String?, actionStatus: String?): String? =
        when (errorCode) {
            "ACTION_EXPIRED" -> "expired"
            "ACTION_CANCELLED" -> "cancelled"
            "ACTION_ALREADY_USED" -> actionStatus ?: "succeeded"
            "RECONCILIATION_REQUIRED" -> "reconciliation_required"
            "ACTION_IN_PROGRESS" -> "executing"
            else -> actionStatus
        }

    private fun localizeLedgerError(lang: AppLanguage, errorCode: String?, fallback: String): String =
        when (errorCode) {
            "ACTION_EXPIRED" -> lang.tx(
                "This pending action has expired. Ask VOLT to create a new one.",
                "انتهت صلاحية هذا الإجراء المعلق. اطلب من VOLT إنشاء إجراء جديد.",
                "Cette action en attente a expiré. Demandez à VOLT d'en créer une nouvelle.",
            )
            "ACTION_CANCELLED" -> lang.tx(
                "This action was cancelled.",
                "تم إلغاء هذا الإجراء.",
                "Cette action a été annulée.",
            )
            "ACTION_ALREADY_USED" -> lang.tx(
                "This action has already been processed.",
                "تمت معالجة هذا الإجراء بالفعل.",
                "Cette action a déjà été traitée.",
            )
            "ACTION_IN_PROGRESS" -> lang.tx(
                "This action is already executing. Please wait.",
                "جارٍ تنفيذ هذا الإجراء بالفعل. يرجى الانتظار.",
                "Cette action est déjà en cours d'exécution. Veuillez patienter.",
            )
            "RECONCILIATION_REQUIRED" -> lang.tx(
                "Execution status requires verification. Tap Check Status first.",
                "حالة التنفيذ تحتاج إلى تحقق. اضغط على «تحقق من الحالة» أولاً.",
                "L'état d'exécution nécessite une vérification. Appuyez sur Vérifier le statut.",
            )
            "PAYLOAD_MISMATCH" -> lang.tx(
                "Action details failed server integrity verification. Please ask VOLT to propose it again.",
                "فشل التحقق من سلامة تفاصيل الإجراء على الخادم. يرجى مطالبة VOLT باقتراحه مجدداً.",
                "La vérification d'intégrité des paramètres a échoué sur le serveur. Demandez à VOLT de reproposer l'action.",
            )
            "ROLE_MISMATCH", "ROLE_FORBIDDEN" -> lang.tx(
                "You do not have permission to perform this action with your account role.",
                "ليس لديك صلاحية لتنفيذ هذا الإجراء بنوع حسابك الحالي.",
                "Vous n'avez pas l'autorisation d'exécuter cette action avec votre rôle.",
            )
            "QUOTA_EXHAUSTED" -> lang.tx(
                "Daily VOLT action limit (${PathConstants.VOLT_ACTION_DAILY_LIMIT}/day) reached.",
                "تم الوصول إلى الحد اليومي لإجراءات VOLT (${PathConstants.VOLT_ACTION_DAILY_LIMIT} يومياً).",
                "Limite quotidienne d'actions VOLT (${PathConstants.VOLT_ACTION_DAILY_LIMIT}/jour) atteinte.",
            )
            else -> fallback
        }

    override suspend fun clearVoltHistory() {
        clearVoltHistoryMutex.withLock {
            val uid = firestoreSync?.activeUid()
            val localIds = _snapshot.value.voltMessages.map { it.id }
            val removedQueuedUpserts = if (uid != null && outbox != null) {
                outbox.removeMatching { mut ->
                    mut.ownerUid == uid && mut.entityType == "volt_message" && mut.action == "upsert"
                }.map { it.entityId }
            } else {
                emptyList()
            }
            val ids = (localIds + removedQueuedUpserts).filter { it.isNotBlank() }.distinct()
            if (localIds.isNotEmpty() || removedQueuedUpserts.isNotEmpty()) {
                mutate { snap ->
                    snap.copy(
                        voltMessages = emptyList(),
                        pendingSyncCount = if (uid != null && outbox != null) {
                            snap.pendingSyncCount.coerceAtLeast(0)
                        } else {
                            snap.pendingSyncCount
                        },
                    )
                }
            }
            if (uid != null && outbox != null && removedQueuedUpserts.isNotEmpty()) {
                val count = outbox.pendingCount(uid)
                mutate { it.copy(pendingSyncCount = count) }
            }
            if (hasFirebaseSession() && ids.isNotEmpty()) {
                syncOrEnqueue("volt_clear", ids.joinToString(","), "delete") {
                    firestoreSync?.clearVoltMessages(ids) ?: PathResult.Success(Unit)
                }
            }
        }
    }

    override suspend fun updateAppRestriction(config: AppRestrictionConfig) {
        mutate { snap -> snap.copy(pathLock = snap.pathLock.copy(configs = snap.pathLock.configs + (config.appId to config))) }
        if (hasFirebaseSession()) {
            val pl = _snapshot.value.pathLock
            syncOrEnqueue("path_lock", "prefs", "upsert") { firestoreSync?.syncPathLockPrefs(pl) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun setPathLockStatus(status: LockSessionStatus, message: String?) {
        // Runtime blocking state stays strictly device-local per PATH LOCK design.
        val now = System.currentTimeMillis()
        mutate { snap ->
            snap.copy(
                pathLock = snap.pathLock.copy(
                    status = status,
                    lastActivationAt = if (status == LockSessionStatus.ACTIVE) now else snap.pathLock.lastActivationAt,
                    lastDeactivationAt = if (status == LockSessionStatus.READY) now else snap.pathLock.lastDeactivationAt,
                    lastActivationMessage = message,
                )
            )
        }
        appContext?.let { ctx -> PathLockRuntimeStore.saveStatus(ctx, status) }
    }

    override suspend fun updatePathLockSchedule(enabled: Boolean, start: String, end: String) {
        mutate { snap -> snap.copy(pathLock = snap.pathLock.copy(scheduleEnabled = enabled, scheduleStart = start, scheduleEnd = end)) }
        if (hasFirebaseSession()) {
            val pl = _snapshot.value.pathLock
            syncOrEnqueue("path_lock", "prefs", "upsert") { firestoreSync?.syncPathLockPrefs(pl) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun markNotificationRead(id: String) {
        var updated: NotificationItem? = null
        mutate { snap ->
            snap.copy(
                notifications = snap.notifications.map {
                    if (it.id == id) it.copy(read = true).also { n -> updated = n } else it
                },
            )
        }
        if (hasFirebaseSession()) updated?.let { n ->
            syncOrEnqueue("notification", n.id, "upsert") { firestoreSync?.syncNotification(n) ?: PathResult.Success(Unit) }
        }
    }

    override suspend fun markAllNotificationsRead() {
        val ids = _snapshot.value.notifications.filterNot { it.read }.map { it.id }
        mutate { snap -> snap.copy(notifications = snap.notifications.map { it.copy(read = true) }) }
        if (hasFirebaseSession() && ids.isNotEmpty()) {
            syncOrEnqueue("notification_mark_all", "all", "update") {
                firestoreSync?.markAllNotificationsRead(ids) ?: PathResult.Success(Unit)
            }
        }
    }

    override suspend fun createLocalBackup(): PathResult<BackupRecord> = runCatching {
        val record = store.createBackupFile(_snapshot.value)
        mutate { it.copy(backups = listOf(record) + it.backups) }
        if (hasFirebaseSession()) {
            syncOrEnqueue("backup", record.id, "upsert") {
                firestoreSync?.syncBackupMetadata(record) ?: PathResult.Success(Unit)
            }
        }
        PathResult.Success(record)
    }.getOrElse { PathResult.Error(it.message ?: "Backup failed.") }

    override suspend fun verifyBackup(record: BackupRecord): PathResult<Boolean> = store.verifyBackupFile(record)

    override suspend fun restoreBackup(record: BackupRecord): PathResult<String> {
        val res = store.restoreBackupFile(record, _snapshot.value)
        return when (res) {
            is PathResult.Success -> {
                mutex.withLock { _snapshot.value = res.value }
                PathResult.Success("Restored backup ${record.fileName} (SHA-256 verified).")
            }
            is PathResult.Error -> res
        }
    }

    override suspend fun syncWithRenderIfAvailable(): PathResult<String> {
        // Never allow background connectivity callbacks to run mutate()/store.save() before hydrate() completes!
        if (!isHydrated) {
            return PathResult.Error("Sync deferred until local state is hydrated.", isOffline = false)
        }
        if (hasFirebaseSession()) {
            val uid = firestoreSync?.activeUid()
            if (uid != null) {
                val report = flushPendingOutbox()
                pullCloudDataIntoLocal(uid)
                _isOnline.value = report == null || report.retried == 0
                if (report != null && report.permanentFailures > 0) {
                    coroutineContext[VoltSyncCollector]?.recordPermanentFailure(
                        "Cloud rejected ${report.permanentFailures} pending change(s).",
                    )
                    return PathResult.Error(
                        "Cloud sync failed for ${report.permanentFailures} item(s). Check permissions or try again after signing in.",
                    )
                }
                if (report != null && report.remaining > 0) {
                    coroutineContext[VoltSyncCollector]?.recordQueuedOffline(
                        "${report.remaining} offline item(s) waiting to retry.",
                    )
                    return PathResult.Success(
                        "Synced partially with Firestore (${report.remaining} offline item(s) waiting to retry).",
                    )
                }
                coroutineContext[VoltSyncCollector]?.recordSuccess()
                val msg = if (report != null && report.succeeded > 0) {
                    "Synced with Firestore (${report.succeeded} queued item(s) uploaded)."
                } else {
                    "Synced with Firebase Firestore (Spark)."
                }
                return PathResult.Success(msg)
            }
        }
        val ok = remote.healthCheck()
        _isOnline.value = ok
        if (!ok) {
            return PathResult.Error("Render backend unreachable — changes safely queued locally.", isOffline = true)
        }

        val snap = _snapshot.value
        val localUser = snap.currentUser
        val token = currentAccessToken()
        if (localUser == null || token.isNullOrBlank()) {
            return PathResult.Success("Connected to https://path8.onrender.com")
        }

        return when (val meResp = executeWithAuthRefresh { active -> remote.fetchCurrentUser(active) }) {
            is RemoteAuthResponse.Unreachable -> {
                _isOnline.value = false
                PathResult.Error("Render backend unreachable — changes safely queued locally.", isOffline = true)
            }
            is RemoteAuthResponse.Rejected -> PathResult.Error(meResp.message)
            is RemoteAuthResponse.Authenticated -> {
                val serverUser = meResp.user
                if (serverUser.id != localUser.id) {
                    return PathResult.Error("Session user mismatch — skipped profile sync to protect account data.")
                }
                reconcileOnboardingWithServer(localUser, serverUser)
            }
        }
    }

    /**
     * Safe one-time migration & offline retry for onboarding data.
     * - Only sends fields that are missing/empty on the server AND reliably populated locally.
     * - Never overwrites valid server data with empty defaults.
     * - Marks only genuinely synced onboarding receipts as synced (never on bare /api/health).
     */
    private suspend fun reconcileOnboardingWithServer(
        localUser: UserProfile,
        initialServerUser: UserProfile,
    ): PathResult<String> {
        var latestServer = initialServerUser
        val syncedActions = mutableSetOf<String>()

        // Server already complete: adopt authoritative server state and clear obsolete onboarding receipts.
        if (initialServerUser.personalizationStep == "complete" || initialServerUser.onboardingCompleted) {
            val merged = mergeRemoteUser(localUser, initialServerUser)
            val allOnboardingActions = setOf(
                "update_language",
                "update_role",
                "update_goals",
                "update_discovery",
                "update_screen_time",
                "complete_onboarding",
            )
            applySyncedUser(merged, allOnboardingActions)
            return PathResult.Success("Account profile synced with https://path8.onrender.com")
        }

        // 1. Language
        if (latestServer.language == null && localUser.language != null) {
            when (val r = executeWithAuthRefresh { active -> remote.updateOnboardingLanguage(active, localUser.language) }) {
                is RemoteAuthResponse.Authenticated -> {
                    latestServer = r.user
                    syncedActions += "update_language"
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    return PathResult.Error("Sync paused — connection lost.", isOffline = true)
                }
                is RemoteAuthResponse.Rejected -> Unit
            }
        } else if (latestServer.language != null) {
            syncedActions += "update_language"
        }

        // 2. Role (never change after complete)
        if (latestServer.role == null && localUser.role != null && latestServer.personalizationStep != "complete") {
            when (val r = executeWithAuthRefresh { active -> remote.updateUserRole(active, localUser.role) }) {
                is RemoteAuthResponse.Authenticated -> {
                    latestServer = r.user
                    syncedActions += "update_role"
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    return PathResult.Error("Sync paused — connection lost.", isOffline = true)
                }
                is RemoteAuthResponse.Rejected -> Unit
            }
        } else if (latestServer.role != null) {
            syncedActions += "update_role"
        }

        // 3. Goals
        if (latestServer.goals.isEmpty() && localUser.goals.isNotEmpty()) {
            when (val r = executeWithAuthRefresh { active -> remote.updateGoals(active, localUser.goals) }) {
                is RemoteAuthResponse.Authenticated -> {
                    latestServer = r.user
                    syncedActions += "update_goals"
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    return PathResult.Error("Sync paused — connection lost.", isOffline = true)
                }
                is RemoteAuthResponse.Rejected -> Unit
            }
        } else if (latestServer.goals.isNotEmpty()) {
            syncedActions += "update_goals"
        }

        // 4. Discovery source
        if (latestServer.discoverySource.isNullOrBlank() && !localUser.discoverySource.isNullOrBlank()) {
            when (val r = executeWithAuthRefresh { active -> remote.updateDiscoverySource(active, localUser.discoverySource) }) {
                is RemoteAuthResponse.Authenticated -> {
                    latestServer = r.user
                    syncedActions += "update_discovery"
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    return PathResult.Error("Sync paused — connection lost.", isOffline = true)
                }
                is RemoteAuthResponse.Rejected -> Unit
            }
        } else if (!latestServer.discoverySource.isNullOrBlank()) {
            syncedActions += "update_discovery"
        }

        // 5. Screen-time estimate
        if (latestServer.screenTimeGuessMinutes == null && localUser.screenTimeGuessMinutes != null) {
            when (val r = executeWithAuthRefresh { active -> remote.updateScreenTimeEstimate(active, localUser.screenTimeGuessMinutes) }) {
                is RemoteAuthResponse.Authenticated -> {
                    latestServer = r.user
                    syncedActions += "update_screen_time"
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    return PathResult.Error("Sync paused — connection lost.", isOffline = true)
                }
                is RemoteAuthResponse.Rejected -> Unit
            }
        } else if (latestServer.screenTimeGuessMinutes != null) {
            syncedActions += "update_screen_time"
        }

        // 6. Complete onboarding only if locally completed and server is still incomplete
        if (localUser.onboardingCompleted && latestServer.personalizationStep != "complete") {
            val effectiveActual = localUser.actualDailyScreenMinutes ?: latestServer.actualDailyScreenMinutes
            when (
                val r = executeWithAuthRefresh { active ->
                    remote.updateScreenTimeResult(
                        sessionToken = active,
                        permissionStatus = localUser.screenTimePermissionStatus ?: latestServer.screenTimePermissionStatus,
                        actualMinutes = effectiveActual,
                        period = localUser.screenTimePeriod ?: latestServer.screenTimePeriod,
                        complete = true,
                    )
                }
            ) {
                is RemoteAuthResponse.Authenticated -> {
                    latestServer = r.user
                    syncedActions += "complete_onboarding"
                }
                is RemoteAuthResponse.Unreachable -> {
                    _isOnline.value = false
                    return PathResult.Error("Sync paused — connection lost.", isOffline = true)
                }
                is RemoteAuthResponse.Rejected -> Unit
            }
        } else if (latestServer.personalizationStep == "complete") {
            syncedActions += "complete_onboarding"
        }

        val merged = mergeRemoteUser(localUser, latestServer)
        applySyncedUser(merged, syncedActions)
        val remaining = _snapshot.value.pendingSyncCount
        return if (remaining == 0) {
            PathResult.Success("Connected and synced with https://path8.onrender.com")
        } else {
            PathResult.Success("Profile synced ($remaining offline item(s) still queued).")
        }
    }

    private fun mergeRemoteUser(local: UserProfile, remoteUser: UserProfile): UserProfile = remoteUser.copy(
        fullName = remoteUser.fullName.takeIf { it.isNotBlank() && !it.equals(remoteUser.username, true) }
            ?: local.fullName.ifBlank { remoteUser.fullName },
        email = remoteUser.email.ifBlank { local.email },
        avatarDataUrl = remoteUser.avatarDataUrl ?: local.avatarDataUrl,
        role = remoteUser.role ?: local.role,
        language = remoteUser.language ?: local.language,
        goals = remoteUser.goals.ifEmpty { local.goals },
        discoverySource = remoteUser.discoverySource ?: local.discoverySource,
        screenTimeGuessMinutes = remoteUser.screenTimeGuessMinutes ?: local.screenTimeGuessMinutes,
        actualDailyScreenMinutes = remoteUser.actualDailyScreenMinutes ?: local.actualDailyScreenMinutes,
        screenTimePermissionStatus = remoteUser.screenTimePermissionStatus ?: local.screenTimePermissionStatus,
        screenTimePeriod = remoteUser.screenTimePeriod ?: local.screenTimePeriod,
        personalizationStep = remoteUser.personalizationStep ?: local.personalizationStep,
        onboardingCompleted = remoteUser.onboardingCompleted || local.onboardingCompleted,
        streakDays = maxOf(remoteUser.streakDays, local.streakDays),
    )

    private suspend fun applySyncedUser(user: UserProfile, syncedActions: Set<String>) {
        mutate { snap ->
            val now = System.currentTimeMillis()
            val updatedReceipts = snap.offlineSyncReceipts.map { rec ->
                if (!rec.synced && rec.entityType == "user" && rec.entityId == user.id && rec.action in syncedActions) {
                    rec.copy(synced = true, syncedAt = now)
                } else rec
            }
            snap.copy(
                currentUser = user,
                settings = user.language?.let { snap.settings.copy(language = it) } ?: snap.settings,
                offlineSyncReceipts = updatedReceipts,
                pendingSyncCount = updatedReceipts.count { !it.synced },
            )
        }
    }

    private suspend fun mutate(transform: (PathAppSnapshot) -> PathAppSnapshot) {
        mutex.withLock {
            val updated = transform(_snapshot.value)
            _snapshot.value = updated
            store.save(updated)
        }
    }

    private fun awardPointsWithAudit(
        snap: PathAppSnapshot,
        studentId: String,
        studentName: String,
        sourceType: String,
        sourceId: String,
        classroomId: String,
        earnedMarks: Double,
        totalMarks: Double,
        title: String,
        requestFirstBonus: Boolean,
    ): PathAppSnapshot {
        val alreadyAwarded = snap.firstSubmissionBonuses.any { it.sourceType == sourceType && it.sourceId == sourceId }
        val awardBonus = requestFirstBonus && !alreadyAwarded
        val calc = PathScoringEngine.calculateAutoPoints(earnedMarks, totalMarks, awardBonus)
        val entry = PointLedgerEntry("pts_${uid()}", studentId, sourceType, sourceId, classroomId, earnedMarks, totalMarks, calc.basePoints, calc.bonusPoints, calc.finalPoints, title)
        val prevTotal = snap.currentUser?.takeIf { it.id == studentId }?.pathPoints ?: snap.pointLedger.filter { it.studentId == studentId }.sumOf { it.finalPoints }
        val newTotal = ((prevTotal + calc.finalPoints) * 100.0).toInt() / 100.0
        val audit = StudentPointAuditRecord("spa_${uid()}", studentId, entry.id, prevTotal, calc.finalPoints, newTotal, title)
        val bonuses = if (awardBonus) listOf(FirstSubmissionBonusRecord("fsb_${uid()}", sourceType, sourceId, classroomId, studentId)) + snap.firstSubmissionBonuses else snap.firstSubmissionBonuses
        val alerts = if (PathScoringEngine.evaluateLowMarkAlert(earnedMarks, totalMarks)) {
            listOf(ParentLowMarkAlert("lmt_${uid()}", studentId, studentName, title, (earnedMarks / totalMarks) * 100.0)) + snap.parentLowMarkAlerts
        } else snap.parentLowMarkAlerts

        // Rank snapshot & overtake event detection inside classroom
        val cls = snap.classrooms.firstOrNull { it.id == classroomId }
        val prevSnap = snap.classroomRankSnapshots.firstOrNull { it.classroomId == classroomId && it.studentId == studentId }
        val updatedMembers = cls?.members?.map { if (it.userId == studentId) it.copy(points = newTotal) else it }?.sortedByDescending { it.points }
            ?.mapIndexed { idx, m -> m.copy(rank = idx + 1) }
        val newRank = updatedMembers?.firstOrNull { it.userId == studentId }?.rank ?: 1
        val newRankSnap = ClassroomRankSnapshotRecord("crs_${uid()}", classroomId, studentId, studentName, newRank, newTotal)
        val rankEvents = if (prevSnap != null && newRank < prevSnap.rank) {
            listOf(ClassroomRankEventRecord("cre_${uid()}", classroomId, studentId, studentName, prevSnap.rank, newRank, newTotal)) + snap.classroomRankEvents
        } else snap.classroomRankEvents
        val topThree = if (newRank in 1..3 && cls != null) {
            listOf(ParentTopThreeAchievementRecord("pt3_${uid()}", studentId, studentName, classroomId, cls.name, newRank, newTotal)) + snap.parentTopThreeAchievements
        } else snap.parentTopThreeAchievements

        return snap.copy(
            currentUser = snap.currentUser?.let { if (it.id == studentId) it.copy(pathPoints = newTotal) else it },
            classrooms = if (cls != null && updatedMembers != null) snap.classrooms.map { if (it.id == classroomId) it.copy(members = updatedMembers) else it } else snap.classrooms,
            pointLedger = listOf(entry) + snap.pointLedger,
            studentPointAudit = listOf(audit) + snap.studentPointAudit,
            firstSubmissionBonuses = bonuses,
            parentLowMarkAlerts = alerts,
            classroomRankSnapshots = listOf(newRankSnap) + snap.classroomRankSnapshots,
            classroomRankEvents = rankEvents,
            parentTopThreeAchievements = topThree,
        )
    }

    private fun PathAppSnapshot.withSyncReceipt(
        entityType: String,
        entityId: String,
        action: String,
        synced: Boolean = false,
    ): PathAppSnapshot {
        val rec = OfflineSyncReceipt("osr_${uid()}", "mut_${uid()}", entityType, entityId, action, synced = synced)
        val updated = (listOf(rec) + offlineSyncReceipts).take(200)
        return copy(offlineSyncReceipts = updated, pendingSyncCount = updated.count { !it.synced })
    }

    private fun recomputeHistoryAndAchievements(snap: PathAppSnapshot): PathAppSnapshot {
        val grouped = snap.tasks.groupBy { it.scheduledDate }
        val focusByDay = snap.focusSessions.sumOf { it.completedMinutes }
        val history = grouped.map { (date, tasks) ->
            val req = tasks.filter { it.isRequired }
            val done = req.count { it.completed }
            val onSched = req.count { it.completed && it.onSchedule }
            val pct = if (req.isEmpty()) 0.0 else (done.toDouble() / req.size) * 100.0
            PlannerDailyHistory(date, req.size, done, onSched, pct, focusByDay)
        }.sortedByDescending { it.date }
        val anyDone = snap.tasks.any { it.completed }
        val streak = history.takeWhile { it.requiredTotal > 0 && it.requiredCompleted == it.requiredTotal }.size
        val points = snap.currentUser?.pathPoints ?: 0.0
        val hasFirstBonus = snap.pointLedger.any { it.bonusPoints > 0 }
        val achs = snap.achievements.map { a ->
            when (a.key) {
                "first_task" -> a.copy(unlocked = anyDone, progress = if (anyDone) 1.0 else 0.0)
                "streak_7" -> a.copy(unlocked = streak >= 7, progress = streak.toDouble())
                "focus_60" -> a.copy(unlocked = focusByDay >= 60, progress = focusByDay.toDouble())
                "points_100" -> a.copy(unlocked = points >= 100.0, progress = points)
                "first_sub" -> a.copy(unlocked = hasFirstBonus, progress = if (hasFirstBonus) 1.0 else 0.0)
                else -> a
            }
        }
        return snap.copy(history = history, achievements = achs, currentUser = snap.currentUser?.copy(streakDays = streak))
    }

    /**
     * Resolves the active access token from Keystore-backed storage, falling back to any
     * unmigrated legacy plaintext token only if secure migration has not yet succeeded.
     */
    internal fun currentAccessToken(): String? =
        tokenStore?.read()?.accessToken?.takeIf { it.isNotBlank() }
            ?: _snapshot.value.sessionToken?.takeIf { it.isNotBlank() }

    /**
     * Persists the full token bundle into secure storage (write + read-back verification).
     * Returns null for `PathAppSnapshot.sessionToken` when securely persisted; falls back to
     * retaining the access token in the snapshot ONLY if secure storage is unavailable/fails
     * so the user is never silently logged out.
     */
    private fun persistTokenBundle(resp: RemoteAuthResponse.Authenticated): String? {
        val bundle = resp.tokenBundle ?: resp.token?.takeIf { it.isNotBlank() }?.let {
            MobileTokenBundle(accessToken = it, refreshToken = resp.refreshToken)
        } ?: return null
        val storeRef = tokenStore ?: return bundle.accessToken
        return if (storeRef.save(bundle)) null else bundle.accessToken
    }

    /**
     * Executes an authenticated gateway request with single-flight refresh-token rotation.
     * - Concurrent 401s serialize on [refreshMutex]; only one `/api/auth/mobile/refresh` call runs.
     * - Rotated tokens are persisted atomically before releasing the lock.
     * - On refresh 401/403 (revoked/expired family), tokens are cleared while `currentUser`
     *   and all local user data are preserved intact.
     * - On network error/unreachable during refresh, existing tokens remain untouched.
     */
    internal suspend fun executeWithAuthRefresh(
        block: suspend (accessToken: String) -> RemoteAuthResponse,
    ): RemoteAuthResponse {
        val initialToken = currentAccessToken()
            ?: return RemoteAuthResponse.Rejected("Your session has expired. Please sign in again.", statusCode = 401)

        val first = block(initialToken)
        if (first !is RemoteAuthResponse.Rejected || first.statusCode != 401) {
            return first
        }

        val tokenToRetry: String = refreshMutex.withLock {
            val latest = tokenStore?.read()
            if (latest != null && latest.accessToken.isNotBlank() && latest.accessToken != initialToken) {
                // Another concurrent request already rotated the token bundle.
                return@withLock latest.accessToken
            }

            val refreshToken = latest?.refreshToken?.takeIf { it.isNotBlank() }
                ?: return@executeWithAuthRefresh first

            when (val refreshed = remote.refreshMobileSession(refreshToken)) {
                is MobileRefreshResponse.Refreshed -> {
                    val saved = tokenStore?.save(refreshed.tokens) == true
                    if (!saved) {
                        // Persist access token in snapshot fallback rather than dropping rotated auth.
                        mutate { it.copy(sessionToken = refreshed.tokens.accessToken) }
                    } else {
                        mutate { it.copy(sessionToken = null) }
                    }
                    refreshed.tokens.accessToken
                }
                is MobileRefreshResponse.Revoked -> {
                    tokenStore?.clear()
                    mutate { it.copy(sessionToken = null) }
                    return@executeWithAuthRefresh RemoteAuthResponse.Rejected(
                        message = refreshed.message,
                        statusCode = 401,
                    )
                }
                is MobileRefreshResponse.Unreachable -> {
                    _isOnline.value = false
                    return@executeWithAuthRefresh RemoteAuthResponse.Unreachable(refreshed.reason)
                }
            }
        }

        return block(tokenToRetry)
    }

    private fun hasFirebaseSession(): Boolean = activeFirebaseUidProvider() != null

    private suspend fun syncProfileToFirestore(profile: UserProfile) {
        val providers = GoogleCredentialHelper.currentProviders()
        syncOrEnqueue("user", profile.id, "upsert") {
            firestoreSync?.upsertUserProfile(
                profile = profile,
                authProviders = providers.ifEmpty { listOf("password") },
                hasPassword = providers.any { it == "password" },
                profileVisibility = _snapshot.value.profileVisibility,
                allowFriendRequests = _snapshot.value.allowFriendRequests,
            ) ?: PathResult.Success(Unit)
        }
    }

    private suspend fun syncOrEnqueue(
        entityType: String,
        entityId: String,
        action: String,
        block: suspend () -> PathResult<*>,
    ) {
        val uid = firestoreSync?.activeUid() ?: return
        val collector = coroutineContext[VoltSyncCollector]
        val res = block()
        when (res) {
            is PathResult.Success -> collector?.recordSuccess()
            is PathResult.Error -> {
                val classified = PathCloudSyncBridge.classifyResult(res)
                val isPermanent = classified == MutationReplayOutcome.PERMANENT_FAILURE
                outbox?.enqueue(
                    ownerUid = uid,
                    entityType = entityType,
                    entityId = entityId,
                    action = action,
                    lastError = res.message,
                    permanentFailure = isPermanent,
                )
                if (isPermanent) {
                    collector?.recordPermanentFailure(res.message)
                } else {
                    collector?.recordQueuedOffline(res.message)
                }
                val count = outbox?.pendingCount(uid) ?: _snapshot.value.pendingSyncCount
                mutate { it.copy(pendingSyncCount = count) }
            }
        }
    }

    private suspend fun flushPendingOutbox(force: Boolean = false): com.path.app.data.local.OutboxFlushReport? {
        if (!isHydrated) return null
        val uid = firestoreSync?.activeUid() ?: return null
        val personal = firestoreSync
        val collab = collabSync ?: return null
        val queue = outbox ?: return null
        val report = queue.flush(uid, force = force) { mutation ->
            PathCloudSyncBridge.replayMutation(mutation, _snapshot.value, personal, collab)
        }
        mutate { snap ->
            if (!isHydrated) snap else snap.copy(pendingSyncCount = report.remaining)
        }
        return report
    }

    private suspend fun syncAwardEffects(
        beforeLedgerIds: Set<String>,
        beforeAuditIds: Set<String>,
        beforeAlertIds: Set<String>,
        beforeEventIds: Set<String>,
        beforeTop3Ids: Set<String>,
        classroomId: String,
    ) {
        val uid = firestoreSync?.activeUid() ?: return
        val snap = _snapshot.value
        val newLedger = snap.pointLedger.filter { it.id !in beforeLedgerIds }
        // Points ledger, point audits, rank snapshots/events, low-mark alerts, and top-3
        // achievements are strictly server-controlled via Auth Broker (no direct client writes).
        if (brokerClient.isConfigured && newLedger.isNotEmpty()) {
            val idToken = GoogleCredentialHelper.currentIdToken()
            if (!idToken.isNullOrBlank()) {
                newLedger.forEach { entry ->
                    runCatching {
                        brokerClient.awardVerifiedPoints(
                            firebaseIdToken = idToken,
                            sourceType = entry.sourceType,
                            sourceId = entry.sourceId,
                            classroomId = entry.classroomId ?: classroomId,
                            studentId = entry.studentId,
                            title = entry.reason,
                        )
                    }
                }
            }
        }
        snap.currentUser?.takeIf { it.id == uid }?.let { syncProfileToFirestore(it) }
    }

    private suspend fun completeBrokerSignIn(payload: com.path.app.data.firebase.BrokerAuthPayload): PathResult<UserProfile> {
        val fbUser = when (val res = GoogleCredentialHelper.signInFirebaseWithCustomToken(payload.customToken)) {
            is PathResult.Success -> res.value
            is PathResult.Error -> return res
        }
        _isOnline.value = true
        val cloudExisting = (firestoreSync?.fetchUserProfile(fbUser.uid) as? PathResult.Success)?.value
        val profile = (cloudExisting ?: UserProfile(
            id = fbUser.uid,
            username = payload.username,
            email = payload.recoveryEmail,
            fullName = payload.fullName,
        )).copy(
            id = fbUser.uid,
            username = cloudExisting?.username?.takeIf { it.isNotBlank() } ?: payload.username,
            email = cloudExisting?.email?.takeIf { it.isNotBlank() } ?: payload.recoveryEmail,
            fullName = cloudExisting?.fullName?.takeIf { it.isNotBlank() } ?: payload.fullName,
        )
        syncOrEnqueue("user", profile.id, "upsert") {
            firestoreSync?.upsertUserProfile(
                profile = profile,
                authProviders = payload.authProviders.ifEmpty { listOf("password") },
                hasPassword = true,
                profileVisibility = _snapshot.value.profileVisibility,
                allowFriendRequests = _snapshot.value.allowFriendRequests,
            ) ?: PathResult.Success(Unit)
        }
        mutate { snap ->
            snap.copy(
                currentUser = profile,
                notificationPreferences = snap.notificationPreferences ?: NotificationPreferencesRecord(profile.id),
                settings = profile.language?.let { l -> snap.settings.copy(language = l) } ?: snap.settings,
            )
        }
        flushPendingOutbox()
        pullCloudDataIntoLocal(profile.id)
        return PathResult.Success(profile)
    }

    private suspend fun pullCloudDataIntoLocal(uid: String) {
        // Never merge cloud records into an unhydrated default snapshot (prevents overwriting path_state_v1.json).
        if (!isHydrated) return
        val fullPersonal = (personalRestorer?.restorePersonalState(uid) as? PathResult.Success)?.value
        val effectiveRole = fullPersonal?.profile?.role ?: _snapshot.value.currentUser?.role
        val fullCollab = (collabRestorer?.restoreCollaborativeState(uid, effectiveRole) as? PathResult.Success)?.value
        val pending = outbox?.listPending(uid).orEmpty()
        val checkpoint = timerCheckpoint.load()

        if (fullPersonal != null || fullCollab != null) {
            mutate { snap ->
                if (!isHydrated) return@mutate snap
                val merged = PathCloudSyncBridge.mergeFullRestore(snap, fullPersonal, fullCollab, pending)
                    .copy(pendingSyncCount = pending.count { !it.permanentFailure })
                timerCheckpoint.applyToSnapshot(merged, checkpoint, preserveTimerState = true)
            }
            return
        }

        // Fallback to minimal delta pull when restorers are not injected (e.g., JVM unit tests).
        val delta = (firestoreSync?.pullPersonalSnapshot(uid) as? PathResult.Success)?.value ?: return
        val remoteClasses = (collabSync?.fetchUserClassrooms(uid) as? PathResult.Success)?.value.orEmpty()
        val pendingTaskIds = pending.filterNot { it.permanentFailure }.filter { it.entityType == "task" }.mapTo(HashSet()) { it.entityId }
        mutate { snap ->
            if (!isHydrated) return@mutate snap
            val mergedTasks = PathCloudSyncBridge.mergeTasksPreservingFocus(delta.tasks, snap.tasks, pendingTaskIds)
            val mergedFocus = (delta.focusSessions + snap.focusSessions.filter { l -> delta.focusSessions.none { it.id == l.id } })
            val mergedNotifs = (delta.notifications + snap.notifications.filter { l -> delta.notifications.none { it.id == l.id } })
            val mergedHistory = (delta.history + snap.history.filter { l -> delta.history.none { it.date == l.date } })
                .sortedByDescending { it.date }
            val mergedClasses = if (remoteClasses.isNotEmpty()) {
                remoteClasses + snap.classrooms.filter { l -> remoteClasses.none { it.id == l.id } }
            } else snap.classrooms
            val merged = snap.copy(
                settings = delta.settings ?: snap.settings,
                profileVisibility = delta.profileVisibility ?: snap.profileVisibility,
                allowFriendRequests = delta.allowFriendRequests ?: snap.allowFriendRequests,
                weekStartsOn = delta.weekStartsOn ?: snap.weekStartsOn,
                tasks = mergedTasks,
                focusSessions = mergedFocus,
                notifications = mergedNotifs,
                history = mergedHistory,
                classrooms = mergedClasses,
            )
            timerCheckpoint.applyToSnapshot(merged, checkpoint, preserveTimerState = true)
        }
    }

    private fun uid(): String = UUID.randomUUID().toString().take(8)
    private fun Double.ifZero(fallback: Double): Double = if (this <= 0.0) fallback else this
}
