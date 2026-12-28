import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { BlockedError } from '../../core/result'
import { inRun } from '../../core/runScope'
import { takeShortfalls } from '../../core/shortfalls'
import type { HarnessContext, Surface } from '../../core/spec'
import {
  abovePinned,
  appKindOf,
  begin,
  bookReader,
  clearFoot,
  flat,
  holdRequests,
  listOf,
  literal,
  named,
  type Node,
  offWindow,
  open,
  openScorer,
  outOfList,
  PAGE_TEXT,
  safariChromeTop,
  scorerOn,
  signedOut,
  textOf,
  timing,
  until,
  waitForBook,
  windowOf
} from './scorerSheets'

const box = (
  x: number,
  y: number,
  width = 40,
  height = 20
): Node['bounds'] => ({
  x,
  y,
  width,
  height
})

/** A screen of `nodes` in a window 400 by 800. */
function screen(nodes: Node[]): Node {
  return { type: 'Window', bounds: box(0, 0, 400, 800), children: nodes }
}

/**
 * A device that records each command and shows `screens` in turn, the last
 * kept; its screenshot is `shot`.
 */
function device(
  screens: Node[],
  shot: Buffer = Buffer.alloc(0)
): { m: any; steps: unknown[][] } {
  const steps: unknown[][] = []
  let shown = 0
  const record =
    (name: string) =>
    async (...args: unknown[]): Promise<void> => {
      steps.push([name, ...args])
    }
  const m = {
    hierarchy: async () => screens[Math.min(shown++, screens.length - 1)],
    tapOn: record('tapOn'),
    swipe: record('swipe'),
    eraseText: record('eraseText'),
    inputText: record('inputText'),
    pressKey: record('pressKey'),
    openLink: record('openLink'),
    launchApp: record('launchApp'),
    stopApp: record('stopApp'),
    killApp: record('killApp'),
    takeScreenshot: record('takeScreenshot'),
    screenshot: async () => shot,
    waitForAnimationToEnd: record('waitForAnimationToEnd'),
    extendedWaitUntil: record('extendedWaitUntil'),
    assertVisible: async (options: { text?: string }) => {
      steps.push(['assertVisible', options])
      if (options.text === '^Open$') throw new Error('not asked')
    }
  }
  return { m, steps }
}

/**
 * Safari's part of a fake phone, as `openInSafari` drives it: each address
 * typed into its bar goes to `steps` as `opened`, after the start before it.
 */
function safariBar(steps: unknown[]): Record<string, any> {
  return {
    launchApp: async (options: unknown) => {
      steps.push(['launchApp', options])
    },
    hierarchy: async () => ({}),
    inputText: async ({ text }: { text: string }) => {
      steps.push(['opened', text])
    },
    pressKey: async () => undefined
  }
}

/** `path` of the stack opened in a Safari started afresh, in `safariBar`'s steps. */
const openedAfresh = (path: string): unknown[] => [
  ['launchApp', { appId: 'com.apple.mobilesafari', stopApp: true }],
  ['opened', `https://stack.example.test${path}`]
]

const artifact = (name: string): string => `/run/${name}`

const PLAYER_FIELDS = ['First Name', 'Last Name', 'Jersey Number']
/** The id the app gives each player field, which names it on iOS in place of its label. */
const PLAYER_IDS: Record<string, string> = {
  'First Name': 'playerEntryFirstName',
  'Last Name': 'playerEntryLastName',
  'Jersey Number': 'playerEntryJersey'
}

/**
 * The player sheet's three fields on a device that moves focus late: the
 * first text typed after a Return goes to the field that was losing focus.
 * A field in `deaf` takes no text at all; its typing goes nowhere. With
 * `reportsFocus` the tree marks the focused field, as Android's does, and
 * gives no field a value; otherwise it is iOS's, valued and focus-blind,
 * each field under a static label of the same name. A field in `unlisted`
 * is left out of the normalized tree. A field in `redraws` drops the keys
 * of a whole string that arrive while it redraws after the first: it keeps
 * the first and last of them ("Jose" reads "Je"), and each key typed on
 * its own. With `lifts` the keyboard lifts the sheet once a field first
 * takes focus, as iOS 27's does: each look at the tree finds the fields
 * 20 higher, until they are 60 up (one field's place), and keys typed
 * while it is still rising are dropped but the first.
 */
function playerSheet({
  deaf = [] as string[],
  unlisted = [] as string[],
  redraws = [] as string[],
  reportsFocus = false,
  focusLags = 0,
  lifts = false,
  ids = false,
  labelKeyed = [] as string[]
} = {}): { m: any; values: Record<string, string>; steps: unknown[][] } {
  // With ids, a field's node has its id and no label, and XCUITest names
  // it by its id, except the fields `labelKeyed` (an older build's).
  const rawName = (name: string): string =>
    ids && !labelKeyed.includes(name) ? PLAYER_IDS[name] : name
  const steps: unknown[][] = []
  const values: Record<string, string> = Object.fromEntries(
    PLAYER_FIELDS.map(name => [name, ''])
  )
  let focused: string | undefined
  let losing: string | undefined
  let lag = 0
  // Looks at the tree since the keyboard came up; none while it is down.
  let looks: number | undefined
  const rising = (): boolean => looks != null && looks < 3
  const y = (index: number): number =>
    100 + index * 60 - Math.min(60, 20 * (looks ?? 0))
  const m = {
    hierarchy: async (): Promise<Node> => {
      if (lag > 0) lag--
      if (looks != null) looks++
      return screen([
        ...PLAYER_FIELDS.flatMap((name, index): Node[] =>
          unlisted.includes(name)
            ? []
            : [
                {
                  ...(ids ? { id: PLAYER_IDS[name] } : { text: name }),
                  type: reportsFocus ? 'EditText' : 'TextField',
                  bounds: box(10, y(index), 200, 40),
                  ...(reportsFocus && focused === name && lag === 0
                    ? { focused: true }
                    : {})
                }
              ]
        ),
        ...(reportsFocus && lag > 0
          ? [{ text: 'Other', type: 'EditText', focused: true }]
          : [])
      ])
    },
    hierarchyRaw: async (): Promise<Buffer> =>
      Buffer.from(
        reportsFocus
          ? '<hierarchy/>'
          : PLAYER_FIELDS.map(
              name =>
                `<XCUIElementTypeStaticText name="${name}" value="${name}"/>` +
                `<XCUIElementTypeTextField name="${rawName(name)}"${
                  values[name] === '' ? '' : ` value="${values[name]}"`
                }/>`
            ).join('')
      ),
    tapOn: async (options: { point: string }) => {
      steps.push(['tapOn', options])
      const at = Number(options.point.split(',')[1])
      focused = PLAYER_FIELDS.find(
        (_, index) => at >= y(index) && at < y(index) + 40
      )
      lag = focusLags
      if (lifts && focused != null && looks == null) looks = 0
    },
    pressKey: async (key: string) => {
      steps.push(['pressKey', key])
      const next = PLAYER_FIELDS.indexOf(focused ?? '') + 1
      losing = focused
      focused = PLAYER_FIELDS[next]
    },
    eraseText: async (options: unknown) => {
      steps.push(['eraseText', options])
      if (focused != null && losing == null) values[focused] = ''
    },
    inputText: async ({ text }: { text: string }) => {
      steps.push(['inputText', { text }])
      const target = losing ?? focused
      losing = undefined
      if (target == null || deaf.includes(target)) return
      if (rising()) {
        values[target] += text[0]
        return
      }
      values[target] +=
        redraws.includes(target) && text.length > 2
          ? text[0] + text[text.length - 1]
          : text
    },
    waitForAnimationToEnd: async () => undefined
  }
  return { m, values, steps }
}

