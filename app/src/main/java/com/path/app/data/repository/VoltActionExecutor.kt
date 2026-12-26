package com.path.app.data.repository

import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.pathlock.PathLockPermissionStatus
import com.path.app.domain.pathlock.PathLockStateController
import com.path.app.domain.repository.PathDataRepository
import com.path.app.domain.repository.PathResult
import kotlinx.serialization.json.*
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID

/**
 * Navigation targets emitted by guard-rail VOLT actions so sensitive flows
 * (e.g., PATH LOCK deactivation challenge or Accessibility settings) can NEVER
 * be bypassed silently inside chat.
 */
object VoltNavigationTargets {
    const val LOCK_DEACTIVATE_OVERLAY = "lock_deactivate_overlay"
    const val LOCK_ACCESSIBILITY_SETTINGS = "lock_accessibility_settings"
    const val SCREEN_PREFIX = "screen:"

    fun screenTarget(destination: String): String = "$SCREEN_PREFIX${destination.trim().lowercase()}"
}

data class VoltActionSpec(
    val actionType: String,
    val roles: Set<UserRole>,
    val consumesQuota: Boolean = true,
    val sensitive: Boolean = false,
)

data class VoltExecutionResult(
    val message: String,
    val consumesQuota: Boolean = true,
    val navigationTarget: String? = null,
    val localVerified: Boolean = true,
    val syncStatusOverride: VoltSyncStatus? = null,
)

/**
 * Canonical role-aware catalog matching auth-broker/src/voltActions.ts 1:1.
 * Defense-in-depth: Android validates role permissions even if a payload originates
 * offline, from cache, or from a misbehaving server response.
 */
object VoltActionCatalog {
    private val ALL = setOf(UserRole.STUDENT, UserRole.TEACHER, UserRole.PARENT)
    private val STUDENT = setOf(UserRole.STUDENT)
    private val TEACHER = setOf(UserRole.TEACHER)
    private val PARENT = setOf(UserRole.PARENT)
    private val STU_TEACHER = setOf(UserRole.STUDENT, UserRole.TEACHER)
    private val PARENT_STU = setOf(UserRole.PARENT, UserRole.STUDENT)

    val specs: Map<String, VoltActionSpec> = listOf(
        // All authenticated roles
        VoltActionSpec("set_theme", ALL),
        VoltActionSpec("update_appearance", ALL),
        VoltActionSpec("update_settings", ALL),
        VoltActionSpec("update_privacy_settings", ALL),
        VoltActionSpec("update_profile", ALL),
        VoltActionSpec("update_notification_preferences", ALL),
        VoltActionSpec("mark_notification_read", ALL),
        VoltActionSpec("mark_all_notifications_read", ALL),
        VoltActionSpec("revoke_session", ALL, sensitive = true),
        VoltActionSpec("revoke_other_sessions", ALL, sensitive = true),
        VoltActionSpec("create_local_backup", ALL),
        VoltActionSpec("verify_backup", ALL),
        VoltActionSpec("sync_now", ALL, consumesQuota = false),
        VoltActionSpec("block_user", ALL, sensitive = true),
        VoltActionSpec("unblock_user", ALL),
        VoltActionSpec("clear_volt_history", ALL, consumesQuota = false, sensitive = true),
        VoltActionSpec("navigate_to_screen", ALL, consumesQuota = false),
        VoltActionSpec("query_path_summary", ALL, consumesQuota = false),

        // Student planner, task notes, focus timer & study plans
        VoltActionSpec("create_task", STUDENT),
        VoltActionSpec("update_task", STUDENT),
        VoltActionSpec("complete_task", STUDENT),
        VoltActionSpec("uncomplete_task", STUDENT),
        VoltActionSpec("delete_task", STUDENT, sensitive = true),
        VoltActionSpec("dismiss_planner_suggestion", STUDENT),
        VoltActionSpec("claim_freedom_reward", STUDENT),
        VoltActionSpec("record_focus_session", STUDENT),
        VoltActionSpec("start_planner_day", STUDENT),
        VoltActionSpec("toggle_planner_timer_pause", STUDENT),
        VoltActionSpec("reset_planner_timer", STUDENT),
        VoltActionSpec("select_focus_task", STUDENT),
        VoltActionSpec("create_study_plan", STUDENT),
        VoltActionSpec("toggle_study_plan_item", STUDENT),
        VoltActionSpec("toggle_study_plan_topic", STUDENT),
        VoltActionSpec("toggle_revision_recommendation", STUDENT),

        // Student PATH LOCK (guard-rail actions never bypass countdown/paragraph/permissions)
        VoltActionSpec("update_app_restriction", STUDENT, sensitive = true),
        VoltActionSpec("activate_path_lock", STUDENT),
        VoltActionSpec("update_path_lock_schedule", STUDENT),
        VoltActionSpec("open_path_lock_deactivate", STUDENT, consumesQuota = false),
        VoltActionSpec("open_path_lock_permissions", STUDENT, consumesQuota = false),

        // Classrooms, homework, exams, chat, social
        VoltActionSpec("join_classroom_by_code", STU_TEACHER),
        VoltActionSpec("send_classroom_message", STU_TEACHER),
        VoltActionSpec("submit_homework", STUDENT),
        VoltActionSpec("submit_exam", STUDENT, sensitive = true),
        VoltActionSpec("mark_rank_event_viewed", STU_TEACHER),
        VoltActionSpec("add_friend", STU_TEACHER),
        VoltActionSpec("respond_friend_request", STU_TEACHER),
        VoltActionSpec("remove_friend", STU_TEACHER, sensitive = true),
        VoltActionSpec("create_group", STU_TEACHER),
        VoltActionSpec("join_group_by_code", STU_TEACHER),
        VoltActionSpec("regenerate_group_invite", STU_TEACHER),
        VoltActionSpec("create_challenge", STUDENT),
        VoltActionSpec("create_challenge_from_template", STUDENT),

        // Teacher-only & collaborative SmartMark
        VoltActionSpec("create_classroom", TEACHER),
        VoltActionSpec("regenerate_classroom_invite", TEACHER),
        VoltActionSpec("revoke_classroom_invite", TEACHER, sensitive = true),
        VoltActionSpec("create_homework", TEACHER),
        VoltActionSpec("create_exam", TEACHER),
        VoltActionSpec("grade_exam_submission", TEACHER, sensitive = true),
        VoltActionSpec("create_smartmark_assignment", TEACHER),
        VoltActionSpec("save_smartmark_mark_scheme", TEACHER),
        VoltActionSpec("run_smartmark_ai_grade", TEACHER),
        VoltActionSpec("override_smartmark_score", TEACHER, sensitive = true),
        VoltActionSpec("release_smartmark_submission", TEACHER, sensitive = true),
        VoltActionSpec("add_smartmark_submission", STU_TEACHER),
        VoltActionSpec("attach_smartmark_file_metadata", TEACHER),
        VoltActionSpec("add_question_bank_entry", TEACHER),

        // Parent / Student linking & Parent monitoring (read-only over student academics)
        VoltActionSpec("create_parent_invite", PARENT),
        VoltActionSpec("approve_parent_invite", STUDENT, sensitive = true),
        VoltActionSpec("revoke_parent_link", PARENT_STU, sensitive = true),
        VoltActionSpec("acknowledge_low_mark_alert", PARENT),
        VoltActionSpec("generate_weekly_parent_report", PARENT),
    ).associateBy { it.actionType }

    private val aliases: Map<String, String> = mapOf(
        "add_task" to "create_task",
        "create_planner_task" to "create_task",
        "planner_action" to "create_task",
        "change_theme" to "set_theme",
        "switch_theme" to "set_theme",
        "deactivate_path_lock" to "open_path_lock_deactivate",
        "disable_path_lock" to "open_path_lock_deactivate",
        "turn_off_path_lock" to "open_path_lock_deactivate",
        "mark_all_read" to "mark_all_notifications_read",
        "submit_smartmark" to "add_smartmark_submission",
        "create_smartmark_submission" to "add_smartmark_submission",
        "attach_smartmark_file" to "attach_smartmark_file_metadata",
        "clear_chat_history" to "clear_volt_history",
        "clear_conversation" to "clear_volt_history",
        "open_screen" to "navigate_to_screen",
        "go_to_screen" to "navigate_to_screen",
        "open_tab" to "navigate_to_screen",
        "get_summary" to "query_path_summary",
        "read_summary" to "query_path_summary",
        "launch_challenge_template" to "create_challenge_from_template",
        "start_challenge_template" to "create_challenge_from_template",
    )

    fun canonicalize(rawType: String): String {
        val clean = rawType.trim().lowercase()
        return aliases[clean] ?: clean
    }

    fun specFor(rawType: String): VoltActionSpec? = specs[canonicalize(rawType)]

    fun utcToday(): String = LocalDate.now(ZoneOffset.UTC).toString()

    fun isAuthorized(spec: VoltActionSpec, role: UserRole?): Boolean {
        if (role == null) return false
        return role in spec.roles
    }

    sealed interface SingleTargetResolution<out T> {
        data class Found<T>(val value: T) : SingleTargetResolution<T>
        data class Missing(val targetNameEn: String, val targetNameAr: String, val targetNameFr: String) : SingleTargetResolution<Nothing>
        data class NotFound(val detail: String) : SingleTargetResolution<Nothing>
        data class Ambiguous(val candidates: List<String>) : SingleTargetResolution<Nothing>
    }

    fun resolveWeeklyParentReportTarget(
        snapshot: PathAppSnapshot,
        studentId: String?,
        studentName: String?,
    ): SingleTargetResolution<ParentChildLink> {
        val activeLinks = snapshot.parentLinks.filter { it.status == "active" }
        val explicitId = studentId?.trim()?.takeIf { it.isNotEmpty() }
        val explicitName = studentName?.trim()?.takeIf { it.isNotEmpty() }
        return when {
            explicitId != null -> {
                activeLinks.firstOrNull { it.studentId == explicitId }
                    ?.let { SingleTargetResolution.Found(it) }
                    ?: SingleTargetResolution.NotFound("That student is not actively linked to this parent account.")
            }
            explicitName != null -> {
                val matches = activeLinks.filter { it.studentName.equals(explicitName, true) }
                    .ifEmpty { activeLinks.filter { it.studentName.contains(explicitName, true) } }
                when {
                    matches.isEmpty() -> SingleTargetResolution.NotFound("No active linked student matched \"$explicitName\".")
                    matches.size > 1 -> SingleTargetResolution.Ambiguous(matches.map { it.studentName.ifBlank { it.studentId } })
                    else -> SingleTargetResolution.Found(matches.single())
                }
            }
            activeLinks.isEmpty() -> SingleTargetResolution.Missing(
                "active linked student",
                "طالب مرتبط نشط",
                "élève lié actif",
            )
            activeLinks.size > 1 -> SingleTargetResolution.Ambiguous(
                activeLinks.map { it.studentName.ifBlank { it.studentId } },
            )
            else -> SingleTargetResolution.Found(activeLinks.single())
        }
    }

    fun resolveFreedomRewardTarget(
        snapshot: PathAppSnapshot,
        rewardId: String?,
        date: String?,
    ): SingleTargetResolution<PlannerFreedomReward> {
        val unclaimed = snapshot.plannerFreedomRewards.filter { !it.claimed }
        val explicitId = rewardId?.trim()?.takeIf { it.isNotEmpty() }
        val explicitDate = date?.trim()?.takeIf { it.isNotEmpty() }
        return when {
            explicitId != null -> {
                snapshot.plannerFreedomRewards.firstOrNull { it.id == explicitId }
                    ?.takeIf { !it.claimed }
                    ?.let { SingleTargetResolution.Found(it) }
                    ?: SingleTargetResolution.NotFound("No unclaimed freedom reward found with ID \"$explicitId\".")
            }
            explicitDate != null -> {
                val matches = unclaimed.filter { it.date == explicitDate }
                when {
                    matches.isEmpty() -> SingleTargetResolution.NotFound("No unclaimed freedom reward found for date $explicitDate.")
                    matches.size > 1 -> SingleTargetResolution.Ambiguous(matches.map { "${it.date} (${it.unlockedMinutes}m)" })
                    else -> SingleTargetResolution.Found(matches.single())
                }
            }
            unclaimed.isEmpty() -> SingleTargetResolution.Missing(
                "unclaimed freedom reward",
                "مكافأة وقت حر غير مستلمة",
                "récompense non réclamée",
            )
            unclaimed.size > 1 -> SingleTargetResolution.Ambiguous(
                unclaimed.map { "${it.date} (${it.unlockedMinutes}m)" },
            )
            else -> SingleTargetResolution.Found(unclaimed.single())
        }
    }

    val smartMarkFileRoles: Set<String> = setOf("mark_scheme", "assignment_brief", "question_paper", "rubric", "reference")

    val navDestinationsByRole: Map<UserRole, Set<String>> = mapOf(
        UserRole.STUDENT to setOf(
            "home", "insights", "lock", "groups", "profile", "settings",
            "planner", "study_plan", "classrooms", "challenges",
            "notifications", "search", "scanner", "achievements",
        ),
        UserRole.TEACHER to setOf(
            "home", "classes", "assignments", "profile", "settings",
            "classrooms", "smartmark", "question_bank", "notifications", "search",
        ),
        UserRole.PARENT to setOf(
            "home", "children", "progress", "notifications", "profile", "settings",
        ),
    )

    val queryTopicsByRole: Map<UserRole, Set<String>> = mapOf(
        UserRole.STUDENT to setOf(
            "overview", "notifications", "settings", "sync_status",
            "tasks", "focus_progress", "study_plans", "challenges",
            "classrooms", "friends", "groups", "path_lock",
        ),
        UserRole.TEACHER to setOf(
            "overview", "notifications", "settings", "sync_status",
            "classrooms", "friends", "groups", "smartmark", "question_bank", "pending_grading",
        ),
        UserRole.PARENT to setOf(
            "overview", "notifications", "settings", "sync_status",
            "linked_children", "low_mark_alerts", "weekly_reports",
        ),
    )

    fun sanitizeSafeFileName(raw: String?, requireSmartMarkExt: Boolean): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.length > 200) return null
        if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(trimmed) || trimmed.contains(":") || trimmed.contains("..")) return null
        val base = trimmed.substringAfterLast('/').substringAfterLast('\\').trim()
        if (base.isEmpty() || base == "." || base == "..") return null
        if (requireSmartMarkExt) {
            val dot = base.lastIndexOf('.')
            if (dot <= 0 || dot == base.length - 1) return null
            val ext = base.substring(dot + 1).lowercase()
            if (ext !in PathConstants.SMARTMARK_ALLOWED_EXTENSIONS) return null
        }
        return base.take(120)
    }
}

enum class VoltContextScope {
    MINIMAL,
    LIGHT,
    FULL,
}

/**
 * Builds compact, sanitized, role-scoped read-only context for Path11 /api/volt/chat
 * so VOLT can answer questions about scores, achievements, tasks, progress, and
 * target existing items accurately without exposing sensitive tokens or unrelated records.
 * Supports selective scoping (MINIMAL / LIGHT / FULL) to avoid resending full app state on
 * casual greetings and unrelated general-knowledge turns.
 */
object VoltContextBuilder {
    internal const val MAX_CONTEXT_JSON_CHARS = 14_000

    private val PURE_GREETING_RE = Regex(
        """^(?:hi+|hey+|hello+|yo+|sup+|wass+up+|was+ap+|what'?s\s+up|how\s+are\s+you|how\s*r\s*u|hru|good\s+(?:morning|afternoon|evening|night)|gm|gn|bonjour+|salut+|coucou|ça\s+va|ca\s+va|bonsoir|ازيك|إزيك|ازاي+ك|عامل\s+ايه|عاملة\s+ايه|أخبارك|اخبارك|مرحبا|أهلا|اهلا|سلام|صباح\s+الخير|مساء\s+الخير|eza+y?e?k?|eza+i?c+|ez+a+y+a+k|3amel\s+eh|3amla\s+eh|salam|ahlan|marhaba|thanks?|thx|thank\s+you|merci|شكرا|شكراً|shokran|ok+|okay|cool|nice|تمام|ماشي|tamam|mashi)[!?.،,؟\s]*$""",
        RegexOption.IGNORE_CASE,
    )

    private val FULL_CONTEXT_RE = Regex(
        """\b(task|tasks|planner|plan|study\s*plan|timer|focus|pomodoro|break|streak|score|scores|point|points|rank|leaderboard|achievement|achievements|progress|homework|hw|exam|exams|quiz|class|classroom|classes|smartmark|grade|grades|grading|mark\s*scheme|submission|submit|question\s*bank|revision|friend|friends|group|groups|challenge|challenges|parent|child|report|alert|low\s*mark|reward|freedom|mohema|maham|mozakra|mzakra|wagb|wajib|emt7an|emtehan|fasl|daraga|dargat|مهمة|مهام|خطة|جدول|مؤقت|تركيز|نقاط|نقطة|ترتيب|إنجاز|انجاز|تقدم|واجب|امتحان|اختبار|فصل|صف|درجة|درجات|تصحيح|تسليم|بنك|مراجعة|صديق|أصدقاء|اصدقاء|مجموعة|تحدي|تحديات|ولي|أمر|تقرير|تنبيه|مكافأة|tâche|tâches|planning|minuteur|classe|classes|devoir|devoirs|examen|examens|note|notes|ami|amis|groupe|défi|défis|parent|rapport|alerte|révision|progrès)\b""",
        RegexOption.IGNORE_CASE,
    )

