import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

import {
  type MenuAnchor,
  menuAnchor,
  topInScorer,
  useMenuAnchor
} from './scoringMenuAnchor'

describe('where a web scoring menu opens', function () {
  let screen: HTMLElement
  let deck: HTMLElement
  let trigger: HTMLElement
  let panel: HTMLElement
  let row: HTMLElement
  /** How far the scorer, and all that is in it, has been moved down. */
  let moved = 0

  const place = (
    node: HTMLElement,
    [x, y, width, height]: [number, number, number, number]
  ): void => {
    node.getBoundingClientRect = () =>
      new window.DOMRect(x, y + moved, width, height)
  }
  const child = (parent: HTMLElement): HTMLElement =>
    parent.appendChild(document.createElement('div'))

  beforeEach(() => {
    moved = 0
    screen = child(document.body)
    screen.dataset.testid = 'baseball-screen'
    place(screen, [0, 0, 393, 641])
    deck = child(screen)
    deck.dataset.testid = 'scoring-deck'
    place(deck, [8, 473, 377, 120])
    trigger = child(deck)
    place(trigger, [8, 473, 70, 56])
    panel = child(deck)
    place(panel, [8, 200, 180, 265])
    row = child(child(panel))
    Object.defineProperty(row, 'offsetTop', { value: 44.3 })
  })
  afterEach(() => {
    screen.remove()
  })

  it('counts from the scorer, whose move changes neither number', function () {
    for (moved of [0, 103, 119, -135, 0.37]) {
      const anchor = menuAnchor(trigger)!
      expect(anchor.bottom, String(moved)).closeTo(176, 1e-9)
      expect(anchor.height, String(moved)).closeTo(641, 1e-9)
      expect([anchor.deckLeft, anchor.deckRight]).deep.equals([8, 385])
      expect([anchor.triggerLeft, anchor.triggerRight]).deep.equals([8, 78])
    }
  })

  it('gives a row the same top in the scorer wherever both have moved', function () {
    for (moved of [0, 103, 119, -135, 0.37])
      expect(topInScorer(row), String(moved)).equals(244.3)
  })

  it('counts from the window without a scorer, and nowhere without a deck', function () {
    delete screen.dataset.testid
    expect(menuAnchor(trigger)).deep.include({
      bottom: window.innerHeight - 473 + 8,
      height: window.innerHeight
    })
    moved = 10
    expect(topInScorer(row)).equals(254.3)
    delete deck.dataset.testid
    expect(menuAnchor(trigger)).equals(undefined)
    expect(menuAnchor(null)).equals(undefined)
  })

  it('measures again on each resize while open, and not once closed', async function () {
    let anchor: MenuAnchor | undefined
    const button = { current: trigger }
    function Menu({ open }: { open: boolean }): null {
      anchor = useMenuAnchor(open, button)
      return null
    }
    const host = child(document.body)
    const root = createRoot(host)
    const render = async (open: boolean): Promise<void> => {
      await act(async () => {
        root.render(createElement(Menu, { open }))
      })
    }
    const resize = async (): Promise<void> => {
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    }
    try {
      await render(false)
      expect(anchor).equals(undefined)
      await render(true)
      expect(anchor?.bottom).equals(176)
      place(deck, [8, 400, 377, 120])
      await resize()
      expect(anchor?.bottom).equals(249)
      // The toolbar moves the scorer and the deck alike: nothing is new.
      const before = anchor
      for (moved of [103, -135, 0.37]) {
        await resize()
        expect(anchor, String(moved)).equals(before)
      }
      place(trigger, [9, 473, 70, 56])
      await resize()
      expect(anchor).deep.equals({
        ...before,
        triggerLeft: 9,
        triggerRight: 79
      })
      await render(false)
      await resize()
      expect(anchor).equals(undefined)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
})
