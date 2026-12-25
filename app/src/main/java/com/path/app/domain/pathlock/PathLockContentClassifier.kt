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

/**
 * Privacy-minimal snapshot of a single user tap (`TYPE_VIEW_CLICKED`) inside a supported app.
 * Contains ONLY structural resource ID suffixes and short non-editable UI button/tab labels
 * from the clicked control itself (never chat message bodies, passwords, or arbitrary text).
 */
data class NavigationClickContext(
    val packageName: String,
    val clickedViewIds: Set<String> = emptySet(),
    val clickedLabels: Set<String> = emptySet(),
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

    // Note: Excludes share/send buttons ("direct_share", "send_button", "btn_send") that appear
    // right on Reels/Shorts/TikTok viewers and would otherwise falsely bypass enforcement.
    private val GENERIC_DM_ID_HINTS = listOf(
        "direct_thread", "direct_inbox", "direct_message", "row_thread", "thread_container",
        "message_list", "message_composer", "composer_edit_text", "chat_input", "dm_input",
        "inbox_list", "conversation_list", "reply_bar",
        "row_inbox", "direct_visual", "media_viewer_from_direct",
        "shared_media_viewer", "im_chat", "chat_message", "chat_recycler", "chat_feed",
        "direct_reply", "msg_input", "message_send", "chat_header", "action_bar_direct",
        "thread_title",
    )

    private val GENERIC_DM_SELECTED_LABELS = setOf(
        "direct", "messages", "message", "messenger", "inbox", "chat", "chats",
        "conversations", "dm", "dms", "direct messages",
        "الرسائل", "محادثة", "دردشة", "صندوق الوارد",
        "messages directs", "conversation", "discuter", "boîte de réception",
    )

    // Note: Excludes bare always-visible bottom-bar tab labels ("inbox", "messages", "chats",
    // "conversations", "الرسائل", "محادثة", "دردشة", "messages directs") because TikTok shows
    // "Inbox" on For You/Following and Snapchat shows "Chat" on Spotlight.
    private val GENERIC_DM_STRONG_STRUCTURAL_LABELS = setOf(
        "direct messages", "type a message", "write a message", "send a chat",
        "message...", "new message", "search chats", "no messages yet",
        "اكتب رسالة", "إرسال رسالة", "écrire un message",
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

    // Instagram: Reels ONLY (Home, Explore, Search, Stories, posts, profiles, DMs allowed).
    // Strictly viewer-only IDs — excludes bottom-bar tab IDs (clips_tab/reels_tab), Search/Explore
    // grid tiles/overlays (clips_item_, clips_overlay, clips_video_container, clips_thumbnail),
    // and Stories IDs (reel_viewer) so Search/Explore/Home/Stories/Profile never false-positive.
    private val INSTAGRAM_REELS_IDS = listOf(
        "clips_viewer", "clips_swipe_refresh", "reels_viewer",
        "reels_player", "clips_ufi_", "clips_scrubber",
        "clips_action_bar", "clips_video_player", "clips_viewer_video_container",
    )
    // Secondary Reels viewer metadata IDs: may only trigger a block when >= 2 co-occur AND
    // NO Search/Explore chrome or grid/thumbnail IDs are present on the screen.
    private val INSTAGRAM_REELS_SECONDARY_VIEWER_IDS = listOf(
        "clips_audio_attribution", "clips_music_label", "clips_author_",
        "clips_caption", "clips_media_info", "clips_cta", "clips_remix",
    )
    private val INSTAGRAM_REELS_CLASSES = listOf(
        "clipsviewer", "reelsviewer", "clipsfragment", "reelsfragment",
        "clipsswipe", "reelsactivity", "clipsvideo", "clipsreelactivity",
        "reelsplayeractivity",
    )
    private val INSTAGRAM_REELS_LABELS = setOf(
        "reels", "الريلز", "ريلز", "réels",
    )

    // TikTok: For You, Following, and vertical short-video viewers (including opened from Search/Profile).
    private val TIKTOK_SHORT_VIDEO_IDS = listOf(
        "for_you", "foryou", "recommend_feed", "following_feed", "aweme_feed",
        "feed_viewpager", "vertical_pager", "feed_recommend",
        "feed_following", "video_view_pager", "detail_feed_pager", "tt_feed_pager",
        "feed_vertical_pager", "aweme_video_player", "player_view_pager",
        "aweme_detail", "video_detail_pager", "feed_detail_pager",
        "search_video_pager", "search_video_viewer", "short_video_player",
        "video_vertical_pager", "aweme_view_pager",
    )
    private val TIKTOK_SHORT_VIDEO_CLASSES = listOf(
        "recommendfragment", "awemefeed", "foryoufragment", "followingfeedfragment",
        "feedrecommend", "feedfollowing", "homefeedfragment", "commonfeedfragment",
        "awemedetail", "detailfeed", "searchvideofeed", "searchdetailvideo",
        "videodetailfragment", "videofeedfragment",
    )
    private val TIKTOK_SHORT_VIDEO_SELECTED_LABELS = setOf(
        "for you", "following", "لك", "أتابعهم", "pour toi", "suivis",
    )
    private val TIKTOK_SHORT_VIDEO_STRUCTURAL_LABELS = setOf(
        "for you", "لك", "pour toi",
    )

    // YouTube: Shorts ONLY (Home, Search, ordinary videos, channels allowed).
    // Excludes bottom-bar pivot, Search shelves, and thumbnail badges (reel_player_badge,
    // shorts_container, reel_pivot_button) so Home/Search/watch pages stay allowed.
    private val YOUTUBE_SHORTS_IDS = listOf(
        "reel_player_page", "reel_recycler", "reel_watch_fragment", "shorts_player",
        "reel_player_overlay", "reel_watch_player", "reel_player_underlay",
        "reel_player_header", "reel_channel_bar", "reel_progress_bar",
        "reel_dyn_like", "reel_dyn_comment", "reel_dyn_share", "reel_vod_link",
        "reel_player_footer", "reel_remix_button", "reel_sequence_controller",
        "reel_engagement_panel", "shorts_player_view", "shorts_overlay",
    )
    private val YOUTUBE_SHORTS_CLASSES = listOf(
        "reelplayer", "shortsactivity", "shortsfragment", "reelwatch",
        "shortsplayer", "reelviewer", "reelsequence", "shortsplayeractivity",
        "reelplayeractivity",
    )
    private val YOUTUBE_SHORTS_LABELS = setOf(
        "shorts", "شورتس",
    )

    // Facebook: Reels ONLY (News Feed, Search, public posts, profiles, ordinary Watch/videos allowed).
    // Excludes bottom/top tab ID (reels_tab) and shelf/card/grid IDs (filtered via isShelfOrGridId).
    private val FACEBOOK_REELS_IDS = listOf(
        "reels_viewer", "fb_shorts", "short_form_video", "reels_player",
        "fb_shorts_viewer", "fb_shorts_video", "fb_short_form_video",
        "reels_video_container", "reels_pager", "reels_action_bar",
        "reels_surface", "fb_shorts_container", "fb_shorts_player",
        "reels_view_pager", "reels_swipe", "fb_reel_viewer",
        "short_form_video_player",
    )
    private val FACEBOOK_REELS_CLASSES = listOf(
        "fbshorts", "reelsviewer", "reelsfragment", "reelsactivity",
        "shortformvideo", "fbshortsviewer", "fbshortsactivity", "reelsplayeractivity",
    )
    private val FACEBOOK_REELS_LABELS = setOf(
        "reels", "ريلز", "الريلز", "réels",
    )

    // Snapchat: Spotlight ONLY (Chats, Stories, Discover/public browsing, Search allowed).
    // Uses viewer/feed-specific IDs — excludes tiles/overlays/containers that appear in Search/Discover.
    private val SNAPCHAT_SPOTLIGHT_IDS = listOf(
        "spotlight_feed", "spotlight_player", "opera_spotlight", "spotlight_viewer",
        "spotlight_opera", "spotlight_action_bar", "spotlight_fragment",
        "spotlight_page", "spotlight_view_pager", "spotlight_card_player",
        "spotlight_player_view", "opera_spotlight_viewer",
    )
    private val SNAPCHAT_SPOTLIGHT_CLASSES = listOf(
        "spotlight",
    )
    private val SNAPCHAT_SPOTLIGHT_LABELS = setOf(
        "spotlight", "أضواء", "منصة الأضواء",
    )

    // Explicit navigation tab/card entry view IDs evaluated ONLY on active TYPE_VIEW_CLICKED events.
    // Never added to passive screen-classification blockIds so Search/Explore/Home grids never false-positive!
    private val INSTAGRAM_REELS_CLICK_IDS = listOf(
        "clips_tab", "reels_tab", "feed_tab_reels", "tab_clips", "tab_reels", "reels_pivot",
        "clips_grid_item", "clips_thumbnail", "explore_clips_item", "reels_grid_item",
        "reels_thumbnail", "clips_card", "clips_entry",
    ) + INSTAGRAM_REELS_IDS

    private val TIKTOK_FOR_YOU_CLICK_IDS = listOf(
        "for_you_tab", "foryou_tab", "recommend_tab", "tab_for_you", "feed_recommend",
        "search_video_card", "search_video_item", "aweme_card", "video_cover_container",
    ) + TIKTOK_SHORT_VIDEO_IDS.filterNot { it.contains("following") }

    private val TIKTOK_FOLLOWING_CLICK_IDS = listOf(
        "following_tab", "tab_following", "feed_following", "following_feed",
    )

    private val YOUTUBE_SHORTS_CLICK_IDS = listOf(
        "shorts_pivot", "pivot_shorts", "shorts_tab", "tab_shorts", "reel_pivot",
        "shorts_button", "reel_item", "shorts_shelf_item", "shorts_lockup", "reel_shelf_item",
    ) + YOUTUBE_SHORTS_IDS

    private val FACEBOOK_REELS_CLICK_IDS = listOf(
        "reels_tab", "fb_shorts_tab", "tab_reels", "reels_pivot", "reels_button",
        "reels_grid_item", "reels_card", "fb_shorts_card", "fb_shorts_item", "reels_thumbnail",
    ) + FACEBOOK_REELS_IDS

    private val SNAPCHAT_SPOTLIGHT_CLICK_IDS = listOf(
        "spotlight_tab", "tab_spotlight", "ngs_spotlight_icon_container",
        "spotlight_icon", "spotlight_button", "spotlight_card",
        "spotlight_tile", "spotlight_item", "spotlight_thumbnail",
    ) + SNAPCHAT_SPOTLIGHT_IDS

    // Creation / upload / share / remix labels — clicking these stays allowed even if they mention Reels/Shorts/Spotlight.
    private val CREATION_OR_SHARE_LABEL_HINTS = listOf(
        "create", "new reel", "new short", "upload", "post to", "share to",
        "add to", "submit to", "remix", "record", "edit reel", "edit short",
        "save", "download", "draft", "إنشاء", "رفع", "تحميل", "نشر", "مشاركة",
        "créer", "publier", "téléverser", "partager",
    )

    // Selected tabs indicating the user is on a normal browsing/communication/profile surface.
    private val NON_SHORT_VIDEO_SELECTED_LABELS = setOf(
        "home", "explore", "search", "search and explore", "search & explore",
        "search youtube", "search instagram", "search facebook", "search tiktok", "search snapchat",
        "find", "profile", "me", "subscriptions", "library", "you",
        "stories", "discover", "map", "watch", "video", "friends", "shop", "notifications",
        "top", "accounts", "tags", "places", "audio", "channels", "groups", "pages", "posts", "people", "photos",
        "الرئيسية", "استكشاف", "بحث", "بحث واستكشاف", "بحث واستكشف", "الملف الشخصي", "الاشتراكات", "القصص",
        "accueil", "explorer", "rechercher", "recherche", "profil", "abonnements", "vidéo",
    )

    // Search/Explore page structural cues — used to prevent Search pages, filter chips,
    // and inline grid/shelf previews from triggering false-positive blocks.
    private val SEARCH_PAGE_ID_HINTS = listOf(
        "action_bar_search_edit_text", "search_edit_text", "search_bar", "search_box",
        "search_input", "search_keyword", "et_search_kw", "search_results",
        "search_result_list", "explore_grid", "search_grid", "search_recycler",
        "search_typeahead", "search_suggestions", "row_search_keyword", "search_tab_pager",
        "search_container", "search_history", "search_header", "search_query",
        "search_empty", "serp_",
    )

    private val SEARCH_PAGE_CLASS_HINTS = listOf(
        "searchactivity", "searchfragment", "searchresults", "explorefragment",
        "exploreactivity", "searchpage", "searchdiscover", "typeahead", "serpfragment",
    )

    private val SEARCH_TAB_LABELS = setOf(
        "search", "search and explore", "search & explore", "explore", "discover",
        "search youtube", "search instagram", "search facebook", "search tiktok", "search snapchat",
        "find", "recherche", "rechercher", "explorer",
        "بحث", "استكشاف", "بحث واستكشاف", "بحث واستكشف",
    )

    private val SAFE_SEARCH_NAV_CLICK_IDS = listOf(
        "search_tab", "tab_search", "feed_tab_search", "action_bar_search_edit_text",
        "search_edit_text", "search_bar", "search_box", "search_input",
        "search_button", "search_btn", "search_icon", "menu_search", "menu_item_search",
        "search_pivot", "pivot_search", "ngs_search_icon_container", "search_query",
        "search_keyword", "et_search_kw", "search_action_bar",
        "explore_tab", "tab_explore", "discover_tab", "tab_discover",
    )

    private val RESTRICTED_CLICK_ID_GUARD_TOKENS = listOf(
        "reel", "clip", "short", "spotlight", "for_you", "foryou", "following",
        "video_card", "video_item", "video_pager", "video_viewer", "aweme",
    )

    private val EXPLORE_GRID_OR_THUMBNAIL_IDS = listOf(
        "explore_grid", "clips_thumbnail", "reels_thumbnail",
        "clips_grid_item", "reels_grid_item", "clips_item_", "reels_card",
        "fb_shorts_card", "fb_shorts_shelf", "shorts_shelf", "shorts_lockup",
        "spotlight_card", "spotlight_tile",
    )

    // Passive ID suffixes denoting non-viewer shelves, cards, thumbnails, badges, or grid rows.
    private val NON_VIEWER_ID_TOKENS = listOf(
        "_shelf", "_thumbnail", "_grid", "_card", "_unit", "_badge", "_icon", "_lockup", "_preview",
    )

    private val VIEWER_ID_OVERRIDE_TOKENS = listOf(
        "_viewer", "_player", "_pager", "_feed",
    )

    private val TIKTOK_PROFILE_CUE_LABELS = setOf(
        "edit profile", "followers", "likes", "add friends", "share profile",
        "تعديل الملف الشخصي", "متابعون", "modifier le profil", "abonnés",
    )

    fun findPlatform(packageName: String): SupportedPlatformSpec? =
        SUPPORTED_PLATFORMS.firstOrNull { packageName in it.packages }

    // Regex to strip common Android TalkBack/tab accessibility suffixes (e.g., "Reels, tab 4 of 5",
    // "Shorts, selected", "Shorts, button", "For You, tab", "Spotlight, tab 5 of 5", "Inbox, 3 new notifications").
    private val TAB_SUFFIX_REGEX = Regex(
        """(?:\s*[,•·|-]?\s*(?:tab(?:\s+\d+\s+of\s+\d+)?|\d+\s+of\s+\d+|selected|active|unselected|not selected|button|bouton|زر|onglet(?:\s+\d+\s+sur\s+\d+)?|sélectionné|علامة\s*تبويب|محدد|مفعّل|unread|non\s+lus?|\d+\s+new(?:\s+(?:notifications?|messages?|alerts?|videos?|posts?|reels?|shorts?|snaps?))?))\s*$""",
        RegexOption.IGNORE_CASE,
    )

    fun normalizeTabLabel(raw: String): String {
        var value = raw.trim().lowercase().replace(Regex("\\s+"), " ")
        if (value.isEmpty()) return ""
        repeat(3) {
            val stripped = TAB_SUFFIX_REGEX.replace(value, "").trim().trimEnd(',', '•', '·', '|', '-', '،')
            if (stripped == value) return value
            value = stripped
        }
        return value
    }

    /**
     * Checks an Android 11+ AccessibilityNodeInfo.stateDescription string for explicit
     * selected state cues without reading message/body content.
     */
    fun isSelectedStateDescription(stateDescription: String?): Boolean {
        if (stateDescription.isNullOrBlank()) return false
        val lower = stateDescription.trim().lowercase()
        if (lower.contains("not selected") || lower.contains("unselected") ||
            lower.contains("non sélectionné") || lower.contains("غير محدد")
        ) {
            return false
        }
        return lower == "selected" ||
            lower.contains("selected") ||
            lower.contains("sélectionné") ||
            lower.contains("محدد") ||
            lower.contains("مفعّل")
    }

    fun isCommunicationClassName(className: String): Boolean {
        val lower = className.lowercase()
        return lower.isNotEmpty() && GENERIC_DM_CLASS_HINTS.any { lower.contains(it) }
    }

    fun hasStrongCommunicationViewIds(viewIds: Set<String>): Boolean {
        if (viewIds.isEmpty()) return false
        val lowerIds = viewIds.map { it.lowercase() }
        return lowerIds.any { id -> GENERIC_DM_ID_HINTS.any { hint -> id.contains(hint) } }
    }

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
        val lowerSelected = ctx.selectedLabels.map { normalizeTabLabel(it) }.filter { it.isNotEmpty() }.toSet()
        val lowerStructural = ctx.structuralLabels.map { normalizeTabLabel(it) }.filter { it.isNotEmpty() }.toSet()

        // 3. Preserve private messages / DMs / chat threads / media shared inside DMs from ANY sender.
        // Only trust className when it came from the current window transition (isClassFromCurrentEvent),
        // so returning from DMs to Reels/Shorts/For You/Spotlight via tab switch never stays bypassed.
        val currentWindowClass = if (ctx.isClassFromCurrentEvent) lowerClass else ""
        if (matchesCommunication(currentWindowClass, lowerIds, lowerSelected, lowerStructural, ctx.isEditableFocused)) {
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
        val hasSearchChrome = hasSearchPageChrome(currentWindowClass, lowerIds)
        val hasGridOrThumbnailIds = lowerIds.any { id -> EXPLORE_GRID_OR_THUMBNAIL_IDS.any { hint -> id.contains(hint) } }
        val blockCategory = when (platform.id) {
            "instagram" -> matchInstagramReelsBlock(
                lowerClass = currentWindowClass,
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                hasSearchChrome = hasSearchChrome,
                hasGridOrThumbnailIds = hasGridOrThumbnailIds,
            )
            "tiktok" -> matchTikTokShortVideoBlock(
                lowerClass = currentWindowClass,
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                hasSearchChrome = hasSearchChrome,
            )
            "youtube" -> matchShortVideoBlock(
                lowerClass = currentWindowClass,
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                blockClasses = YOUTUBE_SHORTS_CLASSES,
                blockIds = YOUTUBE_SHORTS_IDS,
                selectedLabels = YOUTUBE_SHORTS_LABELS,
                structuralLabels = YOUTUBE_SHORTS_LABELS,
                category = "shorts",
                hasSearchChrome = hasSearchChrome,
            )
            "facebook" -> matchShortVideoBlock(
                lowerClass = currentWindowClass,
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                blockClasses = FACEBOOK_REELS_CLASSES,
                blockIds = FACEBOOK_REELS_IDS,
                selectedLabels = FACEBOOK_REELS_LABELS,
                structuralLabels = FACEBOOK_REELS_LABELS,
                category = "reels",
                hasSearchChrome = hasSearchChrome,
            )
            "snapchat" -> matchShortVideoBlock(
                lowerClass = currentWindowClass,
                lowerIds = lowerIds,
                lowerSelected = lowerSelected,
                lowerStructural = lowerStructural,
                blockClasses = SNAPCHAT_SPOTLIGHT_CLASSES,
                blockIds = SNAPCHAT_SPOTLIGHT_IDS,
                selectedLabels = SNAPCHAT_SPOTLIGHT_LABELS,
                structuralLabels = SNAPCHAT_SPOTLIGHT_LABELS,
                category = "spotlight",
                hasSearchChrome = hasSearchChrome,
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

    /**
     * Evaluates an active `TYPE_VIEW_CLICKED` event to catch restricted short-form video
     * navigation taps BEFORE the target feed finishes loading/rendering (Social Lite-style).
     *
     * Returns `null` when the tap is NOT a confident restricted navigation click (so the caller
     * falls through to passive screen classification via [classify]).
     *
     * Safety invariants:
     * - Never blocks creation/upload/share/remix clicks or mode switches inside camera/upload screens.
     * - Never blocks TikTok Profile "Following" counter clicks.
     * - Inside an active DM/chat thread, ignores label text matches (so tapping a message bubble
     *   saying "Reels" or "Spotlight" stays allowed) and only reacts to explicit nav tab view IDs.
     */
    fun classifyNavigationClick(
        click: NavigationClickContext,
        currentScreen: ScreenClassificationContext,
    ): ClassificationResult? {
        val pkg = click.packageName.trim()
        if (pkg.isEmpty() || pkg in PathConstants.EMERGENCY_WHITELIST_PACKAGES) return null
        val platform = findPlatform(pkg) ?: return null
        if (click.clickedViewIds.isEmpty() && click.clickedLabels.isEmpty()) return null

        val currentClass = if (currentScreen.isClassFromCurrentEvent) currentScreen.className.lowercase() else ""
        val currentSelected = currentScreen.selectedLabels.map { normalizeTabLabel(it) }.filter { it.isNotEmpty() }.toSet()
        val currentStructural = currentScreen.structuralLabels.map { normalizeTabLabel(it) }.filter { it.isNotEmpty() }.toSet()

        // 1. Inside camera/gallery/upload/composer screens, mode switches ("Reels"/"Shorts"/"Spotlight")
        // are for creating/uploading user content — keep them allowed.
        val inUploadScreen =
            (currentScreen.isClassFromCurrentEvent && isUploadOrPickerClassName(currentClass)) ||
                hasStrongUploadViewIds(currentScreen.viewIds) ||
                currentSelected.any { it in UPLOAD_SELECTED_TAB_LABELS }
        if (inUploadScreen) return null

        // 2. If user is typing inside an editable field, never interrupt.
        if (currentScreen.isEditableFocused) return null

        val lowerClickIds = click.clickedViewIds.map { it.lowercase() }
        val rawClickLabels = click.clickedLabels.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        val normalizedClickLabels = rawClickLabels.map { normalizeTabLabel(it) }.filter { it.isNotEmpty() }.toSet()

        // 3. Always allow explicit Search / Explore / Discover navigation button taps.
        if (isSafeSearchNavigationClick(click)) return null

        // 4. Always allow creation, publishing, sharing, remixing, or saving actions.
        val isCreationOrShareAction = rawClickLabels.any { label ->
            CREATION_OR_SHARE_LABEL_HINTS.any { hint -> label.contains(hint) }
        }
        if (isCreationOrShareAction) return null

        // 4. Inside an active DM/chat thread (NOT merely sitting on an Inbox/Chat tab with bottom nav),
        // ignore label matches so tapping a shared message/video stays allowed; only explicit nav tab IDs block.
        val inActiveDmThread =
            isCommunicationClassName(currentClass) ||
                hasStrongCommunicationViewIds(currentScreen.viewIds) ||
                currentStructural.any { it in GENERIC_DM_STRONG_STRUCTURAL_LABELS }
        val allowLabelMatch = !inActiveDmThread

        val blockedCategory: String? = when (platform.id) {
            "instagram" -> {
                when {
                    lowerClickIds.any { id -> INSTAGRAM_REELS_CLICK_IDS.any { hint -> id.contains(hint) } } -> "reels"
                    allowLabelMatch && normalizedClickLabels.any { it in INSTAGRAM_REELS_LABELS } -> "reels"
                    allowLabelMatch && rawClickLabels.any { isReelEntryLabel(it) } -> "reels"
                    else -> null
                }
            }
            "tiktok" -> {
                val onProfile = currentSelected.any { it in setOf("profile", "me", "الملف الشخصي", "profil") } ||
                    currentStructural.any { it in TIKTOK_PROFILE_CUE_LABELS }
                when {
                    lowerClickIds.any { id -> TIKTOK_FOR_YOU_CLICK_IDS.any { hint -> id.contains(hint) } } -> "for_you_feed"
                    lowerClickIds.any { id -> TIKTOK_FOLLOWING_CLICK_IDS.any { hint -> id.contains(hint) } } -> "following_feed"
                    allowLabelMatch && normalizedClickLabels.any { it in setOf("for you", "لك", "pour toi") } -> "for_you_feed"
                    allowLabelMatch && !onProfile && normalizedClickLabels.any { it in setOf("following", "أتابعهم", "suivis") } -> "following_feed"
                    else -> null
                }
            }
            "youtube" -> {
                when {
                    lowerClickIds.any { id -> YOUTUBE_SHORTS_CLICK_IDS.any { hint -> id.contains(hint) } } -> "shorts"
                    allowLabelMatch && normalizedClickLabels.any { it in YOUTUBE_SHORTS_LABELS } -> "shorts"
                    allowLabelMatch && rawClickLabels.any { isYouTubeShortEntryLabel(it) } -> "shorts"
                    else -> null
                }
            }
            "facebook" -> {
                when {
                    lowerClickIds.any { id -> FACEBOOK_REELS_CLICK_IDS.any { hint -> id.contains(hint) } } -> "reels"
                    allowLabelMatch && normalizedClickLabels.any { it in FACEBOOK_REELS_LABELS } -> "reels"
                    allowLabelMatch && rawClickLabels.any { isReelEntryLabel(it) } -> "reels"
                    else -> null
                }
            }
            "snapchat" -> {
                when {
                    lowerClickIds.any { id -> SNAPCHAT_SPOTLIGHT_CLICK_IDS.any { hint -> id.contains(hint) } } -> "spotlight"
                    allowLabelMatch && normalizedClickLabels.any { it in SNAPCHAT_SPOTLIGHT_LABELS } -> "spotlight"
                    allowLabelMatch && rawClickLabels.any { isSpotlightEntryLabel(it) } -> "spotlight"
                    else -> null
                }
            }
            else -> null
        }

        // Extra safety: if click ID matched inside an active DM thread, verify it is strictly a nav tab ID
        // (not a shared reel player container inside the DM viewer).
        if (blockedCategory != null && inActiveDmThread) {
            val isExplicitNavTabId = lowerClickIds.any { id ->
                id.contains("tab") || id.contains("pivot") || id.contains("ngs_spotlight_icon")
            }
            if (!isExplicitNavTabId) return null
        }

        return blockedCategory?.let { category ->
            ClassificationResult(
                decision = LockDecision.BLOCK_DISTRACTION,
                platformId = platform.id,
                platformName = platform.name,
                category = category,
                reason = "Restricted short-form video navigation tapped on ${platform.name} ($category).",
            )
        }
    }

    private fun isReelEntryLabel(label: String): Boolean {
        return label.startsWith("reel by ") ||
            label.startsWith("reel from ") ||
            label.startsWith("reel at ") ||
            label.startsWith("facebook reel") ||
            label == "play reel" ||
            label == "watch reel" ||
            label == "open reel" ||
            label == "reels video" ||
            label.startsWith("ريلز من ") ||
            label.startsWith("فيديو ريلز") ||
            label.startsWith("réel de ") ||
            label.startsWith("réel par ") ||
            label == "regarder le réel" ||
            label == "voir le réel"
    }

    private fun isYouTubeShortEntryLabel(label: String): Boolean {
        return label == "play short" ||
            label == "watch short" ||
            label == "open short" ||
            label == "shorts video" ||
            label.startsWith("short by ") ||
            label.endsWith("- play short") ||
            label.endsWith(", play short") ||
            label.endsWith("· play short") ||
            label.startsWith("فيديو شورتس") ||
            label == "regarder le short"
    }

    private fun isSpotlightEntryLabel(label: String): Boolean {
        return label.startsWith("spotlight by ") ||
            label.startsWith("spotlight snap") ||
            label == "watch spotlight" ||
            label == "play spotlight" ||
            label == "open spotlight" ||
            label.startsWith("أضواء من ")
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

    /**
     * Returns true when a `TYPE_VIEW_CLICKED` event represents tapping a Search / Explore / Discover
     * navigation tab, icon, or search bar itself (never a restricted Reels/Shorts/Spotlight/video card).
     */
    fun isSafeSearchNavigationClick(click: NavigationClickContext): Boolean {
        val pkg = click.packageName.trim()
        if (pkg.isEmpty() || findPlatform(pkg) == null) return false
        val lowerIds = click.clickedViewIds.map { it.lowercase() }
        val normalizedLabels = click.clickedLabels
            .map { normalizeTabLabel(it) }
            .filter { it.isNotEmpty() }
            .toSet()

        if (lowerIds.any { id -> RESTRICTED_CLICK_ID_GUARD_TOKENS.any { token -> id.contains(token) } }) {
            return false
        }
        if (normalizedLabels.any { label ->
                label in INSTAGRAM_REELS_LABELS ||
                    label in YOUTUBE_SHORTS_LABELS ||
                    label in SNAPCHAT_SPOTLIGHT_LABELS ||
                    label in TIKTOK_SHORT_VIDEO_SELECTED_LABELS ||
                    isReelEntryLabel(label) ||
                    isYouTubeShortEntryLabel(label) ||
                    isSpotlightEntryLabel(label)
            }
        ) {
            return false
        }

        val matchesSearchId = lowerIds.any { id ->
            SAFE_SEARCH_NAV_CLICK_IDS.any { hint -> id == hint || id.endsWith("_$hint") || id.contains(hint) }
        }
        val matchesSearchLabel = normalizedLabels.any { it in SEARCH_TAB_LABELS }
        return matchesSearchId || matchesSearchLabel
    }

    private fun hasSearchPageChrome(lowerClass: String, lowerIds: List<String>): Boolean {
        if (lowerClass.isNotEmpty() && SEARCH_PAGE_CLASS_HINTS.any { lowerClass.contains(it) }) return true
        return lowerIds.any { id -> SEARCH_PAGE_ID_HINTS.any { hint -> id.contains(hint) } }
    }

    private fun isNonViewerShelfOrGridId(id: String): Boolean {
        if (VIEWER_ID_OVERRIDE_TOKENS.any { id.contains(it) }) return false
        return NON_VIEWER_ID_TOKENS.any { id.contains(it) }
    }

    private fun matchInstagramReelsBlock(
        lowerClass: String,
        lowerIds: List<String>,
        lowerSelected: Set<String>,
        lowerStructural: Set<String>,
        hasSearchChrome: Boolean,
        hasGridOrThumbnailIds: Boolean,
    ): String? {
        val baseHit = matchShortVideoBlock(
            lowerClass = lowerClass,
            lowerIds = lowerIds,
            lowerSelected = lowerSelected,
            lowerStructural = lowerStructural,
            blockClasses = INSTAGRAM_REELS_CLASSES,
            blockIds = INSTAGRAM_REELS_IDS,
            selectedLabels = INSTAGRAM_REELS_LABELS,
            structuralLabels = INSTAGRAM_REELS_LABELS,
            category = "reels",
            hasSearchChrome = hasSearchChrome,
        )
        if (baseHit != null) return baseHit

        // Secondary Reels viewer metadata cues (e.g., audio attribution + caption) ONLY block
        // when there is NO Search/Explore chrome and NO grid/thumbnail IDs on the screen.
        if (!hasSearchChrome && !hasGridOrThumbnailIds) {
            val matchedSecondary = INSTAGRAM_REELS_SECONDARY_VIEWER_IDS.count { hint ->
                lowerIds.any { id -> !isNonViewerShelfOrGridId(id) && id.contains(hint) }
            }
            if (matchedSecondary >= 2) return "reels"
        }
        return null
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
        hasSearchChrome: Boolean = false,
    ): String? {
        if (lowerSelected.any { it in selectedLabels }) return category
        if (
            lowerClass.isNotEmpty() &&
            !lowerClass.contains("spotlighttab") &&
            blockClasses.any { lowerClass.contains(it) }
        ) {
            return category
        }
        // On a Search / Explore / Search-results page, do NOT treat passive preview/shelf IDs
        // or filter-chip structural labels as a restricted full-screen viewer.
        if (hasSearchChrome) return null

        val viewerIds = lowerIds.filterNot { isNonViewerShelfOrGridId(it) }
        if (viewerIds.any { id -> blockIds.any { hint -> id.contains(hint) } }) return category

        val nonFeedSelected = lowerSelected.any { it in NON_SHORT_VIDEO_SELECTED_LABELS }
        val hasCompetingNavTabs = lowerSelected.isEmpty() && lowerStructural.any { it in NON_SHORT_VIDEO_SELECTED_LABELS }
        if (!nonFeedSelected && !hasCompetingNavTabs && lowerStructural.any { it in structuralLabels }) {
            return category
        }
        return null
    }

    private fun matchTikTokShortVideoBlock(
        lowerClass: String,
        lowerIds: List<String>,
        lowerSelected: Set<String>,
        lowerStructural: Set<String>,
        hasSearchChrome: Boolean = false,
    ): String? {
        // Explicit For You / Following tab selected.
        val selectedHit = lowerSelected.firstOrNull { it in TIKTOK_SHORT_VIDEO_SELECTED_LABELS }
        if (selectedHit != null) {
            return if (selectedHit in setOf("following", "أتابعهم", "suivis")) "following_feed" else "for_you_feed"
        }

        // Dedicated short-video fragment/feed class ONLY (never broad MainActivity/DetailActivity!).
        if (lowerClass.isNotEmpty() && TIKTOK_SHORT_VIDEO_CLASSES.any { lowerClass.contains(it) }) {
            return if (lowerClass.contains("following")) "following_feed" else "for_you_feed"
        }

        // Never classify a TikTok Search page / Search results list itself as a restricted viewer.
        if (hasSearchChrome) return null

        // Explicit short-video feed container/player view ID (excluding shelf/card/thumbnail previews).
        val viewerIds = lowerIds.filterNot { isNonViewerShelfOrGridId(it) }
        val idHit = viewerIds.firstOrNull { id -> TIKTOK_SHORT_VIDEO_IDS.any { hint -> id.contains(hint) } }
        if (idHit != null) {
            return if (idHit.contains("following")) "following_feed" else "for_you_feed"
        }

        // Structural "For You" label only when not clearly on Profile/Inbox/Search/Settings.
        val nonFeedSelected = lowerSelected.any {
            it in setOf(
                "profile", "me", "inbox", "messages", "explore", "discover", "shop", "friends",
                "search", "create", "upload", "+", "الملف الشخصي", "صندوق الوارد", "بحث", "استكشاف",
                "profil", "boîte de réception", "rechercher", "explorer",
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
