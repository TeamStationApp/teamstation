import { mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { expect } from 'chai'

import { runOnStack, seedOnStack } from './dropletStack'
import {
  baselineManifestPath,
  findAccount,
  type FixtureManifest,
  readBaselineManifest,
  requireMailbox,
  runSeatFixture,
  signInWithPassword,
  worldIdsOf,
  writeManifestFile
} from './fixtures'
import { lintFile } from './lint'
import {
  freshAddresses,
  gogRunner,
  parseSearch,
  readMail,
  testAddressFor,
  waitForMail
} from './mail'
import { ROOT } from './manifest'
import { BlockedError, HarnessError } from './result'

const WORLD: FixtureManifest = {
  world: 'w',
  nonce: 'n',
  accounts: {
    coach: {
      role: 'coach',
      email: 'box+c@example.test',
      password: 'pw',
      userId: 'usr_c',
      displayName: 'Dave Roberts'
    }
  },
  ids: { team: 'tem_1' }
}

const BASELINE: FixtureManifest = {
  ...WORLD,
  world: 'baseline',
  accounts: {
    member: { ...WORLD.accounts.coach, role: 'member', userId: 'usr_m' },
    coach: { ...WORLD.accounts.coach, userId: 'usr_baseline' }
  },
  ids: {}
}

async function rejection(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a rejection')
}

interface FakeFormOptions {
  /** The home's mark: the phone header's TeamStation menu, or a wide window's sidebar. */
  layout?: 'phone' | 'sidebar' | 'phone-web'
  /** The send that gets in, counting from 1; every earlier one is refused. */
  acceptedSend?: number
  /** A refused send leaves the form on its code view, as the iOS app's can. */
  codeViewAfterRefusal?: boolean
  /** Android's "Save password to Google Password Manager?" sheet covers the home after the accepted send. */
  saveSheet?: boolean
  /** The page still holds an earlier run's session, as Safari on a shared iPhone can. */
  startSignedIn?: boolean
  /** An earlier sign-in's save-password sheet is still up, over the form. */
  startSheet?: boolean
  /** Signing out asks first, as it does with edits the device has not sent. */
  confirmSignOut?: boolean
  /**
   * Hiding the keyboard submits the password field (iOS's Return), and the
   * form goes at once; the home shows only after this many more looks, as on
   * a slow phone.
   */
  slowSubmitLooks?: number
  /** A short web window: the bottom navigation's Schedule tab covers "Sign in", so tapping it throws. */
  signInCovered?: boolean
  /** The device takes keys, and Enter in the password field sends the form. */
  enterSubmits?: boolean
}

/**
 * The sign-in screen as the driver sees it: a selector matches a label (or
 * a testID) exactly, and while the save-password sheet is up only its own
 * buttons show. Typing goes to the field last tapped.
 */
function fakeForm(options: FakeFormOptions = {}): {
  device: Record<string, (value?: any) => Promise<void>>
  state: {
    view:
      | 'code'
      | 'password'
      | 'signing-in'
      | 'home'
      | 'menu'
      | 'account'
      | 'confirm'
    /** Who the page is signed in as, while it is. */
    signedInAs: string | undefined
    signOuts: number
    sheet: boolean
    sends: number
    sent: string[]
    looks: Array<{ text?: string; id?: string; timeout?: number }>
    taps: string[]
    keys: string[]
  }
} {
  const state = {
    view: (options.startSignedIn === true ? 'home' : 'code') as
      | 'code'
      | 'password'
      | 'signing-in'
      | 'home'
      | 'menu'
      | 'account'
      | 'confirm',
    signedInAs: (options.startSignedIn === true
      ? 'Earlier Runner'
      : undefined) as string | undefined,
    signOuts: 0,
    sheet: options.startSheet === true,
    sends: 0,
    sent: [] as string[],
    looks: [] as Array<{ text?: string; id?: string; timeout?: number }>,
    taps: [] as string[],
    keys: [] as string[]
  }
  let focused: 'email' | 'password' | undefined
  let password = ''
  /** Looks left before a slow submit lands on the home. */
  let landing = 0
  const send = (): void => {
    state.sends++
    state.sent.push(password)
    if (state.sends >= (options.acceptedSend ?? 1)) {
      state.view = 'home'
      state.signedInAs = 'Dave Roberts'
      state.sheet = options.saveSheet === true
    } else if (options.codeViewAfterRefusal === true) {
      state.view = 'code'
    }
  }
  const home = (): string[] => [
    ...(options.layout === 'sidebar'
      ? ['id:navigation-sidebar', 'Home']
      : options.layout === 'phone-web'
        ? ['Your Home', 'id:tab-home', 'id:tab-schedule']
        : ['TeamStation menu']),
    `Account, ${state.signedInAs ?? '?'}`
  ]
  const shown = (): string[] => {
    if (state.sheet) return ['Not now', 'Continue']
    if (state.view === 'home') return home()
    if (state.view === 'menu') return [...home(), 'Account', 'Notifications']
    if (state.view === 'account') {
      return ['Display name', 'Sign out', 'Delete account']
    }
    if (state.view === 'confirm') return ['Sign Out?', 'Sign Out']
    if (state.view === 'signing-in') return []

    return state.view === 'code'
      ? ['E-mail address', 'Send me a sign-in code', 'Use a password instead']
      : ['E-mail address', 'Password', 'Sign in', 'Use a sign-in code']
  }
  const device = {
    assertVisible: async (value: {
      text?: string
      id?: string
      timeout?: number
    }) => {
      state.looks.push(value)
      if (state.view === 'signing-in' && landing-- <= 0) send()
      const label = value.id != null ? `id:${value.id}` : value.text
      if (label == null || find(label) == null) {
        throw new Error(`${label ?? '?'} is not visible`)
      }
    },
    scrollUntilVisible: async (value: { element: { text: string } }) => {
      if (find(value.element.text) == null) {
        throw new Error(`${value.element.text} is not on the page`)
      }
    },
    tapOn: async (value: { text: string }) => {
      const label = find(value.text)
      if (label == null) {
        throw new Error(`${value.text} is not there to tap`)
      }
      state.taps.push(label)
      if (label.startsWith('Account, ')) {
        state.view = options.layout === 'sidebar' ? 'account' : 'menu'
      } else if (label === 'Account') state.view = 'account'
      else if (label === 'Sign out' || label === 'Sign Out') {
        if (label === 'Sign out' && options.confirmSignOut === true) {
          state.view = 'confirm'
        } else {
          state.signOuts++
          state.signedInAs = undefined
          state.view = 'code'
        }
      } else if (label === 'Use a password instead') state.view = 'password'
      else if (value.text === 'Use a sign-in code') state.view = 'code'
      else if (value.text === 'Not now') state.sheet = false
      else if (value.text === 'E-mail address') focused = 'email'
      else if (value.text === 'Password') focused = 'password'
      else if (value.text === 'Sign in') {
        if (options.signInCovered === true) {
          state.taps.pop()
          throw new Error(
            'Click on text="Sign in" blocked by overlay: <a>Schedule</a>'
          )
        }
        send()
      }
    },
    ...(options.enterSubmits == null
      ? {}
      : {
          pressKey: async (value: { key: string }) => {
            state.keys.push(value.key)
            if (
              options.enterSubmits === true &&
              value.key === 'Enter' &&
              state.view === 'password' &&
              focused === 'password'
            )
              send()
          }
        }),
    ...(options.slowSubmitLooks == null
      ? {}
      : {
          hideKeyboard: async () => {
            if (state.view !== 'password' || focused !== 'password') return
            state.view = 'signing-in'
            landing = options.slowSubmitLooks ?? 0
          }
        }),
    eraseText: async () => {
      if (focused === 'password') password = ''
    },
    inputText: async (value: { text: string }) => {
      if (focused === 'password') password += value.text
    }
  }
  /** The label a selector finds: plain text exactly, a `^…$` one as a regex. */
  function find(text: string): string | undefined {
    const regex = text.startsWith('^') ? new RegExp(text) : undefined
    return shown().find(label =>
      regex == null ? label === text : regex.test(label)
    )
  }
  return { device, state }
}

describe('ctx.signIn', function () {
  it('drives the password form with the manifest’s password', async function () {
    const calls: Array<[string, unknown]> = []
    const record =
      (name: string) =>
      async (value: unknown): Promise<void> => {
        calls.push([name, value])
      }
    await signInWithPassword(
      {
        assertVisible: async (value: {
          text?: string
          id?: string
          timeout?: number
        }) => {
          calls.push(['see', value])
          if (value.text === 'TeamStation menu' && value.timeout === 2000) {
            throw new Error('still on the form')
          }
          // A phone, with no save-password sheet.
          if (
            value.id != null ||
            value.text === 'Not now' ||
            value.text === '^Account, .+$'
          ) {
            throw new Error('not there')
          }
        },
        tapOn: record('tap'),
        inputText: record('type'),
        eraseText: record('erase')
      },
      { email: 'box+c@example.test', password: 'pw' }
    )
    expect(calls.map(([name]) => name)).deep.equals([
      'see',
      'tap',
      'tap',
      'erase',
      'type',
      'tap',
      'erase',
      'type',
      'see',
      'see',
      'see',
      'see',
      'tap',
      'see',
      'see'
    ])
    expect(calls[4][1]).deep.equals({ text: 'box+c@example.test' })
    expect(calls[7][1]).deep.equals({ text: 'pw' })
    // Not the phone header's mark yet, nor a wide window's sidebar, nor the account button.
    expect(calls[9][1]).deep.includes({ id: 'navigation-sidebar' })
    expect(calls[10][1]).deep.includes({ text: '^Account, .+$' })
    // The button is still there, so it is tapped.
    expect(calls[11][1]).deep.equals({ text: 'Sign in', timeout: 1000 })
    expect(calls[12][1]).deep.includes({ text: 'Sign in' })
    // One bounded look for Android's save-password sheet, which is not there.
    expect(calls[13][1]).deep.equals({ text: 'Not now', timeout: 2000 })
    // The home screen's mark is only there once the password was accepted.
    expect(calls[14][1]).deep.includes({ text: 'TeamStation menu' })
  })

  it('types the password again when the phone drops a key', async function () {
    const calls: Array<[string, unknown]> = []
    let menuChecks = 0
    await signInWithPassword(
      {
        assertVisible: async (value: {
          text?: string
          id?: string
          timeout?: number
        }) => {
          calls.push(['see', value])
          if (value.text === 'TeamStation menu' && menuChecks++ < 3) {
            throw new Error('not signed in')
          }
          // Still on the password view: the form's code view never shows.
          const codeView =
            value.text === 'Use a password instead' && value.timeout === 1000
          if (
            value.id != null ||
            value.text === 'Not now' ||
            value.text === '^Account, .+$' ||
            codeView
          ) {
            throw new Error('not there')
          }
        },
        tapOn: async (value: unknown) => {
          calls.push(['tap', value])
        },
        inputText: async (value: unknown) => {
          calls.push(['type', value])
        },
        eraseText: async (value: unknown) => {
          calls.push(['erase', value])
        },
        hideKeyboard: async () => {
          calls.push(['hide', undefined])
        }
      },
      { email: 'box+c@example.test', password: 'pw' }
    )
    const typed = calls.filter(
      ([name, value]) =>
        name === 'type' && (value as { text?: string }).text === 'pw'
    )
    expect(typed.length).equals(2)
    expect(menuChecks).equals(5)
  })

  it('still fails when the password never signs in', async function () {
    let menuChecks = 0
    const device = {
      assertVisible: async (value: { text?: string; id?: string }) => {
        if (value.text === 'TeamStation menu') {
          menuChecks++
          throw new Error('not signed in')
        }
        if (
          value.id != null ||
          value.text === 'Not now' ||
          value.text === '^Account, .+$'
        ) {
          throw new Error('not there')
        }
      },
      tapOn: async () => undefined,
      inputText: async () => undefined,
      eraseText: async () => undefined,
      hideKeyboard: async () => undefined
    }
    const error = await rejection(async () => {
      await signInWithPassword(device, {
        email: 'box+c@example.test',
        password: 'nope'
      })
    })
    expect(error.message).equals('not signed in')
    // Three looks a try, then the last one's own failure.
    expect(menuChecks).equals(10)
  })

  it('signs in at desktop width, where the sidebar replaces the TeamStation menu', async function () {
    const { device, state } = fakeForm({ layout: 'sidebar' })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.sends).equals(1)
    expect(state.looks.at(-1)).deep.includes({ id: 'navigation-sidebar' })
  })

  it('waits only for a caller’s own mark, never the sidebar', async function () {
    const { device, state } = fakeForm({ layout: 'sidebar' })
    const error = await rejection(async () => {
      await signInWithPassword(
        device,
        { email: 'box+c@example.test', password: 'pw' },
        'Streaming home'
      )
    })
    expect(error).instanceOf(Error)
    expect(state.looks.some(look => look.text === 'Streaming home')).equals(
      true
    )
    expect(state.looks.some(look => look.id != null)).equals(false)
  })

  it('goes back through "Use a password instead" when a refused try left the code view', async function () {
    const { device, state } = fakeForm({
      acceptedSend: 2,
      codeViewAfterRefusal: true
    })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.sent).deep.equals(['pw', 'pw'])
    expect(
      state.taps.filter(tap => tap === 'Use a password instead').length
    ).equals(2)
    expect(state.view).equals('home')
  })

  it('looks for "Use a password instead" again only on a retry, and only briefly', async function () {
    const { device, state } = fakeForm({ acceptedSend: 2 })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    const looks = state.looks.filter(
      look => look.text === 'Use a password instead'
    )
    expect(looks.map(look => look.timeout)).deep.equals([5000, 1000])
    expect(state.sends).equals(2)
  })

  it('taps "Not now" on Android’s save-password sheet before looking for the home', async function () {
    const { device, state } = fakeForm({ saveSheet: true })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.taps.slice(-2)).deep.equals(['Sign in', 'Not now'])
    expect(state.sheet).equals(false)
    expect(state.looks.at(-1)).deep.includes({ text: 'TeamStation menu' })
  })

  it('taps no "Sign in" when a slow Go-key submit already took the form away, and waits for the home', async function () {
    // Gone through the 2 s look after the keyboard (three marks) and the
    // 1 s look for the button, the home lands during the caller's own wait.
    const { device, state } = fakeForm({ slowSubmitLooks: 4 })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.taps).not.includes('Sign in')
    expect(state.sent).deep.equals(['pw'])
    expect(state.signedInAs).equals('Dave Roberts')
    expect(state.looks).deep.includes({ text: 'Sign in', timeout: 1000 })
    expect(state.looks.at(-1)).deep.equals({
      text: 'TeamStation menu',
      timeout: 8000
    })
  })

  it('sends the form with Enter when the bottom navigation covers "Sign in"', async function () {
    const { device, state } = fakeForm({
      signInCovered: true,
      enterSubmits: true
    })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.keys).deep.equals(['Enter'])
    expect(state.taps).not.includes('Sign in')
    expect(state.sent).deep.equals(['pw'])
    expect(state.signedInAs).equals('Dave Roberts')
  })

  it('taps "Not now" on the save-password sheet after Enter sent the form', async function () {
    const { device, state } = fakeForm({ enterSubmits: true, saveSheet: true })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.keys).deep.equals(['Enter'])
    expect(state.taps.at(-1)).equals('Not now')
    expect(state.taps).not.includes('Sign in')
    expect(state.sheet).equals(false)
    expect(state.signedInAs).equals('Dave Roberts')
  })

  it('taps "Sign in" when Enter leaves the form up', async function () {
    const { device, state } = fakeForm({ enterSubmits: false })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.keys).deep.equals(['Enter'])
    expect(state.taps).includes('Sign in')
    expect(state.sent).deep.equals(['pw'])
    expect(state.signedInAs).equals('Dave Roberts')
  })

  it('costs one look of at most 2 s when no save-password sheet shows', async function () {
    const { device, state } = fakeForm()
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    const looks = state.looks.filter(look => look.text === 'Not now')
    expect(looks).deep.equals([{ text: 'Not now', timeout: 2000 }])
    expect(state.taps).not.includes('Not now')
  })

  it('signs out a session an earlier run left, then signs in as the account asked for', async function () {
    const { device, state } = fakeForm({ startSignedIn: true })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.signOuts).equals(1)
    expect(state.taps.slice(0, 4)).deep.equals([
      'Account, Earlier Runner',
      'Account',
      'Sign out',
      'Use a password instead'
    ])
    expect(state.sent).deep.equals(['pw'])
    expect(state.signedInAs).equals('Dave Roberts')
  })

  it('signs out from the wide sidebar’s account button, and confirms when the app asks', async function () {
    const { device, state } = fakeForm({
      startSignedIn: true,
      layout: 'sidebar',
      confirmSignOut: true
    })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.taps.slice(0, 4)).deep.equals([
      'Account, Earlier Runner',
      'Sign out',
      'Sign Out',
      'Use a password instead'
    ])
    expect(state.signOuts).equals(1)
    expect(state.signedInAs).equals('Dave Roberts')
  })

  it('dismisses a save-password sheet an earlier sign-in left over the form, then signs in', async function () {
    const { device, state } = fakeForm({ startSheet: true })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.taps.slice(0, 2)).deep.equals([
      'Not now',
      'Use a password instead'
    ])
    expect(state.signOuts).equals(0)
    expect(state.signedInAs).equals('Dave Roberts')
  })

  it('knows the phone web’s home by its account button, and signs that session out', async function () {
    const { device, state } = fakeForm({
      layout: 'phone-web',
      startSignedIn: true
    })
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.signOuts).equals(1)
    expect(state.taps[0]).equals('Account, Earlier Runner')
    expect(state.signedInAs).equals('Dave Roberts')
  })

  it('signs nobody out when the form is already showing', async function () {
    const { device, state } = fakeForm()
    await signInWithPassword(device, {
      email: 'box+c@example.test',
      password: 'pw'
    })
    expect(state.signOuts).equals(0)
    expect(state.taps[0]).equals('Use a password instead')
  })

  it('takes a role from the scenario’s worlds first, then baseline', function () {
    expect(findAccount('coach', [WORLD], BASELINE).userId).equals('usr_c')
    expect(findAccount('member', [WORLD], BASELINE).userId).equals('usr_m')
    const newer = {
      ...WORLD,
      accounts: { coach: { ...WORLD.accounts.coach, userId: 'usr_new' } }
    }
    expect(findAccount('coach', [WORLD, newer], undefined).userId).equals(
      'usr_new'
    )
  })

  it('blocks clearly when a role is missing', function () {
    expect(() => findAccount('umpire', [WORLD], BASELINE))
      .to.throw(BlockedError)
      .with.property('message')
      .that.includes('"umpire"')
  })

  it('finds baseline’s manifest for the tester seat and a stack, never a branch seat', function () {
    const settings = { seatManifest: '/runs/tester-manifest.json' }
    expect(
      baselineManifestPath(settings, { kind: 'seat', seat: 'tester' })
    ).equals('/runs/tester-manifest.json')
    expect(
      baselineManifestPath(settings, { kind: 'seat', seat: 'develop2' })
    ).equals(undefined)
    expect(
      baselineManifestPath(settings, { kind: 'isolated', dir: '/stack' })
    ).equals('/stack/baseline.json')
    expect(baselineManifestPath(settings, { kind: 'isolated' })).equals(
      undefined
    )
    expect(baselineManifestPath(settings, { kind: 'none' })).equals(undefined)
    expect(readBaselineManifest(undefined)).equals(undefined)
    expect(readBaselineManifest('/nonexistent')).equals(undefined)
  })

  it('keeps a manifest on disk only at mode 0600', function () {
    const path = join(mkdtempSync(join(tmpdir(), 'manifest-')), 'baseline.json')
    writeManifestFile(path, BASELINE)
    expect(statSync(path).mode & 0o777).equals(0o600)
    expect(readBaselineManifest(path)?.world).equals('baseline')
  })

  it('claims a seat’s errors by every id its worlds made', function () {
    expect(worldIdsOf([WORLD]).sort()).deep.equals(['tem_1', 'usr_c'])
    // A list gives each id; an empty list and a count give none.
    expect(
      worldIdsOf([
        {
          ...WORLD,
          ids: {
            games: 'gam_1,gam_2',
            smallActive: '',
            informationCount: '10000',
            pagedHistoryCount: '1000'
          }
        }
      ]).sort()
    ).deep.equals(['gam_1', 'gam_2', 'usr_c'])
  })

  it('asks the seat command to seed, and blocks with no command', function () {
    expect(() => runSeatFixture({}, 'tester', 'w')).to.throw(
      BlockedError,
      'a seat stack needs --seat-command <path> (or TS_E2E_SEAT_COMMAND)'
    )
    const script = join(mkdtempSync(join(tmpdir(), 'seat-')), 'seat.sh')
    writeFileSync(
      script,
      `#!/bin/sh\necho '{"world":"'"$2"'","seat":"'"$4"'"}'\n`,
      { mode: 0o755 }
    )
    expect(
      runSeatFixture({ seatCommand: script }, 'tester', 'team-with-roster')
    ).deep.equals({ world: 'team-with-roster', seat: 'tester' })
  })

  it('needs a mailbox', function () {
    expect(() => requireMailbox({})).to.throw(BlockedError)
    expect(requireMailbox({ mailbox: 'box@example.test' })).equals(
      'box@example.test'
    )
  })
})

