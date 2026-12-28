import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { BlockedError, HarnessError } from '../../../core/result'
import { drawnPicture } from '../clockReader.test'
import { awaitable, fakeDevice, fixture, noSleep, png } from './fakes.test'
import { readScreen } from './hierarchy'
import {
  masonTvCapture,
  masonTvRemote,
  parseTvDump,
  tvClocks,
  type TvDevice,
  tvDumpText,
  type TvElement,
  tvHierarchy,
  type TvNode,
  TvSurface
} from './tv'

const DUMP = fixture('tvDump.txt')

function moveFocus(dump: string, label: string): string {
  return dump
    .replace(', Focused', '')
    .replace(`label: '${label}'`, `label: '${label}', Focused`)
}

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

  it('reads each tile’s clock from one picture, where the dump places it', function () {
    // Two half-size frames side by side on a picture twice the dump's scale.
    const at = Date.UTC(2026, 10, 14, 17, 4, 5, 678)
    const left = drawnPicture('SYNTHA', 2, at)
    const right = drawnPicture('SYNTHB', 2, at + 400)
    const { width, height } = left
    const wide = new PNG({ width: width * 2, height })
    for (let y = 0; y < height; y++) {
      const from = y * width * 4
      const row = y * width * 8
      wide.data.set(left.data.slice(from, from + width * 4), row)
      wide.data.set(right.data.slice(from, from + width * 4), row + width * 4)
    }
    const tile = (n: number, angle: string): string =>
      `Button, 0x${n}, {{${((n - 2) * width) / 2}, 0.0}, {${width / 2}, ${height / 2}}}, identifier: 'tv-angle-${n - 2}', label: 'Camera ${angle}'`
    const clocks = tvClocks(
      [
        `Other, 0x1, {{0.0, 0.0}, {${width}, ${height / 2}}}, identifier: 'tv-player'`,
        tile(2, 'SynthA'),
        tile(3, 'SynthB')
      ].join('\n'),
      PNG.sync.write(wide)
    )
    expect(clocks.map(one => [one.angle, one.reading?.label])).deep.equals([
      ['SynthA', 'SYNTHA'],
      ['SynthB', 'SYNTHB']
    ])
    expect(clocks[1].reading!.msOfDay - clocks[0].reading!.msOfDay).equals(400)
    expect(tvClocks('', PNG.sync.write(wide))).deep.equals([])
  })

  function tv(
    options: {
      dump?: () => string
      captures?: Uint8Array[]
      restartForLive?: () => Promise<void>
    } = {}
  ): {
    surface: TvSurface
    runs: string[][]
  } {
    const runs: string[][] = []
    let dump = DUMP
    let shot = 0
    const captures = options.captures ?? [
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
      capture: async () => captures[shot++ % captures.length],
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
    const broken = tv({ captures: [new Uint8Array([1, 2, 3])] })
    const blind = await broken.surface.probe()
    expect(blind.reason).match(/^tv: no picture: /)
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
      capture: async () => png(1, 1),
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
      "Button, 0x4, identifier: 'tv-angle-0', label: 'Camera PhoneA'"
    ]
    let restarts = 0
    const { surface, runs } = tv({
      restartForLive: async () => {
        restarts++
      },
      dump: () => screen.shift() ?? ''
    })
    await surface.join()
    expect(restarts).equals(1)
    expect(runs.filter(steps => !steps.includes('dump'))).deep.equals([
      ['select']
    ])
    expect(runs).deep.includes(['down', 'wait:0.5', 'dump'])
    expect(screen).length(0)
  })

  it('selects Watch Live where it stands when the hierarchy marks no focus', async function () {
    const screen = [
      "Button, 0x1, {{400, 40}, {80, 40}}, label: 'Search'\nButton, 0x2, {{40, 340}, {100, 50}}, identifier: 'tv-watch-game', label: '▶ Watch Live'",
      "Button, 0x4, identifier: 'tv-angle-0', label: 'Camera PhoneA'"
    ]
    const { surface, runs } = tv({
      restartForLive: noSleep,
      dump: () => screen.shift() ?? ''
    })
    await surface.join()
    expect(runs).deep.equals([
      ['wait:1', 'dump'],
      ['select'],
      ['wait:1', 'dump']
    ])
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

  it("saves the leased TV's picture, and blocks a look Mason gives no picture for", async function () {
    const picture = png(4, 4)
    const written: Array<[string, Uint8Array]> = []
    const write = (file: string, data: Uint8Array): void => {
      written.push([file, data])
    }
    const { device } = fakeDevice({ screenshot: () => picture })
    const capture = masonTvCapture(
      awaitable(device) as unknown as TvDevice,
      '/run/tv-picture.png',
      write
    )
    expect(await capture()).equals(picture)
    expect(written).deep.equals([['/run/tv-picture.png', picture]])
    const none = fakeDevice({ screenshot: () => new Uint8Array() })
    const blind = masonTvCapture(
      awaitable(none.device) as unknown as TvDevice,
      '/run/tv-picture.png',
      write
    )
    const refused = await blind().catch((error: unknown) => error)
    expect(refused).instanceOf(BlockedError)
    expect((refused as Error).message).equals(
      'mason-gap:tv-picture: Mason gave no picture of the TV'
    )
    expect(written).length(1)
    const surface = new TvSurface({
      remote: async () => DUMP,
      capture: blind,
      bundleId: 'app.example.tv',
      appName: 'TeamStation TV',
      joinSteps: [],
      sleep: noSleep
    })
    const look = await surface.probe()
    expect(look.reason).equals(
      'tv: no picture: mason-gap:tv-picture: Mason gave no picture of the TV'
    )
    expect(look.tiles!.map(tile => tile.advancing)).deep.equals([
      null,
      null,
      null
    ])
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
