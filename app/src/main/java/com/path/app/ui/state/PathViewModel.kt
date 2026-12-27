package com.path.app.ui.state

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.path.app.data.android.PathLockAccessibilityService
import com.path.app.data.android.PathLockMonitor
import com.path.app.data.android.PathLockPermissionHelper
import com.path.app.data.android.PathSoundEngine
import com.path.app.data.repository.VoltNavigationTargets
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.pathlock.PathLockHealth
import com.path.app.domain.pathlock.PathLockPermissionStatus
import com.path.app.domain.pathlock.PathLockStateController
import com.path.app.domain.repository.LockScreenTimeGateway
import com.path.app.domain.repository.PathDataRepository
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

enum class AppScreen {
    WELCOME,
    LOGIN,
    SIGNUP,
    FORGOT_PASSWORD,
    ONBOARDING_LANGUAGE,
    ONBOARDING_ROLE,
    ONBOARDING_GOALS,
    ONBOARDING_DISCOVERY,
    ONBOARDING_SCREEN_TIME_INTRO,
    ONBOARDING_SCREEN_TIME_GUESS,
    ONBOARDING_SCREEN_TIME_REVEAL,
    MAIN_SHELL,
}

enum class SubOverlay {
    NONE,
    PLANNER,
    STUDY_PLAN,
    CLASSROOMS,
    CLASSROOM_DETAIL,
    CHALLENGES,
    SMARTMARK,
    QUESTION_BANK,
    ACHIEVEMENTS,
    NOTIFICATIONS,
    SEARCH,
    SCANNER,
    VOLT,
    LOCK_DEACTIVATE,
    LOCK_TUTORIAL,
    RESTRICTION_EDITOR,
}

data class PathUiState(
    val hydrated: Boolean = false,
    val screen: AppScreen = AppScreen.WELCOME,
    val studentTab: StudentNavTab = StudentNavTab.HOME,
    val teacherTab: TeacherNavTab = TeacherNavTab.HOME,
    val parentTab: ParentNavTab = ParentNavTab.HOME,
    val overlay: SubOverlay = SubOverlay.NONE,
    val activeClassroomId: String? = null,
    val activeSmartMarkId: String? = null,
    val activeManagedAppId: String? = null,
    val activeGroupId: String? = null,
    val isBusy: Boolean = false,
    val feedbackError: String? = null,
    val feedbackInfo: String? = null,
    val screenTimeMeasurement: ScreenTimeMeasurement = ScreenTimeMeasurement("not_checked"),
    val showFullChargeCelebration: Boolean = false,
    val voltMood: VoltMood = VoltMood.IDLE,
    val lastDetectedRestrictedApp: String? = null,
    val pathLockPermissions: PathLockPermissionStatus = PathLockPermissionStatus(),
    val pathLockHealth: PathLockHealth = PathLockHealth.SETUP_REQUIRED,
    val pathLockLastBlocked: String? = null,
    val pathLockOpenedSettings: Boolean = false,
    val inFlightVoltActionIds: Set<String> = emptySet(),
    val isClearingVoltHistory: Boolean = false,
)

