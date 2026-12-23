package com.path.app.data.local

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Complete mobile auth token bundle issued by /api/auth/mobile/{register,login,refresh}.
 * `toString()` intentionally redacts all credential material so tokens cannot leak to logs or errors.
 */
@Serializable
data class MobileTokenBundle(
    val tokenType: String = "Bearer",
    val accessToken: String,
    val accessExpiresAt: String? = null,
    val refreshToken: String? = null,
    val refreshExpiresAt: String? = null,
    val familyExpiresAt: String? = null,
) {
    override fun toString(): String =
        "MobileTokenBundle(tokenType=$tokenType, accessToken=***, " +
            "refreshToken=${if (refreshToken.isNullOrEmpty()) "null" else "***"}, " +
            "accessExpiresAt=$accessExpiresAt, refreshExpiresAt=$refreshExpiresAt, " +
            "familyExpiresAt=$familyExpiresAt)"
}

/**
 * Abstraction for secure auth token persistence so production uses Android Keystore AES/GCM
 * while JVM unit tests can exercise migration, rotation, and failure paths deterministically.
 */
interface AuthTokenStore {
    fun read(): MobileTokenBundle?
    fun save(bundle: MobileTokenBundle): Boolean
    fun clear(): Boolean

    /**
     * Migrates a legacy plaintext access token into secure storage ONLY if no token bundle
     * is already stored. Writes the token, reads it back, and verifies exact equality before
     * reporting success. Never logs credentials and never throws on failure.
     */
    fun migrateLegacyAccessToken(legacyAccessToken: String): Boolean {
        if (legacyAccessToken.isBlank()) return false
        return runCatching {
            val existing = read()
            if (existing != null && existing.accessToken.isNotBlank()) {
                // Do not overwrite a newer encrypted token bundle with a legacy plaintext token.
                return@runCatching true
            }
            val bundle = MobileTokenBundle(accessToken = legacyAccessToken)
            if (!save(bundle)) return@runCatching false
            val verified = read()
            verified?.accessToken == legacyAccessToken
        }.getOrDefault(false)
    }
}

/**
 * Hardware-backed (where supported) Android Keystore AES/GCM/NoPadding token store.
 * Ciphertext and IV are stored in a dedicated MODE_PRIVATE SharedPreferences file
 * excluded from Android Auto Backup and device-to-device transfer via XML backup rules.
 */
class SecureTokenStore(
    context: Context,
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
    private val prefsName: String = PREFS_FILE_NAME,
) : AuthTokenStore {

    private val appContext = context.applicationContext
    private val prefs by lazy {
        appContext.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
    }
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    @Synchronized
    override fun read(): MobileTokenBundle? = runCatching {
        val ivB64 = prefs.getString(KEY_IV, null) ?: return@runCatching null
        val ctB64 = prefs.getString(KEY_CIPHERTEXT, null) ?: return@runCatching null
        val iv = Base64.decode(ivB64, Base64.NO_WRAP)
        val ciphertext = Base64.decode(ctB64, Base64.NO_WRAP)
        if (iv.size != GCM_IV_BYTES || ciphertext.isEmpty()) return@runCatching null

        val key = getExistingSecretKey() ?: return@runCatching null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        val plaintext = cipher.doFinal(ciphertext).toString(Charsets.UTF_8)
        json.decodeFromString<MobileTokenBundle>(plaintext)
    }.getOrNull()

    @Synchronized
    override fun save(bundle: MobileTokenBundle): Boolean {
        if (bundle.accessToken.isBlank()) return false
        return runCatching {
            val key = getOrCreateSecretKey()
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            val payload = json.encodeToString(bundle).toByteArray(Charsets.UTF_8)
            val ciphertext = cipher.doFinal(payload)

            val committed = prefs.edit()
                .putString(KEY_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
                .putString(KEY_CIPHERTEXT, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
                .commit()
            if (!committed) return@runCatching false

            // Read back and verify exact round-trip before reporting success.
            val readBack = read()
            readBack != null &&
                readBack.accessToken == bundle.accessToken &&
                readBack.refreshToken == bundle.refreshToken &&
                readBack.accessExpiresAt == bundle.accessExpiresAt &&
                readBack.refreshExpiresAt == bundle.refreshExpiresAt &&
                readBack.familyExpiresAt == bundle.familyExpiresAt
        }.getOrDefault(false)
    }

    @Synchronized
    override fun clear(): Boolean = runCatching {
        prefs.edit().clear().commit()
    }.getOrDefault(false)

    private fun getExistingSecretKey(): SecretKey? {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return ks.getKey(keyAlias, null) as? SecretKey
    }

    private fun getOrCreateSecretKey(): SecretKey {
        getExistingSecretKey()?.let { return it }
        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        keyGenerator.init(spec)
        return keyGenerator.generateKey()
    }

    companion object {
        const val PREFS_FILE_NAME = "path_secure_auth_prefs"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val DEFAULT_KEY_ALIAS = "path_auth_token_key_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
        private const val KEY_IV = "iv"
        private const val KEY_CIPHERTEXT = "ct"
    }
}
