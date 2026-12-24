package com.path.app.domain.pathlock

/**
 * Navigation strategy used when the user taps "Go Back" on the PATH LOCK blocking overlay.
 *
 * Strict safety invariants:
 * - NEVER navigates to PATH (that belongs to "Back to PATH").
 * - NEVER exits the social app to the Android Home screen (that belongs to "Leave App").
 * - NEVER dismisses the overlay blindly to expose the blocked public feed.
 */
enum class MessagingNavigationStrategy {
    /** Tap a visible messaging/inbox/chat control inside the SAME social app's current window. */
    CLICK_IN_APP_MESSAGES_CONTROL,

    /** Launch a verified same-app messaging deep-link intent explicitly scoped to targetPackage. */
    OPEN_VERIFIED_MESSAGING_INTENT,

    /**
     * Step back once ONLY when the user genuinely came from an allowed messaging screen
     * inside the same app just before hitting the blocked feed. Caller must verify the
     * resulting screen is not blocked and re-show the overlay if it still is.
     */
    POP_TO_PREVIOUS_MESSAGING_SCREEN,

    /**
     * No reliable same-app messaging destination is exposed or supported (e.g., YouTube has
     * no private DM inbox). Overlay stays visible so the blocked feed is never exposed.
     */
    NO_SAFE_IN_APP_DESTINATION,
}

data class MessagingNavigationPlan(
    val strategy: MessagingNavigationStrategy,
    val targetPackage: String?,
    val deepLinkUri: String? = null,
    val message: String,
    val keepsOverlayUntilVerified: Boolean = true,
    val leavesSocialApp: Boolean = false,
    val opensPathApp: Boolean = false,
)

/**
 * Pure-Kotlin resolver determining how "Go Back" returns the user to the messaging area
 * of the SAME social media application where PATH LOCK blocked a public feed.
 */
object PathLockMessagingNavigator {

    const val INSTAGRAM_DIRECT_INBOX_URI = "https://www.instagram.com/direct/inbox/"

    // Resource ID suffixes for clicking the app's own in-app Messages / Inbox / Chat tab/button.
    private val INSTAGRAM_MSG_IDS = listOf(
        "action_bar_inbox_button", "direct_inbox_button", "direct_tab", "tab_direct",
        "messages_tab", "row_inbox_button", "inbox_button",
    )
    private val TIKTOK_MSG_IDS = listOf(
        "tab_inbox", "inbox_tab", "main_bottom_tab_inbox", "iv_inbox", "btn_inbox",
    )
    private val FACEBOOK_MSG_IDS = listOf(
        "messenger_button", "fb_inbox", "inbox_button", "messages_button",
    )
    private val SNAPCHAT_MSG_IDS = listOf(
        "chat_tab", "tab_chat", "neon_header_chat", "ngs_chat_icon_container",
    )

    // Short structural content-description / label tokens identifying a messaging tab or button.
    private val GENERIC_MSG_CONTROL_LABELS = setOf(
        "messages", "direct", "direct messages", "inbox", "chat", "chats", "messaging",
        "الرسائل", "صندوق الوارد", "دردشة", "محادثة",
        "messages directs", "boîte de réception", "discussion", "discussions",
    )

    private val PLATFORM_MSG_IDS: Map<String, List<String>> = mapOf(
        PathLockContentClassifier.PKG_INSTAGRAM to INSTAGRAM_MSG_IDS,
        PathLockContentClassifier.PKG_TIKTOK_GLOBAL to TIKTOK_MSG_IDS,
        PathLockContentClassifier.PKG_TIKTOK_TRILL to TIKTOK_MSG_IDS,
        PathLockContentClassifier.PKG_FACEBOOK to FACEBOOK_MSG_IDS,
        PathLockContentClassifier.PKG_FACEBOOK_LITE to FACEBOOK_MSG_IDS,
        PathLockContentClassifier.PKG_SNAPCHAT to SNAPCHAT_MSG_IDS,
    )

    fun messagingControlIdHints(packageName: String): List<String> =
        PLATFORM_MSG_IDS[packageName].orEmpty()

    fun isMessagingControlLabel(label: String): Boolean {
        val norm = label.trim().lowercase()
        if (norm.isEmpty()) return false
        return norm in GENERIC_MSG_CONTROL_LABELS ||
            (norm == "messenger" && true)
    }