describe('ctx.address', function () {
  it('gives a distinct + address on the mailbox for each label and run', function () {
    const a = testAddressFor('box@example.test', 'invite')
    const b = testAddressFor('box@example.test', 'invite')
    const c = testAddressFor('box@example.test', 'guardian')
    expect(a).matches(/^box\+invite-[0-9a-f]{8}@example\.test$/)
    expect(c).matches(/^box\+guardian-/)
    expect(new Set([a, b, c]).size).equals(3)
    // As the server makes them: lowercase, and never on a + or bare mailbox.
    expect(testAddressFor('Box@Example.test', 'Invite')).matches(
      /^box\+invite-[0-9a-f]{8}@example\.test$/
    )
    expect(() => testAddressFor('box+x@example.test', 'invite')).to.throw()
    expect(() => testAddressFor('box', 'invite')).to.throw()
  })

  it('gives a new address on every call, even for a label asked for again', function () {
    const address = freshAddresses('box@example.test', 'a1b2c3')
    const first = address('invite')
    const second = address('invite')
    expect(first).equals('box+invite-a1b2c3-1@example.test')
    expect(second).equals('box+invite-a1b2c3-2@example.test')
    expect(address('Guardian')).equals('box+guardian-a1b2c3-3@example.test')
    // Another run's nonce: the same label and count, another address.
    expect(freshAddresses('box@example.test', 'd4e5f6')('invite')).equals(
      'box+invite-d4e5f6-1@example.test'
    )
    const runs = new Set(
      Array.from({ length: 20 }, () =>
        freshAddresses('box@example.test')('invite')
      )
    )
    expect(runs.size).equals(20)
    // A label too long for the local part is cut; the nonce and count stay.
    const long = address('x'.repeat(100))
    expect(long.split('@')[0]).has.length(64)
    expect(long).matches(/^box\+x+-a1b2c3-4@example\.test$/)
    expect(() => freshAddresses('box+x@example.test')).to.throw()
  })
})

