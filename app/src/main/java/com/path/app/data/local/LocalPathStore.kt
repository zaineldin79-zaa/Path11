package com.path.app.data.local

import android.content.Context
import com.path.app.domain.model.BackupRecord
import com.path.app.domain.model.PathAppSnapshot
import com.path.app.domain.model.PathConstants
import com.path.app.domain.model.PathLockState
import com.path.app.domain.repository.PathResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/**
 * Atomic on-device JSON store preserving all 66 PATH entities across restarts and offline sessions,
 * plus SHA-256 verified backup creation, integrity verification, and safe restore.
 */
class LocalPathStore internal constructor(private val rootDir: File) {

    constructor(context: Context) : this(context.filesDir)

    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        prettyPrint = false
    }

    internal val storageRoot: File get() = rootDir
    private val stateFile: File get() = File(rootDir, "path_state_v1.json")
    private val backupDir: File get() = File(rootDir, "backups").apply { mkdirs() }

    suspend fun load(): PathAppSnapshot = withContext(Dispatchers.IO) {
        if (!stateFile.exists()) {
            return@withContext defaultSnapshot()
        }
        runCatching {
            val raw = stateFile.readText(Charsets.UTF_8)
            val loaded = json.decodeFromString<PathAppSnapshot>(raw)
            if (loaded.pathLock.configs.isEmpty()) {
                loaded.copy(pathLock = loaded.pathLock.copy(configs = PathConstants.defaultLockConfigs()))
            } else {
                loaded
            }
        }.getOrElse { err ->
            runCatching {
                android.util.Log.w("LocalPathStore", "Failed to decode local snapshot: ${err.javaClass.simpleName}: ${err.message}")
            }
            defaultSnapshot()
        }
    }

    suspend fun save(snapshot: PathAppSnapshot) = withContext(Dispatchers.IO) {
        rootDir.mkdirs()
        val encoded = json.encodeToString(snapshot).toByteArray(Charsets.UTF_8)
        val tmp = File(rootDir, "path_state_v1.json.${Thread.currentThread().id}.${System.nanoTime()}.tmp")
        try {
            java.io.FileOutputStream(tmp).use { fos ->
                fos.write(encoded)
                fos.flush()
                fos.fd.sync()
            }
            if (!tmp.renameTo(stateFile)) {
                java.io.FileOutputStream(stateFile).use { fos ->
                    fos.write(encoded)
                    fos.flush()
                    fos.fd.sync()
                }
            }
        } finally {
            if (tmp.exists()) tmp.delete()
        }
    }

    /**
     * Clears only the legacy plaintext `sessionToken` field from path_state_v1.json
     * after encrypted Keystore migration has been written, read back, and verified.
     * Leaves all other user records intact.
     */
    suspend fun stripLegacySessionToken(): Boolean = withContext(Dispatchers.IO) {
        if (!stateFile.exists()) return@withContext true
        runCatching {
            val loaded = load()
            if (loaded.sessionToken != null) {
                save(loaded.copy(sessionToken = null))
            }
            true
        }.getOrDefault(false)
    }

    suspend fun createBackupFile(snapshot: PathAppSnapshot): BackupRecord = withContext(Dispatchers.IO) {
        val id = "bak_${UUID.randomUUID().toString().take(8)}"
        val fileName = "path_backup_$id.json"
        // Never persist live credentials inside exported/archived backup files
        val sanitized = snapshot.copy(sessionToken = null)
        val bytes = json.encodeToString(sanitized).toByteArray(Charsets.UTF_8)
        val target = File(backupDir, fileName)
        target.writeBytes(bytes)
        val digest = sha256Hex(bytes)
        val count = countEntities(snapshot)
        BackupRecord(
            id = id,
            fileName = fileName,
            sha256 = digest,
            sizeBytes = bytes.size.toLong(),
            itemCount = count,
            createdAt = System.currentTimeMillis(),
        )
    }

    suspend fun verifyBackupFile(record: BackupRecord): PathResult<Boolean> = withContext(Dispatchers.IO) {
        val target = safeBackupFile(record.fileName) ?: return@withContext PathResult.Error("Invalid backup path.")
        if (!target.exists()) return@withContext PathResult.Error("Backup file not found on device.")
        runCatching {
            val actual = sha256Hex(target.readBytes())
            val ok = actual.equals(record.sha256, ignoreCase = true)
            if (ok) PathResult.Success(true) else PathResult.Error("SHA-256 mismatch — backup file may be corrupted.")
        }.getOrElse { PathResult.Error(it.message ?: "Verification failed.") }
    }

    suspend fun restoreBackupFile(
        record: BackupRecord,
        preserveCurrentSession: PathAppSnapshot,
    ): PathResult<PathAppSnapshot> = withContext(Dispatchers.IO) {
        val target = safeBackupFile(record.fileName) ?: return@withContext PathResult.Error("Invalid backup path.")
        if (!target.exists()) return@withContext PathResult.Error("Backup file not found on device.")
        runCatching {
            val bytes = target.readBytes()
            val actual = sha256Hex(bytes)
            if (!actual.equals(record.sha256, ignoreCase = true)) {
                return@runCatching PathResult.Error("Cannot restore: SHA-256 checksum failed.")
            }
            val parsed = json.decodeFromString<PathAppSnapshot>(bytes.toString(Charsets.UTF_8))
            val restored = parsed.copy(
                sessionToken = preserveCurrentSession.sessionToken,
                backups = preserveCurrentSession.backups,
                pathLock = if (parsed.pathLock.configs.isEmpty()) {
                    parsed.pathLock.copy(configs = PathConstants.defaultLockConfigs())
                } else parsed.pathLock,
            )
            save(restored)
            PathResult.Success(restored)
        }.getOrElse { PathResult.Error(it.message ?: "Restore failed.") }
    }

    fun countEntities(s: PathAppSnapshot): Int =
        s.tasks.size + s.focusSessions.size + s.studyPlans.size + s.classrooms.size +
            s.pointLedger.size + s.friends.size + s.groups.size + s.challenges.size +
            s.smartMarkAssignments.size + s.questionBank.size + s.revisionRecommendations.size +
            s.parentLinks.size + s.parentInvitations.size + s.parentLowMarkAlerts.size +
            s.notifications.size + s.voltMessages.size + s.examSubmissions.size +
            s.smartMarkFiles.size + s.smartMarkScanOriginals.size + s.parentWeeklyReports.size +
            s.classroomRankEvents.size + s.studentPointAudit.size + s.firstSubmissionBonuses.size

    private fun safeBackupFile(fileName: String): File? {
        if (fileName.contains("..") || fileName.contains('/') || fileName.contains('\\')) return null
        return File(backupDir, fileName)
    }

    companion object {
        fun sha256Hex(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }

    private fun defaultSnapshot(): PathAppSnapshot = PathAppSnapshot(
        achievements = PathConstants.DEFAULT_ACHIEVEMENTS,
        pathLock = PathLockState(configs = PathConstants.defaultLockConfigs()),
    )
}
