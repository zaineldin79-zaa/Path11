package com.path.app.domain.repository

import com.path.app.domain.model.*
import kotlinx.coroutines.flow.StateFlow

sealed interface PathResult<out T> {
    data class Success<T>(val value: T) : PathResult<T>
    data class Error(val message: String, val isOffline: Boolean = false) : PathResult<Nothing>
}

data class VoltConfirmationOutcome(
    val message: String,
    val navigationTarget: String? = null,
    val consumesQuota: Boolean = false,
    val syncStatus: VoltSyncStatus = VoltSyncStatus.LOCAL_ONLY,
    val localVerified: Boolean = true,
    val cloudVerified: Boolean = false,
)

/**
 * Pure Firebase-agnostic repository contract.
 * UI & Domain depend strictly on these interfaces so backends (Render, Firebase Spark,
 * or future Postgres/Supabase) can be swapped with zero UI changes.
 */
interface AuthRepository {
    suspend fun login(username: String, password: String): PathResult<UserProfile>
    suspend fun signup(username: String, email: String, fullName: String, password: String): PathResult<UserProfile>
    suspend fun requestPasswordReset(emailOrUsername: String): PathResult<String>
    suspend fun logout()
    suspend fun updateOnboardingLanguage(language: AppLanguage): PathResult<UserProfile>
    suspend fun updateUserRole(role: UserRole): PathResult<UserProfile>
    suspend fun updateGoals(goals: List<String>): PathResult<UserProfile>
    suspend fun updateDiscoverySource(source: String): PathResult<UserProfile>
    suspend fun updateScreenTimeEstimate(guessMinutes: Int, actualMinutes: Int?): PathResult<UserProfile>
    suspend fun completeOnboarding(
        permissionStatus: String? = null,
        actualMinutes: Int? = null,
        period: String? = null,
    ): PathResult<UserProfile>
    suspend fun signInWithGoogle(idToken: String): PathResult<UserProfile> =
        PathResult.Error("Google Sign-In is not configured on this repository.")
    suspend fun linkGoogleAccount(idToken: String): PathResult<String> =
        PathResult.Error("Google account linking is not configured on this repository.")
    suspend fun linkUsernamePassword(
        username: String,
        password: String,
        recoveryEmail: String?,
    ): PathResult<String> =
        PathResult.Error("Password linking is not configured on this repository.")
    fun currentAuthProviders(): List<String> = emptyList()
}

interface PathDataRepository {
    val snapshot: StateFlow<PathAppSnapshot>
    val auth: AuthRepository
    val isOnline: StateFlow<Boolean>

    suspend fun hydrate()
    suspend fun updateSettings(transform: (UserSettings) -> UserSettings)
    suspend fun updateProfile(fullName: String, email: String, avatarDataUrl: String?)
    suspend fun updatePrivacy(visibility: String, allowFriendRequests: Boolean, weekStartsOn: String)
    suspend fun updateNotificationPreferences(prefs: NotificationPreferencesRecord)
    suspend fun revokeSession(sessionId: String)
    suspend fun revokeOtherSessions()
    suspend fun deleteLocalAccountData()

    // Planner, Focus & Study Plans
    suspend fun upsertTask(task: PlannerTask)
    suspend fun updateTaskPreservingDuration(task: PlannerTask) = upsertTask(task)
    suspend fun toggleTaskCompleted(taskId: String)
    suspend fun deleteTask(taskId: String)
    suspend fun dismissPlannerSuggestion(suggestionKey: String)
    suspend fun claimFreedomReward(rewardId: String)
    suspend fun recordFocusSession(subject: String, plannedMinutes: Int, completedMinutes: Int, completed: Boolean)
    suspend fun startPlannerDay(taskId: String? = null, nowMs: Long = System.currentTimeMillis())
    suspend fun togglePlannerTimerPause(nowMs: Long = System.currentTimeMillis())
    suspend fun resetPlannerTimer(nowMs: Long = System.currentTimeMillis())
    suspend fun selectPlannerFocusTask(taskId: String)
    suspend fun tickPlannerTimer(nowMs: Long = System.currentTimeMillis(), forcePersist: Boolean = false)
    suspend fun flushPlannerTimer(nowMs: Long = System.currentTimeMillis())
    suspend fun createStudyPlan(title: String, examDate: String, subjects: List<String>, dailyMinutes: Int)
    suspend fun toggleStudyPlanItem(planId: String, itemId: String)
    suspend fun toggleStudyPlanTopic(topicId: String)

    // Classrooms, Homework, Exams, Chat & Invitations
    suspend fun createClassroom(name: String, subject: String, gradeLevel: String): PathResult<Classroom>
    suspend fun joinClassroomByCode(code: String): PathResult<Classroom>
    suspend fun regenerateClassroomInvite(classroomId: String): PathResult<ClassroomInvitationRecord>
    suspend fun revokeClassroomInvite(invitationId: String)
    suspend fun sendClassroomMessage(classroomId: String, text: String, attachmentName: String? = null)
    suspend fun createHomework(classroomId: String, title: String, description: String, dueDate: String, totalMarks: Double, attachmentName: String? = null)
    suspend fun submitHomework(classroomId: String, homeworkId: String, earnedMarks: Double?, isFirstSubmission: Boolean = false)
    suspend fun createExam(classroomId: String, title: String, dueDate: String, durationMinutes: Int, questions: List<ExamQuestion>)
    suspend fun submitExam(classroomId: String, examId: String, answers: Map<String, String>): PathResult<ExamSubmissionRecord>
    suspend fun gradeExamSubmission(submissionId: String, manualMarks: Double): PathResult<ExamSubmissionRecord>
    suspend fun markRankEventViewed(eventId: String)

