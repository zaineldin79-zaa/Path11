package com.path.app.data.android

import android.content.Context
import android.media.AudioManager
import android.media.ToneGenerator
import com.path.app.domain.model.UserSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/**
 * Lightweight, dependency-free synthesized chime engine for PATH feedback cues:
 * - Task completion spark
 * - 100% Daily Charge surge
 * - Achievement unlock chime
 * - Focus timer completion
 * - Classroom rank overtake celebration
 * Always honors device mute/vibrate mode and user sound preferences.
 */
class PathSoundEngine(private val context: Context) {

    private fun isDeviceAudible(): Boolean {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
        return am.ringerMode == AudioManager.RINGER_MODE_NORMAL
    }

    suspend fun playTaskSpark(settings: UserSettings) {
        if (!settings.soundEffectsEnabled || !isDeviceAudible()) return
        playSequence(listOf(ToneGenerator.TONE_PROP_BEEP to 75))
    }

    suspend fun playFullChargeSurge(settings: UserSettings) {
        if (!settings.soundEffectsEnabled || !isDeviceAudible()) return
        playSequence(
            listOf(
                ToneGenerator.TONE_PROP_BEEP to 90,
                ToneGenerator.TONE_PROP_BEEP2 to 110,
                ToneGenerator.TONE_PROP_ACK to 160,
            )
        )
    }

    suspend fun playAchievementChime(settings: UserSettings) {
        if (!settings.soundEffectsEnabled || !settings.achievementSoundEnabled || !isDeviceAudible()) return
        playSequence(
            listOf(
                ToneGenerator.TONE_PROP_BEEP2 to 110,
                ToneGenerator.TONE_PROP_ACK to 180,
            )
        )
    }

    suspend fun playFocusComplete(settings: UserSettings) {
        if (!settings.soundEffectsEnabled || !settings.focusSoundEnabled || !isDeviceAudible()) return
        playSequence(
            listOf(
                ToneGenerator.TONE_SUP_PIP to 130,
                ToneGenerator.TONE_PROP_ACK to 220,
            )
        )
    }

    suspend fun playRankOvertake(settings: UserSettings) {
        if (!settings.soundEffectsEnabled || !settings.achievementSoundEnabled || !isDeviceAudible()) return
        playSequence(
            listOf(
                ToneGenerator.TONE_PROP_BEEP to 70,
                ToneGenerator.TONE_PROP_BEEP2 to 90,
                ToneGenerator.TONE_PROP_ACK to 140,
            )
        )
    }

    private suspend fun playSequence(steps: List<Pair<Int, Int>>) = withContext(Dispatchers.IO) {
        runCatching {
            val tg = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 55)
            try {
                for ((tone, ms) in steps) {
                    tg.startTone(tone, ms)
                    delay(ms.toLong() + 45L)
                }
            } finally {
                tg.release()
            }
        }
    }
}
