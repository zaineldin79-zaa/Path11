package com.path.app.data.firebase

import android.content.Context
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.path.app.R
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await

/**
 * Full role-strict collaborative restoration from Firestore.
 * Every query is constrained to match firestore.rules statically:
 * - Students NEVER read exam answer keys, SmartMark rubrics, or unreleased submissions.
 * - Parents ONLY read active approved links' alerts, reports, and achievements.
 * - Teachers read their classrooms, answer keys, rubrics, and all submissions for their classes.
 */
open class PathFirestoreCollabRestorer(private val context: Context) {

    private val db: FirebaseFirestore by lazy {
        FirebaseFirestore.getInstance(context.getString(R.string.firestore_database_id))
    }

    open suspend fun restoreCollaborativeState(
        uid: String,
        role: UserRole?,
    ): PathResult<FullCollabRestore> = try {
        val isTeacher = role == UserRole.TEACHER
        val isParent = role == UserRole.PARENT

        // 1. Classrooms + members + messages + homework + exams + submissions + ranks
        val classroomDocs = db.collection("classrooms")
            .whereArrayContains("memberUids", uid)
            .get().await().documents
        val examSubmissions = mutableListOf<ExamSubmissionRecord>()
        val rankSnapshots = mutableListOf<ClassroomRankSnapshotRecord>()
        val rankEvents = mutableListOf<ClassroomRankEventRecord>()
        val rankEventViews = mutableListOf<ClassroomRankEventViewRecord>()
        val classrooms = classroomDocs.mapNotNull { cDoc ->
            restoreClassroom(cDoc, uid, isTeacher, examSubmissions, rankSnapshots, rankEvents, rankEventViews)
        }

        // 2. Study Groups
        val groups = db.collection("groups")
            .whereArrayContains("memberUids", uid)
            .get().await().documents.mapNotNull { d ->
                val name = d.getString("name") ?: return@mapNotNull null
                @Suppress("UNCHECKED_CAST")
                val memberNames = (d.get("memberNames") as? List<String>).orEmpty()
                StudyGroup(
                    id = d.id,
                    name = name,
                    description = d.getString("description").orEmpty(),
                    inviteCode = d.getString("inviteCode").orEmpty(),
                    ownerId = d.getString("ownerId").orEmpty(),
                    memberNames = memberNames,
                    createdAt = d.tsMs("createdAt"),
                )
            }

        // 3. Challenges + dailyProgress
        val challengeDocs = db.collection("challenges")
            .whereArrayContains("memberUids", uid)
            .get().await().documents
        val challengeDaily = mutableListOf<ChallengeDailyProgressRecord>()
        val challenges = challengeDocs.mapNotNull { d ->
            val title = d.getString("title") ?: return@mapNotNull null
            val progressDocs = d.reference.collection("dailyProgress").get().await().documents
            progressDocs.forEach { p ->
                challengeDaily += ChallengeDailyProgressRecord(
                    id = p.id,
                    challengeId = d.id,
                    userId = p.getString("userId").orEmpty(),
                    date = p.getString("date") ?: p.id,
                    requiredTotal = (p.getLong("requiredTotal") ?: 0L).toInt(),
                    requiredCompleted = (p.getLong("requiredCompleted") ?: 0L).toInt(),
                    onScheduleCompleted = (p.getLong("onScheduleCompleted") ?: 0L).toInt(),
                    completionPercent = p.getDouble("completionPercent") ?: 0.0,
                )
            }
            ChallengeItem(
                id = d.id,
                title = title,
                format = d.getString("format") ?: "1v1",
                durationDays = (d.getLong("durationDays") ?: 7L).toInt(),
                startDate = d.getString("startDate").orEmpty(),
                endDate = d.getString("endDate").orEmpty(),
                isActive = d.getBoolean("isActive") ?: true,
                createdAt = d.tsMs("createdAt"),
            )
        }

        // 4. Friend requests (strictly participantUids)
        val friendRequests = db.collection("friendRequests")
            .whereArrayContains("participantUids", uid)
            .get().await().documents.mapNotNull { d ->
                val fromUid = d.getString("fromUid") ?: return@mapNotNull null
                val toUid = d.getString("toUid") ?: return@mapNotNull null
                val isIncoming = toUid == uid
                FriendItem(
                    userId = if (isIncoming) fromUid else toUid,
                    username = (if (isIncoming) d.getString("fromUsername") else d.getString("toUsername")).orEmpty(),
                    fullName = (if (isIncoming) d.getString("fromUsername") else d.getString("toUsername")).orEmpty(),
                    status = d.getString("status") ?: "pending",
                )
            }

        // 5. SmartMark (strictly role-scoped!)
        val smartMarkFiles = mutableListOf<SmartMarkFileRecord>()
        val smartMarkScans = mutableListOf<SmartMarkScanOriginalRecord>()
        val smartMarkAssignments = restoreSmartMark(uid, isTeacher, smartMarkFiles, smartMarkScans)

        // 6. Parent Monitoring (strictly participant-scoped)
        val parentLinks = db.collection("parentLinks")
            .whereArrayContains("participantUids", uid)
            .get().await().documents.mapNotNull { d ->
                val studentId = d.getString("studentId") ?: return@mapNotNull null
                ParentChildLink(
                    id = d.id,
                    studentId = studentId,
                    studentName = d.getString("studentName").orEmpty(),
                    studentUsername = d.getString("studentUsername").orEmpty(),
                    status = d.getString("status") ?: "pending",
                    linkedAt = d.tsMs("createdAt"),
                )
            }

        val alertsQuery = if (isParent) {
            db.collection("parentLowMarkAlerts").whereArrayContains("parentUids", uid)
        } else {
            db.collection("parentLowMarkAlerts").whereEqualTo("studentId", uid)
        }
        val parentAlerts = runCatching { alertsQuery.get().await().documents }.getOrDefault(emptyList()).mapNotNull { d ->
            val title = d.getString("assessmentTitle") ?: return@mapNotNull null
            ParentLowMarkAlert(
                id = d.id,
                studentId = d.getString("studentId").orEmpty(),
                studentName = d.getString("studentName").orEmpty(),
                assessmentTitle = title,
                scorePercent = d.getDouble("scorePercent") ?: 0.0,
                createdAt = d.getLong("createdAtMs") ?: d.tsMs("updatedAt"),
                acknowledged = d.getBoolean("acknowledged") ?: false,
            )
        }

        val reportsQuery = if (isParent) {
            db.collection("parentWeeklyReports").whereArrayContains("parentUids", uid)
        } else {
            db.collection("parentWeeklyReports").whereEqualTo("studentId", uid)
        }
        val parentReports = runCatching { reportsQuery.get().await().documents }.getOrDefault(emptyList()).mapNotNull { d ->
            ParentWeeklyReportRecord(
                id = d.id,
                studentId = d.getString("studentId").orEmpty(),
                weekStartDate = d.getString("weekStartDate").orEmpty(),
                weekEndDate = d.getString("weekEndDate").orEmpty(),
                totalFocusMinutes = (d.getLong("totalFocusMinutes") ?: 0L).toInt(),
                requiredCompletionPercent = d.getDouble("requiredCompletionPercent") ?: 0.0,
                averageMarkPercent = d.getDouble("averageMarkPercent") ?: 0.0,
                lowMarkCount = (d.getLong("lowMarkCount") ?: 0L).toInt(),
                summaryText = d.getString("summaryText").orEmpty(),
            )
        }

        val top3Query = if (isParent) {
            db.collection("parentTopThreeAchievements").whereArrayContains("parentUids", uid)
        } else {
            db.collection("parentTopThreeAchievements").whereEqualTo("studentId", uid)
        }
        val parentTopThree = runCatching { top3Query.get().await().documents }.getOrDefault(emptyList()).mapNotNull { d ->
            ParentTopThreeAchievementRecord(
                id = d.id,
                studentId = d.getString("studentId").orEmpty(),
                studentName = d.getString("studentName").orEmpty(),
                classroomId = d.getString("classroomId").orEmpty(),
                classroomName = d.getString("classroomName").orEmpty(),
                rank = (d.getLong("rank") ?: 1L).toInt(),
                points = d.getDouble("points") ?: 0.0,
            )
        }

        val auditQuery = if (isParent) {
            db.collection("parentConnectionAudit").whereEqualTo("parentId", uid)
        } else {
            db.collection("parentConnectionAudit").whereEqualTo("studentId", uid)
        }
        val parentAudit = runCatching { auditQuery.get().await().documents }.getOrDefault(emptyList()).mapNotNull { d ->
            ParentConnectionAuditRecord(
                id = d.id,
                parentId = d.getString("parentId").orEmpty(),
                studentId = d.getString("studentId").orEmpty(),
                action = d.getString("action").orEmpty(),
                note = d.getString("note").orEmpty(),
            )
        }

        // 7. Points ledger & audit
        val pointLedger = runCatching {
            db.collection("pointLedger").whereEqualTo("studentId", uid).get().await().documents
        }.getOrDefault(emptyList()).mapNotNull { d ->
            PointLedgerEntry(
                id = d.id,
                studentId = d.getString("studentId").orEmpty(),
                sourceType = d.getString("sourceType").orEmpty(),
                sourceId = d.getString("sourceId").orEmpty(),
                classroomId = d.getString("classroomId"),
                marksEarned = d.getDouble("marksEarned") ?: 0.0,
                totalMarks = d.getDouble("totalMarks") ?: 100.0,
                basePoints = d.getDouble("basePoints") ?: 0.0,
                bonusPoints = d.getDouble("bonusPoints") ?: 0.0,
                finalPoints = d.getDouble("finalPoints") ?: 0.0,
                reason = d.getString("reason").orEmpty(),
                createdAt = d.tsMs("createdAt"),
            )
        }

        val pointAudit = runCatching {
            db.collection("studentPointAudit").whereEqualTo("studentId", uid).get().await().documents
        }.getOrDefault(emptyList()).mapNotNull { d ->
            StudentPointAuditRecord(
                id = d.id,
                studentId = d.getString("studentId").orEmpty(),
                ledgerEntryId = d.getString("ledgerEntryId").orEmpty(),
                previousTotal = d.getDouble("previousTotal") ?: 0.0,
                delta = d.getDouble("delta") ?: 0.0,
                newTotal = d.getDouble("newTotal") ?: 0.0,
                reason = d.getString("reason").orEmpty(),
            )
        }

        PathResult.Success(
            FullCollabRestore(
                classrooms = classrooms,
                examSubmissions = examSubmissions,
                rankSnapshots = rankSnapshots,
                rankEvents = rankEvents,
                rankEventViews = rankEventViews,
                groups = groups,
                challenges = challenges,
                challengeDailyProgress = challengeDaily,
                friendRequests = friendRequests,
                smartMarkAssignments = smartMarkAssignments,
                smartMarkFiles = smartMarkFiles,
                smartMarkScanOriginals = smartMarkScans,
                parentLinks = parentLinks,
                parentLowMarkAlerts = parentAlerts,
                parentWeeklyReports = parentReports,
                parentTopThreeAchievements = parentTopThree,
                parentConnectionAudit = parentAudit,
                pointLedger = pointLedger,
                studentPointAudit = pointAudit,
            ),
        )
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        handleFirestoreError(e, OperationType.LIST, "collab/$uid")
        PathResult.Error(friendlyFirestoreMessage(e, "Could not restore collaborative cloud data."), isOffline = e.message?.contains("UNAVAILABLE", true) == true)
    }

