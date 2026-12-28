import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import {
  cspFor as buildPolicy,
  finishAppBannerScript,
  integrityOf,
  originsFor
} from '../../../src/buildCsp.mjs'
import { ROOT } from '../../core/manifest'
import type { MotionFlag, MotionSamples } from '../../core/motion'
import type { Image, Rect } from '../streaming/surfaces/regions'
import {
  answeringPage,
  crossFadeProblems,
  cutOffProblems,
  directiveSources,
  documentRetry,
  easedToSpinner,
  fadedOut,
  fadeProblems,
  type GoogleAnswer,
  googleSourcesBeyondFonts,
  hiddenUnderPanel,
  jsonAnswer,
  keyedVenue,
  MAP_ERROR,
  MAP_SPINNER,
  mapDrawn,
  mapPaths,
  policyBanner,
  type PolicyBuilder,
  policyOrigins,
  scriptSources,
  stillProblems,
  strengthsOf,
  topsOf,
  type WatchedFrame,
  watchedLines,
  type WatchedSample
} from './mapFramesLogic'

const cspFor = buildPolicy as PolicyBuilder

const MEDIA = 'https://media.example.test https://cdn.example.test'
const DSN = 'https://key@logs.example.test/7'

describe('map frame policy reading', function () {
  it('names the sources of one directive, and none for a directive it lacks', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA))
    expect(directiveSources(policy, 'script-src')).deep.equals([
      "'self'",
      "'wasm-unsafe-eval'"
    ])
    expect(directiveSources(policy, 'frame-src')).deep.equals([
      "'self'",
      'blob:'
    ])
    expect(directiveSources(policy, 'prefetch-src')).deep.equals([])
  })

  it('reads back the origins a same-origin build was given, so cspFor rebuilds the policy exactly', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA))
    const origins = policyOrigins(policy)
    expect(origins).deep.equals({
      api: undefined,
      socket: undefined,
      media: ['https://media.example.test', 'https://cdn.example.test'],
      logs: undefined
    })
    expect(cspFor(origins)).equals(policy)
  })

  it('reads back an absolute API with its socket and a log origin', function () {
    const policy = cspFor(
      originsFor('https://api.example.test/api/v1', MEDIA, DSN)
    )
    const origins = policyOrigins(policy)
    expect(origins.api).equals('https://api.example.test')
    expect(origins.socket).equals('wss://api.example.test')
    expect(origins.logs).equals('https://logs.example.test')
    expect(cspFor(origins)).equals(policy)
  })

  it('leaves out a second unknown connect source, so the rebuilt policy differs', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA)).replace(
      "connect-src 'self'",
      "connect-src 'self' https://one.example.test https://two.example.test"
    )
    const origins = policyOrigins(policy)
    expect(origins.logs).equals('https://one.example.test')
    expect(cspFor(origins)).not.equals(policy)
  })

  it('reads back the banner of a same-origin build, which only its script hash shows', function () {
    const policy = cspFor(
      originsFor('/api/v1', MEDIA, DSN),
      '/api/v1/node/ios-app-banner'
    )
    expect(scriptSources(policy)).deep.equals({
      sources: ["'self'", "'wasm-unsafe-eval'"],
      hashes: [`'${integrityOf(finishAppBannerScript)}'`]
    })
    const banner = policyBanner(policy)
    expect(banner).not.equals(undefined)
    expect(cspFor(policyOrigins(policy), banner)).equals(policy)
  })

  it('reads back the banner stylesheet an absolute API names', function () {
    const stylesheet = 'https://api.example.test/api/v1/node/ios-app-banner'
    const policy = cspFor(
      originsFor('https://api.example.test/api/v1', MEDIA, DSN),
      stylesheet
    )
    expect(policyBanner(policy)).equals(stylesheet)
    expect(cspFor(policyOrigins(policy), stylesheet)).equals(policy)
  })

  it('finds no banner, and no hash, in a policy built without one', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA))
    expect(policyBanner(policy)).equals(undefined)
    expect(scriptSources(policy).hashes).deep.equals([])
    expect(
      scriptSources(
        "script-src 'self' 'unsafe-inline' 'sha256-abc' 'sha512-def'"
      )
    ).deep.equals({
      sources: ["'self'", "'unsafe-inline'"],
      hashes: ["'sha256-abc'", "'sha512-def'"]
    })
  })

  it('takes a socket with no API beside it for a log origin, and an empty policy for nothing', function () {
    const policy =
      "default-src 'self'; connect-src 'self' wss://socket.example.test"
    expect(policyOrigins(policy)).deep.equals({
      api: undefined,
      socket: undefined,
      media: [],
      logs: 'wss://socket.example.test'
    })
    expect(policyOrigins('')).deep.equals({
      api: undefined,
      socket: undefined,
      media: [],
      logs: undefined
    })
  })

  it("finds Google's sources beyond its fonts, wildcards included", function () {
    expect(
      googleSourcesBeyondFonts(cspFor(originsFor('/api/v1', MEDIA)))
    ).deep.equals([])
    expect(
      googleSourcesBeyondFonts(
        "script-src 'self' https://maps.googleapis.com https://*.gstatic.com; font-src https://fonts.gstatic.com"
      )
    ).deep.equals(['https://maps.googleapis.com', 'https://*.gstatic.com'])
  })
})

