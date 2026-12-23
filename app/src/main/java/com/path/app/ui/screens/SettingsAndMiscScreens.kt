package com.path.app.ui.screens

import android.Manifest
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.path.app.data.local.LocalPathStore
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import com.path.app.ui.components.*
import com.path.app.ui.state.PathUiState
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.launch
import java.io.File
import java.util.UUID

@Composable
fun SettingsProfileScreen(
    snapshot: PathAppSnapshot,
    ui: PathUiState,
    vm: PathViewModel,
) {
    val colors = PathThemeTokens.colors
    val s = snapshot.settings
    val lang = s.language
    val user = snapshot.currentUser
    val scope = rememberCoroutineScope()
    val notifPrefs = snapshot.notificationPreferences ?: NotificationPreferencesRecord(user?.id ?: "local")

    var editName by remember(user?.fullName) { mutableStateOf(user?.fullName.orEmpty()) }
    var editEmail by remember(user?.email) { mutableStateOf(user?.email.orEmpty()) }
    var parentCode by remember { mutableStateOf("") }
    var parentMsg by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }

    val avatarPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            scope.launch { vm.repository.updateProfile(editName, editEmail, uri.toString()) }
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 110.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(lang.tx("Profile & Settings", "الحساب والإعدادات", "Profil & Paramètres"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 24.sp)
        }
        // Account Profile & Avatar Editor
        item {
            PathCard(accentBorder = true) {
                Text(user?.fullName?.ifBlank { user.username } ?: "PATH User", color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                Text("@${user?.username.orEmpty()} • ${user?.role?.name ?: "USER"}", color = PathPalette.Yellow, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(10.dp))
                PathTextField(editName, { editName = it }, lang.tx("Full Name", "الاسم الكامل", "Nom complet"))
                Spacer(Modifier.height(6.dp))
                PathTextField(editEmail, { editEmail = it }, lang.tx("Email", "البريد الإلكتروني", "E-mail"))
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PathSecondaryButton(lang.tx("Save Profile", "حفظ الملف", "Enregistrer"), modifier = Modifier.weight(1f), onClick = {
                        scope.launch { vm.repository.updateProfile(editName, editEmail, null) }
                    })
                    PathSecondaryButton(lang.tx("Photo", "صورة", "Photo"), modifier = Modifier.weight(1f), onClick = {
                        avatarPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    })
                }
            }
        }
        // Linked Sign-In Methods (Dual Auth)
        item {
            val ctx = LocalContext.current
            val providers = remember(ui.isBusy, user?.id) { vm.currentAuthProviders() }
            val hasGoogle = providers.any { it.contains("google") }
            var showLinkPassword by remember { mutableStateOf(false) }
            var linkUser by remember(user?.username) { mutableStateOf(user?.username.orEmpty()) }
            var linkPass by remember { mutableStateOf("") }
            var linkEmail by remember(user?.email) { mutableStateOf(user?.email.orEmpty()) }
            PathCard {
                Text(lang.tx("Sign-In Methods", "طرق تسجيل الدخول", "Méthodes de connexion"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(
                    if (hasGoogle) lang.tx("Google account linked.", "تم ربط حساب Google.", "Compte Google associé.")
                    else lang.tx("Link Google or a password so you can sign in with either.", "اربط Google أو كلمة مرور للدخول بأي طريقة.", "Associez Google ou un mot de passe."),
                    color = colors.textMuted,
                    fontSize = 12.sp,
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!hasGoogle) {
                        PathSecondaryButton(
                            lang.tx("Link Google", "ربط Google", "Lier Google"),
                            modifier = Modifier.weight(1f),
                            enabled = !ui.isBusy,
                            onClick = { vm.linkGoogleAccount(ctx) },
                            testTag = "settings_link_google_button",
                        )
                    }
                    PathSecondaryButton(
                        lang.tx("Set Password", "تعيين كلمة مرور", "Définir mot de passe"),
                        modifier = Modifier.weight(1f),
                        enabled = !ui.isBusy,
                        onClick = { showLinkPassword = !showLinkPassword },
                        testTag = "settings_link_password_toggle",
                    )
                }
                if (showLinkPassword) {
                    Spacer(Modifier.height(8.dp))
                    PathTextField(linkUser, { linkUser = it }, lang.tx("Username", "اسم المستخدم", "Identifiant"))
                    Spacer(Modifier.height(6.dp))
                    PathTextField(linkPass, { linkPass = it }, lang.tx("New Password (6+ chars)", "كلمة مرور جديدة", "Nouveau mot de passe"), isPassword = true)
                    Spacer(Modifier.height(6.dp))
                    PathTextField(linkEmail, { linkEmail = it }, lang.tx("Recovery Email (optional)", "بريد الاستعادة (اختياري)", "E-mail (facultatif)"))
                    Spacer(Modifier.height(8.dp))
                    PathSecondaryButton(
                        lang.tx("Save Password Link", "حفظ كلمة المرور", "Enregistrer"),
                        enabled = linkUser.length >= 3 && linkPass.length >= 6 && !ui.isBusy,
                        onClick = {
                            vm.linkUsernamePassword(linkUser, linkPass, linkEmail.takeIf { it.isNotBlank() })
                            linkPass = ""
                            showLinkPassword = false
                        },
                        testTag = "settings_link_password_submit",
                    )
                }
            }
        }
        // Appearance & Accessibility
        item {
            PathCard {
                Text(lang.tx("Appearance & Accessibility", "المظهر وإمكانية الوصول", "Apparence"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ThemeMode.entries.forEach { mode ->
                        PathBadge(mode.name, tone = if (s.themeMode == mode) PathPalette.Black else colors.textPrimary, bgColor = if (s.themeMode == mode) PathPalette.Yellow else colors.surfaceElevated, modifier = Modifier.clickable { scope.launch { vm.repository.updateSettings { it.copy(themeMode = mode) } } })
                    }
                }
                PathSettingSwitchRow(lang.tx("High Contrast (Pure Black)", "تباين عالٍ", "Contraste élevé"), checked = s.contrast == AppearanceContrast.HIGH_CONTRAST, onCheckedChange = { on -> scope.launch { vm.repository.updateSettings { it.copy(contrast = if (on) AppearanceContrast.HIGH_CONTRAST else AppearanceContrast.STANDARD) } } })
                PathSettingSwitchRow(lang.tx("Compact Density", "عرض مدمج", "Densité compacte"), checked = s.density == AppearanceDensity.COMPACT, onCheckedChange = { on -> scope.launch { vm.repository.updateSettings { it.copy(density = if (on) AppearanceDensity.COMPACT else AppearanceDensity.COMFORTABLE) } } })
                PathSettingSwitchRow(lang.tx("Reduced Motion", "تقليل الحركة", "Réduire les animations"), checked = s.motion == AppearanceMotion.REDUCE, onCheckedChange = { on -> scope.launch { vm.repository.updateSettings { it.copy(motion = if (on) AppearanceMotion.REDUCE else AppearanceMotion.FULL) } } })
            }
        }
        // Language & Week Start & Privacy
        item {
            PathCard {
                Text(lang.tx("Language & Privacy", "اللغة والخصوصية", "Langue & Confidentialité"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf(AppLanguage.EN to "English", AppLanguage.AR to "العربية (RTL)", AppLanguage.FR to "Français").forEach { (l, label) ->
                        PathBadge(label, tone = if (lang == l) PathPalette.Black else colors.textPrimary, bgColor = if (lang == l) PathPalette.Yellow else colors.surfaceElevated, modifier = Modifier.clickable { vm.previewLanguage(l) })
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("saturday", "sunday", "monday").forEach { d ->
                        PathBadge(d.replaceFirstChar { it.uppercase() }, tone = if (snapshot.weekStartsOn == d) PathPalette.Black else colors.textPrimary, bgColor = if (snapshot.weekStartsOn == d) PathPalette.Yellow else colors.surfaceElevated, modifier = Modifier.clickable {
                            scope.launch { vm.repository.updatePrivacy(snapshot.profileVisibility, snapshot.allowFriendRequests, d) }
                        })
                    }
                }
                PathSettingSwitchRow(lang.tx("Allow friend requests", "السماح بطلبات الصداقة", "Autoriser demandes d'amis"), checked = snapshot.allowFriendRequests, onCheckedChange = { on ->
                    scope.launch { vm.repository.updatePrivacy(snapshot.profileVisibility, on, snapshot.weekStartsOn) }
                })
            }
        }
        // Sound, Notifications & Quiet Hours
        item {
            PathCard {
                Text(lang.tx("Sound & Notification Preferences", "الصوت والتنبيهات وساعات الهدوء", "Sons & notifications"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                PathSettingSwitchRow(lang.tx("Sound effects", "المؤثرات الصوتية", "Effets sonores"), checked = s.soundEffectsEnabled, onCheckedChange = { on -> scope.launch { vm.repository.updateSettings { it.copy(soundEffectsEnabled = on) } } })
                PathSettingSwitchRow(lang.tx("Achievement chimes", "صوت الإنجازات", "Succès"), checked = s.achievementSoundEnabled, onCheckedChange = { on -> scope.launch { vm.repository.updateSettings { it.copy(achievementSoundEnabled = on) } } })
                PathSettingSwitchRow(lang.tx("Focus timer chimes", "صوت مؤقت التركيز", "Sons minuteur"), checked = s.focusSoundEnabled, onCheckedChange = { on -> scope.launch { vm.repository.updateSettings { it.copy(focusSoundEnabled = on) } } })
                PathSettingSwitchRow(lang.tx("Low-mark alerts (<50%)", "تنبيهات أقل من 50%", "Alertes < 50%"), checked = s.lowMarkAlertsEnabled, onCheckedChange = { on -> scope.launch { vm.repository.updateSettings { it.copy(lowMarkAlertsEnabled = on) } } })
                PathSettingSwitchRow(lang.tx("Quiet hours (22:00–07:00)", "ساعات الهدوء", "Heures silencieuses"), checked = notifPrefs.quietHoursEnabled, onCheckedChange = { on ->
                    scope.launch { vm.repository.updateNotificationPreferences(notifPrefs.copy(quietHoursEnabled = on)) }
                })
            }
        }
        if (user?.role == UserRole.STUDENT) {
            item {
                PathCard {
                    Text(lang.tx("Parent Access Approval", "موافقة ربط ولي الأمر", "Accès parent"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(8.dp))
                    PathTextField(parentCode, { parentCode = it }, lang.tx("Enter Parent Invite Code", "كود الدعوة", "Code parent"), placeholder = "ABC123")
                    Spacer(Modifier.height(8.dp))
                    PathSecondaryButton(lang.tx("Approve Parent Link", "الموافقة على الربط", "Approuver"), enabled = parentCode.length >= 4, onClick = {
                        scope.launch {
                            when (val r = vm.repository.approveParentInvite(parentCode)) {
                                is PathResult.Success -> { parentMsg = "Linked successfully."; parentCode = "" }
                                is PathResult.Error -> parentMsg = r.message
                            }
                        }
                    })
                    parentMsg?.let { Spacer(Modifier.height(6.dp)); Text(it, color = PathPalette.Yellow, fontSize = 12.sp) }
                }
            }
        }
        // Active Sessions
        if (snapshot.sessions.isNotEmpty()) {
            item {
                PathCard {
                    Text(lang.tx("Active Sessions", "الجلسات النشطة", "Sessions actives"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    snapshot.sessions.forEach { ses ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("${ses.deviceLabel}${if (ses.isCurrent) " (Current)" else ""}", color = colors.textSecondary, fontSize = 12.5.sp)
                            if (!ses.isCurrent) {
                                PathBadge("Revoke", tone = colors.errorText, modifier = Modifier.clickable { scope.launch { vm.repository.revokeSession(ses.id) } })
                            }
                        }
                    }
                    if (snapshot.sessions.size > 1) {
                        Spacer(Modifier.height(6.dp))
                        PathSecondaryButton(lang.tx("Revoke Other Sessions", "إلغاء باقي الجلسات", "Révoquer les autres"), onClick = { scope.launch { vm.repository.revokeOtherSessions() } })
                    }
                }
            }
        }
        // Data Backup, SHA-256 Verify, Restore & Render Sync
        item {
            PathCard {
                Text(lang.tx("Data Backup (66 Entities) & Render Sync", "النسخ الاحتياطي والمزامنة", "Sauvegarde et synchro"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                PathSecondaryButton(lang.tx("Create Local SHA-256 Backup", "إنشاء نسخة احتياطية محلية", "Créer une sauvegarde"), onClick = { vm.createBackup() }, icon = Icons.Default.Backup)
                Spacer(Modifier.height(8.dp))
                PathSecondaryButton(lang.tx("Check Render Backend (path8.onrender.com)", "فحص اتصال خادم Render", "Tester Render"), onClick = { vm.syncRender() }, icon = Icons.Default.Sync)
                ui.feedbackInfo?.let { Spacer(Modifier.height(6.dp)); Text(it, color = PathPalette.Yellow, fontSize = 12.sp) }
                ui.feedbackError?.let { Spacer(Modifier.height(6.dp)); PathErrorBanner(it) }
                if (snapshot.backups.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    snapshot.backups.take(4).forEach { b ->
                        Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                            Text("• ${b.fileName} (${b.itemCount} items, ${b.sha256.take(8)}…)", color = colors.textMuted, fontSize = 11.5.sp)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                PathBadge("Verify SHA-256", tone = PathPalette.Yellow, modifier = Modifier.clickable { vm.verifyBackup(b) })
                                PathBadge("Restore", tone = colors.textPrimary, bgColor = colors.surfaceElevated, modifier = Modifier.clickable { vm.restoreBackup(b) })
                            }
                        }
                    }
                }
            }
        }
        item {
            PathSecondaryButton(lang.tx("Sign Out", "تسجيل الخروج", "Déconnexion"), onClick = { vm.logout() }, icon = Icons.Default.Logout, testTag = "settings_sign_out_button")
        }
        item {
            if (!confirmDelete) {
                PathSecondaryButton(lang.tx("Delete Local Account Data", "حذف بيانات الحساب المحلية", "Supprimer données locales"), onClick = { confirmDelete = true })
            } else {
                PathCard(accentBorder = true) {
                    Text(lang.tx("Confirm wiping all local cached PATH data?", "هل تؤكد مسح كافة البيانات المحلية؟", "Confirmer la suppression locale ?"), color = colors.errorText, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PathSecondaryButton(lang.tx("Cancel", "إلغاء", "Annuler"), modifier = Modifier.weight(1f), onClick = { confirmDelete = false })
                        PathPrimaryButton(lang.tx("Delete", "حذف", "Supprimer"), modifier = Modifier.weight(1f), onClick = { vm.deleteAccount() })
                    }
                }
            }
        }
    }
}

@Composable
fun NotificationsOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val scope = rememberCoroutineScope()
    BackHandler { vm.closeOverlay() }
    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = "Notifications", onBack = vm::closeOverlay)
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (snapshot.notifications.isNotEmpty()) {
                item { PathSecondaryButton("Mark all read", onClick = { scope.launch { vm.repository.markAllNotificationsRead() } }) }
            }
            if (snapshot.notifications.isEmpty()) {
                item { PathCard { Text("You're all caught up.", color = colors.textMuted) } }
            } else {
                items(snapshot.notifications, key = { it.id }) { n ->
                    PathCard(accentBorder = !n.read, onClick = { scope.launch { vm.repository.markNotificationRead(n.id) } }) {
                        Text(n.title, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        Text(n.body, color = colors.textMuted, fontSize = 13.sp)
                    }
                }
            }
        }
    }
}

@Composable
fun AchievementsOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    BackHandler { vm.closeOverlay() }
    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = lang.tx("Achievements", "الإنجازات", "Succès"), onBack = vm::closeOverlay)
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items(snapshot.achievements, key = { it.id }) { a ->
                PathCard(selected = a.unlocked) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(if (lang == AppLanguage.AR) a.titleAr else a.title, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                            Text(if (lang == AppLanguage.AR) a.descriptionAr else a.description, color = colors.textMuted, fontSize = 12.5.sp)
                        }
                        PathBadge(if (a.unlocked) "UNLOCKED" else "${a.progress.toInt()}/${a.target.toInt()}", tone = if (a.unlocked) PathPalette.Yellow else colors.textMuted)
                    }
                }
            }
        }
    }
}

