import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type {
  FixtureAccount,
  FixtureManifest
} from '../../src/server/dev/fixtures/accounts'
import { BlockedError, HarnessError } from './result'
import { runSeatCommand } from './seatLog'
import type { HandedSettings } from './settings'
import { forgetSignIn } from './signedInHere'
import { typeInto } from './typeInto'

/**
 * What a fixture made, as the fixtures script writes it. A manifest holds
 * passwords, so one for a world stays in the running scenario's memory, and
 * only `baseline`'s is ever on disk, mode 0600.
 */
export type { FixtureAccount, FixtureManifest }

export function requireMailbox(settings: HandedSettings): string {
  if (settings.mailbox == null) {
    throw new BlockedError(
      'no test mailbox: the handed settings have no mailbox'
    )
  }
  return settings.mailbox
}

/** Runs the fixtures script against the database in `cwd`'s server configuration. */
export function runLocalFixture(
  root: string,
  cwd: string,
  world: string,
  mailbox: string
): FixtureManifest {
  const ran = spawnSync(
    process.execPath,
    [
      '-r',
      require.resolve('sucrase/register'),
      join(root, 'src/server/dev/fixtures/cli.ts'),
      world,
      '--json',
      '--mailbox',
      mailbox
    ],
    { cwd, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } }
  )
  if (ran.status !== 0) {
    throw new HarnessError(`Fixture ${world} failed: ${ran.stderr}`)
  }
  return JSON.parse(ran.stdout) as FixtureManifest
}

/** Asks the seat's command to seed a world, and reads the manifest it prints. */
export function runSeatFixture(
  settings: HandedSettings,
  seat: string,
  world: string
): FixtureManifest {
  if (settings.seatCommand == null) {
    throw new BlockedError(
      'a seat stack needs --seat-command <path> (or TS_E2E_SEAT_COMMAND): the handed settings have no seatCommand'
    )
  }
  const output = runSeatCommand(settings.seatCommand, [
    'seed',
    world,
    '--seat',
    seat
  ])
  try {
    return JSON.parse(output) as FixtureManifest
  } catch {
    throw new HarnessError(`seat seed ${world} printed no manifest`)
  }
}

export function writeManifestFile(
  path: string,
  manifest: FixtureManifest
): void {
  writeFileSync(path, JSON.stringify(manifest), { mode: 0o600 })
}

/**
 * Where `baseline`'s manifest is for this target. Only the tester seat and an isolated
 * stack have one: a branch seat holds a production copy, which `baseline` refuses.
 */
export function baselineManifestPath(
  settings: HandedSettings,
  target: { kind: string; seat?: string; dir?: string }
): string | undefined {
  if (target.kind === 'isolated') {
    return target.dir == null ? undefined : join(target.dir, 'baseline.json')
  }
  if (target.kind === 'seat' && target.seat === 'tester') {
    return settings.seatManifest
  }
  return undefined
}

export function readBaselineManifest(
  path: string | undefined
): FixtureManifest | undefined {
  if (path == null || !existsSync(path)) return undefined
  return JSON.parse(readFileSync(path, 'utf8')) as FixtureManifest
}

/** A role's account from the worlds this scenario seeded, then from `baseline`. */
export function findAccount(
  role: string,
  worlds: FixtureManifest[],
  baseline: FixtureManifest | undefined
): FixtureAccount {
  for (const manifest of [...worlds].reverse()) {
    const found = manifest.accounts[role]
    if (found != null) return found
  }
  const found = baseline?.accounts[role]
  if (found != null) return found
  throw new BlockedError(
    `no account for role "${role}": seed a world that has it, or use a target with baseline`
  )
}

/** The phone header's mark of a signed-in home. */
const PHONE_MARK = 'TeamStation menu'
/**
 * A wide window's mark of a signed-in home: its navigation sidebar
 * (`AppSidebar`'s testID), which replaces the header's TeamStation menu
 * there and is drawn only in the signed-in shell.
 */
