package com.path.app.domain.model

/**
 * Exact business rule constants mirrored from server/ and src/lib/ sources.
 */
object PathConstants {
    const val MAX_CLASSROOM_MEMBERS = 100
    val APPROVED_DURATION_PRESETS = listOf(1, 3, 7, 14, 30)
    const val MIN_CHALLENGE_DAYS = 1
    const val MAX_CHALLENGE_DAYS = 365
    const val MIN_CHALLENGE_PARTICIPANTS = 2
    const val MAX_CHALLENGE_PARTICIPANTS = 4

    const val FIRST_SUBMISSION_BONUS_POINTS = 10.0
    const val LOW_MARK_THRESHOLD_PERCENT = 50.0
    const val PARENT_INVITE_EXPIRATION_MS = 24L * 60L * 60L * 1000L

    const val SMARTMARK_MAX_FILE_BYTES = 10L * 1024L * 1024L
    val SMARTMARK_ALLOWED_EXTENSIONS = setOf("pdf", "png", "jpg", "jpeg", "doc", "docx")

    const val VOLT_ACTION_DAILY_LIMIT = 15
    const val VOLT_MAX_FILE_BYTES = 10L * 1024L * 1024L
    const val MAX_EXTRACTED_TEXT_CHARS = 40_000
    val VOLT_ALLOWED_EXTENSIONS = setOf("pdf", "png", "jpg", "jpeg", "webp", "txt", "docx")

    const val DEACTIVATION_COUNTDOWN_SECONDS = 10

    // Exact deactivation paragraph from src/lib/pathLockTypes.ts
    const val DEACTIVATION_PARAGRAPH_EN =
        "I understand that I am deactivating PATH LOCK. I have chosen to pause my restrictions, and I accept responsibility for how I use my time. I can always return to PATH when I am ready to focus again."

    const val DEACTIVATION_PARAGRAPH_AR =
        "أفهم أنني أقوم بإلغاء تفعيل PATH LOCK. لقد اخترت إيقاف القيود مؤقتاً، وأتحمل المسؤولية عن كيفية استخدام وقتي. يمكنني دائماً العودة إلى PATH عندما أكون مستعداً للتركيز مرة أخرى."

    const val DEACTIVATION_PARAGRAPH_FR =
        "Je comprends que je désactive PATH LOCK. J'ai choisi de mettre mes restrictions en pause et j'assume la responsabilité de l'utilisation de mon temps. Je peux toujours revenir sur PATH lorsque je serai prêt à me concentrer."

    val EMERGENCY_WHITELIST_PACKAGES = setOf(
        "com.android.dialer",
        "com.google.android.dialer",
        "com.android.phone",
        "com.android.settings",
        "com.android.emergency",
        "com.aistudio.pathstudy.qvkzmr",
        "com.path.app",
    )

    val INDIVIDUAL_GOAL_IDS = listOf(
        "reduce_scrolling",
        "study_teaching_productivity",
        "focus_concentration",
        "better_habits",
        "time_management",
    )

