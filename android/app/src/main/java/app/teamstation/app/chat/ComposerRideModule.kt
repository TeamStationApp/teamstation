package app.teamstation.app.chat

import android.view.View
import app.teamstation.app.walkup.NativeComposerRideSpec
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.UIManagerHelper

/**
 * `ComposerRides` for the worklets of `composerRide.native.ts`, which run on
 * the UI thread. Made when a conversation first asks for it. It listens for
 * the activity's end only while something rides, and holds nothing in between.
 */
class ComposerRideModule(
    private val context: ReactApplicationContext,
    find: (Int) -> View? = { tag ->
      UIManagerHelper.getUIManagerForReactTag(context, tag)?.resolveView(tag)
    },
) : NativeComposerRideSpec(context), LifecycleEventListener {
  internal val rides =
      ComposerRides(find) { busy ->
        if (busy) context.addLifecycleEventListener(this)
        else context.removeLifecycleEventListener(this)
      }

  override fun move(
      mark: Double,
      stamp: Double,
      viewTag: Double,
      y: Double,
      opacity: Double,
      begin: Boolean,
  ) =
      UiThreadUtil.isOnUiThread() &&
          rides.move(mark.toInt(), stamp, viewTag.toInt(), y, opacity, begin)

  override fun scroll(
      mark: Double,
      stamp: Double,
      viewTag: Double,
      inset: Double,
      offset: Double,
      begin: Boolean,
  ) =
      UiThreadUtil.isOnUiThread() &&
          rides.scroll(mark.toInt(), stamp, viewTag.toInt(), inset, offset, begin)

  override fun release(mark: Double) = UiThreadUtil.isOnUiThread() && rides.release(mark.toInt())

  override fun onHostResume() = Unit

  override fun onHostPause() = Unit

  override fun onHostDestroy() = rides.clear()

  override fun invalidate() {
    UiThreadUtil.runOnUiThread { rides.clear() }
    super.invalidate()
  }
}

class ComposerRidePackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      if (name == NativeComposerRideSpec.NAME) ComposerRideModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(NativeComposerRideSpec.NAME to ReactModuleInfo(
      NativeComposerRideSpec.NAME, ComposerRideModule::class.java.name, false, false, false, true))
  }
}
