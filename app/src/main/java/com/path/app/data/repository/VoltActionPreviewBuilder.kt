package com.path.app.data.repository

import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import kotlinx.serialization.json.*

data class VoltPreviewParam(
    val key: String,
    val label: String,
    val value: String,
)

data class VoltActionPreview(
    val actionId: String,
    val canonicalType: String,
    val title: String,
    val description: String,
    val operationLabel: String,
    val targetLabel: String?,
    val summary: String,
    val parameters: List<VoltPreviewParam>,
    val modifiesData: Boolean,
    val consumesQuota: Boolean,
    val sensitive: Boolean,
    val requiresInternet: Boolean,
    val isSupported: Boolean,
    val isAuthorized: Boolean,
    val isAmbiguous: Boolean,
    val clarificationMessage: String?,
    val consequences: List<String>,
) {
    val canConfirm: Boolean
        get() = isSupported && isAuthorized && !isAmbiguous
}

private data class ActionMeta(
    val enTitle: String,
    val arTitle: String,
    val frTitle: String,
    val enDesc: String,
    val arDesc: String,
    val frDesc: String,
    val enOp: String,
    val arOp: String,
    val frOp: String,
    val modifiesData: Boolean = true,
)

/**
 * Pure Kotlin helper that transforms a [VoltPendingAction] and current [PathAppSnapshot]
 * into an exact, localized, non-hallucinated confirmation preview for EN, AR (RTL), and FR.
 *
 * Rules:
 * - Reads strictly from [VoltPendingAction.summary] and [VoltPendingAction.paramsJson].
 * - Resolves IDs into readable names ONLY when reliably matched in [snapshot].
 * - Never invents missing targets or values.
 * - Flags missing or ambiguous targets so confirmation stays disabled until clarified.
 * - Redacts credential/token-like parameter keys so secrets never appear in UI.
 */
object VoltActionPreviewBuilder {

    private val json = Json { ignoreUnknownKeys = true }

    private val sensitiveKeyFragments = listOf(
        "password",
        "passwd",
        "secret",
        "token",
        "apikey",
        "api_key",
        "authorization",
        "bearer",
        "credential",
        "privatekey",
        "private_key",
        "cookie",
        "sessionid_secret",
    )

