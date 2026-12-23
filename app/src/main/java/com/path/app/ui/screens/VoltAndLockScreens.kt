package com.path.app.ui.screens

import android.Manifest
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.data.android.DocumentTextExtractor
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.scoring.PathScoringEngine
import com.path.app.ui.components.*
import com.path.app.ui.state.PathUiState
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.state.SubOverlay
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate

@Composable
fun VoltAssistantOverlay(
    snapshot: PathAppSnapshot,
    ui: PathUiState,
    vm: PathViewModel,
) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var draft by remember { mutableStateOf("") }
    var stagedAttachment by remember { mutableStateOf<VoltAttachmentMeta?>(null) }
    var stagedText by remember { mutableStateOf<String?>(null) }
    var attachmentNote by remember { mutableStateOf<String?>(null) }

    val today = LocalDate.now().toString()
    val usedToday = if (snapshot.voltActionDate == today) snapshot.voltActionsUsedToday else 0

    // Real DocumentTextExtractor (DOCX XML / TXT / PDF fallback, max 10 MB, 40k char cap)
    val docPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            val extracted = DocumentTextExtractor.extract(context, uri)
            stagedAttachment = VoltAttachmentMeta(
                fileName = extracted.fileName,
                mimeType = extracted.mimeType,
                sizeBytes = extracted.sizeBytes,
                extractedCharCount = extracted.text.length,
                truncated = extracted.truncated,
            )
            stagedText = extracted.text
            attachmentNote = extracted.extractionNote
        }
    }

    BackHandler { vm.closeOverlay() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .safeDrawingPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .border(1.dp, colors.border)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PathBackButton(onClick = vm::closeOverlay)
                VoltMascot(mood = ui.voltMood, size = 44.dp)
                Column {
                    Text("VOLT", color = PathPalette.Yellow, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 18.sp)
                    Text(
                        lang.tx("$usedToday/${PathConstants.VOLT_ACTION_DAILY_LIMIT} actions today", "$usedToday/${PathConstants.VOLT_ACTION_DAILY_LIMIT} إجراءات اليوم", "$usedToday/${PathConstants.VOLT_ACTION_DAILY_LIMIT} actions"),
                        color = colors.textMuted,
                        fontSize = 11.5.sp,
                    )
                }
            }
            IconButton(onClick = { scope.launch { vm.repository.clearVoltHistory() } }) {
                Icon(Icons.Default.DeleteSweep, contentDescription = "Clear history", tint = colors.textMuted)
            }
        }

        ui.feedbackError?.let {
            Box(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
                PathErrorBanner(it)
            }
        }

        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (snapshot.voltMessages.isEmpty()) {
                item {
                    PathCard(accentBorder = true) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            VoltMascot(mood = VoltMood.GREETING, size = 56.dp)
                            Column(Modifier.weight(1f)) {
                                Text(lang.tx("Hi! I'm VOLT.", "مرحباً! أنا VOLT.", "Salut ! Je suis VOLT."), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                                Text(
                                    lang.tx(
                                        "Attach PDF/TXT/DOCX/Images (up to 10 MB, 40k chars extracted), ask study questions via live Render or Firebase Spark AI, or say \"Add task: Review Math\".",
                                        "أرفق ملفات PDF/TXT/DOCX/صور حتى 10 ميجا، أو قل \"أضف مهمة: مراجعة الرياضيات\".",
                                        "Joignez vos notes ou dites \"Add task: ...\".",
                                    ),
                                    color = colors.textMuted,
                                    fontSize = 13.sp,
                                )
                            }
                        }
                    }
                }
            }
            items(snapshot.voltMessages, key = { it.id }) { m ->
                val isUser = m.role == "user"
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
                ) {
                    Column(
                        modifier = Modifier
                            .widthIn(max = 310.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .background(if (isUser) PathPalette.Yellow else colors.surface)
                            .border(1.dp, if (isUser) PathPalette.Yellow else colors.border, RoundedCornerShape(18.dp))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(m.content, color = if (isUser) PathPalette.Black else colors.textPrimary, fontSize = 14.sp)
                        m.attachment?.let { att ->
                            PathBadge("📎 ${att.fileName} (${att.extractedCharCount} ch)", tone = if (isUser) PathPalette.Black else PathPalette.Yellow)
                        }
                        m.pendingAction?.let { act ->
                            if (act.confirmed) {
                                PathBadge("✓ ${lang.tx("Action applied", "تم التنفيذ", "Action appliquée")}", tone = colors.success)
                            } else {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    PathSecondaryButton(lang.tx("Confirm", "تأكيد", "Confirmer"), modifier = Modifier.weight(1f), onClick = { vm.confirmVoltAction(m.id) }, testTag = "volt_confirm_action_button")
                                    PathSecondaryButton(lang.tx("Cancel", "إلغاء", "Annuler"), modifier = Modifier.weight(1f), onClick = { vm.cancelVoltAction(m.id) })
                                }
                            }
                        }
                    }
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .border(1.dp, colors.border)
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            stagedAttachment?.let { att ->
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    PathBadge("📎 ${att.fileName}${if (att.truncated) " (capped 40k)" else ""}", tone = PathPalette.Yellow)
                    IconButton(onClick = { stagedAttachment = null; stagedText = null; attachmentNote = null }) {
                        Icon(Icons.Default.Close, contentDescription = "Remove attachment", tint = colors.textMuted)
                    }
                }
                attachmentNote?.let { Text(it, color = colors.textMuted, fontSize = 11.sp) }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                IconButton(onClick = { docPicker.launch(arrayOf("*/*")) }, modifier = Modifier.testTag("volt_attach_button")) {
                    Icon(Icons.Default.AttachFile, contentDescription = "Attach file", tint = PathPalette.Yellow)
                }
                Box(Modifier.weight(1f)) {
                    PathTextField(
                        value = draft,
                        onValueChange = { draft = it },
                        label = lang.tx("Message VOLT", "اكتب لـ VOLT", "Message à VOLT"),
                        placeholder = lang.tx("Ask or say Add task: ...", "اسأل أو قل أضف مهمة: ...", "Demandez à VOLT..."),
                        testTag = "volt_input",
                    )
                }
                IconButton(
                    onClick = {
                        vm.sendVolt(draft, stagedAttachment, stagedText)
                        draft = ""
                        stagedAttachment = null
                        stagedText = null
                        attachmentNote = null
                    },
                    modifier = Modifier.testTag("volt_send_button"),
                ) {
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send", tint = PathPalette.Yellow)
                }
            }
        }
    }
}

