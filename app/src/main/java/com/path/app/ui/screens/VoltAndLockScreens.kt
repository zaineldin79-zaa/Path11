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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.path.app.data.android.DocumentTextExtractor
import com.path.app.data.repository.VoltActionPreviewBuilder
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.pathlock.AccessibilitySetupStatus
import com.path.app.domain.pathlock.DeactivationChallengeState
import com.path.app.domain.pathlock.PathLockContentClassifier
import com.path.app.domain.pathlock.PathLockHealth
import com.path.app.domain.pathlock.PathLockStateController
import com.path.app.domain.pathlock.PathLockTutorial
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
    var showClearHistoryDialog by remember { mutableStateOf(false) }

    val today = com.path.app.data.repository.VoltActionCatalog.utcToday()
    val usedToday = if (snapshot.voltActionDate == today) snapshot.voltActionsUsedToday else 0
    val isOnline by vm.isOnline.collectAsStateWithLifecycle()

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
            IconButton(
                onClick = { showClearHistoryDialog = true },
                enabled = snapshot.voltMessages.isNotEmpty() && !ui.isClearingVoltHistory,
                modifier = Modifier.testTag("volt_clear_history_button"),
            ) {
                Icon(
                    Icons.Default.DeleteSweep,
                    contentDescription = lang.tx("Clear history", "مسح السجل", "Effacer l'historique"),
                    tint = if (snapshot.voltMessages.isNotEmpty() && !ui.isClearingVoltHistory) colors.textMuted else colors.border,
                )
            }
        }

        if (showClearHistoryDialog) {
            val messageCount = snapshot.voltMessages.size
            AlertDialog(
                onDismissRequest = {
                    if (!ui.isClearingVoltHistory) showClearHistoryDialog = false
                },
                containerColor = colors.surface,
                titleContentColor = colors.textPrimary,
                textContentColor = colors.textMuted,
                title = {
                    Text(
                        lang.tx(
                            "Clear VOLT History?",
                            "مسح سجل محادثة VOLT؟",
                            "Effacer l'historique VOLT ?",
                        ),
                        fontFamily = PathThemeTokens.displayFont,
                        fontWeight = FontWeight.Bold,
                    )
                },
                text = {
                    Text(
                        lang.tx(
                            "This will permanently delete all $messageCount saved VOLT message(s) from this device and your synced history. This action cannot be undone.",
                            "سيؤدي هذا إلى حذف جميع رسائل VOLT المحفوظة ($messageCount) نهائياً من هذا الجهاز ومن سجلك المتزامن. لا يمكن التراجع عن هذا الإجراء.",
                            "Cela supprimera définitivement les $messageCount message(s) VOLT enregistrés de cet appareil et de votre historique synchronisé. Cette action est irréversible.",
                        ),
                        fontSize = 13.5.sp,
                    )
                },
                confirmButton = {
                    TextButton(
                        enabled = !ui.isClearingVoltHistory,
                        modifier = Modifier.testTag("volt_clear_history_confirm_button"),
                        onClick = {
                            if (!ui.isClearingVoltHistory) {
                                showClearHistoryDialog = false
                                vm.clearVoltHistory()
                            }
                        },
                    ) {
                        Text(
                            lang.tx("Confirm", "تأكيد", "Confirmer"),
                            color = colors.errorText,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                },
                dismissButton = {
                    TextButton(
                        enabled = !ui.isClearingVoltHistory,
                        modifier = Modifier.testTag("volt_clear_history_cancel_button"),
                        onClick = { showClearHistoryDialog = false },
                    ) {
                        Text(
                            lang.tx("Cancel", "إلغاء", "Annuler"),
                            color = colors.textPrimary,
                        )
                    }
                },
            )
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
                                        "Ask me anything, get explanations or writing help, attach PDF/TXT/DOCX/image files, or ask me naturally to check or update PATH.",
                                        "اسألني عن أي شيء، اطلب شروحات أو مساعدة في الكتابة، أرفق ملفات PDF/TXT/DOCX/صور، أو اطلب مني طبيعياً متابعة أو تعديل PATH.",
                                        "Posez-moi n'importe quelle question, demandez des explications, joignez des fichiers ou demandez-moi naturellement de gérer PATH.",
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
                            val status = act.serverStatus
                            if (act.confirmed || status == "succeeded") {
                                val (badgeText, badgeTone) = when (act.syncStatus) {
                                    VoltSyncStatus.SYNCED -> lang.tx(
                                        "✓ Applied & synced",
                                        "✓ تم التنفيذ والمزامنة",
                                        "✓ Appliqué et synchronisé",
                                    ) to colors.success
                                    VoltSyncStatus.SYNC_PENDING -> lang.tx(
                                        "✓ Applied locally — sync pending",
                                        "✓ تم محلياً — المزامنة معلّقة",
                                        "✓ Appliqué localement — synchro en attente",
                                    ) to PathPalette.Yellow
                                    VoltSyncStatus.SYNC_FAILED -> lang.tx(
                                        "⚠ Applied locally — sync failed",
                                        "⚠ تم محلياً — فشلت المزامنة",
                                        "⚠ Appliqué localement — échec synchro",
                                    ) to colors.errorText
                                    VoltSyncStatus.VERIFICATION_PENDING -> lang.tx(
                                        "⏳ Verification pending",
                                        "⏳ التحقق قيد الانتظار",
                                        "⏳ Vérification en attente",
                                    ) to PathPalette.Yellow
                                    VoltSyncStatus.LOCAL_ONLY -> lang.tx(
                                        "✓ Applied locally",
                                        "✓ تم التنفيذ محلياً",
                                        "✓ Appliqué localement",
                                    ) to colors.success
                                    VoltSyncStatus.NOT_APPLICABLE -> lang.tx(
                                        "✓ Done",
                                        "✓ تم",
                                        "✓ Terminé",
                                    ) to colors.success
                                    else -> lang.tx(
                                        "✓ Action applied",
                                        "تم التنفيذ",
                                        "Action appliquée",
                                    ) to colors.success
                                }
                                PathBadge(badgeText, tone = badgeTone)
                            } else if (status in setOf("expired", "cancelled", "failed")) {
                                val badgeText = when (status) {
                                    "expired" -> lang.tx("Expired · 0 quota", "منتهي الصلاحية · 0 رصيد", "Expiré · 0 quota")
                                    "cancelled" -> lang.tx("Cancelled · 0 quota", "ملغي · 0 رصيد", "Annulé · 0 quota")
                                    else -> lang.tx("Failed · 0 quota", "فشل · 0 رصيد", "Échoué · 0 quota")
                                }
                                PathBadge(badgeText, tone = colors.errorText)
                            } else {
                                val preview = remember(act, snapshot, lang) {
                                    VoltActionPreviewBuilder.build(act, snapshot, lang)
                                }
                                val isInFlightHere = m.id in ui.inFlightVoltActionIds
                                val isExecuting = isInFlightHere || status == "executing"
                                val needsReconciliation = status == "reconciliation_required" || (status == "executing" && !isInFlightHere)
                                val blockedOffline = preview.requiresInternet && !isOnline

                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(14.dp))
                                        .background(colors.background.copy(alpha = 0.55f))
                                        .border(
                                            1.dp,
                                            if (needsReconciliation || preview.sensitive || !preview.isAuthorized) colors.errorText.copy(alpha = 0.55f) else colors.border,
                                            RoundedCornerShape(14.dp),
                                        )
                                        .padding(10.dp)
                                        .testTag("volt_confirm_preview_card"),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    if (needsReconciliation) {
                                        PathBadge(
                                            lang.tx("Status uncertain — verify", "الحالة غير مؤكدة — تحقّق", "Statut incertain — vérifier"),
                                            tone = colors.errorText,
                                        )
                                    } else if (status == "executing") {
                                        PathBadge(
                                            lang.tx("Executing…", "جارٍ التنفيذ…", "Exécution…"),
                                            tone = PathPalette.Yellow,
                                        )
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            preview.title,
                                            color = colors.textPrimary,
                                            fontFamily = PathThemeTokens.displayFont,
                                            fontWeight = FontWeight.Bold,
                                            fontSize = 13.5.sp,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Spacer(Modifier.width(6.dp))
                                        PathBadge(preview.operationLabel, tone = PathPalette.Yellow)
                                    }
                                    Text(preview.description, color = colors.textMuted, fontSize = 12.sp)
                                    if (preview.summary.isNotBlank() && preview.summary != preview.title) {
                                        Text(preview.summary, color = colors.textPrimary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                    preview.targetLabel?.let { target ->
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Text(
                                                lang.tx("Target:", "الهدف:", "Cible :"),
                                                color = colors.textMuted,
                                                fontSize = 11.5.sp,
                                                fontWeight = FontWeight.Bold,
                                            )
                                            Text(target, color = colors.textPrimary, fontSize = 11.5.sp, modifier = Modifier.weight(1f))
                                        }
                                    }
                                    if (preview.parameters.isNotEmpty()) {
                                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                            preview.parameters.forEach { param ->
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                ) {
                                                    Text(
                                                        "${param.label}:",
                                                        color = colors.textMuted,
                                                        fontSize = 11.5.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                    )
                                                    Text(
                                                        param.value,
                                                        color = colors.textPrimary,
                                                        fontSize = 11.5.sp,
                                                        modifier = Modifier.weight(1f),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        PathBadge(
                                            if (preview.modifiesData) {
                                                lang.tx("Modifies data", "يعدّل البيانات", "Modifie les données")
                                            } else {
                                                lang.tx("No data modified", "لا يعدّل البيانات", "Aucune modification")
                                            },
                                            tone = if (preview.modifiesData) colors.textPrimary else colors.success,
                                        )
                                        PathBadge(
                                            if (preview.consumesQuota) {
                                                lang.tx(
                                                    "Uses 1/${PathConstants.VOLT_ACTION_DAILY_LIMIT} quota",
                                                    "يستخدم 1/${PathConstants.VOLT_ACTION_DAILY_LIMIT} من الرصيد",
                                                    "Coûte 1/${PathConstants.VOLT_ACTION_DAILY_LIMIT} quota",
                                                )
                                            } else {
                                                lang.tx("Free (0 quota)", "مجاني (0 رصيد)", "Gratuit (0 quota)")
                                            },
                                            tone = PathPalette.Yellow,
                                        )
                                    }
                                    if (!preview.isAuthorized) {
                                        Text(
                                            lang.tx(
                                                "Your account role cannot execute this action.",
                                                "لا يسمح نوع حسابك بتنفيذ هذا الإجراء.",
                                                "Votre rôle ne permet pas d'exécuter cette action.",
                                            ),
                                            color = colors.errorText,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                    }
                                    if (preview.sensitive) {
                                        PathBadge(
                                            lang.tx("⚠ Sensitive action — review carefully", "⚠ إجراء حساس — راجع بعناية", "⚠ Action sensible — vérifiez"),
                                            tone = colors.errorText,
                                        )
                                    }
                                    preview.consequences.forEach { line ->
                                        Text(
                                            "• $line",
                                            color = if (preview.sensitive) colors.errorText else colors.textMuted,
                                            fontSize = 11.5.sp,
                                        )
                                    }
                                    if (preview.isAmbiguous && preview.clarificationMessage != null) {
                                        Text(
                                            preview.clarificationMessage,
                                            color = colors.errorText,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                    }
                                    if (blockedOffline && !needsReconciliation) {
                                        Text(
                                            lang.tx(
                                                "Internet connection required to run this action.",
                                                "يلزم الاتصال بالإنترنت لتنفيذ هذا الإجراء.",
                                                "Connexion Internet requise pour exécuter cette action.",
                                            ),
                                            color = colors.errorText,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                    }
                                }
                                if (needsReconciliation) {
                                    PathSecondaryButton(
                                        text = lang.tx("Check Status", "تحقق من الحالة", "Vérifier le statut"),
                                        modifier = Modifier.fillMaxWidth(),
                                        enabled = m.id !in ui.inFlightVoltActionIds && isOnline,
                                        onClick = { vm.reconcileVoltAction(m.id) },
                                        testTag = "volt_check_status_button",
                                    )
                                } else {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        PathSecondaryButton(
                                            text = if (isExecuting) {
                                                lang.tx("Applying…", "جارٍ التنفيذ…", "Application…")
                                            } else {
                                                lang.tx("Confirm", "تأكيد", "Confirmer")
                                            },
                                            modifier = Modifier.weight(1f),
                                            enabled = !isExecuting && (status == null || status == "pending") && preview.canConfirm && !blockedOffline,
                                            onClick = { vm.confirmVoltAction(m.id) },
                                            testTag = "volt_confirm_action_button",
                                        )
                                        PathSecondaryButton(
                                            text = lang.tx("Cancel", "إلغاء", "Annuler"),
                                            modifier = Modifier.weight(1f),
                                            enabled = !isExecuting && (status == null || status == "pending"),
                                            onClick = { vm.cancelVoltAction(m.id) },
                                            testTag = "volt_cancel_action_button",
                                        )
                                    }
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
                        Icon(Icons.Default.Close, contentDescription = lang.tx("Remove attachment", "إزالة المرفق", "Retirer la pièce jointe"), tint = colors.textMuted)
                    }
                }
                attachmentNote?.let { Text(it, color = colors.textMuted, fontSize = 11.sp) }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                IconButton(onClick = { docPicker.launch(arrayOf("*/*")) }, modifier = Modifier.testTag("volt_attach_button")) {
                    Icon(Icons.Default.AttachFile, contentDescription = lang.tx("Attach file", "إرفاق ملف", "Joindre un fichier"), tint = PathPalette.Yellow)
                }
                Box(Modifier.weight(1f)) {
                    PathTextField(
                        value = draft,
                        onValueChange = { draft = it },
                        label = lang.tx("Message VOLT", "اكتب لـ VOLT", "Message à VOLT"),
                        placeholder = lang.tx("Ask VOLT anything...", "اسأل VOLT أي شيء...", "Demandez n'importe quoi à VOLT..."),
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
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = lang.tx("Send", "إرسال", "Envoyer"), tint = PathPalette.Yellow)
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
    val perms = ui.pathLockPermissions
    val health = ui.pathLockHealth
    val setupStatus = PathLockTutorial.resolveStatus(perms)
    val tutorialContent = PathLockTutorial.content(lang)
    val isActive = health == PathLockHealth.ACTIVE
    val isConnecting = health == PathLockHealth.SERVICE_DISCONNECTED
    val isRevoked = health == PathLockHealth.PERMISSION_REVOKED
    val needsSetup = !perms.accessibilityEnabled || !perms.serviceConnected
    val m = ui.screenTimeMeasurement
    var schedStart by remember(lock.scheduleStart) { mutableStateOf(lock.scheduleStart) }
    var schedEnd by remember(lock.scheduleEnd) { mutableStateOf(lock.scheduleEnd) }
    var notifStatus by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        vm.refreshPathLockPermissions()
        vm.refreshScreenTime()
    }

    val notifPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        notifStatus = if (granted) {
            "Reminder notifications enabled."
        } else {
            "Notifications denied — PATH LOCK still filters via Accessibility Service."
        }
        vm.refreshPathLockPermissions()
    }

    val reduceMotion = snapshot.settings.motion == AppearanceMotion.REDUCE
    val infinite = rememberInfiniteTransition(label = "lock_pulse")
    val pulse by infinite.animateFloat(
        initialValue = 1f,
        targetValue = if (isActive && !reduceMotion) 1.06f else 1f,
        animationSpec = infiniteRepeatable(tween(1100, easing = FastOutSlowInEasing), RepeatMode.Reverse),
        label = "pulse",
    )

    val badgeLabel = when (health) {
        PathLockHealth.ACTIVE -> "ACTIVE"
        PathLockHealth.SERVICE_DISCONNECTED -> "CONNECTING"
        PathLockHealth.PERMISSION_REVOKED -> "REVOKED"
        PathLockHealth.SETUP_REQUIRED -> "SETUP REQUIRED"
        PathLockHealth.INACTIVE -> "READY"
    }
    val badgeTone = when (health) {
        PathLockHealth.ACTIVE -> PathPalette.Black
        PathLockHealth.PERMISSION_REVOKED -> PathPalette.ErrorDarkText
        else -> PathPalette.Yellow
    }
    val badgeBg = when (health) {
        PathLockHealth.ACTIVE -> PathPalette.Yellow
        PathLockHealth.PERMISSION_REVOKED -> PathPalette.ErrorDarkBg
        else -> PathPalette.Yellow.copy(alpha = 0.14f)
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 110.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(
                "PATH LOCK",
                color = colors.textPrimary,
                fontFamily = PathThemeTokens.displayFont,
                fontWeight = FontWeight.Black,
                fontSize = 26.sp,
            )
            Text(
                lang.tx(
                    "Automatically blocks only short-form video feeds (Reels, Shorts, For You, Following & Spotlight) while keeping normal feeds, ordinary videos, messages, and uploads open.",
                    "يحجب تلقائياً مقاطع الفيديو القصيرة فقط (Reels وShorts وFor You وFollowing وSpotlight) مع بقاء التصفح العادي والفيديوهات العادية والرسائل والرفع متاحة.",
                    "Bloque automatiquement uniquement les flux vidéo courts (Reels, Shorts, For You, Following et Spotlight) tout en gardant les flux normaux, vidéos ordinaires, messages et publications accessibles.",
                ),
                color = colors.textMuted,
                fontSize = 13.5.sp,
            )
        }

        // Revocation warning banner (never falsely reports ACTIVE when permission is off)
        if (isRevoked) {
            item {
                PathCard(accentBorder = false) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Icon(
                            imageVector = Icons.Default.Warning,
                            contentDescription = "Permission revoked warning",
                            tint = PathPalette.ErrorDarkText,
                            modifier = Modifier.size(22.dp),
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                lang.tx("Protection Paused — Permission Off", "توقفت الحماية — الصلاحية معطّلة", "Protection en pause — autorisation désactivée"),
                                color = PathPalette.ErrorDarkText,
                                fontWeight = FontWeight.Bold,
                                fontSize = 14.sp,
                            )
                            Text(
                                PathLockStateController.REVOKED_MESSAGE,
                                color = colors.textMuted,
                                fontSize = 12.5.sp,
                            )
                            PathPrimaryButton(
                                text = lang.tx("Re-enable Accessibility Service", "إعادة تفعيل خدمة إمكانية الوصول", "Réactiver l'accessibilité"),
                                onClick = { vm.permissionHelper?.openAccessibilitySettings() },
                                testTag = "path_lock_reenable_accessibility_button",
                            )
                        }
                    }
                }
            }
        }

        // Hero activation / status shield card
        item {
            PathCard(selected = isActive, accentBorder = true) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(96.dp)
                            .scale(pulse)
                            .clip(CircleShape)
                            .background(if (health == PathLockHealth.ACTIVE) PathPalette.Yellow else colors.surfaceElevated)
                            .border(
                                width = 2.dp,
                                color = if (isRevoked) PathPalette.ErrorDarkText else PathPalette.Yellow,
                                shape = CircleShape,
                            )
                            .clickable {
                                when {
                                    isActive -> vm.openOverlay(SubOverlay.LOCK_DEACTIVATE)
                                    !perms.accessibilityEnabled -> vm.openOverlay(SubOverlay.LOCK_TUTORIAL)
                                    !perms.serviceConnected -> vm.refreshPathLockPermissions()
                                    else -> vm.activatePathLock()
                                }
                            }
                            .testTag("path_lock_hero_button"),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = when {
                                isActive -> Icons.Default.Lock
                                isRevoked -> Icons.Default.GppBad
                                else -> Icons.Default.LockOpen
                            },
                            contentDescription = if (isActive) "PATH LOCK active" else "Activate PATH LOCK",
                            tint = when {
                                health == PathLockHealth.ACTIVE -> PathPalette.Black
                                isRevoked -> PathPalette.ErrorDarkText
                                else -> PathPalette.Yellow
                            },
                            modifier = Modifier.size(40.dp),
                        )
                    }
                    PathBadge(badgeLabel, tone = badgeTone, bgColor = badgeBg)
                    Text(
                        text = when (health) {
                            PathLockHealth.ACTIVE -> lang.tx("Selective Filtering Active", "التصفية الانتقائية مفعّلة", "Filtrage sélectif actif")
                            PathLockHealth.SERVICE_DISCONNECTED -> tutorialContent.statusEnabledNotConnected
                            PathLockHealth.PERMISSION_REVOKED -> lang.tx("Protection Not Active", "الحماية غير مفعّلة", "Protection inactive")
                            PathLockHealth.SETUP_REQUIRED -> lang.tx("Complete Setup to Activate", "أكمل الإعداد للتفعيل", "Finalisez la configuration")
                            PathLockHealth.INACTIVE -> lang.tx("Ready — Tap Shield to Activate", "جاهز — اضغط لتفعيل الدرع", "Prêt — touchez pour activer")
                        },
                        color = colors.textPrimary,
                        fontFamily = PathThemeTokens.displayFont,
                        fontWeight = FontWeight.Bold,
                        fontSize = 18.sp,
                    )
                    lock.lastActivationMessage?.takeIf { it.isNotBlank() }?.let { msg ->
                        Text(msg, color = colors.textMuted, fontSize = 12.5.sp)
                    }
                    ui.pathLockLastBlocked?.takeIf { isActive && it.isNotBlank() }?.let { last ->
                        Text("Last blocked: $last", color = PathPalette.Yellow, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                    if (isActive) {
                        PathSecondaryButton(
                            text = lang.tx("Deactivate PATH LOCK (Paragraph + 10s)", "إلغاء تفعيل PATH LOCK", "Désactiver"),
                            onClick = { vm.openOverlay(SubOverlay.LOCK_DEACTIVATE) },
                            testTag = "path_lock_deactivate_trigger",
                        )
                    } else if (needsSetup) {
                        if (!perms.accessibilityEnabled) {
                            PathPrimaryButton(
                                text = lang.tx("Start Setup Tutorial", "بدء دليل الإعداد", "Commencer le guide"),
                                onClick = { vm.openOverlay(SubOverlay.LOCK_TUTORIAL) },
                                testTag = "path_lock_open_tutorial_button",
                            )
                            PathSecondaryButton(
                                text = tutorialContent.openSettingsButton,
                                onClick = { vm.openPathLockAccessibilitySettings() },
                                testTag = "path_lock_open_accessibility_button",
                            )
                        } else if (isConnecting) {
                            PathSecondaryButton(
                                text = tutorialContent.checkAgainButton,
                                onClick = { vm.refreshPathLockPermissions() },
                                testTag = "path_lock_refresh_status_button",
                            )
                        }
                    }
                }
            }
        }

        // Required Permissions & Privacy Transparency Card
        item {
            PathCard {
                Text(
                    lang.tx("Required Setup & Permissions", "الإعداد والصلاحيات المطلوبة", "Autorisations requises"),
                    color = colors.textPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                )
                Spacer(Modifier.height(10.dp))

                // 1. Accessibility Service (Required)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        lang.tx("Accessibility Service", "خدمة إمكانية الوصول", "Service d'accessibilité"),
                        color = colors.textPrimary,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 13.5.sp,
                    )
                    PathBadge(
                        text = PathLockTutorial.statusLabel(setupStatus, lang),
                        tone = if (setupStatus == AccessibilitySetupStatus.CONNECTED_AND_READY) PathPalette.Black else PathPalette.Yellow,
                        bgColor = if (setupStatus == AccessibilitySetupStatus.CONNECTED_AND_READY) PathPalette.Yellow else PathPalette.Yellow.copy(alpha = 0.14f),
                    )
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    "Needed to detect short-form video feeds (Reels, Shorts, For You, Following, Spotlight) inside supported apps and show the blocking overlay. Processes only structural view IDs and tab labels on-device. Does NOT read, store, or transmit private messages, passwords, uploaded media, or typed text.",
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PathSecondaryButton(
                        text = tutorialContent.reopenTutorialButton,
                        modifier = Modifier.weight(1f),
                        onClick = { vm.openOverlay(SubOverlay.LOCK_TUTORIAL) },
                        testTag = "path_lock_reopen_tutorial_button",
                    )
                    PathSecondaryButton(
                        text = if (perms.accessibilityEnabled) {
                            lang.tx("Settings", "الإعدادات", "Paramètres")
                        } else {
                            lang.tx("Open Settings", "فتح الإعدادات", "Ouvrir")
                        },
                        modifier = Modifier.weight(1f),
                        onClick = { vm.openPathLockAccessibilitySettings() },
                        testTag = "path_lock_manage_accessibility_button",
                    )
                }

                Spacer(Modifier.height(14.dp))

                // 2. Display Over Other Apps (Explicitly NOT required)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "Display Over Other Apps",
                        color = colors.textPrimary,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 13.5.sp,
                    )
                    PathBadge(
                        text = "NOT NEEDED",
                        tone = colors.textMuted,
                        bgColor = colors.surfaceElevated,
                    )
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    "PATH LOCK uses Android's built-in Accessibility Overlay window, so the separate SYSTEM_ALERT_WINDOW permission is not required.",
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )

                Spacer(Modifier.height(14.dp))

                // 3. Usage Access (Optional)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        lang.tx("Usage Access (Optional)", "صلاحية الاستخدام (اختياري)", "Accès usage (optionnel)"),
                        color = colors.textPrimary,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 13.5.sp,
                    )
                    PathBadge(
                        text = if (perms.usageAccessGranted) "GRANTED" else "OPTIONAL",
                        tone = if (perms.usageAccessGranted) PathPalette.Black else colors.textMuted,
                        bgColor = if (perms.usageAccessGranted) PathPalette.Yellow else colors.surfaceElevated,
                    )
                }
                Spacer(Modifier.height(4.dp))
                val avgText = if (m.status == "granted") {
                    "${PathScoringEngine.formatMinutes(m.dailyAverageMinutes)} (${m.periodLabel})"
                } else {
                    "Not granted — used only for 7-day average screen time and fallback reminders"
                }
                Text(avgText, color = if (m.status == "granted") PathPalette.Yellow else colors.textMuted, fontSize = 12.sp)
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PathSecondaryButton(
                        text = lang.tx("Usage Settings", "إعدادات الاستخدام", "Accès usage"),
                        modifier = Modifier.weight(1f),
                        onClick = { vm.permissionHelper?.openUsageAccessSettings() },
                        testTag = "path_lock_usage_settings_button",
                    )
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        PathSecondaryButton(
                            text = if (perms.notificationsGranted) {
                                lang.tx("Alerts On", "التنبيهات مفعّلة", "Alertes actives")
                            } else {
                                lang.tx("Allow Alerts", "السماح بالتنبيهات", "Notifications")
                            },
                            modifier = Modifier.weight(1f),
                            onClick = { notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) },
                            testTag = "path_lock_notifications_button",
                        )
                    }
                }
                notifStatus?.let {
                    Spacer(Modifier.height(6.dp))
                    Text(it, color = PathPalette.Yellow, fontSize = 12.sp)
                }
            }
        }

        // Auto-schedule card (existing feature preserved)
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
                PathSecondaryButton(
                    text = lang.tx("Save Schedule", "حفظ الجدول", "Enregistrer"),
                    onClick = {
                        scope.launch { vm.repository.updatePathLockSchedule(lock.scheduleEnabled, schedStart, schedEnd) }
                    },
                )
            }
        }

        // Always-Allowed Emergency Whitelist
        item {
            PathCard {
                Text(
                    lang.tx("Always Allowed", "مسموح دائماً", "Toujours autorisé"),
                    color = colors.textPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    "Phone / Dialer • Android Settings • Emergency • System Messaging • PATH • Private DMs & Replies • Your Own Video Uploads",
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )
            }
        }

        // Automatic platform coverage summary (NO individual app selection toggles)
        item {
            Text(
                lang.tx("Automatic Protection Coverage", "التغطية التلقائية للمنصات", "Couverture automatique"),
                color = colors.textPrimary,
                fontFamily = PathThemeTokens.displayFont,
                fontWeight = FontWeight.Bold,
                fontSize = 16.sp,
            )
            Text(
                lang.tx(
                    "Rules apply automatically to all supported platforms when PATH LOCK is active — no app selection needed.",
                    "تُطبّق القواعد تلقائياً على جميع المنصات المدعومة عند تفعيل PATH LOCK.",
                    "Les règles s'appliquent automatiquement à toutes les plateformes prises en charge.",
                ),
                color = colors.textMuted,
                fontSize = 12.sp,
            )
        }

        items(PathLockContentClassifier.SUPPORTED_PLATFORMS, key = { it.id }) { platform ->
            val installed = platform.packages.any { vm.screenTimeGateway.isPackageInstalled(it) }
            PathCard {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            platform.name,
                            color = colors.textPrimary,
                            fontWeight = FontWeight.Bold,
                            fontSize = 15.5.sp,
                        )
                        PathBadge(
                            text = if (installed) "INSTALLED" else "AUTO-READY",
                            tone = if (installed) PathPalette.Black else colors.textMuted,
                            bgColor = if (installed) PathPalette.Yellow else colors.surfaceElevated,
                        )
                    }
                    Text(
                        "Blocked: ${platform.blockedSections.joinToString(", ")}",
                        color = PathPalette.Yellow,
                        fontSize = 12.sp,
                    )
                    Text(
                        "Kept open: ${platform.preservedSections.joinToString(", ")}",
                        color = colors.textPrimary,
                        fontSize = 12.sp,
                    )
                    Text(
                        "Honest capability: ${platform.capabilityLevel}. ${platform.limitationNote}",
                        color = colors.textMuted,
                        fontSize = 11.5.sp,
                    )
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
    val expected = PathLockStateController.expectedParagraph(lang)

    var challenge by remember(lang) {
        mutableStateOf(DeactivationChallengeState(language = lang))
    }

    // Countdown runs ONLY after the user submits valid paragraph text.
    // PATH LOCK remains ACTIVE until the countdown finishes at 0.
    LaunchedEffect(challenge.countdownActive) {
        if (!challenge.countdownActive) return@LaunchedEffect
        while (challenge.countdownActive && !challenge.completed) {
            delay(1000L)
            challenge = challenge.tickSecond()
        }
    }

    // Trigger deactivation ONLY when the countdown genuinely reaches 0.
    LaunchedEffect(challenge.completed) {
        if (challenge.completed) {
            vm.deactivatePathLock()
        }
    }

    val feedback = challenge.feedback

    BackHandler {
        if (challenge.countdownActive) {
            challenge = challenge.cancelCountdown()
        } else {
            vm.closeOverlay()
        }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .safeDrawingPadding(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            PathTopBar(
                title = lang.tx("Deactivate PATH LOCK", "إلغاء تفعيل PATH LOCK", "Désactiver"),
                onBack = {
                    if (challenge.countdownActive) {
                        challenge = challenge.cancelCountdown()
                    } else {
                        vm.closeOverlay()
                    }
                },
            )
        }
        item {
            PathCard(accentBorder = true) {
                Text(
                    lang.tx(
                        "Enter this exact paragraph to enable the 10-second unlock countdown:",
                        "اكتب هذه العبارة تماماً لتفعيل العد التنازلي (10 ثوانٍ):",
                        "Saisissez exactement cette phrase pour démarrer le compte à rebours de 10 s :",
                    ),
                    color = colors.textMuted,
                    fontSize = 12.5.sp,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    expected,
                    color = PathPalette.Yellow,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
        item {
            PathTextField(
                value = challenge.typed,
                onValueChange = { challenge = challenge.onTypedChanged(it) },
                label = lang.tx("Confirmation Paragraph", "نص التأكيد", "Confirmation"),
                singleLine = false,
                minLines = 4,
                testTag = "lock_deactivation_input",
            )
        }
        item {
            val statusText = when {
                challenge.completed -> lang.tx("Deactivating PATH LOCK…", "جارٍ إلغاء التفعيل…", "Désactivation…")
                challenge.countdownActive -> lang.tx(
                    "PATH LOCK stays active during countdown: ${challenge.countdownRemainingSeconds}s remaining…",
                    "يبقى PATH LOCK مفعّلاً خلال العد: ${challenge.countdownRemainingSeconds} ثانية…",
                    "PATH LOCK reste actif : ${challenge.countdownRemainingSeconds}s restantes…",
                )
                challenge.paragraphValid -> lang.tx(
                    "Paragraph verified! Tap the button below to start the 10-second countdown.",
                    "تم التحقق من النص! اضغط لبدء العد التنازلي.",
                    "Texte validé ! Touchez ci-dessous pour démarrer le compte à rebours.",
                )
                challenge.typed.isEmpty() -> lang.tx(
                    "Type or paste the paragraph above (smart quotes & line breaks are handled automatically).",
                    "اكتب أو الصق العبارة أعلاه.",
                    "Saisissez ou collez le paragraphe ci-dessus.",
                )
                feedback.firstMismatchWordIndex != null -> lang.tx(
                    "Not matching yet — check around word #${feedback.firstMismatchWordIndex} (${feedback.matchedPrefixLength}/${feedback.expectedLength} chars matched).",
                    "غير مطابق بعد — راجع الكلمة رقم ${feedback.firstMismatchWordIndex} (${feedback.matchedPrefixLength}/${feedback.expectedLength}).",
                    "Pas encore conforme — vérifiez vers le mot #${feedback.firstMismatchWordIndex} (${feedback.matchedPrefixLength}/${feedback.expectedLength}).",
                )
                else -> lang.tx(
                    "Keep typing (${feedback.matchedPrefixLength}/${feedback.expectedLength} chars matched).",
                    "أكمل الكتابة (${feedback.matchedPrefixLength}/${feedback.expectedLength}).",
                    "Continuez (${feedback.matchedPrefixLength}/${feedback.expectedLength}).",
                )
            }
            Text(
                text = statusText,
                color = when {
                    challenge.paragraphValid || challenge.countdownActive || challenge.completed -> PathPalette.Yellow
                    else -> colors.textMuted
                },
                fontSize = 13.sp,
                fontWeight = if (challenge.paragraphValid || challenge.countdownActive) FontWeight.SemiBold else FontWeight.Normal,
                modifier = Modifier.testTag("lock_deactivation_status_text"),
            )
        }
        if (challenge.countdownActive) {
            item {
                PathCard(selected = true, accentBorder = true) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "${challenge.countdownRemainingSeconds}",
                            color = PathPalette.Yellow,
                            fontFamily = PathThemeTokens.displayFont,
                            fontWeight = FontWeight.Black,
                            fontSize = 56.sp,
                            modifier = Modifier.testTag("lock_deactivation_countdown_value"),
                        )
                        Text(
                            lang.tx(
                                "PATH LOCK remains active until the timer reaches 0.",
                                "يبقى PATH LOCK مفعّلاً حتى يصل العداد إلى 0.",
                                "PATH LOCK reste actif jusqu'à 0.",
                            ),
                            color = colors.textMuted,
                            fontSize = 12.5.sp,
                        )
                        PathSecondaryButton(
                            text = lang.tx("Cancel Unlock & Stay Focused", "إلغاء والبقاء في وضع التركيز", "Annuler"),
                            onClick = { challenge = challenge.cancelCountdown() },
                            testTag = "lock_deactivation_cancel_button",
                        )
                    }
                }
            }
        }
        item {
            PathPrimaryButton(
                text = when {
                    challenge.countdownActive -> lang.tx(
                        "Unlocking in ${challenge.countdownRemainingSeconds}s…",
                        "إلغاء التفعيل خلال ${challenge.countdownRemainingSeconds}ث…",
                        "Déverrouillage dans ${challenge.countdownRemainingSeconds}s…",
                    )
                    else -> lang.tx(
                        "Start 10s Unlock Countdown",
                        "بدء عدّ إلغاء التفعيل (10ث)",
                        "Démarrer le compte à rebours (10s)",
                    )
                },
                enabled = challenge.canStartCountdown,
                onClick = { challenge = challenge.startCountdown() },
                testTag = "lock_deactivation_confirm_button",
            )
        }
    }
}

