// ReactTextUpdate, what React Native hands a field from its state, is internal to it.
@file:Suppress("INVISIBLE_REFERENCE", "INVISIBLE_MEMBER")

package app.teamstation.app.textinput

import android.app.Activity
import android.app.Application
import android.app.Instrumentation
import android.graphics.text.LineBreaker
import android.os.Looper
import android.text.SpannableStringBuilder
import android.view.View.MeasureSpec
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.LinearLayout
import app.teamstation.app.MainApplication
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.JavaOnlyArray
import com.facebook.react.bridge.JavaOnlyMap
import com.facebook.react.shell.MainReactPackage
import com.facebook.react.uimanager.DisplayMetricsHolder
import com.facebook.react.uimanager.ReactStylesDiffMap
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.views.text.ReactTextUpdate
import com.facebook.react.views.textinput.ReactEditText
import com.facebook.react.views.textinput.ReactTextInputManager
import java.time.Duration
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowInputMethodManager

private const val NAME = "AndroidTextInput"

/**
 * Counts the resets of a focused field's input session: `restartInput` on the
 * older versions of Android, `invalidateInput` on the newer ones.
 */
@Implements(InputMethodManager::class)
class InputResetsShadow : ShadowInputMethodManager() {
  @Implementation
  override fun restartInput(view: android.view.View) = count(view)

  @Implementation
  fun invalidateInput(view: android.view.View) = count(view)

  private fun count(view: android.view.View) {
    if (view.isFocused) resets++
  }

  companion object {
    var resets = 0
  }
}

