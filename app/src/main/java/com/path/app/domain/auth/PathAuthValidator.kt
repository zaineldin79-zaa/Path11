package com.path.app.domain.auth

import com.path.app.domain.repository.PathResult

data class ValidatedRegistration(
    val username: String,
    val recoveryEmail: String?,
    val fullName: String,
    val password: String,
)

/**
 * Auth validation rules mirrored directly from server/auth.ts.
 * - Email (recoveryEmail) is strictly optional; if provided, its format is validated.
 * - Single-field registration does NOT require a separate confirmation password field
 *   and never emits a false "Passwords do not match." error.
 */
object PathAuthValidator {
    private val USERNAME_REGEX = Regex("^[a-zA-Z0-9]{3,24}$")
    private val EMAIL_REGEX = Regex("^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$")
    const val PASSWORD_MIN_LENGTH = 8
    const val PASSWORD_MAX_LENGTH = 128

    fun validateUsername(raw: String): PathResult<String> {
        val trimmed = raw.trim()
        return when {
            trimmed.isEmpty() -> PathResult.Error("Please enter a username.")
            trimmed.length < 3 -> PathResult.Error("Username must be at least 3 characters.")
            trimmed.length > 24 -> PathResult.Error("Username must be 24 characters or fewer.")
            !USERNAME_REGEX.matches(trimmed) -> PathResult.Error("Use letters and numbers only — no spaces or symbols.")
            else -> PathResult.Success(trimmed)
        }
    }

    fun validatePassword(raw: String): PathResult<String> = when {
        raw.isEmpty() -> PathResult.Error("Please enter a password.")
        raw.length < PASSWORD_MIN_LENGTH -> PathResult.Error("Password must be at least $PASSWORD_MIN_LENGTH characters.")
        raw.length > PASSWORD_MAX_LENGTH -> PathResult.Error("Password must be $PASSWORD_MAX_LENGTH characters or fewer.")
        else -> PathResult.Success(raw)
    }

    fun validateOptionalEmail(raw: String?): PathResult<String?> {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return PathResult.Success(null)
        return if (trimmed.length > 254 || !EMAIL_REGEX.matches(trimmed)) {
            PathResult.Error("Please enter a valid email address or leave it blank.")
        } else {
            PathResult.Success(trimmed)
        }
    }

    fun validateRegistration(
        username: String,
        email: String?,
        fullName: String,
        password: String,
    ): PathResult<ValidatedRegistration> {
        val cleanName = fullName.trim()
        val u = when (val r = validateUsername(username)) {
            is PathResult.Success -> r.value
            is PathResult.Error -> return r
        }
        val p = when (val r = validatePassword(password)) {
            is PathResult.Success -> r.value
            is PathResult.Error -> return r
        }
        val e = when (val r = validateOptionalEmail(email)) {
            is PathResult.Success -> r.value
            is PathResult.Error -> return r
        }
        return PathResult.Success(
            ValidatedRegistration(
                username = u,
                recoveryEmail = e,
                fullName = cleanName.ifBlank { u },
                password = p,
            )
        )
    }
}
