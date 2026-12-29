package app.teamstation.app.chat

import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.service.chooser.ChooserAction
import androidx.core.content.FileProvider
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.PromiseImpl
import java.io.File
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/** The provider's own paths, which the app's manifest gives in a resource. */
@Implements(FileProvider::class)
class CacheProvider {
  companion object {
    @JvmStatic
    @Implementation
    fun getUriForFile(context: Context, authority: String, file: File): Uri =
        Uri.parse("content://$authority/cache/" + file.relativeTo(context.cacheDir).path)
  }
}

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [34],
    manifest = Config.NONE,
    application = Application::class,
    shadows = [CacheProvider::class])
class ChatPhotosTest {
  private val app = RuntimeEnvironment.getApplication()
  private val clipboard = app.getSystemService(ClipboardManager::class.java)
  private val share = File(app.cacheDir, "chat-share")
  private val clip = File(app.cacheDir, ChatPhotoCopyReceiver.FOLDER)

  @Before
  fun start() {
    share.deleteRecursively()
    ChatPhotoShare.copyAllowed = false
  }

  @After
  fun end() {
    ChatPhotoShare.copyAllowed = false
  }

  private fun file(folder: String, name: String, words: String = name): File =
      File(share, "$folder/$name").apply {
        parentFile!!.mkdirs()
        writeText(words)
      }

  @Suppress("DEPRECATION")
  private fun sent(chooser: Intent): Intent = chooser.getParcelableExtra(Intent.EXTRA_INTENT)!!

  @Suppress("DEPRECATION")
  private fun actions(chooser: Intent): List<ChooserAction> =
      chooser.getParcelableArrayExtra(Intent.EXTRA_CHOOSER_CUSTOM_ACTIONS)
          ?.map { it as ChooserAction }
          .orEmpty()

  @Suppress("DEPRECATION")
  private fun checkIntent() {
    for ((name, type) in
        listOf(
            "one.jpg" to "image/jpeg",
            "two.heic" to "image/heic",
            "clip.mp4" to "video/mp4",
            "clip.MOV" to "video/quicktime")) {
      val chooser = ChatPhotoShare.chooser(app, file("1", name), type)
      assertEquals(Intent.ACTION_CHOOSER, chooser.action)
      val send = sent(chooser)
      val uri = send.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)!!
      assertEquals(Intent.ACTION_SEND, send.action)
      assertEquals(type, send.type)
      assertEquals("${app.packageName}.provider", uri.authority)
      assertEquals(uri, send.clipData!!.getItemAt(0).uri)
      assertEquals(type, send.clipData!!.description.getMimeType(0))
      assertEquals(name, send.clipData!!.description.label)
      for (each in listOf(chooser, send))
          assertTrue(each.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
    }
  }

  @Test fun handsOverTheItemWithItsType() = checkIntent()

  @Test
  @Config(sdk = [30])
  fun handsOverTheItemOnAndroid11WithNoCopyOfItsOwn() {
    checkIntent()
    assertNull(
        ChatPhotoShare.chooser(app, file("1", "a.jpg"), "image/jpeg")
            .extras!!
            .get("android.intent.extra.CHOOSER_CUSTOM_ACTIONS"))
  }

  @Test
  @Config(sdk = [33])
  fun handsOverTheItemOnAndroid13WithNoCopyOfItsOwn() {
    checkIntent()
    assertNull(
        ChatPhotoShare.chooser(app, file("1", "a.jpg"), "image/jpeg")
            .extras!!
            .get("android.intent.extra.CHOOSER_CUSTOM_ACTIONS"))
  }

  @Test
  fun addsOneCopyThatKeepsTheFileForALaterPaste() {
    ChatPhotoShare.copyAllowed = true
    val photo = file("1", "one.jpg")
    val copy = actions(ChatPhotoShare.chooser(app, photo, "image/jpeg")).single()
    assertEquals(app.getString(android.R.string.copy), copy.label)
    press(copy.action)
    assertFalse("moved, and not copied again", photo.exists())
    assertEquals("one.jpg", File(clip, "one.jpg").readText())
    val item = clipboard.primaryClip!!
    assertEquals("image/jpeg", item.description.getMimeType(0))
    assertTrue(item.getItemAt(0).uri.path!!.endsWith("chat-share/clip/one.jpg"))
    // Pressed twice, it stays.
    press(copy.action)
    // Later shares leave it alone; the next Copy takes its place.
    for (n in 2..4) ChatPhotoShare.chooser(app, file("$n", "$n.jpg"), "image/jpeg")
    assertEquals("one.jpg", File(clip, "one.jpg").readText())
    val video = actions(ChatPhotoShare.chooser(app, file("5", "clip.mp4"), "video/mp4")).single()
    press(video.action)
    assertArrayEquals(arrayOf("clip.mp4"), clip.list())
    assertEquals("video/mp4", clipboard.primaryClip!!.description.getMimeType(0))
  }