const TABLE = (date: string): string =>
  [
    'ID                DATE              FROM                     SUBJECT',
    `1a0a88c65447d0aa  ${date}  TeamStation <a@b.test>   Your code is 698924`
  ].join('\n')

describe('ctx.mail', function () {
  const NOW = Date.parse('2026-10-31T12:00:00Z')

  it('builds only a targeted, bounded search with --max 3', async function () {
    const calls: string[][] = []
    const found = await waitForMail({
      run: args => {
        calls.push(args)
        return TABLE('2026-10-31 12:00')
      },
      mailbox: 'box@example.test',
      to: 'box+a@example.test',
      from: 'mail@example.test',
      since: NOW
    })
    expect(found.subject).equals('Your code is 698924')
    expect(found.id).equals('1a0a88c65447d0aa')
    expect(calls).deep.equals([
      [
        'gmail',
        'search',
        'to:box+a@example.test from:mail@example.test newer_than:15m',
        '-a',
        'box@example.test',
        '--max',
        '3',
        '-p'
      ]
    ])
  })

  it('ignores a message older than the request', async function () {
    let now = NOW
    const error = await rejection(
      async () =>
        await waitForMail({
          run: () => TABLE('2026-10-31 11:40'),
          mailbox: 'box@example.test',
          to: 'box+a@example.test',
          from: 'mail@example.test',
          since: NOW,
          timeoutMs: 10,
          stepMs: 1,
          now: () => (now += 20)
        })
    )
    expect(error).instanceOf(HarnessError)
    expect(error.message).includes('No mail to box+a@example.test')
    expect(error.message).includes('possibly the provider')
  })

  it('keeps polling until the message arrives', async function () {
    let searches = 0
    const found = await waitForMail({
      run: () =>
        ++searches < 2 ? 'ID DATE FROM SUBJECT\n' : TABLE('2026-10-31 12:01'),
      mailbox: 'box@example.test',
      to: 'box+a@example.test',
      from: 'mail@example.test',
      since: NOW,
      timeoutMs: 1000,
      stepMs: 1
    })
    expect(searches).equals(2)
    expect(found.date.getTime()).greaterThanOrEqual(NOW)
  })

  it('reads an empty or unexpected listing as no mail', function () {
    expect(parseSearch('')).deep.equals([])
    expect(parseSearch('No results')).deep.equals([])
  })

  it('opens only the message it was given, on the named mailbox', function () {
    const calls: string[][] = []
    expect(
      readMail(
        args => {
          calls.push(args)
          return 'body'
        },
        'box@example.test',
        'abc'
      )
    ).equals('body')
    expect(calls).deep.equals([
      ['gmail', 'read', 'abc', '-a', 'box@example.test']
    ])
  })

  it('blocks with no way to read mail, and passes the mailbox’s account through', function () {
    expect(() => gogRunner({})).to.throw(BlockedError)
    const dir = mkdtempSync(join(tmpdir(), 'gog-'))
    const env = join(dir, 'env')
    writeFileSync(
      env,
      `export PATH="${dir}:$PATH"\nexport TZ=America/Los_Angeles\n`
    )
    writeFileSync(
      join(dir, 'gog'),
      '#!/bin/sh\necho "args: $*"\necho "zone: $TZ"\n',
      { mode: 0o755 }
    )
    const output = gogRunner({ gogEnvFile: env })(['gmail', 'read', 'x'])
    expect(output).includes('args: gmail read x')
    // Its dates are read as UTC, so it runs in UTC whatever the env file says.
    expect(output).includes('zone: UTC')
  })
})

