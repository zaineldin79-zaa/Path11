package com.path.app.data.repository

import com.path.app.domain.i18n.tx
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.VoltSyncStatus
import kotlinx.coroutines.sync.Mutex
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/**
 * Authoritative persistence classification for every canonical VOLT action.
 * Matches the Stage 2D/2E verification matrix 1:1 with VoltActionCatalog (71 actions).
 */
enum class VoltSyncCategory {
    /** Navigation / guard-rail actions that never modify data or touch the cloud. */
    NAVIGATION_ONLY,
    /** Purely device-local runtime or file verification actions. */
    LOCAL_DEVICE,
    /** Explicit sync command whose result directly reports outbox state. */
    SYNC_COMMAND,
    /** Personal user data backed by local store + Firestore personal collections. */
    FIRESTORE_PERSONAL,
    /** Shared classroom, social, SmartMark, or parent-link data backed by Firestore collaborative collections. */
    FIRESTORE_COLLAB,
    /** Actions backed by the Render auth-broker server + Firestore. */
    BROKER_BACKED,
}

object VoltActionVerificationPolicy {
    val categories: Map<String, VoltSyncCategory> = mapOf(
        // All authenticated roles (18)
        "set_theme" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "update_appearance" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "update_settings" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "update_privacy_settings" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "update_profile" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "update_notification_preferences" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "mark_notification_read" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "mark_all_notifications_read" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "revoke_session" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "revoke_other_sessions" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "create_local_backup" to VoltSyncCategory.FIRESTORE_PERSONAL, // file is local, metadata syncs
        "verify_backup" to VoltSyncCategory.LOCAL_DEVICE,
        "sync_now" to VoltSyncCategory.SYNC_COMMAND,
        "block_user" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "unblock_user" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "clear_volt_history" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "navigate_to_screen" to VoltSyncCategory.NAVIGATION_ONLY,
        "query_path_summary" to VoltSyncCategory.NAVIGATION_ONLY,

        // Student planner, focus timer & study plans (16)
        "create_task" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "update_task" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "complete_task" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "uncomplete_task" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "delete_task" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "dismiss_planner_suggestion" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "claim_freedom_reward" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "record_focus_session" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "start_planner_day" to VoltSyncCategory.LOCAL_DEVICE,
        "toggle_planner_timer_pause" to VoltSyncCategory.LOCAL_DEVICE,
        "reset_planner_timer" to VoltSyncCategory.LOCAL_DEVICE,
        "select_focus_task" to VoltSyncCategory.LOCAL_DEVICE,
        "create_study_plan" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "toggle_study_plan_item" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "toggle_study_plan_topic" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "toggle_revision_recommendation" to VoltSyncCategory.FIRESTORE_PERSONAL,

        // Student PATH LOCK (5)
        "update_app_restriction" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "activate_path_lock" to VoltSyncCategory.LOCAL_DEVICE,
        "update_path_lock_schedule" to VoltSyncCategory.FIRESTORE_PERSONAL,
        "open_path_lock_deactivate" to VoltSyncCategory.NAVIGATION_ONLY,
        "open_path_lock_permissions" to VoltSyncCategory.NAVIGATION_ONLY,

        // Classrooms, homework, exams, social (13)
        "join_classroom_by_code" to VoltSyncCategory.FIRESTORE_COLLAB,
        "send_classroom_message" to VoltSyncCategory.FIRESTORE_COLLAB,
        "submit_homework" to VoltSyncCategory.FIRESTORE_COLLAB,
        "submit_exam" to VoltSyncCategory.FIRESTORE_COLLAB,
        "mark_rank_event_viewed" to VoltSyncCategory.FIRESTORE_COLLAB,
        "add_friend" to VoltSyncCategory.FIRESTORE_COLLAB,
        "respond_friend_request" to VoltSyncCategory.FIRESTORE_COLLAB,
        "remove_friend" to VoltSyncCategory.FIRESTORE_COLLAB,
        "create_group" to VoltSyncCategory.FIRESTORE_COLLAB,
        "join_group_by_code" to VoltSyncCategory.FIRESTORE_COLLAB,
        "regenerate_group_invite" to VoltSyncCategory.FIRESTORE_COLLAB,
        "create_challenge" to VoltSyncCategory.FIRESTORE_COLLAB,
        "create_challenge_from_template" to VoltSyncCategory.FIRESTORE_COLLAB,

        // Teacher & collaborative SmartMark (14)
        "create_classroom" to VoltSyncCategory.FIRESTORE_COLLAB,
        "regenerate_classroom_invite" to VoltSyncCategory.FIRESTORE_COLLAB,
        "revoke_classroom_invite" to VoltSyncCategory.FIRESTORE_COLLAB,
        "create_homework" to VoltSyncCategory.FIRESTORE_COLLAB,
        "create_exam" to VoltSyncCategory.FIRESTORE_COLLAB,
        "grade_exam_submission" to VoltSyncCategory.FIRESTORE_COLLAB,
        "create_smartmark_assignment" to VoltSyncCategory.FIRESTORE_COLLAB,
        "save_smartmark_mark_scheme" to VoltSyncCategory.FIRESTORE_COLLAB,
        "run_smartmark_ai_grade" to VoltSyncCategory.FIRESTORE_COLLAB,
        "override_smartmark_score" to VoltSyncCategory.FIRESTORE_COLLAB,
        "release_smartmark_submission" to VoltSyncCategory.FIRESTORE_COLLAB,
        "add_smartmark_submission" to VoltSyncCategory.FIRESTORE_COLLAB,
        "attach_smartmark_file_metadata" to VoltSyncCategory.FIRESTORE_COLLAB,
        "add_question_bank_entry" to VoltSyncCategory.FIRESTORE_PERSONAL,

        // Parent / Student linking & monitoring (5)
        "create_parent_invite" to VoltSyncCategory.FIRESTORE_COLLAB,
        "approve_parent_invite" to VoltSyncCategory.FIRESTORE_COLLAB,
        "revoke_parent_link" to VoltSyncCategory.FIRESTORE_COLLAB,
        "acknowledge_low_mark_alert" to VoltSyncCategory.FIRESTORE_COLLAB,
        "generate_weekly_parent_report" to VoltSyncCategory.BROKER_BACKED,
    )