describe('map frame answers and pages', function () {
  it("puts the key in the venue's map settings and keeps the rest", function () {
    const venue = {
      map: { latitude: 40.01, longitude: -75.21 },
      fields: [{ id: 'fld_1', pin: { latitude: 40.0112, longitude: -75.2091 } }]
    }
    expect(keyedVenue(venue, 'test-key')).deep.equals({
      map: { latitude: 40.01, longitude: -75.21, googleMapsApiKey: 'test-key' },
      fields: venue.fields
    })
    expect(venue.map).not.has.property('googleMapsApiKey')
  })

  it('answers JSON with a 200 and its type', function () {
    expect(jsonAnswer({ ok: true })).deep.equals({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}'
    })
  })

  it("opens the field, the venue and the game's Info tab", function () {
    expect(
      mapPaths({ venue: 'ven_1', field: 'fld_1', game: 'gam_1' })
    ).deep.equals({
      field: '/venues/ven_1/fields/fld_1',
      venue: '/venues/ven_1',
      game: '/games/gam_1?section=info'
    })
  })
})

type Colour = [number, number, number]

/** A screenshot of one colour with rectangles painted on it, in its own pixels. */
function painted(
  width: number,
  height: number,
  ground: Colour,
  parts: Array<{ at: Rect; colour: Colour }> = []
): Image {
  const data = new Uint8Array(width * height * 4)
  const paint = (at: Rect, colour: Colour): void => {
    for (let y = at.y; y < at.y + at.height; y++)
      for (let x = at.x; x < at.x + at.width; x++)
        data.set([...colour, 255], (y * width + x) * 4)
  }
  paint({ x: 0, y: 0, width, height }, ground)
  for (const { at, colour } of parts) paint(at, colour)
  return { width, height, data }
}

const PAGE: Colour = [244, 247, 240]
const GROUND: Colour = [75, 106, 60]
const PIN: Colour = [234, 67, 53]
const BUTTON: Colour = [36, 69, 43]

