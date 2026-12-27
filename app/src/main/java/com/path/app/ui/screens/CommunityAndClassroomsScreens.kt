package com.path.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.util.UUID

@Composable
fun CommunityGroupsScreen(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    var activeSection by remember { mutableIntStateOf(0) } // 0 Groups, 1 Friends, 2 Leaderboards
    var groupName by remember { mutableStateOf("") }
    var groupDesc by remember { mutableStateOf("") }
    var joinGroupCode by remember { mutableStateOf("") }
    var friendUsername by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf<String?>(null) }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(colors.background),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 110.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.windowInsetsPadding(WindowInsets.statusBars))
            Text(lang.tx("Community", "المجتمع", "Communauté"), color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 24.sp)
            Text(lang.tx("Friends, study groups, classrooms & PATH Challenges.", "الأصدقاء والمجموعات والفصول وتحديات PATH.", "Amis, groupes, classes et défis."), color = colors.textMuted, fontSize = 13.5.sp)
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PathCard(modifier = Modifier.weight(1f), accentBorder = true, onClick = { vm.openOverlay(SubOverlay.CLASSROOMS) }) {
                    Text(lang.tx("Classrooms", "الفصول", "Classes"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                    Text("${snapshot.classrooms.size} ${lang.tx("joined", "منضم", "rejointes")}", color = colors.primaryText, fontSize = 12.5.sp)
                }
                PathCard(modifier = Modifier.weight(1f), accentBorder = true, onClick = { vm.openOverlay(SubOverlay.CHALLENGES) }) {
                    Text(lang.tx("Challenges", "التحديات", "Défis"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                    Text("${snapshot.challenges.size} ${lang.tx("active", "نشط", "actifs")}", color = colors.primaryText, fontSize = 12.5.sp)
                }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(
                    lang.tx("Groups", "المجموعات", "Groupes"),
                    lang.tx("Friends", "الأصدقاء", "Amis"),
                    lang.tx("Leaderboards", "المتصدرون", "Classements"),
                ).forEachIndexed { idx, label ->
                    PathBadge(
                        label,
                        tone = if (activeSection == idx) PathPalette.Black else colors.textPrimary,
                        bgColor = if (activeSection == idx) PathPalette.Yellow else colors.surfaceElevated,
                        modifier = Modifier.clickable { activeSection = idx },
                    )
                }
            }
        }
        msg?.let { item { PathCard(accentBorder = true) { Text(it, color = PathPalette.Yellow, fontSize = 12.5.sp) } } }

        when (activeSection) {
            0 -> {
                item {
                    PathCard {
                        Text(lang.tx("Create or Join Study Group", "إنشاء أو انضمام لمجموعة دراسة", "Créer ou rejoindre un groupe"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(8.dp))
                        PathTextField(groupName, { groupName = it }, lang.tx("Group Name", "اسم المجموعة", "Nom"), placeholder = "Physics Squad")
                        Spacer(Modifier.height(6.dp))
                        PathTextField(groupDesc, { groupDesc = it }, lang.tx("Description", "الوصف", "Description"), placeholder = "Daily AP revision")
                        Spacer(Modifier.height(8.dp))
                        PathPrimaryButton(
                            text = lang.tx("Create Group", "إنشاء", "Créer"),
                            enabled = groupName.isNotBlank(),
                            onClick = {
                                scope.launch {
                                    when (val r = vm.repository.createGroup(groupName, groupDesc)) {
                                        is PathResult.Success -> { msg = "Group created • Code: ${r.value.inviteCode}"; groupName = ""; groupDesc = "" }
                                        is PathResult.Error -> msg = r.message
                                    }
                                }
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
                            PathTextField(joinGroupCode, { joinGroupCode = it }, lang.tx("Invite Code", "كود الدعوة", "Code"), placeholder = "ABC123", modifier = Modifier.weight(1f))
                            PathSecondaryButton(lang.tx("Join", "انضمام", "Rejoindre"), modifier = Modifier.width(96.dp), enabled = joinGroupCode.length >= 4, onClick = {
                                scope.launch {
                                    when (val r = vm.repository.joinGroupByCode(joinGroupCode)) {
                                        is PathResult.Success -> { msg = "Joined ${r.value.name}"; joinGroupCode = "" }
                                        is PathResult.Error -> msg = r.message
                                    }
                                }
                            })
                        }
                    }
                }
                items(snapshot.groups, key = { it.id }) { g ->
                    PathCard {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(g.name, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.5.sp)
                                if (g.description.isNotBlank()) Text(g.description, color = colors.textMuted, fontSize = 12.sp)
                                Text("${g.memberNames.size} ${lang.tx("members", "أعضاء", "membres")}: ${g.memberNames.joinToString(", ")}", color = colors.textSecondary, fontSize = 11.5.sp)
                            }
                            PathBadge(g.inviteCode, tone = PathPalette.Yellow)
                        }
                        Spacer(Modifier.height(8.dp))
                        PathSecondaryButton(lang.tx("Regenerate Invite Code", "تجديد كود الدعوة", "Régénérer le code"), onClick = {
                            scope.launch {
                                when (val r = vm.repository.regenerateGroupInvite(g.id)) {
                                    is PathResult.Success -> msg = "New code for ${g.name}: ${r.value.code}"
                                    is PathResult.Error -> msg = r.message
                                }
                            }
                        })
                    }
                }
            }
            1 -> {
                item {
                    PathCard {
                        Text(lang.tx("Add Friend", "إضافة صديق", "Ajouter un ami"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(8.dp))
                        PathTextField(friendUsername, { friendUsername = it }, lang.tx("Username", "اسم المستخدم", "Identifiant"), placeholder = "classmate_username")
                        Spacer(Modifier.height(8.dp))
                        PathSecondaryButton(
                            text = lang.tx("Send Friend Request", "إرسال طلب", "Envoyer"),
                            enabled = friendUsername.length >= 3,
                            onClick = {
                                scope.launch {
                                    when (val r = vm.repository.addFriend(friendUsername)) {
                                        is PathResult.Success -> { msg = "Request sent to @${r.value.username}"; friendUsername = "" }
                                        is PathResult.Error -> msg = r.message
                                    }
                                }
                            },
                        )
                    }
                }
                items(snapshot.friends, key = { it.userId }) { f ->
                    PathCard {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Column {
                                Text("@${f.username}", color = colors.textPrimary, fontWeight = FontWeight.Bold)
                                Text("${f.points} pts • ${f.streakDays}d", color = colors.textMuted, fontSize = 12.sp)
                            }
                            PathBadge(f.status, tone = if (f.status == "accepted") PathPalette.Yellow else colors.textMuted)
                        }
                        Spacer(Modifier.height(8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (f.status == "pending") {
                                PathSecondaryButton(lang.tx("Accept", "قبول", "Accepter"), modifier = Modifier.weight(1f), onClick = { scope.launch { vm.repository.respondFriendRequest(f.userId, true) } })
                            }
                            PathSecondaryButton(lang.tx("Remove", "حذف", "Retirer"), modifier = Modifier.weight(1f), onClick = { scope.launch { vm.repository.removeFriend(f.userId) } })
                            PathSecondaryButton(lang.tx("Block", "حظر", "Bloquer"), modifier = Modifier.weight(1f), onClick = { scope.launch { vm.repository.blockUser(f.userId, f.username) } })
                        }
                    }
                }
                if (snapshot.blockedUsers.isNotEmpty()) {
                    item { Text(lang.tx("Blocked Users", "المحظورون", "Utilisateurs bloqués"), color = colors.textMuted, fontWeight = FontWeight.Bold, fontSize = 12.5.sp) }
                    items(snapshot.blockedUsers, key = { it.id }) { b ->
                        PathCard {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text("@${b.blockedUsername}", color = colors.textPrimary)
                                PathBadge(lang.tx("Unblock", "إلغاء الحظر", "Débloquer"), tone = PathPalette.Yellow, modifier = Modifier.clickable { scope.launch { vm.repository.unblockUser(b.blockedUserId) } })
                            }
                        }
                    }
                }
            }
            else -> {
                val ranked = (listOfNotNull(snapshot.currentUser?.let { Triple(it.fullName.ifBlank { it.username }, it.pathPoints, it.streakDays) }) +
                    snapshot.friends.filter { it.status == "accepted" }.map { Triple("@${it.username}", it.points, it.streakDays) } +
                    snapshot.classrooms.flatMap { c -> c.members.map { Triple(it.fullName, it.points, 0) } })
                    .distinctBy { it.first }
                    .sortedByDescending { it.second }
                item {
                    PathCard(accentBorder = true) {
                        Text(lang.tx("Global & Circle Leaderboard", "لوحة المتصدرين", "Classement général"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(6.dp))
                        if (ranked.isEmpty()) {
                            Text(lang.tx("Earn PATH Points from graded homework, exams, or SmartMark to climb.", "اكسب نقاط PATH من الواجبات والاختبارات لتصعد القائمة.", "Gagnez des points PATH."), color = colors.textMuted, fontSize = 12.5.sp)
                        } else {
                            ranked.forEachIndexed { idx, (name, pts, _) ->
                                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("#${idx + 1}  $name", color = if (idx == 0) PathPalette.Yellow else colors.textPrimary, fontWeight = if (idx < 3) FontWeight.Bold else FontWeight.Medium)
                                    PathBadge("$pts pts", tone = PathPalette.Yellow)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ChallengesOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf("") }
    var format by remember { mutableStateOf("1v1") }
    var duration by remember { mutableIntStateOf(7) }
    var opponent by remember { mutableStateOf("") }
    var status by remember { mutableStateOf<String?>(null) }

    BackHandler { vm.closeOverlay() }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = lang.tx("PATH Challenges", "تحديات PATH", "Défis PATH"), onBack = vm::closeOverlay)
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                Text(lang.tx("Quick Templates", "قوالب سريعة", "Modèles rapides"), color = colors.textMuted, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    snapshot.challengeTemplates.forEach { tpl ->
                        PathBadge(
                            "${tpl.title} (${tpl.defaultDurationDays}d)",
                            tone = PathPalette.Yellow,
                            modifier = Modifier.clickable {
                                title = tpl.title
                                format = tpl.defaultFormat
                                duration = tpl.defaultDurationDays
                            },
                        )
                    }
                }
            }
            item {
                PathCard(accentBorder = true) {
                    Text(lang.tx("New Challenge (2–4 participants)", "تحدٍ جديد (2–4 مشاركين)", "Nouveau défi"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(8.dp))
                    PathTextField(title, { title = it }, lang.tx("Challenge Title", "عنوان التحدي", "Titre"), placeholder = "7-Day Focus Sprint")
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("1v1", "1v1v1", "1v1v1v1").forEach { f ->
                            PathBadge(f, tone = if (format == f) PathPalette.Black else colors.textPrimary, bgColor = if (format == f) PathPalette.Yellow else colors.surfaceElevated, modifier = Modifier.clickable { format = f })
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PathConstants.APPROVED_DURATION_PRESETS.forEach { d ->
                            PathBadge("${d}d", tone = if (duration == d) PathPalette.Black else colors.textPrimary, bgColor = if (duration == d) PathPalette.Yellow else colors.surfaceElevated, modifier = Modifier.clickable { duration = d })
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    PathTextField(opponent, { opponent = it }, lang.tx("Opponent Usernames (comma-separated)", "أسماء المنافسين", "Adversaires"), placeholder = "omar, sara")
                    Spacer(Modifier.height(10.dp))
                    PathPrimaryButton(
                        text = lang.tx("Launch Challenge", "بدء التحدي", "Lancer"),
                        enabled = title.isNotBlank(),
                        onClick = {
                            scope.launch {
                                val others = opponent.split(",").map { it.trim() }.filter { it.isNotBlank() }
                                when (val r = vm.repository.createChallenge(title, format, duration, others)) {
                                    is PathResult.Success -> { status = "Created ${r.value.format} (${r.value.durationDays}d)"; title = ""; opponent = "" }
                                    is PathResult.Error -> status = r.message
                                }
                            }
                        },
                    )
                    status?.let { Spacer(Modifier.height(6.dp)); Text(it, color = colors.primaryText, fontSize = 12.sp) }
                }
            }
            items(snapshot.challenges, key = { it.id }) { c ->
                PathCard {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(c.title, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        PathBadge("${c.format} • ${c.durationDays}d", tone = PathPalette.Yellow)
                    }
                    Text("${c.startDate} → ${c.endDate}", color = colors.textMuted, fontSize = 12.sp)
                    Spacer(Modifier.height(8.dp))
                    c.participants.forEach { p ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(p.displayName, color = colors.textSecondary, fontSize = 13.sp)
                            Text("${p.totalScore}% (Comp ${p.avgCompletionPercent}% / Cons ${p.onScheduleConsistencyPercent}%)", color = PathPalette.Yellow, fontSize = 12.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ClassroomsOverlay(snapshot: PathAppSnapshot, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var subject by remember { mutableStateOf("") }
    var joinCode by remember { mutableStateOf("") }
    var status by remember { mutableStateOf<String?>(null) }

    BackHandler { vm.closeOverlay() }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = lang.tx("Classrooms (max 100)", "الفصول الدراسية", "Classes"), onBack = vm::closeOverlay)
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (snapshot.currentUser?.role == UserRole.TEACHER) {
                item {
                    PathCard(accentBorder = true) {
                        Text(lang.tx("Create Classroom", "إنشاء فصل دراسي", "Créer une classe"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(8.dp))
                        PathTextField(name, { name = it }, lang.tx("Classroom Name", "اسم الفصل", "Nom"), placeholder = "Grade 11 Physics")
                        Spacer(Modifier.height(8.dp))
                        PathTextField(subject, { subject = it }, lang.tx("Subject", "المادة", "Matière"), placeholder = "Physics")
                        Spacer(Modifier.height(10.dp))
                        PathPrimaryButton(
                            text = lang.tx("Create Classroom", "إنشاء", "Créer"),
                            enabled = name.isNotBlank(),
                            onClick = {
                                scope.launch {
                                    when (val r = vm.repository.createClassroom(name, subject, "")) {
                                        is PathResult.Success -> { status = "Created • Invite Code: ${r.value.inviteCode}"; name = ""; subject = "" }
                                        is PathResult.Error -> status = r.message
                                    }
                                }
                            },
                        )
                    }
                }
            } else {
                item {
                    PathCard {
                        Text(lang.tx("Join with Invite Code", "الانضمام بكود الدعوة", "Rejoindre"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(8.dp))
                        PathTextField(joinCode, { joinCode = it }, lang.tx("Invite Code", "كود الدعوة", "Code"), placeholder = "ABC123")
                        Spacer(Modifier.height(8.dp))
                        PathPrimaryButton(
                            text = lang.tx("Join Classroom", "انضمام", "Rejoindre"),
                            enabled = joinCode.length >= 4,
                            onClick = {
                                scope.launch {
                                    when (val r = vm.repository.joinClassroomByCode(joinCode)) {
                                        is PathResult.Success -> { status = "Joined ${r.value.name}"; joinCode = "" }
                                        is PathResult.Error -> status = r.message
                                    }
                                }
                            },
                        )
                    }
                }
            }
            status?.let { item { PathCard { Text(it, color = colors.primaryText, fontSize = 13.sp) } } }
            items(snapshot.classrooms, key = { it.id }) { cls ->
                PathCard(onClick = { vm.openOverlay(SubOverlay.CLASSROOM_DETAIL, classroomId = cls.id) }) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Column {
                            Text(cls.name, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                            Text("${cls.subject} • ${cls.members.size}/${PathConstants.MAX_CLASSROOM_MEMBERS} ${lang.tx("members", "أعضاء", "membres")}", color = colors.textMuted, fontSize = 12.sp)
                        }
                        PathBadge(cls.inviteCode, tone = PathPalette.Yellow)
                    }
                }
            }
        }
    }
}

@Composable
fun ClassroomDetailOverlay(snapshot: PathAppSnapshot, classroomId: String?, vm: PathViewModel) {
    val colors = PathThemeTokens.colors
    val lang = snapshot.settings.language
    val scope = rememberCoroutineScope()
    val cls = snapshot.classrooms.firstOrNull { it.id == classroomId }
    val isTeacher = snapshot.currentUser?.role == UserRole.TEACHER
    var tab by remember { mutableIntStateOf(0) } // 0 Chat, 1 Homework, 2 Exams, 3 Leaderboard
    var draft by remember { mutableStateOf("") }
    var hwTitle by remember { mutableStateOf("") }
    var hwMarks by remember { mutableStateOf("100") }
    var examTitle by remember { mutableStateOf("") }
    var examDuration by remember { mutableStateOf("30") }
    var examQuestionPrompt by remember { mutableStateOf("") }
    var examMcqOptions by remember { mutableStateOf("A, B, C, D") }
    var examCorrect by remember { mutableStateOf("A") }
    var examMsg by remember { mutableStateOf<String?>(null) }
    var takingExamId by remember { mutableStateOf<String?>(null) }
    val examAnswers = remember { mutableStateMapOf<String, String>() }
    var examSecondsLeft by remember { mutableIntStateOf(0) }

    LaunchedEffect(takingExamId) {
        val activeExam = cls?.exams?.firstOrNull { it.id == takingExamId }
        if (activeExam != null) {
            examSecondsLeft = activeExam.durationMinutes * 60
            while (examSecondsLeft > 0 && takingExamId == activeExam.id) {
                delay(1000L)
                examSecondsLeft -= 1
            }
        }
    }

    BackHandler { if (takingExamId != null) takingExamId = null else vm.openOverlay(SubOverlay.CLASSROOMS) }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        PathTopBar(title = cls?.name ?: "Classroom", onBack = { if (takingExamId != null) takingExamId = null else vm.openOverlay(SubOverlay.CLASSROOMS) })
        if (cls == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text(lang.tx("Classroom not found.", "الفصل غير موجود.", "Classe introuvable."), color = colors.textMuted) }
            return
        }
        if (isTeacher) {
            Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                PathBadge("Invite: ${cls.inviteCode}", tone = PathPalette.Yellow)
                PathBadge(lang.tx("Regenerate Code", "تجديد الكود", "Régénérer"), tone = colors.textPrimary, bgColor = colors.surfaceElevated, modifier = Modifier.clickable {
                    scope.launch { vm.repository.regenerateClassroomInvite(cls.id) }
                })
            }
        }
        Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(
                lang.tx("Chat", "الدردشة", "Discussion"),
                lang.tx("Homework", "الواجبات", "Devoirs"),
                lang.tx("Exams", "الاختبارات", "Examens"),
                lang.tx("Leaderboard", "المتصدرون", "Classement"),
            ).forEachIndexed { idx, label ->
                PathBadge(label, tone = if (tab == idx) PathPalette.Black else colors.textPrimary, bgColor = if (tab == idx) PathPalette.Yellow else colors.surfaceElevated, modifier = Modifier.clickable { tab = idx; takingExamId = null })
            }
        }

        // Student live exam-taking panel
        val activeExam = cls.exams.firstOrNull { it.id == takingExamId }
        if (activeExam != null) {
            LazyColumn(modifier = Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item {
                    PathCard(accentBorder = true) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(activeExam.title, color = colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                            PathBadge("${examSecondsLeft / 60}:${"%02d".format(examSecondsLeft % 60)}", tone = PathPalette.Yellow)
                        }
                    }
                }
                items(activeExam.questions, key = { it.id }) { q ->
                    PathCard {
                        Text("${q.prompt} (${q.marks} pts)", color = colors.textPrimary, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.height(8.dp))
                        if (q.isMcq && q.options.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                q.options.forEach { opt ->
                                    val sel = examAnswers[q.id] == opt
                                    Row(
                                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                                            .background(if (sel) PathPalette.Yellow.copy(alpha = 0.2f) else colors.surfaceElevated)
                                            .border(1.dp, if (sel) PathPalette.Yellow else colors.border, RoundedCornerShape(10.dp))
                                            .clickable { examAnswers[q.id] = opt }.padding(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(opt, color = colors.textPrimary, fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal)
                                    }
                                }
                            }
                        } else {
                            PathTextField(examAnswers[q.id].orEmpty(), { examAnswers[q.id] = it }, lang.tx("Your Answer", "إجابتك", "Votre réponse"), singleLine = false, minLines = 2)
                        }
                    }
                }
                item {
                    PathPrimaryButton(lang.tx("Submit Exam", "تسليم الاختبار", "Soumettre l'examen"), onClick = {
                        scope.launch {
                            when (val r = vm.repository.submitExam(cls.id, activeExam.id, examAnswers.toMap())) {
                                is PathResult.Success -> {
                                    examMsg = "Submitted • Score: ${r.value.marksEarned} / ${r.value.totalMarks}"
                                    takingExamId = null
                                    examAnswers.clear()
                                }
                                is PathResult.Error -> examMsg = r.message
                            }
                        }
                    })
                }
            }
            return
        }

        LazyColumn(modifier = Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            examMsg?.let { item { PathCard(accentBorder = true) { Text(it, color = PathPalette.Yellow, fontSize = 12.5.sp) } } }
            when (tab) {
                0 -> {
                    item {
                        PathCard {
                            PathTextField(draft, { draft = it }, lang.tx("Message", "رسالة", "Message"), placeholder = "Share an update...")
                            Spacer(Modifier.height(8.dp))
                            PathPrimaryButton(lang.tx("Send", "إرسال", "Envoyer"), enabled = draft.isNotBlank(), onClick = {
                                scope.launch { vm.repository.sendClassroomMessage(cls.id, draft); draft = "" }
                            })
                        }
                    }
                    items(cls.messages, key = { it.id }) { m ->
                        PathCard {
                            val senderLabel = m.senderRole?.let { "${m.senderName} (${it.name})" } ?: m.senderName
                            Text(senderLabel, color = PathPalette.Yellow, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                            Text(m.text, color = colors.textPrimary, fontSize = 14.sp)
                        }
                    }
                }
                1 -> {
                    if (isTeacher) {
                        item {
                            PathCard(accentBorder = true) {
                                PathTextField(hwTitle, { hwTitle = it }, lang.tx("New Homework", "واجب جديد", "Nouveau devoir"), placeholder = "Worksheet 3")
                                Spacer(Modifier.height(6.dp))
                                PathTextField(hwMarks, { hwMarks = it.filter { c -> c.isDigit() || c == '.' } }, lang.tx("Total Marks", "إجمالي الدرجات", "Barème"))
                                Spacer(Modifier.height(8.dp))
                                PathPrimaryButton(lang.tx("Assign Homework", "تعيين الواجب", "Attribuer"), enabled = hwTitle.isNotBlank(), onClick = {
                                    scope.launch {
                                        vm.repository.createHomework(cls.id, hwTitle, "", LocalDate.now().plusDays(3).toString(), hwMarks.toDoubleOrNull() ?: 100.0)
                                        hwTitle = ""
                                    }
                                })
                            }
                        }
                    }
                    items(cls.homework, key = { it.id }) { hw ->
                        PathCard {
                            Text(hw.title, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                            Text("Due ${hw.dueDate} • ${hw.totalMarks} pts • ${hw.submittedCount} submitted", color = colors.textMuted, fontSize = 12.sp)
                            if (!hw.mySubmitted && !isTeacher) {
                                Spacer(Modifier.height(8.dp))
                                PathSecondaryButton(lang.tx("Submit Homework", "تسليم الواجب", "Rendre"), onClick = {
                                    scope.launch { vm.repository.submitHomework(cls.id, hw.id, earnedMarks = null, isFirstSubmission = hw.submittedCount == 0) }
                                })
                            }
                        }
                    }
                }
                2 -> {
                    if (isTeacher) {
                        item {
                            PathCard(accentBorder = true) {
                                Text(lang.tx("Create Timed Exam", "إنشاء اختبار محدد بوقت", "Créer un examen"), color = colors.textPrimary, fontWeight = FontWeight.Bold)
                                Spacer(Modifier.height(6.dp))
                                PathTextField(examTitle, { examTitle = it }, lang.tx("Exam Title", "عنوان الاختبار", "Titre"), placeholder = "Midterm Physics Quiz")
                                Spacer(Modifier.height(6.dp))
                                PathTextField(examDuration, { examDuration = it.filter { c -> c.isDigit() } }, lang.tx("Duration (min)", "المدة (دقيقة)", "Durée (min)"))
                                Spacer(Modifier.height(6.dp))
                                PathTextField(examQuestionPrompt, { examQuestionPrompt = it }, lang.tx("First Question", "السؤال الأول", "Question"))
                                Spacer(Modifier.height(6.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    PathTextField(examMcqOptions, { examMcqOptions = it }, "Options (comma)", modifier = Modifier.weight(1f))
                                    PathTextField(examCorrect, { examCorrect = it }, "Answer", modifier = Modifier.width(86.dp))
                                }
                                Spacer(Modifier.height(8.dp))
                                PathPrimaryButton(lang.tx("Publish Exam", "نشر الاختبار", "Publier"), enabled = examTitle.isNotBlank() && examQuestionPrompt.isNotBlank(), onClick = {
                                    scope.launch {
                                        val opts = examMcqOptions.split(",").map { it.trim() }.filter { it.isNotBlank() }
                                        val q = ExamQuestion("eq_${UUID.randomUUID().toString().take(6)}", examQuestionPrompt.trim(), opts, examCorrect.trim(), marks = 10.0, isMcq = opts.size >= 2)
                                        vm.repository.createExam(cls.id, examTitle, LocalDate.now().plusDays(5).toString(), examDuration.toIntOrNull() ?: 30, listOf(q))
                                        examTitle = ""; examQuestionPrompt = ""; examMsg = "Exam published!"
                                    }
                                })
                            }
                        }
                    }
                    if (cls.exams.isEmpty()) {
                        item { PathCard { Text(lang.tx("No exams scheduled yet.", "لا توجد اختبارات حالياً.", "Aucun examen."), color = colors.textMuted) } }
                    }
                    items(cls.exams, key = { it.id }) { exam ->
                        PathCard(accentBorder = exam.submitted) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(exam.title, color = colors.textPrimary, fontWeight = FontWeight.Bold)
                                PathBadge("${exam.durationMinutes} min • ${exam.totalMarks} pts", tone = PathPalette.Yellow)
                            }
                            Text("${exam.questions.size} questions • Due ${exam.dueDate}", color = colors.textMuted, fontSize = 12.sp)
                            if (exam.marksEarned != null) {
                                Text("Score: ${exam.marksEarned} / ${exam.totalMarks}", color = PathPalette.Yellow, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                            } else if (!isTeacher && !exam.submitted) {
                                Spacer(Modifier.height(8.dp))
                                PathPrimaryButton(lang.tx("Start Exam", "بدء الاختبار", "Commencer"), onClick = { takingExamId = exam.id })
                            }
                        }
                    }
                }
                else -> {
                    val events = snapshot.classroomRankEvents.filter { it.classroomId == cls.id }
                    if (events.isNotEmpty()) {
                        item {
                            PathCard(selected = true) {
                                Text("⚡ ${lang.tx("Rank Overtake Events", "أحداث التقدم في الترتيب", "Dépassements")}", color = PathPalette.Yellow, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                events.take(3).forEach { ev ->
                                    Text("${ev.studentName}: #${ev.previousRank} → #${ev.newRank} (${ev.points} pts)", color = colors.textPrimary, fontSize = 12.5.sp)
                                }
                            }
                        }
                    }
                    items(cls.members.sortedByDescending { it.points }) { member ->
                        PathCard {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text("#${member.rank}  ${member.fullName}", color = colors.textPrimary, fontWeight = FontWeight.Bold)
                                PathBadge("${member.points} pts", tone = PathPalette.Yellow)
                            }
                        }
                    }
                }
            }
        }
    }
}