    private val metadataByType: Map<String, ActionMeta> = mapOf(
        // Settings, Appearance, Profile, Privacy, Notifications, Sessions, Sync & Safety
        "set_theme" to ActionMeta(
            "Switch App Theme", "تغيير مظهر التطبيق", "Changer le thème de l'application",
            "Changes PATH's display theme mode.", "يغيّر وضع مظهر عرض تطبيق PATH.", "Modifie le mode d'affichage de PATH.",
            "Update setting", "تحديث إعداد", "Mettre à jour un paramètre",
        ),
        "update_appearance" to ActionMeta(
            "Update Appearance", "تحديث إعدادات المظهر", "Mettre à jour l'apparence",
            "Updates contrast, density, motion, or language.", "يحدّث التباين أو الكثافة أو الحركة أو اللغة.", "Met à jour le contraste, la densité, le mouvement ou la langue.",
            "Update settings", "تحديث إعدادات", "Mettre à jour les paramètres",
        ),
        "update_settings" to ActionMeta(
            "Update App Settings", "تحديث إعدادات التطبيق", "Mettre à jour les paramètres",
            "Modifies selected app, sound, alert, goal, or timer settings.", "يعدّل إعدادات التطبيق أو الصوت أو التنبيهات أو الأهداف أو المؤقت المحددة.", "Modifie les paramètres sélectionnés de l'application.",
            "Update settings", "تحديث إعدادات", "Mettre à jour les paramètres",
        ),
        "update_privacy_settings" to ActionMeta(
            "Update Privacy Settings", "تحديث إعدادات الخصوصية", "Mettre à jour la confidentialité",
            "Changes profile visibility, friend request rules, or week start day.", "يغيّر خصوصية الملف أو طلبات الصداقة أو يوم بداية الأسبوع.", "Modifie la visibilité, les demandes d'amis ou le début de semaine.",
            "Update privacy", "تحديث الخصوصية", "Modifier la confidentialité",
        ),
        "update_profile" to ActionMeta(
            "Update Profile", "تحديث الملف الشخصي", "Mettre à jour le profil",
            "Updates your display name or email address.", "يحدّث اسم العرض أو البريد الإلكتروني.", "Met à jour votre nom complet ou e-mail.",
            "Update profile", "تحديث الملف", "Modifier le profil",
        ),
        "update_notification_preferences" to ActionMeta(
            "Update Notification Preferences", "تحديث تفضيلات الإشعارات", "Mettre à jour les notifications",
            "Changes alert toggles and quiet hours.", "يغيّر إعدادات التنبيهات وساعات الهدوء.", "Modifie les alertes et les heures calmes.",
            "Update preferences", "تحديث التفضيلات", "Modifier les préférences",
        ),
        "mark_notification_read" to ActionMeta(
            "Mark Notification Read", "تحديد الإشعار كمقروء", "Marquer la notification comme lue",
            "Marks one notification as read.", "يحدد إشعاراً واحداً كمقروء.", "Marque une notification comme lue.",
            "Mark read", "تحديد كمقروء", "Marquer comme lu",
        ),
        "mark_all_notifications_read" to ActionMeta(
            "Mark All Notifications Read", "تحديد كل الإشعارات كمقروءة", "Tout marquer comme lu",
            "Marks every unread notification as read.", "يحدد جميع الإشعارات غير المقروءة كمقروءة.", "Marque toutes les notifications non lues comme lues.",
            "Bulk update", "تحديث جماعي", "Mise à jour groupée",
        ),
        "revoke_session" to ActionMeta(
            "Revoke Device Session", "إلغاء جلسة جهاز", "Révoquer une session",
            "Removes a saved device session record.", "يزيل سجل جلسة جهاز محفوظ.", "Supprime un enregistrement de session.",
            "Revoke", "إلغاء", "Révoquer",
        ),
        "revoke_other_sessions" to ActionMeta(
            "Revoke Other Sessions", "إلغاء الجلسات الأخرى", "Révoquer les autres sessions",
            "Removes all saved device sessions except this one.", "يزيل جميع جلسات الأجهزة الأخرى عدا الحالية.", "Supprime toutes les autres sessions sauf celle-ci.",
            "Revoke", "إلغاء", "Révoquer",
        ),
        "create_local_backup" to ActionMeta(
            "Create Local Backup", "إنشاء نسخة احتياطية محلية", "Créer une sauvegarde locale",
            "Creates a SHA-256 verified backup file on this device.", "ينشئ ملف نسخة احتياطية موثقاً على هذا الجهاز.", "Crée une sauvegarde vérifiée sur cet appareil.",
            "Create backup", "إنشاء نسخة", "Créer une sauvegarde",
        ),
        "verify_backup" to ActionMeta(
            "Verify Backup Integrity", "التحقق من سلامة النسخة الاحتياطية", "Vérifier la sauvegarde",
            "Checks SHA-256 integrity without overwriting data.", "يتحقق من سلامة النسخة الاحتياطية دون تعديل البيانات.", "Vérifie l'intégrité SHA-256 sans écraser les données.",
            "Verify (read-only)", "تحقق (قراءة فقط)", "Vérifier (lecture seule)",
            modifiesData = false,
        ),
        "sync_now" to ActionMeta(
            "Sync Data Now", "مزامنة البيانات الآن", "Synchroniser maintenant",
            "Uploads pending local changes and refreshes cloud state.", "يرفع التغييرات المعلقة ويحدّث الحالة السحابية.", "Envoie les changements en attente et actualise le cloud.",
            "Cloud sync", "مزامنة سحابية", "Synchronisation cloud",
            modifiesData = false,
        ),
        "block_user" to ActionMeta(
            "Block User", "حظر مستخدم", "Bloquer un utilisateur",
            "Blocks the user and removes them from your friends list.", "يحظر المستخدم ويزيله من قائمة الأصدقاء.", "Bloque l'utilisateur et le retire de vos amis.",
            "Block", "حظر", "Bloquer",
        ),
        "unblock_user" to ActionMeta(
            "Unblock User", "إلغاء حظر مستخدم", "Débloquer un utilisateur",
            "Removes a user from your blocked list.", "يزيل المستخدم من قائمة المحظورين.", "Retire un utilisateur de la liste bloquée.",
            "Unblock", "إلغاء الحظر", "Débloquer",
        ),

        // Planner, Notes, Timer & Study Plans
        "create_task" to ActionMeta(
            "Add Planner Task", "إضافة مهمة للمخطط", "Ajouter une tâche",
            "Creates a new daily planner task.", "ينشئ مهمة جديدة في المخطط اليومي.", "Crée une nouvelle tâche du planificateur.",
            "Create task", "إنشاء مهمة", "Créer une tâche",
        ),
        "update_task" to ActionMeta(
            "Update Planner Task", "تعديل مهمة في المخطط", "Modifier la tâche",
            "Edits fields or notes on an existing task.", "يعدّل تفاصيل أو ملاحظات مهمة حالية.", "Modifie les champs ou notes d'une tâche existante.",
            "Update task", "تعديل مهمة", "Modifier la tâche",
        ),
        "complete_task" to ActionMeta(
            "Complete Planner Task", "إكمال مهمة", "Terminer la tâche",
            "Marks a planner task completed if required focus time is done.", "يحدد المهمة كمكتملة عند استيفاء وقت التركيز المطلوب.", "Marque la tâche comme terminée si le focus requis est atteint.",
            "Complete task", "إكمال مهمة", "Terminer la tâche",
        ),
        "uncomplete_task" to ActionMeta(
            "Reopen Planner Task", "إعادة فتح مهمة", "Rouvrir la tâche",
            "Reopens a completed planner task.", "يعيد فتح مهمة مكتملة.", "Rouvre une tâche terminée.",
            "Reopen task", "إعادة فتح", "Rouvrir la tâche",
        ),
        "delete_task" to ActionMeta(
            "Delete Planner Task", "حذف مهمة", "Supprimer la tâche",
            "Permanently deletes this planner task.", "يحذف هذه المهمة نهائياً من المخطط.", "Supprime définitivement cette tâche.",
            "Delete task", "حذف مهمة", "Supprimer la tâche",
        ),
        "dismiss_planner_suggestion" to ActionMeta(
            "Dismiss Suggestion", "تجاهل الاقتراح", "Ignorer la suggestion",
            "Hides this planner suggestion.", "يخفي هذا الاقتراح من المخطط.", "Masque cette suggestion.",
            "Dismiss", "تجاهل", "Ignorer",
        ),
        "claim_freedom_reward" to ActionMeta(
            "Claim Freedom Reward", "استلام مكافأة الوقت الحر", "Réclamer la récompense",
            "Marks an earned freedom reward as claimed.", "يحدد مكافأة الوقت الحر كمستلمة.", "Marque une récompense comme réclamée.",
            "Claim reward", "استلام مكافأة", "Réclamer",
        ),
        "record_focus_session" to ActionMeta(
            "Log Focus Session", "تسجيل جلسة تركيز", "Enregistrer une session",
            "Adds a focus session record to your history.", "يضيف جلسة تركيز إلى السجل.", "Ajoute une session de focus à l'historique.",
            "Create record", "إنشاء سجل", "Créer un enregistrement",
        ),
        "start_planner_day" to ActionMeta(
            "Start Planner Timer", "بدء مؤقت المخطط", "Démarrer le minuteur",
            "Starts the daily focus timer.", "يبدأ مؤقت التركيز اليومي.", "Démarre le minuteur quotidien.",
            "Start timer", "بدء المؤقت", "Démarrer",
        ),
        "toggle_planner_timer_pause" to ActionMeta(
            "Pause/Resume Timer", "إيقاف/استئناف المؤقت", "Pause/Reprise du minuteur",
            "Toggles pause on the active planner timer.", "يبدّل بين الإيقاف المؤقت والاستئناف للمؤقت.", "Met en pause ou reprend le minuteur.",
            "Toggle timer", "تبديل المؤقت", "Basculer le minuteur",
        ),
        "reset_planner_timer" to ActionMeta(
            "Reset Planner Timer", "إعادة ضبط المؤقت", "Réinitialiser le minuteur",
            "Resets the active planner timer state.", "يعيد ضبط حالة مؤقت المخطط.", "Réinitialise le minuteur actif.",
            "Reset timer", "إعادة ضبط", "Réinitialiser",
        ),
        "select_focus_task" to ActionMeta(
            "Select Focus Task", "اختيار مهمة التركيز", "Sélectionner la tâche active",
            "Sets which task the planner timer tracks.", "يحدد المهمة التي يتتبعها المؤقت.", "Définit la tâche suivie par le minuteur.",
            "Select task", "اختيار مهمة", "Sélectionner",
        ),
        "create_study_plan" to ActionMeta(
            "Create Study Plan", "إنشاء خطة دراسية", "Créer un plan d'étude",
            "Creates a structured exam study plan.", "ينشئ خطة دراسية منظمة للامتحان.", "Crée un plan d'étude structuré.",
            "Create plan", "إنشاء خطة", "Créer un plan",
        ),
        "toggle_study_plan_item" to ActionMeta(
            "Toggle Study Plan Item", "تحديث عنصر الخطة", "Basculer un élément du plan",
            "Toggles completion on a study plan item.", "يبدّل حالة إكمال عنصر في الخطة.", "Change l'état d'un élément du plan.",
            "Update item", "تحديث عنصر", "Modifier l'élément",
        ),
        "toggle_study_plan_topic" to ActionMeta(
            "Toggle Study Plan Topic", "تحديث موضوع الخطة", "Basculer un sujet du plan",
            "Toggles completion on a study plan topic.", "يبدّل حالة إكمال موضوع في الخطة.", "Change l'état d'un sujet du plan.",
            "Update topic", "تحديث موضوع", "Modifier le sujet",
        ),
        "toggle_revision_recommendation" to ActionMeta(
            "Toggle Revision Item", "تحديث توصية المراجعة", "Basculer la révision",
            "Toggles completion on a revision recommendation.", "يبدّل حالة إكمال توصية المراجعة.", "Change l'état d'une recommandation de révision.",
            "Update revision", "تحديث مراجعة", "Modifier la révision",
        ),

        // PATH LOCK
        "update_app_restriction" to ActionMeta(
            "Update App Restriction", "تحديث قيد التطبيق", "Mettre à jour la restriction",
            "Changes restriction rules for a managed app (cannot weaken while ACTIVE).", "يعدّل قيود تطبيق محدد (لا يمكن إضعافها أثناء التفعيل).", "Modifie la restriction d'une application (impossible d'affaiblir si ACTIF).",
            "Update rule", "تحديث قيد", "Modifier la règle",
        ),
        "activate_path_lock" to ActionMeta(
            "Activate PATH LOCK", "تفعيل PATH LOCK", "Activer PATH LOCK",
            "Enables PATH LOCK protection if Accessibility permission is granted.", "يفعّل حماية PATH LOCK عند توفر صلاحية إمكانية الوصول.", "Active PATH LOCK si l'accessibilité est accordée.",
            "Activate", "تفعيل", "Activer",
        ),
        "update_path_lock_schedule" to ActionMeta(
            "Update PATH LOCK Schedule", "تحديث جدول PATH LOCK", "Mettre à jour le planning",
            "Changes the scheduled PATH LOCK window.", "يعدّل مواعيد جدولة PATH LOCK.", "Modifie la plage horaire PATH LOCK.",
            "Update schedule", "تحديث الجدول", "Modifier le planning",
        ),
        "open_path_lock_deactivate" to ActionMeta(
            "Open Deactivation Challenge", "فتح تحدي إيقاف PATH LOCK", "Ouvrir le défi de désactivation",
            "Opens the verification screen; PATH LOCK stays active until completed.", "يفتح شاشة التحقق ويبقى PATH LOCK مفعّلاً حتى الإكمال.", "Ouvre l'écran de vérification ; PATH LOCK reste actif.",
            "Navigate (free)", "انتقال (مجاني)", "Navigation (gratuit)",
            modifiesData = false,
        ),
        "open_path_lock_permissions" to ActionMeta(
            "Open Accessibility Settings", "فتح إعدادات إمكانية الوصول", "Ouvrir l'accessibilité",
            "Opens Android Accessibility Settings for PATH LOCK setup.", "يفتح إعدادات إمكانية الوصول لتجهيز PATH LOCK.", "Ouvre les paramètres d'accessibilité Android.",
            "Navigate (free)", "انتقال (مجاني)", "Navigation (gratuit)",
            modifiesData = false,
        ),

        // Classrooms, Social & Challenges
        "join_classroom_by_code" to ActionMeta(
            "Join Classroom", "الانضمام إلى فصل", "Rejoindre une classe",
            "Joins a classroom using an invite code.", "ينضم إلى فصل دراسي باستخدام رمز الدعوة.", "Rejoint une classe avec un code.",
            "Join", "انضمام", "Rejoindre",
        ),
        "send_classroom_message" to ActionMeta(
            "Send Classroom Message", "إرسال رسالة للفصل", "Envoyer un message à la classe",
            "Posts a message visible to classroom members.", "ينشر رسالة مرئية لأعضاء الفصل.", "Publie un message visible par la classe.",
            "Post message", "نشر رسالة", "Publier",
        ),
        "submit_homework" to ActionMeta(
            "Submit Homework", "تسليم الواجب", "Rendre le devoir",
            "Marks homework submitted for teacher grading.", "يسلّم الواجب ليقوم المعلم بتصحيحه.", "Envoie le devoir pour notation par l'enseignant.",
            "Submit", "تسليم", "Soumettre",
        ),
        "submit_exam" to ActionMeta(
            "Submit Exam", "تسليم الامتحان", "Rendre l'examen",
            "Submits your exam answers.", "يرسل إجابات الامتحان.", "Soumet vos réponses d'examen.",
            "Submit exam", "تسليم امتحان", "Soumettre l'examen",
        ),
        "mark_rank_event_viewed" to ActionMeta(
            "Mark Rank Event Viewed", "تحديد حدث الترتيب كمقروء", "Marquer l'événement vu",
            "Records that you viewed a classroom rank overtake event.", "يسجّل اطلاعك على حدث الترتيب.", "Marque un dépassement de classement comme vu.",
            "Mark viewed", "تحديد كمقروء", "Marquer vu",
        ),
        "add_friend" to ActionMeta(
            "Send Friend Request", "إرسال طلب صداقة", "Envoyer une demande d'ami",
            "Sends a friend request to a username.", "يرسل طلب صداقة لاسم المستخدم.", "Envoie une demande d'ami.",
            "Send request", "إرسال طلب", "Envoyer une demande",
        ),
        "respond_friend_request" to ActionMeta(
            "Respond to Friend Request", "الرد على طلب صداقة", "Répondre à la demande d'ami",
            "Accepts or declines a pending friend request.", "يقبل أو يرفض طلب صداقة معلقاً.", "Accepte ou refuse une demande d'ami.",
            "Respond", "رد", "Répondre",
        ),
        "remove_friend" to ActionMeta(
            "Remove Friend", "إزالة صديق", "Supprimer un ami",
            "Removes this user from your friends list.", "يزيل هذا المستخدم من قائمة الأصدقاء.", "Retire cet utilisateur de vos amis.",
            "Remove", "إزالة", "Retirer",
        ),
        "create_group" to ActionMeta(
            "Create Study Group", "إنشاء مجموعة دراسة", "Créer un groupe d'étude",
            "Creates a new study group with an invite code.", "ينشئ مجموعة دراسة جديدة برمز دعوة.", "Crée un nouveau groupe d'étude.",
            "Create group", "إنشاء مجموعة", "Créer un groupe",
        ),
        "join_group_by_code" to ActionMeta(
            "Join Study Group", "الانضمام لمجموعة", "Rejoindre un groupe",
            "Joins a study group using an invite code.", "ينضم إلى مجموعة دراسة برمز الدعوة.", "Rejoint un groupe avec un code.",
            "Join", "انضمام", "Rejoindre",
        ),
        "regenerate_group_invite" to ActionMeta(
            "Regenerate Group Code", "تجديد رمز المجموعة", "Régénérer le code du groupe",
            "Replaces the group's invite code and revokes the old one.", "يستبدل رمز دعوة المجموعة ويلغي القديم.", "Remplace le code du groupe et révoque l'ancien.",
            "Rotate code", "تجديد الرمز", "Régénérer",
        ),
        "create_challenge" to ActionMeta(
            "Create Challenge", "إنشاء تحدٍ", "Créer un défi",
            "Starts a new friend challenge.", "يبدأ تحدياً جديداً مع الأصدقاء.", "Crée un nouveau défi.",
            "Create challenge", "إنشاء تحدٍ", "Créer un défi",
        ),

        // Teacher & SmartMark
        "create_classroom" to ActionMeta(
            "Create Classroom", "إنشاء فصل دراسي", "Créer une classe",
            "Creates a new teacher-owned classroom.", "ينشئ فصلاً دراسياً جديداً.", "Crée une nouvelle classe.",
            "Create classroom", "إنشاء فصل", "Créer une classe",
        ),
        "regenerate_classroom_invite" to ActionMeta(
            "Regenerate Classroom Code", "تجديد رمز الفصل", "Régénérer le code classe",
            "Replaces the classroom invite code and revokes the old one.", "يستبدل رمز دعوة الفصل ويلغي القديم.", "Remplace le code de la classe.",
            "Rotate code", "تجديد الرمز", "Régénérer",
        ),
        "revoke_classroom_invite" to ActionMeta(
            "Revoke Classroom Invite", "إلغاء رمز دعوة الفصل", "Révoquer le code classe",
            "Disables this classroom invite code.", "يعطّل رمز الدعوة لهذا الفصل.", "Désactive ce code d'invitation.",
            "Revoke", "إلغاء", "Révoquer",
        ),
        "create_homework" to ActionMeta(
            "Create Homework", "إنشاء واجب منزلي", "Créer un devoir",
            "Publishes a new homework assignment in a classroom.", "ينشر واجباً منزلياً جديداً في الفصل.", "Publie un nouveau devoir dans la classe.",
            "Create homework", "إنشاء واجب", "Créer un devoir",
        ),
        "create_exam" to ActionMeta(
            "Create Exam", "إنشاء امتحان", "Créer un examen",
            "Publishes a timed exam in a classroom.", "ينشر امتحاناً محدداً بوقت في الفصل.", "Publie un examen chronométré.",
            "Create exam", "إنشاء امتحان", "Créer un examen",
        ),
        "grade_exam_submission" to ActionMeta(
            "Grade Exam Submission", "تصحيح إجابة امتحان", "Noter un examen",
            "Assigns a manual mark to a student's exam submission.", "يمنح درجة يدوية لإجابة امتحان الطالب.", "Attribue une note manuelle à un examen.",
            "Grade", "تصحيح", "Noter",
        ),
        "create_smartmark_assignment" to ActionMeta(
            "Create SmartMark Assignment", "إنشاء مهمة SmartMark", "Créer un devoir SmartMark",
            "Creates a SmartMark assignment for a classroom.", "ينشئ مهمة SmartMark للفصل.", "Crée un devoir SmartMark.",
            "Create assignment", "إنشاء مهمة", "Créer",
        ),
        "save_smartmark_mark_scheme" to ActionMeta(
            "Save Mark Scheme", "حفظ نموذج الإجابة", "Enregistrer le barème",
            "Saves rubric questions and summary for SmartMark.", "يحفظ أسئلة وملخص نموذج الإجابة.", "Enregistre le barème SmartMark.",
            "Update rubric", "تحديث النموذج", "Modifier le barème",
        ),
        "run_smartmark_ai_grade" to ActionMeta(
            "Run SmartMark AI Grading", "تشغيل التصحيح الذكي", "Lancer la correction IA",
            "Generates a teacher-reviewable AI grading draft.", "ينشئ مسودة تصحيح ذكية لمراجعة المعلم.", "Génère un brouillon de correction IA.",
            "AI grade draft", "مسودة تصحيح", "Correction IA",
        ),
        "override_smartmark_score" to ActionMeta(
            "Override SmartMark Score", "تعديل درجة SmartMark", "Modifier la note SmartMark",
            "Manually overrides a submission score with an audit note.", "يعدّل درجة التسليم يدوياً مع ملاحظة تدقيق.", "Modifie manuellement la note avec audit.",
            "Override score", "تعديل درجة", "Modifier la note",
        ),
        "release_smartmark_submission" to ActionMeta(
            "Release SmartMark Result", "نشر نتيجة SmartMark", "Publier le résultat SmartMark",
            "Publishes final marks to the student and linked parents.", "ينشر النتيجة النهائية للطالب وأولياء الأمور المرتبطين.", "Publie la note à l'élève et aux parents liés.",
            "Release result", "نشر النتيجة", "Publier",
        ),
        "add_question_bank_entry" to ActionMeta(
            "Add Question Bank Item", "إضافة سؤال لبنك الأسئلة", "Ajouter une question",
            "Saves a question and model answer to your bank.", "يحفظ سؤالاً وإجابته النموذجية في بنك الأسئلة.", "Ajoute une question à la banque.",
            "Create question", "إنشاء سؤال", "Ajouter",
        ),

        // Parent & Linking
        "create_parent_invite" to ActionMeta(
            "Generate Parent Invite Code", "إنشاء رمز ربط ولي الأمر", "Générer un code parent",
            "Generates a 24-hour code for a student to approve.", "ينشئ رمز ربط صالحاً لمدة 24 ساعة لموافقة الطالب.", "Génère un code valable 24 h à approuver par l'élève.",
            "Create invite", "إنشاء دعوة", "Générer un code",
        ),
        "approve_parent_invite" to ActionMeta(
            "Approve Parent Link", "الموافقة على ربط ولي الأمر", "Approuver le lien parent",
            "Grants a parent read-only monitoring access to your progress.", "يمنح ولي الأمر صلاحية متابعة للقراءة فقط لتقدمك.", "Autorise un parent à suivre vos progrès en lecture seule.",
            "Approve link", "موافقة على ربط", "Approuver",
        ),
        "revoke_parent_link" to ActionMeta(
            "Revoke Parent Link", "إلغاء ربط ولي الأمر", "Révoquer le lien parent",
            "Immediately ends parent monitoring access.", "ينهي صلاحية متابعة ولي الأمر فوراً.", "Met fin immédiatement au suivi parental.",
            "Revoke link", "إلغاء ربط", "Révoquer",
        ),
        "acknowledge_low_mark_alert" to ActionMeta(
            "Acknowledge Low-Mark Alert", "تأكيد تنبيه الدرجة المنخفضة", "Accuser réception de l'alerte",
            "Marks a low-mark alert as acknowledged.", "يحدد تنبيه الدرجة المنخفضة كمقروء.", "Marque l'alerte comme vue.",
            "Acknowledge", "تأكيد", "Accuser réception",
        ),
        "generate_weekly_parent_report" to ActionMeta(
            "Generate Weekly Report", "إنشاء التقرير الأسبوعي", "Générer le rapport hebdomadaire",
            "Builds a weekly summary report for a linked student.", "يعدّ تقريراً أسبوعياً للطالب المرتبط.", "Génère un résumé hebdomadaire pour l'élève lié.",
            "Generate report", "إنشاء تقرير", "Générer",
        ),

        // Stage 2E additions
        "clear_volt_history" to ActionMeta(
            "Clear VOLT History", "مسح سجل محادثة VOLT", "Effacer l'historique VOLT",
            "Deletes all messages in your VOLT conversation history.", "يمسح جميع رسائل سجل محادثة VOLT الخاصة بك.", "Supprime tous les messages de votre historique VOLT.",
            "Delete history", "مسح السجل", "Effacer",
        ),
        "navigate_to_screen" to ActionMeta(
            "Open PATH Screen", "فتح شاشة داخل PATH", "Ouvrir un écran PATH",
            "Opens an allowed screen inside PATH without modifying data.", "يفتح شاشة مسموحاً بها داخل PATH دون تعديل البيانات.", "Ouvre un écran autorisé dans PATH sans modifier les données.",
            "Navigate (read-only)", "انتقال (قراءة فقط)", "Navigation (lecture seule)",
            modifiesData = false,
        ),
        "query_path_summary" to ActionMeta(
            "Read PATH Summary", "عرض ملخص بيانات PATH", "Lire le résumé PATH",
            "Reads a live summary of your own PATH records without modifying data.", "يعرض ملخصاً مباشراً لبياناتك دون أي تعديل.", "Lit un résumé de vos données PATH sans modification.",
            "Read summary", "قراءة ملخص", "Lire le résumé",
            modifiesData = false,
        ),
        "create_challenge_from_template" to ActionMeta(
            "Start Challenge from Template", "بدء تحدٍ من قالب جاهز", "Lancer un défi depuis un modèle",
            "Creates a new study challenge using a built-in PATH template.", "ينشئ تحدياً دراسياً جديداً باستخدام أحد القوالب الجاهزة.", "Crée un défi d'étude à partir d'un modèle PATH intégré.",
            "Create challenge", "إنشاء تحدٍ", "Créer un défi",
        ),
        "add_smartmark_submission" to ActionMeta(
            "Add SmartMark Submission", "إضافة تسليم SmartMark", "Ajouter une copie SmartMark",
            "Records a SmartMark submission for a real classroom member.", "يسجّل تسليم SmartMark لعضو فعلي في الفصل.", "Enregistre une copie SmartMark pour un élève de la classe.",
            "Add submission", "إضافة تسليم", "Ajouter la copie",
        ),
        "attach_smartmark_file_metadata" to ActionMeta(
            "Record SmartMark File Metadata", "تسجيل بيانات ملف SmartMark", "Enregistrer les métadonnées SmartMark",
            "Records file metadata only (no binary upload) on your SmartMark assignment.", "يسجّل بيانات الملف الوصفية فقط (دون رفع ملف ثنائي).", "Enregistre uniquement les métadonnées du fichier (sans téléversement).",
            "Record metadata", "تسجيل بيانات", "Enregistrer métadonnées",
        ),
    )

