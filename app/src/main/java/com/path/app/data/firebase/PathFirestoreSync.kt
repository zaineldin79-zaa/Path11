package com.path.app.data.firebase

import android.content.Context
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import com.path.app.R
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import java.util.Locale

/**
 * Core owner-scoped Firestore synchronization for PATH on the Firebase Spark plan.
 * Strictly uses the named Firestore database from firebase_applet_config.xml,
 * FieldValue.serverTimestamp(), ESTIMATE reads, non-null map writes, and zero-trust rules parity.
 */
open class PathFirestoreSync(private val context: Context) {

    protected val db: FirebaseFirestore by lazy {
        val dbId = context.getString(R.string.firestore_database_id)
        FirebaseFirestore.getInstance(dbId)
    }

    open fun activeUid(): String? = GoogleCredentialHelper.currentUid()

    open suspend fun fetchUserProfile(uid: String): PathResult<UserProfile?> {
        return runFirestore("users/$uid", OperationType.GET) {
            val doc = db.collection("users").document(uid).get().await()
            if (!doc.exists()) return@runFirestore null
            doc.toUserProfile(uid)
        }
    }

    /**
     * Creates or updates /users/{uid} and /users/{uid}/publicProfile/main without overwriting
     * existing cloud fields with empty defaults, and reserves /usernames/{lower} if unused.
     */
    open suspend fun upsertUserProfile(
        profile: UserProfile,
        authProviders: List<String>,
        hasPassword: Boolean,
        profileVisibility: String = "friends",
        allowFriendRequests: Boolean = true,
    ): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        if (uid != profile.id) return PathResult.Error("Session user mismatch.")

