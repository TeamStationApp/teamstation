package app.teamstation.app.signin

import android.app.Instrumentation
import android.content.Intent
import android.content.IntentFilter
import androidx.credentials.CredentialManager
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.teamstation.app.MainActivity
import app.teamstation.app.MainApplication
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.PromiseImpl
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** What only the built app shows: the module it registers, its libraries, and a Custom Tab over its activity. */
@RunWith(AndroidJUnit4::class)
class GoogleSignInDeviceTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val app = instrumentation.targetContext.applicationContext as MainApplication

  @Test
  fun theAppRegistersTheModuleAndCarriesCredentialManager() {
    assertEquals(1, app.reactPackages().count { it is GoogleSignInPackage })
    assertNotNull(CredentialManager.create(app))
  }

  @Test
  fun aCustomTabOpensFromTheAppsActivity() {
    val filter =
        IntentFilter(Intent.ACTION_VIEW).apply {
          addDataScheme("https")
          addDataAuthority("accounts.example.test", null)
        }
    // The tab's start is caught before a browser loads anything.
    val monitor = Instrumentation.ActivityMonitor(filter, null, true)
    instrumentation.addMonitor(monitor)
    try {
      ActivityScenario.launch(MainActivity::class.java).use { scenario ->
        val done = CountDownLatch(1)
        var error: Any? = null
        scenario.onActivity { activity ->
          @Suppress("DEPRECATION") val context = BridgeReactContext(app)
          context.onHostResume(activity)
          GoogleSignInModule(context)
              .open(
                  "https://accounts.example.test/authorize",
                  PromiseImpl(
                      { done.countDown() },
                      { args ->
                        error = args[0]
                        done.countDown()
                      },
                  ),
              )
        }
        assertTrue(done.await(20, TimeUnit.SECONDS))
        assertNull(error)
        assertEquals(1, monitor.hits)
      }
    } finally {
      instrumentation.removeMonitor(monitor)
    }
  }
}
