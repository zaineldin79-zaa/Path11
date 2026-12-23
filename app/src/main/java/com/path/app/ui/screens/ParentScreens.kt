package com.path.app.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.SmartMarkSubmissionStatus
import com.path.app.domain.repository.PathResult
import com.path.app.domain.scoring.PathScoringEngine
import com.path.app.ui.components.*
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.launch

@Composable
fun ParentHomeScreen(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val unreadAlerts = snapshot.parentLowMarkAlerts.count { !it.acknowledged }
    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            PathLockup(iconSize = 26.dp, fontSize = 15.sp)
            Spacer(Modifier.height(10.dp))
            Text(lang.tx("Parent Overview", "ملخص ولي الأمر", "Aperçu parent"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 26.sp)
            Text(lang.tx("Read-only visibility into your child's released marks, streaks & alerts.", "متابعة آمنة للنتائج المعتمدة والتنبيهات فقط.", "Suivi en lecture seule."), color = colors.textMuted, fontSize = 13.5.sp)
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PathCard(modifier = Modifier.weight(1f), accentBorder = true) {
                    Text(lang.tx("Linked Children", "الأبناء المرتبطون", "Enfants liés"), color = colors.textMuted, fontSize = 12.sp)
                    Text("${snapshot.parentLinks.size}", color = PathPalette.Yellow, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 28.sp)
                }
                PathCard(modifier = Modifier.weight(1f)) {
                    Text(lang.tx("Low-Mark Alerts", "تنبيهات الدرجات", "Alertes < 50%"), color = colors.textMuted, fontSize = 12.sp)
                    Text("$unreadAlerts", color = if (unreadAlerts > 0) colors.errorText else colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 28.sp)
                }
            }
        }
        if (snapshot.parentTopThreeAchievements.isNotEmpty()) {
            item {
                PathCard(selected = true) {
                    Text("🏆 ${lang.tx("Top-3 Classroom Achievements", "إنجازات المراكز الثلاثة الأولى", "Top 3 en classe")}", color = PathPalette.Yellow, fontWeight = FontWeight.Bold)
                    snapshot.parentTopThreeAchievements.take(4).forEach { ach ->
                        Text("#${ach.rank} • ${ach.studentName} in ${ach.classroomName} (${ach.points} pts)", color = colors.textPrimary, fontSize = 12.5.sp)
                    }
                }
            }
        }
        item {
            PathCard {
                Text(lang.tx("SmartMark Protection", "حماية SmartMark", "Protection SmartMark"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                Text(
                    lang.tx("Parents can view released SmartMark results and receive alerts under 50%, but cannot operate or edit grading.", "يمكن لولي الأمر الاطلاع على النتائج المعتمدة وتنبيهات أقل من 50% دون صلاحية التعديل.", "Lecture seule pour les résultats publiés."),
                    color = colors.textMuted,
                    fontSize = 12.5.sp,
                )
            }
        }
    }
}

