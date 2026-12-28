package app.teamstation.app.signin

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Looper
import android.util.Base64
import androidx.browser.customtabs.CustomTabsIntent
import androidx.credentials.Credential
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.PasswordCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.JavaOnlyMap
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.PromiseImpl
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val CLIENT_ID = "web-client.apps.example.test"
private const val NONCE = "nonce-1"
private const val ADDRESS = "https://accounts.example.test/authorize?state=abc&scope=openid%20email"

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE, application = Application::class)
class GoogleSignInModuleTest {
  private val app = RuntimeEnvironment.getApplication()
  @Suppress("DEPRECATION") private val context = BridgeReactContext(app)
  private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
  private val manager = Manager(CredentialManager.create(app))
  private val module = GoogleSignInModule(context, { manager.also { _ -> manager.over = it } }, { JavaOnlyMap() })

  /** Credential Manager with its sheet replaced: it holds what it was asked, and answers `outcome`. */
  private class Manager(real: CredentialManager) : CredentialManager by real {
    var over: Context? = null
    var request: GetCredentialRequest? = null
    var outcome: Any? = null

    override fun getCredentialAsync(
        context: Context,
        request: GetCredentialRequest,
        cancellationSignal: CancellationSignal?,
        executor: Executor,
        callback: CredentialManagerCallback<GetCredentialResponse, GetCredentialException>,
    ) {
      assertSame(over, context)
      this.request = request
      when (val outcome = outcome) {
        is Credential -> executor.execute { callback.onResult(GetCredentialResponse(outcome)) }
        is GetCredentialException -> executor.execute { callback.onError(outcome) }
        is RuntimeException -> throw outcome
      }
    }
  }

  private class Result : Promise by PromiseImpl(null, null) {
    var answers = 0
    var value: Any? = null
    var error: String? = null
    var message: String? = null

    override fun resolve(value: Any?) {
      answers++
      this.value = value
    }

    override fun reject(code: String?, message: String?) {
      answers++
      error = code
      this.message = message
    }
  }

  @Before fun showTheActivity() = context.onHostResume(activity)

  private fun settled(call: (Promise) -> Unit): Result {
    val result = Result()
    call(result)
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, result.answers)
    return result
  }

  private fun requestIdToken(outcome: Any): Result {
    manager.outcome = outcome
    return settled { module.requestIdToken(CLIENT_ID, NONCE, it) }
  }

  private fun assertFailed(result: Result) {
    assertEquals("failed", result.error)
    assertEquals("Google sign-in could not be shown", result.message)
  }

  private fun part(json: String) =
      Base64.encodeToString(json.toByteArray(), Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

  /** Shaped as Google's: its library reads the claims as it makes a credential. */
  private val idToken =
      part("""{"alg":"RS256"}""") +
          "." +
          part("""{"sub":"1001","email":"mookie.betts@example.com"}""") +
          "." +
          part("signature")

  private fun googleData() =
      GoogleIdTokenCredential.Builder()
          .setId("mookie.betts@example.com")
          .setIdToken(idToken)
          .setDisplayName("Mookie Betts")
          .build()
          .data

  @Test fun theSheetIsAskedForThisClientAndNonceAlone() {
    assertEquals("TSGoogleSignIn", module.name)
    requestIdToken(NoCredentialException())
    assertSame(activity, manager.over)
    val option = manager.request!!.credentialOptions.single() as GetSignInWithGoogleOption
    assertEquals(CLIENT_ID, option.serverClientId)
    assertEquals(NONCE, option.nonce)
    assertNull(option.hostedDomainFilter)
  }

  @Test fun aGoogleCredentialAnswersItsTokenAndNothingElse() {
    for (type in
        listOf(
            GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL,
            GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_SIWG_CREDENTIAL,
        )) {
      val result = requestIdToken(CustomCredential(type, googleData()))
      assertEquals(JavaOnlyMap.of("status", "token", "idToken", idToken), result.value)
      assertNull(result.error)
    }
  }

  @Test fun closingTheSheetIsCancelled() {
    assertEquals(
        JavaOnlyMap.of("status", "cancelled"),
        requestIdToken(GetCredentialCancellationException()).value,
    )
  }

  @Test fun aPhoneThatCannotAskGoogleIsUnavailable() {
    for (reason in
        listOf(
            NoCredentialException(),
            GetCredentialProviderConfigurationException(),
            GetCredentialUnsupportedException(),
        )) {
      assertEquals(JavaOnlyMap.of("status", "unavailable"), requestIdToken(reason).value)
    }
  }

  @Test fun anyOtherErrorFails() {
    for (reason in
        listOf(
            GetCredentialInterruptedException(),
            GetCredentialUnknownException("mookie.betts@example.com"),
            IllegalStateException("thrown at once"),
        )) {
      assertFailed(requestIdToken(reason))
    }
  }

  @Test fun anUnexpectedCredentialFails() {
    for (credential in
        listOf(
            PasswordCredential("mookie.betts@example.com", "example"),
            CustomCredential("org.example.other", googleData()),
            CustomCredential(GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL, Bundle()),
        )) {
      assertFailed(requestIdToken(credential))
    }
  }

  @Test fun theCustomTabOpensTheAddressOverTheApp() {
    val result = settled { module.open(ADDRESS, it) }
    assertNull(result.error)
    val tab = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, tab.action)
    assertEquals(ADDRESS, tab.dataString)
    assertTrue(tab.hasExtra(CustomTabsIntent.EXTRA_SESSION))
    assertEquals("the tab stays in the app's task", 0, tab.flags and Intent.FLAG_ACTIVITY_NEW_TASK)
  }

  @Test fun onlyAnHttpsAddressIsOpened() {
    for (url in listOf("http://accounts.example.test/", "teamstation://google-sign-in", "https:///path", "")) {
      assertFailed(settled { module.open(url, it) })
      assertNull(shadowOf(activity).nextStartedActivity)
    }
  }

  @Test fun aPhoneWithNoBrowserFails() {
    shadowOf(app).checkActivities(true)
    assertFailed(settled { module.open(ADDRESS, it) })
  }

  @Test fun nothingIsShownWithoutAnActivity() {
    context.onHostDestroy()
    context.onHostResume(null)
    assertFailed(settled { module.open(ADDRESS, it) })
    assertFailed(settled { module.requestIdToken(CLIENT_ID, NONCE, it) })
    assertNull(manager.request)
  }

  @Test fun thePackageHoldsTheModuleAndNoViews() {
    val signIn = GoogleSignInPackage()
    assertEquals(listOf("TSGoogleSignIn"), signIn.createNativeModules(context).map { it.name })
    assertTrue(signIn.createViewManagers(context).isEmpty())
  }
}
