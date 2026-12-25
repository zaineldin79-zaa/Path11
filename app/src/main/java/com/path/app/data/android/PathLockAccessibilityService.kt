package com.path.app.data.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.path.app.PathApplication
import com.path.app.domain.model.LockSessionStatus
import com.path.app.domain.pathlock.EnforcementAction
import com.path.app.domain.pathlock.InAppReturnStep
import com.path.app.domain.pathlock.LockDecision
import com.path.app.domain.pathlock.NavigationClickContext
import com.path.app.domain.pathlock.PathLockContentClassifier
import com.path.app.domain.pathlock.PathLockEnforcementController
import com.path.app.domain.pathlock.PathLockHomeNavigator
import com.path.app.domain.pathlock.ScreenClassificationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Selective distraction-content blocking AccessibilityService for PATH LOCK.
 *
 * Enforcement behaviour:
 * - When restricted short-form video content is confidently detected across Instagram Reels,
 *   TikTok For You / Following / restricted vertical video viewers, YouTube Shorts,
 *   Facebook Reels, or Snapchat Spotlight (from ANY entry point: tabs, Search, profiles,
 *   recommendations, or shared public links), keeps the social app OPEN and navigates the
 *   user in-app to that app's own Home / safe non-restricted feed via [PathLockHomeNavigator].
 * - Never calls GLOBAL_ACTION_HOME and never exits the social app to the Android launcher.
 * - Never displays an overlay, dialog, banner, image, buttons, or warning message.
 * - Never navigates to PATH or attempts to redirect to messages.
 * - Keeps PATH LOCK ACTIVE and keeps monitoring connected after returning to the app's Home feed.
 * - Uses [PathLockEnforcementController] + destination verification to prevent event loops
 *   while re-enforcing cleanly whenever the user opens restricted content again.
 *
 * Privacy & Play-policy guarantees:
 * - Event delivery is restricted in XML config to supported social media packages only.
 * - Inspects ONLY structural identifiers in memory (activity/window class name, view resource IDs,
 *   selected tab labels, and short non-editable UI navigation labels <= 48 chars).
 * - NEVER reads EditText / password / private message body content, sender names, or chat history.
 * - NEVER stores, logs, or transmits accessibility node content off-device.
 */
class PathLockAccessibilityService : AccessibilityService() {

    private var serviceScope: CoroutineScope? = null
    private var snapshotObserverJob: Job? = null

    private val enforcementController = PathLockEnforcementController()
    private var lastWindowClassByPackage = mutableMapOf<String, String>()
    private var lastEventHandledAtMs: Long = 0L

    // Bounded in-app return verification state (zero loops, zero launcher exits).
    private var activeReturnPackage: String? = null
    private var pendingHomeVerification: Boolean = false
    private var returnStartedAtMs: Long = 0L
    private var lastReturnStepAtMs: Long = 0L
    private var returnAttempts: Int = 0
    private var backAttempts: Int = 0

