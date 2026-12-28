import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { settledScript } from '../../../rigs/scoring/port/controls-and-layout-a'
import { dismissOutcomes, dragTrajectory, GROUND } from './doublePlayScenarios'
import { openScoringField, type ScoringField, WALK } from './runnerField'

/**
 * The Double Play submenu and the runners' pop-ups in windows of different
 * sizes, with the bases loaded, when both are at their largest: nine rows in
 * the submenu, and a pop-up over second and one beside third at once.
 */

interface Size {
  width: number
  height: number
}
interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}

const LOADED = [...WALK, ...WALK, ...WALK]
const ROWS = [...GROUND, '1-2-3', '5-4', 'Caught out']

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const whole = ({ x, y }: Point): Point => ({
  x: Math.round(x),
  y: Math.round(y)
})
const middle = (box: Box): Point =>
  whole({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

interface MenuNow {
  /** The list's place on screen: what is past its ends is cut off. */
  list: Box
  top: number
  /** How far it scrolls. */
  room: number
  touch: string
  rows: Array<{ label: string; box: Box; whole: boolean; lit: boolean }>
}

/** The Double Play submenu as it stands, or null while it is not open. */
async function submenu(field: ScoringField): Promise<MenuNow | null> {
  return (await field.page!.evaluate(`(() => {
    const box = r => ({ x: r.x, y: r.y, width: r.width, height: r.height })
    const row = document.querySelector('[aria-label="Caught out"]')
    if (row == null) return null
    const list = row.closest('[role="menu"]').firstElementChild
    const clip = list.getBoundingClientRect()
    return {
      list: box(clip),
      top: list.scrollTop,
      room: list.scrollHeight - list.clientHeight,
      touch: getComputedStyle(list).touchAction,
      rows: [...list.querySelectorAll('[data-outcome]')].map(node => {
        const r = node.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return {
          label: node.getAttribute('aria-label'),
          box: box(r),
          whole: r.top >= clip.top - 1 && r.bottom <= clip.bottom + 1 && r.top >= 0 && r.bottom <= innerHeight && hit != null && node.contains(hit),
          lit: getComputedStyle(node).backgroundImage !== 'none'
        }
      })
    }
  })()`)) as MenuNow | null
}

/** Brings a menu's row into its list, where a short window cuts it off. */
async function reveal(field: ScoringField, label: string): Promise<void> {
  await field.page!.evaluate(
    `document.querySelector('[aria-label="${label}"]').scrollIntoView({ block: 'nearest' })`
  )
}

async function openMenu(field: ScoringField): Promise<MenuNow> {
  await field.tap('Swing in Play')
  await field.shown('Single')
  await reveal(field, 'Double Play')
  await field.tap('Double Play')
  await field.page!.waitForFunction(settledScript('[aria-label="6-4-3"]'))
  const menu = await submenu(field)
  expect(menu, 'the Double Play submenu').not.equals(null)
  return menu!
}

const rowOf = (menu: MenuNow, label: string): MenuNow['rows'][number] => {
  const row = menu.rows.find(found => found.label === label)
  if (row == null) throw new Error(`No ${label} in the submenu`)
  return row
}

const undoes = async (field: ScoringField): Promise<string[]> =>
  await field.labels(/^Undo (?!.*Nothing)/)

/** Waits for `label` to have been chosen, then takes it back. */
async function chosen(field: ScoringField, label: string): Promise<void> {
  const undo =
    label === 'Caught out'
      ? 'Undo Double Play: caught out'
      : `Undo Double Play ${label}`
  await eventually(async () => {
    expect(await undoes(field), 'what Undo takes back').deep.equals([undo])
  }, 10000)
  await field.tap(undo)
  await field.shown('Ball')
}

/** Holds the pointer still until the submenu's list stops, `at` its place. */
async function scrolledTo(
  field: ScoringField,
  at: (menu: MenuNow) => number
): Promise<MenuNow> {
  let menu!: MenuNow
  await eventually(async () => {
    menu = (await submenu(field))!
    expect(menu.top, 'how far the list has scrolled').closeTo(at(menu), 1)
  }, 15000)
  return menu
}

async function menuIn(ctx: HarnessContext, size: Size): Promise<void> {
  const field = await openScoringField(ctx, LOADED, size)
  const { m } = field
  const log: Record<string, unknown> = {}
  const keep = (name: string, value: unknown): void => {
    log[name] = value
    writeFileSync(ctx.artifact('menu.json'), JSON.stringify(log, null, 1))
  }
  const shot = async (name: string): Promise<void> => {
    await m.takeScreenshot({ path: ctx.artifact(`${name}.png`) })
  }

  const before = await undoes(field)
  const opened = await openMenu(field)
  const scrolls = opened.room >= 1
  keep('opened', opened)
  keep('page', {
    inner: await field.page!.evaluate('[innerWidth, innerHeight]'),
    screen: await field.page!.evaluate('[screen.width, screen.height]')
  })
  await shot('opened')
  expect(opened.rows.map(row => row.label)).deep.equals(ROWS)
  expect(opened.touch, 'touch-action').equals(scrolls ? 'pan-y' : 'none')
  expect(rowOf(opened, 'Caught out').whole, 'Caught out whole').equals(!scrolls)

  // A finger swipes the list up by most of its height, as often as its rows
  // past the end need.
  const { list } = opened
  const x = Math.round(list.x + list.width / 2)
  const swipes = Math.max(1, Math.ceil(opened.room / (list.height * 0.5)))
  for (let swipe = 0; swipe < swipes; swipe++) {
    await m.pointerDown({
      x,
      y: Math.round(list.y + list.height * 0.85),
      pointerType: 'touch'
    })
    await m.pointerMove({
      x,
      y: Math.round(list.y + list.height * 0.15),
      steps: 20
    })
    await pause(150)
    await m.pointerUp()
    await pause(600)
  }
  const swiped = await submenu(field)
  keep('swiped', { menu: swiped, undo: await undoes(field) })
  await shot('swiped')
  expect(await undoes(field), 'what Undo takes back').deep.equals(before)
  expect(swiped, 'the submenu after the swipe').not.equals(null)
  expect(swiped!.top, 'scrolled by the finger').closeTo(opened.room, 1)
  const last = rowOf(swiped!, 'Caught out')
  expect(last.whole, 'Caught out whole after the swipe').equals(true)
  await m.tapOnPoint({
    point: `${middle(last.box).x},${middle(last.box).y}`
  })
  await chosen(field, 'Caught out')

  if (scrolls) {
    // The wheel turns at the middle of the window, which only the short
    // window's list lies under.
    const again = await openMenu(field)
    const over =
      size.width / 2 >= again.list.x &&
      size.width / 2 <= again.list.x + again.list.width &&
      size.height / 2 >= again.list.y &&
      size.height / 2 <= again.list.y + again.list.height
    expect(over, 'the list under the wheel').equals(size === SHORT)
    if (over) {
      await m.scroll({ direction: 'down' })
      keep('wheel', await scrolledTo(field, menu => menu.room))
    }
    await dismissOutcomes(field)
  }

  // One drag, from the button to the row it lets go on.
  const page = field.page!
  const centre = async (css: string): Promise<Point> => {
    await page.waitForFunction(settledScript(css))
    return whole(
      (await page.evaluate(
        `(() => { const r = document.querySelector('${css}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`
      )) as Point
    )
  }
  const button = await centre('[aria-label="Swing in Play"]')
  await m.pointerDown(button)
  let target: string
  try {
    await m.pointerMove({ x: button.x, y: button.y - 40, steps: 6 })
    await field.shown('Single')
    await m.pointerMove({
      ...(await centre('[aria-label="Double Play"]')),
      steps: 12
    })
    await field.shown('Caught out')
    await page.waitForFunction(settledScript('[aria-label="6-4-3"]'))
    const held = (await submenu(field))!
    keep('held', held)
    const over = Math.round(held.list.x + held.list.width / 2)
    const foot = Math.round(held.list.y + held.list.height - 20)
    const head = Math.round(held.list.y + 20)
    // Across first, at the height of the row that opened it.
    await m.pointerMove({ x: over, y: foot, steps: 12 })
    if (scrolls) {
      keep('foot', await scrolledTo(field, menu => menu.room))
      await shot('held-at-the-foot')
      await m.pointerMove({ x: over, y: head, steps: 12 })
      keep('head', await scrolledTo(field, () => 0))
      await m.pointerMove({ x: over, y: foot, steps: 12 })
      await scrolledTo(field, menu => menu.room)
    }
    await pause(200)
    const lit = (await submenu(field))!
    keep('lit', lit)
    const under = lit.rows.filter(
      ({ box }) => foot > box.y && foot < box.y + box.height
    )
    expect(
      lit.rows.filter(row => row.lit).map(row => row.label),
      'the lit row'
    ).deep.equals(under.map(row => row.label))
    target = under[0].label
    expect(target, 'the row at the foot').equals(lit.rows.at(-1)!.label)
  } finally {
    await m.pointerUp()
  }
  await ctx.checkpoint('dropped', {
    readBack: async () => {
      await chosen(field, target)
    }
  })
}

interface PopUps {
  window: Size
  groups: Array<{
    label: string
    buttons: Array<{ label: string; box: Box; reached: boolean }>
  }>
}

/** Every runner's pop-up as it stands, and whether a tap reaches each button. */
async function popUps(field: ScoringField): Promise<PopUps> {
  return (await field.page!.evaluate(`(() => {
    const shown = node => node.closest('[aria-hidden="true"]') == null
    const label = node => node.getAttribute('aria-label')
    return {
      window: { width: innerWidth, height: innerHeight },
      groups: [...document.querySelectorAll('[aria-label*=" decision for "]')].filter(shown).map(group => ({
        label: label(group),
        buttons: [...group.querySelectorAll('[aria-label]')].filter(node => /^(Safe|Out|Back)( |$)/.test(label(node))).map(node => {
          const r = node.getBoundingClientRect()
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return { label: label(node), box: { x: r.x, y: r.y, width: r.width, height: r.height }, reached: hit != null && node.contains(hit) }
        })
      }))
    }
  })()`)) as PopUps
}

/** The room between two boxes, negative where they overlap. */
function between(a: Box, b: Box): number {
  return Math.max(
    a.x - b.x - b.width,
    b.x - a.x - a.width,
    a.y - b.y - b.height,
    b.y - a.y - a.height
  )
}

async function popUpsIn(ctx: HarnessContext, size: Size): Promise<void> {
  const field = await openScoringField(ctx, LOADED, size)
  await openMenu(field)
  await reveal(field, '1-2-3')
  await field.tap('1-2-3')
  await dragTrajectory(field)
  await field.shown(/^Safe /, 60000)
  const still = async (): Promise<PopUps> => {
    let was = await popUps(field)
    await eventually(async () => {
      await pause(300)
      const now = await popUps(field)
      const same = JSON.stringify(now) === JSON.stringify(was)
      was = now
      expect(same, 'the pop-ups at rest').equals(true)
    }, 15000)
    return was
  }
  const both = await still()
  await field.m.takeScreenshot({ path: ctx.artifact('pop-ups.png') })
  writeFileSync(ctx.artifact('pop-ups.json'), JSON.stringify(both, null, 1))
  expect(both.groups.length, 'pop-ups at once').equals(2)
  const gaps = both.groups[0].buttons.flatMap(a =>
    both.groups[1].buttons.map(b => ({
      between: `${a.label}, ${b.label}`,
      gap: between(a.box, b.box)
    }))
  )
  for (const { between: pair, gap } of gaps) expect(gap, pair).at.least(7.99)
  for (const { buttons } of both.groups)
    for (const { label, box, reached } of buttons) {
      expect(reached, `${label} under a tap`).equals(true)
      expect(box.x, label).at.least(0)
      expect(box.y, label).at.least(0)
      expect(box.x + box.width, label).at.most(both.window.width)
      expect(box.y + box.height, label).at.most(both.window.height)
    }
  // The row stands over second, the column beside third.
  const row = both.groups.find(
    ({ buttons }) => Math.abs(buttons[0].box.y - buttons[1].box.y) < 1
  )
  expect(row, 'the pop-up over second').not.equals(undefined)
  const column = both.groups.find(group => group !== row)!
  await field.tap(
    row!.buttons.find(({ label }) => label.startsWith('Safe'))!.label
  )
  await eventually(async () => {
    expect((await popUps(field)).groups.length).equals(1)
  })
  const after = await still()
  await field.m.takeScreenshot({ path: ctx.artifact('answered.png') })
  writeFileSync(ctx.artifact('answered.json'), JSON.stringify(after, null, 1))
  await ctx.checkpoint('answered', {
    readBack: async () => {
      const places = (group: PopUps['groups'][number]): Box[] =>
        group.buttons.map(({ box }) => box)
      expect(places(after.groups[0]), "third's place").deep.equals(
        places(column)
      )
    }
  })
}

/** The smallest phones' pages, where the submenu is cut off, and one it fits. */
const NARROW: Size[] = [
  { width: 320, height: 568 },
  { width: 375, height: 553 },
  { width: 390, height: 664 }
]
/** A short window on a large screen: a phone held sideways asks to be turned. */
const SHORT: Size = { width: 667, height: 375 }

const named = ({ width, height }: Size): string => `${width}x${height}`

export default defineHarness({
  id: 'scoring/runners/window-sizes',
  title:
    'The Double Play submenu scrolls, and the pop-ups stand clear, in a small window',
  kind: 'e2e',
  covers: [
    'src/app/scoring/OutcomePicker*.tsx',
    'src/app/scoring/ScoringMenuPanel.tsx',
    'src/app/scoring/useEdgeScroll.ts',
    'src/app/scoring/menuEdgeScroll.ts',
    'src/app/scoring/runnerControlLayout.ts',
    'src/app/scoring/doublePlay.ts'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: Object.fromEntries([
    ...[...NARROW, SHORT].map(size => [
      `menu-${named(size)}`,
      async (ctx: HarnessContext) => {
        await menuIn(ctx, size)
      }
    ]),
    ...NARROW.map(size => [
      `pop-ups-${named(size)}`,
      async (ctx: HarnessContext) => {
        await popUpsIn(ctx, size)
      }
    ])
  ])
})
