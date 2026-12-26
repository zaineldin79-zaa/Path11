package com.path.app.data.firebase

import android.content.Context
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.path.app.R
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Full owner-scoped personal restoration from Firestore on login, app restart,
 * reinstall, or device switch. Strictly uses the named Firestore database.
 */
open class PathFirestoreRestorer(private val context: Context) {

    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    private val db: FirebaseFirestore by lazy {
        FirebaseFirestore.getInstance(context.getString(R.string.firestore_database_id))
    }

    open suspend fun restorePersonalState(uid: String): PathResult<FullPersonalRestore> = try {
        val userDoc = db.collection("users").document(uid)
        val profile = userDoc.get().await().takeIf { it.exists() }?.toUserProfile(uid)
        val settingsDoc = userDoc.collection("settings").document("app").get().await()
        val notifPrefDoc = userDoc.collection("settings").document("notifications").get().await()
        val pathLockDoc = userDoc.collection("settings").document("pathLock").get().await()

        val tasks = userDoc.collection("tasks").get().await().documents.mapNotNull { it.toPlannerTask(uid) }
        val history = userDoc.collection("history").get().await().documents.mapNotNull { it.toHistory() }
        val focus = userDoc.collection("focusSessions").get().await().documents.mapNotNull { it.toFocusSession(uid) }
        val studyPlans = userDoc.collection("studyPlans").get().await().documents.mapNotNull { it.toStudyPlan(uid) }
        val studyPlanSubjects = userDoc.collection("studyPlanSubjects").get().await().documents.mapNotNull { d ->
            val name = d.getString("name") ?: return@mapNotNull null
            StudyPlanSubjectRecord(
                id = d.id,
                studyPlanId = d.getString("studyPlanId").orEmpty(),
                name = name,
                weight = (d.getLong("weight") ?: 1L).toInt(),
                colorHex = d.getString("colorHex") ?: "#FFD600",
            )
        }
        val studyPlanTopics = userDoc.collection("studyPlanTopics").get().await().documents.mapNotNull { d ->
            val title = d.getString("title") ?: return@mapNotNull null
            StudyPlanTopicRecord(
                id = d.id,
                subjectId = d.getString("subjectId").orEmpty(),
                studyPlanId = d.getString("studyPlanId").orEmpty(),
                title = title,
                difficulty = d.getString("difficulty") ?: "medium",
                completed = d.getBoolean("completed") ?: false,
            )
        }
        val dismissed = userDoc.collection("dismissedSuggestions").get().await().documents.mapNotNull { d ->
            val key = d.getString("suggestionKey") ?: return@mapNotNull null
            PlannerDismissedSuggestionRecord(d.id, uid, key, d.getLong("dismissedAt") ?: d.tsMs("updatedAt"))
        }
        val rewards = userDoc.collection("freedomRewards").get().await().documents.mapNotNull { d ->
            val date = d.getString("date") ?: return@mapNotNull null
            PlannerFreedomRewardRecord(d.id, uid, date, unlockedMinutes = (d.getLong("unlockedMinutes") ?: 30L).toInt(), claimed = d.getBoolean("claimed") ?: false, createdAt = d.getLong("createdAtMs") ?: d.tsMs("updatedAt"))
        }
        val achievements = userDoc.collection("achievements").get().await().documents.mapNotNull { it.toAchievement() }
        val notifications = userDoc.collection("notifications").get().await().documents.mapNotNull { d ->
            val title = d.getString("title") ?: return@mapNotNull null
            NotificationItem(
                id = d.id,
                userId = uid,
                type = d.getString("type") ?: "info",
                title = title,
                body = d.getString("body").orEmpty(),
                read = d.getBoolean("read") ?: false,
                relatedId = d.getString("relatedId"),
                createdAt = d.getLong("createdAtMs") ?: d.tsMs("updatedAt"),
            )
        }
        val voltMessages = userDoc.collection("voltMessages").get().await().documents.mapNotNull { it.toVoltMessage() }
            .sortedBy { it.createdAt }
        val voltUsageDocs = userDoc.collection("voltActionUsage").get().await().documents
        val latestUsage = voltUsageDocs.maxByOrNull { it.getString("date") ?: it.id }
        val questionBank = userDoc.collection("questionBank").get().await().documents.mapNotNull { d ->
            val prompt = d.getString("prompt") ?: return@mapNotNull null
            QuestionBankEntry(
                id = d.id,
                subject = d.getString("subject").orEmpty(),
                topic = d.getString("topic").orEmpty(),
                difficulty = d.getString("difficulty") ?: "medium",
                prompt = prompt,
                answer = d.getString("answer").orEmpty(),
                marks = d.getDouble("marks") ?: 2.0,
                createdAt = d.getLong("createdAtMs") ?: d.tsMs("updatedAt"),
            )
        }
        val revisionRecs = userDoc.collection("revisionRecommendations").get().await().documents.mapNotNull { d ->
            val topic = d.getString("topic") ?: return@mapNotNull null
            RevisionRecommendation(
                id = d.id,
                subject = d.getString("subject").orEmpty(),
                topic = topic,
                reason = d.getString("reason").orEmpty(),
                priority = d.getString("priority") ?: "medium",
                estimatedMinutes = (d.getLong("estimatedMinutes") ?: 20L).toInt(),
                completed = d.getBoolean("completed") ?: false,
            )
        }
        val backups = userDoc.collection("backups").get().await().documents.mapNotNull { d ->
            val fileName = d.getString("fileName") ?: return@mapNotNull null
            BackupRecord(
                id = d.id,
                fileName = fileName,
                sha256 = d.getString("sha256").orEmpty(),
                sizeBytes = d.getLong("sizeBytes") ?: 0L,
                itemCount = (d.getLong("itemCount") ?: 0L).toInt(),
                createdAt = d.getLong("createdAtMs") ?: d.tsMs("updatedAt"),
            )
        }
        val blocked = userDoc.collection("blockedUsers").get().await().documents.mapNotNull { d ->
            val blockedUid = d.getString("blockedUserId") ?: return@mapNotNull null
            BlockedUserRecord(
                id = d.id,
                blockerId = uid,
                blockedUserId = blockedUid,
                blockedUsername = d.getString("blockedUsername").orEmpty(),
                reason = d.getString("reason").orEmpty(),
                createdAt = d.getLong("createdAtMs") ?: d.tsMs("updatedAt"),
            )
        }
        val friends = userDoc.collection("friends").get().await().documents.mapNotNull { d ->
            val username = d.getString("username") ?: return@mapNotNull null
            FriendItem(
                userId = d.getString("friendUserId") ?: d.id,
                username = username,
                fullName = d.getString("fullName") ?: username,
                status = d.getString("status") ?: "pending",
                points = d.getDouble("points") ?: 0.0,
                streakDays = (d.getLong("streakDays") ?: 0L).toInt(),
            )
        }
        val sessions = userDoc.collection("sessions").get().await().documents.mapNotNull { d ->
            UserSessionRecord(
                id = d.id,
                userId = uid,
                deviceLabel = d.getString("deviceLabel") ?: "Device",
                createdAt = d.getLong("createdAtMs") ?: d.tsMs("updatedAt"),
                lastActiveAt = d.getLong("lastActiveAtMs") ?: d.tsMs("updatedAt"),
                isCurrent = d.getBoolean("isCurrent") ?: false,
            )
        }

        val notifPrefsPatch = if (notifPrefDoc.exists()) {
            PartialNotificationPreferences(
                userId = uid,
                pushEnabled = notifPrefDoc.getBoolean("pushEnabled"),
                inAppEnabled = notifPrefDoc.getBoolean("inAppEnabled"),
                homeworkAlerts = notifPrefDoc.getBoolean("homeworkAlerts"),
                examAlerts = notifPrefDoc.getBoolean("examAlerts"),
                smartMarkReleases = notifPrefDoc.getBoolean("smartMarkReleases"),
                challengeInvites = notifPrefDoc.getBoolean("challengeInvites"),
                friendRequests = notifPrefDoc.getBoolean("friendRequests"),
                classroomChat = notifPrefDoc.getBoolean("classroomChat"),
                parentLowMarkAlerts = notifPrefDoc.getBoolean("lowMarkAlerts")
                    ?: notifPrefDoc.getBoolean("parentLowMarkAlerts"),
                weeklyDigest = notifPrefDoc.getBoolean("weeklyReportEnabled")
                    ?: notifPrefDoc.getBoolean("weeklyDigest"),
                pathLockEvents = notifPrefDoc.getBoolean("pathLockEvents"),
                quietHoursEnabled = notifPrefDoc.getBoolean("quietHoursEnabled"),
                quietStart = notifPrefDoc.getString("quietHoursStart")
                    ?: notifPrefDoc.getString("quietStart"),
                quietEnd = notifPrefDoc.getString("quietHoursEnd")
                    ?: notifPrefDoc.getString("quietEnd"),
            )
        } else null

        val pathLockSchedule = if (pathLockDoc.exists()) {
            PathLockCloudPrefs(
                scheduleEnabled = pathLockDoc.getBoolean("scheduleEnabled") ?: false,
                scheduleStart = pathLockDoc.getString("scheduleStart") ?: "08:00",
                scheduleEnd = pathLockDoc.getString("scheduleEnd") ?: "16:00",
                configsJson = pathLockDoc.getString("configsJson"),
            )
        } else null

        PathResult.Success(
            FullPersonalRestore(
                profile = profile,
                settings = if (settingsDoc.exists()) settingsDoc.toUserSettings() else null,
                profileVisibility = settingsDoc.getString("profileVisibility"),
                allowFriendRequests = settingsDoc.getBoolean("allowFriendRequests"),
                weekStartsOn = settingsDoc.getString("weekStartsOn"),
                notificationPreferences = null,
                notificationPreferencesPatch = notifPrefsPatch,
                tasks = tasks,
                history = history.sortedByDescending { it.date },
                focusSessions = focus.sortedByDescending { it.endedAt },
                studyPlans = studyPlans,
                studyPlanSubjects = studyPlanSubjects,
                studyPlanTopics = studyPlanTopics,
                dismissedSuggestions = dismissed,
                freedomRewards = rewards,
                achievements = achievements,
                notifications = notifications.sortedByDescending { it.createdAt },
                voltMessages = voltMessages,
                voltActionDate = latestUsage?.getString("date").orEmpty(),
                voltActionsUsedToday = (latestUsage?.getLong("countUsed") ?: 0L).toInt(),
                questionBank = questionBank,
                revisionRecommendations = revisionRecs,
                backups = backups,
                blockedUsers = blocked,
                friends = friends,
                sessions = sessions,
                pathLockCloudPrefs = pathLockSchedule,
            ),
        )
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        handleFirestoreError(e, OperationType.LIST, "users/$uid")
        PathResult.Error(friendlyFirestoreMessage(e, "Could not restore personal cloud data."), isOffline = e.message?.contains("UNAVAILABLE", true) == true)
    }