    private val paramLabels: Map<String, Triple<String, String, String>> = mapOf(
        "themeMode" to Triple("Theme", "المظهر", "Thème"),
        "contrast" to Triple("Contrast", "التباين", "Contraste"),
        "density" to Triple("Density", "الكثافة", "Densité"),
        "motion" to Triple("Motion", "الحركة", "Animation"),
        "language" to Triple("Language", "اللغة", "Langue"),
        "soundEffectsEnabled" to Triple("Sound Effects", "المؤثرات الصوتية", "Effets sonores"),
        "achievementSoundEnabled" to Triple("Achievement Sound", "صوت الإنجازات", "Son des succès"),
        "focusSoundEnabled" to Triple("Focus Sound", "صوت التركيز", "Son de concentration"),
        "pushNotificationsEnabled" to Triple("Push Notifications", "الإشعارات الفورية", "Notifications push"),
        "homeworkAlertsEnabled" to Triple("Homework Alerts", "تنبيهات الواجبات", "Alertes devoirs"),
        "lowMarkAlertsEnabled" to Triple("Low-Mark Alerts", "تنبيهات الدرجات المنخفضة", "Alertes notes basses"),
        "weeklyParentDigestEnabled" to Triple("Weekly Parent Digest", "الملخص الأسبوعي لولي الأمر", "Résumé hebdomadaire"),
        "dailyGoalMinutes" to Triple("Daily Goal", "الهدف اليومي", "Objectif quotidien"),
        "focusTimerMinutes" to Triple("Focus Timer", "مؤقت التركيز", "Minuteur focus"),
        "breakTimerMinutes" to Triple("Break Timer", "مؤقت الاستراحة", "Minuteur pause"),
        "offlineModeEnabled" to Triple("Offline Mode", "وضع عدم الاتصال", "Mode hors ligne"),
        "profileVisibility" to Triple("Visibility", "الخصوصية", "Visibilité"),
        "allowFriendRequests" to Triple("Allow Friend Requests", "السماح بطلبات الصداقة", "Autoriser demandes d'amis"),
        "weekStartsOn" to Triple("Week Starts On", "بداية الأسبوع", "Début de semaine"),
        "fullName" to Triple("Full Name", "الاسم الكامل", "Nom complet"),
        "email" to Triple("Email", "البريد الإلكتروني", "E-mail"),
        "title" to Triple("Title", "العنوان", "Titre"),
        "matchTitle" to Triple("Target Title", "العنوان المستهدف", "Titre ciblé"),
        "subject" to Triple("Subject", "المادة", "Matière"),
        "subjects" to Triple("Subjects", "المواد", "Matières"),
        "scheduledDate" to Triple("Date", "التاريخ", "Date"),
        "dueDate" to Triple("Due Date", "تاريخ الاستحقاق", "Échéance"),
        "examDate" to Triple("Exam Date", "تاريخ الامتحان", "Date d'examen"),
        "startTime" to Triple("Start Time", "وقت البدء", "Heure de début"),
        "durationMinutes" to Triple("Duration", "المدة", "Durée"),
        "dailyMinutes" to Triple("Daily Time", "الوقت اليومي", "Temps quotidien"),
        "completedMinutes" to Triple("Completed Time", "الوقت المكتمل", "Temps effectué"),
        "plannedMinutes" to Triple("Planned Time", "الوقت المخطط", "Temps prévu"),
        "isRequired" to Triple("Required", "مطلوبة", "Obligatoire"),
        "notes" to Triple("Notes", "ملاحظات", "Notes"),
        "text" to Triple("Message", "الرسالة", "Message"),
        "description" to Triple("Description", "الوصف", "Description"),
        "name" to Triple("Name", "الاسم", "Nom"),
        "gradeLevel" to Triple("Grade Level", "الصف", "Niveau"),
        "code" to Triple("Invite Code", "رمز الدعوة", "Code d'invitation"),
        "username" to Triple("Username", "اسم المستخدم", "Identifiant"),
        "studentUsername" to Triple("Student Username", "اسم مستخدم الطالب", "Identifiant élève"),
        "studentName" to Triple("Student", "الطالب", "Élève"),
        "reason" to Triple("Reason", "السبب", "Motif"),
        "accept" to Triple("Accept", "قبول", "Accepter"),
        "format" to Triple("Format", "النمط", "Format"),
        "durationDays" to Triple("Days", "الأيام", "Jours"),
        "participantNames" to Triple("Participants", "المشاركون", "Participants"),
        "totalMarks" to Triple("Total Marks", "إجمالي الدرجات", "Barème"),
        "manualMarks" to Triple("Marks", "الدرجة", "Note"),
        "newMarks" to Triple("New Marks", "الدرجة الجديدة", "Nouvelle note"),
        "teacherNote" to Triple("Teacher Note", "ملاحظة المعلم", "Note enseignant"),
        "summary" to Triple("Summary", "الملخص", "Résumé"),
        "markSchemeSummary" to Triple("Rubric Summary", "ملخص النموذج", "Résumé du barème"),
        "type" to Triple("Type", "النوع", "Type"),
        "topic" to Triple("Topic", "الموضوع", "Sujet"),
        "difficulty" to Triple("Difficulty", "الصعوبة", "Difficulté"),
        "prompt" to Triple("Question", "السؤال", "Question"),
        "answer" to Triple("Answer", "الإجابة", "Réponse"),
        "marks" to Triple("Marks", "الدرجات", "Points"),
        "enabled" to Triple("Enabled", "مفعّل", "Activé"),
        "mode" to Triple("Mode", "الوضع", "Mode"),
        "keepAllowed" to Triple("Keep Allowed", "إبقاء مسموحاً", "Maintenir autorisé"),
        "blockedFeatures" to Triple("Blocked Features", "الميزات المحظورة", "Fonctions bloquées"),
        "start" to Triple("Start", "البدء", "Début"),
        "end" to Triple("End", "النهاية", "Fin"),
        "quietStart" to Triple("Quiet Start", "بداية الهدوء", "Début silence"),
        "quietEnd" to Triple("Quiet End", "نهاية الهدوء", "Fin silence"),
        "quietHoursEnabled" to Triple("Quiet Hours", "ساعات الهدوء", "Heures calmes"),
        "completed" to Triple("Completed", "مكتملة", "Terminée"),
        "taskId" to Triple("Task", "المهمة", "Tâche"),
        "classroomId" to Triple("Classroom", "الفصل", "Classe"),
        "classroomName" to Triple("Classroom", "الفصل", "Classe"),
        "homeworkId" to Triple("Homework", "الواجب", "Devoir"),
        "homeworkTitle" to Triple("Homework", "الواجب", "Devoir"),
        "examId" to Triple("Exam", "الامتحان", "Examen"),
        "examTitle" to Triple("Exam", "الامتحان", "Examen"),
        "assignmentId" to Triple("Assignment", "المهمة", "Devoir"),
        "assignmentTitle" to Triple("Assignment", "المهمة", "Devoir"),
        "submissionId" to Triple("Submission", "التسليم", "Copie"),
        "userId" to Triple("User", "المستخدم", "Utilisateur"),
        "groupId" to Triple("Group", "المجموعة", "Groupe"),
        "groupName" to Triple("Group", "المجموعة", "Groupe"),
        "notificationId" to Triple("Notification", "الإشعار", "Notification"),
        "sessionId" to Triple("Session", "الجلسة", "Session"),
        "backupId" to Triple("Backup", "النسخة", "Sauvegarde"),
        "linkId" to Triple("Parent Link", "رابط ولي الأمر", "Lien parent"),
        "studentId" to Triple("Student", "الطالب", "Élève"),
        "alertId" to Triple("Alert", "التنبيه", "Alerte"),
        "rewardId" to Triple("Reward", "المكافأة", "Récompense"),
        "planId" to Triple("Study Plan", "الخطة الدراسية", "Plan d'étude"),
        "itemId" to Triple("Plan Item", "عنصر الخطة", "Élément"),
        "topicId" to Triple("Topic", "الموضوع", "Sujet"),
        "recommendationId" to Triple("Recommendation", "التوصية", "Recommandation"),
        "invitationId" to Triple("Invite", "الدعوة", "Invitation"),
        "appId" to Triple("App", "التطبيق", "Application"),
        "eventId" to Triple("Rank Event", "حدث الترتيب", "Événement"),
        "suggestionKey" to Triple("Suggestion", "الاقتراح", "Suggestion"),
        "questions" to Triple("Questions", "الأسئلة", "Questions"),
        "answers" to Triple("Answers", "الإجابات", "Réponses"),
        "extractedText" to Triple("Extracted Text", "النص المستخرج", "Texte extrait"),
        "destination" to Triple("Destination", "الشاشة المستهدفة", "Destination"),
        "templateId" to Triple("Template", "القالب", "Modèle"),
        "templateTitle" to Triple("Template", "القالب", "Modèle"),
        "attachmentName" to Triple("Attachment Metadata", "اسم المرفق", "Métadonnée pièce jointe"),
        "fileName" to Triple("File Name", "اسم الملف", "Nom du fichier"),
        "mimeType" to Triple("MIME Type", "نوع الملف", "Type MIME"),
        "sizeBytes" to Triple("File Size", "حجم الملف", "Taille du fichier"),
        "role" to Triple("File Role", "دور الملف", "Rôle du fichier"),
    )