    val DEFAULT_MANAGED_APPS: List<ManagedAppDef> = listOf(
        ManagedAppDef(
            id = "instagram",
            name = "Instagram",
            category = "social",
            androidPackage = "com.instagram.android",
            allowSelective = true,
            selectiveLimitationNote = "Neither iOS FamilyControls nor standard Android app-restriction APIs allow blocking individual screens inside Instagram. When selective control is unavailable on your device, switch to Full App Restriction.",
            features = listOf(
                SelectiveFeatureDef("reels", "Reels", "Block short-form vertical video scrolling.", true, "Requires OS-supported in-app content control."),
                SelectiveFeatureDef("explore", "Explore", "Block the discovery grid and trending posts.", true, "Requires OS-supported in-app content control."),
                SelectiveFeatureDef("recommended_feeds", "Recommended feeds", "Restrict algorithmic suggested posts in your feed.", true, "Requires OS-supported in-app content control."),
                SelectiveFeatureDef("endless_scrolling", "Endless scrolling", "Interrupt continuous passive feed scrolling.", true, "Requires OS-supported in-app content control."),
                SelectiveFeatureDef("direct_messages", "Direct messages", "Keep personal conversations accessible.", false, "Preserved automatically where selective restriction is supported."),
                SelectiveFeatureDef("shared_videos", "Videos shared by friends", "Keep videos sent directly to you accessible.", false, "Preserved automatically where selective restriction is supported."),
            ),
        ),
        ManagedAppDef(
            id = "youtube",
            name = "YouTube",
            category = "video",
            androidPackage = "com.google.android.youtube",
            allowSelective = true,
            selectiveLimitationNote = "Standard iOS and Android platform controls restrict YouTube as a whole app rather than hiding Shorts inside it. Use Full App Restriction when selective blocking is unavailable.",
            features = listOf(
                SelectiveFeatureDef("shorts", "Shorts", "Block short-form looping videos.", true, "Unavailable through standard web or stock Screen Time shields."),
                SelectiveFeatureDef("endless_recommendations", "Endless recommendations", "Restrict autoplay and endless suggested feeds.", true, "Requires platform-supported in-app control."),
                SelectiveFeatureDef("shared_videos", "Directly shared videos", "Preserve access to links sent directly by teachers or friends.", false, "Preserved where selective restriction is supported."),
            ),
        ),
        ManagedAppDef(
            id = "tiktok",
            name = "TikTok",
            category = "social",
            androidPackage = "com.zhiliaoapp.musically",
            allowSelective = true,
            selectiveLimitationNote = "Standard mobile OS APIs cannot separate TikTok’s For You feed from direct messages. Full App Restriction is available as the reliable alternative on supported native builds.",
            features = listOf(
                SelectiveFeatureDef("for_you", "For You feed", "Restrict the main algorithmic video feed.", true, "Unavailable without dedicated platform-level in-app support."),
                SelectiveFeatureDef("endless_recommendations", "Endless recommendations", "Restrict continuous recommended video loops.", true, "Unavailable without dedicated platform-level in-app support."),
                SelectiveFeatureDef("communication", "Communication", "Keep direct messages accessible where possible.", false, "Preserved where selective restriction is supported."),
            ),
        ),
        ManagedAppDef(
            id = "messaging",
            name = "Messaging Apps",
            category = "messaging",
            androidPackage = "com.google.android.apps.messaging",
            allowSelective = false,
            selectiveLimitationNote = null,
            features = emptyList(),
        ),
    )

    fun defaultLockConfigs(): Map<String, AppRestrictionConfig> =
        DEFAULT_MANAGED_APPS.associate { app ->
            if (app.category == "messaging") {
                app.id to AppRestrictionConfig(
                    appId = app.id,
                    enabled = false,
                    mode = RestrictionMode.FULL_APP,
                    blockedFeatures = emptyList(),
                    keepAllowed = true,
                )
            } else {
                app.id to AppRestrictionConfig(
                    appId = app.id,
                    enabled = true,
                    mode = RestrictionMode.SELECTIVE,
                    blockedFeatures = app.features.filter { it.recommendedBlock }.map { it.id },
                    keepAllowed = false,
                )
            }
        }

    val DEFAULT_ACHIEVEMENTS: List<AchievementItem> = listOf(
        AchievementItem("ach_first_task", "first_task", "First Spark", "أول شرارة", "Complete your first planned task.", "أكمل أول مهمة مخططة لك.", target = 1.0, pointsBonus = 5.0),
        AchievementItem("ach_streak_7", "streak_7", "7-Day Charge", "شحنة 7 أيام", "Reach a 7-day required task streak.", "حافظ على سلسلة 7 أيام من المهام الأساسية.", target = 7.0, pointsBonus = 20.0),
        AchievementItem("ach_focus_60", "focus_60", "Deep Focus Hour", "ساعة تركيز عميق", "Complete 60 minutes in Focus Timer.", "أكمل 60 دقيقة في مؤقت التركيز.", target = 60.0, pointsBonus = 15.0),
        AchievementItem("ach_points_100", "points_100", "Summit Climber", "متسلق القمة", "Earn 100 PATH Points.", "اجمع 100 نقطة PATH.", target = 100.0, pointsBonus = 25.0),
        AchievementItem("ach_first_sub", "first_sub", "Early Finisher", "أول مُسلّم", "Earn a First Submission bonus.", "احصل على مكافأة أول تسليم.", target = 1.0, pointsBonus = 10.0),
    )
}