    private fun DocumentSnapshot.toUserProfile(uid: String): UserProfile {
        val role = getString("role")?.let { runCatching { UserRole.valueOf(it) }.getOrNull() }
        val lang = getString("language")?.let { runCatching { AppLanguage.valueOf(it) }.getOrNull() }
        @Suppress("UNCHECKED_CAST")
        val goals = (get("goals") as? List<String>).orEmpty()
        return UserProfile(
            id = uid,
            username = getString("username").orEmpty(),
            email = getString("recoveryEmail").orEmpty(),
            fullName = getString("fullName").orEmpty(),
            role = role,
            language = lang,
            goals = goals,
            discoverySource = getString("discoverySource"),
            screenTimeGuessMinutes = getLong("screenTimeGuessMinutes")?.toInt(),
            actualDailyScreenMinutes = getLong("actualDailyScreenMinutes")?.toInt(),
            screenTimePermissionStatus = getString("screenTimePermissionStatus"),
            screenTimePeriod = getString("screenTimePeriod"),
            avatarDataUrl = getString("avatarDataUrl"),
            personalizationStep = getString("personalizationStep"),
            onboardingCompleted = getBoolean("onboardingCompleted") ?: false,
            pathPoints = getDouble("pathPoints") ?: 0.0,
            streakDays = (getLong("streakDays") ?: 0L).toInt(),
            createdAt = tsMs("createdAt"),
        )
    }

