package com.path.app.data.firebase

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.util.Log
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.Companion.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthUserCollisionException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.auth.auth
import com.path.app.BuildConfig
import com.path.app.R
import com.path.app.domain.model.PathConstants
import com.path.app.domain.model.UserProfile
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.util.concurrent.TimeUnit

private const val AUTH_TAG = "PathAuth"

tailrec fun Context?.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

sealed interface GoogleTokenResult {
    data class Success(val idToken: String) : GoogleTokenResult
    data object Cancelled : GoogleTokenResult
    data class Error(val message: String) : GoogleTokenResult
}

data class BrokerAuthPayload(
    val customToken: String,
    val uid: String,
    val username: String,
    val fullName: String,
    val recoveryEmail: String,
    val authProviders: List<String>,
)

data class VoltActionConsumePayload(
    val allowed: Boolean,
    val date: String,
    val countUsed: Int,
    val limit: Int,
)

sealed interface VoltBrokerResult<out T> {
    data class Success<T>(val value: T) : VoltBrokerResult<T>
    data class Error(
        val message: String,
        val statusCode: Int? = null,
        val errorCode: String? = null,
        val actionStatus: String? = null,
        val date: String? = null,
        val countUsed: Int? = null,
        val isOffline: Boolean = false,
    ) : VoltBrokerResult<Nothing>
}

data class VoltActionClaimPayload(
    val actionId: String,
    val actionType: String,
    val paramsJson: String,
    val payloadHash: String,
    val consumesQuota: Boolean,
    val sensitive: Boolean,
    val status: String,
    val executionToken: String,
    val quotaDate: String,
    val executionLeaseExpiresAtMs: Long,
    val expiresAtMs: Long,
)

data class VoltActionCompletePayload(
    val actionId: String,
    val status: String,
    val alreadyCompleted: Boolean,
    val quotaConsumed: Boolean,
    val date: String,
    val countUsed: Int,
    val limit: Int,
    val quotaEventId: String? = null,
    val syncStatus: String? = null,
    val localVerified: Boolean? = null,
    val cloudVerified: Boolean? = null,
)

data class VoltActionCancelPayload(
    val actionId: String,
    val status: String,
    val alreadyCancelled: Boolean,
    val quotaConsumed: Boolean,
)

data class VoltActionStatusPayload(
    val actionId: String,
    val actionType: String,
    val status: String,
    val payloadHash: String,
    val consumesQuota: Boolean,
    val sensitive: Boolean,
    val expiresAtMs: Long,
    val quotaConsumed: Boolean,
    val quotaDate: String? = null,
    val countUsedAfter: Int? = null,
    val failureReason: String? = null,
    val syncStatus: String? = null,
    val localVerified: Boolean? = null,
    val cloudVerified: Boolean? = null,
)

sealed interface FirebaseSessionState {
    data class Authenticated(
        val uid: String,
        val displayName: String? = null,
        val email: String? = null,
        val photoUrl: String? = null,
        val providers: List<String> = emptyList(),
    ) : FirebaseSessionState

    data object SignedOut : FirebaseSessionState
    data object Unavailable : FirebaseSessionState
}

fun interface FirebaseSessionProvider {
    suspend fun awaitRestoredSession(): FirebaseSessionState
}

data class VerifiedAwardPayload(
    val studentId: String,
    val basePoints: Double,
    val bonusPoints: Double,
    val finalPoints: Double,
    val newTotal: Double,
    val rank: Int,
    val alreadyAwarded: Boolean,
)

/**
 * Handles Jetpack Credential Manager Google Sign-In, safe account linking,
 * Firebase Custom Token sign-in, and NonCancellable teardown.
 * Never calls signInAnonymously() or signInWithEmailAndPassword().
 */
object GoogleCredentialHelper {

