import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  anchored,
  AT_REST,
  cardOffset,
  glassCarried,
  glassFloor,
  glassGrowth,
  inStep,
  leading,
  pillsOffset,
  rowAnchored,
  scrolled,
  spacerFor
} from './pinnedHead'

/** How far the page scrolls before the pills meet the header. */
const PIN_AT = 120

describe('the pinned head', function () {
  describe('scrolling', function () {
    it('keeps the head in step on a plain scroll from the top', function () {
      let head = AT_REST
      for (const y of [40, 90, 200, 600]) {
        head = scrolled(head, y)
        expect(head).deep.equals({ y, collapse: y })
        expect(inStep(head)).equals(true)
      }
    })

    it('brings the card back only as the page returns to it', function () {
      const down = scrolled(scrolled(AT_REST, 400), 100)
      expect(down).deep.equals({ y: 100, collapse: 100 })
    })

    it('holds the head out of step until the page drops below it', function () {
      // Anchored: the content jumped 500 and the head did not move.
      const held = { y: 500, collapse: 0 }
      expect(inStep(held)).equals(false)
      // Down shows what is above, and the head stays put.
      expect(scrolled(held, 200)).deep.equals({ y: 200, collapse: 0 })
      // Up takes the head with it, exactly as far as the content moved.
      expect(scrolled(held, 560)).deep.equals({ y: 560, collapse: 60 })
    })

    it('follows the page back to the top once it is below the head', function () {
      const pinnedHigh = { y: 900, collapse: 300 }
      expect(scrolled(pinnedHigh, 250)).deep.equals({ y: 250, collapse: 250 })
      expect(scrolled(pinnedHigh, 0)).deep.equals({ y: 0, collapse: 0 })
    })

    it('leads the page to where it goes next, and not once it is there', function () {
      const pinned = { y: 900, collapse: 900 }
      expect(leading(pinned, undefined)).equals(pinned)
      expect(leading(pinned, 700)).deep.equals(scrolled(pinned, 700))
      const there = scrolled(pinned, 700)
      expect(leading(there, 700)).deep.equals(there)
    })

    it('treats a bounce above the top as the top', function () {
      expect(scrolled(AT_REST, -40)).deep.equals({ y: -40, collapse: 0 })
      expect(scrolled({ y: -40, collapse: 0 }, 0)).deep.equals({
        y: 0,
        collapse: 0
      })
    })
  })

  describe('offsets', function () {
    it('draws everything where the page puts it at rest', function () {
      expect(cardOffset(AT_REST)).equals(0)
      expect(pillsOffset(AT_REST, PIN_AT)).equals(0)
    })

    it('leaves the card in the flow in step, and pins the pills past pinAt', function () {
      const below = { y: 80, collapse: 80 }
      expect(cardOffset(below)).equals(0)
      expect(pillsOffset(below, PIN_AT)).equals(0)
      const past = { y: 700, collapse: 700 }
      expect(cardOffset(past)).equals(0)
      expect(pillsOffset(past, PIN_AT)).equals(700 - PIN_AT)
    })

    it('holds both still out of step', function () {
      const held = { y: 500, collapse: 30 }
      expect(cardOffset(held)).equals(470)
      expect(pillsOffset(held, PIN_AT)).equals(470)
      // Pinned and held: the pills stay at the header, the card above it.
      const pinnedHeld = { y: 900, collapse: 200 }
      expect(pillsOffset(pinnedHeld, PIN_AT)).equals(900 - PIN_AT)
      expect(cardOffset(pinnedHeld)).equals(700)
    })

    it('never draws the card above where the page puts it', function () {
      expect(cardOffset({ y: -40, collapse: 0 })).equals(0)
    })
  })

  describe('anchoring a tab', function () {
    it('from rest, scrolls only the content, the card held where it was', function () {
      expect(anchored(AT_REST, 640, PIN_AT)).deep.equals({
        y: 640,
        collapse: 0
      })
      expect(anchored(AT_REST, 0, PIN_AT)).deep.equals(AT_REST)
    })

    it('keeps a part-collapsed card exactly where it is', function () {
      const part = { y: 60, collapse: 60 }
      const next = anchored(part, 640, PIN_AT)
      expect(next).deep.equals({ y: 700, collapse: 60 })
      // The card's top on screen is columnTop - collapse: unchanged.
      expect(next.collapse).equals(part.collapse)
    })

    it('keeps pinned pills pinned', function () {
      const pinned = { y: PIN_AT, collapse: PIN_AT }
      expect(anchored(pinned, 640, PIN_AT)).deep.equals({
        y: 640 + PIN_AT,
        collapse: PIN_AT
      })
      expect(anchored(pinned, 0, PIN_AT)).deep.equals(pinned)
    })

    it('never brings a card that has gone under the header back out', function () {
      const gone = { y: 2000, collapse: 2000 }
      const toTop = anchored(gone, 0, PIN_AT)
      expect(toTop).deep.equals({ y: PIN_AT, collapse: PIN_AT })
      const toRow = anchored(gone, 640, PIN_AT)
      expect(toRow).deep.equals({ y: 640 + PIN_AT, collapse: 640 + PIN_AT })
      for (const head of [toTop, toRow]) {
        expect(head.collapse).to.be.at.least(PIN_AT)
        expect(pillsOffset(head, PIN_AT)).equals(head.y - PIN_AT)
      }
    })

    it('anchors a row no further than the page goes without room after it', function () {
      // 3000 of content and its margin in an 800 viewport: the page ends at
      // 2200, so a row at 640 anchors as usual and one at 2500 stops there.
      expect(rowAnchored(AT_REST, 640, PIN_AT, 3000, 800)).deep.equals(
        anchored(AT_REST, 640, PIN_AT)
      )
      expect(rowAnchored(AT_REST, 2500, PIN_AT, 3000, 800)).deep.equals({
        y: 2200,
        collapse: 0
      })
      // Pinned pills stay pinned on the way, and a page shorter than its
      // viewport does not move at all.
      const pinned = { y: PIN_AT, collapse: PIN_AT }
      expect(rowAnchored(pinned, 2500, PIN_AT, 3000, 800)).deep.equals({
        y: 2200,
        collapse: PIN_AT
      })
      expect(rowAnchored(AT_REST, 300, PIN_AT, 600, 800)).deep.equals(AT_REST)
    })

    it('lets the page be dragged up from the anchor until the pills pin', function () {
      // From the anchor the page has `rowOffset + pinAt` to travel; once it
      // has, the pills are pinned and the anchored row is right under them.
      const anchor = anchored(AT_REST, 640, PIN_AT)
      const pinned = scrolled(anchor, 640 + PIN_AT)
      expect(pinned).deep.equals({ y: 640 + PIN_AT, collapse: PIN_AT })
      expect(pillsOffset(pinned, PIN_AT)).equals(640)
    })
  })

  describe('room after the content', function () {
    it('is nothing when the content is long enough', function () {
      expect(spacerFor(760, 3000, 844)).equals(0)
      expect(spacerFor(760, 760 + 844, 844)).equals(0)
    })

    it('is exactly the shortfall otherwise', function () {
      expect(spacerFor(760, 1200, 844)).equals(760 + 844 - 1200)
      expect(spacerFor(PIN_AT, 300, 844)).equals(PIN_AT + 844 - 300)
    })
  })

  describe('the glass the pills carry', function () {
    const BAND = 60
    const at = (y: number): { reach: number; progress: number } =>
      glassGrowth({ y, collapse: y }, PIN_AT, BAND)

    it('is the header’s alone at rest', function () {
      expect(glassGrowth(AT_REST, PIN_AT, BAND)).deep.equals({
        reach: PIN_AT,
        progress: 0
      })
    })

    it('starts to grow a band-height before the pin', function () {
      expect(at(PIN_AT - BAND)).deep.equals({ reach: BAND, progress: 0 })
      expect(at(PIN_AT - BAND + 6).progress).closeTo(0.1, 1e-9)
    })

    it('follows the scroll 1:1, halfway at half the band', function () {
      expect(at(PIN_AT - BAND / 2)).deep.equals({
        reach: BAND / 2,
        progress: 0.5
      })
    })

    it('reaches the band’s lower edge as it pins, and stays there', function () {
      expect(at(PIN_AT)).deep.equals({ reach: 0, progress: 1 })
      expect(at(PIN_AT + 400)).deep.equals({ reach: 0, progress: 1 })
    })

    it('follows the head, not the scroll, where a tab has parted them', function () {
      // Anchored at a row: the page has scrolled on, the head has not.
      expect(
        glassGrowth({ y: 700, collapse: PIN_AT - BAND / 2 }, PIN_AT, BAND)
      ).deep.equals({ reach: BAND / 2, progress: 0.5 })
    })

    it('reads the scroll where the head never parts (a sticky section)', function () {
      const sticky = (y: number): { reach: number; progress: number } =>
        glassGrowth({ y, collapse: PIN_AT }, PIN_AT, BAND)
      expect(sticky(0)).deep.equals({ reach: PIN_AT, progress: 0 })
      expect(sticky(40)).deep.equals({ reach: PIN_AT - 40, progress: 0 })
      expect(sticky(PIN_AT - BAND / 2).progress).equals(0.5)
      expect(sticky(PIN_AT + 10)).deep.equals({ reach: 0, progress: 1 })
    })

    it('grows over the travel it has when it starts nearer than its height', function () {
      const near = (y: number): { reach: number; progress: number } =>
        glassGrowth({ y, collapse: y }, 20, BAND)
      expect(near(0)).deep.equals({ reach: 20, progress: 0 })
      expect(near(10)).deep.equals({ reach: 10, progress: 0.5 })
      expect(near(20)).deep.equals({ reach: 0, progress: 1 })
    })

    it('holds the pane still further out than three band-heights', function () {
      const far = 400
      const head = (y: number): { reach: number; progress: number } =>
        glassGrowth({ y, collapse: y }, far, BAND)
      expect(head(0)).deep.equals({ reach: 3 * BAND, progress: 0 })
      expect(head(100)).deep.equals({ reach: 3 * BAND, progress: 0 })
      expect(head(far - 3 * BAND)).deep.equals({ reach: 3 * BAND, progress: 0 })
      expect(head(far - 2 * BAND)).deep.equals({ reach: 2 * BAND, progress: 0 })
    })

    it('carries the glass from a band-height before the pane grows', function () {
      const carried = (y: number): boolean =>
        glassCarried({ y, collapse: y }, PIN_AT, BAND)
      expect(carried(0)).equals(false)
      expect(carried(PIN_AT - 2 * BAND)).equals(false)
      expect(carried(PIN_AT - 2 * BAND + 1)).equals(true)
      // There the pane has not grown: the header's height, over the header.
      expect(at(PIN_AT - 2 * BAND + 1).progress).equals(0)
      expect(carried(PIN_AT)).equals(true)
      expect(carried(PIN_AT + 400)).equals(true)
      expect(glassCarried(AT_REST, 0, BAND)).equals(false)
      expect(glassCarried({ y: 50, collapse: 50 }, PIN_AT, 0)).equals(false)
    })

    it('keeps the band’s page from where the pane ends to the band’s foot', function () {
      expect(glassFloor(at(0), BAND)).equals(0)
      expect(glassFloor(at(PIN_AT - BAND), BAND)).equals(0)
      // A quarter band from the pin: the pane ends half a band into it.
      expect(glassFloor(at(PIN_AT - BAND / 4), BAND)).equals(BAND / 2)
      expect(glassFloor(at(PIN_AT), BAND)).equals(BAND)
      // A held band (a tab selected) the same way, by the head.
      expect(
        glassFloor(
          glassGrowth({ y: 700, collapse: PIN_AT - BAND / 4 }, PIN_AT, BAND),
          BAND
        )
      ).equals(BAND / 2)
    })

    it('never grows with no travel at all', function () {
      expect(glassGrowth(AT_REST, 0, BAND)).deep.equals({
        reach: 0,
        progress: 0
      })
      expect(glassGrowth({ y: 50, collapse: 50 }, 0, BAND).progress).equals(0)
    })
  })
})