    // Friends, Blocking, Groups & Challenges
    suspend fun addFriend(username: String): PathResult<FriendItem>
    suspend fun respondFriendRequest(userId: String, accept: Boolean)
    suspend fun removeFriend(userId: String)
    suspend fun blockUser(userId: String, username: String, reason: String = "")
    suspend fun unblockUser(userId: String)
    suspend fun createGroup(name: String, description: String): PathResult<StudyGroup>
    suspend fun joinGroupByCode(code: String): PathResult<StudyGroup>
    suspend fun regenerateGroupInvite(groupId: String): PathResult<GroupInvitationRecord>
    suspend fun createChallenge(title: String, format: String, durationDays: Int, participantNames: List<String>): PathResult<ChallengeItem>

    // Teacher-operated SmartMark & Expansion
    suspend fun createSmartMarkAssignment(assignment: SmartMarkAssignment): PathResult<SmartMarkAssignment>
    suspend fun saveSmartMarkMarkScheme(assignmentId: String, questions: List<SmartMarkQuestion>, summary: String): PathResult<SmartMarkAssignment>
    suspend fun attachSmartMarkFile(assignmentId: String, role: String, fileName: String, mimeType: String, sizeBytes: Long, localPath: String? = null): PathResult<SmartMarkFileRecord>
    suspend fun addSmartMarkSubmission(assignmentId: String, studentId: String, studentName: String, fileName: String?, scanPages: List<SmartMarkScanOriginalRecord> = emptyList()): PathResult<SmartMarkSubmission>
    suspend fun runSmartMarkAiGrade(assignmentId: String, submissionId: String, extractedText: String = ""): PathResult<SmartMarkSubmission>
    suspend fun overrideSmartMarkScore(assignmentId: String, submissionId: String, newMarks: Double, teacherNote: String): PathResult<SmartMarkSubmission>
    suspend fun releaseSmartMarkSubmission(assignmentId: String, submissionId: String): PathResult<SmartMarkSubmission>
    suspend fun addQuestionBankEntry(entry: QuestionBankEntry)
    suspend fun toggleRevisionRecommendation(id: String)

    // Parent Monitoring
    suspend fun createParentInvite(studentUsername: String): PathResult<ParentInvitation>
    suspend fun approveParentInvite(code: String): PathResult<ParentChildLink>
    suspend fun revokeParentLink(linkId: String)
    suspend fun acknowledgeLowMarkAlert(alertId: String)
    suspend fun generateWeeklyParentReport(studentId: String): PathResult<ParentWeeklyReportRecord>

    // AI VOLT
    suspend fun sendVoltMessage(text: String, attachment: VoltAttachmentMeta? = null, extractedText: String? = null): PathResult<VoltMessage>
    suspend fun confirmVoltPendingAction(messageId: String): PathResult<String>
    suspend fun confirmVoltPendingActionWithOutcome(messageId: String): PathResult<VoltConfirmationOutcome> =
        when (val r = confirmVoltPendingAction(messageId)) {
            is PathResult.Success -> PathResult.Success(VoltConfirmationOutcome(message = r.value))
            is PathResult.Error -> r
        }
    suspend fun cancelVoltPendingAction(messageId: String)
    suspend fun cancelVoltPendingActionWithOutcome(messageId: String): PathResult<String> {
        cancelVoltPendingAction(messageId)
        return PathResult.Success("Action cancelled (0 quota used).")
    }
    suspend fun reconcileVoltAction(messageId: String): PathResult<VoltConfirmationOutcome> =
        PathResult.Error("Action status reconciliation is unavailable.")
    suspend fun clearVoltHistory()

    // PATH LOCK, Notifications, Sync & Backups
    suspend fun updateAppRestriction(config: AppRestrictionConfig)
    suspend fun setPathLockStatus(status: LockSessionStatus, message: String?)
    suspend fun updatePathLockSchedule(enabled: Boolean, start: String, end: String)
    suspend fun markNotificationRead(id: String)
    suspend fun markAllNotificationsRead()
    suspend fun createLocalBackup(): PathResult<BackupRecord>
    suspend fun verifyBackup(record: BackupRecord): PathResult<Boolean>
    suspend fun restoreBackup(record: BackupRecord): PathResult<String>
    suspend fun syncWithRenderIfAvailable(): PathResult<String>
}

interface LockScreenTimeGateway {
    fun hasUsageAccess(): Boolean
    fun openUsageAccessSettings()
    fun getSevenDayAverage(): ScreenTimeMeasurement
    fun isPackageInstalled(packageName: String): Boolean
}
