package app.teamstation.app.textinput

import android.content.Context
import android.text.InputType
import android.view.ViewGroup.LayoutParams
import com.facebook.react.ReactPackage
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.views.textinput.ReactEditText
import com.facebook.react.views.textinput.ReactTextInputManager

/**
 * React Native's text field, which keeps the keyboard's connection when it is
 * told to be empty and already is.
 *
 * A few milliseconds after an empty field takes the focus, React Native sends
 * it its state, and clears it with `setText(null)`. That replaces the buffer
 * and resets the input session, and Android then refuses every letter the
 * keyboard goes on typing into the session it had.
 *
 * Only null is skipped, never an empty string: Android sets a field's own empty
 * text again to apply a password's dots, and to make the buffer editable.
 */
open class SteadyEditText(context: Context) : ReactEditText(context) {
  override fun setText(text: CharSequence?, type: BufferType?) {
    if (text == null && editableText?.length == 0) return
    // Probe only: a call that reaches Android's text field.
    TextInputProbe.note(
        "$id setText '$text' over '${editableText ?: ""}' focused=$isFocused ${TextInputProbe.stack()}"
    )
    super.setText(text, type)
  }
}

/** React Native's `AndroidTextInput`, drawn with a [SteadyEditText]. */
class SteadyTextInputManager : ReactTextInputManager() {
  /** The same first set-up as React Native's own; SteadyTextInputTest compares the two. */
  override fun createViewInstance(context: ThemedReactContext): ReactEditText =
      SteadyEditText(context).apply {
        inputType = inputType and InputType.TYPE_TEXT_FLAG_MULTI_LINE.inv()
        returnKeyType = "done"
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
      }
}

/**
 * Offers [SteadyTextInputManager] under React Native's own name.
 * `MainApplication` adds it first: React Native takes the first on-demand
 * package that answers a name.
 */
class SteadyTextInputPackage : ReactPackage, ViewManagerOnDemandReactPackage {
  override fun createViewManagers(
      reactContext: ReactApplicationContext
  ): List<ViewManager<*, *>> = listOf(SteadyTextInputManager())

  override fun getViewManagerNames(reactContext: ReactApplicationContext): Collection<String> =
      listOf(ReactTextInputManager.REACT_CLASS)

  override fun createViewManager(
      reactContext: ReactApplicationContext,
      viewManagerName: String,
  ): ViewManager<*, *>? =
      if (viewManagerName == ReactTextInputManager.REACT_CLASS) SteadyTextInputManager() else null
}