/** SDK 30 is the oldest Android the app supports. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30, 35], application = Application::class, shadows = [InputResetsShadow::class])
class SteadyTextInputTest {
  private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
  private val reactContext = object : BridgeReactContext(activity) {
    override fun isBridgeless() = true
  }
  private val context = ThemedReactContext(reactContext, activity, "TeamStation", 1)
  private val steady = SteadyTextInputManager()

  init {
    DisplayMetricsHolder.initDisplayMetricsIfNotInitialized(activity)
  }

  /** A field of the manager's, empty and with the focus, whose earlier resets are forgotten. */
  private fun focused(manager: ReactTextInputManager = steady): ReactEditText {
    val field = manager.createViewInstance(context)
    activity.setContentView(LinearLayout(activity).apply { addView(field) })
    field.requestFocusFromJS()
    assertTrue(field.isFocused)
    InputResetsShadow.resets = 0
    return field
  }

  private fun connect(field: ReactEditText): InputConnection =
      requireNotNull(field.onCreateInputConnection(EditorInfo()))

  /** What a Fabric state update hands the manager. */
  private fun update(
      field: ReactEditText,
      text: String,
      eventCount: Int = 0,
      breakStrategy: Int = field.breakStrategy,
      manager: ReactTextInputManager = steady,
  ) =
      manager.updateExtraData(
          field, ReactTextUpdate(SpannableStringBuilder(text), eventCount, 0, breakStrategy, 0))

  /** What JavaScript sends to set a controlled field's value. */
  private fun command(field: ReactEditText, text: String, eventCount: Int = 0) =
      steady.receiveCommand(
          field, "setTextAndSelection", JavaOnlyArray.of(eventCount, text, -1, -1))

  private fun assertText(expected: String, field: ReactEditText) =
      assertEquals(expected, field.text.toString())

  @Test fun anEmptyUpdateOverAnEmptyFieldKeepsTheKeyboardsConnection() {
    val field = focused()
    val buffer = field.editableText
    val connection = connect(field)
    update(field, "")
    assertEquals(0, InputResetsShadow.resets)
    assertSame(buffer, field.editableText)
    assertTrue(connection.commitText("N", 1))
    assertText("N", field)
    assertSame(buffer, field.editableText)
  }

  @Test fun reactNativesOwnFieldStillResetsTheKeyboard() {
    val own = ReactTextInputManager()
    val field = focused(own)
    update(field, "", manager = own)
    assertEquals(
        "React Native no longer resets an empty field that is told to be empty, so " +
            "SteadyTextInput.kt is no longer needed and can be deleted",
        1, InputResetsShadow.resets)
  }

  @Test fun aCommandEmptiesAFieldWithTextOnceAndLeavesAnEmptyOneAlone() {
    val field = focused()
    val connection = connect(field)
    command(field, "")
    assertEquals(0, InputResetsShadow.resets)
    connection.commitText("N", 1)
    assertText("N", field)
    command(field, "")
    assertText("", field)
    assertEquals(1, InputResetsShadow.resets)
    command(field, "")
    assertEquals(1, InputResetsShadow.resets)
  }

  @Test fun aStaleUpdateChangesNothingAndACurrentOneSetsTheText() {
    val field = focused()
    val count = field.incrementAndGetEventCounter()
    update(field, "Practice", count - 1)
    assertText("", field)
    update(field, "Practice", count)
    assertText("Practice", field)
    update(field, "", count - 1)
    assertText("Practice", field)
  }

  /** The text as it is drawn, once a letter just typed is no longer shown in the clear. */
  private fun drawn(field: ReactEditText): String {
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(5))
    field.forceLayout()
    field.measure(
        MeasureSpec.makeMeasureSpec(400, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(100, MeasureSpec.EXACTLY))
    field.layout(0, 0, 400, 100)
    return field.layout.text.toString()
  }

  private fun secure(field: ReactEditText, on: Boolean) =
      steady.updateProperties(field, ReactStylesDiffMap(JavaOnlyMap.of("secureTextEntry", on)))

  @Test fun aPasswordTurnedOnOrOffWhileEmptyIsDrawnAsItShouldBe() {
    val field = focused()
    secure(field, true)
    update(field, "")
    connect(field).commitText("Navy", 1)
    assertText("Navy", field)
    assertEquals("\u2022".repeat(4), drawn(field))

    val shown = focused()
    secure(shown, true)
    secure(shown, false)
    update(shown, "")
    connect(shown).commitText("Navy", 1)
    assertEquals("Navy", drawn(shown))
  }

  @Test fun anEmptyUpdateStillAppliesItsLineBreakStrategy() {
    val field = focused()
    assertNotEquals(LineBreaker.BREAK_STRATEGY_BALANCED, field.breakStrategy)
    update(field, "", breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED)
    assertEquals(LineBreaker.BREAK_STRATEGY_BALANCED, field.breakStrategy)
    assertEquals(0, InputResetsShadow.resets)
  }

  /** What a new field is set up with. */
  private fun setUp(field: ReactEditText) = mapOf(
      "inputType" to field.inputType,
      "stagedInputType" to field.stagedInputType,
      "imeOptions" to field.imeOptions,
      "returnKeyType" to field.returnKeyType,
      "submitBehavior" to field.submitBehavior,
      "width" to field.layoutParams.width,
      "height" to field.layoutParams.height,
      "maxLines" to field.maxLines,
      "gravity" to field.gravity,
      "textSize" to field.textSize,
      "hint" to field.hint,
      "transformation" to field.transformationMethod?.javaClass,
      "editable" to (field.editableText != null),
      "selectable" to field.isTextSelectable,
  )

  @Test fun aNewFieldIsSetUpAsReactNativesOwn() {
    val own = ReactTextInputManager().createViewInstance(context)
    val field = steady.createViewInstance(context)
    assertTrue(field is SteadyEditText)
    assertNotNull(field.editableText)
    assertEquals(setUp(own), setUp(field))
    activity.setContentView(LinearLayout(activity).apply {
      addView(own)
      addView(field)
    })
    assertTrue(field.isAttachedToWindow)
    assertTrue(field.isTextSelectable)
    assertEquals(setUp(own), setUp(field))
  }

  @Test fun theApplicationAnswersForReactNativesFieldFirst() {
    val app = Instrumentation.newApplication(MainApplication::class.java, activity.applicationContext) as MainApplication
    val packages = app.reactPackages()
    // As ReactInstance looks a view manager up by its name.
    val found = packages.filterIsInstance<ViewManagerOnDemandReactPackage>()
        .firstNotNullOf { it.createViewManager(reactContext, NAME) }
    assertTrue(found is SteadyTextInputManager)
    assertEquals(NAME, found.name)
    assertTrue(NAME in packages.filterIsInstance<MainReactPackage>().single().getViewManagerNames(reactContext))

    val own = packages.filterIsInstance<SteadyTextInputPackage>().single()
    assertEquals(listOf(NAME), own.getViewManagerNames(reactContext).toList())
    assertTrue(own.createViewManagers(reactContext).single() is SteadyTextInputManager)
    assertNull(own.createViewManager(reactContext, "Other"))
  }
}
