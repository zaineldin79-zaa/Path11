package com.path.app.data.firebase

import com.path.app.data.local.MutationReplayOutcome
import com.path.app.data.local.PendingCloudMutation
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import kotlinx.serialization.json.Json

/**
 * Pure Kotlin replay dispatcher and non-destructive merge helpers connecting
 * PathSyncOutbox, PathFirestoreRestorer, and PathFirestoreCollabRestorer to
 * DefaultPathRepository without bloating the repository file.
 */
object PathCloudSyncBridge {

    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    fun classifyResult(result: PathResult<*>): MutationReplayOutcome = when (result) {
        is PathResult.Success -> MutationReplayOutcome.SUCCESS
        is PathResult.Error -> {
            val msg = result.message.lowercase()
            if (msg.contains("permission") && !result.isOffline) {
                MutationReplayOutcome.PERMANENT_FAILURE
            } else {
                MutationReplayOutcome.RETRYABLE_FAILURE
            }
        }
    }

    suspend fun replayMutation(
        mutation: PendingCloudMutation,
        snapshot: PathAppSnapshot,
        personal: PathFirestoreSync,
        collab: PathFirestoreCollabSync,
    ): MutationReplayOutcome {
        val result: PathResult<Unit> = when (mutation.entityType) {
            "user" -> snapshot.currentUser?.let { u ->
                val providers = GoogleCredentialHelper.currentProviders()
                personal.upsertUserProfile(
                    profile = u,
                    authProviders = providers.ifEmpty { listOf("password") },
                    hasPassword = providers.any { it == "password" },
                    profileVisibility = snapshot.profileVisibility,
                    allowFriendRequests = snapshot.allowFriendRequests,
                )
            } ?: PathResult.Success(Unit)

            "settings" -> personal.syncSettings(
                snapshot.settings,
                snapshot.profileVisibility,
                snapshot.allowFriendRequests,
                snapshot.weekStartsOn,
            )

            "notification_preferences" -> snapshot.notificationPreferences?.let {
                personal.syncNotificationPreferences(it)
            } ?: PathResult.Success(Unit)

            "path_lock" -> personal.syncPathLockPrefs(snapshot.pathLock)

            "task" -> if (mutation.action == "delete") {
                personal.deleteTask(mutation.entityId)
            } else {
                snapshot.tasks.firstOrNull { it.id == mutation.entityId }
                    ?.let { personal.upsertTask(it) } ?: PathResult.Success(Unit)
            }

            "history" -> personal.syncHistory(snapshot.history)

            "focus_session" -> snapshot.focusSessions.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.syncFocusSession(it) } ?: PathResult.Success(Unit)

            "study_plan" -> snapshot.studyPlans.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.upsertStudyPlanFull(it) } ?: PathResult.Success(Unit)