    private val LIGHT_CONTEXT_RE = Regex(
        """\b(theme|thème|dark|light|white|black|system|mode|sombre|clair|blanc|noir|language|langue|contrast|density|motion|sound|profile|privacy|setting|settings|appearance|path\s*lock|lock|sync|backup|notification|notifications|session|sessions|عربي|انجليزي|إنجليزي|فرنسي|ثيم|مظهر|ألوان|الوان|داكن|فاتح|أبيض|ابيض|أسود|اسود|تلقائي|إعدادات|اعدادات|ملفي|خصوصية|إشعارات|اشعارات|مزامنة|نسخة|احتياطي|وقف|فعل|شغل|اقفل|قفل)\b""",
        RegexOption.IGNORE_CASE,
    )

    fun selectContextScope(userMessage: String, recentHistory: List<VoltMessage>): VoltContextScope {
        val clean = userMessage.trim()
        if (clean.isEmpty()) return VoltContextScope.MINIMAL
        if (PURE_GREETING_RE.matches(clean)) return VoltContextScope.MINIMAL
        if (FULL_CONTEXT_RE.containsMatchIn(clean)) return VoltContextScope.FULL
        if (LIGHT_CONTEXT_RE.containsMatchIn(clean)) return VoltContextScope.LIGHT
        val recentText = recentHistory.takeLast(4).joinToString(" ") { it.content }
        if (clean.split(Regex("\\s+")).size <= 10 && FULL_CONTEXT_RE.containsMatchIn(recentText)) {
            return VoltContextScope.FULL
        }
        return if (LIGHT_CONTEXT_RE.containsMatchIn(recentText)) VoltContextScope.LIGHT else VoltContextScope.MINIMAL
    }

