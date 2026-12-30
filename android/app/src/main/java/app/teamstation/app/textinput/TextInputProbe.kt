package app.teamstation.app.textinput

import android.app.Activity
import android.content.Context
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.text.InputType
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.widget.FrameLayout
import android.widget.TextView
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.ReactPackage
import com.facebook.react.views.textinput.ReactEditText
import com.facebook.react.views.textinput.ReactTextInputManager
import kotlin.concurrent.thread

/**
 * Never merged. Writes down what happens to a text field between its focus
 * and its blur, for a phone whose log cannot be read from outside, and shows
 * it as the description of a two pixel view once the field has gone. Every
 * second launch skips setting an empty field to empty.
 */
object TextInputProbe {
  private val lines = ArrayDeque<String>()
  private var view: TextView? = null
  var skips = false
    private set

  @Synchronized
  fun note(line: String) {
    if (lines.size == 300) lines.removeFirst()
    lines.addLast("${System.currentTimeMillis()} $line")
  }

  fun install(activity: Activity) {
    val prefs = activity.getSharedPreferences("textInputProbe", Context.MODE_PRIVATE)
    val launch = prefs.getInt("launch", 0) + 1
    prefs.edit().putInt("launch", launch).commit()
    skips = launch % 2 == 0
    note("launch $launch skips=$skips")
    view = TextView(activity).also {
      it.contentDescription = "probe:none"
      it.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
      // Halfway down: what the status bar covers is left out of the tree.
      val place = FrameLayout.LayoutParams(8, 8, Gravity.TOP or Gravity.START)
      place.topMargin = activity.resources.displayMetrics.heightPixels / 2
      activity.addContentView(it, place)
    }
  }

  fun stack(): String =
    Throwable().stackTrace.drop(2)
      .filterNot { it.className.startsWith("app.teamstation.app.textinput.TextInputProbe") }
      .take(9)
      .joinToString("<") { "${it.className.substringAfterLast('.')}.${it.methodName}" }

  /** Shows the journal, with what Android's input classes logged in this process. */
  fun show() {
    Handler(Looper.getMainLooper()).postDelayed({
      thread {
        val system = try {
          ProcessBuilder(
            "logcat", "-d", "-v", "epoch", "--pid=${Process.myPid()}", "-s",
            "RemoteInputConnectionImpl:V", "InputMethodManager:V", "InputConnectionAdaptor:V",
          ).redirectErrorStream(true).start().inputStream.bufferedReader().readLines().takeLast(60)
        } catch (e: Exception) {
          listOf("logcat failed: $e")
        }
        val text = synchronized(this) { lines.joinToString("\n") }
        Handler(Looper.getMainLooper()).post {
          view?.contentDescription = "probe:$text\nsystem:\n${system.joinToString("\n")}"
        }
      }
    }, 1200)
  }
}

class TextInputProbePackage : ReactPackage, ViewManagerOnDemandReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = emptyList()

  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
    listOf(ProbeTextInputManager())

  override fun getViewManagerNames(context: ReactApplicationContext): Collection<String> =
    listOf(ReactTextInputManager.REACT_CLASS)

  override fun createViewManager(
    context: ReactApplicationContext,
    viewManagerName: String,
  ): ViewManager<in Nothing, in Nothing>? =
    if (viewManagerName == ReactTextInputManager.REACT_CLASS) ProbeTextInputManager() else null
}

internal class ProbeTextInputManager : ReactTextInputManager() {
  override fun createViewInstance(context: ThemedReactContext): ReactEditText =
    ProbeEditText(context).apply {
      inputType = inputType and InputType.TYPE_TEXT_FLAG_MULTI_LINE.inv()
      returnKeyType = "done"
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
      )
    }

  override fun updateExtraData(view: ReactEditText, extraData: Any) {
    TextInputProbe.note("${view.id} state update, holds '${view.text}'")
    super.updateExtraData(view, extraData)
  }

  override fun receiveCommand(reactEditText: ReactEditText, commandId: String, args: ReadableArray?) {
    TextInputProbe.note("${reactEditText.id} command $commandId $args")
    super.receiveCommand(reactEditText, commandId, args)
  }
}

internal class ProbeEditText(context: Context) : ReactEditText(context) {
  // False while the constructors above this one run.
  private var ready = false

  init {
    ready = true
  }

  private fun note(line: String) {
    if (ready) TextInputProbe.note("$id $line")
  }

  override fun setText(text: CharSequence?, type: BufferType?) {
    if (ready && text.isNullOrEmpty() && this.text.isNullOrEmpty() && TextInputProbe.skips) {
      note("SKIPPED empty setText focused=$isFocused ${TextInputProbe.stack()}")
      return
    }
    note("setText '$text' over '${if (ready) this.text else ""}' focused=$isFocused ${TextInputProbe.stack()}")
    super.setText(text, type)
  }

  override fun setInputType(type: Int) {
    note("setInputType $type was $inputType focused=$isFocused ${TextInputProbe.stack()}")
    super.setInputType(type)
  }

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
    note("onCreateInputConnection '$text' ${TextInputProbe.stack()}")
    return super.onCreateInputConnection(outAttrs)
  }

  override fun onTextChanged(text: CharSequence?, start: Int, before: Int, after: Int) {
    note("changed to '$text'")
    super.onTextChanged(text, start, before, after)
  }

  override fun onKeyPreIme(keyCode: Int, event: KeyEvent): Boolean {
    note("key ${event.action} ${KeyEvent.keyCodeToString(keyCode)}")
    return super.onKeyPreIme(keyCode, event)
  }

  override fun onFocusChanged(focused: Boolean, direction: Int, previous: Rect?) {
    note("focus $focused")
    super.onFocusChanged(focused, direction, previous)
    if (!focused) TextInputProbe.show()
  }

  override fun onAttachedToWindow() {
    note("attached")
    super.onAttachedToWindow()
  }

  override fun onDetachedFromWindow() {
    note("detached holding '$text'")
    super.onDetachedFromWindow()
    TextInputProbe.show()
  }
}
