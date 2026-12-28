package app.teamstation.app.signin

import android.content.Context
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.credentials.Credential
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential

/**
 * Google's sign-in on Android, typed by src/app/native/googleSignInModule.ts:
 * Credential Manager's own sheet, which gives an ID token, or the server's
 * Google address in a Custom Tab, which comes back through the app's scheme.
 *
 * A problem is rejected by code alone: its message never holds a token or an
 * address.
 */
class GoogleSignInModule(
    context: ReactApplicationContext,
    private val credentials: (Context) -> CredentialManager,
    private val newMap: () -> WritableMap,
) : ReactContextBaseJavaModule(context) {
  constructor(
      context: ReactApplicationContext
  ) : this(context, { CredentialManager.create(it) }, { Arguments.createMap() })

  override fun getName(): String = "TSGoogleSignIn"

  /** Answers `{status: token, idToken}`, `{status: cancelled}` or `{status: unavailable}`. */
  @ReactMethod
  fun requestIdToken(clientId: String, nonce: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        // The sheet stands over an activity, never the application.
        val activity = checkNotNull(reactApplicationContext.currentActivity)
        val option = GetSignInWithGoogleOption.Builder(clientId).setNonce(nonce).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        credentials(activity).getCredentialAsync(
            activity,
            request,
            null,
            activity.mainExecutor,
            object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
              override fun onResult(result: GetCredentialResponse) {
                val idToken = idTokenOf(result.credential)
                if (idToken == null) fail(promise)
                else promise.resolve(answer("token").apply { putString("idToken", idToken) })
              }

              override fun onError(e: GetCredentialException) {
                when (e) {
                  is GetCredentialCancellationException -> promise.resolve(answer("cancelled"))
                  // No Google account on the phone, or no Play services to ask.
                  is NoCredentialException,
                  is GetCredentialProviderConfigurationException,
                  is GetCredentialUnsupportedException -> promise.resolve(answer("unavailable"))
                  else -> fail(promise)
                }
              }
            },
        )
      } catch (_: Exception) {
        fail(promise)
      }
    }
  }

  /** Opens an https address in a Custom Tab over the app, and answers once it is asked for. */
  @ReactMethod
  fun open(url: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        val uri = Uri.parse(url)
        require(uri.scheme == "https" && !uri.host.isNullOrEmpty())
        // From the activity, so the tab is in the app's own task and the return closes it.
        val activity = checkNotNull(reactApplicationContext.currentActivity)
        CustomTabsIntent.Builder().build().launchUrl(activity, uri)
        promise.resolve(null)
      } catch (_: Exception) {
        fail(promise)
      }
    }
  }

  private fun answer(status: String) = newMap().apply { putString("status", status) }

  private fun fail(promise: Promise) = promise.reject("failed", "Google sign-in could not be shown")

  /** The ID token of a Google credential, and nothing else it holds; null for any other. */
  private fun idTokenOf(credential: Credential): String? {
    if (credential !is CustomCredential || credential.type !in GOOGLE_TYPES) return null
    return try {
      GoogleIdTokenCredential.createFrom(credential.data).idToken
    } catch (_: Exception) {
      null
    }
  }

  private companion object {
    val GOOGLE_TYPES =
        setOf(
            GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL,
            GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_SIWG_CREDENTIAL,
        )
  }
}
