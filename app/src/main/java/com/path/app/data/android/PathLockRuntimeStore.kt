package com.path.app.data.android

import android.content.Context
import com.path.app.domain.model.LockSessionStatus

/**
 * Tiny synchronous SharedPreferences mirror of PATH LOCK's runtime status.
 * Ensures [PathLockAccessibilityService] reads accurate ACTIVE / INACTIVE state
 * immediately after process recreation before full JSON repository hydration finishes.
 * Stores NO user messages or personal content.
 */
object PathLockRuntimeStore {
    private const val PREFS_NAME = "path_lock_runtime_prefs"
    private const val KEY_STATUS = "lock_status"
    private const val KEY_UPDATED_AT = "updated_at_ms"

    fun saveStatus(context: Context, status: LockSessionStatus) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(KEY_STATUS, status.name)
            .putLong(KEY_UPDATED_AT, System.currentTimeMillis())
            .commit()
    }

    fun readStatus(context: Context): LockSessionStatus {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_STATUS, LockSessionStatus.READY.name) ?: LockSessionStatus.READY.name
        return runCatching { LockSessionStatus.valueOf(raw) }.getOrDefault(LockSessionStatus.READY)
    }

    fun isLockActive(context: Context): Boolean =
        readStatus(context) == LockSessionStatus.ACTIVE
}
