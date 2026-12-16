import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import { menuLeft, menuSettled } from '../../../rigs/scoring/menuMotion'
import {
  boxOf,
  check,
  type Desk,
  gone,
  key,
  labelled,
  present,
  press,
  pressUncovered,
  shot,
  shown,
  styleOf,
  until,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * More and the outcome menus at a phone's width held upright (320, 390) and
 * on its side (844 × 390). More opens in the left half with no section
 * headings, its rows in 13-point bold; Put Batter on Base opens its child
 * beside it without moving it (in the right half upright, against its edge
 * on the side), and the focused First row is the green highlight. Escape
 * closes both. The Batter Out outcomes stay on screen in the same type, and
 * with the menus gone the field reaches the window's foot.
 */

const MORE = labelled('More scoring actions')
const FIRST = labelled('First')

async function halves(
  desk: Desk,
  width: number,
  height: number
): Promise<void> {
  await press(desk, 'More')
  await shown(desk, MORE)
  // Read once it has grown in, not while it grows.
  await menuSettled(desk.page, MORE)
  const parent = await boxOf(desk, MORE)
  const headings = (await desk.page.evaluate(
    `Array.from(document.querySelector(${scriptLiteral(MORE)}).querySelectorAll('div')).filter(n => ['Between pitches', "Didn't see it", 'This pitch'].includes(n.textContent == null ? '' : n.textContent)).length`
  )) as number
  const rowType = await styleOf(desk, labelled('Put Batter on Base'), [
    'fontSize',
    'fontWeight'
  ])
  await check(desk, `more-left-half-${width}`, async () => {
    expect(parent.right).at.most(width / 2)
    expect(headings).equals(0)
    expect(rowType).deep.equals({ fontSize: '13px', fontWeight: '700' })
  })
  await press(desk, 'Put Batter on Base')
  await shown(desk, labelled('Batter base'))
  await menuSettled(desk.page, labelled('Batter base'))
  // The keyboard's focus, moved with Tab until it reaches First.
  for (let n = 0; ; n++) {
    const focused = (await desk.page.evaluate(
      `document.activeElement == null ? null : document.activeElement.getAttribute('aria-label')`
    )) as string | null
    if (focused === 'First') break
    if (n === 30)
      throw new Error(`Tab never reached First; ${focused} has the focus`)
    await key(desk, 'tab')
  }
  await until(
    desk,
    `getComputedStyle(document.querySelector(${scriptLiteral(FIRST)})).backgroundImage !== 'none'`,
    5000
  )
  const after = await boxOf(desk, MORE)
  const child = await boxOf(desk, labelled('Batter base'))
  const focus = await styleOf(desk, FIRST, ['backgroundImage', 'color'])
  await check(desk, `child-beside-parent-${width}`, async () => {
    expect(after).deep.equals(parent)
    // In the right half on a phone held upright, docked against the
    // parent's edge on its side.
    expect(child.x).at.least(Math.min(width / 2, parent.right))
    expect(focus).deep.equals({
      backgroundImage:
        'linear-gradient(to right, rgb(29, 107, 66), rgb(22, 88, 53))',
      color: 'rgb(255, 255, 255)'
    })
    expect(child.bottom).at.most(height)
  })
  await shot(desk, `menus-more-${width}`)
  await key(desk, 'escape')
  await check(desk, `escape-closes-more-${width}`, async () => {
    // Once it has shrunk out and left the page.
    await menuLeft(desk.page, MORE)
    expect(await present(desk, MORE)).equals(false)
  })
  await press(desk, 'Swing in Play')
  await press(desk, 'Batter Out')
  await shown(desk, labelled('Ground Out'))
  await menuSettled(desk.page, labelled('Ground Out'))
  const outcomeType = await styleOf(desk, labelled('Ground Out'), [
    'fontSize',
    'fontWeight'
  ])
  const rows = await Promise.all(
    ['Ground Out', 'Ball Caught', 'Batter Interference'].map(
      async label => await boxOf(desk, labelled(label))
    )
  )
  await check(desk, `outcomes-on-screen-${width}`, async () => {
    expect(outcomeType).deep.equals({ fontSize: '13px', fontWeight: '700' })
    for (const row of rows) {
      expect(row.y).at.least(0)
      expect(row.bottom).at.most(height)
    }
  })
  await shot(desk, `menus-outcome-${width}`)
  // A tap outside the menus, on the backdrop round them.
  await pressUncovered(desk, labelled('Dismiss outcomes'))
  await gone(desk, labelled('Dismiss outcomes'))
  const geometry = (await desk.page.evaluate(
    `({ bottom: document.querySelector('canvas').getBoundingClientRect().bottom, height: window.innerHeight })`
  )) as { bottom: number; height: number }
  await check(desk, `field-to-foot-${width}`, async () => {
    expect(geometry.bottom).closeTo(geometry.height, 1)
  })
}

const at =
  (width: number) =>
  async (ctx: HarnessContext): Promise<void> => {
    const height = width === 844 ? 390 : 844
    await withGame(ctx, { size: { width, height } }, async desk => {
      await halves(desk, width, height)
    })
  }

export default defineHarness({
  id: 'scoring/more-menu/fixed-halves',
  title:
    'More and its child keep their halves, and the field reaches the foot, at phone widths',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'width-320': at(320),
    'width-390': at(390),
    'width-844': at(844)
  }
})
