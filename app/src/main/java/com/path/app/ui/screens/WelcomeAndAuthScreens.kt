package com.path.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.AppLanguage
import com.path.app.ui.components.*
import com.path.app.ui.state.AppScreen
import com.path.app.ui.state.PathUiState
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens

@Composable
fun WelcomeScreen(
    lang: AppLanguage,
    onGetStarted: () -> Unit,
    onLogin: () -> Unit,
) {
    val colors = PathThemeTokens.colors
    var exiting by remember { mutableStateOf(false) }
    val scale by androidx.compose.animation.core.animateFloatAsState(
        targetValue = if (exiting) 1.08f else 1f,
        animationSpec = androidx.compose.animation.core.tween(320),
        label = "welcome_scale",
    )
    val veilAlpha by androidx.compose.animation.core.animateFloatAsState(
        targetValue = if (exiting) 0.96f else 0f,
        animationSpec = androidx.compose.animation.core.tween(320),
        label = "welcome_veil",
    )
    LaunchedEffect(exiting) {
        if (exiting) {
            kotlinx.coroutines.delay(310L)
            onGetStarted()
            exiting = false
        }
    }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .safeDrawingPadding()
            .padding(horizontal = 24.dp, vertical = 28.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 440.dp)
                .align(Alignment.Center),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Spacer(Modifier.height(16.dp))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                // Iconic glowing PATH lightning P surrounded by animated electric arcs
                Box(
                    modifier = Modifier.size(220.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .size(210.dp)
                            .background(
                                Brush.radialGradient(
                                    colors = listOf(PathPalette.Yellow.copy(alpha = 0.24f), Color.Transparent),
                                )
                            ),
                    )
                    PathElectricArcs(modifier = Modifier.size(220.dp))
                    PathIcon(size = 152.dp, shape = PathIconShape.ROUNDED, contentDesc = "PATH official icon")
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    PathWordmark(fontSize = 48.sp, letterSpacing = 7.sp)
                    Text(
                        text = lang.tx(
                            "Your time. Your goals. Your direction.",
                            "وقتك. أهدافك. اتجاهك.",
                            "Votre temps. Vos objectifs. Votre direction.",
                        ),
                        color = colors.textMuted,
                        fontSize = 15.5.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            }

            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                PathPrimaryButton(
                    text = lang.tx("Get Started", "ابدأ الآن", "Commencer"),
                    onClick = { exiting = true },
                    testTag = "welcome_get_started_button",
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .clickable(onClick = onLogin)
                        .testTag("welcome_login_button"),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = lang.tx("I already have an account", "لدي حساب بالفعل", "J'ai déjà un compte"),
                        color = colors.textSecondary,
                        fontSize = 14.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
        if (veilAlpha > 0f) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(PathPalette.Yellow.copy(alpha = veilAlpha * 0.9f)),
            )
        }
    }
}