    fun build(
        action: VoltPendingAction,
        snapshot: PathAppSnapshot,
        lang: AppLanguage = snapshot.settings.language,
    ): VoltActionPreview {
        val canonicalType = VoltActionCatalog.canonicalize(action.actionType)
        val spec = VoltActionCatalog.specFor(canonicalType)
        val meta = metadataByType[canonicalType]

        val isSupported = spec != null && meta != null
        val isAuthorized = spec != null && VoltActionCatalog.isAuthorized(spec, snapshot.currentUser?.role)
        val consumesQuota = spec?.consumesQuota ?: action.consumesQuota
        val sensitive = (spec?.sensitive ?: action.sensitive) || action.sensitive
        val modifiesData = meta?.modifiesData ?: true
        val requiresInternet = consumesQuota

        val (params, parseError) = parseParamsSafe(action.paramsJson, canonicalType)
        val (targetLabel, ambiguityError) = resolveTargetAndAmbiguity(
            canonicalType = canonicalType,
            params = params,
            snapshot = snapshot,
            lang = lang,
            parseError = parseError,
        )

        val formattedParams = buildParameterRows(params, snapshot, lang, targetClassroomId = resolveClassroomId(params, snapshot))
        val consequences = buildConsequences(
            canonicalType = canonicalType,
            sensitive = sensitive,
            consumesQuota = consumesQuota,
            modifiesData = modifiesData,
            lang = lang,
        )

        val title = meta?.let { lang.tx(it.enTitle, it.arTitle, it.frTitle) }
            ?: canonicalType.replace("_", " ").replaceFirstChar { it.uppercase() }
        val description = meta?.let { lang.tx(it.enDesc, it.arDesc, it.frDesc) }
            ?: lang.tx("Unsupported action.", "إجراء غير مدعوم.", "Action non prise en charge.")
        val opLabel = meta?.let { lang.tx(it.enOp, it.arOp, it.frOp) }
            ?: lang.tx("Unknown operation", "عملية غير معروفة", "Opération inconnue")

        return VoltActionPreview(
            actionId = action.id,
            canonicalType = canonicalType,
            title = title,
            description = description,
            operationLabel = opLabel,
            targetLabel = targetLabel,
            summary = sanitizeDisplayText(action.summary).ifBlank { title },
            parameters = formattedParams,
            modifiesData = modifiesData,
            consumesQuota = consumesQuota,
            sensitive = sensitive,
            requiresInternet = requiresInternet,
            isSupported = isSupported,
            isAuthorized = isAuthorized,
            isAmbiguous = ambiguityError != null,
            clarificationMessage = ambiguityError,
            consequences = consequences,
        )
    }

