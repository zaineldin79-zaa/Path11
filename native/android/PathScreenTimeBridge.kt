package app.path.wellbeing.screentime

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Process
import android.provider.Settings
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * Genuine Android screen-time bridge exposed to the PATH WebView as `window.PathAndroidScreenTime`.
 *
 * Privacy contract:
 * - Uses only aggregate app foreground durations over the previous 7 days.
 * - Never reads message contents, conversations, photos, or personal files.
 * - Returns only the computed daily average (minutes) and reporting period label.
 */
class PathScreenTimeBridge(private val context: Context) {

    @JavascriptInterface
    fun hasUsageAccess(): Boolean {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            appOps.unsafeCheckOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName
            )
        } else {
            @Suppress("DEPRECATION")
            appOps.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName
            )
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    @JavascriptInterface
    fun openUsageAccessSettings() {
        val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    /**
     * Calculates the daily average foreground usage over the previous 7 days
     * using UsageEvents (MOVE_TO_FOREGROUND / MOVE_TO_BACKGROUND pairs) for accuracy.
     */
    @JavascriptInterface
    fun getSevenDayAverage(): String {
        val result = JSONObject()
        if (!hasUsageAccess()) {
            result.put("status", "denied")
            return result.toString()
        }

        val usageStatsManager =
            context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager

        val endTime = System.currentTimeMillis()
        val startTime = endTime - TimeUnit.DAYS.toMillis(7)

        val events = usageStatsManager.queryEvents(startTime, endTime)
        val event = UsageEvents.Event()
        val activeForegroundStart = mutableMapOf<String, Long>()
        var totalForegroundMs = 0L
        val activeDays = mutableSetOf<Long>()
        val launcherPackage = getDefaultLauncherPackage()

        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            val pkg = event.packageName ?: continue
            if (pkg == context.packageName || pkg == launcherPackage) continue

            when (event.eventType) {
                UsageEvents.Event.ACTIVITY_RESUMED -> {
                    activeForegroundStart[pkg] = event.timeStamp
                    activeDays.add(event.timeStamp / TimeUnit.DAYS.toMillis(1))
                }
                UsageEvents.Event.ACTIVITY_PAUSED,
                UsageEvents.Event.ACTIVITY_STOPPED -> {
                    val startedAt = activeForegroundStart.remove(pkg) ?: continue
                    val delta = (event.timeStamp - startedAt).coerceAtLeast(0L)
                    // Cap single contiguous event to avoid stale unclosed sessions
                    totalForegroundMs += delta.coerceAtMost(TimeUnit.HOURS.toMillis(12))
                }
            }
        }

        val dayDivisor = activeDays.size.coerceIn(1, 7)
        if (activeDays.isEmpty() || totalForegroundMs <= 0L) {
            result.put("status", "insufficient_data")
            result.put("period", "Previous 7 days")
            return result.toString()
        }

        val dailyAverageMinutes = (totalForegroundMs / 60_000.0 / dayDivisor)
            .roundToInt()
            .coerceIn(0, 1440)

        val periodLabel = if (dayDivisor >= 7) {
            "Previous 7 days"
        } else {
            "Last $dayDivisor ${if (dayDivisor == 1) "day" else "days"}"
        }

        result.put("status", "granted")
        result.put("dailyAverageMinutes", dailyAverageMinutes)
        result.put("period", periodLabel)
        result.put("daysMeasured", dayDivisor)
        return result.toString()
    }

    private fun getDefaultLauncherPackage(): String? {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        return context.packageManager.resolveActivity(intent, 0)?.activityInfo?.packageName
    }
}
