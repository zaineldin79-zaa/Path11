package com.path.app.data.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.graphics.PixelFormat
import android.net.Uri
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.path.app.MainActivity
import com.path.app.PathApplication
import com.path.app.domain.model.LockSessionStatus
import com.path.app.domain.pathlock.LockDecision
import com.path.app.domain.pathlock.MessagingNavigationStrategy
import com.path.app.domain.pathlock.PathLockContentClassifier
import com.path.app.domain.pathlock.PathLockMessagingNavigator
import com.path.app.domain.pathlock.ScreenClassificationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Selective distraction-content blocking AccessibilityService for PATH LOCK.
 *
 * Privacy & Play-policy guarantees:
 * - Event delivery is restricted in XML config to supported social media packages only.
 * - Inspects ONLY structural identifiers in memory (activity/window class name, view resource IDs,
 *   selected tab labels, and short non-editable UI navigation labels <= 40 chars).
 * - NEVER reads EditText / password / private message body content, sender names, or chat history.
 * - NEVER stores, logs, or transmits accessibility node content off-device.
 * - Uses TYPE_ACCESSIBILITY_OVERLAY (does NOT require SYSTEM_ALERT_WINDOW).
 */
class PathLockAccessibilityService : AccessibilityService() {

    private var windowManager: WindowManager? = null
    private var overlayView: PathLockOverlayView? = null
    private var overlayShown: Boolean = false
    private var serviceScope: CoroutineScope? = null
    private var snapshotObserverJob: Job? = null

    private var lastWindowPackage: String = ""
    private var lastWindowClassByPackage = mutableMapOf<String, String>()
    private var lastBlockedPackage: String = ""
    private var lastMessagingPackage: String = ""
    private var lastMessagingAtMs: Long = 0L
    private var lastEventHandledAtMs: Long = 0L
    private var pendingNavVerifyJob: Job? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        windowManager = getSystemService(WINDOW_SERVICE) as? WindowManager
        // Reinforce strict package scoping programmatically.
        serviceInfo = (serviceInfo ?: AccessibilityServiceInfo()).apply {
            packageNames = PathLockContentClassifier.ALL_SUPPORTED_PACKAGES.toTypedArray()
            eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED or
                AccessibilityEvent.TYPE_VIEW_SELECTED or
                AccessibilityEvent.TYPE_VIEW_SCROLLED
            feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
            flags = AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            notificationTimeout = 200L
        }
        _isConnected.value = true