    private fun DocumentSnapshot.toUserSettings(): UserSettings = UserSettings(
        themeMode = getString("themeMode")?.let { runCatching { ThemeMode.valueOf(it) }.getOrNull() } ?: ThemeMode.DARK,
        contrast = getString("contrast")?.let { runCatching { AppearanceContrast.valueOf(it) }.getOrNull() } ?: AppearanceContrast.STANDARD,
        density = getString("density")?.let { runCatching { AppearanceDensity.valueOf(it) }.getOrNull() } ?: AppearanceDensity.COMFORTABLE,
        motion = getString("motion")?.let { runCatching { AppearanceMotion.valueOf(it) }.getOrNull() } ?: AppearanceMotion.FULL,
        language = getString("language")?.let { runCatching { AppLanguage.valueOf(it) }.getOrNull() } ?: AppLanguage.EN,
        soundEffectsEnabled = getBoolean("soundEffectsEnabled") ?: true,
        achievementSoundEnabled = getBoolean("achievementSoundEnabled") ?: true,
        focusSoundEnabled = getBoolean("focusSoundEnabled") ?: true,
        pushNotificationsEnabled = getBoolean("pushNotificationsEnabled") ?: true,
        homeworkAlertsEnabled = getBoolean("homeworkAlertsEnabled") ?: true,
        lowMarkAlertsEnabled = getBoolean("lowMarkAlertsEnabled") ?: true,
        weeklyParentDigestEnabled = getBoolean("weeklyParentDigestEnabled") ?: true,
        dailyGoalMinutes = (getLong("dailyGoalMinutes") ?: 120L).toInt(),
        focusTimerMinutes = (getLong("focusTimerMinutes") ?: 25L).toInt(),
        breakTimerMinutes = (getLong("breakTimerMinutes") ?: 5L).toInt(),
        offlineModeEnabled = getBoolean("offlineModeEnabled") ?: false,
    )