    private suspend fun restoreClassroom(
        cDoc: DocumentSnapshot,
        uid: String,
        isTeacher: Boolean,
        examSubmissionsOut: MutableList<ExamSubmissionRecord>,
        rankSnapshotsOut: MutableList<ClassroomRankSnapshotRecord>,
        rankEventsOut: MutableList<ClassroomRankEventRecord>,
        rankViewsOut: MutableList<ClassroomRankEventViewRecord>,
    ): Classroom? {
        val name = cDoc.getString("name") ?: return null
        val teacherId = cDoc.getString("teacherId").orEmpty()
        val isClassTeacher = teacherId == uid || isTeacher && teacherId == uid
        val ref = cDoc.reference

        val members = runCatching { ref.collection("members").get().await().documents }.getOrDefault(emptyList()).mapNotNull { m ->
            val memberRole = parseStrictUserRole(m.getString("role")) ?: return@mapNotNull null
            ClassroomMember(
                userId = m.getString("userId") ?: m.id,
                username = m.getString("username").orEmpty(),
                fullName = m.getString("fullName").orEmpty(),
                role = memberRole,
                points = m.getDouble("points") ?: 0.0,
                rank = (m.getLong("rank") ?: 1L).toInt(),
                joinedAt = m.tsMs("joinedAt"),
            )
        }
        val messages = runCatching { ref.collection("messages").get().await().documents }.getOrDefault(emptyList()).mapNotNull { m ->
            ClassroomMessage(
                id = m.id,
                classroomId = cDoc.id,
                senderId = m.getString("senderId").orEmpty(),
                senderName = m.getString("senderName").orEmpty(),
                senderRole = parseStrictUserRole(m.getString("senderRole")),
                text = m.getString("text").orEmpty(),
                attachmentName = m.getString("attachmentName"),
                createdAt = m.tsMs("createdAt"),
            )
        }.sortedBy { it.createdAt }

        val homework = runCatching { ref.collection("homework").get().await().documents }.getOrDefault(emptyList()).mapNotNull { h ->
            val mySub = if (!isClassTeacher) {
                runCatching { h.reference.collection("submissions").document(uid).get().await() }.getOrNull()
            } else null
            HomeworkItem(
                id = h.id,
                classroomId = cDoc.id,
                title = h.getString("title").orEmpty(),
                description = h.getString("description").orEmpty(),
                dueDate = h.getString("dueDate").orEmpty(),
                totalMarks = h.getDouble("totalMarks") ?: 100.0,
                mySubmitted = mySub?.exists() == true,
                myMarksEarned = mySub?.getDouble("earnedMarks"),
                attachmentName = h.getString("attachmentName"),
                createdAt = h.tsMs("createdAt"),
            )
        }

        val exams = runCatching { ref.collection("exams").get().await().documents }.getOrDefault(emptyList()).mapNotNull { e ->
            // ONLY teachers may read answerKey/main!
            val answerKeyMap: Map<String, String> = if (isClassTeacher) {
                @Suppress("UNCHECKED_CAST")
                runCatching {
                    e.reference.collection("answerKey").document("main").get().await().get("answers") as? Map<String, String>
                }.getOrNull().orEmpty()
            } else emptyMap()

            @Suppress("UNCHECKED_CAST")
            val rawQuestions = (e.get("questions") as? List<Map<String, Any?>>).orEmpty()
            val questions = rawQuestions.mapNotNull { q ->
                val qId = q["id"] as? String ?: return@mapNotNull null
                @Suppress("UNCHECKED_CAST")
                val opts = (q["options"] as? List<String>).orEmpty()
                ExamQuestion(
                    id = qId,
                    prompt = q["prompt"] as? String ?: "",
                    options = opts,
                    correctAnswer = answerKeyMap[qId].orEmpty(),
                    marks = (q["marks"] as? Number)?.toDouble() ?: 1.0,
                    isMcq = q["isMcq"] as? Boolean ?: true,
                )
            }
            ExamItem(
                id = e.id,
                classroomId = cDoc.id,
                title = e.getString("title").orEmpty(),
                dueDate = e.getString("dueDate").orEmpty(),
                durationMinutes = (e.getLong("durationMinutes") ?: 45L).toInt(),
                totalMarks = e.getDouble("totalMarks") ?: 100.0,
                questions = questions,
                createdAt = e.tsMs("createdAt"),
            )
        }

        val exSubQuery = if (isClassTeacher) {
            ref.collection("examSubmissions").whereEqualTo("teacherId", uid)
        } else {
            ref.collection("examSubmissions").whereEqualTo("studentId", uid)
        }
        runCatching { exSubQuery.get().await().documents }.getOrDefault(emptyList()).forEach { s ->
            @Suppress("UNCHECKED_CAST")
            val answers = (s.get("answers") as? Map<String, String>).orEmpty()
            examSubmissionsOut += ExamSubmissionRecord(
                id = s.id,
                examId = s.getString("examId").orEmpty(),
                classroomId = cDoc.id,
                studentId = s.getString("studentId").orEmpty(),
                studentName = s.getString("studentName").orEmpty(),
                answers = answers,
                marksEarned = s.getDouble("marksEarned") ?: 0.0,
                totalMarks = s.getDouble("totalMarks") ?: 100.0,
                graded = s.getBoolean("graded") ?: false,
                submittedAt = s.tsMs("submittedAt"),
            )
        }

        runCatching { ref.collection("rankSnapshots").get().await().documents }.getOrDefault(emptyList()).forEach { r ->
            rankSnapshotsOut += ClassroomRankSnapshotRecord(
                id = r.id,
                classroomId = cDoc.id,
                studentId = r.getString("studentId").orEmpty(),
                studentName = r.getString("studentName").orEmpty(),
                rank = (r.getLong("rank") ?: 1L).toInt(),
                points = r.getDouble("points") ?: 0.0,
            )
        }
        runCatching { ref.collection("rankEvents").get().await().documents }.getOrDefault(emptyList()).forEach { ev ->
            rankEventsOut += ClassroomRankEventRecord(
                id = ev.id,
                classroomId = cDoc.id,
                studentId = ev.getString("studentId").orEmpty(),
                studentName = ev.getString("studentName").orEmpty(),
                previousRank = (ev.getLong("previousRank") ?: 1L).toInt(),
                newRank = (ev.getLong("newRank") ?: 1L).toInt(),
                points = ev.getDouble("points") ?: 0.0,
            )
            val viewed = runCatching { ev.reference.collection("views").document(uid).get().await().exists() }.getOrDefault(false)
            if (viewed) rankViewsOut += ClassroomRankEventViewRecord(ev.id, uid)
        }

        return Classroom(
            id = cDoc.id,
            name = name,
            subject = cDoc.getString("subject").orEmpty(),
            gradeLevel = cDoc.getString("gradeLevel").orEmpty(),
            inviteCode = cDoc.getString("inviteCode").orEmpty(),
            teacherId = teacherId,
            teacherName = cDoc.getString("teacherName").orEmpty(),
            members = members,
            homework = homework,
            exams = exams,
            messages = messages,
            createdAt = cDoc.tsMs("createdAt"),
        )
    }

