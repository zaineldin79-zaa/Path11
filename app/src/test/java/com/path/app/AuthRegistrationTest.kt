package com.path.app

import com.path.app.data.remote.RemoteAuthResponse
import com.path.app.data.remote.RenderPathGateway
import com.path.app.domain.auth.PathAuthValidator
import com.path.app.domain.repository.PathResult
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap

class AuthRegistrationTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun validateOptionalEmail_allowsBlankAndValid_rejectsMalformed() {
        val nullRes = PathAuthValidator.validateOptionalEmail(null)
        assertTrue(nullRes is PathResult.Success)
        assertNull((nullRes as PathResult.Success).value)

        val emptyRes = PathAuthValidator.validateOptionalEmail("")
        assertTrue(emptyRes is PathResult.Success)
        assertNull((emptyRes as PathResult.Success).value)

        val blankRes = PathAuthValidator.validateOptionalEmail("   \t  ")
        assertTrue(blankRes is PathResult.Success)
        assertNull((blankRes as PathResult.Success).value)

        val validRes = PathAuthValidator.validateOptionalEmail("  alex.morgan@school.edu  ")
        assertTrue(validRes is PathResult.Success)
        assertEquals("alex.morgan@school.edu", (validRes as PathResult.Success).value)

        val bad1 = PathAuthValidator.validateOptionalEmail("not-an-email")
        assertTrue(bad1 is PathResult.Error)
        assertEquals(
            "Please enter a valid email address or leave it blank.",
            (bad1 as PathResult.Error).message,
        )

