import { clearOfBar } from '../rigs/mobileWeb'
import type { Surface } from './spec'

/**
 * Who a screen has signed in, and signing out whoever else it holds. A
 * browser or app can keep an earlier run's session: coach-game run 49 went
 * on as another account, and Safari on a hub iPhone keeps its site data
 * from one run to the next.
 */

/** The account button every signed-in layout shows: "Account, <name>". */
const ACCOUNT_BUTTON = /^Account, (.+?)(, notifications waiting)?$/
/** What only the sign-in screen shows. */
const SIGN_IN_FORM: readonly string[] = [
  'Sign in to TeamStation',
  'Use a password instead',
  'Use a sign-in code'
]

/** A node of maestro-d's normalized hierarchy, as far as a label goes. */
interface LabelNode {
  text?: string
  accessibilityText?: string
  children?: LabelNode[]
}

function labelsOf(node: LabelNode | undefined): string[] {
  if (node == null) return []
  return [
    node.accessibilityText ?? node.text ?? '',
    ...(node.children ?? []).flatMap(labelsOf)
  ]
}

/** How long `signedOutUnlessAs` looks at a screen, and between its looks. */
export interface AccountLook {
  /** For the sign-in form or the account button to show. */
  lookMs?: number
  /** For the sign-in form once Sign out was tapped. */
  signOutMs?: number
  pollMs?: number
}

async function shows(m: any, text: string, timeout: number): Promise<boolean> {
  return await m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )
}

/**
 * Who the screen has signed in: the name the account button reads,
 * `undefined` on the sign-in form or a screen that shows neither, or `''`
 * when an account button is there and its name cannot be read.
 */
export async function signedInName(
  m: any,
  timeout: number,
  pollMs = 500
): Promise<string | undefined> {
  const until = Date.now() + timeout
  for (;;) {
    const labels = labelsOf((await m.hierarchy()) as LabelNode)
    if (labels.some(label => SIGN_IN_FORM.includes(label))) return undefined
    for (const label of labels) {
      const name = ACCOUNT_BUTTON.exec(label)?.[1]
      if (name != null) return name
    }
    if (Date.now() >= until) break
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
  // A browser's hierarchy can leave the button's name out: maestro-d's own match.
  return await m
    .assertVisible({ text: ACCOUNT_BUTTON.source, timeout: 1000 })
    .then(
      () => '',
      () => undefined
    )
}

/**
 * Taps the account page's Sign out (`text`), already scrolled into view. A
 * scroll stops once it shows, at the screen's foot, under what floats there:
 * the app's tab bar, Safari's address bar, the offline banner. A tap there
 * lands on them: it opens the Videos tab, or edits Safari's address. So the
 * page moves up clear of them first, and back to Sign out if that took it
 * past. Then the app's ask, when edits this device has not sent
 * would go too, is answered.
 */
export async function tapSignOut(m: any, text: string): Promise<void> {
  forgetSignIn(m)
  await clearOfBar(m)
  if (!(await shows(m, text, 1000)))
    await m.scrollUntilVisible({ element: { text }, direction: 'UP' })
  await m.tapOn({ text })
  if (await shows(m, '^Sign Out\\?$', 2000))
    await m.tapOn({ text: '^Sign Out$' })
}

/** Opens the account page: the account button, then the phone header's menu row, when it shows one. */
async function openAccountPage(m: any): Promise<void> {
  await m.tapOn({ text: ACCOUNT_BUTTON.source })
  // The phone header's button opens a menu, whose Account row opens the page.
  if (await shows(m, '^Account$', 3000)) await m.tapOn({ text: '^Account$' })
}

/**
 * The account each device was signed in to by this process, by address.
 * Display names are no identity: seeds reuse invented people (one
 * follower name is in every world), so a browser still signed in from an
 * earlier run, as another seed's same-named person, read as the wanted
 * account and a later row acted as someone else (stats-gate passed alone,
 * failed in sweeps).
 */
const signedInHere = new WeakMap<object, string>()

/** An account as signing in knows it: its name on screen, and its address. */
export interface AccountRef {
  displayName?: string
  email?: string
}

/**
 * Forgets what `device` was noted signed in to: whatever signs it out or
 * in other than `signInUnlessSignedIn` changes who it holds.
 */
export function forgetSignIn(device: any): void {
  signedInHere.delete(device)
}

/**
 * Notes that `device` is signed in to `account` by this process; an
 * account without an address leaves nothing noted.
 */
export function noteSignedIn(device: any, account: AccountRef): void {
  if (account.email == null) signedInHere.delete(device)
  else signedInHere.set(device, account.email)
}

/**
 * Leaves the screen on the sign-in form unless `displayName` is the one
 * signed in: whoever else the account button names is signed out through
 * the app's own Sign out, from the account page. Answers whether
 * `displayName` is already signed in, so the form is not looked for; with
 * no `displayName`, anyone signed in is signed out.
 */
export async function signedOutUnlessAs(
  m: any,
  displayName: string | undefined,
  look: AccountLook = {}
): Promise<boolean> {
  const { lookMs = 10000, signOutMs = 20000, pollMs = 500 } = look
  const name = await signedInName(m, lookMs, pollMs)
  if (name == null) {
    signedInHere.delete(m)
    return false
  }
  if (displayName != null && name === displayName) return true
  await openAccountPage(m)
  // At the foot of a long page, past every team the account holds. A tap
  // that lands while a screen is still sliding away is lost, the old screen
  // left with its account button: then the page is opened once more.
  try {
    await m.scrollUntilVisible({
      element: { text: '^Sign out$' },
      direction: 'DOWN',
      timeout: 15000
    })
  } catch (error) {
    if (!(await shows(m, ACCOUNT_BUTTON.source, 1000))) throw error
    await openAccountPage(m)
    await m.scrollUntilVisible({
      element: { text: '^Sign out$' },
      direction: 'DOWN',
      timeout: 60000
    })
  }
  await tapSignOut(m, '^Sign out$')
  if ((await signedInName(m, signOutMs, pollMs)) != null)
    throw new Error(
      `Still signed in as ${name === '' ? 'another account' : name} after Sign out`
    )
  signedInHere.delete(m)
  return false
}

/**
 * Before `ctx.signIn` on a phone's browser: the browser keeps the last
 * run's site data, so whoever it still has signed in is signed out first,
 * unless this process signed `account` in on it (`noteSignedIn`) and the
 * account button still names it. Answers whether `account` is signed in
 * already, so the form need not be filled. Other surfaces start clean (a
 * cleared app, the runner's own browser) and answer false at once.
 */
export async function signedInAlready(
  surface: Surface,
  device: any,
  account: AccountRef,
  look?: AccountLook
): Promise<boolean> {
  if (surface !== 'web-safari-ios') return false
  const ours =
    account.email != null && signedInHere.get(device) === account.email
  return await signedOutUnlessAs(
    device,
    ours ? account.displayName : undefined,
    look
  )
}

/**
 * `ctx.signIn`'s sign-in: on a phone's browser, kept when this process
 * signed `account` in there already (`signedInAlready`), else `signIn`;
 * the account is noted once it is signed in.
 */
export async function signInUnlessSignedIn<A extends AccountRef>(
  surface: Surface,
  device: any,
  account: A,
  signIn: (device: any, account: A) => Promise<unknown>
): Promise<void> {
  if (!(await signedInAlready(surface, device, account)))
    await signIn(device, account)
  noteSignedIn(device, account)
}
