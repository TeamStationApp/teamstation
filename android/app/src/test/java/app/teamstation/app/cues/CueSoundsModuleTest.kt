package app.teamstation.app.cues

import android.app.Application
import android.media.AudioTrack
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.JavaOnlyArray
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.PromiseImpl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowAudioTrack

/**
 * Robolectric answers no write of shorts, so a static track never becomes
 * ready there. This answers it, and keeps which tracks played and were released.
 */
@Implements(AudioTrack::class)
class CueTrackShadow : ShadowAudioTrack() {
  @RealObject private lateinit var track: AudioTrack

  @Implementation
  protected fun native_write_short(
      samples: ShortArray, offset: Int, size: Int, format: Int, blocking: Boolean
  ): Int {
    written += track
    return answer(written.size, size)
  }

  @Implementation
  override fun play() {
    played += track
  }

  @Implementation
  protected fun native_release() {
    released += track
  }

  companion object {
    val written = mutableListOf<AudioTrack>()
    val played = mutableListOf<AudioTrack>()
    val released = mutableListOf<AudioTrack>()
    /** What the nth write answers, given how many samples it was handed. */
    var answer: (Int, Int) -> Int = { _, size -> size }
  }
}

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [34],
    manifest = Config.NONE,
    application = Application::class,
    shadows = [CueTrackShadow::class])
class CueSoundsModuleTest {
  private val module = CueSoundsModule(BridgeReactContext(RuntimeEnvironment.getApplication()))

  private class Answer : Promise by PromiseImpl(null, null) {
    val values = mutableListOf<Any?>()
    override fun resolve(value: Any?) { values += value }
  }

  /** What a load of the cue answers, once. */
  private fun load(kind: String = "pop"): Any? {
    val answer = Answer()
    module.load(kind, JavaOnlyArray.of(0.0, 1200.0, -1200.0), 44100.0, answer)
    return answer.values.single()
  }

  @Before fun forgetTheTracks() {
    CueTrackShadow.written.clear()
    CueTrackShadow.played.clear()
    CueTrackShadow.released.clear()
    CueTrackShadow.answer = { _, size -> size }
  }

  @Test fun aLoadedCuePlaysOnTheVoiceAskedForOnce() {
    assertEquals(true, load())
    assertEquals(4, CueTrackShadow.written.toSet().size)
    module.play("pop", 2.0)
    assertEquals(listOf(CueTrackShadow.written[2]), CueTrackShadow.played)
    assertEquals(emptyList<AudioTrack>(), CueTrackShadow.released)
  }

  @Test fun aLoadThatFailsKeepsNoTrackAndALaterOnePlays() {
    val failures = listOf<(Int) -> Int>(
        { size -> size - 1 },
        { AudioTrack.ERROR_DEAD_OBJECT },
        { throw IllegalStateException("no memory") })
    for (failure in failures) {
      forgetTheTracks()
      CueTrackShadow.answer = { nth, size -> if (nth == 3) failure(size) else size }
      assertEquals(false, load())
      assertEquals(3, CueTrackShadow.written.size)
      assertEquals(CueTrackShadow.written, CueTrackShadow.released)
      module.play("pop", 0.0)
      assertEquals(emptyList<AudioTrack>(), CueTrackShadow.played)

      CueTrackShadow.answer = { _, size -> size }
      assertEquals(true, load())
      module.play("pop", 0.0)
      assertEquals(listOf(CueTrackShadow.written[3]), CueTrackShadow.played)
      module.invalidate()
    }
  }

  @Test fun aCueNeverLoadedPlaysNothing() {
    module.play("bat", 0.0)
    assertEquals(emptyList<AudioTrack>(), CueTrackShadow.played)
  }

  @Test fun thereIsNoEngineToMakeAgain() {
    assertFalse(module.needsRebuild())
    module.rebuild()
    assertFalse(module.needsRebuild())
  }
}
