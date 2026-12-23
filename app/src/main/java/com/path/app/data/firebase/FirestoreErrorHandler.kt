package com.path.app.data.firebase

import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject

enum class OperationType(val value: String) {
    CREATE("create"),
    UPDATE("update"),
    DELETE("delete"),
    LIST("list"),
    GET("get"),
    WRITE("write"),
}

/**
 * Logs structured JSON diagnostic information for Firestore failures without ever logging
 * tokens, passwords, or private credentials.
 */
fun handleFirestoreError(
    exception: Throwable,
    operationType: OperationType,
    path: String?,
): String {
    val causes = generateSequence(exception) { it.cause }
    val rootError = causes.firstOrNull { it is FirebaseFirestoreException }
        ?: causes.firstOrNull { it !is CancellationException }
        ?: exception

    val currentUser = runCatching { Firebase.auth.currentUser }.getOrNull()
    val providerInfoList = currentUser?.providerData?.map { provider ->
        JSONObject().apply {
            put("providerId", provider.providerId)
            put("hasEmail", !provider.email.isNullOrBlank())
        }
    } ?: emptyList()

    val authInfoJson = JSONObject().apply {
        put("userId", currentUser?.uid)
        put("emailVerified", currentUser?.isEmailVerified)
        put("tenantId", currentUser?.tenantId)
        put("providerInfo", JSONArray(providerInfoList))
    }

    val errorInfoJson = JSONObject().apply {
        put("error", rootError.message ?: rootError.toString())
        put("operationType", operationType.value)
        put("path", path)
        put("authInfo", authInfoJson)
    }

    val jsonString = errorInfoJson.toString()
    Log.e("FirestoreError", "Firestore Error: $jsonString")
    return jsonString
}

/**
 * Converts a Firestore exception into a user-friendly message, including honest quota messaging.
 */
fun friendlyFirestoreMessage(exception: Throwable, fallback: String): String {
    val root = generateSequence(exception) { it.cause }
        .filterIsInstance<FirebaseFirestoreException>()
        .firstOrNull()
    val msg = (root?.message ?: exception.message).orEmpty()
    return when {
        "Quota exceeded" in msg ->
            "Daily free Firestore quota reached. It resets tomorrow; please try again later."
        root?.code == FirebaseFirestoreException.Code.PERMISSION_DENIED ->
            "You do not have permission to perform this action."
        root?.code == FirebaseFirestoreException.Code.UNAVAILABLE ->
            "Cloud sync is temporarily unavailable. Your changes remain safe locally."
        else -> msg.ifBlank { fallback }
    }
}