  private fun press(action: PendingIntent) {
    ChatPhotoCopyReceiver().onReceive(app, shadowOf(action).savedIntent)
  }

  @Test
  fun copiesNothingOnceItMayNotBeHandedOver() {
    val photo = file("1", "one.jpg")
    val copy = actions(ChatPhotoShare.chooser(app, photo, "image/jpeg")).single()
    // A new process, where nobody has said that it may.
    press(copy.action)
    val module = module()
    module.allowCopy(true)
    module.allowCopy(false)
    press(copy.action)
    assertTrue(photo.exists())
    assertFalse(clip.exists())
    assertNull(clipboard.primaryClip)
    module.allowCopy(true)
    press(copy.action)
    assertNotNull(clipboard.primaryClip)
  }

  @Test
  fun copiesNothingThatIsNotThere() {
    ChatPhotoShare.copyAllowed = true
    val receiver = ChatPhotoCopyReceiver()
    val gone = File(share, "1/gone.jpg").path
    for (intent in
        listOf(
            Intent(),
            Intent().putExtra(ChatPhotoCopyReceiver.PATH, gone),
            Intent()
                .putExtra(ChatPhotoCopyReceiver.PATH, gone)
                .putExtra(ChatPhotoCopyReceiver.TYPE, "image/jpeg")))
        receiver.onReceive(app, intent)
    assertNull(clipboard.primaryClip)
  }

  private var activity: Activity? = null

  private fun module(): ChatPhotosModule =
      ChatPhotosModule(
          object : BridgeReactContext(app) {
            override fun getCurrentActivity(): Activity? = activity
          })

  private fun told(run: (Promise) -> Unit): MutableList<String> {
    val said = mutableListOf<String>()
    run(
        object : Promise by PromiseImpl(null, null) {
          override fun resolve(value: Any?) {
            said += "yes"
          }

          override fun reject(code: String?, message: String?, throwable: Throwable?) {
            said += "no"
          }
        })
    return said
  }

  @Test
  fun tellsWhenTheSheetHasGone() {
    activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val module = module()
    val photo = file("1", "one.jpg")
    assertEquals("no sheet", listOf("yes"), told { module.shareClosed(it) })
    val opened = told { module.share(photo.path, "image/jpeg", 0.0, 0.0, 1.0, 1.0, it) }
    assertEquals(listOf("yes"), opened)
    assertEquals(
        Intent.ACTION_CHOOSER, shadowOf(activity).nextStartedActivity.action)
    val closed = told { module.shareClosed(it) }
    // On its way up the app is still in front.
    module.onHostResume()
    assertEquals(emptyList<String>(), closed)
    module.onHostPause()
    assertEquals(emptyList<String>(), closed)
    module.onHostResume()
    assertEquals(listOf("yes"), closed)
    module.onHostPause()
    module.onHostResume()
    assertEquals("once", listOf("yes"), closed)
    module.onHostDestroy()
    module.invalidate()
  }

  /** Its app is paused, on the main thread, before the call that opens the sheet is back. */
  class Quick : Activity() {
    var opens: () -> Unit = {}

    override fun startActivity(intent: Intent) {
      opens()
    }
  }

  @Test
  fun tellsThatTheSheetHasGoneHoweverEarlyItCame() {
    val quick = Robolectric.buildActivity(Quick::class.java).setup().get()
    activity = quick
    val module = module()
    val photo = file("1", "one.jpg")
    val share = { told { module.share(photo.path, "image/jpeg", 0.0, 0.0, 1.0, 1.0, it) } }
    quick.opens = { thread { module.onHostPause() }.join() }
    assertEquals(listOf("yes"), share())
    val closed = told { module.shareClosed(it) }
    assertEquals(emptyList<String>(), closed)
    module.onHostResume()
    assertEquals(listOf("yes"), closed)
    // None came: there is nothing to wait for.
    quick.opens = { throw IllegalStateException("No room for it") }
    assertEquals(listOf("no"), share())
    assertEquals(listOf("yes"), told { module.shareClosed(it) })
  }

  @Test
  fun refusesWhatItCannotOpen() {
    val module = module()
    val photo = file("1", "one.jpg")
    assertEquals(
        "not in front",
        listOf("no"),
        told { module.share(photo.path, "image/jpeg", 0.0, 0.0, 1.0, 1.0, it) })
    activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    assertEquals(
        "no file",
        listOf("no"),
        told { module.share("/gone.jpg", "image/jpeg", 0.0, 0.0, 1.0, 1.0, it) })
    assertEquals(listOf("yes"), told { module.shareClosed(it) })
  }

  @Test
  fun givesReactNativeItsModule() {
    val all = ChatPhotosPackage()
    val context = BridgeReactContext(app)
    assertTrue(all.getModule("TSChatPhotos", context) is ChatPhotosModule)
    assertNull(all.getModule("Other", context))
    assertTrue(all.getReactModuleInfoProvider().getReactModuleInfos().containsKey("TSChatPhotos"))
  }
}