        val bad2 = PathAuthValidator.validateOptionalEmail("alex@school")
        assertTrue(bad2 is PathResult.Error)
    }

    @Test
    fun validateUsernameAndPassword_enforceServerRulesWithoutMismatchError() {
        assertTrue(PathAuthValidator.validateUsername("al").let { it is PathResult.Error })
        assertTrue(PathAuthValidator.validateUsername("a".repeat(25)).let { it is PathResult.Error })
        assertTrue(PathAuthValidator.validateUsername("alex_morgan").let { it is PathResult.Error })
        assertTrue(PathAuthValidator.validateUsername("Alex123").let { it is PathResult.Success })

        val shortPw = PathAuthValidator.validatePassword("1234567")
        assertTrue(shortPw is PathResult.Error)
        assertEquals(
            "Password must be at least 8 characters.",
            (shortPw as PathResult.Error).message,
        )

        val validPw = PathAuthValidator.validatePassword("StrongPass123!")
        assertTrue(validPw is PathResult.Success)
    }

    @Test
    fun validateRegistration_worksWithoutEmailAndWithEmail_neverReportsMismatch() {
        val noEmail = PathAuthValidator.validateRegistration(
            username = "Student01",
            email = "",
            fullName = "Alex Morgan",
            password = "Password123",
        )
        assertTrue(noEmail is PathResult.Success)
        val noEmailVal = (noEmail as PathResult.Success).value
        assertEquals("Student01", noEmailVal.username)
        assertNull(noEmailVal.recoveryEmail)
        assertEquals("Alex Morgan", noEmailVal.fullName)
        assertEquals("Password123", noEmailVal.password)

        val withEmail = PathAuthValidator.validateRegistration(
            username = "Student02",
            email = "student02@school.edu",
            fullName = "  ",
            password = "Password123",
        )
        assertTrue(withEmail is PathResult.Success)
        val withEmailVal = (withEmail as PathResult.Success).value
        assertEquals("student02@school.edu", withEmailVal.recoveryEmail)
        assertEquals("Student02", withEmailVal.fullName)

        val badEmail = PathAuthValidator.validateRegistration(
            username = "Student03",
            email = "bad-email",
            fullName = "Alex",
            password = "Password123",
        )
        assertTrue(badEmail is PathResult.Error)
        assertFalse((badEmail as PathResult.Error).message.contains("match", ignoreCase = true))
    }

    @Test
    fun buildSignupPayload_mirrorsConfirmPasswordAndOmitsBlankEmail() {
        val gateway = RenderPathGateway("https://example.invalid")

        val withoutEmail = json.parseToJsonElement(
            gateway.buildSignupPayload(
                username = " StudentNoMail ",
                recoveryEmail = "   ",
                fullName = " Alex Morgan ",
                password = "Password123!",
                deviceId = "android-test",
                includeDeviceFields = true,
            )
        ).jsonObject

        assertEquals("StudentNoMail", withoutEmail["username"]?.jsonPrimitive?.contentOrNull)
        assertEquals("Password123!", withoutEmail["password"]?.jsonPrimitive?.contentOrNull)
        assertEquals("Password123!", withoutEmail["confirmPassword"]?.jsonPrimitive?.contentOrNull)
        assertEquals("Alex Morgan", withoutEmail["fullName"]?.jsonPrimitive?.contentOrNull)
        assertEquals("Alex Morgan", withoutEmail["displayName"]?.jsonPrimitive?.contentOrNull)
        assertFalse(withoutEmail.containsKey("recoveryEmail"))
        assertFalse(withoutEmail.containsKey("email"))
        assertEquals("android", withoutEmail["platform"]?.jsonPrimitive?.contentOrNull)

        val withEmail = json.parseToJsonElement(
            gateway.buildSignupPayload(
                username = "StudentWithMail",
                recoveryEmail = " student@school.edu ",
                fullName = "Alex Morgan",
                password = "Password123!",
                includeDeviceFields = false,
            )
        ).jsonObject

        assertEquals("Password123!", withEmail["confirmPassword"]?.jsonPrimitive?.contentOrNull)
        assertEquals("student@school.edu", withEmail["recoveryEmail"]?.jsonPrimitive?.contentOrNull)
        assertFalse(withEmail.containsKey("deviceId"))
        assertFalse(withEmail.containsKey("platform"))
    }

    @Test
    fun registerWithoutEmailAndWithEmail_thenLogin_roundTripAgainstServerContract() = runBlocking {
        val fakeServer = MockPathAuthServer()
        fakeServer.start()
        try {
            val gateway = RenderPathGateway(fakeServer.baseUrl)

            // Scenario A: Register WITHOUT email, then log in
            val validatedNoEmail = PathAuthValidator.validateRegistration(
                username = "NoEmailUser1",
                email = "",
                fullName = "Alex NoEmail",
                password = "Password123!",
            ) as PathResult.Success

            val regNoEmail = gateway.signup(
                username = validatedNoEmail.value.username,
                email = validatedNoEmail.value.recoveryEmail,
                fullName = validatedNoEmail.value.fullName,
                password = validatedNoEmail.value.password,
            )
            assertTrue("Expected Authenticated without email, got $regNoEmail", regNoEmail is RemoteAuthResponse.Authenticated)
            val authedNoEmail = regNoEmail as RemoteAuthResponse.Authenticated
            assertEquals("NoEmailUser1", authedNoEmail.user.username)
            assertEquals("", authedNoEmail.user.email)
            assertFalse(fakeServer.storedUsers["noemailuser1"]!!.hasRecoveryEmail)
            assertFalse(fakeServer.lastRegisterPayload!!.containsKey("recoveryEmail"))
            assertEquals("Password123!", fakeServer.lastRegisterPayload!!["confirmPassword"]?.jsonPrimitive?.contentOrNull)

            val loginNoEmail = gateway.login("noemailuser1", "Password123!")
            assertTrue("Expected login success for account without email, got $loginNoEmail", loginNoEmail is RemoteAuthResponse.Authenticated)

            // Scenario B: Register WITH valid email, then log in
            val validatedWithEmail = PathAuthValidator.validateRegistration(
                username = "WithEmailUser2",
                email = "with.email@school.edu",
                fullName = "Alex WithEmail",
                password = "Password456!",
            ) as PathResult.Success

            val regWithEmail = gateway.signup(
                username = validatedWithEmail.value.username,
                email = validatedWithEmail.value.recoveryEmail,
                fullName = validatedWithEmail.value.fullName,
                password = validatedWithEmail.value.password,
            )
            assertTrue("Expected Authenticated with email, got $regWithEmail", regWithEmail is RemoteAuthResponse.Authenticated)
            assertTrue(fakeServer.storedUsers["withemailuser2"]!!.hasRecoveryEmail)
            assertEquals(
                "with.email@school.edu",
                fakeServer.lastRegisterPayload!!["recoveryEmail"]?.jsonPrimitive?.contentOrNull,
            )

            val loginWithEmail = gateway.login("WithEmailUser2", "Password456!")
            assertTrue("Expected login success for account with email, got $loginWithEmail", loginWithEmail is RemoteAuthResponse.Authenticated)
            assertEquals("WithEmailUser2", (loginWithEmail as RemoteAuthResponse.Authenticated).user.username)

            // Wrong password still rejected
            val badLogin = gateway.login("WithEmailUser2", "WrongPassword")
            assertTrue(badLogin is RemoteAuthResponse.Rejected)
        } finally {
            fakeServer.stop()
        }
    }

    @Test
    fun registerFallbackRoute_stillSendsConfirmPasswordAndOptionalEmail() = runBlocking {
        val fakeServer = MockPathAuthServer(disableMobileRoutes = true)
        fakeServer.start()
        try {
            val gateway = RenderPathGateway(fakeServer.baseUrl)
            val reg = gateway.signup(
                username = "FallbackUser1",
                email = null,
                fullName = "Fallback User",
                password = "Password789!",
            )
            assertTrue("Expected fallback register success, got $reg", reg is RemoteAuthResponse.Authenticated)
            assertEquals("Password789!", fakeServer.lastRegisterPayload!!["confirmPassword"]?.jsonPrimitive?.contentOrNull)
            assertFalse(fakeServer.lastRegisterPayload!!.containsKey("deviceId"))
            assertFalse(fakeServer.lastRegisterPayload!!.containsKey("recoveryEmail"))

            val login = gateway.login("fallbackuser1", "Password789!")
            assertTrue(login is RemoteAuthResponse.Authenticated)
        } finally {
            fakeServer.stop()
        }
    }

    private class MockPathAuthServer(private val disableMobileRoutes: Boolean = false) {
        data class StoredAccount(
            val id: String,
            val username: String,
            val password: String,
            val hasRecoveryEmail: Boolean,
        )

        private val json = Json { ignoreUnknownKeys = true }
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val storedUsers = ConcurrentHashMap<String, StoredAccount>()

        @Volatile
        var lastRegisterPayload: kotlinx.serialization.json.JsonObject? = null

        val baseUrl: String
            get() = "http://127.0.0.1:${server.address.port}"

        fun start() {
            server.createContext("/api/auth/mobile/register") { ex ->
                if (disableMobileRoutes) {
                    sendJson(ex, 404, """{"error":"Cannot POST /api/auth/mobile/register"}""")
                } else {
                    handleRegister(ex)
                }
            }
            server.createContext("/api/auth/register") { ex -> handleRegister(ex) }
            server.createContext("/api/auth/mobile/login") { ex ->
                if (disableMobileRoutes) {
                    sendJson(ex, 404, """{"error":"Cannot POST /api/auth/mobile/login"}""")
                } else {
                    handleLogin(ex)
                }
            }
            server.createContext("/api/auth/login") { ex -> handleLogin(ex) }
            server.start()
        }

        fun stop() = server.stop(0)

        private fun handleRegister(ex: HttpExchange) {
            val body = ex.requestBody.readBytes().toString(StandardCharsets.UTF_8)
            val obj = json.parseToJsonElement(body).jsonObject
            lastRegisterPayload = obj

            val username = obj["username"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val password = obj["password"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val confirmPassword = obj["confirmPassword"]?.jsonPrimitive?.contentOrNull
            val recoveryEmail = obj["recoveryEmail"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()

            if (!Regex("^[a-zA-Z0-9]{3,24}$").matches(username)) {
                sendJson(ex, 400, """{"error":"Invalid username.","field":"username"}""")
                return
            }
            if (password.length < 8) {
                sendJson(ex, 400, """{"error":"Password must be at least 8 characters.","field":"password"}""")
                return
            }
            // Mirrors server/mobileAuth.ts:648 and server.ts:339 exactly
            if (confirmPassword != password) {
                sendJson(ex, 400, """{"error":"Passwords do not match.","field":"confirmPassword"}""")
                return
            }
            if (recoveryEmail.isNotEmpty() && !Regex("^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$").matches(recoveryEmail)) {
                sendJson(ex, 400, """{"error":"Please enter a valid email address or leave it blank.","field":"recoveryEmail"}""")
                return
            }

            val key = username.lowercase()
            if (storedUsers.containsKey(key)) {
                sendJson(ex, 409, """{"error":"Username is already taken."}""")
                return
            }
            val account = StoredAccount(
                id = "usr_${storedUsers.size + 1}",
                username = username,
                password = password,
                hasRecoveryEmail = recoveryEmail.isNotEmpty(),
            )
            storedUsers[key] = account

            sendJson(ex, 201, authResponseJson(account))
        }

        private fun handleLogin(ex: HttpExchange) {
            val body = ex.requestBody.readBytes().toString(StandardCharsets.UTF_8)
            val obj = json.parseToJsonElement(body).jsonObject
            val username = obj["username"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val password = obj["password"]?.jsonPrimitive?.contentOrNull.orEmpty()

            val account = storedUsers[username.lowercase()]
            if (account == null || account.password != password) {
                sendJson(ex, 401, """{"error":"Invalid username or password."}""")
                return
            }
            sendJson(ex, 200, authResponseJson(account))
        }

        private fun authResponseJson(account: StoredAccount): String = buildJsonObject {
            put("accessToken", "tok_${account.id}")
            put("refreshToken", "ref_${account.id}")
            put("user", buildJsonObject {
                put("id", account.id)
                put("username", account.username)
                // Mirrors server/db.ts toPublicUser(): returns displayName & hasRecoveryEmail, no email
                put("displayName", account.username)
                put("hasRecoveryEmail", account.hasRecoveryEmail)
                put("onboardingCompleted", false)
            })
        }.toString()

        private fun sendJson(ex: HttpExchange, code: Int, body: String) {
            val bytes = body.toByteArray(StandardCharsets.UTF_8)
            ex.responseHeaders.add("Content-Type", "application/json; charset=utf-8")
            ex.sendResponseHeaders(code, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
    }
}
