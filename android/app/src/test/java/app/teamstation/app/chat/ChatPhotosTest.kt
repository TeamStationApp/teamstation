package app.teamstation.app.chat

import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.content.ClipboardManager
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.service.chooser.ChooserAction
import androidx.core.content.FileProvider
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.JavaOnlyArray
import com.facebook.react.bridge.JavaOnlyMap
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

/** The phone's own photos: the rows in their order, each with its file. */
class PhotoStore : ContentProvider() {
  class Row(val values: ContentValues, val file: File, var gone: Boolean = false)

  val rows = mutableListOf<Row>()
  /** Refuses the insert, or the file, of the row of this number. */
  var noRow = -1
  var noFile = -1
  var noChange = false
  /** The rows that were seen by other apps before the last was written. */
  var seenEarly = 0

  val stored: List<Row>
    get() = rows.filter { !it.gone }

  override fun onCreate() = true

  override fun insert(uri: Uri, values: ContentValues?): Uri? {
    if (rows.size == noRow) return null
    rows += Row(ContentValues(values), File.createTempFile("row", null))
    return uri.buildUpon().appendPath("${rows.size - 1}").build()
  }

  private fun rowOf(uri: Uri) = rows[uri.lastPathSegment!!.toInt()]

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? {
    if (uri.lastPathSegment == "$noFile") return null
    seenEarly += stored.count { it.values.getAsInteger(PENDING) == 0 }
    return ParcelFileDescriptor.open(rowOf(uri).file, ParcelFileDescriptor.parseMode(mode))
  }

  override fun update(uri: Uri, values: ContentValues?, where: String?, args: Array<String>?): Int {
    if (noChange) return 0
    rowOf(uri).values.putAll(values)
    return 1
  }

  override fun delete(uri: Uri, where: String?, args: Array<String>?): Int {
    rowOf(uri).gone = true
    return 1
  }

  override fun query(
      uri: Uri,
      columns: Array<String>?,
      where: String?,
      args: Array<String>?,
      order: String?
  ): Cursor? = null

  override fun getType(uri: Uri): String? = null

  companion object {
    const val PENDING = MediaStore.MediaColumns.IS_PENDING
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

  private val photos: PhotoStore by lazy {
    Robolectric.buildContentProvider(PhotoStore::class.java).create(MediaStore.AUTHORITY).get()
  }

  private val three =
      listOf(
          Triple("one.jpg", "image/jpeg", ByteArray(300_000) { (it % 251).toByte() }),
          Triple("two.png", "Image/PNG; q=1", byteArrayOf(2, 0, 2)),
          Triple("three.gif", "image/gif", byteArrayOf(3)))

  /** What the module says of adding them. */
  private fun adds(module: ChatPhotosModule): List<String> {
    val files =
        three.map { (name, type, bytes) ->
          val file = File(app.cacheDir, "chat-open/a $name")
          file.parentFile!!.mkdirs()
          file.writeBytes(bytes)
          JavaOnlyMap.of("path", file.path, "name", name, "contentType", type)
        }
    val said = told { module.savePhotos(JavaOnlyArray.from(files), it) }
    val until = System.currentTimeMillis() + 10_000
    while (said.isEmpty() && System.currentTimeMillis() < until) Thread.sleep(5)
    return said
  }

  @Test
  fun addsEveryPhotoAsItWasSentAndAsksNobody() {
    photos
    val module = module()
    assertEquals(listOf("yes"), told { module.requestSave(it) })
    assertEquals(listOf("yes"), adds(module))
    assertEquals(3, photos.stored.size)
    for ((at, photo) in three.withIndex()) {
      val (name, type, bytes) = photo
      val row = photos.stored[at]
      assertEquals(name, row.values.getAsString(MediaStore.MediaColumns.DISPLAY_NAME))
      assertEquals(
          type.substringBefore(';').lowercase(),
          row.values.getAsString(MediaStore.MediaColumns.MIME_TYPE))
      assertEquals(
          "Pictures/TeamStation", row.values.getAsString(MediaStore.MediaColumns.RELATIVE_PATH))
      assertEquals(0, row.values.getAsInteger(PhotoStore.PENDING))
      assertArrayEquals(bytes, row.file.readBytes())
    }
    assertEquals("none is seen before all are written", 0, photos.seenEarly)
    module.invalidate()
  }

  @Test
  fun leavesNoneBehindWhenOneFails() {
    val module = module()
    for (fails in
        listOf<(PhotoStore) -> Unit>(
            { it.noRow = 2 }, { it.noFile = 2 }, { it.noChange = true })) {
      photos.rows.clear()
      photos.noRow = -1
      photos.noFile = -1
      fails(photos)
      assertEquals(listOf("no"), adds(module))
      assertTrue(photos.rows.size >= 2)
      assertEquals(0, photos.stored.size)
    }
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
