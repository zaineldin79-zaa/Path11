package com.path.app.domain.pathlock

import com.path.app.domain.model.PathConstants

/**
 * Classification decision for a foreground screen inside a social media app.
 * Fail-open safety invariant: ordinary feeds, public posts, normal videos,
 * private messages, genuine upload/camera/gallery screens, system/emergency apps,
 * and ambiguous screens are NEVER blocked.
 */
enum class LockDecision {
    ALLOW_UNMANAGED,
    ALLOW_WHITELISTED,
    ALLOW_COMMUNICATION,
    ALLOW_UPLOAD,
    ALLOW_UNKNOWN_SAFE,
    BLOCK_DISTRACTION,
}

data class SupportedPlatformSpec(
    val id: String,
    val name: String,
    val packages: Set<String>,
    val blockedSections: List<String>,
    val preservedSections: List<String>,
    val capabilityLevel: String,
    val limitationNote: String,
)

/**
 * Privacy-minimal snapshot of structural UI identifiers for the active screen.
 * By design, this model MUST NEVER contain private message body text, sender names,
 * conversation history, passwords, uploaded media, or arbitrary editable text.
 *
 * [isClassFromCurrentEvent] distinguishes a fresh activity/window class reported by
 * TYPE_WINDOW_STATE_CHANGED from a previously cached class name. This prevents a stale
 * upload/camera/picker activity class from disabling protection after returning to a
 * short-form video feed.
 */
data class ScreenClassificationContext(
    val packageName: String,
    val className: String = "",
    val viewIds: Set<String> = emptySet(),
    val selectedLabels: Set<String> = emptySet(),
    val structuralLabels: Set<String> = emptySet(),
    val isEditableFocused: Boolean = false,
    val isClassFromCurrentEvent: Boolean = true,
)

data class ClassificationResult(
    val decision: LockDecision,
    val platformId: String? = null,
    val platformName: String? = null,
    val category: String? = null,
    val reason: String,
)

/**
 * Pure Kotlin selective short-form video classifier for PATH LOCK.
 * Blocks ONLY short-form video feeds:
 * - Instagram: Reels only
 * - TikTok: For You and Following short-video feeds
 * - YouTube: Shorts only
 * - Facebook: Reels only
 * - Snapchat: Spotlight only
 *
 * Public feeds, Explore, Home, Search, ordinary videos, profiles, DMs,
 * and genuine camera/gallery/recording/upload screens remain allowed.
 * Fails open whenever a screen cannot be confidently identified as a restricted short-video feed.
 */
object PathLockContentClassifier {

    const val PKG_INSTAGRAM = "com.instagram.android"
    const val PKG_TIKTOK_GLOBAL = "com.zhiliaoapp.musically"
    const val PKG_TIKTOK_TRILL = "com.ss.android.ugc.trill"
    const val PKG_YOUTUBE = "com.google.android.youtube"
    const val PKG_FACEBOOK = "com.facebook.katana"
    const val PKG_FACEBOOK_LITE = "com.facebook.lite"
    const val PKG_SNAPCHAT = "com.snapchat.android"

