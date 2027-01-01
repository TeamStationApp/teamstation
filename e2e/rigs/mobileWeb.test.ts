import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  CLOSE_BOX,
  coverWithSheet,
  savedPasswordSheetNode,
  tapIn
} from '../core/savedPasswordSheetFakes'
import {
  openInSafari,
  openMobileBrowser,
  privateTabInFront,
  SAFARI,
  signInOnPhone
} from './mobileWeb'

const QUICK = { stepMs: 0, settleMs: 0, firstRunMs: 0 }
const URL = 'https://e2e-07.example.test/account'

interface PhoneOptions {
  /** The app in front after each address is sent, in turn; the last repeats. */
  fronts?: string[]
  /** Safari's front tab is a private one. */
  privateTab?: boolean
  /** Safari's address capsule is not there (its bar is up already). */
  noCapsule?: boolean
  /** A page field holds the keyboard: neither address id is there until the toolbar's Done is tapped. */
  keyboardUp?: boolean
  /** Safari's tab menu is open over a page that hides the bars: neither address id is there until its New Tab is tapped. */
  tabMenu?: boolean
  /** The host the capsule shows after each address is sent, in turn; the last repeats. None: no raw tree. */
  shown?: string[]
  /**
   * A run cut off mid-typing left Safari editing a half-typed address, the
   * keyboard's toolbar (Previous, Next, Done) up: neither address id is
   * there until Done is tapped.
   */
  editingAddress?: string
  /** iOS's saved-password sheet covers the page and Safari's bar until its Close is tapped. */
  passwordSheet?: boolean
}

/** An iPhone as maestro-d drives it, keeping each step it was sent. */
function phone(options: PhoneOptions = {}): { m: any; steps: string[] } {
  const steps: string[] = []
  const fronts = options.fronts ?? [SAFARI]
  let sent = 0
  let front = 'com.apple.springboard'
  let keyboardUp = options.keyboardUp
  let tabMenu = options.tabMenu
  let editing = options.editingAddress
  let passwordSheet = options.passwordSheet
  const m = {
    run: async () => {
      steps.push('portrait')
    },
    launchApp: async ({
      appId,
      stopApp
    }: {
      appId: string
      stopApp?: boolean
    }) => {
      steps.push(`launch ${appId} stopApp=${String(stopApp)}`)
      front = appId
    },
    hierarchy: async () => ({
      type: 'Application',
      children: [
        {
          id: `TabDocument?InReaderMode=false&IsPrivate=${String(options.privateTab === true)}&IsPageLoaded=true`
        },
        ...(passwordSheet === true ? [savedPasswordSheetNode()] : []),
        ...(editing == null
          ? [{ id: 'TabBarItemTitle', text: 'Address' }]
          : [
              { id: 'Address', text: editing },
              { id: 'Previous' },
              { id: 'Next' },
              { id: 'Done' }
            ])
      ]
    }),
    tapOn: async ({
      id,
      text,
      point
    }: {
      id?: string
      text?: string
      point?: string
    }) => {
      if (passwordSheet === true) {
        if (!tapIn({ point }, CLOSE_BOX)) throw new Error('Element not found')
        passwordSheet = false
        steps.push('close the password sheet')
        return
      }
      if (editing != null) {
        steps.push(`try ${id ?? text}`)
        if (id !== 'Done') throw new Error(`Element not found: id ${id}`)
        editing = undefined
        steps.push('tap Done')
        return
      }
      if (text === '^New Tab$') {
        if (tabMenu !== true) throw new Error('Element not found')
        tabMenu = false
        steps.push('tap New Tab')
        return
      }
      if (tabMenu === true) throw new Error('Element not found')
      if (id === 'Done') {
        if (keyboardUp !== true) throw new Error('Element not found')
        keyboardUp = false
      } else if (keyboardUp === true) throw new Error('Element not found')
      if (id === 'TabBarItemTitle' && options.noCapsule === true)
        throw new Error('Element not found')
      steps.push(`tap ${id}`)
    },
    inputText: async ({ text }: { text: string }) => {
      steps.push(`type ${text}`)
    },
    pressKey: async ({ key }: { key: string }) => {
      steps.push(`key ${key}`)
      front = fronts[Math.min(sent++, fronts.length - 1)]
    },
    state: async () => ({ foregroundApp: front }),
    ...(options.shown == null
      ? {}
      : {
          hierarchyRaw: async () => {
            const host =
              options.shown![
                Math.max(0, Math.min(sent - 1, options.shown!.length - 1))
              ]
            return `<XCUIElementTypeTextField type="XCUIElementTypeTextField" value="\u200e${host}" name="TabBarItemTitle" label="Address"/>`
          }
        }),
    openLink: async ({ link }: { link: string }) => {
      steps.push(`openLink ${link}`)
    }
  }
  return { m, steps }
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    return (error as Error).message
  }
  return 'no failure'
}

