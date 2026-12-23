package com.path.app.data.android

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import com.path.app.R
import com.path.app.domain.model.AppRestrictionConfig
import com.path.app.domain.model.PathConstants

/**
 * Policy-compliant Android PATH LOCK monitoring helper.
 * Uses only standard UsageStatsManager (when granted by user) to detect when a configured
 * restricted app enters the foreground during an active PATH LOCK session and posts a
 * gentle focus reminder notification (when POST_NOTIFICATIONS is granted).
 * Never claims unsupported selective in-app blocking (Reels/Shorts/For You) on stock Android.
 */
class PathLockMonitor(private val context: Context) {

    private val channelId = "path_lock_reminders"

    fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val channel = NotificationChannel(
                channelId,
                "PATH LOCK Reminders",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Alerts when a restricted app is opened during an active PATH LOCK session."
            }
            nm.createNotificationChannel(channel)
        }
    }

    fun detectCurrentForegroundRestrictedApp(configs: Map<String, AppRestrictionConfig>): String? {
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager ?: return null
        val end = System.currentTimeMillis()
        val start = end - 12_000L
        val events = runCatching { usm.queryEvents(start, end) }.getOrNull() ?: return null
        var lastPkg: String? = null
        val evt = UsageEvents.Event()
        while (events.hasNextEvent()) {
            events.getNextEvent(evt)
            @Suppress("DEPRECATION")
            if (evt.eventType == UsageEvents.Event.MOVE_TO_FOREGROUND || evt.eventType == UsageEvents.Event.ACTIVITY_RESUMED) {
                lastPkg = evt.packageName
            }
        }
        val pkg = lastPkg ?: return null
        if (pkg in PathConstants.EMERGENCY_WHITELIST_PACKAGES) return null
        val matched = PathConstants.DEFAULT_MANAGED_APPS.firstOrNull { it.androidPackage == pkg } ?: return null
        val cfg = configs[matched.id] ?: return null
        return if (cfg.enabled && !cfg.keepAllowed) matched.name else null
    }

    fun postFocusReminder(appName: String): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val ok = context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            if (!ok) return false
        }
        ensureChannel()
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
        val notif = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            android.app.Notification.Builder(context, channelId)
        } else {
            @Suppress("DEPRECATION")
            android.app.Notification.Builder(context)
        }
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("PATH LOCK is active")
            .setContentText("You opened $appName during your focus window. Return to PATH to protect your streak.")
            .setAutoCancel(true)
            .build()
        nm.notify(4201, notif)
        return true
    }
}