    val SUPPORTED_PLATFORMS: List<SupportedPlatformSpec> = listOf(
        SupportedPlatformSpec(
            id = "instagram",
            name = "Instagram",
            packages = setOf(PKG_INSTAGRAM),
            blockedSections = listOf("Reels"),
            preservedSections = listOf("Home Feed", "Explore", "Public Posts", "Profiles", "Direct Messages & Shared Media", "Camera, Gallery & Uploads"),
            capabilityLevel = "High (Reels view IDs & tab labels)",
            limitationNote = "App updates may rename internal Reels view IDs. Videos opened directly from a DM thread prioritize communication cues; ambiguous screens fail open.",
        ),
        SupportedPlatformSpec(
            id = "tiktok",
            name = "TikTok",
            packages = setOf(PKG_TIKTOK_GLOBAL, PKG_TIKTOK_TRILL),
            blockedSections = listOf("For You short-video feed", "Following short-video feed"),
            preservedSections = listOf("Profiles", "Direct Messages / Inbox", "Normal App Navigation", "Camera, Gallery & Uploads"),
            capabilityLevel = "Medium (obfuscated video player views)",
            limitationNote = "TikTok uses custom-rendered video surfaces and obfuscated view IDs. Detection requires explicit For You/Following short-video cues so profiles, DMs, and uploads are never blocked.",
        ),
        SupportedPlatformSpec(
            id = "youtube",
            name = "YouTube",
            packages = setOf(PKG_YOUTUBE),
            blockedSections = listOf("YouTube Shorts"),
            preservedSections = listOf("Home", "Search", "Ordinary Videos", "Channels", "Uploads & Studio"),
            capabilityLevel = "High (Shorts player resource IDs & tab label)",
            limitationNote = "Blocks Shorts only. Home, Search, ordinary videos, and channel pages stay allowed; if Shorts IDs change in a future YouTube update, PATH fails open rather than blocking normal videos.",
        ),
        SupportedPlatformSpec(
            id = "facebook",
            name = "Facebook",
            packages = setOf(PKG_FACEBOOK, PKG_FACEBOOK_LITE),
            blockedSections = listOf("Reels"),
            preservedSections = listOf("News Feed", "Public Posts", "Ordinary Videos", "Profiles", "Messages", "Camera & Uploads"),
            capabilityLevel = "Medium (dynamic Litho/React view hierarchy)",
            limitationNote = "Facebook uses dynamic view hierarchies and obfuscated IDs. Only explicit Reels screens are blocked; News Feed, posts, profiles, and Messenger stay allowed.",
        ),
        SupportedPlatformSpec(
            id = "snapchat",
            name = "Snapchat",
            packages = setOf(PKG_SNAPCHAT),
            blockedSections = listOf("Spotlight"),
            preservedSections = listOf("Chats & Snaps", "Public Browsing & Stories", "Camera & Uploads", "Normal Navigation"),
            capabilityLevel = "Limited (custom OpenGL/camera UI)",
            limitationNote = "Snapchat renders much of its Spotlight and camera UI in custom surfaces with limited accessibility nodes. Only explicit Spotlight cues are blocked; ambiguous screens fail open.",
        ),
    )

    val ALL_SUPPORTED_PACKAGES: Set<String> = SUPPORTED_PLATFORMS.flatMap { it.packages }.toSet()

    // Communication / DM bypass tokens — NEVER block private messages or media inside DMs.
    private val GENERIC_DM_CLASS_HINTS = listOf(
        "directthread", "directinbox", "directmessage", "chatactivity", "conversation",
        "messagesactivity", "messagingactivity", "inboxactivity", "threadactivity",
        "imchat", "chatdetail", "messagelist", "sharetosheet", "sendmessage",
    )

    private val GENERIC_DM_ID_HINTS = listOf(
        "direct_thread", "direct_inbox", "direct_message", "row_thread", "thread_container",
        "message_list", "message_composer", "composer_edit_text", "chat_input", "dm_input",
        "inbox_list", "conversation_list", "reply_bar", "send_button", "btn_send",
        "row_inbox", "direct_share", "direct_visual", "media_viewer_from_direct",
        "shared_media_viewer", "im_chat", "chat_message", "chat_recycler", "chat_feed",
        "direct_reply", "msg_input", "message_send", "chat_header",
    )

    private val GENERIC_DM_SELECTED_LABELS = setOf(
        "direct", "messages", "message", "messenger", "inbox", "chat", "chats",
        "conversations", "dm", "dms", "direct messages",
        "الرسائل", "محادثة", "دردشة", "صندوق الوارد",
        "messages directs", "conversation", "discuter", "boîte de réception",
    )

    private val GENERIC_DM_STRONG_STRUCTURAL_LABELS = setOf(
        "direct messages", "messages", "inbox", "chats", "type a message",
        "write a message", "send a chat", "message...", "conversations",
        "الرسائل", "محادثة", "دردشة", "messages directs",
    )

    // Narrowly scoped genuine upload / camera / gallery / file-picker / publishing cues.
    // Deliberately excludes generic single words ("post", "camera", "upload", "add sound")
    // from matching unselected toolbar buttons inside Reels/Shorts/For You screens!
    private val UPLOAD_CLASS_HINTS = listOf(
        "mediacapture", "cameraactivity", "camerafragment", "captureactivity",
        "recordactivity", "videorecord", "videoedit", "mediaedit",
        "creationactivity", "reelscreation", "shortsupload", "storycamera",
        "postcomposer", "composeractivity", "creatoractivity", "uploadactivity",
        "uploadfragment", "publishactivity", "gallerypicker", "mediapicker",
        "photopicker", "filepicker", "documentspicker", "shareactivity",
        "studioactivity", "videoupload",
    )

