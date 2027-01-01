import { launchAppFresh } from '../core/cloudPhone'
import { formToolbarUp } from '../core/keyboard'
import { BlockedError } from '../core/result'
import { closeSavedPasswordSheet } from '../core/savedPasswordSheet'
import { forgetSignIn } from '../core/signedInHere'
import { EMAIL_FIELD, PASSWORD_FIELD } from '../core/signIn'
import type { Surface } from '../core/spec'
import { type FocusNode, readTextField, typeIntoField } from '../core/typeInto'

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export const SAFARI = 'com.apple.mobilesafari'

/** The phone browser a web surface runs in, by its app id. */
export function browserAppOf(surface: Surface): {
  platform: 'ios' | 'android'
  appId: string
} {
  if (surface === 'web-safari-ios') return { platform: 'ios', appId: SAFARI }
  if (surface === 'web-chrome-android')
    return { platform: 'android', appId: 'com.android.chrome' }
  throw new BlockedError(`${surface} is not a phone browser`)
}

/** The pauses `openInSafari` takes: a test passes zeros. */
export interface SafariTiming {
  /** After a tap on the address bar, for its field to take the keyboard. */
  stepMs?: number
  /** After the address is sent, before the app in front is looked at. */
  settleMs?: number
}

/** The app in front, by its bundle id, or undefined when the driver cannot tell. */
async function frontApp(m: any): Promise<string | undefined> {
  if (typeof m.state !== 'function') return undefined
  try {
    const state = (await m.state()) as { foregroundApp?: unknown } | undefined
    return typeof state?.foregroundApp === 'string'
      ? state.foregroundApp
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether Safari's front tab is a private one. Safari names each tab's
 * document `TabDocument?…&IsPrivate=<bool>&…` in its tree.
 */
export async function privateTabInFront(m: any): Promise<boolean> {
  return namesPrivate(await tabDocuments(m))
}

function namesPrivate(tabs: string[]): boolean {
  return tabs.some(id => /[?&]IsPrivate=true(&|$)/.test(id))
}

/** The names of the tab documents Safari's tree lists. */
async function tabDocuments(m: any): Promise<string[]> {
  const walk = (node: any): string[] => {
    if (node == null) return []
    if (Array.isArray(node)) return node.flatMap(walk)
    const id = String(node.id ?? '')
    return [
      ...(id.startsWith('TabDocument?') ? [id] : []),
      ...walk(node.children)
    ]
  }
  return walk(await m.hierarchy())
}

/**
 * `privateTabInFront`, looked for again, twice at most, while the tree cannot
 * be read or names no tab at all: just after Safari starts, a slow page in
 * front can keep the first look from being read, or it gives the home screen.
 * The first look that names a tab answers.
 */
async function privateTabSeen(m: any, stepMs: number): Promise<boolean> {
  for (let again = 2; again > 0; again--) {
    const tabs = await tabDocuments(m).catch(() => [])
    if (tabs.length > 0) return namesPrivate(tabs)
    await sleep(stepMs)
  }
  return await privateTabInFront(m)
}

/** Taps Safari's address: the capsule at the window's foot (iOS 26 and later), else its address field. */
async function tapAddress(m: any): Promise<void> {
  try {
    await m.tapOn({ id: 'TabBarItemTitle', timeout: 3000 })
  } catch {
    // The bar is up already, or Safari draws its address field alone.
    await m.tapOn({ id: 'URL', timeout: 3000 })
  }
}

/** Puts away the keyboard Safari holds up for a field, by its toolbar's Done. */
async function closeFormToolbar(m: any, stepMs: number): Promise<void> {
  if (!(await formToolbarUp(m))) return
  await m.tapOn({ id: 'Done', timeout: 2000 }).catch(() => undefined)
  await sleep(stepMs)
}

/** How long the saved-password sheet may take to rest, and again to go. */
const SHEET_MS = 5000

/**
 * Closes iOS's saved-password sheet over the page in front (an earlier run's
 * sign-in form, its field focused), which hides Safari's address bar. Answers
 * whether it closed one; the saved account is never filled in.
 */
async function closePasswordSheet(m: any): Promise<boolean> {
  const flat = (node: FocusNode): FocusNode[] => [
    node,
    ...(node.children ?? []).flatMap(flat)
  ]
  return await closeSavedPasswordSheet(
    m,
    "Safari's address",
    async () => {
      try {
        return flat(await m.hierarchy())
      } catch {
        return []
      }
    },
    SHEET_MS
  )
}

/**
 * Types `url` into Safari's own address bar and sends it. iOS opens a
 * universal link only when another app hands the address over (maestro-d's
 * `openLink` on an iPhone is WebDriverAgent's `/url`, the system's handler),
 * never for an address typed in Safari, so the installed TeamStation app
 * cannot claim the page.
 */
async function typeAddress(m: any, url: string, stepMs: number): Promise<void> {
  // A run cut off mid-typing leaves Safari editing a half-typed address,
  // with the keyboard's toolbar up and neither address id there; every later
  // run's tap on the address then failed (2026-12-01). The toolbar's Done puts
  // it away first, as it does a keyboard a page's field holds.
  await closeFormToolbar(m, stepMs)
  try {
    await tapAddress(m).catch(async (error: unknown) => {
      if (!(await closePasswordSheet(m))) throw error
      await sleep(stepMs)
      await closeFormToolbar(m, stepMs)
      await tapAddress(m)
    })
  } catch (error) {
    // A field of the page in front holds the keyboard (another run's sign-in
    // form): Safari then draws its address only as a pill above the
    // keyboard's toolbar, in neither id. The toolbar's Done puts the
    // keyboard away; Return would send the page's form instead.
    try {
      await m.tapOn({ id: 'Done', timeout: 2000 })
      await sleep(stepMs)
      await tapAddress(m)
    } catch {
      // Or Safari's tab menu is open over a page that hides Safari's bars
      // (another run's scoring screen): its New Tab opens an empty tab,
      // and no other run's page stays in front. A new tab may hold its
      // address ready for typing already, in neither id.
      try {
        await m.tapOn({ text: '^New Tab$', timeout: 2000 })
      } catch {
        throw error
      }
      await sleep(stepMs)
      await tapAddress(m).catch(() => undefined)
    }
  }
  await sleep(stepMs)
  // The tap selects the address there, so what is typed replaces it.
  await m.inputText({ text: url })
  await m.pressKey({ key: 'Enter' })
}

/** Bidirectional marks Safari puts before the host its address bar shows. */
const MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * The host or address Safari's bar shows, from the driver's raw tree: the
 * capsule's value on iOS 26 and later, the address field's before. Nothing
 * when the driver gives no raw tree or no value, and then nothing is checked.
 */
async function shownAddress(m: any): Promise<string | undefined> {
  const shown =
    (await readTextField(m, 'TabBarItemTitle')) ??
    (await readTextField(m, 'URL'))
  const text = shown?.replace(MARKS, '').trim()
  return text === '' ? undefined : text
}

/**
 * Opens `url` in Safari's front tab, in Safari itself: Safari is started
 * afresh and the address typed into its bar, so neither a universal link
 * into an installed app nor another app (Wallet came forward once) takes
 * the page. A private front tab is refused, not used. When another app is
 * in front afterwards, Safari is started again and the address typed once
 * more; a second time fails, naming the app in front.
 *
 * Safari is stopped before each launch (its tabs and cookies stay). One
 * kept running from run to run reached a state where XCUITest read every
 * element of the page as not displayed and a tap on one did nothing, while
 * a tap at its point worked; a Safari started afresh was rid of it (an
 * iPhone on iOS 26.5, 2026-12-02). Pages opened by link one after another
 * bring that state on too (`signedOut` in `scorerSheets.ts`), so a page
 * whose elements are tapped, as the sign-in form's are, is opened here.
 */
export async function openInSafari(
  m: any,
  url: string,
  timing: SafariTiming = {}
): Promise<void> {
  const { stepMs = 1000, settleMs = 3000 } = timing
  for (let attempt = 1; ; attempt++) {
    await m.launchApp({ appId: SAFARI, stopApp: true })
    await sleep(stepMs)
    if (await privateTabSeen(m, stepMs))
      throw new Error(
        "Safari's front tab is private: a run keeps to a normal tab, so switch Safari out of Private browsing on this phone"
      )
    await typeAddress(m, url, stepMs)
    await sleep(settleMs)
    const front = await frontApp(m)
    if (front == null || front === SAFARI) {
      // A typed address that did not take leaves the tab as it was: another
      // run's page, on another lane's stack.
      const shown = await shownAddress(m)
      if (shown == null || shown.includes(new URL(url).host)) return
      if (attempt === 2)
        throw new Error(
          `Safari still shows ${shown}, not ${new URL(url).host}, after ${url} was typed in twice`
        )
      continue
    }
    if (attempt === 2)
      throw new Error(
        `Opening ${url} in Safari left ${front} in front instead, twice`
      )
  }
}

/**
 * Opens `url` in the phone browser of `surface` on the device the role's
 * lease names: the browser is brought forward and the address opened in it,
 * so the page is the web app as a person on that phone has it. Driven, as
 * any device is, through maestro-d (`tapOn`, `inputText`, `assertVisible` on
 * the web view's accessibility tree). Safari's address is typed into its
 * bar (`openInSafari`); Chrome's is handed to it with `openLink`.
 */
export async function openMobileBrowser(
  surface: Surface,
  attach: (options: Record<string, unknown>) => Promise<any>,
  url: string,
  timing: SafariTiming & { firstRunMs?: number } = {}
): Promise<any> {
  const { platform, appId } = browserAppOf(surface)
  const m = await attach({ platform, appId })
  // As a phone is held: a shared phone can be left on its side.
  await m.run([{ setOrientation: 'PORTRAIT' }]).catch(() => undefined)
  if (platform === 'ios') {
    // Safari cannot be cleared from here: whoever it still has signed in is
    // signed out before a sign-in (`signedInAlready`).
    await openInSafari(m, url, timing)
    return m
  }
  // Android's Chrome starts clean, no session or tab of an earlier run kept.
  await launchAppFresh(m, { appId })
  await pastFirstRun(m)
  await m.openLink({ link: url, browser: true })
  // Some of Chrome's questions rise a moment after the page opens.
  await sleep(timing.firstRunMs ?? 4000)
  await pastFirstRun(m)
  return m
}

/**
 * A browser on a phone that has not been set up asks first: Chrome's
 * sign-in and its notification and search-engine choices. Each is answered
 * the way a person who only wants the page would.
 */
export const FIRST_RUN = [
  'Use without an account',
  // Chrome 158's "Make Chrome your own" sheet after a cleared start.
  'Stay signed out',
  'Accept & continue',
  'No thanks',
  'No, thanks',
  'Got it',
  'Not now'
]

export async function pastFirstRun(m: any): Promise<void> {
  for (let round = 0; round < 4; round++) {
    let answered = false
    for (const text of FIRST_RUN) {
      try {
        await m.assertVisible({ text, timeout: 1500 })
        await m.tapOn({ text })
        answered = true
      } catch {
        // Not asked.
      }
    }
    if (!answered) return
  }
}

/**
 * Moves the page up once more, clear of the app's bar, which floats over its
 * foot. Swiped in the window's middle: a swipe from its foot starts on
 * Safari's address bar.
 */
export async function clearOfBar(m: any): Promise<void> {
  await m.swipe({ start: '50%,60%', end: '50%,35%' })
  await sleep(800)
}

/** A field's centre, from a node's bounds, as a tap point. */
export function centre(bounds: {
  x: number
  y: number
  width: number
  height: number
}): string {
  return `${Math.round(bounds.x + bounds.width / 2)},${Math.round(bounds.y + bounds.height / 2)}`
}

/**
 * The page's text inputs, top to bottom, the browser's own address bar
 * left out. In a phone browser a web field carries no name of its own (the
 * label drawn above it is another node), so it is found where it is.
 */
export async function pageFields(
  m: any
): Promise<Array<{ bounds: any; type: string; id: string }>> {
  const found: Array<{ bounds: any; type: string; id: string }> = []
  const walk = (node: any): void => {
    if (node == null) return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    const attributes = node.attributes ?? {}
    const type = String(node.type ?? attributes.class ?? '')
    const id = String(node.id ?? attributes['resource-id'] ?? '')
    if (
      /EditText|TextField|SecureTextField/.test(type) &&
      !/url_bar|^URL$|^Address$|TabBarItemTitle/i.test(id) &&
      node.bounds != null
    )
      found.push({ bounds: node.bounds, type, id })
    walk(node.children)
  }
  walk(await m.hierarchy())
  return found
    .filter(field => field.bounds.y > 200)
    .sort((a, b) => a.bounds.y - b.bounds.y)
}

/**
 * Empties a field of the sign-in form in Safari by its own "Clear <label>"
 * button, which the form shows only while the field holds text, and puts
 * the caret back in it. Backspacing (`eraseText`) left characters behind in
 * Safari's secure field.
 */
async function emptyField(m: any, label: string): Promise<void> {
  const clear = `^Clear ${label}$`
  try {
    await m.assertVisible({ id: clear, timeout: 1000 })
  } catch {
    return
  }
  await m.tapOn({ id: clear })
  await sleep(500)
  await m.tapOn({ id: `^${label}$` })
  await sleep(500)
}

/** How long the password form may take to show after the tap that opens it. */
const FORM_MS = 5000

/**
 * Whether the page lists the password form's fields: in Safari the one named
 * Password, in Chrome, which names none, two where the code form has one.
 */
async function passwordFieldsShown(m: any, ios: boolean): Promise<boolean> {
  const until = Date.now() + FORM_MS
  for (;;) {
    const fields = await pageFields(m)
    const shown = ios
      ? fields.some(field => field.id === PASSWORD_FIELD.name)
      : fields.length >= 2
    if (shown) return true
    if (Date.now() >= until) return false
    await sleep(500)
  }
}

/**
 * Turns the sign-in form from its e-mail code to its password. Both forms
 * have an e-mail field, so a tap the page did not take is seen here, before
 * the password is typed into the wrong form. In Safari the password form is
 * open once its Password field is listed: the button alone can be out of
 * view. Chrome's fields have no names, so there the button is gone and the
 * page lists two fields.
 */
async function openPasswordForm(m: any, ios: boolean): Promise<void> {
  const button = 'Use a password instead'
  let failure: Error | undefined
  const failed = (error: unknown): Error =>
    error instanceof Error ? error : new Error(String(error))
  for (let attempt = 0; attempt < 3; attempt++) {
    failure = undefined
    // The form opens with its e-mail field focused. With Safari's toolbar on
    // Top the page sits lower, and the keyboard's toolbar covers the button.
    await closeFormToolbar(m, 1000)
    try {
      await m.tapOn({ text: button })
    } catch (error) {
      // Gone already when the page took the last tap late: checked below.
      failure = failed(error)
    }
    await sleep(1500)
    try {
      if (!ios) await m.assertNotVisible({ text: button, timeout: 5000 })
      if (await passwordFieldsShown(m, ios)) return
    } catch (error) {
      failure ??= failed(error)
    }
  }
  throw new Error(
    `the password form did not open after 3 taps on "${button}"${failure == null ? '' : `: ${failure.message}`}`,
    { cause: failure }
  )
}

/** The password form in a phone's browser. */
export async function signInOnPhone(
  m: any,
  account: { email: string; password: string },
  origin: string,
  /**
   * Safari names each field by its label, and a field is tapped by that
   * name only: a tap at a place can reach Safari's own address bar, and
   * what is typed there goes to a web search.
   */
  ios: boolean
): Promise<void> {
  forgetSignIn(m)
  // The browser keeps the last run's session: out of it first, from the
  // account page, which shows the sign-in form instead when there is none.
  // Safari's addresses are typed into its bar, out of the installed app's reach.
  const go = async (url: string): Promise<void> => {
    if (ios) await openInSafari(m, url)
    else await m.openLink({ link: url, browser: true })
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    await go(`${origin}/account`)
    await sleep(3000)
    await pastFirstRun(m)
    const signedOut: boolean = await m
      .assertVisible({ text: 'Sign in to TeamStation', timeout: 5000 })
      .then(
        () => true,
        () => false
      )
    if (signedOut) break
    try {
      // Past every team an administrator holds, which can be many.
      await m.scrollUntilVisible({
        element: { text: 'Sign out' },
        direction: 'DOWN',
        speed: 100,
        timeout: 240000
      })
      await clearOfBar(m)
      await m.tapOn({ text: 'Sign out' })
      await sleep(3000)
    } catch {
      // Not on the page yet: looked for again.
    }
  }
  // A phone's window can hold the form below the fold.
  await go(`${origin}/`)
  await sleep(2000)
  await pastFirstRun(m)
  await m.scrollUntilVisible({
    element: { text: 'Use a password instead' },
    direction: 'DOWN',
    timeout: 30000
  })
  await openPasswordForm(m, ios)
  // A password Safari's field would not take is left to the form's own
  // tries below, which empty the field with its Clear button (backspacing
  // leaves characters in it); the last such miss is the failure.
  let missed: Error | undefined
  const typePassword = async (): Promise<void> => {
    missed = await typeIntoField(m, PASSWORD_FIELD, account.password).then(
      () => undefined,
      (error: unknown) =>
        error instanceof Error ? error : new Error(String(error))
    )
  }
  if (ios) {
    await m.tapOn({ id: 'E-mail address' })
    await sleep(1000)
    // Safari can leave or fill text in either field (a saved login, a
    // run's leftovers), and typing adds to it. The form's own clear
    // button empties a field that holds anything. `typeIntoField` then
    // taps the field, waits for it to hold still, types, reads it back and
    // types again what was lost: typed whole and unread, an iPhone on iOS
    // 27 left the password empty after all three of this form's tries.
    await emptyField(m, 'E-mail address')
    await typeIntoField(m, EMAIL_FIELD, account.email)
    // On by the keyboard's Next, as on develop: the password field is under
    // the keyboard. The iPad keyboard may omit Next while the labelled
    // password field remains visible; that field is tapped instead.
    try {
      await m.tapOn({ id: 'Next', timeout: 5000 })
    } catch {
      await m.tapOn({ id: '^Password$', timeout: 5000 })
    }
    await sleep(500)
    await emptyField(m, 'Password')
    await typePassword()
  } else {
    const fields = await pageFields(m)
    if (fields.length < 2)
      throw new Error(`the password form shows ${fields.length} fields`)
    await m.tapOn({ point: centre(fields[0].bounds) })
    await m.eraseText({ characters: 80 }).catch(() => undefined)
    await m.inputText({ text: account.email })
    // The keyboard covers the next field: put away, the field is tapped,
    // found again where the page moved to.
    await m.hideKeyboard().catch(() => undefined)
    await sleep(800)
    const password = (await pageFields(m))[1]
    if (password == null) throw new Error('no password field')
    await m.tapOn({ point: centre(password.bounds) })
    await m.inputText({ text: account.password })
  }
  // Sent from the keyboard, as a person on a phone sends the form.
  await m.pressKey({ key: 'Enter' })
  // Signed in: the sign-in form is gone. A phone's keyboard can drop a
  // key, so the password is typed again, up to twice more.
  for (let attempt = 0; ; attempt++) {
    try {
      await m.assertNotVisible({
        text: 'Sign in to TeamStation',
        timeout: 30000
      })
      break
    } catch (caught: unknown) {
      if (attempt === 2) throw missed ?? caught
    }
    await m.hideKeyboard().catch(() => undefined)
    if (ios) {
      await m.tapOn({ id: '^Password$' })
      await sleep(500)
      await emptyField(m, 'Password')
      await typePassword()
    } else {
      const password = (await pageFields(m))[1]
      if (password == null) throw new Error('no password field to type again')
      await m.tapOn({ point: centre(password.bounds) })
      await sleep(800)
      await m.eraseText({ characters: 80 }).catch(() => undefined)
      await sleep(500)
      await m.inputText({ text: account.password })
    }
    await sleep(500)
    await m.hideKeyboard().catch(() => undefined)
    // Gone already when the keyboard's return signed in: checked above.
    await m.tapOn({ text: 'Sign in', index: 1 }).catch(() => undefined)
  }
  await sleep(2000)
}
