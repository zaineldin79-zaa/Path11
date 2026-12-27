package com.path.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.path.app.data.firebase.configureAppCheck
import com.path.app.domain.model.*
import com.path.app.ui.components.*
import com.path.app.ui.screens.*
import com.path.app.ui.state.AppScreen
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.state.SubOverlay
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathTheme
import com.path.app.ui.theme.PathThemeTokens

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureAppCheck(this, intent)
        enableEdgeToEdge()
        val app = application as PathApplication
        setContent {
            val vm: PathViewModel = viewModel(
                factory = PathViewModel.Factory(
                    app.repository,
                    app.screenTimeGateway,
                    app.soundEngine,
                    app.lockMonitor,
                    app.permissionHelper,
                )
            )
            PathRootApp(vm)
        }
    }
}

@Composable
private fun PathRootApp(vm: PathViewModel) {
    val snapshot by vm.snapshot.collectAsStateWithLifecycle()
    val ui by vm.ui.collectAsStateWithLifecycle()
    val isOnline by vm.isOnline.collectAsStateWithLifecycle()
    val s = snapshot.settings
    val systemDark = isSystemInDarkTheme()
    val lifecycleOwner = LocalLifecycleOwner.current

    DisposableEffect(lifecycleOwner, vm) {
        val observer = LifecycleEventObserver { _, event ->
            val shouldFlush = event == Lifecycle.Event.ON_PAUSE ||
                event == Lifecycle.Event.ON_STOP ||
                event == Lifecycle.Event.ON_RESUME
            if (shouldFlush && vm.ui.value.hydrated) {
                vm.flushPlannerTimer()
            }
            if (event == Lifecycle.Event.ON_RESUME && vm.ui.value.hydrated) {
                vm.refreshPathLockPermissions()
                vm.refreshScreenTime()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    PathTheme(
        themeMode = s.themeMode,
        contrast = s.contrast,
        density = s.density,
        motion = s.motion,
        language = s.language,
        systemDark = systemDark,
    ) {
        if (!ui.hydrated) {
            Box(
                modifier = Modifier.fillMaxSize().background(PathThemeTokens.colors.background),
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator(color = PathPalette.Yellow)
            }
            return@PathTheme
        }

        Box(modifier = Modifier.fillMaxSize().background(PathThemeTokens.colors.background)) {
            when (ui.screen) {
                AppScreen.WELCOME -> WelcomeScreen(
                    lang = s.language,
                    onGetStarted = { vm.navigate(AppScreen.SIGNUP) },
                    onLogin = { vm.navigate(AppScreen.LOGIN) },
                )
                AppScreen.LOGIN, AppScreen.SIGNUP, AppScreen.FORGOT_PASSWORD -> AuthScreen(ui, s.language, vm)
                AppScreen.ONBOARDING_LANGUAGE,
                AppScreen.ONBOARDING_ROLE,
                AppScreen.ONBOARDING_GOALS,
                AppScreen.ONBOARDING_DISCOVERY,
                AppScreen.ONBOARDING_SCREEN_TIME_INTRO,
                AppScreen.ONBOARDING_SCREEN_TIME_GUESS,
                AppScreen.ONBOARDING_SCREEN_TIME_REVEAL -> OnboardingRouter(ui, snapshot, vm)
                AppScreen.MAIN_SHELL -> androidx.compose.runtime.key(snapshot.currentUser?.id) {
                    val currentUser = snapshot.currentUser
                    val role = currentUser?.role
                    if (currentUser == null) {
                        LaunchedEffect(Unit) { vm.navigate(AppScreen.WELCOME) }
                        WelcomeScreen(
                            lang = s.language,
                            onGetStarted = { vm.navigate(AppScreen.SIGNUP) },
                            onLogin = { vm.navigate(AppScreen.LOGIN) },
                        )
                    } else if (role == null) {
                        LaunchedEffect(currentUser.id) { vm.navigate(AppScreen.ONBOARDING_ROLE) }
                        OnboardingRouter(ui.copy(screen = AppScreen.ONBOARDING_ROLE), snapshot, vm)
                    } else {
                        Box(modifier = Modifier.fillMaxSize()) {
                        when (role) {
                            UserRole.STUDENT -> when (ui.studentTab) {
                                StudentNavTab.HOME -> StudentHomeScreen(snapshot, vm)
                                StudentNavTab.INSIGHTS -> InsightsScreen(snapshot, vm)
                                StudentNavTab.LOCK -> PathLockDashboardScreen(snapshot, ui, vm)
                                StudentNavTab.GROUPS -> CommunityGroupsScreen(snapshot, vm)
                                StudentNavTab.PROFILE -> SettingsProfileScreen(snapshot, ui, vm)
                            }
                            UserRole.TEACHER -> when (ui.teacherTab) {
                                TeacherNavTab.HOME -> TeacherHomeScreen(snapshot, vm)
                                TeacherNavTab.CLASSES -> ClassroomsOverlay(snapshot, vm)
                                TeacherNavTab.ASSIGNMENTS -> TeacherAssignmentsScreen(snapshot, vm)
                                TeacherNavTab.PROFILE -> SettingsProfileScreen(snapshot, ui, vm)
                            }
                            UserRole.PARENT -> when (ui.parentTab) {
                                ParentNavTab.HOME -> ParentHomeScreen(snapshot, vm)
                                ParentNavTab.CHILDREN -> ParentChildrenScreen(snapshot, vm)
                                ParentNavTab.PROGRESS -> ParentProgressScreen(snapshot, vm)
                                ParentNavTab.NOTIFICATIONS -> ParentAlertsScreen(snapshot, vm)
                                ParentNavTab.PROFILE -> SettingsProfileScreen(snapshot, ui, vm)
                            }
                        }

                        // Floating 2D VOLT assistant launcher for all authenticated roles (role permissions enforced server + client side)
                        if (ui.overlay == SubOverlay.NONE) {
                            Box(
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .navigationBarsPadding()
                                    .padding(end = 14.dp, bottom = 86.dp)
                                    .size(56.dp)
                                    .clip(CircleShape)
                                    .background(PathThemeTokens.colors.surface)
                                    .clickable { vm.openOverlay(SubOverlay.VOLT) }
                                    .testTag("volt_fab_button"),
                                contentAlignment = Alignment.Center,
                            ) {
                                VoltMascot(mood = ui.voltMood, size = 44.dp)
                            }
                        }

                        // Role-specific exact bottom nav bars
                        Box(modifier = Modifier.align(Alignment.BottomCenter)) {
                            when (role) {
                                UserRole.STUDENT -> StudentBottomNavBar(ui.studentTab, s.language, vm::selectStudentTab)
                                UserRole.TEACHER -> TeacherBottomNavBar(ui.teacherTab, s.language, vm::selectTeacherTab)
                                UserRole.PARENT -> ParentBottomNavBar(
                                    activeTab = ui.parentTab,
                                    unreadCount = snapshot.parentLowMarkAlerts.count { !it.acknowledged },
                                    lang = s.language,
                                    onSelect = vm::selectParentTab,
                                )
                            }
                        }

                        if (!isOnline && snapshot.pendingSyncCount > 0 && ui.overlay == SubOverlay.NONE) {
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopCenter)
                                    .statusBarsPadding()
                                    .padding(top = 6.dp, start = 16.dp, end = 16.dp),
                            ) {
                                PathBadge(
                                    text = "Offline · ${snapshot.pendingSyncCount} queued",
                                    tone = PathPalette.Black,
                                    bgColor = PathPalette.Yellow,
                                )
                            }
                        }
                    }
                    }
                }
            }

            // Full-screen feature overlays
            when (ui.overlay) {
                SubOverlay.PLANNER -> DailyPlannerOverlay(snapshot, vm)
                SubOverlay.STUDY_PLAN -> StudyPlanOverlay(snapshot, vm)
                SubOverlay.CLASSROOMS -> ClassroomsOverlay(snapshot, vm)
                SubOverlay.CLASSROOM_DETAIL -> ClassroomDetailOverlay(snapshot, ui.activeClassroomId, vm)
                SubOverlay.CHALLENGES -> ChallengesOverlay(snapshot, vm)
                SubOverlay.SMARTMARK -> SmartMarkOverlay(snapshot, vm)
                SubOverlay.QUESTION_BANK -> QuestionBankOverlay(snapshot, vm)
                SubOverlay.ACHIEVEMENTS -> AchievementsOverlay(snapshot, vm)
                SubOverlay.NOTIFICATIONS -> NotificationsOverlay(snapshot, vm)
                SubOverlay.SEARCH -> SearchOverlay(snapshot, vm)
                SubOverlay.SCANNER -> ScannerOverlay(vm)
                SubOverlay.VOLT -> VoltAssistantOverlay(snapshot, ui, vm)
                SubOverlay.LOCK_DEACTIVATE -> PathLockDeactivationOverlay(snapshot, vm)
                SubOverlay.LOCK_TUTORIAL -> PathLockSetupTutorialOverlay(snapshot, ui, vm)
                SubOverlay.RESTRICTION_EDITOR -> RestrictionEditorOverlay(snapshot, ui.activeManagedAppId, vm)
                SubOverlay.NONE -> Unit
            }

            if (ui.showFullChargeCelebration) {
                PathFullChargeOverlay(lang = s.language, onDismiss = vm::dismissFullCharge)
            }
        }
    }
}