const SIDEBAR_MARK = { id: 'navigation-sidebar' }
const USE_PASSWORD = 'Use a password instead'
/**
 * The dismiss button of Android's "Save password to Google Password
 * Manager?" sheet, which can cover the app once the form is sent.
 */
const NOT_NOW = 'Not now'
/** How long a send waits for that sheet before going on without it. */
const SAVE_SHEET_MS = 2000
/** The password form's own button, and how long a look for it may take before it counts as gone. */
const SIGN_IN = 'Sign in'
const SIGN_IN_BUTTON_MS = 1000
/** How long the button may take to scroll into view before it is tapped where it is. */
const SIGN_IN_SCROLL_MS = 3000
/**
 * The account button, "Account, <name>" (with ", notifications waiting"
 * while some are): the phone header's opens its menu, whose Account row
 * opens the account page; the wide sidebar's opens the page itself.
 */
const ACCOUNT_BUTTON = '^Account, .+$'
const ACCOUNT_ROW = '^Account$'
/** The account page's own sign-out, at its foot (`AccountScreen.tsx`). */
const SIGN_OUT = '^Sign out$'
/** The app asks first when edits this device has not sent would go with the account. */
const SIGN_OUT_CONFIRM_TITLE = '^Sign Out\\?$'
const SIGN_OUT_CONFIRM = '^Sign Out$'

async function seen(
  device: any,
  selector: { text?: string; id?: string },
  timeout: number
): Promise<boolean> {
  return await device.assertVisible({ ...selector, timeout }).then(
    () => true,
    () => false
  )
}

async function visible(
  device: any,
  text: string,
  timeout: number
): Promise<boolean> {
  return await seen(device, { text }, timeout)
}

/**
 * Whether the home is showing. The default mark is the phone header's; a
 * wide window's sidebar counts too, and so does the account button, which
 * every signed-in layout shows (the phone web's home among them). A
 * caller's own mark is the only one.
 */
async function signedIn(
  device: any,
  signedInText: string,
  timeout: number
): Promise<boolean> {
  if (await visible(device, signedInText, timeout)) return true
  if (signedInText !== PHONE_MARK) return false
  if (await seen(device, SIDEBAR_MARK, 1000)) return true
  return await visible(device, ACCOUNT_BUTTON, 1000)
}

/**
 * Signs out whoever the page holds, through the app's own Sign out on the
 * account page: the app has no sign-out link or parameter to open instead.
 * It ends on the sign-in form.
 */
async function signOutFirst(device: any): Promise<void> {
  await device.tapOn({ text: ACCOUNT_BUTTON })
  if (await visible(device, ACCOUNT_ROW, 3000)) {
    await device.tapOn({ text: ACCOUNT_ROW })
  }
  // At the foot of a long page, past every team the account holds.
  if (typeof device.scrollUntilVisible === 'function') {
    await device.scrollUntilVisible({
      element: { text: SIGN_OUT },
      direction: 'DOWN',
      timeout: 60000
    })
  } else {
    await device.assertVisible({ text: SIGN_OUT, timeout: 15000 })
  }
  await device.tapOn({ text: SIGN_OUT })
  if (await visible(device, SIGN_OUT_CONFIRM_TITLE, 2000)) {
    await device.tapOn({ text: SIGN_OUT_CONFIRM })
  }
}

/** Taps the save-password sheet's "Not now" when it shows; costs one bounded look when it doesn't. */
async function dismissSavePassword(device: any): Promise<void> {
  if (await visible(device, NOT_NOW, SAVE_SHEET_MS)) {
    await device.tapOn({ text: NOT_NOW })
  }
}

/**
 * Types the address and password into fields that may still hold a previous
 * try, and sends the form: the Go key or Return first, then Enter, then the
 * "Sign in" button while it is still there. A phone keyboard sometimes drops
 * or swaps a key under the driver.
 */
