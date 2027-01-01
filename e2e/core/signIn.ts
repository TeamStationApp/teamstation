import {
  LOGIN_EMAIL_ID,
  LOGIN_PASSWORD_ID
} from '../../src/app/screens/loginFieldIds'
import type { FixtureAccount } from '../../src/server/dev/fixtures/accounts'
import { type BusyRetryOptions, retryWhileBusy } from './busyRetry'
import {
  foregroundApp,
  keepAppInFront,
  onCloudAndroid,
  onCloudPhone
} from './cloudPhone'
import { formToolbarUp, keyboardShowing } from './keyboard'
import { putAwaySavedPasswordSheet } from './savedPasswordSheet'
import { forgetSignIn } from './signedInHere'
import { type FieldRef, typeIntoField, type TypingTiming } from './typeInto'

/**
 * The password form, on any surface and at any width: the native apps, a
 * phone's browser and a desktop browser whose home has the navigation
 * sidebar instead of the phone header's "TeamStation menu".
 *
 * Every harness sign-in comes here, not to `fixtures.ts`'s
 * `signInWithPassword`.
 */

/** The form's own controls. Each one names only itself on the screen. */
const USE_PASSWORD = 'Use a password instead'
const USE_CODE = 'Use a sign-in code'
/** The API's answer while every password job is taken (`src/server/auth/passwords.ts`). */
const BUSY = 'Password verification is busy'

/**
 * The form's fields, by the ids the phone apps give them
 * (`src/app/screens/loginFieldIds.ts`), and by their labels on the web and
 * on a build from before the ids.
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
 * The button that puts away a save-password sheet: Google Password Manager's
 * "Save password?", which Play Services puts over an Android app on its own
 * schedule after a sign-in ("Not now"), and iOS's "Save Password?", which
 * comes up over Safari or the app after a password was typed ("Not Now").
 * Either covers the form: the form stays in the tree beneath it, but a tap
 * on it is lost.
 */
const NOT_NOW = '^Not [Nn]ow$'
const FORM_MS = 30000

/**
 * Waits up to FORM_MS for the form's "Use a password instead", answering
 * the save-password sheet with "Not now" whenever it is up meanwhile.
 */
async function passwordChoiceShown(device: any): Promise<void> {
  const until = Date.now() + FORM_MS
  for (;;) {
    if (await visible(device, USE_PASSWORD, 1000)) return
    await saveSheetAway(device)
    if (Date.now() >= until) {
      await device.assertVisible({ text: USE_PASSWORD, timeout: 1000 })
      return
    }
  }
}

/** Answers a save-password sheet that is up with "Not now". */
async function saveSheetAway(device: any): Promise<void> {
  if (await visible(device, NOT_NOW, 500))
    await device.tapOn({ text: NOT_NOW }).catch(() => undefined)
}

/**
 * Taps "Use a password instead" while it shows, first putting away a
 * save-password sheet over the form, iOS's saved-password sheet and a
 * keyboard the page's e-mail field holds in Safari (#463).
 */
async function tapUsePassword(device: any): Promise<void> {
  await saveSheetAway(device)
  await putAwaySavedPasswordSheet(device, USE_PASSWORD)
  if (await formToolbarUp(device))
    await device.tapOn({ id: 'Done' }).catch(() => undefined)
  if (await visible(device, USE_PASSWORD, 500))
    await device.tapOn({ text: USE_PASSWORD })
}

/** The code view's button, which an address of more than three characters enables. */
const SEND_CODE = 'Send me a sign-in code'

/**
 * The waits between taps on "Use a password instead", and between looks at
 * whether the form is live: 15 s in all.
 */
export const FORM_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000]

/** A node of the tree, as far as liveness goes. */
interface FormNode {
  id?: string
  text?: string
  accessibilityText?: string
  enabled?: boolean
  children?: FormNode[]
}

function nodesOf(node: FormNode | undefined): FormNode[] {
  if (node == null) return []
  return [node, ...(node.children ?? []).flatMap(nodesOf)]
}

/** The phone browsers' address bars, by id: Safari's capsule or field, Chrome's bar. */
const BROWSER_BAR = /^(TabBarItemTitle|URL)$|url_bar$/

/**
 * Whether "Send me a sign-in code" is enabled, on a phone browser's page
 * whose tree says: `undefined` in an app, or wherever the tree gives the
 * button no enabled state, as nothing there can be told.
 */
async function sendCodeEnabled(device: any): Promise<boolean | undefined> {
  if (typeof device.hierarchy !== 'function') return undefined
  let nodes: FormNode[]
  try {
    nodes = nodesOf((await device.hierarchy()) as FormNode)
  } catch {
    return undefined
  }
  if (!nodes.some(node => node.id != null && BROWSER_BAR.test(node.id)))
    return undefined
  const button = nodes.find(
    node => (node.accessibilityText ?? node.text) === SEND_CODE
  )
  return typeof button?.enabled === 'boolean' ? button.enabled : undefined
}

/**
 * Waits for a phone browser's sign-in page to be live: a server-rendered
 * page shows the form before its script runs, and a tap on it then does
 * nothing (Safari on an iPhone, 2026-12-01). The page's own signal is the
 * address enabling "Send me a sign-in code", which only the running page
 * does, so the address is typed (again, as one typed before the page was
 * live is not the page's) until the button is enabled, backing off per
 * `backoff`. Where nothing can be told it returns at once; a page never
 * live is left to the taps that follow.
 */
