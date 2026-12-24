package com.path.app.domain.pathlock

import com.path.app.domain.model.AppLanguage

/**
 * Exact 3-state Accessibility Service readiness requested for PATH LOCK setup & tutorial.
 */
enum class AccessibilitySetupStatus {
    NOT_ENABLED,
    ENABLED_NOT_CONNECTED,
    CONNECTED_AND_READY,
}

data class TutorialStepContent(
    val number: Int,
    val title: String,
    val description: String,
)

data class AccessibilityTutorialContent(
    val screenTitle: String,
    val introHeading: String,
    val introBody: String,
    val manualNote: String,
    val privacyNote: String,
    val overlayPermissionNote: String,
    val confirmationHeading: String,
    val confirmationBody: String,
    val returnedWithoutEnablingNote: String,
    val openSettingsButton: String,
    val checkAgainButton: String,
    val doneButton: String,
    val reopenTutorialButton: String,
    val statusNotEnabled: String,
    val statusEnabledNotConnected: String,
    val statusConnectedAndReady: String,
    val steps: List<TutorialStepContent>,
)

/**
 * Pure-Kotlin localized Accessibility setup tutorial content (EN, AR/RTL, FR/LTR)
 * and exact setup status resolver.
 */
object PathLockTutorial {

    fun resolveStatus(permissions: PathLockPermissionStatus): AccessibilitySetupStatus = when {
        !permissions.accessibilityEnabled -> AccessibilitySetupStatus.NOT_ENABLED
        !permissions.serviceConnected -> AccessibilitySetupStatus.ENABLED_NOT_CONNECTED
        else -> AccessibilitySetupStatus.CONNECTED_AND_READY
    }

    fun statusLabel(status: AccessibilitySetupStatus, language: AppLanguage): String {
        val c = content(language)
        return when (status) {
            AccessibilitySetupStatus.NOT_ENABLED -> c.statusNotEnabled
            AccessibilitySetupStatus.ENABLED_NOT_CONNECTED -> c.statusEnabledNotConnected
            AccessibilitySetupStatus.CONNECTED_AND_READY -> c.statusConnectedAndReady
        }
    }

    fun content(language: AppLanguage): AccessibilityTutorialContent = when (language) {
        AppLanguage.AR -> ARABIC
        AppLanguage.FR -> FRENCH
        AppLanguage.EN -> ENGLISH
    }

    private val ENGLISH = AccessibilityTutorialContent(
        screenTitle = "Accessibility Setup Guide",
        introHeading = "Why PATH LOCK needs Accessibility access",
        introBody = "Android Accessibility access lets PATH LOCK see which screen is open inside supported social media apps (Instagram, TikTok, YouTube, Facebook, and Snapchat) so it can pause ONLY short-form video feeds (Instagram Reels, TikTok For You & Following, YouTube Shorts, Facebook Reels, and Snapchat Spotlight)—while keeping normal browsing, ordinary videos, private messages, and uploads open.",
        manualNote = "Android requires you to turn this service on manually in system Settings. PATH cannot enable it automatically.",
        privacyNote = "Privacy promise: PATH LOCK checks only structural screen labels locally on your device. It does NOT read, store, or upload private messages, passwords, or typed text.",
        overlayPermissionNote = "Draw over other apps (SYSTEM_ALERT_WINDOW) is NOT needed. PATH LOCK uses Android's built-in Accessibility overlay directly.",
        confirmationHeading = "About Android's confirmation popup",
        confirmationBody = "When you toggle PATH LOCK on, Android shows a standard safety confirmation asking if you want to allow PATH LOCK access. This message appears for every Accessibility service on Android. Review it calmly and tap \"Allow\" or \"OK\" to continue.",
        returnedWithoutEnablingNote = "PATH LOCK is still inactive because Accessibility access is not enabled yet. Follow the steps above and tap Open Accessibility Settings to finish setup.",
        openSettingsButton = "Open Accessibility Settings",
        checkAgainButton = "Refresh Status",
        doneButton = "Back to PATH LOCK",
        reopenTutorialButton = "Setup Tutorial",
        statusNotEnabled = "Not enabled",
        statusEnabledNotConnected = "Enabled but not connected",
        statusConnectedAndReady = "Connected and ready",
        steps = listOf(
            TutorialStepContent(
                number = 1,
                title = "Open Accessibility Settings",
                description = "Tap the yellow \"Open Accessibility Settings\" button below. Android will open its Accessibility settings screen.",
            ),
            TutorialStepContent(
                number = 2,
                title = "Open Installed / Downloaded Apps",
                description = "Scroll down and look for \"Installed apps\", \"Downloaded apps\", or \"More downloaded services\" (the exact name depends on your phone brand such as Samsung, Pixel, or Xiaomi).",
            ),
            TutorialStepContent(
                number = 3,
                title = "Find PATH LOCK (or PATH)",
                description = "Tap \"PATH LOCK\" in the list and switch its toggle ON.",
            ),
            TutorialStepContent(
                number = 4,
                title = "Confirm on Android's popup",
                description = "Read Android's standard Accessibility confirmation screen and tap \"Allow\" or \"OK\".",
            ),
            TutorialStepContent(
                number = 5,
                title = "Return to PATH",
                description = "Come back to PATH. Your status will automatically update to \"Connected and ready\" once Android binds the service.",
            ),
        ),
    )