describe('Safari on a hub iPhone', function () {
  it("starts a web-safari-ios scenario in Safari itself, started afresh, typing the address into Safari's bar", async function () {
    const { m, steps } = phone()
    const attached: Array<Record<string, unknown>> = []
    const opened = await openMobileBrowser(
      'web-safari-ios',
      async options => {
        attached.push(options)
        return m
      },
      URL,
      QUICK
    )
    expect(opened).equals(m)
    expect(attached).deep.equals([{ platform: 'ios', appId: SAFARI }])
    // Never openLink: iOS hands that to a universal link's app. Safari is
    // stopped first: one kept running from earlier runs left its page's
    // elements untappable.
    expect(steps).deep.equals([
      'portrait',
      `launch ${SAFARI} stopApp=true`,
      'tap TabBarItemTitle',
      `type ${URL}`,
      'key Enter'
    ])
  })

  it('taps the address field itself when Safari shows no capsule', async function () {
    const { m, steps } = phone({ noCapsule: true })
    await openInSafari(m, URL, QUICK)
    expect(steps).includes('tap URL')
    expect(steps).includes(`type ${URL}`)
  })

  it('brings Safari back and types the address again when another app took the front', async function () {
    const { m, steps } = phone({
      fronts: ['app.teamstation.develop', SAFARI]
    })
    await openInSafari(m, URL, QUICK)
    expect(steps.filter(step => step.startsWith('launch'))).deep.equals([
      `launch ${SAFARI} stopApp=true`,
      `launch ${SAFARI} stopApp=true`
    ])
    expect(steps.filter(step => step === `type ${URL}`)).length(2)
  })

  it('fails naming the app in front when it takes the front twice', async function () {
    const { m, steps } = phone({ fronts: ['com.apple.Passbook'] })
    expect(await failure(openInSafari(m, URL, QUICK))).equals(
      `Opening ${URL} in Safari left com.apple.Passbook in front instead, twice`
    )
    expect(steps.filter(step => step === `type ${URL}`)).length(2)
  })

  it('goes on when the driver cannot tell which app is in front', async function () {
    const { m, steps } = phone()
    m.state = async () => {
      throw new Error('foreground lookup timed out')
    }
    await openInSafari(m, URL, QUICK)
    expect(steps.filter(step => step === `type ${URL}`)).length(1)
  })

  it("types the address again when Safari stays on another lane's page, and says what it shows the second time", async function () {
    const stale = phone({
      shown: ['e2e-04.example.test', 'e2e-07.example.test']
    })
    await openInSafari(stale.m, URL, QUICK)
    expect(stale.steps.filter(step => step.startsWith('type '))).deep.equals([
      `type ${URL}`,
      `type ${URL}`
    ])
    const stuck = phone({ shown: ['e2e-04.example.test'] })
    expect(await failure(openInSafari(stuck.m, URL, QUICK))).equals(
      `Safari still shows e2e-04.example.test, not e2e-07.example.test, after ${URL} was typed in twice`
    )
    // The page it asked for, once: nothing typed again.
    const right = phone({ shown: ['e2e-07.example.test'] })
    await openInSafari(right.m, URL, QUICK)
    expect(right.steps.filter(step => step.startsWith('type '))).has.length(1)
  })

  it("puts away the keyboard another page's field holds, with the toolbar's Done, before typing the address", async function () {
    const { m, steps } = phone({ keyboardUp: true })
    await openInSafari(m, URL, QUICK)
    expect(steps).deep.equals([
      `launch ${SAFARI} stopApp=true`,
      'tap Done',
      'tap TabBarItemTitle',
      `type ${URL}`,
      'key Enter'
    ])
    // With neither the address nor a keyboard toolbar, the address tap's own failure stands.
    const none = phone({ noCapsule: true })
    none.m.tapOn = async () => {
      throw new Error('Element not found: URL')
    }
    expect(await failure(openInSafari(none.m, URL, QUICK))).equals(
      'Element not found: URL'
    )
  })

  it('puts away a half-typed address another run left, with Done, before tapping the address at all', async function () {
    const { m, steps } = phone({ editingAddress: 'https://e2e-07.exam' })
    await openInSafari(m, URL, QUICK)
    expect(steps).deep.equals([
      `launch ${SAFARI} stopApp=true`,
      'try Done',
      'tap Done',
      'tap TabBarItemTitle',
      `type ${URL}`,
      'key Enter'
    ])
  })

  it("opens a new tab from Safari's tab menu when another run's page hides Safari's bars", async function () {
    const { m, steps } = phone({ tabMenu: true })
    await openInSafari(m, URL, QUICK)
    expect(steps).deep.equals([
      `launch ${SAFARI} stopApp=true`,
      'tap New Tab',
      'tap TabBarItemTitle',
      `type ${URL}`,
      'key Enter'
    ])
    // A new tab that holds its address ready already, in neither id: typed straight in.
    const ready = phone({ tabMenu: true, noCapsule: true })
    const tap = ready.m.tapOn
    ready.m.tapOn = async (selector: { id?: string; text?: string }) => {
      if (selector.id === 'URL') throw new Error('Element not found')
      await tap(selector)
    }
    await openInSafari(ready.m, URL, QUICK)
    expect(ready.steps.slice(1)).deep.equals([
      'tap New Tab',
      `type ${URL}`,
      'key Enter'
    ])
  })

  it("closes iOS's saved-password sheet over the page in front with its Close, and then types the address", async function () {
    const { m, steps } = phone({ passwordSheet: true })
    await openInSafari(m, URL, QUICK)
    expect(steps).deep.equals([
      `launch ${SAFARI} stopApp=true`,
      'close the password sheet',
      'tap TabBarItemTitle',
      `type ${URL}`,
      'key Enter'
    ])
  })

  it('refuses a private front tab instead of using it', async function () {
    const { m, steps } = phone({ privateTab: true })
    expect(await failure(openInSafari(m, URL, QUICK))).includes(
      "Safari's front tab is private"
    )
    expect(steps.some(step => step.startsWith('type'))).equals(false)
    expect(await privateTabInFront(phone().m)).equals(false)
  })

  it('looks for a private tab again when a slow page keeps the first looks from being read, and three times at most', async function () {
    for (const failing of [2, 3]) {
      const { m, steps } = phone()
      const read = m.hierarchy
      let looks = 0
      const slow = {
        ...m,
        hierarchy: async () => {
          if (++looks <= failing) throw new Error('source read timed out')
          return await read()
        }
      }
      const why = await failure(openInSafari(slow, URL, QUICK))
      if (failing === 2) expect(steps).includes(`type ${URL}`)
      else {
        expect(why).includes('source read timed out')
        expect(looks).equals(3)
        expect(steps.some(step => step.startsWith('type'))).equals(false)
      }
    }
  })

  it('looks for a private tab again when the first looks name no tab, and goes on when none does', async function () {
    for (const unnamed of [2, 3]) {
      const { m, steps } = phone({ privateTab: true })
      const read = m.hierarchy
      let looks = 0
      const early = {
        ...m,
        hierarchy: async () => (++looks <= unnamed ? {} : await read())
      }
      const why = await failure(openInSafari(early, URL, QUICK))
      if (unnamed === 2) {
        expect(why).includes("Safari's front tab is private")
        expect(steps.some(step => step.startsWith('type'))).equals(false)
      } else expect(steps).includes(`type ${URL}`)
    }
  })

  it('goes by the first look that names a tab, though the next would fail or name none', async function () {
    for (const privateTab of [false, true]) {
      for (const next of ['fails', 'names none']) {
        const { m, steps } = phone({ privateTab })
        const read = m.hierarchy
        let looks = 0
        const once = {
          ...m,
          hierarchy: async () => {
            if (++looks === 1) return await read()
            if (next === 'fails') throw new Error('source read timed out')
            return {}
          }
        }
        const label = `private ${String(privateTab)}, next ${next}`
        const typed = (): boolean => steps.includes(`type ${URL}`)
        if (privateTab) {
          expect(await failure(openInSafari(once, URL, QUICK)), label).includes(
            "Safari's front tab is private"
          )
          expect(typed(), label).equals(false)
        } else {
          await openInSafari(once, URL, QUICK)
          expect(typed(), label).equals(true)
        }
      }
    }
  })

  it("keeps Chrome's start as it was: cleared, and handed the address", async function () {
    const { m, steps } = phone()
    m.assertVisible = async () => {
      throw new Error('not asked')
    }
    m.launchApp = async (options: Record<string, unknown>) => {
      steps.push(`launch ${JSON.stringify(options)}`)
    }
    await openMobileBrowser('web-chrome-android', async () => m, URL, QUICK)
    expect(steps).deep.equals([
      'portrait',
      'launch {"appId":"com.android.chrome","clearState":true}',
      `openLink ${URL}`
    ])
  })
})