    override fun onServiceConnected() {
        super.onServiceConnected()
        // Reinforce strict package scoping programmatically.
        serviceInfo = (serviceInfo ?: AccessibilityServiceInfo()).apply {
            packageNames = PathLockContentClassifier.ALL_SUPPORTED_PACKAGES.toTypedArray()
            eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED or
                AccessibilityEvent.TYPE_VIEW_SELECTED or
                AccessibilityEvent.TYPE_VIEW_CLICKED or
                AccessibilityEvent.TYPE_VIEW_SCROLLED
            feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
            flags = AccessibilityServiceInfo.DEFAULT or
                AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS or
                AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            notificationTimeout = 100L
        }
        enforcementController.reset()
        _isConnected.value = true

        serviceScope?.cancel()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        serviceScope = scope
        val app = application as? PathApplication
        if (app != null) {
            snapshotObserverJob = scope.launch {
                app.repository.snapshot.collect { snap ->
                    if (
                        snap.pathLock.status != LockSessionStatus.ACTIVE &&
                        !PathLockRuntimeStore.isLockActive(applicationContext)
                    ) {
                        enforcementController.reset()
                        lastWindowClassByPackage.clear()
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
            enforcementController.reset()
            return
        }

        // Ignore events outside our supported platforms immediately (belt-and-suspenders safety).
        if (pkg !in PathLockContentClassifier.ALL_SUPPORTED_PACKAGES) {
            enforcementController.reset()
            return
        }

        val wallNow = System.currentTimeMillis()
        val monotonicNow = SystemClock.elapsedRealtime()
        val eventType = event.eventType
        val isWindowChange = eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
        val isSelectionChange = eventType == AccessibilityEvent.TYPE_VIEW_SELECTED
        val isClickEvent = eventType == AccessibilityEvent.TYPE_VIEW_CLICKED
        // Never throttle window transitions, tab selections, or tab clicks.
        if (!isWindowChange && !isSelectionChange && !isClickEvent && (monotonicNow - lastEventHandledAtMs) < EVENT_THROTTLE_MS) {
            return
        }
        lastEventHandledAtMs = monotonicNow
        _lastMonitoredEventAtMs.value = wallNow
        _lastEventTypeSummary.value = eventTypeName(eventType)

        val eventClass = event.className?.toString().orEmpty()
        val isRealWindowClass = isWindowChange &&
            eventClass.isNotEmpty() &&
            !eventClass.startsWith("android.widget.") &&
            !eventClass.startsWith("android.view.")
        if (isRealWindowClass) {
            lastWindowClassByPackage[pkg] = eventClass
        }

        val cachedClass = lastWindowClassByPackage[pkg].orEmpty()
        val isFreshWindowClass = isRealWindowClass

        // Build privacy-safe structural snapshot from the CURRENT active app window + event source.
        val rawCtx = buildPrivacySafeContext(
            packageName = pkg,
            className = if (isFreshWindowClass) eventClass else cachedClass,
            isClassFromCurrentEvent = isFreshWindowClass,
            event = event,
        )

        // Clear any stale upload/camera/picker OR DM/chat cached class as soon as the current window
        // no longer contains matching strong UI IDs (e.g., returned from DM/gallery/upload to Reels/Shorts).
        val ctx = if (rawCtx != null) {
            val cachedIsUpload = PathLockContentClassifier.isUploadOrPickerClassName(cachedClass)
            val cachedIsDm = PathLockContentClassifier.isCommunicationClassName(cachedClass)
            if (!isFreshWindowClass) {
                val staleUpload = cachedIsUpload && !PathLockContentClassifier.hasStrongUploadViewIds(rawCtx.viewIds)
                val staleDm = cachedIsDm && !PathLockContentClassifier.hasStrongCommunicationViewIds(rawCtx.viewIds)
                if (staleUpload || staleDm) {
                    lastWindowClassByPackage.remove(pkg)
                }
            }
            if (!isFreshWindowClass && (cachedIsUpload || cachedIsDm)) {
                rawCtx.copy(className = "", isClassFromCurrentEvent = false)
            } else {
                rawCtx
            }
        } else {
            null
        }

        // Fast-path: on active button/tab taps (TYPE_VIEW_CLICKED), immediately check whether the
        // user tapped a safe Search/Explore control OR a restricted short-form video destination
        // BEFORE waiting for video feeds to load.
        val clickCtx = if (isClickEvent) {
            buildPrivacySafeClickContext(packageName = pkg, event = event)
        } else {
            null
        }
        if (clickCtx != null && PathLockContentClassifier.isSafeSearchNavigationClick(clickCtx)) {
            _lastDecisionSummary.value = "${PathLockContentClassifier.findPlatform(pkg)?.name ?: pkg}: ALLOW_SEARCH_CLICK"
            return
        }
        val clickResult = if (clickCtx != null) {
            PathLockContentClassifier.classifyNavigationClick(
                click = clickCtx,
                currentScreen = ctx ?: ScreenClassificationContext(packageName = pkg),
            )
        } else {
            null
        }

        // If window root is temporarily unavailable and click-intent did not fire, keep guard untouched.
        if (clickResult == null && ctx == null) {
            return
        }

        val result = clickResult ?: PathLockContentClassifier.classify(ctx!!)
        _lastDecisionSummary.value = "${result.platformName ?: pkg}: ${result.decision.name}"

        // Verify or advance any in-progress return to the app's own Home feed first.
        if (pendingHomeVerification && activeReturnPackage == pkg && ctx != null) {
            if (PathLockHomeNavigator.isVerifiedSafeHomeDestination(ctx, result)) {
                _lastDestinationVerified.value = true
                _lastReturnStepSummary.value = "VERIFIED_HOME"
                clearPendingReturn()
                enforcementController.reset()
                return
            }
            // Never yank the user out of private messages or upload/camera flows.
            if (result.decision == LockDecision.ALLOW_COMMUNICATION || result.decision == LockDecision.ALLOW_UPLOAD) {
                clearPendingReturn()
                enforcementController.reset()
                return
            }
            val elapsedSinceStart = monotonicNow - returnStartedAtMs
            val elapsedSinceStep = monotonicNow - lastReturnStepAtMs
            val spec = PathLockHomeNavigator.specFor(pkg)
            if (
                elapsedSinceStart >= PathLockHomeNavigator.RETURN_VERIFICATION_TIMEOUT_MS ||
                returnAttempts >= PathLockHomeNavigator.MAX_RETURN_ATTEMPTS
            ) {
                clearPendingReturn()
            } else if (
                result.decision == LockDecision.ALLOW_UNKNOWN_SAFE &&
                spec?.preferHomeTabAfterPop == true &&
                elapsedSinceStep >= PathLockHomeNavigator.RETURN_STEP_RETRY_MS
            ) {
                // We just popped out of a full-screen Search/Profile viewer onto an intermediate
                // screen — if the app's Home tab is now visible, click it to complete return to Home.
                val clickedHome = tryClickInAppHomeTab(pkg)
                if (clickedHome) {
                    returnAttempts++
                    lastReturnStepAtMs = monotonicNow
                    _lastReturnStepSummary.value = InAppReturnStep.CLICK_HOME_TAB.name
                    _lastActionSucceeded.value = true
                    return
                } else {
                    clearPendingReturn()
                }
            } else if (
                result.decision == LockDecision.BLOCK_DISTRACTION &&
                elapsedSinceStep >= PathLockHomeNavigator.RETURN_STEP_RETRY_MS
            ) {
                val stepped = executeInAppReturn(pkg, ctx.className, monotonicNow)
                if (stepped) {
                    _lastBlockedSummary.value = "${result.platformName ?: pkg} (${result.category ?: "feed"})"
                }
                return
            }
        } else if (pendingHomeVerification && activeReturnPackage != pkg) {
            clearPendingReturn()
        }

        val enforcement = enforcementController.evaluate(
            lockActive = true,
            packageName = pkg,
            classification = result,
            nowMs = monotonicNow,
        )
        if (enforcement.action == EnforcementAction.RETURN_TO_APP_HOME) {
            activeReturnPackage = pkg
            pendingHomeVerification = true
            returnStartedAtMs = monotonicNow
            returnAttempts = 0
            backAttempts = 0
            _lastDestinationVerified.value = false

            val currentClass = ctx?.className ?: cachedClass
            val stepped = executeInAppReturn(pkg, currentClass, monotonicNow)
            if (stepped) {
                _lastBlockedSummary.value = "${result.platformName ?: pkg} (${result.category ?: "feed"})"
            } else {
                // Keep retrying cleanly on the next event if no in-app control was clickable yet.
                enforcementController.clearGuardIfMatches(enforcement.guardKey)
            }
        }
    }

    override fun onInterrupt() {
        clearPendingReturn()
        enforcementController.reset()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        teardown()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        teardown()
        super.onDestroy()
    }

    private fun clearPendingReturn() {
        activeReturnPackage = null
        pendingHomeVerification = false
        returnStartedAtMs = 0L
        lastReturnStepAtMs = 0L
        returnAttempts = 0
        backAttempts = 0
    }

    private fun teardown() {
        clearPendingReturn()
        enforcementController.reset()
        lastWindowClassByPackage.clear()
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

    private data class TraversalItem(
        val node: AccessibilityNodeInfo,
        val depth: Int,
        val inheritedSelected: Boolean,
        val selectedDepth: Int,
        val ownsNode: Boolean,
    )

    private fun findActiveWindowRoot(packageName: String): AccessibilityNodeInfo? {
        val activeRoot = runCatching { rootInActiveWindow }.getOrNull()
        if (activeRoot != null) {
            val rootPkg = activeRoot.packageName?.toString()
            if (rootPkg == null || rootPkg == packageName) {
                return activeRoot
            }
            @Suppress("DEPRECATION")
            runCatching { activeRoot.recycle() }
        }

        val allWindows = runCatching { windows }.getOrNull() ?: return null
        var fallbackRoot: AccessibilityNodeInfo? = null
        for (window in allWindows) {
            if (window.type != AccessibilityWindowInfo.TYPE_APPLICATION) continue
            val root = runCatching { window.root }.getOrNull() ?: continue
            val rootPkg = root.packageName?.toString()
            if (rootPkg != packageName) {
                @Suppress("DEPRECATION")
                runCatching { root.recycle() }
                continue
            }
            if (window.isActive || window.isFocused) {
                if (fallbackRoot != null) {
                    @Suppress("DEPRECATION")
                    runCatching { fallbackRoot.recycle() }
                }
                return root
            }
            if (fallbackRoot == null) {
                fallbackRoot = root
            } else {
                @Suppress("DEPRECATION")
                runCatching { root.recycle() }
            }
        }
        return fallbackRoot
    }

    /**
     * Collects minimal structural UI tokens in memory only via breadth-first traversal so
     * top/bottom navigation tabs AND deep video viewer containers are both inspected.
     * Propagates `isSelected` down within a single tab subtree so parent-selected nav tabs
     * expose their label in [ScreenClassificationContext.selectedLabels].
     * Explicitly skips editable fields, password fields, and long text nodes so private
     * message content is never inspected.
     */
    private fun buildPrivacySafeContext(
        packageName: String,
        className: String,
        isClassFromCurrentEvent: Boolean,
        event: AccessibilityEvent,
    ): ScreenClassificationContext? {
        val root = findActiveWindowRoot(packageName)
        val eventSource = runCatching { event.source }.getOrNull()
        if (root == null && eventSource == null) {
            return null
        }

        val viewIds = mutableSetOf<String>()
        val selectedLabels = mutableSetOf<String>()
        val structuralLabels = mutableSetOf<String>()
        var isEditableFocused = false

        fun isNodeMarkedSelected(node: AccessibilityNodeInfo): Boolean {
            if (node.isSelected) return true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val stateDesc = node.stateDescription?.toString()
                if (PathLockContentClassifier.isSelectedStateDescription(stateDesc)) return true
            }
            return false
        }

        fun inspectSingleNode(node: AccessibilityNodeInfo, effectiveSelected: Boolean) {
            val resId = node.viewIdResourceName
            if (!resId.isNullOrEmpty()) {
                val suffix = resId.substringAfter(":id/", resId)
                if (suffix.length <= 64) viewIds.add(suffix)
            }

            // Detect active composer / message reply input WITHOUT reading its text.
            if (node.isEditable && (node.isFocused || node.isAccessibilityFocused)) {
                isEditableFocused = true
            }

            val nodeClass = node.className?.toString().orEmpty()
            val skipText = node.isEditable || node.isPassword ||
                nodeClass.contains("EditText", ignoreCase = true)
            if (skipText) return

            val desc = node.contentDescription?.toString()?.trim().orEmpty()
            val rawText = node.text?.toString()?.trim().orEmpty()
            val shortDesc = if (desc.length in 1..MAX_STRUCTURAL_LABEL_LEN) desc else ""
            val shortText = if (rawText.length in 1..MAX_STRUCTURAL_LABEL_LEN) rawText else ""

            if (effectiveSelected) {
                if (shortDesc.isNotEmpty() && !shortDesc.contains('\n')) selectedLabels.add(shortDesc)
                if (shortText.isNotEmpty() && !shortText.contains('\n')) selectedLabels.add(shortText)
            }

            // Only collect short navigation/toolbar/button tokens; skip paragraphs/messages.
            val isStructuralNode = node.isClickable ||
                effectiveSelected ||
                nodeClass.contains("Tab", ignoreCase = true) ||
                nodeClass.contains("Button", ignoreCase = true) ||
                nodeClass.contains("ActionBar", ignoreCase = true) ||
                nodeClass.contains("Toolbar", ignoreCase = true) ||
                nodeClass.contains("TextView", ignoreCase = true) ||
                nodeClass.contains("ImageView", ignoreCase = true)

            if (isStructuralNode) {
                if (shortDesc.isNotEmpty() && !shortDesc.contains('\n')) structuralLabels.add(shortDesc)
                if (shortText.isNotEmpty() && !shortText.contains('\n') && shortText.length <= MAX_VISIBLE_TEXT_LEN) {
                    structuralLabels.add(shortText)
                }
            }
        }

        // Capture event metadata for immediate tab selection changes before full window relayout.
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_SELECTED) {
            val evClass = event.className?.toString().orEmpty()
            if (!evClass.contains("EditText", ignoreCase = true)) {
                val evDesc = event.contentDescription?.toString()?.trim().orEmpty()
                if (evDesc.length in 1..MAX_STRUCTURAL_LABEL_LEN && !evDesc.contains('\n')) {
                    selectedLabels.add(evDesc)
                }
                for (t in event.text) {
                    val s = t?.toString()?.trim().orEmpty()
                    if (s.length in 1..MAX_STRUCTURAL_LABEL_LEN && !s.contains('\n')) {
                        selectedLabels.add(s)
                    }
                }
            }
        }

        val queue = ArrayDeque<TraversalItem>()
        if (root != null) {
            queue.addLast(
                TraversalItem(
                    node = root,
                    depth = 0,
                    inheritedSelected = false,
                    selectedDepth = 0,
                    ownsNode = true,
                ),
            )
        }
        if (eventSource != null) {
            val srcPkg = eventSource.packageName?.toString()
            if (srcPkg == null || srcPkg == packageName) {
                val srcSelected = isNodeMarkedSelected(eventSource) ||
                    (
                        event.eventType == AccessibilityEvent.TYPE_VIEW_SELECTED &&
                            !eventSource.isScrollable &&
                            eventSource.childCount <= 3
                        )
                queue.addFirst(
                    TraversalItem(
                        node = eventSource,
                        depth = 0,
                        inheritedSelected = srcSelected,
                        selectedDepth = 0,
                        ownsNode = true,
                    ),
                )
            } else {
                @Suppress("DEPRECATION")
                runCatching { eventSource.recycle() }
            }
        }

        var visited = 0
        try {
            while (queue.isNotEmpty() && visited < MAX_TRAVERSAL_NODES) {
                val item = queue.removeFirst()
                val node = item.node
                try {
                    visited++
                    val nodePkg = node.packageName?.toString()
                    if (nodePkg != null && nodePkg != packageName) continue
                    // Skip hidden/offscreen cached subtrees (e.g., inactive Reels/Shorts tabs)
                    // so invisible nodes never trigger false positives on Search/Explore/Home.
                    if (item.depth > 0 && !node.isVisibleToUser) continue

                    val selfSelected = isNodeMarkedSelected(node)
                    val effectiveSelected = selfSelected || item.inheritedSelected
                    val nextSelectedDepth = if (selfSelected) 1 else item.selectedDepth + 1
                    inspectSingleNode(node, effectiveSelected)

                    if (item.depth < MAX_TRAVERSAL_DEPTH && visited + queue.size < MAX_TRAVERSAL_NODES) {
                        // Only propagate selection down a compact tab/button subtree (<= 3 levels from the
                        // selected node itself) so a selected root container never marks an entire feed selected.
                        val childCount = node.childCount
                        val propagateSelected = effectiveSelected &&
                            !node.isScrollable &&
                            childCount <= MAX_SELECTED_SUBTREE_CHILDREN &&
                            (selfSelected || item.selectedDepth < MAX_SELECTED_PROPAGATION_DEPTH)

                        for (i in 0 until childCount) {
                            if (visited + queue.size >= MAX_TRAVERSAL_NODES) break
                            val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                            queue.addLast(
                                TraversalItem(
                                    node = child,
                                    depth = item.depth + 1,
                                    inheritedSelected = propagateSelected,
                                    selectedDepth = if (propagateSelected) nextSelectedDepth else 0,
                                    ownsNode = true,
                                ),
                            )
                        }
                    }
                } finally {
                    if (item.ownsNode) {
                        @Suppress("DEPRECATION")
                        runCatching { node.recycle() }
                    }
                }
            }
        } finally {
            while (queue.isNotEmpty()) {
                val leftover = queue.removeFirst()
                if (leftover.ownsNode) {
                    @Suppress("DEPRECATION")
                    runCatching { leftover.node.recycle() }
                }
            }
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

    /**
     * Extracts ONLY structural view ID suffixes and short non-editable UI labels from a
     * `TYPE_VIEW_CLICKED` event (event text/desc, clicked node, compact child subtree, and up to
     * 2 compact non-scrollable ancestors when the clicked child holds no ID/label of its own).
     * Never reads EditText / password / scrollable list / message body content.
     */
    private fun buildPrivacySafeClickContext(
        packageName: String,
        event: AccessibilityEvent,
    ): NavigationClickContext {
        val viewIds = mutableSetOf<String>()
        val labels = mutableSetOf<String>()

        fun recordShortLabel(raw: CharSequence?) {
            val value = raw?.toString()?.trim().orEmpty()
            if (value.length in 1..MAX_STRUCTURAL_LABEL_LEN && !value.contains('\n')) {
                labels.add(value)
            }
        }

        fun recordNodeTokens(node: AccessibilityNodeInfo) {
            val nodePkg = node.packageName?.toString()
            if (nodePkg != null && nodePkg != packageName) return

            val resId = node.viewIdResourceName
            if (!resId.isNullOrEmpty()) {
                val suffix = resId.substringAfter(":id/", resId)
                if (suffix.length <= 64) viewIds.add(suffix)
            }

            val nodeClass = node.className?.toString().orEmpty()
            val skipText = node.isEditable || node.isPassword ||
                nodeClass.contains("EditText", ignoreCase = true)
            if (skipText) return

            recordShortLabel(node.contentDescription)
            recordShortLabel(node.text)
        }

        val eventClass = event.className?.toString().orEmpty()
        if (!eventClass.contains("EditText", ignoreCase = true)) {
            recordShortLabel(event.contentDescription)
            for (item in event.text) {
                recordShortLabel(item)
            }
        }

        val source = runCatching { event.source }.getOrNull() ?: return NavigationClickContext(
            packageName = packageName,
            clickedViewIds = viewIds,
            clickedLabels = labels,
        )

        try {
            val srcPkg = source.packageName?.toString()
            if (srcPkg == null || srcPkg == packageName) {
                recordNodeTokens(source)

                // Walk a compact non-scrollable child subtree (depth <= 2, childCount <= 6) so
                // container tab clicks (e.g., FrameLayout wrapping ImageView/TextView) expose their label.
                if (!source.isScrollable && source.childCount <= MAX_SELECTED_SUBTREE_CHILDREN) {
                    val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
                    for (i in 0 until source.childCount) {
                        val child = runCatching { source.getChild(i) }.getOrNull() ?: continue
                        queue.addLast(child to 1)
                    }
                    try {
                        while (queue.isNotEmpty()) {
                            val (node, depth) = queue.removeFirst()
                            try {
                                recordNodeTokens(node)
                                if (depth < 2 && !node.isScrollable && node.childCount <= MAX_SELECTED_SUBTREE_CHILDREN) {
                                    for (i in 0 until node.childCount) {
                                        val grandChild = runCatching { node.getChild(i) }.getOrNull() ?: continue
                                        queue.addLast(grandChild to (depth + 1))
                                    }
                                }
                            } finally {
                                @Suppress("DEPRECATION")
                                runCatching { node.recycle() }
                            }
                        }
                    } finally {
                        while (queue.isNotEmpty()) {
                            val (leftover, _) = queue.removeFirst()
                            @Suppress("DEPRECATION")
                            runCatching { leftover.recycle() }
                        }
                    }
                }

                // If the tapped inner icon/text had no ID or label of its own, check up to 2 compact
                // non-scrollable ancestors (never climbing into a TabLayout/list holding sibling tabs).
                var ancestor: AccessibilityNodeInfo? = runCatching { source.parent }.getOrNull()
                var steps = 0
                while (ancestor != null && steps < 2) {
                    val current = ancestor
                    var next: AccessibilityNodeInfo? = null
                    try {
                        val ancestorClass = current.className?.toString().orEmpty()
                        val ancestorId = current.viewIdResourceName?.lowercase().orEmpty()
                        val isNavContainer = ancestorClass.contains("TabWidget", ignoreCase = true) ||
                            ancestorClass.contains("TabLayout", ignoreCase = true) ||
                            ancestorClass.contains("BottomNavigationView", ignoreCase = true) ||
                            ancestorId.contains("tab_bar") ||
                            ancestorId.contains("bottom_navigation") ||
                            ancestorId.contains("pivot_bar") ||
                            ancestorId.contains("navigation_bar")
                        if (current.isScrollable || current.childCount > 4 || isNavContainer) break
                        recordNodeTokens(current)
                        if (viewIds.isNotEmpty() && labels.isNotEmpty()) break
                        next = runCatching { current.parent }.getOrNull()
                    } finally {
                        @Suppress("DEPRECATION")
                        runCatching { current.recycle() }
                    }
                    ancestor = next
                    steps++
                }
                if (ancestor != null) {
                    @Suppress("DEPRECATION")
                    runCatching { ancestor.recycle() }
                }
            }
        } finally {
            @Suppress("DEPRECATION")
            runCatching { source.recycle() }
        }

        return NavigationClickContext(
            packageName = packageName,
            clickedViewIds = viewIds,
            clickedLabels = labels,
        )
    }

    /**
     * Executes an app-specific in-app navigation step away from restricted content.
     * NEVER invokes GLOBAL_ACTION_HOME and NEVER closes the social app to the Android launcher.
     */
    private fun executeInAppReturn(
        packageName: String,
        currentClassName: String,
        monotonicNow: Long,
    ): Boolean {
        val hasSafeTab = hasClickableNodeMatching(packageName) { idSuffix, label, node ->
            !node.isSelected && PathLockHomeNavigator.isSafeTabCandidate(packageName, idSuffix, label)
        }
        val hasInAppBack = hasClickableNodeMatching(packageName) { idSuffix, label, _ ->
            PathLockHomeNavigator.isInAppBackCandidate(idSuffix, label)
        }
        val isPushedViewer = PathLockHomeNavigator.isPushedViewerClass(packageName, currentClassName)

        val plan = PathLockHomeNavigator.planReturnStep(
            packageName = packageName,
            hasVisibleSafeTab = hasSafeTab,
            hasVisibleInAppBack = hasInAppBack,
            isPushedViewer = isPushedViewer,
            backAttemptsUsed = backAttempts,
        )
        _lastReturnStepSummary.value = plan.step.name

        val succeeded = when (plan.step) {
            InAppReturnStep.CLICK_HOME_TAB -> tryClickInAppHomeTab(packageName)
            InAppReturnStep.CLICK_IN_APP_BACK -> {
                val clicked = tryClickInAppBack(packageName)
                if (clicked) backAttempts++
                clicked
            }
            InAppReturnStep.PERFORM_BACK_INSIDE_VIEWER -> {
                // Strictly inside a non-root pushed viewer (never root, never GLOBAL_ACTION_HOME).
                val backed = runCatching { performGlobalAction(GLOBAL_ACTION_BACK) }.getOrDefault(false)
                if (backed) backAttempts++
                backed
            }
            InAppReturnStep.WAIT_IN_APP -> false
        }

        _lastActionSucceeded.value = succeeded
        if (succeeded) {
            returnAttempts++
            lastReturnStepAtMs = monotonicNow
        }
        return succeeded
    }

    private fun tryClickInAppHomeTab(packageName: String): Boolean =
        findAndClickNode(packageName) { idSuffix, label, node ->
            !node.isSelected && PathLockHomeNavigator.isSafeTabCandidate(packageName, idSuffix, label)
        }

    private fun tryClickInAppBack(packageName: String): Boolean =
        findAndClickNode(packageName) { idSuffix, label, _ ->
            PathLockHomeNavigator.isInAppBackCandidate(idSuffix, label)
        }

    private fun hasClickableNodeMatching(
        packageName: String,
        predicate: (idSuffix: String?, label: String?, node: AccessibilityNodeInfo) -> Boolean,
    ): Boolean = findNodeAndOptionallyClick(packageName, performClick = false, predicate = predicate)

    private fun findAndClickNode(
        packageName: String,
        predicate: (idSuffix: String?, label: String?, node: AccessibilityNodeInfo) -> Boolean,
    ): Boolean = findNodeAndOptionallyClick(packageName, performClick = true, predicate = predicate)

    private fun findNodeAndOptionallyClick(
        packageName: String,
        performClick: Boolean,
        predicate: (idSuffix: String?, label: String?, node: AccessibilityNodeInfo) -> Boolean,
    ): Boolean {
        val root = findActiveWindowRoot(packageName) ?: return false
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.addLast(root to 0)
        var visited = 0
        var matched = false

        try {
            while (queue.isNotEmpty() && visited < MAX_TRAVERSAL_NODES) {
                val (node, depth) = queue.removeFirst()
                try {
                    visited++
                    val nodePkg = node.packageName?.toString()
                    if (nodePkg != null && nodePkg != packageName) continue

                    val nodeClass = node.className?.toString().orEmpty()
                    val skipText = node.isEditable || node.isPassword ||
                        nodeClass.contains("EditText", ignoreCase = true)

                    val idSuffix = node.viewIdResourceName?.let { it.substringAfter(":id/", it) }
                    val desc = if (!skipText) node.contentDescription?.toString()?.trim()?.takeIf { it.length in 1..MAX_STRUCTURAL_LABEL_LEN } else null
                    val text = if (!skipText) node.text?.toString()?.trim()?.takeIf { it.length in 1..MAX_STRUCTURAL_LABEL_LEN } else null
                    val labelMatch = predicate(idSuffix, desc, node) || (text != null && predicate(idSuffix, text, node))

                    if (labelMatch && node.isVisibleToUser && node.isEnabled) {
                        if (!performClick) {
                            if (isClickableOrHasClickableParent(node)) {
                                matched = true
                                break
                            }
                        } else if (performClickWithParentFallback(node)) {
                            matched = true
                            break
                        }
                    }

                    if (depth < MAX_TRAVERSAL_DEPTH && visited + queue.size < MAX_TRAVERSAL_NODES) {
                        val count = node.childCount
                        for (i in 0 until count) {
                            if (visited + queue.size >= MAX_TRAVERSAL_NODES) break
                            val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                            queue.addLast(child to (depth + 1))
                        }
                    }
                } finally {
                    @Suppress("DEPRECATION")
                    runCatching { node.recycle() }
                }
            }
        } finally {
            while (queue.isNotEmpty()) {
                val (leftover, _) = queue.removeFirst()
                @Suppress("DEPRECATION")
                runCatching { leftover.recycle() }
            }
        }
        return matched
    }

    private fun isClickableOrHasClickableParent(start: AccessibilityNodeInfo): Boolean {
        if (start.isClickable) return true
        var current: AccessibilityNodeInfo? = runCatching { start.parent }.getOrNull()
        var steps = 0
        while (current != null && steps < 3) {
            val node = current
            var next: AccessibilityNodeInfo? = null
            try {
                if (node.isScrollable || node.childCount > MAX_SELECTED_SUBTREE_CHILDREN) return false
                if (node.isClickable && node.isEnabled) return true
                next = runCatching { node.parent }.getOrNull()
            } finally {
                @Suppress("DEPRECATION")
                runCatching { node.recycle() }
            }
            current = next
            steps++
        }
        if (current != null) {
            @Suppress("DEPRECATION")
            runCatching { current.recycle() }
        }
        return false
    }

    private fun performClickWithParentFallback(start: AccessibilityNodeInfo): Boolean {
        if (start.isClickable) {
            return runCatching { start.performAction(AccessibilityNodeInfo.ACTION_CLICK) }.getOrDefault(false)
        }
        var current: AccessibilityNodeInfo? = runCatching { start.parent }.getOrNull()
        var steps = 0
        while (current != null && steps < 3) {
            val node = current
            var next: AccessibilityNodeInfo? = null
            try {
                if (node.isScrollable || node.childCount > MAX_SELECTED_SUBTREE_CHILDREN) return false
                if (node.isClickable && node.isEnabled) {
                    return runCatching { node.performAction(AccessibilityNodeInfo.ACTION_CLICK) }.getOrDefault(false)
                }
                next = runCatching { node.parent }.getOrNull()
            } finally {
                @Suppress("DEPRECATION")
                runCatching { node.recycle() }
            }
            current = next
            steps++
        }
        if (current != null) {
            @Suppress("DEPRECATION")
            runCatching { current.recycle() }
        }
        return false
    }

    private fun eventTypeName(eventType: Int): String = when (eventType) {
        AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> "TYPE_WINDOW_STATE_CHANGED"
        AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED -> "TYPE_WINDOW_CONTENT_CHANGED"
        AccessibilityEvent.TYPE_VIEW_SELECTED -> "TYPE_VIEW_SELECTED"
        AccessibilityEvent.TYPE_VIEW_CLICKED -> "TYPE_VIEW_CLICKED"
        AccessibilityEvent.TYPE_VIEW_SCROLLED -> "TYPE_VIEW_SCROLLED"
        else -> "EVENT_$eventType"
    }

    companion object {
        private const val EVENT_THROTTLE_MS = 200L
        private const val MAX_TRAVERSAL_DEPTH = 26
        private const val MAX_TRAVERSAL_NODES = 420
        private const val MAX_STRUCTURAL_LABEL_LEN = 48
        private const val MAX_VISIBLE_TEXT_LEN = 32
        private const val MAX_SELECTED_SUBTREE_CHILDREN = 6
        private const val MAX_SELECTED_PROPAGATION_DEPTH = 3

        private val _isConnected = MutableStateFlow(false)
        val isConnected: StateFlow<Boolean> = _isConnected.asStateFlow()

        private val _lastBlockedSummary = MutableStateFlow<String?>(null)
        val lastBlockedSummary: StateFlow<String?> = _lastBlockedSummary.asStateFlow()

        private val _lastDecisionSummary = MutableStateFlow<String?>(null)
        val lastDecisionSummary: StateFlow<String?> = _lastDecisionSummary.asStateFlow()

        private val _lastEventTypeSummary = MutableStateFlow<String?>(null)
        val lastEventTypeSummary: StateFlow<String?> = _lastEventTypeSummary.asStateFlow()

        private val _lastReturnStepSummary = MutableStateFlow<String?>(null)
        val lastReturnStepSummary: StateFlow<String?> = _lastReturnStepSummary.asStateFlow()

        private val _lastDestinationVerified = MutableStateFlow<Boolean?>(null)
        val lastDestinationVerified: StateFlow<Boolean?> = _lastDestinationVerified.asStateFlow()

        private val _lastActionSucceeded = MutableStateFlow<Boolean?>(null)
        val lastActionSucceeded: StateFlow<Boolean?> = _lastActionSucceeded.asStateFlow()

        private val _lastMonitoredEventAtMs = MutableStateFlow(0L)
        val lastMonitoredEventAtMs: StateFlow<Long> = _lastMonitoredEventAtMs.asStateFlow()
    }
}
