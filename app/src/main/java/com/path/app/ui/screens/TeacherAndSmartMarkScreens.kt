package com.path.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import com.path.app.ui.components.*
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.state.SubOverlay
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.util.UUID

@Composable
fun TeacherHomeScreen(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val user = snapshot.currentUser
    val pendingSubs = snapshot.smartMarkAssignments.sumOf { a ->
        a.submissions.count { it.status != SmartMarkSubmissionStatus.RELEASED }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                PathLockup(iconSize = 28.dp, fontSize = 16.sp)
                IconButton(onClick = { vm.openOverlay(SubOverlay.NOTIFICATIONS) }) {
                    Icon(Icons.Default.Notifications, contentDescription = "Notifications", tint = colors.textPrimary)
                }
            }
            Spacer(Modifier.height(10.dp))
            Text(
                lang.tx("Teacher Dashboard", "لوحة المعلم", "Tableau enseignant"),
                color = colors.textPrimary,
                fontFamily = PathThemeTokens.displayFont,
                fontWeight = FontWeight.Black,
                fontSize = 26.sp,
            )
            Text(user?.fullName?.ifBlank { user.username } ?: "", color = colors.textMuted, fontSize = 14.sp)
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PathCard(modifier = Modifier.weight(1f), accentBorder = true) {
                    Text(lang.tx("Classrooms", "الفصول", "Classes"), color = colors.textMuted, fontSize = 12.sp)
                    Text("${snapshot.classrooms.size}", color = PathPalette.Yellow, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 28.sp)
                }
                PathCard(modifier = Modifier.weight(1f)) {
                    Text(lang.tx("To Review", "بانتظار المراجعة", "À corriger"), color = colors.textMuted, fontSize = 12.sp)
                    Text("$pendingSubs", color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 28.sp)
                }
            }
        }
        item {
            PathCard(selected = true, onClick = { vm.openOverlay(SubOverlay.SMARTMARK) }) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Column(Modifier.weight(1f)) {
                        PathBadge(lang.tx("TEACHER-ONLY", "للمعلم فقط", "ENSEIGNANT"), tone = PathPalette.Black, bgColor = PathPalette.Yellow)
                        Spacer(Modifier.height(6.dp))
                        Text("PATH SmartMark", color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                        Text(
                            lang.tx("AI grading drafts, manual overrides, audit log & controlled result release.", "تصحيح ذكي مع تعديل يدوي وسجل تدقيق واعتماد قبل النشر.", "Correction IA avec audit et publication."),
                            color = colors.textMuted,
                            fontSize = 12.5.sp,
                        )
                    }
                    Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = PathPalette.Yellow, modifier = Modifier.size(30.dp))
                }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PathCard(modifier = Modifier.weight(1f), onClick = { vm.openOverlay(SubOverlay.CLASSROOMS) }) {
                    Icon(Icons.Default.School, null, tint = colors.primaryText)
                    Spacer(Modifier.height(6.dp))
                    Text(lang.tx("Manage Classes", "إدارة الفصول", "Gérer classes"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                }
                PathCard(modifier = Modifier.weight(1f), onClick = { vm.openOverlay(SubOverlay.QUESTION_BANK) }) {
                    Icon(Icons.Default.LibraryBooks, null, tint = colors.primaryText)
                    Spacer(Modifier.height(6.dp))
                    Text(lang.tx("Question Bank", "بنك الأسئلة", "Questions"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    Text("${snapshot.questionBank.size} items", color = colors.textMuted, fontSize = 12.sp)
                }
            }
        }
    }
}

@Composable
fun TeacherAssignmentsScreen(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(lang.tx("Assignments & SmartMark", "الواجبات و SmartMark", "Devoirs"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 24.sp)
        }
        item {
            PathPrimaryButton(
                text = lang.tx("Open SmartMark Grading Studio", "فتح استوديو SmartMark", "Ouvrir SmartMark"),
                onClick = { vm.openOverlay(SubOverlay.SMARTMARK) },
                icon = Icons.Default.AutoAwesome,
            )
        }
        items(snapshot.smartMarkAssignments, key = { it.id }) { a ->
            PathCard(onClick = { vm.openOverlay(SubOverlay.SMARTMARK, smartMarkId = a.id) }) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(a.title, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.5.sp)
                    PathBadge(a.type.name, tone = PathPalette.Yellow)
                }
                Text("${a.subject} • ${a.totalMarks} pts • ${a.submissions.size} submissions", color = colors.textMuted, fontSize = 12.sp)
            }
        }
    }
}

