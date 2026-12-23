package com.path.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import com.path.app.ui.components.*
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.util.UUID

@Composable
fun DailyPlannerOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    val today = LocalDate.now().toString()
    var title by remember { mutableStateOf("") }
    var subject by remember { mutableStateOf("") }
    var duration by remember { mutableStateOf("30") }
    var required by remember { mutableStateOf(true) }

    BackHandler { vm.closeOverlay() }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = lang.tx("Daily Planner", "المخطط اليومي", "Agenda quotidien"), onBack = vm::closeOverlay)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item {
                PathCard(accentBorder = true) {
                    Text(lang.tx("Add Task for Today", "إضافة مهمة لليوم", "Ajouter une tâche"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Spacer(Modifier.height(10.dp))
                    PathTextField(title, { title = it }, lang.tx("Task title", "عنوان المهمة", "Titre"), placeholder = "Review Algebra chapter 4", testTag = "planner_title_input")
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PathTextField(subject, { subject = it }, lang.tx("Subject", "المادة", "Matière"), placeholder = "Math", modifier = Modifier.weight(1f))
                        PathTextField(duration, { duration = it.filter(Char::isDigit) }, lang.tx("Mins", "دقيقة", "Min"), placeholder = "30", modifier = Modifier.width(96.dp))
                    }
                    PathSettingSwitchRow(
                        title = lang.tx("Required task", "مهمة أساسية", "Tâche requise"),
                        subtitle = lang.tx("Counts toward Daily Charge & Challenges.", "تُحتسب ضمن الشحنة اليومية والتحديات.", "Compte pour les défis."),
                        checked = required,
                        onCheckedChange = { required = it },
                    )
                    PathPrimaryButton(
                        text = lang.tx("Add Task", "إضافة", "Ajouter"),
                        enabled = title.isNotBlank(),
                        onClick = {
                            scope.launch {
                                vm.repository.upsertTask(
                                    PlannerTask(
                                        id = "tsk_${UUID.randomUUID().toString().take(8)}",
                                        userId = snapshot.currentUser?.id ?: "local",
                                        title = title.trim(),
                                        subject = subject.trim(),
                                        scheduledDate = today,
                                        durationMinutes = duration.toIntOrNull()?.coerceIn(5, 480) ?: 30,
                                        isRequired = required,
                                    )
                                )
                                title = ""
                                subject = ""
                            }
                        },
                        testTag = "planner_add_button",
                    )
                }
            }
            items(snapshot.tasks, key = { it.id }) { task ->
                PathCard(selected = task.completed, onClick = { vm.toggleTask(task.id) }) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Icon(
                            if (task.completed) Icons.Default.Bolt else Icons.Default.RadioButtonUnchecked,
                            contentDescription = null,
                            tint = if (task.completed) PathPalette.Yellow else colors.textMuted,
                        )
                        Column(Modifier.weight(1f)) {
                            Text(task.title, color = colors.textPrimary, fontWeight = FontWeight.SemiBold)
                            Text("${task.scheduledDate} • ${task.durationMinutes}m${if (task.subject.isNotBlank()) " • ${task.subject}" else ""}", color = colors.textMuted, fontSize = 12.sp)
                        }
                        IconButton(onClick = { scope.launch { vm.repository.deleteTask(task.id) } }) {
                            Icon(Icons.Default.DeleteOutline, contentDescription = "Delete", tint = colors.textMuted)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun FocusTimerOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    var subject by remember { mutableStateOf("Deep Study") }
    var minutes by remember { mutableIntStateOf(snapshot.settings.focusTimerMinutes.coerceIn(5, 90)) }
    var secondsLeft by remember { mutableIntStateOf(minutes * 60) }
    var running by remember { mutableStateOf(false) }

    LaunchedEffect(running) {
        while (running && secondsLeft > 0) {
            delay(1000L)
            secondsLeft -= 1
            if (secondsLeft == 0) {
                running = false
                vm.repository.recordFocusSession(subject, minutes, minutes, completed = true)
            }
        }
    }

    BackHandler { vm.closeOverlay() }

    Column(
        modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding().padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PathTopBar(title = lang.tx("PATH Focus Timer", "مؤقت التركيز", "Minuteur Focus"), onBack = vm::closeOverlay)
        Spacer(Modifier.height(24.dp))
        Box(
            modifier = Modifier
                .size(220.dp)
                .clip(CircleShape)
                .background(colors.surface),
            contentAlignment = Alignment.Center,
        ) {
            val mm = secondsLeft / 60
            val ss = secondsLeft % 60
            Text(
                text = "%02d:%02d".format(mm, ss),
                color = PathPalette.Yellow,
                fontFamily = PathThemeTokens.displayFont,
                fontWeight = FontWeight.Black,
                fontSize = 52.sp,
            )
        }
        Spacer(Modifier.height(24.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            listOf(15, 25, 45, 60).forEach { preset ->
                PathBadge(
                    text = "${preset}m",
                    tone = if (minutes == preset) PathPalette.Black else colors.textPrimary,
                    bgColor = if (minutes == preset) PathPalette.Yellow else colors.surfaceElevated,
                    modifier = Modifier.clickable {
                        running = false
                        minutes = preset
                        secondsLeft = preset * 60
                    },
                )
            }
        }
        Spacer(Modifier.height(20.dp))
        PathTextField(subject, { subject = it }, lang.tx("Focus Subject", "المادة", "Sujet"), placeholder = "Physics Chapter 3")
        Spacer(Modifier.height(20.dp))
        PathPrimaryButton(
            text = if (running) lang.tx("Pause", "إيقاف مؤقت", "Pause") else lang.tx("Start Focus", "ابدأ التركيز", "Démarrer"),
            onClick = { running = !running },
            testTag = "focus_toggle_button",
        )
        Spacer(Modifier.height(10.dp))
        PathSecondaryButton(
            text = lang.tx("Complete & Save Session", "إنهاء وحفظ الجلسة", "Enregistrer"),
            onClick = {
                val elapsed = ((minutes * 60 - secondsLeft) / 60).coerceAtLeast(1)
                running = false
                scope.launch {
                    vm.repository.recordFocusSession(subject, minutes, elapsed, completed = true)
                    secondsLeft = minutes * 60
                }
            },
        )
    }
}

@Composable
fun StudyPlanOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf("") }
    var examDate by remember { mutableStateOf(LocalDate.now().plusDays(14).toString()) }
    var subjectsRaw by remember { mutableStateOf("Math, Physics, Chemistry") }

    BackHandler { vm.closeOverlay() }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = lang.tx("Study Plan Wizard", "خطة الدراسة الذكية", "Plan d'étude"), onBack = vm::closeOverlay)
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                PathCard(accentBorder = true) {
                    PathTextField(title, { title = it }, lang.tx("Plan Title", "اسم الخطة", "Titre"), placeholder = "Midterm Prep")
                    Spacer(Modifier.height(8.dp))
                    PathTextField(examDate, { examDate = it }, lang.tx("Target Exam Date", "تاريخ الامتحان", "Date examen"))
                    Spacer(Modifier.height(8.dp))
                    PathTextField(subjectsRaw, { subjectsRaw = it }, lang.tx("Subjects (comma-separated)", "المواد (مفصولة بفاصلة)", "Matières"))
                    Spacer(Modifier.height(12.dp))
                    PathPrimaryButton(
                        text = lang.tx("Generate Study Plan", "إنشاء الخطة", "Générer"),
                        enabled = title.isNotBlank() && subjectsRaw.isNotBlank(),
                        onClick = {
                            val list = subjectsRaw.split(",").map { it.trim() }.filter { it.isNotBlank() }
                            scope.launch {
                                vm.repository.createStudyPlan(title, examDate, list, snapshot.settings.dailyGoalMinutes)
                                title = ""
                            }
                        },
                    )
                }
            }
            items(snapshot.studyPlans, key = { it.id }) { plan ->
                PathCard {
                    Text(plan.title, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    Text("${plan.examDate} • ${plan.subjects.joinToString(", ")}", color = colors.textMuted, fontSize = 12.sp)
                    Spacer(Modifier.height(8.dp))
                    plan.items.forEach { item ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { scope.launch { vm.repository.toggleStudyPlanItem(plan.id, item.id) } }
                                .padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            PathCheckCircle(checked = item.completed)
                            Column {
                                Text("${item.subject} — ${item.topic}", color = colors.textPrimary, fontSize = 13.5.sp)
                                Text("${item.scheduledDate} • ${item.durationMinutes}m", color = colors.textMuted, fontSize = 11.5.sp)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun PathFullChargeOverlay(lang: AppLanguage, onDismiss: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.9f))
            .clickable(onClick = onDismiss)
            .padding(28.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(18.dp)) {
            Box(modifier = Modifier.size(200.dp), contentAlignment = Alignment.Center) {
                PathElectricArcs(modifier = Modifier.size(200.dp), surge = true)
                PathIcon(size = 132.dp, transparent = true)
            }
            Text(
                lang.tx("100% DAILY CHARGE", "شحنة اليوم 100%", "CHARGE QUOTIDIENNE 100%"),
                color = PathPalette.Yellow,
                fontFamily = PathThemeTokens.displayFont,
                fontWeight = FontWeight.Black,
                fontSize = 26.sp,
            )
            Text(
                lang.tx("Every required task completed today. Tap anywhere to continue.", "أنهيت جميع مهامك الأساسية اليوم! اضغط للمتابعة.", "Toutes les tâches requises sont terminées."),
                color = Color.White,
                fontSize = 14.sp,
            )
        }
    }
}