            "study_plan_topic" -> snapshot.studyPlanTopics.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.upsertStudyPlanTopic(it) } ?: PathResult.Success(Unit)

            "dismissed_suggestion" -> snapshot.plannerDismissedSuggestions.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.upsertDismissedSuggestion(it) } ?: PathResult.Success(Unit)

            "freedom_reward" -> snapshot.plannerFreedomRewards.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.upsertFreedomReward(it) } ?: PathResult.Success(Unit)

            "achievement" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "notification" -> snapshot.notifications.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.syncNotification(it) } ?: PathResult.Success(Unit)

            "volt_message" -> snapshot.voltMessages.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.syncVoltMessageFull(it) } ?: PathResult.Success(Unit)

            "volt_action_usage" -> PathResult.Success(Unit) // Server-enforced via Auth Broker

            "question_bank" -> snapshot.questionBank.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.upsertQuestionBankEntry(it) } ?: PathResult.Success(Unit)

            "revision_rec" -> snapshot.revisionRecommendations.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.upsertRevisionRecommendation(it) } ?: PathResult.Success(Unit)

            "backup" -> snapshot.backups.firstOrNull { it.id == mutation.entityId }
                ?.let { personal.syncBackupMetadata(it) } ?: PathResult.Success(Unit)

            "friend" -> if (mutation.action == "delete") {
                personal.deleteOwnedListItem("friends", mutation.entityId)
            } else {
                snapshot.friends.firstOrNull { it.userId == mutation.entityId }
                    ?.let { personal.upsertFriendRecord(it) } ?: PathResult.Success(Unit)
            }

            "blocked_user" -> if (mutation.action == "delete") {
                personal.deleteOwnedListItem("blockedUsers", mutation.entityId)
            } else {
                snapshot.blockedUsers.firstOrNull { it.blockedUserId == mutation.entityId }
                    ?.let { personal.upsertBlockedUser(it) } ?: PathResult.Success(Unit)
            }

            "session" -> if (mutation.action == "delete") {
                personal.deleteOwnedListItem("sessions", mutation.entityId)
            } else {
                snapshot.sessions.firstOrNull { it.id == mutation.entityId }
                    ?.let { personal.upsertSessionRecord(it) } ?: PathResult.Success(Unit)
            }

            "classroom" -> {
                val cls = snapshot.classrooms.firstOrNull { it.id == mutation.entityId }
                val inv = snapshot.classroomInvitations.firstOrNull { it.classroomId == mutation.entityId && !it.revoked }
                if (cls != null && inv != null) collab.createClassroom(cls, inv) else PathResult.Success(Unit)
            }

            "classroom_message" -> snapshot.classrooms.flatMap { it.messages }
                .firstOrNull { it.id == mutation.entityId }
                ?.let { collab.sendClassroomMessage(it) } ?: PathResult.Success(Unit)

            "homework" -> snapshot.classrooms.flatMap { it.homework }
                .firstOrNull { it.id == mutation.entityId }
                ?.let { collab.createHomework(it) } ?: PathResult.Success(Unit)

            "exam" -> snapshot.classrooms.flatMap { it.exams }
                .firstOrNull { it.id == mutation.entityId }
                ?.let { collab.createExam(it) } ?: PathResult.Success(Unit)

            "group" -> {
                val grp = snapshot.groups.firstOrNull { it.id == mutation.entityId }
                val inv = snapshot.groupInvitations.firstOrNull { it.groupId == mutation.entityId && !it.revoked }
                if (grp != null && inv != null) collab.createGroup(grp, inv) else PathResult.Success(Unit)
            }

            "challenge" -> snapshot.challenges.firstOrNull { it.id == mutation.entityId }
                ?.let { collab.createChallenge(it) } ?: PathResult.Success(Unit)

            "smartmark_assignment" -> snapshot.smartMarkAssignments.firstOrNull { it.id == mutation.entityId }
                ?.let { a ->
                    val members = snapshot.classrooms.firstOrNull { it.id == a.classroomId }?.members?.map { it.userId }.orEmpty()
                    collab.upsertSmartMarkAssignment(a, members)
                } ?: PathResult.Success(Unit)

            "smartmark_submission" -> {
                val pair = snapshot.smartMarkAssignments.firstNotNullOfOrNull { a ->
                    a.submissions.firstOrNull { it.id == mutation.entityId }?.let { s -> a to s }
                }
                if (pair != null) collab.upsertSmartMarkSubmission(pair.second, pair.first.teacherId)
                else PathResult.Success(Unit)
            }

            "parent_link_revoke" -> collab.revokeParentLink(mutation.entityId)

            "parent_alert_ack" -> collab.acknowledgeLowMarkAlert(mutation.entityId)

            "classroom_invite_revoke" -> collab.revokeClassroomInvite(mutation.entityId)

            "exam_submission" -> {
                val sub = snapshot.examSubmissions.firstOrNull { it.id == mutation.entityId }
                val teacherId = sub?.let { s -> snapshot.classrooms.firstOrNull { it.id == s.classroomId }?.teacherId }
                if (sub != null && !teacherId.isNullOrBlank()) collab.submitExam(sub, teacherId)
                else PathResult.Success(Unit)
            }

            "exam_submission_grade" -> {
                val sub = snapshot.examSubmissions.firstOrNull { it.id == mutation.entityId }
                if (sub != null) collab.gradeExamSubmission(sub.classroomId, sub.id, sub.marksEarned)
                else PathResult.Success(Unit)
            }

            "homework_submission" -> {
                val parts = mutation.entityId.split(":")
                if (parts.size == 2) {
                    val hw = snapshot.classrooms.firstOrNull { it.id == parts[0] }?.homework?.firstOrNull { it.id == parts[1] }
                    collab.submitHomework(parts[0], parts[1], hw?.myMarksEarned)
                } else PathResult.Success(Unit)
            }

            "rank_event_view" -> {
                val parts = mutation.entityId.split(":")
                if (parts.size == 2) collab.markRankEventViewed(parts[0], parts[1])
                else PathResult.Success(Unit)
            }

            "rank_snapshot" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "rank_event" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "friend_request_respond" -> collab.respondFriendRequest(mutation.entityId, accept = mutation.action == "accept")

            "friend_request_remove" -> collab.removeFriendRequest(mutation.entityId)

            "challenge_daily_progress" -> snapshot.challengeDailyProgress.firstOrNull { it.id == mutation.entityId }
                ?.let { collab.recordChallengeDailyProgress(it) } ?: PathResult.Success(Unit)

            "smartmark_file" -> snapshot.smartMarkFiles.firstOrNull { it.id == mutation.entityId }
                ?.let { collab.recordSmartMarkFileMetadata(it) } ?: PathResult.Success(Unit)

            "smartmark_scan" -> snapshot.smartMarkScanOriginals.firstOrNull { it.id == mutation.entityId }
                ?.let { collab.recordSmartMarkScanMetadata(it) } ?: PathResult.Success(Unit)

            "smartmark_audit" -> snapshot.smartMarkAssignments.flatMap { it.auditLog }
                .firstOrNull { it.id == mutation.entityId }
                ?.let { collab.recordSmartMarkAudit(it) } ?: PathResult.Success(Unit)

            "point_ledger" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "student_point_audit" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "parent_weekly_report" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "parent_low_mark_alert" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "parent_top3" -> PathResult.Success(Unit) // Server-managed via Auth Broker

            "parent_connection_audit" -> snapshot.parentConnectionAudit.firstOrNull { it.id == mutation.entityId }
                ?.let { collab.createParentConnectionAudit(it) } ?: PathResult.Success(Unit)

            "notification_mark_all" -> personal.markAllNotificationsRead(snapshot.notifications.map { it.id })

            "volt_clear" -> {
                val ids = mutation.entityId.split(",").filter { it.isNotBlank() }
                personal.clearVoltMessages(ids)
            }

            else -> PathResult.Success(Unit)
        }
        return classifyResult(result)
    }

    /**
     * Non-destructive full merge of restored personal + collaborative cloud records
     * into the local snapshot. Preserves any unsynced local drafts and device-local
     * PATH LOCK runtime status.
     */
    fun mergeFullRestore(
        local: PathAppSnapshot,
        personal: FullPersonalRestore?,
        collab: FullCollabRestore?,
        pendingMutations: List<PendingCloudMutation> = emptyList(),
    ): PathAppSnapshot {
        val pendingByType = pendingMutations
            .filterNot { it.permanentFailure }
            .groupBy { it.entityType }
            .mapValues { (_, list) -> list.mapTo(HashSet()) { it.entityId } }
        fun hasPending(type: String): Boolean = !pendingByType[type].isNullOrEmpty()
        fun pendingIds(type: String): Set<String> = pendingByType[type].orEmpty()

        var next = local
        if (personal != null) {
            val mergedUser = personal.profile?.let { cloud ->
                val cur = local.currentUser
                if (cur != null && cur.id == cloud.id) {
                    if (hasPending("user")) {
                        cur.copy(
                            pathPoints = maxOf(cloud.pathPoints, cur.pathPoints),
                            streakDays = maxOf(cloud.streakDays, cur.streakDays),
                        )
                    } else {
                        cloud.copy(
                            fullName = cloud.fullName.ifBlank { cur.fullName },
                            email = cloud.email.ifBlank { cur.email },
                            role = cloud.role ?: cur.role,
                            language = cloud.language ?: cur.language,
                            goals = cloud.goals.ifEmpty { cur.goals },
                            discoverySource = cloud.discoverySource ?: cur.discoverySource,
                            screenTimeGuessMinutes = cloud.screenTimeGuessMinutes ?: cur.screenTimeGuessMinutes,
                            actualDailyScreenMinutes = cloud.actualDailyScreenMinutes ?: cur.actualDailyScreenMinutes,
                            onboardingCompleted = cloud.onboardingCompleted || cur.onboardingCompleted,
                            pathPoints = maxOf(cloud.pathPoints, cur.pathPoints),
                            streakDays = maxOf(cloud.streakDays, cur.streakDays),
                        )
                    }
                } else cloud
            } ?: local.currentUser

            val mergedPathLock = if (hasPending("path_lock")) {
                local.pathLock
            } else {
                personal.pathLockCloudPrefs?.let { cloudLock ->
                    val restoredConfigs = cloudLock.configsJson?.let { raw ->
                        runCatching { json.decodeFromString<Map<String, AppRestrictionConfig>>(raw) }.getOrNull()
                    }
                    // Preserve device-local runtime status and permissionStatus!
                    local.pathLock.copy(
                        scheduleEnabled = cloudLock.scheduleEnabled,
                        scheduleStart = cloudLock.scheduleStart,
                        scheduleEnd = cloudLock.scheduleEnd,
                        configs = if (!restoredConfigs.isNullOrEmpty()) restoredConfigs else local.pathLock.configs,
                    )
                } ?: local.pathLock
            }

            next = next.copy(
                currentUser = mergedUser,
                settings = if (hasPending("settings")) next.settings else (personal.settings ?: next.settings),
                profileVisibility = if (hasPending("settings")) next.profileVisibility else (personal.profileVisibility ?: next.profileVisibility),
                allowFriendRequests = if (hasPending("settings")) next.allowFriendRequests else (personal.allowFriendRequests ?: next.allowFriendRequests),
                weekStartsOn = if (hasPending("settings")) next.weekStartsOn else (personal.weekStartsOn ?: next.weekStartsOn),
                notificationPreferences = if (hasPending("notification_preferences")) {
                    next.notificationPreferences
                } else {
                    val basePrefs = next.notificationPreferences
                        ?: NotificationPreferencesRecord(userId = mergedUser?.id ?: next.currentUser?.id.orEmpty())
                    personal.notificationPreferencesPatch?.applyTo(basePrefs)
                        ?: personal.notificationPreferences
                        ?: next.notificationPreferences
                },
                tasks = mergeTasksPreservingFocus(personal.tasks, next.tasks, pendingIds("task")),
                history = mergeById(personal.history, next.history) { it.date }
                    .sortedByDescending { it.date },
                focusSessions = mergeById(personal.focusSessions, next.focusSessions, pendingIds("focus_session")) { it.id }
                    .sortedByDescending { it.endedAt },
                studyPlans = mergeById(personal.studyPlans, next.studyPlans, pendingIds("study_plan")) { it.id },
                studyPlanSubjects = mergeById(personal.studyPlanSubjects, next.studyPlanSubjects) { it.id },
                studyPlanTopics = mergeById(personal.studyPlanTopics, next.studyPlanTopics, pendingIds("study_plan_topic")) { it.id },
                plannerDismissedSuggestions = mergeById(personal.dismissedSuggestions, next.plannerDismissedSuggestions, pendingIds("dismissed_suggestion")) { it.id },
                plannerFreedomRewards = mergeById(personal.freedomRewards, next.plannerFreedomRewards, pendingIds("freedom_reward")) { it.id },
                achievements = if (personal.achievements.isNotEmpty()) {
                    next.achievements.map { def ->
                        personal.achievements.firstOrNull { it.key == def.key || it.id == def.id } ?: def
                    }
                } else next.achievements,
                notifications = mergeById(personal.notifications, next.notifications, pendingIds("notification")) { it.id }
                    .sortedByDescending { it.createdAt },
                voltMessages = run {
                    val clearedIds = pendingMutations
                        .filterNot { it.permanentFailure }
                        .filter { it.entityType == "volt_clear" && it.action == "delete" }
                        .flatMap { it.entityId.split(",") }
                        .filter { it.isNotBlank() }
                        .toSet()
                    mergeById(personal.voltMessages, next.voltMessages, pendingIds("volt_message")) { it.id }
                        .filterNot { it.id in clearedIds }
                        .sortedBy { it.createdAt }
                },
                voltActionDate = personal.voltActionDate.ifBlank { next.voltActionDate },
                voltActionsUsedToday = maxOf(personal.voltActionsUsedToday, next.voltActionsUsedToday),
                questionBank = mergeById(personal.questionBank, next.questionBank, pendingIds("question_bank")) { it.id },
                revisionRecommendations = mergeById(personal.revisionRecommendations, next.revisionRecommendations, pendingIds("revision_rec")) { it.id },
                backups = mergeById(personal.backups, next.backups, pendingIds("backup")) { it.id },
                blockedUsers = mergeById(personal.blockedUsers, next.blockedUsers, pendingIds("blocked_user")) { it.blockedUserId },
                friends = mergeById(personal.friends, next.friends, pendingIds("friend")) { it.userId },
                sessions = mergeById(personal.sessions, next.sessions, pendingIds("session")) { it.id },
                pathLock = mergedPathLock,
            )
        }
        if (collab != null) {
            next = next.copy(
                classrooms = mergeById(collab.classrooms, next.classrooms, pendingIds("classroom")) { it.id },
                examSubmissions = mergeById(collab.examSubmissions, next.examSubmissions, pendingIds("exam_submission_grade") + pendingIds("exam_submission")) { it.id },
                classroomRankSnapshots = mergeById(collab.rankSnapshots, next.classroomRankSnapshots) { "${it.classroomId}:${it.studentId}" },
                classroomRankEvents = mergeById(collab.rankEvents, next.classroomRankEvents) { it.id },
                classroomRankEventViews = mergeById(collab.rankEventViews, next.classroomRankEventViews) { "${it.eventId}:${it.viewerUserId}" },
                groups = mergeById(collab.groups, next.groups, pendingIds("group")) { it.id },
                challenges = mergeById(collab.challenges, next.challenges, pendingIds("challenge")) { it.id },
                challengeDailyProgress = mergeById(collab.challengeDailyProgress, next.challengeDailyProgress, pendingIds("challenge_daily_progress")) { it.id },
                friends = mergeById(collab.friendRequests, next.friends, pendingIds("friend_request_respond") + pendingIds("friend")) { it.userId },
                smartMarkAssignments = mergeById(collab.smartMarkAssignments, next.smartMarkAssignments, pendingIds("smartmark_assignment")) { it.id },
                smartMarkFiles = mergeById(collab.smartMarkFiles, next.smartMarkFiles, pendingIds("smartmark_file")) { it.id },
                smartMarkScanOriginals = mergeById(collab.smartMarkScanOriginals, next.smartMarkScanOriginals, pendingIds("smartmark_scan")) { it.id },
                parentLinks = mergeById(collab.parentLinks, next.parentLinks, pendingIds("parent_link_revoke")) { it.id },
                parentLowMarkAlerts = mergeById(collab.parentLowMarkAlerts, next.parentLowMarkAlerts, pendingIds("parent_alert_ack")) { it.id },
                parentWeeklyReports = mergeById(collab.parentWeeklyReports, next.parentWeeklyReports, pendingIds("parent_weekly_report")) { it.id },
                parentTopThreeAchievements = mergeById(collab.parentTopThreeAchievements, next.parentTopThreeAchievements, pendingIds("parent_top3")) { it.id },
                parentConnectionAudit = mergeById(collab.parentConnectionAudit, next.parentConnectionAudit, pendingIds("parent_connection_audit")) { it.id },
                pointLedger = mergeById(collab.pointLedger, next.pointLedger, pendingIds("point_ledger")) { it.id },
                studentPointAudit = mergeById(collab.studentPointAudit, next.studentPointAudit, pendingIds("student_point_audit")) { it.id },
            )
        }
        return next
    }

    /**
     * Merges cloud tasks with local tasks without losing local focus progress,
     * task creation timestamps, earned completions, or deterministic queue order.
     */
    fun mergeTasksPreservingFocus(
        cloud: List<PlannerTask>,
        local: List<PlannerTask>,
        preferLocalIds: Set<String> = emptySet(),
    ): List<PlannerTask> {
        val localById = local.associateBy { it.id }
        val mergedCloud = cloud.map { remote ->
            val existing = localById[remote.id]
            if (existing == null) {
                remote
            } else if (remote.id in preferLocalIds) {
                existing
            } else {
                val safeFocused = maxOf(remote.focusedSeconds, existing.focusedSeconds)
                val safeCreatedAt = if (existing.createdAt > 0L) existing.createdAt else remote.createdAt
                val candidate = remote.copy(
                    focusedSeconds = safeFocused,
                    createdAt = safeCreatedAt,
                )
                val completedByFocus = DailyPlannerTimerEngine.hasCompletedRequiredFocus(candidate)
                val mergedCompleted = remote.completed || existing.completed || completedByFocus
                candidate.copy(
                    completed = mergedCompleted,
                    completedAt = if (mergedCompleted) (existing.completedAt ?: remote.completedAt) else null,
                )
            }
        }
        val cloudIds = mergedCloud.mapTo(HashSet()) { it.id }
        return (mergedCloud + local.filter { it.id !in cloudIds })
            .sortedWith(compareBy({ it.scheduledDate }, { it.startTime ?: "99:99" }, { it.createdAt }, { it.id }))
    }

    private fun <T> mergeById(
        cloud: List<T>,
        local: List<T>,
        preferLocalKeys: Set<String> = emptySet(),
        key: (T) -> String,
    ): List<T> {
        val localPrefer = if (preferLocalKeys.isEmpty()) emptyMap() else {
            local.filter { key(it) in preferLocalKeys }.associateBy { key(it) }
        }
        val mergedCloud = cloud.map { item -> localPrefer[key(item)] ?: item }
        val cloudKeys = mergedCloud.mapTo(HashSet()) { key(it) }
        return mergedCloud + local.filter { key(it) !in cloudKeys }
    }
}