    private suspend fun restoreSmartMark(
        uid: String,
        isTeacher: Boolean,
        filesOut: MutableList<SmartMarkFileRecord>,
        scansOut: MutableList<SmartMarkScanOriginalRecord>,
    ): List<SmartMarkAssignment> {
        val query = if (isTeacher) {
            db.collection("smartMarkAssignments").whereEqualTo("teacherId", uid)
        } else {
            db.collection("smartMarkAssignments").whereArrayContains("memberUids", uid)
        }
        val docs = runCatching { query.get().await().documents }.getOrDefault(emptyList())
        return docs.mapNotNull { d ->
            val title = d.getString("title") ?: return@mapNotNull null
            val ref = d.reference
            val ownsAssignment = d.getString("teacherId") == uid
            var summary = ""
            var questions = emptyList<SmartMarkQuestion>()
            val auditLog = mutableListOf<SmartMarkAuditEntry>()
            if (ownsAssignment) {
                val rubric = runCatching { ref.collection("rubrics").document("main").get().await() }.getOrNull()
                if (rubric != null && rubric.exists()) {
                    summary = rubric.getString("summary").orEmpty()
                    @Suppress("UNCHECKED_CAST")
                    val rawQs = (rubric.get("questions") as? List<Map<String, Any?>>).orEmpty()
                    questions = rawQs.mapNotNull { q ->
                        val qId = q["id"] as? String ?: return@mapNotNull null
                        SmartMarkQuestion(
                            id = qId,
                            number = (q["number"] as? Number)?.toInt() ?: 1,
                            prompt = q["prompt"] as? String ?: "",
                            expectedAnswer = q["expectedAnswer"] as? String ?: "",
                            maxMarks = (q["maxMarks"] as? Number)?.toDouble() ?: 1.0,
                            isMcq = q["isMcq"] as? Boolean ?: false,
                        )
                    }
                }
                runCatching { ref.collection("files").get().await().documents }.getOrDefault(emptyList()).forEach { f ->
                    filesOut += SmartMarkFileRecord(
                        id = f.id,
                        assignmentId = d.id,
                        role = f.getString("role").orEmpty(),
                        fileName = f.getString("fileName").orEmpty(),
                        mimeType = f.getString("mimeType").orEmpty(),
                        sizeBytes = f.getLong("sizeBytes") ?: 0L,
                    )
                }
                runCatching { ref.collection("scanOriginals").get().await().documents }.getOrDefault(emptyList()).forEach { sc ->
                    scansOut += SmartMarkScanOriginalRecord(
                        id = sc.id,
                        assignmentId = d.id,
                        submissionId = sc.getString("submissionId").orEmpty(),
                        pageIndex = (sc.getLong("pageIndex") ?: 1L).toInt(),
                        fileName = sc.getString("fileName").orEmpty(),
                        sha256 = sc.getString("sha256").orEmpty(),
                    )
                }
                runCatching { ref.collection("auditLog").get().await().documents }.getOrDefault(emptyList()).forEach { a ->
                    auditLog += SmartMarkAuditEntry(
                        id = a.id,
                        assignmentId = d.id,
                        submissionId = a.getString("submissionId"),
                        actorId = a.getString("actorId").orEmpty(),
                        actorName = a.getString("actorName").orEmpty(),
                        action = a.getString("action").orEmpty(),
                        previousMarks = a.getDouble("previousMarks"),
                        newMarks = a.getDouble("newMarks"),
                        note = a.getString("note").orEmpty(),
                    )
                }
            }
            // Role-strict submission query: students may ONLY read RELEASED own submissions!
            val subQuery = if (ownsAssignment) {
                ref.collection("submissions").whereEqualTo("teacherId", uid)
            } else {
                ref.collection("submissions").whereEqualTo("studentId", uid).whereEqualTo("status", "RELEASED")
            }
            val subs = runCatching { subQuery.get().await().documents }.getOrDefault(emptyList()).mapNotNull { s ->
                SmartMarkSubmission(
                    id = s.id,
                    assignmentId = d.id,
                    studentId = s.getString("studentId").orEmpty(),
                    studentName = s.getString("studentName").orEmpty(),
                    fileName = s.getString("fileName"),
                    status = s.getString("status")?.let { runCatching { SmartMarkSubmissionStatus.valueOf(it) }.getOrNull() } ?: SmartMarkSubmissionStatus.PENDING,
                    aiTotalMarks = s.getDouble("aiTotalMarks"),
                    finalTotalMarks = s.getDouble("finalTotalMarks"),
                    totalMarks = s.getDouble("totalMarks") ?: 100.0,
                    teacherNote = s.getString("teacherNote").orEmpty(),
                    releasedAt = s.getLong("releasedAtMs"),
                )
            }
            SmartMarkAssignment(
                id = d.id,
                classroomId = d.getString("classroomId").orEmpty(),
                teacherId = d.getString("teacherId").orEmpty(),
                title = title,
                subject = d.getString("subject").orEmpty(),
                type = d.getString("type")?.let { runCatching { SmartMarkAssignmentType.valueOf(it) }.getOrNull() } ?: SmartMarkAssignmentType.THEORETICAL,
                totalMarks = d.getDouble("totalMarks") ?: 100.0,
                dueDate = d.getString("dueDate").orEmpty(),
                markSchemeSummary = summary,
                questions = questions,
                submissions = subs,
                auditLog = auditLog,
                createdAt = d.tsMs("createdAt"),
            )
        }
    }

