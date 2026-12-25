package com.path.app.domain.pathlock

/**
 * In-app navigation step used to return the user away from restricted short-form video content
 * WITHOUT exiting the social media app to the Android launcher (never uses GLOBAL_ACTION_HOME).
 */
enum class InAppReturnStep {
    /** Click the app's own visible Home / safe destination tab via AccessibilityNodeInfo.ACTION_CLICK. */
    CLICK_HOME_TAB,

    /** Click an in-app Back / Close / Navigate-up control inside a full-screen viewer. */
    CLICK_IN_APP_BACK,

    /** Invoke GLOBAL_ACTION_BACK strictly inside a non-root pushed viewer (never root launcher exit). */
    PERFORM_BACK_INSIDE_VIEWER,

    /** Wait for the next UI frame when no safe in-app control is available; never exit the app. */
    WAIT_IN_APP,
}

data class AppHomeNavigationSpec(
    val platformId: String,
    val packages: Set<String>,
    val safeTabIds: List<String>,
    val safeTabLabels: Set<String>,
    val safeDestinationViewIds: List<String>,
    val safeDestinationSelectedLabels: Set<String>,
    val forbiddenDestinationLabels: Set<String>,
    val pushedViewerClassHints: List<String>,
    val preferBackFromPushedViewer: Boolean,
    val preferHomeTabAfterPop: Boolean,
)

data class InAppReturnPlan(
    val step: InAppReturnStep,
    val platformId: String?,
    val usesAndroidHomeAction: Boolean = false,
    val exitsSocialApp: Boolean = false,
    val showOverlay: Boolean = false,
    val navigateToPath: Boolean = false,
    val keepLockActive: Boolean = true,
    val keepMonitoring: Boolean = true,
    val reason: String,
)

/**
 * Pure-Kotlin, app-specific in-app Home navigation planner and destination verifier for PATH LOCK.
 *
 * Guarantees:
 * - Never emits GLOBAL_ACTION_HOME (`usesAndroidHomeAction` is always false).
 * - Never closes the social media app to the Android launcher (`exitsSocialApp` is always false).
 * - Never clicks TikTok's "Home" tab (which is the restricted For You/Following feed).
 * - Prefers popping pushed full-screen viewers (opened from Search/Profile/public links) before
 *   clicking the app's Home tab when the bottom bar is hidden.
 * - Verifies that the destination screen is actually a safe Home/non-restricted feed.
 */
object PathLockHomeNavigator {

    const val MAX_RETURN_ATTEMPTS = 3
    const val MAX_BACK_ATTEMPTS = 2
    const val RETURN_STEP_RETRY_MS = 350L
    const val RETURN_VERIFICATION_TIMEOUT_MS = 3_000L

    val IN_APP_BACK_IDS: List<String> = listOf(
        "action_bar_button_back", "back_button", "btn_back", "iv_back",
        "navigate_up", "toolbar_back", "close_button", "btn_close",
        "action_bar_close_button", "reel_back_button", "shorts_back_button",
        "opera_back_button", "dismiss_button", "ic_back",
    )

    val IN_APP_BACK_LABELS: Set<String> = setOf(
        "back", "navigate up", "go back", "close", "dismiss",
        "رجوع", "العودة", "إغلاق",
        "retour", "revenir", "fermer",
    )

