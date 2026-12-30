package app.teamstation.app

import android.app.Application
import app.teamstation.observability.NativeSentryPrivacy
import app.teamstation.app.browser.ExternalBrowserPackage
import app.teamstation.app.chat.ChatComposerKeysPackage
import app.teamstation.app.chat.ComposerRidePackage
import app.teamstation.app.cues.CueSoundsPackage
import app.teamstation.app.feedback.HapticsPackage
import app.teamstation.app.glass.GlassPackage
import app.teamstation.app.navigation.PredictiveBackPackage
import app.teamstation.app.network.StalledConnections
import app.teamstation.app.orientation.OrientationPackage
import app.teamstation.app.plan.PlanDocumentPackage
import app.teamstation.app.push.PushPackage
import app.teamstation.app.qrscanner.QrScannerPackage
import app.teamstation.app.sponsormedia.SponsorMediaPackage
import app.teamstation.app.stream.PhoneStreamPackage
import app.teamstation.app.textinput.SteadyTextInputPackage
import app.teamstation.app.textinput.TextInputProbePackage
import app.teamstation.app.video.LivePlaylistPatience
import app.teamstation.app.walkup.DictationMicrophonePackage
import app.teamstation.app.walkup.WalkUpMusicPackage
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactPackage
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList = reactPackages(),
    )
  }

  internal fun reactPackages(): List<ReactPackage> =
    PackageList(this).packages.apply {
      // Ahead of React Native's own, whose text field it answers for.
      add(0, SteadyTextInputPackage())
      // First, so that its text field is found before the app's own.
      add(0, TextInputProbePackage())
      // Expo's modules are linked by `expo-autolinking`, not by React
      // Native's autolinking, so they are added by hand.
      add(ExpoModulesPackage())
      add(ChatComposerKeysPackage())
      // Keeps a conversation's composer and history on the keyboard's edge.
      add(ComposerRidePackage())
      // The app's own TurboModules, which autolinking does not see.
      add(WalkUpMusicPackage())
      add(DictationMicrophonePackage())
      // The backdrop blur under the scoring menu button.
      add(GlassPackage())
      // Lets the multi-camera view turn sideways in an upright app.
      add(OrientationPackage())
      // Android's back gesture, as the stack navigator's drag back.
      add(PredictiveBackPackage())
      add(ExternalBrowserPackage())
      add(HapticsPackage())
      add(PlanDocumentPackage())
      // The phone's own streaming and recording, and its camera preview.
      add(PhoneStreamPackage())
      // Share Lineup's QR code camera.
      add(QrScannerPackage())
      add(CueSoundsPackage())
      // Notifications: permission, FCM token, and what a chat wake shows.
      add(PushPackage())
      // Sponsor logos, row pictures and reels, shrunk before they are uploaded.
      add(SponsorMediaPackage())
    }

  override fun onCreate() {
    super.onCreate()
    // A build without a crash DSN sends its crashes to the log DSN, as the JS
    // SDK does (src/app/sentry.ts): the JS SDK sends through this native SDK.
    NativeSentryPrivacy.start(
      this,
      BuildConfig.TS_SENTRY_CRASH_DSN.ifEmpty { BuildConfig.TS_SENTRY_DSN },
      BuildConfig.VERSION_NAME,
      BuildConfig.VERSION_CODE.toString(),
      environment = NativeSentryPrivacy.environment(BuildConfig.TS_API_HOST),
    )
    registerFonts()
    // Live viewers wait out a phone's absence instead of failing (LivePlaylistPatience).
    LivePlaylistPatience.register()
    // Requests leave a connection a stalled link left unanswering (StalledConnections).
    StalledConnections.register()
    loadReactNative(this)
  }

  /**
   * The families the theme names, by the names it uses: Space Grotesk, the
   * scoreboard's Inter and Quicksand, and the icons.
   *
   * Without this React Native looks for `assets/fonts/Space Grotesk.ttf` and,
   * finding nothing, draws the system font — the whole app in the wrong type,
   * with no error anywhere to say so. Registering an XML family instead of a
   * single file is what makes `fontWeight: '500'` and `'600'` land on the
   * faces drawn for them; the assets convention understands bold and nothing
   * else, so two of the app's four weights would silently become regular.
   */
  private fun registerFonts() {
    val fonts = ReactFontManager.getInstance()
    fonts.addCustomFont(this, "Space Grotesk", R.font.space_grotesk)
    fonts.addCustomFont(this, "Inter", R.font.inter)
    fonts.addCustomFont(this, "Quicksand", R.font.quicksand)
    fonts.addCustomFont(
        this, "Material Symbols Outlined", R.font.material_symbols_outlined)
  }
}
