import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError, HarnessError } from '../../../core/result'
import type { TileClock } from '../clockReader'
import {
  awaitable,
  encoded,
  fakeDevice,
  fixture,
  noSleep,
  png,
  tvScreen
} from './fakes.test'
import { readScreen } from './hierarchy'
import { decodePng, FROZEN_NOISE, regionDifference } from './regions'
import {
  CARD_PAUSE_MS,
  cardTvCapture,
  masonTvRemote,
  parseTvDump,
  type TvDevice,
  tvDumpText,
  type TvElement,
  tvHierarchy,
  type TvLook,
  type TvNode,
  type TvPictures,
  TvSurface
} from './tv'

const DUMP = fixture('tvDump.txt')

function moveFocus(dump: string, label: string): string {
  return dump
    .replace(', Focused', '')
    .replace(`label: '${label}'`, `label: '${label}', Focused`)
}

const TOP_LEFT = { x: 0, y: 0, width: 480, height: 270 }
/** SynthA's tile at a fixture's frame, on a screen drawn at half size. */
const moving = (index: number): Uint8Array =>
  encoded(tvScreen([{ box: TOP_LEFT, index }], { width: 960, height: 540 }))

describe('the TV surface', function () {
  it('parses the accessibility dump: frames, labels, values and focus', function () {
    const elements = parseTvDump(DUMP)
    expect(elements[0]).deep.include({
      type: 'Application',
      label: 'TeamStation TV',
      bounds: null
    })
    const slider = elements.find(e => e.type === 'Slider')!
    expect(slider.value).equals('25%')
    expect(slider.bounds).deep.equals({
      x: 100,
      y: 1000,
      width: 1720,
      height: 20
    })
    expect(elements.find(e => e.focused)!.label).equals('PhoneA')
    expect(
      elements.find(e => e.identifier === 'camera-Synthetic')!.label
    ).equals('Synthetic')
    expect(elements.at(-1)!.label).equals("It's live")
    const hierarchy = tvHierarchy([
      ...elements,
      {
        type: 'Other',
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        identifier: null,
        label: null,
        value: '7',
        focused: false
      }
    ])
    expect(hierarchy.children!.map(child => child.text)).includes(
      'Position in the game, 25%'
    )
    expect(hierarchy.children!.at(-1)!.text).equals('7')
  })

  it('reads the player grid’s tiles, named for their camera, as angles', function () {
    const grid = parseTvDump(
      [
        "Other, 0x1, {{0.0, 0.0}, {1920.0, 1080.0}}, identifier: 'tv-player'",
        "Button, 0x2, {{0.0, 0.0}, {960.0, 540.0}}, identifier: 'tv-angle-0', label: 'Camera SynthA', value: 348.0 seconds, Focused",
        "Button, 0x3, {{960.0, 0.0}, {960.0, 540.0}}, identifier: 'tv-angle-1', label: 'Camera SynthB', value: 348.0 seconds",
        "Button, 0x4, {{0.0, 540.0}, {960.0, 540.0}}, identifier: 'tv-zoom', label: 'Camera menu'"
      ].join('\n')
    )
    const read = readScreen(tvHierarchy(grid))
    expect(read.tiles.map(tile => [tile.angle, tile.bounds.x])).deep.equals([
      ['SynthA', 0],
      ['SynthB', 960]
    ])
  })

  function tv(
    options: {
      dump?: () => string
      captures?: TvPictures
      restartForLive?: () => Promise<void>
    } = {}
  ): {
    surface: TvSurface
    runs: string[][]
  } {
    const runs: string[][] = []
    let dump = DUMP
    const captures: TvPictures = options.captures ?? [
      png(1920, 1080),
      png(1920, 1080, [{ x: 0, y: 0, width: 960, height: 540 }])
    ]
    const surface = new TvSurface({
      remote: async steps => {
        // A dump names the app first; the join's own app step is kept.
        runs.push(
          steps.at(-1) === 'dump'
            ? steps.filter(step => !step.startsWith('app:'))
            : steps
        )
        const move = steps.find(step =>
          ['left', 'right', 'up', 'down'].includes(step)
        )
        if (move === 'right' && dump.includes("label: 'PhoneA', Focused"))
          dump = moveFocus(dump, 'PhoneB')
        else if (move === 'right' && dump.includes("label: 'PhoneB', Focused"))
          dump = moveFocus(dump, 'Synthetic')
        else if (
          move === 'down' &&
          dump.includes("label: 'Synthetic', Focused")
        )
          dump = moveFocus(dump, 'Jump to present')
        return steps.includes('dump') ? (options.dump?.() ?? dump) : ''
      },
      capture: async () => captures,
      bundleId: 'app.example.tv',
      appName: 'TeamStation TV',
      joinSteps: ['select', 'wait:3', 'select'],
      restartForLive: options.restartForLive,
      sleep: noSleep
    })
    return { surface, runs }
  }

  it('enters the header row before moving across it to sign out', async function () {
    const nodes = [
      "Button, 0x1, {{40, 400}, {100, 50}}, label: 'Watch Game'",
      "Button, 0x2, {{800, 30}, {100, 50}}, label: 'Search'",
      "Button, 0x3, {{1000, 30}, {100, 50}}, label: 'Sign out'"
    ]
    let index = 0
    const { surface, runs } = tv({
      dump: () => {
        const selected = index++
        return nodes
          .map((line, i) => (i === selected ? line + ', Focused' : line))
          .join('\n')
      }
    })
    await surface.focusAndSelect('Sign out', true)
    expect(runs).deep.equals([
      ['dump'],
      ['up', 'wait:0.5', 'dump'],
      ['right', 'wait:0.5', 'dump'],
      ['select']
    ])
  })

  it('probes tiles from two of its pictures and the dump', async function () {
    const { surface } = tv()
    const probe = await surface.probe()
    expect(probe.tiles).deep.equals([
      { angle: 'PhoneA', advancing: true, notice: null },
      { angle: 'PhoneB', advancing: false, notice: null },
      { angle: 'Synthetic', advancing: false, notice: 'Camera catching up…' }
    ])
    expect(probe.bar).equals(0.25)
    expect(probe.foreground).equals(true)
    const other = tv({ dump: () => DUMP.replace(/TeamStation TV/g, 'Home') })
    expect((await other.surface.probe()).foreground).equals(false)
    const empty = tv({ dump: () => '' })
    expect(await empty.surface.probe()).deep.equals({
      tiles: null,
      bar: null,
      foreground: null,
      reason: 'tv: empty dump'
    })
    // No picture: the dump's tiles, notices and bar, with movement unknown.
    const broken = tv({
      captures: [new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])]
    })
    const blind = await broken.surface.probe()
    expect(blind.reason).equals(
      "tv: no picture: setup-gap:tv-picture: the capture card's picture could not be read"
    )
    expect(blind.tiles).deep.equals([
      { angle: 'PhoneA', advancing: null, notice: null },
      { angle: 'PhoneB', advancing: null, notice: null },
      { angle: 'Synthetic', advancing: null, notice: 'Camera catching up…' }
    ])
    expect(blind.bar).equals(0.25)
    expect(blind.foreground).equals(true)
    const gone = new TvSurface({
      remote: async () => {
        throw new Error('helper failed')
      },
      capture: async () => [png(1, 1), png(1, 1)],
      bundleId: 'app.example.tv',
      appName: 'TeamStation TV',
      joinSteps: [],
      sleep: noSleep
    })
    expect(await gone.probe()).deep.equals({
      tiles: null,
      bar: null,
      foreground: null,
      reason: 'tv: helper failed'
    })
  })

  it('cuts by moving the focus to the angle in the camera panel and selecting it', async function () {
    const { surface, runs } = tv()
    await surface.cut('Synthetic')
    expect(runs).deep.equals([
      // No player tile is up.
      ['dump'],
      ['dump'],
      ['right', 'wait:0.5', 'dump'],
      ['right', 'wait:0.5', 'dump'],
      ['select']
    ])
  })

  it('goes to the present by running the transport bar to its end', async function () {
    const { surface, runs } = tv()
    await surface.jumpToPresent()
    expect(runs).deep.equals([new Array(20).fill('right')])
  })

  it('says when it cannot find or reach a control', async function () {
    const { surface } = tv()
    expect(
      await surface.focusAndSelect('Nowhere').then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).match(/no "Nowhere"/)
    const stuck = tv({ dump: () => DUMP.replace(', Focused', '') })
    expect(
      await stuck.surface.focusAndSelect('PhoneB').then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).match(/could not reach/)
  })

  it('refreshes the game list, focuses Watch Live and waits for camera tiles', async function () {
    const search = "Button, 0x1, {{400, 40}, {80, 40}}, label: 'Search'"
    const watch =
      "Button, 0x2, {{40, 340}, {100, 50}}, identifier: 'tv-watch-game', label: '▶ Watch Live'"
    const choices = search + ', Focused\n' + watch
    const screen = [
      search + ', Focused',
      choices,
      choices,
      search + '\n' + watch + ', Focused',
      "Other, 0x3, identifier: 'tv-player'",
      ...Array<string>(3).fill(
        "Other, 0x3, {{0, 0}, {1920, 1080}}, identifier: 'tv-player'\nButton, 0x4, {{0, 0}, {960, 540}}, identifier: 'tv-angle-0', label: 'Camera SynthA'"
      )
    ]
    let restarts = 0
    const { surface, runs } = tv({
      restartForLive: async () => {
        restarts++
      },
      dump: () => screen.shift() ?? '',
      // Its picture shows the one camera playing.
      captures: [moving(10), moving(49)]
    })
    await surface.join()
    expect(restarts).equals(1)
    expect(runs.filter(steps => !steps.includes('dump'))).deep.equals([
      ['select']
    ])
    expect(runs).deep.includes(['down', 'wait:0.5', 'dump'])
    expect(screen).length(0)
  })

  it('refuses an empty home or a Watch Live selection that never opens a camera', async function () {
    for (const [dump, message] of [
      [
        "Button, 0x1, label: 'Search', Focused",
        'refreshed home did not show Watch Live'
      ],
      [
        "Button, 0x2, {{40, 340}, {100, 50}}, identifier: 'tv-watch-game', label: '▶ Watch Live', Focused",
        'Watch Live did not open any camera tiles'
      ]
    ]) {
      const { surface } = tv({ dump: () => dump, restartForLive: noSleep })
      const failure = await surface
        .join()
        .catch((error: unknown) => (error as Error).message)
      expect(failure).equals('tv: ' + message)
    }
  })

  it('joins, scrubs, skips, slows, exits and relaunches with the remote', async function () {
    const { surface, runs } = tv()
    await surface.join()
    expect(runs[0]).deep.equals([
      'app:app.example.tv',
      'wait:3',
      'select',
      'wait:3',
      'select'
    ])
    runs.length = 0
    await surface.scrub(0.75)
    expect(runs).deep.equals([['dump'], Array(10).fill('right')])
    runs.length = 0
    await surface.scrub(0.25)
    expect(runs).deep.equals([['dump']])
    runs.length = 0
    await surface.rapidScrub([0, 0.25])
    expect(runs).deep.equals([['dump'], Array(5).fill('left'), ['dump']])
    runs.length = 0
    await surface.skip()
    expect(runs).deep.equals([['left', 'left', 'left', 'right', 'right']])
    runs.length = 0
    await surface.slowMotion(8000)
    expect(runs).deep.equals([['left', 'wait:8', 'right']])
    runs.length = 0
    const exit = tv({
      dump: () =>
        DUMP.replace(
          "label: 'Jump to present'",
          "label: 'All angles', Focused"
        ).replace("label: 'PhoneA', Focused", "label: 'PhoneA'")
    })
    await exit.surface.exitAndReenter(1)
    expect(exit.runs).deep.equals([['menu'], ['dump'], ['select']])
    await surface.relaunch()
    expect(runs[0]).deep.equals(['home', 'wait:2'])
    const noBar = tv({ dump: () => DUMP.replace(/, value: 25%/, '') })
    await noBar.surface.scrub(1)
    expect(noBar.runs[1]).length(10)
  })

  it('presses, launches, waits and reads the leased TV, one device call per step', async function () {
    const { device, calls } = fakeDevice({
      hierarchy: () => ({
        type: 'Application',
        text: 'TeamStation TV',
        children: [{ type: 'Button', text: 'Sign out', focused: true }]
      })
    })
    const slept: number[] = []
    const remote = masonTvRemote(
      awaitable(device) as unknown as TvDevice,
      async ms => {
        slept.push(ms)
      }
    )
    const shown = await remote([
      ...['up', 'down', 'left', 'right', 'select', 'menu', 'playpause', 'home'],
      'app:app.example.tv',
      'wait:0.5',
      'dump'
    ])
    expect(calls).deep.equals([
      ['pressKey', { key: 'up' }],
      ['pressKey', { key: 'down' }],
      ['pressKey', { key: 'left' }],
      ['pressKey', { key: 'right' }],
      ['pressKey', { key: 'select' }],
      ['pressKey', { key: 'menu' }],
      ['pressKey', { key: 'playPause' }],
      ['pressKey', { key: 'home' }],
      ['launchApp', { appId: 'app.example.tv', stopApp: false }],
      ['hierarchy', undefined]
    ])
    expect(slept).deep.equals([500])
    expect(parseTvDump(shown)).deep.equals([
      {
        type: 'Application',
        bounds: null,
        identifier: null,
        label: 'TeamStation TV',
        value: null,
        focused: false
      },
      {
        type: 'Button',
        bounds: null,
        identifier: null,
        label: 'Sign out',
        value: null,
        focused: true
      }
    ])
    // Without a dump it answers nothing; an unknown step is refused, naming it.
    expect(await remote(['select'])).equals('')
    for (const step of ['swipe', 'toString', 'app:', 'wait:soon']) {
      const refused = await remote([step]).catch((error: unknown) => error)
      expect(refused).instanceOf(HarnessError)
      expect((refused as Error).message).equals(`tv: no remote step "${step}"`)
    }
  })

  it("renders Mason's hierarchy as the dump parseTvDump reads back", function () {
    const elements = parseTvDump(DUMP)
    const node = (element: TvElement): TvNode => ({
      type: element.type,
      ...(element.identifier == null ? {} : { id: element.identifier }),
      ...(element.label == null ? {} : { text: element.label }),
      ...(element.value == null ? {} : { value: element.value }),
      ...(element.bounds == null ? {} : { bounds: element.bounds }),
      ...(element.focused ? { focused: true } : {})
    })
    const [app, ...rest] = elements
    const text = tvDumpText({ ...node(app), children: rest.map(node) })
    expect(parseTvDump(text)).deep.equals(elements)
    expect(text.split('\n')[1]).match(/^ {2}Window/)
    // A line break in a label stays on its line; an unnamed type reads as Other.
    expect(
      parseTvDump(tvDumpText({ text: "two\nlines, 'quoted'" }))
    ).deep.equals([
      {
        type: 'Other',
        bounds: null,
        identifier: null,
        label: "two lines, 'quoted'",
        value: null,
        focused: false
      }
    ])
    // A backslash, alone or before a quote, comes back as written.
    expect(parseTvDump(tvDumpText({ text: "a\\b \\' c'" }))[0].label).equals(
      "a\\b \\' c'"
    )
    expect(tvDumpText(null)).equals('')
  })

  it("reads the helper's log, whose lines end in CR LF", function () {
    const log =
      "Test Case started.\r\n    Button, 0x1, {{1680.0, 26.0}, {164.0, 64.0}}, identifier: 'tv-sign-out', label: 'Sign out'\r\n"
    expect(parseTvDump(log)).deep.equals([
      {
        type: 'Button',
        bounds: { x: 1680, y: 26, width: 164, height: 64 },
        identifier: 'tv-sign-out',
        label: 'Sign out',
        value: null,
        focused: false
      }
    ])
  })
})