async function formLive(
  device: any,
  email: string,
  backoff: readonly number[]
): Promise<void> {
  if ((await sendCodeEnabled(device)) !== false) return
  for (const ms of backoff) {
    await device.tapOn({ text: EMAIL_FIELD.name })
    if (typeof device.eraseText === 'function')
      await device.eraseText({ characters: Math.max(email.length + 8, 80) })
    await device.inputText({ text: email })
    const until = Date.now() + ms
    for (;;) {
      if ((await sendCodeEnabled(device)) !== false) return
      if (Date.now() >= until) break
      await new Promise(resolve => setTimeout(resolve, Math.min(250, ms)))
    }
  }
}

/**
 * Puts the form on its password view with both fields empty. On the native
 * iOS app a try can leave it on the code view, where "Password" would find
 * "Use a password instead" and the password would go into the e-mail
 * field; from the password view it goes to the code view and back, which
 * empties the password and drops the last error. The first tap waits for
 * a live form (`formLive`); a tap still lost is tried again, backing off,
 * until the code view's "Use a sign-in code" shows.
 */
async function openPasswordForm(
  device: any,
  email: string,
  backoff: readonly number[]
): Promise<void> {
  if (await visible(device, USE_CODE, 2000)) {
    await device.tapOn({ text: USE_CODE })
  }
  await passwordChoiceShown(device)
  await formLive(device, email, backoff)
  for (const ms of backoff) {
    await tapUsePassword(device)
    if (await visible(device, USE_CODE, ms)) return
  }
  await device.assertVisible({ text: USE_CODE, timeout: 1000 })
}

/**
 * Types the address and password (`typeIntoField` taps each field by its
 * id, confirms it holds focus where the tree says, and erases what it holds
 * first) and sends the form. iOS submits from the password field's Go key.
 * Android leaves the keyboard over the button, so it is dismissed and the
 * button is tapped. Hiding the keyboard on iOS sends Return, which submits
 * that same field. Nothing hides it before the password is in: Return in
 * the e-mail field sends the form too. So before it taps the password
 * field `typeIntoField` drags the form until the field is clear of the
 * keyboard and any bar on it (on the sign-in card, shorter than the
 * screen, that drag puts the keyboard away); a tap still refused as
 * covered hides the keyboard only on Android, and on iOS scrolls.
 * Only a keyboard that is up is hidden: with none up, Android's hide is
 * Back, which takes the app off the screen. One that cannot be told is
 * hidden, as before.
 */
async function sendCredentials(
  device: any,
  account: Pick<FixtureAccount, 'email' | 'password'>,
  mark: string,
  focus: TypingTiming | undefined
): Promise<void> {
  await typeIntoField(device, EMAIL_FIELD, account.email, focus)
  await typeIntoField(device, PASSWORD_FIELD, account.password, focus)
  if (await visible(device, mark, 2000)) return
  // Safari's form toolbar (Previous, Next, Done) and its keyboard cover the
  // form's button on a phone, and a Device Farm iPhone's driver hides the
  // keyboard but not the toolbar. Its Done puts both away and sends nothing.
  if (await formToolbarUp(device))
    await device.tapOn({ id: 'Done' }).catch(() => undefined)
  if (await onCloudAndroid(device)) {
    // Appium's hideKeyboard sends the app behind the launcher on a Device
    // Farm Android phone; the keyboard's action key in the password field
    // sends the form (LoginScreen's onSubmitEditing) and hides nothing.
    if (typeof device.pressKey === 'function') {
      await device.pressKey({ key: 'Enter' }).catch(() => undefined)
      if (await visible(device, mark, 2000)) return
    }
  } else if (
    typeof device.hideKeyboard === 'function' &&
    (await keyboardShowing(device)) !== false
  ) {
    await device.hideKeyboard()
    if (await visible(device, mark, 2000)) return
  }
  // Return may have sent the form already (Safari's does, and its home can
  // take longer than the look above to show), so only a button still there
  // is tapped, and one gone between the look and the tap was sent.
  if (!(await visible(device, SIGN_IN_BUTTON, 1000))) return
  // Plain text: a browser looks among its buttons first, where a regex
  // would find the header's own "Sign in" title before the form's button.
  // A cloud phone's Appium driver takes the first element labelled so,
  // which on an iPhone is the title above the form (maestro-d 3.4.7), so
  // there the button is the "Sign in" below the password field.
  const button = onCloudPhone(device)
    ? { text: 'Sign in', below: { id: PASSWORD_FIELD.id } }
    : { text: 'Sign in' }
  await device.tapOn(button).catch(async (error: unknown) => {
    if (await visible(device, SIGN_IN_BUTTON, 500)) throw error
  })
}

export interface SignInOptions {
  /** The backoff while the form answers busy; `busyRetry.ts`'s by default. */
  busy?: BusyRetryOptions
  /** How long a tapped field has to take focus, and its slow typing; `typeIntoField`'s by default. */
  focus?: TypingTiming
  /** The waits for a live form and between taps on "Use a password instead"; FORM_BACKOFF_MS by default. */
  formBackoffMs?: readonly number[]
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
  forgetSignIn(device)
  const mark = signedInMark(account)
  // On a cloud phone the app may be sent behind the launcher mid-form; the
  // app in front now is the one each try brings back first.
  const app = onCloudPhone(device) ? await foregroundApp(device) : undefined
  let sent = false
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const last = attempt === TRIES
    const signedIn = await retryWhileBusy(
      'Signing in through the password form',
      async () => {
        await keepAppInFront(device, app)
        // A try that got in after its wait has nothing left to do.
        if (sent && (await visible(device, mark, 1000))) return true
        await openPasswordForm(
          device,
          account.email,
          options.formBackoffMs ?? FORM_BACKOFF_MS
        )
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