    private val UPLOAD_STRONG_ID_HINTS = listOf(
        "camera_preview", "shutter_button", "record_button", "camera_capture",
        "capture_button", "gallery_picker", "media_picker", "photo_picker",
        "file_picker", "composer_container", "caption_input", "add_caption",
        "creation_toolbar", "video_editor", "trim_editor", "upload_title",
        "upload_description", "upload_button", "btn_upload", "publish_button",
        "btn_publish", "btn_post", "share_to_feed", "create_post_container",
        "next_button_creation", "shorts_upload", "reels_creation",
    )

    private val UPLOAD_SELECTED_TAB_LABELS = setOf(
        "create", "upload", "upload video", "camera", "new post", "create post",
        "إنشاء", "رفع فيديو", "تحميل", "كاميرا",
        "créer", "publier", "caméra", "téléverser",
    )

    // -------------------------------------------------------------------------
    // Short-form video feed ONLY rules (Reels, TikTok For You/Following, Shorts, Spotlight)
    // -------------------------------------------------------------------------

    // Instagram: Reels ONLY (Home, Explore, posts, profiles, DMs allowed).
    private val INSTAGRAM_REELS_IDS = listOf(
        "clips_viewer", "clips_swipe_refresh", "reels_viewer", "clips_tab", "reels_tab",
        "clips_video_container", "reels_player",
    )
    private val INSTAGRAM_REELS_CLASSES = listOf(
        "clipsviewer", "reelsviewer", "clipsfragment", "reelsfragment",
    )
    private val INSTAGRAM_REELS_LABELS = setOf(
        "reels", "الريلز", "ريلز", "réels",
    )

    // TikTok: For You and Following short-video feeds ONLY.
    private val TIKTOK_SHORT_VIDEO_IDS = listOf(
        "for_you", "foryou", "recommend_feed", "following_feed", "aweme_feed",
        "short_video", "feed_viewpager", "vertical_pager",
    )
    private val TIKTOK_SHORT_VIDEO_CLASSES = listOf(
        "recommendfragment", "awemefeed", "foryoufragment", "followingfeedfragment",
    )
    private val TIKTOK_SHORT_VIDEO_SELECTED_LABELS = setOf(
        "for you", "following", "لك", "أتابعهم", "pour toi", "suivis",
    )
    private val TIKTOK_SHORT_VIDEO_STRUCTURAL_LABELS = setOf(
        "for you", "لك", "pour toi",
    )

    // YouTube: Shorts ONLY (Home, Search, ordinary videos, channels allowed).
    private val YOUTUBE_SHORTS_IDS = listOf(
        "reel_player_page", "reel_recycler", "reel_watch_fragment", "shorts_player",
        "shorts_pivot", "shorts_shelf", "pivot_shorts", "reel_player_overlay",
    )
    private val YOUTUBE_SHORTS_CLASSES = listOf(
        "reelplayer", "shortsactivity", "shortsfragment", "reelwatch",
    )
    private val YOUTUBE_SHORTS_LABELS = setOf(
        "shorts", "شورتس",
    )

    // Facebook: Reels ONLY (News Feed, public posts, profiles, ordinary Watch/videos allowed).
    private val FACEBOOK_REELS_IDS = listOf(
        "reels_viewer", "fb_shorts", "short_form_video", "reels_player", "reels_tab",
    )
    private val FACEBOOK_REELS_CLASSES = listOf(
        "fbshorts", "reelsviewer", "reelsfragment",
    )
    private val FACEBOOK_REELS_LABELS = setOf(
        "reels", "ريلز", "réels",
    )

    // Snapchat: Spotlight ONLY (Chats, Stories, Discover/public browsing allowed).
    private val SNAPCHAT_SPOTLIGHT_IDS = listOf(
        "spotlight", "spotlight_feed", "spotlight_player", "opera_spotlight", "spotlight_tab",
    )
    private val SNAPCHAT_SPOTLIGHT_CLASSES = listOf(
        "spotlight",
    )
    private val SNAPCHAT_SPOTLIGHT_LABELS = setOf(
        "spotlight", "أضواء",
    )

    fun findPlatform(packageName: String): SupportedPlatformSpec? =
        SUPPORTED_PLATFORMS.firstOrNull { packageName in it.packages }

    /**
     * Exposed so [PathLockAccessibilityService] knows when to invalidate a cached
     * upload/camera/picker activity class name after the user exits the upload screen.
     */
    fun isUploadOrPickerClassName(className: String): Boolean {
        val lower = className.lowercase()
        return lower.isNotEmpty() && UPLOAD_CLASS_HINTS.any { lower.contains(it) }
    }

    fun hasStrongUploadViewIds(viewIds: Set<String>): Boolean {
        if (viewIds.isEmpty()) return false
        val lowerIds = viewIds.map { it.lowercase() }
        return lowerIds.any { id -> UPLOAD_STRONG_ID_HINTS.any { hint -> id.contains(hint) } }
    }