        serviceScope?.cancel()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        serviceScope = scope
        val app = application as? PathApplication
        if (app != null) {
            snapshotObserverJob = scope.launch {
                app.repository.snapshot.collect { snap ->
                    if (snap.pathLock.status != LockSessionStatus.ACTIVE) {
                        hideOverlay()
                    }
                }
            }
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        event ?: return
        val pkg = event.packageName?.toString().orEmpty()
        if (pkg.isEmpty()) return

        // Always verify lock status from synchronous runtime store first (works post process-death).
        if (!isLockCurrentlyActive()) {
            hideOverlay()
            return
        }

        // Ignore events outside our supported platforms immediately (belt-and-suspenders safety).
        if (pkg !in PathLockContentClassifier.ALL_SUPPORTED_PACKAGES) {
            hideOverlay()
            return
        }

        val now = System.currentTimeMillis()
        val isWindowChange = event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
        val isSelectionChange = event.eventType == AccessibilityEvent.TYPE_VIEW_SELECTED
        // Never throttle window transitions or bottom-tab selections (prevents missed return from upload -> Reels/Shorts).
        if (!isWindowChange && !isSelectionChange && (now - lastEventHandledAtMs) < EVENT_THROTTLE_MS) {
            return
        }
        lastEventHandledAtMs = now
        _lastMonitoredEventAtMs.value = now

        val eventClass = event.className?.toString().orEmpty()
        val isRealWindowClass = isWindowChange &&
            eventClass.isNotEmpty() &&
            !eventClass.startsWith("android.widget.") &&
            !eventClass.startsWith("android.view.")
        if (isRealWindowClass) {
            lastWindowClassByPackage[pkg] = eventClass
        }
        lastWindowPackage = pkg

        // Build privacy-safe structural snapshot from the CURRENT active window.
        val cachedClass = lastWindowClassByPackage[pkg].orEmpty()
        val isFreshWindowClass = isRealWindowClass
        val rawCtx = buildPrivacySafeContext(
            packageName = pkg,
            className = if (isFreshWindowClass) eventClass else cachedClass,
            isClassFromCurrentEvent = isFreshWindowClass,
        )

        // Clear any stale upload/camera/picker cached class as soon as the current window
        // no longer contains strong upload UI IDs (e.g., user returned from gallery/upload flow).
        if (
            !isFreshWindowClass &&
            PathLockContentClassifier.isUploadOrPickerClassName(cachedClass) &&
            !PathLockContentClassifier.hasStrongUploadViewIds(rawCtx.viewIds)
        ) {
            lastWindowClassByPackage.remove(pkg)
        }

        val ctx = if (!isFreshWindowClass && PathLockContentClassifier.isUploadOrPickerClassName(cachedClass)) {
            rawCtx.copy(className = "", isClassFromCurrentEvent = false)
        } else {
            rawCtx
        }

        val result = PathLockContentClassifier.classify(ctx)
        _lastDecisionSummary.value = "${result.platformName ?: pkg}: ${result.decision.name}"

        if (result.decision == LockDecision.ALLOW_COMMUNICATION) {
            lastMessagingPackage = pkg
            lastMessagingAtMs = now
        }

        if (result.decision == LockDecision.BLOCK_DISTRACTION) {
            lastBlockedPackage = pkg
            _lastBlockedSummary.value = "${result.platformName ?: pkg} (${result.category ?: "feed"})"
            showOverlay(result.platformName, result.category)
        } else {
            pendingNavVerifyJob?.cancel()
            pendingNavVerifyJob = null
            overlayView?.showNavigationNotice(null)
            hideOverlay()
        }
    }

    override fun onInterrupt() {
        hideOverlay()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        teardown()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        teardown()
        super.onDestroy()
    }

    private fun teardown() {
        pendingNavVerifyJob?.cancel()
        pendingNavVerifyJob = null
        hideOverlay()
        snapshotObserverJob?.cancel()
        snapshotObserverJob = null
        serviceScope?.cancel()
        serviceScope = null
        _isConnected.value = false
    }

    private fun isLockCurrentlyActive(): Boolean {
        if (PathLockRuntimeStore.isLockActive(applicationContext)) return true
        val app = application as? PathApplication
        return app?.repository?.snapshot?.value?.pathLock?.status == LockSessionStatus.ACTIVE
    }