    fun categoryFor(actionType: String): VoltSyncCategory =
        categories[VoltActionCatalog.canonicalize(actionType)] ?: VoltSyncCategory.LOCAL_DEVICE

    /**
     * Resolves an honest [VoltSyncStatus] strictly from observed execution evidence.
     * Never claims [VoltSyncStatus.SYNCED] without at least one confirmed remote write.
     */
    fun resolveSyncStatus(
        actionType: String,
        localVerified: Boolean,
        hasCloudSession: Boolean,
        snapshot: VoltSyncEvidence,
        overrideStatus: VoltSyncStatus? = null,
    ): VoltSyncStatus {
        if (!localVerified) return VoltSyncStatus.VERIFICATION_PENDING
        if (overrideStatus != null) return overrideStatus
        return when (categoryFor(actionType)) {
            VoltSyncCategory.NAVIGATION_ONLY -> VoltSyncStatus.NOT_APPLICABLE
            VoltSyncCategory.LOCAL_DEVICE -> VoltSyncStatus.LOCAL_ONLY
            VoltSyncCategory.SYNC_COMMAND -> when {
                !hasCloudSession -> VoltSyncStatus.LOCAL_ONLY
                snapshot.permanentFailures > 0 -> VoltSyncStatus.SYNC_FAILED
                snapshot.queuedOffline > 0 -> VoltSyncStatus.SYNC_PENDING
                snapshot.succeeded > 0 -> VoltSyncStatus.SYNCED
                else -> VoltSyncStatus.LOCAL_ONLY
            }
            VoltSyncCategory.FIRESTORE_PERSONAL,
            VoltSyncCategory.FIRESTORE_COLLAB,
            VoltSyncCategory.BROKER_BACKED,
            -> when {
                !hasCloudSession -> VoltSyncStatus.LOCAL_ONLY
                snapshot.permanentFailures > 0 -> VoltSyncStatus.SYNC_FAILED
                snapshot.queuedOffline > 0 -> VoltSyncStatus.SYNC_PENDING
                snapshot.succeeded > 0 -> VoltSyncStatus.SYNCED
                else -> VoltSyncStatus.LOCAL_ONLY
            }
        }
    }