    fun classify(ctx: ScreenClassificationContext): ClassificationResult {
        val pkg = ctx.packageName.trim()
        if (pkg.isEmpty()) {
            return ClassificationResult(LockDecision.ALLOW_UNKNOWN_SAFE, reason = "Empty package name.")
        }

        // 1. Always preserve emergency, dialer, Settings, PATH, and messaging system apps.
        if (pkg in PathConstants.EMERGENCY_WHITELIST_PACKAGES || pkg == "com.google.android.apps.messaging") {
            return ClassificationResult(
                decision = LockDecision.ALLOW_WHITELISTED,
                reason = "Whitelisted essential or emergency package.",
            )
        }

        // 2. Ignore non-supported apps completely (including system gallery/file pickers & Messenger).
        val platform = findPlatform(pkg)
            ?: return ClassificationResult(
                decision = LockDecision.ALLOW_UNMANAGED,
                reason = "Not a supported social media platform.",
            )

        val lowerClass = ctx.className.lowercase()
        val lowerIds = ctx.viewIds.map { it.lowercase() }
        val lowerSelected = ctx.selectedLabels.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()
        val lowerStructural = ctx.structuralLabels.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()

        // 3. Preserve private messages / DMs / chat threads / media shared inside DMs from ANY sender.
        if (matchesCommunication(lowerClass, lowerIds, lowerSelected, lowerStructural, ctx.isEditableFocused)) {
            return ClassificationResult(
                decision = LockDecision.ALLOW_COMMUNICATION,
                platformId = platform.id,
                platformName = platform.name,
                category = "private_messages",
                reason = "Private messaging, inbox, or active reply screen detected — kept available.",
            )
        }

        // 4. Evaluate whether the CURRENT window clearly matches a genuine upload/camera/gallery/composer screen.
        val hasCurrentUploadClass = ctx.isClassFromCurrentEvent && isUploadOrPickerClassName(lowerClass)
        val hasUploadIds = hasStrongUploadViewIds(ctx.viewIds)
        val hasUploadTabSelected = lowerSelected.any { it in UPLOAD_SELECTED_TAB_LABELS }
        val isGenuineUploadScreen = hasCurrentUploadClass || hasUploadIds || hasUploadTabSelected

        if (isGenuineUploadScreen) {
            return ClassificationResult(
                decision = LockDecision.ALLOW_UPLOAD,
                platformId = platform.id,
                platformName = platform.name,
                category = "upload_or_camera",
                reason = "Camera, gallery, composer, or upload screen detected — kept available without disabling PATH LOCK.",
            )
        }

        // 5. Evaluate platform-specific SHORT-FORM VIDEO FEED rules ONLY.
        // Note: A stale cached upload class (isClassFromCurrentEvent == false) MUST NOT suppress blocking
        // once the user returns to Reels, Shorts, For You, Following, or Spotlight!
        val blockCategory = when (platform.id) {
            "instagram" -> matchShortVideoBlock(
                lowerClass = if (ctx.isClassFromCurrentEvent) lowerClass else "",
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                blockClasses = INSTAGRAM_REELS_CLASSES,
                blockIds = INSTAGRAM_REELS_IDS,
                selectedLabels = INSTAGRAM_REELS_LABELS,
                structuralLabels = INSTAGRAM_REELS_LABELS,
                category = "reels",
            )
            "tiktok" -> matchTikTokShortVideoBlock(
                lowerClass = if (ctx.isClassFromCurrentEvent) lowerClass else "",
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
            )
            "youtube" -> matchShortVideoBlock(
                lowerClass = if (ctx.isClassFromCurrentEvent) lowerClass else "",
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                blockClasses = YOUTUBE_SHORTS_CLASSES,
                blockIds = YOUTUBE_SHORTS_IDS,
                selectedLabels = YOUTUBE_SHORTS_LABELS,
                structuralLabels = YOUTUBE_SHORTS_LABELS,
                category = "shorts",
            )
            "facebook" -> matchShortVideoBlock(
                lowerClass = if (ctx.isClassFromCurrentEvent) lowerClass else "",
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                blockClasses = FACEBOOK_REELS_CLASSES,
                blockIds = FACEBOOK_REELS_IDS,
                selectedLabels = FACEBOOK_REELS_LABELS,
                structuralLabels = FACEBOOK_REELS_LABELS,
                category = "reels",
            )
            "snapchat" -> matchShortVideoBlock(
                lowerClass = if (ctx.isClassFromCurrentEvent) lowerClass else "",
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                blockClasses = SNAPCHAT_SPOTLIGHT_CLASSES,
                blockIds = SNAPCHAT_SPOTLIGHT_IDS,
                selectedLabels = SNAPCHAT_SPOTLIGHT_LABELS,
                structuralLabels = SNAPCHAT_SPOTLIGHT_LABELS,
                category = "spotlight",
            )
            else -> null
        }

        if (blockCategory != null) {
            return ClassificationResult(
                decision = LockDecision.BLOCK_DISTRACTION,
                platformId = platform.id,
                platformName = platform.name,
                category = blockCategory,
                reason = "Short-form video feed detected on ${platform.name} ($blockCategory).",
            )
        }

        // 6. Fail-open: public feeds, Explore, Home, Search, ordinary videos, profiles, and ambiguous screens are allowed.
        return ClassificationResult(
            decision = LockDecision.ALLOW_UNKNOWN_SAFE,
            platformId = platform.id,
            platformName = platform.name,
            reason = "Not a restricted short-form video feed; allowed.",
        )
    }