    /**
     * Checks whether a clickable accessibility node inside [packageName] represents the
     * app's own Messages / Direct / Inbox / Chat navigation control.
     * Note: YouTube has no private messaging inbox so this always returns false for YouTube.
     */
    fun isMessagingControlNode(
        packageName: String,
        resourceIdSuffix: String?,
        contentDescription: String?,
        labelText: String?,
    ): Boolean {
        if (packageName == PathLockContentClassifier.PKG_YOUTUBE) return false

        val idLower = resourceIdSuffix?.lowercase().orEmpty()
        if (idLower.isNotEmpty() && messagingControlIdHints(packageName).any { idLower.contains(it) }) {
            return true
        }
        val descNorm = contentDescription?.trim().orEmpty()
        if (descNorm.isNotEmpty() && isMessagingControlLabel(descNorm)) {
            return true
        }
        val textNorm = labelText?.trim().orEmpty()
        if (textNorm.isNotEmpty() && textNorm.length <= 24 && isMessagingControlLabel(textNorm)) {
            return true
        }
        return false
    }

    /**
     * Returns a verified same-app deep link URI ONLY for platforms with a documented
     * in-app inbox URI that stays inside the same package. Never invents fake URIs.
     */
    fun verifiedDeepLinkFor(packageName: String): String? = when (packageName) {
        PathLockContentClassifier.PKG_INSTAGRAM -> INSTAGRAM_DIRECT_INBOX_URI
        else -> null
    }

    /**
     * Computes the safest truthful "Go Back" navigation plan for [blockedPackage].
     *
     * Priority:
     * 1. Click visible in-app Messages/Inbox/Chat tab or button in the SAME social app.
     * 2. Open verified same-app messaging deep link (strictly scoped to [blockedPackage]).
     * 3. Pop back one screen ONLY if the user just arrived from an allowed messaging screen
     *    inside [blockedPackage].
     * 4. Otherwise keep the overlay visible and honestly explain the limitation.
     */
    fun planNavigation(
        blockedPackage: String,
        hasVisibleInAppMessagingControl: Boolean,
        canResolveVerifiedDeepLink: Boolean,
        recentlyInSameAppMessaging: Boolean,
    ): MessagingNavigationPlan {
        val platform = PathLockContentClassifier.findPlatform(blockedPackage)
        if (platform == null || blockedPackage.isBlank()) {
            return MessagingNavigationPlan(
                strategy = MessagingNavigationStrategy.NO_SAFE_IN_APP_DESTINATION,
                targetPackage = null,
                message = "No in-app messaging destination is available here. Use Back to PATH or Leave App.",
            )
        }

        // YouTube deprecated private DMs — never invent a fake messaging destination.
        if (platform.id == "youtube") {
            return MessagingNavigationPlan(
                strategy = MessagingNavigationStrategy.NO_SAFE_IN_APP_DESTINATION,
                targetPackage = blockedPackage,
                message = "YouTube does not have a private messages inbox. Use Back to PATH or Leave App.",
            )
        }

        // 1. Prefer clicking the visible Messages/Inbox/Chat control in the SAME app window.
        if (hasVisibleInAppMessagingControl) {
            return MessagingNavigationPlan(
                strategy = MessagingNavigationStrategy.CLICK_IN_APP_MESSAGES_CONTROL,
                targetPackage = blockedPackage,
                message = "Opening ${platform.name} messages…",
                keepsOverlayUntilVerified = true,
            )
        }

        // 2. Next, use a verified same-app deep link if Android confirms the exact package handles it.
        val deepLink = verifiedDeepLinkFor(blockedPackage)
        if (deepLink != null && canResolveVerifiedDeepLink) {
            return MessagingNavigationPlan(
                strategy = MessagingNavigationStrategy.OPEN_VERIFIED_MESSAGING_INTENT,
                targetPackage = blockedPackage,
                deepLinkUri = deepLink,
                message = "Opening ${platform.name} Direct messages…",
                keepsOverlayUntilVerified = true,
            )
        }

        // 3. If the user just came from an allowed messaging screen in this exact app, step back safely.
        if (recentlyInSameAppMessaging) {
            return MessagingNavigationPlan(
                strategy = MessagingNavigationStrategy.POP_TO_PREVIOUS_MESSAGING_SCREEN,
                targetPackage = blockedPackage,
                message = "Returning to your previous ${platform.name} conversation…",
                keepsOverlayUntilVerified = true,
            )
        }

        // 4. Fail safely: never close the app, never open PATH, and never expose the blocked feed.
        val limitation = when (platform.id) {
            "facebook" -> "Facebook does not expose a direct in-app messages screen here (full chats live in Messenger). Use Back to PATH or Leave App."
            "snapchat" -> "Snapchat does not expose a reliable Chat button on this screen. Use Back to PATH or Leave App."
            "tiktok" -> "TikTok does not expose an Inbox button or public DM link on this screen. Use Back to PATH or Leave App."
            else -> "${platform.name} does not expose a direct messages button on this screen. Use Back to PATH or Leave App."
        }
        return MessagingNavigationPlan(
            strategy = MessagingNavigationStrategy.NO_SAFE_IN_APP_DESTINATION,
            targetPackage = blockedPackage,
            message = limitation,
            keepsOverlayUntilVerified = true,
        )
    }
}