    private fun DocumentSnapshot.toPlannerTask(uid: String): PlannerTask? {
        val title = getString("title") ?: return null
        val date = getString("scheduledDate") ?: return null
        return PlannerTask(
            id = id,
            userId = uid,
            title = title,
            subject = getString("subject").orEmpty(),
            scheduledDate = date,
            startTime = getString("startTime"),
            durationMinutes = (getLong("durationMinutes") ?: 30L).toInt(),
            isRequired = getBoolean("isRequired") ?: true,
            completed = getBoolean("completed") ?: false,
            completedAt = getLong("completedAt"),
            onSchedule = getBoolean("onSchedule") ?: true,
            notes = getString("notes").orEmpty(),
            createdAt = tsMs("createdAt"),
        )
    }

    private fun DocumentSnapshot.toHistory(): PlannerDailyHistory? {
        val date = getString("date") ?: id
        return PlannerDailyHistory(
            date = date,
            requiredTotal = (getLong("requiredTotal") ?: 0L).toInt(),
            requiredCompleted = (getLong("requiredCompleted") ?: 0L).toInt(),
            onScheduleCompleted = (getLong("onScheduleCompleted") ?: 0L).toInt(),
            completionPercent = getDouble("completionPercent") ?: 0.0,
            focusMinutes = (getLong("focusMinutes") ?: 0L).toInt(),
        )
    }

    private fun DocumentSnapshot.toFocusSession(uid: String): FocusSession = FocusSession(
        id = id,
        userId = uid,
        subject = getString("subject") ?: "Focus Session",
        plannedMinutes = (getLong("plannedMinutes") ?: 25L).toInt(),
        completedMinutes = (getLong("completedMinutes") ?: 0L).toInt(),
        completed = getBoolean("completed") ?: false,
        startedAt = getLong("startedAt") ?: 0L,
        endedAt = getLong("endedAt") ?: 0L,
    )

    private fun DocumentSnapshot.toStudyPlan(uid: String): StudyPlan? {
        val title = getString("title") ?: return null
        @Suppress("UNCHECKED_CAST")
        val subjects = (get("subjects") as? List<String>).orEmpty()
        val itemsRaw = getString("itemsJson")
        val items = if (!itemsRaw.isNullOrBlank()) {
            runCatching { json.decodeFromString<List<StudyPlanItem>>(itemsRaw) }.getOrDefault(emptyList())
        } else emptyList()
        return StudyPlan(
            id = id,
            userId = uid,
            title = title,
            examDate = getString("examDate").orEmpty(),
            subjects = subjects,
            dailyMinutes = (getLong("dailyMinutes") ?: 30L).toInt(),
            items = items,
            createdAt = getLong("createdAtMs") ?: tsMs("updatedAt"),
        )
    }

    private fun DocumentSnapshot.toAchievement(): AchievementItem? {
        val key = getString("key") ?: return null
        val def = PathConstants.DEFAULT_ACHIEVEMENTS.firstOrNull { it.key == key }
        return AchievementItem(
            id = id,
            key = key,
            title = getString("title") ?: def?.title ?: key,
            titleAr = def?.titleAr ?: key,
            description = def?.description.orEmpty(),
            descriptionAr = def?.descriptionAr.orEmpty(),
            unlocked = getBoolean("unlocked") ?: false,
            progress = getDouble("progress") ?: 0.0,
            target = getDouble("target") ?: def?.target ?: 1.0,
            pointsBonus = def?.pointsBonus ?: 0.0,
            unlockedAt = getLong("unlockedAt"),
        )
    }