@Composable
fun SearchOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    var query by remember { mutableStateOf("") }
    val q = query.trim().lowercase()
    BackHandler { vm.closeOverlay() }
    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = "Smart Search", onBack = vm::closeOverlay)
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            PathTextField(query, { query = it }, "Search tasks, classrooms, groups, assignments", placeholder = "Physics...")
            if (q.isNotBlank()) {
                val matchedTasks = snapshot.tasks.filter { it.title.lowercase().contains(q) || it.subject.lowercase().contains(q) }
                val matchedClasses = snapshot.classrooms.filter { it.name.lowercase().contains(q) || it.subject.lowercase().contains(q) }
                val matchedGroups = snapshot.groups.filter { it.name.lowercase().contains(q) }
                val matchedSmart = snapshot.smartMarkAssignments.filter { it.title.lowercase().contains(q) || it.subject.lowercase().contains(q) }
                Text("${matchedTasks.size} tasks • ${matchedClasses.size} classrooms • ${matchedGroups.size} groups • ${matchedSmart.size} SmartMark", color = colors.textMuted, fontSize = 12.5.sp)
                matchedTasks.take(5).forEach { t -> PathCard { Text("Task: ${t.title}", color = colors.textPrimary) } }
                matchedClasses.take(5).forEach { c -> PathCard { Text("Classroom: ${c.name}", color = colors.textPrimary) } }
                matchedGroups.take(5).forEach { g -> PathCard { Text("Group: ${g.name}", color = colors.textPrimary) } }
                matchedSmart.take(5).forEach { s -> PathCard { Text("SmartMark: ${s.title}", color = colors.textPrimary) } }
            }
        }
    }
}

