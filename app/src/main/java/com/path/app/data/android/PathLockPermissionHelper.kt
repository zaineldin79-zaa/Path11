package com.path.app.data.android

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.text.TextUtils
import com.path.app.domain.pathlock.PathLockPermissionStatus
import com.path.app.domain.repository.LockScreenTimeGateway

/**
 * Checks real Android permission states for PATH LOCK and opens exact Settings screens.
 * Never assumes permissions are granted.
 *
 * NOTE on Draw Over Other Apps (SYSTEM_ALERT_WINDOW):
 * PATH LOCK renders its blocking view using [android.view.WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY]
 * from inside [PathLockAccessibilityService]. That avoids requesting the restricted
 * SYSTEM_ALERT_WINDOW permission entirely.
 */
class PathLockPermissionHelper(
    private val context: Context,
    private val screenTimeGateway: LockScreenTimeGateway,
) {

    fun isAccessibilityServiceEnabled(): Boolean {
        val enabledRaw = runCatching {
            Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            )
        }.getOrNull() ?: return false

        val expected = ComponentName(context, PathLockAccessibilityService::class.java)
        val splitter = TextUtils.SimpleStringSplitter(':')
        splitter.setString(enabledRaw)
        while (splitter.hasNext()) {
            val item = splitter.next()
            val candidate = ComponentName.unflattenFromString(item) ?: continue
            if (candidate.packageName == expected.packageName && candidate.className == expected.className) {
                return true
            }
        }
        return false
    }

    fun isNotificationsGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    fun readPermissionStatus(): PathLockPermissionStatus {
        val enabled = isAccessibilityServiceEnabled()
        val connected = PathLockAccessibilityService.isConnected.value
        return PathLockPermissionStatus(
            accessibilityEnabled = enabled,
            serviceConnected = connected,
            usageAccessGranted = screenTimeGateway.hasUsageAccess(),
            notificationsGranted = isNotificationsGranted(),
        )
    }

    fun openAccessibilitySettings(): Boolean {
        val opened = runCatching {
            val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        }.getOrDefault(false)

        if (!opened) {
            return runCatching {
                val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(fallback)
                true
            }.getOrDefault(false)
        }
        return true
    }

    fun openUsageAccessSettings() {
        screenTimeGateway.openUsageAccessSettings()
    }
}