        val safeUsername = sanitizeUsername(profile.username, uid)
        return runFirestore("users/$uid", OperationType.WRITE) {
            val userRef = db.collection("users").document(uid)
            val existing = userRef.get().await()
            val onboardingDone = profile.onboardingCompleted || existing.getBoolean("onboardingCompleted") == true
            val payload = linkedMapOf<String, Any?>(
                "userId" to uid,
                "username" to safeUsername,
                "fullName" to profile.fullName.take(100),
                "recoveryEmail" to profile.email.trim().lowercase(Locale.ROOT).take(254),
                "role" to profile.role?.name,
                "language" to profile.language?.name,
                "goals" to profile.goals.take(20),
                "discoverySource" to profile.discoverySource?.take(80),
                "screenTimeGuessMinutes" to profile.screenTimeGuessMinutes?.coerceIn(0, 1440),
                "actualDailyScreenMinutes" to profile.actualDailyScreenMinutes?.coerceIn(0, 1440),
                "screenTimePermissionStatus" to profile.screenTimePermissionStatus?.take(40),
                "screenTimePeriod" to profile.screenTimePeriod?.take(60),
                "avatarDataUrl" to profile.avatarDataUrl?.take(200_000),
                "personalizationStep" to profile.personalizationStep?.take(40),
                "onboardingCompleted" to onboardingDone,
                "updatedAt" to FieldValue.serverTimestamp(),
            ).filterValues { it != null }

            if (!existing.exists()) {
                val createMap = HashMap(payload)
                createMap["pathPoints"] = 0.0
                createMap["streakDays"] = 0
                createMap["authProviders"] = authProviders.filter { it == "google.com" }.ifEmpty { listOf("google.com") }
                createMap["hasPassword"] = false
                createMap["createdAt"] = FieldValue.serverTimestamp()
                userRef.set(createMap).await()
            } else {
                // Keep role immutable after onboarding completes per firestore.rules.
                // Trusted fields (pathPoints, streakDays, authProviders, hasPassword) are server-managed.
                val mutableMap = HashMap(payload)
                if (existing.getBoolean("onboardingCompleted") == true) {
                    mutableMap.remove("role")
                }
                userRef.set(mutableMap, SetOptions.merge()).await()
            }

            // Reserve username atomically only if unclaimed.
            val usernameLower = safeUsername.lowercase(Locale.ROOT)
            val usernameRef = db.collection("usernames").document(usernameLower)
            val usernameDoc = usernameRef.get().await()
            if (!usernameDoc.exists()) {
                runCatching {
                    usernameRef.set(
                        mapOf(
                            "uid" to uid,
                            "username" to safeUsername,
                            "createdAt" to FieldValue.serverTimestamp(),
                        )
                    ).await()
                }
            }

            // Public directory profile (no email or private fields).
            val pubRef = userRef.collection("publicProfile").document("main")
            val pubExisting = pubRef.get().await()
            val pubMap = linkedMapOf<String, Any?>(
                "userId" to uid,
                "username" to safeUsername,
                "fullName" to profile.fullName.take(100),
                "role" to profile.role?.name,
                "avatarDataUrl" to profile.avatarDataUrl?.take(200_000),
                "profileVisibility" to profileVisibility.takeIf { it in setOf("public", "friends", "private") },
                "allowFriendRequests" to allowFriendRequests,
                "updatedAt" to FieldValue.serverTimestamp(),
            ).filterValues { it != null }
            if (!pubExisting.exists()) {
                val pubCreate = HashMap(pubMap)
                pubCreate["pathPoints"] = 0.0
                pubCreate["streakDays"] = 0
                pubRef.set(pubCreate).await()
            } else {
                val pubUpdate = HashMap(pubMap)
                if (existing.getBoolean("onboardingCompleted") == true) {
                    pubUpdate.remove("role")
                }
                pubRef.set(pubUpdate, SetOptions.merge()).await()
            }
        }
    }

    open suspend fun syncSettings(
        settings: UserSettings,
        profileVisibility: String,
        allowFriendRequests: Boolean,
        weekStartsOn: String,
    ): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return runFirestore("users/$uid/settings/app", OperationType.WRITE) {
            val map = linkedMapOf<String, Any?>(
                "userId" to uid,
                "themeMode" to settings.themeMode.name,
                "contrast" to settings.contrast.name,
                "density" to settings.density.name,
                "motion" to settings.motion.name,
                "language" to settings.language.name,
                "soundEffectsEnabled" to settings.soundEffectsEnabled,
                "achievementSoundEnabled" to settings.achievementSoundEnabled,
                "focusSoundEnabled" to settings.focusSoundEnabled,
                "pushNotificationsEnabled" to settings.pushNotificationsEnabled,
                "homeworkAlertsEnabled" to settings.homeworkAlertsEnabled,
                "lowMarkAlertsEnabled" to settings.lowMarkAlertsEnabled,
                "weeklyParentDigestEnabled" to settings.weeklyParentDigestEnabled,
                "dailyGoalMinutes" to settings.dailyGoalMinutes,
                "focusTimerMinutes" to settings.focusTimerMinutes,
                "breakTimerMinutes" to settings.breakTimerMinutes,
                "offlineModeEnabled" to settings.offlineModeEnabled,
                "profileVisibility" to profileVisibility,
                "allowFriendRequests" to allowFriendRequests,
                "weekStartsOn" to weekStartsOn,
                "updatedAt" to FieldValue.serverTimestamp(),
            ).filterValues { it != null }
            db.collection("users").document(uid)
                .collection("settings").document("app")
                .set(map, SetOptions.merge()).await()
        }
    }

    open suspend fun syncNotificationPreferences(prefs: NotificationPreferencesRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return runFirestore("users/$uid/settings/notifications", OperationType.WRITE) {
            val map = mapOf(
                "userId" to uid,
                "pushEnabled" to prefs.pushEnabled,
                "inAppEnabled" to prefs.inAppEnabled,
                "homeworkAlerts" to prefs.homeworkAlerts,
                "examAlerts" to prefs.examAlerts,
                "smartMarkReleases" to prefs.smartMarkReleases,
                "challengeInvites" to prefs.challengeInvites,
                "friendRequests" to prefs.friendRequests,
                "classroomChat" to prefs.classroomChat,
                "lowMarkAlerts" to prefs.parentLowMarkAlerts,
                "weeklyReportEnabled" to prefs.weeklyDigest,
                "pathLockEvents" to prefs.pathLockEvents,
                "quietHoursEnabled" to prefs.quietHoursEnabled,
                "quietHoursStart" to prefs.quietStart,
                "quietHoursEnd" to prefs.quietEnd,
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            db.collection("users").document(uid)
                .collection("settings").document("notifications")
                .set(map, SetOptions.merge()).await()
        }
    }

    open suspend fun upsertTask(task: PlannerTask): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        if (!DailyPlannerTimerEngine.isValidStoredTaskDuration(task.durationMinutes)) {
            return PathResult.Error("Invalid task duration: ${task.durationMinutes} minutes. Allowed range is 1 to 240 minutes.")
        }
        return runFirestore("users/$uid/tasks/${task.id}", OperationType.WRITE) {
            val ref = db.collection("users").document(uid).collection("tasks").document(task.id)
            val exists = ref.get().await().exists()
            val map = linkedMapOf<String, Any?>(
                "userId" to uid,
                "title" to task.title.trim().take(200).ifBlank { "Task" },
                "subject" to task.subject.take(80),
                "scheduledDate" to task.scheduledDate.take(10),
                "startTime" to task.startTime?.take(10),
                "durationMinutes" to task.durationMinutes,
                "isRequired" to task.isRequired,
                "completed" to task.completed,
                "onSchedule" to task.onSchedule,
                "notes" to task.notes.take(2000),
                "completedAt" to task.completedAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ).filterValues { it != null }
            if (!exists) {
                val createMap = HashMap(map)
                createMap["createdAt"] = FieldValue.serverTimestamp()
                ref.set(createMap).await()
            } else {
                ref.set(map, SetOptions.merge()).await()
            }
        }
    }

    open suspend fun deleteTask(taskId: String): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return runFirestore("users/$uid/tasks/$taskId", OperationType.DELETE) {
            db.collection("users").document(uid).collection("tasks").document(taskId).delete().await()
        }
    }

    open suspend fun syncFocusSession(session: FocusSession): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "focusSessions", session.id,
            mapOf(
                "userId" to uid,
                "id" to session.id,
                "subject" to session.subject.take(80),
                "plannedMinutes" to session.plannedMinutes,
                "completedMinutes" to session.completedMinutes,
                "completed" to session.completed,
                "startedAt" to session.startedAt,
                "endedAt" to session.endedAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun syncStudyPlan(
        plan: StudyPlan,
        subjects: List<StudyPlanSubjectRecord>,
        topics: List<StudyPlanTopicRecord>,
    ): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return runFirestore("users/$uid/studyPlans/${plan.id}", OperationType.WRITE) {
            val batch = db.batch()
            val userDoc = db.collection("users").document(uid)
            val itemsJson = kotlinx.serialization.json.Json.encodeToString(
                kotlinx.serialization.builtins.ListSerializer(StudyPlanItem.serializer()),
                plan.items,
            )
            batch.set(
                userDoc.collection("studyPlans").document(plan.id),
                mapOf(
                    "userId" to uid,
                    "id" to plan.id,
                    "title" to plan.title.take(160),
                    "examDate" to plan.examDate,
                    "subjects" to plan.subjects.take(30),
                    "dailyMinutes" to plan.dailyMinutes,
                    "itemsJson" to itemsJson.take(30_000),
                    "createdAtMs" to plan.createdAt,
                    "updatedAt" to FieldValue.serverTimestamp(),
                ),
                SetOptions.merge(),
            )
            subjects.take(40).forEach { s ->
                batch.set(
                    userDoc.collection("studyPlanSubjects").document(s.id),
                    mapOf("userId" to uid, "id" to s.id, "studyPlanId" to s.studyPlanId, "name" to s.name, "updatedAt" to FieldValue.serverTimestamp()),
                    SetOptions.merge(),
                )
            }
            topics.take(80).forEach { t ->
                batch.set(
                    userDoc.collection("studyPlanTopics").document(t.id),
                    mapOf("userId" to uid, "id" to t.id, "subjectId" to t.subjectId, "studyPlanId" to t.studyPlanId, "title" to t.title, "completed" to t.completed, "updatedAt" to FieldValue.serverTimestamp()),
                    SetOptions.merge(),
                )
            }
            batch.commit().await()
        }
    }

    open suspend fun syncHistory(history: List<PlannerDailyHistory>): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return runFirestore("users/$uid/history", OperationType.WRITE) {
            val batch = db.batch()
            val col = db.collection("users").document(uid).collection("history")
            history.take(60).forEach { h ->
                batch.set(
                    col.document(h.date),
                    mapOf(
                        "userId" to uid,
                        "date" to h.date,
                        "requiredTotal" to h.requiredTotal,
                        "requiredCompleted" to h.requiredCompleted,
                        "onScheduleCompleted" to h.onScheduleCompleted,
                        "completionPercent" to h.completionPercent,
                        "focusMinutes" to h.focusMinutes,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                    SetOptions.merge(),
                )
            }
            batch.commit().await()
        }
    }

    open suspend fun syncAchievement(item: AchievementItem): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "achievements", item.id,
            nonNullMap(
                "userId" to uid,
                "key" to item.key,
                "title" to item.title,
                "unlocked" to item.unlocked,
                "progress" to item.progress,
                "target" to item.target,
                "unlockedAt" to item.unlockedAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun syncNotification(item: NotificationItem): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "notifications", item.id,
            nonNullMap(
                "userId" to uid,
                "id" to item.id,
                "type" to item.type,
                "title" to item.title.take(150),
                "body" to item.body.take(1000),
                "read" to item.read,
                "relatedId" to item.relatedId,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun syncVoltMessage(msg: VoltMessage): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "voltMessages", msg.id,
            nonNullMap(
                "userId" to uid,
                "id" to msg.id,
                "role" to msg.role,
                "content" to msg.content.take(8000),
                "mood" to msg.mood.name,
                "createdAtMs" to msg.createdAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun syncVoltActionUsage(date: String, countUsed: Int): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        val clamped = countUsed.coerceIn(0, PathConstants.VOLT_ACTION_DAILY_LIMIT)
        return runFirestore("users/$uid/voltActionUsage/$date", OperationType.WRITE) {
            db.collection("users").document(uid)
                .collection("voltActionUsage").document(date)
                .set(
                    mapOf(
                        "userId" to uid,
                        "date" to date.take(10),
                        "countUsed" to clamped,
                        "limit" to PathConstants.VOLT_ACTION_DAILY_LIMIT,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                    SetOptions.merge(),
                ).await()
        }
    }

    open suspend fun syncBackupMetadata(record: BackupRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "backups", record.id,
            mapOf(
                "userId" to uid,
                "id" to record.id,
                "fileName" to record.fileName,
                "sha256" to record.sha256,
                "sizeBytes" to record.sizeBytes,
                "itemCount" to record.itemCount,
                "createdAtMs" to record.createdAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun syncOwnedListItem(subcollection: String, docId: String, data: Map<String, Any?>): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        val clean = LinkedHashMap<String, Any>()
        data.forEach { (k, v) -> if (v != null) clean[k] = v }
        clean["userId"] = uid
        clean["updatedAt"] = FieldValue.serverTimestamp()
        return writeOwnedSubdoc(uid, subcollection, docId, clean)
    }

    open suspend fun deleteOwnedListItem(subcollection: String, docId: String): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return runFirestore("users/$uid/$subcollection/$docId", OperationType.DELETE) {
            db.collection("users").document(uid).collection(subcollection).document(docId).delete().await()
        }
    }

    open suspend fun upsertStudyPlanFull(plan: StudyPlan): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        val itemsJson = kotlinx.serialization.json.Json.encodeToString(
            kotlinx.serialization.builtins.ListSerializer(StudyPlanItem.serializer()),
            plan.items,
        )
        return writeOwnedSubdoc(
            uid, "studyPlans", plan.id,
            mapOf(
                "userId" to uid,
                "id" to plan.id,
                "title" to plan.title.take(160),
                "examDate" to plan.examDate,
                "subjects" to plan.subjects.take(30),
                "dailyMinutes" to plan.dailyMinutes,
                "itemsJson" to itemsJson.take(30_000),
                "createdAtMs" to plan.createdAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertStudyPlanTopic(topic: StudyPlanTopicRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "studyPlanTopics", topic.id,
            mapOf(
                "userId" to uid,
                "id" to topic.id,
                "subjectId" to topic.subjectId,
                "studyPlanId" to topic.studyPlanId,
                "title" to topic.title,
                "difficulty" to topic.difficulty,
                "completed" to topic.completed,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertDismissedSuggestion(rec: PlannerDismissedSuggestionRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "dismissedSuggestions", rec.id,
            mapOf(
                "userId" to uid,
                "suggestionKey" to rec.suggestionKey,
                "dismissedAt" to rec.dismissedAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertFreedomReward(rec: PlannerFreedomRewardRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "freedomRewards", rec.id,
            mapOf(
                "userId" to uid,
                "date" to rec.date,
                "unlockedMinutes" to rec.unlockedMinutes,
                "claimed" to rec.claimed,
                "createdAtMs" to rec.createdAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertQuestionBankEntry(entry: QuestionBankEntry): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "questionBank", entry.id,
            mapOf(
                "userId" to uid,
                "subject" to entry.subject.take(80),
                "topic" to entry.topic.take(120),
                "difficulty" to entry.difficulty,
                "prompt" to entry.prompt.take(2000),
                "answer" to entry.answer.take(2000),
                "marks" to entry.marks,
                "createdAtMs" to entry.createdAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertRevisionRecommendation(rec: RevisionRecommendation): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "revisionRecommendations", rec.id,
            mapOf(
                "userId" to uid,
                "subject" to rec.subject.take(80),
                "topic" to rec.topic.take(120),
                "reason" to rec.reason.take(500),
                "priority" to rec.priority,
                "estimatedMinutes" to rec.estimatedMinutes,
                "completed" to rec.completed,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertFriendRecord(friend: FriendItem): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "friends", friend.userId,
            mapOf(
                "userId" to uid,
                "friendUserId" to friend.userId,
                "username" to friend.username.take(24),
                "fullName" to friend.fullName.take(100),
                "status" to friend.status,
                "points" to friend.points,
                "streakDays" to friend.streakDays,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertBlockedUser(rec: BlockedUserRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "blockedUsers", rec.blockedUserId,
            mapOf(
                "userId" to uid,
                "blockedUserId" to rec.blockedUserId,
                "blockedUsername" to rec.blockedUsername.take(24),
                "reason" to rec.reason.take(200),
                "createdAtMs" to rec.createdAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun upsertSessionRecord(rec: UserSessionRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        return writeOwnedSubdoc(
            uid, "sessions", rec.id,
            mapOf(
                "userId" to uid,
                "deviceLabel" to rec.deviceLabel.take(80),
                "createdAtMs" to rec.createdAt,
                "lastActiveAtMs" to rec.lastActiveAt,
                "isCurrent" to rec.isCurrent,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun markAllNotificationsRead(ids: List<String>): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        if (ids.isEmpty()) return PathResult.Success(Unit)
        return runFirestore("users/$uid/notifications", OperationType.WRITE) {
            val col = db.collection("users").document(uid).collection("notifications")
            ids.chunked(400).forEach { chunk ->
                val batch = db.batch()
                chunk.forEach { id ->
                    batch.set(col.document(id), mapOf("userId" to uid, "read" to true, "updatedAt" to FieldValue.serverTimestamp()), SetOptions.merge())
                }
                batch.commit().await()
            }
        }
    }

    open suspend fun syncVoltMessageFull(msg: VoltMessage): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        val jsonFmt = kotlinx.serialization.json.Json { encodeDefaults = true }
        val attachJson = msg.attachment?.let { jsonFmt.encodeToString(VoltAttachmentMeta.serializer(), it) }
        val actionJson = msg.pendingAction?.let { jsonFmt.encodeToString(VoltPendingAction.serializer(), it) }
        return writeOwnedSubdoc(
            uid, "voltMessages", msg.id,
            nonNullMap(
                "userId" to uid,
                "id" to msg.id,
                "role" to msg.role,
                "content" to msg.content.take(8000),
                "mood" to msg.mood.name,
                "attachmentJson" to attachJson,
                "pendingActionJson" to actionJson,
                "createdAtMs" to msg.createdAt,
                "updatedAt" to FieldValue.serverTimestamp(),
            ),
        )
    }

    open suspend fun clearVoltMessages(existingIds: List<String>): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        if (existingIds.isEmpty()) return PathResult.Success(Unit)
        return runFirestore("users/$uid/voltMessages", OperationType.DELETE) {
            val col = db.collection("users").document(uid).collection("voltMessages")
            existingIds.chunked(400).forEach { chunk ->
                val batch = db.batch()
                chunk.forEach { id -> batch.delete(col.document(id)) }
                batch.commit().await()
            }
        }
    }

    open suspend fun syncPathLockPrefs(pathLock: PathLockState): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Not signed in to Firebase.")
        val configsJson = kotlinx.serialization.json.Json.encodeToString(
            kotlinx.serialization.builtins.MapSerializer(
                kotlinx.serialization.serializer<String>(),
                AppRestrictionConfig.serializer(),
            ),
            pathLock.configs,
        )
        // Only preferences & schedule sync; runtime blocking remains strictly device-local.
        return runFirestore("users/$uid/settings/pathLock", OperationType.WRITE) {
            db.collection("users").document(uid)
                .collection("settings").document("pathLock")
                .set(
                    mapOf(
                        "userId" to uid,
                        "scheduleEnabled" to pathLock.scheduleEnabled,
                        "scheduleStart" to pathLock.scheduleStart,
                        "scheduleEnd" to pathLock.scheduleEnd,
                        "configsJson" to configsJson.take(25_000),
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                    SetOptions.merge(),
                ).await()
        }
    }

    private fun nonNullMap(vararg pairs: Pair<String, Any?>): Map<String, Any> {
        val result = LinkedHashMap<String, Any>(pairs.size)
        for ((k, v) in pairs) {
            if (v != null) result[k] = v
        }
        return result
    }

    /**
     * Pulls core personal data for the signed-in user to merge cleanly without wiping local drafts.
     */
    open suspend fun pullPersonalSnapshot(uid: String): PathResult<PersonalCloudDelta> {
        return runFirestore("users/$uid", OperationType.LIST) {
            val userDoc = db.collection("users").document(uid)
            val profile = userDoc.get().await().takeIf { it.exists() }?.toUserProfile(uid)
            val settingsDoc = userDoc.collection("settings").document("app").get().await()
            val tasksDocs = userDoc.collection("tasks").get().await().documents
            val focusDocs = userDoc.collection("focusSessions").get().await().documents
            val notifDocs = userDoc.collection("notifications").get().await().documents
            val historyDocs = userDoc.collection("history").get().await().documents

            val tasks = tasksDocs.mapNotNull { d ->
                val title = d.getString("title") ?: return@mapNotNull null
                val date = d.getString("scheduledDate") ?: return@mapNotNull null
                PlannerTask(
                    id = d.id,
                    userId = uid,
                    title = title,
                    subject = d.getString("subject").orEmpty(),
                    scheduledDate = date,
                    startTime = d.getString("startTime"),
                    durationMinutes = (d.getLong("durationMinutes") ?: 30L).toInt(),
                    isRequired = d.getBoolean("isRequired") ?: true,
                    completed = d.getBoolean("completed") ?: false,
                    completedAt = d.getLong("completedAt"),
                    onSchedule = d.getBoolean("onSchedule") ?: true,
                    notes = d.getString("notes").orEmpty(),
                    createdAt = d.timestampMillis("createdAt"),
                )
            }
            val focus = focusDocs.mapNotNull { d ->
                FocusSession(
                    id = d.id,
                    userId = uid,
                    subject = d.getString("subject") ?: "Focus Session",
                    plannedMinutes = (d.getLong("plannedMinutes") ?: 25L).toInt(),
                    completedMinutes = (d.getLong("completedMinutes") ?: 0L).toInt(),
                    completed = d.getBoolean("completed") ?: false,
                    startedAt = d.getLong("startedAt") ?: 0L,
                    endedAt = d.getLong("endedAt") ?: 0L,
                )
            }
            val notifications = notifDocs.mapNotNull { d ->
                val title = d.getString("title") ?: return@mapNotNull null
                NotificationItem(
                    id = d.id,
                    userId = uid,
                    type = d.getString("type") ?: "info",
                    title = title,
                    body = d.getString("body").orEmpty(),
                    read = d.getBoolean("read") ?: false,
                    relatedId = d.getString("relatedId"),
                    createdAt = d.timestampMillis("updatedAt"),
                )
            }
            val history = historyDocs.mapNotNull { d ->
                val date = d.getString("date") ?: d.id
                PlannerDailyHistory(
                    date = date,
                    requiredTotal = (d.getLong("requiredTotal") ?: 0L).toInt(),
                    requiredCompleted = (d.getLong("requiredCompleted") ?: 0L).toInt(),
                    onScheduleCompleted = (d.getLong("onScheduleCompleted") ?: 0L).toInt(),
                    completionPercent = d.getDouble("completionPercent") ?: 0.0,
                    focusMinutes = (d.getLong("focusMinutes") ?: 0L).toInt(),
                )
            }
            val settings = if (settingsDoc.exists()) settingsDoc.toUserSettings() else null

            PersonalCloudDelta(
                profile = profile,
                settings = settings,
                profileVisibility = settingsDoc.getString("profileVisibility"),
                allowFriendRequests = settingsDoc.getBoolean("allowFriendRequests"),
                weekStartsOn = settingsDoc.getString("weekStartsOn"),
                tasks = tasks,
                focusSessions = focus,
                notifications = notifications,
                history = history,
            )
        }
    }

    protected suspend fun writeOwnedSubdoc(
        uid: String,
        subcollection: String,
        docId: String,
        data: Map<String, Any>,
    ): PathResult<Unit> {
        return runFirestore("users/$uid/$subcollection/$docId", OperationType.WRITE) {
            db.collection("users").document(uid)
                .collection(subcollection).document(docId)
                .set(data, SetOptions.merge()).await()
        }
    }

    protected suspend fun <T> runFirestore(
        path: String,
        op: OperationType,
        block: suspend () -> T,
    ): PathResult<T> = try {
        PathResult.Success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        handleFirestoreError(e, op, path)
        PathResult.Error(friendlyFirestoreMessage(e, "Cloud sync failed. Your changes remain safe locally."), isOffline = e.message?.contains("UNAVAILABLE", ignoreCase = true) == true)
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
            createdAt = timestampMillis("createdAt"),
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

    protected fun DocumentSnapshot.timestampMillis(field: String): Long =
        getTimestamp(field, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)?.toDate()?.time
            ?: System.currentTimeMillis()

    companion object {
        fun sanitizeUsername(raw: String, fallbackUid: String): String {
            val cleaned = raw.lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]"), "").take(24)
            return if (cleaned.length >= 3) cleaned else "u${fallbackUid.lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]"), "").take(8)}"
        }
    }
}

data class PersonalCloudDelta(
    val profile: UserProfile?,
    val settings: UserSettings?,
    val profileVisibility: String?,
    val allowFriendRequests: Boolean?,
    val weekStartsOn: String?,
    val tasks: List<PlannerTask>,
    val focusSessions: List<FocusSession>,
    val notifications: List<NotificationItem>,
    val history: List<PlannerDailyHistory>,
)