    private fun parseParamsSafe(raw: String, canonicalType: String): Pair<JsonObject, Boolean> {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed == "{}") return JsonObject(emptyMap()) to false
        if (trimmed.startsWith("{")) {
            val parsed = runCatching { json.parseToJsonElement(trimmed).jsonObject }.getOrNull()
            return if (parsed != null) parsed to false else JsonObject(emptyMap()) to true
        }
        return if (canonicalType == "create_task") {
            buildJsonObject { put("title", trimmed) } to false
        } else {
            JsonObject(emptyMap()) to true
        }
    }

    private fun resolveClassroomId(params: JsonObject, snapshot: PathAppSnapshot): String? {
        params.str("classroomId")?.let { id ->
            if (snapshot.classrooms.any { it.id == id }) return id
        }
        val name = params.str("classroomName") ?: return null
        val exact = snapshot.classrooms.filter { it.name.equals(name, true) }
        if (exact.size == 1) return exact.first().id
        val partial = snapshot.classrooms.filter { it.name.contains(name, true) || it.subject.contains(name, true) }
        return if (partial.size == 1) partial.first().id else null
    }

    private fun resolveTargetAndAmbiguity(
        canonicalType: String,
        params: JsonObject,
        snapshot: PathAppSnapshot,
        lang: AppLanguage,
        parseError: Boolean,
    ): Pair<String?, String?> {
        if (parseError) {
            return null to lang.tx(
                "Action details could not be read safely. Please ask VOLT to repeat this request with exact details.",
                "تعذر قراءة تفاصيل الإجراء بأمان. اطلب من VOLT إعادة صياغة الطلب بتفاصيل واضحة.",
                "Impossible de lire les détails de l'action. Demandez à VOLT de préciser la demande.",
            )
        }

        fun ambiguous(kind: String): String = lang.tx(
            "Multiple $kind items match this request. Please clarify which one you mean.",
            "هناك أكثر من $kind مطابق لهذا الطلب. يرجى تحديد العنصر المقصود.",
            "Plusieurs éléments ($kind) correspondent. Précisez lequel vous voulez modifier.",
        )

        fun missing(kind: String): String = lang.tx(
            "Missing exact target ($kind). Please clarify before confirming.",
            "الهدف المطلوب ($kind) غير محدد. يرجى التوضيح قبل التأكيد.",
            "Cible exacte manquante ($kind). Veuillez préciser avant de confirmer.",
        )

        fun <T> matchOneOrReport(
            items: List<T>,
            id: String?,
            idSelector: (T) -> String,
            nameNeedle: String?,
            nameSelector: (T) -> String,
            kindEn: String,
            kindAr: String,
            kindFr: String,
            required: Boolean,
        ): Pair<T?, String?> {
            if (!id.isNullOrBlank()) {
                val found = items.firstOrNull { idSelector(it) == id }
                return found to null
            }
            if (!nameNeedle.isNullOrBlank()) {
                val exact = items.filter { nameSelector(it).equals(nameNeedle, true) }
                if (exact.size == 1) return exact.first() to null
                if (exact.size > 1) return null to ambiguous(lang.tx(kindEn, kindAr, kindFr))
                val partial = items.filter { nameSelector(it).contains(nameNeedle, true) }
                if (partial.size == 1) return partial.first() to null
                if (partial.size > 1) return null to ambiguous(lang.tx(kindEn, kindAr, kindFr))
                return null to null
            }
            return if (required) null to missing(lang.tx(kindEn, kindAr, kindFr)) else null to null
        }

        return when (canonicalType) {
            "set_theme" -> {
                val mode = params.str("themeMode") ?: return null to missing(lang.tx("theme", "المظهر", "thème"))
                localizedTheme(mode, lang) to null
            }
            "create_task" -> params.str("title") to null
            "update_task", "complete_task", "uncomplete_task", "delete_task", "select_focus_task" -> {
                val (task, err) = matchOneOrReport(
                    items = snapshot.tasks,
                    id = params.str("taskId"),
                    idSelector = { it.id },
                    nameNeedle = params.str("matchTitle") ?: params.str("title"),
                    nameSelector = { it.title },
                    kindEn = "task", kindAr = "مهمة", kindFr = "tâche",
                    required = true,
                )
                (task?.title ?: params.str("matchTitle") ?: params.str("title")) to err
            }
            "start_planner_day" -> {
                val needle = params.str("matchTitle")
                val id = params.str("taskId")
                if (id == null && needle == null) {
                    lang.tx("Daily Planner", "المخطط اليومي", "Planificateur quotidien") to null
                } else {
                    val (task, err) = matchOneOrReport(snapshot.tasks, id, { it.id }, needle, { it.title }, "task", "مهمة", "tâche", false)
                    (task?.title ?: needle) to err
                }
            }
            "mark_notification_read" -> {
                val (n, err) = matchOneOrReport(
                    snapshot.notifications,
                    params.str("notificationId"), { it.id },
                    params.str("matchTitle"), { it.title },
                    "notification", "إشعار", "notification",
                    required = true,
                )
                (n?.title ?: params.str("matchTitle")) to err
            }
            "revoke_session" -> {
                val id = params.str("sessionId") ?: return null to missing(lang.tx("session", "جلسة", "session"))
                val s = snapshot.sessions.firstOrNull { it.id == id }
                (s?.deviceLabel ?: id) to null
            }
            "verify_backup" -> {
                val id = params.str("backupId")
                val fileName = params.str("fileName")
                when {
                    id != null -> (snapshot.backups.firstOrNull { it.id == id }?.fileName ?: id) to null
                    fileName != null -> {
                        val matches = snapshot.backups.filter { it.fileName.equals(fileName, true) }
                        when {
                            matches.size == 1 -> matches.single().fileName to null
                            matches.size > 1 -> null to ambiguous(lang.tx("backup", "نسخة احتياطية", "sauvegarde"))
                            else -> fileName to null
                        }
                    }
                    snapshot.backups.isEmpty() -> null to missing(lang.tx("backup", "نسخة احتياطية", "sauvegarde"))
                    snapshot.backups.size > 1 -> null to ambiguous(lang.tx("backup", "نسخة احتياطية", "sauvegarde"))
                    else -> null to missing(lang.tx("backup ID or file name", "معرف أو اسم النسخة الاحتياطية", "identifiant ou nom de sauvegarde"))
                }
            }
            "block_user" -> {
                val userId = params.str("userId")
                val username = params.str("username")
                if (userId == null && username == null) {
                    null to missing(lang.tx("user", "مستخدم", "utilisateur"))
                } else {
                    val matched = userId?.let { id -> snapshot.friends.firstOrNull { it.userId == id } }
                        ?: username?.let { un -> snapshot.friends.firstOrNull { it.username.equals(un, true) } }
                    (matched?.let { "@${it.username}" } ?: username?.let { "@$it" } ?: userId) to null
                }
            }
            "unblock_user" -> {
                val userId = params.str("userId")
                val username = params.str("username")
                if (userId == null && username == null) {
                    null to missing(lang.tx("blocked user", "مستخدم محظور", "utilisateur bloqué"))
                } else {
                    val matched = userId?.let { id -> snapshot.blockedUsers.firstOrNull { it.blockedUserId == id } }
                        ?: username?.let { un -> snapshot.blockedUsers.firstOrNull { it.blockedUsername.equals(un, true) } }
                    (matched?.let { "@${it.blockedUsername}" } ?: username?.let { "@$it" } ?: userId) to null
                }
            }
            "add_friend" -> params.str("username")?.let { "@$it" } to (if (params.str("username") == null) missing(lang.tx("username", "اسم المستخدم", "identifiant")) else null)
            "respond_friend_request", "remove_friend" -> {
                val userId = params.str("userId")
                val username = params.str("username")
                if (userId == null && username == null) {
                    null to missing(lang.tx("friend", "صديق", "ami"))
                } else {
                    val matched = userId?.let { id -> snapshot.friends.firstOrNull { it.userId == id } }
                        ?: username?.let { un -> snapshot.friends.firstOrNull { it.username.equals(un, true) } }
                    (matched?.let { if (it.fullName.isNotBlank()) "${it.fullName} (@${it.username})" else "@${it.username}" } ?: username?.let { "@$it" } ?: userId) to null
                }
            }
            "update_app_restriction" -> {
                val appId = params.str("appId") ?: return null to missing(lang.tx("app", "تطبيق", "application"))
                val appName = PathConstants.DEFAULT_MANAGED_APPS.firstOrNull { it.id.equals(appId, true) }?.name ?: appId
                appName to null
            }
            "open_path_lock_deactivate", "open_path_lock_permissions", "activate_path_lock", "update_path_lock_schedule" ->
                "PATH LOCK" to null
            "send_classroom_message", "regenerate_classroom_invite", "create_homework", "create_exam" -> {
                val (cls, err) = matchOneOrReport(
                    snapshot.classrooms,
                    params.str("classroomId"), { it.id },
                    params.str("classroomName"), { it.name },
                    "classroom", "فصل", "classe",
                    required = true,
                )
                val target = when (canonicalType) {
                    "create_homework", "create_exam" -> listOfNotNull(cls?.name ?: params.str("classroomName"), params.str("title")).joinToString(" • ").ifBlank { null }
                    else -> cls?.name ?: params.str("classroomName")
                }
                target to err
            }
            "submit_homework" -> {
                val (cls, clsErr) = matchOneOrReport(
                    snapshot.classrooms, params.str("classroomId"), { it.id }, params.str("classroomName"), { it.name },
                    "classroom", "فصل", "classe", required = true,
                )
                if (clsErr != null) return null to clsErr
                val (hw, hwErr) = if (cls != null) {
                    matchOneOrReport(
                        cls.homework, params.str("homeworkId"), { it.id }, params.str("homeworkTitle") ?: params.str("title"), { it.title },
                        "homework", "واجب", "devoir", required = true,
                    )
                } else null to null
                val label = listOfNotNull(cls?.name ?: params.str("classroomName"), hw?.title ?: params.str("homeworkTitle") ?: params.str("title")).joinToString(" • ").ifBlank { null }
                label to hwErr
            }
            "submit_exam" -> {
                val (cls, clsErr) = matchOneOrReport(
                    snapshot.classrooms, params.str("classroomId"), { it.id }, params.str("classroomName"), { it.name },
                    "classroom", "فصل", "classe", required = true,
                )
                if (clsErr != null) return null to clsErr
                val (ex, exErr) = if (cls != null) {
                    matchOneOrReport(
                        cls.exams, params.str("examId"), { it.id }, params.str("examTitle") ?: params.str("title"), { it.title },
                        "exam", "امتحان", "examen", required = true,
                    )
                } else null to null
                val label = listOfNotNull(cls?.name ?: params.str("classroomName"), ex?.title ?: params.str("examTitle") ?: params.str("title")).joinToString(" • ").ifBlank { null }
                label to exErr
            }
            "create_classroom" -> params.str("name") to (if (params.str("name") == null) missing(lang.tx("classroom name", "اسم الفصل", "nom de classe")) else null)
            "join_classroom_by_code", "join_group_by_code", "approve_parent_invite" ->
                params.str("code") to (if (params.str("code") == null) missing(lang.tx("invite code", "رمز الدعوة", "code d'invitation")) else null)
            "create_group" -> params.str("name") to (if (params.str("name") == null) missing(lang.tx("group name", "اسم المجموعة", "nom du groupe")) else null)
            "regenerate_group_invite" -> {
                val (grp, err) = matchOneOrReport(
                    snapshot.groups, params.str("groupId"), { it.id }, params.str("groupName") ?: params.str("name"), { it.name },
                    "group", "مجموعة", "groupe", required = true,
                )
                (grp?.name ?: params.str("groupName") ?: params.str("name")) to err
            }
            "create_challenge" -> params.str("title") to (if (params.str("title") == null) missing(lang.tx("challenge title", "عنوان التحدي", "titre du défi")) else null)
            "create_smartmark_assignment" -> {
                val clsId = params.str("classroomId")
                val clsName = params.str("classroomName")
                val err = if (clsId == null && clsName == null && snapshot.classrooms.size > 1) {
                    ambiguous(lang.tx("classroom", "فصل", "classe"))
                } else null
                val resolvedCls = clsId?.let { id -> snapshot.classrooms.firstOrNull { it.id == id }?.name }
                    ?: clsName
                    ?: snapshot.classrooms.singleOrNull()?.name
                listOfNotNull(resolvedCls, params.str("title")).joinToString(" • ").ifBlank { null } to err
            }
            "save_smartmark_mark_scheme", "run_smartmark_ai_grade", "override_smartmark_score", "release_smartmark_submission" -> {
                val (a, aErr) = matchOneOrReport(
                    snapshot.smartMarkAssignments,
                    params.str("assignmentId"), { it.id },
                    params.str("assignmentTitle") ?: params.str("title"), { it.title },
                    "SmartMark assignment", "مهمة SmartMark", "devoir SmartMark",
                    required = true,
                )
                if (aErr != null) return null to aErr
                if (canonicalType == "save_smartmark_mark_scheme") {
                    return (a?.title ?: params.str("assignmentTitle")) to null
                }
                val (sub, subErr) = if (a != null) {
                    matchOneOrReport(
                        a.submissions,
                        params.str("submissionId"), { it.id },
                        params.str("studentName"), { it.studentName },
                        "student submission", "تسليم طالب", "copie d'élève",
                        required = true,
                    )
                } else null to null
                val label = listOfNotNull(a?.title ?: params.str("assignmentTitle"), sub?.studentName ?: params.str("studentName")).joinToString(" • ").ifBlank { null }
                label to subErr
            }
            "grade_exam_submission" -> {
                val subId = params.str("submissionId") ?: return null to missing(lang.tx("exam submission", "إجابة الامتحان", "copie d'examen"))
                val sub = snapshot.examSubmissions.firstOrNull { it.id == subId }
                (sub?.studentName ?: subId) to null
            }
            "create_parent_invite" -> params.str("studentUsername")?.let { "@$it" } to (if (params.str("studentUsername") == null) missing(lang.tx("student username", "اسم مستخدم الطالب", "identifiant élève")) else null)
            "revoke_parent_link" -> {
                val (link, err) = matchOneOrReport(
                    snapshot.parentLinks, params.str("linkId"), { it.id }, params.str("studentName"), { it.studentName },
                    "parent link", "رابط ولي الأمر", "lien parent", required = true,
                )
                (link?.studentName ?: params.str("studentName")) to err
            }
            "acknowledge_low_mark_alert" -> {
                val alertId = params.str("alertId") ?: return null to missing(lang.tx("alert", "تنبيه", "alerte"))
                val alert = snapshot.parentLowMarkAlerts.firstOrNull { it.id == alertId }
                (alert?.assessmentTitle ?: alertId) to null
            }
            "generate_weekly_parent_report" -> {
                when (
                    val res = VoltActionCatalog.resolveWeeklyParentReportTarget(
                        snapshot = snapshot,
                        studentId = params.str("studentId"),
                        studentName = params.str("studentName"),
                    )
                ) {
                    is VoltActionCatalog.SingleTargetResolution.Found ->
                        res.value.studentName.ifBlank { res.value.studentId } to null
                    is VoltActionCatalog.SingleTargetResolution.Missing ->
                        null to missing(lang.tx(res.targetNameEn, res.targetNameAr, res.targetNameFr))
                    is VoltActionCatalog.SingleTargetResolution.NotFound ->
                        null to res.detail
                    is VoltActionCatalog.SingleTargetResolution.Ambiguous ->
                        null to ambiguous(lang.tx("linked student", "طالب مرتبط", "élève lié"))
                }
            }
            "claim_freedom_reward" -> {
                when (
                    val res = VoltActionCatalog.resolveFreedomRewardTarget(
                        snapshot = snapshot,
                        rewardId = params.str("rewardId"),
                        date = params.str("date"),
                    )
                ) {
                    is VoltActionCatalog.SingleTargetResolution.Found ->
                        "${res.value.date} (${res.value.unlockedMinutes} min)" to null
                    is VoltActionCatalog.SingleTargetResolution.Missing ->
                        null to missing(lang.tx(res.targetNameEn, res.targetNameAr, res.targetNameFr))
                    is VoltActionCatalog.SingleTargetResolution.NotFound ->
                        null to res.detail
                    is VoltActionCatalog.SingleTargetResolution.Ambiguous ->
                        null to ambiguous(lang.tx("freedom reward", "مكافأة وقت حر", "récompense"))
                }
            }
            "toggle_study_plan_topic" -> {
                val (topic, err) = matchOneOrReport(
                    snapshot.studyPlanTopics, params.str("topicId"), { it.id }, params.str("matchTitle"), { it.title },
                    "study topic", "موضوع دراسي", "sujet d'étude", required = true,
                )
                (topic?.title ?: params.str("matchTitle")) to err
            }
            "toggle_revision_recommendation" -> {
                val (rec, err) = matchOneOrReport(
                    snapshot.revisionRecommendations, params.str("recommendationId"), { it.id }, params.str("matchTitle"), { it.topic },
                    "revision recommendation", "توصية مراجعة", "recommandation", required = true,
                )
                (rec?.topic ?: params.str("matchTitle")) to err
            }
            "revoke_classroom_invite" -> {
                val invId = params.str("invitationId")
                val code = params.str("code")
                if (invId == null && code == null) null to missing(lang.tx("invite code", "رمز الدعوة", "code d'invitation"))
                else (code ?: snapshot.classroomInvitations.firstOrNull { it.id == invId }?.code ?: invId) to null
            }
            "clear_volt_history" -> lang.tx(
                "${snapshot.voltMessages.size} VOLT message(s)",
                "${snapshot.voltMessages.size} رسالة VOLT",
                "${snapshot.voltMessages.size} message(s) VOLT",
            ) to null
            "navigate_to_screen" -> {
                val dest = params.str("destination")?.lowercase()?.replace('-', '_')?.replace(' ', '_')
                    ?: return null to missing(lang.tx("screen destination", "الشاشة المستهدفة", "écran cible"))
                val role = snapshot.currentUser?.role
                val allowed = role?.let { VoltActionCatalog.navDestinationsByRole[it] }.orEmpty()
                if (dest !in allowed) {
                    null to lang.tx(
                        "That screen is not available for your role.",
                        "هذه الشاشة غير متاحة لدور حسابك.",
                        "Cet écran n'est pas disponible pour votre rôle.",
                    )
                } else {
                    dest.replace('_', ' ') to null
                }
            }
            "query_path_summary" -> {
                val topic = params.str("topic")?.lowercase()?.replace('-', '_')?.replace(' ', '_') ?: "overview"
                val role = snapshot.currentUser?.role
                val allowed = role?.let { VoltActionCatalog.queryTopicsByRole[it] }.orEmpty()
                if (topic !in allowed) {
                    null to lang.tx(
                        "That summary topic is not available for your role.",
                        "هذا الملخص غير متاح لدور حسابك.",
                        "Ce résumé n'est pas disponible pour votre rôle.",
                    )
                } else {
                    topic.replace('_', ' ') to null
                }
            }
            "create_challenge_from_template" -> {
                val (tpl, err) = matchOneOrReport(
                    snapshot.challengeTemplates,
                    params.str("templateId"), { it.id },
                    params.str("templateTitle"), { it.title },
                    "challenge template", "قالب تحدٍ", "modèle de défi",
                    required = true,
                )
                (tpl?.title ?: params.str("templateTitle") ?: params.str("templateId")) to err
            }
            "add_smartmark_submission" -> {
                val (assignment, err) = matchOneOrReport(
                    snapshot.smartMarkAssignments,
                    params.str("assignmentId"), { it.id },
                    params.str("assignmentTitle") ?: params.str("title"), { it.title },
                    "SmartMark assignment", "مهمة SmartMark", "devoir SmartMark",
                    required = true,
                )
                if (err != null) return null to err
                val studentId = params.str("studentId")
                if (studentId != null && studentId.lowercase().startsWith("stu_")) {
                    return null to lang.tx(
                        "Placeholder student IDs are not allowed. Select a real classroom member.",
                        "معرفات الطلاب التجريبية غير مسموح بها. اختر طالباً فعلياً في الفصل.",
                        "Les identifiants élèves fictifs sont interdits.",
                    )
                }
                val rawFile = params.str("fileName")
                if (rawFile != null && VoltActionCatalog.sanitizeSafeFileName(rawFile, requireSmartMarkExt = true) == null) {
                    return null to lang.tx(
                        "Invalid SmartMark file name. Allowed: PDF, PNG, JPG, JPEG, DOC, DOCX (no URLs).",
                        "اسم ملف SmartMark غير صالح. المسموح: PDF أو PNG أو JPG أو JPEG أو DOC أو DOCX.",
                        "Nom de fichier SmartMark invalide.",
                    )
                }
                if (snapshot.currentUser?.role == UserRole.TEACHER && assignment != null) {
                    val cls = snapshot.classrooms.firstOrNull { it.id == assignment.classroomId }
                    if (studentId == null && params.str("studentName") != null && cls != null) {
                        val (_, sErr) = matchOneOrReport(
                            cls.members,
                            null, { it.userId },
                            params.str("studentName"), { it.fullName.ifBlank { it.username } },
                            "student", "طالب", "élève",
                            required = true,
                        )
                        if (sErr != null) return null to sErr
                    } else if (studentId == null && params.str("studentName") == null) {
                        return null to missing(lang.tx("student", "طالب", "élève"))
                    }
                }
                (assignment?.title ?: params.str("assignmentTitle") ?: params.str("assignmentId")) to null
            }
            "attach_smartmark_file_metadata" -> {
                val (assignment, err) = matchOneOrReport(
                    snapshot.smartMarkAssignments,
                    params.str("assignmentId"), { it.id },
                    params.str("assignmentTitle") ?: params.str("title"), { it.title },
                    "SmartMark assignment", "مهمة SmartMark", "devoir SmartMark",
                    required = true,
                )
                if (err != null) return null to err
                val rawFile = params.str("fileName") ?: return null to missing(lang.tx("file name", "اسم الملف", "nom de fichier"))
                if (VoltActionCatalog.sanitizeSafeFileName(rawFile, requireSmartMarkExt = true) == null) {
                    return null to lang.tx(
                        "Invalid SmartMark file name. Allowed: PDF, PNG, JPG, JPEG, DOC, DOCX (no URLs).",
                        "اسم ملف SmartMark غير صالح. المسموح: PDF أو PNG أو JPG أو JPEG أو DOC أو DOCX.",
                        "Nom de fichier SmartMark invalide.",
                    )
                }
                (assignment?.title ?: params.str("assignmentTitle") ?: params.str("assignmentId")) to null
            }
            else -> null to null
        }
    }

    private fun buildParameterRows(
        params: JsonObject,
        snapshot: PathAppSnapshot,
        lang: AppLanguage,
        targetClassroomId: String?,
    ): List<VoltPreviewParam> {
        val out = mutableListOf<VoltPreviewParam>()
        for ((key, value) in params.entries) {
            if (isSensitiveKey(key)) continue
            val lblTriple = paramLabels[key]
            val label = lblTriple?.let { lang.tx(it.first, it.second, it.third) } ?: key
            val formatted = formatParamValue(key, value, snapshot, lang, targetClassroomId)
            if (formatted.isNotBlank()) {
                out += VoltPreviewParam(key = key, label = label, value = formatted)
            }
        }
        return out
    }

    private fun isSensitiveKey(key: String): Boolean {
        val lower = key.lowercase()
        return sensitiveKeyFragments.any { lower.contains(it) }
    }

    private fun formatParamValue(
        key: String,
        value: JsonElement,
        snapshot: PathAppSnapshot,
        lang: AppLanguage,
        targetClassroomId: String?,
    ): String {
        if (value is JsonNull) return ""
        val rawStr = (value as? JsonPrimitive)?.contentOrNull
        if (rawStr != null) {
            val clean = sanitizeDisplayText(rawStr)
            return when (key) {
                "themeMode" -> localizedTheme(clean, lang)
                "language" -> localizedLanguage(clean, lang)
                "durationMinutes", "dailyMinutes", "completedMinutes", "plannedMinutes", "dailyGoalMinutes", "focusTimerMinutes", "breakTimerMinutes" ->
                    lang.tx("$clean min", "$clean دقيقة", "$clean min")
                "durationDays" -> lang.tx("$clean days", "$clean أيام", "$clean jours")
                "taskId" -> snapshot.tasks.firstOrNull { it.id == clean }?.title ?: clean
                "classroomId" -> snapshot.classrooms.firstOrNull { it.id == clean }?.name ?: clean
                "homeworkId" -> targetClassroomId?.let { cid ->
                    snapshot.classrooms.firstOrNull { it.id == cid }?.homework?.firstOrNull { it.id == clean }?.title
                } ?: clean
                "examId" -> targetClassroomId?.let { cid ->
                    snapshot.classrooms.firstOrNull { it.id == cid }?.exams?.firstOrNull { it.id == clean }?.title
                } ?: clean
                "assignmentId" -> snapshot.smartMarkAssignments.firstOrNull { it.id == clean }?.title ?: clean
                "groupId" -> snapshot.groups.firstOrNull { it.id == clean }?.name ?: clean
                "notificationId" -> snapshot.notifications.firstOrNull { it.id == clean }?.title ?: clean
                "sessionId" -> snapshot.sessions.firstOrNull { it.id == clean }?.deviceLabel ?: clean
                "backupId" -> snapshot.backups.firstOrNull { it.id == clean }?.fileName ?: clean
                "linkId" -> snapshot.parentLinks.firstOrNull { it.id == clean }?.studentName ?: clean
                "studentId" -> snapshot.parentLinks.firstOrNull { it.studentId == clean }?.studentName ?: clean
                "alertId" -> snapshot.parentLowMarkAlerts.firstOrNull { it.id == clean }?.assessmentTitle ?: clean
                "rewardId" -> snapshot.plannerFreedomRewards.firstOrNull { it.id == clean }?.let { "${it.date} (${it.unlockedMinutes} min)" } ?: clean
                "planId" -> snapshot.studyPlans.firstOrNull { it.id == clean }?.title ?: clean
                "topicId" -> snapshot.studyPlanTopics.firstOrNull { it.id == clean }?.title ?: clean
                "recommendationId" -> snapshot.revisionRecommendations.firstOrNull { it.id == clean }?.topic ?: clean
                "appId" -> PathConstants.DEFAULT_MANAGED_APPS.firstOrNull { it.id.equals(clean, true) }?.name ?: clean
                "templateId" -> snapshot.challengeTemplates.firstOrNull { it.id == clean }?.title ?: clean
                "sizeBytes" -> {
                    val bytes = clean.toLongOrNull()
                    when {
                        bytes == null -> clean
                        bytes >= 1024 * 1024 -> String.format("%.1f MB", bytes / (1024.0 * 1024.0))
                        bytes >= 1024 -> "${bytes / 1024} KB"
                        else -> "$bytes B"
                    }
                }
                "userId" -> snapshot.friends.firstOrNull { it.userId == clean }?.let { "@${it.username}" }
                    ?: snapshot.blockedUsers.firstOrNull { it.blockedUserId == clean }?.let { "@${it.blockedUsername}" }
                    ?: clean
                "extractedText" -> if (clean.length > 140) clean.take(140) + "…" else clean
                else -> when (clean) {
                    "true" -> lang.tx("Yes", "نعم", "Oui")
                    "false" -> lang.tx("No", "لا", "Non")
                    else -> if (clean.length > 180) clean.take(180) + "…" else clean
                }
            }
        }
        if (value is JsonArray) {
            return when (key) {
                "questions" -> lang.tx("${value.size} question(s)", "${value.size} سؤال", "${value.size} question(s)")
                else -> value.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.let(::sanitizeDisplayText) }
                    .joinToString(", ")
                    .let { if (it.length > 180) it.take(180) + "…" else it }
            }
        }
        if (value is JsonObject) {
            return when (key) {
                "answers" -> lang.tx("${value.size} answer(s)", "${value.size} إجابة", "${value.size} réponse(s)")
                else -> value.entries.filterNot { isSensitiveKey(it.key) }
                    .joinToString(", ") { "${it.key}: ${(it.value as? JsonPrimitive)?.contentOrNull.orEmpty()}" }
                    .take(180)
            }
        }
        return ""
    }

    private fun buildConsequences(
        canonicalType: String,
        sensitive: Boolean,
        consumesQuota: Boolean,
        modifiesData: Boolean,
        lang: AppLanguage,
    ): List<String> {
        val list = mutableListOf<String>()
        if (modifiesData) {
            list += lang.tx(
                "Modifies your PATH data when confirmed.",
                "يؤدي إلى تعديل بيانات PATH الخاصة بك عند التأكيد.",
                "Modifie vos données PATH après confirmation.",
            )
        } else {
            list += lang.tx(
                "Does not modify saved PATH records.",
                "لا يغيّر بيانات PATH المحفوظة.",
                "Ne modifie pas les données PATH enregistrées.",
            )
        }
        if (consumesQuota) {
            list += lang.tx(
                "Uses 1 of your ${PathConstants.VOLT_ACTION_DAILY_LIMIT} daily actions only if it succeeds.",
                "يخصم 1 من حدك اليومي (${PathConstants.VOLT_ACTION_DAILY_LIMIT}) فقط عند النجاح.",
                "Consomme 1 de vos ${PathConstants.VOLT_ACTION_DAILY_LIMIT} actions quotidiennes uniquement en cas de réussite.",
            )
        } else {
            list += lang.tx(
                "Free action — uses 0 daily actions.",
                "إجراء مجاني — لا يخصم من الرصيد اليومي.",
                "Action gratuite — 0 quota utilisé.",
            )
        }
        when (canonicalType) {
            "delete_task" -> list += lang.tx("This task will be permanently deleted.", "سيتم حذف هذه المهمة نهائياً.", "Cette tâche sera supprimée définitivement.")
            "clear_volt_history" -> list += lang.tx(
                "All messages in this VOLT conversation will be permanently cleared.",
                "سيتم مسح جميع رسائل محادثة VOLT نهائياً.",
                "Tous les messages de cette conversation VOLT seront supprimés définitivement.",
            )
            "attach_smartmark_file_metadata" -> list += lang.tx(
                "Records file metadata only — no binary file is uploaded to cloud storage.",
                "يسجّل بيانات الملف فقط — لا يتم رفع ملف ثنائي إلى التخزين السحابي.",
                "Enregistre uniquement les métadonnées — aucun fichier binaire n'est téléversé.",
            )
            "open_path_lock_deactivate" -> list += lang.tx("PATH LOCK stays active until you complete the verification paragraph and 10s countdown.", "يبقى PATH LOCK مفعّلاً حتى تُكمل نص التحقق والعد التنازلي (10 ثوانٍ).", "PATH LOCK reste actif jusqu'à la fin du texte et du compte à rebours.")
            "revoke_parent_link" -> list += lang.tx("Parent read-only monitoring access will be revoked.", "سيتم إنهاء وصول ولي الأمر للمتابعة.", "L'accès parental sera révoqué.")
            "approve_parent_invite" -> list += lang.tx("Grants this parent read-only monitoring of your progress.", "يمنح ولي الأمر صلاحية متابعة للقراءة فقط.", "Accorde au parent un suivi en lecture seule.")
            "release_smartmark_submission" -> list += lang.tx("Final marks become visible to the student and linked parents.", "ستظهر الدرجة النهائية للطالب وأولياء الأمور المرتبطين.", "Les notes finales seront visibles par l'élève et les parents.")
            "block_user" -> list += lang.tx("Removes the user from friends and blocks future contact.", "يزيل المستخدم من الأصدقاء ويحظره.", "Retire l'utilisateur de vos amis et le bloque.")
            "revoke_session", "revoke_other_sessions" -> list += lang.tx("Removes saved device session record(s).", "يزيل سجل جلسة/جلسات الجهاز المحفوظة.", "Supprime les enregistrements de session.")
            "regenerate_classroom_invite", "regenerate_group_invite" -> list += lang.tx("The previous invite code will stop working.", "سيتوقف رمز الدعوة السابق عن العمل.", "L'ancien code d'invitation ne fonctionnera plus.")
            else -> if (sensitive) {
                list += lang.tx("Sensitive change — please review details carefully before confirming.", "إجراء حساس — يرجى مراجعة التفاصيل بعناية قبل التأكيد.", "Action sensible — vérifiez les détails avant de confirmer.")
            }
        }
        return list
    }

    private fun localizedTheme(mode: String, lang: AppLanguage): String = when (mode.uppercase()) {
        "DARK" -> lang.tx("Dark", "داكن", "Sombre")
        "LIGHT" -> lang.tx("Light", "فاتح", "Clair")
        "SYSTEM" -> lang.tx("System", "النظام", "Système")
        else -> mode
    }

    private fun localizedLanguage(code: String, lang: AppLanguage): String = when (code.uppercase()) {
        "AR" -> lang.tx("Arabic", "العربية", "Arabe")
        "FR" -> lang.tx("French", "الفرنسية", "Français")
        "EN" -> lang.tx("English", "الإنجليزية", "Anglais")
        else -> code
    }

    private fun sanitizeDisplayText(raw: String): String =
        raw.replace(Regex("(?i)(bearer\\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9._-]+)"), "[redacted]")
            .trim()

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
}