    private val ARABIC = AccessibilityTutorialContent(
        screenTitle = "دليل إعداد إمكانية الوصول",
        introHeading = "لماذا يحتاج PATH LOCK إلى صلاحية إمكانية الوصول؟",
        introBody = "تسمح صلاحية إمكانية الوصول في أندرويد لـ PATH LOCK بمعرفة القسم المفتوح داخل تطبيقات التواصل المدعومة (إنستغرام، تيك توك، يوتيوب، فيسبوك، سناب شات) لإيقاف مقاطع الفيديو القصيرة فقط (Reels وShorts وFor You وFollowing وSpotlight)، مع إبقاء التصفح العادي والفيديوهات العادية والرسائل الخاصة ورفع المحتوى متاحة دائماً.",
        manualNote = "يتطلب أندرويد تفعيل هذه الخدمة يدوياً من إعدادات النظام. لا يمكن لتطبيق PATH تفعيلها تلقائياً.",
        privacyNote = "ضمان الخصوصية: يفحص PATH LOCK معرّفات الواجهة الهيكلية محلياً على جهازك فقط. لا يقرأ أو يحفظ أو يرسل الرسائل الخاصة أو كلمات المرور أو ما تكتبه.",
        overlayPermissionNote = "صلاحية العرض فوق التطبيقات الأخرى (SYSTEM_ALERT_WINDOW) غير مطلوبة، لأن PATH LOCK يستخدم نافذة إمكانية الوصول المدمجة في أندرويد.",
        confirmationHeading = "حول نافذة التأكيد في أندرويد",
        confirmationBody = "عند تشغيل PATH LOCK، يعرض أندرويد نافذة تأكيد أمنية قياسية تظهر لكل خدمات إمكانية الوصول. اقرأها بهدوء واضغط على «سماح» أو «موافق» للمتابعة.",
        returnedWithoutEnablingNote = "لا يزال PATH LOCK غير مفعّل لأن صلاحية إمكانية الوصول لم تُشغّل بعد. اتبع الخطوات أعلاه واضغط على «فتح إعدادات إمكانية الوصول» لإكمال الإعداد.",
        openSettingsButton = "فتح إعدادات إمكانية الوصول",
        checkAgainButton = "تحديث الحالة",
        doneButton = "العودة إلى PATH LOCK",
        reopenTutorialButton = "دليل الإعداد",
        statusNotEnabled = "غير مفعّلة",
        statusEnabledNotConnected = "مفعّلة لكن غير متصلة",
        statusConnectedAndReady = "متصلة وجاهزة",
        steps = listOf(
            TutorialStepContent(
                number = 1,
                title = "افتح إعدادات إمكانية الوصول",
                description = "اضغط على زر «فتح إعدادات إمكانية الوصول» الأصفر بالأسفل للانتقال مباشرة إلى صفحة الإعدادات.",
            ),
            TutorialStepContent(
                number = 2,
                title = "افتح التطبيقات المثبّتة أو التي تم تنزيلها",
                description = "مرّر للأسفل واختر «التطبيقات المثبّتة» أو «التطبيقات المنزّلة» (قد يختلف الاسم قليلاً حسب نوع هاتفك مثل سامسونج أو بيكسل أو شاومي).",
            ),
            TutorialStepContent(
                number = 3,
                title = "ابحث عن PATH LOCK (أو PATH)",
                description = "اضغط على «PATH LOCK» في القائمة ثم فعّل زر التشغيل.",
            ),
            TutorialStepContent(
                number = 4,
                title = "وافق على نافذة التأكيد",
                description = "عند ظهور رسالة التأكيد القياسية من أندرويد، اضغط على «سماح» أو «موافق».",
            ),
            TutorialStepContent(
                number = 5,
                title = "عُد إلى تطبيق PATH",
                description = "ارجع إلى PATH وستتحدث الحالة تلقائياً إلى «متصلة وجاهزة» فور ربط الخدمة.",
            ),
        ),
    )