@Composable
fun ParentChildrenScreen(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    var studentUsername by remember { mutableStateOf("") }
    var inviteMsg by remember { mutableStateOf<String?>(null) }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(lang.tx("My Children", "أبنائي", "Mes enfants"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 24.sp)
        }
        item {
            PathCard(accentBorder = true) {
                Text(lang.tx("Connect a Child (24h Invite)", "ربط حساب ابن (صلاحية 24 ساعة)", "Connecter un enfant"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                PathTextField(studentUsername, { studentUsername = it }, lang.tx("Student Username", "اسم مستخدم الطالب", "Identifiant élève"), placeholder = "student_username")
                Spacer(Modifier.height(8.dp))
                PathPrimaryButton(
                    text = lang.tx("Generate 24h Invite Code", "إنشاء كود الربط", "Générer le code"),
                    enabled = studentUsername.length >= 3,
                    onClick = {
                        scope.launch {
                            when (val r = vm.repository.createParentInvite(studentUsername)) {
                                is PathResult.Success -> { inviteMsg = "Invite Code: ${r.value.code} (expires in 24h, requires student approval)."; studentUsername = "" }
                                is PathResult.Error -> inviteMsg = r.message
                            }
                        }
                    },
                )
                inviteMsg?.let { Spacer(Modifier.height(6.dp)); Text(it, color = PathPalette.Yellow, fontSize = 12.5.sp) }
            }
        }
        items(snapshot.parentLinks, key = { it.id }) { child ->
            PathCard {
                Text(child.studentName, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Text("@${child.studentUsername} • ${child.pathPoints} pts • ${child.streakDays}d streak", color = colors.textMuted, fontSize = 12.5.sp)
                Text("Weekly Focus: ${PathScoringEngine.formatMinutes(child.weeklyFocusMinutes)}", color = PathPalette.Yellow, fontSize = 12.5.sp)
                Spacer(Modifier.height(8.dp))
                PathSecondaryButton(lang.tx("Revoke Link", "إلغاء الربط", "Révoquer"), onClick = {
                    scope.launch { vm.repository.revokeParentLink(child.id) }
                })
            }
        }
        if (snapshot.parentConnectionAudit.isNotEmpty()) {
            item {
                PathCard {
                    Text(lang.tx("Connection Audit Log", "سجل تدقيق الربط", "Journal de connexion"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    snapshot.parentConnectionAudit.take(5).forEach { a ->
                        Text("• ${a.action}: ${a.studentId} — ${a.note}", color = colors.textMuted, fontSize = 11.5.sp)
                    }
                }
            }
        }
    }
}

@Composable
fun ParentProgressScreen(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    val released = snapshot.smartMarkAssignments.flatMap { a ->
        a.submissions.filter { it.status == SmartMarkSubmissionStatus.RELEASED }.map { a to it }
    }
    var statusMsg by remember { mutableStateOf<String?>(null) }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(lang.tx("Progress & Weekly Report", "التقدم والتقرير الأسبوعي", "Progrès hebdomadaire"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 24.sp)
        }
        item {
            PathCard(accentBorder = true) {
                Text(lang.tx("Weekly Completion Chart", "مخطط الإنجاز الأسبوعي", "Graphique hebdomadaire"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(10.dp))
                val points = snapshot.history.take(7).reversed().map { it.completionPercent.toFloat() }
                Canvas(modifier = Modifier.fillMaxWidth().height(92.dp)) {
                    val data = if (points.isEmpty()) listOf(0f, 0f, 0f, 0f, 0f, 0f, 0f) else points
                    val barW = size.width / (data.size * 1.6f)
                    val step = size.width / data.size
                    data.forEachIndexed { i, pct ->
                        val ratio = (pct / 100f).coerceIn(0.04f, 1f)
                        val h = size.height * ratio
                        drawRoundRect(
                            color = if (pct >= 80f) PathPalette.Yellow else PathPalette.Yellow.copy(alpha = 0.45f),
                            topLeft = Offset(i * step + (step - barW) / 2f, size.height - h),
                            size = Size(barW, h),
                            cornerRadius = CornerRadius(8f, 8f),
                        )
                    }
                }
                Spacer(Modifier.height(10.dp))
                PathSecondaryButton(lang.tx("Generate Weekly Report", "إنشاء التقرير الأسبوعي", "Générer le rapport"), onClick = {
                    scope.launch {
                        val sid = snapshot.parentLinks.firstOrNull()?.studentId.orEmpty()
                        when (val r = vm.repository.generateWeeklyParentReport(sid)) {
                            is PathResult.Success -> statusMsg = r.value.summaryText
                            is PathResult.Error -> statusMsg = r.message
                        }
                    }
                })
                statusMsg?.let { Spacer(Modifier.height(6.dp)); Text(it, color = PathPalette.Yellow, fontSize = 12.sp) }
            }
        }
        items(snapshot.parentWeeklyReports.take(4), key = { it.id }) { rep ->
            PathCard {
                Text("${rep.weekStartDate} → ${rep.weekEndDate}", color = PathPalette.Yellow, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
                Text(rep.summaryText, color = colors.textPrimary, fontSize = 13.sp)
            }
        }
        if (released.isEmpty()) {
            item {
                PathCard { Text(lang.tx("No released assessment results yet.", "لا توجد نتائج معتمدة منشورة بعد.", "Aucun résultat publié."), color = colors.textMuted) }
            }
        } else {
            items(released) { (a, sub) ->
                PathCard {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(a.title, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        PathBadge("${sub.finalTotalMarks ?: 0.0} / ${a.totalMarks}", tone = PathPalette.Yellow)
                    }
                    Text(sub.studentName, color = colors.textMuted, fontSize = 12.sp)
                }
            }
        }
    }
}

@Composable
fun ParentAlertsScreen(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(lang.tx("Low-Mark & System Alerts", "تنبيهات الدرجات المنخفضة", "Alertes"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 24.sp)
        }
        if (snapshot.parentLowMarkAlerts.isEmpty()) {
            item { PathCard { Text(lang.tx("No alerts below 50% right now.", "لا توجد تنبيهات أقل من 50% حالياً.", "Aucune alerte."), color = colors.textMuted) } }
        } else {
            items(snapshot.parentLowMarkAlerts, key = { it.id }) { alert ->
                PathCard(accentBorder = !alert.acknowledged) {
                    Text("${alert.studentName} — ${alert.assessmentTitle}", color = colors.textPrimary, fontWeight = FontWeight.Bold)
                    Text("${alert.scorePercent.toInt()}% (below 50% threshold)", color = colors.errorText, fontSize = 13.sp)
                    if (!alert.acknowledged) {
                        Spacer(Modifier.height(8.dp))
                        PathSecondaryButton(lang.tx("Acknowledge", "تم الاطلاع", "Compris"), onClick = {
                            scope.launch { vm.repository.acknowledgeLowMarkAlert(alert.id) }
                        })
                    }
                }
            }
        }
    }
}
