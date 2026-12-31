import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import { steadily } from '../../test/steadyClock'
import {
  FieldNameplates,
  NAMEPLATE_TEXT_ROOM,
  nameplateNameLine,
  useFieldNameplates
} from './NativeNameplates'
import {
  EMPTY_POSITION_FONT,
  NAMEPLATE_FONT,
  NAMEPLATE_NUMBER_FONT,
  type NameplatePlacement
} from './playerPresentation'

let root: Root | undefined
const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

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

describe('the phone’s nameplates over the field', function () {
  it('gives the fitted catcher’s accessible view the size and anchor of the actual card', async function () {
    let report: ((plates: NameplatePlacement[]) => void) | undefined
    function Harness(): React.ReactElement {
      const nameplates = useFieldNameplates()
      report = nameplates.report
      return (
        <FieldNameplates faces={nameplates.faces} spots={nameplates.spots} />
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Harness />)
    })
    await act(async () => {
      report!([plate('C', { fitted: true })])
    })
    const card = host.querySelector<HTMLElement>(
      '[data-testid="scoring-catcher-face"]'
    )!
    expect(card.getAttribute('aria-label')).equals('Name C')
    const styles = getComputedStyle(card)
    expect([styles.width, styles.height, styles.left, styles.top]).deep.equals([
      '60px',
      '30px',
      '-30px',
      '-30px'
    ])
  })

  it('draws empty position squares with the same red appearance and acronym', async function () {
    let report: ((plates: NameplatePlacement[]) => void) | undefined
    function Harness(): React.ReactElement {
      const nameplates = useFieldNameplates()
      report = nameplates.report
      return (
        <FieldNameplates faces={nameplates.faces} spots={nameplates.spots} />
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Harness />)
    })
    await act(async () => {
      report?.([
        plate('empty-P', {
          emptyPosition: true,
          name: 'P',
          number: '',
          width: 48,
          height: 48,
          anchorY: 0.5
        })
      ])
      await delay(30)
    })
    const node = document.querySelector<HTMLElement>('[aria-label="Assign P"]')!
    expect(node.textContent).equals('P')
    expect(getComputedStyle(node).width).equals('48px')
    expect(getComputedStyle(node).height).equals('48px')
    expect(getComputedStyle(node).borderStyle).equals('dashed')
    expect(getComputedStyle(node).backgroundColor).equals(
      'rgba(255, 190, 190, 0.22)'
    )
    // Assigning the catcher replaces the empty-position prompt with the
    // player's name, including on a phone that uses a fitted card.
    await act(async () => {
      report?.([plate('C', { fitted: true })])
    })
    expect(host.querySelector('[aria-label="Assign P"]')).equals(null)
    expect(host.querySelector('[aria-label="Name C"]')?.textContent).contains(
      'Name C'
    )
  })
  it('draws what the scene reports, and moves it without rendering again', async function () {
    let report: ((plates: NameplatePlacement[]) => void) | undefined
    let renders = 0
    function Harness(): React.ReactElement {
      renders++
      const nameplates = useFieldNameplates()
      report = nameplates.report
      return (
        <FieldNameplates faces={nameplates.faces} spots={nameplates.spots} />
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(<Harness />)
    })
    const plates = (): HTMLElement[] =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-testid="field-nameplate"]'
        )
      )
    expect(plates()).has.length(0)
    await act(async () => {
      report?.([
        plate('SS'),
        plate('r1', { team: 'runner', uniformSide: 'away', number: '' })
      ])
      await delay(30)
    })
    expect(plates().map(node => node.textContent)).deep.equals([
      'Name SS#7',
      'Name r1'
    ])
    const settled = renders
    const style = (node: HTMLElement): CSSStyleDeclaration =>
      getComputedStyle(node)
    expect(style(plates()[0]).transform).contains('translateX(100px)')
    // iOS recycles native views and never moves or sizes one whose layout is
    // an empty frame at the origin, so a plate's moving view is never that:
    // it kept the place of the view it was recycled from.
    for (const node of plates()) {
      expect(style(node).width).equals('1px')
      expect(style(node).height).equals('1px')
    }
    // The next frame moves one and hides the other: no React render.
    await act(async () => {
      report?.([
        plate('SS', { x: 140, y: 210 }),
        plate('r1', {
          team: 'runner',
          uniformSide: 'away',
          number: '',
          visible: false
        })
      ])
      await delay(30)
    })
    expect(renders).equals(settled)
    expect(style(plates()[0]).transform).contains('translateX(140px)')
    expect(style(plates()[1]).opacity).equals('0')
    // Taking the ball changes what the plate says: that renders.
    await act(async () => {
      report?.([plate('SS', { name: '⚾ Name SS' })])
      await delay(30)
    })
    expect(renders).equals(settled + 1)
    expect(plates().map(node => node.textContent)).deep.equals(['⚾ Name SS#7'])
  })

  it('gives an Android name a 16-point line box held to the 12-point slot', function () {
    const line = nameplateNameLine('android', 1)
    expect(line).deep.equals({
      allowFontScaling: false,
      fontSize: 12,
      lineHeight: 16,
      marginVertical: -2
    })
    expect(NAMEPLATE_TEXT_ROOM).equals(2)
    // The slot the plate lays out is the line box less both margins: still
    // the font's size, so the plate keeps nameplateSize's height.
    expect(line.lineHeight + 2 * line.marginVertical).equals(NAMEPLATE_FONT)
  })

  it('scales an Android name, its box and its slot alike at each ordinary font size', function () {
    for (const scale of [0.85, 1, 1.3]) {
      const line = nameplateNameLine('android', scale)
      // Android, which would grow the larger size less, scales none of it.
      expect(line.allowFontScaling).equals(false)
      expect(line.fontSize).closeTo(NAMEPLATE_FONT * scale, 0.001)
      expect(line.lineHeight / line.fontSize).closeTo(16 / 12, 0.001)
      expect(line.lineHeight + 2 * line.marginVertical).closeTo(
        line.fontSize,
        0.001
      )
      expect(nameplateNameLine('ios', scale).marginVertical).equals(0)
    }
  })

  it('keeps today’s name line on iOS and the web', function () {
    for (const os of ['ios', 'web']) {
      expect(nameplateNameLine(os, 1.35)).deep.equals({
        allowFontScaling: true,
        fontSize: 12,
        lineHeight: 12,
        marginVertical: 0
      })
    }
  })

  for (const os of ['android', 'ios', 'web'] as const) {
    it(`draws a player’s name with the ${os} name line and the number at its own size`, async function () {
      const was = Platform.OS
      ;(Platform as { OS: string }).OS = os
      try {
        await renderPlates([plate('SS')])
        const [name, number] = plateLines('field-nameplate')
        const want = nameplateNameLine(os, 1)
        expect(name.textContent).equals('Name SS')
        // Not the computed size: jsdom reads no line height after that.
        expect(name.style.fontSize).equals(`${want.fontSize}px`)
        expect(px(name, 'lineHeight')).equals(want.lineHeight)
        expect(px(name, 'marginTop')).equals(want.marginVertical)
        expect(px(name, 'marginBottom')).equals(want.marginVertical)
        expect(number.textContent).equals('#7')
        expect(px(number, 'lineHeight')).equals(NAMEPLATE_NUMBER_FONT)
        expect(px(number, 'marginTop')).equals(0)
      } finally {
        ;(Platform as { OS: string }).OS = was
      }
    })
  }

  it('keeps an empty position’s label line on Android, with no margin', async function () {
    const was = Platform.OS
    ;(Platform as { OS: string }).OS = 'android'
    try {
      await renderPlates([
        plate('empty-P', {
          emptyPosition: true,
          name: 'P',
          number: '',
          width: 48,
          height: 48,
          anchorY: 0.5,
          fitted: true
        })
      ])
      const [label] = plateLines('scoring-catcher-face')
      expect(label.textContent).equals('P')
      expect(px(label, 'lineHeight')).equals(EMPTY_POSITION_FONT)
      expect(px(label, 'marginTop')).equals(0)
      expect(px(label, 'marginBottom')).equals(0)
    } finally {
      ;(Platform as { OS: string }).OS = was
    }
  })

  it(
    'fades a plate without rendering again, and hides one that is leaving from assistive technology',
    steadily(async () => {
      let report: ((plates: NameplatePlacement[]) => void) | undefined
      let renders = 0
      function Harness(): React.ReactElement {
        renders++
        const nameplates = useFieldNameplates()
        report = nameplates.report
        return (
          <FieldNameplates faces={nameplates.faces} spots={nameplates.spots} />
        )
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root?.render(<Harness />)
      })
      const draw = async (plates: NameplatePlacement[]): Promise<void> => {
        await act(async () => {
          report?.(plates)
          await delay(30)
        })
      }
      const own = (): HTMLElement[] =>
        Array.from(
          host.querySelectorAll<HTMLElement>('[data-testid="field-nameplate"]')
        )
      await draw([plate('SS')])
      const first = own()[0]
      await draw([
        plate('SS', { key: 'SS~1', name: '⚾ SS', opacity: 0.25 }),
        plate('SS', { opacity: 0.75, leaving: true })
      ])
      expect(own().map(node => node.textContent)).deep.equals(['⚾ SS#7'])
      expect(getComputedStyle(own()[0]).opacity).equals('0.25')
      expect(first.getAttribute('aria-hidden')).equals('true')
      expect(getComputedStyle(first).opacity).equals('0.75')
      const settled = renders
      await draw([
        plate('SS', { key: 'SS~1', name: '⚾ SS', opacity: 0.5 }),
        plate('SS', { opacity: 0.5, leaving: true })
      ])
      expect(renders).equals(settled)
      expect(getComputedStyle(own()[0]).opacity).equals('0.5')
      await draw([plate('SS', { key: 'SS~1', name: '⚾ SS' })])
      expect(getComputedStyle(own()[0]).opacity).equals('1')
      expect(first.isConnected).equals(false)
    })
  )
})

async function renderPlates(plates: NameplatePlacement[]): Promise<void> {
  let report: ((plates: NameplatePlacement[]) => void) | undefined
  function Harness(): React.ReactElement {
    const nameplates = useFieldNameplates()
    report = nameplates.report
    return <FieldNameplates faces={nameplates.faces} spots={nameplates.spots} />
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<Harness />)
  })
  await act(async () => {
    report!(plates)
  })
}

/** The text lines of the one plate with `testId`, in order. */
function plateLines(testId: string): HTMLElement[] {
  const plate = document.querySelector<HTMLElement>(
    `[data-testid="${testId}"]`
  )!
  const box = plate.firstElementChild!.firstElementChild!
  return Array.from(box.children) as HTMLElement[]
}

function px(
  node: HTMLElement,
  property: 'lineHeight' | 'marginTop' | 'marginBottom'
): number {
  const value = getComputedStyle(node)[property]
  return value === '' ? 0 : parseFloat(value)
}
