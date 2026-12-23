package com.path.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.domain.i18n.PathStrings
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.scoring.PathScoringEngine
import com.path.app.ui.components.*
import com.path.app.ui.state.AppScreen
import com.path.app.ui.state.PathUiState
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens

@Composable
private fun OnboardingScaffold(
    progress: Float,
    onBack: () -> Unit,
    ctaText: String,
    ctaEnabled: Boolean = true,
    onCta: () -> Unit,
    busy: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = PathThemeTokens.colors
    BackHandler(onBack = onBack)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .safeDrawingPadding()
            .padding(horizontal = 24.dp, vertical = 18.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(modifier = Modifier.widthIn(max = 500.dp).fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                PathBackButton(onClick = onBack)
                PathLockup(iconSize = 26.dp, fontSize = 15.sp)
                Spacer(Modifier.width(48.dp))
            }
            Spacer(Modifier.height(10.dp))
            PathProgressBar(progress = progress)
        }

        Column(
            modifier = Modifier
                .widthIn(max = 500.dp)
                .fillMaxWidth()
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(vertical = 24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
            content = content,
        )

        Box(modifier = Modifier.widthIn(max = 500.dp).fillMaxWidth()) {
            PathPrimaryButton(
                text = ctaText,
                enabled = ctaEnabled,
                loading = busy,
                onClick = onCta,
                testTag = "onboarding_continue_button",
            )
        }
    }
}