/** The player's grid of four as Mason's hierarchy gives it, which marks no focus. */
function grid(
  options: {
    full?: string
    up?: string[]
    focused?: string
    angles?: string[]
  } = {}
): string {
  const angles = options.angles ?? ['SynthA', 'SynthB', 'SynthC', 'SynthD']
  return [
    "Application, 0x0, {{0.0, 0.0}, {1920.0, 1080.0}}, label: 'TeamStation'",
    "Other, 0x1, {{0.0, 0.0}, {1920.0, 1080.0}}, identifier: 'tv-player'",
    ...angles.map((angle, i) => {
      const bounds =
        options.full === angle
          ? '{{0.0, 0.0}, {1920.0, 1080.0}}'
          : `{{${(i % 2) * 960}.0, ${Math.floor(i / 2) * 540}.0}, {960.0, 540.0}}`
      return `Button, 0x${i + 2}, ${bounds}, identifier: 'tv-angle-${i}', label: 'Camera ${angle}'${options.focused === angle ? ', Focused' : ''}`
    }),
    ...(options.up ?? []).map(
      (id, i) =>
        `Other, 0x${i + 20}, {{0.0, 0.0}, {356.0, 1080.0}}, identifier: '${id}'`
    )
  ].join('\n')
}

const QUARTERS = [0, 1, 2, 3].map(i => ({
  x: (i % 2) * 480,
  y: Math.floor(i / 2) * 270,
  width: 480,
  height: 270
}))
const SMALL = { width: 960, height: 540 }

