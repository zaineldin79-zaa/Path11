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
import com.path.app.domain.pathlock.LockDecision
import com.path.app.domain.pathlock.MessagingNavigationStrategy
import com.path.app.domain.pathlock.PathLockContentClassifier
import com.path.app.domain.pathlock.PathLockHealth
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
}
