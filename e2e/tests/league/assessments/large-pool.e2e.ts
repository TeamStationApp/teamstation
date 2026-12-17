import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { frameTimes, recordScreen } from '../../../core/video'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import {
  guarding,
  insertRows,
  longWards,
  missedFrames,
  onTeam,
  people,
  recordedChanges,
  redrawnAfter,
  type ScreenBox,
  screenOf
} from '../../../rigs/search/resultLines'
import { stackSql } from '../../../rigs/umpires/seed'

/** The players the assessment holds besides Billy Lee. */
const POOL = 300
/** The samples taken on each build. */
const SAMPLES = 3
/** League players not in the assessment: one added a sample. */
const NEWCOMERS = ['Yuri Pooladda', 'Yuri Pooladdb', 'Yuri Pooladdc']
/** Swipes each way while a scroll is recorded. */
const SWIPES = 14

type Phone = Awaited<ReturnType<HarnessContext['attach']>>

interface Node {
  id?: string
  text?: string
  hintText?: string
  accessibilityText?: string
  checked?: boolean
  bounds?: ScreenBox
  children?: Node[]
}

const nodesOf = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(nodesOf)
]

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Every node on screen with a box. */
async function shown(m: Phone): Promise<Node[]> {
  return nodesOf((await m.hierarchy()) as Node).filter(
    node => node.bounds != null && node.bounds.height > 0
  )
}

/** A node's accessible name: its label, else its text. */
const nameOf = (node: Node): string => node.accessibilityText ?? node.text ?? ''

/** Whether the pool field reads empty: no text, or only its placeholder. */
function fieldEmpty(nodes: Node[]): boolean {
  const field = nodes.find(
    node => node.id?.endsWith('search-field-input') === true
  )
  if (field == null) return false
  const text = field.text ?? ''
  return text === '' || text === 'Search players' || text === field.hintText
}

/** The pool rows on screen, top to bottom, by their accessible names. */
function rowsOn(nodes: Node[]): Array<{ name: string; y: number }> {
  return nodes
    .filter(node =>
      /^(Billy Lee|Pool Player \d{3}|Yuri Pooladd.)(,|$)/.test(nameOf(node))
    )
    .map(node => ({ name: nameOf(node), y: node.bounds!.y }))
    .sort((a, b) => a.y - b.y)
}

/** Seeds the assessment with `POOL` more players, each with a long line. */
async function seedLargePool(ctx: HarnessContext): Promise<{ path: string }> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const id = await assessmentDay(ctx, world, 'Large pool tryouts')
  const wards = await longWards(sql, world)
  const pool = await people(
    sql,
    Array.from({ length: POOL }, (_, at) => [
      'Pool',
      'Player ' + String(at + 1).padStart(3, '0')
    ])
  )
  await onTeam(sql, world.ids.hawks, pool)
  await guarding(sql, pool, wards)
  await insertRows(
    sql,
    'assessment_players',
    pool.map(user => ({ assessment_id: id, user_id: user, number: null }))
  )
  const newcomers = await people(
    sql,
    NEWCOMERS.map(name => name.split(' ') as [string, string])
  )
  await onTeam(sql, world.ids.hawks, newcomers)
  return {
    path: `/groups/league/${world.ids.league}/assessments/${id}/players/add`
  }
}

/**
 * Records the screen while the added list is scrolled to its bottom and
 * back, and counts the frames missed at 60 fps while it moved.
 */
async function scrolled(
  ctx: HarnessContext,
  m: Phone,
  screen: ScreenBox,
  sample: number
): Promise<{ frames: number; missed: number }> {
  const x = Math.round(screen.x + screen.width / 2)
  const low = Math.round(screen.y + screen.height * 0.8)
  const high = Math.round(screen.y + screen.height * 0.35)
  let began = 0
  let ended = 0
  const { file, startedAtMs } = await recordScreen(
    m,
    ctx.runDir,
    `large-pool-scroll-${sample}`,
    async () => {
      await sleep(800)
      began = Date.now()
      for (const up of [true, false])
        for (let swipe = 0; swipe < SWIPES; swipe++)
          await m.swipe({
            start: `${x}, ${up ? low : high}`,
            end: `${x}, ${up ? high : low}`,
            duration: 200
          })
      ended = Date.now()
      await sleep(800)
    }
  )
  return missedFrames(
    frameTimes(file),
    (began - startedAtMs) / 1000,
    (ended - startedAtMs) / 1000
  )
}

/**
 * One sample: opens Add players afresh, records a scroll of the added list,
 * then adds `newcomer` and times the empty field's list coming back, and
 * checks the newcomer is the list's last row.
 */