    private val APP_SPECS: List<AppHomeNavigationSpec> = listOf(
        AppHomeNavigationSpec(
            platformId = "instagram",
            packages = setOf(PathLockContentClassifier.PKG_INSTAGRAM),
            safeTabIds = listOf("feed_tab", "home_tab", "tab_home", "main_feed_tab"),
            safeTabLabels = setOf("home", "accueil", "الرئيسية"),
            safeDestinationViewIds = listOf("feed_timeline", "main_feed", "row_feed_"),
            safeDestinationSelectedLabels = setOf("home", "accueil", "الرئيسية"),
            forbiddenDestinationLabels = setOf("reels", "الريلز", "ريلز", "réels"),
            pushedViewerClassHints = listOf(
                "clipsviewer", "reelsviewer", "clipsfragment", "reelsfragment",
                "clipsactivity", "reelsactivity", "modalactivity", "clipsreelactivity",
            ),
            preferBackFromPushedViewer = false,
            preferHomeTabAfterPop = true,
        ),
        AppHomeNavigationSpec(
            platformId = "youtube",
            packages = setOf(PathLockContentClassifier.PKG_YOUTUBE),
            safeTabIds = listOf("pivot_home", "home_pivot", "home_tab", "tab_home"),
            safeTabLabels = setOf("home", "accueil", "الرئيسية"),
            safeDestinationViewIds = listOf("home_feed", "browse_id"),
            safeDestinationSelectedLabels = setOf("home", "accueil", "الرئيسية"),
            forbiddenDestinationLabels = setOf("shorts", "شورتس"),
            pushedViewerClassHints = listOf(
                "reelplayer", "shortsactivity", "shortsfragment", "reelwatch",
                "shortsplayer", "reelviewer", "reelsequence",
            ),
            preferBackFromPushedViewer = false,
            preferHomeTabAfterPop = true,
        ),
        AppHomeNavigationSpec(
            platformId = "facebook",
            packages = setOf(PathLockContentClassifier.PKG_FACEBOOK, PathLockContentClassifier.PKG_FACEBOOK_LITE),
            safeTabIds = listOf("feed_tab", "news_feed_tab", "home_tab", "tab_home", "jewel_home"),
            safeTabLabels = setOf("home", "news feed", "accueil", "الرئيسية"),
            safeDestinationViewIds = listOf("news_feed", "feed_list", "native_news_feed"),
            safeDestinationSelectedLabels = setOf("home", "news feed", "accueil", "الرئيسية"),
            forbiddenDestinationLabels = setOf("reels", "ريلز", "الريلز", "réels"),
            pushedViewerClassHints = listOf(
                "fbshorts", "reelsviewer", "reelsfragment", "reelsactivity",
                "shortformvideo", "reelsplayeractivity",
            ),
            preferBackFromPushedViewer = false,
            preferHomeTabAfterPop = true,
        ),
        AppHomeNavigationSpec(
            platformId = "snapchat",
            packages = setOf(PathLockContentClassifier.PKG_SNAPCHAT),
            // Snapchat has no tab named "Home"; Camera is its default launch home screen,
            // with Stories/Map as safe non-Spotlight fallbacks.
            safeTabIds = listOf(
                "ngs_camera_icon_container", "camera_tab", "tab_camera",
                "ngs_stories_icon_container", "stories_tab", "tab_stories",
                "ngs_map_icon_container", "map_tab", "tab_map",
            ),
            safeTabLabels = setOf(
                "camera", "stories", "discover", "map",
                "كاميرا", "القصص", "caméra", "carte",
            ),
            safeDestinationViewIds = listOf("camera_preview", "camera_page", "public_stories", "discover_feed", "map_container"),
            safeDestinationSelectedLabels = setOf(
                "camera", "stories", "discover", "map",
                "كاميرا", "القصص", "caméra", "carte",
            ),
            forbiddenDestinationLabels = setOf("spotlight", "أضواء", "منصة الأضواء"),
            pushedViewerClassHints = listOf("spotlight", "operaplayer"),
            preferBackFromPushedViewer = false,
            preferHomeTabAfterPop = false,
        ),
        AppHomeNavigationSpec(
            platformId = "tiktok",
            packages = setOf(PathLockContentClassifier.PKG_TIKTOK_GLOBAL, PathLockContentClassifier.PKG_TIKTOK_TRILL),
            // CRITICAL: TikTok's "Home" tab IS the restricted For You/Following feed.
            // Never click Home/For You/Following on TikTok; navigate to Explore/Search/Friends/Profile
            // or pop back out of a pushed Search/Profile video viewer.
            safeTabIds = listOf(
                "explore_tab", "discover_tab", "search_tab", "tab_explore", "tab_discover",
                "tab_search", "friends_tab", "shop_tab", "profile_tab", "tab_profile", "me_tab",
            ),
            safeTabLabels = setOf(
                "explore", "discover", "search", "friends", "shop", "profile", "me",
                "استكشاف", "بحث", "الأصدقاء", "الملف الشخصي",
                "explorer", "rechercher", "amis", "profil",
            ),
            safeDestinationViewIds = listOf("search_results", "explore_grid", "discover_feed", "profile_header", "search_bar"),
            safeDestinationSelectedLabels = setOf(
                "explore", "discover", "search", "friends", "shop", "profile", "me", "inbox",
                "استكشاف", "بحث", "الأصدقاء", "الملف الشخصي", "صندوق الوارد",
                "explorer", "rechercher", "amis", "profil", "boîte de réception",
            ),
            forbiddenDestinationLabels = setOf(
                "home", "for you", "following", "لك", "أتابعهم",
                "pour toi", "suivis", "accueil", "الرئيسية",
            ),
            pushedViewerClassHints = listOf(
                "awemedetail", "detailactivity", "detailfeed", "searchvideo",
                "videodetail", "videofeed", "searchdetail",
            ),
            preferBackFromPushedViewer = true,
            preferHomeTabAfterPop = false,
        ),
    )

