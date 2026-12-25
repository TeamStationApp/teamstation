import { expect } from 'chai'

import { PLACEHOLDER_HOME } from '../../../../src/app/practice/placeholderTeams'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  atHome,
  batBoth,
  fieldHome,
  fillPlaceholders,
  halfOver,
  openSetup,
  pitchingLines,
  startGame,
  strikeOut
} from '../../../rigs/scoring/practicePhone'
import {
  pause,
  type Scorer,
  textOf,
  windowOf
} from '../../../rigs/scoring/scorerSheets'

/**
 * The box score beside a practice game's field on an iPad: a run, a hit and
 * an error in one half inning, each on the box score once its play is over,
 * the home pitcher's line at its foot, and all of it still there when the
 * iPad is turned.
 */

const FIGURES = 'replay-box-score-line-figures'

/** The visitors' runs, hits and errors, then the home team's, from the line score. */
async function line(s: Scorer): Promise<string[][]> {
  const nodes = await s.nodes()
  const frame = nodes.find(node => node.id === FIGURES)?.bounds
  if (frame == null) throw new Error('No box score beside the field')
  const rows = new Map<number, Array<{ x: number; text: string }>>()
  for (const node of nodes) {
    const at = node.bounds
    const text = textOf(node)
    if (at == null || text == null || !/^\d+$|^[RHE]$/.test(text)) continue
    if (at.y < frame.y - 1 || at.y + at.height > frame.y + frame.height + 1)
      continue
    if (at.x < frame.x - 1) continue
    const y = Math.round((at.y + at.height / 2) / 6)
    const row = rows.get(y) ?? []
    if (!row.some(cell => Math.abs(cell.x - at.x) < 2))
      row.push({ x: at.x, text })
    rows.set(y, row)
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, row]) => row.sort((a, b) => a.x - b.x).map(cell => cell.text))
    .filter(row => !row.includes('R'))
    .map(row => row.slice(-3))
}

async function lineReads(s: Scorer, want: string[][]): Promise<void> {
  const end = Date.now() + 30000
  for (;;) {
    const now = await line(s)
    if (JSON.stringify(now) === JSON.stringify(want)) return
    if (Date.now() > end) expect(now, 'the line score').deep.equals(want)
    await pause()
  }
}

/** Swings, then `outcome`, and waits for the field to ask where. */
async function hit(s: Scorer, outcome: string, asks: string): Promise<void> {
  await s.m.assertVisible({ text: '^Ball$', enabled: true, timeout: 60000 })
  await s.tap('Swing in Play')
  await s.tap(outcome)
  await s.shown(asks)
}

/** The field's middle: the window left of the box score. */
async function fieldMiddle(s: Scorer): Promise<{ x: number; y: number }> {
  const nodes = await s.nodes()
  const window = windowOf(nodes)!
  const side = nodes.find(node => node.id === 'scoring-side')?.bounds
  const right = side?.x ?? window.width
  return { x: right / 2, y: window.height / 2 }
}

/** Taps the player on the field, below his name; the box score has him too. */
async function tapFielder(s: Scorer, name: string): Promise<void> {
  const plate = (await s.nodes())
    .filter(node => node.bounds != null && textOf(node) === name)
    .map(node => node.bounds!)
    .sort((a, b) => a.x - b.x)[0]
  if (plate == null) throw new Error(`${name} is not on the field`)
  await s.point(plate.x + plate.width / 2, plate.y + plate.height + 36)
}

/** Turns the iPad. A device that has just been busy may refuse at first. */
async function turn(
  s: Scorer,
  orientation: 'PORTRAIT' | 'LANDSCAPE_LEFT'
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await s.m.setOrientation({ orientation })
      break
    } catch (error) {
      if (attempt === 4 || !/rotat/i.test(String(error))) throw error
      await pause(3000)
    }
  }
  await pause(2000)
}

async function boxScore(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('league-pair')
  const s = await atHome(ctx, 'emptyHome')
  const { m } = s
  await turn(s, 'LANDSCAPE_LEFT')
  try {
    await openSetup(s)
    await fillPlaceholders(s)
    await startGame(s)
    await fieldHome(s, 9)
    await batBoth(s)
    const none = ['0', '0', '0']
    await lineReads(s, [none, none])

    // A home run over center: a run and a hit.
    await hit(s, 'Home Run', 'Drag where the ball was hit')
    const middle = await fieldMiddle(s)
    await m.dragAndDrop({
      from: { point: `${Math.round(middle.x)},${Math.round(middle.y)}` },
      to: {
        point: `${Math.round(middle.x)},${Math.round(middle.y * 0.4)}`
      },
      duration: 700
    })
    await s.shown('Drag up and down for ball trajectory')
    await s.point(middle.x, middle.y)
    await m.assertVisible({ text: '^Ball$', enabled: true, timeout: 60000 })
    await lineReads(s, [['1', '1', '0'], none])

    // A ball the shortstop cannot handle: an error, and no hit.
    await hit(s, 'Error', 'Tap or drag a player')
    await tapFielder(s, 'Yordan Lindor')
    await s.shown('Drag up and down for ball trajectory')
    await s.point(middle.x, middle.y)
    await s.shown('Tap or drag another defender')
    await s.tap('Finish defensive play')
    await s.shown('Error by ')
    await s.tapStarts('Error by ')
    // The at-bat finishes by itself once the time to edit the play is up.
    await m.assertVisible({ text: '^Ball$', enabled: true, timeout: 60000 })
    await lineReads(s, [
      ['1', '1', '0'],
      ['0', '0', '1']
    ])

    await strikeOut(s, 3)
    await halfOver(s)
    const scored = [
      ['1', '1', '0'],
      ['0', '0', '1']
    ]
    await lineReads(s, scored)
    await s.capture('box-score-ipad')
    // The home pitcher's half inning: IP, H, R, ER, BB and SO. The run is
    // earned, and the batter who reached on the error is no hit of his.
    const threw = ['1.0', '1', '1', '1', '0', '3']
    const { name, roster } = PLACEHOLDER_HOME
    expect(await pitchingLines(s, name, roster[0].shortName)).deep.equals({
      line: threw,
      totals: threw
    })
    await s.capture('box-score-ipad-pitching')

    await turn(s, 'PORTRAIT')
    await s.shown('^Open scoring menu$')
    await s.capture('upright')
    await turn(s, 'LANDSCAPE_LEFT')
    await lineReads(s, scored)
  } catch (error) {
    // The first failure is the one to report.
    await turn(s, 'PORTRAIT').catch(() => undefined)
    throw error
  }
  await turn(s, 'PORTRAIT')
}

export default defineHarness({
  id: 'scoring/practice/ipad',
  title: 'The box score beside a practice game follows its plays on an iPad',
  kind: 'e2e',
  covers: [
    'src/app/practice/**',
    'src/app/scoring/ScoringSidePanel.tsx',
    'src/app/replay/ReplayBoxScore.tsx',
    'src/common/replay/replayBoxScore.ts'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      // The field draws in 3D, which only a physical iPad's GPU draws.
      devices: [{ role: 'phone', needs: ['ipad', 'gpu'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'box-score': boxScore
  }
})
