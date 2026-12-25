package com.path.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import com.path.app.domain.model.DailyPlannerTimerEngine
import com.path.app.domain.model.DailyPlannerTimerState
import com.path.app.domain.model.DailyTimerPhase
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PlannerTask
import com.path.app.ui.components.*
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.util.UUID

@Composable
fun DailyPlannerOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    val today = LocalDate.now().toString()
    val timer = snapshot.dailyPlannerTimer

    val todayIncomplete = snapshot.tasks.filter { !it.completed && it.scheduledDate == today }
    val activeTask = timer.activeTaskId
        ?.let { id -> snapshot.tasks.firstOrNull { it.id == id && !it.completed && it.scheduledDate == today } }
        ?: todayIncomplete.firstOrNull()
    val upcomingTasks = snapshot.tasks.filter { !it.completed && it.id != activeTask?.id }
    val completedTasks = snapshot.tasks.filter { it.completed }

    var title by remember { mutableStateOf("") }
    var subject by remember { mutableStateOf("") }
    var selectedHours by remember { mutableIntStateOf(1) }
    var required by remember { mutableStateOf(true) }
    var infoHint by remember { mutableStateOf<String?>(null) }

    BackHandler { vm.closeOverlay() }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = lang.tx("Daily Planner", "المخطط اليومي", "Agenda quotidien"), onBack = vm::closeOverlay)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Task-driven Pomodoro & Active Task panel (exists ONLY inside Daily Planner)
            item {
                DailyPlannerFocusTimerCard(
                    timer = timer,
                    activeTask = activeTask,
                    hasIncompleteToday = todayIncomplete.isNotEmpty(),
                    allTodayDone = timer.dayStarted && todayIncomplete.isEmpty() && snapshot.tasks.any { it.scheduledDate == today },
                    lang = lang,
                    onStartDay = {
                        vm.startPlannerDay()
                        infoHint = null
                    },
                    onTogglePause = { vm.togglePlannerTimerPause() },
                    onReset = {
                        vm.resetPlannerTimer()
                        infoHint = null
                    },
                )
            }

            // Task Creation Card with 1h..4h duration selector (1-hour increments)
            item {
                PathCard(accentBorder = true) {
                    Text(lang.tx("Add Task for Today", "إضافة مهمة لليوم", "Ajouter une tâche"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Spacer(Modifier.height(10.dp))
                    PathTextField(title, { title = it }, lang.tx("Task title", "عنوان المهمة", "Titre"), placeholder = "Review Algebra chapter 4", testTag = "planner_title_input")
                    Spacer(Modifier.height(8.dp))
                    PathTextField(subject, { subject = it }, lang.tx("Subject", "المادة", "Matière"), placeholder = "Math")
                    Spacer(Modifier.height(10.dp))
                    Text(
                        lang.tx("Estimated Duration (1–4 hours)", "المدة المقدرة (1–4 ساعات)", "Durée estimée (1–4 h)"),
                        color = colors.textSecondary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(6.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        DailyPlannerTimerEngine.ALLOWED_TASK_HOURS.forEach { hrs ->
                            val isSelected = selectedHours == hrs
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(if (isSelected) PathPalette.Yellow else colors.surfaceElevated)
                                    .border(
                                        width = 1.dp,
                                        color = if (isSelected) PathPalette.Yellow else colors.border,
                                        shape = RoundedCornerShape(14.dp),
                                    )
                                    .clickable { selectedHours = hrs }
                                    .padding(horizontal = 8.dp, vertical = 10.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "${hrs}h",
                                    color = if (isSelected) PathPalette.Black else colors.textPrimary,
                                    fontFamily = PathThemeTokens.displayFont,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 14.sp,
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    val reqMins = selectedHours * DailyPlannerTimerEngine.FOCUS_DURATION_MINUTES
                    Text(
                        lang.tx(
                            "$selectedHours ${if (selectedHours == 1) "hour" else "hours"} = $selectedHours focus ${if (selectedHours == 1) "session" else "sessions"} (${reqMins}m focus; breaks count toward day time)",
                            "$selectedHours ${if (selectedHours == 1) "ساعة" else "ساعات"} = $selectedHours جلسات تركيز ($reqMins د تركيز؛ الاستراحات تُحتسب ضمن وقت اليوم)",
                            "$selectedHours h = $selectedHours ${if (selectedHours == 1) "session" else "sessions"} (${reqMins} min focus ; pauses comptées dans la journée)",
                        ),
                        color = colors.textMuted,
                        fontSize = 12.sp,
                    )
                    Spacer(Modifier.height(4.dp))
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
                                        durationMinutes = selectedHours * 60,
                                        isRequired = required,
                                        completed = false,
                                        completedAt = null,
                                        focusedSeconds = 0,
                                    )
                                )
                                title = ""
                                subject = ""
                                selectedHours = 1
                            }
                        },
                        testTag = "planner_add_button",
                    )
                }
            }

            infoHint?.let { hint ->
                item {
                    PathCard(accentBorder = true) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.Default.Info, contentDescription = null, tint = PathPalette.Yellow, modifier = Modifier.size(18.dp))
                            Text(hint, color = colors.textSecondary, fontSize = 12.5.sp)
                        }
                    }
                }
            }

            // Upcoming Tasks queue (tasks run in order — unfinished tasks are never skipped)
            if (upcomingTasks.isNotEmpty() || (activeTask != null && !timer.dayStarted)) {
                item {
                    Text(
                        lang.tx("Upcoming Tasks", "المهام القادمة", "Tâches à venir"),
                        color = colors.textPrimary,
                        fontFamily = PathThemeTokens.displayFont,
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp,
                        modifier = Modifier.padding(top = 6.dp, bottom = 2.dp),
                    )
                }
            }

            val queueItems = if (timer.dayStarted) upcomingTasks else snapshot.tasks.filter { !it.completed }
            items(queueItems, key = { it.id }) { task ->
                val isFirstPending = activeTask?.id == task.id
                PlannerTaskRowCard(
                    task = task,
                    badgeText = if (isFirstPending && !timer.dayStarted) {
                        lang.tx("NEXT", "التالية", "SUIV.")
                    } else null,
                    highlightBorder = isFirstPending,
                    lang = lang,
                    onTap = {
                        infoHint = lang.tx(
                            "\"${task.title}\" stays incomplete until its ${DailyPlannerTimerEngine.requiredFocusSessions(task)} focus ${if (DailyPlannerTimerEngine.requiredFocusSessions(task) == 1) "session" else "sessions"} (${DailyPlannerTimerEngine.formatMinutes(DailyPlannerTimerEngine.requiredFocusSeconds(task))}) finish.",
                            "تبقى \"${task.title}\" غير مكتملة حتى تنهي جلسات التركيز المطلوبة.",
                            "\"${task.title}\" reste en cours jusqu'à la fin de son temps de focus.",
                        )
                    },
                    onDelete = { scope.launch { vm.repository.deleteTask(task.id) } },
                )
            }

            // Completed Tasks section
            if (completedTasks.isNotEmpty()) {
                item {
                    Text(
                        lang.tx("Completed Tasks", "المهام المكتملة", "Tâches terminées"),
                        color = colors.textMuted,
                        fontFamily = PathThemeTokens.displayFont,
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp,
                        modifier = Modifier.padding(top = 8.dp, bottom = 2.dp),
                    )
                }
                items(completedTasks, key = { it.id }) { task ->
                    PlannerTaskRowCard(
                        task = task,
                        badgeText = lang.tx("DONE", "مكتملة", "FAIT"),
                        highlightBorder = false,
                        lang = lang,
                        onTap = {},
                        onDelete = { scope.launch { vm.repository.deleteTask(task.id) } },
                    )
                }
            }
        }
    }
}