    fun specFor(packageName: String): AppHomeNavigationSpec? =
        APP_SPECS.firstOrNull { packageName in it.packages }

    fun isPushedViewerClass(packageName: String, className: String): Boolean {
        val spec = specFor(packageName) ?: return false
        val lower = className.lowercase()
        return lower.isNotEmpty() && spec.pushedViewerClassHints.any { lower.contains(it) }
    }

    fun isSafeTabCandidate(
        packageName: String,
        viewIdSuffix: String?,
        rawLabel: String?,
    ): Boolean {
        val spec = specFor(packageName) ?: return false
        val lowerId = viewIdSuffix?.lowercase().orEmpty()
        val normLabel = rawLabel?.let { PathLockContentClassifier.normalizeTabLabel(it) }.orEmpty()

        if (normLabel.isNotEmpty() && normLabel in spec.forbiddenDestinationLabels) return false
        if (lowerId.isNotEmpty() && spec.safeTabIds.any { hint -> lowerId.contains(hint) }) {
            // Never accidentally match a reels/shorts/spotlight/for_you/following ID.
            val forbiddenId = lowerId.contains("clips_tab") ||
                lowerId.contains("reels") ||
                lowerId.contains("shorts") ||
                lowerId.contains("spotlight") ||
                lowerId.contains("for_you") ||
                lowerId.contains("foryou") ||
                lowerId.contains("following") ||
                (spec.platformId == "tiktok" && (lowerId == "home_tab" || lowerId == "tab_home"))
            if (!forbiddenId) return true
        }
        return normLabel.isNotEmpty() && normLabel in spec.safeTabLabels
    }

    fun isInAppBackCandidate(
        viewIdSuffix: String?,
        rawLabel: String?,
    ): Boolean {
        val lowerId = viewIdSuffix?.lowercase().orEmpty()
        if (lowerId.isNotEmpty() && IN_APP_BACK_IDS.any { hint -> lowerId.contains(hint) }) return true
        val normLabel = rawLabel?.let { PathLockContentClassifier.normalizeTabLabel(it) }.orEmpty()
        return normLabel.isNotEmpty() && normLabel in IN_APP_BACK_LABELS
    }