/** The four tiles' pictures, each at its own fixture frame. */
function shot(
  indexes: number[],
  options: Parameters<typeof tvScreen>[1] = {}
): Uint8Array {
  return encoded(
    tvScreen(
      indexes.map((index, i) => ({ box: QUARTERS[i], index })),
      { ...SMALL, ...options }
    )
  )
}

const CARD_GAP =
  'setup-gap:tv-picture: the capture card gave no picture of the TV: the connection was refused'

describe("the TV's pictures, from its capture card", function () {
  function capture(answers: Array<TvPictures | Error>): {
    take: ReturnType<typeof cardTvCapture>
    written: Array<[string, Uint8Array]>
    reads: () => number
    clock: { t: number }
  } {
    const written: Array<[string, Uint8Array]> = []
    const clock = { t: 0 }
    let reads = 0
    const take = cardTvCapture(
      async () => {
        const answer = answers[reads++]
        if (answer instanceof Error) throw answer
        return answer
      },
      '/run/tv-picture.png',
      (file, data) => {
        written.push([file, data])
      },
      () => clock.t
    )
    return { take, written, reads: () => reads, clock }
  }
  const pair: TvPictures = [png(4, 4), png(2, 2)]
  const refused = new Error('the connection was refused')
  const gapOf = async (work: Promise<unknown>): Promise<string> => {
    const error = await work.then(
      () => undefined,
      (reason: unknown) => reason
    )
    expect(error).instanceOf(BlockedError)
    return (error as Error).message
  }

  it('answers both and saves the second', async function () {
    const card = capture([pair])
    expect(await card.take()).equals(pair)
    expect(card.written).deep.equals([['/run/tv-picture.png', pair[1]]])
  })

  it('blocks a look the card gives no picture for, and asks a card that keeps failing once a minute', async function () {
    const card = capture([
      ...[refused, refused, refused],
      new Error('the connection timed out'),
      pair,
      ...[refused, refused, refused]
    ])
    for (let i = 0; i < 3; i++) {
      card.clock.t += 1000
      expect(await gapOf(card.take())).equals(CARD_GAP)
    }
    expect(card.reads()).equals(3)
    // Left alone for a minute: the last cause, and nothing read.
    for (const t of [3001, 30_000, 3000 + CARD_PAUSE_MS - 1]) {
      card.clock.t = t
      expect(await gapOf(card.take())).equals(CARD_GAP)
    }
    expect(card.reads()).equals(3)
    // Then one try, whose failure starts the minute again.
    card.clock.t = 3000 + CARD_PAUSE_MS
    expect(await gapOf(card.take())).contains('the connection timed out')
    expect(card.reads()).equals(4)
    card.clock.t += CARD_PAUSE_MS - 1
    expect(await gapOf(card.take())).contains('the connection timed out')
    expect(card.reads()).equals(4)
    // A picture at the first look after it, and the count starts over.
    card.clock.t += 1
    expect(await card.take()).equals(pair)
    for (let i = 0; i < 3; i++)
      expect(await gapOf(card.take())).equals(CARD_GAP)
    expect(card.reads()).equals(8)
    expect(card.written).length(1)
  })

  function surface(options: {
    dump: () => string | Promise<string>
    pictures: () => TvPictures | Promise<TvPictures>
  }): { tv: TvSurface; looks: TvLook[]; captures: () => number } {
    const looks: TvLook[] = []
    let captures = 0
    const tv = new TvSurface({
      remote: async steps =>
        steps.includes('dump') ? await options.dump() : '',
      capture: async () => {
        captures++
        return await options.pictures()
      },
      bundleId: 'app.example.tv',
      appName: 'TeamStation',
      joinSteps: [],
      sleep: noSleep,
      now: () => 1000,
      onLook: look => {
        looks.push(look)
      }
    })
    return { tv, looks, captures: () => captures }
  }
  const advancing = (
    probe: Awaited<ReturnType<TvSurface['probe']>>
  ): Array<boolean | null> => (probe.tiles ?? []).map(t => t.advancing)

  it('leaves the motion of a look without a picture unknown, saying why', async function () {
    const { tv, looks } = surface({
      dump: () => grid(),
      pictures: async () => {
        throw new BlockedError(CARD_GAP)
      }
    })
    const probe = await tv.probe()
    expect(advancing(probe)).deep.equals([null, null, null, null])
    expect(probe.reason).equals(`tv: no picture: ${CARD_GAP}`)
    expect(
      (await tv.readClocks()).every(clock => clock.reading == null)
    ).equals(true)
    expect(looks[0].reason).equals(probe.reason)
    // Neither the hierarchy nor the picture: both are said.
    const neither = surface({
      dump: () => {
        throw new Error('helper failed')
      },
      pictures: async () => {
        throw new BlockedError(CARD_GAP)
      }
    })
    expect((await neither.tv.probe()).reason).equals(
      `tv: helper failed; no picture: ${CARD_GAP}`
    )
  })

  it('asks for the hierarchy and the pictures at the same time', async function () {
    const order: string[] = []
    let dumped = (_: string): void => {}
    let pictured = (_: TvPictures): void => {}
    const { tv } = surface({
      dump: async () => {
        order.push('hierarchy')
        return await new Promise(resolve => {
          dumped = resolve
        })
      },
      pictures: async () => {
        order.push('pictures')
        return await new Promise(resolve => {
          pictured = resolve
        })
      }
    })
    const probe = tv.probe()
    await new Promise(resolve => setImmediate(resolve))
    // Neither has answered, and both were asked.
    expect(order).members(['hierarchy', 'pictures'])
    pictured([shot([10, 10, 10, 10]), shot([10, 10, 10, 10])])
    dumped(grid())
    expect((await probe).tiles).length(4)
  })

  it('tells a moving tile from a still one by its burned-in time, and by pixels only when it does not read', async function () {
    const banner = { x: 0, y: 25, width: 480, height: 90 }
    // SynthA: a frame on, under the noise a pixel difference needs. SynthB:
    // the same frame. SynthC: a flash, then a frame. SynthD: a flash still.
    const a = shot([40, 50, 300, 300], { dim: 0.43 })
    const b = shot([41, 50, 60, 301], { dim: 0.43 })
    const quarter = { x: 48, y: 27, width: 384, height: 216 }
    expect(regionDifference(decodePng(a), decodePng(b), quarter)).lessThan(
      FROZEN_NOISE
    )
    const { tv, looks, captures } = surface({
      dump: () => grid(),
      pictures: () => [a, b]
    })
    const probe = await tv.probe()
    expect(advancing(probe)).deep.equals([true, false, true, false])
    expect(probe.reason).equals(undefined)
    // The second picture's times, from the same look: no picture of their own.
    const at = (clocks: TileClock[]): Array<[string, number | undefined]> =>
      clocks.map(({ angle, reading }) => [angle, reading?.msOfDay])
    expect(at(await tv.readClocks())).deep.equals([
      ['SynthA', 1367],
      ['SynthB', 1667],
      ['SynthC', 2000],
      ['SynthD', undefined]
    ])
    expect(captures()).equals(1)
    expect(looks[0].tiles!.map(t => t.by)).deep.equals([
      'time',
      'time',
      'pixels',
      'pixels'
    ])
    expect(looks[0].tiles![0].times).deep.equals([
      { ms: 1333, by: 'clock' },
      { ms: 1367, by: 'clock' }
    ])
    // One frame, read by its clock and then, under a banner, by its counter.
    const covered = surface({
      dump: () => grid({ angles: ['SynthA'] }),
      pictures: () => [shot([40]), shot([40], { covers: [banner] })]
    })
    expect(advancing(await covered.tv.probe())).deep.equals([false])
    expect(covered.looks[0].tiles![0].times).deep.equals([
      { ms: 1333, by: 'clock' },
      { ms: 1333, by: 'counter' }
    ])
  })

  it('knows nothing of the tiles behind one that fills the screen', async function () {
    const whole = (index: number): Uint8Array =>
      encoded(
        tvScreen([{ box: { x: 0, y: 0, ...SMALL }, index }], { ...SMALL })
      )
    const { tv } = surface({
      dump: () => grid({ full: 'SynthC' }),
      pictures: () => [whole(40), whole(79)]
    })
    expect(advancing(await tv.probe())).deep.equals([null, null, true, null])
    expect(
      (await tv.readClocks()).map(clock => clock.reading?.msOfDay)
    ).deep.equals([undefined, undefined, 2633, undefined])
  })
})