@Composable
fun OnboardingRouter(
    ui: PathUiState,
    snapshot: PathAppSnapshot,
    vm: PathViewModel,
) {
    val lang = snapshot.settings.language
    when (ui.screen) {
        AppScreen.ONBOARDING_LANGUAGE -> {
            var selected by remember { mutableStateOf(snapshot.currentUser?.language) }
            OnboardingScaffold(
                progress = 0.16f,
                onBack = { vm.navigate(AppScreen.WELCOME) },
                ctaText = (selected ?: lang).tx("Continue", "متابعة", "Continuer"),
                ctaEnabled = selected != null,
                busy = ui.isBusy,
                onCta = { selected?.let(vm::saveLanguage) },
            ) {
                Text(
                    text = (selected ?: lang).tx("Which language would you prefer?", "ما اللغة التي تفضّلها؟", "Quelle langue préférez-vous ?"),
                    color = PathThemeTokens.colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 26.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = (selected ?: lang).tx("You can change this anytime in Settings.", "يمكنك تغيير اللغة في أي وقت من الإعدادات.", "Vous pouvez changer cela dans les Paramètres."),
                    color = PathThemeTokens.colors.textMuted,
                    fontSize = 14.5.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(26.dp))
                listOf(
                    Triple(AppLanguage.EN, "🇬🇧  English", "Left to right"),
                    Triple(AppLanguage.AR, "🇪🇬  العربية", "من اليمين إلى اليسار"),
                    Triple(AppLanguage.FR, "🇫🇷  Français", "De gauche à droite"),
                ).forEach { (choice, title, sub) ->
                    val isSel = selected == choice
                    PathCard(
                        selected = isSel,
                        onClick = {
                            selected = choice
                            vm.previewLanguage(choice)
                        },
                        modifier = Modifier.padding(bottom = 12.dp).testTag("lang_card_${choice.name.lowercase()}"),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column {
                                Text(title, color = PathThemeTokens.colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                                Text(sub, color = PathThemeTokens.colors.textMuted, fontSize = 12.5.sp)
                            }
                            PathCheckCircle(checked = isSel)
                        }
                    }
                }
            }
        }

        AppScreen.ONBOARDING_ROLE -> {
            var selected by remember { mutableStateOf(snapshot.currentUser?.role) }
            val roles: List<Triple<UserRole, String, ImageVector>> = listOf(
                Triple(UserRole.STUDENT, PathStrings.roleLabel("student", lang), Icons.Default.School),
                Triple(UserRole.TEACHER, PathStrings.roleLabel("teacher", lang), Icons.Default.CoPresent),
                Triple(UserRole.PARENT, PathStrings.roleLabel("parent", lang), Icons.Default.Groups),
            )
            OnboardingScaffold(
                progress = 0.32f,
                onBack = { vm.navigate(AppScreen.ONBOARDING_LANGUAGE) },
                ctaText = lang.tx("Continue", "متابعة", "Continuer"),
                ctaEnabled = selected != null,
                busy = ui.isBusy,
                onCta = { selected?.let(vm::saveRole) },
            ) {
                Text(
                    lang.tx("What best describes you?", "ما الذي يصفك بشكل أفضل؟", "Qu’est-ce qui vous décrit le mieux ?"),
                    color = PathThemeTokens.colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 27.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    lang.tx("Let's personalize your PATH experience.", "لنخصّص تجربتك داخل PATH.", "Personnalisons votre expérience PATH."),
                    color = PathThemeTokens.colors.textMuted,
                    fontSize = 14.5.sp,
                )
                Spacer(Modifier.height(26.dp))
                roles.forEach { (role, label, icon) ->
                    val isSel = selected == role
                    val colors = PathThemeTokens.colors
                    PathCard(
                        selected = isSel,
                        onClick = { selected = role },
                        modifier = Modifier.padding(bottom = 12.dp).testTag("role_card_${role.name.lowercase()}"),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().heightIn(min = 54.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                                Box(
                                    modifier = Modifier
                                        .size(50.dp)
                                        .clip(RoundedCornerShape(14.dp))
                                        .background(if (isSel) colors.primary else colors.surfaceElevated),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(icon, contentDescription = label, tint = if (isSel) PathPalette.Black else colors.textPrimary, modifier = Modifier.size(26.dp))
                                }
                                Text(label, color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 20.sp)
                            }
                            PathCheckCircle(checked = isSel)
                        }
                    }
                }
            }
        }

        AppScreen.ONBOARDING_GOALS -> {
            val selected = remember { mutableStateListOf<String>().apply { addAll(snapshot.currentUser?.goals.orEmpty()) } }
            val goalIcons = mapOf(
                "reduce_scrolling" to Icons.Default.Smartphone,
                "study_teaching_productivity" to Icons.Default.MenuBook,
                "focus_concentration" to Icons.Default.TrackChanges,
                "better_habits" to Icons.Default.Repeat,
                "time_management" to Icons.Default.Schedule,
                "all" to Icons.Default.DoneAll,
            )
            OnboardingScaffold(
                progress = 0.48f,
                onBack = { vm.navigate(AppScreen.ONBOARDING_ROLE) },
                ctaText = lang.tx("Continue", "متابعة", "Continuer"),
                ctaEnabled = selected.isNotEmpty(),
                busy = ui.isBusy,
                onCta = { vm.saveGoals(selected.toList()) },
            ) {
                Text(
                    lang.tx("What would you like to improve?", "ما الذي ترغب في تحسينه؟", "Que souhaitez-vous améliorer ?"),
                    color = PathThemeTokens.colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 25.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    lang.tx("Choose the areas you want PATH to help you with.", "اختر المجالات التي تريد أن يساعدك فيها PATH.", "Choisissez vos priorités."),
                    color = PathThemeTokens.colors.textMuted,
                    fontSize = 14.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(20.dp))
                (PathConstants.INDIVIDUAL_GOAL_IDS + "all").forEach { id ->
                    val isSel = selected.contains(id)
                    PathCard(
                        selected = isSel,
                        onClick = {
                            if (id == "all") {
                                if (isSel) selected.clear() else {
                                    selected.clear()
                                    selected.addAll(PathConstants.INDIVIDUAL_GOAL_IDS + "all")
                                }
                            } else {
                                selected.remove("all")
                                if (isSel) selected.remove(id) else selected.add(id)
                            }
                        },
                        modifier = Modifier.padding(bottom = 10.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(40.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(if (isSel) PathPalette.Yellow else PathThemeTokens.colors.surfaceElevated),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(goalIcons[id] ?: Icons.Default.Check, null, tint = if (isSel) PathPalette.Black else PathThemeTokens.colors.textSecondary, modifier = Modifier.size(20.dp))
                                }
                                Text(PathStrings.goalLabel(id, lang), color = PathThemeTokens.colors.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.Medium)
                            }
                            PathCheckCircle(checked = isSel)
                        }
                    }
                }
            }
        }

        AppScreen.ONBOARDING_DISCOVERY -> {
            var selected by remember { mutableStateOf(snapshot.currentUser?.discoverySource) }
            val sources = listOf("tiktok", "instagram", "youtube", "friend", "teacher_school", "search", "other")
            OnboardingScaffold(
                progress = 0.64f,
                onBack = { vm.navigate(AppScreen.ONBOARDING_GOALS) },
                ctaText = lang.tx("Continue", "متابعة", "Continuer"),
                ctaEnabled = selected != null,
                busy = ui.isBusy,
                onCta = { selected?.let(vm::saveDiscovery) },
            ) {
                Text(
                    lang.tx("How did you hear about PATH?", "كيف تعرفت على PATH؟", "Comment avez-vous connu PATH ?"),
                    color = PathThemeTokens.colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 25.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(22.dp))
                sources.forEach { src ->
                    val isSel = selected == src
                    PathCard(
                        selected = isSel,
                        onClick = { selected = src },
                        modifier = Modifier.padding(bottom = 10.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().heightIn(min = 38.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(PathStrings.discoveryLabel(src, lang), color = PathThemeTokens.colors.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                            PathCheckCircle(checked = isSel)
                        }
                    }
                }
            }
        }

        AppScreen.ONBOARDING_SCREEN_TIME_INTRO -> {
            OnboardingScaffold(
                progress = 0.78f,
                onBack = { vm.navigate(AppScreen.ONBOARDING_DISCOVERY) },
                ctaText = lang.tx("Check my screen time", "افحص وقت شاشتي", "Vérifier mon temps"),
                onCta = { vm.navigate(AppScreen.ONBOARDING_SCREEN_TIME_GUESS) },
            ) {
                Box(
                    modifier = Modifier
                        .size(112.dp)
                        .clip(RoundedCornerShape(28.dp))
                        .background(Brush.radialGradient(listOf(PathPalette.Yellow.copy(alpha = 0.25f), Color.Transparent))),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Default.AccessTimeFilled, null, tint = PathPalette.Yellow, modifier = Modifier.size(64.dp))
                }
                Spacer(Modifier.height(22.dp))
                Text(
                    lang.tx("Let's see where your time goes", "لنرَ أين يذهب وقتك", "Voyons où passe votre temps"),
                    color = PathThemeTokens.colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 25.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    lang.tx(
                        "PATH reads only your 7-day aggregate foreground duration on this device — never message contents, photos, or personal files.",
                        "يقرأ PATH إجمالي مدة الاستخدام لآخر 7 أيام على هذا الجهاز فقط — دون قراءة الرسائل أو الصور أو الملفات أبداً.",
                        "PATH lit uniquement la durée globale des 7 derniers jours.",
                    ),
                    color = PathThemeTokens.colors.textMuted,
                    fontSize = 14.5.sp,
                    textAlign = TextAlign.Center,
                )
            }
        }

        AppScreen.ONBOARDING_SCREEN_TIME_GUESS -> {
            val stepsMinutes = remember { (30..720 step 30).toList() }
            val listState = androidx.compose.foundation.lazy.rememberLazyListState(initialFirstVisibleItemIndex = 7)
            val centeredIndex by remember {
                derivedStateOf {
                    val idx = listState.firstVisibleItemIndex + if (listState.firstVisibleItemScrollOffset > 14) 1 else 0
                    idx.coerceIn(0, stepsMinutes.lastIndex)
                }
            }
            val minutes = stepsMinutes[centeredIndex]
            OnboardingScaffold(
                progress = 0.90f,
                onBack = { vm.navigate(AppScreen.ONBOARDING_SCREEN_TIME_INTRO) },
                ctaText = lang.tx("Reveal My Actual Time", "اكشف وقتي الفعلي", "Révéler mon temps réel"),
                onCta = { vm.saveScreenTimeGuess(minutes) },
            ) {
                Text(
                    lang.tx("How many hours do you spend on your phone daily?", "كم ساعة تقضي يومياً على هاتفك؟", "Combien d'heures par jour sur votre téléphone ?"),
                    color = PathThemeTokens.colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 24.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(34.dp))
                Text(
                    text = PathScoringEngine.formatMinutes(minutes),
                    color = PathPalette.Yellow,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Black,
                    fontSize = 54.sp,
                )
                Text(lang.tx("per day (your guess)", "يومياً (تقديرك)", "par jour (estimation)"), color = PathThemeTokens.colors.textMuted, fontSize = 13.5.sp)
                Spacer(Modifier.height(26.dp))
                Box(modifier = Modifier.fillMaxWidth().height(72.dp), contentAlignment = Alignment.Center) {
                    androidx.compose.foundation.lazy.LazyRow(
                        state = listState,
                        contentPadding = PaddingValues(horizontal = 140.dp),
                        horizontalArrangement = Arrangement.spacedBy(18.dp),
                        verticalAlignment = Alignment.Bottom,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        items(stepsMinutes.size) { idx ->
                            val isHour = stepsMinutes[idx] % 60 == 0
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Box(
                                    modifier = Modifier
                                        .width(if (isHour) 3.dp else 2.dp)
                                        .height(if (isHour) 38.dp else 20.dp)
                                        .clip(RoundedCornerShape(2.dp))
                                        .background(if (idx == centeredIndex) PathPalette.Yellow else PathThemeTokens.colors.borderStrong),
                                )
                                if (isHour) {
                                    Spacer(Modifier.height(4.dp))
                                    Text("${stepsMinutes[idx] / 60}h", color = PathThemeTokens.colors.textMuted, fontSize = 10.sp)
                                } else {
                                    Spacer(Modifier.height(17.dp))
                                }
                            }
                        }
                    }
                    // Yellow center needle
                    Box(
                        modifier = Modifier
                            .width(3.dp)
                            .height(52.dp)
                            .align(Alignment.TopCenter)
                            .clip(RoundedCornerShape(2.dp))
                            .background(PathPalette.Yellow),
                    )
                }
            }
        }

        AppScreen.ONBOARDING_SCREEN_TIME_REVEAL -> {
            LaunchedEffect(Unit) { vm.refreshScreenTime() }
            val m = ui.screenTimeMeasurement
            val guess = snapshot.currentUser?.screenTimeGuessMinutes ?: 240
            OnboardingScaffold(
                progress = 1f,
                onBack = { vm.navigate(AppScreen.ONBOARDING_SCREEN_TIME_GUESS) },
                ctaText = lang.tx("Enter PATH", "دخول إلى PATH", "Entrer dans PATH"),
                onCta = { vm.finishOnboarding() },
            ) {
                Text(
                    lang.tx("Your Screen Time Reality", "واقع وقت شاشتك", "Votre temps d'écran réel"),
                    color = PathThemeTokens.colors.textPrimary,
                    fontFamily = PathThemeTokens.displayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 24.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(22.dp))
                PathCard(accentBorder = true) {
                    Text(lang.tx("Your Guess", "تقديرك", "Estimation"), color = PathThemeTokens.colors.textMuted, fontSize = 12.5.sp)
                    Text(PathScoringEngine.formatMinutes(guess), color = PathThemeTokens.colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 32.sp)
                }
                Spacer(Modifier.height(14.dp))
                PathCard(selected = m.status == "granted") {
                    Text(lang.tx("7-Day Measured Average (Android UsageStats)", "متوسط آخر 7 أيام الفعلي (UsageStats)", "Moyenne réelle (7 jours)"), color = PathThemeTokens.colors.textMuted, fontSize = 12.5.sp)
                    Spacer(Modifier.height(4.dp))
                    if (m.status == "granted") {
                        Text(PathScoringEngine.formatMinutes(m.dailyAverageMinutes), color = PathPalette.Yellow, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Black, fontSize = 42.sp)
                        Text(m.periodLabel, color = PathThemeTokens.colors.textMuted, fontSize = 12.5.sp)
                    } else {
                        Text(
                            lang.tx("Usage access not granted yet", "لم يتم منح صلاحية الوصول للاستخدام بعد", "Accès aux statistiques requis"),
                            color = PathThemeTokens.colors.textPrimary,
                            fontWeight = FontWeight.Bold,
                            fontSize = 16.sp,
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            lang.tx("Grant Android Usage Access to measure your genuine 7-day average.", "امنح صلاحية الوصول إلى الاستخدام لحساب متوسطك الحقيقي لآخر 7 أيام.", "Autorisez l'accès pour lire votre moyenne réelle."),
                            color = PathThemeTokens.colors.textMuted,
                            fontSize = 12.5.sp,
                        )
                        Spacer(Modifier.height(12.dp))
                        PathSecondaryButton(
                            text = lang.tx("Open Usage Access Settings", "فتح إعدادات الوصول للاستخدام", "Ouvrir les paramètres"),
                            onClick = { vm.screenTimeGateway.openUsageAccessSettings() },
                            testTag = "grant_usage_access_button",
                        )
                    }
                }
            }
        }
        else -> {}
    }
}
