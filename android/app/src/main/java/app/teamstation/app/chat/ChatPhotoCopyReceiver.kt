package app.teamstation.app.chat

import android.content.BroadcastReceiver
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import java.io.File

/**
 * The app's own Copy in the share sheet. Android's clipboard holds an item's
 * address and not the item, so the file has to stay for a later paste: it moves
 * to a folder that later shares leave alone, and that holds one at a time.
 */
class ChatPhotoCopyReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (!ChatPhotoShare.copyAllowed) return
    val file = File(intent.getStringExtra(PATH) ?: return)
    val contentType = intent.getStringExtra(TYPE) ?: return
    if (!file.isFile) return
    val folder = File(context.cacheDir, FOLDER)
    val kept = File(folder, file.name)
    // Pressed twice, it is there already.
    if (file != kept) {
      folder.deleteRecursively()
      if (!folder.mkdirs() || !file.renameTo(kept)) return
    }
    context
        .getSystemService(ClipboardManager::class.java)
        .setPrimaryClip(
            ChatPhotoShare.clipOf(kept.name, contentType, ChatPhotoShare.uriOf(context, kept)))
  }

  companion object {
    const val PATH = "path"
    const val TYPE = "type"
    /** `chatPhotos.native.ts` and `chatFiles.native.ts` spare it by this name. */
    const val FOLDER = "chat-share/clip"
  }
}