    fun planReturnStep(
        packageName: String,
        hasVisibleSafeTab: Boolean,
        hasVisibleInAppBack: Boolean,
        isPushedViewer: Boolean,
        backAttemptsUsed: Int,
    ): InAppReturnPlan {
        val spec = specFor(packageName)
        val platformId = spec?.platformId

        // 1. On TikTok, popping back from a pushed Search/Profile video viewer returns cleanly to
        // Search/Profile without jumping to a different bottom tab or exiting TikTok.
        if (spec?.preferBackFromPushedViewer == true && isPushedViewer) {
            if (hasVisibleInAppBack) {
                return InAppReturnPlan(
                    step = InAppReturnStep.CLICK_IN_APP_BACK,
                    platformId = platformId,
                    reason = "Popping pushed $platformId video viewer via in-app back control.",
                )
            }
            if (backAttemptsUsed < MAX_BACK_ATTEMPTS) {
                return InAppReturnPlan(
                    step = InAppReturnStep.PERFORM_BACK_INSIDE_VIEWER,
                    platformId = platformId,
                    reason = "Popping pushed $platformId video viewer via BACK inside viewer.",
                )
            }
        }

        // 2. Preferred path: tap the app's own Home tab (or safe non-restricted tab on TikTok/Snapchat).
        if (hasVisibleSafeTab) {
            return InAppReturnPlan(
                step = InAppReturnStep.CLICK_HOME_TAB,
                platformId = platformId,
                reason = "Navigating in-app to ${platformId ?: packageName} Home/safe tab.",
            )
        }

        // 3. Full-screen viewer where bottom bar is hidden: tap in-app Back/Close control first.
        if (hasVisibleInAppBack) {
            return InAppReturnPlan(
                step = InAppReturnStep.CLICK_IN_APP_BACK,
                platformId = platformId,
                reason = "Bottom Home tab hidden; clicking in-app Back/Close button.",
            )
        }

        // 4. Non-root pushed viewer without explicit back button node: bounded GLOBAL_ACTION_BACK.
        if (isPushedViewer && backAttemptsUsed < MAX_BACK_ATTEMPTS) {
            return InAppReturnPlan(
                step = InAppReturnStep.PERFORM_BACK_INSIDE_VIEWER,
                platformId = platformId,
                reason = "Popping pushed $platformId viewer via bounded BACK (never exiting app).",
            )
        }

        // 5. No safe control visible yet — never invoke GLOBAL_ACTION_HOME or root BACK.
        return InAppReturnPlan(
            step = InAppReturnStep.WAIT_IN_APP,
            platformId = platformId,
            reason = "Waiting for an in-app Home or Back control without exiting ${platformId ?: packageName}.",
        )
    }

    /**
     * Verifies that the resulting screen is genuinely the app's safe Home/non-restricted feed
     * (and NOT still a restricted short-form video viewer or TikTok's For You/Following Home).
     */
    fun isVerifiedSafeHomeDestination(
        ctx: ScreenClassificationContext,
        classification: ClassificationResult,
    ): Boolean {
        if (classification.decision == LockDecision.BLOCK_DISTRACTION) return false
        val spec = specFor(ctx.packageName) ?: return false

        val normalizedSelected = ctx.selectedLabels
            .map { PathLockContentClassifier.normalizeTabLabel(it) }
            .filter { it.isNotEmpty() }
            .toSet()
        val lowerIds = ctx.viewIds.map { it.lowercase() }

        // On TikTok, "Home" is For You/Following, so never verify a screen showing For You/Following selected.
        if (spec.platformId == "tiktok" &&
            normalizedSelected.any { it in setOf("for you", "following", "لك", "أتابعهم", "pour toi", "suivis") }
        ) {
            return false
        }

        if (normalizedSelected.any { it in spec.safeDestinationSelectedLabels }) return true
        if (lowerIds.any { id -> spec.safeDestinationViewIds.any { hint -> id.contains(hint) } }) return true
        if (spec.platformId == "snapchat" && classification.decision == LockDecision.ALLOW_UPLOAD) return true
        if (spec.platformId == "tiktok" && classification.decision == LockDecision.ALLOW_COMMUNICATION) return true
        return false
    }
}