@Composable
private fun PlannerTaskRowCard(
    task: PlannerTask,
    badgeText: String?,
    highlightBorder: Boolean,
    lang: AppLanguage,
    onTap: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = PathThemeTokens.colors
    val hrs = DailyPlannerTimerEngine.estimatedHours(task)
    val reqSessions = DailyPlannerTimerEngine.requiredFocusSessions(task)
    val doneSessions = DailyPlannerTimerEngine.completedFocusSessionsFor(task)
    val reqSec = DailyPlannerTimerEngine.requiredFocusSeconds(task)
    val remSec = DailyPlannerTimerEngine.remainingFocusSeconds(task)
    val progress = DailyPlannerTimerEngine.taskFocusProgress(task)

    PathCard(
        selected = task.completed,
        accentBorder = highlightBorder && !task.completed,
        onClick = onTap,
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                if (task.completed) Icons.Default.Bolt else Icons.Default.RadioButtonUnchecked,
                contentDescription = if (task.completed) "Completed" else "Pending focus work",
                tint = if (task.completed || highlightBorder) PathPalette.Yellow else colors.textMuted,
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        task.title,
                        color = colors.textPrimary,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (badgeText != null) {
                        PathBadge(
                            text = badgeText,
                            tone = if (task.completed) PathPalette.Yellow else PathPalette.Black,
                            bgColor = if (task.completed) PathPalette.Yellow.copy(alpha = 0.14f) else PathPalette.Yellow,
                        )
                    }
                }
                Text(
                    buildString {
                        append("${hrs}h • $doneSessions/$reqSessions ${lang.tx("sessions", "جلسات", "sessions")}")
                        append(" • ${DailyPlannerTimerEngine.formatFocusedMinutes(task.focusedSeconds)}/${DailyPlannerTimerEngine.formatMinutes(reqSec)}")
                        if (!task.completed) {
                            append(" (${DailyPlannerTimerEngine.formatMinutes(remSec)} ${lang.tx("left", "متبقية", "rest.")})")
                        }
                        if (task.subject.isNotBlank()) append(" • ${task.subject}")
                    },
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )
                if (!task.completed) {
                    PathProgressBar(progress = progress)
                }
            }
            IconButton(onClick = onDelete) {
                Icon(Icons.Default.DeleteOutline, contentDescription = "Delete", tint = colors.textMuted)
            }
        }
    }
}