@Composable
fun PathLockSetupTutorialOverlay(
    snapshot: PathAppSnapshot,
    ui: PathUiState,
    vm: PathViewModel,
) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val content = PathLockTutorial.content(lang)
    val perms = ui.pathLockPermissions
    val setupStatus = PathLockTutorial.resolveStatus(perms)
    val statusText = PathLockTutorial.statusLabel(setupStatus, lang)

    LaunchedEffect(Unit) {
        vm.refreshPathLockPermissions()
    }

    val statusTone = when (setupStatus) {
        AccessibilitySetupStatus.CONNECTED_AND_READY -> PathPalette.Black
        AccessibilitySetupStatus.ENABLED_NOT_CONNECTED -> PathPalette.Yellow
        AccessibilitySetupStatus.NOT_ENABLED -> PathPalette.ErrorDarkText
    }
    val statusBg = when (setupStatus) {
        AccessibilitySetupStatus.CONNECTED_AND_READY -> PathPalette.Yellow
        AccessibilitySetupStatus.ENABLED_NOT_CONNECTED -> PathPalette.Yellow.copy(alpha = 0.14f)
        AccessibilitySetupStatus.NOT_ENABLED -> PathPalette.ErrorDarkBg
    }

    BackHandler { vm.closeOverlay() }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .safeDrawingPadding(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            PathTopBar(title = content.screenTitle, onBack = vm::closeOverlay)
        }

        // Live 3-state Accessibility Service readiness card
        item {
            PathCard(selected = setupStatus == AccessibilitySetupStatus.CONNECTED_AND_READY, accentBorder = true) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        lang.tx("Service Status", "حالة الخدمة", "Statut du service"),
                        color = colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp,
                    )
                    PathBadge(
                        text = statusText,
                        tone = statusTone,
                        bgColor = statusBg,
                        modifier = Modifier.testTag("lock_tutorial_status_badge"),
                    )
                }
                if (setupStatus == AccessibilitySetupStatus.NOT_ENABLED && ui.pathLockOpenedSettings) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = content.returnedWithoutEnablingNote,
                        color = PathPalette.ErrorDarkText,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.testTag("lock_tutorial_returned_warning"),
                    )
                } else if (setupStatus == AccessibilitySetupStatus.ENABLED_NOT_CONNECTED) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = PathLockStateController.ENABLED_NOT_CONNECTED_MESSAGE,
                        color = PathPalette.Yellow,
                        fontSize = 12.5.sp,
                    )
                } else if (setupStatus == AccessibilitySetupStatus.CONNECTED_AND_READY) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = lang.tx(
                            "PATH LOCK is connected and ready. Return to PATH LOCK to activate protection.",
                            "خدمة PATH LOCK متصلة وجاهزة. عُد إلى شاشة PATH LOCK لتفعيل الحماية.",
                            "PATH LOCK est connecté et prêt. Revenez à PATH LOCK pour activer la protection.",
                        ),
                        color = PathPalette.Yellow,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }

        // Intro: what Accessibility is & why PATH LOCK needs it
        item {
            PathCard {
                Text(
                    content.introHeading,
                    color = colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.5.sp,
                )
                Spacer(Modifier.height(6.dp))
                Text(content.introBody, color = colors.textMuted, fontSize = 13.sp)
                Spacer(Modifier.height(8.dp))
                Text(content.manualNote, color = PathPalette.Yellow, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
                Text(content.privacyNote, color = colors.textPrimary, fontSize = 12.sp)
                Spacer(Modifier.height(6.dp))
                Text(content.overlayPermissionNote, color = colors.textMuted, fontSize = 12.sp)
            }
        }

        // Numbered beginner-friendly steps
        items(content.steps, key = { it.number }) { step ->
            val stepIcon = when (step.number) {
                1 -> Icons.Default.Settings
                2 -> Icons.Default.Apps
                3 -> Icons.Default.ToggleOn
                4 -> Icons.Default.CheckCircle
                else -> Icons.Default.VerifiedUser
            }
            PathCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(PathPalette.Yellow),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "${step.number}",
                            color = PathPalette.Black,
                            fontFamily = PathThemeTokens.displayFont,
                            fontWeight = FontWeight.Black,
                            fontSize = 16.sp,
                        )
                    }
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(
                                imageVector = stepIcon,
                                contentDescription = null,
                                tint = PathPalette.Yellow,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = step.title,
                                color = colors.textPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 14.5.sp,
                            )
                        }
                        Text(
                            text = step.description,
                            color = colors.textMuted,
                            fontSize = 12.5.sp,
                        )
                    }
                }
            }
        }

        // Plain-language explanation of Android's confirmation dialog
        item {
            PathCard {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Default.Security,
                        contentDescription = null,
                        tint = PathPalette.Yellow,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        content.confirmationHeading,
                        color = colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp,
                    )
                }
                Spacer(Modifier.height(6.dp))
                Text(content.confirmationBody, color = colors.textMuted, fontSize = 12.5.sp)
            }
        }

        // Action buttons
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                PathPrimaryButton(
                    text = content.openSettingsButton,
                    onClick = { vm.openPathLockAccessibilitySettings() },
                    testTag = "lock_tutorial_open_settings_button",
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PathSecondaryButton(
                        text = content.checkAgainButton,
                        modifier = Modifier.weight(1f),
                        onClick = { vm.refreshPathLockPermissions() },
                        testTag = "lock_tutorial_refresh_button",
                    )
                    PathSecondaryButton(
                        text = content.doneButton,
                        modifier = Modifier.weight(1f),
                        onClick = vm::closeOverlay,
                        testTag = "lock_tutorial_done_button",
                    )
                }
            }
        }
    }
}
