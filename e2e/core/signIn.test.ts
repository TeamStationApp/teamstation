import { expect } from 'chai'
import { describe, it } from 'mocha'

import { markCloudPhone } from './cloudPhone'
import { coverWithSheet } from './savedPasswordSheetFakes'
import {
  EMAIL_FIELD,
  PASSWORD_FIELD,
  signedInMark,
  signInOnAnySurface
} from './signIn'

const ACCOUNT = {
  email: 'box+c@example.test',
  password: 'pw-123456789',
  displayName: 'Dave Roberts'
}

/** No waiting between busy tries. */
const NO_WAIT = { sleep: async () => undefined, random: () => 0 }

interface FormOptions {
  /** The home's account button: the phone header's, or the wide sidebar's. */
  layout?: 'phone' | 'sidebar'
  /** What each send answers, in turn; once spent, the last repeats. */
  answers?: Array<'signed-in' | 'busy' | 'refused'>
  /** After the nth send, the form falls back to its code view (the iOS app's). */
  codeViewAfterSend?: number
  /** A device with no keyboard to hide (a browser). */
  keyboard?: boolean
  /**
   * Android's tree: the fields carry the app's ids and report focus, and a
   * tap on "Password" by its text lands on the label above the field and
   * leaves the focus where it was.
   */
  android?: boolean
  /** Hiding the keyboard sends Return, which sends the form (Safari's). */
  returnSends?: boolean
  /** The home's account button shows only from this many looks at it on. */
  lateMark?: number
  /** Google's save-password sheet covers the form from this many looks on, until "Not now". */
  saveSheetAfterLooks?: number
  /**
   * iOS's "Save Password?" sheet is up over the form, which stays in the
   * tree beneath it: every tap on the page is lost until its "Not Now".
   */
  iosSaveSheet?: boolean
  /**
   * The keyboard a typed e-mail leaves up covers the password field, and
   * maestro-d refuses a tap on it until the keyboard is hidden (Android)
   * or the field is scrolled into view (either).
   */
  keyboardCoversPassword?: boolean
  /** Taps on "Use a password instead" the page loses, as one while Safari settles. */
  lostPasswordTaps?: number
  /** Safari's form toolbar is up over the code view: taps on the page are lost until its Done is tapped. */
  formToolbar?: boolean
  /**
   * Safari's form toolbar comes up with the keyboard once a field is typed
   * into, and the driver's hideKeyboard leaves it up (a Device Farm iPhone):
   * it covers the form's "Sign in", whose tap is lost until its Done.
   */
  toolbarOnTyping?: boolean
  /**
   * A server-rendered page in Safari that runs its script only after this
   * long: taps until then do nothing, and an address typed before then is
   * not the page's, so "Send me a sign-in code" stays disabled until one is
   * typed after.
   */
  liveAfterMs?: number
  /**
   * A Device Farm iPhone (a cloud phone): its Appium driver's tap on the
   * text "Sign in" lands on the screen's title, and only a tap on the
   * "Sign in" below the password field reaches the button.
   */
  cloud?: boolean
}

/**
 * The sign-in screen as maestro-d sees it: plain text matches a label
 * case-insensitively anywhere in it, as WebDriverAgent does, and text with
 * regex metacharacters is a regex. Typing goes to the field last tapped.
 */
interface FormState {
  view: 'code' | 'password' | 'home'
  email: string
  password: string
  focused: 'email' | 'password' | undefined
  error: string | undefined
  sends: number
  /** The address and password as each send had them. */
  sent: Array<{ email: string; password: string }>
  looked: string[]
  /** The selectors of the taps that found the form's "Sign in". */
  signInTaps: unknown[]
}

/** Calls `up` on each tap of the form's e-mail or password field, as a phone's keyboard comes up for it. */
function keyboardOnFieldTap(device: Record<string, any>, up: () => void): void {
  const tap = device.tapOn as (selector: unknown) => Promise<void>
  device.tapOn = async (selector: { text?: string; id?: string }) => {
    await tap(selector)
    if (
      [EMAIL_FIELD.id, PASSWORD_FIELD.id].includes(selector.id ?? '') ||
      [EMAIL_FIELD.name, PASSWORD_FIELD.name].includes(selector.text ?? '')
    )
      up()
  }
}