    fun buildContextJson(snapshot: PathAppSnapshot, scope: VoltContextScope = VoltContextScope.FULL): String {
        val user = snapshot.currentUser
        val role = user?.role
        val today = VoltActionCatalog.utcToday()
        val s = snapshot.settings
        if (scope == VoltContextScope.MINIMAL) {
            return buildJsonObject {
                put("todayUtc", today)
                putJsonObject("settings") {
                    put("themeMode", s.themeMode.name)
                    put("language", s.language.name)
                }
                putJsonObject("profile") {
                    put("pathPoints", user?.pathPoints ?: 0.0)
                    put("streakDays", user?.streakDays ?: 0)
                }
            }.toString()
        }
        val todayHist = snapshot.history.firstOrNull { it.date == today }
            ?: snapshot.history.maxByOrNull { it.date }
        val obj = buildJsonObject {
            put("todayUtc", today)
            putJsonObject("settings") {
                put("themeMode", s.themeMode.name)
                put("contrast", s.contrast.name)
                put("density", s.density.name)
                put("motion", s.motion.name)
                put("language", s.language.name)
                put("dailyGoalMinutes", s.dailyGoalMinutes)
                put("focusTimerMinutes", s.focusTimerMinutes)
                put("breakTimerMinutes", s.breakTimerMinutes)
                put("soundEffectsEnabled", s.soundEffectsEnabled)
                put("pushNotificationsEnabled", s.pushNotificationsEnabled)
                put("offlineModeEnabled", s.offlineModeEnabled)
            }
            putJsonObject("profile") {
                put("fullName", user?.fullName?.take(60).orEmpty())
                put("username", user?.username?.take(40).orEmpty())
                put("pathPoints", user?.pathPoints ?: 0.0)
                put("streakDays", user?.streakDays ?: 0)
                if (!user?.goals.isNullOrEmpty()) {
                    putJsonArray("goals") { user?.goals?.take(6)?.forEach { add(it.take(40)) } }
                }
            }
            if (scope == VoltContextScope.LIGHT) {
                if (role == UserRole.STUDENT) {
                    putJsonObject("pathLock") {
                        put("status", snapshot.pathLock.status.name)
                        put("permissionStatus", snapshot.pathLock.permissionStatus.name)
                        put("scheduleEnabled", snapshot.pathLock.scheduleEnabled)
                    }
                }
                return@buildJsonObject
            }
            putJsonObject("progress") {
                put("todayCompletionPercent", todayHist?.completionPercent ?: 0.0)
                put("todayFocusMinutes", todayHist?.focusMinutes ?: 0)
                put("unlockedAchievements", snapshot.achievements.count { it.unlocked })
                put("totalAchievements", snapshot.achievements.size)
                put("unreadNotifications", snapshot.notifications.count { !it.read })
                put("backupCount", snapshot.backups.size)
                put("pendingSyncCount", snapshot.pendingSyncCount)
                putJsonArray("recentHistory") {
                    snapshot.history.sortedByDescending { it.date }.take(7).forEach { h ->
                        addJsonObject {
                            put("date", h.date)
                            put("done", h.requiredCompleted)
                            put("total", h.requiredTotal)
                            put("completionPct", h.completionPercent)
                            put("focusMin", h.focusMinutes)
                        }
                    }
                }
            }
            if (snapshot.achievements.isNotEmpty()) {
                putJsonArray("achievements") {
                    snapshot.achievements.sortedByDescending { it.unlocked }.take(10).forEach { a ->
                        addJsonObject {
                            put("title", a.title.take(50))
                            put("unlocked", a.unlocked)
                            if (!a.unlocked) {
                                put("progress", a.progress)
                                put("target", a.target)
                            }
                        }
                    }
                }
            }
            if (snapshot.notifications.isNotEmpty()) {
                putJsonArray("recentNotifications") {
                    snapshot.notifications.take(6).forEach { n ->
                        addJsonObject {
                            put("title", n.title.take(60))
                            put("read", n.read)
                        }
                    }
                }
            }
            if (role == UserRole.STUDENT) {
                putJsonObject("pathLock") {
                    put("status", snapshot.pathLock.status.name)
                    put("permissionStatus", snapshot.pathLock.permissionStatus.name)
                    put("scheduleEnabled", snapshot.pathLock.scheduleEnabled)
                    put("scheduleStart", snapshot.pathLock.scheduleStart)
                    put("scheduleEnd", snapshot.pathLock.scheduleEnd)
                    put("restrictedAppsCount", snapshot.pathLock.configs.count { it.value.enabled })
                    putJsonArray("restrictedApps") {
                        snapshot.pathLock.configs.values.filter { it.enabled }.take(10).forEach { cfg ->
                            addJsonObject {
                                put("appId", cfg.appId.take(40))
                                put("mode", cfg.mode.name)
                            }
                        }
                    }
                }
                val timer = snapshot.dailyPlannerTimer
                putJsonObject("plannerTimer") {
                    put("dayStarted", timer.dayStarted)
                    put("running", timer.running)
                    put("phase", timer.phase.name)
                    put("remainingSeconds", timer.remainingSeconds)
                    put("completedFocusSessions", timer.completedFocusSessions)
                    put("totalFocusMinutes", timer.totalFocusSeconds / 60)
                    timer.activeTaskId?.let { put("activeTaskId", it) }
                }
                putJsonArray("tasks") {
                    snapshot.tasks.take(25).forEach { t ->
                        addJsonObject {
                            put("id", t.id)
                            put("title", t.title.take(80))
                            if (t.subject.isNotBlank()) put("subject", t.subject.take(40))
                            put("date", t.scheduledDate)
                            t.startTime?.let { put("startTime", it) }
                            put("done", t.completed)
                            put("required", t.isRequired)
                            put("mins", t.durationMinutes)
                            if (t.focusedSeconds > 0) put("focusedMin", t.focusedSeconds / 60)
                            if (t.notes.isNotBlank()) put("notes", t.notes.take(100))
                        }
                    }
                }
                putJsonArray("focusSessions") {
                    snapshot.focusSessions.sortedByDescending { it.endedAt }.take(10).forEach { fs ->
                        addJsonObject {
                            put("subject", fs.subject.take(40))
                            put("plannedMin", fs.plannedMinutes)
                            put("completedMin", fs.completedMinutes)
                            put("completed", fs.completed)
                        }
                    }
                }
                putJsonArray("studyPlans") {
                    snapshot.studyPlans.take(5).forEach { p ->
                        addJsonObject {
                            put("id", p.id)
                            put("title", p.title.take(60))
                            put("examDate", p.examDate)
                            put("doneItems", p.items.count { it.completed })
                            put("totalItems", p.items.size)
                        }
                    }
                }
                putJsonArray("revisionRecommendations") {
                    snapshot.revisionRecommendations.take(8).forEach { r ->
                        addJsonObject {
                            put("id", r.id)
                            put("subject", r.subject.take(40))
                            put("topic", r.topic.take(60))
                            put("priority", r.priority)
                            put("done", r.completed)
                        }
                    }
                }
            }
            if (role == UserRole.STUDENT || role == UserRole.TEACHER) {
                putJsonArray("classrooms") {
                    snapshot.classrooms.take(8).forEach { c ->
                        addJsonObject {
                            put("id", c.id)
                            put("name", c.name.take(60))
                            put("subject", c.subject.take(40))
                            put("code", c.inviteCode)
                            put("hwCount", c.homework.size)
                            put("examCount", c.exams.size)
                            if (c.homework.isNotEmpty()) {
                                putJsonArray("homework") {
                                    c.homework.take(5).forEach { hw ->
                                        addJsonObject {
                                            put("id", hw.id)
                                            put("title", hw.title.take(60))
                                            put("dueDate", hw.dueDate)
                                            put("totalMarks", hw.totalMarks)
                                            if (role == UserRole.STUDENT) {
                                                put("submitted", hw.mySubmitted)
                                                hw.myMarksEarned?.let { put("score", it) }
                                            } else {
                                                put("submittedCount", hw.submittedCount)
                                            }
                                        }
                                    }
                                }
                            }
                            if (c.exams.isNotEmpty()) {
                                putJsonArray("exams") {
                                    c.exams.take(4).forEach { ex ->
                                        addJsonObject {
                                            put("id", ex.id)
                                            put("title", ex.title.take(60))
                                            put("dueDate", ex.dueDate)
                                            put("mins", ex.durationMinutes)
                                            put("totalMarks", ex.totalMarks)
                                            if (role == UserRole.STUDENT) {
                                                put("submitted", ex.submitted)
                                                ex.marksEarned?.let { put("score", it) }
                                            }
                                        }
                                    }
                                }
                            }
                            if (c.messages.isNotEmpty()) {
                                putJsonArray("recentMessages") {
                                    c.messages.takeLast(3).forEach { msg ->
                                        addJsonObject {
                                            put("sender", msg.senderName.take(30))
                                            put("text", msg.text.take(80))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                putJsonArray("friends") {
                    snapshot.friends.take(10).forEach { f ->
                        addJsonObject {
                            put("userId", f.userId)
                            put("username", f.username.take(40))
                            put("status", f.status)
                            put("points", f.points)
                            put("streak", f.streakDays)
                        }
                    }
                }
                putJsonArray("groups") {
                    snapshot.groups.take(6).forEach { g ->
                        addJsonObject {
                            put("id", g.id)
                            put("name", g.name.take(50))
                            put("code", g.inviteCode)
                            put("members", g.memberNames.size)
                        }
                    }
                }
                putJsonArray("challenges") {
                    snapshot.challenges.take(5).forEach { ch ->
                        addJsonObject {
                            put("id", ch.id)
                            put("title", ch.title.take(50))
                            put("format", ch.format)
                            put("days", ch.durationDays)
                            put("active", ch.isActive)
                            put("participants", ch.participants.size)
                        }
                    }
                }
                if (role == UserRole.STUDENT && snapshot.challengeTemplates.isNotEmpty()) {
                    putJsonArray("challengeTemplates") {
                        snapshot.challengeTemplates.take(8).forEach { tpl ->
                            addJsonObject {
                                put("id", tpl.id)
                                put("title", tpl.title.take(50))
                                put("format", tpl.defaultFormat)
                                put("days", tpl.defaultDurationDays)
                                put("category", tpl.category)
                            }
                        }
                    }
                }
            }
            if (role == UserRole.TEACHER) {
                putJsonArray("smartMarkAssignments") {
                    snapshot.smartMarkAssignments.take(6).forEach { a ->
                        addJsonObject {
                            put("id", a.id)
                            put("title", a.title.take(60))
                            put("subject", a.subject.take(40))
                            put("type", a.type.name)
                            put("totalMarks", a.totalMarks)
                            put("dueDate", a.dueDate)
                            put("submissionsCount", a.submissions.size)
                            if (a.submissions.isNotEmpty()) {
                                putJsonArray("submissions") {
                                    a.submissions.take(8).forEach { sub ->
                                        addJsonObject {
                                            put("id", sub.id)
                                            put("student", sub.studentName.take(40))
                                            put("status", sub.status.name)
                                            sub.finalTotalMarks?.let { put("finalMarks", it) }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                put("questionBankCount", snapshot.questionBank.size)
            }
            if (role == UserRole.PARENT) {
                putJsonArray("linkedChildren") {
                    snapshot.parentLinks.take(6).forEach { l ->
                        addJsonObject {
                            put("linkId", l.id)
                            put("studentId", l.studentId)
                            put("name", l.studentName.take(60))
                            put("status", l.status)
                            put("points", l.pathPoints)
                            put("streak", l.streakDays)
                            put("avgScore", l.avgScorePercent)
                            put("weeklyFocusMin", l.weeklyFocusMinutes)
                            if (l.releasedAssignments.isNotEmpty()) {
                                putJsonArray("releasedAssignments") {
                                    l.releasedAssignments.take(6).forEach { ra ->
                                        addJsonObject {
                                            put("assignmentId", ra.assignmentId)
                                            put("status", ra.status.name)
                                            ra.finalTotalMarks?.let { put("marks", it) }
                                            put("totalMarks", ra.totalMarks)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                putJsonArray("lowMarkAlerts") {
                    snapshot.parentLowMarkAlerts.filterNot { it.acknowledged }.take(6).forEach { a ->
                        addJsonObject {
                            put("id", a.id)
                            put("student", a.studentName.take(50))
                            put("assessment", a.assessmentTitle.take(60))
                            put("score", a.scorePercent)
                        }
                    }
                }
            }
        }
        val raw = obj.toString()
        return if (raw.length <= MAX_CONTEXT_JSON_CHARS) raw else raw.take(MAX_CONTEXT_JSON_CHARS)
    }
}

/**
 * Deterministic offline parser for essential local commands when Path11 is unreachable.
 * Never fabricates AI Q&A — only creates safe confirmation cards for exact known commands.
 */
object VoltOfflineCommandParser {
    private val ARABIC_LIGHT_WORDS = listOf("فاتح", "أبيض", "ابيض", "نهاري", "مضيء", "مضئ")
    private val ARABIC_DARK_WORDS = listOf("داكن", "مظلم", "أسود", "اسود", "ليلي", "غامق")
    private val ARABIC_SYSTEM_WORDS = listOf("نظام", "تلقائي", "تلقائى", "افتراضي", "افتراضى")
    private val THEME_CONTEXT_WORDS = listOf("theme", "mode", "ثيم", "المظهر", "مظهر", "وضع", "thème")

    fun parse(text: String, language: AppLanguage): VoltPendingAction? {
        val clean = text.trim()
        if (clean.isEmpty()) return null
        val lower = clean.lowercase()
        val hasThemeContext = THEME_CONTEXT_WORDS.any { lower.contains(it) }

        // Theme commands (EN, AR, FR & mixed Arabic/English)
        val wantsLight = lower.contains("light mode") || lower.contains("light theme") ||
            lower.contains("white theme") || lower.contains("white mode") ||
            lower.contains("theme to white") || lower.contains("theme to light") ||
            lower.contains("black to white") || lower.contains("dark to light") ||
            lower.contains("الوضع الفاتح") || lower.contains("المظهر الفاتح") ||
            lower.contains("الثيم الأبيض") || lower.contains("الثيم الابيض") ||
            lower.contains("الثيم الفاتح") || lower.contains("thème clair") || lower.contains("mode clair") ||
            (hasThemeContext && (ARABIC_LIGHT_WORDS.any { lower.contains(it) } || lower.contains("light") || lower.contains("white") || lower.contains("clair")))
        val wantsDark = lower.contains("dark mode") || lower.contains("dark theme") ||
            lower.contains("black theme") || lower.contains("black mode") ||
            lower.contains("theme to black") || lower.contains("theme to dark") ||
            lower.contains("white to black") || lower.contains("light to dark") ||
            lower.contains("الوضع الداكن") || lower.contains("المظهر الداكن") ||
            lower.contains("الثيم الأسود") || lower.contains("الثيم الاسود") ||
            lower.contains("الثيم الداكن") || lower.contains("thème sombre") || lower.contains("mode sombre") ||
            (hasThemeContext && (ARABIC_DARK_WORDS.any { lower.contains(it) } || lower.contains("dark") || lower.contains("black") || lower.contains("sombre")))
        val wantsSystem = lower.contains("system theme") || lower.contains("system mode") ||
            lower.contains("theme to system") || lower.contains("auto theme") ||
            lower.contains("وضع النظام") || lower.contains("ثيم النظام") ||
            lower.contains("مظهر النظام") || lower.contains("thème système") ||
            (hasThemeContext && (ARABIC_SYSTEM_WORDS.any { lower.contains(it) } || lower.contains("system") || lower.contains("auto") || lower.contains("système")))
        if (wantsLight || wantsDark || wantsSystem) {
            // For "from dark to light" / "من أسود إلى أبيض" prefer the destination word appearing last.
            val mode = when {
                wantsLight && wantsDark -> {
                    val lightPos = maxOf(
                        lower.lastIndexOf("light"),
                        lower.lastIndexOf("white"),
                        lower.lastIndexOf("clair"),
                        ARABIC_LIGHT_WORDS.maxOf { lower.lastIndexOf(it) },
                    )
                    val darkPos = maxOf(
                        lower.lastIndexOf("dark"),
                        lower.lastIndexOf("black"),
                        lower.lastIndexOf("sombre"),
                        ARABIC_DARK_WORDS.maxOf { lower.lastIndexOf(it) },
                    )
                    if (lightPos >= darkPos) ThemeMode.LIGHT else ThemeMode.DARK
                }
                wantsLight -> ThemeMode.LIGHT
                wantsDark -> ThemeMode.DARK
                else -> ThemeMode.SYSTEM
            }
            val label = localizedThemeName(mode, language)
            return VoltPendingAction(
                id = "vact_${UUID.randomUUID().toString().take(8)}",
                actionType = "set_theme",
                summary = language.tx("Switch theme to $label", "تغيير المظهر إلى $label", "Passer le thème en $label"),
                paramsJson = buildJsonObject { put("themeMode", mode.name) }.toString(),
                consumesQuota = true,
            )
        }

        // Language switch commands (EN, AR, FR & mixed)
        val hasLangContext = lower.contains("language") || lower.contains("langue") ||
            lower.contains("لغة") || lower.contains("اللغة") || lower.contains("للغة")
        if (hasLangContext) {
            val targetLang = when {
                lower.contains("arabic") || lower.contains("arabe") || lower.contains("عربي") || lower.contains("عربى") || lower.contains("عربية") -> AppLanguage.AR
                lower.contains("english") || lower.contains("anglais") || lower.contains("إنجليزي") || lower.contains("انجليزي") || lower.contains("إنجليزية") -> AppLanguage.EN
                lower.contains("french") || lower.contains("français") || lower.contains("francais") || lower.contains("فرنسي") || lower.contains("فرنسية") -> AppLanguage.FR
                else -> null
            }
            if (targetLang != null) {
                val langLabel = when (targetLang) {
                    AppLanguage.AR -> language.tx("Arabic", "العربية", "arabe")
                    AppLanguage.EN -> language.tx("English", "الإنجليزية", "anglais")
                    AppLanguage.FR -> language.tx("French", "الفرنسية", "français")
                }
                return VoltPendingAction(
                    id = "vact_${UUID.randomUUID().toString().take(8)}",
                    actionType = "update_appearance",
                    summary = language.tx("Switch language to $langLabel", "تغيير اللغة إلى $langLabel", "Passer la langue en $langLabel"),
                    paramsJson = buildJsonObject { put("language", targetLang.name) }.toString(),
                    consumesQuota = true,
                )
            }
        }

        // Guard-rail PATH LOCK deactivation redirect (EN, AR, FR & mixed)
        val lockTarget = lower.contains("path lock") || lower.contains("pathlock") || lower.contains("باث لوك")
        val wantsDeactivateLock = lockTarget && (
            lower.contains("deactivate") || lower.contains("turn off") || lower.contains("disable") ||
                lower.contains("désactiver") || lower.contains("desactiver") ||
                lower.contains("إيقاف") || lower.contains("ايقاف") || lower.contains("وقف") ||
                lower.contains("أوقف") || lower.contains("اطفي") || lower.contains("أطفئ") ||
                lower.contains("تعطيل") || lower.contains("اقفل")
            )
        if (wantsDeactivateLock) {
            return VoltPendingAction(
                id = "vact_${UUID.randomUUID().toString().take(8)}",
                actionType = "open_path_lock_deactivate",
                summary = language.tx(
                    "Open PATH LOCK deactivation challenge (verification required)",
                    "فتح شاشة تحدي إيقاف PATH LOCK (مطلوب التحقق)",
                    "Ouvrir le défi de désactivation PATH LOCK",
                ),
                paramsJson = "{}",
                consumesQuota = false,
            )
        }

        // Mark all notifications read
        if (lower.startsWith("mark all notifications read") || lower.startsWith("clear notifications") ||
            lower.contains("كل الإشعارات كمقروءة") || lower.contains("كل الاشعارات كمقروءة") ||
            lower.contains("اقرأ كل الإشعارات") || lower.contains("امسح الإشعارات") ||
            lower.contains("tout marquer comme lu")
        ) {
            return VoltPendingAction(
                id = "vact_${UUID.randomUUID().toString().take(8)}",
                actionType = "mark_all_notifications_read",
                summary = language.tx("Mark all notifications as read", "تحديد كل الإشعارات كمقروءة", "Tout marquer comme lu"),
                paramsJson = "{}",
                consumesQuota = true,
            )
        }

        // Free cloud sync
        if (lower == "sync now" || lower == "sync" || lower.contains("مزامنة الآن") || lower.contains("مزامنة الان") ||
            lower.contains("حدث البيانات") || lower.contains("حدّث البيانات") || lower.contains("synchroniser maintenant")
        ) {
            return VoltPendingAction(
                id = "vact_${UUID.randomUUID().toString().take(8)}",
                actionType = "sync_now",
                summary = language.tx("Sync data with the cloud", "مزامنة البيانات مع السحابة", "Synchroniser les données"),
                paramsJson = "{}",
                consumesQuota = false,
            )
        }

        // Local backup
        if (lower.contains("create backup") || lower.contains("local backup") ||
            lower.contains("نسخة احتياطية") || lower.contains("créer une sauvegarde")
        ) {
            return VoltPendingAction(
                id = "vact_${UUID.randomUUID().toString().take(8)}",
                actionType = "create_local_backup",
                summary = language.tx("Create local backup snapshot", "إنشاء نسخة احتياطية محلية", "Créer une sauvegarde locale"),
                paramsJson = "{}",
                consumesQuota = true,
            )
        }

        // Offline task creation (EN, AR, FR & mixed Arabic/English)
        val taskPrefixRegex = Regex("^(?i)(add\\s+task|create\\s+task|add\\s+مهمة|create\\s+مهمة|أضف\\s+مهمة|اضف\\s+مهمة|أضيف\\s+مهمة|اعمل\\s+مهمة|أضف\\s+task|ajouter\\s+une?\\s+tâche)\\s*:?\\s*")
        if (taskPrefixRegex.containsMatchIn(clean)) {
            val taskTitle = clean.replaceFirst(taskPrefixRegex, "")
                .trim()
                .ifBlank { language.tx("Focused Study Block", "جلسة دراسة مركّزة", "Session d'étude") }
            val params = buildJsonObject { put("title", taskTitle) }.toString()
            return VoltPendingAction(
                id = "vact_${UUID.randomUUID().toString().take(8)}",
                actionType = "create_task",
                summary = language.tx(
                    "Add task \"$taskTitle\" to today's planner",
                    "إضافة مهمة \"$taskTitle\" إلى مخطط اليوم",
                    "Ajouter la tâche « $taskTitle » au planning du jour",
                ),
                paramsJson = params,
                consumesQuota = true,
            )
        }
        return null
    }
}

internal fun localizedThemeName(mode: ThemeMode, language: AppLanguage): String = when (mode) {
    ThemeMode.DARK -> language.tx("DARK", "الداكن", "sombre")
    ThemeMode.LIGHT -> language.tx("LIGHT", "الفاتح", "clair")
    ThemeMode.SYSTEM -> language.tx("SYSTEM", "النظام", "système")
}

internal fun parseThemeModeValue(raw: String?): ThemeMode? {
    val clean = raw?.trim().orEmpty()
    if (clean.isEmpty()) return null
    return when (clean.uppercase()) {
        "DARK", "BLACK", "NIGHT", "SOMBRE", "NOIR", "NUIT" -> ThemeMode.DARK
        "LIGHT", "WHITE", "DAY", "CLAIR", "BLANC", "JOUR" -> ThemeMode.LIGHT
        "SYSTEM", "AUTO", "DEFAULT", "SYSTÈME", "SYSTEME" -> ThemeMode.SYSTEM
        else -> when {
            Regex("^(ال)?(داكن|مظلم|أسود|اسود|ليلي|غامق)$").matches(clean) -> ThemeMode.DARK
            Regex("^(ال)?(فاتح|أبيض|ابيض|نهاري|مضيء|مضئ)$").matches(clean) -> ThemeMode.LIGHT
            Regex("^(ال)?(نظام|تلقائي|تلقائى|افتراضي|افتراضى)$").matches(clean) -> ThemeMode.SYSTEM
            else -> null
        }
    }
}

internal fun parseLanguageValue(raw: String?): AppLanguage? {
    val clean = raw?.trim().orEmpty()
    if (clean.isEmpty()) return null
    return when (clean.uppercase()) {
        "AR", "ARABIC", "ARABE" -> AppLanguage.AR
        "EN", "ENGLISH", "ANGLAIS" -> AppLanguage.EN
        "FR", "FRENCH", "FRANÇAIS", "FRANCAIS" -> AppLanguage.FR
        else -> when {
            Regex("^(اللغة\\s+)?(ال)?(عربي|عربى|عربية|عربيه)$").matches(clean) -> AppLanguage.AR
            Regex("^(اللغة\\s+)?(ال)?(إنجليزي|انجليزي|إنجليزية|انجليزية|إنكليزي)$").matches(clean) -> AppLanguage.EN
            Regex("^(اللغة\\s+)?(ال)?(فرنسي|فرنسى|فرنسية|فرنسيه)$").matches(clean) -> AppLanguage.FR
            else -> null
        }
    }
}

/**
 * Typed, role-checked executor mapping every supported VOLT action directly to
 * existing [PathDataRepository] methods with strict parameter validation and
 * PATH LOCK safety guarantees.
 */
class VoltActionExecutor(
    private val json: Json = Json { ignoreUnknownKeys = true },
    private val pathLockPermissionCheck: (() -> PathLockPermissionStatus)? = null,
) {
    suspend fun execute(
        action: VoltPendingAction,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
        effectiveDate: String = VoltActionCatalog.utcToday(),
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val canonicalType = VoltActionCatalog.canonicalize(action.actionType)
        val spec = VoltActionCatalog.specFor(canonicalType)
            ?: return PathResult.Error(
                lang.tx(
                    "Unsupported VOLT action: ${action.actionType}",
                    "إجراء VOLT غير مدعوم: ${action.actionType}",
                    "Action VOLT non prise en charge : ${action.actionType}",
                ),
            )

        val user = snapshot.currentUser
        val role = user?.role
            ?: return PathResult.Error(
                lang.tx(
                    "Your account role is missing. Please complete your account setup before running actions.",
                    "نوع حسابك غير محدد. يرجى إكمال إعداد حسابك قبل تنفيذ الإجراءات.",
                    "Votre rôle de compte est manquant. Veuillez terminer la configuration de votre compte.",
                ),
            )
        if (!VoltActionCatalog.isAuthorized(spec, role)) {
            return PathResult.Error(
                lang.tx(
                    "Your account role (${role.name.lowercase()}) does not have permission for this action.",
                    "ليس لديك صلاحية لتنفيذ هذا الإجراء بنوع حسابك الحالي.",
                    "Votre rôle ne vous autorise pas à exécuter cette action.",
                ),
            )
        }

        val params = parseParams(action.paramsJson, canonicalType)
        val userId = user.id

        return when (canonicalType) {
            "set_theme" -> executeSetTheme(params, lang, repository)
            "update_appearance", "update_settings" -> executeUpdateSettings(params, lang, repository)
            "update_privacy_settings" -> executeUpdatePrivacy(params, snapshot, repository)
            "update_profile" -> executeUpdateProfile(params, snapshot, repository)
            "update_notification_preferences" -> executeUpdateNotificationPrefs(params, snapshot, userId, repository)
            "mark_notification_read" -> executeMarkNotificationRead(params, snapshot, repository)
            "mark_all_notifications_read" -> {
                repository.markAllNotificationsRead()
                if (!repository.snapshot.value.notifications.all { it.read }) {
                    return PathResult.Error("Could not verify that all notifications were marked as read.")
                }
                PathResult.Success(VoltExecutionResult("Marked all notifications as read."))
            }
            "revoke_session" -> executeRevokeSession(params, snapshot, repository)
            "revoke_other_sessions" -> {
                repository.revokeOtherSessions()
                if (!repository.snapshot.value.sessions.all { it.isCurrent }) {
                    return PathResult.Error("Could not verify that other sessions were revoked.")
                }
                PathResult.Success(VoltExecutionResult("Revoked all other sessions."))
            }
            "create_local_backup" -> when (val r = repository.createLocalBackup()) {
                is PathResult.Success -> {
                    val saved = repository.snapshot.value.backups.any { it.id == r.value.id }
                    val verified = repository.verifyBackup(r.value)
                    if (!saved || verified !is PathResult.Success || !verified.value) {
                        PathResult.Error("Backup could not be verified on disk.")
                    } else {
                        PathResult.Success(VoltExecutionResult("Backup saved and SHA-256 verified: ${r.value.fileName}"))
                    }
                }
                is PathResult.Error -> r
            }
            "verify_backup" -> executeVerifyBackup(params, snapshot, repository)
            "sync_now" -> when (val r = repository.syncWithRenderIfAvailable()) {
                is PathResult.Success -> PathResult.Success(VoltExecutionResult(r.value, consumesQuota = false))
                is PathResult.Error -> r
            }
            "block_user" -> executeBlockUser(params, snapshot, repository)
            "unblock_user" -> executeUnblockUser(params, snapshot, repository)

            // Student planner, task notes, timer, study plans
            "create_task" -> executeCreateTask(params, userId, effectiveDate, repository)
            "update_task" -> executeUpdateTask(params, snapshot, repository)
            "complete_task" -> executeSetTaskCompleted(params, snapshot, true, repository)
            "uncomplete_task" -> executeSetTaskCompleted(params, snapshot, false, repository)
            "delete_task" -> executeDeleteTask(params, snapshot, repository)
            "dismiss_planner_suggestion" -> {
                val key = params.str("suggestionKey") ?: return PathResult.Error("Missing suggestionKey.")
                repository.dismissPlannerSuggestion(key)
                if (repository.snapshot.value.plannerDismissedSuggestions.none { it.suggestionKey == key }) {
                    return PathResult.Error("Could not verify dismissed planner suggestion.")
                }
                PathResult.Success(VoltExecutionResult("Dismissed planner suggestion."))
            }
            "claim_freedom_reward" -> executeClaimFreedomReward(params, snapshot, repository)
            "record_focus_session" -> executeRecordFocusSession(params, repository)
            "start_planner_day" -> {
                val task = resolveTask(params, snapshot)
                repository.startPlannerDay(task?.id)
                val timer = repository.snapshot.value.dailyPlannerTimer
                if (!timer.running) {
                    return PathResult.Error("No incomplete task is available to start today's planner timer.")
                }
                val label = task?.let { " focusing on \"${it.title}\"" }.orEmpty()
                PathResult.Success(VoltExecutionResult("Started daily planner timer$label."))
            }
            "toggle_planner_timer_pause" -> {
                val wasRunning = repository.snapshot.value.dailyPlannerTimer.running
                val hadTask = repository.snapshot.value.dailyPlannerTimer.activeTaskId != null
                repository.togglePlannerTimerPause()
                val afterTimer = repository.snapshot.value.dailyPlannerTimer
                if (hadTask && afterTimer.running == wasRunning) {
                    return PathResult.Error("Could not verify planner timer state change.")
                }
                PathResult.Success(
                    VoltExecutionResult(
                        if (afterTimer.running) "Resumed planner timer." else "Paused planner timer.",
                    ),
                )
            }
            "reset_planner_timer" -> {
                repository.resetPlannerTimer()
                if (repository.snapshot.value.dailyPlannerTimer.running) {
                    return PathResult.Error("Could not verify planner timer reset.")
                }
                PathResult.Success(VoltExecutionResult("Reset planner timer."))
            }
            "select_focus_task" -> {
                val task = resolveTask(params, snapshot)
                    ?: return PathResult.Error("Could not find that planner task.")
                repository.selectPlannerFocusTask(task.id)
                if (repository.snapshot.value.dailyPlannerTimer.activeTaskId != task.id) {
                    return PathResult.Error("Could not verify focus task selection for \"${task.title}\".")
                }
                PathResult.Success(VoltExecutionResult("Selected \"${task.title}\" as focus task."))
            }
            "create_study_plan" -> executeCreateStudyPlan(params, effectiveDate, repository)
            "toggle_study_plan_item" -> executeToggleStudyPlanItem(params, snapshot, repository)
            "toggle_study_plan_topic" -> executeToggleStudyPlanTopic(params, snapshot, repository)
            "toggle_revision_recommendation" -> executeToggleRevision(params, snapshot, repository)

            // PATH LOCK (strictly safe — never bypasses deactivation paragraph/countdown or permissions)
            "update_app_restriction" -> executeUpdateAppRestriction(params, snapshot, repository)
            "activate_path_lock" -> executeActivatePathLock(repository)
            "update_path_lock_schedule" -> executeUpdatePathLockSchedule(params, snapshot, repository)
            "open_path_lock_deactivate" -> PathResult.Success(
                VoltExecutionResult(
                    message = "Opening the PATH LOCK deactivation challenge. You must complete the verification paragraph and 10-second countdown.",
                    consumesQuota = false,
                    navigationTarget = VoltNavigationTargets.LOCK_DEACTIVATE_OVERLAY,
                    syncStatusOverride = VoltSyncStatus.NOT_APPLICABLE,
                ),
            )
            "open_path_lock_permissions" -> PathResult.Success(
                VoltExecutionResult(
                    message = "Opening Android Accessibility settings so you can grant PATH LOCK permission.",
                    consumesQuota = false,
                    navigationTarget = VoltNavigationTargets.LOCK_ACCESSIBILITY_SETTINGS,
                    syncStatusOverride = VoltSyncStatus.NOT_APPLICABLE,
                ),
            )

            // Classrooms, Homework, Exams, Chat, Social
            "join_classroom_by_code" -> {
                val code = params.str("code") ?: return PathResult.Error("Classroom invite code is required.")
                when (val r = repository.joinClassroomByCode(code)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.classrooms.none { it.id == r.value.id }) {
                            PathResult.Error("Could not verify classroom membership for \"${r.value.name}\".")
                        } else {
                            PathResult.Success(VoltExecutionResult("Joined classroom \"${r.value.name}\"."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "send_classroom_message" -> {
                val cls = when (val r = resolveClassroomStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("classroom", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that classroom.")
                }
                val rawText = params.str("text").orEmpty()
                val rawAttachment = params.str("attachmentName")
                val safeAttachment = if (rawAttachment != null) {
                    sanitizeSafeFileName(rawAttachment, requireSmartMarkExt = false)
                        ?: return PathResult.Error("Invalid attachment filename. URLs and path traversal are not allowed.")
                } else null
                if (rawText.isEmpty() && safeAttachment == null) {
                    return PathResult.Error("Message text or attachment filename is required.")
                }
                val beforeCount = cls.messages.size
                repository.sendClassroomMessage(cls.id, rawText, safeAttachment)
                val afterMsgs = repository.snapshot.value.classrooms.firstOrNull { it.id == cls.id }?.messages.orEmpty()
                val matched = afterMsgs.size > beforeCount && afterMsgs.any {
                    it.text == rawText.trim() && it.attachmentName == safeAttachment
                }
                if (!matched) {
                    return PathResult.Error("Could not verify that message was added to \"${cls.name}\".")
                }
                val attNote = safeAttachment?.let { " (attachment metadata: $it)" }.orEmpty()
                PathResult.Success(VoltExecutionResult("Sent message to \"${cls.name}\"$attNote."))
            }
            "submit_homework" -> {
                val cls = when (val r = resolveClassroomStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("classroom", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that classroom.")
                }
                val hw = when (val r = resolveHomeworkStrict(params, cls)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("homework", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that homework assignment.")
                }
                val beforeSubmittedCount = hw.submittedCount
                val isFirst = hw.submittedCount == 0
                // Never pass model/client-supplied marks — grading stays strictly teacher-side.
                repository.submitHomework(cls.id, hw.id, earnedMarks = null, isFirstSubmission = isFirst)
                val afterHw = repository.snapshot.value.classrooms
                    .firstOrNull { it.id == cls.id }
                    ?.homework
                    ?.firstOrNull { it.id == hw.id }
                if (afterHw == null || (!afterHw.mySubmitted && afterHw.submittedCount <= beforeSubmittedCount)) {
                    return PathResult.Error("Could not verify homework submission for \"${hw.title}\".")
                }
                PathResult.Success(VoltExecutionResult("Submitted homework \"${hw.title}\" in ${cls.name}."))
            }
            "submit_exam" -> {
                val cls = when (val r = resolveClassroomStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("classroom", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that classroom.")
                }
                val exam = when (val r = resolveExamStrict(params, cls)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("exam", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that exam.")
                }
                val answers = (params["answers"] as? JsonObject)
                    ?.entries
                    ?.associate { (k, v) -> k to (v.jsonPrimitive.contentOrNull ?: "") }
                    ?: emptyMap()
                when (val r = repository.submitExam(cls.id, exam.id, answers)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.examSubmissions.none { it.id == r.value.id }) {
                            PathResult.Error("Could not verify exam submission for \"${exam.title}\".")
                        } else {
                            PathResult.Success(VoltExecutionResult("Submitted exam \"${exam.title}\"."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "mark_rank_event_viewed" -> {
                val eventId = params.str("eventId") ?: return PathResult.Error("Missing rank eventId.")
                repository.markRankEventViewed(eventId)
                if (repository.snapshot.value.classroomRankEventViews.none { it.eventId == eventId && it.viewerUserId == userId }) {
                    return PathResult.Error("Could not verify rank event view state.")
                }
                PathResult.Success(VoltExecutionResult("Marked rank event as viewed."))
            }
            "add_friend" -> {
                val username = params.str("username") ?: return PathResult.Error("Username is required.")
                when (val r = repository.addFriend(username)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.friends.none { it.userId == r.value.userId }) {
                            PathResult.Error("Could not verify friend request for ${r.value.username}.")
                        } else {
                            PathResult.Success(VoltExecutionResult("Sent friend request to ${r.value.username}."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "respond_friend_request" -> {
                val friend = when (val r = resolveFriendStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("friend request", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that friend request.")
                }
                val accept = params.bool("accept") ?: return PathResult.Error("Specify accept=true or false.")
                repository.respondFriendRequest(friend.userId, accept)
                val afterFriend = repository.snapshot.value.friends.firstOrNull { it.userId == friend.userId }
                val verified = if (accept) afterFriend?.status == "accepted" else afterFriend == null
                if (!verified) {
                    return PathResult.Error("Could not verify friend request response for ${friend.username}.")
                }
                PathResult.Success(VoltExecutionResult("${if (accept) "Accepted" else "Declined"} friend request from ${friend.username}."))
            }
            "remove_friend" -> {
                val friend = when (val r = resolveFriendStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("friend", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that friend.")
                }
                repository.removeFriend(friend.userId)
                if (repository.snapshot.value.friends.any { it.userId == friend.userId }) {
                    return PathResult.Error("Could not verify friend removal for ${friend.username}.")
                }
                PathResult.Success(VoltExecutionResult("Removed ${friend.username} from friends."))
            }
            "create_group" -> {
                val name = params.str("name") ?: return PathResult.Error("Group name is required.")
                when (val r = repository.createGroup(name, params.str("description").orEmpty())) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.groups.none { it.id == r.value.id }) {
                            PathResult.Error("Could not verify study group \"${r.value.name}\".")
                        } else {
                            PathResult.Success(VoltExecutionResult("Created study group \"${r.value.name}\" (code ${r.value.inviteCode})."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "join_group_by_code" -> {
                val code = params.str("code") ?: return PathResult.Error("Group invite code is required.")
                when (val r = repository.joinGroupByCode(code)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.groups.none { it.id == r.value.id }) {
                            PathResult.Error("Could not verify membership in study group \"${r.value.name}\".")
                        } else {
                            PathResult.Success(VoltExecutionResult("Joined study group \"${r.value.name}\"."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "regenerate_group_invite" -> {
                val group = when (val r = resolveGroupStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("study group", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that study group.")
                }
                when (val r = repository.regenerateGroupInvite(group.id)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.groupInvitations.none { it.id == r.value.id && it.code == r.value.code }) {
                            PathResult.Error("Could not verify new invite code for \"${group.name}\".")
                        } else {
                            PathResult.Success(VoltExecutionResult("New invite code for \"${group.name}\": ${r.value.code}"))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "create_challenge" -> executeCreateChallenge(params, repository)

            // Teacher-only Classroom, Homework, Exam, SmartMark & Question Bank
            "create_classroom" -> {
                val name = params.str("name") ?: return PathResult.Error("Classroom name is required.")
                val subject = params.str("subject") ?: "General"
                val grade = params.str("gradeLevel").orEmpty()
                when (val r = repository.createClassroom(name, subject, grade)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.classrooms.none { it.id == r.value.id }) {
                            PathResult.Error("Could not verify classroom \"${r.value.name}\".")
                        } else {
                            PathResult.Success(VoltExecutionResult("Created classroom \"${r.value.name}\" (code ${r.value.inviteCode})."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "regenerate_classroom_invite" -> {
                val cls = when (val r = resolveClassroomStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("classroom", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that classroom.")
                }
                if (cls.teacherId != userId) {
                    return PathResult.Error("Only the classroom owner can regenerate invite codes.")
                }
                when (val r = repository.regenerateClassroomInvite(cls.id)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.classroomInvitations.none { it.id == r.value.id && it.code == r.value.code }) {
                            PathResult.Error("Could not verify new invite code for \"${cls.name}\".")
                        } else {
                            PathResult.Success(VoltExecutionResult("New classroom invite code for \"${cls.name}\": ${r.value.code}"))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "revoke_classroom_invite" -> {
                val inv = params.str("invitationId")?.let { id -> snapshot.classroomInvitations.firstOrNull { it.id == id } }
                    ?: params.str("code")?.let { code ->
                        snapshot.classroomInvitations.firstOrNull { it.code.equals(code, true) }
                    }
                    ?: return PathResult.Error("Classroom invitation not found.")
                val cls = snapshot.classrooms.firstOrNull { it.id == inv.classroomId }
                if (cls != null && cls.teacherId != userId) {
                    return PathResult.Error("Only the classroom owner can revoke invite codes.")
                }
                if (cls == null && inv.createdByUserId != userId) {
                    return PathResult.Error("Only the classroom owner can revoke invite codes.")
                }
                repository.revokeClassroomInvite(inv.id)
                if (repository.snapshot.value.classroomInvitations.firstOrNull { it.id == inv.id }?.revoked != true) {
                    return PathResult.Error("Could not verify classroom invitation revocation.")
                }
                PathResult.Success(VoltExecutionResult("Revoked classroom invitation."))
            }
            "create_homework" -> {
                val cls = when (val r = resolveClassroomStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("classroom", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Could not find that classroom.")
                }
                if (cls.teacherId != userId) {
                    return PathResult.Error("Only the classroom owner can create homework in this classroom.")
                }
                val title = params.str("title") ?: return PathResult.Error("Homework title is required.")
                val dueDate = params.str("dueDate") ?: effectiveDate
                val totalMarks = (params.double("totalMarks") ?: 100.0).coerceIn(1.0, 1000.0)
                val rawAttachment = params.str("attachmentName")
                val safeAttachment = if (rawAttachment != null) {
                    sanitizeSafeFileName(rawAttachment, requireSmartMarkExt = false)
                        ?: return PathResult.Error("Invalid attachment filename. URLs and path traversal are not allowed.")
                } else null
                val beforeCount = cls.homework.size
                repository.createHomework(cls.id, title, params.str("description").orEmpty(), dueDate, totalMarks, safeAttachment)
                val afterHw = repository.snapshot.value.classrooms.firstOrNull { it.id == cls.id }?.homework.orEmpty()
                val created = afterHw.firstOrNull { it.title == title.trim() && it.attachmentName == safeAttachment }
                if (afterHw.size <= beforeCount || created == null) {
                    return PathResult.Error("Could not verify homework \"$title\" in ${cls.name}.")
                }
                val attNote = safeAttachment?.let { " (attachment metadata: $it)" }.orEmpty()
                PathResult.Success(VoltExecutionResult("Assigned homework \"$title\" in ${cls.name}$attNote."))
            }
            "create_exam" -> executeCreateExam(params, snapshot, userId, effectiveDate, repository)
            "grade_exam_submission" -> {
                val subId = params.str("submissionId") ?: return PathResult.Error("Missing submissionId.")
                val marks = params.double("manualMarks") ?: return PathResult.Error("Missing manualMarks.")
                when (val r = repository.gradeExamSubmission(subId, marks)) {
                    is PathResult.Success -> {
                        val saved = repository.snapshot.value.examSubmissions.firstOrNull { it.id == subId }
                        if (saved == null || saved.marksEarned != r.value.marksEarned) {
                            PathResult.Error("Could not verify graded exam marks.")
                        } else {
                            PathResult.Success(VoltExecutionResult("Graded exam submission: ${r.value.marksEarned} marks."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "create_smartmark_assignment" -> executeCreateSmartMark(params, snapshot, userId, effectiveDate, repository)
            "save_smartmark_mark_scheme" -> executeSaveMarkScheme(params, snapshot, userId, repository)
            "run_smartmark_ai_grade" -> executeRunSmartMarkGrade(params, snapshot, userId, repository)
            "override_smartmark_score" -> executeOverrideSmartMarkScore(params, snapshot, userId, repository)
            "release_smartmark_submission" -> executeReleaseSmartMark(params, snapshot, userId, repository)
            "add_smartmark_submission" -> executeAddSmartMarkSubmission(params, snapshot, userId, role, lang, repository)
            "attach_smartmark_file_metadata" -> executeAttachSmartMarkFileMetadata(params, snapshot, userId, role, lang, repository)
            "add_question_bank_entry" -> executeAddQuestionBank(params, repository)
            "clear_volt_history" -> executeClearVoltHistory(lang, repository)
            "navigate_to_screen" -> executeNavigateToScreen(params, role, lang)
            "query_path_summary" -> executeQueryPathSummary(params, snapshot, role, lang)
            "create_challenge_from_template" -> executeCreateChallengeFromTemplate(params, snapshot, lang, repository)

            // Parent & Linking
            "create_parent_invite" -> {
                val studentUsername = params.str("studentUsername")
                    ?: return PathResult.Error("Student username is required.")
                when (val r = repository.createParentInvite(studentUsername)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.parentInvitations.none { it.code == r.value.code }) {
                            PathResult.Error("Could not verify generated parent invite code.")
                        } else {
                            PathResult.Success(VoltExecutionResult("Parent invite code generated: ${r.value.code} (expires in 24h)."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "approve_parent_invite" -> {
                val code = params.str("code") ?: return PathResult.Error("Invite code is required.")
                when (val r = repository.approveParentInvite(code)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.parentLinks.none { it.id == r.value.id }) {
                            PathResult.Error("Could not verify approved parent link.")
                        } else {
                            PathResult.Success(VoltExecutionResult("Approved parent link."))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            "revoke_parent_link" -> {
                val link = when (val r = resolveParentLinkStrict(params, snapshot)) {
                    is ResolveResult.Found -> r.value
                    is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("parent link", r.labels, lang))
                    ResolveResult.NotFound -> return PathResult.Error("Parent link not found.")
                }
                repository.revokeParentLink(link.id)
                val afterLink = repository.snapshot.value.parentLinks.firstOrNull { it.id == link.id }
                if (afterLink != null && afterLink.status != "revoked") {
                    return PathResult.Error("Could not verify parent link revocation.")
                }
                PathResult.Success(VoltExecutionResult("Revoked parent link for ${link.studentName}."))
            }
            "acknowledge_low_mark_alert" -> {
                val alertId = params.str("alertId") ?: return PathResult.Error("Missing alertId.")
                if (snapshot.parentLowMarkAlerts.none { it.id == alertId }) {
                    return PathResult.Error("Low-mark alert not found.")
                }
                repository.acknowledgeLowMarkAlert(alertId)
                if (repository.snapshot.value.parentLowMarkAlerts.firstOrNull { it.id == alertId }?.acknowledged != true) {
                    return PathResult.Error("Could not verify low-mark alert acknowledgement.")
                }
                PathResult.Success(VoltExecutionResult("Acknowledged low-mark alert."))
            }
            "generate_weekly_parent_report" -> {
                val studentId = when (
                    val target = VoltActionCatalog.resolveWeeklyParentReportTarget(
                        snapshot = snapshot,
                        studentId = params.str("studentId"),
                        studentName = params.str("studentName"),
                    )
                ) {
                    is VoltActionCatalog.SingleTargetResolution.Found -> target.value.studentId
                    is VoltActionCatalog.SingleTargetResolution.Missing -> return PathResult.Error("No active linked student found.")
                    is VoltActionCatalog.SingleTargetResolution.NotFound -> return PathResult.Error(target.detail)
                    is VoltActionCatalog.SingleTargetResolution.Ambiguous -> return PathResult.Error(
                        ambiguousMessage("linked student", target.candidates, lang),
                    )
                }
                when (val r = repository.generateWeeklyParentReport(studentId)) {
                    is PathResult.Success -> {
                        if (repository.snapshot.value.parentWeeklyReports.none { it.id == r.value.id }) {
                            PathResult.Error("Could not verify saved weekly parent report.")
                        } else {
                            PathResult.Success(VoltExecutionResult(r.value.summaryText))
                        }
                    }
                    is PathResult.Error -> r
                }
            }
            else -> PathResult.Error("Unsupported VOLT action: $canonicalType")
        }
    }

    private suspend fun executeSetTheme(params: JsonObject, lang: AppLanguage, repository: PathDataRepository): PathResult<VoltExecutionResult> {
        val raw = params.str("themeMode")
            ?: return PathResult.Error(
                lang.tx(
                    "Specify a valid theme: DARK, LIGHT, or SYSTEM.",
                    "حدد مظهراً صالحاً: داكن، فاتح، أو النظام.",
                    "Précisez un thème valide : sombre, clair ou système.",
                ),
            )
        val mode = parseThemeModeValue(raw)
            ?: return PathResult.Error(
                lang.tx(
                    "Invalid theme mode: $raw",
                    "وضع المظهر غير صالح: $raw",
                    "Mode de thème invalide : $raw",
                ),
            )
        repository.updateSettings { it.copy(themeMode = mode) }
        if (repository.snapshot.value.settings.themeMode != mode) {
            return PathResult.Error(
                lang.tx("Could not verify theme change.", "تعذر التحقق من تغيير المظهر.", "Impossible de vérifier le changement de thème."),
            )
        }
        val label = localizedThemeName(mode, lang)
        return PathResult.Success(
            VoltExecutionResult(
                lang.tx("Theme switched to $label.", "تم تغيير المظهر إلى $label.", "Thème changé en $label."),
            ),
        )
    }

    private suspend fun executeUpdateSettings(params: JsonObject, currentLang: AppLanguage, repository: PathDataRepository): PathResult<VoltExecutionResult> {
        val changed = mutableListOf<String>()
        val theme = parseThemeModeValue(params.str("themeMode"))
        val contrast = params.str("contrast")?.uppercase()?.let { runCatching { AppearanceContrast.valueOf(it) }.getOrNull() }
        val density = params.str("density")?.uppercase()?.let { runCatching { AppearanceDensity.valueOf(it) }.getOrNull() }
        val motion = params.str("motion")?.uppercase()?.let { runCatching { AppearanceMotion.valueOf(it) }.getOrNull() }
        val lang = parseLanguageValue(params.str("language"))
        val soundFx = params.bool("soundEffectsEnabled")
        val soundAch = params.bool("achievementSoundEnabled")
        val soundFocus = params.bool("focusSoundEnabled")
        val push = params.bool("pushNotificationsEnabled")
        val hwAlert = params.bool("homeworkAlertsEnabled")
        val lowAlert = params.bool("lowMarkAlertsEnabled")
        val digest = params.bool("weeklyParentDigestEnabled")
        val offline = params.bool("offlineModeEnabled")
        val dailyGoal = params.int("dailyGoalMinutes")?.coerceIn(15, 720)
        val focusMin = params.int("focusTimerMinutes")?.coerceIn(5, 180)
        val breakMin = params.int("breakTimerMinutes")?.coerceIn(1, 60)

        if (theme != null) changed += "theme=${theme.name}"
        if (contrast != null) changed += "contrast=${contrast.name}"
        if (density != null) changed += "density=${density.name}"
        if (motion != null) changed += "motion=${motion.name}"
        if (lang != null) changed += "language=${lang.name}"
        if (soundFx != null) changed += "soundEffects=$soundFx"
        if (soundAch != null) changed += "achievementSound=$soundAch"
        if (soundFocus != null) changed += "focusSound=$soundFocus"
        if (push != null) changed += "push=$push"
        if (hwAlert != null) changed += "homeworkAlerts=$hwAlert"
        if (lowAlert != null) changed += "lowMarkAlerts=$lowAlert"
        if (digest != null) changed += "weeklyDigest=$digest"
        if (offline != null) changed += "offlineMode=$offline"
        if (dailyGoal != null) changed += "dailyGoal=${dailyGoal}m"
        if (focusMin != null) changed += "focusTimer=${focusMin}m"
        if (breakMin != null) changed += "breakTimer=${breakMin}m"

        if (changed.isEmpty()) {
            return PathResult.Error(
                currentLang.tx(
                    "No valid settings provided.",
                    "لم يتم تحديد إعدادات صالحة.",
                    "Aucun paramètre valide fourni.",
                ),
            )
        }
        repository.updateSettings { s ->
            s.copy(
                themeMode = theme ?: s.themeMode,
                contrast = contrast ?: s.contrast,
                density = density ?: s.density,
                motion = motion ?: s.motion,
                language = lang ?: s.language,
                soundEffectsEnabled = soundFx ?: s.soundEffectsEnabled,
                achievementSoundEnabled = soundAch ?: s.achievementSoundEnabled,
                focusSoundEnabled = soundFocus ?: s.focusSoundEnabled,
                pushNotificationsEnabled = push ?: s.pushNotificationsEnabled,
                homeworkAlertsEnabled = hwAlert ?: s.homeworkAlertsEnabled,
                lowMarkAlertsEnabled = lowAlert ?: s.lowMarkAlertsEnabled,
                weeklyParentDigestEnabled = digest ?: s.weeklyParentDigestEnabled,
                offlineModeEnabled = offline ?: s.offlineModeEnabled,
                dailyGoalMinutes = dailyGoal ?: s.dailyGoalMinutes,
                focusTimerMinutes = focusMin ?: s.focusTimerMinutes,
                breakTimerMinutes = breakMin ?: s.breakTimerMinutes,
            )
        }
        val after = repository.snapshot.value.settings
        val verified = (theme == null || after.themeMode == theme) &&
            (contrast == null || after.contrast == contrast) &&
            (density == null || after.density == density) &&
            (motion == null || after.motion == motion) &&
            (lang == null || after.language == lang) &&
            (soundFx == null || after.soundEffectsEnabled == soundFx) &&
            (soundAch == null || after.achievementSoundEnabled == soundAch) &&
            (soundFocus == null || after.focusSoundEnabled == soundFocus) &&
            (push == null || after.pushNotificationsEnabled == push) &&
            (hwAlert == null || after.homeworkAlertsEnabled == hwAlert) &&
            (lowAlert == null || after.lowMarkAlertsEnabled == lowAlert) &&
            (digest == null || after.weeklyParentDigestEnabled == digest) &&
            (offline == null || after.offlineModeEnabled == offline) &&
            (dailyGoal == null || after.dailyGoalMinutes == dailyGoal) &&
            (focusMin == null || after.focusTimerMinutes == focusMin) &&
            (breakMin == null || after.breakTimerMinutes == breakMin)
        if (!verified) {
            return PathResult.Error(
                currentLang.tx("Could not verify updated settings.", "تعذر التحقق من تحديث الإعدادات.", "Impossible de vérifier les paramètres mis à jour."),
            )
        }
        val effectiveLang = lang ?: currentLang
        return PathResult.Success(
            VoltExecutionResult(
                effectiveLang.tx(
                    "Updated settings: ${changed.joinToString(", ")}.",
                    "تم تحديث الإعدادات بنجاح.",
                    "Paramètres mis à jour.",
                ),
            ),
        )
    }

    private suspend fun executeUpdatePrivacy(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val vis = params.str("profileVisibility")?.lowercase()?.takeIf { it in setOf("friends", "public", "private") }
            ?: snapshot.profileVisibility
        val allow = params.bool("allowFriendRequests") ?: snapshot.allowFriendRequests
        val weekStart = params.str("weekStartsOn")?.lowercase()?.takeIf { it in setOf("saturday", "sunday", "monday") }
            ?: snapshot.weekStartsOn
        repository.updatePrivacy(vis, allow, weekStart)
        val afterSnap = repository.snapshot.value
        if (afterSnap.profileVisibility != vis || afterSnap.allowFriendRequests != allow || afterSnap.weekStartsOn != weekStart) {
            return PathResult.Error("Could not verify updated privacy settings.")
        }
        return PathResult.Success(VoltExecutionResult("Updated privacy settings ($vis, week starts $weekStart)."))
    }

    private suspend fun executeUpdateProfile(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val u = snapshot.currentUser ?: return PathResult.Error("Sign in required.")
        val fullName = params.str("fullName") ?: u.fullName
        val email = params.str("email") ?: u.email
        if (fullName == u.fullName && email == u.email) {
            return PathResult.Error("No profile changes specified.")
        }
        repository.updateProfile(fullName, email, u.avatarDataUrl)
        val afterUser = repository.snapshot.value.currentUser
        if (afterUser == null || afterUser.fullName != fullName.trim().ifBlank { u.fullName } || afterUser.email != email.trim()) {
            return PathResult.Error("Could not verify updated profile.")
        }
        return PathResult.Success(VoltExecutionResult("Updated profile for $fullName."))
    }

    private suspend fun executeUpdateNotificationPrefs(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val cur = snapshot.notificationPreferences ?: NotificationPreferencesRecord(userId = userId)
        val next = cur.copy(
            pushEnabled = params.bool("pushEnabled") ?: cur.pushEnabled,
            inAppEnabled = params.bool("inAppEnabled") ?: cur.inAppEnabled,
            homeworkAlerts = params.bool("homeworkAlerts") ?: cur.homeworkAlerts,
            examAlerts = params.bool("examAlerts") ?: cur.examAlerts,
            smartMarkReleases = params.bool("smartMarkReleases") ?: cur.smartMarkReleases,
            challengeInvites = params.bool("challengeInvites") ?: cur.challengeInvites,
            friendRequests = params.bool("friendRequests") ?: cur.friendRequests,
            classroomChat = params.bool("classroomChat") ?: cur.classroomChat,
            parentLowMarkAlerts = params.bool("parentLowMarkAlerts") ?: cur.parentLowMarkAlerts,
            weeklyDigest = params.bool("weeklyDigest") ?: cur.weeklyDigest,
            pathLockEvents = params.bool("pathLockEvents") ?: cur.pathLockEvents,
            quietHoursEnabled = params.bool("quietHoursEnabled") ?: cur.quietHoursEnabled,
            quietStart = params.str("quietStart") ?: cur.quietStart,
            quietEnd = params.str("quietEnd") ?: cur.quietEnd,
        )
        repository.updateNotificationPreferences(next)
        if (repository.snapshot.value.notificationPreferences != next) {
            return PathResult.Error("Could not verify updated notification preferences.")
        }
        return PathResult.Success(VoltExecutionResult("Updated notification preferences."))
    }

    private suspend fun executeMarkNotificationRead(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val notif = params.str("notificationId")?.let { id -> snapshot.notifications.firstOrNull { it.id == id } }
            ?: params.str("matchTitle")?.let { t -> snapshot.notifications.firstOrNull { it.title.contains(t, true) } }
            ?: return PathResult.Error("Notification not found.")
        repository.markNotificationRead(notif.id)
        if (repository.snapshot.value.notifications.firstOrNull { it.id == notif.id }?.read != true) {
            return PathResult.Error("Could not verify notification read state.")
        }
        return PathResult.Success(VoltExecutionResult("Marked \"${notif.title}\" as read."))
    }

    private suspend fun executeRevokeSession(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val id = params.str("sessionId") ?: return PathResult.Error("Session ID is required.")
        if (snapshot.sessions.none { it.id == id }) return PathResult.Error("Session not found.")
        repository.revokeSession(id)
        if (repository.snapshot.value.sessions.any { it.id == id }) {
            return PathResult.Error("Could not verify session revocation for $id.")
        }
        return PathResult.Success(VoltExecutionResult("Revoked session $id."))
    }

    private suspend fun executeVerifyBackup(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val backupId = params.str("backupId")
        val fileName = params.str("fileName")
        val backup = when {
            backupId != null -> snapshot.backups.firstOrNull { it.id == backupId }
                ?: return PathResult.Error("No backup found with ID \"$backupId\".")
            fileName != null -> {
                val matches = snapshot.backups.filter { it.fileName.equals(fileName, true) }
                when {
                    matches.isEmpty() -> return PathResult.Error("No backup found matching \"$fileName\".")
                    matches.size > 1 -> return PathResult.Error(ambiguousMessage("backup", matches.map { it.fileName }, lang))
                    else -> matches.single()
                }
            }
            snapshot.backups.isEmpty() -> return PathResult.Error("No backup found to verify.")
            snapshot.backups.size > 1 -> return PathResult.Error(ambiguousMessage("backup", snapshot.backups.map { it.fileName }, lang))
            else -> return PathResult.Error("Specify which backup (backupId or fileName) to verify.")
        }
        return when (val r = repository.verifyBackup(backup)) {
            is PathResult.Success -> if (r.value) {
                PathResult.Success(VoltExecutionResult("Backup ${backup.fileName} passed SHA-256 verification."))
            } else {
                PathResult.Error("Backup ${backup.fileName} failed SHA-256 verification.")
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeBlockUser(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val friendResult = resolveFriendStrict(params, snapshot)
        if (friendResult is ResolveResult.Ambiguous) {
            return PathResult.Error(ambiguousMessage("user", friendResult.labels, lang))
        }
        val friend = (friendResult as? ResolveResult.Found)?.value
        val classMember = if (friend == null) {
            val allMembers = snapshot.classrooms.flatMap { it.members }.distinctBy { it.userId }
            val explicitId = params.str("userId")
            val explicitUsername = params.str("username")
            when {
                explicitId != null -> allMembers.firstOrNull { it.userId == explicitId }
                explicitUsername != null -> {
                    val matches = allMembers.filter { it.username.equals(explicitUsername, true) }
                    if (matches.size > 1) return PathResult.Error(ambiguousMessage("user", matches.map { "@${it.username}" }, lang))
                    matches.singleOrNull()
                }
                else -> null
            }
        } else {
            null
        }
        val userId = friend?.userId ?: classMember?.userId
            ?: return PathResult.Error("Could not find a real user matching that ID or username to block.")
        val username = friend?.username ?: classMember?.username ?: userId
        repository.blockUser(userId, username, params.str("reason").orEmpty())
        if (repository.snapshot.value.blockedUsers.none { it.blockedUserId == userId }) {
            return PathResult.Error("Could not verify that $username was blocked.")
        }
        return PathResult.Success(VoltExecutionResult("Blocked $username."))
    }

    private suspend fun executeUnblockUser(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val blocked = params.str("userId")?.let { id -> snapshot.blockedUsers.firstOrNull { it.blockedUserId == id } }
            ?: params.str("username")?.let { un -> snapshot.blockedUsers.firstOrNull { it.blockedUsername.equals(un, true) } }
            ?: return PathResult.Error("Blocked user not found.")
        repository.unblockUser(blocked.blockedUserId)
        if (repository.snapshot.value.blockedUsers.any { it.blockedUserId == blocked.blockedUserId }) {
            return PathResult.Error("Could not verify that ${blocked.blockedUsername} was unblocked.")
        }
        return PathResult.Success(VoltExecutionResult("Unblocked ${blocked.blockedUsername}."))
    }

    private suspend fun executeCreateTask(
        params: JsonObject,
        userId: String,
        effectiveDate: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = repository.snapshot.value.settings.language
        val title = params.str("title")?.ifBlank { null } ?: "Focused Study Block"
        val duration = parseStrictTaskDurationParam(params, lang)
            ?: if (params.containsKey("durationMinutes") && params["durationMinutes"] !is JsonNull) {
                return PathResult.Error(
                    lang.tx(
                        "Task duration must be 60, 120, 180, or 240 minutes (1 to 4 hours).",
                        "مدة المهمة يجب أن تكون 60 أو 120 أو 180 أو 240 دقيقة (من 1 إلى 4 ساعات).",
                        "La durée de la tâche doit être 60, 120, 180 ou 240 minutes (1 à 4 heures).",
                    ),
                )
            } else {
                60
            }
        val task = PlannerTask(
            id = "tsk_${UUID.randomUUID().toString().replace("-", "").take(10)}",
            userId = userId,
            title = title,
            subject = params.str("subject").orEmpty(),
            scheduledDate = params.str("scheduledDate") ?: effectiveDate,
            startTime = params.str("startTime"),
            durationMinutes = duration,
            isRequired = params.bool("isRequired") ?: true,
            notes = params.str("notes").orEmpty(),
        )
        repository.upsertTask(task)
        val saved = repository.snapshot.value.tasks.firstOrNull { it.id == task.id }
        if (saved == null || saved.title != task.title || saved.durationMinutes != task.durationMinutes) {
            return PathResult.Error("Could not verify created task \"$title\".")
        }
        return PathResult.Success(VoltExecutionResult("Added \"$title\" to your planner (${task.scheduledDate}, ${task.durationMinutes} min)."))
    }

    private suspend fun executeUpdateTask(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val existing = when (val r = resolveTaskStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("task", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("Could not find that planner task.")
        }
        val nextDuration = if (params.containsKey("durationMinutes") && params["durationMinutes"] !is JsonNull) {
            parseStrictTaskDurationParam(params, lang)
                ?: return PathResult.Error(
                    lang.tx(
                        "Task duration must be 60, 120, 180, or 240 minutes (1 to 4 hours).",
                        "مدة المهمة يجب أن تكون 60 أو 120 أو 180 أو 240 دقيقة (من 1 إلى 4 ساعات).",
                        "La durée de la tâche doit être 60, 120, 180 ou 240 minutes (1 à 4 heures).",
                    ),
                )
        } else {
            existing.durationMinutes
        }
        val updated = existing.copy(
            title = params.str("title") ?: existing.title,
            subject = params.str("subject") ?: existing.subject,
            scheduledDate = params.str("scheduledDate") ?: existing.scheduledDate,
            startTime = params.str("startTime") ?: existing.startTime,
            durationMinutes = nextDuration,
            isRequired = params.bool("isRequired") ?: existing.isRequired,
            notes = if (params.containsKey("notes")) params.str("notes").orEmpty() else existing.notes,
        )
        repository.upsertTask(updated)
        val after = repository.snapshot.value.tasks.firstOrNull { it.id == updated.id }
        if (after == null || after.title != updated.title || after.durationMinutes != updated.durationMinutes || after.scheduledDate != updated.scheduledDate) {
            return PathResult.Error("Could not verify updates to task \"${updated.title}\".")
        }
        return PathResult.Success(VoltExecutionResult("Updated task \"${updated.title}\"."))
    }

    private suspend fun executeSetTaskCompleted(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        targetCompleted: Boolean,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val existing = when (val r = resolveTaskStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("task", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error(
                lang.tx("Could not find that planner task.", "تعذر العثور على هذه المهمة.", "Tâche introuvable."),
            )
        }
        if (targetCompleted && !existing.completed && !DailyPlannerTimerEngine.hasCompletedRequiredFocus(existing)) {
            val reqMin = DailyPlannerTimerEngine.requiredFocusSeconds(existing) / 60
            val doneMin = existing.focusedSeconds / 60
            return PathResult.Error(
                lang.tx(
                    "Complete the required focus time ($doneMin/$reqMin min) for \"${existing.title}\" before marking it completed.",
                    "أكمل وقت التركيز المطلوب ($doneMin/$reqMin دقيقة) للمهمة \"${existing.title}\" قبل تحديدها كمكتملة.",
                    "Terminez le temps de concentration requis ($doneMin/$reqMin min) pour « ${existing.title} » avant de la valider.",
                ),
            )
        }
        if (existing.completed != targetCompleted) {
            repository.toggleTaskCompleted(existing.id)
        }
        val after = repository.snapshot.value.tasks.firstOrNull { it.id == existing.id }
        if (after == null || after.completed != targetCompleted) {
            return PathResult.Error(
                lang.tx(
                    "Could not update completion status for \"${existing.title}\".",
                    "تعذر تحديث حالة المهمة \"${existing.title}\".",
                    "Impossible de mettre à jour la tâche « ${existing.title} ».",
                ),
            )
        }
        return PathResult.Success(
            VoltExecutionResult(
                if (targetCompleted) {
                    lang.tx("Marked \"${existing.title}\" completed.", "تم إكمال المهمة \"${existing.title}\".", "Tâche « ${existing.title} » terminée.")
                } else {
                    lang.tx("Reopened \"${existing.title}\".", "تمت إعادة فتح المهمة \"${existing.title}\".", "Tâche « ${existing.title} » rouverte.")
                },
            ),
        )
    }

    private suspend fun executeDeleteTask(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val existing = when (val r = resolveTaskStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("task", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error(
                lang.tx("Could not find that planner task.", "تعذر العثور على هذه المهمة.", "Tâche introuvable."),
            )
        }
        repository.deleteTask(existing.id)
        if (repository.snapshot.value.tasks.any { it.id == existing.id }) {
            return PathResult.Error(
                lang.tx("Could not verify deletion of \"${existing.title}\".", "تعذر التحقق من حذف المهمة \"${existing.title}\".", "Impossible de vérifier la suppression de « ${existing.title} »."),
            )
        }
        return PathResult.Success(
            VoltExecutionResult(
                lang.tx("Deleted task \"${existing.title}\".", "تم حذف المهمة \"${existing.title}\".", "Tâche « ${existing.title} » supprimée."),
            ),
        )
    }

    private suspend fun executeClaimFreedomReward(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val reward = when (
            val target = VoltActionCatalog.resolveFreedomRewardTarget(
                snapshot = snapshot,
                rewardId = params.str("rewardId"),
                date = params.str("date"),
            )
        ) {
            is VoltActionCatalog.SingleTargetResolution.Found -> target.value
            is VoltActionCatalog.SingleTargetResolution.Missing -> return PathResult.Error("No unclaimed freedom reward available.")
            is VoltActionCatalog.SingleTargetResolution.NotFound -> return PathResult.Error(target.detail)
            is VoltActionCatalog.SingleTargetResolution.Ambiguous -> return PathResult.Error(
                ambiguousMessage("freedom reward", target.candidates, lang),
            )
        }
        repository.claimFreedomReward(reward.id)
        if (repository.snapshot.value.plannerFreedomRewards.firstOrNull { it.id == reward.id }?.claimed != true) {
            return PathResult.Error("Could not verify freedom reward claim.")
        }
        return PathResult.Success(VoltExecutionResult("Claimed freedom reward (${reward.unlockedMinutes} min)."))
    }

    private suspend fun executeRecordFocusSession(
        params: JsonObject,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val completedMin = params.int("completedMinutes")?.coerceIn(1, 360)
            ?: return PathResult.Error("completedMinutes is required.")
        val plannedMin = params.int("plannedMinutes")?.coerceIn(1, 360) ?: completedMin
        val subject = params.str("subject") ?: "Focus Session"
        val beforeCount = repository.snapshot.value.focusSessions.size
        repository.recordFocusSession(subject, plannedMin, completedMin, params.bool("completed") ?: true)
        val after = repository.snapshot.value.focusSessions
        if (after.size <= beforeCount || after.none { it.subject == subject && it.completedMinutes == completedMin }) {
            return PathResult.Error("Could not verify recorded focus session.")
        }
        return PathResult.Success(VoltExecutionResult("Logged ${completedMin}m focus session for $subject."))
    }

    private suspend fun executeCreateStudyPlan(
        params: JsonObject,
        effectiveDate: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val title = params.str("title") ?: return PathResult.Error("Study plan title is required.")
        val examDate = params.str("examDate") ?: LocalDate.parse(effectiveDate).plusDays(7).toString()
        val subjects = (params["subjects"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
            ?.takeIf { it.isNotEmpty() }
            ?: listOf("General")
        val dailyMinutes = (params.int("dailyMinutes") ?: 60).coerceIn(15, 600)
        val beforeCount = repository.snapshot.value.studyPlans.size
        repository.createStudyPlan(title, examDate, subjects, dailyMinutes)
        val afterPlans = repository.snapshot.value.studyPlans
        if (afterPlans.size <= beforeCount || afterPlans.none { it.title == title && it.examDate == examDate }) {
            return PathResult.Error("Could not verify created study plan \"$title\".")
        }
        return PathResult.Success(VoltExecutionResult("Created study plan \"$title\" until $examDate."))
    }

    private suspend fun executeToggleStudyPlanItem(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val itemId = params.str("itemId")
        val matchTitle = params.str("matchTitle")
        val planIdFilter = params.str("planId")
        for (plan in snapshot.studyPlans) {
            if (planIdFilter != null && plan.id != planIdFilter) continue
            val item = plan.items.firstOrNull {
                (itemId != null && it.id == itemId) || (matchTitle != null && it.topic.contains(matchTitle, true))
            }
            if (item != null) {
                repository.toggleStudyPlanItem(plan.id, item.id)
                val afterItem = repository.snapshot.value.studyPlans
                    .firstOrNull { it.id == plan.id }
                    ?.items
                    ?.firstOrNull { it.id == item.id }
                if (afterItem == null || afterItem.completed == item.completed) {
                    return PathResult.Error("Could not verify study plan item update for \"${item.topic}\".")
                }
                return PathResult.Success(VoltExecutionResult("Toggled study plan item \"${item.topic}\"."))
            }
        }
        return PathResult.Error("Study plan item not found.")
    }

    private suspend fun executeToggleStudyPlanTopic(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val topic = params.str("topicId")?.let { id -> snapshot.studyPlanTopics.firstOrNull { it.id == id } }
            ?: params.str("matchTitle")?.let { t -> snapshot.studyPlanTopics.firstOrNull { it.title.contains(t, true) } }
            ?: return PathResult.Error("Study plan topic not found.")
        repository.toggleStudyPlanTopic(topic.id)
        val after = repository.snapshot.value.studyPlanTopics.firstOrNull { it.id == topic.id }
        if (after == null || after.completed == topic.completed) {
            return PathResult.Error("Could not verify study plan topic update for \"${topic.title}\".")
        }
        return PathResult.Success(VoltExecutionResult("Toggled study plan topic \"${topic.title}\"."))
    }

    private suspend fun executeToggleRevision(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val rec = params.str("recommendationId")?.let { id -> snapshot.revisionRecommendations.firstOrNull { it.id == id } }
            ?: params.str("matchTitle")?.let { t -> snapshot.revisionRecommendations.firstOrNull { it.topic.contains(t, true) } }
            ?: return PathResult.Error("Revision recommendation not found.")
        repository.toggleRevisionRecommendation(rec.id)
        val after = repository.snapshot.value.revisionRecommendations.firstOrNull { it.id == rec.id }
        if (after == null || after.completed == rec.completed) {
            return PathResult.Error("Could not verify revision recommendation update for \"${rec.topic}\".")
        }
        return PathResult.Success(VoltExecutionResult("Toggled revision recommendation \"${rec.topic}\"."))
    }

    private suspend fun executeUpdateAppRestriction(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val appId = params.str("appId")?.lowercase() ?: return PathResult.Error(lang.tx("App ID is required.", "معرّف التطبيق مطلوب.", "Identifiant d'application requis."))
        val existing = snapshot.pathLock.configs[appId] ?: AppRestrictionConfig(appId = appId)
        val nextEnabled = params.bool("enabled") ?: existing.enabled
        val nextKeepAllowed = params.bool("keepAllowed") ?: existing.keepAllowed
        // Prevent weakening active PATH LOCK protection through chat.
        if (snapshot.pathLock.status == LockSessionStatus.ACTIVE && existing.enabled && (!nextEnabled || nextKeepAllowed)) {
            return PathResult.Error(
                lang.tx(
                    "Cannot weaken an active PATH LOCK restriction via VOLT. Use the deactivation challenge in PATH LOCK first.",
                    "لا يمكن إضعاف قيد PATH LOCK نشط عبر VOLT. استخدم شاشة تحدي إيقاف PATH LOCK أولاً.",
                    "Impossible d'affaiblir une restriction PATH LOCK active via VOLT. Utilisez d'abord le défi de désactivation.",
                ),
            )
        }
        val mode = params.str("mode")?.uppercase()?.let { runCatching { RestrictionMode.valueOf(it) }.getOrNull() } ?: existing.mode
        val blocked = (params["blockedFeatures"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
            ?: existing.blockedFeatures
        val nextConfig = existing.copy(enabled = nextEnabled, mode = mode, blockedFeatures = blocked, keepAllowed = nextKeepAllowed)
        repository.updateAppRestriction(nextConfig)
        val persisted = repository.snapshot.value.pathLock.configs[appId]
        if (persisted == null || persisted.enabled != nextEnabled || persisted.mode != mode || persisted.keepAllowed != nextKeepAllowed) {
            return PathResult.Error(lang.tx("Could not verify PATH LOCK restriction update for $appId.", "تعذر التحقق من تحديث قيد PATH LOCK.", "Impossible de vérifier la restriction PATH LOCK."))
        }
        return PathResult.Success(
            VoltExecutionResult(
                lang.tx("Updated PATH LOCK restriction for $appId.", "تم تحديث قيد PATH LOCK لتطبيق $appId.", "Restriction PATH LOCK mise à jour pour $appId."),
            ),
        )
    }

    private suspend fun executeActivatePathLock(repository: PathDataRepository): PathResult<VoltExecutionResult> {
        val lang = repository.snapshot.value.settings.language
        val perms = pathLockPermissionCheck?.invoke()
            ?: return PathResult.Error(
                lang.tx(
                    "Grant Accessibility permission in PATH LOCK before activating.",
                    "امنح صلاحية إمكانية الوصول في PATH LOCK قبل التفعيل.",
                    "Accordez l'autorisation d'accessibilité dans PATH LOCK avant l'activation.",
                ),
            )
        val attempt = PathLockStateController.attemptActivation(perms)
        if (!attempt.allowed) {
            repository.setPathLockStatus(LockSessionStatus.PERMISSION_REQUIRED, attempt.message)
            return PathResult.Error(
                lang.tx(
                    attempt.message,
                    "تعذر تفعيل PATH LOCK. تأكد من تفعيل خدمة إمكانية الوصول أولاً.",
                    "Impossible d'activer PATH LOCK. Activez d'abord l'accessibilité.",
                ),
            )
        }
        // Re-verify live permissions immediately before committing ACTIVE state.
        val livePerms = pathLockPermissionCheck.invoke()
        val verifiedAttempt = PathLockStateController.attemptActivation(livePerms)
        if (!verifiedAttempt.allowed) {
            repository.setPathLockStatus(LockSessionStatus.PERMISSION_REQUIRED, verifiedAttempt.message)
            return PathResult.Error(
                lang.tx(
                    verifiedAttempt.message,
                    "تعذر تفعيل PATH LOCK. تأكد من تفعيل خدمة إمكانية الوصول أولاً.",
                    "Impossible d'activer PATH LOCK. Activez d'abord l'accessibilité.",
                ),
            )
        }
        repository.setPathLockStatus(LockSessionStatus.ACTIVE, verifiedAttempt.message)
        val persisted = repository.snapshot.value.pathLock.status
        if (persisted != LockSessionStatus.ACTIVE) {
            return PathResult.Error(
                lang.tx(
                    "PATH LOCK activation could not be verified. Protection is not active yet.",
                    "تعذر التحقق من تفعيل PATH LOCK. الحماية غير مفعّلة بعد.",
                    "L'activation de PATH LOCK n'a pas pu être vérifiée.",
                ),
            )
        }
        return PathResult.Success(VoltExecutionResult(verifiedAttempt.message))
    }

    private suspend fun executeUpdatePathLockSchedule(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val cur = snapshot.pathLock
        val nextEnabled = params.bool("enabled") ?: cur.scheduleEnabled
        if (cur.status == LockSessionStatus.ACTIVE && cur.scheduleEnabled && !nextEnabled) {
            return PathResult.Error(
                lang.tx(
                    "Cannot disable PATH LOCK schedule while PATH LOCK is active.",
                    "لا يمكن تعطيل جدول PATH LOCK أثناء تفعيل الحماية.",
                    "Impossible de désactiver le planning tant que PATH LOCK est actif.",
                ),
            )
        }
        val start = params.str("start") ?: cur.scheduleStart
        val end = params.str("end") ?: cur.scheduleEnd
        repository.updatePathLockSchedule(nextEnabled, start, end)
        val afterLock = repository.snapshot.value.pathLock
        if (afterLock.scheduleEnabled != nextEnabled || afterLock.scheduleStart != start || afterLock.scheduleEnd != end) {
            return PathResult.Error(lang.tx("Could not verify PATH LOCK schedule update.", "تعذر التحقق من تحديث جدول PATH LOCK.", "Impossible de vérifier la mise à jour du planning."))
        }
        return PathResult.Success(
            VoltExecutionResult(
                lang.tx(
                    "Updated PATH LOCK schedule ($start–$end, enabled=$nextEnabled).",
                    "تم تحديث جدول PATH LOCK ($start–$end).",
                    "Planning PATH LOCK mis à jour ($start–$end).",
                ),
            ),
        )
    }

    private suspend fun executeCreateChallenge(
        params: JsonObject,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val title = params.str("title") ?: return PathResult.Error("Challenge title is required.")
        val format = params.str("format")?.takeIf { it in setOf("1v1", "1v1v1", "1v1v1v1") } ?: "1v1"
        val days = (params.int("durationDays") ?: 7).coerceIn(1, 30)
        val participants = (params["participantNames"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
            ?: emptyList()
        return when (val r = repository.createChallenge(title, format, days, participants)) {
            is PathResult.Success -> {
                if (repository.snapshot.value.challenges.none { it.id == r.value.id }) {
                    PathResult.Error("Could not verify created challenge \"${r.value.title}\".")
                } else {
                    PathResult.Success(VoltExecutionResult("Created challenge \"${r.value.title}\" ($format, ${days}d)."))
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeCreateExam(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        effectiveDate: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val cls = when (val r = resolveClassroomStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("classroom", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("Could not find that classroom.")
        }
        if (cls.teacherId != userId) {
            return PathResult.Error("Only the classroom owner can create exams in this classroom.")
        }
        val title = params.str("title") ?: return PathResult.Error("Exam title is required.")
        val dueDate = params.str("dueDate") ?: effectiveDate
        val duration = if (params.containsKey("durationMinutes") && params["durationMinutes"] !is JsonNull) {
            val raw = params.int("durationMinutes")
            if (raw == null || raw !in 5..300) {
                return PathResult.Error("Exam duration must be an integer between 5 and 300 minutes.")
            }
            raw
        } else {
            45
        }
        val questions = (params["questions"] as? JsonArray)?.mapIndexedNotNull { idx, elem ->
            val obj = elem as? JsonObject ?: return@mapIndexedNotNull null
            val prompt = obj.str("prompt") ?: return@mapIndexedNotNull null
            ExamQuestion(
                id = obj.str("id") ?: "q${idx + 1}",
                prompt = prompt,
                options = (obj["options"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty(),
                correctAnswer = obj.str("correctAnswer").orEmpty(),
                marks = (obj.double("marks") ?: 1.0).coerceIn(0.5, 100.0),
                isMcq = obj.bool("isMcq") ?: true,
            )
        }.orEmpty()
        val beforeCount = cls.exams.size
        repository.createExam(cls.id, title, dueDate, duration, questions)
        val afterExams = repository.snapshot.value.classrooms.firstOrNull { it.id == cls.id }?.exams.orEmpty()
        if (afterExams.size <= beforeCount || afterExams.none { it.title == title.trim() }) {
            return PathResult.Error("Could not verify created exam \"$title\" in ${cls.name}.")
        }
        return PathResult.Success(VoltExecutionResult("Created exam \"$title\" in ${cls.name}."))
    }

    private suspend fun executeCreateSmartMark(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        effectiveDate: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val cls = when (val r = resolveClassroomStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("classroom", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("Specify a valid classroom you own before creating a SmartMark assignment.")
        }
        if (cls.teacherId != userId) {
            return PathResult.Error("Only the classroom owner can create SmartMark assignments for this classroom.")
        }
        val title = params.str("title") ?: return PathResult.Error("SmartMark assignment title is required.")
        val type = params.str("type")?.uppercase()?.let { runCatching { SmartMarkAssignmentType.valueOf(it) }.getOrNull() }
            ?: SmartMarkAssignmentType.THEORETICAL
        val assignment = SmartMarkAssignment(
            id = "sma_${UUID.randomUUID().toString().replace("-", "").take(10)}",
            classroomId = cls.id,
            teacherId = userId,
            title = title,
            subject = params.str("subject") ?: cls.subject,
            type = type,
            totalMarks = (params.double("totalMarks") ?: 100.0).coerceIn(1.0, 1000.0),
            dueDate = params.str("dueDate") ?: effectiveDate,
            markSchemeSummary = params.str("markSchemeSummary").orEmpty(),
        )
        return when (val r = repository.createSmartMarkAssignment(assignment)) {
            is PathResult.Success -> {
                if (repository.snapshot.value.smartMarkAssignments.none { it.id == r.value.id }) {
                    PathResult.Error("Could not verify created SmartMark assignment \"${r.value.title}\".")
                } else {
                    PathResult.Success(VoltExecutionResult("Created SmartMark assignment \"${r.value.title}\"."))
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeSaveMarkScheme(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val assignment = when (val r = resolveSmartMarkStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("SmartMark assignment", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("SmartMark assignment not found.")
        }
        if (assignment.teacherId != userId) {
            return PathResult.Error("Only the assignment owner can edit this mark scheme.")
        }
        val questions = (params["questions"] as? JsonArray)?.mapIndexedNotNull { idx, elem ->
            val obj = elem as? JsonObject ?: return@mapIndexedNotNull null
            val prompt = obj.str("prompt") ?: return@mapIndexedNotNull null
            SmartMarkQuestion(
                id = "smq_${idx + 1}",
                number = idx + 1,
                prompt = prompt,
                expectedAnswer = obj.str("expectedAnswer").orEmpty(),
                maxMarks = (obj.double("maxMarks") ?: 1.0).coerceIn(0.5, 100.0),
                isMcq = obj.bool("isMcq") ?: false,
            )
        }.orEmpty()
        return when (val r = repository.saveSmartMarkMarkScheme(assignment.id, questions, params.str("summary").orEmpty())) {
            is PathResult.Success -> {
                val saved = repository.snapshot.value.smartMarkAssignments.firstOrNull { it.id == assignment.id }
                if (saved == null || saved.questions.size != questions.size) {
                    PathResult.Error("Could not verify saved mark scheme for \"${assignment.title}\".")
                } else {
                    PathResult.Success(VoltExecutionResult("Saved mark scheme for \"${assignment.title}\"."))
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeRunSmartMarkGrade(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val assignment = when (val r = resolveSmartMarkStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("SmartMark assignment", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("SmartMark assignment not found.")
        }
        if (assignment.teacherId != userId) {
            return PathResult.Error("Only the assignment owner can run SmartMark AI grading.")
        }
        val sub = when (val r = resolveSmartMarkSubmissionStrict(params, assignment)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("submission", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("Submission not found.")
        }
        return when (val r = repository.runSmartMarkAiGrade(assignment.id, sub.id, params.str("extractedText").orEmpty())) {
            is PathResult.Success -> {
                val afterSub = repository.snapshot.value.smartMarkAssignments
                    .firstOrNull { it.id == assignment.id }
                    ?.submissions
                    ?.firstOrNull { it.id == sub.id }
                if (afterSub == null || afterSub.status != r.value.status) {
                    PathResult.Error("Could not verify SmartMark AI grading result for ${sub.studentName}.")
                } else {
                    PathResult.Success(VoltExecutionResult("Completed SmartMark AI grading for ${sub.studentName}."))
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeOverrideSmartMarkScore(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val assignment = when (val r = resolveSmartMarkStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("SmartMark assignment", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("SmartMark assignment not found.")
        }
        if (assignment.teacherId != userId) {
            return PathResult.Error("Only the assignment owner can override SmartMark scores.")
        }
        val sub = when (val r = resolveSmartMarkSubmissionStrict(params, assignment)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("submission", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("Submission not found.")
        }
        val newMarks = params.double("newMarks") ?: return PathResult.Error("newMarks is required.")
        return when (val r = repository.overrideSmartMarkScore(assignment.id, sub.id, newMarks, params.str("teacherNote").orEmpty())) {
            is PathResult.Success -> {
                val afterSub = repository.snapshot.value.smartMarkAssignments
                    .firstOrNull { it.id == assignment.id }
                    ?.submissions
                    ?.firstOrNull { it.id == sub.id }
                if (afterSub == null || afterSub.finalTotalMarks != r.value.finalTotalMarks) {
                    PathResult.Error("Could not verify score override for ${sub.studentName}.")
                } else {
                    PathResult.Success(VoltExecutionResult("Updated ${sub.studentName}'s mark to ${r.value.finalTotalMarks}."))
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeReleaseSmartMark(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val assignment = when (val r = resolveSmartMarkStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("SmartMark assignment", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("SmartMark assignment not found.")
        }
        if (assignment.teacherId != userId) {
            return PathResult.Error("Only the assignment owner can release SmartMark results.")
        }
        val sub = when (val r = resolveSmartMarkSubmissionStrict(params, assignment)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("submission", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("Submission not found.")
        }
        return when (val r = repository.releaseSmartMarkSubmission(assignment.id, sub.id)) {
            is PathResult.Success -> {
                val afterSub = repository.snapshot.value.smartMarkAssignments
                    .firstOrNull { it.id == assignment.id }
                    ?.submissions
                    ?.firstOrNull { it.id == sub.id }
                if (afterSub == null || afterSub.status != SmartMarkSubmissionStatus.RELEASED) {
                    PathResult.Error("Could not verify release status for ${sub.studentName}.")
                } else {
                    PathResult.Success(VoltExecutionResult("Released SmartMark result for ${sub.studentName}."))
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeAddQuestionBank(
        params: JsonObject,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val prompt = params.str("prompt") ?: return PathResult.Error("Question prompt is required.")
        val answer = params.str("answer") ?: return PathResult.Error("Expected answer is required.")
        val diff = params.str("difficulty")?.lowercase()?.takeIf { it in setOf("easy", "medium", "hard") } ?: "medium"
        val entry = QuestionBankEntry(
            id = "qb_${UUID.randomUUID().toString().replace("-", "").take(10)}",
            subject = params.str("subject") ?: "General",
            topic = params.str("topic") ?: "General",
            difficulty = diff,
            prompt = prompt,
            answer = answer,
            marks = (params.double("marks") ?: 2.0).coerceIn(0.5, 100.0),
        )
        repository.addQuestionBankEntry(entry)
        if (repository.snapshot.value.questionBank.none { it.id == entry.id }) {
            return PathResult.Error("Could not verify question bank entry.")
        }
        return PathResult.Success(VoltExecutionResult("Added question to Question Bank (${entry.subject})."))
    }

    // --- Stage 2E canonical handlers ---

    private fun sanitizeSafeFileName(raw: String?, requireSmartMarkExt: Boolean): String? =
        VoltActionCatalog.sanitizeSafeFileName(raw, requireSmartMarkExt)

    private suspend fun executeClearVoltHistory(
        lang: AppLanguage,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        repository.clearVoltHistory()
        if (repository.snapshot.value.voltMessages.isNotEmpty()) {
            return PathResult.Error(
                lang.tx(
                    "Could not verify that VOLT chat history was cleared.",
                    "تعذر التحقق من مسح سجل محادثة VOLT.",
                    "Impossible de vérifier la suppression de l'historique VOLT.",
                ),
            )
        }
        return PathResult.Success(
            VoltExecutionResult(
                message = lang.tx(
                    "Cleared your VOLT conversation history.",
                    "تم مسح سجل محادثة VOLT.",
                    "Historique de conversation VOLT effacé.",
                ),
                consumesQuota = false,
                localVerified = true,
            ),
        )
    }

    private fun executeNavigateToScreen(
        params: JsonObject,
        role: UserRole,
        lang: AppLanguage,
    ): PathResult<VoltExecutionResult> {
        val dest = params.str("destination")?.lowercase()?.replace('-', '_')?.replace(' ', '_')
            ?: return PathResult.Error(
                lang.tx(
                    "Destination screen is required.",
                    "اسم الشاشة المطلوبة غير محدد.",
                    "La destination est requise.",
                ),
            )
        val allowed = VoltActionCatalog.navDestinationsByRole[role].orEmpty()
        if (dest !in allowed) {
            return PathResult.Error(
                lang.tx(
                    "That screen is not available for your role.",
                    "هذه الشاشة غير متاحة لدور حسابك.",
                    "Cet écran n'est pas disponible pour votre rôle.",
                ),
            )
        }
        val label = dest.replace('_', ' ')
        return PathResult.Success(
            VoltExecutionResult(
                message = lang.tx(
                    "Opening $label.",
                    "جارٍ فتح شاشة $label.",
                    "Ouverture de $label.",
                ),
                consumesQuota = false,
                navigationTarget = VoltNavigationTargets.screenTarget(dest),
                localVerified = true,
                syncStatusOverride = VoltSyncStatus.NOT_APPLICABLE,
            ),
        )
    }

    private fun executeQueryPathSummary(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        role: UserRole,
        lang: AppLanguage,
    ): PathResult<VoltExecutionResult> {
        val topic = params.str("topic")?.lowercase()?.replace('-', '_')?.replace(' ', '_') ?: "overview"
        val allowed = VoltActionCatalog.queryTopicsByRole[role].orEmpty()
        if (topic !in allowed) {
            return PathResult.Error(
                lang.tx(
                    "That summary topic is not available for your role.",
                    "هذا الملخص غير متاح لدور حسابك.",
                    "Ce résumé n'est pas disponible pour votre rôle.",
                ),
            )
        }
        val u = snapshot.currentUser
        val summary = when (topic) {
            "overview" -> when (role) {
                UserRole.STUDENT -> lang.tx(
                    "Overview: ${snapshot.tasks.count { !it.completed }} open tasks, ${snapshot.classrooms.size} classrooms, ${u?.pathPoints?.toInt() ?: 0} pts, ${u?.streakDays ?: 0}-day streak.",
                    "ملخص سريع: ${snapshot.tasks.count { !it.completed }} مهام مفتوحة، ${snapshot.classrooms.size} فصول، ${u?.pathPoints?.toInt() ?: 0} نقطة، سلسلة ${u?.streakDays ?: 0} أيام.",
                    "Aperçu : ${snapshot.tasks.count { !it.completed }} tâches ouvertes, ${snapshot.classrooms.size} classes, ${u?.pathPoints?.toInt() ?: 0} pts, série ${u?.streakDays ?: 0} j.",
                )
                UserRole.TEACHER -> {
                    val pending = snapshot.smartMarkAssignments.sumOf { a -> a.submissions.count { it.status == SmartMarkSubmissionStatus.PENDING } }
                    lang.tx(
                        "Overview: ${snapshot.classrooms.size} classrooms, ${snapshot.smartMarkAssignments.size} SmartMark assignments, $pending pending submissions, ${snapshot.questionBank.size} question bank entries.",
                        "ملخص سريع: ${snapshot.classrooms.size} فصول، ${snapshot.smartMarkAssignments.size} مهام SmartMark، $pending تسليمات قيد المراجعة، ${snapshot.questionBank.size} أسئلة.",
                        "Aperçu : ${snapshot.classrooms.size} classes, ${snapshot.smartMarkAssignments.size} devoirs SmartMark, $pending copies en attente, ${snapshot.questionBank.size} questions.",
                    )
                }
                UserRole.PARENT -> lang.tx(
                    "Overview: ${snapshot.parentLinks.count { it.status == "active" }} linked children, ${snapshot.parentLowMarkAlerts.count { !it.acknowledged }} unread low-mark alerts, ${snapshot.parentWeeklyReports.size} weekly reports.",
                    "ملخص سريع: ${snapshot.parentLinks.count { it.status == "active" }} طلاب مرتبطون، ${snapshot.parentLowMarkAlerts.count { !it.acknowledged }} تنبيهات غير مقروءة، ${snapshot.parentWeeklyReports.size} تقارير أسبوعية.",
                    "Aperçu : ${snapshot.parentLinks.count { it.status == "active" }} élèves liés, ${snapshot.parentLowMarkAlerts.count { !it.acknowledged }} alertes non lues, ${snapshot.parentWeeklyReports.size} rapports hebdo.",
                )
            }
            "notifications" -> lang.tx(
                "Notifications: ${snapshot.notifications.count { !it.read }} unread out of ${snapshot.notifications.size}.",
                "الإشعارات: ${snapshot.notifications.count { !it.read }} غير مقروءة من أصل ${snapshot.notifications.size}.",
                "Notifications : ${snapshot.notifications.count { !it.read }} non lues sur ${snapshot.notifications.size}.",
            )
            "settings" -> lang.tx(
                "Settings: theme=${snapshot.settings.themeMode.name}, language=${snapshot.settings.language.name}, daily goal=${snapshot.settings.dailyGoalMinutes}m, focus=${snapshot.settings.focusTimerMinutes}m.",
                "الإعدادات: المظهر=${snapshot.settings.themeMode.name}، اللغة=${snapshot.settings.language.name}، الهدف اليومي=${snapshot.settings.dailyGoalMinutes} د، التركيز=${snapshot.settings.focusTimerMinutes} د.",
                "Paramètres : thème=${snapshot.settings.themeMode.name}, langue=${snapshot.settings.language.name}, objectif=${snapshot.settings.dailyGoalMinutes} min, focus=${snapshot.settings.focusTimerMinutes} min.",
            )
            "sync_status" -> lang.tx(
                "Sync status: ${snapshot.pendingSyncCount} pending changes, ${snapshot.backups.size} local backups.",
                "حالة المزامنة: ${snapshot.pendingSyncCount} تغييرات معلّقة، ${snapshot.backups.size} نسخ احتياطية محلية.",
                "Synchronisation : ${snapshot.pendingSyncCount} modifications en attente, ${snapshot.backups.size} sauvegardes locales.",
            )
            "tasks" -> {
                val open = snapshot.tasks.count { !it.completed }
                val done = snapshot.tasks.count { it.completed }
                lang.tx(
                    "Tasks: $open open, $done completed (${snapshot.tasks.size} total).",
                    "المهام: $open مفتوحة، $done مكتملة (الإجمالي ${snapshot.tasks.size}).",
                    "Tâches : $open ouvertes, $done terminées (${snapshot.tasks.size} au total).",
                )
            }
            "focus_progress" -> {
                val mins = snapshot.focusSessions.sumOf { it.completedMinutes }
                lang.tx(
                    "Focus progress: ${snapshot.focusSessions.size} sessions totaling $mins minutes.",
                    "تقدم التركيز: ${snapshot.focusSessions.size} جلسات بإجمالي $mins دقيقة.",
                    "Focus : ${snapshot.focusSessions.size} sessions pour $mins minutes.",
                )
            }
            "study_plans" -> lang.tx(
                "Study plans: ${snapshot.studyPlans.size} active plans, ${snapshot.revisionRecommendations.count { !it.completed }} open revision suggestions.",
                "الخطط الدراسية: ${snapshot.studyPlans.size} خطط، ${snapshot.revisionRecommendations.count { !it.completed }} توصيات مراجعة مفتوحة.",
                "Plans d'étude : ${snapshot.studyPlans.size} plans, ${snapshot.revisionRecommendations.count { !it.completed }} révisions ouvertes.",
            )
            "challenges" -> lang.tx(
                "Challenges: ${snapshot.challenges.count { it.isActive }} active challenges, ${snapshot.challengeTemplates.size} templates available.",
                "التحديات: ${snapshot.challenges.count { it.isActive }} تحديات نشطة، ${snapshot.challengeTemplates.size} قوالب جاهزة.",
                "Défis : ${snapshot.challenges.count { it.isActive }} défis actifs, ${snapshot.challengeTemplates.size} modèles disponibles.",
            )
            "classrooms" -> lang.tx(
                "Classrooms: ${snapshot.classrooms.size} classrooms, ${snapshot.classrooms.sumOf { it.homework.size }} homework items, ${snapshot.classrooms.sumOf { it.exams.size }} exams.",
                "الفصول: ${snapshot.classrooms.size} فصول، ${snapshot.classrooms.sumOf { it.homework.size }} واجبات، ${snapshot.classrooms.sumOf { it.exams.size }} امتحانات.",
                "Classes : ${snapshot.classrooms.size} classes, ${snapshot.classrooms.sumOf { it.homework.size }} devoirs, ${snapshot.classrooms.sumOf { it.exams.size }} examens.",
            )
            "friends" -> lang.tx(
                "Friends: ${snapshot.friends.count { it.status == "accepted" }} accepted, ${snapshot.friends.count { it.status == "pending" }} pending.",
                "الأصدقاء: ${snapshot.friends.count { it.status == "accepted" }} مقبولين، ${snapshot.friends.count { it.status == "pending" }} معلّقين.",
                "Amis : ${snapshot.friends.count { it.status == "accepted" }} acceptés, ${snapshot.friends.count { it.status == "pending" }} en attente.",
            )
            "groups" -> lang.tx(
                "Study groups: ${snapshot.groups.size} groups.",
                "المجموعات الدراسية: ${snapshot.groups.size} مجموعات.",
                "Groupes d'étude : ${snapshot.groups.size} groupes.",
            )
            "path_lock" -> lang.tx(
                "PATH LOCK: status=${snapshot.pathLock.status.name}, scheduleEnabled=${snapshot.pathLock.scheduleEnabled} (${snapshot.pathLock.scheduleStart}–${snapshot.pathLock.scheduleEnd}).",
                "PATH LOCK: الحالة=${snapshot.pathLock.status.name}، الجدول مفعّل=${snapshot.pathLock.scheduleEnabled} (${snapshot.pathLock.scheduleStart}–${snapshot.pathLock.scheduleEnd}).",
                "PATH LOCK : statut=${snapshot.pathLock.status.name}, planning=${snapshot.pathLock.scheduleEnabled} (${snapshot.pathLock.scheduleStart}–${snapshot.pathLock.scheduleEnd}).",
            )
            "smartmark" -> {
                val totalSubs = snapshot.smartMarkAssignments.sumOf { it.submissions.size }
                val released = snapshot.smartMarkAssignments.sumOf { a -> a.submissions.count { it.status == SmartMarkSubmissionStatus.RELEASED } }
                lang.tx(
                    "SmartMark: ${snapshot.smartMarkAssignments.size} assignments, $totalSubs submissions ($released released), ${snapshot.smartMarkFiles.size} file records.",
                    "SmartMark: ${snapshot.smartMarkAssignments.size} مهام، $totalSubs تسليمات ($released منشورة)، ${snapshot.smartMarkFiles.size} ملفات.",
                    "SmartMark : ${snapshot.smartMarkAssignments.size} devoirs, $totalSubs copies ($released publiées), ${snapshot.smartMarkFiles.size} fichiers.",
                )
            }
            "question_bank" -> lang.tx(
                "Question bank: ${snapshot.questionBank.size} entries.",
                "بنك الأسئلة: ${snapshot.questionBank.size} أسئلة.",
                "Banque de questions : ${snapshot.questionBank.size} entrées.",
            )
            "pending_grading" -> {
                val pendingSm = snapshot.smartMarkAssignments.sumOf { a -> a.submissions.count { it.status == SmartMarkSubmissionStatus.PENDING } }
                val pendingExams = snapshot.examSubmissions.count { !it.graded }
                lang.tx(
                    "Pending grading: $pendingSm SmartMark submissions and $pendingExams exam submissions.",
                    "بانتظار التصحيح: $pendingSm تسليمات SmartMark و$pendingExams تسليمات امتحانات.",
                    "À corriger : $pendingSm copies SmartMark et $pendingExams copies d'examen.",
                )
            }
            "linked_children" -> {
                val active = snapshot.parentLinks.filter { it.status == "active" }
                val names = active.joinToString(", ") { it.studentName.ifBlank { it.studentId } }
                lang.tx(
                    "Linked children (${active.size}): ${names.ifBlank { "none" }}.",
                    "الأبناء المرتبطون (${active.size}): ${names.ifBlank { "لا يوجد" }}.",
                    "Élèves liés (${active.size}) : ${names.ifBlank { "aucun" }}.",
                )
            }
            "low_mark_alerts" -> lang.tx(
                "Low-mark alerts: ${snapshot.parentLowMarkAlerts.count { !it.acknowledged }} unread of ${snapshot.parentLowMarkAlerts.size}.",
                "تنبيهات الدرجات المنخفضة: ${snapshot.parentLowMarkAlerts.count { !it.acknowledged }} غير مقروءة من أصل ${snapshot.parentLowMarkAlerts.size}.",
                "Alertes notes basses : ${snapshot.parentLowMarkAlerts.count { !it.acknowledged }} non lues sur ${snapshot.parentLowMarkAlerts.size}.",
            )
            "weekly_reports" -> lang.tx(
                "Weekly reports: ${snapshot.parentWeeklyReports.size} saved reports.",
                "التقارير الأسبوعية: ${snapshot.parentWeeklyReports.size} تقارير محفوظة.",
                "Rapports hebdomadaires : ${snapshot.parentWeeklyReports.size} rapports enregistrés.",
            )
            else -> return PathResult.Error("Unsupported summary topic.")
        }
        return PathResult.Success(
            VoltExecutionResult(
                message = summary,
                consumesQuota = false,
                localVerified = true,
                syncStatusOverride = VoltSyncStatus.NOT_APPLICABLE,
            ),
        )
    }

    private suspend fun executeCreateChallengeFromTemplate(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        lang: AppLanguage,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val template = when (val r = resolveChallengeTemplateStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("challenge template", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("Challenge template not found.")
        }
        val title = params.str("title") ?: template.title
        val participants = (params["participantNames"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
            ?: emptyList()
        return when (val r = repository.createChallenge(title, template.defaultFormat, template.defaultDurationDays, participants)) {
            is PathResult.Success -> {
                if (repository.snapshot.value.challenges.none { it.id == r.value.id }) {
                    PathResult.Error("Could not verify created challenge \"${r.value.title}\".")
                } else {
                    PathResult.Success(
                        VoltExecutionResult(
                            "Created challenge \"${r.value.title}\" from template \"${template.title}\" (${template.defaultFormat}, ${template.defaultDurationDays}d).",
                        ),
                    )
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeAddSmartMarkSubmission(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        role: UserRole,
        lang: AppLanguage,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val assignment = when (val r = resolveSmartMarkStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("SmartMark assignment", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("SmartMark assignment not found.")
        }
        val cls = snapshot.classrooms.firstOrNull { it.id == assignment.classroomId }
            ?: return PathResult.Error("Classroom not found for this SmartMark assignment.")
        val rawFile = params.str("fileName")
        val safeFile = if (rawFile != null) {
            sanitizeSafeFileName(rawFile, requireSmartMarkExt = true)
                ?: return PathResult.Error("Invalid SmartMark file name. Allowed: PDF, PNG, JPG, JPEG, DOC, DOCX (no URLs).")
        } else null

        val explicitId = params.str("studentId")
        if (explicitId != null && explicitId.lowercase().startsWith("stu_")) {
            return PathResult.Error("Select a real student who belongs to this classroom.")
        }
        val targetMember = when (role) {
            UserRole.STUDENT -> {
                if (explicitId != null && explicitId != userId) {
                    return PathResult.Error("Students can only submit SmartMark work for themselves.")
                }
                cls.members.firstOrNull { it.userId == userId }
                    ?: return PathResult.Error("You are not a member of this classroom.")
            }
            UserRole.TEACHER -> {
                if (assignment.teacherId != userId || cls.teacherId != userId) {
                    return PathResult.Error("Only the assignment owner can add submissions for students.")
                }
                when {
                    explicitId != null -> cls.members.firstOrNull { it.userId == explicitId }
                        ?: return PathResult.Error("Student is not a member of this classroom.")
                    params.str("studentName") != null -> {
                        val needle = params.str("studentName")!!
                        when (val m = resolveExactOrContains(cls.members, needle, label = { it.fullName.ifBlank { it.username } }, altContains = { mem, q -> mem.username.contains(q, true) })) {
                            is ResolveResult.Found -> m.value
                            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("student", m.labels, lang))
                            ResolveResult.NotFound -> return PathResult.Error("Student is not a member of this classroom.")
                        }
                    }
                    else -> return PathResult.Error("Specify which classroom student this submission belongs to.")
                }
            }
            UserRole.PARENT -> return PathResult.Error("Parents cannot add SmartMark submissions.")
        }
        val displayName = targetMember.fullName.ifBlank { targetMember.username }
        return when (val r = repository.addSmartMarkSubmission(assignment.id, targetMember.userId, displayName, safeFile)) {
            is PathResult.Success -> {
                val verified = repository.snapshot.value.smartMarkAssignments
                    .firstOrNull { it.id == assignment.id }
                    ?.submissions
                    ?.any { it.id == r.value.id } == true
                if (!verified) {
                    PathResult.Error("Could not verify SmartMark submission for $displayName.")
                } else {
                    val fileNote = safeFile?.let { " (file metadata: $it)" }.orEmpty()
                    PathResult.Success(VoltExecutionResult("Added SmartMark submission for $displayName in \"${assignment.title}\"$fileNote."))
                }
            }
            is PathResult.Error -> r
        }
    }

    private suspend fun executeAttachSmartMarkFileMetadata(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        role: UserRole,
        lang: AppLanguage,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        if (role != UserRole.TEACHER) {
            return PathResult.Error("Only teachers can attach SmartMark file metadata.")
        }
        val assignment = when (val r = resolveSmartMarkStrict(params, snapshot)) {
            is ResolveResult.Found -> r.value
            is ResolveResult.Ambiguous -> return PathResult.Error(ambiguousMessage("SmartMark assignment", r.labels, lang))
            ResolveResult.NotFound -> return PathResult.Error("SmartMark assignment not found.")
        }
        if (assignment.teacherId != userId) {
            return PathResult.Error("Only the assignment owner can attach SmartMark file metadata.")
        }
        val safeFile = sanitizeSafeFileName(params.str("fileName"), requireSmartMarkExt = true)
            ?: return PathResult.Error("Invalid SmartMark file name. Allowed: PDF, PNG, JPG, JPEG, DOC, DOCX (no URLs).")
        val fileRole = (params.str("role") ?: "mark_scheme").lowercase()
        if (fileRole !in VoltActionCatalog.smartMarkFileRoles) {
            return PathResult.Error("Unsupported SmartMark file role.")
        }
        val sizeElem = params["sizeBytes"] as? JsonPrimitive
        val sizeBytes = when {
            sizeElem == null || sizeElem is JsonNull || sizeElem.booleanOrNull != null -> null
            sizeElem.isString -> sizeElem.content.trim().takeIf { it.isNotEmpty() && !it.contains('.') }?.toLongOrNull()
            else -> sizeElem.longOrNull?.takeIf { sizeElem.doubleOrNull == it.toDouble() }
        }
        if (sizeBytes == null || sizeBytes !in 1L..PathConstants.SMARTMARK_MAX_FILE_BYTES) {
            return PathResult.Error("SmartMark file size must be between 1 byte and 10 MB.")
        }
        val mimeType = params.str("mimeType")?.take(100) ?: "application/octet-stream"
        return when (val r = repository.attachSmartMarkFile(assignment.id, fileRole, safeFile, mimeType, sizeBytes)) {
            is PathResult.Success -> {
                val verified = repository.snapshot.value.smartMarkFiles.any { it.id == r.value.id }
                if (!verified) {
                    PathResult.Error("Could not verify SmartMark file metadata \"$safeFile\".")
                } else {
                    PathResult.Success(
                        VoltExecutionResult("Recorded SmartMark file metadata \"$safeFile\" ($fileRole) for \"${assignment.title}\". No binary file was uploaded."),
                    )
                }
            }
            is PathResult.Error -> r
        }
    }

    private fun resolveChallengeTemplateStrict(params: JsonObject, snapshot: PathAppSnapshot): ResolveResult<ChallengeTemplateRecord> {
        params.str("templateId")?.let { id ->
            val found = snapshot.challengeTemplates.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val needle = params.str("templateTitle") ?: return ResolveResult.NotFound
        return resolveExactOrContains(snapshot.challengeTemplates, needle, label = { it.title })
    }

    private sealed class ResolveResult<out T> {
        data class Found<T>(val value: T) : ResolveResult<T>()
        data object NotFound : ResolveResult<Nothing>()
        data class Ambiguous(val labels: List<String>) : ResolveResult<Nothing>()
    }

    private fun ambiguousMessage(kind: String, labels: List<String>, lang: AppLanguage): String {
        val preview = labels.distinct().take(4).joinToString(", ")
        return lang.tx(
            "Multiple matching $kind items found ($preview). Please specify which one you mean.",
            "تم العثور على أكثر من عنصر مطابق ($preview). يرجى تحديد العنصر المقصود.",
            "Plusieurs éléments correspondants trouvés ($preview). Veuillez préciser lequel.",
        )
    }

    private fun parseStrictTaskDurationParam(params: JsonObject, @Suppress("UNUSED_PARAMETER") lang: AppLanguage): Int? {
        val elem = params["durationMinutes"] as? JsonPrimitive ?: return null
        if (elem.isString) {
            val raw = elem.content.trim()
            if (raw.isEmpty() || raw.contains('.')) return null
            val parsed = raw.toIntOrNull() ?: return null
            return if (DailyPlannerTimerEngine.isExactSpecTaskDuration(parsed)) parsed else null
        }
        val num = elem.intOrNull ?: return null
        val d = elem.doubleOrNull
        if (d != null && d != num.toDouble()) return null
        return if (DailyPlannerTimerEngine.isExactSpecTaskDuration(num)) num else null
    }

    private fun parseParams(raw: String, canonicalType: String): JsonObject {
        val trimmed = raw.trim()
        if (trimmed.startsWith("{")) {
            val parsed = runCatching { json.parseToJsonElement(trimmed).jsonObject }.getOrNull()
            if (parsed != null) return parsed
        }
        // Backward compatibility with legacy plain-string paramsJson for create_task
        return if (canonicalType == "create_task" && trimmed.isNotEmpty()) {
            buildJsonObject { put("title", trimmed) }
        } else {
            JsonObject(emptyMap())
        }
    }

    private fun <T> resolveExactOrContains(
        items: List<T>,
        needle: String,
        label: (T) -> String,
        altContains: ((T, String) -> Boolean)? = null,
    ): ResolveResult<T> {
        val exact = items.filter { label(it).equals(needle, true) }
        if (exact.size == 1) return ResolveResult.Found(exact.single())
        if (exact.size > 1) return ResolveResult.Ambiguous(exact.map(label))
        val partial = items.filter {
            label(it).contains(needle, true) || (altContains?.invoke(it, needle) == true)
        }
        return when {
            partial.isEmpty() -> ResolveResult.NotFound
            partial.size == 1 -> ResolveResult.Found(partial.single())
            else -> ResolveResult.Ambiguous(partial.map(label))
        }
    }

    private fun resolveTaskStrict(params: JsonObject, snapshot: PathAppSnapshot): ResolveResult<PlannerTask> {
        params.str("taskId")?.let { id ->
            val found = snapshot.tasks.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val needle = params.str("matchTitle") ?: params.str("title") ?: return ResolveResult.NotFound
        return resolveExactOrContains(snapshot.tasks, needle, label = { it.title })
    }

    private fun resolveTask(params: JsonObject, snapshot: PathAppSnapshot): PlannerTask? =
        (resolveTaskStrict(params, snapshot) as? ResolveResult.Found)?.value

    private fun resolveClassroomStrict(params: JsonObject, snapshot: PathAppSnapshot): ResolveResult<Classroom> {
        params.str("classroomId")?.let { id ->
            val found = snapshot.classrooms.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val name = params.str("classroomName") ?: return ResolveResult.NotFound
        return resolveExactOrContains(
            snapshot.classrooms,
            name,
            label = { it.name },
            altContains = { cls, q -> cls.subject.contains(q, true) },
        )
    }

    private fun resolveHomeworkStrict(params: JsonObject, cls: Classroom): ResolveResult<HomeworkItem> {
        params.str("homeworkId")?.let { id ->
            val found = cls.homework.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val title = params.str("homeworkTitle") ?: params.str("title") ?: return ResolveResult.NotFound
        return resolveExactOrContains(cls.homework, title, label = { it.title })
    }

    private fun resolveExamStrict(params: JsonObject, cls: Classroom): ResolveResult<ExamItem> {
        params.str("examId")?.let { id ->
            val found = cls.exams.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val title = params.str("examTitle") ?: params.str("title") ?: return ResolveResult.NotFound
        return resolveExactOrContains(cls.exams, title, label = { it.title })
    }

    private fun resolveFriendStrict(params: JsonObject, snapshot: PathAppSnapshot): ResolveResult<FriendItem> {
        params.str("userId")?.let { id ->
            val found = snapshot.friends.firstOrNull { it.userId == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val un = params.str("username") ?: return ResolveResult.NotFound
        val matches = snapshot.friends.filter { it.username.equals(un, true) }
        return when {
            matches.isEmpty() -> ResolveResult.NotFound
            matches.size == 1 -> ResolveResult.Found(matches.single())
            else -> ResolveResult.Ambiguous(matches.map { "@${it.username}" })
        }
    }

    private fun resolveGroupStrict(params: JsonObject, snapshot: PathAppSnapshot): ResolveResult<StudyGroup> {
        params.str("groupId")?.let { id ->
            val found = snapshot.groups.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val name = params.str("groupName") ?: params.str("name") ?: return ResolveResult.NotFound
        return resolveExactOrContains(snapshot.groups, name, label = { it.name })
    }

    private fun resolveSmartMarkStrict(params: JsonObject, snapshot: PathAppSnapshot): ResolveResult<SmartMarkAssignment> {
        params.str("assignmentId")?.let { id ->
            val found = snapshot.smartMarkAssignments.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val title = params.str("assignmentTitle") ?: params.str("title") ?: return ResolveResult.NotFound
        return resolveExactOrContains(snapshot.smartMarkAssignments, title, label = { it.title })
    }

    private fun resolveSmartMarkSubmissionStrict(params: JsonObject, a: SmartMarkAssignment): ResolveResult<SmartMarkSubmission> {
        params.str("submissionId")?.let { id ->
            val found = a.submissions.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val student = params.str("studentName") ?: return ResolveResult.NotFound
        return resolveExactOrContains(a.submissions, student, label = { it.studentName })
    }

    private fun resolveParentLinkStrict(params: JsonObject, snapshot: PathAppSnapshot): ResolveResult<ParentChildLink> {
        params.str("linkId")?.let { id ->
            val found = snapshot.parentLinks.firstOrNull { it.id == id }
            return if (found != null) ResolveResult.Found(found) else ResolveResult.NotFound
        }
        val studentName = params.str("studentName") ?: return ResolveResult.NotFound
        return resolveExactOrContains(snapshot.parentLinks, studentName, label = { it.studentName })
    }

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

    private fun JsonObject.bool(key: String): Boolean? =
        (this[key] as? JsonPrimitive)?.booleanOrNull

    private fun JsonObject.int(key: String): Int? =
        (this[key] as? JsonPrimitive)?.intOrNull

    private fun JsonObject.double(key: String): Double? =
        (this[key] as? JsonPrimitive)?.doubleOrNull
}