class PathViewModel(
    val repository: PathDataRepository,
    val screenTimeGateway: LockScreenTimeGateway,
    val soundEngine: PathSoundEngine? = null,
    val lockMonitor: PathLockMonitor? = null,
    val permissionHelper: PathLockPermissionHelper? = null,
) : ViewModel() {

    val snapshot: StateFlow<PathAppSnapshot> = repository.snapshot
    val isOnline: StateFlow<Boolean> = repository.isOnline
    private val _ui = MutableStateFlow(PathUiState())
    val ui: StateFlow<PathUiState> = _ui.asStateFlow()
    private var timerLoopJob: Job? = null
    private val tickInFlight = AtomicBoolean(false)

    init {
        viewModelScope.launch {
            repository.hydrate()
            // Restore & catch up any active Daily Planner Pomodoro timer before presenting UI.
            repository.tickPlannerTimer(forcePersist = true)
            val user = repository.snapshot.value.currentUser
            val initialScreen = resolvePostAuthScreen(user)
            _ui.value = _ui.value.copy(
                hydrated = true,
                screen = initialScreen,
                screenTimeMeasurement = if (screenTimeGateway.hasUsageAccess()) {
                    screenTimeGateway.getSevenDayAverage()
                } else {
                    ScreenTimeMeasurement(status = "denied")
                },
            )
            refreshPathLockPermissions()
            // Soft background sync (never blocks UI startup). If cloud restore finishes onboarding state
            // for an already signed-in user stuck on an onboarding screen, advance directly to MAIN_SHELL.
            launch {
                repository.syncWithRenderIfAvailable()
                val refreshed = repository.snapshot.value.currentUser
                val curScreen = _ui.value.screen
                if (
                    refreshed != null &&
                    curScreen != AppScreen.MAIN_SHELL &&
                    curScreen != AppScreen.WELCOME &&
                    curScreen != AppScreen.LOGIN &&
                    curScreen != AppScreen.SIGNUP &&
                    curScreen != AppScreen.FORGOT_PASSWORD &&
                    resolvePostAuthScreen(refreshed) == AppScreen.MAIN_SHELL
                ) {
                    _ui.value = _ui.value.copy(screen = AppScreen.MAIN_SHELL)
                }
            }
            // Observe live AccessibilityService connection & last blocked screen state
            launch {
                PathLockAccessibilityService.isConnected.collect {
                    refreshPathLockPermissions()
                }
            }
            launch {
                PathLockAccessibilityService.lastBlockedSummary.collect { summary ->
                    if (summary != _ui.value.pathLockLastBlocked) {
                        _ui.value = _ui.value.copy(pathLockLastBlocked = summary)
                    }
                }
            }
            // Lightweight permission health & optional UsageStats monitoring loop
            launch {
                var cycles = 0
                while (true) {
                    delay(3_000L)
                    cycles++
                    refreshPathLockPermissions()
                    if (cycles % 4 == 0) {
                        val lock = repository.snapshot.value.pathLock
                        if (
                            lock.status == LockSessionStatus.ACTIVE &&
                            screenTimeGateway.hasUsageAccess() &&
                            !PathLockAccessibilityService.isConnected.value
                        ) {
                            val hit = lockMonitor?.detectCurrentForegroundRestrictedApp(lock.configs)
                            if (hit != null && hit != _ui.value.lastDetectedRestrictedApp) {
                                _ui.value = _ui.value.copy(lastDetectedRestrictedApp = hit)
                                lockMonitor?.postFocusReminder(hit)
                            }
                        } else if (_ui.value.lastDetectedRestrictedApp != null) {
                            _ui.value = _ui.value.copy(lastDetectedRestrictedApp = null)
                        }
                    }
                }
            }
            ensureSingleTimerLoop()
        }
    }

    private fun ensureSingleTimerLoop() {
        if (timerLoopJob?.isActive == true) return
        timerLoopJob = viewModelScope.launch {
            while (true) {
                delay(1_000L)
                if (!tickInFlight.compareAndSet(false, true)) continue
                try {
                    val before = repository.snapshot.value
                    if (!before.dailyPlannerTimer.running) continue
                    val beforePhase = before.dailyPlannerTimer.phase
                    val today = java.time.LocalDate.now().toString()
                    val beforeReq = before.tasks.filter { it.scheduledDate == today && it.isRequired }
                    val wasAllDone = beforeReq.isNotEmpty() && beforeReq.all { it.completed }
                    val prevCompletedIds = before.tasks.filter { it.completed }.mapTo(mutableSetOf()) { it.id }

                    repository.tickPlannerTimer()

                    val after = repository.snapshot.value
                    val afterReq = after.tasks.filter { it.scheduledDate == today && it.isRequired }
                    val nowAllDone = afterReq.isNotEmpty() && afterReq.all { it.completed }
                    val newlyCompleted = after.tasks.any { it.completed && it.id !in prevCompletedIds }
                    when {
                        !wasAllDone && nowAllDone -> {
                            _ui.value = _ui.value.copy(showFullChargeCelebration = true)
                            soundEngine?.playFullChargeSurge(after.settings)
                        }
                        after.dailyPlannerTimer.phase != beforePhase -> {
                            soundEngine?.playFocusComplete(after.settings)
                        }
                        newlyCompleted -> {
                            soundEngine?.playTaskSpark(after.settings)
                        }
                    }
                } finally {
                    tickInFlight.set(false)
                }
            }
        }
    }

    val isTimerLoopActive: Boolean
        get() = timerLoopJob?.isActive == true

    fun navigate(screen: AppScreen) {
        _ui.value = _ui.value.copy(screen = screen, feedbackError = null, feedbackInfo = null)
    }

    fun openOverlay(
        overlay: SubOverlay,
        classroomId: String? = null,
        smartMarkId: String? = null,
        appId: String? = null,
        groupId: String? = null,
    ) {
        _ui.value = _ui.value.copy(
            overlay = overlay,
            activeClassroomId = classroomId ?: _ui.value.activeClassroomId,
            activeSmartMarkId = smartMarkId ?: _ui.value.activeSmartMarkId,
            activeManagedAppId = appId ?: _ui.value.activeManagedAppId,
            activeGroupId = groupId ?: _ui.value.activeGroupId,
            feedbackError = null,
        )
    }

    fun closeOverlay() {
        _ui.value = _ui.value.copy(overlay = SubOverlay.NONE, feedbackError = null)
    }

    fun selectStudentTab(tab: StudentNavTab) {
        _ui.value = _ui.value.copy(studentTab = tab, overlay = SubOverlay.NONE)
    }

    fun selectTeacherTab(tab: TeacherNavTab) {
        _ui.value = _ui.value.copy(teacherTab = tab, overlay = SubOverlay.NONE)
    }

    fun selectParentTab(tab: ParentNavTab) {
        _ui.value = _ui.value.copy(parentTab = tab, overlay = SubOverlay.NONE)
    }

    fun clearFeedback() {
        _ui.value = _ui.value.copy(feedbackError = null, feedbackInfo = null)
    }

    fun dismissFullCharge() {
        _ui.value = _ui.value.copy(showFullChargeCelebration = false)
    }

    fun refreshScreenTime() {
        val m = if (screenTimeGateway.hasUsageAccess()) {
            screenTimeGateway.getSevenDayAverage()
        } else {
            ScreenTimeMeasurement(status = "denied")
        }
        _ui.value = _ui.value.copy(screenTimeMeasurement = m)
    }

    fun refreshPathLockPermissions() {
        val helper = permissionHelper ?: return
        val perms = helper.readPermissionStatus()
        val storedStatus = repository.snapshot.value.pathLock.status
        val revocation = PathLockStateController.checkPermissionRevocation(storedStatus, perms)
        if (revocation != null) {
            val (newStatus, msg) = revocation
            _ui.value = _ui.value.copy(
                pathLockPermissions = perms,
                pathLockHealth = PathLockHealth.PERMISSION_REVOKED,
                feedbackError = msg,
            )
            viewModelScope.launch {
                repository.setPathLockStatus(newStatus, msg)
            }
        } else {
            val health = PathLockStateController.evaluateHealth(storedStatus, perms)
            _ui.value = _ui.value.copy(
                pathLockPermissions = perms,
                pathLockHealth = health,
            )
        }
    }

    fun openPathLockAccessibilitySettings(): Boolean {
        _ui.value = _ui.value.copy(pathLockOpenedSettings = true)
        return permissionHelper?.openAccessibilitySettings() ?: false
    }

    fun activatePathLock() {
        viewModelScope.launch {
            val perms = permissionHelper?.readPermissionStatus() ?: PathLockPermissionStatus()
            val attempt = PathLockStateController.attemptActivation(perms)
            if (!attempt.allowed) {
                repository.setPathLockStatus(LockSessionStatus.PERMISSION_REQUIRED, attempt.message)
                val health = PathLockStateController.evaluateHealth(LockSessionStatus.PERMISSION_REQUIRED, perms)
                _ui.value = _ui.value.copy(
                    pathLockPermissions = perms,
                    pathLockHealth = health,
                    feedbackError = attempt.message,
                    feedbackInfo = null,
                )
                return@launch
            }
            // Re-verify live permissions immediately before committing ACTIVE state.
            val livePerms = permissionHelper?.readPermissionStatus() ?: PathLockPermissionStatus()
            val verifiedAttempt = PathLockStateController.attemptActivation(livePerms)
            if (!verifiedAttempt.allowed) {
                repository.setPathLockStatus(LockSessionStatus.PERMISSION_REQUIRED, verifiedAttempt.message)
                val health = PathLockStateController.evaluateHealth(LockSessionStatus.PERMISSION_REQUIRED, livePerms)
                _ui.value = _ui.value.copy(
                    pathLockPermissions = livePerms,
                    pathLockHealth = health,
                    feedbackError = verifiedAttempt.message,
                    feedbackInfo = null,
                )
                return@launch
            }
            repository.setPathLockStatus(LockSessionStatus.ACTIVE, verifiedAttempt.message)
            val persistedStatus = repository.snapshot.value.pathLock.status
            val confirmedActive = persistedStatus == LockSessionStatus.ACTIVE
            val finalHealth = PathLockStateController.evaluateHealth(persistedStatus, livePerms)
            _ui.value = _ui.value.copy(
                pathLockPermissions = livePerms,
                pathLockHealth = finalHealth,
                feedbackError = if (confirmedActive) null else "PATH LOCK could not be activated. Please try again.",
                feedbackInfo = if (confirmedActive) verifiedAttempt.message else null,
            )
        }
    }

    fun deactivatePathLock() {
        viewModelScope.launch {
            repository.setPathLockStatus(LockSessionStatus.READY, "Deactivated by user after verification.")
            val perms = permissionHelper?.readPermissionStatus() ?: PathLockPermissionStatus()
            _ui.value = _ui.value.copy(
                pathLockPermissions = perms,
                pathLockHealth = PathLockStateController.evaluateHealth(LockSessionStatus.READY, perms),
                feedbackInfo = "PATH LOCK deactivated.",
                feedbackError = null,
            )
            closeOverlay()
        }
    }

    fun login(username: String, password: String) = launchBusy {
        when (val r = repository.auth.login(username, password)) {
            is PathResult.Success -> {
                _ui.value = _ui.value.copy(
                    screen = resolvePostAuthScreen(r.value),
                    feedbackError = null,
                )
            }
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun signup(username: String, email: String, fullName: String, password: String) = launchBusy {
        when (val r = repository.auth.signup(username, email, fullName, password)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(screen = AppScreen.ONBOARDING_LANGUAGE, feedbackError = null)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun requestReset(emailOrUsername: String) = launchBusy {
        when (val r = repository.auth.requestPasswordReset(emailOrUsername)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(feedbackInfo = r.value, feedbackError = null)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun signInWithGoogle(context: android.content.Context) = launchBusy {
        when (val tokenRes = com.path.app.data.firebase.GoogleCredentialHelper.requestInteractiveGoogleIdToken(context)) {
            is com.path.app.data.firebase.GoogleTokenResult.Cancelled -> {
                _ui.value = _ui.value.copy(isBusy = false)
            }
            is com.path.app.data.firebase.GoogleTokenResult.Error -> {
                _ui.value = _ui.value.copy(feedbackError = tokenRes.message)
            }
            is com.path.app.data.firebase.GoogleTokenResult.Success -> {
                when (val r = repository.auth.signInWithGoogle(tokenRes.idToken)) {
                    is PathResult.Success -> _ui.value = _ui.value.copy(
                        screen = resolvePostAuthScreen(r.value),
                        feedbackError = null,
                    )
                    is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
                }
            }
        }
    }

    fun linkGoogleAccount(context: android.content.Context) = launchBusy {
        when (val tokenRes = com.path.app.data.firebase.GoogleCredentialHelper.requestInteractiveGoogleIdToken(context)) {
            is com.path.app.data.firebase.GoogleTokenResult.Cancelled -> {
                _ui.value = _ui.value.copy(isBusy = false)
            }
            is com.path.app.data.firebase.GoogleTokenResult.Error -> {
                _ui.value = _ui.value.copy(feedbackError = tokenRes.message)
            }
            is com.path.app.data.firebase.GoogleTokenResult.Success -> {
                when (val r = repository.auth.linkGoogleAccount(tokenRes.idToken)) {
                    is PathResult.Success -> _ui.value = _ui.value.copy(feedbackInfo = r.value, feedbackError = null)
                    is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
                }
            }
        }
    }

    fun linkUsernamePassword(username: String, password: String, recoveryEmail: String?) = launchBusy {
        when (val r = repository.auth.linkUsernamePassword(username, password, recoveryEmail)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(feedbackInfo = r.value, feedbackError = null)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun currentAuthProviders(): List<String> = repository.auth.currentAuthProviders()

    fun previewLanguage(language: AppLanguage) {
        viewModelScope.launch { repository.updateSettings { it.copy(language = language) } }
    }

    fun saveLanguage(language: AppLanguage) = launchBusy {
        when (val r = repository.auth.updateOnboardingLanguage(language)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(screen = AppScreen.ONBOARDING_ROLE)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun saveRole(role: UserRole) = launchBusy {
        when (val r = repository.auth.updateUserRole(role)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(screen = AppScreen.ONBOARDING_GOALS)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun saveGoals(goals: List<String>) = launchBusy {
        when (val r = repository.auth.updateGoals(goals)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(screen = AppScreen.ONBOARDING_DISCOVERY)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun saveDiscovery(source: String) = launchBusy {
        when (val r = repository.auth.updateDiscoverySource(source)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(screen = AppScreen.ONBOARDING_SCREEN_TIME_INTRO)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun saveScreenTimeGuess(minutes: Int) = launchBusy {
        refreshScreenTime()
        val m = _ui.value.screenTimeMeasurement
        val actual = m.takeIf { it.status == "granted" }?.dailyAverageMinutes
        when (val r = repository.auth.updateScreenTimeEstimate(minutes, actual)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(screen = AppScreen.ONBOARDING_SCREEN_TIME_REVEAL, feedbackError = null)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun finishOnboarding() = launchBusy {
        val m = _ui.value.screenTimeMeasurement
        val actual = m.takeIf { it.status == "granted" }?.dailyAverageMinutes
        val period = m.takeIf { it.status == "granted" }?.periodLabel
        val status = when (m.status) {
            "granted" -> "granted"
            "denied" -> "denied"
            else -> "skipped"
        }
        when (val r = repository.auth.completeOnboarding(status, actual, period)) {
            is PathResult.Success -> {
                val targetScreen = resolvePostOnboardingScreen(r.value)
                _ui.value = _ui.value.copy(
                    screen = targetScreen,
                    studentTab = StudentNavTab.HOME,
                    teacherTab = TeacherNavTab.HOME,
                    parentTab = ParentNavTab.HOME,
                    feedbackError = if (targetScreen == AppScreen.ONBOARDING_ROLE) {
                        repository.snapshot.value.settings.language.tx(
                            "Please select your account role before continuing.",
                            "يرجى اختيار نوع حسابك قبل المتابعة.",
                            "Veuillez sélectionner votre rôle avant de continuer.",
                        )
                    } else null,
                )
            }
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    companion object {
        internal fun resolvePostOnboardingScreen(user: UserProfile?): AppScreen = when {
            user == null -> AppScreen.WELCOME
            user.role == null -> AppScreen.ONBOARDING_ROLE
            else -> AppScreen.MAIN_SHELL
        }

        internal fun resolvePostAuthScreen(user: UserProfile?): AppScreen = when {
            user == null -> AppScreen.WELCOME
            user.onboardingCompleted && user.role != null -> AppScreen.MAIN_SHELL
            user.personalizationStep == "complete" -> if (user.role != null) AppScreen.MAIN_SHELL else AppScreen.ONBOARDING_ROLE
            user.personalizationStep == "language" -> AppScreen.ONBOARDING_LANGUAGE
            user.personalizationStep == "q1" -> AppScreen.ONBOARDING_ROLE
            user.personalizationStep == "q2" -> AppScreen.ONBOARDING_GOALS
            user.personalizationStep == "q3" -> AppScreen.ONBOARDING_DISCOVERY
            user.personalizationStep == "q4" -> AppScreen.ONBOARDING_SCREEN_TIME_INTRO
            user.personalizationStep == "screen_time_intro" -> AppScreen.ONBOARDING_SCREEN_TIME_REVEAL
            user.language == null -> AppScreen.ONBOARDING_LANGUAGE
            user.role == null -> AppScreen.ONBOARDING_ROLE
            user.discoverySource.isNullOrBlank() -> AppScreen.ONBOARDING_DISCOVERY
            user.role == UserRole.STUDENT && user.screenTimeGuessMinutes == null -> AppScreen.ONBOARDING_SCREEN_TIME_INTRO
            else -> AppScreen.ONBOARDING_SCREEN_TIME_REVEAL
        }
    }

    fun logout() = launchBusy {
        repository.auth.logout()
        _ui.value = PathUiState(hydrated = true, screen = AppScreen.WELCOME)
    }

    fun deleteAccount() = launchBusy {
        repository.deleteLocalAccountData()
        _ui.value = PathUiState(hydrated = true, screen = AppScreen.WELCOME, feedbackInfo = "Local account data cleared.")
    }

    fun startPlannerDay(taskId: String? = null) {
        viewModelScope.launch(kotlinx.coroutines.NonCancellable) {
            repository.startPlannerDay(taskId)
        }
    }

    fun togglePlannerTimerPause() {
        viewModelScope.launch(kotlinx.coroutines.NonCancellable) {
            repository.togglePlannerTimerPause()
        }
    }

    fun resetPlannerTimer() {
        viewModelScope.launch(kotlinx.coroutines.NonCancellable) {
            repository.resetPlannerTimer()
        }
    }

    fun selectPlannerFocusTask(taskId: String) {
        viewModelScope.launch {
            repository.selectPlannerFocusTask(taskId)
        }
    }

    fun flushPlannerTimer() {
        if (!_ui.value.hydrated) return
        viewModelScope.launch(kotlinx.coroutines.NonCancellable) {
            repository.flushPlannerTimer()
        }
    }

    fun toggleTask(taskId: String) {
        viewModelScope.launch {
            val today = java.time.LocalDate.now().toString()
            val before = repository.snapshot.value
            val beforeTask = before.tasks.firstOrNull { it.id == taskId } ?: return@launch
            val beforeReq = before.tasks.filter { it.scheduledDate == today && it.isRequired }
            val wasAllDone = beforeReq.isNotEmpty() && beforeReq.all { it.completed }
            val prevUnlocked = before.achievements.count { it.unlocked }
            repository.toggleTaskCompleted(taskId)
            val snap = repository.snapshot.value
            val afterTask = snap.tasks.firstOrNull { it.id == taskId } ?: return@launch
            if (afterTask.completed == beforeTask.completed) return@launch
            val afterReq = snap.tasks.filter { it.scheduledDate == today && it.isRequired }
            val nowAllDone = afterReq.isNotEmpty() && afterReq.all { it.completed }
            val newUnlocked = snap.achievements.count { it.unlocked }
            when {
                !wasAllDone && nowAllDone -> {
                    _ui.value = _ui.value.copy(showFullChargeCelebration = true)
                    soundEngine?.playFullChargeSurge(snap.settings)
                }
                newUnlocked > prevUnlocked -> soundEngine?.playAchievementChime(snap.settings)
                else -> soundEngine?.playTaskSpark(snap.settings)
            }
        }
    }

    fun dismissFeedback() {
        _ui.value = _ui.value.copy(feedbackError = null, feedbackInfo = null)
    }

    fun sendVolt(text: String, attachment: VoltAttachmentMeta? = null, extractedText: String? = null) {
        if (text.isBlank() && attachment == null) return
        if (_ui.value.voltMood == VoltMood.THINKING) return
        viewModelScope.launch {
            _ui.value = _ui.value.copy(voltMood = VoltMood.THINKING, feedbackError = null, feedbackInfo = null)
            val result = repository.sendVoltMessage(text, attachment, extractedText)
            _ui.value = when (result) {
                is PathResult.Success -> _ui.value.copy(voltMood = result.value.mood, feedbackError = null)
                is PathResult.Error -> _ui.value.copy(voltMood = VoltMood.IDLE, feedbackError = result.message)
            }
        }
    }

    fun confirmVoltAction(messageId: String) {
        if (messageId in _ui.value.inFlightVoltActionIds) return
        _ui.value = _ui.value.copy(
            inFlightVoltActionIds = _ui.value.inFlightVoltActionIds + messageId,
            feedbackError = null,
            feedbackInfo = null,
        )
        viewModelScope.launch {
            try {
                when (val r = repository.confirmVoltPendingActionWithOutcome(messageId)) {
                    is PathResult.Success -> {
                        _ui.value = _ui.value.copy(
                            voltMood = VoltMood.CELEBRATING,
                            feedbackInfo = r.value.message,
                            feedbackError = null,
                        )
                        soundEngine?.playTaskSpark(repository.snapshot.value.settings)
                        val target = r.value.navigationTarget
                        when {
                            target == VoltNavigationTargets.LOCK_DEACTIVATE_OVERLAY -> openOverlay(SubOverlay.LOCK_DEACTIVATE)
                            target == VoltNavigationTargets.LOCK_ACCESSIBILITY_SETTINGS -> openPathLockAccessibilitySettings()
                            target != null && target.startsWith(VoltNavigationTargets.SCREEN_PREFIX) -> {
                                navigateFromVoltScreenTarget(target.removePrefix(VoltNavigationTargets.SCREEN_PREFIX))
                            }
                        }
                    }
                    is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
                }
            } finally {
                _ui.value = _ui.value.copy(
                    inFlightVoltActionIds = _ui.value.inFlightVoltActionIds - messageId,
                )
            }
        }
    }

    fun cancelVoltAction(messageId: String) {
        if (messageId in _ui.value.inFlightVoltActionIds) return
        _ui.value = _ui.value.copy(
            inFlightVoltActionIds = _ui.value.inFlightVoltActionIds + messageId,
            feedbackError = null,
            feedbackInfo = null,
        )
        viewModelScope.launch {
            try {
                when (val r = repository.cancelVoltPendingActionWithOutcome(messageId)) {
                    is PathResult.Success -> _ui.value = _ui.value.copy(
                        feedbackInfo = r.value,
                        feedbackError = null,
                    )
                    is PathResult.Error -> _ui.value = _ui.value.copy(
                        feedbackError = r.message,
                    )
                }
            } finally {
                _ui.value = _ui.value.copy(
                    inFlightVoltActionIds = _ui.value.inFlightVoltActionIds - messageId,
                )
            }
        }
    }

    fun clearVoltHistory() {
        if (_ui.value.isClearingVoltHistory) return
        _ui.value = _ui.value.copy(isClearingVoltHistory = true, feedbackError = null)
        viewModelScope.launch {
            try {
                repository.clearVoltHistory()
            } finally {
                _ui.value = _ui.value.copy(isClearingVoltHistory = false)
            }
        }
    }

    private fun navigateFromVoltScreenTarget(rawDestination: String) {
        val role = repository.snapshot.value.currentUser?.role ?: return
        val dest = rawDestination.trim().lowercase().replace('-', '_').replace(' ', '_')
        when (role) {
            UserRole.STUDENT -> when (dest) {
                "home" -> selectStudentTab(StudentNavTab.HOME)
                "insights" -> selectStudentTab(StudentNavTab.INSIGHTS)
                "lock" -> selectStudentTab(StudentNavTab.LOCK)
                "groups" -> selectStudentTab(StudentNavTab.GROUPS)
                "profile", "settings" -> selectStudentTab(StudentNavTab.PROFILE)
                "planner" -> openOverlay(SubOverlay.PLANNER)
                "study_plan" -> openOverlay(SubOverlay.STUDY_PLAN)
                "classrooms" -> openOverlay(SubOverlay.CLASSROOMS)
                "challenges" -> openOverlay(SubOverlay.CHALLENGES)
                "notifications" -> openOverlay(SubOverlay.NOTIFICATIONS)
                "search" -> openOverlay(SubOverlay.SEARCH)
                "scanner" -> openOverlay(SubOverlay.SCANNER)
                "achievements" -> openOverlay(SubOverlay.ACHIEVEMENTS)
            }
            UserRole.TEACHER -> when (dest) {
                "home" -> selectTeacherTab(TeacherNavTab.HOME)
                "classes" -> selectTeacherTab(TeacherNavTab.CLASSES)
                "assignments" -> selectTeacherTab(TeacherNavTab.ASSIGNMENTS)
                "profile", "settings" -> selectTeacherTab(TeacherNavTab.PROFILE)
                "classrooms" -> openOverlay(SubOverlay.CLASSROOMS)
                "smartmark" -> openOverlay(SubOverlay.SMARTMARK)
                "question_bank" -> openOverlay(SubOverlay.QUESTION_BANK)
                "notifications" -> openOverlay(SubOverlay.NOTIFICATIONS)
                "search" -> openOverlay(SubOverlay.SEARCH)
            }
            UserRole.PARENT -> when (dest) {
                "home" -> selectParentTab(ParentNavTab.HOME)
                "children" -> selectParentTab(ParentNavTab.CHILDREN)
                "progress" -> selectParentTab(ParentNavTab.PROGRESS)
                "notifications" -> selectParentTab(ParentNavTab.NOTIFICATIONS)
                "profile", "settings" -> selectParentTab(ParentNavTab.PROFILE)
            }
        }
    }

    fun reconcileVoltAction(messageId: String) {
        if (messageId in _ui.value.inFlightVoltActionIds) return
        _ui.value = _ui.value.copy(
            inFlightVoltActionIds = _ui.value.inFlightVoltActionIds + messageId,
            feedbackError = null,
        )
        viewModelScope.launch {
            try {
                when (val r = repository.reconcileVoltAction(messageId)) {
                    is PathResult.Success -> _ui.value = _ui.value.copy(
                        feedbackInfo = r.value.message,
                        feedbackError = null,
                    )
                    is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
                }
            } finally {
                _ui.value = _ui.value.copy(
                    inFlightVoltActionIds = _ui.value.inFlightVoltActionIds - messageId,
                )
            }
        }
    }

    fun createBackup() = launchBusy {
        when (val r = repository.createLocalBackup()) {
            is PathResult.Success -> _ui.value = _ui.value.copy(feedbackInfo = "Backup saved: ${r.value.fileName} (SHA-256 ${r.value.sha256.take(10)}…)")
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun verifyBackup(record: BackupRecord) = launchBusy {
        when (val r = repository.verifyBackup(record)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(feedbackInfo = "SHA-256 verified OK for ${record.fileName}.", feedbackError = null)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun restoreBackup(record: BackupRecord) = launchBusy {
        when (val r = repository.restoreBackup(record)) {
            is PathResult.Success -> _ui.value = _ui.value.copy(feedbackInfo = r.value, feedbackError = null)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    fun syncRender() = launchBusy {
        when (val r = repository.syncWithRenderIfAvailable()) {
            is PathResult.Success -> _ui.value = _ui.value.copy(feedbackInfo = r.value, feedbackError = null)
            is PathResult.Error -> _ui.value = _ui.value.copy(feedbackError = r.message)
        }
    }

    private fun launchBusy(block: suspend () -> Unit) {
        viewModelScope.launch {
            _ui.value = _ui.value.copy(isBusy = true, feedbackError = null)
            try {
                block()
            } finally {
                _ui.value = _ui.value.copy(isBusy = false)
            }
        }
    }

    class Factory(
        private val repository: PathDataRepository,
        private val screenTimeGateway: LockScreenTimeGateway,
        private val soundEngine: PathSoundEngine? = null,
        private val lockMonitor: PathLockMonitor? = null,
        private val permissionHelper: PathLockPermissionHelper? = null,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            PathViewModel(repository, screenTimeGateway, soundEngine, lockMonitor, permissionHelper) as T
    }
}
