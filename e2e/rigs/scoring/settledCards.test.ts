import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { WebSession } from '../../core/spec'
import { stubGlobal } from './port/stubGlobal'
import { cardsOffPlace, settled } from './settledCards'

/** A page of three cards, the second's moving view styled `style`. */
const show = (style: string): void => {
  document.body.innerHTML = `<div style="transform: matrix(1, 0, 0, 1, 0, 40)">
    <div style="position: relative"><i data-card>Judge</i></div>
    <div style="position: relative; ${style}"><p><i data-card>Ohtani</i></p></div>
    <div style="position: absolute; left: 8px"><i data-card>Betts</i></div>
  </div>`
}
const page = {
  evaluate: async (fn: (css: string) => string[], css: string) => fn(css)
} as unknown as WebSession['page']

describe('cards at rest', function () {
  let restore: Array<() => void> = []
  beforeEach(function () {
    const { window } = new JSDOM('')
    restore = [
      stubGlobal('document', window.document),
      stubGlobal('getComputedStyle', window.getComputedStyle.bind(window))
    ]
  })
  afterEach(function () {
    for (const back of restore) back()
  })

  it('names a card that keeps an offset or a translation, and no other', function () {
    show('')
    expect(cardsOffPlace('[data-card]')).deep.equals([])
    show('left: 0px; top: 0px; transform: matrix(1, 0, 0, 1, 0, 0)')
    expect(cardsOffPlace('[data-card]')).deep.equals([])
    // The two that cancel each other draw it in its place all the same.
    show('left: 0px; top: -64px; transform: matrix(1, 0, 0, 1, 0, 64)')
    expect(cardsOffPlace('[data-card]')).deep.equals([
      '"Ohtani": offset 0px -64px, translation 0 64'
    ])
    show('transform: matrix(1, 0, 0, 1, 3, 0)')
    expect(cardsOffPlace('[data-card]')[0]).contains('Ohtani')
  })

  it('finds a move inside a card too, on a view that holds all of it', function () {
    const inside = (style: string): void => {
      document.body.innerHTML = `<div>
        <div data-card><div><div style="position: relative; ${style}"><b>Judge</b><b>99</b></div></div></div>
        <div data-card><div><div style="position: relative"><b style="position: relative; left: 4px">Ohtani</b><b>17</b></div></div></div>
      </div>`
    }
    inside('')
    expect(cardsOffPlace('[data-card]')).deep.equals([])
    inside('left: 0px; top: -64px; transform: matrix(1, 0, 0, 1, 0, 64)')
    expect(cardsOffPlace('[data-card]')).deep.equals([
      '"Judge99": offset 0px -64px, translation 0 64'
    ])
  })

  it('judges every list, and names what it finds by its test id', async function () {
    show('left: 0px; top: 0px; transform: matrix(1, 0, 0, 1, 0, 44)')
    const cards = Array.from(document.querySelectorAll('[data-card]'))
    cards.forEach((card, at) => {
      card.setAttribute('data-testid', `Plan cell ${at + 1}-1`)
    })
    const error = await settled(page, ['i', '[data-card]'], 0).then(
      () => undefined,
      (reason: unknown) => String(reason)
    )
    const one = 'Plan cell 2-1, "Ohtani": offset 0px 0px, translation 0 44'
    expect(error).contains(`${one}; ${one}`)
  })

  it('does not pass with no list to judge', async function () {
    expect(cardsOffPlace('[data-card]')).deep.equals(['0 cards'])
    const error = await settled(page, ['[data-card]'], 0).then(
      () => undefined,
      (reason: unknown) => String(reason)
    )
    expect(error).contains('still off their places at rest: 0 cards')
  })

  it('waits for the cards to come to rest', async function () {
    show('transform: matrix(1, 0, 0, 1, 0, 9)')
    setTimeout(() => {
      show('')
    }, 20)
    await settled(page, ['[data-card]'])
    expect(cardsOffPlace('[data-card]')).deep.equals([])
  })
})
