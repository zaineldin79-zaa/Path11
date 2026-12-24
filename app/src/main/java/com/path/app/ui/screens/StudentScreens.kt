package com.path.app.ui.screens

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.R
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.scoring.PathScoringEngine
import com.path.app.ui.components.*
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.state.SubOverlay
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.launch
import java.time.LocalDate

@Composable
fun StudentHomeScreen(
    snapshot: PathAppSnapshot,
    vm: PathViewModel,
) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val user = snapshot.currentUser
    val today = LocalDate.now().toString()
    val todayTasks = snapshot.tasks.filter { it.scheduledDate == today }
    val reqTasks = todayTasks.filter { it.isRequired }
    val completedReq = reqTasks.count { it.completed }
    val chargeProgress = if (reqTasks.isEmpty()) 0f else completedReq.toFloat() / reqTasks.size.toFloat()
    val unreadNotifs = snapshot.notifications.count { !it.read }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(bottom = 110.dp),
    ) {
        // Original PATH Mountain Summit Hero Banner dissolving seamlessly into #080808
        item {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(265.dp),
            ) {
                Image(
                    painter = painterResource(id = R.drawable.path_mountain_summit),
                    contentDescription = "PATH mountain summit",
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(
                            Brush.verticalGradient(
                                colors = listOf(
                                    colors.background.copy(alpha = 0.55f),
                                    Color.Transparent,
                                    colors.background.copy(alpha = 0.85f),
                                    colors.background,
                                )
                            )
                        ),
                )
                // Top action header over mountain
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .statusBarsPadding()
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    PathLockup(iconSize = 28.dp, fontSize = 16.sp)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = { vm.openOverlay(SubOverlay.SEARCH) }, modifier = Modifier.testTag("home_search_button")) {
                            Icon(Icons.Default.Search, contentDescription = "Search", tint = Color.White)
                        }
                        IconButton(onClick = { vm.openOverlay(SubOverlay.NOTIFICATIONS) }, modifier = Modifier.testTag("home_notifications_button")) {
                            Box {
                                Icon(Icons.Default.Notifications, contentDescription = "Notifications", tint = Color.White)
                                if (unreadNotifs > 0) {
                                    Box(
                                        modifier = Modifier
                                            .size(9.dp)
                                            .align(Alignment.TopEnd)
                                            .clip(CircleShape)
                                            .background(PathPalette.Yellow),
                                    )
                                }
                            }
                        }
                    }
                }

                // Bottom hero greeting & stats
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(horizontal = 18.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = lang.tx(
                            "Welcome back, ${user?.fullName?.ifBlank { user.username } ?: "Climber"}",
                            "أهلاً بعودتك، ${user?.fullName?.ifBlank { user.username } ?: "بطل PATH"}",
                            "Bon retour, ${user?.fullName?.ifBlank { user.username } ?: ""}",
                        ),
                        color = Color.White,
                        fontFamily = PathThemeTokens.displayFont,
                        fontWeight = FontWeight.Black,
                        fontSize = 24.sp,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PathBadge("⚡ ${user?.pathPoints ?: 0.0} pts", tone = PathPalette.Yellow, bgColor = PathPalette.Black.copy(alpha = 0.72f))
                        PathBadge("🔥 ${user?.streakDays ?: 0}d streak", tone = Color.White, bgColor = PathPalette.Black.copy(alpha = 0.72f))
                    }
                }
            }
        }

        // Daily Charge Progress Card
        item {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                PathCard(accentBorder = chargeProgress >= 1f) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column {
                            Text(lang.tx("Daily Charge", "الشحنة اليومية", "Charge quotidienne"), color = colors.textMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                "${(chargeProgress * 100).toInt()}%",
                                color = if (chargeProgress >= 1f) PathPalette.Yellow else colors.textPrimary,
                                fontFamily = PathThemeTokens.displayFont,
                                fontWeight = FontWeight.Black,
                                fontSize = 28.sp,
                            )
                        }
                        Text(
                            "$completedReq / ${reqTasks.size} ${lang.tx("required", "أساسية", "requises")}",
                            color = colors.textSecondary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                    Spacer(Modifier.height(10.dp))
                    PathProgressBar(progress = chargeProgress)
                }
            }
        }

        // Quick Action Tiles
        item {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val actions: List<Triple<String, ImageVector, () -> Unit>> = listOf(
                    Triple(lang.tx("Planner", "المخطط", "Agenda"), Icons.Default.Checklist) { vm.openOverlay(SubOverlay.PLANNER) },
                    Triple(lang.tx("Study Plan", "خطة الدراسة", "Plan d'étude"), Icons.Default.AutoAwesome) { vm.openOverlay(SubOverlay.STUDY_PLAN) },
                    Triple(lang.tx("Classrooms", "الفصول", "Classes"), Icons.Default.School) { vm.openOverlay(SubOverlay.CLASSROOMS) },
                    Triple(lang.tx("Challenges", "التحديات", "Défis"), Icons.Default.EmojiEvents) { vm.openOverlay(SubOverlay.CHALLENGES) },
                    Triple(lang.tx("Scan", "مسح", "Scanner"), Icons.Default.DocumentScanner) { vm.openOverlay(SubOverlay.SCANNER) },
                    Triple(lang.tx("Achievements", "الإنجازات", "Succès"), Icons.Default.WorkspacePremium) { vm.openOverlay(SubOverlay.ACHIEVEMENTS) },
                )
                items(actions) { (label, icon, onClick) ->
                    Column(
                        modifier = Modifier
                            .width(96.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .background(colors.surface)
                            .border(1.dp, colors.border, RoundedCornerShape(18.dp))
                            .clickable(onClick = onClick)
                            .padding(vertical = 14.dp, horizontal = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(PathPalette.Yellow.copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(icon, contentDescription = label, tint = colors.primaryText, modifier = Modifier.size(20.dp))
                        }
                        Text(label, color = colors.textPrimary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                }
            }
        }

        // Today's Tasks section
        item {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    lang.tx("Today's Checklist", "قائمة اليوم", "Tâches du jour"),
                    color = colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp,
                )
                Text(
                    lang.tx("Open Planner", "فتح المخطط", "Voir tout"),
                    color = colors.primaryText,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clickable { vm.openOverlay(SubOverlay.PLANNER) }.padding(6.dp),
                )
            }
        }

        if (todayTasks.isEmpty()) {
            item {
                Column(modifier = Modifier.padding(horizontal = 16.dp)) {
                    PathCard(onClick = { vm.openOverlay(SubOverlay.PLANNER) }) {
                        Text(
                            lang.tx("No tasks planned for today yet.", "لا توجد مهام مخططة لليوم بعد.", "Aucune tâche prévue."),
                            color = colors.textPrimary,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 15.sp,
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            lang.tx("Tap to add required study tasks and start charging your daily streak.", "اضغط لإضافة مهامك اليومية وبدء شحن سلسلتك.", "Touchez pour ajouter vos tâches."),
                            color = colors.textMuted,
                            fontSize = 13.sp,
                        )
                    }
                }
            }
        } else {
            items(todayTasks, key = { it.id }) { task ->
                Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 5.dp)) {
                    PathCard(
                        selected = task.completed,
                        accentBorder = !task.completed && snapshot.dailyPlannerTimer.activeTaskId == task.id,
                        onClick = { vm.openOverlay(SubOverlay.PLANNER) },
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(30.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(if (task.completed) PathPalette.Yellow else colors.surfaceElevated),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    imageVector = if (task.completed) Icons.Default.Bolt else Icons.Default.RadioButtonUnchecked,
                                    contentDescription = if (task.completed) "Completed" else "Pending",
                                    tint = if (task.completed) PathPalette.Black else colors.textMuted,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(task.title, color = colors.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp)
                                val reqSec = com.path.app.domain.model.DailyPlannerTimerEngine.requiredFocusSeconds(task)
                                val hrs = com.path.app.domain.model.DailyPlannerTimerEngine.estimatedHours(task)
                                val meta = listOfNotNull(
                                    task.subject.ifBlank { null },
                                    "${hrs}h (${com.path.app.domain.model.DailyPlannerTimerEngine.formatFocusedMinutes(task.focusedSeconds)}/${com.path.app.domain.model.DailyPlannerTimerEngine.formatMinutes(reqSec)})",
                                    if (task.isRequired) lang.tx("Required", "أساسية", "Requise") else null,
                                ).joinToString(" • ")
                                Text(meta, color = colors.textMuted, fontSize = 12.sp)
                            }
                        }
                    }
                }
            }
        }

        // Released SmartMark Results (read-only for Students!)
        val myReleased = snapshot.smartMarkAssignments.flatMap { a ->
            a.submissions.filter { it.status == com.path.app.domain.model.SmartMarkSubmissionStatus.RELEASED }
                .map { a to it }
        }
        if (myReleased.isNotEmpty()) {
            item {
                Text(
                    lang.tx("Released SmartMark Results", "نتائج SmartMark المعتمدة", "Résultats SmartMark"),
                    color = colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                )
            }
            items(myReleased) { (assignment, sub) ->
                Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    PathCard(accentBorder = true) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(assignment.title, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                            PathBadge("${sub.finalTotalMarks ?: 0.0} / ${assignment.totalMarks}", tone = PathPalette.Yellow)
                        }
                        if (sub.teacherNote.isNotBlank()) {
                            Spacer(Modifier.height(4.dp))
                            Text(sub.teacherNote, color = colors.textMuted, fontSize = 12.5.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun InsightsScreen(
    snapshot: PathAppSnapshot,
    vm: PathViewModel,
) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val totalFocus = snapshot.focusSessions.sumOf { it.completedMinutes }
    val avgComp = if (snapshot.history.isEmpty()) 0.0 else snapshot.history.map { it.completionPercent }.average()

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 110.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(lang.tx("Insights & Analytics", "الإحصاءات والتحليلات", "Analyses"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 24.sp)
            Text(lang.tx("Your study momentum, consistency, and smart revision cues.", "تتبع وتيرة دراستك وثباتك.", "Votre régularité et vos révisions."), color = colors.textMuted, fontSize = 13.5.sp)
        }
        item {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PathCard(modifier = Modifier.weight(1f), accentBorder = true) {
                    Text(lang.tx("Focus Time", "وقت التركيز", "Concentration"), color = colors.textMuted, fontSize = 12.sp)
                    Text(PathScoringEngine.formatMinutes(totalFocus), color = PathPalette.Yellow, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 24.sp)
                }
                PathCard(modifier = Modifier.weight(1f)) {
                    Text(lang.tx("Avg Completion", "متوسط الإنجاز", "Moyenne"), color = colors.textMuted, fontSize = 12.sp)
                    Text("${avgComp.toInt()}%", color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 24.sp)
                }
            }
        }
        item {
            PathCard {
                Text(lang.tx("28-Day Study Activity Heatmap", "خريطة الالتزام لآخر 28 يوماً", "Activité 28 jours"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.height(10.dp))
                val today = LocalDate.now()
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (week in 0 until 4) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            for (day in 0 until 7) {
                                val offset = (27 - (week * 7 + day)).toLong()
                                val d = today.minusDays(offset).toString()
                                val pct = snapshot.history.firstOrNull { it.date == d }?.completionPercent ?: 0.0
                                val cellColor = when {
                                    pct >= 100.0 -> PathPalette.Yellow
                                    pct >= 50.0 -> PathPalette.Yellow.copy(alpha = 0.55f)
                                    pct > 0.0 -> PathPalette.Yellow.copy(alpha = 0.25f)
                                    else -> colors.surfaceElevated
                                }
                                Box(modifier = Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(cellColor))
                            }
                        }
                    }
                }
            }
        }
        item {
            PathCard(accentBorder = true) {
                Text(lang.tx("7-Day Focus Trend", "اتجاه التركيز لآخر 7 أيام", "Tendance concentration 7 jours"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.height(10.dp))
                val trend = snapshot.history.take(7).reversed().map { it.focusMinutes.toFloat() }
                androidx.compose.foundation.Canvas(modifier = Modifier.fillMaxWidth().height(84.dp)) {
                    val data = if (trend.isEmpty()) listOf(0f, 0f, 0f, 0f, 0f, 0f, 0f) else trend
                    val maxVal = (data.maxOrNull() ?: 1f).coerceAtLeast(30f)
                    val barW = size.width / (data.size * 1.7f)
                    val step = size.width / data.size
                    data.forEachIndexed { idx, value ->
                        val h = (value / maxVal).coerceIn(0.05f, 1f) * size.height
                        drawRoundRect(
                            color = if (value > 0f) PathPalette.Yellow else PathPalette.Yellow.copy(alpha = 0.16f),
                            topLeft = androidx.compose.ui.geometry.Offset(idx * step + (step - barW) / 2f, size.height - h),
                            size = androidx.compose.ui.geometry.Size(barW, h),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(7f, 7f),
                        )
                    }
                }
            }
        }
        if (snapshot.revisionRecommendations.isNotEmpty()) {
            item {
                PathCard {
                    Text(lang.tx("Smart Revision Recommendations", "توصيات المراجعة الذكية", "Révisions recommandées"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Spacer(Modifier.height(6.dp))
                    snapshot.revisionRecommendations.forEach { rec ->
                        val scope = androidx.compose.runtime.rememberCoroutineScope()
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable { scope.launch { vm.repository.toggleRevisionRecommendation(rec.id) } }.padding(vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text("${rec.subject}: ${rec.topic}", color = colors.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
                                Text(rec.reason, color = colors.textMuted, fontSize = 11.5.sp)
                            }
                            PathBadge(if (rec.completed) "DONE" else "${rec.estimatedMinutes}m", tone = if (rec.completed) colors.success else PathPalette.Yellow)
                        }
                    }
                }
            }
        }
        item {
            PathCard {
                Text(lang.tx("AutoPoints Ledger", "سجل نقاط PATH", "Points PATH"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.height(6.dp))
                Text(
                    lang.tx("Formula: (Marks Earned / Total Marks) × 100 (+10 first submission bonus).", "المعادلة: (الدرجة / الإجمالي) × 100 (+10 مكافأة أول تسليم).", "Formule : (Note / Total) × 100 (+10 bonus)."),
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )
                Spacer(Modifier.height(8.dp))
                if (snapshot.pointLedger.isEmpty()) {
                    Text(lang.tx("No graded submissions recorded yet.", "لا توجد درجات مسجلة بعد.", "Aucune note enregistrée."), color = colors.textMuted, fontSize = 13.sp)
                } else {
                    snapshot.pointLedger.take(6).forEach { entry ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(entry.reason, color = colors.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                                Text("${entry.marksEarned}/${entry.totalMarks}${if (entry.bonusPoints > 0) " • +${entry.bonusPoints} bonus" else ""}", color = colors.textMuted, fontSize = 11.5.sp)
                            }
                            PathBadge("+${entry.finalPoints} pts", tone = PathPalette.Yellow)
                        }
                    }
                }
            }
        }
        item {
            PathCard(onClick = { vm.openOverlay(SubOverlay.ACHIEVEMENTS) }) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column {
                        Text(lang.tx("Achievements", "الإنجازات", "Succès"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        Text("${snapshot.achievements.count { it.unlocked }} / ${snapshot.achievements.size} unlocked", color = colors.textMuted, fontSize = 12.5.sp)
                    }
                    Icon(Icons.Default.ChevronRight, contentDescription = null, tint = colors.textMuted)
                }
            }
        }
    }
}