describe('scorerSheets', function () {
  let step = 0
  let draw = 0
  let signOut = 0
  let focusTimes = { focus: 0, anyFocus: 0, readBack: 0, safari: {} }
  beforeEach(function () {
    step = timing.step
    draw = timing.draw
    signOut = timing.signOut
    focusTimes = {
      focus: timing.focus,
      anyFocus: timing.anyFocus,
      readBack: timing.readBack,
      safari: timing.safari
    }
    timing.safari = { stepMs: 0, settleMs: 0 }
    timing.step = 1
    timing.draw = 20
    timing.focus = 30
    timing.anyFocus = 5
    timing.readBack = 20
  })
  afterEach(function () {
    timing.step = step
    timing.draw = draw
    timing.signOut = signOut
    Object.assign(timing, focusTimes)
  })

  it('reads nodes, names and the window', function () {
    const tree: Node = {
      text: 'a',
      children: [{ accessibilityText: 'b', children: [{ text: 'c' }] }]
    }
    expect(flat(tree).map(textOf)).deep.equals(['a', 'b', 'c'])
    expect(literal('a.b(c)')).equals('a\\.b\\(c\\)')
    expect(appKindOf('android-app')).equals('teamstation-android')
    expect(appKindOf('ios-app')).equals('teamstation-ios')
    expect(windowOf([{ bounds: box(1, 2) }])).deep.equals(box(1, 2))
    expect(windowOf([{ type: 'Window', bounds: box(0, 0, 9, 9) }])).deep.equals(
      box(0, 0, 9, 9)
    )
    // The runner's browser draws no bounds.
    expect(windowOf([{}])).equals(undefined)
    // Android: no Window node, and the status bar may come first.
    expect(
      windowOf([
        {},
        {
          id: 'com.android.systemui:id/status_bar',
          bounds: box(0, 0, 1080, 132)
        },
        { bounds: box(0, 0, 1080, 2400) },
        { text: 'Open scoring menu', bounds: box(900, 132, 126, 126) }
      ])
    ).deep.equals(box(0, 0, 1080, 2400))
    // A Window node wins over a larger node.
    expect(
      windowOf([
        { bounds: box(0, 0, 99, 99) },
        { type: 'Window', bounds: box(0, 0, 9, 9) }
      ])
    ).deep.equals(box(0, 0, 9, 9))
    const nodes: Node[] = [
      { text: 'Done', bounds: box(0, 0) },
      { id: 'MoreMenuButton', text: 'More', bounds: box(0, 0) },
      { text: 'Mookie Betts, jersey 1', bounds: box(0, 1) },
      { text: 'Undo Ball 1-0', bounds: box(0, 2) },
      { id: 'Settings', bounds: box(0, 3) },
      { text: 'Done' }
    ]
    expect(named(nodes, 'Done')?.bounds).deep.equals(box(0, 0))
    expect(named(nodes, 'More')).equals(undefined)
    expect(named(nodes, 'Mookie Betts')?.bounds).deep.equals(box(0, 1))
    expect(named(nodes, 'Undo Ball')?.bounds).deep.equals(box(0, 2))
    expect(named(nodes, 'Settings')?.bounds).deep.equals(box(0, 3))
    expect(listOf({ games: 'a,b' }, 'games')).deep.equals(['a', 'b'])
    expect(() => listOf({}, 'games')).throws('no games')
  })

  it('finds, taps and waits on what a phone browser page shows', async function () {
    const page: Node = {
      type: 'WebView',
      children: [
        { text: 'Ball', bounds: box(10, 100) },
        { text: 'Undo Ball', bounds: box(10, 200) }
      ]
    }
    const { m, steps } = device([
      screen([{ text: 'Safari' }, page]),
      screen([page])
    ])
    const s = scorerOn(
      m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    expect(s.native).equals(false)
    expect(await s.texts()).deep.equals(['Ball', 'Undo Ball'])
    await s.tap('Ball')
    expect(steps).deep.includes(['tapOn', { point: '30,110' }])
    expect(await s.tapStarts('Undo ')).equals('Undo Ball')
    await expectThrow(s.tapStarts('Nothing'), 'starts Nothing')
    await s.shown('^Ball$')
    await s.shown('Ball Undo')
    await s.shown('Undo', 5)
    await expectThrow(s.shown('Absent', 5), 'Not on screen: Absent')
    await s.gone('Absent')
    await expectThrow(s.gone('Ball', 5), 'Still on screen: Ball')
    await s.open('/games/g1/score')
    expect(steps).deep.includes([
      'openLink',
      { link: 'https://stack.example.test/games/g1/score', browser: true }
    ])
    // No keyboard up: nothing to finish, and no Done pressed.
    await s.finishKeyboard()
    expect(
      steps.some(row => row[0] === 'tapOn' && 'text' in (row[1] as object))
    ).equals(false)
    await s.tap('Done')
    // Not drawn by name: maestro-d's own match, which Done is not here.
    expect(steps).deep.includes(['tapOn', { text: '^Done$', timeout: 15000 }])
    await s.menu('Settings')
    await s.capture('settings')
    expect(steps).deep.includes([
      'takeScreenshot',
      { path: '/run/web-safari-ios-settings.png' }
    ])
  })

  it("takes a control at a phone page's foot once swipes stop moving it, with Safari 27's toolbar collapsed out of the tree", async function () {
    // Safari 27 collapses its bottom toolbar while the page scrolls, so no
    // toolbar node gives its top; the form is at its end and cannot scroll.
    const page: Node = {
      type: 'WebView',
      children: [
        { text: 'First Name', bounds: box(24, 300, 345, 40) },
        { text: 'Create Placeholder Player', bounds: box(24, 700, 345, 45) }
      ]
    }
    const shown: Node = {
      type: 'Window',
      bounds: box(0, 0, 393, 852),
      children: [page]
    }
    const { m, steps } = device([shown])
    const s = scorerOn(
      m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    // Over the fixed allowance (852 - 110 = 742), yet clear of the bar
    // Safari collapsed: one swipe learns it no longer moves, not eight.
    await s.reach('Create Placeholder Player')
    expect(steps.filter(row => row[0] === 'swipe')).has.length(1)
    // One the collapsed bar still covers is never taken for clear.
    const covered: Node = {
      type: 'Window',
      bounds: box(0, 0, 393, 852),
      children: [
        {
          type: 'WebView',
          children: [
            { text: 'First Name', bounds: box(24, 300, 345, 40) },
            { text: 'Create Placeholder Player', bounds: box(24, 780, 345, 45) }
          ]
        }
      ]
    }
    const low = scorerOn(
      device([covered]).m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    await expectThrow(
      low.reach('Create Placeholder Player'),
      'Create Placeholder Player never came clear on screen'
    )
    // Nor one under the roster sheet's footer, whatever the collapsed bar.
    const footed: Node = {
      type: 'Window',
      bounds: box(0, 0, 393, 852),
      children: [
        {
          type: 'WebView',
          children: [
            { text: 'Create Player', bounds: box(24, 700, 345, 45) },
            {
              text: 'Save Rosters',
              type: 'Button',
              bounds: box(232, 690, 145, 36)
            }
          ]
        }
      ]
    }
    const under = scorerOn(
      device([footed]).m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    await expectThrow(
      under.reach('Create Player'),
      'Create Player never came clear on screen'
    )
  })

  it('scrolls to a roster row its list grew down under the footer, rather than press the microphone there', async function () {
    // An iPhone's roster sheet, its Create Player row at `y`.
    const roster = (y: number): Node => ({
      type: 'Window',
      bounds: box(0, 0, 393, 852),
      children: [
        {
          id: 'Edit roster players',
          bounds: box(16, 231, 361, 501),
          children: [
            {
              text: 'Create Player',
              type: 'Button',
              bounds: box(24, y, 345, 79)
            }
          ]
        },
        { text: 'Dictation', type: 'Button', bounds: box(172, 740, 49, 48) },
        { text: 'Save Rosters', type: 'Button', bounds: box(232, 746, 145, 36) }
      ]
    })
    const on = (screens: Node[]): ReturnType<typeof device> & { s: any } => {
      const made = device(screens)
      return {
        ...made,
        s: scorerOn(made.m, 'ios-app', 'https://stack.example.test', artifact)
      }
    }
    const taps = (steps: unknown[][]): unknown[] =>
      steps.filter(([name]) => name === 'tapOn').map(([, options]) => options)
    const swipes = (steps: unknown[][]): number =>
      steps.filter(([name]) => name === 'swipe').length

    const nodes = flat(roster(712))
    expect(outOfList(nodes, named(nodes, 'Create Player')!)).equals(true)
    expect(outOfList(nodes, named(nodes, 'Dictation')!)).equals(false)
    expect(outOfList(nodes, named(nodes, 'Edit roster players')!)).equals(false)
    const clear = flat(roster(559))
    expect(outOfList(clear, named(clear, 'Create Player')!)).equals(false)

    // Its middle, 197,752, is the microphone's: scrolled to, then pressed.
    const grown = on([roster(712), roster(712), roster(559)])
    await grown.s.tap('Create Player')
    expect(swipes(grown.steps)).equals(1)
    expect(taps(grown.steps)).deep.equals([{ point: '197,599' }])

    // In its list, it is pressed where it is; so is the footer's own.
    const still = on([roster(559)])
    await still.s.tap('Create Player')
    await still.s.tap('Dictation')
    expect(swipes(still.steps)).equals(0)
    expect(taps(still.steps)).deep.equals([
      { point: '197,599' },
      { point: '197,764' }
    ])
  })

  it("never presses Safari's own Back for a page's Back the page has not drawn", async function () {
    const page: Node = {
      type: 'WebView',
      children: [{ text: 'Ball', bounds: box(10, 100) }]
    }
    // Safari's toolbar Back, outside the page.
    const safari = screen([{ text: 'Back', bounds: box(34, 770) }, page])
    const { m, steps } = device([safari, safari])
    const s = scorerOn(
      m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    await expectThrow(s.tap('Back'), 'Back is not on the page')
    expect(steps.some(row => row[0] === 'tapOn')).equals(false)
  })

  it("does not count iOS 27's closed keyboard parked below the window as up", async function () {
    const parked = screen([
      {
        type: 'Application',
        bounds: { x: 0, y: 0, width: 393, height: 852 },
        children: [
          { text: 'Save', bounds: box(10, 300) },
          {
            type: 'Keyboard',
            bounds: { x: 0, y: 869, width: 393, height: 292 }
          }
        ]
      }
    ])
    const { m, steps } = device([parked])
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await s.finishKeyboard()
    expect(steps.some(row => row[0] === 'pressKey')).equals(false)
  })

  it('scrolls to a control, types in fields and puts the keyboard away in the app', async function () {
    const low = screen([{ text: 'Save', bounds: box(10, 790) }])
    const field = screen([
      { text: 'Save', bounds: box(10, 300) },
      { text: 'First Name', type: 'TextField', bounds: box(10, 400) },
      { type: 'Keyboard' }
    ])
    const { m, steps } = device([low, field])
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    expect(s.native).equals(true)
    await s.reach('Save')
    expect(steps.filter(row => row[0] === 'swipe')).deep.equals([
      [
        'swipe',
        { startX: 260, startY: 600, endX: 260, endY: 280, duration: 400 }
      ]
    ])
    await s.input('First Name', 'Jose')
    expect(steps).deep.includes(['inputText', { text: 'Jose' }])
    await s.input('First Name', '')
    await expectThrow(s.input('Last Name', 'x'), 'No field Last Name')
    await s.finishKeyboard()
    expect(steps.filter(row => row[0] === 'pressKey')).has.length(3)
    await s.open('games/g1/score')
    expect(steps).deep.includes([
      'openLink',
      { link: 'teamstation-develop://games/g1/score' }
    ])
    await expectThrow(s.reach('Absent'), 'Absent never came clear')
  })

  it('retypes a field whose text went to the field a Return was leaving', async function () {
    const { m, values, steps } = playerSheet()
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await s.input('First Name', 'Jose')
    await m.pressKey('Enter')
    await s.input('Last Name', 'Lopez')
    await m.pressKey('Enter')
    await s.input('Jersey Number', '11')
    // Each field holds what was typed into it, the strayed text taken back
    // out of the field it went to.
    expect(values).deep.equals({
      'First Name': 'Jose',
      'Last Name': 'Lopez',
      'Jersey Number': '11'
    })
    const typed = steps.flatMap(row =>
      row[0] === 'inputText' ? [(row[1] as { text: string }).text] : []
    )
    // Lopez strays, Jose is put back, Lopez is retyped a key at a time;
    // then 11 strays, Lopez is put back and 11 is retyped.
    expect(typed).deep.equals([
      'Jose',
      'Lopez',
      'Jose',
      'L',
      'o',
      'p',
      'e',
      'z',
      '11',
      'Lopez',
      '1',
      '1'
    ])
    // An empty value is not read back, and is typed once.
    await s.input('Jersey Number', '')
    expect(values['Jersey Number']).equals('')
  })

  it('finds a field by the id the app gives it, reads it back by id, and puts a stray back by id', async function () {
    const { m, values, steps } = playerSheet({
      ids: true,
      redraws: ['Jersey Number']
    })
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    // No node reads First Name: the field is found by playerEntryFirstName.
    await s.input('First Name', 'Jose')
    await m.pressKey('Enter')
    await s.input('Last Name', 'Lopez')
    await s.input('Jersey Number', '123')
    expect(values).deep.equals({
      'First Name': 'Jose',
      'Last Name': 'Lopez',
      'Jersey Number': '123'
    })
    const typed = steps.flatMap(row =>
      row[0] === 'inputText' ? [(row[1] as { text: string }).text] : []
    )
    // Lopez strays into playerEntryFirstName, which is put back by its id;
    // Lopez is then read back by id as short and retyped a key at a time.
    // 123 drops its middle key on the redraw, which only a read by id sees
    // (XCUITest names no text field Jersey Number), and is typed again.
    expect(typed).deep.equals([
      'Jose',
      'Lopez',
      'Jose',
      'L',
      'o',
      'p',
      'e',
      'z',
      '123',
      '1',
      '2',
      '3'
    ])
  })

  it('does not put back the typed field where the tree keys it by its label', async function () {
    const { m, values, steps } = playerSheet({
      ids: true,
      labelKeyed: ['First Name']
    })
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await s.input('First Name', 'Jose')
    await s.input('Last Name', 'Lopez')
    expect(values).deep.equals({
      'First Name': 'Jose',
      'Last Name': 'Lopez',
      'Jersey Number': ''
    })
    const typed = steps.flatMap(row =>
      row[0] === 'inputText' ? [(row[1] as { text: string }).text] : []
    )
    expect(typed).deep.equals(['Jose', 'Lopez'])
  })

  it('fails naming the field and what it holds when the retype misses too', async function () {
    const { m } = playerSheet({ deaf: ['Last Name'] })
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await expectThrow(
      s.input('Last Name', 'Lopez'),
      'Last Name holds "" after typing "Lopez" whole, then one key at a time'
    )
  })

  it('types a field again one key at a time when it drops keys of a whole string', async function () {
    const { m, values, steps } = playerSheet({ redraws: ['First Name'] })
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await s.input('First Name', 'Jose')
    expect(values['First Name']).equals('Jose')
    const typed = steps.flatMap(row =>
      row[0] === 'inputText' ? [(row[1] as { text: string }).text] : []
    )
    expect(typed).deep.equals(['Jose', 'J', 'o', 's', 'e'])
  })

  it('types where a field is once the keyboard has lifted the sheet, and only once it holds still', async function () {
    const { m, values, steps } = playerSheet({ lifts: true })
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await s.input('First Name', 'Jose')
    // Typed whole after the sheet stopped rising: no key dropped, and
    // nothing went to Last Name, which rose into First Name's old place.
    expect(values).deep.equals({
      'First Name': 'Jose',
      'Last Name': '',
      'Jersey Number': ''
    })
    const typed = steps.flatMap(row =>
      row[0] === 'inputText' ? [(row[1] as { text: string }).text] : []
    )
    expect(typed).deep.equals(['Jose'])
    // The next field is pressed where it is now, 60 up.
    await s.input('Last Name', 'Lopez')
    expect(values['Last Name']).equals('Lopez')
    expect(steps.filter(row => row[0] === 'tapOn').at(-1)).deep.equals([
      'tapOn',
      { point: '110,120' }
    ])
  })

  it('fails naming a field that typing changed and that cannot be found to put back', async function () {
    const { m, values } = playerSheet({ unlisted: ['First Name'] })
    values['First Name'] = 'Jose'
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await m.tapOn({ point: '20,120' })
    await m.pressKey('Enter')
    await expectThrow(
      s.input('Last Name', 'Lopez'),
      'First Name went from "Jose" to "JoseLopez" while typing Last Name'
    )
  })

  it('waits for focus where the tree reports it, and types once with no value to read', async function () {
    const { m, values, steps } = playerSheet({
      reportsFocus: true,
      focusLags: 2
    })
    const s = scorerOn(m, 'android-app', 'https://stack.example.test', artifact)
    await s.input('Last Name', 'Lopez')
    expect(values['Last Name']).equals('Lopez')
    expect(steps.filter(row => row[0] === 'tapOn')).has.length(1)
    const stuck = playerSheet({ reportsFocus: true, focusLags: 1000 })
    const t = scorerOn(
      stuck.m,
      'android-app',
      'https://stack.example.test',
      artifact
    )
    await expectThrow(
      t.input('Last Name', 'Lopez'),
      'Last Name never took focus'
    )
    expect(stuck.steps.filter(row => row[0] === 'tapOn')).has.length(2)
    expect(stuck.steps.filter(row => row[0] === 'inputText')).has.length(0)
  })

  it("presses a field again in Safari when its toolbar says the press was lost, and lists it in the run's result", async function () {
    const { m, values } = playerSheet()
    const { hierarchy, tapOn } = m
    let presses = 0
    m.tapOn = async (options: { point: string }) => {
      if (++presses > 1) await tapOn(options)
    }
    m.hierarchy = async () => ({
      ...(await hierarchy()),
      children: [
        { type: 'WebView', children: (await hierarchy()).children },
        {
          type: 'Toolbar',
          children: [
            { id: 'Previous', type: 'Button', enabled: presses > 1 },
            { id: 'Next', type: 'Button', enabled: presses < 2 },
            { id: 'Done', type: 'Button' }
          ]
        }
      ]
    })
    const s = scorerOn(
      m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    const rows = await inRun({}, async () => {
      await s.input('Jersey Number', '24')
      return takeShortfalls()
    })
    expect(values['Jersey Number']).equals('24')
    expect(presses).equals(2)
    expect(rows.map(({ step: at, tool }) => [at, tool])).deep.equals([
      ['typing Jersey Number', 'safari-field-tap']
    ])
  })

  it('accepts the link prompt and finishes a keyboard that is already away', async function () {
    const { m, steps } = device([screen([{ text: 'Open', bounds: box(0, 0) }])])
    const s = scorerOn(m, 'android-app', 'https://stack.example.test', artifact)
    await s.open('games/g1')
    expect(steps).deep.includes(['tapOn', { point: '20,10' }])
    await s.finishKeyboard()
    expect(steps.filter(row => row[0] === 'pressKey')).has.length(0)
    const web = scorerOn(
      m,
      'web-chromium',
      'https://stack.example.test',
      artifact
    )
    expect((await web.nodes()).length).equals(2)
    await web.open('games/g1')
    expect(steps).deep.includes([
      'openLink',
      { link: 'https://stack.example.test/games/g1' }
    ])
  })

  it("reads a browser page's own text when the hierarchy leaves it out", async function () {
    const { m } = device([screen([{ text: 'Open', bounds: box(0, 0) }])])
    const page = {
      evaluate: async (script: string) =>
        script === PAGE_TEXT
          ? 'End Game\nThe open at-bat is saved with its pitches.\nUndo Ball'
          : ''
    }
    const s = scorerOn(
      m,
      'web-chromium',
      'https://stack.example.test',
      artifact,
      { m, page } as any
    )
    await s.shown('The open at-bat is saved with its pitches', 0)
    await s.shown('Undo Ball', 0)
    await expectThrow(s.shown('Nowhere', 0), 'Not on screen: Nowhere')
  })

  it('prefers a roster tab, then a button, among nodes that read the same', function () {
    const nodes: Node[] = [
      { text: 'Roster', type: 'StaticText', bounds: box(0, 0) },
      { text: 'Roster', type: 'Button', bounds: box(0, 1) },
      { text: 'Roster', type: 'StaticText', bounds: box(0, 2) },
      { text: 'Done', type: 'Button', bounds: box(0, 3) },
      { text: 'Done', type: 'StaticText', bounds: box(0, 4) },
      { text: 'Owls', type: 'Switch', bounds: box(0, 5) },
      { text: 'Owls', bounds: box(0, 6) },
      { text: 'Lineup', type: 'StaticText', bounds: box(0, 7) },
      { text: 'Defense', bounds: box(0, 8) }
    ]
    // The tab, ahead of the column heading below it that reads the same.
    expect(named(nodes, 'Roster')?.bounds).deep.equals(box(0, 1))
    expect(named(nodes, 'Done')?.bounds).deep.equals(box(0, 3))
    expect(named(nodes, 'Owls')?.bounds).deep.equals(box(0, 5))
    // Only plain text, or no kind at all: the last.
    expect(named(nodes, 'Lineup')?.bounds).deep.equals(box(0, 7))
    expect(named(nodes, 'Defense')?.bounds).deep.equals(box(0, 8))
  })

  it("puts a control's lower limit at the roster footer only while the roster sheet is open", function () {
    const window = box(0, 0, 400, 800)!
    const footer: Node = {
      text: 'Save Rosters',
      type: 'Button',
      bounds: box(0, 700)
    }
    const form: Node = {
      text: 'First Name',
      type: 'TextField',
      bounds: box(0, 100)
    }
    for (const native of [true, false]) {
      expect(clearFoot([footer], window, 'Gerrit Cole', native)).equals(694)
      // The player form covers the footer.
      expect(
        clearFoot([footer, form], window, 'Create Placeholder Player', native)
      ).equals(native ? 800 : 690)
      // The footer itself is not held above itself.
      expect(clearFoot([footer], window, 'Save Rosters', native, 50)).equals(
        native ? 800 : 750
      )
    }
    // In the app a sheet's bottom button may reach the window's foot.
    expect(clearFoot([], window, 'Done', true, 100)).equals(800)
    // In a browser, clear of the toolbar.
    expect(clearFoot([], window, 'Done', false)).equals(700)
    expect(clearFoot([], window, 'Create Player', false)).equals(690)
    expect(clearFoot([], window, 'Done', false, 120)).equals(680)
  })

  it("keeps a phone browser's control clear of Safari's own bottom toolbar, wherever Safari 26 or 27 draws it", function () {
    // iOS 27.2's Safari (an iPhone 15, 12-03): the address bar at the top and
    // a toolbar of its own at the foot, its buttons at y 776.
    const window = box(0, 0, 393, 852)!
    const placeholder: Node = {
      text: 'Create Placeholder Player',
      type: 'Button',
      bounds: { x: 17, y: 700, width: 359, height: 45 }
    }
    const form: Node = {
      text: 'First Name',
      type: 'TextField',
      bounds: box(17, 141)
    }
    const page = [placeholder, form]
    const toolbar: Node[] = [
      'Back',
      'Forward',
      'Share',
      'Bookmarks',
      'All Tabs'
    ].map((text, i) => ({
      text,
      type: 'Button',
      bounds: { x: 36 + 67 * i, y: 776, width: 48, height: 48 }
    }))
    // Safari's own Back high on the screen (a page's header) is not the toolbar.
    const high: Node = { text: 'Back', type: 'Button', bounds: box(0, 60) }
    const chrome = safariChromeTop([...page, ...toolbar, high], page, window)
    expect(chrome).equals(776)
    const limit = clearFoot(
      page,
      window,
      placeholder.text!,
      false,
      undefined,
      chrome
    )
    expect(limit).equals(770)
    // The button that never came clear under the fixed allowance (852 - 110 = 742).
    expect(placeholder.bounds!.y + placeholder.bounds!.height).is.at.most(limit)
    expect(clearFoot(page, window, placeholder.text!, false)).equals(742)
    // A page's own Back is never Safari's toolbar.
    expect(safariChromeTop([...page, high], page, window)).equals(undefined)
    expect(safariChromeTop(page, page, window)).equals(undefined)
    // A caller's own foot still wins, and the app ignores Safari.
    expect(
      clearFoot(page, window, placeholder.text!, false, 120, chrome)
    ).equals(732)
    expect(
      clearFoot(page, window, placeholder.text!, true, undefined, chrome)
    ).equals(852)
  })

  it("keeps a phone browser's control clear of Safari's address field when it sits above the bottom toolbar", function () {
    // Safari 27's Bottom layout: the address field about 50 above the toolbar.
    const window = box(0, 0, 393, 852)!
    const page: Node[] = [
      { text: 'Batter', type: 'Button', bounds: box(17, 700) }
    ]
    const toolbar: Node = { text: 'Back', type: 'Button', bounds: box(36, 790) }
    const address: Node = { id: 'TabBarItemTitle', bounds: box(17, 740) }
    expect(safariChromeTop([...page, toolbar, address], page, window)).equals(
      740
    )
    // The address field at the top is not at the foot.
    const top: Node = { id: 'URL', bounds: box(17, 60) }
    expect(safariChromeTop([...page, toolbar, top], page, window)).equals(790)
    // The pill Safari leaves when its bars collapse, with no toolbar row, is
    // not the toolbar: reach measures the collapsed bar there instead.
    expect(safariChromeTop([...page, address], page, window)).equals(undefined)
  })

  it("keeps a phone browser's control clear of the panel Safari draws its bottom toolbar in", function () {
    // Safari 27 with Tabs set to Bottom, as an iPhone 15 draws it: the panel
    // from 694, its glass from 710, the address capsule at 726 (its field at
    // 740) and the toolbar row at 778. A tap at 690 was lost to the panel.
    const window = box(0, 0, 393, 852)!
    const save: Node = {
      text: 'Save and Create Another Player',
      type: 'Button',
      bounds: box(17, 668, 359, 45)
    }
    const page: Node[] = [save]
    const panel: Node = { type: 'Other', bounds: box(0, 694, 393, 158) }
    const glass: Node = { type: 'Other', bounds: box(14, 710, 365, 128) }
    const capsule: Node = { type: 'Other', bounds: box(30, 726, 333, 48) }
    const address: Node = {
      id: 'TabBarItemTitle',
      type: 'TextField',
      bounds: box(104, 740, 186, 21)
    }
    const back: Node = {
      id: 'BackButton',
      text: 'Back',
      type: 'Button',
      bounds: box(30, 778, 48, 48)
    }
    const all = [...page, panel, glass, capsule, address, back]
    const chrome = safariChromeTop(all, page, window)
    expect(chrome).equals(694)
    // So the button, ending at 713, is not yet clear: reach scrolls it on.
    const limit = clearFoot(page, window, save.text!, false, undefined, chrome)
    expect(limit).equals(688)
    expect(save.bounds!.y + save.bounds!.height <= limit).equals(false)
    // With no toolbar button (the collapsed pill) nothing is measured.
    expect(safariChromeTop([...page, panel, address], page, window)).equals(
      undefined
    )
    // A low node that holds no toolbar button is not the panel.
    const banner: Node = { type: 'Other', bounds: box(0, 600, 393, 40) }
    expect(
      safariChromeTop([...page, banner, address, back], page, window)
    ).equals(740)
  })

  it('holds a control above the pinned footer whose button it names', function () {
    const apply: Node = {
      text: 'Apply Override',
      type: 'Button',
      bounds: { x: 17, y: 702, width: 359, height: 45 }
    }
    // The footer's padding starts 12 above its button; 6 clear of that.
    expect(abovePinned([apply], 784, 'Apply Override')).equals(684)
    // A lower limit already holds it, and with no such button nothing changes.
    expect(abovePinned([apply], 600, 'Apply Override')).equals(600)
    expect(abovePinned([], 784, 'Apply Override')).equals(784)
    expect(abovePinned([apply], 784)).equals(784)
  })

  it("reaches a control above Safari's bottom panel, and at a sheet's end presses its middle once that clears", async function () {
    // Safari's panel from 640 in a window 800 high, holding its toolbar.
    const chrome: Node[] = [
      { type: 'Other', bounds: box(0, 640, 400, 160) },
      {
        id: 'TabBarItemTitle',
        type: 'TextField',
        bounds: box(100, 686, 186, 21)
      },
      { text: 'Back', type: 'Button', bounds: box(30, 724, 48, 48) }
    ]
    const at = (y: number): Node =>
      screen([
        {
          type: 'WebView',
          bounds: box(0, 0, 400, 800),
          children: [
            { text: 'Save', type: 'Button', bounds: box(17, y, 359, 45) }
          ]
        },
        ...chrome
      ])
    const on = (screens: Node[]): { s: any; steps: unknown[][] } => {
      const d = device(screens)
      return {
        s: scorerOn(
          d.m,
          'web-safari-ios',
          'https://stack.example.test',
          artifact
        ),
        steps: d.steps
      }
    }
    const swipes = (steps: unknown[][]): number =>
      steps.filter(row => row[0] === 'swipe').length
    // Ending at 665, over the limit (634): scrolled until it is clear.
    const moves = on([at(620), at(400)])
    await moves.s.reach('Save')
    expect(swipes(moves.steps)).equals(1)
    // At the sheet's end, its middle (632.5) clear of the limit: pressed.
    const end = on([at(610)])
    await end.s.reach('Save')
    expect(swipes(end.steps)).equals(1)
    // At the sheet's end, its middle (642.5) on the panel: never pressed.
    const under = on([at(620)])
    let refused: unknown
    await under.s.reach('Save').catch((error: unknown) => (refused = error))
    expect(String(refused)).contains('Save never came clear on screen')
  })

  it("reaches a sheet's bottom button in the app, and scrolls a browser either way", async function () {
    // The Settings sheet open, Done at its foot (#224's screen).
    const settings = screen([
      { text: 'Done', type: 'Button', bounds: box(17, 758, 359, 30) }
    ])
    const app = device([settings])
    const s = scorerOn(app.m, 'ios-app', 'https://stack.example.test', artifact)
    await s.reach('Done', { foot: 100 })
    expect(app.steps.filter(row => row[0] === 'swipe')).has.length(0)
    // In Safari the same Done sits under the toolbar's band: scrolled up.
    const page = (nodes: Node[]): Node =>
      screen([
        { type: 'WebView', bounds: box(0, 0, 400, 800), children: nodes }
      ])
    const safari = device([
      page([{ text: 'Done', type: 'Button', bounds: box(17, 758, 359, 30) }]),
      page([{ text: 'Done', type: 'Button', bounds: box(17, 40, 359, 30) }]),
      page([{ text: 'Done', type: 'Button', bounds: box(17, 500, 359, 30) }])
    ])
    const b = scorerOn(
      safari.m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    await b.reach('Done')
    expect(safari.steps.filter(row => row[0] === 'swipe')).deep.equals([
      [
        'swipe',
        { startX: 260, startY: 600, endX: 260, endY: 280, duration: 400 }
      ],
      // Above the top: back down.
      [
        'swipe',
        { startX: 260, startY: 280, endX: 260, endY: 600, duration: 400 }
      ]
    ])
    // With the roster sheet open the swipe starts above its footer.
    const roster = device([
      page([
        { text: 'Create Player', type: 'Button', bounds: box(17, 590) },
        { text: 'Save Rosters', type: 'Button', bounds: box(232, 600, 146, 36) }
      ]),
      page([
        { text: 'Create Player', type: 'Button', bounds: box(17, 400) },
        { text: 'Save Rosters', type: 'Button', bounds: box(232, 600, 146, 36) }
      ])
    ])
    const r = scorerOn(
      roster.m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    await r.reach('Create Player')
    expect(roster.steps.filter(row => row[0] === 'swipe')).deep.equals([
      [
        'swipe',
        { startX: 260, startY: 549, endX: 260, endY: 280, duration: 400 }
      ]
    ])
    // Points, never shares, from a window that does not start at 0,0.
    const offset: Node = {
      type: 'Window',
      bounds: box(100, 50, 200, 400),
      children: [{ text: 'Save', type: 'Button', bounds: box(110, 440) }]
    }
    const moved = device([
      offset,
      { ...offset, children: [{ text: 'Save', bounds: box(110, 200) }] }
    ])
    await scorerOn(moved.m, 'ios-app', 'x', artifact).reach('Save', { x: 0.5 })
    expect(moved.steps.filter(row => row[0] === 'swipe')).deep.equals([
      [
        'swipe',
        { startX: 200, startY: 350, endX: 200, endY: 190, duration: 400 }
      ]
    ])
  })

  it('reaches a control drawn below the window before tapping it, never off screen', async function () {
    // The roster sheet once a created player has joined its list: Create
    // Player is pushed below the window (roster-tiebreaker-tags#appearance
    // taps it again with no reach; maestro-d refused 197,1308).
    const roster = (createY: number): Node =>
      screen([
        {
          text: 'Create Player',
          type: 'Button',
          bounds: box(24, createY, 345, 78)
        },
        {
          text: 'Save Rosters',
          type: 'Button',
          bounds: box(232, 746, 145, 36)
        }
      ])
    const below = roster(1269)
    const scrolled = roster(500)
    expect(offWindow(below.children![0].bounds!, below.bounds!)).equals(true)
    expect(offWindow(scrolled.children![0].bounds!, scrolled.bounds!)).equals(
      false
    )
    const { m, steps } = device([below, below, scrolled])
    const s = scorerOn(m, 'ios-app', 'https://stack.example.test', artifact)
    await s.tap('Create Player')
    expect(steps.filter(row => row[0] === 'swipe')).has.length(1)
    expect(steps.filter(row => row[0] === 'tapOn')).deep.equals([
      ['tapOn', { point: '197,539' }]
    ])
    // Still below once reached: said so, nothing pressed.
    const stuck = device([below])
    await expectThrow(
      scorerOn(stuck.m, 'ios-app', 'x', artifact).tap('Create Player'),
      'Create Player never came clear'
    )
    expect(stuck.steps.filter(row => row[0] === 'tapOn')).has.length(0)
  })

  it("taps Safari's unnamed pitcher marker, its keyboard's Done and a roster tab", async function () {
    // A 2x screenshot of a 400-point window: the marker is 40 points square.
    const image = new PNG({ width: 800, height: 1600 })
    for (let y = 1000; y < 1080; y++)
      for (let x = 300; x < 380; x++) {
        const index = 4 * (y * 800 + x)
        image.data[index] = 214
        image.data[index + 1] = 84
        image.data[index + 2] = 84
        image.data[index + 3] = 255
      }
    const typing = screen([
      {
        type: 'WebView',
        children: [
          { text: 'Roster', type: 'StaticText', bounds: box(10, 300) },
          { text: 'Roster', type: 'Button', bounds: box(10, 100) }
        ]
      },
      { type: 'Keyboard', bounds: box(0, 500, 400, 300) },
      { text: 'Done', type: 'Button', bounds: box(340, 460) }
    ])
    const { m, steps } = device([typing], PNG.sync.write(image))
    const s = scorerOn(
      m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    await s.tap('Assign P')
    expect(steps).deep.includes(['tapOn', { point: '170,520' }])
    await s.finishKeyboard()
    expect(steps).deep.includes(['tapOn', { point: '360,470' }])
    await s.tap('Roster')
    expect(steps.at(-1)).deep.equals(['tapOn', { point: '30,110' }])
    // In the runner's browser the marker is named: no screenshot is read.
    const chromium = device([
      screen([{ text: 'Assign P', type: 'Button', bounds: box(100, 200) }])
    ])
    const c = scorerOn(
      chromium.m,
      'web-chromium',
      'https://stack.example.test',
      artifact
    )
    await c.tap('Assign P')
    expect(chromium.steps).deep.includes(['tapOn', { point: '120,210' }])
  })

  it("taps by maestro-d's own text match in the runner's browser, whose hierarchy draws no bounds", async function () {
    const page = screen([
      { text: 'End Game', type: 'Button' },
      { text: 'Discard and Exit', type: 'Button' }
    ])
    delete page.bounds
    const { m, steps } = device([page])
    const s = scorerOn(
      m,
      'web-chromium',
      'https://stack.example.test',
      artifact
    )
    await s.reach('Discard and Exit')
    await s.tap('End Game')
    expect(steps.filter(row => row[0] === 'swipe')).has.length(0)
    expect(steps).deep.includes([
      'tapOn',
      { text: '^End Game$', timeout: 15000 }
    ])
  })

  it("finds Safari's unnamed pitcher marker on screen, and its absence", async function () {
    const image = new PNG({ width: 800, height: 1600 })
    for (let y = 1000; y < 1080; y++)
      for (let x = 300; x < 380; x++) {
        const index = 4 * (y * 800 + x)
        image.data[index] = 214
        image.data[index + 1] = 84
        image.data[index + 2] = 84
        image.data[index + 3] = 255
      }
    const field = screen([
      {
        type: 'WebView',
        children: [{ text: 'Assign a pitcher', bounds: box(30, 145) }]
      }
    ])
    const marked = scorerOn(
      device([field], PNG.sync.write(image)).m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    await marked.shown('Assign P', 1000)
    expect(await marked.texts()).includes('Assign P')
    // Assigned: no marker drawn, so the field asks for nobody.
    const assigned = scorerOn(
      device([field], PNG.sync.write(new PNG({ width: 800, height: 1600 }))).m,
      'web-safari-ios',
      'https://stack.example.test',
      artifact
    )
    expect(await assigned.texts()).not.includes('Assign P')
    await expectThrow(
      assigned.shown('Assign P', 300),
      'Not on screen: Assign P'
    )
  })

  it('signs the scorer in on each surface', async function () {
    for (const surface of [
      'web-chromium',
      'web-safari-ios',
      'ios-app'
    ] as Surface[]) {
      const { m, steps } = device([screen([])])
      const signed: unknown[] = []
      let atSignIn: unknown[][] = []
      const ctx = {
        surface,
        stack: {
          origin: 'https://stack.example.test',
          control: { rateLimits: async () => ({}) }
        },
        artifact,
        browser: async () => ({ m, page: {} }),
        mobileBrowser: async (role: string, url: string) => {
          steps.push(['mobileBrowser', role, url])
          return m
        },
        app: (kind: string) => `id-of-${kind}`,
        attached: () => m,
        signIn: async (role: string) => {
          signed.push(role)
          atSignIn = [...steps]
        }
      } as unknown as HarnessContext
      const s = await openScorer(ctx)
      expect(s.surface).equals(surface)
      expect(signed).deep.equals(['scorer'])
      if (surface === 'web-chromium') expect(s.web).not.equals(undefined)
      if (surface === 'web-safari-ios') {
        expect(steps).deep.includes([
          'mobileBrowser',
          'phone',
          'https://stack.example.test/sign-in'
        ])
        // The account page, then the form: each in a Safari started afresh, never by a link.
        expect(
          atSignIn.filter(([name]) =>
            ['launchApp', 'inputText', 'openLink'].includes(String(name))
          )
        ).deep.equals(
          ['account', 'sign-in'].flatMap(path => [
            ['launchApp', { appId: 'com.apple.mobilesafari', stopApp: true }],
            ['inputText', { text: `https://stack.example.test/${path}` }]
          ])
        )
      }
      if (surface === 'ios-app')
        expect(steps).deep.includes([
          'launchApp',
          { appId: 'id-of-teamstation-ios', clearState: true }
        ])
    }
  })

  it("begins a scenario and opens the world's games in turn", async function () {
    const world = {
      accounts: { scorer: { email: 'scorer@example.test', password: 'x' } },
      ids: { readyGames: 'g1,g2', noPitcherGames: 'n1' }
    }
    const { m, steps } = device([screen([])])
    const selectors: string[] = []
    const page = {
      waitForSelector: async (selector: string) => {
        selectors.push(selector)
      },
      evaluate: async () => 'Assign a pitcher'
    }
    const ctx = {
      surface: 'web-chromium',
      stack: {
        origin: 'https://stack.example.test',
        control: { rateLimits: async () => ({}) }
      },
      artifact,
      fixture: async (name: string) => {
        expect(name).equals('scoring-sheets')
        return world
      },
      browser: async () => ({ m, page }),
      signIn: async () => undefined
    } as unknown as HarnessContext
    const run = await begin(ctx)
    expect(run.ready).deep.equals(['g1', 'g2'])
    await open(run)
    expect(run.game).equals('g1')
    expect(selectors).deep.equals([
      '[aria-label="Open scoring menu"]',
      '[aria-label="Ball"]'
    ])
    await open(run, true)
    expect(run.game).equals('n1')
    await expectThrow(open(run, true), 'no unopened game left')
    await open(run, false, 'g1')
    expect(steps.filter(row => row[0] === 'openLink')).has.length(4)
    run.book = async game => ({ plays: [game], currentPlay: null })
    expect(
      (await waitForBook(run, book => book.plays.length === 1, 'a play')).plays
    ).deep.equals(['g1'])
    // In the app the menu and pad are read from the hierarchy.
    const app = device([
      screen([
        { text: 'Open scoring menu', bounds: box(0, 0) },
        { text: 'Ball', bounds: box(0, 40) }
      ])
    ])
    const appRun = { ...run, s: scorerOn(app.m, 'ios-app', 'x', artifact) }
    await open(appRun)
    expect(appRun.game).equals('g2')
  })

  it('signs a phone browser out of an earlier session before signing in', async function () {
    timing.signOut = 40
    /**
     * An account page that shows Sign out until `signOutsNeeded` Sign outs
     * have been tapped, then the sign-in heading only after `slowLooks`
     * further looks at it (a slow sign-out).
     */
    const page = (
      signOutsNeeded: number,
      slowLooks = 0
    ): { m: any; steps: unknown[] } => {
      const steps: unknown[] = []
      let taps = 0
      let looksSince = 0
      const m = {
        ...safariBar(steps),
        assertVisible: async ({ text }: { text: string }) => {
          if (text !== 'Sign in to TeamStation' && text !== 'Sign out')
            throw new Error(`not shown: ${text}`)
          const heading = text === 'Sign in to TeamStation'
          if (heading && taps >= signOutsNeeded) looksSince++
          const out = taps >= signOutsNeeded && looksSince > slowLooks
          if (heading === out) return
          throw new Error(`not shown: ${text}`)
        },
        scrollUntilVisible: async () => {
          steps.push(['scrollUntilVisible'])
        },
        swipe: async () => {
          steps.push(['swipe'])
        },
        tapOn: async (options: { id?: string }) => {
          // Safari's own address, not the page.
          if (options.id === 'TabBarItemTitle') return
          taps++
          looksSince = 0
          steps.push(['tapOn', options])
        }
      }
      return { m, steps }
    }
    const account = openedAfresh('/account')
    // Already signed out: nothing tapped.
    const out = page(0)
    await signedOut(out.m, 'https://stack.example.test')
    expect(out.steps).deep.equals(account)
    // One Sign out, its sign-in page slow to come: waited for, not retapped.
    const slow = page(1, 3)
    await signedOut(slow.m, 'https://stack.example.test')
    expect(slow.steps).deep.equals([
      ...account,
      ['scrollUntilVisible'],
      // Moved clear of the app's tab bar and Safari's bar before the tap.
      ['swipe'],
      ['tapOn', { text: 'Sign out' }]
    ])
    // A Sign out that did not take is tapped again once the wait is over.
    const twice = page(2)
    await signedOut(twice.m, 'https://stack.example.test')
    expect(
      twice.steps.filter(row => (row as unknown[])[0] === 'tapOn')
    ).has.length(2)
    // Still signed in after three waited-for Sign outs.
    const stuck = page(99)
    await expectThrow(
      signedOut(stuck.m, 'https://stack.example.test'),
      'still shows Sign out'
    )
    expect(
      stuck.steps.filter(row => (row as unknown[])[0] === 'tapOn')
    ).has.length(3)
    // Neither the heading nor Sign out: said so, nothing tapped.
    const blank = {
      ...safariBar([]),
      assertVisible: async () => {
        throw new Error('blank')
      },
      scrollUntilVisible: async () => {
        throw new Error('no Sign out')
      },
      tapOn: async ({ id }: { id?: string }) => {
        if (id !== 'TabBarItemTitle') throw new Error('tapped')
      }
    }
    await expectThrow(
      signedOut(blank, 'https://stack.example.test'),
      'neither Sign in to TeamStation nor Sign out'
    )
  })

  it('reads a long account page by its hierarchy, and opens a blank one once more', async function () {
    timing.signOut = 40
    const steps: unknown[] = []
    let scrolled = false
    let signedIn = true
    const page = (nodes: Node[]): Node => ({
      type: 'Application',
      bounds: box(0, 0, 393, 852),
      children: [
        { type: 'WebView', bounds: box(0, 59, 393, 695), children: nodes }
      ]
    })
    // Signed in on a page so long that Sign out is below the fold, where
    // maestro-d's assertVisible does not see it, and its scroll ran out of
    // time with Sign out only just drawn.
    const long = {
      ...safariBar(steps),
      hierarchy: async () =>
        page(
          signedIn
            ? [
                {
                  text: 'Sign out',
                  type: 'Button',
                  bounds: box(163, 1500, 66, 48)
                }
              ]
            : [
                {
                  text: 'Sign in to TeamStation',
                  bounds: box(20, 200, 300, 30)
                }
              ]
        ),
      assertVisible: async ({ text }: { text: string }) => {
        if (text === 'Sign out' && signedIn && scrolled) return
        throw new Error(`not shown: ${text}`)
      },
      scrollUntilVisible: async (options: unknown) => {
        steps.push(['scrollUntilVisible', options])
        scrolled = true
        throw new Error('Element not found: Sign out')
      },
      swipe: async () => {
        steps.push(['swipe'])
      },
      tapOn: async (options: { id?: string }) => {
        if (options.id === 'TabBarItemTitle') return
        steps.push(['tapOn', options])
        signedIn = false
      }
    }
    await signedOut(long, 'https://stack.example.test')
    expect(steps).deep.equals([
      ...openedAfresh('/account'),
      [
        'scrollUntilVisible',
        { element: { text: 'Sign out' }, direction: 'DOWN', timeout: 60000 }
      ],
      ['swipe'],
      ['tapOn', { text: 'Sign out' }]
    ])
    // A page that showed neither at first (its source read failing) is
    // opened again, and its second look answers. The restart brings the same
    // page back, whose first read fails once more.
    let opened = 0
    let unread = false
    let restarted = false
    const blankFirst = {
      launchApp: async () => {
        restarted = unread
      },
      inputText: async () => {
        unread = ++opened === 1
      },
      pressKey: async () => undefined,
      hierarchy: async () => {
        if (unread) {
          if (restarted) unread = false
          throw new Error('source read timed out')
        }
        return page([
          { text: 'Sign in to TeamStation', bounds: box(20, 200, 300, 30) }
        ])
      },
      assertVisible: async () => {
        throw new Error('blank')
      },
      tapOn: async ({ id }: { id?: string }) => {
        if (id !== 'TabBarItemTitle') throw new Error('tapped')
      }
    }
    await signedOut(blankFirst, 'https://stack.example.test')
    expect(opened).equals(2)
  })

  it('reads a book back, holds requests and polls until a value holds', async function () {
    const realFetch = globalThis.fetch
    const asked: string[] = []
    globalThis.fetch = (async (url: URL, init: RequestInit) => {
      asked.push(
        `${String(url)} ${new Headers(init.headers).get('authorization')}`
      )
      return new Response(
        JSON.stringify({ plays: [{ gumbo: { id: 1 } }, { id: 2 }] })
      )
    }) as typeof fetch
    try {
      const ctx = {
        stack: { origin: 'https://stack.example.test' }
      } as unknown as HarnessContext
      let signIns = 0
      const read = bookReader(
        ctx,
        { email: 'scorer@example.test', password: 'x' },
        async base => {
          signIns++
          expect(base).equals('https://stack.example.test/api/v1')
          return 'token'
        }
      )
      expect(await read('g 1')).deep.equals({
        plays: [{ id: 1 }, { id: 2 }],
        currentPlay: null
      })
      await read('g2')
      expect(signIns).equals(1)
      expect(asked[0]).equals(
        'https://stack.example.test/api/v1/games/g%201/events Bearer token'
      )
    } finally {
      globalThis.fetch = realFetch
    }
    const calls: unknown[] = []
    const held = {
      stack: {
        control: {
          call: async (...args: unknown[]) => {
            calls.push(args)
          }
        }
      }
    } as unknown as HarnessContext
    await holdRequests(held, '/api/v1/games/g1/events', 9)
    await holdRequests(held, null)
    expect(calls).deep.equals([
      ['PUT', 'delay', { prefix: '/api/v1/games/g1/events', ms: 9 }],
      ['PUT', 'delay', null]
    ])
    await expectThrow(
      holdRequests({ stack: {} } as unknown as HarnessContext, null),
      'no control routes',
      BlockedError
    )
    let n = 0
    expect(
      await until(
        async () => ++n,
        value => value === 3,
        'three'
      )
    ).equals(3)
    await expectThrow(
      until(
        async () => 0,
        value => value === 1,
        'one',
        5
      ),
      'Timed out waiting for one'
    )
  })
})

async function expectThrow(
  work: Promise<unknown>,
  message: string,
  kind: new (...args: any[]) => Error = Error
): Promise<void> {
  try {
    await work
  } catch (error) {
    expect(error).instanceOf(kind)
    expect(String(error)).contains(message)
    return
  }
  expect.fail(`expected it to throw ${message}`)
}
