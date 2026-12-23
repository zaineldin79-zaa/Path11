package com.path.app.domain.model

import kotlinx.serialization.Serializable

/**
 * Remaining SQLite entities from server/db.ts so all 66/66 original tables
 * are strongly typed, persisted, backed up, and ready for Firestore/Postgres migration.
 */

// Table: sessions
@Serializable
data class UserSessionRecord(
    val id: String,
    val userId: String,
    val deviceLabel: String = "Android",
    val ipHint: String = "",
    val isCurrent: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val lastActiveAt: Long = System.currentTimeMillis(),
    val expiresAt: Long = System.currentTimeMillis() + 30L * 86_400_000L,
)

// Table: mobile_auth_sessions
@Serializable
data class MobileAuthSessionRecord(
    val id: String,
    val userId: String,
    val deviceId: String,
    val tokenFamilyId: String,
    val revoked: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val expiresAt: Long = System.currentTimeMillis() + 30L * 86_400_000L,
)

// Table: password_resets
@Serializable
data class PasswordResetRecord(
    val id: String,
    val userId: String,
    val emailHint: String,
    val used: Boolean = false,
    val requestedAt: Long = System.currentTimeMillis(),
    val expiresAt: Long = System.currentTimeMillis() + 3_600_000L,
)

// Table: notification_preferences
@Serializable
data class NotificationPreferencesRecord(
    val userId: String,
    val pushEnabled: Boolean = true,
    val inAppEnabled: Boolean = true,
    val homeworkAlerts: Boolean = true,
    val examAlerts: Boolean = true,
    val smartMarkReleases: Boolean = true,
    val challengeInvites: Boolean = true,
    val friendRequests: Boolean = true,
    val classroomChat: Boolean = true,
    val parentLowMarkAlerts: Boolean = true,
    val weeklyDigest: Boolean = true,
    val pathLockEvents: Boolean = true,
    val quietHoursEnabled: Boolean = false,
    val quietStart: String = "22:00",
    val quietEnd: String = "07:00",
)

// Table: offline_sync_receipts
@Serializable
data class OfflineSyncReceipt(
    val id: String,
    val clientMutationId: String,
    val entityType: String,
    val entityId: String,
    val action: String,
    val payloadSummary: String = "",
    val synced: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val syncedAt: Long? = null,
)

// Table: push_device_tokens
@Serializable
data class PushDeviceTokenRecord(
    val id: String,
    val userId: String,
    val platform: String = "android",
    val tokenPreview: String,
    val enabled: Boolean = true,
    val registeredAt: Long = System.currentTimeMillis(),
)