describe('the address lint', function () {
  const rules = (text: string): string[] =>
    lintFile('e2e/tests/a/b/c.e2e.ts', `ctx.checkpoint(); ${text}`).map(
      row => row.rule
    )

  it('rejects any address but a reserved one, in a scenario that sends nothing', function () {
    const at = '@'
    expect(rules(`'person${at}gmail.com'`)).includes('no-real-address')
    expect(rules(`'pat${at}example.test'`)).includes('no-real-address')
    expect(rules(`'pat${at}example.test', sendsNoMail: true`)).not.includes(
      'no-real-address'
    )
    expect(rules(`'person${at}gmail.com', sendsNoMail: true`)).includes(
      'no-real-address'
    )
    expect(rules('ctx.address("invite")')).not.includes('no-real-address')
  })
})

describe('seeding a stack through its handle', function () {
  this.timeout(120000)

  it('seeds baseline and a world on the database the handle names, and refuses one with a real address', async function () {
    const { Pool } = await import('pg')
    const {
      createMigratedDatabase,
      dropScratchDatabase,
      testDatabaseUrl,
      testDatabaseUrlOf
    } = await import('../../src/migrate/testDatabase')
    const { migrations } = await import('../../src/migrate/migrations')
    const admin = new Pool({ connectionString: testDatabaseUrl })
    const name = `teamstation_e2e_seed_${process.pid}`
    try {
      await createMigratedDatabase(admin, name, migrations)
      const handle = {
        id: 'e2e-stack-seed',
        databaseUrl: testDatabaseUrlOf(name)
      }
      const baseline = await seedOnStack(handle, 'baseline', 'box@example.test')
      expect(Object.keys(baseline.accounts).sort()).deep.equals([
        'admin',
        'member'
      ])
      const world = await seedOnStack(
        handle,
        'team-with-roster',
        'box@example.test'
      )
      expect(world.accounts.coach.email).matches(
        /^box\+team-with-roster-coach-/
      )
      // Another mailbox's addresses are real ones to it: it seeds nothing there.
      const refused = await rejection(
        async () =>
          await seedOnStack(handle, 'team-with-roster', 'other@example.test')
      )
      expect(refused).instanceOf(HarnessError)
      expect(String(refused)).includes('not test addresses')
    } finally {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
})

describe('seeds at once in one process', function () {
  this.timeout(60000)

  it('each read their own stack’s database, as run-many runs them', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-seed-twice-'))
    const script = join(dir, 'printConfig.js')
    // Reads its server config only after the other seed has written its own.
    writeFileSync(
      script,
      "setTimeout(() => { process.stdout.write(JSON.stringify(require(process.cwd() + '/serverConfig.json').databaseUrl)) }, 300)\n"
    )
    const seed = async (databaseUrl: string): Promise<unknown> =>
      await runOnStack({
        cwd: ROOT,
        handle: { databaseUrl },
        script: relative(ROOT, script),
        args: [],
        scratch: join(dir, 'scratch')
      })
    const [a, b] = await Promise.all([
      seed('postgres://u:p@e2e-02.example.test/teamstation'),
      seed('postgres://u:p@e2e-03.example.test/teamstation')
    ])
    expect(a).equals('postgres://u:p@e2e-02.example.test/teamstation')
    expect(b).equals('postgres://u:p@e2e-03.example.test/teamstation')
  })
})
