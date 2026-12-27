package com.path.app.domain.model

import kotlinx.serialization.Serializable

@Serializable
enum class AppLanguage { EN, AR, FR }

@Serializable
enum class ThemeMode { DARK, LIGHT, SYSTEM }

@Serializable
enum class AppearanceContrast { STANDARD, HIGH_CONTRAST }

@Serializable
enum class AppearanceDensity { COMFORTABLE, COMPACT }

@Serializable
enum class AppearanceMotion { FULL, REDUCE }

@Serializable
enum class UserRole { STUDENT, TEACHER, PARENT }

@Serializable
enum class StudentNavTab { HOME, INSIGHTS, LOCK, GROUPS, PROFILE }

@Serializable
enum class TeacherNavTab { HOME, CLASSES, ASSIGNMENTS, PROFILE }

@Serializable
enum class ParentNavTab { HOME, CHILDREN, PROGRESS, NOTIFICATIONS, PROFILE }

@Serializable
enum class VoltMood { IDLE, GREETING, THINKING, RESPONDING, EXCITED, CELEBRATING }

@Serializable
enum class LockSessionStatus { READY, ACTIVATING, ACTIVE, PERMISSION_REQUIRED, UNSUPPORTED, FAILED }

@Serializable
enum class RestrictionMode { FULL_APP, SELECTIVE }

@Serializable
enum class RestrictionStatus { CONFIGURED, PERMISSION_REQUIRED, ACTIVE, UNSUPPORTED, FAILED }

@Serializable
enum class LockPermissionStatus { NOT_REQUESTED, GRANTED, DENIED, NEEDS_SETTINGS, UNAVAILABLE }

@Serializable
enum class SmartMarkAssignmentType { MCQ, THEORETICAL, FILE_ASSIGNMENT }

@Serializable
enum class SmartMarkSubmissionStatus { PENDING, PROCESSING, AI_GRADED, TEACHER_REVIEWED, RELEASED }

