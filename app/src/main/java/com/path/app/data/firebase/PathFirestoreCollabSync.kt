package com.path.app.data.firebase

import android.content.Context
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
 * Cross-user Firestore sync for Classrooms, Invites, Homework, Exams (teacher-only answer keys),
 * Groups, Challenges, Friend Requests, SmartMark (teacher-only rubrics, RELEASED-only student reads),
 * Parent Links/Alerts/Reports, Point Ledger, and attachment metadata.
 *
 * Honest Spark note: binary file blobs are NOT uploaded here because Cloud Storage requires Blaze.
 */
open class PathFirestoreCollabSync(private val context: Context) {

    private val db: FirebaseFirestore by lazy {
        FirebaseFirestore.getInstance(context.getString(R.string.firestore_database_id))
    }

    private fun activeUid(): String? = GoogleCredentialHelper.currentUid()

    open suspend fun createClassroom(cls: Classroom, inv: ClassroomInvitationRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val creatorRole = when (val validation = validateClassroomCreator(uid, cls)) {
            is PathResult.Success -> validation.value
            is PathResult.Error -> return validation
        }
        val creatorMember = cls.members.firstOrNull { it.userId == uid }
            ?: return PathResult.Error("Classroom creator membership record is required.")
        val code = inv.code.uppercase(Locale.ROOT)
        return runCollab("classrooms/${cls.id}", OperationType.CREATE) {
            val batch = db.batch()
            val clsRef = db.collection("classrooms").document(cls.id)
            batch.set(
                clsRef,
                mapOf(
                    "teacherId" to uid,
                    "teacherName" to cls.teacherName.take(100),
                    "name" to cls.name.take(120),
                    "subject" to cls.subject.take(80),
                    "gradeLevel" to cls.gradeLevel.take(60),
                    "inviteCode" to code,
                    "memberUids" to listOf(uid),
                    "createdAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp(),
                ),
            )
            batch.set(
                clsRef.collection("members").document(uid),
                mapOf(
                    "userId" to uid,
                    "username" to creatorMember.username,
                    "fullName" to cls.teacherName.take(100),
                    "role" to creatorRole.name,
                    "points" to 0.0,
                    "rank" to 1,
                    "joinedAt" to FieldValue.serverTimestamp(),
                ),
            )
            batch.set(
                db.collection("classroomInvites").document(code),
                mapOf(
                    "targetId" to cls.id,
                    "code" to code,
                    "createdByUserId" to uid,
                    "revoked" to false,
                    "useCount" to 0,
                    "createdAt" to FieldValue.serverTimestamp(),
                ),
            )
            batch.commit().await()
        }
    }