    private fun DocumentSnapshot.tsMs(field: String): Long =
        getTimestamp(field, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)?.toDate()?.time
            ?: System.currentTimeMillis()

    internal companion object {
        /**
         * Strictly parses stored Firestore role values without defaulting missing/invalid entries to STUDENT.
         */
        internal fun parseStrictUserRole(raw: String?): UserRole? = when (raw) {
            UserRole.STUDENT.name -> UserRole.STUDENT
            UserRole.TEACHER.name -> UserRole.TEACHER
            UserRole.PARENT.name -> UserRole.PARENT
            else -> null
        }
    }
}

data class FullCollabRestore(
    val classrooms: List<Classroom>,
    val examSubmissions: List<ExamSubmissionRecord>,
    val rankSnapshots: List<ClassroomRankSnapshotRecord>,
    val rankEvents: List<ClassroomRankEventRecord>,
    val rankEventViews: List<ClassroomRankEventViewRecord>,
    val groups: List<StudyGroup>,
    val challenges: List<ChallengeItem>,
    val challengeDailyProgress: List<ChallengeDailyProgressRecord>,
    val friendRequests: List<FriendItem>,
    val smartMarkAssignments: List<SmartMarkAssignment>,
    val smartMarkFiles: List<SmartMarkFileRecord>,
    val smartMarkScanOriginals: List<SmartMarkScanOriginalRecord>,
    val parentLinks: List<ParentChildLink>,
    val parentLowMarkAlerts: List<ParentLowMarkAlert>,
    val parentWeeklyReports: List<ParentWeeklyReportRecord>,
    val parentTopThreeAchievements: List<ParentTopThreeAchievementRecord>,
    val parentConnectionAudit: List<ParentConnectionAuditRecord>,
    val pointLedger: List<PointLedgerEntry>,
    val studentPointAudit: List<StudentPointAuditRecord>,
)