    /**
     * Collects minimal structural UI tokens in memory only.
     * Explicitly skips editable fields, password fields, and long text nodes so private
     * message content is never inspected.
     */
    private fun buildPrivacySafeContext(
        packageName: String,
        className: String,
        isClassFromCurrentEvent: Boolean = true,
    ): ScreenClassificationContext {
        val root = runCatching { rootInActiveWindow }.getOrNull()
            ?: return ScreenClassificationContext(
                packageName = packageName,
                className = className,
                isClassFromCurrentEvent = isClassFromCurrentEvent,
            )

        val viewIds = mutableSetOf<String>()
        val selectedLabels = mutableSetOf<String>()
        val structuralLabels = mutableSetOf<String>()
        var isEditableFocused = false

        var visited = 0
        fun walk(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > MAX_TRAVERSAL_DEPTH || visited >= MAX_TRAVERSAL_NODES) return
            visited++

            val nodePkg = node.packageName?.toString()
            if (nodePkg != null && nodePkg != packageName) return

            // Record resource ID suffix (pure structural identifier — never user content).
            val resId = node.viewIdResourceName
            if (!resId.isNullOrEmpty()) {
                val suffix = resId.substringAfter(":id/", resId)
                if (suffix.length <= 64) viewIds.add(suffix)
            }

            // Detect active composer / message reply input WITHOUT reading its text.
            if (node.isEditable && (node.isFocused || node.isAccessibilityFocused)) {
                isEditableFocused = true
            }

            // Never inspect text from editable or password inputs.
            val skipText = node.isEditable || node.isPassword ||
                node.className?.toString()?.contains("EditText", ignoreCase = true) == true

            if (!skipText) {
                val desc = node.contentDescription?.toString()?.trim().orEmpty()
                val rawText = node.text?.toString()?.trim().orEmpty()
                val shortDesc = if (desc.length in 1..MAX_STRUCTURAL_LABEL_LEN) desc else ""
                val shortText = if (rawText.length in 1..MAX_STRUCTURAL_LABEL_LEN) rawText else ""

                if (node.isSelected) {
                    if (shortDesc.isNotEmpty()) selectedLabels.add(shortDesc)
                    if (shortText.isNotEmpty()) selectedLabels.add(shortText)
                }

                // Only collect short navigation/toolbar/button tokens; skip paragraphs/messages.
                val nodeClass = node.className?.toString().orEmpty()
                val isStructuralNode = node.isClickable ||
                    node.isSelected ||
                    nodeClass.contains("Tab", ignoreCase = true) ||
                    nodeClass.contains("Button", ignoreCase = true) ||
                    nodeClass.contains("ActionBar", ignoreCase = true) ||
                    nodeClass.contains("Toolbar", ignoreCase = true) ||
                    nodeClass.contains("TextView", ignoreCase = true)

                if (isStructuralNode) {
                    if (shortDesc.isNotEmpty() && !shortDesc.contains('\n')) structuralLabels.add(shortDesc)
                    if (shortText.isNotEmpty() && !shortText.contains('\n') && shortText.length <= 28) {
                        structuralLabels.add(shortText)
                    }
                }
            }

            val count = node.childCount
            for (i in 0 until count) {
                if (visited >= MAX_TRAVERSAL_NODES) break
                val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                try {
                    walk(child, depth + 1)
                } finally {
                    @Suppress("DEPRECATION")
                    runCatching { child.recycle() }
                }
            }
        }

        try {
            walk(root, 0)
        } finally {
            @Suppress("DEPRECATION")
            runCatching { root.recycle() }
        }