    private fun matchesCommunication(
        lowerClass: String,
        lowerIds: List<String>,
        lowerSelected: Set<String>,
        lowerStructural: Set<String>,
        isEditableFocused: Boolean,
    ): Boolean {
        if (GENERIC_DM_CLASS_HINTS.any { lowerClass.contains(it) }) return true
        if (lowerIds.any { id -> GENERIC_DM_ID_HINTS.any { hint -> id.contains(hint) } }) return true
        if (lowerSelected.any { it in GENERIC_DM_SELECTED_LABELS }) return true
        if (lowerStructural.any { it in GENERIC_DM_STRONG_STRUCTURAL_LABELS }) return true
        // Active typing inside an editable field (e.g., DM reply or upload caption) stays allowed.
        if (isEditableFocused) return true
        return false
    }

    private fun matchShortVideoBlock(
        lowerClass: String,
        lowerIds: List<String>,
        lowerSelected: Set<String>,
        lowerStructural: Set<String>,
        blockClasses: List<String>,
        blockIds: List<String>,
        selectedLabels: Set<String>,
        structuralLabels: Set<String>,
        category: String,
    ): String? {
        if (lowerSelected.any { it in selectedLabels }) return category
        if (lowerIds.any { id -> blockIds.any { hint -> id.contains(hint) } }) return category
        if (lowerClass.isNotEmpty() && blockClasses.any { lowerClass.contains(it) }) return category
        if (lowerStructural.any { it in structuralLabels }) return category
        return null
    }

    private fun matchTikTokShortVideoBlock(
        lowerClass: String,
        lowerIds: List<String>,
        lowerSelected: Set<String>,
        lowerStructural: Set<String>,
    ): String? {
        // Explicit For You / Following tab selected.
        val selectedHit = lowerSelected.firstOrNull { it in TIKTOK_SHORT_VIDEO_SELECTED_LABELS }
        if (selectedHit != null) {
            return if (selectedHit in setOf("following", "أتابعهم", "suivis")) "following_feed" else "for_you_feed"
        }

        // Explicit short-video feed container/player view ID.
        val idHit = lowerIds.firstOrNull { id -> TIKTOK_SHORT_VIDEO_IDS.any { hint -> id.contains(hint) } }
        if (idHit != null) {
            return if (idHit.contains("following")) "following_feed" else "for_you_feed"
        }

        // Dedicated short-video fragment/feed class ONLY (never broad MainActivity/DetailActivity!).
        if (lowerClass.isNotEmpty() && TIKTOK_SHORT_VIDEO_CLASSES.any { lowerClass.contains(it) }) {
            return if (lowerClass.contains("following")) "following_feed" else "for_you_feed"
        }

        // Structural "For You" label only when not clearly on Profile/Inbox/Search/Settings.
        val nonFeedSelected = lowerSelected.any {
            it in setOf(
                "profile", "me", "inbox", "messages", "explore", "shop", "friends",
                "search", "create", "upload", "+", "الملف الشخصي", "صندوق الوارد",
                "profil", "boîte de réception",
            )
        }
        val profileCue = lowerStructural.any {
            it in setOf("edit profile", "followers", "likes", "inbox", "direct messages", "messages", "add friends")
        }
        if (!nonFeedSelected && !profileCue && lowerStructural.any { it in TIKTOK_SHORT_VIDEO_STRUCTURAL_LABELS }) {
            return "for_you_feed"
        }

        return null
    }
}
