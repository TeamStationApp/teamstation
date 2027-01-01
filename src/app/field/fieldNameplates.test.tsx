import { expect } from 'chai'
import { describe, it } from 'mocha'

import { syncFieldNameplates } from './fieldNameplates'
import type { NameplatePlacement } from './playerPresentation'

const plate = (
  id: string,
  extra: Partial<NameplatePlacement> = {}
): NameplatePlacement => ({
  id,
  name: `Name ${id}`,
  number: '#7',
  team: 'defense',
  uniformSide: 'home',
  x: 100,
  y: 200,
  anchorX: 0.5,
  anchorY: 1,
  width: 60,
  height: 30,
  visible: true,
  ...extra
})

describe('the browser’s nameplates', function () {
  it('renders an empty defensive position as a labeled red dashed square and restores normal plates', function () {
    const host = document.createElement('div')
    syncFieldNameplates(host, [
      plate('empty-P', {
        name: 'P',
        number: '',
        emptyPosition: true,
        width: 48,
        height: 48,
        anchorY: 0.5
      })
    ])
    const node = host.firstElementChild as HTMLElement
    expect(node.getAttribute('aria-label')).equals('Assign P')
    expect(node.style.borderStyle).equals('dashed')
    expect(node.style.width).equals('48px')
    expect(node.style.height).equals('48px')
    expect(node.style.backgroundColor).equals('rgba(255, 190, 190, 0.22)')
    syncFieldNameplates(host, [plate('empty-P')])
    expect(node.style.borderStyle).equals('')
    expect(node.style.borderRadius).equals('8px')
  })
  it('names where each player plays, and drops it when he no longer has a place', function () {
    const host = document.createElement('div')
    syncFieldNameplates(host, [
      plate('defense-6', { position: 'SS' }),
      plate('offense-9', { team: 'runner', position: 'R2' })
    ])
    const node = (id: string): HTMLElement =>
      host.querySelector(`[data-nameplate="${id}"]`)!
    expect(node('defense-6').getAttribute('data-position')).equals('SS')
    expect(node('offense-9').getAttribute('data-position')).equals('R2')
    syncFieldNameplates(host, [plate('defense-6')])
    expect(node('defense-6').hasAttribute('data-position')).equals(false)
  })
  it('keeps one plate per player, updated in place, and drops the rest', function () {
    const host = document.createElement('div')
    syncFieldNameplates(host, [plate('SS'), plate('LF', { number: '' })])
    const node = (id: string): HTMLElement =>
      host.querySelector(`[data-nameplate="${id}"]`)!
    expect(host.children).has.length(2)
    expect(node('SS').textContent).equals('Name SS#7')
    expect(node('SS').style.left).equals('100px')
    expect(node('SS').style.transform).equals('translate(-50%, -100%)')
    expect(node('SS').style.backgroundColor).equals('rgba(122, 48, 16, 0.94)')
    expect(node('LF').textContent).equals('Name LF')
    const first = node('SS')
    syncFieldNameplates(host, [
      plate('SS', { x: 140, number: '', visible: false })
    ])
    expect(host.children).has.length(1)
    expect(node('SS')).equals(first)
    expect(node('SS').style.left).equals('140px')
    expect(node('SS').textContent).equals('Name SS')
    expect(node('SS').style.visibility).equals('hidden')
  })
  it('draws a plate that is fading out apart from its player’s own', function () {
    const host = document.createElement('div')
    syncFieldNameplates(host, [plate('SS', { position: 'SS' })])
    const first = host.firstElementChild as HTMLElement
    const both = [
      plate('SS', {
        key: 'SS~1',
        position: 'SS',
        name: '⚾ SS',
        opacity: 0.25
      }),
      plate('SS', { position: 'SS', opacity: 0.75, leaving: true })
    ]
    syncFieldNameplates(host, both)
    // Only his own plate is found by his id or his position.
    const own = host.querySelectorAll<HTMLElement>('[data-nameplate="SS"]')
    expect(own).has.length(1)
    expect(own[0].style.opacity).equals('0.25')
    expect(host.querySelectorAll('[data-position="SS"]')).has.length(1)
    expect(host.children).has.length(2)
    expect(first.style.opacity).equals('0.75')
    expect(first.getAttribute('aria-hidden')).equals('true')
    // It comes back as his.
    syncFieldNameplates(host, [plate('SS')])
    expect(Array.from(host.children)).deep.equals([first])
    expect(first.getAttribute('aria-hidden')).equals(null)
    expect(first.getAttribute('data-nameplate')).equals('SS')
    expect(first.style.opacity).equals('')
  })
})
