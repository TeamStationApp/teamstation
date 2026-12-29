package app.teamstation.app.chat

import android.app.Activity
import android.app.Application
import android.app.Instrumentation
import android.view.View
import android.widget.FrameLayout
import android.widget.ScrollView
import app.teamstation.app.MainApplication
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.DisplayMetricsHolder
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

private const val MARK = 2
private const val FIELD = 4
private const val LIST = 6

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "xhdpi")
class ComposerRidesTest {
  private val activity = Robolectric.buildActivity(Activity::class.java).setup().visible().get()
  private val mark = View(activity).apply { id = MARK }
  private val field = View(activity).apply { id = FIELD }
  private val content = View(activity).apply { minimumHeight = 2000 }
  private val list = ScrollView(activity).apply {
    id = LIST
    clipToPadding = false
    addView(content)
  }
  private val root = FrameLayout(activity)
  private val busy = mutableListOf<Boolean>()
  private val find: (Int) -> View? = { tag -> mapOf(MARK to mark, FIELD to field, LIST to list)[tag] }
  private val rides: ComposerRides

  init {
    DisplayMetricsHolder.initDisplayMetrics(activity)
    root.addView(list, FrameLayout.LayoutParams(400, 600))
    root.addView(field, FrameLayout.LayoutParams(400, 100))
    root.addView(mark, FrameLayout.LayoutParams(0, 0))
    activity.setContentView(root)
    root.measure(
        View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY))
    root.layout(0, 0, 400, 800)
    rides = ComposerRides(find) { busy.add(it) }
    window(View.VISIBLE)
  }

  /** What the window manager tells every view as the app comes and goes. */
  private fun window(visibility: Int) = ReflectionHelpers.setField(
      ReflectionHelpers.getField<Any>(activity.window.decorView, "mAttachInfo"), "mWindowVisibility", visibility)

  private fun frame() = root.viewTreeObserver.dispatchOnPreDraw()

  /** Reanimated's commit, or React's own, mounts the styles as of a stamp. */
  private fun mount(stamp: Int, y: Float, alpha: Float = 1f, padding: Int = list.paddingBottom) {
    mark.translationY = stamp * 2f
    field.translationY = y
    field.alpha = alpha
    list.setPadding(0, 0, 0, padding)
  }

  private fun ride(stamp: Double = 1.0) {
    assertTrue(rides.move(MARK, stamp, FIELD, -150.0, 0.5, true))
    assertTrue(rides.scroll(MARK, stamp, LIST, 200.0, 850.0, true))
  }

  private fun assertPlaced() {
    assertEquals(-300f, field.translationY)
    assertEquals(0.5f, field.alpha)
    assertEquals(400, list.paddingBottom)
    assertEquals(1700, list.scrollY)
  }

  /** Nothing is held, and a frame changes nothing. */
  private fun assertInert() {
    assertTrue(rides.isIdle)
    assertEquals(listOf(true, false), busy)
    field.translationY = 7f
    field.alpha = 0.25f
    list.setPadding(0, 0, 0, 3)
    list.scrollTo(0, 11)
    frame()
    assertEquals(7f, field.translationY)
    assertEquals(0.25f, field.alpha)
    assertEquals(3, list.paddingBottom)
    assertEquals(11, list.scrollY)
  }

  @Test fun placesTheFieldAndTheListInOneFrame() {
    ride()
    assertEquals(0f, field.translationY)
    assertEquals(0, list.scrollY)
    frame()
    assertEquals(-300f, field.translationY)
    assertEquals(0.5f, field.alpha)
    assertEquals(400, list.paddingBottom)
    // Past the end without the new inset: 2000 - 600 is 1400.
    assertEquals(1700, list.scrollY)
  }

  @Test fun anOlderPlaceMountedAfterTheLastFrameNeverShows() {
    ride(3.0)
    frame()
    mount(1, -20f, 0f, 10)
    frame()
    assertEquals(-300f, field.translationY)
    assertEquals(0.5f, field.alpha)
    assertEquals(400, list.paddingBottom)
    assertFalse(rides.isIdle)
  }

  @Test fun letsGoOnceTheStylesHaveCaughtUp() {
    ride(3.0)
    frame()
    mount(3, -300f, 0.5f, 400)
    frame()
    assertInert()
  }

  @Test fun beginsAgainWithTheNextMotion() {
    ride()
    mount(1, -300f, 0.5f, 400)
    frame()
    assertTrue(rides.isIdle)
    assertTrue(rides.move(MARK, 2.0, FIELD, -10.0, 1.0, true))
    frame()
    assertEquals(-20f, field.translationY)
    assertEquals(listOf(true, false, true), busy)
  }

  @Test fun anOffsetIsWrittenOnceAndTheReaderKeepsTheRest() {
    rides.scroll(MARK, 1.0, LIST, 100.0, 300.0, true)
    frame()
    list.scrollTo(0, 50)
    frame()
    rides.scroll(MARK, 2.0, LIST, 50.0, -1.0, true)
    frame()
    assertEquals(50, list.scrollY)
    assertEquals(100, list.paddingBottom)
  }

  @Test fun theInsetIsNeverTallerThanTheList() {
    rides.scroll(MARK, 1.0, LIST, 5000.0, -1.0, true)
    frame()
    assertEquals(600, list.paddingBottom)
  }

  @Test fun answersFalseWithNothingToPlace() {
    assertFalse(rides.move(MARK, 1.0, -1, 1.0, 1.0, true))
    assertFalse(rides.move(MARK, 1.0, 8, 1.0, 1.0, true))
    assertFalse(rides.scroll(MARK, 1.0, FIELD, 1.0, 1.0, true))
    field.id = 40
    assertFalse(rides.move(MARK, 1.0, FIELD, 1.0, 1.0, true))
    assertTrue(rides.isIdle)
    assertTrue(busy.isEmpty())
  }

  @Test fun endsWhenTheConversationLeavesTheWindow() {
    ride()
    root.removeView(mark)
    frame()
    assertPlaced()
    assertInert()
  }

  @Test fun endsWhenItIsReleased() {
    ride()
    assertTrue(rides.release(MARK))
    assertFalse(rides.release(MARK))
    assertPlaced()
    assertInert()
  }

  @Test fun leavesAViewAloneOnceItIsAnother() {
    ride()
    field.id = 40
    list.id = 60
    frame()
    assertEquals(0f, field.translationY)
    assertEquals(1f, field.alpha)
    assertEquals(0, list.paddingBottom)
    assertEquals(0, list.scrollY)
    mark.id = 20
    frame()
    assertInert()
  }

  @Test fun aViewThatLeftHasItsLastPlaceAndIsForgotten() {
    ride()
    root.removeView(field)
    frame()
    assertPlaced()
    field.translationY = 5f
    frame()
    assertEquals(5f, field.translationY)
    assertFalse(rides.isIdle)
  }

  @Test fun writesAtOnceToAViewThatIsOffTheWindow() {
    root.removeView(field)
    root.removeView(list)
    ride()
    assertPlaced()
    assertTrue(rides.isIdle)
    assertTrue(busy.isEmpty())
  }

  @Test fun writesAtOnceWhenItsMarkerIsOffTheWindow() {
    ride()
    root.removeView(mark)
    // Back to where React last had it, which React would not write again.
    assertTrue(rides.move(MARK, 2.0, FIELD, 0.0, 1.0, true))
    assertTrue(rides.scroll(MARK, 2.0, LIST, 0.0, 0.0, true))
    assertEquals(0f, field.translationY)
    assertEquals(1f, field.alpha)
    assertEquals(0, list.paddingBottom)
    assertEquals(0, list.scrollY)
    assertInert()
  }

  /** The conversation leaves the window with its keyboard still closing. */
  private fun leaveAndTellTheLastPlace() {
    ride()
    root.removeView(mark)
    root.removeView(field)
    root.removeView(list)
    assertTrue(rides.move(MARK, 2.0, FIELD, 0.0, 1.0, true))
    assertTrue(rides.scroll(MARK, 2.0, LIST, 10.0, 20.0, true))
    assertLeft()
  }

  private fun assertLeft() {
    assertEquals(0f, field.translationY)
    assertEquals(1f, field.alpha)
    assertEquals(20, list.paddingBottom)
    assertEquals(40, list.scrollY)
  }

  @Test fun theNextFrameKeepsAPlaceToldOnceTheConversationHasLeft() {
    leaveAndTellTheLastPlace()
    frame()
    assertLeft()
    assertInert()
  }

  @Test fun aReleaseKeepsAPlaceToldOnceTheConversationHasLeft() {
    leaveAndTellTheLastPlace()
    rides.release(MARK)
    assertLeft()
    assertInert()
  }

  @Test fun aViewThatLeftAloneIsWrittenAtOnceAndTheRideGoesOn() {
    ride()
    root.removeView(field)
    assertTrue(rides.move(MARK, 2.0, FIELD, 0.0, 1.0, true))
    assertEquals(0f, field.translationY)
    frame()
    assertEquals(0f, field.translationY)
    assertEquals(1700, list.scrollY)
    assertFalse(rides.isIdle)
    // It ends at the last stamp told, whichever view that was for.
    mark.translationY = 4f
    frame()
    assertInert()
  }

  @Test fun writesAtOnceAndHoldsNothingForAConversationNotOnScreen() {
    assertTrue(rides.move(MARK, 1.0, FIELD, -150.0, 0.5, false))
    assertTrue(rides.scroll(MARK, 1.0, LIST, 200.0, 850.0, false))
    assertPlaced()
    assertTrue(rides.isIdle)
    assertTrue(busy.isEmpty())
  }

  @Test fun aRideStillHeldTakesWhatIsToldAfterTheConversationIsLeft() {
    ride()
    frame()
    assertTrue(rides.move(MARK, 2.0, FIELD, 0.0, 1.0, false))
    assertEquals(-300f, field.translationY)
    mark.translationY = 4f
    frame()
    assertEquals(0f, field.translationY)
    assertTrue(rides.isIdle)
  }

  /** A mount of older places, made by the scroll's own event. */
  @Test fun aMountDuringTheScrollDoesNotShow() {
    ride(3.0)
    list.setOnScrollChangeListener { _, _, _, _, _ -> mount(1, -20f, 0f, 10) }
    frame()
    assertPlaced()
    assertFalse(rides.isIdle)
  }

  @Test fun anOffsetToldDuringTheScrollWaitsForTheNextFrame() {
    ride(1.0)
    var told = false
    list.setOnScrollChangeListener { _, _, _, _, _ ->
      if (!told) {
        told = true
        // The styles have caught up with this one already.
        rides.scroll(MARK, 2.0, LIST, 200.0, 300.0, true)
        mark.translationY = 4f
      }
    }
    frame()
    assertTrue(told)
    assertEquals(1700, list.scrollY)
    assertFalse(rides.isIdle)
    frame()
    assertEquals(600, list.scrollY)
    assertTrue(rides.isIdle)
  }

  @Test fun aRideOutlivesTheBackgroundAndEndsWithTheFirstFrameAfterIt() {
    val context = BridgeReactContext(activity)
    val module = ComposerRideModule(context, find)
    val listeners = ReactContext::class.java.getDeclaredField("mLifecycleEventListeners")
        .apply { isAccessible = true }.get(context) as Collection<*>
    assertTrue("nothing listens before a ride", listeners.isEmpty())
    context.onHostResume(activity)
    // React last mounted 0; the keyboard has begun to open.
    assertTrue(module.move(2.0, 1.0, 4.0, -150.0, 1.0, true))
    assertTrue(module.scroll(2.0, 2.0, 6.0, 200.0, 850.0, true))
    frame()
    assertEquals(-300f, field.translationY)
    assertEquals(listOf<Any>(module), listeners.toList())
    context.onHostPause()
    // The keyboard goes behind the home screen.
    assertTrue(module.move(2.0, 3.0, 4.0, 0.0, 1.0, true))
    assertTrue(module.scroll(2.0, 4.0, 6.0, 0.0, 0.0, true))
    // The styles are back at 0 too, so React changes only the marker.
    mark.translationY = 8f
    context.onHostResume(activity)
    frame()
    assertEquals(0f, field.translationY)
    assertEquals(0, list.paddingBottom)
    assertEquals(0, list.scrollY)
    assertTrue(module.rides.isIdle)
    assertTrue(listeners.isEmpty())
  }

  @Test fun asksForNoFrameInTheBackground() {
    val shadow = shadowOf(activity.window.decorView)
    shadow.clearWasInvalidated()
    ride()
    assertTrue(shadow.wasInvalidated())
    window(View.GONE)
    rides.clear()
    shadow.clearWasInvalidated()
    ride(2.0)
    assertTrue(rides.move(MARK, 3.0, FIELD, -20.0, 1.0, false))
    assertFalse(shadow.wasInvalidated())
    assertEquals("kept for the first frame", 0f, field.translationY)
    frame()
    assertEquals(-40f, field.translationY)
    rides.clear()
    // A conversation that is not the one on screen waits as well.
    shadow.clearWasInvalidated()
    assertTrue(rides.move(MARK, 4.0, FIELD, 0.0, 1.0, false))
    assertFalse(shadow.wasInvalidated())
    assertEquals(-40f, field.translationY)
    assertFalse(rides.isIdle)
  }

  @Test fun theModuleLetsGoWithTheActivity() {
    val context = BridgeReactContext(activity)
    val module = ComposerRideModule(context, find)
    assertTrue(module.move(2.0, 1.0, 4.0, -5.0, 1.0, true))
    module.onHostDestroy()
    assertTrue(module.rides.isIdle)
    frame()
    assertEquals("the views are going too", 0f, field.translationY)
    assertTrue(module.move(2.0, 2.0, 4.0, -5.0, 1.0, true))
    assertTrue(module.release(2.0))
  }

  @Test fun theApplicationOnlyRegistersThePackage() {
    val app = Instrumentation.newApplication(MainApplication::class.java, activity.applicationContext) as MainApplication
    val ride = app.reactPackages().filterIsInstance<ComposerRidePackage>().single()
    val info = ride.getReactModuleInfoProvider().getReactModuleInfos().getValue("TSComposerRide")
    assertFalse(info.needsEagerInit)
    assertNull(ride.getModule("Other", BridgeReactContext(activity)))
  }
}