    open suspend fun joinClassroomByCode(codeRaw: String, user: UserProfile): PathResult<Classroom> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val code = codeRaw.trim().uppercase(Locale.ROOT)
        return runCollab("classroomInvites/$code", OperationType.WRITE) {
            val inviteRef = db.collection("classroomInvites").document(code)
            val inviteSnap = inviteRef.get().await()
            if (!inviteSnap.exists() || inviteSnap.getBoolean("revoked") == true) {
                throw IllegalStateException("Classroom invite code not found or revoked.")
            }
            val classroomId = inviteSnap.getString("targetId")
                ?: throw IllegalStateException("Invalid invite record.")
            val clsRef = db.collection("classrooms").document(classroomId)
            db.runTransaction { tx ->
                val txInvite = tx.get(inviteRef)
                if (!txInvite.exists() || txInvite.getBoolean("revoked") == true) {
                    throw IllegalStateException("Classroom invite code not found or revoked.")
                }
                val maxUses = txInvite.getLong("maxUses")
                val curUse = (txInvite.getLong("useCount") ?: 0L).toInt()
                if (maxUses != null && curUse >= maxUses) {
                    throw IllegalStateException("Classroom invite code has reached max uses.")
                }
                val expiresAt = txInvite.getLong("expiresAt")
                if (expiresAt != null && expiresAt in 1 until System.currentTimeMillis()) {
                    throw IllegalStateException("Classroom invite code has expired.")
                }
                val clsDoc = tx.get(clsRef)
                if (!clsDoc.exists()) throw IllegalStateException("Classroom no longer exists.")
                @Suppress("UNCHECKED_CAST")
                val existingMembers = (clsDoc.get("memberUids") as? List<String>).orEmpty()
                if (uid !in existingMembers) {
                    if (existingMembers.size >= PathConstants.MAX_CLASSROOM_MEMBERS) {
                        throw IllegalStateException("Classroom reached max capacity.")
                    }
                    tx.update(
                        clsRef,
                        mapOf(
                            "memberUids" to (existingMembers + uid),
                            "updatedAt" to FieldValue.serverTimestamp(),
                        ),
                    )
                    tx.set(
                        clsRef.collection("members").document(uid),
                        mapOf(
                            "userId" to uid,
                            "username" to user.username.take(24),
                            "fullName" to user.fullName.ifBlank { user.username }.take(100),
                            "role" to UserRole.STUDENT.name,
                            "points" to 0.0,
                            "rank" to existingMembers.size + 1,
                            "joinedAt" to FieldValue.serverTimestamp(),
                        ),
                    )
                    tx.update(inviteRef, mapOf("useCount" to curUse + 1))
                }
            }.await()

            val updated = clsRef.get().await()
            Classroom(
                id = classroomId,
                name = updated.getString("name").orEmpty(),
                subject = updated.getString("subject").orEmpty(),
                gradeLevel = updated.getString("gradeLevel").orEmpty(),
                inviteCode = code,
                teacherId = updated.getString("teacherId").orEmpty(),
                teacherName = updated.getString("teacherName").orEmpty(),
                members = listOf(ClassroomMember(uid, user.username, user.fullName.ifBlank { user.username }, UserRole.STUDENT, user.pathPoints)),
            )
        }
    }

    open suspend fun sendClassroomMessage(msg: ClassroomMessage): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val senderRole = msg.senderRole ?: return PathResult.Error("Sender role is required to send classroom messages.")
        return runCollab("classrooms/${msg.classroomId}/messages/${msg.id}", OperationType.CREATE) {
            db.collection("classrooms").document(msg.classroomId)
                .collection("messages").document(msg.id)
                .set(
                    linkedMapOf<String, Any?>(
                        "senderId" to uid,
                        "senderName" to msg.senderName.take(100),
                        "senderRole" to senderRole.name,
                        "text" to msg.text.take(4000),
                        "attachmentName" to msg.attachmentName,
                        "createdAt" to FieldValue.serverTimestamp(),
                    ).filterValues { it != null },
                ).await()
        }
    }

    internal companion object {
        internal fun validateClassroomCreator(uid: String, cls: Classroom): PathResult<UserRole> {
            if (uid.isBlank() || cls.teacherId != uid) {
                return PathResult.Error("Only the authenticated classroom teacher owner can create this classroom.")
            }
            val creator = cls.members.firstOrNull { it.userId == uid }
                ?: return PathResult.Error("Classroom creator must be included as a TEACHER member.")
            if (creator.role != UserRole.TEACHER) {
                return PathResult.Error("Classroom creator membership role must be TEACHER.")
            }
            return PathResult.Success(UserRole.TEACHER)
        }
    }

    open suspend fun createHomework(hw: HomeworkItem): PathResult<Unit> {
        return runCollab("classrooms/${hw.classroomId}/homework/${hw.id}", OperationType.CREATE) {
            db.collection("classrooms").document(hw.classroomId)
                .collection("homework").document(hw.id)
                .set(
                    linkedMapOf<String, Any?>(
                        "classroomId" to hw.classroomId,
                        "title" to hw.title.take(200),
                        "description" to hw.description.take(2000),
                        "dueDate" to hw.dueDate,
                        "totalMarks" to hw.totalMarks,
                        "attachmentName" to hw.attachmentName,
                        "createdAt" to FieldValue.serverTimestamp(),
                    ).filterValues { it != null },
                ).await()
        }
    }

    open suspend fun submitHomework(classroomId: String, homeworkId: String, earnedMarks: Double?): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("classrooms/$classroomId/homework/$homeworkId/submissions/$uid", OperationType.WRITE) {
            // Students may not supply earnedMarks; marks are assigned strictly by teacher grading.
            db.collection("classrooms").document(classroomId)
                .collection("homework").document(homeworkId)
                .collection("submissions").document(uid)
                .set(
                    mapOf(
                        "studentId" to uid,
                        "homeworkId" to homeworkId,
                        "graded" to false,
                        "submittedAt" to FieldValue.serverTimestamp(),
                    ),
                    SetOptions.merge(),
                ).await()
        }
    }

    open suspend fun createExam(exam: ExamItem): PathResult<Unit> {
        return runCollab("classrooms/${exam.classroomId}/exams/${exam.id}", OperationType.CREATE) {
            val examRef = db.collection("classrooms").document(exam.classroomId)
                .collection("exams").document(exam.id)
            // Student-safe question payload (NO correctAnswer leaked to students!)
            val safeQuestions = exam.questions.map { q ->
                mapOf(
                    "id" to q.id,
                    "prompt" to q.prompt,
                    "options" to q.options,
                    "marks" to q.marks,
                    "isMcq" to q.isMcq,
                )
            }
            val answerKey = exam.questions.associate { it.id to it.correctAnswer }
            val batch = db.batch()
            batch.set(
                examRef,
                mapOf(
                    "classroomId" to exam.classroomId,
                    "title" to exam.title.take(200),
                    "dueDate" to exam.dueDate,
                    "durationMinutes" to exam.durationMinutes,
                    "totalMarks" to exam.totalMarks,
                    "questions" to safeQuestions,
                    "createdAt" to FieldValue.serverTimestamp(),
                ),
            )
            // Teacher-only answer key subcollection locked by firestore.rules.
            batch.set(
                examRef.collection("answerKey").document("main"),
                mapOf("answers" to answerKey, "updatedAt" to FieldValue.serverTimestamp()),
            )
            batch.commit().await()
        }
    }

    open suspend fun submitExam(rec: ExamSubmissionRecord, teacherId: String): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("classrooms/${rec.classroomId}/examSubmissions/${rec.id}", OperationType.CREATE) {
            // Grading is performed strictly server-side (MCQ auto-grade via Auth Broker) or by teacher.
            db.collection("classrooms").document(rec.classroomId)
                .collection("examSubmissions").document(rec.id)
                .set(
                    mapOf(
                        "examId" to rec.examId,
                        "classroomId" to rec.classroomId,
                        "studentId" to uid,
                        "studentName" to rec.studentName.take(100),
                        "teacherId" to teacherId,
                        "answers" to rec.answers,
                        "marksEarned" to 0.0,
                        "totalMarks" to rec.totalMarks,
                        "graded" to false,
                        "submittedAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
        }
    }

    open suspend fun createGroup(group: StudyGroup, inv: GroupInvitationRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val code = inv.code.uppercase(Locale.ROOT)
        return runCollab("groups/${group.id}", OperationType.CREATE) {
            val batch = db.batch()
            val grpRef = db.collection("groups").document(group.id)
            batch.set(
                grpRef,
                mapOf(
                    "ownerId" to uid,
                    "name" to group.name.take(120),
                    "description" to group.description.take(500),
                    "inviteCode" to code,
                    "memberUids" to listOf(uid),
                    "memberNames" to group.memberNames.take(100),
                    "createdAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp(),
                ),
            )
            batch.set(grpRef.collection("members").document(uid), mapOf("userId" to uid, "joinedAt" to FieldValue.serverTimestamp()))
            batch.set(
                db.collection("groupInvites").document(code),
                mapOf(
                    "targetId" to group.id,
                    "code" to code,
                    "createdByUserId" to uid,
                    "revoked" to false,
                    "useCount" to 0,
                    "createdAt" to FieldValue.serverTimestamp(),
                ),
            )
            batch.commit().await()
        }
    }

    open suspend fun createChallenge(challenge: ChallengeItem): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("challenges/${challenge.id}", OperationType.CREATE) {
            db.collection("challenges").document(challenge.id)
                .set(
                    mapOf(
                        "creatorId" to uid,
                        "title" to challenge.title.take(120),
                        "format" to challenge.format,
                        "durationDays" to challenge.durationDays.coerceIn(1, 365),
                        "startDate" to challenge.startDate.take(10),
                        "endDate" to challenge.endDate.take(10),
                        "isActive" to challenge.isActive,
                        "memberUids" to listOf(uid),
                        "createdAt" to FieldValue.serverTimestamp(),
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
        }
    }

    open suspend fun upsertSmartMarkAssignment(
        assignment: SmartMarkAssignment,
        memberUids: List<String>,
    ): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("smartMarkAssignments/${assignment.id}", OperationType.WRITE) {
            val ref = db.collection("smartMarkAssignments").document(assignment.id)
            val exists = ref.get().await().exists()
            val payload = linkedMapOf<String, Any?>(
                "teacherId" to uid,
                "classroomId" to assignment.classroomId,
                "title" to assignment.title.take(150),
                "subject" to assignment.subject.take(80),
                "type" to assignment.type.name,
                "totalMarks" to assignment.totalMarks.coerceAtLeast(1.0),
                "dueDate" to assignment.dueDate,
                "memberUids" to memberUids.take(200),
                "updatedAt" to FieldValue.serverTimestamp(),
            ).filterValues { it != null }
            val batch = db.batch()
            if (!exists) {
                val createMap = HashMap(payload)
                createMap["createdAt"] = FieldValue.serverTimestamp()
                batch.set(ref, createMap)
            } else {
                batch.set(ref, payload, SetOptions.merge())
            }
            // Teacher-only rubric subcollection
            if (assignment.questions.isNotEmpty() || assignment.markSchemeSummary.isNotBlank()) {
                batch.set(
                    ref.collection("rubrics").document("main"),
                    mapOf(
                        "summary" to assignment.markSchemeSummary.take(4000),
                        "questions" to assignment.questions.map { q ->
                            mapOf("id" to q.id, "number" to q.number, "prompt" to q.prompt, "expectedAnswer" to q.expectedAnswer, "maxMarks" to q.maxMarks, "isMcq" to q.isMcq)
                        },
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                    SetOptions.merge(),
                )
            }
            batch.commit().await()
        }
    }

    open suspend fun upsertSmartMarkSubmission(sub: SmartMarkSubmission, teacherId: String): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("smartMarkAssignments/${sub.assignmentId}/submissions/${sub.id}", OperationType.WRITE) {
            val ref = db.collection("smartMarkAssignments").document(sub.assignmentId)
                .collection("submissions").document(sub.id)
            val exists = ref.get().await().exists()
            val isTeacher = uid == teacherId
            val payload = if (!exists && !isTeacher) {
                linkedMapOf<String, Any?>(
                    "assignmentId" to sub.assignmentId,
                    "studentId" to uid,
                    "studentName" to sub.studentName.take(100),
                    "teacherId" to teacherId,
                    "fileName" to sub.fileName?.take(255),
                    "status" to SmartMarkSubmissionStatus.PENDING.name,
                    "totalMarks" to sub.totalMarks.coerceAtLeast(1.0),
                    "updatedAt" to FieldValue.serverTimestamp(),
                ).filterValues { it != null }
            } else {
                linkedMapOf<String, Any?>(
                    "assignmentId" to sub.assignmentId,
                    "studentId" to sub.studentId,
                    "studentName" to sub.studentName.take(100),
                    "teacherId" to teacherId,
                    "fileName" to sub.fileName?.take(255),
                    "status" to sub.status.name,
                    "aiTotalMarks" to sub.aiTotalMarks,
                    "finalTotalMarks" to sub.finalTotalMarks,
                    "totalMarks" to sub.totalMarks.coerceAtLeast(1.0),
                    "teacherNote" to sub.teacherNote.take(4000),
                    "updatedAt" to FieldValue.serverTimestamp(),
                ).filterValues { it != null }
            }
            if (!exists) {
                val createMap = HashMap(payload)
                createMap["createdAt"] = FieldValue.serverTimestamp()
                ref.set(createMap).await()
            } else {
                ref.set(payload, SetOptions.merge()).await()
            }
        }
    }

    open suspend fun createParentInvitation(inv: ParentInvitation): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val code = inv.code.uppercase(Locale.ROOT)
        val normalizedStudent = inv.studentUsername.trim().lowercase(Locale.ROOT).take(24)
        return runCollab("parentInvitations/$code", OperationType.CREATE) {
            db.collection("parentInvitations").document(code)
                .set(
                    mapOf(
                        "targetId" to uid,
                        "code" to code,
                        "createdByUserId" to uid,
                        "revoked" to false,
                        "studentUsername" to normalizedStudent,
                        "expiresAt" to inv.expiresAt,
                        "status" to "pending",
                        "createdAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
        }
    }

    open suspend fun approveParentInvite(codeRaw: String, student: UserProfile): PathResult<ParentChildLink> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val code = codeRaw.trim().uppercase(Locale.ROOT)
        return runCollab("parentInvitations/$code", OperationType.WRITE) {
            val invRef = db.collection("parentInvitations").document(code)
            val invSnap = invRef.get().await()
            if (!invSnap.exists() || invSnap.getString("status") != "pending") {
                throw IllegalStateException("Parent invite code not found or already used.")
            }
            val expiresAt = invSnap.getLong("expiresAt") ?: 0L
            if (expiresAt in 1 until System.currentTimeMillis()) {
                throw IllegalStateException("This invitation expired after 24 hours.")
            }
            val parentId = invSnap.getString("createdByUserId")
                ?: throw IllegalStateException("Invalid parent invitation.")
            if (parentId == uid) {
                throw IllegalStateException("Cannot link your own account as a parent.")
            }
            // Deterministic full-UID link ID matching firestore.rules parentLinkId(parentId, studentId).
            val linkId = "plink_${parentId}_${uid}"
            val auditId = "pca_app_${parentId.take(12)}_${uid.take(12)}_${System.currentTimeMillis()}"
            val batch = db.batch()
            batch.set(
                db.collection("parentLinks").document(linkId),
                mapOf(
                    "parentId" to parentId,
                    "studentId" to uid,
                    "participantUids" to listOf(parentId, uid),
                    "studentName" to student.fullName.ifBlank { student.username }.take(100),
                    "studentUsername" to student.username.take(24),
                    "inviteCode" to code,
                    "status" to "active",
                    "createdAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp(),
                ),
            )
            batch.update(invRef, mapOf("status" to "accepted", "revoked" to true))
            batch.set(
                db.collection("parentConnectionAudit").document(auditId),
                mapOf(
                    "parentId" to parentId,
                    "studentId" to uid,
                    "action" to "approved",
                    "note" to "Student approved parent link",
                    "createdAt" to FieldValue.serverTimestamp(),
                ),
            )
            batch.commit().await()
            ParentChildLink(linkId, uid, student.fullName.ifBlank { student.username }, student.username, "active", student.pathPoints, student.streakDays)
        }
    }

    open suspend fun recordPointLedger(entry: PointLedgerEntry, actorId: String): PathResult<Unit> {
        return runCollab("pointLedger/${entry.id}", OperationType.CREATE) {
            db.collection("pointLedger").document(entry.id)
                .set(
                    linkedMapOf<String, Any?>(
                        "studentId" to entry.studentId,
                        "actorId" to actorId,
                        "sourceType" to entry.sourceType,
                        "sourceId" to entry.sourceId,
                        "classroomId" to entry.classroomId,
                        "marksEarned" to entry.marksEarned,
                        "totalMarks" to entry.totalMarks,
                        "basePoints" to entry.basePoints,
                        "bonusPoints" to entry.bonusPoints,
                        "finalPoints" to entry.finalPoints.coerceIn(0.0, 500.0),
                        "reason" to entry.reason.take(200),
                        "createdAt" to FieldValue.serverTimestamp(),
                    ).filterValues { it != null },
                ).await()
        }
    }

    open suspend fun regenerateClassroomInvite(classroomId: String, oldCode: String?, newInv: ClassroomInvitationRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val newCode = newInv.code.uppercase(Locale.ROOT)
        return runCollab("classroomInvites/$newCode", OperationType.WRITE) {
            val batch = db.batch()
            if (!oldCode.isNullOrBlank()) {
                batch.set(db.collection("classroomInvites").document(oldCode.uppercase(Locale.ROOT)), mapOf("revoked" to true), SetOptions.merge())
            }
            batch.set(
                db.collection("classroomInvites").document(newCode),
                mapOf("targetId" to classroomId, "code" to newCode, "createdByUserId" to uid, "revoked" to false, "useCount" to 0, "createdAt" to FieldValue.serverTimestamp()),
            )
            batch.set(db.collection("classrooms").document(classroomId), mapOf("inviteCode" to newCode, "updatedAt" to FieldValue.serverTimestamp()), SetOptions.merge())
            batch.commit().await()
        }
    }

    open suspend fun revokeClassroomInvite(code: String): PathResult<Unit> =
        runCollab("classroomInvites/$code", OperationType.UPDATE) {
            db.collection("classroomInvites").document(code.uppercase(Locale.ROOT))
                .update(mapOf("revoked" to true)).await()
        }

    open suspend fun gradeExamSubmission(classroomId: String, submissionId: String, marksEarned: Double): PathResult<Unit> =
        runCollab("classrooms/$classroomId/examSubmissions/$submissionId", OperationType.UPDATE) {
            db.collection("classrooms").document(classroomId)
                .collection("examSubmissions").document(submissionId)
                .update(mapOf("marksEarned" to marksEarned, "graded" to true)).await()
        }

    open suspend fun markRankEventViewed(classroomId: String, eventId: String): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("classrooms/$classroomId/rankEvents/$eventId/views/$uid", OperationType.WRITE) {
            db.collection("classrooms").document(classroomId)
                .collection("rankEvents").document(eventId)
                .collection("views").document(uid)
                .set(mapOf("viewedAt" to FieldValue.serverTimestamp())).await()
        }
    }

    open suspend fun upsertRankSnapshot(snap: ClassroomRankSnapshotRecord): PathResult<Unit> =
        runCollab("classrooms/${snap.classroomId}/rankSnapshots/${snap.studentId}", OperationType.WRITE) {
            db.collection("classrooms").document(snap.classroomId)
                .collection("rankSnapshots").document(snap.studentId)
                .set(mapOf("classroomId" to snap.classroomId, "studentId" to snap.studentId, "studentName" to snap.studentName, "rank" to snap.rank, "points" to snap.points, "updatedAt" to FieldValue.serverTimestamp()), SetOptions.merge())
                .await()
        }

    open suspend fun lookupUidByUsername(usernameRaw: String): PathResult<String?> {
        val lower = usernameRaw.trim().lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]"), "")
        if (lower.length < 3) return PathResult.Success(null)
        return runCollab("usernames/$lower", OperationType.GET) {
            val doc = db.collection("usernames").document(lower).get().await()
            if (doc.exists()) doc.getString("uid") else null
        }
    }

    open suspend fun sendFriendRequest(toUid: String, fromUsername: String, toUsername: String): PathResult<String> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val reqId = listOf(uid, toUid).sorted().joinToString("_")
        return runCollab("friendRequests/$reqId", OperationType.CREATE) {
            db.collection("friendRequests").document(reqId)
                .set(
                    mapOf(
                        "fromUid" to uid,
                        "toUid" to toUid,
                        "participantUids" to listOf(uid, toUid),
                        "fromUsername" to fromUsername.take(24),
                        "toUsername" to toUsername.take(24),
                        "status" to "pending",
                        "createdAt" to FieldValue.serverTimestamp(),
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
            reqId
        }
    }

    open suspend fun respondFriendRequest(otherUid: String, accept: Boolean): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val reqId = listOf(uid, otherUid).sorted().joinToString("_")
        return runCollab("friendRequests/$reqId", OperationType.UPDATE) {
            db.collection("friendRequests").document(reqId)
                .update(mapOf("status" to if (accept) "accepted" else "rejected", "updatedAt" to FieldValue.serverTimestamp()))
                .await()
        }
    }

    open suspend fun removeFriendRequest(otherUid: String): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val reqId = listOf(uid, otherUid).sorted().joinToString("_")
        return runCollab("friendRequests/$reqId", OperationType.DELETE) {
            db.collection("friendRequests").document(reqId).delete().await()
        }
    }

    open suspend fun joinGroupByCode(codeRaw: String, user: UserProfile): PathResult<StudyGroup> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val code = codeRaw.trim().uppercase(Locale.ROOT)
        return runCollab("groupInvites/$code", OperationType.WRITE) {
            val invRef = db.collection("groupInvites").document(code)
            val invSnap = invRef.get().await()
            if (!invSnap.exists() || invSnap.getBoolean("revoked") == true) {
                throw IllegalStateException("Group invite code not found or revoked.")
            }
            val groupId = invSnap.getString("targetId") ?: throw IllegalStateException("Invalid group invite.")
            val grpRef = db.collection("groups").document(groupId)
            val display = user.fullName.ifBlank { user.username }
            db.runTransaction { tx ->
                val txInv = tx.get(invRef)
                if (!txInv.exists() || txInv.getBoolean("revoked") == true) {
                    throw IllegalStateException("Group invite code not found or revoked.")
                }
                val maxUses = txInv.getLong("maxUses")
                val curUse = (txInv.getLong("useCount") ?: 0L).toInt()
                if (maxUses != null && curUse >= maxUses) {
                    throw IllegalStateException("Group invite code has reached max uses.")
                }
                val expiresAt = txInv.getLong("expiresAt")
                if (expiresAt != null && expiresAt in 1 until System.currentTimeMillis()) {
                    throw IllegalStateException("Group invite code has expired.")
                }
                val gDoc = tx.get(grpRef)
                if (!gDoc.exists()) throw IllegalStateException("Group no longer exists.")
                @Suppress("UNCHECKED_CAST")
                val uids = (gDoc.get("memberUids") as? List<String>).orEmpty()
                @Suppress("UNCHECKED_CAST")
                val names = (gDoc.get("memberNames") as? List<String>).orEmpty()
                if (uid !in uids) {
                    tx.update(grpRef, mapOf("memberUids" to (uids + uid), "memberNames" to (names + display), "updatedAt" to FieldValue.serverTimestamp()))
                    tx.set(grpRef.collection("members").document(uid), mapOf("userId" to uid, "joinedAt" to FieldValue.serverTimestamp()))
                    tx.update(invRef, mapOf("useCount" to curUse + 1))
                }
            }.await()
            val updated = grpRef.get().await()
            @Suppress("UNCHECKED_CAST")
            val memberNames = (updated.get("memberNames") as? List<String>).orEmpty()
            StudyGroup(groupId, updated.getString("name").orEmpty(), updated.getString("description").orEmpty(), code, updated.getString("ownerId").orEmpty(), memberNames)
        }
    }

    open suspend fun regenerateGroupInvite(groupId: String, oldCode: String?, newInv: GroupInvitationRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        val newCode = newInv.code.uppercase(Locale.ROOT)
        return runCollab("groupInvites/$newCode", OperationType.WRITE) {
            val batch = db.batch()
            if (!oldCode.isNullOrBlank()) {
                batch.set(db.collection("groupInvites").document(oldCode.uppercase(Locale.ROOT)), mapOf("revoked" to true), SetOptions.merge())
            }
            batch.set(db.collection("groupInvites").document(newCode), mapOf("targetId" to groupId, "code" to newCode, "createdByUserId" to uid, "revoked" to false, "useCount" to 0, "createdAt" to FieldValue.serverTimestamp()))
            batch.set(db.collection("groups").document(groupId), mapOf("inviteCode" to newCode, "updatedAt" to FieldValue.serverTimestamp()), SetOptions.merge())
            batch.commit().await()
        }
    }

    open suspend fun recordChallengeDailyProgress(rec: ChallengeDailyProgressRecord): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("challenges/${rec.challengeId}/dailyProgress/${rec.id}", OperationType.WRITE) {
            db.collection("challenges").document(rec.challengeId)
                .collection("dailyProgress").document(rec.id)
                .set(mapOf("userId" to uid, "date" to rec.date, "requiredTotal" to rec.requiredTotal, "requiredCompleted" to rec.requiredCompleted, "onScheduleCompleted" to rec.onScheduleCompleted, "completionPercent" to rec.completionPercent), SetOptions.merge())
                .await()
        }
    }

    open suspend fun recordSmartMarkFileMetadata(rec: SmartMarkFileRecord): PathResult<Unit> =
        runCollab("smartMarkAssignments/${rec.assignmentId}/files/${rec.id}", OperationType.CREATE) {
            db.collection("smartMarkAssignments").document(rec.assignmentId)
                .collection("files").document(rec.id)
                .set(mapOf("role" to rec.role, "fileName" to rec.fileName.take(255), "mimeType" to rec.mimeType, "sizeBytes" to rec.sizeBytes, "createdAt" to FieldValue.serverTimestamp()))
                .await()
        }

    open suspend fun recordSmartMarkScanMetadata(rec: SmartMarkScanOriginalRecord): PathResult<Unit> =
        runCollab("smartMarkAssignments/${rec.assignmentId}/scanOriginals/${rec.id}", OperationType.CREATE) {
            db.collection("smartMarkAssignments").document(rec.assignmentId)
                .collection("scanOriginals").document(rec.id)
                .set(mapOf("submissionId" to rec.submissionId, "pageIndex" to rec.pageIndex, "fileName" to rec.fileName, "sha256" to rec.sha256, "createdAt" to FieldValue.serverTimestamp()))
                .await()
        }

    open suspend fun recordSmartMarkAudit(entry: SmartMarkAuditEntry): PathResult<Unit> {
        val uid = activeUid() ?: return PathResult.Error("Sign in required.")
        return runCollab("smartMarkAssignments/${entry.assignmentId}/auditLog/${entry.id}", OperationType.CREATE) {
            db.collection("smartMarkAssignments").document(entry.assignmentId)
                .collection("auditLog").document(entry.id)
                .set(
                    linkedMapOf<String, Any?>(
                        "assignmentId" to entry.assignmentId,
                        "submissionId" to entry.submissionId,
                        "actorId" to uid,
                        "actorName" to entry.actorName.take(100),
                        "action" to entry.action,
                        "previousMarks" to entry.previousMarks,
                        "newMarks" to entry.newMarks,
                        "note" to entry.note.take(1000),
                        "createdAt" to FieldValue.serverTimestamp(),
                    ).filterValues { it != null },
                ).await()
        }
    }

    open suspend fun revokeParentLink(linkId: String): PathResult<Unit> =
        runCollab("parentLinks/$linkId", OperationType.UPDATE) {
            db.collection("parentLinks").document(linkId)
                .update(mapOf("status" to "revoked", "updatedAt" to FieldValue.serverTimestamp())).await()
        }

    open suspend fun acknowledgeLowMarkAlert(alertId: String): PathResult<Unit> =
        runCollab("parentLowMarkAlerts/$alertId", OperationType.UPDATE) {
            db.collection("parentLowMarkAlerts").document(alertId)
                .update(mapOf("acknowledged" to true, "updatedAt" to FieldValue.serverTimestamp())).await()
        }

    open suspend fun createParentWeeklyReport(report: ParentWeeklyReportRecord, parentUids: List<String>): PathResult<Unit> =
        runCollab("parentWeeklyReports/${report.id}", OperationType.CREATE) {
            db.collection("parentWeeklyReports").document(report.id)
                .set(
                    mapOf(
                        "studentId" to report.studentId,
                        "parentUids" to parentUids,
                        "weekStartDate" to report.weekStartDate,
                        "weekEndDate" to report.weekEndDate,
                        "totalFocusMinutes" to report.totalFocusMinutes,
                        "requiredCompletionPercent" to report.requiredCompletionPercent,
                        "averageMarkPercent" to report.averageMarkPercent,
                        "lowMarkCount" to report.lowMarkCount,
                        "summaryText" to report.summaryText.take(2000),
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
        }

    open suspend fun createParentLowMarkAlert(alert: ParentLowMarkAlert, parentUids: List<String>): PathResult<Unit> =
        runCollab("parentLowMarkAlerts/${alert.id}", OperationType.CREATE) {
            db.collection("parentLowMarkAlerts").document(alert.id)
                .set(
                    mapOf(
                        "studentId" to alert.studentId,
                        "parentUids" to parentUids,
                        "studentName" to alert.studentName.take(100),
                        "assessmentTitle" to alert.assessmentTitle.take(200),
                        "scorePercent" to alert.scorePercent.coerceIn(0.0, 100.0),
                        "acknowledged" to alert.acknowledged,
                        "createdAtMs" to alert.createdAt,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
        }

    open suspend fun createParentConnectionAudit(
        audit: ParentConnectionAuditRecord,
        inviteCode: String? = null,
    ): PathResult<Unit> =
        runCollab("parentConnectionAudit/${audit.id}", OperationType.CREATE) {
            val payload = linkedMapOf<String, Any?>(
                "parentId" to audit.parentId,
                "studentId" to audit.studentId,
                "action" to audit.action,
                "note" to audit.note.take(500),
                "inviteCode" to inviteCode?.trim()?.uppercase(Locale.ROOT)?.takeIf { it.isNotBlank() },
                "createdAt" to FieldValue.serverTimestamp(),
            ).filterValues { it != null }
            db.collection("parentConnectionAudit").document(audit.id)
                .set(payload)
                .await()
        }

    open suspend fun recordStudentPointAudit(audit: StudentPointAuditRecord): PathResult<Unit> =
        runCollab("studentPointAudit/${audit.id}", OperationType.CREATE) {
            db.collection("studentPointAudit").document(audit.id)
                .set(mapOf("studentId" to audit.studentId, "ledgerEntryId" to audit.ledgerEntryId, "previousTotal" to audit.previousTotal, "delta" to audit.delta, "newTotal" to audit.newTotal, "reason" to audit.reason.take(200), "createdAt" to FieldValue.serverTimestamp()))
                .await()
        }

    open suspend fun createRankEvent(event: ClassroomRankEventRecord): PathResult<Unit> =
        runCollab("classrooms/${event.classroomId}/rankEvents/${event.id}", OperationType.CREATE) {
            db.collection("classrooms").document(event.classroomId)
                .collection("rankEvents").document(event.id)
                .set(
                    mapOf(
                        "classroomId" to event.classroomId,
                        "studentId" to event.studentId,
                        "studentName" to event.studentName.take(100),
                        "previousRank" to event.previousRank,
                        "newRank" to event.newRank,
                        "points" to event.points,
                        "createdAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
        }

    open suspend fun createParentTopThreeAchievement(
        rec: ParentTopThreeAchievementRecord,
        parentUids: List<String>,
    ): PathResult<Unit> =
        runCollab("parentTopThreeAchievements/${rec.id}", OperationType.CREATE) {
            db.collection("parentTopThreeAchievements").document(rec.id)
                .set(
                    mapOf(
                        "studentId" to rec.studentId,
                        "parentUids" to parentUids,
                        "studentName" to rec.studentName.take(100),
                        "classroomId" to rec.classroomId,
                        "classroomName" to rec.classroomName.take(120),
                        "rank" to rec.rank.coerceIn(1, 3),
                        "points" to rec.points,
                        "createdAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
        }

    open suspend fun fetchActiveParentUidsForStudent(studentId: String): List<String> = runCatching {
        db.collection("parentLinks")
            .whereArrayContains("participantUids", studentId)
            .get().await().documents
            .filter { it.getString("studentId") == studentId && it.getString("status") == "active" }
            .mapNotNull { it.getString("parentId") }
            .distinct()
    }.getOrDefault(emptyList())

    open suspend fun fetchUserClassrooms(uid: String): PathResult<List<Classroom>> {
        return runCollab("classrooms", OperationType.LIST) {
            val docs = db.collection("classrooms")
                .whereArrayContains("memberUids", uid)
                .get().await().documents
            docs.mapNotNull { d ->
                val name = d.getString("name") ?: return@mapNotNull null
                Classroom(
                    id = d.id,
                    name = name,
                    subject = d.getString("subject").orEmpty(),
                    gradeLevel = d.getString("gradeLevel").orEmpty(),
                    inviteCode = d.getString("inviteCode").orEmpty(),
                    teacherId = d.getString("teacherId").orEmpty(),
                    teacherName = d.getString("teacherName").orEmpty(),
                )
            }
        }
    }

    private suspend fun <T> runCollab(
        path: String,
        op: OperationType,
        block: suspend () -> T,
    ): PathResult<T> = try {
        PathResult.Success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: IllegalStateException) {
        PathResult.Error(e.message ?: "Operation not permitted.")
    } catch (e: Exception) {
        handleFirestoreError(e, op, path)
        PathResult.Error(friendlyFirestoreMessage(e, "Cloud sync failed. Your changes remain safe locally."), isOffline = e.message?.contains("UNAVAILABLE", ignoreCase = true) == true)
    }
}
