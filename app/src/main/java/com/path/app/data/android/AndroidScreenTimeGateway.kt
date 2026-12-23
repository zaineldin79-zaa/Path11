package com.path.app.data.android

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Process
import android.provider.Settings
import com.path.app.domain.model.ScreenTimeMeasurement
import com.path.app.domain.repository.LockScreenTimeGateway
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * Genuine Android UsageStatsManager screen-time bridge ported from
 * native/android/PathScreenTimeBridge.kt.
 * Uses only aggregate foreground durations over the previous 7 days.
 */
class AndroidScreenTimeGateway(private val context: Context) : LockScreenTimeGateway {

    override fun hasUsageAccess(): Boolean {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return false
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            appOps.unsafeCheckOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName,
            )
        } else {
            @Suppress("DEPRECATION")
            appOps.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName,
            )
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    override fun openUsageAccessSettings() {
        runCatching {
            val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }
    }

    override fun getSevenDayAverage(): ScreenTimeMeasurement {
        if (!hasUsageAccess()) {
            return ScreenTimeMeasurement(status = "denied", periodLabel = "Previous 7 days")
        }
        val usageStatsManager =
            context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                ?: return ScreenTimeMeasurement(status = "unavailable", periodLabel = "Previous 7 days")

        return runCatching {
            val endTime = System.currentTimeMillis()
            val startTime = endTime - TimeUnit.DAYS.toMillis(7)
            val events = usageStatsManager.queryEvents(startTime, endTime)
            val event = UsageEvents.Event()
            val activeStart = mutableMapOf<String, Long>()
            var totalForegroundMs = 0L
            val activeDays = mutableSetOf<Long>()
            val launcherPackage = getDefaultLauncherPackage()

            while (events.hasNextEvent()) {
                events.getNextEvent(event)
                val pkg = event.packageName ?: continue
                if (pkg == context.packageName || pkg == launcherPackage) continue

                when (event.eventType) {
                    UsageEvents.Event.ACTIVITY_RESUMED -> {
                        activeStart[pkg] = event.timeStamp
                        activeDays.add(event.timeStamp / TimeUnit.DAYS.toMillis(1))
                    }
                    UsageEvents.Event.ACTIVITY_PAUSED,
                    UsageEvents.Event.ACTIVITY_STOPPED -> {
                        val startedAt = activeStart.remove(pkg) ?: continue
                        val delta = (event.timeStamp - startedAt).coerceAtLeast(0L)
                        totalForegroundMs += delta.coerceAtMost(TimeUnit.HOURS.toMillis(12))
                    }
                }
            }

            val dayDivisor = activeDays.size.coerceIn(1, 7)
            if (activeDays.isEmpty() || totalForegroundMs <= 0L) {
                ScreenTimeMeasurement(status = "insufficient_data", periodLabel = "Previous 7 days")
            } else {
                val avgMinutes = (totalForegroundMs / 60_000.0 / dayDivisor).roundToInt().coerceIn(0, 1440)
                val period = if (dayDivisor >= 7) {
                    "Previous 7 days"
                } else {
                    "Last $dayDivisor ${if (dayDivisor == 1) "day" else "days"}"
                }
                ScreenTimeMeasurement(
                    status = "granted",
                    dailyAverageMinutes = avgMinutes,
                    periodLabel = period,
                    daysMeasured = dayDivisor,
                )
            }
        }.getOrElse {
            ScreenTimeMeasurement(status = "unavailable", periodLabel = "Previous 7 days")
        }
    }

    override fun isPackageInstalled(packageName: String): Boolean = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(packageName, 0)
        }
        true
    }.getOrDefault(false)

    private fun getDefaultLauncherPackage(): String? {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        return context.packageManager.resolveActivity(intent, 0)?.activityInfo?.packageName
    }
}