describe('a map in a screenshot', function () {
  // A window 200 wide, drawn at two pixels to one, its map 160 by 120.
  const box = { x: 20, y: 40, width: 160, height: 120 }
  const map = { x: 40, y: 80, width: 320, height: 240 }
  const pin = { x: 176, y: 160, width: 48, height: 44 }

  it('is drawn with the stand-in’s pin on its ground, and not without either', function () {
    const drawn = painted(400, 400, PAGE, [
      { at: map, colour: GROUND },
      { at: pin, colour: PIN }
    ])
    expect(mapDrawn(drawn, box, 200)).equals(true)
    expect(
      mapDrawn(painted(400, 400, PAGE, [{ at: map, colour: GROUND }]), box, 200)
    ).equals(false)
    expect(
      mapDrawn(painted(400, 400, PAGE, [{ at: pin, colour: PIN }]), box, 200)
    ).equals(false)
    expect(mapDrawn(painted(400, 400, PAGE), box, 200)).equals(false)
    // A box out of the window, or of no size, shows none.
    expect(mapDrawn(drawn, { ...box, y: 900 }, 200)).equals(false)
    expect(mapDrawn(drawn, { ...box, y: -900 }, 200)).equals(false)
    expect(mapDrawn(drawn, { ...box, width: 0 }, 200)).equals(false)
  })

  it('has its document’s Retry where its green button is, and none in a drawn map', function () {
    const panel = painted(400, 400, PAGE, [
      { at: { x: 140, y: 200, width: 120, height: 88 }, colour: BUTTON }
    ])
    const at = documentRetry(panel, box, 200)!
    expect(at.x).closeTo(100, 2)
    expect(at.y).closeTo(122, 2)
    expect(
      documentRetry(
        painted(400, 400, PAGE, [
          { at: map, colour: GROUND },
          { at: pin, colour: PIN }
        ]),
        box,
        200
      )
    ).equals(undefined)
    // A line of the same green is not a button.
    expect(
      documentRetry(
        painted(400, 400, PAGE, [
          { at: { x: 40, y: 200, width: 320, height: 8 }, colour: BUTTON }
        ]),
        box,
        200
      )
    ).equals(undefined)
  })
})

const BOX: WatchedFrame['box'] = [16, 290, 358, 260]
const sample = (
  t: number,
  frames: Array<[marked: boolean, strength: number, box?: WatchedFrame['box']]>,
  page = 2577
): WatchedSample => ({
  t,
  page,
  frames: frames.map(([marked, strength, box = BOX]) => ({
    marked,
    strength,
    box
  }))
})

describe('map frames as they were watched', function () {
  const crossed = [
    sample(0, [[true, 1]]),
    sample(16, [
      [false, 0.1],
      [true, 0.9]
    ]),
    sample(32, [
      [false, 0.6],
      [true, 0.4]
    ]),
    sample(48, [[false, 1]])
  ]

  it('cross when one falls as the other rises over it', function () {
    expect(crossFadeProblems(crossed)).deep.equals([])
    expect(watchedLines(crossed.slice(0, 2))).deep.equals([
      't=0 frames=1 marked=1 box=16,290,358,260 page=2577',
      't=16 frames=2 unmarked=0.1 box=16,290,358,260 marked=0.9 box=16,290,358,260 page=2577'
    ])
  })

  it('are swapped when there are never two', function () {
    expect(
      crossFadeProblems([sample(0, [[true, 1]]), sample(16, [[false, 1]])])
    ).deep.equals([
      'two map frames at once in 0 of 2 samples: the old one is swapped for the new'
    ])
  })

  it('are told of when either does not fade, a third comes, or the old one stays', function () {
    const both = (old: number, fresh: number): WatchedSample =>
      sample(16, [
        [false, fresh],
        [true, old]
      ])
    const end = sample(48, [[false, 1]])
    expect(crossFadeProblems([both(1, 0.1), both(1, 0.6), end])).deep.equals([
      'the old frame does not fade out: 1 1'
    ])
    expect(
      crossFadeProblems([both(0.9, 0.6), both(0.2, 0.1), end])
    ).deep.equals(['the new frame does not fade in: 0.6 0.1'])
    expect(
      crossFadeProblems([
        ...crossed.slice(0, 3),
        sample(40, [
          [false, 0.7],
          [false, 0.8],
          [true, 0.2]
        ]),
        end
      ])
    ).deep.equals(['three map frames at once'])
    expect(crossFadeProblems(crossed.slice(0, 3))).deep.equals([
      'the new frame is not alone and whole at the end'
    ])
    expect(crossFadeProblems([])).has.length(2)
  })

  it('moved when a box or the page did', function () {
    expect(stillProblems(crossed)).deep.equals([])
    expect(
      stillProblems([
        sample(0, [[true, 1]]),
        sample(16, [[true, 1, [16, 294, 358, 260]]], 2581)
      ])
    ).deep.equals(['the map’s box moved', 'the page changed height'])
  })
})