@Serializable
data class UserProfile(
    val id: String,
    val username: String,
    val email: String = "",
    val fullName: String = "",
    val role: UserRole? = null,
    val language: AppLanguage? = null,
    val goals: List<String> = emptyList(),
    val discoverySource: String? = null,
    val screenTimeGuessMinutes: Int? = null,
    val actualDailyScreenMinutes: Int? = null,
    val screenTimePermissionStatus: String? = null,
    val screenTimePeriod: String? = null,
    val avatarDataUrl: String? = null,
    val personalizationStep: String? = null,
    val onboardingCompleted: Boolean = false,
    val pathPoints: Double = 0.0,
    val streakDays: Int = 0,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class UserSettings(
    val themeMode: ThemeMode = ThemeMode.DARK,
    val contrast: AppearanceContrast = AppearanceContrast.STANDARD,
    val density: AppearanceDensity = AppearanceDensity.COMFORTABLE,
    val motion: AppearanceMotion = AppearanceMotion.FULL,
    val language: AppLanguage = AppLanguage.EN,
    val soundEffectsEnabled: Boolean = true,
    val achievementSoundEnabled: Boolean = true,
    val focusSoundEnabled: Boolean = true,
    val pushNotificationsEnabled: Boolean = true,
    val homeworkAlertsEnabled: Boolean = true,
    val lowMarkAlertsEnabled: Boolean = true,
    val weeklyParentDigestEnabled: Boolean = true,
    val dailyGoalMinutes: Int = 120,
    val focusTimerMinutes: Int = 25,
    val breakTimerMinutes: Int = 5,
    val offlineModeEnabled: Boolean = false,
)

@Serializable
data class NotificationItem(
    val id: String,
    val userId: String,
    val type: String,
    val title: String,
    val body: String,
    val read: Boolean = false,
    val relatedId: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class AchievementItem(
    val id: String,
    val key: String,
    val title: String,
    val titleAr: String,
    val description: String,
    val descriptionAr: String,
    val unlocked: Boolean = false,
    val progress: Double = 0.0,
    val target: Double = 1.0,
    val pointsBonus: Double = 0.0,
    val unlockedAt: Long? = null,
)

@Serializable
data class PlannerTask(
    val id: String,
    val userId: String,
    val title: String,
    val subject: String = "",
    val scheduledDate: String, // YYYY-MM-DD
    val startTime: String? = null, // HH:MM
    val durationMinutes: Int = 30,
    val isRequired: Boolean = true,
    val completed: Boolean = false,
    val completedAt: Long? = null,
    val onSchedule: Boolean = true,
    val notes: String = "",
    val focusedSeconds: Int = 0,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class PlannerDailyHistory(
    val date: String,
    val requiredTotal: Int,
    val requiredCompleted: Int,
    val onScheduleCompleted: Int,
    val completionPercent: Double,
    val focusMinutes: Int,
)

@Serializable
data class FocusSession(
    val id: String,
    val userId: String,
    val subject: String,
    val plannedMinutes: Int,
    val completedMinutes: Int,
    val completed: Boolean,
    val startedAt: Long,
    val endedAt: Long,
)

@Serializable
data class StudyPlanItem(
    val id: String,
    val subject: String,
    val topic: String,
    val scheduledDate: String,
    val durationMinutes: Int,
    val completed: Boolean = false,
)

@Serializable
data class StudyPlan(
    val id: String,
    val userId: String,
    val title: String,
    val examDate: String,
    val subjects: List<String>,
    val dailyMinutes: Int,
    val items: List<StudyPlanItem> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class PointLedgerEntry(
    val id: String,
    val studentId: String,
    val sourceType: String, // homework | exam | smartmark | first_submission_bonus
    val sourceId: String,
    val classroomId: String? = null,
    val marksEarned: Double,
    val totalMarks: Double,
    val basePoints: Double,
    val bonusPoints: Double = 0.0,
    val finalPoints: Double,
    val reason: String,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class ClassroomMember(
    val userId: String,
    val username: String,
    val fullName: String,
    val role: UserRole,
    val points: Double = 0.0,
    val rank: Int = 1,
    val joinedAt: Long = System.currentTimeMillis(),
)

@Serializable
data class ClassroomMessage(
    val id: String,
    val classroomId: String,
    val senderId: String,
    val senderName: String,
    val senderRole: UserRole? = null,
    val text: String,
    val attachmentName: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class HomeworkItem(
    val id: String,
    val classroomId: String,
    val title: String,
    val description: String = "",
    val dueDate: String,
    val totalMarks: Double = 100.0,
    val submittedCount: Int = 0,
    val mySubmitted: Boolean = false,
    val myMarksEarned: Double? = null,
    val attachmentName: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class ExamQuestion(
    val id: String,
    val prompt: String,
    val options: List<String> = emptyList(),
    val correctAnswer: String = "",
    val marks: Double = 1.0,
    val isMcq: Boolean = true,
)

@Serializable
data class ExamItem(
    val id: String,
    val classroomId: String,
    val title: String,
    val dueDate: String,
    val durationMinutes: Int = 45,
    val totalMarks: Double = 100.0,
    val questions: List<ExamQuestion> = emptyList(),
    val submitted: Boolean = false,
    val marksEarned: Double? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class Classroom(
    val id: String,
    val name: String,
    val subject: String,
    val gradeLevel: String = "",
    val inviteCode: String,
    val teacherId: String,
    val teacherName: String,
    val members: List<ClassroomMember> = emptyList(),
    val homework: List<HomeworkItem> = emptyList(),
    val exams: List<ExamItem> = emptyList(),
    val messages: List<ClassroomMessage> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class FriendItem(
    val userId: String,
    val username: String,
    val fullName: String,
    val status: String, // pending | accepted
    val points: Double = 0.0,
    val streakDays: Int = 0,
)

@Serializable
data class StudyGroup(
    val id: String,
    val name: String,
    val description: String = "",
    val inviteCode: String,
    val ownerId: String,
    val memberNames: List<String> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class ChallengeParticipant(
    val userId: String,
    val displayName: String,
    val avgCompletionPercent: Double = 0.0,
    val onScheduleConsistencyPercent: Double = 0.0,
    val totalScore: Double = 0.0,
)

@Serializable
data class ChallengeItem(
    val id: String,
    val title: String,
    val format: String, // 1v1 | 1v1v1 | 1v1v1v1
    val durationDays: Int,
    val startDate: String,
    val endDate: String,
    val isActive: Boolean = true,
    val participants: List<ChallengeParticipant> = emptyList(),
    val dailyHistory: List<PlannerDailyHistory> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class SmartMarkQuestion(
    val id: String,
    val number: Int,
    val prompt: String,
    val expectedAnswer: String,
    val maxMarks: Double,
    val isMcq: Boolean = false,
)

@Serializable
data class SmartMarkAuditEntry(
    val id: String,
    val assignmentId: String,
    val submissionId: String?,
    val actorId: String,
    val actorName: String,
    val action: String, // created | ai_graded | manual_override | released
    val previousMarks: Double? = null,
    val newMarks: Double? = null,
    val note: String = "",
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class SmartMarkQuestionResult(
    val questionId: String,
    val studentAnswer: String,
    val aiSuggestedMarks: Double,
    val finalMarks: Double,
    val maxMarks: Double,
    val feedback: String,
    val overriddenByTeacher: Boolean = false,
)

@Serializable
data class SmartMarkSubmission(
    val id: String,
    val assignmentId: String,
    val studentId: String,
    val studentName: String,
    val fileName: String? = null,
    val status: SmartMarkSubmissionStatus = SmartMarkSubmissionStatus.PENDING,
    val aiTotalMarks: Double? = null,
    val finalTotalMarks: Double? = null,
    val totalMarks: Double = 100.0,
    val teacherNote: String = "",
    val questionResults: List<SmartMarkQuestionResult> = emptyList(),
    val releasedAt: Long? = null,
    val submittedAt: Long = System.currentTimeMillis(),
)

@Serializable
data class SmartMarkAssignment(
    val id: String,
    val classroomId: String,
    val teacherId: String,
    val title: String,
    val subject: String,
    val type: SmartMarkAssignmentType,
    val totalMarks: Double,
    val dueDate: String,
    val markSchemeSummary: String = "",
    val attachedFileNames: List<String> = emptyList(),
    val questions: List<SmartMarkQuestion> = emptyList(),
    val submissions: List<SmartMarkSubmission> = emptyList(),
    val auditLog: List<SmartMarkAuditEntry> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class QuestionBankEntry(
    val id: String,
    val subject: String,
    val topic: String,
    val difficulty: String, // easy | medium | hard
    val prompt: String,
    val answer: String,
    val marks: Double = 2.0,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class RevisionRecommendation(
    val id: String,
    val subject: String,
    val topic: String,
    val reason: String,
    val priority: String, // high | medium | low
    val estimatedMinutes: Int = 20,
    val completed: Boolean = false,
)

@Serializable
data class ParentChildLink(
    val id: String,
    val studentId: String,
    val studentName: String,
    val studentUsername: String,
    val status: String, // pending | active
    val pathPoints: Double = 0.0,
    val streakDays: Int = 0,
    val avgScorePercent: Double = 0.0,
    val weeklyFocusMinutes: Int = 0,
    val releasedAssignments: List<SmartMarkSubmission> = emptyList(),
    val linkedAt: Long = System.currentTimeMillis(),
)

@Serializable
data class ParentInvitation(
    val id: String,
    val code: String,
    val parentId: String,
    val studentUsername: String,
    val expiresAt: Long,
    val status: String, // pending | accepted | expired | rejected
)

@Serializable
data class ParentLowMarkAlert(
    val id: String,
    val studentId: String,
    val studentName: String,
    val assessmentTitle: String,
    val scorePercent: Double,
    val createdAt: Long = System.currentTimeMillis(),
    val acknowledged: Boolean = false,
)

@Serializable
data class VoltAttachmentMeta(
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val extractedCharCount: Int = 0,
    val truncated: Boolean = false,
)

@Serializable
enum class VoltSyncStatus {
    NOT_APPLICABLE,
    LOCAL_ONLY,
    VERIFICATION_PENDING,
    SYNC_PENDING,
    SYNCED,
    SYNC_FAILED,
    RECONCILIATION_REQUIRED,
    ;

    fun toWireValue(): String = when (this) {
        NOT_APPLICABLE -> "not_applicable"
        LOCAL_ONLY -> "local_only"
        VERIFICATION_PENDING -> "verification_pending"
        SYNC_PENDING -> "sync_pending"
        SYNCED -> "synced"
        SYNC_FAILED -> "sync_failed"
        RECONCILIATION_REQUIRED -> "reconciliation_required"
    }

    companion object {
        fun fromWireValue(raw: String?): VoltSyncStatus? = when (raw?.trim()?.lowercase()) {
            "not_applicable" -> NOT_APPLICABLE
            "local_only" -> LOCAL_ONLY
            "verification_pending" -> VERIFICATION_PENDING
            "sync_pending" -> SYNC_PENDING
            "synced" -> SYNCED
            "sync_failed" -> SYNC_FAILED
            "reconciliation_required" -> RECONCILIATION_REQUIRED
            else -> null
        }
    }
}

@Serializable
data class VoltPendingAction(
    val id: String,
    val actionType: String,
    val summary: String,
    val paramsJson: String = "{}",
    val confirmed: Boolean = false,
    val sensitive: Boolean = false,
    val consumesQuota: Boolean = true,
    val payloadHash: String? = null,
    val expiresAtMs: Long? = null,
    val serverStatus: String? = null,
    val executionToken: String? = null,
    val serverManaged: Boolean = false,
    val syncStatus: VoltSyncStatus? = null,
    val localVerified: Boolean = false,
    val cloudVerified: Boolean = false,
    val lastSyncError: String? = null,
)

@Serializable
data class VoltMessage(
    val id: String,
    val role: String, // user | assistant
    val content: String,
    val mood: VoltMood = VoltMood.IDLE,
    val attachment: VoltAttachmentMeta? = null,
    val pendingAction: VoltPendingAction? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class SelectiveFeatureDef(
    val id: String,
    val label: String,
    val description: String,
    val recommendedBlock: Boolean,
    val osSupportNote: String,
)

@Serializable
data class ManagedAppDef(
    val id: String,
    val name: String,
    val category: String,
    val androidPackage: String,
    val allowSelective: Boolean,
    val selectiveLimitationNote: String?,
    val features: List<SelectiveFeatureDef>,
)

@Serializable
data class AppRestrictionConfig(
    val appId: String,
    val enabled: Boolean = false,
    val mode: RestrictionMode = RestrictionMode.FULL_APP,
    val blockedFeatures: List<String> = emptyList(),
    val keepAllowed: Boolean = false,
)

@Serializable
data class PathLockState(
    val configs: Map<String, AppRestrictionConfig> = emptyMap(),
    val status: LockSessionStatus = LockSessionStatus.READY,
    val permissionStatus: LockPermissionStatus = LockPermissionStatus.NOT_REQUESTED,
    val lastActivationAt: Long? = null,
    val lastActivationMessage: String? = null,
    val lastDeactivationAt: Long? = null,
    val scheduleEnabled: Boolean = false,
    val scheduleStart: String = "08:00",
    val scheduleEnd: String = "16:00",
)

@Serializable
data class BackupRecord(
    val id: String,
    val fileName: String,
    val sha256: String,
    val sizeBytes: Long,
    val itemCount: Int,
    val createdAt: Long = System.currentTimeMillis(),
)

@Serializable
data class ScreenTimeMeasurement(
    val status: String, // granted | denied | insufficient_data | unavailable
    val dailyAverageMinutes: Int = 0,
    val periodLabel: String = "Previous 7 days",
    val daysMeasured: Int = 0,
)

@Serializable
data class PathAppSnapshot(
    val currentUser: UserProfile? = null,
    val settings: UserSettings = UserSettings(),
    val tasks: List<PlannerTask> = emptyList(),
    val dailyPlannerTimer: DailyPlannerTimerState = DailyPlannerTimerState(),
    val history: List<PlannerDailyHistory> = emptyList(),
    val focusSessions: List<FocusSession> = emptyList(),
    val studyPlans: List<StudyPlan> = emptyList(),
    val classrooms: List<Classroom> = emptyList(),
    val pointLedger: List<PointLedgerEntry> = emptyList(),
    val friends: List<FriendItem> = emptyList(),
    val groups: List<StudyGroup> = emptyList(),
    val challenges: List<ChallengeItem> = emptyList(),
    val smartMarkAssignments: List<SmartMarkAssignment> = emptyList(),
    val questionBank: List<QuestionBankEntry> = emptyList(),
    val revisionRecommendations: List<RevisionRecommendation> = emptyList(),
    val parentLinks: List<ParentChildLink> = emptyList(),
    val parentInvitations: List<ParentInvitation> = emptyList(),
    val parentLowMarkAlerts: List<ParentLowMarkAlert> = emptyList(),
    val notifications: List<NotificationItem> = emptyList(),
    val achievements: List<AchievementItem> = emptyList(),
    val voltMessages: List<VoltMessage> = emptyList(),
    val voltActionDate: String = "",
    val voltActionsUsedToday: Int = 0,
    val pathLock: PathLockState = PathLockState(),
    val backups: List<BackupRecord> = emptyList(),
    val pendingSyncCount: Int = 0,
    val sessionToken: String? = null,
    // Complete 66-table entity coverage
    val sessions: List<UserSessionRecord> = emptyList(),
    val mobileAuthSessions: List<MobileAuthSessionRecord> = emptyList(),
    val passwordResets: List<PasswordResetRecord> = emptyList(),
    val notificationPreferences: NotificationPreferencesRecord? = null,
    val offlineSyncReceipts: List<OfflineSyncReceipt> = emptyList(),
    val pushDeviceTokens: List<PushDeviceTokenRecord> = emptyList(),
    val blockedUsers: List<BlockedUserRecord> = emptyList(),
    val groupInvitations: List<GroupInvitationRecord> = emptyList(),
    val challengeTemplates: List<ChallengeTemplateRecord> = defaultChallengeTemplates(),
    val plannerChallenges: List<PlannerChallengeRecord> = emptyList(),
    val plannerChallengeParticipants: List<PlannerChallengeParticipantRecord> = emptyList(),
    val challengeDailyProgress: List<ChallengeDailyProgressRecord> = emptyList(),
    val classroomInvitations: List<ClassroomInvitationRecord> = emptyList(),
    val examSubmissions: List<ExamSubmissionRecord> = emptyList(),
    val storageAttachments: List<StorageAttachmentRecord> = emptyList(),
    val classroomRankSnapshots: List<ClassroomRankSnapshotRecord> = emptyList(),
    val classroomRankEvents: List<ClassroomRankEventRecord> = emptyList(),
    val classroomRankEventViews: List<ClassroomRankEventViewRecord> = emptyList(),
    val firstSubmissionBonuses: List<FirstSubmissionBonusRecord> = emptyList(),
    val studentPointAudit: List<StudentPointAuditRecord> = emptyList(),
    val plannerDismissedSuggestions: List<PlannerDismissedSuggestionRecord> = emptyList(),
    val plannerFreedomRewards: List<PlannerFreedomRewardRecord> = emptyList(),
    val studyPlanSubjects: List<StudyPlanSubjectRecord> = emptyList(),
    val studyPlanTopics: List<StudyPlanTopicRecord> = emptyList(),
    val smartMarkFiles: List<SmartMarkFileRecord> = emptyList(),
    val smartMarkScanOriginals: List<SmartMarkScanOriginalRecord> = emptyList(),
    val parentConnectionAudit: List<ParentConnectionAuditRecord> = emptyList(),
    val parentTopThreeAchievements: List<ParentTopThreeAchievementRecord> = emptyList(),
    val parentWeeklyReports: List<ParentWeeklyReportRecord> = emptyList(),
    val voltUsageEvents: List<VoltUsageEventRecord> = emptyList(),
    val voltActionUsage: List<VoltActionUsageRecord> = emptyList(),
    val weekStartsOn: String = "saturday",
    val profileVisibility: String = "friends",
    val allowFriendRequests: Boolean = true,
)

fun defaultChallengeTemplates(): List<ChallengeTemplateRecord> = listOf(
    ChallengeTemplateRecord("tpl_sprint_1", "1-Day Charge", "Complete every required task today.", "1v1", 1, "daily"),
    ChallengeTemplateRecord("tpl_focus_3", "3-Day Focus", "Three days of on-schedule discipline.", "1v1", 3, "focus"),
    ChallengeTemplateRecord("tpl_week_7", "7-Day Summit", "Classic week-long consistency battle.", "1v1v1", 7, "consistency"),
    ChallengeTemplateRecord("tpl_habit_14", "14-Day Builder", "Two weeks to lock in core habits.", "1v1v1v1", 14, "habits"),
    ChallengeTemplateRecord("tpl_month_30", "30-Day Mastery", "Full month accountability challenge.", "1v1v1v1", 30, "mastery"),
)