    suspend fun requestInteractiveGoogleIdToken(context: Context): GoogleTokenResult {
        val activity = context.findActivity()
            ?: return GoogleTokenResult.Error("Unable to launch Google Sign-In without an Activity context.")
        val clientId = try {
            context.getString(R.string.default_web_client_id)
        } catch (_: Exception) {
            return GoogleTokenResult.Error("Google Sign-In configuration is missing (default_web_client_id).")
        }

        val credentialManager = CredentialManager.create(context)
        val signInOption = GetSignInWithGoogleOption.Builder(serverClientId = clientId).build()
        // Strictly one credential option per request for responsive API 36 bottom sheet.
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(signInOption)
            .build()

        return try {
            val credential = credentialManager.getCredential(activity, request).credential
            if (credential is CustomCredential && credential.type == TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                val idToken = GoogleIdTokenCredential.createFrom(credential.data).idToken
                GoogleTokenResult.Success(idToken)
            } else {
                GoogleTokenResult.Error("Unexpected credential type returned by Google Sign-In.")
            }
        } catch (e: GetCredentialCancellationException) {
            Log.w(AUTH_TAG, "Google Sign-In cancelled or dismissed: ${e.message}", e)
            GoogleTokenResult.Cancelled
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(AUTH_TAG, "Google Sign-In failed", e)
            GoogleTokenResult.Error(e.localizedMessage ?: "Google Sign-In failed. Please try again.")
        }
    }

    suspend fun attemptSilentGoogleIdToken(context: Context): String? {
        if (runCatching { Firebase.auth.currentUser }.getOrNull() != null) return null
        val activity = context.findActivity() ?: return null
        val clientId = runCatching { context.getString(R.string.default_web_client_id) }.getOrNull() ?: return null
        val credentialManager = CredentialManager.create(context)
        val googleIdOption = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(true)
            .setServerClientId(clientId)
            .setAutoSelectEnabled(true)
            .build()
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(googleIdOption)
            .build()
        return try {
            val cred = credentialManager.getCredential(activity, request).credential
            if (cred is CustomCredential && cred.type == TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                GoogleIdTokenCredential.createFrom(cred.data).idToken
            } else null
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    suspend fun signInFirebaseWithGoogleIdToken(idToken: String): PathResult<FirebaseUser> {
        return try {
            val authResult = Firebase.auth
                .signInWithCredential(GoogleAuthProvider.getCredential(idToken, null))
                .await()
            val user = authResult.user
                ?: return PathResult.Error("Google Sign-In succeeded but returned no Firebase user.")
            PathResult.Success(user)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(AUTH_TAG, "Firebase Google credential sign-in failed", e)
            PathResult.Error(e.localizedMessage ?: "Could not complete Google Sign-In.")
        }
    }

    suspend fun signInFirebaseWithCustomToken(customToken: String): PathResult<FirebaseUser> {
        return try {
            val authResult = Firebase.auth.signInWithCustomToken(customToken).await()
            val user = authResult.user
                ?: return PathResult.Error("Authentication succeeded but returned no Firebase user.")
            PathResult.Success(user)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(AUTH_TAG, "Firebase custom token sign-in failed", e)
            PathResult.Error(e.localizedMessage ?: "Could not finish signing in. Please try again.")
        }
    }

    suspend fun linkGoogleCredentialToCurrentUser(idToken: String): PathResult<String> {
        val current = runCatching { Firebase.auth.currentUser }.getOrNull()
            ?: return PathResult.Error("Sign in first before linking a Google account.")
        return try {
            current.linkWithCredential(GoogleAuthProvider.getCredential(idToken, null)).await()
            PathResult.Success("Google account linked. You can now sign in with either method.")
        } catch (e: FirebaseAuthUserCollisionException) {
            PathResult.Error("That Google account is already linked to a different PATH account.")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(AUTH_TAG, "Google account linking failed", e)
            PathResult.Error(e.localizedMessage ?: "Could not link Google account.")
        }
    }

    suspend fun currentIdToken(): String? = try {
        Firebase.auth.currentUser?.getIdToken(false)?.await()?.token
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    fun currentProviders(): List<String> = runCatching {
        Firebase.auth.currentUser?.providerData?.map { it.providerId }.orEmpty()
    }.getOrDefault(emptyList())

    fun currentUid(): String? = runCatching {
        Firebase.auth.currentUser?.uid?.takeIf { it.isNotBlank() }
    }.getOrNull()

    /**
     * Waits for Firebase Auth to finish restoring any persisted session from on-device storage.
     * Returns immediately when a user is already loaded in memory, attaches a one-shot
     * AuthStateListener with a short timeout otherwise, and returns Unavailable if FirebaseApp
     * is not initialized (e.g., pure JVM unit tests).
     */
    suspend fun awaitRestoredFirebaseSession(timeoutMs: Long = 2_500L): FirebaseSessionState {
        val auth = try {
            if (FirebaseApp.getApps(FirebaseApp.getInstance().applicationContext).isEmpty()) {
                return FirebaseSessionState.Unavailable
            }
            Firebase.auth
        } catch (_: Throwable) {
            return FirebaseSessionState.Unavailable
        }

        auth.currentUser?.let { user ->
            return user.toSessionState()
        }

        val resolved = withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine<FirebaseSessionState> { cont ->
                val listener = object : FirebaseAuth.AuthStateListener {
                    override fun onAuthStateChanged(firebaseAuth: FirebaseAuth) {
                        firebaseAuth.removeAuthStateListener(this)
                        if (cont.isActive) {
                            val user = firebaseAuth.currentUser
                            cont.resume(
                                if (user != null) user.toSessionState() else FirebaseSessionState.SignedOut
                            )
                        }
                    }
                }
                auth.addAuthStateListener(listener)
                cont.invokeOnCancellation {
                    runCatching { auth.removeAuthStateListener(listener) }
                }
            }
        }
        return resolved ?: auth.currentUser?.toSessionState() ?: FirebaseSessionState.SignedOut
    }

    private fun FirebaseUser.toSessionState(): FirebaseSessionState.Authenticated =
        FirebaseSessionState.Authenticated(
            uid = uid,
            displayName = displayName,
            email = email,
            photoUrl = photoUrl?.toString(),
            providers = providerData.map { it.providerId },
        )

    suspend fun signOutAll(context: Context?) {
        withContext(NonCancellable) {
            if (context != null) {
                try {
                    CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
                } catch (e: Exception) {
                    runCatching { Log.w(AUTH_TAG, "Failed to clear credential state: ${e.message}") }
                }
            }
            try {
                Firebase.auth.signOut()
            } catch (e: Exception) {
                runCatching { Log.w(AUTH_TAG, "Firebase signOut failed: ${e.message}") }
            }
        }
    }
}

/**
 * Lightweight HTTPS client for the free external Node.js/TypeScript Auth Broker.
 * Never hardcodes credentials, never logs passwords or tokens, and fails cleanly
 * when PATH_AUTH_BROKER_BASE is not yet configured.
 */
class PathAuthBrokerClient(
    private val baseUrl: String = BuildConfig.PATH_AUTH_BROKER_BASE.trim().trimEnd('/'),
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build(),
) {
    val configuredBaseUrl: String
        get() = baseUrl

    val isConfigured: Boolean
        get() = baseUrl.startsWith("https://") || baseUrl.startsWith("http://127.0.0.1") || baseUrl.startsWith("http://10.0.2.2")

    suspend fun register(
        username: String,
        password: String,
        fullName: String,
        recoveryEmail: String?,
    ): PathResult<BrokerAuthPayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error(
                "Auth Broker URL is not configured yet. Deploy auth-broker/ or use Continue with Google.",
                isOffline = true,
            )
        }
        val payload = buildJsonObject {
            put("username", username)
            put("password", password)
            put("fullName", fullName)
            if (!recoveryEmail.isNullOrBlank()) put("recoveryEmail", recoveryEmail)
        }
        postAuth("/auth/register", payload)
    }