@Composable
private fun DailyPlannerFocusTimerCard(
    timer: DailyPlannerTimerState,
    activeTask: PlannerTask?,
    hasIncompleteToday: Boolean,
    allTodayDone: Boolean,
    lang: AppLanguage,
    onStartDay: () -> Unit,
    onTogglePause: () -> Unit,
    onReset: () -> Unit,
) {
    val colors = PathThemeTokens.colors
    val phaseLabel = DailyPlannerTimerEngine.phaseLabel(timer.phase, lang)
    val sessionLabel = DailyPlannerTimerEngine.sessionLabel(timer, lang)
    val countdown = DailyPlannerTimerEngine.formatCountdown(timer.remainingSeconds)
    val phaseProgress = DailyPlannerTimerEngine.phaseProgress(timer)

    PathCard(accentBorder = timer.running || timer.dayStarted) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PathBadge(
                text = phaseLabel.uppercase(),
                tone = if (timer.phase == DailyTimerPhase.FOCUS || timer.phase == DailyTimerPhase.LONG_BREAK) PathPalette.Black else colors.textPrimary,
                bgColor = if (timer.phase == DailyTimerPhase.FOCUS || timer.phase == DailyTimerPhase.LONG_BREAK) PathPalette.Yellow else colors.surfaceElevated,
            )
            PathBadge(
                text = "50 / 10 / 60m",
                tone = colors.textSecondary,
                bgColor = colors.surfaceElevated,
            )
        }

        Spacer(Modifier.height(12.dp))

        // Active Task prominent display
        if (allTodayDone) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.surfaceElevated)
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    lang.tx("All tasks completed for today!", "أنهيت جميع مهام اليوم!", "Toutes les tâches sont terminées !"),
                    color = PathPalette.Yellow,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                )
                Text(
                    lang.tx("Add another task to continue your cycle.", "أضف مهمة أخرى لمتابعة الدورة.", "Ajoutez une tâche pour continuer."),
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )
            }
        } else if (activeTask != null) {
            val hrs = DailyPlannerTimerEngine.estimatedHours(activeTask)
            val reqSessions = DailyPlannerTimerEngine.requiredFocusSessions(activeTask)
            val doneSessions = DailyPlannerTimerEngine.completedFocusSessionsFor(activeTask)
            val remSec = DailyPlannerTimerEngine.remainingFocusSeconds(activeTask)
            val reqSec = DailyPlannerTimerEngine.requiredFocusSeconds(activeTask)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.surfaceElevated)
                    .border(1.dp, PathPalette.Yellow.copy(alpha = if (timer.running) 0.65f else 0.25f), RoundedCornerShape(14.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        when {
                            !timer.dayStarted -> lang.tx("FIRST TASK READY", "المهمة الأولى جاهزة", "PREMIÈRE TÂCHE")
                            timer.phase != DailyTimerPhase.FOCUS -> lang.tx("RESUMES AFTER BREAK", "تُستأنف بعد الاستراحة", "REPREND APRÈS PAUSE")
                            else -> lang.tx("ACTIVE TASK", "المهمة النشطة", "TÂCHE ACTIVE")
                        },
                        color = PathPalette.Yellow,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    PathBadge(
                        text = "${hrs}h • $doneSessions/$reqSessions",
                        tone = PathPalette.Yellow,
                    )
                }
                Text(
                    activeTask.title,
                    color = colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        lang.tx(
                            "Focused: ${DailyPlannerTimerEngine.formatFocusedMinutes(activeTask.focusedSeconds)} / ${DailyPlannerTimerEngine.formatMinutes(reqSec)}",
                            "التركيز: ${DailyPlannerTimerEngine.formatFocusedMinutes(activeTask.focusedSeconds)} / ${DailyPlannerTimerEngine.formatMinutes(reqSec)}",
                            "Focus : ${DailyPlannerTimerEngine.formatFocusedMinutes(activeTask.focusedSeconds)} / ${DailyPlannerTimerEngine.formatMinutes(reqSec)}",
                        ),
                        color = colors.textSecondary,
                        fontSize = 12.sp,
                    )
                    Text(
                        lang.tx(
                            "${DailyPlannerTimerEngine.formatMinutes(remSec)} left",
                            "متبقية: ${DailyPlannerTimerEngine.formatMinutes(remSec)}",
                            "${DailyPlannerTimerEngine.formatMinutes(remSec)} rest.",
                        ),
                        color = PathPalette.Yellow,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                PathProgressBar(progress = DailyPlannerTimerEngine.taskFocusProgress(activeTask))
            }
        } else {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.surfaceElevated)
                    .padding(12.dp),
            ) {
                Text(
                    lang.tx(
                        "Add your tasks for today first to start your day.",
                        "أضف مهامك لليوم أولاً لتبدأ يومك.",
                        "Ajoutez vos tâches du jour pour commencer.",
                    ),
                    color = colors.textSecondary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        Spacer(Modifier.height(14.dp))

        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = countdown,
                color = PathPalette.Yellow,
                fontFamily = PathThemeTokens.displayFont,
                fontWeight = FontWeight.Black,
                fontSize = 48.sp,
            )
            Text(
                text = sessionLabel,
                color = colors.textPrimary,
                fontWeight = FontWeight.SemiBold,
                fontSize = 13.5.sp,
            )
            if (timer.dayStarted || timer.totalElapsedDaySeconds > 0) {
                Text(
                    lang.tx(
                        "Day elapsed: ${DailyPlannerTimerEngine.formatElapsedTime(timer.totalElapsedDaySeconds)} (Focus ${DailyPlannerTimerEngine.formatMinutes(timer.totalFocusSeconds)} · Break ${DailyPlannerTimerEngine.formatMinutes(timer.totalBreakSeconds)})",
                        "وقت اليوم المنقضي: ${DailyPlannerTimerEngine.formatElapsedTime(timer.totalElapsedDaySeconds)} (تركيز ${DailyPlannerTimerEngine.formatMinutes(timer.totalFocusSeconds)} · استراحة ${DailyPlannerTimerEngine.formatMinutes(timer.totalBreakSeconds)})",
                        "Temps du jour : ${DailyPlannerTimerEngine.formatElapsedTime(timer.totalElapsedDaySeconds)} (Focus ${DailyPlannerTimerEngine.formatMinutes(timer.totalFocusSeconds)} · Pause ${DailyPlannerTimerEngine.formatMinutes(timer.totalBreakSeconds)})",
                    ),
                    color = colors.textSecondary,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
            if (timer.phase != DailyTimerPhase.FOCUS) {
                Text(
                    lang.tx(
                        "Break counts toward total elapsed day time, not task focus. Next focus session starts automatically.",
                        "الاستراحة تُحتسب ضمن إجمالي وقت اليوم لا ضمن تركيز المهمة. تبدأ جلسة التركيز التالية تلقائياً.",
                        "La pause compte dans le temps du jour, pas dans le focus. La session suivante démarre automatiquement.",
                    ),
                    color = colors.textMuted,
                    fontSize = 11.5.sp,
                )
            }
            if (timer.completedCycles > 0) {
                Text(
                    lang.tx(
                        "Completed cycles: ${timer.completedCycles}",
                        "الدورات المكتملة: ${timer.completedCycles}",
                        "Cycles terminés : ${timer.completedCycles}",
                    ),
                    color = colors.textMuted,
                    fontSize = 11.5.sp,
                )
            }
        }

        Spacer(Modifier.height(12.dp))

        // 4-session Pomodoro cycle indicator + 60m long break marker
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            for (s in 1..DailyPlannerTimerEngine.SESSIONS_BEFORE_LONG_BREAK) {
                val isCompleted = when (timer.phase) {
                    DailyTimerPhase.LONG_BREAK -> true
                    DailyTimerPhase.SHORT_BREAK -> s <= timer.sessionNumber
                    DailyTimerPhase.FOCUS -> s < timer.sessionNumber
                }
                val isCurrent = timer.phase == DailyTimerPhase.FOCUS && s == timer.sessionNumber
                Box(
                    modifier = Modifier
                        .size(14.dp)
                        .clip(CircleShape)
                        .background(
                            when {
                                isCompleted -> PathPalette.Yellow
                                isCurrent -> PathPalette.Yellow.copy(alpha = 0.25f)
                                else -> colors.surfaceElevated
                            }
                        )
                        .border(
                            width = if (isCurrent) 2.dp else 1.dp,
                            color = if (isCompleted || isCurrent) PathPalette.Yellow else colors.border,
                            shape = CircleShape,
                        ),
                )
                if (s < DailyPlannerTimerEngine.SESSIONS_BEFORE_LONG_BREAK) {
                    Spacer(Modifier.width(8.dp))
                }
            }
            Spacer(Modifier.width(12.dp))
            PathBadge(
                text = lang.tx("Long Break 60m", "استراحة 60 د", "Pause 60m"),
                tone = if (timer.phase == DailyTimerPhase.LONG_BREAK) PathPalette.Black else colors.textMuted,
                bgColor = if (timer.phase == DailyTimerPhase.LONG_BREAK) PathPalette.Yellow else colors.surfaceElevated,
            )
        }

        Spacer(Modifier.height(12.dp))
        PathProgressBar(progress = phaseProgress)
        Spacer(Modifier.height(12.dp))

        if (!timer.dayStarted) {
            PathPrimaryButton(
                text = lang.tx("Start My Day", "ابدأ يومي", "Démarrer ma journée"),
                enabled = hasIncompleteToday,
                onClick = onStartDay,
                icon = Icons.Default.PlayArrow,
                testTag = "planner_start_day_button",
            )
        } else if (allTodayDone && !timer.running) {
            PathSecondaryButton(
                text = lang.tx("Reset Day Cycle", "إعادة دورة اليوم", "Réinitialiser"),
                onClick = onReset,
                icon = Icons.Default.Refresh,
                testTag = "planner_timer_reset_button",
            )
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                PathPrimaryButton(
                    text = if (timer.running) {
                        lang.tx("Pause", "إيقاف مؤقت", "Pause")
                    } else {
                        lang.tx("Resume", "استئناف", "Reprendre")
                    },
                    onClick = onTogglePause,
                    icon = if (timer.running) Icons.Default.Pause else Icons.Default.PlayArrow,
                    modifier = Modifier.weight(1f),
                    testTag = "planner_timer_toggle_button",
                )
                PathSecondaryButton(
                    text = lang.tx("Reset", "إعادة", "Réinit."),
                    onClick = onReset,
                    icon = Icons.Default.Refresh,
                    modifier = Modifier.width(120.dp),
                    testTag = "planner_timer_reset_button",
                )
            }
        }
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
