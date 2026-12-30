package app.teamstation.app.chat

import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipDescription
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.service.chooser.ChooserAction
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import app.teamstation.app.R
import app.teamstation.app.walkup.NativeChatPhotosSpec
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import java.io.File
import java.util.concurrent.Executors

/**
 * `NativeChatPhotos`: hands a chat's photo or video in the cache to the
 * system's share sheet, through the cache FileProvider react-native-blob-util
 * declares. The rectangle a call carries points an iPad's popover; Android has
 * none to point. Adds its photos to the phone's own through `ChatPhotoSave`.
 */
class ChatPhotosModule(context: ReactApplicationContext) :
    NativeChatPhotosSpec(context), LifecycleEventListener {
  private var sheet = Sheet.NONE
  private val waiting = mutableListOf<Promise>()
  private val saving = Executors.newSingleThreadExecutor()

  /** The app is paused for as long as the sheet, or an app chosen in it, is in front. */
  private enum class Sheet {
    NONE,
    ASKED,
    IN_FRONT
  }

  init {
    context.addLifecycleEventListener(this)
  }

  override fun share(
      path: String,
      contentType: String,
      x: Double,
      y: Double,
      width: Double,
      height: Double,
      promise: Promise
  ) {
    try {
      val activity =
          reactApplicationContext.currentActivity
              ?: throw IllegalStateException("The app is not in front")
      val chooser = ChatPhotoShare.chooser(activity, File(path), contentType)
      // Before it opens: the app's pause comes on another thread, and may come first.
      synchronized(waiting) { sheet = Sheet.ASKED }
      try {
        activity.startActivity(chooser)
      } catch (problem: Exception) {
        synchronized(waiting) { sheet = Sheet.NONE }
        throw problem
      }
      promise.resolve(null)
    } catch (problem: Exception) {
      promise.reject("chat_photos", problem.message, problem)
    }
  }

  override fun shareClosed(promise: Promise) {
    synchronized(waiting) {
      if (sheet != Sheet.NONE) {
        waiting += promise
        return
      }
    }
    promise.resolve(null)
  }

  override fun allowCopy(allowed: Boolean) {
    ChatPhotoShare.copyAllowed = allowed
  }

  /** Android asks nobody: an app adds pictures of its own. */
  override fun requestSave(promise: Promise) {
    promise.resolve(true)
  }

  override fun savePhotos(photos: ReadableArray, promise: Promise) {
    saving.execute {
      try {
        ChatPhotoSave.save(
            reactApplicationContext.contentResolver,
            List(photos.size()) {
              val photo = photos.getMap(it)!!
              ChatPhotoSave.Photo(
                  File(photo.getString("path")!!),
                  photo.getString("name")!!,
                  photo.getString("contentType")!!)
            })
        promise.resolve(null)
      } catch (problem: Exception) {
        promise.reject("chat_photos", problem.message, problem)
      }
    }
  }

  override fun onHostPause() {
    synchronized(waiting) { if (sheet == Sheet.ASKED) sheet = Sheet.IN_FRONT }
  }

  override fun onHostResume() {
    val told =
        synchronized(waiting) {
          if (sheet != Sheet.IN_FRONT) return
          sheet = Sheet.NONE
          waiting.toList().also { waiting.clear() }
        }
    for (promise in told) promise.resolve(null)
  }

  override fun onHostDestroy() = Unit

  override fun invalidate() {
    reactApplicationContext.removeLifecycleEventListener(this)
    saving.shutdown()
    super.invalidate()
  }
}

/** What the sheet is given, and the app's own Copy in it. */
object ChatPhotoShare {
  /**
   * Whether that Copy does anything: a chat being read again, or a message
   * gone, takes it back while the sheet, which is the system's, stays. Kept by
   * the process alone, so a new one copies nothing.
   */
  @Volatile var copyAllowed = false

  fun uriOf(context: Context, file: File): Uri =
      FileProvider.getUriForFile(context, "${context.packageName}.provider", file)

  fun clipOf(name: String, contentType: String, uri: Uri): ClipData =
      ClipData(ClipDescription(name, arrayOf(contentType)), ClipData.Item(uri))

  fun chooser(context: Context, file: File, contentType: String): Intent {
    require(file.isFile) { "Nothing to share from" }
    val uri = uriOf(context, file)
    val send =
        Intent(Intent.ACTION_SEND).apply {
          type = contentType
          putExtra(Intent.EXTRA_STREAM, uri)
          // The sheet draws the item from this one.
          clipData = clipOf(file.name, contentType, uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    return Intent.createChooser(send, null).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
          putExtra(
              Intent.EXTRA_CHOOSER_CUSTOM_ACTIONS,
              arrayOf(copyAction(context, file, contentType)))
    }
  }

  /** Android's own sheet promises no Copy for a photo or a video. */
  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun copyAction(context: Context, file: File, contentType: String): ChooserAction {
    val copy =
        Intent(context, ChatPhotoCopyReceiver::class.java)
            .putExtra(ChatPhotoCopyReceiver.PATH, file.path)
            .putExtra(ChatPhotoCopyReceiver.TYPE, contentType)
    return ChooserAction.Builder(
            Icon.createWithResource(context, R.drawable.ic_chat_copy),
            context.getString(android.R.string.copy),
            PendingIntent.getBroadcast(
                context,
                0,
                copy,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        .build()
  }
}