describe("the TV's remote, where the hierarchy marks no focus", function () {
  const HOME =
    "Button, 0x1, {{400, 40}, {80, 40}}, label: 'Search'\nButton, 0x2, {{40, 340}, {100, 50}}, identifier: 'tv-watch-game', label: '▶ Watch Live'"
  const PANELS = ['tv-cameras-panel', 'tv-box-panel']
  const STILL: TvPictures = [shot([40, 40, 40, 40]), shot([40, 40, 40, 40])]
  const PLAYS: TvPictures = [shot([40, 40, 40, 40]), shot([79, 79, 79, 79])]

  /** A TV that shows `screens` in turn, one a hierarchy, the last one on. */
  function joining(
    screens: string[],
    pictures: (look: number) => TvPictures | Error
  ): {
    tv: TvSurface
    steps: string[][]
    shown: () => number
    clock: { t: number }
  } {
    const steps: string[][] = []
    const clock = { t: 0 }
    let shown = 0
    let looks = 0
    const tv = new TvSurface({
      remote: async asked => {
        const keys = asked.filter(step => !/^(?:app|wait):|^dump$/.test(step))
        if (keys.length > 0) steps.push(keys)
        clock.t += 1000
        return asked.includes('dump')
          ? screens[Math.min(shown++, screens.length - 1)]
          : ''
      },
      capture: async () => {
        const answer = pictures(looks++)
        if (answer instanceof Error) throw answer
        return answer
      },
      bundleId: 'app.example.tv',
      appName: 'TeamStation',
      joinSteps: [],
      restartForLive: noSleep,
      sleep: async ms => {
        clock.t += ms
      },
      now: () => clock.t
    })
    return { tv, steps, shown: () => shown, clock }
  }

  it('selects Watch Live without moving, and joins once the cameras play and the panels have gone', async function () {
    // The tiles first, still; then the panels; then the grid alone.
    const late = joining(
      [HOME, grid(), grid(), grid(), grid({ up: PANELS }), grid()],
      () => STILL
    )
    await late.tv.join()
    expect(late.steps).deep.equals([['select']])
    expect(late.shown()).equals(6)
    // The panels open already at the first look, one of them longer.
    const open = joining(
      [
        HOME,
        grid(),
        grid({ up: PANELS }),
        grid({ up: ['tv-box-panel'] }),
        grid()
      ],
      () => STILL
    )
    await open.tv.join()
    expect(open.shown()).equals(5)
    // The panels fell between two looks: a tile that moves shows the start,
    // and only a hierarchy read after that look ends the wait.
    const between = joining([HOME, grid()], look => (look < 2 ? STILL : PLAYS))
    await between.tv.join()
    expect(between.shown()).equals(6)
  })

  it('does not take tiles whose pixels alone move, or a hierarchy without tiles, for a game that plays', async function () {
    const flash: TvPictures = [
      shot([300, 300, 300, 300]),
      shot([40, 40, 40, 40])
    ]
    const { tv, clock } = joining([HOME, grid()], () => flash)
    const error = await tv.join().catch((reason: unknown) => reason)
    expect((error as Error).message).match(
      /^tv: the player did not start within 60 s: SynthA moving, /
    )
    expect(clock.t).greaterThan(60_000)
    // The app gone once it had started: an empty hierarchy is no grid.
    const gone = joining([HOME, grid(), grid({ up: PANELS }), ''], () => STILL)
    expect(
      ((await gone.tv.join().catch((reason: unknown) => reason)) as Error)
        .message
    ).equals("tv: the player's tiles were gone after 60 s: tv: empty dump")
  })

  it('gives up after a minute, naming the panel that stayed, or Blocked for a card without a picture', async function () {
    const stuck = joining(
      [HOME, grid(), grid({ up: ['tv-box-panel'] })],
      () => STILL
    )
    const error = await stuck.tv.join().catch((reason: unknown) => reason)
    expect(error).not.instanceOf(BlockedError)
    expect((error as Error).message).equals(
      'tv: tv-box-panel still up after 60 s: SynthA still, SynthB still, SynthC still, SynthD still'
    )
    const blind = joining([HOME, grid()], () => new BlockedError(CARD_GAP))
    const blocked = await blind.tv.join().catch((reason: unknown) => reason)
    expect(blocked).instanceOf(BlockedError)
    expect((blocked as Error).message).equals(
      `tv: no picture: ${CARD_GAP}; whether the player started in 60 s is unknown`
    )
  })

  /** A TV in its player: the keys pressed, and what each hierarchy shows. */
  function playing(screens: string[]): {
    tv: TvSurface
    steps: string[][]
    shown: () => number
  } {
    const { tv, steps, shown } = joining(screens, () => STILL)
    return { tv, steps, shown }
  }

  it('enlarges the first camera, and the one below it, and confirms it fills the screen', async function () {
    const first = playing([grid(), grid(), grid({ full: 'SynthA' })])
    await first.tv.cut('SynthA')
    expect(first.steps).deep.equals([['select']])
    expect(first.shown()).equals(3)
    const below = playing([grid(), grid({ full: 'SynthC' })])
    await below.tv.cut('SynthC')
    expect(below.steps).deep.equals([['down', 'select']])
    // From the marked tile, where one is.
    const marked = playing([
      grid({ focused: 'SynthB' }),
      grid({ full: 'SynthD' })
    ])
    await marked.tv.cut('SynthD')
    expect(marked.steps).deep.equals([['down', 'select']])
  })

  it('waits for the panels and the scrubber to go before it presses anything', async function () {
    const { tv, steps, shown } = playing([
      grid({ up: PANELS }),
      grid({ up: ['tv-scrubber'] }),
      grid(),
      grid({ full: 'SynthC' })
    ])
    await tv.cut('SynthC')
    expect(steps).deep.equals([['down', 'select']])
    expect(shown()).equals(4)
    const stuck = playing([grid({ up: ['tv-scrubber'] })])
    const error = await stuck.tv.cut('SynthC').catch((e: unknown) => e)
    expect((error as Error).message).equals(
      'tv: tv-scrubber still over the cameras'
    )
    expect(stuck.steps).deep.equals([])
    expect(stuck.shown()).equals(10)
  })

  it('is Blocked for a camera only a swipe reaches, and fails one that is not there or does not enlarge', async function () {
    for (const [angle, screen] of [
      ['SynthB', grid()],
      ['SynthD', grid()],
      // Behind a camera that fills the screen, no press reaches another.
      ['SynthC', grid({ full: 'SynthA' })]
    ]) {
      const { tv, steps } = playing([screen])
      const error = await tv.cut(angle).catch((e: unknown) => e)
      expect(error).instanceOf(BlockedError)
      expect((error as Error).message).match(
        new RegExp(`^mason-gap:tv-swipe: ${angle} is not directly below`)
      )
      expect(steps).deep.equals([])
    }
    const none = await playing([grid()])
      .tv.cut('SynthE')
      .catch((e: unknown) => e)
    expect((none as Error).message).equals('tv: no "Camera SynthE" on screen')
    const small = await playing([grid()])
      .tv.cut('SynthC')
      .catch((e: unknown) => e)
    expect((small as Error).message).equals(
      'tv: "Camera SynthC" did not fill the screen'
    )
  })
})
