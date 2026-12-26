package com.path.app.data.local

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.util.UUID

/**
 * Credential-free durable mutation record persisted in path_sync_outbox_v1.json.
 * Replayed idempotently with exponential backoff whenever connectivity returns.
 */
@Serializable
data class PendingCloudMutation(
    val id: String = "mut_${UUID.randomUUID().toString().take(8)}",
    val ownerUid: String,
    val entityType: String,
    val entityId: String,
    val action: String,
    val payloadJson: String = "{}",
    val attempts: Int = 0,
    val nextRetryAtMs: Long = 0L,
    val permanentFailure: Boolean = false,
    val lastError: String? = null,
    val createdAtMs: Long = System.currentTimeMillis(),
) {
    val dedupKey: String get() = "$ownerUid:$entityType:$entityId:$action"
}

enum class MutationReplayOutcome {
    SUCCESS,
    RETRYABLE_FAILURE,
    PERMANENT_FAILURE,
}

data class OutboxFlushReport(
    val succeeded: Int,
    val retried: Int,
    val permanentFailures: Int,
    val remaining: Int,
)

class PathSyncOutbox(
    private val rootDir: File,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    private val mutex = Mutex()
    private val flushMutex = Mutex()
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val outboxFile: File get() = File(rootDir, "path_sync_outbox_v1.json")

    @Volatile
    private var cached: List<PendingCloudMutation>? = null

    suspend fun listPending(ownerUid: String? = null): List<PendingCloudMutation> = mutex.withLock {
        val all = loadUnlocked()
        if (ownerUid == null) all else all.filter { it.ownerUid == ownerUid }
    }

    suspend fun pendingCount(ownerUid: String? = null): Int =
        listPending(ownerUid).count { !it.permanentFailure }

    /**
     * Enqueues or deduplicates a mutation atomically on disk.
     * Rapid updates to the same entity+action collapse into the newest payload.
     */
    suspend fun enqueue(
        ownerUid: String,
        entityType: String,
        entityId: String,
        action: String,
        payloadJson: String = "{}",
        lastError: String? = null,
        permanentFailure: Boolean = false,
    ): PendingCloudMutation = mutex.withLock {
        val now = clockMs()
        val rec = PendingCloudMutation(
            ownerUid = ownerUid,
            entityType = entityType,
            entityId = entityId,
            action = action,
            payloadJson = payloadJson,
            attempts = if (permanentFailure) 1 else 0,
            nextRetryAtMs = now + BACKOFF_MS.first(),
            permanentFailure = permanentFailure,
            lastError = lastError,
            createdAtMs = now,
        )
        val existing = loadUnlocked().filterNot { it.dedupKey == rec.dedupKey }
        val next = (existing + rec).takeLast(MAX_OUTBOX_ITEMS)
        saveUnlocked(next)
        rec
    }

    suspend fun removeForOwner(ownerUid: String) = mutex.withLock {
        val remaining = loadUnlocked().filterNot { it.ownerUid == ownerUid }
        saveUnlocked(remaining)
    }

    suspend fun removeMatching(predicate: (PendingCloudMutation) -> Boolean): List<PendingCloudMutation> =
        mutex.withLock {
            val all = loadUnlocked()
            val removed = all.filter(predicate)
            if (removed.isNotEmpty()) {
                saveUnlocked(all.filterNot(predicate))
            }
            removed
        }

    suspend fun clearAll() = mutex.withLock {
        saveUnlocked(emptyList())
    }

    /**
     * Single-flight replay of due mutations for [ownerUid].
     * Stops immediately on offline/retryable failures to avoid wasting free Spark quota.
     */
    suspend fun flush(
        ownerUid: String,
        force: Boolean = false,
        executor: suspend (PendingCloudMutation) -> MutationReplayOutcome,
    ): OutboxFlushReport = flushMutex.withLock {
        val now = clockMs()
        val due = mutex.withLock {
            loadUnlocked().filter {
                it.ownerUid == ownerUid && !it.permanentFailure && (force || it.nextRetryAtMs <= now)
            }
        }
        var succeeded = 0
        var retried = 0
        var permanent = 0

        for (item in due) {
            when (executor(item)) {
                MutationReplayOutcome.SUCCESS -> {
                    succeeded++
                    mutex.withLock {
                        saveUnlocked(loadUnlocked().filterNot { it.id == item.id })
                    }
                }
                MutationReplayOutcome.PERMANENT_FAILURE -> {
                    permanent++
                    mutex.withLock {
                        saveUnlocked(
                            loadUnlocked().map {
                                if (it.id == item.id) it.copy(permanentFailure = true, attempts = it.attempts + 1) else it
                            },
                        )
                    }
                }
                MutationReplayOutcome.RETRYABLE_FAILURE -> {
                    retried++
                    val nextAttempts = item.attempts + 1
                    val delayMs = BACKOFF_MS.getOrElse(nextAttempts.coerceAtMost(BACKOFF_MS.lastIndex)) { BACKOFF_MS.last() }
                    mutex.withLock {
                        saveUnlocked(
                            loadUnlocked().map {
                                if (it.id == item.id) it.copy(attempts = nextAttempts, nextRetryAtMs = clockMs() + delayMs) else it
                            },
                        )
                    }
                    // Break on transient failure so offline periods don't burn retry quota.
                    break
                }
            }
        }

        val remaining = mutex.withLock { loadUnlocked().count { it.ownerUid == ownerUid && !it.permanentFailure } }
        OutboxFlushReport(succeeded = succeeded, retried = retried, permanentFailures = permanent, remaining = remaining)
    }

    private suspend fun loadUnlocked(): List<PendingCloudMutation> = withContext(Dispatchers.IO) {
        cached?.let { return@withContext it }
        if (!outboxFile.exists()) {
            cached = emptyList()
            return@withContext emptyList()
        }
        val parsed = runCatching {
            json.decodeFromString<List<PendingCloudMutation>>(outboxFile.readText(Charsets.UTF_8))
        }.getOrDefault(emptyList())
        cached = parsed
        parsed
    }

    private suspend fun saveUnlocked(items: List<PendingCloudMutation>) = withContext(Dispatchers.IO) {
        rootDir.mkdirs()
        cached = items
        val tmp = File(rootDir, "path_sync_outbox_v1.json.tmp")
        val encoded = json.encodeToString(items)
        tmp.writeText(encoded, Charsets.UTF_8)
        if (!tmp.renameTo(outboxFile)) {
            outboxFile.writeText(encoded, Charsets.UTF_8)
            tmp.delete()
        }
    }

    companion object {
        private const val MAX_OUTBOX_ITEMS = 500
        private val BACKOFF_MS = longArrayOf(5_000L, 15_000L, 45_000L, 120_000L, 300_000L)
    }
}
