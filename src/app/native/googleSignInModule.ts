import { NativeModules } from 'react-native'

/** The sign-in did not run: the native module's code, or why there was none. */
export interface GoogleSignInFailure {
  status: 'failed'
  reason: string
}

/** How iOS's sign-in sheet ended: with the address it came back to, or closed. */
export type GoogleSheetResult =
  | { status: 'returned'; url: string }
  | { status: 'cancelled' }
  | GoogleSignInFailure

/**
 * How Android's Credential Manager ended. `unavailable` is a phone that
 * cannot ask Google this way, where a Custom Tab still can.
 */
export type GoogleIdTokenResult =
  | { status: 'token'; idToken: string }
  | { status: 'cancelled' }
  | { status: 'unavailable' }
  | GoogleSignInFailure

/** A Custom Tab says only that it opened: its return is a link to the app. */
export type GoogleTabResult = { status: 'opened' } | GoogleSignInFailure

/**
 * `NativeModules.TSGoogleSignIn`: `ios/TeamStation/GoogleSignIn` and
 * `android/app/src/main/java/app/teamstation/app/signin`. `open` is each
 * platform's own; `requestIdToken` is Android's alone.
 */
interface NativeGoogleSignIn {
  open?: (url: string, scheme?: string) => Promise<unknown>
  requestIdToken?: (clientId: string, nonce: string) => Promise<unknown>
}

interface NativeAnswer {
  status?: unknown
  url?: unknown
  idToken?: unknown
}

const native = (): NativeGoogleSignIn | undefined =>
  NativeModules.TSGoogleSignIn as NativeGoogleSignIn | undefined

const failed = (reason: string): GoogleSignInFailure => ({
  status: 'failed',
  reason
})

const reasonOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : 'failed'
}

/**
 * iOS: shows `url` in the system's sign-in sheet until it goes to `scheme`,
 * the build's own. One sheet at a time: a second is refused as `busy`.
 */
export async function openGoogleSheet(
  url: string,
  scheme: string
): Promise<GoogleSheetResult> {
  const open = native()?.open
  if (open == null) return failed('no_module')
  try {
    const answer = (await open(url, scheme)) as NativeAnswer | null
    if (answer?.status === 'cancelled') return { status: 'cancelled' }
    if (answer?.status === 'returned' && typeof answer.url === 'string')
      return { status: 'returned', url: answer.url }
    return failed('bad_answer')
  } catch (error) {
    return failed(reasonOf(error))
  }
}

/** Android: asks Google, through Credential Manager, for an ID token holding `nonce`. */
export async function requestGoogleIdToken(
  clientId: string,
  nonce: string
): Promise<GoogleIdTokenResult> {
  const requestIdToken = native()?.requestIdToken
  if (requestIdToken == null) return failed('no_module')
  try {
    const answer = (await requestIdToken(
      clientId,
      nonce
    )) as NativeAnswer | null
    if (answer?.status === 'cancelled') return { status: 'cancelled' }
    if (answer?.status === 'unavailable') return { status: 'unavailable' }
    if (answer?.status === 'token' && typeof answer.idToken === 'string')
      return { status: 'token', idToken: answer.idToken }
    return failed('bad_answer')
  } catch (error) {
    return failed(reasonOf(error))
  }
}

/** Android: opens `url` in a Custom Tab over the app. */
export async function openGoogleTab(url: string): Promise<GoogleTabResult> {
  const open = native()?.open
  if (open == null) return failed('no_module')
  try {
    await open(url)
    return { status: 'opened' }
  } catch (error) {
    return failed(reasonOf(error))
  }
}
