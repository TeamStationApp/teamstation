package app.teamstation.app.chat

import app.teamstation.app.walkup.NativeChatPhotosSpec
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class ChatPhotosPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      if (name == NativeChatPhotosSpec.NAME) ChatPhotosModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
        NativeChatPhotosSpec.NAME to
            ReactModuleInfo(
                NativeChatPhotosSpec.NAME,
                ChatPhotosModule::class.java.name,
                false,
                false,
                false,
                true))
  }
}