describe('signing in on a phone browser', function () {
  const ORIGIN = 'https://e2e-07.example.test'
  const ACCOUNT = { email: 'coach@example.test', password: 'pw-0123456789' }

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  })
  afterEach(() => {
    mock.timers.reset()
  })

  /** Runs `work` on the mocked clock to its end, and how it failed. */
  async function onMockedClock(work: Promise<void>): Promise<string> {
    const started = Date.now()
    let done = false
    let failure = 'no failure'
    work.then(
      () => {
        done = true
      },
      (error: unknown) => {
        failure = (error as Error).message
        done = true
      }
    )
    for (;;) {
      await new Promise(resolve => setImmediate(resolve))
      if (done) break
      if (Date.now() - started > 1_200_000) throw new Error('never settled')
      mock.timers.tick(100)
    }
    return failure
  }

  /**
   * The sign-in form in a phone's browser, signed out: Safari's fields by
   * their labels, Chrome's where they are drawn. Each typing goes to the
   * field the last tap focused, and the form sends from the keyboard or
   * its button. It opens on the e-mail code, with no password field, until
   * "Use a password instead" is tapped. `keepsFirstKey`: the empty password
   * field keeps only the first key of a whole string typed into it, as an
   * iPhone on iOS 27 did.
   */
  function signInForm(
    platform: 'ios' | 'android',
    keepsFirstKey = false
  ): { m: any; steps: string[]; signedIn: () => boolean } {
    const steps: string[] = []
    const held = { email: '', password: '' }
    let focus: 'address' | 'email' | 'password' | undefined
    let signedIn = false
    let passwordForm = false
    const send = (): void => {
      signedIn =
        held.email === ACCOUNT.email && held.password === ACCOUNT.password
    }
    const field = (selector: Record<string, unknown>): typeof focus => {
      if (selector.id === 'TabBarItemTitle') return 'address'
      if ([selector.id, selector.text].includes('E-mail address'))
        return 'email'
      if (
        ['^Password$', 'Next'].includes(String(selector.id)) ||
        selector.text === 'Password'
      )
        return 'password'
      if (typeof selector.point === 'string')
        return selector.point.endsWith(',320') ? 'email' : 'password'
      return undefined
    }
    const m: any = {
      platformInfo: async () => ({ platform }),
      run: async () => undefined,
      launchApp: async () => undefined,
      state: async () => ({ foregroundApp: SAFARI }),
      openLink: async ({ link }: { link: string }) => {
        steps.push(`openLink ${link}`)
      },
      hierarchy: async () => ({
        children: ['E-mail address', 'Password']
          .slice(0, passwordForm ? 2 : 1)
          .map((name, i) => ({
            ...(platform === 'ios'
              ? { type: i === 0 ? 'TextField' : 'SecureTextField', id: name }
              : { type: 'android.widget.EditText' }),
            bounds: { x: 0, y: 300 + 100 * i, width: 300, height: 40 }
          }))
      }),
      ...(platform === 'ios'
        ? {
            hierarchyRaw: async () =>
              `<XCUIElementTypeTextField name="E-mail address" value="${held.email}"/>` +
              `<XCUIElementTypeSecureTextField name="Password" value="${'•'.repeat(held.password.length)}"/>`
          }
        : {}),
      tapOn: async (selector: Record<string, unknown>) => {
        if (selector.text === 'Sign in') {
          send()
          return
        }
        if (selector.text === 'Use a password instead') {
          passwordForm = true
          return
        }
        const tapped = field(selector)
        if (tapped == null) return
        if (tapped !== 'address') steps.push(`tap ${JSON.stringify(selector)}`)
        focus = tapped
      },
      eraseText: async () => {
        if (focus === 'email' || focus === 'password') {
          steps.push(`erase ${focus}`)
          held[focus] = ''
        }
      },
      inputText: async ({ text }: { text: string }) => {
        if (focus !== 'email' && focus !== 'password') return
        steps.push(`type ${focus} ${text}`)
        held[focus] +=
          keepsFirstKey && focus === 'password' && held.password === ''
            ? text.slice(0, 1)
            : text
      },
      pressKey: async () => {
        // Enter in Safari's address bar opens the address.
        if (focus === 'address') focus = undefined
        else send()
      },
      hideKeyboard: async () => undefined,
      scrollUntilVisible: async () => undefined,
      assertVisible: async ({ text }: { text?: string }) => {
        if (text === 'Sign in to TeamStation' && !signedIn) return
        throw new Error('not shown')
      },
      assertNotVisible: async ({ text }: { text?: string }) => {
        if (text === 'Use a password instead') {
          if (!passwordForm) throw new Error('still shown')
          return
        }
        if (!signedIn) throw new Error('Sign in to TeamStation is shown')
      }
    }
    return { m, steps, signedIn: () => signedIn }
  }

  it("types into Safari's form through typeIntoField, so a password field that kept only its first key is typed again", async function () {
    const { m, steps, signedIn } = signInForm('ios', true)
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals('no failure')
    expect(signedIn()).equals(true)
    // The whole password reads back one key long: its first key alone,
    // then the rest, and nothing typed again after the form is sent.
    expect(steps.filter(step => step.startsWith('type password'))).deep.equals([
      `type password ${ACCOUNT.password}`,
      `type password ${ACCOUNT.password.slice(0, 1)}`,
      `type password ${ACCOUNT.password.slice(1)}`
    ])
    expect(steps.filter(step => step.startsWith('type email'))).deep.equals([
      `type email ${ACCOUNT.email}`
    ])
  })

  /** `m`'s password field takes no key typed into it until it has been sent `refusals` times. */
  function refusesPassword(m: any, refusals: number): void {
    const type = m.inputText
    const press = m.pressKey
    const tap = m.tapOn
    let typedEmail = false
    let sends = 0
    m.inputText = async (value: { text: string }) => {
      if (value.text === ACCOUNT.email) typedEmail = true
      else if (typedEmail && sends < refusals) return
      await type(value)
    }
    m.pressKey = async (value: unknown) => {
      if (typedEmail) sends++
      await press(value)
    }
    m.tapOn = async (selector: Record<string, unknown>) => {
      if (selector.text === 'Sign in') sends++
      await tap(selector)
    }
  }

  it("leaves a password Safari's field would not take to the form's next try, which signs in", async function () {
    const { m, steps, signedIn } = signInForm('ios')
    refusesPassword(m, 1)
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals('no failure')
    expect(signedIn()).equals(true)
    // Typed again after the form was sent once, and taken whole.
    expect(
      steps.filter(step => step.startsWith('type password')).at(-1)
    ).equals(`type password ${ACCOUNT.password}`)
  })

  it("fails with the password field's own miss when the form's tries all go by", async function () {
    const { m, signedIn } = signInForm('ios')
    refusesPassword(m, 3)
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).matches(/^Password never took the text typed into it: /)
    expect(failure).not.contains(ACCOUNT.password)
    expect(signedIn()).equals(false)
  })

  /** `m`'s page passes over the first `misses` taps on "Use a password instead". */
  function missesPasswordButton(m: any, misses: number): () => number {
    const tap = m.tapOn
    let taps = 0
    m.tapOn = async (selector: Record<string, unknown>) => {
      if (selector.text === 'Use a password instead' && ++taps <= misses) return
      await tap(selector)
    }
    return () => taps
  }

  it('taps for the password form again when the page did not take the tap', async function () {
    const { m, signedIn } = signInForm('ios')
    const taps = missesPasswordButton(m, 1)
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals('no failure')
    expect(taps()).equals(2)
    expect(signedIn()).equals(true)
  })

  it("puts Safari's keyboard away before it taps for the password form", async function () {
    const { m, signedIn } = signInForm('ios')
    // The keyboard's toolbar takes every tap on the button it covers.
    const page = m.hierarchy
    const tap = m.tapOn
    let keyboard = true
    m.hierarchy = async () => {
      const { children } = await page()
      const toolbar = ['Previous', 'Next', 'Done'].map(id => ({ id }))
      return { children: [...children, ...(keyboard ? toolbar : [])] }
    }
    m.tapOn = async (selector: Record<string, unknown>) => {
      if (selector.id === 'Done') keyboard = false
      else if (selector.text !== 'Use a password instead' || !keyboard)
        await tap(selector)
    }
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals('no failure')
    expect(signedIn()).equals(true)
  })

  it("closes iOS's saved-password sheet before it taps for the password form", async function () {
    const { m, signedIn } = signInForm('ios')
    const closed = coverWithSheet(m)
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals('no failure')
    expect(closed()).equals(1)
    expect(signedIn()).equals(true)
  })

  it('types nothing when the password form never opens', async function () {
    const { m, steps } = signInForm('ios')
    missesPasswordButton(m, 3)
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals(
      'the password form did not open after 3 taps on "Use a password instead"'
    )
    expect(steps.filter(step => step.startsWith('type '))).deep.equals([])
  })

  it("types nothing when the button is out of view and the form is still the code's, and says why the tap failed", async function () {
    const { m, steps } = signInForm('ios')
    const tap = m.tapOn
    m.tapOn = async (selector: Record<string, unknown>) => {
      if (selector.text === 'Use a password instead')
        throw new Error('Element not found: Use a password instead')
      await tap(selector)
    }
    // Out of view, the button is "not visible" though the form never turned.
    m.assertNotVisible = async () => undefined
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals(
      'the password form did not open after 3 taps on "Use a password instead": Element not found: Use a password instead'
    )
    expect(steps.filter(step => step.startsWith('type '))).deep.equals([])
  })

  /** Chrome's button is out of view for the first `misses` taps, and so "not visible". */
  function hidesPasswordButton(m: any, misses: number): () => number {
    const tap = m.tapOn
    const gone = m.assertNotVisible
    let taps = 0
    m.tapOn = async (selector: Record<string, unknown>) => {
      if (selector.text === 'Use a password instead' && ++taps <= misses)
        throw new Error('Element not found: Use a password instead')
      await tap(selector)
    }
    m.assertNotVisible = async (selector: Record<string, unknown>) => {
      if (selector.text !== 'Use a password instead') await gone(selector)
    }
    return () => taps
  }

  it("taps again in Chrome when the tap failed and the form is still the code's", async function () {
    const { m, signedIn } = signInForm('android')
    const taps = hidesPasswordButton(m, 1)
    const failure = await onMockedClock(
      signInOnPhone(m, ACCOUNT, ORIGIN, false)
    )
    expect(failure).equals('no failure')
    expect(taps()).equals(2)
    expect(signedIn()).equals(true)
  })

  it('types nothing in Chrome when the form never opens, and says why the tap failed', async function () {
    const { m, steps } = signInForm('android')
    const taps = hidesPasswordButton(m, 3)
    const failure = await onMockedClock(
      signInOnPhone(m, ACCOUNT, ORIGIN, false)
    )
    expect(failure).equals(
      'the password form did not open after 3 taps on "Use a password instead": Element not found: Use a password instead'
    )
    expect(taps()).equals(3)
    expect(steps.filter(step => step.startsWith('type '))).deep.equals([])
  })

  it("fails with the device's own error when it cannot be asked for the password form", async function () {
    for (const platform of ['ios', 'android'] as const) {
      const { m, steps } = signInForm(platform)
      const tap = m.tapOn
      let lost = false
      const page = m.hierarchy
      m.tapOn = async (selector: Record<string, unknown>) => {
        if (selector.text === 'Use a password instead') lost = true
        if (lost) throw new Error('the device is gone')
        await tap(selector)
      }
      m.hierarchy = async () => {
        if (lost) throw new Error('no tree')
        return await page()
      }
      const failure = await onMockedClock(
        signInOnPhone(m, ACCOUNT, ORIGIN, platform === 'ios')
      )
      expect(failure).equals(
        'the password form did not open after 3 taps on "Use a password instead": the device is gone'
      )
      expect(steps.filter(step => step.startsWith('type '))).deep.equals([])
    }
  })

  it('goes on when the page took the first tap late, though the button is gone for the second', async function () {
    const { m, signedIn } = signInForm('ios')
    const tap = m.tapOn
    let taps = 0
    m.tapOn = async (selector: Record<string, unknown>) => {
      if (selector.text !== 'Use a password instead') await tap(selector)
      else if (++taps === 2) {
        await tap(selector)
        throw new Error('Element not found: Use a password instead')
      }
    }
    const failure = await onMockedClock(signInOnPhone(m, ACCOUNT, ORIGIN, true))
    expect(failure).equals('no failure')
    expect(taps).equals(2)
    expect(signedIn()).equals(true)
  })

  it("keeps Chrome's sign-in as it was: each field tapped where it is drawn and typed whole", async function () {
    const { m, steps, signedIn } = signInForm('android')
    const failure = await onMockedClock(
      signInOnPhone(m, ACCOUNT, ORIGIN, false)
    )
    expect(failure).equals('no failure')
    expect(signedIn()).equals(true)
    expect(steps).deep.equals([
      `openLink ${ORIGIN}/account`,
      `openLink ${ORIGIN}/`,
      'tap {"point":"150,320"}',
      'erase email',
      `type email ${ACCOUNT.email}`,
      'tap {"point":"150,420"}',
      `type password ${ACCOUNT.password}`
    ])
  })
})