@Composable
fun ScannerOverlay(vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val context = LocalContext.current
    var status by remember { mutableStateOf("Ready to scan a worksheet page with your camera or pick from gallery.") }
    val scannedPages = remember { mutableStateListOf<SmartMarkScanOriginalRecord>() }
    var pendingCaptureUri by remember { mutableStateOf<Uri?>(null) }

    val cameraLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = pendingCaptureUri
        if (ok && uri != null) {
            val bytes = runCatching { context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0) }.getOrDefault(ByteArray(0))
            val sha = LocalPathStore.sha256Hex(bytes)
            scannedPages.add(
                SmartMarkScanOriginalRecord(
                    id = "scan_${UUID.randomUUID().toString().take(8)}",
                    assignmentId = "staged",
                    submissionId = "staged",
                    pageIndex = scannedPages.size + 1,
                    fileName = "scan_page_${scannedPages.size + 1}.jpg",
                    sha256 = sha,
                )
            )
            status = "Captured page ${scannedPages.size} (SHA-256 ${sha.take(8)}…)."
        }
    }

    val cameraPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            val dir = File(context.cacheDir, "scans").apply { mkdirs() }
            val file = File(dir, "path_scan_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            pendingCaptureUri = uri
            cameraLauncher.launch(uri)
        } else {
            status = "Camera permission denied. Use the zero-permission Photo Picker below."
        }
    }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            val bytes = runCatching { context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0) }.getOrDefault(ByteArray(0))
            val sha = LocalPathStore.sha256Hex(bytes)
            scannedPages.add(
                SmartMarkScanOriginalRecord(
                    id = "scan_${UUID.randomUUID().toString().take(8)}",
                    assignmentId = "staged",
                    submissionId = "staged",
                    pageIndex = scannedPages.size + 1,
                    fileName = "gallery_page_${scannedPages.size + 1}.jpg",
                    sha256 = sha,
                )
            )
            status = "Added page ${scannedPages.size} from gallery (SHA-256 ${sha.take(8)}…)."
        }
    }

    BackHandler { vm.closeOverlay() }
    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        PathTopBar(title = "PATH Scan", onBack = vm::closeOverlay)
        PathCard(accentBorder = true) {
            Text(status, color = colors.textPrimary, fontSize = 14.sp)
            Text("Multipage scans are SHA-256 stamped and ready for SmartMark/VOLT multimodal upload.", color = colors.textMuted, fontSize = 12.sp)
        }
        PathPrimaryButton("Capture Page (Camera)", onClick = { cameraPerm.launch(Manifest.permission.CAMERA) }, icon = Icons.Default.CameraAlt)
        PathSecondaryButton("Pick Photo (Zero-Permission Picker)", onClick = { photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, icon = Icons.Default.PhotoLibrary)
        if (scannedPages.isNotEmpty()) {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(scannedPages, key = { it.id }) { p ->
                    PathCard {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Column {
                                Text("Page ${p.pageIndex}: ${p.fileName}", color = colors.textPrimary, fontWeight = FontWeight.Bold)
                                Text("SHA-256: ${p.sha256.take(16)}…", color = colors.textMuted, fontSize = 11.5.sp)
                            }
                            PathBadge("Remove", tone = colors.errorText, modifier = Modifier.clickable { scannedPages.remove(p) })
                        }
                    }
                }
            }
        }
    }
}