    private fun DocumentSnapshot.toVoltMessage(): VoltMessage? {
        val role = getString("role") ?: return null
        val content = getString("content") ?: return null
        val mood = getString("mood")?.let { runCatching { VoltMood.valueOf(it) }.getOrNull() } ?: VoltMood.IDLE
        val attach = getString("attachmentJson")?.let { runCatching { json.decodeFromString<VoltAttachmentMeta>(it) }.getOrNull() }
        val action = getString("pendingActionJson")?.let { runCatching { json.decodeFromString<VoltPendingAction>(it) }.getOrNull() }
        return VoltMessage(
            id = id,
            role = role,
            content = content,
            mood = mood,
            attachment = attach,
            pendingAction = action,
            createdAt = getLong("createdAtMs") ?: tsMs("updatedAt"),
        )
    }

    private fun DocumentSnapshot.tsMs(field: String): Long =
        getTimestamp(field, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)?.toDate()?.time
            ?: System.currentTimeMillis()
}

data class PathLockCloudPrefs(
    val scheduleEnabled: Boolean,
    val scheduleStart: String,
    val scheduleEnd: String,
    val configsJson: String?,
)

data class PartialNotificationPreferences(
    val userId: String,
    val pushEnabled: Boolean? = null,
    val inAppEnabled: Boolean? = null,
    val homeworkAlerts: Boolean? = null,
    val examAlerts: Boolean? = null,
    val smartMarkReleases: Boolean? = null,
    val challengeInvites: Boolean? = null,
    val friendRequests: Boolean? = null,
    val classroomChat: Boolean? = null,
    val parentLowMarkAlerts: Boolean? = null,
    val weeklyDigest: Boolean? = null,
    val pathLockEvents: Boolean? = null,
    val quietHoursEnabled: Boolean? = null,
    val quietStart: String? = null,
    val quietEnd: String? = null,
) {
    fun applyTo(base: NotificationPreferencesRecord): NotificationPreferencesRecord =
        base.copy(
            userId = userId.ifBlank { base.userId },
            pushEnabled = pushEnabled ?: base.pushEnabled,
            inAppEnabled = inAppEnabled ?: base.inAppEnabled,
            homeworkAlerts = homeworkAlerts ?: base.homeworkAlerts,
            examAlerts = examAlerts ?: base.examAlerts,
            smartMarkReleases = smartMarkReleases ?: base.smartMarkReleases,
            challengeInvites = challengeInvites ?: base.challengeInvites,
            friendRequests = friendRequests ?: base.friendRequests,
            classroomChat = classroomChat ?: base.classroomChat,
            parentLowMarkAlerts = parentLowMarkAlerts ?: base.parentLowMarkAlerts,
            weeklyDigest = weeklyDigest ?: base.weeklyDigest,
            pathLockEvents = pathLockEvents ?: base.pathLockEvents,
            quietHoursEnabled = quietHoursEnabled ?: base.quietHoursEnabled,
            quietStart = quietStart ?: base.quietStart,
            quietEnd = quietEnd ?: base.quietEnd,
        )
}

data class FullPersonalRestore(
    val profile: UserProfile?,
    val settings: UserSettings?,
    val profileVisibility: String?,
    val allowFriendRequests: Boolean?,
    val weekStartsOn: String?,
    val notificationPreferences: NotificationPreferencesRecord?,
    val tasks: List<PlannerTask>,
    val history: List<PlannerDailyHistory>,
    val focusSessions: List<FocusSession>,
    val studyPlans: List<StudyPlan>,
    val studyPlanSubjects: List<StudyPlanSubjectRecord>,
    val studyPlanTopics: List<StudyPlanTopicRecord>,
    val dismissedSuggestions: List<PlannerDismissedSuggestionRecord>,
    val freedomRewards: List<PlannerFreedomRewardRecord>,
    val achievements: List<AchievementItem>,
    val notifications: List<NotificationItem>,
    val voltMessages: List<VoltMessage>,
    val voltActionDate: String,
    val voltActionsUsedToday: Int,
    val questionBank: List<QuestionBankEntry>,
    val revisionRecommendations: List<RevisionRecommendation>,
    val backups: List<BackupRecord>,
    val blockedUsers: List<BlockedUserRecord>,
    val friends: List<FriendItem>,
    val sessions: List<UserSessionRecord>,
    val pathLockCloudPrefs: PathLockCloudPrefs?,
    val notificationPreferencesPatch: PartialNotificationPreferences? = null,
) {
    fun encodeLockConfigs(json: Json, configs: Map<String, AppRestrictionConfig>): String =
        json.encodeToString(configs)
}
