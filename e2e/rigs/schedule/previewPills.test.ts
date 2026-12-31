import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { Bounds, HierarchyNode } from '../people/pinnedHeadLogic'
import { type PreviewPhone, previewPillsShow } from './previewPills'

const WIDE = 400
const HIGH = 300
const NO_WAIT = { openMs: 20, everyMs: 1, settleMs: 0 }

/** A strip of the preview: its tabs, and which of them is chosen. */
interface Strip {
  tabs: string[]
  chosen: string
  y: number
}

/** Where a strip's tab stands. */
const boxOf = ({ y }: Strip, index: number): Bounds => ({
  x: 4 + index * 90,
  y,
  width: 90,
  height: 40
})

/**
 * A phone on a preview, over the app's bottom bar, that turns to the page
 * tapped. Each strip draws its pill, unless it is `bare` once so many pages
 * were turned to.
 */
function preview({
  options = true,
  bare = () => false
}: {
  options?: boolean
  bare?: (strip: Strip, turns: number) => boolean
} = {}): PreviewPhone {
  let page = 'All Events'
  let turns = 0
  const strips = (): Strip[] => [
    {
      tabs: ['All Events', 'Games', 'Practices', 'Fairness'],
      chosen: page,
      y: 10
    },
    page !== 'Fairness'
      ? {
          tabs: ['All divisions', 'Majors', 'Minors'],
          chosen: 'All divisions',
          y: 60
        }
      : { tabs: ['Majors', 'Minors'], chosen: 'Majors', y: 60 },
    ...(options
      ? [
          {
            tabs: ['Option 1 · Recommended', 'Option 2'],
            chosen: 'Option 1 · Recommended',
            y: 110
          }
        ]
      : [])
  ]
  const children = (): HierarchyNode[] => [
    { text: 'Games', bounds: { x: 100, y: 250, width: 60, height: 40 } },
    ...strips().flatMap(strip =>
      strip.tabs.map((text, index) => ({ text, bounds: boxOf(strip, index) }))
    )
  ]
  return {
    hierarchy: async () => ({ children: children() }),
    platformInfo: async () => ({ platform: 'ios', screenWidth: WIDE }),
    takeScreenshot: async file => {
      const png = new PNG({ width: WIDE, height: HIGH })
      png.data.fill(245)
      for (const strip of strips()) {
        if (bare(strip, turns)) continue
        const { x, y, width, height } = boxOf(
          strip,
          strip.tabs.indexOf(strip.chosen)
        )
        for (let row = y; row < y + height; row++)
          png.data.fill(120, (row * WIDE + x) * 4, (row * WIDE + x + width) * 4)
      }
      writeFileSync(file, PNG.sync.write(png))
    },
    tapOnPoint: async ({ point }) => {
      const [x, y] = point.split(',').map(Number)
      const [pages] = strips()
      const tapped = pages.tabs.find((_, index) => {
        const box = boxOf(pages, index)
        return (
          x > box.x &&
          x < box.x + box.width &&
          y > box.y &&
          y < box.y + box.height
        )
      })
      if (tapped == null) return
      page = tapped
      turns++
    }
  }
}

describe('the pills of a schedule preview', function () {
  let dir: string
  let kept: string[]
  beforeEach(function () {
    dir = mkdtempSync(path.join(tmpdir(), 'preview-pills-'))
    kept = []
  })
  afterEach(function () {
    rmSync(dir, { recursive: true })
  })

  /** What the reading says of a phone: nothing when every pill is there. */
  async function said(phone: PreviewPhone): Promise<string> {
    return await previewPillsShow(
      phone,
      ['Majors', 'Minors'],
      strip => {
        kept.push(strip)
        return path.join(dir, `${strip}.png`)
      },
      NO_WAIT
    ).then(
      () => '',
      (error: unknown) => String(error)
    )
  }

  it('reads every strip on each tab, and back on the first', async function () {
    expect(await said(preview())).equals('')
    expect(kept).deep.equals([
      'opened-pages',
      'opened-divisions',
      'opened-options',
      'games-pages',
      'games-divisions',
      'games-options',
      'practices-pages',
      'practices-divisions',
      'practices-options',
      'fairness-pages',
      'fairness-divisions',
      'back-pages',
      'back-divisions',
      'back-options'
    ])
  })

  it('asks for no options of a preview that has one', async function () {
    expect(await said(preview({ options: false }))).equals('')
    expect(kept.filter(strip => strip.endsWith('options'))).deep.equals([])
  })

  it('names the strip that opens with no pill', async function () {
    const phone = preview({ bare: ({ y }) => y === 10 })
    expect(await said(phone)).contains('opened-pages: the tab with the pill')
  })

  it('names the filters that lose theirs once the page is turned', async function () {
    expect(
      await said(preview({ bare: ({ y }, turns) => y === 60 && turns === 3 }))
    ).contains('fairness-divisions: the tab with the pill')
    expect(
      await said(preview({ bare: ({ y }, turns) => y === 60 && turns === 4 }))
    ).contains('back-divisions: the tab with the pill')
  })

  it('says so when the preview’s own tabs go', async function () {
    const phone = preview()
    let reads = 0
    const { hierarchy } = phone
    // Gone after the strips of the first page were read.
    phone.hierarchy = async () =>
      ++reads > 7 ? { children: [] } : await hierarchy()
    expect(await said(phone)).contains('the preview has no Games tab')
  })
})