/** Samples of elements by their label: `[top, height, strength]` on each frame. */
function motion(
  elements: Record<string, Array<[number, number, number] | undefined>>
): MotionSamples {
  const labels = Object.keys(elements)
  return {
    viewport: { width: 390, height: 844 },
    tracks: Object.fromEntries(
      labels.map((label, i) => [`t${i}`, { label, text: false }])
    ),
    frames: elements[labels[0]].map((_, frame) => ({
      t: frame * 16,
      boxes: Object.fromEntries(
        labels.flatMap((label, i) => {
          const at = elements[label][frame]
          return at === undefined
            ? []
            : [[`t${i}`, [16, at[0], 358, at[1], at[2], 1]]]
        })
      )
    }))
  }
}

const flag = (
  kind: MotionFlag['kind'],
  elements: string[],
  frames: number[],
  edge?: string
): MotionFlag => ({
  kind,
  elements,
  frames,
  times: frames.map(frame => frame * 16),
  edge,
  detail: ''
})

describe('a change’s samples', function () {
  it('give each element’s strength and top on each frame', function () {
    const samples = motion({
      panel: [undefined, [290, 260, 0.4], [290, 260, 1]],
      row: [[500, 44, 1], undefined, [520, 44, 1]]
    })
    expect(strengthsOf(samples, 'panel')).deep.equals([0, 0.4, 1])
    expect(topsOf(samples, 'row')).deep.equals([500, undefined, 520])
    expect(strengthsOf(samples, 'other')).deep.equals([0, 0, 0])
    expect(topsOf(samples, 'other')).deep.equals([
      undefined,
      undefined,
      undefined
    ])
  })

  it('show a fade in or out, and what is not one', function () {
    expect(fadeProblems([0, 0.4, 1], 'in')).deep.equals([])
    expect(fadeProblems([1, 0.4, 0], 'out')).deep.equals([])
    expect(fadeProblems([0, 1], 'in')).deep.equals([
      'no frame has it part way in'
    ])
    expect(fadeProblems([1, 0.3, 0.6, 0.5], 'out')).deep.equals([
      'it does not only go out',
      'it does not end out'
    ])
    expect(fadeProblems([], 'in')).has.length(2)
  })

  it('allow the map’s own frame to go only under a whole panel', function () {
    const samples = motion({
      'pin-map-unavailable': [
        undefined,
        [290, 260, 0.5],
        [290, 260, 1],
        [290, 260, 1]
      ]
    })
    expect(
      hiddenUnderPanel(flag('pop-out', ['pin-map'], [2, 3]), samples)
    ).equals(true)
    expect(
      hiddenUnderPanel(flag('pop-out', ['pin-map'], [1, 2]), samples),
      'while the panel is faint'
    ).equals(false)
    expect(
      hiddenUnderPanel(flag('pop-out', ['pin-map', 'x'], [2, 3]), samples)
    ).equals(false)
    expect(
      hiddenUnderPanel(flag('pop-in', ['pin-map'], [2, 3]), samples)
    ).equals(false)
  })
})

