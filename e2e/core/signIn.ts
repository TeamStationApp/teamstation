import {
  LOGIN_EMAIL_ID,
  LOGIN_PASSWORD_ID
} from '../../src/app/screens/loginFieldIds'
import type { FixtureAccount } from '../../src/server/dev/fixtures/accounts'
import { type BusyRetryOptions, retryWhileBusy } from './busyRetry'
import { type FieldRef, type FocusTiming, typeIntoField } from './typeInto'

/**
 * The password form, on any surface and at any width: the native apps, a
 * phone's browser and a desktop browser whose home has the navigation
 * sidebar instead of the phone header's "TeamStation menu".
 *
 * `fixtures.ts`'s `signInWithPassword` stays as it is for the streaming
 * freeze; every harness sign-in comes here.
 */

/** The form's own controls. Each one names only itself on the screen. */
const USE_PASSWORD = 'Use a password instead'
const USE_CODE = 'Use a sign-in code'
/** The API's answer while every password job is taken (`src/server/auth/passwords.ts`). */
const BUSY = 'Password verification is busy'

/**
 * The form's fields, by the ids the app gives them on Android
 * (`src/app/screens/loginFieldIds.ts`) and by their labels elsewhere.
 */
export const EMAIL_FIELD: FieldRef = {
  id: LOGIN_EMAIL_ID,
  name: 'E-mail address'
}
export const PASSWORD_FIELD: FieldRef = {
  id: LOGIN_PASSWORD_ID,
  name: 'Password'
}

/** How long each try waits for the home screen; the last waits longest. */
const TRY_MS = 8000
/** The form's own button, and not the "Sign in to TeamStation" title above it. */
const SIGN_IN_BUTTON = '^Sign in$'
const LAST_TRY_MS = 20000
const TRIES = 3

/** `text` as a maestro-d regex that matches it exactly, metacharacters and all. */
function literal(text: string): string {
  return text.replace(/[\]\\^]/g, '\\$&').replace(/[.*+?${}()|[]/g, '[$&]')
}

/**
 * What only a signed-in screen shows, at every width: the account button,
 * "Account, <name>" (with ", notifications waiting" while some are), which
 * the phone header and the wide sidebar both have. It is a regex, so
 * maestro-d matches it the same way on the web and on the phones.
 */
export function signedInMark(account: { displayName?: string }): string {
  const name =
    account.displayName == null || account.displayName === ''
      ? '.+'
      : literal(account.displayName)
  return `^Account, ${name}(, notifications waiting)?$`
}

async function visible(
  device: any,
  text: string,
  timeout: number
): Promise<boolean> {
  return await device.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )
}

/** The busy answer, as `retryWhileBusy` knows it. */
class FormBusy extends Error {
  readonly code = 'unavailable'
  constructor() {
    super(`${BUSY}: the sign-in form said so`)
  }
}

/**
 * Google Password Manager's "Save password?" sheet, which Play Services puts
 * over an Android app on its own schedule after a sign-in, covering the form.
 */
const NOT_NOW = 'Not now'
const FORM_MS = 30000

/**
 * Waits up to FORM_MS for the form's "Use a password instead", answering
 * the save-password sheet with "Not now" whenever it is up meanwhile.
 */
async function passwordChoiceShown(device: any): Promise<void> {
  const until = Date.now() + FORM_MS
  for (;;) {
    if (await visible(device, USE_PASSWORD, 1000)) return
    if (await visible(device, NOT_NOW, 500)) {
      await device.tapOn({ text: NOT_NOW }).catch(() => undefined)
    }
    if (Date.now() >= until) {
      await device.assertVisible({ text: USE_PASSWORD, timeout: 1000 })
      return
    }
  }
}

/**
 * Whether Safari's form toolbar (Previous, Next and Done above the
 * keyboard) is up: a field of the page holds the keyboard, and a tap on
 * the page can be lost to it. Only that toolbar has all three ids; an
 * app's own keyboard key named Done would send its form.
 */
async function safariFormToolbar(device: any): Promise<boolean> {
  if (typeof device.hierarchy !== 'function') return false
  const ids = new Set<string>()
  const walk = (node: any): void => {
    if (node == null) return
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (node.id != null) ids.add(String(node.id))
    walk(node.children)
  }
  try {
    walk(await device.hierarchy())
  } catch {
    return false
  }
  return ids.has('Previous') && ids.has('Next') && ids.has('Done')
}

