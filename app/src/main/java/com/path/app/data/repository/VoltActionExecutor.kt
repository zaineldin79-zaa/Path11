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

        // Teacher-only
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
    )

    fun canonicalize(rawType: String): String {
        val clean = rawType.trim().lowercase()
        return aliases[clean] ?: clean
    }

    fun specFor(rawType: String): VoltActionSpec? = specs[canonicalize(rawType)]

    fun utcToday(): String = LocalDate.now(ZoneOffset.UTC).toString()

    fun isAuthorized(spec: VoltActionSpec, role: UserRole?): Boolean {
        val effectiveRole = role ?: UserRole.STUDENT
        return effectiveRole in spec.roles
    }
}

/**
 * Builds compact, sanitized, role-scoped read-only context for Path11 /api/volt/chat
 * so VOLT can answer questions about scores, achievements, tasks, progress, and
 * target existing items accurately without exposing sensitive tokens or unrelated records.
 */
object VoltContextBuilder {
    internal const val MAX_CONTEXT_JSON_CHARS = 14_000

    fun buildContextJson(snapshot: PathAppSnapshot): String {
        val user = snapshot.currentUser
        val role = user?.role ?: UserRole.STUDENT
        val today = VoltActionCatalog.utcToday()
        val todayHist = snapshot.history.firstOrNull { it.date == today }
            ?: snapshot.history.maxByOrNull { it.date }
        val s = snapshot.settings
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
        val role = user?.role ?: UserRole.STUDENT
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
        val userId = user?.id ?: "local"

        return when (canonicalType) {
            "set_theme" -> executeSetTheme(params, lang, repository)
            "update_appearance", "update_settings" -> executeUpdateSettings(params, lang, repository)
            "update_privacy_settings" -> executeUpdatePrivacy(params, snapshot, repository)
            "update_profile" -> executeUpdateProfile(params, snapshot, repository)
            "update_notification_preferences" -> executeUpdateNotificationPrefs(params, snapshot, userId, repository)
            "mark_notification_read" -> executeMarkNotificationRead(params, snapshot, repository)
            "mark_all_notifications_read" -> {
                repository.markAllNotificationsRead()
                PathResult.Success(VoltExecutionResult("Marked all notifications as read."))
            }
            "revoke_session" -> executeRevokeSession(params, snapshot, repository)
            "revoke_other_sessions" -> {
                repository.revokeOtherSessions()
                PathResult.Success(VoltExecutionResult("Revoked all other sessions."))
            }
            "create_local_backup" -> when (val r = repository.createLocalBackup()) {
                is PathResult.Success -> PathResult.Success(VoltExecutionResult("Backup saved: ${r.value.fileName}"))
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
                PathResult.Success(VoltExecutionResult("Dismissed planner suggestion."))
            }
            "claim_freedom_reward" -> executeClaimFreedomReward(params, snapshot, repository)
            "record_focus_session" -> executeRecordFocusSession(params, repository)
            "start_planner_day" -> {
                val task = resolveTask(params, snapshot)
                repository.startPlannerDay(task?.id)
                val label = task?.let { " focusing on \"${it.title}\"" }.orEmpty()
                PathResult.Success(VoltExecutionResult("Started daily planner timer$label."))
            }
            "toggle_planner_timer_pause" -> {
                repository.togglePlannerTimerPause()
                PathResult.Success(VoltExecutionResult("Toggled planner timer pause/resume."))
            }
            "reset_planner_timer" -> {
                repository.resetPlannerTimer()
                PathResult.Success(VoltExecutionResult("Reset planner timer."))
            }
            "select_focus_task" -> {
                val task = resolveTask(params, snapshot)
                    ?: return PathResult.Error("Could not find that planner task.")
                repository.selectPlannerFocusTask(task.id)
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
                ),
            )
            "open_path_lock_permissions" -> PathResult.Success(
                VoltExecutionResult(
                    message = "Opening Android Accessibility settings so you can grant PATH LOCK permission.",
                    consumesQuota = false,
                    navigationTarget = VoltNavigationTargets.LOCK_ACCESSIBILITY_SETTINGS,
                ),
            )

            // Classrooms, Homework, Exams, Chat, Social
            "join_classroom_by_code" -> {
                val code = params.str("code") ?: return PathResult.Error("Classroom invite code is required.")
                when (val r = repository.joinClassroomByCode(code)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Joined classroom \"${r.value.name}\"."))
                    is PathResult.Error -> r
                }
            }
            "send_classroom_message" -> {
                val cls = resolveClassroom(params, snapshot)
                    ?: return PathResult.Error("Could not find that classroom.")
                val text = params.str("text") ?: return PathResult.Error("Message text is required.")
                repository.sendClassroomMessage(cls.id, text)
                PathResult.Success(VoltExecutionResult("Sent message to \"${cls.name}\"."))
            }
            "submit_homework" -> {
                val cls = resolveClassroom(params, snapshot)
                    ?: return PathResult.Error("Could not find that classroom.")
                val hw = resolveHomework(params, cls)
                    ?: return PathResult.Error("Could not find that homework assignment.")
                val isFirst = hw.submittedCount == 0
                // Never pass model/client-supplied marks — grading stays strictly teacher-side.
                repository.submitHomework(cls.id, hw.id, earnedMarks = null, isFirstSubmission = isFirst)
                PathResult.Success(VoltExecutionResult("Submitted homework \"${hw.title}\" in ${cls.name}."))
            }
            "submit_exam" -> {
                val cls = resolveClassroom(params, snapshot)
                    ?: return PathResult.Error("Could not find that classroom.")
                val exam = resolveExam(params, cls)
                    ?: return PathResult.Error("Could not find that exam.")
                val answers = (params["answers"] as? JsonObject)
                    ?.entries
                    ?.associate { (k, v) -> k to (v.jsonPrimitive.contentOrNull ?: "") }
                    ?: emptyMap()
                when (val r = repository.submitExam(cls.id, exam.id, answers)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Submitted exam \"${exam.title}\"."))
                    is PathResult.Error -> r
                }
            }
            "mark_rank_event_viewed" -> {
                val eventId = params.str("eventId") ?: return PathResult.Error("Missing rank eventId.")
                repository.markRankEventViewed(eventId)
                PathResult.Success(VoltExecutionResult("Marked rank event as viewed."))
            }
            "add_friend" -> {
                val username = params.str("username") ?: return PathResult.Error("Username is required.")
                when (val r = repository.addFriend(username)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Sent friend request to ${r.value.username}."))
                    is PathResult.Error -> r
                }
            }
            "respond_friend_request" -> {
                val friend = resolveFriend(params, snapshot)
                    ?: return PathResult.Error("Could not find that friend request.")
                val accept = params.bool("accept") ?: return PathResult.Error("Specify accept=true or false.")
                repository.respondFriendRequest(friend.userId, accept)
                PathResult.Success(VoltExecutionResult("${if (accept) "Accepted" else "Declined"} friend request from ${friend.username}."))
            }
            "remove_friend" -> {
                val friend = resolveFriend(params, snapshot)
                    ?: return PathResult.Error("Could not find that friend.")
                repository.removeFriend(friend.userId)
                PathResult.Success(VoltExecutionResult("Removed ${friend.username} from friends."))
            }
            "create_group" -> {
                val name = params.str("name") ?: return PathResult.Error("Group name is required.")
                when (val r = repository.createGroup(name, params.str("description").orEmpty())) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Created study group \"${r.value.name}\" (code ${r.value.inviteCode})."))
                    is PathResult.Error -> r
                }
            }
            "join_group_by_code" -> {
                val code = params.str("code") ?: return PathResult.Error("Group invite code is required.")
                when (val r = repository.joinGroupByCode(code)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Joined study group \"${r.value.name}\"."))
                    is PathResult.Error -> r
                }
            }
            "regenerate_group_invite" -> {
                val group = resolveGroup(params, snapshot)
                    ?: return PathResult.Error("Could not find that study group.")
                when (val r = repository.regenerateGroupInvite(group.id)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("New invite code for \"${group.name}\": ${r.value.code}"))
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
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Created classroom \"${r.value.name}\" (code ${r.value.inviteCode})."))
                    is PathResult.Error -> r
                }
            }
            "regenerate_classroom_invite" -> {
                val cls = resolveClassroom(params, snapshot)
                    ?: return PathResult.Error("Could not find that classroom.")
                when (val r = repository.regenerateClassroomInvite(cls.id)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("New classroom invite code for \"${cls.name}\": ${r.value.code}"))
                    is PathResult.Error -> r
                }
            }
            "revoke_classroom_invite" -> {
                val invId = params.str("invitationId")
                    ?: params.str("code")?.let { code ->
                        snapshot.classroomInvitations.firstOrNull { it.code.equals(code, true) }?.id
                    }
                    ?: return PathResult.Error("Classroom invitation not found.")
                repository.revokeClassroomInvite(invId)
                PathResult.Success(VoltExecutionResult("Revoked classroom invitation."))
            }
            "create_homework" -> {
                val cls = resolveClassroom(params, snapshot)
                    ?: return PathResult.Error("Could not find that classroom.")
                val title = params.str("title") ?: return PathResult.Error("Homework title is required.")
                val dueDate = params.str("dueDate") ?: effectiveDate
                val totalMarks = (params.double("totalMarks") ?: 100.0).coerceIn(1.0, 1000.0)
                repository.createHomework(cls.id, title, params.str("description").orEmpty(), dueDate, totalMarks)
                PathResult.Success(VoltExecutionResult("Assigned homework \"$title\" in ${cls.name}."))
            }
            "create_exam" -> executeCreateExam(params, snapshot, effectiveDate, repository)
            "grade_exam_submission" -> {
                val subId = params.str("submissionId") ?: return PathResult.Error("Missing submissionId.")
                val marks = params.double("manualMarks") ?: return PathResult.Error("Missing manualMarks.")
                when (val r = repository.gradeExamSubmission(subId, marks)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Graded exam submission: $marks marks."))
                    is PathResult.Error -> r
                }
            }
            "create_smartmark_assignment" -> executeCreateSmartMark(params, snapshot, userId, effectiveDate, repository)
            "save_smartmark_mark_scheme" -> executeSaveMarkScheme(params, snapshot, repository)
            "run_smartmark_ai_grade" -> executeRunSmartMarkGrade(params, snapshot, repository)
            "override_smartmark_score" -> executeOverrideSmartMarkScore(params, snapshot, repository)
            "release_smartmark_submission" -> executeReleaseSmartMark(params, snapshot, repository)
            "add_question_bank_entry" -> executeAddQuestionBank(params, repository)

            // Parent & Linking
            "create_parent_invite" -> {
                val studentUsername = params.str("studentUsername")
                    ?: return PathResult.Error("Student username is required.")
                when (val r = repository.createParentInvite(studentUsername)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Parent invite code generated: ${r.value.code} (expires in 24h)."))
                    is PathResult.Error -> r
                }
            }
            "approve_parent_invite" -> {
                val code = params.str("code") ?: return PathResult.Error("Invite code is required.")
                when (val r = repository.approveParentInvite(code)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult("Approved parent link."))
                    is PathResult.Error -> r
                }
            }
            "revoke_parent_link" -> {
                val link = params.str("linkId")?.let { id -> snapshot.parentLinks.firstOrNull { it.id == id } }
                    ?: params.str("studentName")?.let { name ->
                        snapshot.parentLinks.firstOrNull { it.studentName.contains(name, true) }
                    }
                    ?: return PathResult.Error("Parent link not found.")
                repository.revokeParentLink(link.id)
                PathResult.Success(VoltExecutionResult("Revoked parent link for ${link.studentName}."))
            }
            "acknowledge_low_mark_alert" -> {
                val alertId = params.str("alertId") ?: return PathResult.Error("Missing alertId.")
                if (snapshot.parentLowMarkAlerts.none { it.id == alertId }) {
                    return PathResult.Error("Low-mark alert not found.")
                }
                repository.acknowledgeLowMarkAlert(alertId)
                PathResult.Success(VoltExecutionResult("Acknowledged low-mark alert."))
            }
            "generate_weekly_parent_report" -> {
                val studentId = params.str("studentId")
                    ?: snapshot.parentLinks.firstOrNull { it.status == "active" }?.studentId
                    ?: return PathResult.Error("No active linked student found.")
                when (val r = repository.generateWeeklyParentReport(studentId)) {
                    is PathResult.Success -> PathResult.Success(VoltExecutionResult(r.value.summaryText))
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
        return PathResult.Success(VoltExecutionResult("Revoked session $id."))
    }

    private suspend fun executeVerifyBackup(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val backup = params.str("backupId")?.let { id -> snapshot.backups.firstOrNull { it.id == id } }
            ?: snapshot.backups.maxByOrNull { it.createdAt }
            ?: return PathResult.Error("No backup found to verify.")
        return when (val r = repository.verifyBackup(backup)) {
            is PathResult.Success -> PathResult.Success(VoltExecutionResult(if (r.value) "Backup ${backup.fileName} passed SHA-256 verification." else "Backup ${backup.fileName} verification failed."))
            is PathResult.Error -> r
        }
    }

    private suspend fun executeBlockUser(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val friend = resolveFriend(params, snapshot)
        val userId = params.str("userId") ?: friend?.userId ?: params.str("username")?.let { "usr_${it.lowercase()}" }
            ?: return PathResult.Error("Specify a user to block.")
        val username = params.str("username") ?: friend?.username ?: userId
        repository.blockUser(userId, username, params.str("reason").orEmpty())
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
        return PathResult.Success(VoltExecutionResult("Unblocked ${blocked.blockedUsername}."))
    }

    private suspend fun executeCreateTask(
        params: JsonObject,
        userId: String,
        effectiveDate: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val title = params.str("title")?.ifBlank { null } ?: "Focused Study Block"
        val task = PlannerTask(
            id = "tsk_${UUID.randomUUID().toString().replace("-", "").take(10)}",
            userId = userId,
            title = title,
            subject = params.str("subject").orEmpty(),
            scheduledDate = params.str("scheduledDate") ?: effectiveDate,
            startTime = params.str("startTime"),
            durationMinutes = (params.int("durationMinutes") ?: 60).coerceIn(30, 240),
            isRequired = params.bool("isRequired") ?: true,
            notes = params.str("notes").orEmpty(),
        )
        repository.upsertTask(task)
        return PathResult.Success(VoltExecutionResult("Added \"$title\" to your planner (${task.scheduledDate})."))
    }

    private suspend fun executeUpdateTask(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val existing = resolveTask(params, snapshot)
            ?: return PathResult.Error("Could not find that planner task.")
        val updated = existing.copy(
            title = params.str("title") ?: existing.title,
            subject = params.str("subject") ?: existing.subject,
            scheduledDate = params.str("scheduledDate") ?: existing.scheduledDate,
            startTime = params.str("startTime") ?: existing.startTime,
            durationMinutes = params.int("durationMinutes")?.coerceIn(30, 240) ?: existing.durationMinutes,
            isRequired = params.bool("isRequired") ?: existing.isRequired,
            notes = if (params.containsKey("notes")) params.str("notes").orEmpty() else existing.notes,
        )
        repository.upsertTask(updated)
        return PathResult.Success(VoltExecutionResult("Updated task \"${updated.title}\"."))
    }

    private suspend fun executeSetTaskCompleted(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        targetCompleted: Boolean,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val lang = snapshot.settings.language
        val existing = resolveTask(params, snapshot)
            ?: return PathResult.Error(
                lang.tx("Could not find that planner task.", "تعذر العثور على هذه المهمة.", "Tâche introuvable."),
            )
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
        val existing = resolveTask(params, snapshot)
            ?: return PathResult.Error(
                lang.tx("Could not find that planner task.", "تعذر العثور على هذه المهمة.", "Tâche introuvable."),
            )
        repository.deleteTask(existing.id)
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
        val reward = params.str("rewardId")?.let { id -> snapshot.plannerFreedomRewards.firstOrNull { it.id == id } }
            ?: snapshot.plannerFreedomRewards.firstOrNull { !it.claimed }
            ?: return PathResult.Error("No unclaimed freedom reward available.")
        repository.claimFreedomReward(reward.id)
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
        repository.recordFocusSession(subject, plannedMin, completedMin, params.bool("completed") ?: true)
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
        repository.createStudyPlan(title, examDate, subjects, dailyMinutes)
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
        repository.updateAppRestriction(
            existing.copy(enabled = nextEnabled, mode = mode, blockedFeatures = blocked, keepAllowed = nextKeepAllowed),
        )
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
        repository.setPathLockStatus(attempt.newStatus, attempt.message)
        return if (attempt.allowed) {
            PathResult.Success(VoltExecutionResult(attempt.message))
        } else {
            PathResult.Error(
                lang.tx(
                    attempt.message,
                    "تعذر تفعيل PATH LOCK. تأكد من تفعيل خدمة إمكانية الوصول أولاً.",
                    "Impossible d'activer PATH LOCK. Activez d'abord l'accessibilité.",
                ),
            )
        }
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
            is PathResult.Success -> PathResult.Success(VoltExecutionResult("Created challenge \"${r.value.title}\" ($format, ${days}d)."))
            is PathResult.Error -> r
        }
    }

    private suspend fun executeCreateExam(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        effectiveDate: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val cls = resolveClassroom(params, snapshot) ?: return PathResult.Error("Could not find that classroom.")
        val title = params.str("title") ?: return PathResult.Error("Exam title is required.")
        val dueDate = params.str("dueDate") ?: effectiveDate
        val duration = (params.int("durationMinutes") ?: 45).coerceIn(5, 300)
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
        repository.createExam(cls.id, title, dueDate, duration, questions)
        return PathResult.Success(VoltExecutionResult("Created exam \"$title\" in ${cls.name}."))
    }

    private suspend fun executeCreateSmartMark(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        userId: String,
        effectiveDate: String,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val cls = resolveClassroom(params, snapshot) ?: snapshot.classrooms.firstOrNull()
            ?: return PathResult.Error("Create or select a classroom first.")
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
            is PathResult.Success -> PathResult.Success(VoltExecutionResult("Created SmartMark assignment \"${r.value.title}\"."))
            is PathResult.Error -> r
        }
    }

    private suspend fun executeSaveMarkScheme(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val assignment = resolveSmartMark(params, snapshot) ?: return PathResult.Error("SmartMark assignment not found.")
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
            is PathResult.Success -> PathResult.Success(VoltExecutionResult("Saved mark scheme for \"${assignment.title}\"."))
            is PathResult.Error -> r
        }
    }

    private suspend fun executeRunSmartMarkGrade(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val assignment = resolveSmartMark(params, snapshot) ?: return PathResult.Error("SmartMark assignment not found.")
        val sub = resolveSmartMarkSubmission(params, assignment) ?: return PathResult.Error("Submission not found.")
        return when (val r = repository.runSmartMarkAiGrade(assignment.id, sub.id, params.str("extractedText").orEmpty())) {
            is PathResult.Success -> PathResult.Success(VoltExecutionResult("Completed SmartMark AI grading for ${sub.studentName}."))
            is PathResult.Error -> r
        }
    }

    private suspend fun executeOverrideSmartMarkScore(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val assignment = resolveSmartMark(params, snapshot) ?: return PathResult.Error("SmartMark assignment not found.")
        val sub = resolveSmartMarkSubmission(params, assignment) ?: return PathResult.Error("Submission not found.")
        val newMarks = params.double("newMarks") ?: return PathResult.Error("newMarks is required.")
        return when (val r = repository.overrideSmartMarkScore(assignment.id, sub.id, newMarks, params.str("teacherNote").orEmpty())) {
            is PathResult.Success -> PathResult.Success(VoltExecutionResult("Updated ${sub.studentName}'s mark to $newMarks."))
            is PathResult.Error -> r
        }
    }

    private suspend fun executeReleaseSmartMark(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        repository: PathDataRepository,
    ): PathResult<VoltExecutionResult> {
        val assignment = resolveSmartMark(params, snapshot) ?: return PathResult.Error("SmartMark assignment not found.")
        val sub = resolveSmartMarkSubmission(params, assignment) ?: return PathResult.Error("Submission not found.")
        return when (val r = repository.releaseSmartMarkSubmission(assignment.id, sub.id)) {
            is PathResult.Success -> PathResult.Success(VoltExecutionResult("Released SmartMark result for ${sub.studentName}."))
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
        return PathResult.Success(VoltExecutionResult("Added question to Question Bank (${entry.subject})."))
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

    private fun resolveTask(params: JsonObject, snapshot: PathAppSnapshot): PlannerTask? {
        params.str("taskId")?.let { id -> snapshot.tasks.firstOrNull { it.id == id }?.let { return it } }
        val needle = params.str("matchTitle") ?: params.str("title") ?: return null
        return snapshot.tasks.firstOrNull { it.title.equals(needle, true) }
            ?: snapshot.tasks.firstOrNull { it.title.contains(needle, true) }
    }

    private fun resolveClassroom(params: JsonObject, snapshot: PathAppSnapshot): Classroom? {
        params.str("classroomId")?.let { id -> snapshot.classrooms.firstOrNull { it.id == id }?.let { return it } }
        val name = params.str("classroomName") ?: return null
        return snapshot.classrooms.firstOrNull { it.name.equals(name, true) }
            ?: snapshot.classrooms.firstOrNull { it.name.contains(name, true) || it.subject.contains(name, true) }
    }

    private fun resolveHomework(params: JsonObject, cls: Classroom): HomeworkItem? {
        params.str("homeworkId")?.let { id -> cls.homework.firstOrNull { it.id == id }?.let { return it } }
        val title = params.str("homeworkTitle") ?: params.str("title") ?: return null
        return cls.homework.firstOrNull { it.title.equals(title, true) }
            ?: cls.homework.firstOrNull { it.title.contains(title, true) }
    }

    private fun resolveExam(params: JsonObject, cls: Classroom): ExamItem? {
        params.str("examId")?.let { id -> cls.exams.firstOrNull { it.id == id }?.let { return it } }
        val title = params.str("examTitle") ?: params.str("title") ?: return null
        return cls.exams.firstOrNull { it.title.equals(title, true) }
            ?: cls.exams.firstOrNull { it.title.contains(title, true) }
    }

    private fun resolveFriend(params: JsonObject, snapshot: PathAppSnapshot): FriendItem? {
        params.str("userId")?.let { id -> snapshot.friends.firstOrNull { it.userId == id }?.let { return it } }
        val un = params.str("username") ?: return null
        return snapshot.friends.firstOrNull { it.username.equals(un, true) }
    }

    private fun resolveGroup(params: JsonObject, snapshot: PathAppSnapshot): StudyGroup? {
        params.str("groupId")?.let { id -> snapshot.groups.firstOrNull { it.id == id }?.let { return it } }
        val name = params.str("groupName") ?: params.str("name") ?: return null
        return snapshot.groups.firstOrNull { it.name.equals(name, true) }
            ?: snapshot.groups.firstOrNull { it.name.contains(name, true) }
    }

    private fun resolveSmartMark(params: JsonObject, snapshot: PathAppSnapshot): SmartMarkAssignment? {
        params.str("assignmentId")?.let { id -> snapshot.smartMarkAssignments.firstOrNull { it.id == id }?.let { return it } }
        val title = params.str("assignmentTitle") ?: params.str("title") ?: return null
        return snapshot.smartMarkAssignments.firstOrNull { it.title.equals(title, true) }
            ?: snapshot.smartMarkAssignments.firstOrNull { it.title.contains(title, true) }
    }

    private fun resolveSmartMarkSubmission(params: JsonObject, a: SmartMarkAssignment): SmartMarkSubmission? {
        params.str("submissionId")?.let { id -> a.submissions.firstOrNull { it.id == id }?.let { return it } }
        val student = params.str("studentName") ?: return null
        return a.submissions.firstOrNull { it.studentName.contains(student, true) }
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
