package app.teamstation.app.chat

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.JavaOnlyMap
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.PromiseImpl
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/** Maps without React Native's own library, which no JVM test can load. */
@Implements(Arguments::class)
class PlainArguments {
  companion object {
    @JvmStatic @Implementation fun createMap(): WritableMap = JavaOnlyMap()
  }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(
    sdk = [34],
    manifest = Config.NONE,
    application = Application::class,
    shadows = [PlainArguments::class])
class ChatVideoPosterTest {
  private val app = RuntimeEnvironment.getApplication()
  private val video = Uri.parse("file:///clip.mp4")
  private val asked: MutableList<String> = Collections.synchronizedList(mutableListOf())

  /** Answers as told by the option it is asked with. */
  private inner class Stand(
      private val duration: String?,
      private val frames: (Int) -> Bitmap?,
  ) : MediaMetadataRetriever() {
    override fun setDataSource(context: Context, uri: Uri) = Unit

    override fun extractMetadata(keyCode: Int) = duration

    override fun getScaledFrameAtTime(timeUs: Long, option: Int, dstWidth: Int, dstHeight: Int):
        Bitmap? {
      asked += "$option at $timeUs in ${dstWidth}x$dstHeight"
      return frames(option)
    }

    override fun release() {
      asked += "released"
    }
  }

  private fun poster(
      duration: String? = "6000",
      waitMs: Long = 2000,
      frames: (Int) -> Bitmap?,
  ) = ChatVideoPoster(app, waitMs) { Stand(duration, frames) }

  private fun plain(width: Int, height: Int) =
      Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.GREEN) }

  private fun noisy(width: Int, height: Int): Bitmap {
    val random = Random(1)
    return Bitmap.createBitmap(
        IntArray(width * height) { random.nextInt() or 0xff000000.toInt() },
        width,
        height,
        Bitmap.Config.ARGB_8888)
  }

  private val exact = MediaMetadataRetriever.OPTION_CLOSEST
  private val key = MediaMetadataRetriever.OPTION_CLOSEST_SYNC

  @Test
  fun `takes the frame at one second, not the nearest key frame`() {
    val made = poster { plain(270, 480) }.write(video)
    assertEquals(listOf("$exact at 1000000 in 480x480", "released"), asked.toList())
    assertEquals(270 to 480, made.width to made.height)
    val drawn = BitmapFactory.decodeFile(made.file.path)
    assertEquals(270 to 480, drawn.width to drawn.height)
    assertEquals(app.cacheDir, made.file.parentFile)
  }

  @Test
  fun `takes the middle of a video shorter than two seconds, and the start of one of no length`() {
    poster(duration = "900") { plain(10, 10) }.write(video)
    poster(duration = null) { plain(10, 10) }.write(video)
    assertEquals(
        listOf("$exact at 450000 in 480x480", "$exact at 0 in 480x480"),
        asked.filter { it != "released" })
  }

  @Test
  fun `takes the nearest key frame only once the exact one fails, is missing or runs over`() {
    for (failing in
        listOf<() -> Bitmap?>({ throw IllegalStateException("no decoder") }, { null })) {
      asked.clear()
      poster { if (it == exact) failing() else plain(20, 10) }.write(video)
      assertEquals(
          listOf("$exact at 1000000 in 480x480", "$key at 1000000 in 480x480"),
          asked.filter { it != "released" })
    }
    asked.clear()
    val stuck = CountDownLatch(1)
    val slow =
        poster(waitMs = 50) {
          if (it == exact) stuck.await(20, TimeUnit.SECONDS)
          plain(20, 10)
        }
    assertEquals(20, slow.write(video).width)
    assertEquals(2, asked.count { it != "released" })
    stuck.countDown()
    slow.close()
  }

  @Test
  fun `says so when a video has no frame`() {
    assertThrows(IllegalStateException::class.java) { poster { null }.write(video) }
  }

  @Test
  fun `keeps to the size and the bytes a poster may have`() {
    val large = poster { plain(1920, 1080) }.write(video)
    assertEquals(480 to 270, large.width to large.height)
    val sliver = poster { plain(4000, 2) }.write(video)
    assertEquals(480 to 1, sliver.width to sliver.height)

    val stepped = poster { noisy(480, 270) }.write(video)
    assertTrue(stepped.file.length() in 1L..96L * 1024)

    val square = poster { noisy(480, 480) }.write(video)
    assertTrue(square.file.length() in 1L..96L * 1024)
  }

  private class Result : Promise by PromiseImpl(null, null) {
    val ended = CountDownLatch(1)
    var value: Any? = null
    var code: String? = null

    override fun resolve(value: Any?) {
      this.value = value
      ended.countDown()
    }

    override fun reject(code: String?, message: String?, throwable: Throwable?) {
      this.code = code
      ended.countDown()
    }

    fun wait(): Result = apply { assertTrue(ended.await(20, TimeUnit.SECONDS)) }
  }

  @Test
  fun `answers the app with the file, or why there is none`() {
    val context = BridgeReactContext(app)
    val module = ChatVideoPosterModule(context, poster { plain(48, 27) })
    val made = Result().also { module.make(video.toString(), it) }.wait().value as ReadableMap
    assertEquals(48 to 27, made.getInt("width") to made.getInt("height"))
    assertTrue(File(Uri.parse(made.getString("uri")).path!!).exists())
    module.invalidate()

    val unreadable = ChatVideoPosterModule(context, poster { null })
    val failed = Result().also { unreadable.make(video.toString(), it) }.wait()
    assertEquals("chat_video_poster", failed.code)
    assertNull(failed.value)
    unreadable.invalidate()
  }

  @Test
  fun `is found by its name`() {
    val context = BridgeReactContext(app)
    val posters = ChatVideoPosterPackage()
    assertNotNull(posters.getModule("NativeChatVideoPoster", context))
    assertNull(posters.getModule("Other", context))
    assertEquals(
        setOf("NativeChatVideoPoster"),
        posters.getReactModuleInfoProvider().getReactModuleInfos().keys)
  }
}