/** Taps "Use a password instead", first putting away a keyboard the page's e-mail field holds in Safari. */
async function tapUsePassword(device: any): Promise<void> {
  if (await safariFormToolbar(device))
    await device.tapOn({ id: 'Done' }).catch(() => undefined)
  await device.tapOn({ text: USE_PASSWORD })
}

/**
 * Puts the form on its password view with both fields empty. On the native
 * iOS app a try can leave it on the code view, where "Password" would find
 * "Use a password instead" and the password would go into the e-mail
 * field; from the password view it goes to the code view and back, which
 * empties the password and drops the last error.
 */
async function openPasswordForm(device: any): Promise<void> {
  if (await visible(device, USE_CODE, 2000)) {
    await device.tapOn({ text: USE_CODE })
  }
  await passwordChoiceShown(device)
  // A tap while Safari's page is still settling can be lost, the form left on
  // its code view with the link in plain view: it is tapped once more.
  await tapUsePassword(device)
  if (await visible(device, USE_CODE, 4000)) return
  if (await visible(device, USE_PASSWORD, 1000)) await tapUsePassword(device)
  await device.assertVisible({ text: USE_CODE, timeout: 10000 })
}

/**
 * Types the address and password (`typeIntoField` taps each field by its
 * id, confirms it holds focus where the tree says, and erases what it holds
 * first) and sends the form. iOS submits from the password field's Go key.
 * Android leaves the keyboard over the button, so it is dismissed and the
 * button is tapped. Hiding the keyboard on iOS sends Return, which submits
 * that same field. Nothing hides it before the password is in: Return in
 * the e-mail field sends the form too, so `typeIntoField` hides a keyboard
 * that covers the password field only on Android, and on iOS scrolls.
 */
async function sendCredentials(
  device: any,
  account: Pick<FixtureAccount, 'email' | 'password'>,
  mark: string,
  focus: FocusTiming | undefined
): Promise<void> {
  await typeIntoField(device, EMAIL_FIELD, account.email, focus)
  await typeIntoField(device, PASSWORD_FIELD, account.password, focus)
  if (await visible(device, mark, 2000)) return
  if (typeof device.hideKeyboard === 'function') {
    await device.hideKeyboard()
    if (await visible(device, mark, 2000)) return
  }
  // Return may have sent the form already (Safari's does, and its home can
  // take longer than the look above to show), so only a button still there
  // is tapped, and one gone between the look and the tap was sent.
  if (!(await visible(device, SIGN_IN_BUTTON, 1000))) return
  // Plain text: a browser looks among its buttons first, where a regex
  // would find the header's own "Sign in" title before the form's button.
  await device.tapOn({ text: 'Sign in' }).catch(async (error: unknown) => {
    if (await visible(device, SIGN_IN_BUTTON, 500)) throw error
  })
}

export interface SignInOptions {
  /** The backoff while the form answers busy; `busyRetry.ts`'s by default. */
  busy?: BusyRetryOptions
  /** How long a tapped field has to take focus; `typeIntoField`'s by default. */
  focus?: FocusTiming
}

/**
 * Signs `account` in through the real password form. Each try starts from
 * an empty password view. A key the phone keyboard dropped costs a try, and
 * the third one's failure is the device's own; a busy answer from the API
 * costs none, and is tried again with `busyRetry.ts`'s backoff until its
 * budget is spent.
 */
export async function signInOnAnySurface(
  device: any,
  account: Pick<FixtureAccount, 'email' | 'password'> & {
    displayName?: string
  },
  options: SignInOptions = {}
): Promise<void> {
  const mark = signedInMark(account)
  let sent = false
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const last = attempt === TRIES
    const signedIn = await retryWhileBusy(
      'Signing in through the password form',
      async () => {
        // A try that got in after its wait has nothing left to do.
        if (sent && (await visible(device, mark, 1000))) return true
        await openPasswordForm(device)
        sent = true
        await sendCredentials(device, account, mark, options.focus)
        if (await visible(device, mark, last ? LAST_TRY_MS : TRY_MS)) {
          return true
        }
        if (await visible(device, BUSY, 1000)) throw new FormBusy()
        return false
      },
      options.busy
    )
    if (signedIn) return
    if (last) {
      // The device's own failure, naming the mark it could not find.
      await device.assertVisible({ text: mark, timeout: 1000 })
      return
    }
  }
}