    fun localizedSyncSuffix(lang: AppLanguage, status: VoltSyncStatus): String = when (status) {
        VoltSyncStatus.SYNCED -> lang.tx(
            " Synced to cloud.",
            " تمت المزامنة مع السحابة.",
            " Synchronisé avec le cloud.",
        )
        VoltSyncStatus.SYNC_PENDING -> lang.tx(
            " Completed locally — cloud sync is pending retry.",
            " اكتمل محلياً — المزامنة السحابية بانتظار إعادة المحاولة.",
            " Terminé localement — synchronisation cloud en attente.",
        )
        VoltSyncStatus.SYNC_FAILED -> lang.tx(
            " Completed locally — cloud sync failed. Check your connection or permissions.",
            " اكتمل محلياً — فشلت المزامنة السحابية. تحقّق من الاتصال أو الصلاحيات.",
            " Terminé localement — échec de la synchronisation cloud.",
        )
        VoltSyncStatus.LOCAL_ONLY -> lang.tx(
            " Verified locally on this device.",
            " تم التحقق محلياً على هذا الجهاز.",
            " Vérifié localement sur cet appareil.",
        )
        VoltSyncStatus.VERIFICATION_PENDING -> lang.tx(
            " Verification is still pending.",
            " التحقق لا يزال قيد الانتظار.",
            " Vérification encore en attente.",
        )
        VoltSyncStatus.RECONCILIATION_REQUIRED -> lang.tx(
            " Outcome uncertain — tap Check Status before retrying.",
            " النتيجة غير مؤكدة — اضغط على «تحقق من الحالة» قبل إعادة المحاولة.",
            " Résultat incertain — appuyez sur Vérifier le statut avant de réessayer.",
        )
        VoltSyncStatus.NOT_APPLICABLE -> ""
    }
}

data class VoltSyncEvidence(
    val attempted: Int = 0,
    val succeeded: Int = 0,
    val queuedOffline: Int = 0,
    val permanentFailures: Int = 0,
    val lastError: String? = null,
)

/**
 * Coroutine-scoped collector capturing actual Firestore / Auth Broker write outcomes
 * performed during a single confirmed VOLT action execution.
 */
class VoltSyncCollector : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<VoltSyncCollector>

    private var attempted = 0
    private var succeeded = 0
    private var queuedOffline = 0
    private var permanentFailures = 0
    private var lastError: String? = null

    fun recordSuccess() {
        synchronized(this) {
            attempted++
            succeeded++
        }
    }

    fun recordQueuedOffline(error: String?) {
        synchronized(this) {
            attempted++
            queuedOffline++
            if (!error.isNullOrBlank()) lastError = error
        }
    }

    fun recordPermanentFailure(error: String?) {
        synchronized(this) {
            attempted++
            permanentFailures++
            if (!error.isNullOrBlank()) lastError = error
        }
    }

    fun snapshot(): VoltSyncEvidence = synchronized(this) {
        VoltSyncEvidence(
            attempted = attempted,
            succeeded = succeeded,
            queuedOffline = queuedOffline,
            permanentFailures = permanentFailures,
            lastError = lastError,
        )
    }
}