describe('the event card’s space, easing down to its spinner', function () {
  // The error fades, the space closes to the spinner, then opens for the map.
  const samples = motion({
    'event-directions': [
      [500, 44, 1],
      [500, 44, 1],
      [470, 44, 1],
      [600, 44, 1]
    ],
    'event-location': [
      [380, 180, 1],
      [380, 180, 1],
      [380, 150, 1],
      [380, 280, 1]
    ],
    [MAP_ERROR]: [[392, 20, 1], [392, 20, 0.4], undefined, undefined],
    [MAP_SPINNER]: [undefined, [392, 20, 0.6], [392, 20, 1], [392, 20, 0.2]]
  })
  const FRAME = 16
  const eased = (
    name: string,
    edge: string,
    frames = [2, 3],
    kind: MotionFlag['kind'] = 'backwards'
  ): boolean => easedToSpinner(flag(kind, [name], frames, edge), samples, FRAME)

  it('may move the row’s top and the card’s bottom back, once the error has gone', function () {
    expect(eased('event-directions', 'top')).equals(true)
    expect(eased('event-location', 'bottom')).equals(true)
  })

  it('may move nothing else back, nor at another time', function () {
    expect(eased('event-location', 'top'), 'the card’s top').equals(false)
    expect(eased('event-directions', 'bottom'), 'the row’s foot').equals(false)
    expect(eased('event-directions', 'top', [1, 2]), 'over the error').equals(
      false
    )
    expect(eased('event-directions', 'top', [0]), 'with no spinner').equals(
      false
    )
    expect(eased('event-directions', 'top', [2, 3], 'snap')).equals(false)
    expect(eased('nothing', 'top')).equals(false)
    expect(
      easedToSpinner(
        flag('backwards', ['x'], [0], 'top'),
        motion({ x: [[1, 1, 1]] }),
        FRAME
      )
    ).equals(false)
  })

  it('cuts nothing off by closing once the error has faded, and says when it does', function () {
    expect(cutOffProblems(samples, FRAME)).deep.equals([])
    const early = motion({
      'event-directions': [
        [500, 44, 1],
        [470, 44, 1]
      ],
      [MAP_ERROR]: [
        [392, 20, 1],
        [392, 20, 0.7]
      ]
    })
    expect(cutOffProblems(early, FRAME)).deep.equals([
      'the space closes with the error at 0.7'
    ])
    // It only opened.
    expect(
      cutOffProblems(
        motion({
          'event-directions': [
            [500, 44, 1],
            [600, 44, 1]
          ],
          [MAP_ERROR]: [[392, 20, 1], undefined]
        }),
        FRAME
      )
    ).deep.equals([])
  })

  it('leaves a slowly drawn page a little more of the error', function () {
    expect(fadedOut(10)).equals(0.1)
    expect(fadedOut(16)).closeTo(0.12, 0.001)
    expect(fadedOut(100)).equals(0.4)
  })
})

describe('the map page, with Google answered inside it', function () {
  const read = (...path: string[]): string =>
    readFileSync(join(ROOT, ...path), 'utf8')
  const page = read('src', 'app', 'web', 'mapFrame.html')
  const stub = read('src', 'test', 'googleMapsStub.js')

  /** What a map's document hears once it has asked for Google's script. */
  async function asked(google: GoogleAnswer): Promise<{
    heard: string[]
    scripts: string[]
    stubbed: boolean
  }> {
    const { window } = new JSDOM(answeringPage(page, google, stub), {
      url: 'https://stack.example.test/mapFrame.html',
      runScripts: 'dangerously'
    })
    const heard: string[] = []
    Object.assign(window, {
      initPinMap: () => heard.push('drawn'),
      gm_authFailure: () => heard.push('refused')
    })
    const { document } = window
    for (const src of [
      'https://maps.googleapis.com/maps/api/js?key=test-key&callback=initPinMap',
      'https://other.example.test/script.js'
    ]) {
      const script = document.createElement('script')
      script.src = src
      document.head.appendChild(script)
    }
    await new Promise(resolve => setTimeout(resolve, 150))
    const scripts = [
      ...document.querySelectorAll<HTMLScriptElement>('script[src]')
    ].map(script => script.src)
    const stubbed = 'google' in window
    window.close()
    return { heard, scripts, stubbed }
  }

  it('draws by the stub, refuses the key or says nothing, and asks Google for nothing', async function () {
    const scripts = ['https://other.example.test/script.js']
    expect(await asked('draws')).deep.equals({
      heard: ['drawn'],
      scripts,
      stubbed: true
    })
    expect(await asked('refuses')).deep.equals({
      heard: ['refused'],
      scripts,
      stubbed: false
    })
    expect(await asked('silent')).deep.equals({
      heard: [],
      scripts,
      stubbed: false
    })
  })

  it('is the served page but for the script before its own', function () {
    const answering = answeringPage(page, 'draws', stub)
    const at = page.indexOf('<script>')
    expect(answering.startsWith(page.slice(0, at))).equals(true)
    expect(answering.endsWith(page.slice(at))).equals(true)
    expect(() => answeringPage('<p>None</p>', 'draws', stub)).throws(
      'The map page has no script to go before'
    )
  })
})
