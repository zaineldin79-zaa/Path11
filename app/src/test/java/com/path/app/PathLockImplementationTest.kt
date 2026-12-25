package com.path.app

import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.local.LocalPathStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.LockSessionStatus
import com.path.app.domain.model.PathConstants
import com.path.app.domain.pathlock.AccessibilitySetupStatus
import com.path.app.domain.pathlock.DeactivationChallengeState
import com.path.app.domain.pathlock.EnforcementAction
import com.path.app.domain.pathlock.LockDecision
import com.path.app.domain.pathlock.MessagingNavigationStrategy
import com.path.app.domain.pathlock.NavigationClickContext
import com.path.app.domain.pathlock.PathLockContentClassifier
import com.path.app.domain.pathlock.PathLockEnforcementController
import com.path.app.domain.pathlock.PathLockHealth
import com.path.app.domain.pathlock.PathLockHomeNavigator
import com.path.app.domain.pathlock.InAppReturnStep
import com.path.app.domain.pathlock.PathLockMessagingNavigator
import com.path.app.domain.pathlock.PathLockPermissionStatus
import com.path.app.domain.pathlock.PathLockStateController
import com.path.app.domain.pathlock.PathLockTutorial
import com.path.app.domain.pathlock.ScreenClassificationContext
import com.path.app.domain.scoring.PathScoringEngine
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PathLockImplementationTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun newRepo(dir: File): DefaultPathRepository = DefaultPathRepository(
        store = LocalPathStore(dir),
        remote = RenderPathGateway("http://127.0.0.1:1"),
        brokerClient = PathAuthBrokerClient(baseUrl = ""),
    )

    // -------------------------------------------------------------------------
    // 1. Permission detection, activation gating, revocation & service lifecycle
    // -------------------------------------------------------------------------

    @Test
    fun activation_failsWhenAccessibilityPermissionMissing() {
        val perms = PathLockPermissionStatus(
            accessibilityEnabled = false,
            serviceConnected = false,
            usageAccessGranted = true,
            notificationsGranted = true,
        )
        assertFalse(PathLockStateController.canActivate(perms))
        val attempt = PathLockStateController.attemptActivation(perms)
        assertFalse(attempt.allowed)
        assertEquals(LockSessionStatus.PERMISSION_REQUIRED, attempt.newStatus)
        assertEquals(PathLockHealth.SETUP_REQUIRED, PathLockStateController.evaluateHealth(LockSessionStatus.READY, perms))
    }

    @Test
    fun activation_failsWhenEnabledButNotConnected() {
        val perms = PathLockPermissionStatus(
            accessibilityEnabled = true,
            serviceConnected = false,
        )
        assertFalse(PathLockStateController.canActivate(perms))
        val attempt = PathLockStateController.attemptActivation(perms)
        assertFalse(attempt.allowed)
        assertEquals(LockSessionStatus.PERMISSION_REQUIRED, attempt.newStatus)
        assertEquals(PathLockHealth.SERVICE_DISCONNECTED, PathLockStateController.evaluateHealth(LockSessionStatus.READY, perms))
    }

    @Test
    fun activation_succeedsWhenAccessibilityEnabledAndConnected() {
        val perms = PathLockPermissionStatus(
            accessibilityEnabled = true,
            serviceConnected = true,
        )
        assertTrue(PathLockStateController.canActivate(perms))
        val attempt = PathLockStateController.attemptActivation(perms)
        assertTrue(attempt.allowed)
        assertEquals(LockSessionStatus.ACTIVE, attempt.newStatus)
        assertEquals(PathLockHealth.ACTIVE, PathLockStateController.evaluateHealth(attempt.newStatus, perms))
    }

    @Test
    fun serviceLifecycle_reflectsConnectedAndDisconnectedTruthfully() {
        val connecting = PathLockPermissionStatus(accessibilityEnabled = true, serviceConnected = false)
        assertEquals(PathLockHealth.SERVICE_DISCONNECTED, PathLockStateController.evaluateHealth(LockSessionStatus.ACTIVE, connecting))

        val connected = PathLockPermissionStatus(accessibilityEnabled = true, serviceConnected = true)
        assertEquals(PathLockHealth.ACTIVE, PathLockStateController.evaluateHealth(LockSessionStatus.ACTIVE, connected))

        val disabled = PathLockPermissionStatus(accessibilityEnabled = false, serviceConnected = false)
        assertEquals(PathLockHealth.PERMISSION_REVOKED, PathLockStateController.evaluateHealth(LockSessionStatus.ACTIVE, disabled))
    }

    @Test
    fun permissionRevocation_downgradesActiveLockAndNeverShowsFalseActive() {
        val revoked = PathLockPermissionStatus(accessibilityEnabled = false, serviceConnected = false)
        val update = PathLockStateController.checkPermissionRevocation(LockSessionStatus.ACTIVE, revoked)
        assertNotNull(update)
        assertEquals(LockSessionStatus.PERMISSION_REQUIRED, update!!.first)
        assertTrue(update.second.contains("revoked", ignoreCase = true) || update.second.contains("turned off", ignoreCase = true))

        val healthy = PathLockPermissionStatus(accessibilityEnabled = true, serviceConnected = true)
        assertNull(PathLockStateController.checkPermissionRevocation(LockSessionStatus.ACTIVE, healthy))
        assertNull(PathLockStateController.checkPermissionRevocation(LockSessionStatus.READY, revoked))
    }

    // -------------------------------------------------------------------------
    // 2. Deactivation paragraph validation & 10-second countdown state machine
    // -------------------------------------------------------------------------

    @Test
    fun paragraphValidation_handlesSmartPunctuationWhitespaceNewlinesAndDiacritics() {
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_EN, AppLanguage.EN))
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_AR, AppLanguage.AR))
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_FR, AppLanguage.FR))

        // Smart/curly apostrophe + NBSP + zero-width space + line breaks in French
        val frMobileTyped = PathConstants.DEACTIVATION_PARAGRAPH_FR
            .replace("'", "\u2019")
            .replace(" ", "\u00A0")
            .replace(". ", ".\n") + "\u200B  "
        assertTrue(PathScoringEngine.validateDeactivationParagraph(frMobileTyped, AppLanguage.FR))

        // Optional Arabic tatweel + trailing whitespace
        val arMobileTyped = "  " + PathConstants.DEACTIVATION_PARAGRAPH_AR.replace("أ", "أ\u0640") + "\n"
        assertTrue(PathScoringEngine.validateDeactivationParagraph(arMobileTyped, AppLanguage.AR))

        // Trailing newline and repeated spaces in English
        val enMessy = "\n" + PathConstants.DEACTIVATION_PARAGRAPH_EN.replace(" ", "   ") + "\u00A0\n"
        assertTrue(PathScoringEngine.validateDeactivationParagraph(enMessy, AppLanguage.EN))

        // Partial / wrong / typo inputs must STILL be rejected
        assertFalse(PathScoringEngine.validateDeactivationParagraph("I understand that I am deactivating PATH LOCK.", AppLanguage.EN))
        assertFalse(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_EN.replace("pause", "stop"), AppLanguage.EN))
        assertFalse(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_EN, AppLanguage.FR))
    }

    @Test
    fun deactivationChallenge_enablesButtonOnValidInputAndCompletesOnlyAfter10sCountdown() {
        var state = DeactivationChallengeState(language = AppLanguage.EN)
        assertFalse(state.canStartCountdown)
        assertFalse(state.countdownActive)
        assertFalse(state.completed)

        // Invalid input cannot start countdown
        state = state.onTypedChanged("I understand")
        assertFalse(state.canStartCountdown)
        assertNotNull(state.feedback.firstMismatchWordIndex)
        state = state.startCountdown()
        assertFalse(state.countdownActive)

        // Valid input enables button IMMEDIATELY before countdown starts
        state = state.onTypedChanged(PathConstants.DEACTIVATION_PARAGRAPH_EN)
        assertTrue(state.paragraphValid)
        assertTrue(state.canStartCountdown)
        assertFalse(state.countdownActive)
        assertFalse(state.completed)

        // Submitting valid text starts 10s countdown; NOT completed during seconds 10..1
        state = state.startCountdown()
        assertTrue(state.countdownActive)
        assertFalse(state.canStartCountdown)
        assertEquals(10, state.countdownRemainingSeconds)

        repeat(9) { idx ->
            state = state.tickSecond()
            assertTrue("Should remain active during countdown tick ${idx + 1}", state.countdownActive)
            assertFalse("Must NOT deactivate before reaching 0", state.completed)
            assertEquals(9 - idx, state.countdownRemainingSeconds)
        }

        // Editing text mid-countdown cannot tamper with or skip countdown
        val attemptedEdit = state.onTypedChanged("bypass")
        assertEquals(state.typed, attemptedEdit.typed)
        assertEquals(1, attemptedEdit.countdownRemainingSeconds)

        // Final tick reaches 0 and marks completed
        state = state.tickSecond()
        assertFalse(state.countdownActive)
        assertEquals(0, state.countdownRemainingSeconds)
        assertTrue(state.completed)
    }

    @Test
    fun deactivationChallenge_cancelPreventsAccidentalDeactivation() {
        var state = DeactivationChallengeState(language = AppLanguage.EN)
            .onTypedChanged(PathConstants.DEACTIVATION_PARAGRAPH_EN)
            .startCountdown()
            .tickSecond()
            .tickSecond()
        assertEquals(8, state.countdownRemainingSeconds)

        state = state.cancelCountdown()
        assertFalse(state.countdownActive)
        assertFalse(state.completed)
        assertEquals(PathConstants.DEACTIVATION_COUNTDOWN_SECONDS, state.countdownRemainingSeconds)
        assertTrue(state.canStartCountdown)
    }

    // -------------------------------------------------------------------------
    // 3. State restoration across repository restart
    // -------------------------------------------------------------------------

    @Test
    fun stateRestoration_persistsActiveRevokedAndReadyStatesAcrossRestart() = runBlocking {
        val dir = tempFolder.newFolder("pathlock_restore")
        val repo1 = newRepo(dir)
        repo1.hydrate()
        repo1.setPathLockStatus(LockSessionStatus.ACTIVE, PathLockStateController.ACTIVE_CONNECTED_MESSAGE)

        val repo2 = newRepo(dir)
        repo2.hydrate()
        assertEquals(LockSessionStatus.ACTIVE, repo2.snapshot.value.pathLock.status)
        assertNotNull(repo2.snapshot.value.pathLock.lastActivationAt)

        // Simulate revocation persisted across restart
        repo2.setPathLockStatus(LockSessionStatus.PERMISSION_REQUIRED, PathLockStateController.REVOKED_MESSAGE)
        val repo3 = newRepo(dir)
        repo3.hydrate()
        assertEquals(LockSessionStatus.PERMISSION_REQUIRED, repo3.snapshot.value.pathLock.status)
        assertEquals(PathLockStateController.REVOKED_MESSAGE, repo3.snapshot.value.pathLock.lastActivationMessage)

        // Simulate deactivation persisted across restart
        repo3.setPathLockStatus(LockSessionStatus.READY, "Deactivated.")
        val repo4 = newRepo(dir)
        repo4.hydrate()
        assertEquals(LockSessionStatus.READY, repo4.snapshot.value.pathLock.status)
        assertNotNull(repo4.snapshot.value.pathLock.lastDeactivationAt)
    }

    // -------------------------------------------------------------------------
    // 4. Supported-platform content classification (blocks + DM/upload bypass)
    // -------------------------------------------------------------------------

    @Test
    fun classifier_blocksOnlyShortFormVideoFeedsAcrossAllFivePlatforms() {
        val cases = listOf(
            // Instagram: Reels ONLY (EN, AR, FR, view ID, fresh class)
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Reels"),
            ) to ("instagram" to "reels"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                selectedLabels = setOf("الريلز"),
            ) to ("instagram" to "reels"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                selectedLabels = setOf("Réels"),
            ) to ("instagram" to "reels"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.clips.intf.ClipsViewerFragment",
                isClassFromCurrentEvent = true,
            ) to ("instagram" to "reels"),
            // TikTok Global & Trill: For You and Following short-video feeds
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.main.MainActivity",
                selectedLabels = setOf("For You"),
            ) to ("tiktok" to "for_you_feed"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                selectedLabels = setOf("Following"),
            ) to ("tiktok" to "following_feed"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_TRILL,
                viewIds = setOf("recommend_feed"),
            ) to ("tiktok" to "for_you_feed"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_TRILL,
                viewIds = setOf("following_feed"),
            ) to ("tiktok" to "following_feed"),
            // YouTube: Shorts ONLY
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("reel_player_page_container"),
                selectedLabels = setOf("Shorts"),
            ) to ("youtube" to "shorts"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("shorts_player"),
            ) to ("youtube" to "shorts"),
            // Facebook & Facebook Lite: Reels ONLY
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                selectedLabels = setOf("Reels"),
            ) to ("facebook" to "reels"),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK_LITE,
                viewIds = setOf("reels_viewer"),
            ) to ("facebook" to "reels"),
            // Snapchat: Spotlight ONLY
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("spotlight_feed"),
                selectedLabels = setOf("Spotlight"),
            ) to ("snapchat" to "spotlight"),
        )

        cases.forEach { (ctx, expected) ->
            val (expectedPlatform, expectedCategory) = expected
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected BLOCK for $ctx, got $res", LockDecision.BLOCK_DISTRACTION, res.decision)
            assertEquals(expectedPlatform, res.platformId)
            assertEquals(expectedCategory, res.category)
        }
    }

    @Test
    fun classifier_allowsPublicFeedsBrowsingAndOrdinaryVideos() {
        val allowedCases = listOf(
            // Instagram: Home, Explore, public posts, video post in feed, profiles
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("feed_timeline"),
                selectedLabels = setOf("Home"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("explore_grid"),
                selectedLabels = setOf("Explore"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("feed_timeline", "video_container"),
                structuralLabels = setOf("Like", "Comment", "Share"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.profile.ProfileActivity",
                selectedLabels = setOf("Profile"),
            ),
            // TikTok: Profile, Explore, normal app navigation, bare MainActivity
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.main.MainActivity",
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.main.MainActivity",
                selectedLabels = setOf("Profile"),
                structuralLabels = setOf("Edit profile", "Followers", "For You"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_TRILL,
                selectedLabels = setOf("Explore"),
            ),
            // YouTube: Home, Search, channels, ordinary video watch page
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("home_feed"),
                selectedLabels = setOf("Home"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("search_results"),
                selectedLabels = setOf("Search"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("watch_next_feed", "related_videos"),
                structuralLabels = setOf("Up next", "Subscribe"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                selectedLabels = setOf("Subscriptions"),
                structuralLabels = setOf("Channel"),
            ),
            // Facebook & Lite: News Feed, public posts, profiles, ordinary Watch/videos
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("news_feed"),
                selectedLabels = setOf("Home"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK_LITE,
                viewIds = setOf("news_feed"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("watch_feed", "video_home"),
                selectedLabels = setOf("Video"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                selectedLabels = setOf("Profile"),
            ),
            // Snapchat: Discover, Stories, public browsing, normal navigation
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("discover_feed", "public_stories"),
                selectedLabels = setOf("Stories"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("map_container"),
                selectedLabels = setOf("Map"),
            ),
        )

        allowedCases.forEach { ctx ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected ALLOW_UNKNOWN_SAFE for $ctx, got $res", LockDecision.ALLOW_UNKNOWN_SAFE, res.decision)
        }
    }

    @Test
    fun classifier_alwaysAllowsPrivateMessagesAndSharedVideosInsideDMs() {
        val dmCases = listOf(
            // Instagram DM thread even when viewing shared reel media inside direct thread
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.direct.fragment.DirectThreadFragment",
                viewIds = setOf("row_thread_composer", "clips_viewer_view_pager"),
                structuralLabels = setOf("Direct Messages"),
            ),
            // Instagram inbox from unknown sender (no friend whitelist needed)
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("direct_inbox_list"),
                selectedLabels = setOf("Messages"),
            ),
            // TikTok inbox / DM conversation
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.im.chat.IMChatActivity",
                selectedLabels = setOf("Inbox"),
            ),
            // Snapchat Direct Chat
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("chat_input"),
                selectedLabels = setOf("Chat"),
            ),
            // Typing a reply in any supported platform stays allowed
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                isEditableFocused = true,
            ),
            // Arabic DM tab label
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                selectedLabels = setOf("الرسائل"),
            ),
        )

        dmCases.forEach { ctx ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected ALLOW_COMMUNICATION for $ctx, got $res", LockDecision.ALLOW_COMMUNICATION, res.decision)
        }
    }

    @Test
    fun classifier_alwaysAllowsOwnVideoUploadCameraGalleryAndComposer() {
        val uploadCases = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.creation.activity.MediaCaptureActivity",
                viewIds = setOf("shutter_button"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.creation.gallery.GalleryPickerActivity",
                viewIds = setOf("gallery_picker"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.shortvideo.VideoRecordActivity",
                structuralLabels = setOf("Upload"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("upload_title", "upload_button"),
                structuralLabels = setOf("Upload video"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                selectedLabels = setOf("Create"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("composer_container", "publish_button"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                className = "com.snapchat.android.camera.CameraActivity",
                viewIds = setOf("camera_preview"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                selectedLabels = setOf("Camera"),
            ),
        )

        uploadCases.forEach { ctx ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected ALLOW_UPLOAD for $ctx, got $res", LockDecision.ALLOW_UPLOAD, res.decision)
        }
    }

    @Test
    fun uploadFlow_keepsLockActiveAndMonitoringAndRestoresBlockingAfterReturn() = runBlocking {
        val dir = tempFolder.newFolder("pathlock_upload_flow")
        val repo = newRepo(dir)
        repo.hydrate()
        repo.setPathLockStatus(LockSessionStatus.ACTIVE, PathLockStateController.ACTIVE_CONNECTED_MESSAGE)

        // Helper checks used by PathLockAccessibilityService to clear stale upload class names
        assertTrue(PathLockContentClassifier.isUploadOrPickerClassName("com.instagram.creation.activity.MediaCaptureActivity"))
        assertTrue(PathLockContentClassifier.isUploadOrPickerClassName("com.ss.android.ugc.aweme.shortvideo.VideoRecordActivity"))
        assertFalse(PathLockContentClassifier.isUploadOrPickerClassName("com.instagram.mainactivity.InstagramMainActivity"))
        assertTrue(PathLockContentClassifier.hasStrongUploadViewIds(setOf("shutter_button")))
        assertFalse(PathLockContentClassifier.hasStrongUploadViewIds(setOf("clips_viewer_view_pager")))

        // 1. Enter upload/camera screen -> ALLOW_UPLOAD while lock stays ACTIVE and monitoring continues
        val duringUpload = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.creation.activity.MediaCaptureActivity",
                viewIds = setOf("camera_preview", "shutter_button"),
                isClassFromCurrentEvent = true,
            ),
        )
        assertEquals(LockDecision.ALLOW_UPLOAD, duringUpload.decision)
        assertEquals(LockSessionStatus.ACTIVE, repo.snapshot.value.pathLock.status)

        // 2. Return to normal Home/Explore with stale cached upload class -> ALLOW_UNKNOWN_SAFE (not stuck in ALLOW_UPLOAD)
        val returnedToExplore = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.creation.activity.MediaCaptureActivity",
                viewIds = setOf("explore_grid"),
                selectedLabels = setOf("Explore"),
                isClassFromCurrentEvent = false,
            ),
        )
        assertEquals(LockDecision.ALLOW_UNKNOWN_SAFE, returnedToExplore.decision)

        // 3. Navigate from upload back to restricted short-video feeds with stale cached upload class -> STILL BLOCKED
        val postUploadBlocks = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.creation.activity.MediaCaptureActivity",
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Reels"),
                isClassFromCurrentEvent = false,
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.shortvideo.VideoRecordActivity",
                selectedLabels = setOf("For You"),
                isClassFromCurrentEvent = false,
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                className = "com.google.android.youtube.upload.UploadActivity",
                viewIds = setOf("reel_player_page_container"),
                selectedLabels = setOf("Shorts"),
                isClassFromCurrentEvent = false,
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                className = "com.facebook.composer.ComposerActivity",
                selectedLabels = setOf("Reels"),
                isClassFromCurrentEvent = false,
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                className = "com.snapchat.android.camera.CameraActivity",
                viewIds = setOf("spotlight_feed"),
                selectedLabels = setOf("Spotlight"),
                isClassFromCurrentEvent = false,
            ),
        )
        postUploadBlocks.forEach { ctx ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected BLOCK_DISTRACTION after returning from upload for $ctx, got $res", LockDecision.BLOCK_DISTRACTION, res.decision)
        }

        // 4. Unselected toolbar buttons ("Camera", "Post", "Upload", "Add sound", "Record", "Trim") inside short-video feeds do NOT disable blocking
        val toolbarNoiseFeed = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Reels"),
                structuralLabels = setOf("Camera", "Post", "Upload", "Add sound", "Record", "Trim", "Gallery"),
            ),
        )
        assertEquals(LockDecision.BLOCK_DISTRACTION, toolbarNoiseFeed.decision)

        // Lock remains ACTIVE throughout the entire upload & return flow
        assertEquals(LockSessionStatus.ACTIVE, repo.snapshot.value.pathLock.status)
    }

    @Test
    fun classifier_whitelistsEssentialAppsAndFailsOpenForUnknownScreens() {
        // Emergency, Settings, PATH, system messaging
        assertEquals(LockDecision.ALLOW_WHITELISTED, PathLockContentClassifier.classify(ScreenClassificationContext("com.android.dialer")).decision)
        assertEquals(LockDecision.ALLOW_WHITELISTED, PathLockContentClassifier.classify(ScreenClassificationContext("com.android.settings")).decision)
        assertEquals(LockDecision.ALLOW_WHITELISTED, PathLockContentClassifier.classify(ScreenClassificationContext("com.aistudio.pathstudy.qvkzmr")).decision)
        assertEquals(LockDecision.ALLOW_WHITELISTED, PathLockContentClassifier.classify(ScreenClassificationContext("com.google.android.apps.messaging")).decision)

        // Unmanaged app (e.g. calculator / banking / messenger standalone)
        assertEquals(LockDecision.ALLOW_UNMANAGED, PathLockContentClassifier.classify(ScreenClassificationContext("com.facebook.orca")).decision)
        assertEquals(LockDecision.ALLOW_UNMANAGED, PathLockContentClassifier.classify(ScreenClassificationContext("com.android.calculator2")).decision)

        // Ambiguous screen inside Instagram (fail-open, never full-app block)
        assertEquals(
            LockDecision.ALLOW_UNKNOWN_SAFE,
            PathLockContentClassifier.classify(
                ScreenClassificationContext(
                    packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                    className = "com.instagram.profile.ProfileActivity",
                    selectedLabels = setOf("Profile"),
                ),
            ).decision,
        )
    }

    // -------------------------------------------------------------------------
    // 5. Go Back same-app messaging navigation
    // -------------------------------------------------------------------------

    @Test
    fun goBackNavigator_prefersInAppMessagingAndNeverOpensPathOrLeavesApp() {
        val platforms = listOf(
            PathLockContentClassifier.PKG_INSTAGRAM,
            PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            PathLockContentClassifier.PKG_FACEBOOK,
            PathLockContentClassifier.PKG_SNAPCHAT,
        )
        platforms.forEach { pkg ->
            val plan = PathLockMessagingNavigator.planNavigation(
                blockedPackage = pkg,
                hasVisibleInAppMessagingControl = true,
                canResolveVerifiedDeepLink = true,
                recentlyInSameAppMessaging = true,
            )
            assertEquals(MessagingNavigationStrategy.CLICK_IN_APP_MESSAGES_CONTROL, plan.strategy)
            assertEquals(pkg, plan.targetPackage)
            assertFalse("Go Back must NOT open PATH", plan.opensPathApp)
            assertFalse("Go Back must NOT leave the social app", plan.leavesSocialApp)
            assertTrue("Overlay must remain until messaging screen is verified", plan.keepsOverlayUntilVerified)
        }
    }

    @Test
    fun goBackNavigator_usesVerifiedDeepLinkPreviousScreenOrHonestFallback() {
        // Instagram verified same-app deep link when no button is visible
        val igDeepLink = PathLockMessagingNavigator.planNavigation(
            blockedPackage = PathLockContentClassifier.PKG_INSTAGRAM,
            hasVisibleInAppMessagingControl = false,
            canResolveVerifiedDeepLink = true,
            recentlyInSameAppMessaging = false,
        )
        assertEquals(MessagingNavigationStrategy.OPEN_VERIFIED_MESSAGING_INTENT, igDeepLink.strategy)
        assertEquals(PathLockContentClassifier.PKG_INSTAGRAM, igDeepLink.targetPackage)
        assertEquals(PathLockMessagingNavigator.INSTAGRAM_DIRECT_INBOX_URI, igDeepLink.deepLinkUri)
        assertFalse(igDeepLink.opensPathApp)
        assertFalse(igDeepLink.leavesSocialApp)

        // TikTok with recent DM context pops safely instead of leaving app
        val ttPop = PathLockMessagingNavigator.planNavigation(
            blockedPackage = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            hasVisibleInAppMessagingControl = false,
            canResolveVerifiedDeepLink = false,
            recentlyInSameAppMessaging = true,
        )
        assertEquals(MessagingNavigationStrategy.POP_TO_PREVIOUS_MESSAGING_SCREEN, ttPop.strategy)
        assertTrue(ttPop.keepsOverlayUntilVerified)
        assertFalse(ttPop.opensPathApp)
        assertFalse(ttPop.leavesSocialApp)

        // TikTok with no button, no public DM link, and no recent DM context keeps overlay up honestly
        val ttFallback = PathLockMessagingNavigator.planNavigation(
            blockedPackage = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            hasVisibleInAppMessagingControl = false,
            canResolveVerifiedDeepLink = false,
            recentlyInSameAppMessaging = false,
        )
        assertEquals(MessagingNavigationStrategy.NO_SAFE_IN_APP_DESTINATION, ttFallback.strategy)
        assertTrue(ttFallback.keepsOverlayUntilVerified)
        assertFalse(ttFallback.opensPathApp)
        assertFalse(ttFallback.leavesSocialApp)

        // YouTube has no private messaging inbox — must NOT invent a fake destination
        val yt = PathLockMessagingNavigator.planNavigation(
            blockedPackage = PathLockContentClassifier.PKG_YOUTUBE,
            hasVisibleInAppMessagingControl = true,
            canResolveVerifiedDeepLink = true,
            recentlyInSameAppMessaging = true,
        )
        assertEquals(MessagingNavigationStrategy.NO_SAFE_IN_APP_DESTINATION, yt.strategy)
        assertTrue(yt.message.contains("YouTube", ignoreCase = true))
        assertTrue(yt.keepsOverlayUntilVerified)
        assertFalse(yt.opensPathApp)
        assertFalse(yt.leavesSocialApp)
    }

    @Test
    fun goBackNavigator_identifiesMessagingControlsAndRejectsNonMessagingOrYouTube() {
        assertTrue(PathLockMessagingNavigator.isMessagingControlNode(PathLockContentClassifier.PKG_INSTAGRAM, "action_bar_inbox_button", null, null))
        assertTrue(PathLockMessagingNavigator.isMessagingControlNode(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, null, "Inbox", "Inbox"))
        assertTrue(PathLockMessagingNavigator.isMessagingControlNode(PathLockContentClassifier.PKG_SNAPCHAT, null, "دردشة", null))
        assertTrue(PathLockMessagingNavigator.isMessagingControlNode(PathLockContentClassifier.PKG_FACEBOOK, null, "Messages directs", null))
        assertFalse(PathLockMessagingNavigator.isMessagingControlNode(PathLockContentClassifier.PKG_INSTAGRAM, "reels_tab", "Reels", "Reels"))
        assertFalse(PathLockMessagingNavigator.isMessagingControlNode(PathLockContentClassifier.PKG_YOUTUBE, "inbox_button", "Messages", "Inbox"))
        assertNull(PathLockMessagingNavigator.verifiedDeepLinkFor(PathLockContentClassifier.PKG_TIKTOK_GLOBAL))
        assertNull(PathLockMessagingNavigator.verifiedDeepLinkFor(PathLockContentClassifier.PKG_YOUTUBE))
    }

    // -------------------------------------------------------------------------
    // 6. Accessibility setup tutorial (3-state statuses & EN / AR / FR content)
    // -------------------------------------------------------------------------

    @Test
    fun tutorial_resolvesExactThreeStateStatusesAndLocalizesEnArFr() {
        val notEnabled = PathLockPermissionStatus(accessibilityEnabled = false, serviceConnected = false)
        val enabledNotConnected = PathLockPermissionStatus(accessibilityEnabled = true, serviceConnected = false)
        val connectedAndReady = PathLockPermissionStatus(accessibilityEnabled = true, serviceConnected = true)

        assertEquals(AccessibilitySetupStatus.NOT_ENABLED, PathLockTutorial.resolveStatus(notEnabled))
        assertEquals(AccessibilitySetupStatus.ENABLED_NOT_CONNECTED, PathLockTutorial.resolveStatus(enabledNotConnected))
        assertEquals(AccessibilitySetupStatus.CONNECTED_AND_READY, PathLockTutorial.resolveStatus(connectedAndReady))

        assertEquals("Not enabled", PathLockTutorial.statusLabel(AccessibilitySetupStatus.NOT_ENABLED, AppLanguage.EN))
        assertEquals("Enabled but not connected", PathLockTutorial.statusLabel(AccessibilitySetupStatus.ENABLED_NOT_CONNECTED, AppLanguage.EN))
        assertEquals("Connected and ready", PathLockTutorial.statusLabel(AccessibilitySetupStatus.CONNECTED_AND_READY, AppLanguage.EN))

        AppLanguage.entries.forEach { lang ->
            val c = PathLockTutorial.content(lang)
            assertTrue("Expected non-empty title for $lang", c.screenTitle.isNotBlank())
            assertTrue("Expected non-empty intro for $lang", c.introBody.isNotBlank())
            assertTrue("Expected non-empty manual note for $lang", c.manualNote.isNotBlank())
            assertTrue("Expected non-empty privacy note for $lang", c.privacyNote.isNotBlank())
            assertTrue("Expected non-empty confirmation note for $lang", c.confirmationBody.isNotBlank())
            assertTrue("Expected non-empty overlay note for $lang", c.overlayPermissionNote.isNotBlank())
            assertTrue("Expected non-empty returned warning for $lang", c.returnedWithoutEnablingNote.isNotBlank())
            assertTrue("Expected non-empty settings button for $lang", c.openSettingsButton.isNotBlank())
            assertTrue("Expected non-empty reopen button for $lang", c.reopenTutorialButton.isNotBlank())
            assertEquals("Expected 5 numbered steps for $lang", listOf(1, 2, 3, 4, 5), c.steps.map { it.number })
            assertTrue("All step titles & bodies must be non-empty for $lang", c.steps.all { it.title.isNotBlank() && it.description.isNotBlank() })
        }
    }

    // -------------------------------------------------------------------------
    // 7. Direct Android HOME enforcement across all five supported social apps
    // -------------------------------------------------------------------------

    @Test
    fun homeEnforcement_allFiveRestrictedFeedsTriggerHomeWithNoOverlayOrRedirect() = runBlocking {
        val dir = tempFolder.newFolder("pathlock_home_enforce")
        val repo = newRepo(dir)
        repo.hydrate()
        repo.setPathLockStatus(LockSessionStatus.ACTIVE, PathLockStateController.ACTIVE_CONNECTED_MESSAGE)

        val restrictedCases = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Reels"),
            ) to "instagram:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                selectedLabels = setOf("For You"),
            ) to "tiktok:for_you_feed",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_TRILL,
                viewIds = setOf("following_feed"),
                selectedLabels = setOf("Following"),
            ) to "tiktok:following_feed",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("reel_player_page_container"),
                selectedLabels = setOf("Shorts"),
            ) to "youtube:shorts",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("reels_viewer"),
                selectedLabels = setOf("Reels"),
            ) to "facebook:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK_LITE,
                viewIds = setOf("fb_shorts"),
            ) to "facebook:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("spotlight_feed"),
                selectedLabels = setOf("Spotlight"),
            ) to "snapchat:spotlight",
        )

        restrictedCases.forEachIndexed { idx, (ctx, expectedKey) ->
            val controller = PathLockEnforcementController(cooldownMs = 1_500L)
            val classification = PathLockContentClassifier.classify(ctx)
            val decision = controller.evaluate(
                lockActive = repo.snapshot.value.pathLock.status == LockSessionStatus.ACTIVE,
                packageName = ctx.packageName,
                classification = classification,
                nowMs = (idx + 1) * 10_000L,
            )

            assertEquals("Expected RETURN_TO_APP_HOME for $ctx", EnforcementAction.RETURN_TO_APP_HOME, decision.action)
            assertEquals(expectedKey, decision.guardKey)
            assertFalse("Must never call GLOBAL_ACTION_HOME", decision.usesAndroidHomeAction)
            assertFalse("Must never exit the social app", decision.exitsSocialApp)
            assertFalse("Must never show blocking overlay", decision.showOverlay)
            assertFalse("Must never navigate to PATH", decision.navigateToPath)
            assertFalse("Must never redirect to messages", decision.redirectToMessages)
            assertTrue("Must keep PATH LOCK active", decision.keepLockActive)
            assertTrue("Must keep Accessibility monitoring active", decision.keepMonitoring)
            assertEquals(LockSessionStatus.ACTIVE, repo.snapshot.value.pathLock.status)
        }
    }

    @Test
    fun homeEnforcement_repeatedEventsDoNotLoopAndResetOnAllowedOrCooldown() {
        val controller = PathLockEnforcementController(cooldownMs = 1_500L)
        val igReels = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Reels"),
            ),
        )
        val igHome = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("feed_timeline"),
                selectedLabels = setOf("Home"),
            ),
        )

        // First detection at t=0 triggers GO_HOME (also validates monotonic clock starting at 0).
        val first = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igReels, nowMs = 0L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, first.action)
        assertTrue(controller.isGuardActive())

        // Rapid trailing events during HOME animation are suppressed to prevent loops.
        listOf(120L, 350L, 700L, 1_499L).forEach { ts ->
            val dup = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igReels, nowMs = ts)
            assertEquals("Expected suppression at t=$ts", EnforcementAction.SUPPRESSED_DUPLICATE, dup.action)
            assertFalse(dup.showOverlay)
            assertTrue(dup.keepLockActive)
            assertTrue(dup.keepMonitoring)
        }

        // Reopening directly onto Reels after cooldown triggers GO_HOME again.
        val reopenedAfterCooldown = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igReels, nowMs = 1_500L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, reopenedAfterCooldown.action)

        // Visiting an allowed screen resets the guard immediately even before cooldown expires.
        val allowed = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igHome, nowMs = 1_650L)
        assertEquals(EnforcementAction.NONE, allowed.action)
        assertFalse(controller.isGuardActive())
        assertTrue(allowed.keepLockActive)
        assertTrue(allowed.keepMonitoring)

        // Immediately tapping Reels after allowed screen fires GO_HOME with zero delay.
        val immediateReentry = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igReels, nowMs = 1_750L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, immediateReentry.action)

        // Different restricted feed (YouTube Shorts) enforces immediately without waiting on IG cooldown.
        val ytShorts = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("reel_player_page_container"),
                selectedLabels = setOf("Shorts"),
            ),
        )
        val crossApp = controller.evaluate(true, PathLockContentClassifier.PKG_YOUTUBE, ytShorts, nowMs = 1_800L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, crossApp.action)
        assertEquals("youtube:shorts", crossApp.guardKey)

        // Inactive lock resets guard and takes no action.
        val inactive = controller.evaluate(false, PathLockContentClassifier.PKG_YOUTUBE, ytShorts, nowMs = 1_900L)
        assertEquals(EnforcementAction.NONE, inactive.action)
        assertFalse(controller.isGuardActive())
    }

    @Test
    fun homeEnforcement_messagesUploadsOrdinaryContentAndAmbiguousScreensStayAccessible() {
        val controller = PathLockEnforcementController(cooldownMs = 1_500L)

        // Trigger initial block to confirm allowed/ambiguous screens also reset the guard.
        val initialBlock = controller.evaluate(
            lockActive = true,
            packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            classification = PathLockContentClassifier.classify(
                ScreenClassificationContext(
                    packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                    selectedLabels = setOf("For You"),
                ),
            ),
            nowMs = 1_000L,
        )
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, initialBlock.action)

        val safeContexts = listOf(
            // Private messages & shared video inside DM thread
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.direct.fragment.DirectThreadFragment",
                viewIds = setOf("row_thread_composer", "clips_viewer_view_pager"),
                structuralLabels = setOf("Direct Messages"),
            ),
            // Upload / camera / recording / publishing flow
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.creation.activity.MediaCaptureActivity",
                viewIds = setOf("camera_preview", "shutter_button"),
            ),
            // Ordinary Instagram Home with unselected Reels tab in bottom bar
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("feed_timeline", "clips_tab", "reels_tab"),
                selectedLabels = setOf("Home"),
                structuralLabels = setOf("Home", "Explore", "Reels", "Profile"),
            ),
            // Ordinary YouTube Home with Shorts shelf & unselected Shorts pivot tab
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("home_feed", "shorts_shelf", "pivot_shorts"),
                selectedLabels = setOf("Home"),
                structuralLabels = setOf("Home", "Shorts", "Subscriptions"),
            ),
            // Ordinary Facebook News Feed with unselected Reels tab
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("news_feed", "reels_tab"),
                selectedLabels = setOf("Home"),
                structuralLabels = setOf("Home", "Video", "Reels"),
            ),
            // Ordinary Snapchat Stories with unselected Spotlight tab
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("public_stories", "spotlight_tab"),
                selectedLabels = setOf("Stories"),
                structuralLabels = setOf("Chat", "Stories", "Spotlight"),
            ),
            // Ambiguous screen inside TikTok (fail open)
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.main.MainActivity",
            ),
        )

        safeContexts.forEachIndexed { idx, ctx ->
            val classification = PathLockContentClassifier.classify(ctx)
            assertNotEquals("Must not block safe/ambiguous screen $ctx", LockDecision.BLOCK_DISTRACTION, classification.decision)
            val enforcement = controller.evaluate(true, ctx.packageName, classification, nowMs = 1_100L + idx * 50L)
            assertEquals("Expected NONE for $ctx", EnforcementAction.NONE, enforcement.action)
            assertFalse("Guard must reset on safe/ambiguous screen $ctx", controller.isGuardActive())
            assertTrue(enforcement.keepLockActive)
            assertTrue(enforcement.keepMonitoring)
        }
    }

    // -------------------------------------------------------------------------
    // 8. Root-cause regressions: false DM bypasses, stale DM class, tab labels,
    //    stateDescription, structural nav-bar false positives & HOME rollback
    // -------------------------------------------------------------------------

    @Test
    fun regression_unselectedInboxChatAndShareButtonsDoNotBypassShortVideoBlocking() {
        val blockedWithChromeNoise = listOf(
            // TikTok For You with always-visible unselected "Inbox" tab & share button ID
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.main.MainActivity",
                selectedLabels = setOf("For You"),
                structuralLabels = setOf("Home", "Friends", "Inbox", "Profile", "Following", "For You"),
                viewIds = setOf("send_button", "btn_send"),
            ) to ("tiktok" to "for_you_feed"),
            // TikTok Following with unselected "Inbox" tab
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_TRILL,
                selectedLabels = setOf("Following"),
                structuralLabels = setOf("Home", "Inbox", "Profile", "For You", "Following"),
            ) to ("tiktok" to "following_feed"),
            // Instagram Reels with paper-airplane direct_share button & "Messages" label
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_media_info", "direct_share_button"),
                selectedLabels = setOf("Reels"),
                structuralLabels = setOf("Home", "Search", "Reels", "Profile", "Messages"),
            ) to ("instagram" to "reels"),
            // Snapchat Spotlight with always-visible unselected "Chat" / Arabic "دردشة" tab
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("spotlight_opera"),
                selectedLabels = setOf("Spotlight"),
                structuralLabels = setOf("Map", "Chat", "دردشة", "Stories", "Spotlight"),
            ) to ("snapchat" to "spotlight"),
            // Facebook Reels with visible "Messages" / "Chats" toolbar buttons
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("fb_shorts_viewer"),
                selectedLabels = setOf("Reels"),
                structuralLabels = setOf("Home", "Reels", "Video", "Messages", "Chats"),
            ) to ("facebook" to "reels"),
            // YouTube Shorts with share button & modern reel_watch_player ID
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("reel_watch_player", "btn_send"),
                selectedLabels = setOf("Shorts"),
                structuralLabels = setOf("Home", "Shorts", "Subscriptions", "You"),
            ) to ("youtube" to "shorts"),
        )

        blockedWithChromeNoise.forEach { (ctx, expected) ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected BLOCK_DISTRACTION for $ctx, got $res", LockDecision.BLOCK_DISTRACTION, res.decision)
            assertEquals(expected.first, res.platformId)
            assertEquals(expected.second, res.category)
        }
    }

    @Test
    fun regression_staleCachedDmClassDoesNotBypassBlockingAfterReturningToShortVideoFeed() {
        assertTrue(PathLockContentClassifier.isCommunicationClassName("com.instagram.direct.fragment.DirectThreadFragment"))
        assertTrue(PathLockContentClassifier.isCommunicationClassName("com.ss.android.ugc.aweme.im.chat.IMChatActivity"))
        assertFalse(PathLockContentClassifier.isCommunicationClassName("com.instagram.mainactivity.InstagramMainActivity"))
        assertTrue(PathLockContentClassifier.hasStrongCommunicationViewIds(setOf("direct_thread_container")))
        assertFalse(PathLockContentClassifier.hasStrongCommunicationViewIds(setOf("direct_share_button", "send_button")))

        // Returning from DM to Reels/Shorts/For You/Following/Spotlight with stale cached DM class must BLOCK.
        val postDmBlocks = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.direct.fragment.DirectThreadFragment",
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Reels"),
                isClassFromCurrentEvent = false,
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.im.chat.IMChatActivity",
                selectedLabels = setOf("For You"),
                isClassFromCurrentEvent = false,
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                className = "com.facebook.messaging.thread.ThreadActivity",
                selectedLabels = setOf("Reels"),
                isClassFromCurrentEvent = false,
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                className = "com.snapchat.android.chat.ChatActivity",
                selectedLabels = setOf("Spotlight"),
                isClassFromCurrentEvent = false,
            ),
        )
        postDmBlocks.forEach { ctx ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Stale DM class must not bypass blocking for $ctx, got $res", LockDecision.BLOCK_DISTRACTION, res.decision)
        }

        // Actual active DM thread (fresh class or real DM view IDs) MUST still stay allowed!
        val activeDm = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.direct.fragment.DirectThreadFragment",
                viewIds = setOf("clips_viewer_view_pager"),
                isClassFromCurrentEvent = true,
            ),
        )
        assertEquals(LockDecision.ALLOW_COMMUNICATION, activeDm.decision)
    }

    @Test
    fun regression_tabAccessibilityLabelNormalizationAndStateDescription() {
        assertEquals("reels", PathLockContentClassifier.normalizeTabLabel("Reels, tab 4 of 5"))
        assertEquals("shorts", PathLockContentClassifier.normalizeTabLabel("Shorts, selected"))
        assertEquals("for you", PathLockContentClassifier.normalizeTabLabel("For You, tab"))
        assertEquals("following", PathLockContentClassifier.normalizeTabLabel("Following tab 1 of 2"))
        assertEquals("spotlight", PathLockContentClassifier.normalizeTabLabel("Spotlight, 5 of 5"))
        assertEquals("inbox", PathLockContentClassifier.normalizeTabLabel("Inbox, 3 new notifications"))
        assertEquals("reels and stories", PathLockContentClassifier.normalizeTabLabel("Reels and stories"))

        assertTrue(PathLockContentClassifier.isSelectedStateDescription("Selected"))
        assertTrue(PathLockContentClassifier.isSelectedStateDescription("Tab 4 of 5, selected"))
        assertTrue(PathLockContentClassifier.isSelectedStateDescription("محدد"))
        assertFalse(PathLockContentClassifier.isSelectedStateDescription("Not selected"))
        assertFalse(PathLockContentClassifier.isSelectedStateDescription("Unselected"))
        assertFalse(PathLockContentClassifier.isSelectedStateDescription("غير محدد"))
        assertFalse(PathLockContentClassifier.isSelectedStateDescription(null))

        // Tab-suffixed selected labels must trigger BLOCK across all 5 apps.
        val suffixedCases = listOf(
            ScreenClassificationContext(PathLockContentClassifier.PKG_INSTAGRAM, selectedLabels = setOf("Reels, tab 4 of 5")),
            ScreenClassificationContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, selectedLabels = setOf("For You, tab")),
            ScreenClassificationContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, selectedLabels = setOf("Following, selected")),
            ScreenClassificationContext(PathLockContentClassifier.PKG_YOUTUBE, selectedLabels = setOf("Shorts, 2 of 5")),
            ScreenClassificationContext(PathLockContentClassifier.PKG_FACEBOOK, selectedLabels = setOf("Reels, onglet 3 sur 6")),
            ScreenClassificationContext(PathLockContentClassifier.PKG_SNAPCHAT, selectedLabels = setOf("Spotlight, tab 5 of 5")),
        )
        suffixedCases.forEach { ctx ->
            assertEquals("Expected BLOCK for suffixed label $ctx", LockDecision.BLOCK_DISTRACTION, PathLockContentClassifier.classify(ctx).decision)
        }

        // Empty selectedLabels with competing bottom-bar nav labels MUST fail open (protect Home/Explore/Stories).
        val ambiguousNavBar = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_tab"),
                structuralLabels = setOf("Home", "Search", "Reels", "Profile"),
            ),
        )
        assertEquals(LockDecision.ALLOW_UNKNOWN_SAFE, ambiguousNavBar.decision)
    }

    @Test
    fun regression_failedHomeActionRollsBackGuardForImmediateRetry() {
        val controller = PathLockEnforcementController(cooldownMs = 1_500L)
        val igReels = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Reels"),
            ),
        )

        val first = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igReels, nowMs = 1_000L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, first.action)

        // Simulate performGlobalAction(GLOBAL_ACTION_HOME) returning false.
        controller.clearGuardIfMatches(first.guardKey)
        assertFalse(controller.isGuardActive())

        // Next event 100ms later retries immediately instead of stalling 1.5s.
        val retry = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igReels, nowMs = 1_100L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, retry.action)

        // After a successful GO_HOME, duplicates inside cooldown are still suppressed.
        val dup = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, igReels, nowMs = 1_200L)
        assertEquals(EnforcementAction.SUPPRESSED_DUPLICATE, dup.action)

        // Mismatched key does NOT clear the active guard.
        controller.clearGuardIfMatches("youtube:shorts")
        assertTrue(controller.isGuardActive())
    }

    // -------------------------------------------------------------------------
    // 9. Navigation click-intent enforcement (Social Lite-style) across all 5 apps
    // -------------------------------------------------------------------------

    @Test
    fun clickIntent_blocksRestrictedNavigationTapsAcrossAllFiveAppsBeforeFeedLoads() {
        val igHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            viewIds = setOf("feed_timeline"),
            selectedLabels = setOf("Home"),
            structuralLabels = setOf("Home", "Explore", "Reels", "Profile"),
        )
        val ttHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            className = "com.ss.android.ugc.aweme.main.MainActivity",
            selectedLabels = setOf("Home"),
            structuralLabels = setOf("Home", "Friends", "Inbox", "Profile"),
        )
        val ytHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_YOUTUBE,
            viewIds = setOf("home_feed"),
            selectedLabels = setOf("Home"),
            structuralLabels = setOf("Home", "Shorts", "Subscriptions", "You"),
        )
        val fbHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_FACEBOOK,
            viewIds = setOf("news_feed"),
            selectedLabels = setOf("Home"),
            structuralLabels = setOf("Home", "Video", "Reels", "Friends"),
        )
        val snapStories = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_SNAPCHAT,
            viewIds = setOf("public_stories"),
            selectedLabels = setOf("Stories"),
            structuralLabels = setOf("Map", "Chat", "Stories", "Spotlight"),
        )

        val cases = listOf(
            // Instagram Reels tab (by ID, EN label, suffixed TalkBack label, AR, FR)
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("clips_tab")), igHome, "instagram" to "reels"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Reels, tab 4 of 5")), igHome, "instagram" to "reels"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("الريلز")), igHome, "instagram" to "reels"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Réels")), igHome, "instagram" to "reels"),
            // TikTok For You & Following (by ID and EN/AR/FR labels)
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedViewIds = setOf("for_you_tab")), ttHome, "tiktok" to "for_you_feed"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedLabels = setOf("For You, tab")), ttHome, "tiktok" to "for_you_feed"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedLabels = setOf("Following, tab 1 of 2")), ttHome, "tiktok" to "following_feed"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_TRILL, clickedViewIds = setOf("following_tab")), ttHome, "tiktok" to "following_feed"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedLabels = setOf("لك")), ttHome, "tiktok" to "for_you_feed"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedLabels = setOf("Suivis")), ttHome, "tiktok" to "following_feed"),
            // YouTube Shorts (pivot tab ID, label, suffixed label, Shorts card "- play Short")
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedViewIds = setOf("pivot_shorts")), ytHome, "youtube" to "shorts"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("Shorts, button")), ytHome, "youtube" to "shorts"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("شورتس")), ytHome, "youtube" to "shorts"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("Funny cat, 1.2M views - play Short")), ytHome, "youtube" to "shorts"),
            // Facebook Reels (tab ID, label, FB Lite)
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_FACEBOOK, clickedViewIds = setOf("reels_tab")), fbHome, "facebook" to "reels"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_FACEBOOK_LITE, clickedLabels = setOf("Reels, tab 2 of 6")), fbHome, "facebook" to "reels"),
            // Snapchat Spotlight (tab ID, label, AR)
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedViewIds = setOf("ngs_spotlight_icon_container")), snapStories, "snapchat" to "spotlight"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedLabels = setOf("Spotlight, tab 5 of 5")), snapStories, "snapchat" to "spotlight"),
            Triple(NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedLabels = setOf("أضواء")), snapStories, "snapchat" to "spotlight"),
        )

        cases.forEach { (click, screen, expected) ->
            val controller = PathLockEnforcementController(cooldownMs = 1_500L)
            val result = PathLockContentClassifier.classifyNavigationClick(click, screen)
            assertNotNull("Expected click block for $click", result)
            assertEquals(LockDecision.BLOCK_DISTRACTION, result!!.decision)
            assertEquals(expected.first, result.platformId)
            assertEquals(expected.second, result.category)

            val enforcement = controller.evaluate(true, click.packageName, result, nowMs = 5_000L)
            assertEquals(EnforcementAction.RETURN_TO_APP_HOME, enforcement.action)
            assertFalse(enforcement.showOverlay)
            assertFalse(enforcement.navigateToPath)
            assertFalse(enforcement.redirectToMessages)
            assertTrue(enforcement.keepLockActive)
            assertTrue(enforcement.keepMonitoring)
        }

        // Switching from Snapchat Chat/TikTok Inbox tab via the bottom-bar tab button MUST still block.
        val snapChatTab = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_SNAPCHAT,
            selectedLabels = setOf("Chat"),
            structuralLabels = setOf("Map", "Chat", "Stories", "Spotlight"),
        )
        val snapLeaveChat = PathLockContentClassifier.classifyNavigationClick(
            NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedLabels = setOf("Spotlight")),
            snapChatTab,
        )
        assertEquals(LockDecision.BLOCK_DISTRACTION, snapLeaveChat?.decision)
    }

    @Test
    fun clickIntent_preservesAllowedNavigationDmsUploadsCreationAndProfiles() {
        val igHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            viewIds = setOf("feed_timeline"),
            selectedLabels = setOf("Home"),
        )
        val igUpload = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            className = "com.instagram.creation.activity.MediaCaptureActivity",
            viewIds = setOf("camera_preview", "shutter_button"),
            isClassFromCurrentEvent = true,
        )
        val igDmThread = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            className = "com.instagram.direct.fragment.DirectThreadFragment",
            viewIds = setOf("row_thread_composer"),
            isClassFromCurrentEvent = true,
        )
        val ttProfile = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            selectedLabels = setOf("Profile"),
            structuralLabels = setOf("Edit profile", "Followers", "Following", "Likes"),
        )
        val ytHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_YOUTUBE,
            viewIds = setOf("home_feed"),
            selectedLabels = setOf("Home"),
        )

        val allowedClicks = listOf(
            // Normal navigation tabs
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Home")) to igHome,
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Explore")) to igHome,
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Profile")) to igHome,
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Messages")) to igHome,
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Stories")) to igHome,
            // Creation / upload / share / remix actions mentioning Reels/Shorts/Spotlight
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Create reel")) to igHome,
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Share to Reels")) to igHome,
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("Create Short")) to ytHome,
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("Upload Short")) to ytHome,
            NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedLabels = setOf("Add to Spotlight")) to ScreenClassificationContext(PathLockContentClassifier.PKG_SNAPCHAT),
            // Mode switches inside Camera/Upload screen stay allowed
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Reels"), clickedViewIds = setOf("reels_tab")) to igUpload,
            // Inside an active DM thread: tapping a message saying "Reels" or a shared reel player stays allowed
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Reels")) to igDmThread,
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("clips_viewer_view_pager")) to igDmThread,
            // TikTok Profile "Following" counter stays allowed
            NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedLabels = setOf("Following")) to ttProfile,
            NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedLabels = setOf("120 Following")) to ttProfile,
            // Ordinary YouTube video whose title contains "play short film"
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("How to play short film music")) to ytHome,
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("Subscriptions")) to ytHome,
            // Facebook ordinary Video/Watch tab
            NavigationClickContext(PathLockContentClassifier.PKG_FACEBOOK, clickedLabels = setOf("Video")) to ScreenClassificationContext(PathLockContentClassifier.PKG_FACEBOOK),
            // Typing inside an editable field never interrupts
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Reels")) to igHome.copy(isEditableFocused = true),
        )

        allowedClicks.forEach { (click, screen) ->
            val res = PathLockContentClassifier.classifyNavigationClick(click, screen)
            assertNull("Expected click ALLOWED (null) for $click on $screen, got $res", res)
        }

        // Inside an active DM thread, tapping an EXPLICIT bottom-bar nav tab ID still blocks navigation out to Reels.
        val dmTabExit = PathLockContentClassifier.classifyNavigationClick(
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("clips_tab")),
            igDmThread,
        )
        assertEquals(LockDecision.BLOCK_DISTRACTION, dmTabExit?.decision)
    }

    @Test
    fun clickAndTrailingFeedEvents_doNotTriggerDuplicateHomeLoopsAndRetryOnFailure() {
        val controller = PathLockEnforcementController(cooldownMs = 1_500L)
        val ytHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_YOUTUBE,
            viewIds = setOf("home_feed"),
            selectedLabels = setOf("Home"),
        )
        val clickResult = PathLockContentClassifier.classifyNavigationClick(
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedViewIds = setOf("pivot_shorts"), clickedLabels = setOf("Shorts")),
            ytHome,
        )!!
        val feedResult = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("reel_player_page_container"),
                selectedLabels = setOf("Shorts"),
            ),
        )

        // 1. Tap fires GO_HOME immediately at t=1000ms.
        val first = controller.evaluate(true, PathLockContentClassifier.PKG_YOUTUBE, clickResult, nowMs = 1_000L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, first.action)

        // 2. Trailing feed-load event 200ms later shares guardKey "youtube:shorts" -> suppressed (no loop!).
        val trailing = controller.evaluate(true, PathLockContentClassifier.PKG_YOUTUBE, feedResult, nowMs = 1_200L)
        assertEquals(EnforcementAction.SUPPRESSED_DUPLICATE, trailing.action)

        // 3. If performGlobalAction(GLOBAL_ACTION_HOME) failed, rollback lets the trailing event retry immediately.
        controller.clearGuardIfMatches(first.guardKey)
        val retry = controller.evaluate(true, PathLockContentClassifier.PKG_YOUTUBE, feedResult, nowMs = 1_250L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, retry.action)

        // 4. After cooldown expires (e.g., user reopens directly onto Shorts from launcher), enforces again.
        val reopen = controller.evaluate(true, PathLockContentClassifier.PKG_YOUTUBE, feedResult, nowMs = 2_800L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, reopen.action)
    }

    // -------------------------------------------------------------------------
    // 10. All entry routes (Search, Profiles, Recommendations, Links) &
    //     in-app Home return / destination verification (never Android launcher)
    // -------------------------------------------------------------------------

    @Test
    fun allEntryRoutes_blocksRestrictedContentOpenedFromSearchProfilesRecommendationsAndLinks() {
        val igSearch = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            viewIds = setOf("search_bar", "explore_grid"),
            selectedLabels = setOf("Search"),
        )
        val ttSearch = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            viewIds = setOf("search_result_list"),
            selectedLabels = setOf("Search"),
        )
        val ytSearch = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_YOUTUBE,
            viewIds = setOf("search_results"),
            selectedLabels = setOf("Search"),
        )
        val fbSearch = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_FACEBOOK,
            viewIds = setOf("search_results"),
            selectedLabels = setOf("Search"),
        )
        val snapSearch = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_SNAPCHAT,
            viewIds = setOf("search_results"),
            selectedLabels = setOf("Search"),
        )

        // 1. Clicks inside Search / Profiles / Recommendations
        val blockedEntryClicks = listOf(
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Reel by @creator · 1.2M views")) to (igSearch to "instagram:reels"),
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("clips_thumbnail")) to (igSearch to "instagram:reels"),
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Watch Reel")) to (igSearch to "instagram:reels"),
            NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedViewIds = setOf("search_video_card")) to (ttSearch to "tiktok:for_you_feed"),
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedLabels = setOf("Short by Creator")) to (ytSearch to "youtube:shorts"),
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedViewIds = setOf("shorts_lockup")) to (ytSearch to "youtube:shorts"),
            NavigationClickContext(PathLockContentClassifier.PKG_FACEBOOK, clickedLabels = setOf("Reel from PageName")) to (fbSearch to "facebook:reels"),
            NavigationClickContext(PathLockContentClassifier.PKG_FACEBOOK, clickedViewIds = setOf("reels_card")) to (fbSearch to "facebook:reels"),
            NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedLabels = setOf("Spotlight by creator")) to (snapSearch to "snapchat:spotlight"),
            NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedViewIds = setOf("spotlight_card")) to (snapSearch to "snapchat:spotlight"),
        )
        blockedEntryClicks.forEach { (click, pair) ->
            val (screen, expectedKey) = pair
            val res = PathLockContentClassifier.classifyNavigationClick(click, screen)
            assertNotNull("Expected click block for $click", res)
            assertEquals(LockDecision.BLOCK_DISTRACTION, res!!.decision)
            assertEquals(expectedKey, "${res.platformId}:${res.category}")
        }

        // 2. Passive viewer screens opened from Search / Profile / Shared public link (bottom bar hidden or Search still selected)
        val blockedViewersFromAnyRoute = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_audio_attribution", "clips_caption"),
                selectedLabels = setOf("Search"),
            ) to "instagram:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.clips.ClipsViewerActivity",
                isClassFromCurrentEvent = true,
            ) to "instagram:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                viewIds = setOf("aweme_detail_view_pager"),
                selectedLabels = setOf("Search"),
            ) to "tiktok:for_you_feed",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("reel_sequence_controller", "reel_engagement_panel"),
                selectedLabels = setOf("Search"),
            ) to "youtube:shorts",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("fb_shorts_container"),
                selectedLabels = setOf("Profile"),
            ) to "facebook:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("opera_spotlight_viewer"),
            ) to "snapchat:spotlight",
        )
        blockedViewersFromAnyRoute.forEach { (ctx, expectedKey) ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected BLOCK for viewer $ctx, got $res", LockDecision.BLOCK_DISTRACTION, res.decision)
            assertEquals(expectedKey, "${res.platformId}:${res.category}")
        }

        // 3. Search pages themselves, ordinary photos/videos, and DM shared media MUST remain allowed.
        val allowedScreens = listOf(
            igSearch,
            ttSearch,
            ytSearch,
            fbSearch,
            snapSearch,
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("explore_grid", "clips_thumbnail"),
                selectedLabels = setOf("Explore"),
                structuralLabels = setOf("Reel by @creator", "Photo by @friend"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("watch_next_feed", "related_videos", "player_view"),
                structuralLabels = setOf("Subscribe", "Up next"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.direct.fragment.DirectThreadFragment",
                viewIds = setOf("clips_audio_attribution", "row_thread_composer"),
                isClassFromCurrentEvent = true,
            ),
        )
        allowedScreens.forEach { ctx ->
            assertNotEquals("Must not block allowed screen $ctx", LockDecision.BLOCK_DISTRACTION, PathLockContentClassifier.classify(ctx).decision)
        }
        assertNull(
            PathLockContentClassifier.classifyNavigationClick(
                NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Photo by @friend")),
                igSearch,
            ),
        )
        assertNull(
            PathLockContentClassifier.classifyNavigationClick(
                NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Video by @friend")),
                igSearch,
            ),
        )
    }

    @Test
    fun inAppHomeNavigation_neverUsesAndroidLauncherAndPicksAppSpecificSafeDestination() {
        // Root Reels/Shorts/Spotlight tab -> CLICK_HOME_TAB (never GLOBAL_ACTION_HOME)
        listOf(
            PathLockContentClassifier.PKG_INSTAGRAM,
            PathLockContentClassifier.PKG_YOUTUBE,
            PathLockContentClassifier.PKG_FACEBOOK,
            PathLockContentClassifier.PKG_SNAPCHAT,
        ).forEach { pkg ->
            val plan = PathLockHomeNavigator.planReturnStep(
                packageName = pkg,
                hasVisibleSafeTab = true,
                hasVisibleInAppBack = true,
                isPushedViewer = false,
                backAttemptsUsed = 0,
            )
            assertEquals(InAppReturnStep.CLICK_HOME_TAB, plan.step)
            assertFalse(plan.usesAndroidHomeAction)
            assertFalse(plan.exitsSocialApp)
            assertFalse(plan.showOverlay)
            assertFalse(plan.navigateToPath)
            assertTrue(plan.keepLockActive)
            assertTrue(plan.keepMonitoring)
        }

        // Full-screen viewer with hidden Home tab -> in-app Back button first, then bounded BACK inside pushed viewer only
        val clickBack = PathLockHomeNavigator.planReturnStep(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            hasVisibleSafeTab = false,
            hasVisibleInAppBack = true,
            isPushedViewer = true,
            backAttemptsUsed = 0,
        )
        assertEquals(InAppReturnStep.CLICK_IN_APP_BACK, clickBack.step)
        assertFalse(clickBack.usesAndroidHomeAction)

        val viewerBack = PathLockHomeNavigator.planReturnStep(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            hasVisibleSafeTab = false,
            hasVisibleInAppBack = false,
            isPushedViewer = true,
            backAttemptsUsed = 0,
        )
        assertEquals(InAppReturnStep.PERFORM_BACK_INSIDE_VIEWER, viewerBack.step)
        assertFalse(viewerBack.usesAndroidHomeAction)

        // Root screen with NO visible Home/Back control -> WAIT_IN_APP (never exit app to launcher!)
        val waitAtRoot = PathLockHomeNavigator.planReturnStep(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            hasVisibleSafeTab = false,
            hasVisibleInAppBack = false,
            isPushedViewer = false,
            backAttemptsUsed = 0,
        )
        assertEquals(InAppReturnStep.WAIT_IN_APP, waitAtRoot.step)
        assertFalse(waitAtRoot.usesAndroidHomeAction)
        assertFalse(waitAtRoot.exitsSocialApp)

        // Exhausted back attempts inside pushed viewer -> WAIT_IN_APP (prevents infinite back-to-launcher loop)
        val exhausted = PathLockHomeNavigator.planReturnStep(
            packageName = PathLockContentClassifier.PKG_YOUTUBE,
            hasVisibleSafeTab = false,
            hasVisibleInAppBack = false,
            isPushedViewer = true,
            backAttemptsUsed = PathLockHomeNavigator.MAX_BACK_ATTEMPTS,
        )
        assertEquals(InAppReturnStep.WAIT_IN_APP, exhausted.step)

        // TikTok pushed video viewer (from Search/Profile) prefers popping back to Search/Profile
        val ttPushed = PathLockHomeNavigator.planReturnStep(
            packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            hasVisibleSafeTab = true,
            hasVisibleInAppBack = true,
            isPushedViewer = true,
            backAttemptsUsed = 0,
        )
        assertEquals(InAppReturnStep.CLICK_IN_APP_BACK, ttPushed.step)

        // TikTok NEVER treats its Home/For You/Following tabs as safe click targets
        assertFalse(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, "home_tab", "Home"))
        assertFalse(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, "for_you_tab", "For You"))
        assertFalse(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, "following_tab", "Following"))
        assertTrue(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, "explore_tab", "Explore"))
        assertTrue(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, "profile_tab", "Profile"))

        // Instagram/YouTube/Facebook/Snapchat safe tab guards
        assertTrue(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_INSTAGRAM, "feed_tab", "Home"))
        assertFalse(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_INSTAGRAM, "clips_tab", "Reels"))
        assertTrue(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_YOUTUBE, "pivot_home", "Home"))
        assertFalse(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_YOUTUBE, "pivot_shorts", "Shorts"))
        assertTrue(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_FACEBOOK, "feed_tab", "Home"))
        assertFalse(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_FACEBOOK, "reels_tab", "Reels"))
        assertTrue(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_SNAPCHAT, "ngs_camera_icon_container", "Camera"))
        assertFalse(PathLockHomeNavigator.isSafeTabCandidate(PathLockContentClassifier.PKG_SNAPCHAT, "spotlight_tab", "Spotlight"))
    }

    @Test
    fun destinationVerification_confirmsSafeHomeAndPreventsReturnLoops() {
        val igHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            viewIds = setOf("feed_timeline"),
            selectedLabels = setOf("Home"),
        )
        val igReels = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            viewIds = setOf("clips_viewer_view_pager"),
            selectedLabels = setOf("Reels"),
        )
        val ytHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_YOUTUBE,
            viewIds = setOf("home_feed"),
            selectedLabels = setOf("Home"),
        )
        val fbHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_FACEBOOK,
            viewIds = setOf("news_feed"),
            selectedLabels = setOf("Home"),
        )
        val snapCamera = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_SNAPCHAT,
            viewIds = setOf("camera_preview"),
            selectedLabels = setOf("Camera"),
        )
        val ttForYou = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            selectedLabels = setOf("Home", "For You"),
        )
        val ttExplore = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
            viewIds = setOf("explore_grid"),
            selectedLabels = setOf("Explore"),
        )

        assertTrue(PathLockHomeNavigator.isVerifiedSafeHomeDestination(igHome, PathLockContentClassifier.classify(igHome)))
        assertFalse(PathLockHomeNavigator.isVerifiedSafeHomeDestination(igReels, PathLockContentClassifier.classify(igReels)))
        assertTrue(PathLockHomeNavigator.isVerifiedSafeHomeDestination(ytHome, PathLockContentClassifier.classify(ytHome)))
        assertTrue(PathLockHomeNavigator.isVerifiedSafeHomeDestination(fbHome, PathLockContentClassifier.classify(fbHome)))
        assertTrue(PathLockHomeNavigator.isVerifiedSafeHomeDestination(snapCamera, PathLockContentClassifier.classify(snapCamera)))
        assertFalse(PathLockHomeNavigator.isVerifiedSafeHomeDestination(ttForYou, PathLockContentClassifier.classify(ttForYou)))
        assertTrue(PathLockHomeNavigator.isVerifiedSafeHomeDestination(ttExplore, PathLockContentClassifier.classify(ttExplore)))

        // End-to-end guard cycle: Reels -> RETURN_TO_APP_HOME -> trailing event suppressed -> verified Home resets cleanly -> next Reels tap enforces again.
        val controller = PathLockEnforcementController(cooldownMs = 1_500L)
        val block = PathLockContentClassifier.classify(igReels)
        val d1 = controller.evaluate(true, igReels.packageName, block, nowMs = 1_000L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, d1.action)
        assertFalse(d1.usesAndroidHomeAction)
        assertFalse(d1.exitsSocialApp)

        val d2 = controller.evaluate(true, igReels.packageName, block, nowMs = 1_200L)
        assertEquals(EnforcementAction.SUPPRESSED_DUPLICATE, d2.action)

        val homeResult = PathLockContentClassifier.classify(igHome)
        assertTrue(PathLockHomeNavigator.isVerifiedSafeHomeDestination(igHome, homeResult))
        val d3 = controller.evaluate(true, igHome.packageName, homeResult, nowMs = 1_350L)
        assertEquals(EnforcementAction.NONE, d3.action)
        assertFalse(controller.isGuardActive())

        val d4 = controller.evaluate(true, igReels.packageName, block, nowMs = 1_450L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, d4.action)
    }

    // -------------------------------------------------------------------------
    // 11. Search false-positive regressions across Instagram and all 5 apps
    // -------------------------------------------------------------------------

    @Test
    fun searchRegression_instagramSearchButtonGridTypingAndResultsStayAllowed() {
        val igHome = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            viewIds = setOf("feed_timeline", "search_tab", "clips_tab"),
            selectedLabels = setOf("Home"),
            structuralLabels = setOf("Home", "Search and explore", "Reels", "Profile"),
        )

        // 1. Tapping Instagram Search button/tab/bar MUST be recognized as safe Search navigation.
        val igSearchClicks = listOf(
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("search_tab"), clickedLabels = setOf("Search and explore")),
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("tab_search"), clickedLabels = setOf("Search")),
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("action_bar_search_edit_text")),
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Search, tab 2 of 5")),
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("بحث واستكشاف")),
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedLabels = setOf("Rechercher")),
        )
        igSearchClicks.forEach { click ->
            assertTrue("Expected safe Search nav click for $click", PathLockContentClassifier.isSafeSearchNavigationClick(click))
            assertNull("Must not block Instagram Search click $click", PathLockContentClassifier.classifyNavigationClick(click, igHome))
        }

        // 2. Instagram Search/Explore page with real preview/grid/overlay IDs and filter chips MUST stay allowed.
        val igAllowedScreens = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("search_tab", "action_bar_search_edit_text", "explore_grid", "clips_item_container", "clips_overlay", "clips_video_container", "clips_thumbnail"),
                selectedLabels = setOf("Search and explore"),
                structuralLabels = setOf("Home", "Search and explore", "Reels", "Profile"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                className = "com.instagram.explore.fragment.ExploreFragment",
                viewIds = setOf("clips_item_overlay", "clips_overlay", "clips_video_container"),
                isClassFromCurrentEvent = true,
            ),
            // Typing a query inside Search (bottom bar hidden, editable focused).
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("action_bar_search_edit_text", "search_typeahead_list"),
                isEditableFocused = true,
            ),
            // Search results page with "Reels" filter chip & preview cards (bottom bar hidden, selectedLabels empty).
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("action_bar_search_edit_text", "search_results", "clips_audio_attribution", "clips_caption", "clips_thumbnail"),
                structuralLabels = setOf("Top", "Accounts", "Reels", "Audio", "Tags", "Places"),
            ),
            // Search result profile / photo / ordinary video post.
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("search_results", "row_feed_photo_imageview"),
                selectedLabels = setOf("Search"),
                structuralLabels = setOf("Photo by @friend", "Video by @channel"),
            ),
        )
        igAllowedScreens.forEach { ctx ->
            val res = PathLockContentClassifier.classify(ctx)
            assertNotEquals("Must NOT block Instagram Search screen $ctx (got $res)", LockDecision.BLOCK_DISTRACTION, res.decision)
        }

        // 3. Opening an ACTUAL restricted Reel from Instagram Search OR tapping Reels tab MUST still block and return Home.
        val igSearchScreen = ScreenClassificationContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            viewIds = setOf("action_bar_search_edit_text", "search_results"),
            selectedLabels = setOf("Search and explore"),
        )
        val reelFromSearchClick = NavigationClickContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            clickedViewIds = setOf("clips_thumbnail"),
            clickedLabels = setOf("Reel by @creator"),
        )
        assertFalse(PathLockContentClassifier.isSafeSearchNavigationClick(reelFromSearchClick))
        assertEquals(
            LockDecision.BLOCK_DISTRACTION,
            PathLockContentClassifier.classifyNavigationClick(reelFromSearchClick, igSearchScreen)?.decision,
        )

        val reelsTabClick = NavigationClickContext(
            packageName = PathLockContentClassifier.PKG_INSTAGRAM,
            clickedViewIds = setOf("clips_tab"),
            clickedLabels = setOf("Reels, tab 4 of 5"),
        )
        assertFalse(PathLockContentClassifier.isSafeSearchNavigationClick(reelsTabClick))
        assertEquals(
            LockDecision.BLOCK_DISTRACTION,
            PathLockContentClassifier.classifyNavigationClick(reelsTabClick, igSearchScreen)?.decision,
        )

        val activeReelViewerAfterSearch = PathLockContentClassifier.classify(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_viewer_view_pager", "clips_ufi_container"),
                selectedLabels = setOf("Search and explore"),
            ),
        )
        assertEquals(LockDecision.BLOCK_DISTRACTION, activeReelViewerAfterSearch.decision)
        val controller = PathLockEnforcementController(cooldownMs = 1_500L)
        val enforce = controller.evaluate(true, PathLockContentClassifier.PKG_INSTAGRAM, activeReelViewerAfterSearch, nowMs = 2_000L)
        assertEquals(EnforcementAction.RETURN_TO_APP_HOME, enforce.action)
        assertFalse(enforce.usesAndroidHomeAction)
        assertFalse(enforce.exitsSocialApp)
    }

    @Test
    fun searchRegression_allFiveAppsAllowSearchAndBlockRestrictedViewersFromSearch() {
        val searchClicks = listOf(
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("search_tab"), clickedLabels = setOf("Search and explore")),
            NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedViewIds = setOf("search_btn"), clickedLabels = setOf("Search")),
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedViewIds = setOf("menu_search"), clickedLabels = setOf("Search YouTube")),
            NavigationClickContext(PathLockContentClassifier.PKG_FACEBOOK, clickedViewIds = setOf("search_button"), clickedLabels = setOf("Search")),
            NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedViewIds = setOf("ngs_search_icon_container"), clickedLabels = setOf("Search")),
        )
        searchClicks.forEach { click ->
            assertTrue("Expected safe Search click for $click", PathLockContentClassifier.isSafeSearchNavigationClick(click))
            assertNull(
                "Must allow Search button click for $click",
                PathLockContentClassifier.classifyNavigationClick(click, ScreenClassificationContext(click.packageName)),
            )
        }

        // Restricted card IDs inside Search must NOT be treated as safe Search navigation.
        val restrictedResultClicks = listOf(
            NavigationClickContext(PathLockContentClassifier.PKG_INSTAGRAM, clickedViewIds = setOf("clips_thumbnail")),
            NavigationClickContext(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, clickedViewIds = setOf("search_video_card")),
            NavigationClickContext(PathLockContentClassifier.PKG_YOUTUBE, clickedViewIds = setOf("shorts_lockup")),
            NavigationClickContext(PathLockContentClassifier.PKG_FACEBOOK, clickedViewIds = setOf("reels_card")),
            NavigationClickContext(PathLockContentClassifier.PKG_SNAPCHAT, clickedViewIds = setOf("spotlight_card")),
        )
        restrictedResultClicks.forEach { click ->
            assertFalse("Restricted result card must NOT be safe Search click: $click", PathLockContentClassifier.isSafeSearchNavigationClick(click))
        }

        // Search pages with preview/shelf/badge/card IDs & filter chips MUST remain allowed on all 5 apps.
        val allowedSearchPages = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                viewIds = setOf("search_result_list", "et_search_kw", "search_video_card", "aweme_card"),
                selectedLabels = setOf("Search"),
                structuralLabels = setOf("Top", "Videos", "Users", "Sounds"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("search_results", "shorts_shelf", "shorts_lockup", "reel_player_badge"),
                selectedLabels = setOf("Search"),
                structuralLabels = setOf("All", "Shorts", "Videos", "Channels"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("search_results", "fb_shorts_shelf", "fb_shorts_card", "reels_card"),
                selectedLabels = setOf("Search"),
                structuralLabels = setOf("All", "Posts", "Reels", "Videos", "People"),
            ),
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("search_results", "spotlight_card", "spotlight_tile"),
                selectedLabels = setOf("Search"),
                structuralLabels = setOf("Friends", "Stories", "Spotlight"),
            ),
        )
        allowedSearchPages.forEach { ctx ->
            val res = PathLockContentClassifier.classify(ctx)
            assertNotEquals("Must NOT block Search page $ctx (got $res)", LockDecision.BLOCK_DISTRACTION, res.decision)
        }

        // Actual restricted viewers opened FROM Search MUST still be blocked across all 5 apps.
        val blockedViewersFromSearch = listOf(
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_INSTAGRAM,
                viewIds = setOf("clips_viewer_view_pager"),
                selectedLabels = setOf("Search"),
            ) to "instagram:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                className = "com.ss.android.ugc.aweme.detail.ui.AwemeDetailActivity",
                isClassFromCurrentEvent = true,
            ) to "tiktok:for_you_feed",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_TIKTOK_GLOBAL,
                viewIds = setOf("search_video_pager"),
                selectedLabels = setOf("Search"),
            ) to "tiktok:for_you_feed",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_YOUTUBE,
                viewIds = setOf("reel_player_page_container", "reel_sequence_controller"),
                selectedLabels = setOf("Search"),
            ) to "youtube:shorts",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_FACEBOOK,
                viewIds = setOf("fb_shorts_viewer"),
                selectedLabels = setOf("Search"),
            ) to "facebook:reels",
            ScreenClassificationContext(
                packageName = PathLockContentClassifier.PKG_SNAPCHAT,
                viewIds = setOf("opera_spotlight_viewer"),
                selectedLabels = setOf("Search"),
            ) to "snapchat:spotlight",
        )
        blockedViewersFromSearch.forEach { (ctx, expectedKey) ->
            val res = PathLockContentClassifier.classify(ctx)
            assertEquals("Expected BLOCK for restricted viewer from Search $ctx (got $res)", LockDecision.BLOCK_DISTRACTION, res.decision)
            assertEquals(expectedKey, "${res.platformId}:${res.category}")
        }
    }
}
