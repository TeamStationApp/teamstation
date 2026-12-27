package app.teamstation.app.chat

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import app.teamstation.app.walkup.NativeChatVideoPosterSpec
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** `NativeChatVideoPoster`: a frame of a picked video, written small to the app's cache. */
class ChatVideoPosterModule(
    context: ReactApplicationContext,
    private val poster: ChatVideoPoster = ChatVideoPoster(context),
) : NativeChatVideoPosterSpec(context) {
  private val work = Executors.newSingleThreadExecutor()

  override fun make(uri: String, promise: Promise) {
    work.execute {
      try {
        val made = poster.write(Uri.parse(uri))
        promise.resolve(
            Arguments.createMap().apply {
              putString("uri", Uri.fromFile(made.file).toString())
              putInt("width", made.width)
              putInt("height", made.height)
            })
      } catch (problem: Exception) {
        promise.reject("chat_video_poster", problem.message, problem)
      }
    }
  }

  override fun invalidate() {
    work.shutdown()
    poster.close()
    super.invalidate()
  }
}

/** Takes the frame, upright, and encodes it as `isVideoPoster` (chatContent.ts) allows. */
class ChatVideoPoster(
    private val context: Context,
    private val exactWaitMs: Long = 2000,
    private val open: () -> MediaMetadataRetriever = ::MediaMetadataRetriever,
) {
  class Written(val file: File, val width: Int, val height: Int)

  // A decode that runs over is left to end by itself, on a thread of its own.
  private val decoding: ExecutorService = Executors.newCachedThreadPool()

  fun close() {
    decoding.shutdown()
  }

  fun write(video: Uri): Written {
    val frame = frameOf(video)
    for ((side, quality) in WAYS) {
      val scale = min(1f, side.toFloat() / max(frame.width, frame.height))
      val drawn =
          if (scale == 1f) frame
          else
              Bitmap.createScaledBitmap(
                  frame,
                  max(1, (frame.width * scale).roundToInt()),
                  max(1, (frame.height * scale).roundToInt()),
                  true)
      val bytes =
          ByteArrayOutputStream()
              .also { drawn.compress(Bitmap.CompressFormat.JPEG, quality, it) }
              .toByteArray()
      if (bytes.size > MOST_BYTES) continue
      val file = File(context.cacheDir, "chat-poster-${UUID.randomUUID()}.jpg")
      file.writeBytes(bytes)
      return Written(file, drawn.width, drawn.height)
    }
    throw IllegalStateException("The frame is too large")
  }

  /**
   * The frame itself, which decodes on from the key frame before it, and is
   * never merely that one: a short video's only one is its first. A phone that
   * fails at that, or takes too long, gives the nearest key frame.
   */
  private fun frameOf(video: Uri): Bitmap {
    val exact =
        decoding.submit(Callable { frame(video, MediaMetadataRetriever.OPTION_CLOSEST) })
    try {
      exact.get(exactWaitMs, TimeUnit.MILLISECONDS)?.let {
        return it
      }
    } catch (_: ExecutionException) {} catch (_: TimeoutException) {}
    return frame(video, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
        ?: throw IllegalStateException("The video gave no frame")
  }

  private fun frame(video: Uri, option: Int): Bitmap? {
    val retriever = open()
    try {
      retriever.setDataSource(context, video)
      val duration =
          retriever
              .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
              ?.toLongOrNull() ?: 0L
      val atMs = if (duration > 0) min(1000L, duration / 2) else 0L
      return retriever.getScaledFrameAtTime(atMs * 1000, option, MOST_SIDE, MOST_SIDE)
    } finally {
      retriever.release()
    }
  }

  private companion object {
    const val MOST_BYTES = 96 * 1024
    const val MOST_SIDE = 480
    val WAYS = listOf(MOST_SIDE to 70, MOST_SIDE to 50, 360 to 50)
  }
}

class ChatVideoPosterPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      if (name == NativeChatVideoPosterSpec.NAME) ChatVideoPosterModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
        NativeChatVideoPosterSpec.NAME to
            ReactModuleInfo(
                NativeChatVideoPosterSpec.NAME,
                ChatVideoPosterModule::class.java.name,
                false,
                false,
                false,
                true))
  }
}
