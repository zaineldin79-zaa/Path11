package com.path.app.lock

import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reference Android WebView bridge for PATH LOCK.
 *
 * Attach via:
 *   webView.addJavascriptInterface(PathLockBridge(this), "PathAndroidLock")
 *
 * Google Play policy compliance notes:
 * - Never silently request or abuse AccessibilityService.
 * - Any sensitive permission must be explicitly explained to the user,
 *   consented to inside the app, and limited strictly to PATH LOCK.
 * - Never block emergency calls, dialer, system Settings, or device recovery.
 * - Selective in-app blocking (e.g., hiding Instagram Reels inside Instagram)
 *   is NOT guaranteed by stock Android APIs; report unsupported features honestly.
 */
class PathLockBridge(private val context: Context) {

    @JavascriptInterface
    fun getPermissionStatus(): String {
        // Replace with real permission check for your Play-approved restriction mechanism.
        return "needs_settings"
    }

    @JavascriptInterface
    fun requestPermissions(): String {
        return JSONObject().apply {
            put("status", "needs_settings")
            put("message", "Review and grant PATH LOCK permissions in Android Settings.")
        }.toString()
    }

    @JavascriptInterface
    fun openSettings() {
        val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    @JavascriptInterface
    fun getSupportedCapabilities(): String {
        return JSONObject().apply {
            put("supportsFullAppBlocking", true)
            put("supportsSelectiveInAppBlocking", false)
        }.toString()
    }

    @JavascriptInterface
    fun applyRestrictions(payloadJson: String): String {
        val results = JSONArray()
        val parsed = JSONObject(payloadJson)
        val restrictions = parsed.optJSONArray("restrictions") ?: JSONArray()

        for (i in 0 until restrictions.length()) {
            val item = restrictions.getJSONObject(i)
            val appId = item.optString("appId")
            val mode = item.optString("mode")

            if (mode == "selective") {
                results.put(JSONObject().apply {
                    put("appId", appId)
                    put("label", "$appId — Selective")
                    put("status", "unsupported")
                    put("reason", "Individual in-app screen blocking is not supported by stock Android APIs.")
                })
            } else {
                // Apply your Play-policy-compliant app shield here and return "active" ONLY if enforced.
                results.put(JSONObject().apply {
                    put("appId", appId)
                    put("label", "$appId — Full app")
                    put("status", "permission_required")
                    put("reason", "Connect a Play-approved enforcement service before reporting active.")
                })
            }
        }

        return JSONObject().apply {
            put("results", results)
            put("message", "No restrictions were marked active without verified OS enforcement.")
        }.toString()
    }

    @JavascriptInterface
    fun deactivateRestrictions(): String {
        return JSONObject().apply {
            put("ok", true)
            put("message", "PATH LOCK restrictions have been turned off.")
        }.toString()
    }
}