function fakeForm(options: FormOptions = {}): {
  device: Record<string, any>
  state: FormState
} {
  const answers = options.answers ?? ['signed-in']
  const state: FormState = {
    view: 'code',
    email: '',
    password: '',
    focused: undefined,
    error: undefined,
    sends: 0,
    sent: [],
    looked: [],
    signInTaps: []
  }
  let sheetGone = false
  let lostTaps = 0
  const created = Date.now()
  const live = (): boolean =>
    options.liveAfterMs == null || Date.now() - created >= options.liveAfterMs
  /** The address as the running page has it. */
  let pageEmail = ''
  /** When each tap on "Use a password instead" came, from the start. */
  const passwordTaps: number[] = []
  let keyboardUp = false
  const coversPassword = (): boolean =>
    options.keyboardCoversPassword === true &&
    keyboardUp &&
    state.focused === 'email'
  const sheetUp = (): boolean =>
    options.saveSheetAfterLooks != null &&
    !sheetGone &&
    state.looked.length >= options.saveSheetAfterLooks
  const iosSheetUp = (): boolean => options.iosSaveSheet === true && !sheetGone
  const labels = (): string[] =>
    iosSheetUp()
      ? [...pageLabels(), 'Save Password?', 'Not Now', 'Save']
      : pageLabels()
  const pageLabels = (): string[] => {
    if (sheetUp()) {
      return [
        'Save password to Google Password Manager?',
        'Not now',
        'Continue'
      ]
    }
    if (state.view === 'home') {
      const marks = state.looked.filter(text => text.startsWith('^Account'))
      if (marks.length < (options.lateMark ?? 0)) return ['Your Home']
      return [
        options.layout === 'sidebar' ? 'Home' : 'TeamStation menu',
        `Account, ${ACCOUNT.displayName}`
      ]
    }
    const error = state.error == null ? [] : [state.error]
    return state.view === 'code'
      ? [
          'Sign in to TeamStation',
          'E-mail address',
          ...error,
          'Send me a sign-in code',
          'Use a password instead'
        ]
      : [
          'Sign in to TeamStation',
          'E-mail address',
          'Password',
          ...error,
          'Sign in',
          'Use a sign-in code'
        ]
  }
  // A control named exactly so comes first, as a browser's buttons do.
  const find = (text: string): string | undefined =>
    /[\^$()[\]?*+|]/.test(text)
      ? labels().find(label => new RegExp(text).test(label))
      : (labels().find(label => label === text) ??
        labels().find(label =>
          label.toLowerCase().includes(text.toLowerCase())
        ))
  const send = (): void => {
    state.sends++
    state.sent.push({ email: state.email, password: state.password })
    const answer = answers[Math.min(state.sends, answers.length) - 1]
    if (answer === 'signed-in' && state.password === ACCOUNT.password) {
      state.view = 'home'
      return
    }
    state.error =
      answer === 'busy'
        ? 'Password verification is busy. Please try again'
        : 'Wrong e-mail or password'
    if (state.sends === options.codeViewAfterSend) {
      state.view = 'code'
      state.password = ''
    }
  }
  let toolbarUp = options.formToolbar === true
  const device: Record<string, any> = {
    assertVisible: async (selector: { text: string }) => {
      state.looked.push(selector.text)
      if (find(selector.text) == null) {
        throw new Error(`Element not visible: text='${selector.text}'`)
      }
    },
    hierarchy: async () => ({
      children: toolbarUp
        ? [{ id: 'Previous' }, { id: 'Next' }, { id: 'Done' }]
        : []
    }),
    tapOn: async (selector: {
      text?: string
      id?: string
      below?: unknown
    }) => {
      if (selector.id === 'Done' && toolbarUp) {
        toolbarUp = false
        return
      }
      if (
        toolbarUp &&
        selector.text != null &&
        (options.toolbarOnTyping !== true || find(selector.text) === 'Sign in')
      )
        return
      if (
        coversPassword() &&
        (selector.id === PASSWORD_FIELD.id || selector.text === 'Password')
      ) {
        throw new Error(
          `tapOn ${selector.id == null ? `text=${selector.text}` : `id=${selector.id}`}: Element found but keyboard is covering it`
        )
      }
      if (selector.id != null) {
        if (options.android !== true || state.view === 'home')
          throw new Error(`Element not found: id ${selector.id}`)
        if (selector.id === EMAIL_FIELD.id) state.focused = 'email'
        else if (selector.id === PASSWORD_FIELD.id && state.view === 'password')
          state.focused = 'password'
        else throw new Error(`Element not found: id ${selector.id}`)
        return
      }
      const label = find(selector.text!)
      if (options.android === true && label === 'Password') return
      if (label == null) throw new Error(`Element not found: ${selector.text}`)
      if (label === 'Not now' || label === 'Not Now') {
        sheetGone = true
        return
      }
      // Under iOS's sheet, a tap on the page is lost.
      if (iosSheetUp()) return
      if (label === 'E-mail address') state.focused = 'email'
      else if (label === 'Password') state.focused = 'password'
      else if (label === 'Use a password instead') {
        passwordTaps.push(Date.now() - created)
        if (!live()) return
        if ((options.lostPasswordTaps ?? 0) > lostTaps++) return
        state.view = 'password'
        state.password = ''
        state.error = undefined
      } else if (label === 'Use a sign-in code') {
        state.view = 'code'
        state.password = ''
        state.error = undefined
      } else if (label === 'Sign in' && state.view === 'password') {
        state.signInTaps.push(selector)
        // The title above the form, on a cloud iPhone.
        if (options.cloud === true && selector.below == null) return
        send()
      }
    },
    eraseText: async () => {
      if (state.focused === 'email') state.email = ''
      if (state.focused === 'email' && live()) pageEmail = ''
      if (state.focused === 'password') state.password = ''
    },
    inputText: async ({ text }: { text: string }) => {
      keyboardUp = true
      if (options.toolbarOnTyping === true) toolbarUp = true
      if (state.focused === 'email') state.email += text
      if (state.focused === 'email' && live()) pageEmail += text
      if (state.focused === 'password') state.password += text
    },
    passwordTaps
  }
  if (options.liveAfterMs != null) {
    device.hierarchy = async () => ({
      children: [
        { id: 'URL' },
        ...(toolbarUp
          ? [{ id: 'Previous' }, { id: 'Next' }, { id: 'Done' }]
          : []),
        ...(state.view === 'code'
          ? [
              {
                accessibilityText: 'Send me a sign-in code',
                enabled: live() && pageEmail.length > 3
              }
            ]
          : [])
      ]
    })
  }
  if (options.keyboard !== false) {
    device.hideKeyboard = async () => {
      keyboardUp = false
      // Return sends the form from either field (LoginScreen's onSubmitEditing).
      if (options.returnSends === true && state.view === 'password') send()
    }
  }
  device.platformInfo = async () => ({
    platform: options.android === true ? 'android' : 'ios'
  })
  if (options.keyboardCoversPassword === true) {
    device.scrollUntilVisible = async () => {
      keyboardUp = false
    }
  }
  if (options.android === true) {
    device.hierarchy = async () => ({
      children:
        state.view === 'home'
          ? []
          : [
              {
                id: EMAIL_FIELD.id,
                accessibilityText: EMAIL_FIELD.name,
                focused: state.focused === 'email'
              },
              ...(state.view === 'password'
                ? [
                    {
                      id: PASSWORD_FIELD.id,
                      accessibilityText: PASSWORD_FIELD.name,
                      focused: state.focused === 'password'
                    }
                  ]
                : [])
            ]
    })
  }
  if (options.cloud === true) markCloudPhone(device)
  return { device, state }
}

