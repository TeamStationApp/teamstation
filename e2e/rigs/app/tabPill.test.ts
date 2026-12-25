import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Image } from '../streaming/surfaces/regions'
import { tabWithPill } from './tabPill'

const WIDE = 100
const SCALE = 3
const tabs = [
  { name: 'Teams', box: { x: 4, y: 10, width: 30, height: 20 } },
  { name: 'People', box: { x: 34, y: 10, width: 30, height: 20 } },
  // Past the screen's edge: never read.
  { name: 'Orgs', box: { x: 90, y: 10, width: 30, height: 20 } }
]

/** The pill reaches this far over the tabs beside its own, as on a phone. */
const REACH = 4

/** A light screen, with a pill of `shade` behind the tab named. */
function screen(pill?: string, shade = 120): Image {
  const width = WIDE * SCALE
  const height = 40 * SCALE
  const data = new Uint8Array(width * height * 4).fill(245)
  const box = tabs.find(tab => tab.name === pill)?.box
  if (box != null)
    for (let y = box.y * SCALE; y < (box.y + box.height) * SCALE; y++)
      data.fill(
        shade,
        (y * width + (box.x - REACH) * SCALE) * 4,
        (y * width + (box.x + box.width + REACH) * SCALE) * 4
      )
  return { width, height, data }
}

describe('the tab strip’s pill in a screenshot', function () {
  it('names the tab it is behind', function () {
    expect(tabWithPill(screen('Teams'), tabs, WIDE)).equals('Teams')
    expect(tabWithPill(screen('People'), tabs, WIDE)).equals('People')
  })

  it('names none when no pill is drawn, or only a shimmer', function () {
    expect(tabWithPill(screen(), tabs, WIDE)).equals(undefined)
    expect(tabWithPill(screen('Teams', 230), tabs, WIDE)).equals(undefined)
  })

  it('names none with one tab to look at', function () {
    expect(tabWithPill(screen('Teams'), [tabs[0], tabs[2]], WIDE)).equals(
      undefined
    )
  })
})