async function typeCredentials(
  device: any,
  account: Pick<FixtureAccount, 'email' | 'password'>,
  signedInText: string
): Promise<void> {
  await typeInto(device, 'E-mail address', account.email)
  await typeInto(device, 'Password', account.password)
  // iOS submits from the password field's Go key. Android leaves the keyboard
  // over the button, so it is dismissed and the button is tapped. Hiding the
  // keyboard on iOS sends Return, which submits that same field.
  if (await signedIn(device, signedInText, 2000)) return
  if (typeof device.hideKeyboard === 'function') {
    await device.hideKeyboard()
    if (await signedIn(device, signedInText, 2000)) return
  }
  // On a slow phone the Go key's submit is still signing in, and the form has
  // gone: no button to tap. The caller's own wait for the home decides then.
  if (!(await visible(device, SIGN_IN, SIGN_IN_BUTTON_MS))) return
  // Enter from the password field sends the form without the button, which a
  // short window's bottom navigation can cover. A device or field that takes
  // no key leaves the form up, and the button below sends it.
  if (typeof device.pressKey === 'function') {
    await device.pressKey({ key: 'Enter' }).catch(() => undefined)
    if (await signedIn(device, signedInText, 2000)) return
    // Sent: Android's save-password sheet can cover the home, as after a tap.
    if (!(await visible(device, SIGN_IN, SIGN_IN_BUTTON_MS))) {
      await dismissSavePassword(device)
      return
    }
  }
  if (typeof device.scrollUntilVisible === 'function') {
    await device
      .scrollUntilVisible({
        element: { text: SIGN_IN },
        direction: 'DOWN',
        timeout: SIGN_IN_SCROLL_MS
      })
      .catch(() => undefined)
  }
  await device.tapOn({ text: SIGN_IN })
  await dismissSavePassword(device)
}

/**
 * The real password form, on any surface. A phone shows the header's
 * TeamStation menu once signed in and a wide window its navigation sidebar;
 * a caller's own `signedInText` is the only mark it waits for. A page
 * already signed in, as anyone, is signed out first.
 */
export async function signInWithPassword(
  device: any,
  account: Pick<FixtureAccount, 'email' | 'password'>,
  signedInText = PHONE_MARK
): Promise<void> {
  forgetSignIn(device)
  // A browser on a shared phone can still hold an earlier run's session,
  // whoever it was: it is signed out, never taken as this account's.
  if (!(await visible(device, USE_PASSWORD, 5000))) {
    // Android's save-password sheet from an earlier sign-in outlives the
    // app's restart (it is Play Services', not the app's) and covers the form.
    await dismissSavePassword(device)
    if (!(await visible(device, USE_PASSWORD, 2000))) {
      if (await signedIn(device, signedInText, 5000)) await signOutFirst(device)
      await device.assertVisible({ text: USE_PASSWORD, timeout: 30000 })
    }
  }
  await device.tapOn({ text: USE_PASSWORD })
  // The home screen's mark is only there once the password was accepted.
  // The first two tries cover a key the phone keyboard dropped; the last one reports it.
  for (let attempt = 1; attempt <= 3; attempt++) {
    // A failed try can leave the form on its code view, where "Password"
    // would find "Use a password instead"; it goes back to the password view.
    if (attempt > 1 && (await visible(device, USE_PASSWORD, 1000))) {
      await device.tapOn({ text: USE_PASSWORD })
    }
    await typeCredentials(device, account, signedInText)
    if (attempt === 3) {
      if (await signedIn(device, signedInText, 20000)) return
      // The device's own failure, naming the mark it could not find.
      await device.assertVisible({ text: signedInText, timeout: 1000 })
      return
    }
    if (await signedIn(device, signedInText, 8000)) return
  }
}

/**
 * Every id a world made, so a seat's 5xx can be claimed by the scenario it
 * names. A list (`a,b`) gives each of its ids; a count (a `…Count` key, such
 * as pending-history's `informationCount`) and an empty list give none: an
 * empty id is in every path, and a count names nothing of this world's.
 */
export function worldIdsOf(worlds: FixtureManifest[]): string[] {
  return worlds.flatMap(manifest => [
    ...Object.entries(manifest.ids)
      .filter(([key]) => !key.endsWith('Count'))
      .flatMap(([, value]) => value.split(','))
      .filter(id => id !== ''),
    ...Object.values(manifest.accounts).map(account => account.userId)
  ])
}