@Composable
fun PathLockDashboardScreen(
    snapshot: PathAppSnapshot,
    ui: PathUiState,
    vm: PathViewModel,
) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    val lock = snapshot.pathLock
    val isActive = lock.status == LockSessionStatus.ACTIVE
    val m = ui.screenTimeMeasurement
    var schedStart by remember(lock.scheduleStart) { mutableStateOf(lock.scheduleStart) }
    var schedEnd by remember(lock.scheduleEnd) { mutableStateOf(lock.scheduleEnd) }
    var notifStatus by remember { mutableStateOf<String?>(null) }

    val notifPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        notifStatus = if (granted) "Focus reminder notifications enabled." else "Notifications denied — PATH LOCK will still track sessions silently."
    }

    val reduceMotion = snapshot.settings.motion == AppearanceMotion.REDUCE
    val infinite = rememberInfiniteTransition(label = "lock_pulse")
    val pulse by infinite.animateFloat(
        initialValue = 1f,
        targetValue = if (isActive && !reduceMotion) 1.07f else 1f,
        animationSpec = infiniteRepeatable(tween(1100, easing = FastOutSlowInEasing), RepeatMode.Reverse),
        label = "pulse",
    )

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 110.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text("PATH LOCK", color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 26.sp)
            Text(
                lang.tx("Protect your focus window. Emergency calls, Settings & PATH stay accessible.", "احمِ وقت تركيزك مع بقاء المكالمات الطارئة والإعدادات متاحة دائماً.", "Protégez votre temps de concentration."),
                color = colors.textMuted,
                fontSize = 13.5.sp,
            )
        }
        item {
            PathCard(selected = isActive, accentBorder = true) {
                Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Box(
                        modifier = Modifier
                            .size(96.dp)
                            .scale(pulse)
                            .clip(CircleShape)
                            .background(if (isActive) PathPalette.Yellow else colors.surfaceElevated)
                            .border(2.dp, PathPalette.Yellow, CircleShape)
                            .clickable {
                                if (isActive) vm.openOverlay(SubOverlay.LOCK_DEACTIVATE)
                                else scope.launch {
                                    vm.repository.setPathLockStatus(
                                        LockSessionStatus.ACTIVE,
                                        "Active. Foreground UsageStats reminders enabled where granted. Selective in-app blocking (Reels/Shorts/For You) is unsupported on stock Android.",
                                    )
                                }
                            }
                            .testTag("path_lock_hero_button"),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(if (isActive) Icons.Default.Lock else Icons.Default.LockOpen, null, tint = if (isActive) PathPalette.Black else PathPalette.Yellow, modifier = Modifier.size(40.dp))
                    }
                    PathBadge(if (isActive) "ACTIVE" else "READY", tone = if (isActive) PathPalette.Black else PathPalette.Yellow, bgColor = if (isActive) PathPalette.Yellow else PathPalette.Yellow.copy(alpha = 0.14f))
                    Text(
                        if (isActive) lang.tx("Focus Shield Enabled", "درع التركيز مفعّل", "Bouclier actif")
                        else lang.tx("Tap shield to activate", "اضغط لتفعيل درع التركيز", "Touchez pour activer"),
                        color = colors.textPrimary,
                        fontFamily = PathThemeTokens.displayFont,
                        fontWeight = FontWeight.Bold,
                        fontSize = 18.sp,
                    )
                    if (isActive) {
                        PathSecondaryButton(lang.tx("Deactivate PATH LOCK (10s + Paragraph)", "إلغاء تفعيل PATH LOCK", "Désactiver"), onClick = { vm.openOverlay(SubOverlay.LOCK_DEACTIVATE) }, testTag = "path_lock_deactivate_trigger")
                    }
                }
            }
        }
        // Auto-schedule card
        item {
            PathCard {
                PathSettingSwitchRow(
                    title = lang.tx("Automatic Focus Schedule", "جدول التركيز التلقائي", "Planning automatique"),
                    subtitle = "${lock.scheduleStart} → ${lock.scheduleEnd}",
                    checked = lock.scheduleEnabled,
                    onCheckedChange = { on -> scope.launch { vm.repository.updatePathLockSchedule(on, schedStart, schedEnd) } },
                )
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PathTextField(schedStart, { schedStart = it }, lang.tx("Start (HH:MM)", "البداية", "Début"), modifier = Modifier.weight(1f))
                    PathTextField(schedEnd, { schedEnd = it }, lang.tx("End (HH:MM)", "النهاية", "Fin"), modifier = Modifier.weight(1f))
                }
                Spacer(Modifier.height(8.dp))
                PathSecondaryButton(lang.tx("Save Schedule", "حفظ الجدول", "Enregistrer"), onClick = {
                    scope.launch { vm.repository.updatePathLockSchedule(lock.scheduleEnabled, schedStart, schedEnd) }
                })
            }
        }
        // Permissions & Honest Stock Android Capability Card
        item {
            PathCard {
                Text(lang.tx("Permissions & Stock Android Capabilities", "الصلاحيات وقدرات أندرويد", "Capacités Android"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                val avgText = if (m.status == "granted") "${PathScoringEngine.formatMinutes(m.dailyAverageMinutes)} (${m.periodLabel})" else "Usage Access not granted yet"
                Text("7-day average: $avgText", color = PathPalette.Yellow, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text(
                    lang.tx("Honest note: Stock Android does NOT allow blocking individual screens inside third-party apps (Reels/Shorts/For You) without Accessibility/MDM. When active with Usage Access, PATH posts gentle focus reminders instead.", "ملاحظة صريحة: لا يسمح أندرويد القياسي بحجب أقسام داخلية مثل Reels/Shorts. عند منح صلاحية الاستخدام يرسل PATH تنبيه تركيز.", "Le blocage sélectif interne n'est pas supporté sur Android standard."),
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PathSecondaryButton(lang.tx("Usage Access", "صلاحية الاستخدام", "Accès usage"), modifier = Modifier.weight(1f), onClick = { vm.screenTimeGateway.openUsageAccessSettings() })
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        PathSecondaryButton(lang.tx("Reminders", "الإشعارات", "Notifications"), modifier = Modifier.weight(1f), onClick = { notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) })
                    }
                }
                notifStatus?.let { Spacer(Modifier.height(6.dp)); Text(it, color = PathPalette.Yellow, fontSize = 12.sp) }
            }
        }
        // Emergency Whitelist Viewer
        item {
            PathCard {
                Text(lang.tx("Always-Allowed Emergency Whitelist", "القائمة المستثناة للطوارئ دائماً", "Liste blanche d'urgence"), color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Spacer(Modifier.height(4.dp))
                Text("Phone / Dialer • Android Settings • Emergency • PATH", color = colors.textMuted, fontSize = 12.sp)
            }
        }
        items(PathConstants.DEFAULT_MANAGED_APPS, key = { it.id }) { app ->
            val cfg = lock.configs[app.id] ?: AppRestrictionConfig(appId = app.id)
            val installed = vm.screenTimeGateway.isPackageInstalled(app.androidPackage)
            PathCard(onClick = { vm.openOverlay(SubOverlay.RESTRICTION_EDITOR, appId = app.id) }) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Column(Modifier.weight(1f)) {
                        Text(app.name, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        Text(
                            if (cfg.keepAllowed) lang.tx("Always allowed (essential messaging)", "مسموح دائماً (تواصل أساسي)", "Toujours autorisé")
                            else "${if (cfg.enabled) "Enabled" else "Off"} • ${if (cfg.mode == RestrictionMode.FULL_APP) "Full App" else "Selective (${cfg.blockedFeatures.size} rules)"} • ${if (installed) "Installed" else "Not detected"}",
                            color = colors.textMuted,
                            fontSize = 12.sp,
                        )
                    }
                    Icon(Icons.Default.ChevronRight, null, tint = colors.textMuted)
                }
            }
        }
    }
}

