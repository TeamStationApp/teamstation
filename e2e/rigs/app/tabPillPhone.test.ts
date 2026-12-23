import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { HierarchyNode } from '../people/pinnedHeadLogic'
import {
  pillBehind,
  type PillPhone,
  stripShows,
  stripTabs
} from './tabPillPhone'

const node = (text: string, x: number, y: number): HierarchyNode => ({
  text,
  bounds: { x, y, width: 30, height: 20 }
})

/** A page's strip above the bottom bar, which has a Videos of its own. */
const nodes = [
  node('Videos', 40, 80),
  node('Videos', 4, 10),
  node('Schedule', 34, 10),
  // Under the strip: a heading named as a tab is.
  node('Team', 4, 40)
]
const NAMES = ['Videos', 'Schedule', 'Team', 'Orgs']

/** A phone 100 points wide, its pill behind the tab at `pillX`. */
function phone(pillX: number | undefined, screenWidth?: number): PillPhone {
  return {
    hierarchy: async () => ({
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      children: nodes
    }),
    platformInfo: async () => {
      if (screenWidth == null) throw new Error('not on this driver')
      return { screenWidth }
    },
    takeScreenshot: async (file: string) => {
      const png = new PNG({ width: 300, height: 300 })
      png.data.fill(245)
      if (pillX != null)
        for (let y = 30; y < 90; y++)
          png.data.fill(
            120,
            (y * 300 + pillX * 3) * 4,
            (y * 300 + (pillX + 30) * 3) * 4
          )
      writeFileSync(file, PNG.sync.write(png))
    }
  }
}

describe('a phone’s tab strip', function () {
  let dir: string
  beforeEach(function () {
    dir = mkdtempSync(path.join(tmpdir(), 'tab-pill-'))
  })
  afterEach(function () {
    rmSync(dir, { recursive: true })
  })

  it('takes the tabs on its own row, not the bottom bar’s', function () {
    expect(stripTabs(nodes, NAMES)).deep.equals([
      { name: 'Videos', box: { x: 4, y: 10, width: 30, height: 20 } },
      { name: 'Schedule', box: { x: 34, y: 10, width: 30, height: 20 } }
    ])
  })

  it('takes the tab on the row, not a badge of its name above it', function () {
    const page = [...nodes, node('Team', 60, 2), node('Team', 64, 10)]
    expect(stripTabs(page, ['Videos', 'Schedule', 'Team'])[2]).deep.equals({
      name: 'Team',
      box: { x: 64, y: 10, width: 30, height: 20 }
    })
  })

  it('waits for the page’s own strip, past one that has only the bar’s names', async function () {
    const wait = { openMs: 1000, everyMs: 1, settleMs: 0 }
    const row = (names: string[]): HierarchyNode => ({
      children: names.map((name, i) => node(name, i * 30, 10))
    })
    const screens = [
      row(['Videos', 'Schedule']),
      row(['Videos', 'Schedule', 'Team'])
    ]
    let asked = 0
    const opening = {
      hierarchy: async () => screens[Math.min(asked++, screens.length - 1)]
    }
    await stripShows(opening, ['Videos', 'Schedule', 'Team'], wait)
    expect(asked).equals(2)
  })

  it('says the page did not open when its strip never comes', async function () {
    const home = { hierarchy: async () => node('Videos', 4, 10) }
    let said = ''
    await stripShows(home, NAMES, { openMs: 5, everyMs: 1, settleMs: 0 }).catch(
      (error: unknown) => {
        said = String(error)
      }
    )
    expect(said).contains('the page did not open')
  })

  it('names the tab its pill is behind, from the screenshot it keeps', async function () {
    const file = path.join(dir, 'strip.png')
    expect(await pillBehind(phone(34, 100), NAMES, file)).equals('Schedule')
    expect(await pillBehind(phone(4), NAMES, file)).equals('Videos')
  })

  it('reads the screen again when a read is dropped', async function () {
    const steady = phone(34, 100)
    let reads = 0
    // Every other read is dropped, the first among them.
    const dropping: PillPhone = {
      ...steady,
      hierarchy: async () => {
        if (reads++ % 2 === 0) throw new Error('socket hang up')
        return await steady.hierarchy()
      }
    }
    const names = ['Videos', 'Schedule']
    await stripShows(dropping, names, { openMs: 0, everyMs: 1, settleMs: 0 })
    const file = path.join(dir, 'strip.png')
    expect(await pillBehind(dropping, names, file)).equals('Schedule')
    expect(reads).equals(4)
  })

  it('names none for a strip with no pill', async function () {
    expect(
      await pillBehind(phone(undefined), NAMES, path.join(dir, 'strip.png'))
    ).equals(undefined)
  })

  it('finds the pill of a small strip on Android, whose boxes are in pixels', async function () {
    const WIDE = 1080
    // 100 dp a tab, whose pill starts 4 dp inside it.
    const box = (index: number): HierarchyNode => ({
      text: ['Majors', 'Minors'][index],
      bounds: { x: 40 + index * 262, y: 20, width: 262, height: 116 }
    })
    const android = (chosen?: number): PillPhone => ({
      hierarchy: async () => ({ children: [box(0), box(1)] }),
      platformInfo: async () => ({ platform: 'android', screenWidth: WIDE }),
      takeScreenshot: async (file: string) => {
        const png = new PNG({ width: WIDE, height: 160 })
        png.data.fill(245)
        if (chosen != null) {
          const { x, width } = box(chosen).bounds!
          for (let y = 36; y < 120; y++)
            png.data.fill(
              120,
              (y * WIDE + x + 12) * 4,
              (y * WIDE + x + width - 12) * 4
            )
        }
        writeFileSync(file, PNG.sync.write(png))
      }
    })
    const file = path.join(dir, 'strip.png')
    const names = ['Majors', 'Minors']
    expect(await pillBehind(android(0), names, file)).equals('Majors')
    expect(await pillBehind(android(1), names, file)).equals('Minors')
    expect(await pillBehind(android(), names, file)).equals(undefined)
  })
})