    suspend fun login(
        username: String,
        password: String,
    ): PathResult<BrokerAuthPayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error(
                "Auth Broker URL is not configured yet. Deploy auth-broker/ or use Continue with Google.",
                isOffline = true,
            )
        }
        val payload = buildJsonObject {
            put("username", username)
            put("password", password)
        }
        postAuth("/auth/login", payload)
    }

    suspend fun setPasswordForCurrentUser(
        firebaseIdToken: String,
        username: String,
        password: String,
        recoveryEmail: String?,
    ): PathResult<String> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error(
                "Auth Broker URL is not configured yet. Deploy auth-broker/ first.",
                isOffline = true,
            )
        }
        val body = buildJsonObject {
            put("username", username)
            put("password", password)
            if (!recoveryEmail.isNullOrBlank()) put("recoveryEmail", recoveryEmail)
        }.toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/auth/set-password")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    PathResult.Success("Username & password linked. You can now sign in with either method.")
                } else {
                    PathResult.Error(
                        httpErrorMessage(resp.code, json, "Could not link password."),
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PathResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun requestPasswordReset(emailOrUsername: String): PathResult<String> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error(
                "Auth Broker URL is not configured yet. Deploy auth-broker/ first.",
                isOffline = true,
            )
        }
        val body = buildJsonObject {
            put("emailOrUsername", emailOrUsername)
        }.toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/auth/forgot-password")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    PathResult.Success(
                        json.stringOpt("message").ifBlank {
                            "If that account has a recovery email configured, reset instructions have been sent."
                        }
                    )
                } else {
                    PathResult.Error(
                        httpErrorMessage(resp.code, json, "Password reset request failed."),
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PathResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun consumeVoltAction(
        firebaseIdToken: String,
        actionType: String,
    ): PathResult<VoltActionConsumePayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val body = buildJsonObject { put("actionType", actionType.take(64)) }
            .toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/api/volt/consume-action")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    PathResult.Success(
                        VoltActionConsumePayload(
                            allowed = json.boolOpt("allowed", true),
                            date = json.stringOpt("date"),
                            countUsed = json.intOpt("countUsed", 0),
                            limit = json.intOpt("limit", PathConstants.VOLT_ACTION_DAILY_LIMIT),
                        )
                    )
                } else {
                    val msg = httpErrorMessage(resp.code, json, "Daily VOLT action limit reached.")
                    PathResult.Error(msg, isOffline = resp.code >= 500)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PathResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun fetchVoltQuota(
        firebaseIdToken: String,
    ): PathResult<VoltActionConsumePayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val req = Request.Builder()
            .url("$baseUrl/api/volt/quota")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .get()
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    val used = json.intOpt("countUsed", 0)
                    val limit = json.intOpt("limit", PathConstants.VOLT_ACTION_DAILY_LIMIT)
                    PathResult.Success(
                        VoltActionConsumePayload(
                            allowed = used < limit,
                            date = json.stringOpt("date"),
                            countUsed = used,
                            limit = limit,
                        )
                    )
                } else {
                    val msg = httpErrorMessage(resp.code, json, "Could not check VOLT quota.")
                    PathResult.Error(msg, isOffline = resp.code >= 500 || resp.code == 404)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PathResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun confirmVoltAction(
        firebaseIdToken: String,
        actionId: String,
        payloadHash: String,
        paramsJson: String,
    ): VoltBrokerResult<VoltActionClaimPayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext VoltBrokerResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val body = buildJsonObject {
            put("actionId", actionId)
            put("payloadHash", payloadHash)
            put("paramsJson", paramsJson)
        }.toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/api/volt/actions/confirm")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    val token = json.stringOpt("executionToken")
                    val canonicalType = json.stringOpt("actionType")
                    val canonicalParams = json.stringOpt("paramsJson")
                    if (token.isBlank() || canonicalType.isBlank() || canonicalParams.isBlank()) {
                        return@use VoltBrokerResult.Error(
                            "Invalid confirmation response from server.",
                            statusCode = resp.code,
                            errorCode = "INVALID_RESPONSE",
                        )
                    }
                    VoltBrokerResult.Success(
                        VoltActionClaimPayload(
                            actionId = json.stringOpt("actionId").ifBlank { actionId },
                            actionType = canonicalType,
                            paramsJson = canonicalParams,
                            payloadHash = json.stringOpt("payloadHash").ifBlank { payloadHash },
                            consumesQuota = json.boolOpt("consumesQuota", true),
                            sensitive = json.boolOpt("sensitive", false),
                            status = json.stringOpt("status").ifBlank { "executing" },
                            executionToken = token,
                            quotaDate = json.stringOpt("quotaDate"),
                            executionLeaseExpiresAtMs = json.longOpt("executionLeaseExpiresAtMs", 0L),
                            expiresAtMs = json.longOpt("expiresAtMs", 0L),
                        )
                    )
                } else {
                    VoltBrokerResult.Error(
                        message = httpErrorMessage(resp.code, json, "Action confirmation rejected."),
                        statusCode = resp.code,
                        errorCode = json.stringOpt("errorCode").takeIf { it.isNotBlank() },
                        actionStatus = json.stringOpt("actionStatus").takeIf { it.isNotBlank() },
                        date = json.stringOpt("date").takeIf { it.isNotBlank() },
                        countUsed = (json["countUsed"] as? JsonPrimitive)?.intOrNull,
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            VoltBrokerResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun completeVoltAction(
        firebaseIdToken: String,
        actionId: String,
        executionToken: String,
        outcome: String,
        failureReason: String? = null,
        syncStatus: String? = null,
        localVerified: Boolean? = null,
        cloudVerified: Boolean? = null,
    ): VoltBrokerResult<VoltActionCompletePayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext VoltBrokerResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val body = buildJsonObject {
            put("actionId", actionId)
            put("executionToken", executionToken)
            put("outcome", outcome)
            if (!failureReason.isNullOrBlank()) put("failureReason", failureReason.take(240))
            if (!syncStatus.isNullOrBlank()) put("syncStatus", syncStatus)
            if (localVerified != null) put("localVerified", localVerified)
            if (cloudVerified != null) put("cloudVerified", cloudVerified)
        }.toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/api/volt/actions/complete")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    VoltBrokerResult.Success(
                        VoltActionCompletePayload(
                            actionId = json.stringOpt("actionId").ifBlank { actionId },
                            status = json.stringOpt("status").ifBlank { outcome },
                            alreadyCompleted = json.boolOpt("alreadyCompleted", false),
                            quotaConsumed = json.boolOpt("quotaConsumed", false),
                            date = json.stringOpt("date"),
                            countUsed = json.intOpt("countUsed", 0),
                            limit = json.intOpt("limit", PathConstants.VOLT_ACTION_DAILY_LIMIT),
                            quotaEventId = json.stringOpt("quotaEventId").takeIf { it.isNotBlank() },
                            syncStatus = json.stringOpt("syncStatus").takeIf { it.isNotBlank() },
                            localVerified = (json["localVerified"] as? JsonPrimitive)?.booleanOrNull,
                            cloudVerified = (json["cloudVerified"] as? JsonPrimitive)?.booleanOrNull,
                        )
                    )
                } else {
                    VoltBrokerResult.Error(
                        message = httpErrorMessage(resp.code, json, "Could not finalize action on server."),
                        statusCode = resp.code,
                        errorCode = json.stringOpt("errorCode").takeIf { it.isNotBlank() },
                        actionStatus = json.stringOpt("actionStatus").takeIf { it.isNotBlank() },
                        date = json.stringOpt("date").takeIf { it.isNotBlank() },
                        countUsed = (json["countUsed"] as? JsonPrimitive)?.intOrNull,
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            VoltBrokerResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun cancelVoltAction(
        firebaseIdToken: String,
        actionId: String,
    ): VoltBrokerResult<VoltActionCancelPayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext VoltBrokerResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val body = buildJsonObject {
            put("actionId", actionId)
        }.toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/api/volt/actions/cancel")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    VoltBrokerResult.Success(
                        VoltActionCancelPayload(
                            actionId = json.stringOpt("actionId").ifBlank { actionId },
                            status = json.stringOpt("status").ifBlank { "cancelled" },
                            alreadyCancelled = json.boolOpt("alreadyCancelled", false),
                            quotaConsumed = json.boolOpt("quotaConsumed", false),
                        )
                    )
                } else {
                    VoltBrokerResult.Error(
                        message = httpErrorMessage(resp.code, json, "Could not cancel action on server."),
                        statusCode = resp.code,
                        errorCode = json.stringOpt("errorCode").takeIf { it.isNotBlank() },
                        actionStatus = json.stringOpt("actionStatus").takeIf { it.isNotBlank() },
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            VoltBrokerResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun fetchVoltActionStatus(
        firebaseIdToken: String,
        actionId: String,
    ): VoltBrokerResult<VoltActionStatusPayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext VoltBrokerResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val req = Request.Builder()
            .url("$baseUrl/api/volt/actions/$actionId")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .get()
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    val actionObj = runCatching { json["action"]?.jsonObject }.getOrNull()
                        ?: return@use VoltBrokerResult.Error(
                            "Invalid action status response from server.",
                            statusCode = resp.code,
                            errorCode = "INVALID_RESPONSE",
                        )
                    VoltBrokerResult.Success(
                        VoltActionStatusPayload(
                            actionId = actionObj.stringOpt("actionId").ifBlank { actionId },
                            actionType = actionObj.stringOpt("actionType"),
                            status = actionObj.stringOpt("status").ifBlank { "reconciliation_required" },
                            payloadHash = actionObj.stringOpt("payloadHash"),
                            consumesQuota = actionObj.boolOpt("consumesQuota", true),
                            sensitive = actionObj.boolOpt("sensitive", false),
                            expiresAtMs = actionObj.longOpt("expiresAtMs", 0L),
                            quotaConsumed = actionObj.boolOpt("quotaConsumed", false),
                            quotaDate = actionObj.stringOpt("quotaDate").takeIf { it.isNotBlank() },
                            countUsedAfter = (actionObj["countUsedAfter"] as? JsonPrimitive)?.intOrNull,
                            failureReason = actionObj.stringOpt("failureReason").takeIf { it.isNotBlank() },
                            syncStatus = actionObj.stringOpt("syncStatus").takeIf { it.isNotBlank() },
                            localVerified = (actionObj["localVerified"] as? JsonPrimitive)?.booleanOrNull,
                            cloudVerified = (actionObj["cloudVerified"] as? JsonPrimitive)?.booleanOrNull,
                        )
                    )
                } else {
                    VoltBrokerResult.Error(
                        message = httpErrorMessage(resp.code, json, "Could not fetch action status."),
                        statusCode = resp.code,
                        errorCode = json.stringOpt("errorCode").takeIf { it.isNotBlank() },
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            VoltBrokerResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun awardVerifiedPoints(
        firebaseIdToken: String,
        sourceType: String,
        sourceId: String,
        classroomId: String,
        studentId: String? = null,
        title: String? = null,
    ): PathResult<VerifiedAwardPayload> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val body = buildJsonObject {
            put("sourceType", sourceType)
            put("sourceId", sourceId)
            put("classroomId", classroomId)
            if (!studentId.isNullOrBlank()) put("studentId", studentId)
            if (!title.isNullOrBlank()) put("title", title.take(200))
        }.toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/api/scoring/award")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    PathResult.Success(
                        VerifiedAwardPayload(
                            studentId = json.stringOpt("studentId"),
                            basePoints = json.doubleOpt("basePoints", 0.0),
                            bonusPoints = json.doubleOpt("bonusPoints", 0.0),
                            finalPoints = json.doubleOpt("finalPoints", 0.0),
                            newTotal = json.doubleOpt("newTotal", 0.0),
                            rank = json.intOpt("rank", 1),
                            alreadyAwarded = json.boolOpt("alreadyAwarded", false),
                        )
                    )
                } else {
                    PathResult.Error(
                        httpErrorMessage(resp.code, json, "Could not award points."),
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PathResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    suspend fun generateWeeklyParentReport(
        firebaseIdToken: String,
        studentId: String,
    ): PathResult<com.path.app.domain.model.ParentWeeklyReportRecord> = withContext(Dispatchers.IO) {
        if (!isConfigured) {
            return@withContext PathResult.Error("Auth Broker URL is not configured yet.", isOffline = true)
        }
        val body = buildJsonObject { put("studentId", studentId) }
            .toString().toRequestBody(JSON_MEDIA_TYPE)
        val req = Request.Builder()
            .url("$baseUrl/api/parent/weekly-report")
            .addHeader("Authorization", "Bearer $firebaseIdToken")
            .post(body)
            .build()
        try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (resp.isSuccessful) {
                    val r = runCatching { json["report"]?.jsonObject }.getOrNull()
                        ?: return@use PathResult.Error("Invalid report response.")
                    PathResult.Success(
                        com.path.app.domain.model.ParentWeeklyReportRecord(
                            id = r.stringOpt("id"),
                            studentId = r.stringOpt("studentId"),
                            weekStartDate = r.stringOpt("weekStartDate"),
                            weekEndDate = r.stringOpt("weekEndDate"),
                            totalFocusMinutes = r.intOpt("totalFocusMinutes", 0),
                            requiredCompletionPercent = r.doubleOpt("requiredCompletionPercent", 0.0),
                            averageMarkPercent = r.doubleOpt("averageMarkPercent", 0.0),
                            lowMarkCount = r.intOpt("lowMarkCount", 0),
                            summaryText = r.stringOpt("summaryText"),
                        )
                    )
                } else {
                    PathResult.Error(
                        httpErrorMessage(resp.code, json, "Could not generate weekly report."),
                        isOffline = resp.code >= 500,
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PathResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    private fun postAuth(path: String, payload: JsonObject): PathResult<BrokerAuthPayload> {
        val req = Request.Builder()
            .url("$baseUrl$path")
            .post(payload.toString().toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return try {
            client.newCall(req).execute().use { resp ->
                val json = parseJson(resp.body?.string().orEmpty())
                if (!resp.isSuccessful) {
                    return PathResult.Error(
                        httpErrorMessage(resp.code, json, "Authentication failed."),
                        isOffline = resp.code >= 500,
                    )
                }
                val customToken = json.stringOpt("customToken")
                val userObj = runCatching { json["user"]?.jsonObject }.getOrNull()
                if (customToken.isBlank() || userObj == null) {
                    return PathResult.Error("Invalid response from Auth Broker.")
                }
                val providers = runCatching {
                    userObj["authProviders"]?.jsonArray?.mapNotNull {
                        (it as? JsonPrimitive)?.contentOrNull
                    }.orEmpty()
                }.getOrDefault(emptyList())
                val username = userObj.stringOpt("username")
                PathResult.Success(
                    BrokerAuthPayload(
                        customToken = customToken,
                        uid = userObj.stringOpt("id"),
                        username = username,
                        fullName = userObj.stringOpt("fullName").ifBlank { username },
                        recoveryEmail = userObj.stringOpt("recoveryEmail"),
                        authProviders = providers,
                    )
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PathResult.Error(CONNECTION_ERROR_MESSAGE, isOffline = true)
        }
    }

    private fun httpErrorMessage(code: Int, json: JsonObject, fallback: String): String {
        val serverMsg = json.stringOpt("error").trim()
        if (serverMsg.isNotEmpty()) return serverMsg
        return if (code >= 500) {
            "The PATH Auth Broker is temporarily unavailable (HTTP $code). Please try again in a moment."
        } else {
            fallback
        }
    }

    private fun parseJson(raw: String): JsonObject =
        runCatching { JSON_PARSER.parseToJsonElement(raw).jsonObject }.getOrDefault(JsonObject(emptyMap()))

    private fun JsonObject.stringOpt(key: String): String =
        (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()

    private fun JsonObject.boolOpt(key: String, default: Boolean): Boolean =
        (this[key] as? JsonPrimitive)?.booleanOrNull ?: default

    private fun JsonObject.intOpt(key: String, default: Int): Int =
        (this[key] as? JsonPrimitive)?.intOrNull ?: default

    private fun JsonObject.doubleOpt(key: String, default: Double): Double =
        (this[key] as? JsonPrimitive)?.doubleOrNull ?: default

    private fun JsonObject.longOpt(key: String, default: Long): Long =
        (this[key] as? JsonPrimitive)?.longOrNull ?: default

    companion object {
        private val JSON_PARSER = Json { ignoreUnknownKeys = true }
        private const val CONNECTION_ERROR_MESSAGE =
            "Could not reach the PATH Auth Broker. Check your connection and try again."
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}

fun buildGoogleUserProfile(
    firebaseUser: FirebaseUser,
    existing: UserProfile? = null,
): UserProfile {
    val sanitizedBase = (firebaseUser.displayName ?: firebaseUser.email?.substringBefore('@') ?: "student")
        .replace(Regex("[^a-zA-Z0-9]"), "")
        .lowercase()
        .take(20)
        .let { if (it.length < 3) "user${firebaseUser.uid.take(6).lowercase()}" else it }

    return UserProfile(
        id = firebaseUser.uid,
        username = existing?.username?.takeIf { it.isNotBlank() } ?: sanitizedBase,
        email = existing?.email?.takeIf { it.isNotBlank() } ?: firebaseUser.email.orEmpty(),
        fullName = existing?.fullName?.takeIf { it.isNotBlank() }
            ?: firebaseUser.displayName.orEmpty().ifBlank { sanitizedBase },
        role = existing?.role,
        language = existing?.language,
        goals = existing?.goals.orEmpty(),
        discoverySource = existing?.discoverySource,
        screenTimeGuessMinutes = existing?.screenTimeGuessMinutes,
        actualDailyScreenMinutes = existing?.actualDailyScreenMinutes,
        screenTimePermissionStatus = existing?.screenTimePermissionStatus,
        screenTimePeriod = existing?.screenTimePeriod,
        avatarDataUrl = existing?.avatarDataUrl ?: firebaseUser.photoUrl?.toString(),
        personalizationStep = existing?.personalizationStep,
        onboardingCompleted = existing?.onboardingCompleted ?: false,
        pathPoints = existing?.pathPoints ?: 0.0,
        streakDays = existing?.streakDays ?: 0,
    )
}
