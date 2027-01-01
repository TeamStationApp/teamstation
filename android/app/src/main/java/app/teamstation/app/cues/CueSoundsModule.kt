package app.teamstation.app.cues

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log
import app.teamstation.app.walkup.NativeCueSoundsSpec
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray

/**
 * The field's swish, pop and bat on Android: each cue a static AudioTrack per
 * voice, so cues can overlap. Sonification needs no audio focus, so a cue
 * never ducks music. Every method is one platform call; what to call and when
 * is cueSoundsController.ts. An exception is logged, never thrown, so sound
 * can never take the app down.
 */
class CueSoundsModule(context: ReactApplicationContext) : NativeCueSoundsSpec(context) {
  private val tracks = mutableMapOf<String, List<AudioTrack>>()

  override fun load(kind: String, samples: ReadableArray, sampleRate: Double, promise: Promise) {
    var loaded = false
    guarded("load $kind") {
      val pcm = ShortArray(samples.size()) { samples.getDouble(it).toInt().toShort() }
      tracks.put(kind, voices(pcm, sampleRate.toInt()))?.forEach { it.release() }
      loaded = true
    }
    promise.resolve(loaded)
  }

  override fun play(kind: String, voice: Double) {
    guarded("play $kind") {
      val track = tracks.getValue(kind)[voice.toInt() % VOICES]
      track.stop()
      track.reloadStaticData()
      track.play()
    }
  }

  override fun stop() {
    guarded("stop") { tracks.values.flatten().forEach { it.stop() } }
  }

  override fun isRunning(): Boolean = true

  override fun start() = Unit

  override fun sessionCategory(): String = ""

  override fun useAmbientSession() = Unit

  override fun needsRebuild(): Boolean = false

  override fun rebuild() = Unit

  override fun invalidate() {
    tracks.values.flatten().forEach { it.release() }
    tracks.clear()
    super.invalidate()
  }

  /** A track per voice, each holding the whole cue; if one fails, none is kept. */
  private fun voices(pcm: ShortArray, rate: Int): List<AudioTrack> {
    val made = mutableListOf<AudioTrack>()
    try {
      repeat(VOICES) {
        val track = track(pcm.size * 2, rate)
        made += track
        val taken = track.write(pcm, 0, pcm.size)
        check(taken == pcm.size) { "wrote $taken of ${pcm.size} samples" }
      }
      return made
    } catch (error: Exception) {
      made.forEach { it.release() }
      throw error
    }
  }

  private fun track(bytes: Int, rate: Int): AudioTrack =
      AudioTrack.Builder()
          .setAudioAttributes(
              AudioAttributes.Builder()
                  .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                  .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                  .build())
          .setAudioFormat(
              AudioFormat.Builder()
                  .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                  .setSampleRate(rate)
                  .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                  .build())
          .setTransferMode(AudioTrack.MODE_STATIC)
          .setBufferSizeInBytes(bytes)
          .build()

  private inline fun guarded(what: String, step: () -> Unit) {
    try {
      step()
    } catch (error: Exception) {
      Log.w("CueSounds", "$what: ${error.message}")
    }
  }

  companion object {
    private const val VOICES = 4
  }
}