@Composable
fun SmartMarkOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    val isTeacher = snapshot.currentUser?.role == UserRole.TEACHER

    var title by remember { mutableStateOf("") }
    var subject by remember { mutableStateOf("Physics") }
    var type by remember { mutableStateOf(SmartMarkAssignmentType.THEORETICAL) }
    var totalMarks by remember { mutableStateOf("100") }
    var studentName by remember { mutableStateOf("") }
    var overrideScore by remember { mutableStateOf("") }
    var overrideNote by remember { mutableStateOf("") }
    var statusMsg by remember { mutableStateOf<String?>(null) }

    BackHandler { vm.closeOverlay() }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = "PATH SmartMark", onBack = vm::closeOverlay)
        if (!isTeacher) {
            Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                PathCard(accentBorder = true) {
                    Text(lang.tx("Teacher-Operated Feature", "ميزة خاصة بالمعلم", "Réservé aux enseignants"), color = PathPalette.Yellow, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                    Spacer(Modifier.height(6.dp))
                    Text(
                        lang.tx("Students and Parents can view released results only and cannot operate or modify SmartMark.", "يمكن للطلاب وأولياء الأمور عرض النتائج المعتمدة فقط.", "Lecture seule pour les résultats publiés."),
                        color = colors.textMuted,
                        fontSize = 13.5.sp,
                    )
                }
            }
            return
        }

        val ownedClassrooms = snapshot.classrooms.filter { it.teacherId == snapshot.currentUser?.id }
        var selectedClassroomId by remember(ownedClassrooms) {
            mutableStateOf(ownedClassrooms.singleOrNull()?.id.orEmpty())
        }

        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                PathCard(accentBorder = true) {
                    Text(lang.tx("Create SmartMark Assignment", "إنشاء واجب SmartMark", "Nouveau devoir"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(8.dp))
                    if (ownedClassrooms.isEmpty()) {
                        Text(
                            lang.tx(
                                "Create a classroom you own before creating a SmartMark assignment.",
                                "أنشئ فصلاً خاصاً بك قبل إنشاء واجب SmartMark.",
                                "Créez d'abord une classe dont vous êtes propriétaire.",
                            ),
                            color = colors.textMuted,
                            fontSize = 12.5.sp,
                        )
                    } else {
                        Text(lang.tx("Classroom", "الفصل", "Classe"), color = colors.textSecondary, fontSize = 12.sp)
                        Spacer(Modifier.height(4.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ownedClassrooms.forEach { cls ->
                                PathBadge(
                                    cls.name,
                                    tone = if (selectedClassroomId == cls.id) PathPalette.Black else colors.textPrimary,
                                    bgColor = if (selectedClassroomId == cls.id) PathPalette.Yellow else colors.surfaceElevated,
                                    modifier = Modifier.clickable { selectedClassroomId = cls.id },
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    PathTextField(title, { title = it }, lang.tx("Title", "العنوان", "Titre"), placeholder = "Unit 2 Momentum Test")
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PathTextField(subject, { subject = it }, lang.tx("Subject", "المادة", "Matière"), modifier = Modifier.weight(1f))
                        PathTextField(totalMarks, { totalMarks = it.filter { c -> c.isDigit() || c == '.' } }, lang.tx("Total", "الدرجة", "Total"), modifier = Modifier.width(92.dp))
                    }
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SmartMarkAssignmentType.entries.forEach { t ->
                            PathBadge(
                                t.name.replace("_", " "),
                                tone = if (type == t) PathPalette.Black else colors.textPrimary,
                                bgColor = if (type == t) PathPalette.Yellow else colors.surfaceElevated,
                                modifier = Modifier.clickable { type = t },
                            )
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    PathPrimaryButton(
                        text = lang.tx("Create Assignment", "إنشاء", "Créer"),
                        enabled = title.isNotBlank() && selectedClassroomId.isNotBlank(),
                        onClick = {
                            scope.launch {
                                val targetCls = ownedClassrooms.firstOrNull { it.id == selectedClassroomId }
                                if (targetCls == null) {
                                    statusMsg = lang.tx("Select a classroom you own first.", "اختر فصلاً خاصاً بك أولاً.", "Sélectionnez d'abord une classe.")
                                    return@launch
                                }
                                val assignment = SmartMarkAssignment(
                                    id = "sma_${UUID.randomUUID().toString().take(8)}",
                                    classroomId = targetCls.id,
                                    teacherId = snapshot.currentUser?.id.orEmpty(),
                                    title = title.trim(),
                                    subject = subject.trim().ifBlank { targetCls.subject },
                                    type = type,
                                    totalMarks = totalMarks.toDoubleOrNull()?.takeIf { it > 0.0 } ?: run {
                                        statusMsg = lang.tx("Enter a valid total marks value greater than 0.", "أدخل درجة كلية صالحة أكبر من 0.", "Entrez un total de points valide.")
                                        return@launch
                                    },
                                    dueDate = LocalDate.now().plusDays(7).toString(),
                                )
                                when (val r = vm.repository.createSmartMarkAssignment(assignment)) {
                                    is PathResult.Success -> { statusMsg = "Created ${r.value.title}"; title = "" }
                                    is PathResult.Error -> statusMsg = r.message
                                }
                            }
                        },
                    )
                }
            }
            statusMsg?.let { item { PathCard { Text(it, color = PathPalette.Yellow, fontSize = 12.5.sp) } } }

            items(snapshot.smartMarkAssignments, key = { it.id }) { a ->
                PathCard {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(a.title, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        PathBadge("${a.type.name} • ${a.totalMarks} pts", tone = PathPalette.Yellow)
                    }
                    Spacer(Modifier.height(8.dp))
                    SmartMarkMarkSchemeEditor(
                        assignment = a,
                        lang = lang,
                        vm = vm,
                        onSaved = { statusMsg = it },
                    )
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
                        PathTextField(studentName, { studentName = it }, "Add Submission (Student)", placeholder = "Student Name or @username", modifier = Modifier.weight(1f))
                        PathSecondaryButton("Add", modifier = Modifier.width(84.dp), enabled = studentName.isNotBlank(), onClick = {
                            scope.launch {
                                val query = studentName.trim().removePrefix("@")
                                val cls = snapshot.classrooms.firstOrNull { it.id == a.classroomId }
                                val matches = cls?.members.orEmpty().filter { m ->
                                    m.role == UserRole.STUDENT && (
                                        m.username.equals(query, true) ||
                                            m.fullName.equals(query, true) ||
                                            m.userId == query
                                        )
                                }
                                when {
                                    cls == null -> statusMsg = lang.tx("Classroom not found for this assignment.", "لم يتم العثور على الفصل.", "Classe introuvable.")
                                    matches.isEmpty() -> statusMsg = lang.tx("No matching student found in ${cls.name}.", "لا يوجد طالب مطابق في ${cls.name}.", "Aucun élève correspondant dans ${cls.name}.")
                                    matches.size > 1 -> statusMsg = lang.tx("Multiple students match \"$query\". Enter an exact @username.", "تطابق أكثر من طالب. أدخل اسم المستخدم الدقيق.", "Plusieurs élèves correspondent. Précisez l'identifiant.")
                                    else -> {
                                        val student = matches.single()
                                        when (val r = vm.repository.addSmartMarkSubmission(a.id, student.userId, student.fullName.ifBlank { student.username }, null)) {
                                            is PathResult.Success -> {
                                                studentName = ""
                                                statusMsg = "Added submission for ${r.value.studentName}"
                                            }
                                            is PathResult.Error -> statusMsg = r.message
                                        }
                                    }
                                }
                            }
                        })
                    }
                    Spacer(Modifier.height(10.dp))
                    a.submissions.forEach { sub ->
                        PathCard(accentBorder = sub.status == SmartMarkSubmissionStatus.RELEASED, modifier = Modifier.padding(bottom = 8.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(sub.studentName, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                                PathBadge(sub.status.name, tone = if (sub.status == SmartMarkSubmissionStatus.RELEASED) colors.success else PathPalette.Yellow)
                            }
                            Text("AI Draft: ${sub.aiTotalMarks ?: "—"} • Final: ${sub.finalTotalMarks ?: "—"} / ${a.totalMarks}", color = colors.textMuted, fontSize = 12.sp)
                            if (sub.questionResults.isNotEmpty()) {
                                Spacer(Modifier.height(4.dp))
                                sub.questionResults.forEach { qr ->
                                    Text("• ${qr.finalMarks}/${qr.maxMarks} — ${qr.feedback}", color = colors.textSecondary, fontSize = 11.5.sp)
                                }
                            }
                            Spacer(Modifier.height(6.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                PathSecondaryButton("AI Grade", modifier = Modifier.weight(1f), onClick = {
                                    scope.launch {
                                        when (val r = vm.repository.runSmartMarkAiGrade(a.id, sub.id)) {
                                            is PathResult.Success -> statusMsg = "AI draft prepared for ${r.value.studentName}"
                                            is PathResult.Error -> statusMsg = r.message
                                        }
                                    }
                                })
                                PathPrimaryButton("Release", modifier = Modifier.weight(1f), enabled = sub.status != SmartMarkSubmissionStatus.RELEASED, onClick = {
                                    scope.launch {
                                        when (val r = vm.repository.releaseSmartMarkSubmission(a.id, sub.id)) {
                                            is PathResult.Success -> statusMsg = "Released ${r.value.studentName}'s result."
                                            is PathResult.Error -> statusMsg = r.message
                                        }
                                    }
                                })
                            }
                            Spacer(Modifier.height(6.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
                                PathTextField(overrideScore, { overrideScore = it.filter { c -> c.isDigit() || c == '.' } }, "Override", placeholder = "85", modifier = Modifier.width(88.dp))
                                PathTextField(overrideNote, { overrideNote = it }, "Audit Note", placeholder = "Manual correction", modifier = Modifier.weight(1f))
                            }
                            Spacer(Modifier.height(6.dp))
                            PathSecondaryButton("Save Override", enabled = overrideScore.isNotBlank(), onClick = {
                                scope.launch {
                                    overrideScore.toDoubleOrNull()?.let { valM ->
                                        vm.repository.overrideSmartMarkScore(a.id, sub.id, valM, overrideNote)
                                        overrideScore = ""
                                        overrideNote = ""
                                    }
                                }
                            })
                        }
                    }
                    if (a.auditLog.isNotEmpty()) {
                        Spacer(Modifier.height(4.dp))
                        Text("Immutable Audit Log (${a.auditLog.size})", color = colors.textMuted, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                        a.auditLog.take(6).forEach { log ->
                            Text("• ${log.action}: ${log.actorName} — ${log.note}", color = colors.textMuted, fontSize = 11.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun QuestionBankOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val scope = rememberCoroutineScope()
    var subject by remember { mutableStateOf("Math") }
    var prompt by remember { mutableStateOf("") }
    var answer by remember { mutableStateOf("") }

    BackHandler { vm.closeOverlay() }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = "Question Bank", onBack = vm::closeOverlay)
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item {
                PathCard(accentBorder = true) {
                    PathTextField(subject, { subject = it }, "Subject")
                    Spacer(Modifier.height(6.dp))
                    PathTextField(prompt, { prompt = it }, "Question Prompt", singleLine = false, minLines = 2)
                    Spacer(Modifier.height(6.dp))
                    PathTextField(answer, { answer = it }, "Model Answer")
                    Spacer(Modifier.height(10.dp))
                    PathPrimaryButton("Save Question", enabled = prompt.isNotBlank(), onClick = {
                        scope.launch {
                            vm.repository.addQuestionBankEntry(
                                QuestionBankEntry(
                                    id = "qb_${UUID.randomUUID().toString().take(8)}",
                                    subject = subject.trim(),
                                    topic = "General",
                                    difficulty = "medium",
                                    prompt = prompt.trim(),
                                    answer = answer.trim(),
                                )
                            )
                            prompt = ""
                            answer = ""
                        }
                    })
                }
            }
            items(snapshot.questionBank, key = { it.id }) { q ->
                PathCard {
                    PathBadge(q.subject, tone = PathPalette.Yellow)
                    Spacer(Modifier.height(4.dp))
                    Text(q.prompt, color = colors.textPrimary, fontWeight = FontWeight.SemiBold)
                    if (q.answer.isNotBlank()) Text("Answer: ${q.answer}", color = colors.textMuted, fontSize = 12.5.sp)
                }
            }
        }
    }
}