@Composable
fun AuthScreen(
    ui: PathUiState,
    lang: AppLanguage,
    vm: PathViewModel,
) {
    val colors = PathThemeTokens.colors
    var username by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var fullName by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    BackHandler { vm.navigate(AppScreen.WELCOME) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                PathBackButton(onClick = { vm.navigate(AppScreen.WELCOME) })
                PathLockup(iconSize = 28.dp, fontSize = 15.sp)
                Spacer(Modifier.width(48.dp))
            }

            Spacer(Modifier.height(6.dp))

            val title = when (ui.screen) {
                AppScreen.SIGNUP -> lang.tx("Create your account", "أنشئ حسابك", "Créez votre compte")
                AppScreen.FORGOT_PASSWORD -> lang.tx("Reset password", "إعادة تعيين كلمة المرور", "Réinitialiser le mot de passe")
                else -> lang.tx("Welcome back", "مرحباً بعودتك", "Bon retour")
            }
            val subtitle = when (ui.screen) {
                AppScreen.SIGNUP -> lang.tx("Join PATH with your username to save progress and connect classes.", "انضم إلى PATH باسم المستخدم لحفظ تقدمك والانضمام للفصول.", "Rejoignez PATH avec votre nom d'utilisateur.")
                AppScreen.FORGOT_PASSWORD -> lang.tx("Enter your email or username and we'll send reset instructions.", "أدخل بريدك الإلكتروني أو اسم المستخدم لإرسال رابط الاستعادة.", "Entrez votre e-mail ou nom d'utilisateur.")
                else -> lang.tx("Sign in with your PATH username and password.", "سجّل الدخول باسم المستخدم وكلمة المرور.", "Connectez-vous avec votre nom d'utilisateur PATH.")
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(title, color = colors.textPrimary, fontFamily = PathThemeTokens.displayFont, fontWeight = FontWeight.Bold, fontSize = 28.sp)
                Text(subtitle, color = colors.textMuted, fontSize = 14.5.sp)
            }

            if (ui.screen == AppScreen.SIGNUP) {
                PathTextField(fullName, { fullName = it }, lang.tx("Full Name", "الاسم الكامل", "Nom complet"), placeholder = "Alex Morgan", testTag = "auth_fullname_input")
                PathTextField(email, { email = it }, lang.tx("Email (optional)", "البريد الإلكتروني (اختياري)", "E-mail (facultatif)"), placeholder = "you@school.edu", keyboardType = KeyboardType.Email, testTag = "auth_email_input")
            }

            PathTextField(
                value = username,
                onValueChange = { username = it },
                label = if (ui.screen == AppScreen.FORGOT_PASSWORD) lang.tx("Email or Username", "البريد أو اسم المستخدم", "E-mail ou identifiant") else lang.tx("Username", "اسم المستخدم", "Nom d'utilisateur"),
                placeholder = "student_name",
                testTag = "auth_username_input",
            )

            if (ui.screen != AppScreen.FORGOT_PASSWORD) {
                PathTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = lang.tx("Password", "كلمة المرور", "Mot de passe"),
                    placeholder = "••••••••",
                    isPassword = true,
                    testTag = "auth_password_input",
                )
            }

            ui.feedbackError?.let { PathErrorBanner(it) }
            ui.feedbackInfo?.let {
                PathCard(accentBorder = true) {
                    Text(it, color = colors.primaryText, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }

            when (ui.screen) {
                AppScreen.SIGNUP -> {
                    PathPrimaryButton(
                        text = lang.tx("Create Account", "إنشاء الحساب", "Créer un compte"),
                        loading = ui.isBusy,
                        enabled = username.length >= 3 && password.length >= 6,
                        onClick = { vm.signup(username, email, fullName, password) },
                        testTag = "auth_signup_submit",
                    )
                    val ctx = androidx.compose.ui.platform.LocalContext.current
                    PathSecondaryButton(
                        text = lang.tx("Continue with Google", "المتابعة باستخدام Google", "Continuer avec Google"),
                        enabled = !ui.isBusy,
                        onClick = { vm.signInWithGoogle(ctx) },
                        testTag = "auth_google_button",
                    )
                    Text(
                        text = lang.tx("Already have an account? Sign in", "لديك حساب؟ سجّل الدخول", "Déjà inscrit ? Connexion"),
                        color = colors.primaryText,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .align(Alignment.CenterHorizontally)
                            .clickable { vm.navigate(AppScreen.LOGIN) }
                            .padding(12.dp),
                    )
                }
                AppScreen.FORGOT_PASSWORD -> {
                    PathPrimaryButton(
                        text = lang.tx("Send Reset Link", "إرسال رابط الاستعادة", "Envoyer le lien"),
                        loading = ui.isBusy,
                        enabled = username.isNotBlank(),
                        onClick = { vm.requestReset(username) },
                        testTag = "auth_reset_submit",
                    )
                }
                else -> {
                    PathPrimaryButton(
                        text = lang.tx("Sign In", "تسجيل الدخول", "Se connecter"),
                        loading = ui.isBusy,
                        enabled = username.length >= 3 && password.length >= 4,
                        onClick = { vm.login(username, password) },
                        testTag = "auth_login_submit",
                    )
                    val ctx = androidx.compose.ui.platform.LocalContext.current
                    PathSecondaryButton(
                        text = lang.tx("Continue with Google", "المتابعة باستخدام Google", "Continuer avec Google"),
                        enabled = !ui.isBusy,
                        onClick = { vm.signInWithGoogle(ctx) },
                        testTag = "auth_google_button",
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = lang.tx("Forgot password?", "نسيت كلمة المرور؟", "Mot de passe oublié ?"),
                            color = colors.textMuted,
                            fontSize = 13.sp,
                            modifier = Modifier
                                .clickable { vm.navigate(AppScreen.FORGOT_PASSWORD) }
                                .padding(vertical = 12.dp),
                        )
                        Text(
                            text = lang.tx("Create account", "إنشاء حساب", "Créer un compte"),
                            color = colors.primaryText,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clickable { vm.navigate(AppScreen.SIGNUP) }
                                .padding(vertical = 12.dp),
                        )
                    }
                    PathCard {
                        Text(
                            text = lang.tx(
                                "Sign in with Google or your PATH username & password. Passwords are verified server-side and never sent or stored as hashes on this device.",
                                "سجّل الدخول بحساب Google أو باسم المستخدم وكلمة المرور. تتم مطابقة كلمات المرور على الخادم فقط ولا تُحفظ على الجهاز.",
                                "Connectez-vous avec Google ou votre identifiant PATH. Les mots de passe sont vérifiés côté serveur uniquement.",
                            ),
                            color = colors.textMuted,
                            fontSize = 11.5.sp,
                        )
                    }
                }
            }
        }
    }
}