    private val FRENCH = AccessibilityTutorialContent(
        screenTitle = "Guide de configuration Accessibilité",
        introHeading = "Pourquoi PATH LOCK a besoin de l'accessibilité",
        introBody = "L'accès Accessibilité d'Android permet à PATH LOCK d'identifier la section ouverte dans les applications prises en charge (Instagram, TikTok, YouTube, Facebook et Snapchat) afin de bloquer UNIQUEMENT les flux vidéo courts (Reels, TikTok For You et Following, YouTube Shorts et Spotlight), tout en gardant la navigation normale, les vidéos ordinaires, vos messages privés et vos publications accessibles.",
        manualNote = "Android exige que vous activiez ce service manuellement dans les Paramètres. PATH ne peut pas l'activer automatiquement.",
        privacyNote = "Respect de la vie privée : PATH LOCK vérifie uniquement des identifiants structurels localement sur votre appareil. Il ne lit, ne stocke et ne transmet jamais vos messages privés, mots de passe ou textes saisis.",
        overlayPermissionNote = "L'autorisation « Afficher par-dessus d'autres applications » (SYSTEM_ALERT_WINDOW) n'est PAS nécessaire : PATH LOCK utilise la superposition intégrée d'Accessibilité.",
        confirmationHeading = "À propos de l'écran de confirmation Android",
        confirmationBody = "Lorsque vous activez PATH LOCK, Android affiche une boîte de confirmation standard commune à tous les services d'accessibilité. Lisez-la simplement et appuyez sur « Autoriser » ou « OK » pour continuer.",
        returnedWithoutEnablingNote = "PATH LOCK reste inactif car le service d'accessibilité n'est pas encore activé. Suivez les étapes ci-dessus et ouvrez les paramètres d'accessibilité pour terminer.",
        openSettingsButton = "Ouvrir les paramètres d'accessibilité",
        checkAgainButton = "Actualiser le statut",
        doneButton = "Retour à PATH LOCK",
        reopenTutorialButton = "Tutoriel d'installation",
        statusNotEnabled = "Non activé",
        statusEnabledNotConnected = "Activé mais non connecté",
        statusConnectedAndReady = "Connecté et prêt",
        steps = listOf(
            TutorialStepContent(
                number = 1,
                title = "Ouvrir les paramètres d'accessibilité",
                description = "Appuyez sur le bouton jaune « Ouvrir les paramètres d'accessibilité » ci-dessous.",
            ),
            TutorialStepContent(
                number = 2,
                title = "Ouvrir les applications installées / téléchargées",
                description = "Faites défiler et sélectionnez « Applications installées » ou « Services téléchargés » (le nom varie selon la marque : Samsung, Pixel, Xiaomi…).",
            ),
            TutorialStepContent(
                number = 3,
                title = "Trouver PATH LOCK (ou PATH)",
                description = "Sélectionnez « PATH LOCK » dans la liste et activez l'interrupteur.",
            ),
            TutorialStepContent(
                number = 4,
                title = "Confirmer la demande Android",
                description = "Sur l'écran de confirmation standard d'Android, appuyez sur « Autoriser » ou « OK ».",
            ),
            TutorialStepContent(
                number = 5,
                title = "Revenir dans PATH",
                description = "Revenez dans PATH. Le statut passera automatiquement à « Connecté et prêt » dès que le service sera relié.",
            ),
        ),
    )
}