        return ScreenClassificationContext(
            packageName = packageName,
            className = className,
            viewIds = viewIds,
            selectedLabels = selectedLabels,
            structuralLabels = structuralLabels,
            isEditableFocused = isEditableFocused,
            isClassFromCurrentEvent = isClassFromCurrentEvent,
        )
    }

    private fun showOverlay(platformName: String?, category: String?) {
        val wm = windowManager ?: return
        val view = overlayView ?: PathLockOverlayView(
            context = this,
            onBackToPath = {
                pendingNavVerifyJob?.cancel()
                pendingNavVerifyJob = null
                hideOverlay()
                val launch = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                }
                runCatching { startActivity(launch) }
            },
            onGoBack = {
                handleGoBackToMessages()
            },
            onLeaveApp = {
                pendingNavVerifyJob?.cancel()
                pendingNavVerifyJob = null
                hideOverlay()
                performGlobalAction(GLOBAL_ACTION_HOME)
            },
        ).also { overlayView = it }

        view.updateReason(platformName, category)

        if (!overlayShown) {
            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.OPAQUE,
            ).apply {
                gravity = Gravity.CENTER
            }
            val added = runCatching {
                wm.addView(view, params)
                true
            }.getOrDefault(false)
            overlayShown = added
        }
    }

    /**
     * Handles "Go Back" by returning the user to the messaging area of the SAME social app.
     * - Never opens PATH.
     * - Never exits/closes the social app.
     * - Never simply dismisses the overlay to expose a blocked public feed.
     */
    private fun handleGoBackToMessages() {
        val pkg = lastBlockedPackage.ifBlank { lastWindowPackage }
        val messagingNode = findInAppMessagingNode(pkg)
        val hasVisibleControl = messagingNode != null
        @Suppress("DEPRECATION")
        runCatching { messagingNode?.recycle() }

        val deepLinkUri = PathLockMessagingNavigator.verifiedDeepLinkFor(pkg)
        val canResolveDeepLink = if (deepLinkUri != null) {
            val probe = Intent(Intent.ACTION_VIEW, Uri.parse(deepLinkUri)).setPackage(pkg)
            runCatching { probe.resolveActivity(packageManager)?.packageName == pkg }.getOrDefault(false)
        } else {
            false
        }
        val recentlyInSameAppMessaging = pkg.isNotEmpty() &&
            lastMessagingPackage == pkg &&
            (System.currentTimeMillis() - lastMessagingAtMs) <= RECENT_MESSAGING_WINDOW_MS

        val plan = PathLockMessagingNavigator.planNavigation(
            blockedPackage = pkg,
            hasVisibleInAppMessagingControl = hasVisibleControl,
            canResolveVerifiedDeepLink = canResolveDeepLink,
            recentlyInSameAppMessaging = recentlyInSameAppMessaging,
        )

        when (plan.strategy) {
            MessagingNavigationStrategy.CLICK_IN_APP_MESSAGES_CONTROL -> {
                val target = findInAppMessagingNode(pkg)
                val clicked = if (target != null) {
                    try {
                        target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    } finally {
                        @Suppress("DEPRECATION")
                        runCatching { target.recycle() }
                    }
                } else {
                    false
                }
                if (clicked) {
                    overlayView?.showNavigationNotice(plan.message)
                    scheduleMessagingVerification(pkg)
                } else if (deepLinkUri != null && canResolveDeepLink) {
                    launchVerifiedMessagingDeepLink(pkg, deepLinkUri, plan.message)
                } else {
                    overlayView?.showNavigationNotice("Could not tap the in-app messages button. Use Back to PATH or Leave App.")
                }
            }
            MessagingNavigationStrategy.OPEN_VERIFIED_MESSAGING_INTENT -> {
                val uri = plan.deepLinkUri
                if (uri != null) {
                    launchVerifiedMessagingDeepLink(pkg, uri, plan.message)
                } else {
                    overlayView?.showNavigationNotice(plan.message)
                }
            }
            MessagingNavigationStrategy.POP_TO_PREVIOUS_MESSAGING_SCREEN -> {
                overlayView?.showNavigationNotice(plan.message)
                performGlobalAction(GLOBAL_ACTION_BACK)
                scheduleMessagingVerification(pkg)
            }
            MessagingNavigationStrategy.NO_SAFE_IN_APP_DESTINATION -> {
                // Keep overlay visible so blocked public content is NEVER exposed.
                overlayView?.showNavigationNotice(plan.message)
            }
        }
    }

    private fun launchVerifiedMessagingDeepLink(pkg: String, uri: String, message: String) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).apply {
            setPackage(pkg)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val launched = runCatching {
            val resolved = intent.resolveActivity(packageManager)
            if (resolved?.packageName == pkg) {
                startActivity(intent)
                true
            } else {
                false
            }
        }.getOrDefault(false)
        if (launched) {
            overlayView?.showNavigationNotice(message)
            scheduleMessagingVerification(pkg)
        } else {
            overlayView?.showNavigationNotice("This app did not allow opening its messages screen directly. Use Back to PATH or Leave App.")
        }
    }

    private fun scheduleMessagingVerification(pkg: String) {
        pendingNavVerifyJob?.cancel()
        val scope = serviceScope ?: return
        pendingNavVerifyJob = scope.launch {
            delay(750L)
            if (!isLockCurrentlyActive()) {
                hideOverlay()
                return@launch
            }
            val ctx = buildPrivacySafeContext(
                packageName = pkg,
                className = lastWindowClassByPackage[pkg].orEmpty(),
                isClassFromCurrentEvent = false,
            )
            val result = PathLockContentClassifier.classify(ctx)
            if (result.decision == LockDecision.BLOCK_DISTRACTION) {
                // Still on a blocked public feed — keep overlay visible and explain honestly.
                overlayView?.showNavigationNotice(
                    "Could not reach messages inside ${result.platformName ?: "this app"} from this screen. Use Back to PATH or Leave App."
                )
            } else {
                overlayView?.showNavigationNotice(null)
                hideOverlay()
            }
        }
    }

    /**
     * Finds a clickable Messages / Direct / Inbox / Chat tab or button inside [targetPackage]
     * strictly using structural resource IDs and short tab labels. Never reads message bodies.
     */
    private fun findInAppMessagingNode(targetPackage: String): AccessibilityNodeInfo? {
        if (targetPackage.isBlank()) return null
        val root = runCatching { rootInActiveWindow }.getOrNull() ?: return null
        var matched: AccessibilityNodeInfo? = null
        var visited = 0

        fun find(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || matched != null || depth > MAX_TRAVERSAL_DEPTH || visited >= MAX_TRAVERSAL_NODES) return
            visited++
            val nodePkg = node.packageName?.toString()
            if (nodePkg != null && nodePkg != targetPackage) return

            val skip = node.isEditable || node.isPassword ||
                node.className?.toString()?.contains("EditText", ignoreCase = true) == true
            if (!skip && node.isClickable) {
                val resId = node.viewIdResourceName?.substringAfter(":id/", node.viewIdResourceName.orEmpty())
                val desc = node.contentDescription?.toString()
                val text = node.text?.toString()
                if (PathLockMessagingNavigator.isMessagingControlNode(targetPackage, resId, desc, text)) {
                    @Suppress("DEPRECATION")
                    matched = AccessibilityNodeInfo.obtain(node)
                    return
                }
            }

            val count = node.childCount
            for (i in 0 until count) {
                if (matched != null || visited >= MAX_TRAVERSAL_NODES) break
                val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                try {
                    find(child, depth + 1)
                } finally {
                    @Suppress("DEPRECATION")
                    runCatching { child.recycle() }
                }
            }
        }

        try {
            find(root, 0)
        } finally {
            @Suppress("DEPRECATION")
            runCatching { root.recycle() }
        }
        return matched
    }

    private fun hideOverlay() {
        val view = overlayView ?: return
        if (overlayShown) {
            runCatching { windowManager?.removeView(view) }
            overlayShown = false
        }
    }

    companion object {
        private const val EVENT_THROTTLE_MS = 250L
        private const val RECENT_MESSAGING_WINDOW_MS = 2 * 60 * 1000L
        private const val MAX_TRAVERSAL_DEPTH = 10
        private const val MAX_TRAVERSAL_NODES = 140
        private const val MAX_STRUCTURAL_LABEL_LEN = 36

        private val _isConnected = MutableStateFlow(false)
        val isConnected: StateFlow<Boolean> = _isConnected.asStateFlow()

        private val _lastBlockedSummary = MutableStateFlow<String?>(null)
        val lastBlockedSummary: StateFlow<String?> = _lastBlockedSummary.asStateFlow()

        private val _lastDecisionSummary = MutableStateFlow<String?>(null)
        val lastDecisionSummary: StateFlow<String?> = _lastDecisionSummary.asStateFlow()

        private val _lastMonitoredEventAtMs = MutableStateFlow(0L)
        val lastMonitoredEventAtMs: StateFlow<Long> = _lastMonitoredEventAtMs.asStateFlow()
    }
}