async function sample(
  ctx: HarnessContext,
  m: Phone,
  path: string,
  newcomer: string,
  at: number
): Promise<string> {
  const appId = ctx.app('teamstation-android')
  await openInApp(m, appId, appLink(path))
  await m.assertVisible({
    text: '^(Billy Lee|Pool Player 001)(,.*)?$',
    timeout: 60000
  })
  await sleep(1500)
  const screen = await screenOf(m)
  const first = rowsOn(await shown(m))[0]?.name
  expect(first, 'an added row at the top').not.eq(undefined)
  const scroll = await scrolled(ctx, m, screen, at)

  // Save is a build with one-tap adds; Done, one with switches.
  const header = (await shown(m)).map(nameOf)
  const save = header.includes('Save')
  expect(save || header.includes('Done'), 'Save or Done').eq(true)
  await m.tapOn({ id: 'search-field-input' })
  await m.inputText({ text: newcomer.split(' ')[1] })
  await m.assertVisible({ text: `^${newcomer}(,.*)?$`, timeout: 30000 })
  if (!save) {
    await m.tapOn({ text: `^Add ${newcomer}$` })
    for (let read = 0; ; read++) {
      const toggle = (await shown(m)).find(
        node => nameOf(node) === `Add ${newcomer}`
      )
      if (toggle?.checked === true) break
      expect(read, 'the switch reads on').lt(20)
      await sleep(250)
    }
  }
  // The list under the field, where the results give way to the added list.
  const field = (await shown(m)).find(
    node => node.id?.endsWith('search-field-input') === true
  )
  expect(field, 'the search field').not.eq(undefined)
  const fieldBottom = field!.bounds!.y + field!.bounds!.height
  const list = {
    x: screen.x,
    y: fieldBottom,
    width: screen.width,
    height: screen.y + screen.height - fieldBottom
  }
  // Timed from the tap that empties the field (the result on a Save build,
  // Clear search on a Done build) to the first frame of the added list, in
  // the screen recording: a tap waits for the screen to settle before it
  // answers, so no read after it can see the list arrive.
  let tapped = 0
  const { file, startedAtMs } = await recordScreen(
    m,
    ctx.runDir,
    `large-pool-add-${at}`,
    async () => {
      await sleep(800)
      tapped = Date.now()
      await m.tapOn({
        text: save ? `^${newcomer}(,.*)?$` : '^Clear search$'
      })
      for (let read = 0; ; read++) {
        const nodes = await shown(m)
        if (fieldEmpty(nodes) && rowsOn(nodes).some(row => row.name === first))
          break
        expect(read, 'the added list comes back').lt(120)
      }
      await sleep(800)
    }
  )
  const shownMs = redrawnAfter(
    frameTimes(file),
    await recordedChanges(file, screen, list),
    (tapped - startedAtMs) / 1000
  )
  expect(shownMs, 'the list redrawn in the recording').not.eq(undefined)
  await m.hideKeyboard()
  // Untimed: the newcomer is the last row.
  // Fast swipes down until the newcomer shows: 300 rows are past what one
  // scrollUntilVisible's 20 scrolls reach. The field keeps its focus after
  // an add, so the swipes stay above where the keyboard may stand.
  const x = Math.round(screen.x + screen.width / 2)
  for (let swipe = 0; ; swipe++) {
    const rows = rowsOn(await shown(m))
    if (rows.some(row => row.name.startsWith(newcomer))) break
    expect(swipe, `${newcomer} shows at the list's end`).lt(120)
    await m.swipe({
      start: `${x}, ${Math.round(screen.y + screen.height * 0.6)}`,
      end: `${x}, ${Math.round(screen.y + screen.height * 0.2)}`,
      duration: 150
    })
  }
  for (let swipe = 0; swipe < 2; swipe++) {
    await m.swipe({
      start: `${x}, ${Math.round(screen.y + screen.height * 0.6)}`,
      end: `${x}, ${Math.round(screen.y + screen.height * 0.3)}`,
      duration: 400
    })
    await sleep(700)
  }
  const last = rowsOn(await shown(m)).at(-1)?.name ?? ''
  expect(
    last === newcomer || last.startsWith(newcomer + ','),
    `${newcomer} is the last row, not ${last}`
  ).eq(true)
  return `sample ${at}: ${save ? 'Save' : 'Done'} build, list shown ${shownMs} ms after the tap that emptied the field, scroll frames ${scroll.frames}, missed ${scroll.missed}`
}

async function addedList(ctx: HarnessContext): Promise<void> {
  const { path } = await seedLargePool(ctx)
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  const lines = [ctx.device('phone')]
  for (let at = 1; at <= SAMPLES; at++) {
    lines.push(await sample(ctx, m, path, NEWCOMERS[at - 1], at))
    writeFileSync(
      ctx.artifact('large-pool-samples.log'),
      lines.join('\n') + '\n'
    )
  }
}

/**
 * An assessment of 300 added players, each with a long associations line,
 * on the phone app (E11): Add players' empty-field list scrolled top to
 * bottom and back while recorded, then an add timed from the field reading
 * empty to the list's first row drawn again, three times. It runs on a build
 * with one-tap adds and on one with switches, and the two are compared on
 * one phone.
 */
export default defineHarness({
  id: 'league/assessments/large-pool',
  title:
    'Add players with 300 added players scrolls its list and shows it again after an add, on a phone',
  kind: 'e2e',
  covers: [
    'src/app/assessments/PoolSearch.tsx',
    'src/app/components/SearchResultRow.tsx',
    'src/app/scoring/UndoTicker.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'gpu'],
          simulator: 'never'
        }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'added-list': addedList }
})
