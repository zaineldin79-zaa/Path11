package com.path.app

import com.path.app.data.remote.RemoteAuthResponse
import com.path.app.data.remote.RenderPathGateway
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.UserProfile
import com.path.app.domain.model.UserRole
import com.path.app.ui.state.AppScreen
import com.path.app.ui.state.PathViewModel
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap

class OnboardingPersistenceTest {

    @Test
    fun studentRegister_completeAllSixOnboardingSteps_logout_login_restoresProfileAndSkipsOnboarding() = runBlocking {
        val server = MockPathOnboardingServer()
        server.start()
        try {
            val gateway = RenderPathGateway(server.baseUrl)

            // 1. Register new student account
            val reg = gateway.signup(
                username = "PersistStudent1",
                email = null,
                fullName = "Sara Student",
                password = "Password123!",
            ) as RemoteAuthResponse.Authenticated
            val originalId = reg.user.id
            val regToken = reg.token!!
            assertFalse(reg.user.onboardingCompleted)
            assertEquals("language", reg.user.personalizationStep)
            assertEquals(AppScreen.ONBOARDING_LANGUAGE, PathViewModel.resolvePostAuthScreen(reg.user))

            // 2. Complete all 6 onboarding steps online
            val s1 = gateway.updateOnboardingLanguage(regToken, AppLanguage.AR) as RemoteAuthResponse.Authenticated
            assertEquals("q1", s1.user.personalizationStep)
            assertEquals(AppLanguage.AR, s1.user.language)

            val s2 = gateway.updateUserRole(regToken, UserRole.STUDENT) as RemoteAuthResponse.Authenticated
            assertEquals("q3", s2.user.personalizationStep)
            assertEquals(UserRole.STUDENT, s2.user.role)

            val s3 = gateway.updateGoals(regToken, listOf("focus_concentration", "time_management")) as RemoteAuthResponse.Authenticated
            assertEquals(listOf("focus_concentration", "time_management"), s3.user.goals)

            val s4 = gateway.updateDiscoverySource(regToken, "teacher_school") as RemoteAuthResponse.Authenticated
            assertEquals("q4", s4.user.personalizationStep)
            assertEquals("school_work", server.usersByKey["persiststudent1"]!!.discoverySource)
            assertEquals("teacher_school", s4.user.discoverySource)

            val s5 = gateway.updateScreenTimeEstimate(regToken, 240) as RemoteAuthResponse.Authenticated
            assertEquals("screen_time_intro", s5.user.personalizationStep)
            assertEquals(240, s5.user.screenTimeGuessMinutes)

            val s6 = gateway.updateScreenTimeResult(
                sessionToken = regToken,
                permissionStatus = "granted",
                actualMinutes = 185,
                period = "Previous 7 days",
                complete = true,
            ) as RemoteAuthResponse.Authenticated
            assertEquals("complete", s6.user.personalizationStep)
            assertTrue(s6.user.onboardingCompleted)
            assertEquals(185, s6.user.actualDailyScreenMinutes)

            // 3. Logout
            gateway.logout(regToken)

            // 4. Log back in with same credentials
            val relogin = gateway.login("PersistStudent1", "Password123!") as RemoteAuthResponse.Authenticated
            assertEquals(originalId, relogin.user.id)
            assertEquals(1, server.usersByKey.size)
            assertTrue(relogin.user.onboardingCompleted)
            assertEquals("complete", relogin.user.personalizationStep)
            assertEquals(AppLanguage.AR, relogin.user.language)
            assertEquals(UserRole.STUDENT, relogin.user.role)
            assertEquals(listOf("focus_concentration", "time_management"), relogin.user.goals)
            assertEquals("teacher_school", relogin.user.discoverySource)
            assertEquals(240, relogin.user.screenTimeGuessMinutes)
            assertEquals(185, relogin.user.actualDailyScreenMinutes)
            assertEquals("granted", relogin.user.screenTimePermissionStatus)
            assertEquals("Previous 7 days", relogin.user.screenTimePeriod)
            assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(relogin.user))

            // 5. GET /api/auth/me returns identical existing account
            val me = gateway.fetchCurrentUser(relogin.token!!) as RemoteAuthResponse.Authenticated
            assertEquals(originalId, me.user.id)
            assertTrue(me.user.onboardingCompleted)
        } finally {
            server.stop()
        }
    }

    @Test
    fun teacherDiscovery_autoCompletesOnServer_andLoginSkipsOnboarding() = runBlocking {
        val server = MockPathOnboardingServer()
        server.start()
        try {
            val gateway = RenderPathGateway(server.baseUrl)
            val reg = gateway.signup("TeacherOne1", "teacher@school.edu", "Ms. Teacher", "Password123!") as RemoteAuthResponse.Authenticated
            val token = reg.token!!

            gateway.updateOnboardingLanguage(token, AppLanguage.FR)
            gateway.updateUserRole(token, UserRole.TEACHER)
            val afterDiscovery = gateway.updateDiscoverySource(token, "friend") as RemoteAuthResponse.Authenticated

            assertEquals("friend_family", server.usersByKey["teacherone1"]!!.discoverySource)
            assertEquals("complete", afterDiscovery.user.personalizationStep)
            assertTrue(afterDiscovery.user.onboardingCompleted)

            // Role change after setup is complete must be rejected (403)
            val roleChange = gateway.updateUserRole(token, UserRole.STUDENT)
            assertTrue(roleChange is RemoteAuthResponse.Rejected)

            // Logout & re-login returns same ID and skips onboarding
            gateway.logout(token)
            val relogin = gateway.login("teacherone1", "Password123!") as RemoteAuthResponse.Authenticated
            assertEquals(reg.user.id, relogin.user.id)
            assertEquals(AppLanguage.FR, relogin.user.language)
            assertEquals(UserRole.TEACHER, relogin.user.role)
            assertEquals("friend", relogin.user.discoverySource)
            assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(relogin.user))
        } finally {
            server.stop()
        }
    }

    @Test
    fun partiallyCompletedOnboarding_resumesAtExactServerStep() = runBlocking {
        val server = MockPathOnboardingServer()
        server.start()
        try {
            val gateway = RenderPathGateway(server.baseUrl)
            val reg = gateway.signup("PartialUser1", null, "Partial User", "Password123!") as RemoteAuthResponse.Authenticated
            val token = reg.token!!

            // After language only -> q1 (role)
            gateway.updateOnboardingLanguage(token, AppLanguage.EN)
            val loginAtQ1 = gateway.login("PartialUser1", "Password123!") as RemoteAuthResponse.Authenticated
            assertEquals("q1", loginAtQ1.user.personalizationStep)
            assertEquals(AppScreen.ONBOARDING_ROLE, PathViewModel.resolvePostAuthScreen(loginAtQ1.user))

            // After role -> q3 (discovery)
            gateway.updateUserRole(token, UserRole.STUDENT)
            val loginAtQ3 = gateway.login("PartialUser1", "Password123!") as RemoteAuthResponse.Authenticated
            assertEquals("q3", loginAtQ3.user.personalizationStep)
            assertEquals(AppScreen.ONBOARDING_DISCOVERY, PathViewModel.resolvePostAuthScreen(loginAtQ3.user))

            // After discovery -> q4 (screen time intro)
            gateway.updateDiscoverySource(token, "search")
            assertEquals("search_engine", server.usersByKey["partialuser1"]!!.discoverySource)
            val loginAtQ4 = gateway.login("PartialUser1", "Password123!") as RemoteAuthResponse.Authenticated
            assertEquals("q4", loginAtQ4.user.personalizationStep)
            assertEquals("search", loginAtQ4.user.discoverySource)
            assertEquals(AppScreen.ONBOARDING_SCREEN_TIME_INTRO, PathViewModel.resolvePostAuthScreen(loginAtQ4.user))

            // After estimate -> screen_time_intro (reveal screen)
            gateway.updateScreenTimeEstimate(token, 180)
            val loginAtReveal = gateway.login("PartialUser1", "Password123!") as RemoteAuthResponse.Authenticated
            assertEquals("screen_time_intro", loginAtReveal.user.personalizationStep)
            assertEquals(AppScreen.ONBOARDING_SCREEN_TIME_REVEAL, PathViewModel.resolvePostAuthScreen(loginAtReveal.user))
        } finally {
            server.stop()
        }
    }

    @Test
    fun offlineBehavior_unreachableServerReturnsUnreachableWithoutCrashing() = runBlocking {
        // Reserve and immediately close a local port so requests deterministically fail to connect
        val closedServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val deadPort = closedServer.address.port
        closedServer.stop(0)

        val offlineGateway = RenderPathGateway("http://127.0.0.1:$deadPort")
        assertFalse(offlineGateway.healthCheck())
        assertTrue(offlineGateway.fetchCurrentUser("tok_any") is RemoteAuthResponse.Unreachable)
        assertTrue(offlineGateway.updateOnboardingLanguage("tok_any", AppLanguage.EN) is RemoteAuthResponse.Unreachable)
        assertTrue(offlineGateway.updateUserRole("tok_any", UserRole.STUDENT) is RemoteAuthResponse.Unreachable)
        assertTrue(offlineGateway.updateGoals("tok_any", listOf("better_habits")) is RemoteAuthResponse.Unreachable)
        assertTrue(offlineGateway.updateDiscoverySource("tok_any", "friend") is RemoteAuthResponse.Unreachable)
        assertTrue(offlineGateway.updateScreenTimeEstimate("tok_any", 120) is RemoteAuthResponse.Unreachable)
        assertTrue(offlineGateway.updateScreenTimeResult("tok_any", "not_requested", null, null, true) is RemoteAuthResponse.Unreachable)
    }

    @Test
    fun contractMappers_normalizeDiscoverySourceEstimateAndPermissionStatus() {
        assertEquals("friend_family", RenderPathGateway.toServerDiscoverySource("friend"))
        assertEquals("school_work", RenderPathGateway.toServerDiscoverySource("teacher_school"))
        assertEquals("search_engine", RenderPathGateway.toServerDiscoverySource("search"))
        assertEquals("tiktok", RenderPathGateway.toServerDiscoverySource("tiktok"))
        assertEquals("other", RenderPathGateway.toServerDiscoverySource("unknown_source"))

        assertEquals("friend", RenderPathGateway.fromServerDiscoverySource("friend_family"))
        assertEquals("teacher_school", RenderPathGateway.fromServerDiscoverySource("school_work"))
        assertEquals("search", RenderPathGateway.fromServerDiscoverySource("search_engine"))
        assertNull(RenderPathGateway.fromServerDiscoverySource("  "))

        assertEquals(0, RenderPathGateway.normalizeScreenTimeEstimate(-30))
        assertEquals(180, RenderPathGateway.normalizeScreenTimeEstimate(170))
        assertEquals(1440, RenderPathGateway.normalizeScreenTimeEstimate(2000))

        // Never sends "not_requested" to server
        assertEquals("skipped", RenderPathGateway.normalizePermissionStatus("not_requested", null))
        assertEquals("skipped", RenderPathGateway.normalizePermissionStatus("granted", null))
        assertEquals("granted", RenderPathGateway.normalizePermissionStatus("granted", 145))
        assertEquals("denied", RenderPathGateway.normalizePermissionStatus("denied", null))
        assertEquals("unavailable", RenderPathGateway.normalizePermissionStatus("unavailable", null))
    }

    @Test
    fun resolvePostAuthScreen_handlesLegacyOrExistingCompleteAndIncompleteProfiles() {
        val complete = UserProfile(
            id = "u1",
            username = "legacy",
            role = UserRole.PARENT,
            language = AppLanguage.EN,
            personalizationStep = "complete",
            onboardingCompleted = true,
        )
        assertEquals(AppScreen.MAIN_SHELL, PathViewModel.resolvePostAuthScreen(complete))

        val stepQ2 = UserProfile(
            id = "u2",
            username = "mid",
            role = UserRole.STUDENT,
            language = AppLanguage.AR,
            personalizationStep = "q2",
            onboardingCompleted = false,
        )
        assertEquals(AppScreen.ONBOARDING_GOALS, PathViewModel.resolvePostAuthScreen(stepQ2))
        assertEquals(AppScreen.WELCOME, PathViewModel.resolvePostAuthScreen(null))
    }

    private class MockPathOnboardingServer {
        data class Account(
            val id: String,
            val username: String,
            val password: String,
            var language: String? = null,
            var userType: String? = null,
            var goals: List<String> = emptyList(),
            var discoverySource: String? = null,
            var estimatedMinutes: Int? = null,
            var actualMinutes: Int? = null,
            var period: String? = null,
            var permissionStatus: String = "not_requested",
            var personalizationStep: String = "language",
        )

        private val validDiscovery = setOf(
            "friend_family", "instagram", "tiktok", "youtube", "facebook",
            "search_engine", "school_work", "app_store", "online_ad",
            "influencer", "website_article", "other", "skipped",
        )
        private val validGoals = setOf(
            "reduce_scrolling", "study_teaching_productivity", "focus_concentration",
            "better_habits", "time_management", "all",
        )
        private val stepRank = mapOf(
            "language" to 1, "q1" to 2, "q2" to 3, "q3" to 4,
            "q4" to 5, "screen_time_intro" to 6, "complete" to 7,
        )

        private val json = Json { ignoreUnknownKeys = true }
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val usersByKey = ConcurrentHashMap<String, Account>()
        private val tokens = ConcurrentHashMap<String, Account>()

        val baseUrl: String get() = "http://127.0.0.1:${server.address.port}"

        fun start() {
            server.createContext("/api/health") { ex -> sendJson(ex, 200, """{"ok":true}""") }
            server.createContext("/api/auth/mobile/register") { ex -> handleRegister(ex) }
            server.createContext("/api/auth/mobile/login") { ex -> handleLogin(ex) }
            server.createContext("/api/auth/mobile/logout") { ex ->
                bearer(ex)?.let { tokens.remove(it) }
                sendJson(ex, 200, """{"ok":true}""")
            }
            server.createContext("/api/auth/me") { ex ->
                val acc = requireAuth(ex) ?: return@createContext
                sendJson(ex, 200, buildJsonObject { put("user", publicUser(acc)) }.toString())
            }
            server.createContext("/api/account/personalization/language") { ex ->
                val acc = requireAuth(ex) ?: return@createContext
                val body = parseBody(ex)
                val lang = body["language"]?.jsonPrimitive?.contentOrNull
                if (lang !in setOf("en", "ar", "fr")) {
                    sendJson(ex, 400, """{"error":"Invalid language"}"""); return@createContext
                }
                acc.language = lang
                acc.personalizationStep = advance(acc.personalizationStep, if (acc.userType != null) "q3" else "q1")
                sendJson(ex, 200, buildJsonObject { put("user", publicUser(acc)); put("language", lang!!) }.toString())
            }
            server.createContext("/api/account/user-type") { ex ->
                val acc = requireAuth(ex) ?: return@createContext
                if (acc.personalizationStep == "complete") {
                    sendJson(ex, 403, """{"error":"Account role cannot be changed after setup is complete."}"""); return@createContext
                }
                val body = parseBody(ex)
                val role = body["userType"]?.jsonPrimitive?.contentOrNull
                if (role !in setOf("student", "teacher", "parent")) {
                    sendJson(ex, 400, """{"error":"Invalid role"}"""); return@createContext
                }
                acc.userType = role
                acc.personalizationStep = advance(acc.personalizationStep, "q3")
                sendJson(ex, 200, buildJsonObject { put("user", publicUser(acc)) }.toString())
            }
            server.createContext("/api/account/personalization/goals") { ex ->
                val acc = requireAuth(ex) ?: return@createContext
                val body = parseBody(ex)
                val goals = body["goals"]?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty()
                if (goals.isEmpty() || goals.any { it !in validGoals }) {
                    sendJson(ex, 400, """{"error":"Invalid goals"}"""); return@createContext
                }
                acc.goals = goals
                acc.personalizationStep = advance(acc.personalizationStep, "q3")
                sendJson(ex, 200, buildJsonObject { put("user", publicUser(acc)) }.toString())
            }
            server.createContext("/api/account/personalization/discovery-source") { ex ->
                val acc = requireAuth(ex) ?: return@createContext
                val body = parseBody(ex)
                val src = body["discoverySource"]?.jsonPrimitive?.contentOrNull
                if (src == null || src !in validDiscovery) {
                    sendJson(ex, 400, """{"error":"Please choose a valid option or skip."}"""); return@createContext
                }
                acc.discoverySource = src
                val target = if (acc.userType == "student") "q4" else "complete"
                acc.personalizationStep = advance(acc.personalizationStep, target)
                sendJson(ex, 200, buildJsonObject { put("user", publicUser(acc)) }.toString())
            }
            server.createContext("/api/account/personalization/estimate") { ex ->
                val acc = requireAuth(ex) ?: return@createContext
                val body = parseBody(ex)
                val mins = body["estimatedScreenTimeMinutes"]?.jsonPrimitive?.intOrNull
                if (mins == null || mins < 0 || mins > 1440 || mins % 30 != 0) {
                    sendJson(ex, 400, """{"error":"Invalid estimate"}"""); return@createContext
                }
                acc.estimatedMinutes = mins
                acc.personalizationStep = advance(acc.personalizationStep, "screen_time_intro")
                sendJson(ex, 200, buildJsonObject { put("user", publicUser(acc)) }.toString())
            }
            server.createContext("/api/account/personalization/screen-time") { ex ->
                val acc = requireAuth(ex) ?: return@createContext
                val body = parseBody(ex)
                val status = body["permissionStatus"]?.jsonPrimitive?.contentOrNull
                if (status !in setOf("granted", "denied", "unavailable", "skipped")) {
                    sendJson(ex, 400, """{"error":"Invalid screen-time permission status."}"""); return@createContext
                }
                acc.permissionStatus = status!!
                if (status == "granted") {
                    body["actualScreenTimeMinutes"]?.jsonPrimitive?.intOrNull?.let { acc.actualMinutes = it }
                    body["period"]?.jsonPrimitive?.contentOrNull?.let { acc.period = it }
                }
                if (body["complete"]?.jsonPrimitive?.booleanOrNull == true) {
                    acc.personalizationStep = "complete"
                }
                sendJson(ex, 200, buildJsonObject { put("user", publicUser(acc)) }.toString())
            }
            server.start()
        }

        fun stop() = server.stop(0)

        private fun handleRegister(ex: HttpExchange) {
            val body = parseBody(ex)
            val username = body["username"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val password = body["password"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val confirm = body["confirmPassword"]?.jsonPrimitive?.contentOrNull
            if (confirm != password) {
                sendJson(ex, 400, """{"error":"Passwords do not match."}"""); return
            }
            val key = username.lowercase()
            if (usersByKey.containsKey(key)) {
                sendJson(ex, 409, """{"error":"Username is already taken."}"""); return
            }
            val acc = Account(id = "usr_${usersByKey.size + 1}", username = username, password = password)
            usersByKey[key] = acc
            val tok = "tok_${acc.id}_${tokens.size + 1}"
            tokens[tok] = acc
            sendJson(ex, 201, authJson(acc, tok))
        }

        private fun handleLogin(ex: HttpExchange) {
            val body = parseBody(ex)
            val username = body["username"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val password = body["password"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val acc = usersByKey[username.lowercase()]
            if (acc == null || acc.password != password) {
                sendJson(ex, 401, """{"error":"Invalid username or password."}"""); return
            }
            val tok = "tok_${acc.id}_${tokens.size + 1}"
            tokens[tok] = acc
            sendJson(ex, 200, authJson(acc, tok))
        }

        private fun requireAuth(ex: HttpExchange): Account? {
            val tok = bearer(ex)
            val acc = tok?.let { tokens[it] }
            if (acc == null) {
                sendJson(ex, 401, """{"error":"Please sign in."}""")
                return null
            }
            return acc
        }

        private fun bearer(ex: HttpExchange): String? =
            ex.requestHeaders.getFirst("Authorization")?.removePrefix("Bearer ")?.trim()?.takeIf { it.isNotEmpty() }

        private fun advance(curr: String, next: String): String =
            if ((stepRank[next] ?: 0) > (stepRank[curr] ?: 0)) next else curr

        private fun parseBody(ex: HttpExchange) =
            json.parseToJsonElement(ex.requestBody.readBytes().toString(StandardCharsets.UTF_8)).jsonObject

        private fun authJson(acc: Account, token: String) = buildJsonObject {
            put("accessToken", token)
            put("refreshToken", "ref_$token")
            put("user", publicUser(acc))
        }.toString()

        private fun publicUser(acc: Account) = buildJsonObject {
            put("id", acc.id)
            put("username", acc.username)
            put("displayName", acc.username)
            put("hasRecoveryEmail", false)
            acc.userType?.let { put("userType", it) }
            putJsonArray("personalGoals") { acc.goals.forEach { add(it) } }
            acc.discoverySource?.let { put("discoverySource", it) }
            acc.estimatedMinutes?.let { put("estimatedScreenTimeMinutes", it) }
            acc.actualMinutes?.let { put("actualScreenTimeMinutes", it) }
            acc.period?.let { put("screenTimePeriod", it) }
            put("screenTimePermissionStatus", acc.permissionStatus)
            put("personalizationStep", acc.personalizationStep)
            acc.language?.let { put("language", it) }
        }

        private fun sendJson(ex: HttpExchange, code: Int, body: String) {
            val bytes = body.toByteArray(StandardCharsets.UTF_8)
            ex.responseHeaders.add("Content-Type", "application/json; charset=utf-8")
            ex.sendResponseHeaders(code, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
    }
}
