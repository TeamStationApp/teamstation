package app.teamstation.app.chat

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.provider.MediaStore
import java.io.File
import java.io.IOException

/**
 * Adds a chat's photos to the phone's own, the files that were sent. An app
 * adds pictures of its own there without a permission.
 */
object ChatPhotoSave {
  const val FOLDER = "Pictures/TeamStation"

  class Photo(val file: File, val name: String, val contentType: String)

  /**
   * Adds all of them, or none. Until every one is written no other app sees
   * any, and Android itself drops what an app that was killed left so. Takes
   * its time: never call it on the main thread.
   */
  fun save(resolver: ContentResolver, photos: List<Photo>) {
    val made = mutableListOf<Uri>()
    try {
      for (photo in photos) {
        val uri = resolver.insert(PHOTOS, rowOf(photo)) ?: throw IOException("No room for a photo")
        made += uri
        val into = resolver.openOutputStream(uri, "w") ?: throw IOException("Nowhere to write to")
        into.use { photo.file.inputStream().use { from -> from.copyTo(it) } }
      }
      val shown = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
      for (uri in made)
          if (resolver.update(uri, shown, null, null) != 1) throw IOException("A photo is not there")
    } catch (problem: Exception) {
      for (uri in made) runCatching { resolver.delete(uri, null, null) }
      throw problem
    }
  }

  private val PHOTOS: Uri
    get() = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)

  private fun rowOf(photo: Photo) =
      ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, photo.name)
        put(
            MediaStore.MediaColumns.MIME_TYPE,
            photo.contentType.substringBefore(';').trim().lowercase())
        put(MediaStore.MediaColumns.RELATIVE_PATH, FOLDER)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
}