describe('signing in on any surface', function () {
  it('marks a signed-in screen by the account’s own button, at any width', function () {
    const mark = new RegExp(signedInMark(ACCOUNT))
    expect(mark.test('Account, Dave Roberts')).equals(true)
    expect(mark.test('Account, Dave Roberts, notifications waiting')).equals(
      true
    )
    expect(mark.test('Account, Someone Else')).equals(false)
    expect(mark.test('TeamStation menu')).equals(false)
    // A name with regex metacharacters is matched as written.
    const odd = new RegExp(signedInMark({ displayName: 'A. (Bo) Smith+' }))
    expect(odd.test('Account, A. (Bo) Smith+')).equals(true)
    expect(odd.test('Account, AX (Bo) Smith')).equals(false)
    expect(new RegExp(signedInMark({})).test('Account, Anyone')).equals(true)
  })

  it('taps the button below the password field on a cloud phone, not the title', async function () {
    const { device, state } = fakeForm({ cloud: true })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
    expect(state.signInTaps).deep.equals([
      { text: 'Sign in', below: { id: PASSWORD_FIELD.id } }
    ])
  })

  it('sends the form with the keyboard’s action key on a cloud Android phone, never hiding the keyboard', async function () {
    const { device, state } = fakeForm({
      cloud: true,
      android: true,
      returnSends: true
    })
    let hides = 0
    device.hideKeyboard = async () => {
      hides++
    }
    const keys: unknown[] = []
    device.pressKey = async (key: unknown) => {
      keys.push(key)
      // The password field's action key sends the form (onSubmitEditing).
      if (state.view === 'password') {
        state.view = 'home'
        state.sends++
      }
    }
    let front = 'app.test'
    device.state = async () => ({ foregroundApp: front })
    const launches: unknown[] = []
    device.launchApp = async (options: unknown) => {
      launches.push(options)
      front = 'app.test'
    }
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(hides).equals(0)
    expect(keys).deep.equals([{ key: 'Enter' }])
    expect(launches).deep.equals([])
  })

  it('brings the app back in front before a try on a cloud phone that sent it behind', async function () {
    const { device, state } = fakeForm({ cloud: true })
    let front = 'app.test'
    device.state = async () => ({ foregroundApp: front })
    const launches: unknown[] = []
    device.launchApp = async (options: unknown) => {
      launches.push(options)
      front = 'app.test'
    }
    const tapOn = device.tapOn
    let first = true
    device.tapOn = async (selector: { text?: string; below?: unknown }) => {
      // The first try's tap on the button puts the launcher in front
      // instead of sending the form.
      if (first && selector.text === 'Sign in' && selector.below != null) {
        first = false
        front = 'launcher'
        return
      }
      return tapOn(selector)
    }
    const look = device.assertVisible
    device.assertVisible = async (selector: { text: string }) => {
      if (front !== 'app.test') throw new Error('Element not visible')
      return look(selector)
    }
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(launches).deep.equals([{ appId: 'app.test', stopApp: false }])
  })

  it('taps "Sign in" by its text alone on a phone that is not in the cloud', async function () {
    const { device, state } = fakeForm()
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.signInTaps).deep.equals([{ text: 'Sign in' }])
  })

  it('signs in at 1280 px, where the sidebar replaces the TeamStation menu', async function () {
    const { device, state } = fakeForm({ layout: 'sidebar', keyboard: false })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
    expect(state.looked).not.includes('TeamStation menu')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
  })

  it('leaves a form Return already sent, though its home shows late', async function () {
    const { device, state } = fakeForm({ returnSends: true, lateMark: 3 })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
  })

  it('answers a save-password sheet that comes up over the form late', async function () {
    const { device, state } = fakeForm({ saveSheetAfterLooks: 1 })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.looked).includes('^Not [Nn]ow$')
  })

  it('puts away iOS\'s "Save Password?" sheet over the form before tapping "Use a password instead"', async function () {
    const { device, state } = fakeForm({ iosSaveSheet: true })
    await signInOnAnySurface(device, ACCOUNT, {
      busy: NO_WAIT,
      formBackoffMs: [50, 100]
    })
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
    expect(state.looked).includes('^Not [Nn]ow$')
  })

  it('loses the tap on "Use a password instead" under iOS\'s sheet when nothing answers it', async function () {
    const { device } = fakeForm({ iosSaveSheet: true })
    const tapOn = device.tapOn as (s: { text?: string }) => Promise<void>
    device.tapOn = async (selector: { text?: string }) => {
      if (selector.text === '^Not [Nn]ow$') return
      await tapOn(selector)
    }
    let failure: Error | undefined
    try {
      await signInOnAnySurface(device, ACCOUNT, {
        busy: NO_WAIT,
        formBackoffMs: [50, 100]
      })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals(
      "Element not visible: text='Use a sign-in code'"
    )
  })

  it('signs in through the phone header’s account button', async function () {
    const { device, state } = fakeForm({ layout: 'phone' })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
  })

  it('goes back to the password view, empty, when a try leaves the code view', async function () {
    // The iOS app: the first send is refused and the form falls back to its
    // code view, where "Password" would find "Use a password instead".
    const { device, state } = fakeForm({
      answers: ['refused', 'signed-in'],
      codeViewAfterSend: 1
    })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password },
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
    // The password never went into the e-mail field.
    expect(state.email).equals(ACCOUNT.email)
  })

  it('taps "Use a password instead" once more when the page lost the first tap', async function () {
    const { device, state } = fakeForm({ lostPasswordTaps: 1 })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
  })

  it('waits for a server-rendered page to be live before tapping "Use a password instead"', async function () {
    const { device, state } = fakeForm({ liveAfterMs: 300 })
    await signInOnAnySurface(device, ACCOUNT, {
      busy: NO_WAIT,
      formBackoffMs: [100, 200, 400, 800]
    })
    expect(state.view).equals('home')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
    // Not one tap went to the page before it was live.
    expect(device.passwordTaps.length).greaterThan(0)
    expect(Math.min(...device.passwordTaps)).at.least(300)
  })

  it('taps "Use a password instead" again, backing off, while the page loses the taps', async function () {
    const { device, state } = fakeForm({ lostPasswordTaps: 3 })
    // How long each look for the code view after a tap was given.
    const waits: number[] = []
    const assertVisible = device.assertVisible as (s: {
      text: string
      timeout: number
    }) => Promise<void>
    device.assertVisible = async (selector: {
      text: string
      timeout: number
    }) => {
      if (selector.text === 'Use a sign-in code' && state.sends === 0)
        waits.push(selector.timeout)
      await assertVisible(selector)
    }
    await signInOnAnySurface(device, ACCOUNT, {
      busy: NO_WAIT,
      formBackoffMs: [100, 200, 400, 800]
    })
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
    expect(device.passwordTaps).length(4)
    // The first look is for a form left on its password view; then one per tap, each longer.
    expect(waits.slice(1)).deep.equals([100, 200, 400, 800])
  })

  it('gives up on a form that never takes the tap once the backoff is spent', async function () {
    const { device, state } = fakeForm({ lostPasswordTaps: 100 })
    let failure: Error | undefined
    try {
      await signInOnAnySurface(device, ACCOUNT, {
        busy: NO_WAIT,
        formBackoffMs: [50, 100]
      })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals(
      "Element not visible: text='Use a sign-in code'"
    )
    expect(device.passwordTaps).length(2)
    expect(state.sends).equals(0)
  })

  it('puts away Safari\'s form toolbar before tapping "Use a password instead"', async function () {
    const { device, state } = fakeForm({ formToolbar: true })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
  })

  it('closes iOS\'s saved-password sheet over "Use a password instead" before tapping it', async function () {
    const { device, state } = fakeForm()
    const closed = coverWithSheet(device, () => state.view === 'code')
    await signInOnAnySurface(device, ACCOUNT)
    expect(closed()).equals(1)
    expect(state.view).equals('home')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
  })

  it('puts away Safari\'s form toolbar a hidden keyboard leaves over "Sign in" before tapping it', async function () {
    const { device, state } = fakeForm({ cloud: true, toolbarOnTyping: true })
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
    expect(state.signInTaps).deep.equals([
      { text: 'Sign in', below: { id: PASSWORD_FIELD.id } }
    ])
  })

  it('empties both fields before a try on the password view', async function () {
    const { device, state } = fakeForm({ answers: ['refused', 'signed-in'] })
    const typed: string[] = []
    const input = device.inputText as (value: { text: string }) => Promise<void>
    device.inputText = async (value: { text: string }) => {
      typed.push(`${state.focused}:${state.email}|${state.password}`)
      await input(value)
    }
    await signInOnAnySurface(device, ACCOUNT)
    expect(state.view).equals('home')
    // Each field was empty when its text went in, on both tries.
    expect(typed).deep.equals([
      'email:|',
      `password:${ACCOUNT.email}|`,
      'email:|',
      `password:${ACCOUNT.email}|`
    ])
  })

  it('tries a busy answer again with the busy backoff, and keeps its tries for dropped keys', async function () {
    const waits: number[] = []
    const { device, state } = fakeForm({
      answers: ['busy', 'busy', 'busy', 'signed-in']
    })
    await signInOnAnySurface(device, ACCOUNT, {
      busy: {
        sleep: async ms => {
          waits.push(ms)
        },
        random: () => 0
      }
    })
    expect(state.view).equals('home')
    expect(state.sends).equals(4)
    // busyRetry.ts's backoff: half of 250, 500 and 1000 ms with no jitter.
    expect(waits).deep.equals([125, 250, 500])
  })

  it('gives up on a form that stays busy once the busy budget is spent', async function () {
    let clock = 0
    const { device, state } = fakeForm({ answers: ['busy'] })
    let failure: Error | undefined
    try {
      await signInOnAnySurface(device, ACCOUNT, {
        busy: {
          budgetMs: 1000,
          sleep: async ms => {
            clock += ms
          },
          random: () => 0,
          now: () => clock
        }
      })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).matches(/password verification stayed busy/)
    expect(state.view).not.equals('home')
  })

  it('reports the device’s own failure after three refused tries', async function () {
    const { device, state } = fakeForm({ answers: ['refused'] })
    let failure: Error | undefined
    try {
      await signInOnAnySurface(device, ACCOUNT, { busy: NO_WAIT })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals(
      `Element not visible: text='${signedInMark(ACCOUNT)}'`
    )
    expect(state.sends).equals(3)
  })

  it('taps each field by its id on Android, where a tap on the Password label leaves the focus in the e-mail field', async function () {
    const { device, state } = fakeForm({ android: true })
    const taps: unknown[] = []
    const tapOn = device.tapOn as (s: unknown) => Promise<void>
    device.tapOn = async (selector: unknown) => {
      taps.push(selector)
      await tapOn(selector)
    }
    await signInOnAnySurface(device, ACCOUNT, { busy: NO_WAIT })
    expect(state.view).equals('home')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
    expect(taps).deep.includes({ id: 'login-email' })
    expect(taps).deep.includes({ id: 'login-password' })
    expect(taps).not.deep.includes({ text: 'Password' })
  })

  it('stops before typing when the tapped field never takes focus', async function () {
    const { device, state } = fakeForm({ android: true })
    // A field id the build does not have: tapped by its label, which on
    // Android's tree leaves the e-mail field focused.
    const hierarchy = device.hierarchy as () => Promise<any>
    device.hierarchy = async () => {
      const tree = await hierarchy()
      for (const node of tree.children) {
        if (node.id === PASSWORD_FIELD.id) delete node.id
      }
      return tree
    }
    let failure: Error | undefined
    try {
      await signInOnAnySurface(device, ACCOUNT, {
        busy: NO_WAIT,
        focus: { focusMs: 20, anyFocusMs: 10 }
      })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).matches(/^Password never took focus/)
    // The password never went into the e-mail field.
    expect(state.email).equals(ACCOUNT.email)
    expect(state.sends).equals(0)
  })

  it('stops when a try got in after its wait', async function () {
    const { device, state } = fakeForm()
    // The home comes up only once the try's own wait is over.
    let checks = 0
    const assertVisible = device.assertVisible as (s: {
      text: string
    }) => Promise<void>
    device.assertVisible = async (selector: { text: string }) => {
      if (selector.text === signedInMark(ACCOUNT) && checks++ < 3) {
        throw new Error('not yet')
      }
      await assertVisible(selector)
    }
    await signInOnAnySurface(device, ACCOUNT, { busy: NO_WAIT })
    expect(state.view).equals('home')
    expect(state.sends).equals(1)
  })

  it('hides the keyboard that covers the password field on Android, then types the password', async function () {
    const { device, state } = fakeForm({
      android: true,
      keyboardCoversPassword: true
    })
    const calls: string[] = []
    const hide = device.hideKeyboard as () => Promise<void>
    device.hideKeyboard = async () => {
      calls.push(`hide with password '${state.password}'`)
      await hide()
    }
    await signInOnAnySurface(device, ACCOUNT, { busy: NO_WAIT })
    expect(state.view).equals('home')
    expect(calls[0]).equals("hide with password ''")
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
  })

  it('hides no keyboard on Android that is not up, where the hide is Back and takes the app away', async function () {
    const { device, state } = fakeForm({ android: true })
    // A tap on a field brings the keyboard up, and it goes down by itself
    // once the password is in.
    let keyboard = false
    let backgrounded = false
    keyboardOnFieldTap(device, () => {
      keyboard = true
    })
    const inputText = device.inputText as (v: unknown) => Promise<void>
    device.inputText = async (value: unknown) => {
      keyboard = true
      await inputText(value)
      if (state.focused === 'password') keyboard = false
    }
    device.keyboardVisible = async () => ({ data: { visible: keyboard } })
    const hides: boolean[] = []
    device.hideKeyboard = async () => {
      hides.push(keyboard)
      if (!keyboard) backgrounded = true
      keyboard = false
    }
    for (const name of ['assertVisible', 'tapOn']) {
      const real = device[name] as (s: unknown) => Promise<void>
      device[name] = async (selector: unknown) => {
        if (backgrounded) throw new Error('the app is in the background')
        await real(selector)
      }
    }
    await signInOnAnySurface(device, ACCOUNT, { busy: NO_WAIT })
    expect(hides).deep.equals([])
    expect(state.view).equals('home')
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
  })

  it('still hides a keyboard that is up on Android before tapping Sign in', async function () {
    const { device, state } = fakeForm({ android: true })
    let keyboard = false
    keyboardOnFieldTap(device, () => {
      keyboard = true
    })
    const inputText = device.inputText as (v: unknown) => Promise<void>
    device.inputText = async (value: unknown) => {
      keyboard = true
      await inputText(value)
    }
    device.keyboardVisible = async () => ({ data: { visible: keyboard } })
    const hides: boolean[] = []
    device.hideKeyboard = async () => {
      hides.push(keyboard)
      keyboard = false
    }
    await signInOnAnySurface(device, ACCOUNT, { busy: NO_WAIT })
    expect(hides).deep.equals([true])
    expect(state.view).equals('home')
  })

  it('sends nothing early on iOS when the keyboard covers the password field', async function () {
    const { device, state } = fakeForm({
      returnSends: true,
      keyboardCoversPassword: true
    })
    await signInOnAnySurface(device, ACCOUNT, { busy: NO_WAIT })
    expect(state.view).equals('home')
    // One send, with the password in: Return never sent a half-filled form.
    expect(state.sent).deep.equals([
      { email: ACCOUNT.email, password: ACCOUNT.password }
    ])
  })
})