@Composable
fun RestrictionEditorOverlay(snapshot: PathAppSnapshot, appId: String?, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val scope = rememberCoroutineScope()
    val app = PathConstants.DEFAULT_MANAGED_APPS.firstOrNull { it.id == appId }
    BackHandler { vm.closeOverlay() }
    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = app?.name ?: "Restriction", onBack = vm::closeOverlay)
        if (app == null) return
        val cfg = snapshot.pathLock.configs[app.id] ?: AppRestrictionConfig(appId = app.id)
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                PathCard(accentBorder = true) {
                    PathSettingSwitchRow(
                        title = "Enable Restriction",
                        checked = cfg.enabled,
                        onCheckedChange = { scope.launch { vm.repository.updateAppRestriction(cfg.copy(enabled = it)) } },
                    )
                    if (app.allowSelective) {
                        Spacer(Modifier.height(6.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf(RestrictionMode.FULL_APP to "Full App", RestrictionMode.SELECTIVE to "Selective").forEach { (mode, label) ->
                                PathBadge(
                                    label,
                                    tone = if (cfg.mode == mode) PathPalette.Black else colors.textPrimary,
                                    bgColor = if (cfg.mode == mode) PathPalette.Yellow else colors.surfaceElevated,
                                    modifier = Modifier.clickable { scope.launch { vm.repository.updateAppRestriction(cfg.copy(mode = mode)) } },
                                )
                            }
                        }
                    }
                    app.selectiveLimitationNote?.let {
                        Spacer(Modifier.height(8.dp))
                        Text(it, color = colors.textMuted, fontSize = 12.sp)
                    }
                }
            }
            if (cfg.mode == RestrictionMode.SELECTIVE) {
                items(app.features, key = { it.id }) { feat ->
                    val blocked = cfg.blockedFeatures.contains(feat.id)
                    PathCard {
                        PathSettingSwitchRow(
                            title = feat.label,
                            subtitle = "${feat.description}\n${feat.osSupportNote}",
                            checked = blocked,
                            onCheckedChange = { on ->
                                val next = if (on) (cfg.blockedFeatures + feat.id).distinct() else cfg.blockedFeatures - feat.id
                                scope.launch { vm.repository.updateAppRestriction(cfg.copy(blockedFeatures = next)) }
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun PathLockDeactivationOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    val expected = when (lang) {
        AppLanguage.AR -> PathConstants.DEACTIVATION_PARAGRAPH_AR
        AppLanguage.FR -> PathConstants.DEACTIVATION_PARAGRAPH_FR
        AppLanguage.EN -> PathConstants.DEACTIVATION_PARAGRAPH_EN
    }
    var typed by remember { mutableStateOf("") }
    var countdown by remember { mutableIntStateOf(PathConstants.DEACTIVATION_COUNTDOWN_SECONDS) }
    val paragraphMatches = PathScoringEngine.validateDeactivationParagraph(typed, lang)

    LaunchedEffect(Unit) {
        while (countdown > 0) {
            delay(1000L)
            countdown -= 1
        }
    }

    BackHandler { vm.closeOverlay() }

    Column(
        modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        PathTopBar(title = lang.tx("Deactivate PATH LOCK", "إلغاء تفعيل PATH LOCK", "Désactiver"), onBack = vm::closeOverlay)
        PathCard(accentBorder = true) {
            Text(lang.tx("Type this exact statement to unlock:", "اكتب هذه العبارة تماماً لإلغاء التفعيل:", "Saisissez exactement cette phrase :"), color = colors.textMuted, fontSize = 12.5.sp)
            Spacer(Modifier.height(6.dp))
            Text(expected, color = PathPalette.Yellow, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
        }
        PathTextField(typed, { typed = it }, lang.tx("Confirmation Paragraph", "نص التأكيد", "Confirmation"), singleLine = false, minLines = 4, testTag = "lock_deactivation_input")
        Text(
            if (countdown > 0) lang.tx("Please wait ${countdown}s before deactivating…", "انتظر $countdown ثانية…", "Attendez ${countdown}s…")
            else lang.tx("Countdown complete.", "انتهت المهلة.", "Compte à rebours terminé."),
            color = if (countdown > 0) colors.textMuted else PathPalette.Yellow,
            fontSize = 13.sp,
        )
        PathPrimaryButton(
            text = lang.tx("Confirm Deactivation", "تأكيد إلغاء التفعيل", "Confirmer"),
            enabled = countdown == 0 && paragraphMatches,
            onClick = {
                scope.launch {
                    vm.repository.setPathLockStatus(LockSessionStatus.READY, "Deactivated by user.")
                    vm.closeOverlay()
                }
            },
            testTag = "lock_deactivation_confirm_button",
        )
    }
}