// Table: blocked_users
@Serializable
data class BlockedUserRecord(
    val id: String,
    val blockerId: String,
    val blockedUserId: String,
    val blockedUsername: String,
    val reason: String = "",
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: group_invitations
@Serializable
data class GroupInvitationRecord(
    val id: String,
    val groupId: String,
    val code: String,
    val createdByUserId: String,
    val revoked: Boolean = false,
    val maxUses: Int = 50,
    val useCount: Int = 0,
    val expiresAt: Long? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: challenge_templates
@Serializable
data class ChallengeTemplateRecord(
    val id: String,
    val title: String,
    val description: String,
    val defaultFormat: String = "1v1",
    val defaultDurationDays: Int = 7,
    val category: String = "focus",
)

// Table: planner_challenges
@Serializable
data class PlannerChallengeRecord(
    val id: String,
    val title: String,
    val creatorId: String,
    val durationDays: Int,
    val startDate: String,
    val endDate: String,
    val isActive: Boolean = true,
)

// Table: planner_challenge_participants
@Serializable
data class PlannerChallengeParticipantRecord(
    val id: String,
    val plannerChallengeId: String,
    val userId: String,
    val displayName: String,
    val completionPercent: Double = 0.0,
    val consistencyPercent: Double = 0.0,
    val joinedAt: Long = System.currentTimeMillis(),
)

// Table: challenge_daily_progress
@Serializable
data class ChallengeDailyProgressRecord(
    val id: String,
    val challengeId: String,
    val userId: String,
    val date: String,
    val requiredTotal: Int,
    val requiredCompleted: Int,
    val onScheduleCompleted: Int,
    val completionPercent: Double,
)

// Table: classroom_invitations
@Serializable
data class ClassroomInvitationRecord(
    val id: String,
    val classroomId: String,
    val code: String,
    val createdByUserId: String,
    val revoked: Boolean = false,
    val useCount: Int = 0,
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: exam_submissions
@Serializable
data class ExamSubmissionRecord(
    val id: String,
    val examId: String,
    val classroomId: String,
    val studentId: String,
    val studentName: String,
    val answers: Map<String, String> = emptyMap(),
    val marksEarned: Double = 0.0,
    val totalMarks: Double = 100.0,
    val submittedAt: Long = System.currentTimeMillis(),
    val graded: Boolean = false,
)

// Table: storage_attachments
@Serializable
data class StorageAttachmentRecord(
    val id: String,
    val ownerId: String,
    val scopeType: String, // homework | exam | classroom_message | smartmark | volt
    val scopeId: String,
    val filename: String,
    val mimeType: String,
    val sizeBytes: Long,
    val remoteUrl: String? = null,
    val localPath: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: classroom_rank_snapshots
@Serializable
data class ClassroomRankSnapshotRecord(
    val id: String,
    val classroomId: String,
    val studentId: String,
    val studentName: String,
    val rank: Int,
    val points: Double,
    val capturedAt: Long = System.currentTimeMillis(),
)

// Table: classroom_rank_events
@Serializable
data class ClassroomRankEventRecord(
    val id: String,
    val classroomId: String,
    val studentId: String,
    val studentName: String,
    val previousRank: Int,
    val newRank: Int,
    val points: Double,
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: classroom_rank_event_views
@Serializable
data class ClassroomRankEventViewRecord(
    val eventId: String,
    val viewerUserId: String,
    val viewedAt: Long = System.currentTimeMillis(),
)

// Table: first_submission_bonuses
@Serializable
data class FirstSubmissionBonusRecord(
    val id: String,
    val sourceType: String, // homework | exam | smartmark
    val sourceId: String,
    val classroomId: String,
    val studentId: String,
    val bonusPoints: Double = PathConstants.FIRST_SUBMISSION_BONUS_POINTS,
    val awardedAt: Long = System.currentTimeMillis(),
)

// Table: student_point_audit
@Serializable
data class StudentPointAuditRecord(
    val id: String,
    val studentId: String,
    val ledgerEntryId: String,
    val previousTotal: Double,
    val delta: Double,
    val newTotal: Double,
    val reason: String,
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: planner_dismissed_suggestions
@Serializable
data class PlannerDismissedSuggestionRecord(
    val id: String,
    val userId: String,
    val suggestionKey: String,
    val dismissedAt: Long = System.currentTimeMillis(),
)

// Table: planner_freedom_rewards
@Serializable
data class PlannerFreedomRewardRecord(
    val id: String,
    val userId: String,
    val date: String,
    val unlockedMinutes: Int = 30,
    val claimed: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: study_plan_subjects
@Serializable
data class StudyPlanSubjectRecord(
    val id: String,
    val studyPlanId: String,
    val name: String,
    val weight: Int = 1,
    val colorHex: String = "#FFD600",
)

// Table: study_plan_topics
@Serializable
data class StudyPlanTopicRecord(
    val id: String,
    val subjectId: String,
    val studyPlanId: String,
    val title: String,
    val difficulty: String = "medium",
    val completed: Boolean = false,
)

// Table: smartmark_files
@Serializable
data class SmartMarkFileRecord(
    val id: String,
    val assignmentId: String,
    val role: String, // question_paper | mark_scheme | submission
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val remoteUrl: String? = null,
    val localPath: String? = null,
    val uploadedAt: Long = System.currentTimeMillis(),
)

// Table: smartmark_scan_originals
@Serializable
data class SmartMarkScanOriginalRecord(
    val id: String,
    val assignmentId: String,
    val submissionId: String,
    val pageIndex: Int,
    val fileName: String,
    val extractedText: String = "",
    val sha256: String = "",
    val capturedAt: Long = System.currentTimeMillis(),
)

// Table: parent_connection_audit
@Serializable
data class ParentConnectionAuditRecord(
    val id: String,
    val parentId: String,
    val studentId: String,
    val action: String, // invited | approved | rejected | revoked
    val note: String = "",
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: parent_top_three_achievements
@Serializable
data class ParentTopThreeAchievementRecord(
    val id: String,
    val studentId: String,
    val studentName: String,
    val classroomId: String,
    val classroomName: String,
    val rank: Int, // 1..3
    val points: Double,
    val recordedAt: Long = System.currentTimeMillis(),
)

// Table: parent_weekly_reports
@Serializable
data class ParentWeeklyReportRecord(
    val id: String,
    val studentId: String,
    val weekStartDate: String,
    val weekEndDate: String,
    val totalFocusMinutes: Int,
    val requiredCompletionPercent: Double,
    val averageMarkPercent: Double,
    val lowMarkCount: Int,
    val summaryText: String,
    val generatedAt: Long = System.currentTimeMillis(),
)

// Table: volt_usage_events
@Serializable
data class VoltUsageEventRecord(
    val id: String,
    val userId: String,
    val modelId: String,
    val mode: String, // chat | multimodal | action
    val inputChars: Int,
    val outputChars: Int,
    val latencyMs: Long = 0L,
    val createdAt: Long = System.currentTimeMillis(),
)

// Table: volt_action_usage
@Serializable
data class VoltActionUsageRecord(
    val id: String,
    val userId: String,
    val date: String,
    val actionType: String,
    val countUsed: Int,
    val limit: Int = PathConstants.VOLT_ACTION_DAILY_LIMIT,
    val updatedAt: Long = System.currentTimeMillis(),
)

/**
 * Exact registry of all 66 original SQLite table names verified from server/db.ts.
 */
object PathSchemaRegistry {
    val ALL_66_TABLES: List<String> = listOf(
        "blocked_users", "challenge_daily_progress", "challenge_participants", "challenges",
        "challenge_templates", "classroom_invitations", "classroom_members", "classroom_messages",
        "classroom_rank_events", "classroom_rank_event_views", "classroom_rank_snapshots", "classrooms",
        "data_backups", "exam_questions", "exams", "exam_submissions",
        "first_submission_bonuses", "friendships", "group_invitations", "group_members",
        "groups", "homework_assignments", "homework_submissions", "mobile_auth_sessions",
        "notification_preferences", "notifications", "offline_sync_receipts", "parent_connection_audit",
        "parent_low_mark_alerts", "parent_student_invitations", "parent_student_links", "parent_top_three_achievements",
        "parent_weekly_reports", "password_resets", "planner_challenge_participants", "planner_challenges",
        "planner_daily_history", "planner_dismissed_suggestions", "planner_freedom_rewards", "planner_tasks",
        "push_device_tokens", "question_bank_items", "revision_recommendations", "sessions",
        "smartmark_assignments", "smartmark_audit_log", "smartmark_files", "smartmark_question_results",
        "smartmark_questions", "smartmark_scan_originals", "smartmark_submissions", "storage_attachments",
        "student_point_audit", "student_point_ledger", "study_focus_sessions", "study_plan_items",
        "study_plans", "study_plan_subjects", "study_plan_topics", "user_achievements",
        "users", "user_settings", "volt_action_usage", "volt_messages",
        "volt_pending_actions", "volt_usage_events",
    )
}
