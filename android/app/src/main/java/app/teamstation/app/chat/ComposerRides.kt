package app.teamstation.app.chat

import android.view.View
import android.view.ViewTreeObserver
import android.widget.ScrollView
import com.facebook.react.uimanager.PixelUtil
import com.facebook.react.views.scroll.ReactScrollView
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Where a conversation's views stand on the next frame drawn. Everything told
 * during a frame reaches the screen in that frame, together, just before it
 * draws: after the keyboard's own step, after the layout, and after anything
 * React mounted in it, which can carry an older place.
 *
 * A ride lasts only while the views' styles are behind. Reanimated commits the
 * marker's style with, or after, the ones it was told with, so once the marker
 * stands at the last stamp every style is on screen, and the ride lets go of
 * its views and its listener.
 *
 * A view must always stand where it was last told. React skips a transform
 * equal to the last one it mounted, and it never mounted ours, so it would not
 * bring back a view left at an older place. A ride that ends before the styles
 * have caught up (its marker left the window, or `release`) therefore writes
 * its last places first, and a place told with no frame to wait for is written
 * at once, and kept by a ride still held for its marker, which would otherwise
 * end by writing an older one. A ride held as the app goes to the background
 * waits for the first frame after it. For the UI thread.
 */
class ComposerRides(
    private val find: (Int) -> View?,
    /** The first ride began, or the last one ended. */
    private val onBusy: (Boolean) -> Unit = {},
) {
  private class Moved(val view: View) {
    var y = 0f
    var alpha = 1f

    fun write() {
      if (view.translationY != y) view.translationY = y
      if (view.alpha != alpha) view.alpha = alpha
    }
  }

  private class Scrolled(val view: ScrollView) {
    var inset = 0
    var offset: Int? = null

    fun write() {
      pad()
      val to = offset ?: return
      offset = null
      if (view.scrollY == to) return
      (view as? ReactScrollView)?.abortAnimation()
      view.scrollTo(view.scrollX, to)
    }

    fun pad() {
      // Never more than the list's own padding gets.
      val bottom = min(inset, view.height)
      if (view.paddingBottom != bottom)
          view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, bottom)
    }
  }

  private inner class Ride(val tag: Int, val mark: View) : ViewTreeObserver.OnPreDrawListener {
    val moved = HashMap<Int, Moved>()
    val scrolled = HashMap<Int, Scrolled>()
    var stamp = 0f
    val root: View = mark.rootView

    fun begin() = root.viewTreeObserver.addOnPreDrawListener(this)

    fun end() = root.viewTreeObserver.takeIf { it.isAlive }?.removeOnPreDrawListener(this)

    /** Asks for the frame, which would otherwise not be drawn. */
    fun ask() {
      if (root.windowVisibility == View.VISIBLE) root.invalidate()
    }

    fun write() {
      // A scroll tells its listeners at once. They may tell new places, and
      // Reanimated may mount older ones, so the places are written after it.
      for ((tag, place) in scrolled.entries.toList()) if (place.view.id == tag) place.write()
      for ((tag, place) in scrolled) if (place.view.id == tag) place.pad()
      for ((tag, place) in moved) if (place.view.id == tag) place.write()
    }

    override fun onPreDraw(): Boolean {
      if (!mark.isAttachedToWindow || mark.id != tag) {
        finish(tag)
        return true
      }
      write()
      moved.entries.removeAll { !it.value.view.isOnScreenAs(it.key) }
      scrolled.entries.removeAll { !it.value.view.isOnScreenAs(it.key) }
      // An offset told by that scroll's own listeners is for the next frame.
      if (scrolled.values.any { it.offset != null }) ask()
      else if (abs(mark.translationY - stamp) < 0.5f) finish(tag)
      return true
    }
  }

  private val rides = HashMap<Int, Ride>()

  val isIdle: Boolean
    get() = rides.isEmpty()

  /**
   * Values in points. False when there is no such view. Without `begin`, for a
   * conversation that is not the one on screen, no ride is started for it
   * while the app is.
   */
  fun move(mark: Int, stamp: Double, tag: Int, y: Double, opacity: Double, begin: Boolean): Boolean {
    val view = viewOf(tag) ?: return false
    val ride = if (view.isAttachedToWindow) rideOf(mark, begin) else rides[mark]
    val place =
        ride?.moved?.get(tag)?.takeIf { it.view === view } ?: Moved(view).also { ride?.moved?.set(tag, it) }
    place.y = PixelUtil.toPixelFromDIP(y)
    place.alpha = opacity.toFloat()
    if (ride == null || !view.isAttachedToWindow) place.write()
    ride?.told(stamp)
    return true
  }

  /** A negative offset leaves the reader where they are. */
  fun scroll(mark: Int, stamp: Double, tag: Int, inset: Double, offset: Double, begin: Boolean): Boolean {
    val view = viewOf(tag) as? ScrollView ?: return false
    val ride = if (view.isAttachedToWindow) rideOf(mark, begin) else rides[mark]
    val place =
        ride?.scrolled?.get(tag)?.takeIf { it.view === view }
            ?: Scrolled(view).also { ride?.scrolled?.set(tag, it) }
    place.inset = PixelUtil.toPixelFromDIP(inset).toInt()
    if (offset >= 0) place.offset = PixelUtil.toPixelFromDIP(offset).roundToInt()
    if (ride == null || !view.isAttachedToWindow) place.write()
    ride?.told(stamp)
    return true
  }

  fun release(mark: Int): Boolean = finish(mark)

  /** The views themselves are going: nothing is written to them. */
  fun clear() {
    if (rides.isEmpty()) return
    for (ride in rides.values) ride.end()
    rides.clear()
    onBusy(false)
  }

  private fun Ride.told(stamp: Double) {
    this.stamp = PixelUtil.toPixelFromDIP(stamp)
    ask()
  }

  private fun rideOf(tag: Int, begin: Boolean): Ride? {
    val mark = viewOf(tag)?.takeIf { it.isAttachedToWindow }
    val current = rides[tag]
    if (current != null) {
      if (current.mark === mark && current.root === mark.rootView) return current
      finish(tag)
    }
    // In the background a write would ask for a frame, so it waits for one.
    if (mark == null || !(begin || mark.windowVisibility != View.VISIBLE)) return null
    val ride = Ride(tag, mark)
    ride.begin()
    rides[tag] = ride
    if (rides.size == 1) onBusy(true)
    return ride
  }

  private fun finish(tag: Int): Boolean {
    val ride = rides.remove(tag) ?: return false
    ride.end()
    if (rides.isEmpty()) onBusy(false)
    ride.write()
    return true
  }

  private fun viewOf(tag: Int): View? = if (tag <= 0) null else find(tag)?.takeIf { it.id == tag }

  /** React gives a view its tag as its id, and a recycled one its next tag. */
  private fun View.isOnScreenAs(tag: Int) = isAttachedToWindow && id == tag
}
