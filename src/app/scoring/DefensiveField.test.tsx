import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { PixelRatio } from 'react-native'

import { SELF_PITCH_ID } from '../../common/scoring/state'
import { pass } from '../../test/easedIn'
import { onPlatform, preferMotion, restoreMotion } from '../../test/heldSheets'
import { scoringSession } from '../../test/scoringSession'
import { steadily } from '../../test/steadyClock'
import { changeTheme, getTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import {
  CARD_TOP_OFFSET,
  DEFENSE_CONTROL_HEIGHT,
  DEFENSE_CONTROL_INSET,
  DEFENSE_LOCATIONS,
  defenseControlsPlacement,
  DefensiveField,
  FIELD_NAME_SCALE,
  fieldCardMetrics,
  fieldLocations,
  fieldRows,
  TEN_FIELDER_LOCATIONS
} from './DefensiveField'
import { DefensiveFieldArt as NativeDefensiveFieldArt } from './DefensiveFieldArt.native'
import { gameFixture } from './isUnscoredGame.test'
import { RosterDrag, RosterDragGroup, RosterGrip } from './RosterDrag'
import { RosterEditor } from './RosterEditor'
import { ROSTER_CARD_GAP, rosterGridColumns } from './rosterLayout'
import { defenseRosterMinimum } from './RosterLists'
import { initialScoringState } from './scoringMachine'
import { ScoringSheetHeight } from './ScoringSheet'
import { ALL_POSITIONS, POSITIONS } from './scoringTypes'

describe('compact defensive field', function () {
  /** Every viewport height the field can take on a sheet, 60 up to 400. */
  const viewports = Array.from({ length: 35 }, (_, index) => 60 + index * 10)

  it('lays the positions out on six rows at every viewport height, none of three', function () {
    for (const viewport of viewports) {
      const { cardHeight } = fieldCardMetrics(viewport, false)
      const rows = fieldRows(
        DEFENSE_LOCATIONS,
        (cardHeight / viewport) * 100,
        POSITIONS
      )
      expect(rows, `viewport ${viewport}`).deep.equals([
        ['CF'],
        ['LF', 'RF'],
        ['SS', '2B'],
        ['3B', '1B'],
        ['P'],
        ['C']
      ])
      expect(Math.max(...rows.map(row => row.length))).lessThan(3)
    }
    // Cards tall enough to meet join one row, top to bottom.
    expect(fieldRows(DEFENSE_LOCATIONS, 40, POSITIONS)).deep.equals([
      ['CF', 'LF', 'RF', 'SS', '2B', '3B', '1B', 'P', 'C']
    ])
  })
  it('fits each card’s text inside the card from viewport 60 to 400', function () {
    for (const viewport of viewports)
      for (const compact of [false, true]) {
        const metrics = fieldCardMetrics(viewport, compact)
        expect(metrics.cardHeight).equals(Math.min(46, viewport * 0.14))
        expect(
          metrics.contentHeight,
          `viewport ${viewport}${compact ? ' compact' : ''}`
        ).at.most(metrics.cardHeight)
        expect(metrics.singleLine).equals(compact || metrics.cardHeight < 40)
        expect(metrics.positionOnly).equals(metrics.cardHeight < 21)
        if (!metrics.positionOnly)
          expect(metrics.lineHeight).equals(Math.round(metrics.fontSize * 1.2))
      }
    expect(fieldCardMetrics(0, false)).deep.equals({
      cardHeight: 46,
      singleLine: false,
      positionOnly: false,
      fontSize: 13.75,
      lineHeight: 17,
      contentHeight: 40
    })
    expect(fieldCardMetrics(200, false)).deep.includes({
      singleLine: true,
      positionOnly: false,
      fontSize: 12.5,
      lineHeight: 15,
      contentHeight: 21
    })
    // No card's name has a size it shrinks to.
    for (const viewport of [140, 200, 400])
      expect(fieldCardMetrics(viewport, false)).not.has.property('fit')
    // The smallest card the 60-point floor can squeeze to still holds its
    // position; below that the 5-point font is the floor.
    const smallest = fieldCardMetrics(50, false)
    expect(smallest.positionOnly).equals(true)
    expect(smallest.cardHeight).closeTo(7, 1e-9)
    expect(smallest.fontSize).closeTo(5, 1e-9)
    expect(smallest.contentHeight).closeTo(7, 1e-9)
    expect(fieldCardMetrics(20, false).fontSize).equals(5)
  })
  it('draws names 25% larger, and only the position on a field under 150 points', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const field = (compact: boolean): React.ReactElement => (
      <ThemeProvider>
        <RosterDragGroup>
          <DefensiveField
            positions={POSITIONS}
            compact={compact}
            defense={{ P: 1 }}
            display={() => '#7 Mookie Betts'}
            onPlace={() => undefined}
            onClear={() => undefined}
          />
        </RosterDragGroup>
      </ThemeProvider>
    )
    const lines = (): HTMLElement[] => [
      ...host
        .querySelector('[data-testid="Defense P card"]')!
        .querySelectorAll<HTMLElement>('[dir="auto"]')
    ]
    const layout = async (height: number): Promise<void> => {
      const node = host.querySelector(
        '[data-testid="Defensive field viewport"]'
      ) as unknown as { __reactLayoutHandler: (event: object) => void }
      await act(async () => {
        node.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
        })
      })
    }
    try {
      expect(FIELD_NAME_SCALE).equals(1.25)
      await act(async () => {
        root.render(field(false))
      })
      expect(
        host.querySelector<HTMLElement>(
          '[data-testid="Defensive field viewport"]'
        )!.style.flexBasis
      ).equals('330px')
      expect(lines().map(line => line.textContent)).deep.equals([
        'P',
        '#7 Mookie Betts'
      ])
      for (const line of lines()) {
        expect(line.style.fontSize).equals('13.75px')
        expect(line.style.lineHeight).equals('17px')
      }
      let placed = host.querySelector<HTMLElement>(
        '[data-testid="Defense CF card"]'
      )
      while (placed?.style.top === '') placed = placed.parentElement
      expect(placed!.style.top).equals('1%')
      await act(async () => {
        root.render(field(true))
      })
      expect(lines().map(line => line.textContent)).deep.equals([
        'P · #7 Mookie Betts'
      ])
      expect(lines()[0].style.fontSize).equals('12.5px')
      expect(lines()[0].style.lineHeight).equals('15px')
      await act(async () => {
        root.render(field(false))
      })
      await layout(140)
      const card = host.querySelector<HTMLElement>(
        '[data-testid="Defense P card"]'
      )!
      expect(card.style.height).equals('19.6px')
      expect(card.style.paddingTop).equals('0px')
      expect(lines().map(line => line.textContent)).deep.equals(['P'])
      expect(lines()[0].getAttribute('aria-label')).equals(
        'P · #7 Mookie Betts'
      )
      expect(lines()[0].style.fontSize).equals('17.6px')
      expect(host.querySelector('[aria-label="Assign C"]')!.textContent).equals(
        'C'
      )
      await layout(150)
      expect(lines().map(line => line.textContent)).deep.equals([
        'P · #7 Mookie Betts'
      ])
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('fades out the old words of a fielder whose name or jersey is corrected, and of no other', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const draw = async (words: Record<number, string>): Promise<void> => {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{ P: 1, C: 2 }}
                display={id => words[id]}
                onPlace={() => undefined}
                onClear={() => undefined}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
    }
    /** Every card drawn at a position, those on their way out last. */
    const drawn = (position: string): string[] =>
      [
        ...host.querySelectorAll(`[data-testid="Defense ${position} card"]`)
      ].map(each => each.textContent ?? '')
    try {
      await draw({ 1: '#7 Mookie Betts', 2: '#2 Will Smith' })
      expect(drawn('P')).deep.equals(['P#7 Mookie Betts'])
      await draw({ 1: '#7 Mookie Betts', 2: '#2 Will Smith' })
      expect(drawn('P')).has.length(1)
      for (const [old, now] of [
        ['#7 Mookie Betts', '#50 Mookie Betts'],
        ['#50 Mookie Betts', '#50 Shohei Ohtani']
      ]) {
        await draw({ 1: now, 2: '#2 Will Smith' })
        expect(drawn('P')).to.have.members([`P${now}`, `P${old}`])
        expect(drawn('C')).deep.equals(['C#2 Will Smith'])
        await pass(400)
        expect(drawn('P')).deep.equals([`P${now}`])
      }
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('never shrinks a card’s name: a name too wide for its card is cut, at the card’s own size', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    let root = createRoot(host)
    const field = (compact: boolean, name: string): React.ReactElement => (
      <ThemeProvider>
        <RosterDragGroup>
          <DefensiveField
            positions={POSITIONS}
            compact={compact}
            defense={{ P: 1 }}
            display={() => name}
            onPlace={() => undefined}
            onClear={() => undefined}
          />
        </RosterDragGroup>
      </ThemeProvider>
    )
    const lines = (): HTMLElement[] => [
      ...host
        .querySelector('[data-testid="Defense P card"]')!
        .querySelectorAll<HTMLElement>('[dir="auto"]')
    ]
    /** The props the `Text` drawing this node was given, a phone's too. */
    const textProps = (node: HTMLElement): Record<string, unknown> => {
      const key = Object.keys(node).find(name =>
        name.startsWith('__reactFiber')
      )!
      let fiber = (node as unknown as Record<string, unknown>)[key] as {
        memoizedProps: Record<string, unknown>
        return: unknown
      } | null
      while (fiber != null && !('numberOfLines' in (fiber.memoizedProps ?? {})))
        fiber = fiber.return as typeof fiber
      return fiber!.memoizedProps
    }
    try {
      await act(async () => {
        root.render(field(false, 'Christian E.'))
      })
      const [position, name] = lines()
      expect(position.textContent).equals('P')
      expect(name.textContent).equals('Christian E.')
      expect(name.style.fontSize).equals('13.75px')
      const twoLine = textProps(name)
      expect(twoLine.numberOfLines).equals(1)
      expect(twoLine.adjustsFontSizeToFit).equals(undefined)
      expect(twoLine.minimumFontScale).equals(undefined)
      // A fresh field, so each node is read from the render that drew it.
      await act(async () => {
        root.unmount()
      })
      root = createRoot(host)
      await act(async () => {
        root.render(field(true, 'Christian Encarnacion-Strand'))
      })
      const [line] = lines()
      expect(line.textContent).equals('P · Christian Encarnacion-Strand')
      // One line at the card's own 12.5 points, cut with an ellipsis.
      expect(line.style.fontSize).equals('12.5px')
      expect(line.style.lineHeight).equals('15px')
      expect(getComputedStyle(line).textOverflow).equals('ellipsis')
      const oneLine = textProps(line)
      expect(oneLine.numberOfLines).equals(1)
      expect(oneLine.adjustsFontSizeToFit).equals(undefined)
      expect(oneLine.minimumFontScale).equals(undefined)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })

  it('reserves a roster row when possible and yields to the complete field for wrapping errors', function () {
    expect(defenseRosterMinimum(0, true)).equals(64)
    expect(defenseRosterMinimum(0, false)).equals(88)
    // The field's least is 60 points plus the 24-point Help/Clear row.
    expect(defenseRosterMinimum(150, true)).equals(64)
    expect(defenseRosterMinimum(128, true)).equals(42)
    expect(defenseRosterMinimum(111, true)).equals(25)
    expect(defenseRosterMinimum(100, false)).equals(8)
    expect(defenseRosterMinimum(40, true)).equals(0)
  })
  it('shortens the roster by the notice band so it ends above the footer in a short window', function () {
    // 844x238 on the scoring screen: the sheet's content ends
    // NOTICE_TEXT_AREA above the window, the band drawn over the sheet's
    // padding, and the footer's buttons a rem above the band
    // (`rosterBandGap`), leaving the roster area 106 points under the tabs.
    const area = 106
    const minimum = defenseRosterMinimum(area, true)
    // Field viewport 60 + Help/Clear row 24 + gap 2 + the list fit the area.
    expect(60 + 24 + 2 + minimum).at.most(area)
    expect(minimum).equals(20)
    // Without the band and that rem (40 and 16 points) the list keeps its
    // full dense row.
    expect(defenseRosterMinimum(area + 56, true)).equals(64)
  })
  it('uses measured short sheet height to condense controls and retain list space', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <ScoringSheetHeight.Provider value={260}>
              <RosterEditor
                state={initialScoringState(scoringSession(gameFixture))}
                onSave={() => undefined}
              />
            </ScoringSheetHeight.Provider>
          </ThemeProvider>
        )
      })
      expect(
        host.querySelector<HTMLElement>('[data-testid="Roster editor top"]')!
          .style.maxHeight
      ).equals('48px')
      // Its scroll bar takes no room: it would come and go as the height eases.
      expect(
        getComputedStyle(
          host.querySelector('[data-testid="Roster editor top"]')!
        ).getPropertyValue('scrollbar-width')
      ).equals('none')
      expect(
        host.querySelector('[data-testid="Roster selector captions"]')
      ).equals(null)
      expect(
        host.querySelector<HTMLElement>('[data-testid="Roster cancel box"]')!
          .style.height
      ).equals('36px')
      expect(
        host.querySelector('[data-testid="Edit roster players"]')
      ).not.equals(null)
      await act(async () => {
        host.querySelector<HTMLElement>('[aria-label="Defense"]')!.click()
      })
      expect(
        host.querySelector<HTMLElement>('[data-testid="Roster editor top"]')!
          .style.maxHeight
      ).equals('28px')
      expect(
        host.querySelector<HTMLElement>('[data-testid="Roster cancel box"]')!
          .style.height
      ).equals('28px')
      await act(async () => {
        host.querySelector<HTMLElement>('[aria-label="Clear P"]')!.click()
      })
      expect(host.querySelector('[role="alert"]')).equals(null)
      expect(
        host
          .querySelector('[aria-label="Save Rosters"]')!
          .getAttribute('aria-disabled')
      ).not.equals('true')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it(
    'eases the header’s height between the tabs of a short sheet on a phone',
    steadily(async () => {
      preferMotion(false)
      const web = onPlatform('ios')
      const proto = window.HTMLElement.prototype
      const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
      /** The room around it on a phone, for its pills' shadows. */
      const ROOM = 16
      const top = (node: HTMLElement): HTMLElement | null =>
        node.firstElementChild?.getAttribute('data-testid') ===
        'Roster editor top'
          ? (node.firstElementChild as HTMLElement)
          : null
      // The phone lays the header out as tall as it may be.
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return top(this) == null ? null : document.body
        }
      })
      Object.defineProperty(proto, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement) {
          const header = top(this)
          const height =
            header == null ? 0 : parseFloat(header.style.maxHeight) + ROOM
          return { x: 0, y: 0, top: 0, left: 0, width: 300, height }
        }
      })
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      try {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <ScoringSheetHeight.Provider value={260}>
                <RosterEditor
                  state={initialScoringState(scoringSession(gameFixture))}
                  onSave={() => undefined}
                />
              </ScoringSheetHeight.Provider>
            </ThemeProvider>
          )
        })
        await pass(300)
        const height = (): number =>
          parseFloat(
            host.querySelector<HTMLElement>(
              '[data-testid="Roster editor top"]'
            )!.parentElement!.parentElement!.style.height
          )
        expect(height()).equals(48 + ROOM)
        for (const [tab, from, to] of [
          ['Defense', 48, 28],
          ['Lineup', 28, 48]
        ] as const) {
          await act(async () => {
            host
              .querySelector<HTMLElement>(`[role="tab"][aria-label="${tab}"]`)!
              .click()
          })
          await pass(48)
          // The box around it cuts it meanwhile, not its own new height.
          const header = host.querySelector<HTMLElement>(
            '[data-testid="Roster editor top"]'
          )!
          expect(getComputedStyle(header).overflowY, tab).equals('visible')
          expect(height() - ROOM, tab)
            .greaterThan(Math.min(from, to))
            .and.lessThan(Math.max(from, to))
          await pass(300)
          expect(height(), tab).equals(to + ROOM)
          expect(getComputedStyle(header).overflowY, tab).equals('auto')
        }
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
        Object.defineProperty(proto, 'offsetParent', parent)
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
        web()
        restoreMotion()
      }
    })
  )
  it(
    'keeps a scrolled header’s place in a browser while its height eases',
    steadily(async () => {
      preferMotion(false)
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      try {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <ScoringSheetHeight.Provider value={260}>
                <RosterEditor
                  state={initialScoringState(scoringSession(gameFixture))}
                  onSave={() => undefined}
                />
              </ScoringSheetHeight.Provider>
            </ThemeProvider>
          )
        })
        const header = host.querySelector<HTMLElement>(
          '[data-testid="Roster editor top"]'
        )!
        /** The box whose height eases while the header is scrolled. */
        const box = header.parentElement!
        const look = (): string[] => [
          getComputedStyle(header).overflowY,
          header.style.maxHeight
        ]
        const least = (): number => parseFloat(box.style.minHeight)
        const most = (): number => parseFloat(box.style.maxHeight)
        const open = async (tab: string): Promise<void> => {
          await act(async () => {
            host
              .querySelector<HTMLElement>(`[role="tab"][aria-label="${tab}"]`)!
              .click()
          })
        }
        // Visible, a browser would draw it from its top. Its own height eases
        // instead, beside its contents', from the frame that changes it.
        header.scrollTop = 12
        await open('Defense')
        expect(look()).deep.equals(['auto', ''])
        expect([least(), most()]).deep.equals([48, 48])
        // What it was as the change began holds for the whole of it.
        header.scrollTop = 0
        let last = 48
        for (let turn = 0; turn < 3; turn++) {
          await pass(50)
          expect(least()).equals(most())
          expect(most()).lessThan(last).and.greaterThan(28)
          last = most()
        }
        await pass(300)
        expect(look()).deep.equals(['auto', '28px'])
        expect(box.style.maxHeight).equals('none')
        header.scrollTop = 12
        await open('Lineup')
        // Contents shorter than it may be stand at their own height.
        expect([least(), most()]).deep.equals([0, 28])
        await pass(48)
        expect(least()).equals(0)
        expect(most()).greaterThan(28).and.lessThan(48)
        await pass(300)
        expect(look()).deep.equals(['auto', '48px'])
        // One at its top is cut by the box around it alone.
        header.scrollTop = 0
        await open('Defense')
        expect(look()).deep.equals(['visible', '28px'])
        expect(box.style.maxHeight).equals('none')
        await pass(300)
        expect(look()).deep.equals(['auto', '28px'])
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
        restoreMotion()
      }
    })
  )
  it(
    'eases what a browser scrolls back as a scrolled header’s contents get shorter',
    steadily(async () => {
      preferMotion(false)
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      try {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <ScoringSheetHeight.Provider value={260}>
                <RosterEditor
                  state={initialScoringState(scoringSession(gameFixture))}
                  onSave={() => undefined}
                />
              </ScoringSheetHeight.Provider>
            </ThemeProvider>
          )
        })
        await pass(20)
        const header = host.querySelector<HTMLElement>(
          '[data-testid="Roster editor top"]'
        )!
        const open = async (tab: string): Promise<void> => {
          await act(async () => {
            host
              .querySelector<HTMLElement>(`[role="tab"][aria-label="${tab}"]`)!
              .click()
          })
        }
        await open('Lineup')
        await pass(300)
        // 104 px of contents on Lineup, 22 of them its hint, which shrinks
        // on Defense: a browser would scroll back for that only later.
        const inset = header.firstElementChild!.firstElementChild as HTMLElement
        const hint = [...inset.querySelectorAll<HTMLElement>('*')].find(
          one =>
            one.children.length === 0 &&
            one.textContent?.startsWith('Tap to add to lineup') === true
        )!
        Object.defineProperty(inset, 'offsetHeight', { value: 104 })
        for (let at = hint; at !== inset; at = at.parentElement!)
          if (!at.contains(host.querySelector('[role="tab"]')))
            Object.defineProperty(at, 'offsetHeight', { value: 22 })
        header.scrollTop = 56
        const drawn = (): number =>
          Number(
            /translateY\((-?[\d.]+)px\)/.exec(
              (header.firstElementChild!.firstElementChild as HTMLElement).style
                .transform
            )![1]
          )
        expect(drawn()).equals(0)
        await open('Defense')
        // Scrolled back at once as far as it will be: 104 less the hint's 22
        // and the tab's 6 px closer top leave 48 under its 28. Drawn where
        // it was: those 8 back, and the 6.
        expect(header.scrollTop).equals(48)
        expect(drawn()).equals(-2)
        await pass(48)
        expect(drawn()).greaterThan(-2).and.lessThan(0)
        await pass(300)
        expect(drawn()).equals(0)
        await open('Lineup')
        expect(drawn(), 'nothing scrolled back').equals(-6)
        await pass(300)
        expect(drawn()).equals(0)
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
        restoreMotion()
      }
    })
  )
  for (const [way, scrollTop] of [
    ['scrolled', 12],
    ['unscrolled', 0]
  ] as const)
    it(
      `cuts ${way === 'scrolled' ? 'a scrolled' : 'an unscrolled'} header until its change is over, its box at rest or not, in a browser alone`,
      steadily(async () => {
        preferMotion(false)
        const host = document.createElement('div')
        document.body.appendChild(host)
        const root = createRoot(host)
        let web = (): void => undefined
        try {
          await act(async () => {
            root.render(
              <ThemeProvider>
                <ScoringSheetHeight.Provider value={260}>
                  <RosterEditor
                    state={initialScoringState(scoringSession(gameFixture))}
                    onSave={() => undefined}
                  />
                </ScoringSheetHeight.Provider>
              </ThemeProvider>
            )
          })
          const header = host.querySelector<HTMLElement>(
            '[data-testid="Roster editor top"]'
          )!
          // In a box of its own, in the one that eases, in the one that cuts.
          const cutter =
            header.parentElement!.parentElement!.parentElement!.parentElement!
          const cuts = (): boolean =>
            getComputedStyle(cutter).overflowY === 'hidden'
          /** Whether its change is still drawn. */
          const over = (): boolean =>
            header.style.maxHeight === '' ||
            getComputedStyle(header).overflowY === 'visible'
          const open = async (tab: string): Promise<void> => {
            await act(async () => {
              host
                .querySelector<HTMLElement>(
                  `[role="tab"][aria-label="${tab}"]`
                )!
                .click()
            })
          }
          expect(cuts()).equals(false)
          header.scrollTop = scrollTop
          await open('Defense')
          expect(over()).equals(true)
          for (let turn = 0; turn < 60 && over(); turn++) {
            expect(cuts()).equals(true)
            await pass(10)
          }
          expect(over()).equals(false)
          expect(cuts()).equals(false)
          web = onPlatform('ios')
          await open('Lineup')
          expect(cuts()).equals(false)
          await pass(300)
        } finally {
          web()
          await act(async () => {
            root.unmount()
          })
          host.remove()
          restoreMotion()
        }
      })
    )
  it(
    'takes a hint into and out of a crowdable header on a phone in the render that eases it',
    steadily(async () => {
      preferMotion(false)
      const web = onPlatform('ios')
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      const HINT = 'Tap to add to lineup'
      const draw = async (sheet: number): Promise<void> => {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <ScoringSheetHeight.Provider value={sheet}>
                <RosterEditor
                  state={initialScoringState(scoringSession(gameFixture))}
                  onSave={() => undefined}
                />
              </ScoringSheetHeight.Provider>
            </ThemeProvider>
          )
        })
        await pass(300)
      }
      const tab = async (name: string): Promise<void> => {
        await act(async () => {
          host
            .querySelector<HTMLElement>(`[role="tab"][aria-label="${name}"]`)!
            .click()
        })
      }
      /** The nearest box around the hint that sets its height. */
      const holder = (): HTMLElement => {
        let at = [...host.querySelectorAll<HTMLElement>('*')].find(
          one =>
            one.children.length === 0 &&
            one.textContent?.startsWith(HINT) === true
        )!
        while (at.style.height === '') at = at.parentElement!
        return at
      }
      try {
        await draw(400)
        await tab('Lineup')
        // Nothing in the header grows: it is as tall as it will be at once.
        expect(holder().style.height).equals('auto')
        await tab('Defense')
        await pass(300)
        expect(host.textContent).not.includes(HINT)
        await tab('Lineup')
        expect(host.textContent).includes(HINT)
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
        web()
        restoreMotion()
      }
    })
  )
  for (const system of ['web', 'ios'] as const)
    it(`draws its cards and controls for its height from the render that brings it, before any layout is told, on ${system}`, async function () {
      const platform = system === 'web' ? () => undefined : onPlatform(system)
      const proto = window.HTMLElement.prototype
      const viewport = (): HTMLElement =>
        host.querySelector<HTMLElement>(
          '[data-testid="Defensive field viewport"]'
        )!
      let height = 0
      Object.defineProperty(proto, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement) {
          const own = this.dataset.testid === 'Defensive field viewport'
          return {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            width: 300,
            height: own ? height : 0
          }
        }
      })
      const host = document.createElement('div')
      document.body.appendChild(host)
      let root = createRoot(host)
      let toCome: number | undefined = 0
      const draw = async (): Promise<void> => {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <RosterDragGroup>
                <DefensiveField
                  positions={POSITIONS}
                  compact
                  defense={{ P: 1 }}
                  display={() => 'Mookie B'}
                  onPlace={() => undefined}
                  onClear={() => undefined}
                  onHelp={() => undefined}
                  onClearAll={() => undefined}
                  roomToCome={() => toCome}
                />
              </RosterDragGroup>
            </ThemeProvider>
          )
        })
      }
      const tell = async (tall: number): Promise<void> => {
        const node = viewport() as HTMLElement & {
          __reactLayoutHandler: (event: unknown) => void
        }
        await act(async () => {
          node.__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width: 300, height: tall } }
          })
        })
      }
      const card = (): string =>
        host.querySelector<HTMLElement>('[data-testid="Defense P card"]')!.style
          .height
      const inRow = (): boolean =>
        host.querySelector('[data-testid="Defense controls row"]') != null
      const anew = async (): Promise<void> => {
        await act(async () => {
          root.unmount()
        })
        root = createRoot(host)
      }
      const tall = (field: number): string =>
        `${fieldCardMetrics(field, true).cardHeight}px`
      try {
        // Its header has still to ease 105 points away.
        height = 93
        toCome = 105
        await draw()
        expect(card()).equals(tall(198)).and.not.equals(tall(0))
        expect(inRow(), 'corners from the start').equals(false)
        // The same height, told and then half-way there, changes nothing.
        await tell(93)
        height = 150
        toCome = 48
        await tell(150)
        expect(card()).equals(tall(198))
        // On its way out it keeps its look, however its room changes.
        toCome = undefined
        await tell(60)
        await draw()
        expect(card()).equals(tall(198))
        expect(inRow()).equals(false)

        // Too short for its corners: a row from the start.
        await anew()
        height = 93
        toCome = 47
        await draw()
        expect(card()).equals(tall(140))
        expect(inRow(), 'a row from the start').equals(true)

        // In a tab not on show it has no height yet: unmeasured, not 0 tall.
        await anew()
        height = 0
        toCome = 40
        await draw()
        expect(card()).equals(tall(0))
        expect(inRow()).equals(false)
        // On show, it is right in that render; hidden again, it stays so.
        height = 198
        toCome = 0
        await draw()
        expect(card()).equals(tall(198))
        await tell(198)
        height = 0
        await tell(0)
        await draw()
        expect(card()).equals(tall(198))
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
        platform()
      }
    })
  it('compacts defense before normal controls can starve the complete field', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const state = initialScoringState(scoringSession(gameFixture))
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <ScoringSheetHeight.Provider value={400}>
              <RosterEditor
                state={state}
                initialDraft={{
                  draft: state.session,
                  side: 'away',
                  mode: 'defense'
                }}
                onSave={() => undefined}
              />
            </ScoringSheetHeight.Provider>
          </ThemeProvider>
        )
      })
      expect(
        host.querySelector<HTMLElement>('[data-testid="Roster editor top"]')!
          .style.maxHeight
      ).equals('28px')
      expect(
        host.querySelector<HTMLElement>('[data-testid="Roster cancel box"]')!
          .style.height
      ).equals('28px')
      expect(host.querySelectorAll('[data-roster-target^="defense-"]')).length(
        9
      )
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('keeps every position in a fixed field and toggles assigned state colors', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    let cleared = ''
    const originalTheme = getTheme()
    try {
      for (const theme of [tsBallpark, tsDark]) {
        await act(async () => {
          changeTheme(theme)
          root.render(
            <ThemeProvider>
              <RosterDragGroup>
                <DefensiveField
                  positions={POSITIONS}
                  compact={theme === tsBallpark}
                  defense={{ P: 1 }}
                  display={() => '#7 Mookie Betts'}
                  onPlace={() => undefined}
                  onClear={position => {
                    cleared = position
                  }}
                />
                <NativeDefensiveFieldArt />
              </RosterDragGroup>
            </ThemeProvider>
          )
        })
        expect(host.querySelector('[aria-label="Defensive positions"]')).equals(
          null
        )
        expect(
          host.querySelector<HTMLElement>('[data-testid="Defensive field"]')!
            .style.height
        ).equals('')
        const pitcher = host.querySelector<HTMLElement>(
          '[data-testid="Defense P card"]'
        )!
        const catcher = host.querySelector<HTMLElement>(
          '[data-testid="Defense C card"]'
        )!
        expect(window.getComputedStyle(pitcher).borderStyle).equals('solid')
        expect(window.getComputedStyle(pitcher).borderColor).equals(
          'rgb(52, 211, 153)'
        )
        expect(window.getComputedStyle(pitcher).backgroundColor).equals(
          'rgb(29, 107, 66)'
        )
        expect(window.getComputedStyle(catcher).borderStyle).equals('dashed')
        expect(window.getComputedStyle(catcher).borderColor).equals(
          'rgba(153, 27, 27, 0.6)'
        )
        expect(window.getComputedStyle(catcher).backgroundColor).equals(
          'rgba(69, 10, 10, 0.8)'
        )
        expect(
          window.getComputedStyle(pitcher.querySelector('[dir="auto"]')!).color
        ).equals('rgb(255, 255, 255)')
        expect(
          window.getComputedStyle(catcher.querySelector('[dir="auto"]')!).color
        ).equals('rgb(252, 165, 165)')
        const fields = [...host.querySelectorAll('svg')]
        expect(fields).length(2)
        for (const field of fields) {
          expect(field.getAttribute('viewBox')).equals('0 0 360 240')
          expect(field.querySelector('path')!.getAttribute('fill')).equals(
            theme.scoringSurface.idle
          )
          expect(field.querySelectorAll('path')[1].getAttribute('fill')).equals(
            theme.scoringSurface.input
          )
        }
        expect(Object.keys(DEFENSE_LOCATIONS).sort()).deep.equals(
          [...ALL_POSITIONS].sort()
        )
        expect(
          host.querySelectorAll('[data-roster-target^="defense-"]')
        ).length(9)
      }
      await act(async () => {
        host.querySelector<HTMLElement>('[aria-label="Clear P"]')!.click()
      })
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{}}
                display={() => '#7 Mookie Betts'}
                onPlace={() => undefined}
                onClear={() => undefined}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
      expect(
        window.getComputedStyle(
          host.querySelector<HTMLElement>('[data-testid="Defense P card"]')!
        ).borderTopStyle
      ).equals('dashed')
      expect(cleared).equals('P')
      expect(
        host.querySelector('[aria-label="Assign C"]')!.textContent
      ).includes('Unassigned')
    } finally {
      await act(async () => {
        root.unmount()
        changeTheme(originalTheme)
      })
      host.remove()
    }
  })
  it('makes each assigned card a drag source with no hold, and leaves an empty one a drop target only (U32)', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{ P: 1, C: null }}
                display={() => '#7 Mookie Betts'}
                onPlace={() => undefined}
                onClear={() => undefined}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
      const pitcher = host.querySelector<HTMLElement>(
        '[data-roster-target="defense-P"]'
      )!
      const catcher = host.querySelector<HTMLElement>(
        '[data-roster-target="defense-C"]'
      )!
      expect(pitcher.getAttribute('data-roster-player')).equals('1')
      expect(pitcher.style.touchAction).equals('none')
      expect(catcher.getAttribute('data-roster-player')).equals(null)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('fades Team out over who comes to P, and over Unassigned', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const draw = async (pitcher: number | null): Promise<void> => {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{ P: pitcher }}
                display={() => 'Mookie Betts'}
                onPlace={() => undefined}
                onClear={() => undefined}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
    }
    /** The words at P that are on their way out. */
    const going = (): string[] =>
      [...host.querySelectorAll('[aria-hidden="true"]')]
        .map(layer => layer.textContent ?? '')
        .filter(words => words.startsWith('P'))
    try {
      for (const next of [1, null]) {
        await draw(SELF_PITCH_ID)
        await pass(1000)
        await draw(next)
        expect(going()).includes('PTeam')
      }
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('reads Team at P for one pitching to itself: a tap clears it, and there is nobody to drag', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const cleared: string[] = []
    const looked: number[] = []
    const look = (id: number): string => {
      looked.push(id)
      return 'Mookie Betts'
    }
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{ P: SELF_PITCH_ID, C: 2 }}
                display={look}
                onPlace={() => undefined}
                onClear={position => {
                  cleared.push(position)
                }}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
      const pitcher = host.querySelector<HTMLElement>(
        '[data-roster-target="defense-P"]'
      )!
      expect(pitcher.textContent).equals('PTeam')
      expect(pitcher.getAttribute('data-roster-player')).equals(null)
      expect(pitcher.getAttribute('aria-label')).equals('Clear P')
      expect(pitcher.getAttribute('aria-description')).equals('Team')
      expect(new Set(looked)).deep.equals(new Set([2]))
      await act(async () => {
        pitcher.click()
      })
      expect(cleared).deep.equals(['P'])
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('takes a drop anywhere on the box a fielder was dragged out of (N2)', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const placed: string[] = []
    function Field(): React.ReactElement {
      const [defense, setDefense] = React.useState<
        Partial<Record<(typeof POSITIONS)[number], number | null>>
      >({ SS: 6, '2B': null })
      return (
        <ThemeProvider>
          <RosterDragGroup>
            <DefensiveField
              positions={POSITIONS}
              defense={defense}
              display={id => `#${id} Fielder`}
              onPlace={(player, position) => {
                placed.push(`${player} ${position}`)
                setDefense(field => {
                  const from = POSITIONS.find(p => field[p] === player)
                  return {
                    ...field,
                    ...(from == null ? {} : { [from]: null }),
                    [position]: player
                  }
                })
              }}
              onClear={() => undefined}
            />
            <RosterDrag playerId={9} label="Bench">
              <RosterGrip label="Drag Bench" color="white" />
            </RosterDrag>
          </RosterDragGroup>
        </ThemeProvider>
      )
    }
    /**
     * Each box where the field draws it, six points to a percent, and as
     * tall as its slot: the height a drag left on the slot, or its card's.
     */
    const box = (node: Element): DOMRect => {
      const target = node.getAttribute('data-roster-target')
      const slot = node.firstElementChild as HTMLElement
      const height =
        slot.style.height === '' ? 46 : parseFloat(slot.style.height)
      const [x, y] =
        target == null
          ? [10, 100]
          : DEFENSE_LOCATIONS[target.slice('defense-'.length) as 'SS']
      const rect = { x: x * 6 - 30, y: y * 6 - 23, width: 60, height }
      const bounds: DOMRect = {
        ...rect,
        top: rect.y,
        left: rect.x,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
        toJSON: () => rect
      }
      return bounds
    }
    const centre = (target: string): { x: number; y: number } => {
      const rect = box(host.querySelector(`[data-roster-target="${target}"]`)!)
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }
    const pointer = async (
      target: Element,
      type: string,
      at: { x: number; y: number }
    ): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: at.x,
        clientY: at.y,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        target.dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }
    const drag = async (
      from: Element,
      start: { x: number; y: number },
      end: { x: number; y: number }
    ): Promise<void> => {
      await pointer(from, 'pointerdown', start)
      await pointer(from, 'pointermove', { x: start.x + 12, y: start.y })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      await pointer(from, 'pointermove', end)
      await pointer(from, 'pointerup', end)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
    }
    try {
      await act(async () => {
        root.render(<Field />)
      })
      // Every box the drags measure is the one its node lays out.
      for (const node of host.querySelectorAll<HTMLElement>(
        '[data-roster-target], [data-roster-player]'
      ))
        node.getBoundingClientRect = () => box(node)
      const target = (position: string): Element =>
        host.querySelector(`[data-roster-target="defense-${position}"]`)!
      await drag(target('SS'), centre('defense-SS'), centre('defense-2B'))
      expect(placed).deep.equals(['6 2B'])
      expect(target('SS').getAttribute('data-roster-player')).equals(null)
      expect(box(target('SS')).height).equals(46)
      // The bench player, by his grip, onto the middle of the empty box.
      const grip = host.querySelector('[data-roster-grip]')!
      await drag(grip, { x: 64, y: 600 }, centre('defense-SS'))
      expect(placed).deep.equals(['6 2B', '9 SS'])
      expect(target('SS').getAttribute('data-roster-player')).equals('9')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('puts Help and Clear in the field’s top corners from 160 points, clear of every card', function () {
    expect(defenseControlsPlacement(160, POSITIONS)).equals('corners')
    expect(defenseControlsPlacement(400, POSITIONS)).equals('corners')
    expect(defenseControlsPlacement(159.5, POSITIONS)).equals('row')
    expect(defenseControlsPlacement(60, POSITIONS)).equals('row')
    // The widest a control's word draws, and the narrowest field (a
    // 320-point screen less its margins).
    const controlWidth = 60
    for (let height = 160; height <= 400; height += 5)
      for (const width of [288, 370, 600]) {
        const { cardHeight } = fieldCardMetrics(height, false)
        const controls = [
          {
            left: DEFENSE_CONTROL_INSET,
            right: DEFENSE_CONTROL_INSET + controlWidth
          },
          {
            left: width - DEFENSE_CONTROL_INSET - controlWidth,
            right: width - DEFENSE_CONTROL_INSET
          }
        ].map(box => ({
          ...box,
          top: DEFENSE_CONTROL_INSET,
          bottom: DEFENSE_CONTROL_INSET + DEFENSE_CONTROL_HEIGHT
        }))
        for (const position of POSITIONS) {
          const [x, y] = DEFENSE_LOCATIONS[position]
          const card = {
            left: ((x - 15) / 100) * width,
            right: ((x + 15) / 100) * width,
            top: ((y - CARD_TOP_OFFSET) / 100) * height,
            bottom: ((y - CARD_TOP_OFFSET) / 100) * height + cardHeight
          }
          for (const control of controls)
            expect(
              control.right <= card.left ||
                control.left >= card.right ||
                control.bottom <= card.top ||
                control.top >= card.bottom,
              `${position} at ${width}×${height}`
            ).equals(true)
        }
      }
  })
  describe('the ten-fielder field', function () {
    const TEN = ALL_POSITIONS.slice(0, 10)
    const heights = Array.from({ length: 35 }, (_, index) => 60 + index * 10)

    it('places the ten on TEN_FIELDER_LOCATIONS and the nine on DEFENSE_LOCATIONS', function () {
      expect(TEN).includes('SF')
      expect(fieldLocations(TEN)).equals(TEN_FIELDER_LOCATIONS)
      expect(fieldLocations(POSITIONS)).equals(DEFENSE_LOCATIONS)
      expect(TEN_FIELDER_LOCATIONS.SF).deep.equals([33, 8])
      expect(TEN_FIELDER_LOCATIONS.CF).deep.equals([67, 8])
      for (const position of ['LF', 'RF', 'SS', '2B', '3B', '1B', 'P', 'C'])
        expect(TEN_FIELDER_LOCATIONS[position as 'P']).equals(
          DEFENSE_LOCATIONS[position as 'P']
        )
    })
    it('keeps every two cards apart and lays six rows, none of three, at every viewport height', function () {
      for (const height of heights) {
        const { cardHeight } = fieldCardMetrics(height, false)
        const percent = (cardHeight / height) * 100
        const cards = TEN.map(position => {
          const [x, y] = TEN_FIELDER_LOCATIONS[position]
          return {
            position,
            left: x - 15,
            right: x + 15,
            top: y - CARD_TOP_OFFSET,
            bottom: y - CARD_TOP_OFFSET + percent
          }
        })
        for (const a of cards)
          for (const b of cards)
            if (a !== b)
              expect(
                a.right <= b.left ||
                  b.right <= a.left ||
                  a.bottom <= b.top ||
                  b.bottom <= a.top,
                `${a.position} and ${b.position} at ${height}`
              ).equals(true)
        const rows = fieldRows(TEN_FIELDER_LOCATIONS, percent, TEN)
        expect(rows, `viewport ${height}`).deep.equals([
          ['SF', 'CF'],
          ['LF', 'RF'],
          ['SS', '2B'],
          ['3B', '1B'],
          ['P'],
          ['C']
        ])
      }
    })
    it('puts Help and Clear in the row above the field at every height', function () {
      for (let height = 60; height <= 400; height += 5)
        expect(defenseControlsPlacement(height, TEN), `${height}`).equals('row')
    })
    it('draws the Defense controls row above the field at 330 points, and SF’s card on its place', async function () {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      try {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <RosterDragGroup>
                <DefensiveField
                  positions={TEN}
                  defense={{ SF: 1 }}
                  display={() => '#7 Mookie Betts'}
                  onPlace={() => undefined}
                  onClear={() => undefined}
                  onHelp={() => undefined}
                  onClearAll={() => undefined}
                />
              </RosterDragGroup>
            </ThemeProvider>
          )
        })
        const field = host.querySelector('[data-testid="Defensive field"]')!
        const viewport = host.querySelector(
          '[data-testid="Defensive field viewport"]'
        ) as unknown as { __reactLayoutHandler: (event: object) => void }
        for (const height of [0, 330]) {
          if (height > 0)
            await act(async () => {
              viewport.__reactLayoutHandler({
                nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
              })
            })
          const row = host.querySelector<HTMLElement>(
            '[data-testid="Defense controls row"]'
          )!
          expect(row, `${height}`).not.equals(null)
          for (const label of ['Defense help', 'Clear Defense']) {
            const control = host.querySelector(`[aria-label="${label}"]`)!
            expect(row.contains(control), label).equals(true)
            expect(field.contains(control), label).equals(false)
          }
          expect(
            row.compareDocumentPosition(field) &
              Node.DOCUMENT_POSITION_FOLLOWING
          ).not.equals(0)
        }
        const sf = host
          .querySelector('[data-roster-target="defense-SF"]')!
          .closest<HTMLElement>('[style*="left"]')!
        expect([sf.style.left, sf.style.top]).deep.equals(['18%', '1%'])
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
      }
    })
  })
  it('draws Help and Clear on the field’s corners, or in a row above a field under 160 points, and Clear clears', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    let cleared = 0
    let helped = 0
    const layout = async (height: number): Promise<void> => {
      const node = host.querySelector(
        '[data-testid="Defensive field viewport"]'
      ) as unknown as { __reactLayoutHandler: (event: object) => void }
      await act(async () => {
        node.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
        })
      })
    }
    const control = (label: string): HTMLElement =>
      host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
    const rgb = (hex: string): string => {
      const probe = document.createElement('div')
      probe.style.color = hex
      return probe.style.color
    }
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{ P: 1 }}
                display={() => '#7 Mookie Betts'}
                onPlace={() => undefined}
                onClear={() => undefined}
                onHelp={() => {
                  helped++
                }}
                onClearAll={() => {
                  cleared++
                }}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
      const field = host.querySelector('[data-testid="Defensive field"]')!
      for (const height of [0, 330, 160]) {
        if (height > 0) await layout(height)
        const help = control('Defense help')
        const clear = control('Clear Defense')
        expect(field.contains(help), `${height}`).equals(true)
        expect(field.contains(clear)).equals(true)
        expect(help.style.position).equals('absolute')
        expect([help.style.top, help.style.left]).deep.equals(['4px', '4px'])
        expect(clear.style.position).equals('absolute')
        expect([clear.style.top, clear.style.right]).deep.equals(['4px', '4px'])
        expect(
          host.querySelector('[data-testid="Defense controls row"]')
        ).equals(null)
      }
      expect(
        getComputedStyle(control('Defense help').firstElementChild!).color
      ).equals(rgb(getTheme().scoringSurface.link))
      expect(
        getComputedStyle(control('Clear Defense').firstElementChild!).color
      ).equals(rgb(getTheme().scoringSurface.danger))
      await act(async () => {
        control('Clear Defense').click()
      })
      await act(async () => {
        control('Defense help').click()
      })
      expect([cleared, helped]).deep.equals([1, 1])
      // A squeezed field: a row of their own above it, Help on the left.
      await layout(120)
      const row = host.querySelector<HTMLElement>(
        '[data-testid="Defense controls row"]'
      )!
      expect(row.style.height).equals('24px')
      expect(row.style.justifyContent).equals('space-between')
      expect(field.contains(control('Clear Defense'))).equals(false)
      expect([...row.children]).deep.equals([
        control('Defense help'),
        control('Clear Defense')
      ])
      expect(control('Clear Defense').style.position).not.equals('absolute')
      expect(
        row.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      await act(async () => {
        control('Clear Defense').click()
      })
      expect(cleared).equals(2)
      // While its room still eases to be taller, it is drawn for the height
      // it will have, and changes nothing on the way there.
      let toCome: number | undefined = 0
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{ P: 1 }}
                display={() => '#7 Mookie Betts'}
                roomToCome={() => toCome}
                onPlace={() => undefined}
                onClear={() => undefined}
                onHelp={() => undefined}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
      // Then its tab is left, and it keeps that look as its room shrinks.
      for (const [height, more] of [
        [93, 105],
        [124, 74],
        [198, 0],
        [150, undefined],
        [110, undefined]
      ] as const) {
        toCome = more
        await layout(height)
        expect(control('Defense help').style.position, `${height}`).equals(
          'absolute'
        )
        expect(
          parseFloat(
            host.querySelector<HTMLElement>('[data-testid="Defense P card"]')!
              .style.height
          )
        ).closeTo(0.14 * 198, 0.01)
      }
      // Without them, neither is drawn.
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterDragGroup>
              <DefensiveField
                positions={POSITIONS}
                defense={{}}
                display={() => ''}
                onPlace={() => undefined}
                onClear={() => undefined}
              />
            </RosterDragGroup>
          </ThemeProvider>
        )
      })
      expect(host.querySelector('[aria-label="Clear Defense"]')).equals(null)
      expect(host.querySelector('[aria-label="Defense help"]')).equals(null)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  for (const system of ['web', 'ios'] as const)
    it(
      `holds one height while its room eases, told as ${
        system === 'web' ? 'whole points' : 'a phone’s pixels'
      }, and takes the real one at the end`,
      steadily(async () => {
        const platform = system === 'web' ? () => undefined : onPlatform(system)
        const ratio = Object.getOwnPropertyDescriptor(PixelRatio, 'get')!
        const pixels = system === 'web' ? 1 : 3
        Object.defineProperty(PixelRatio, 'get', { ...ratio, value: () => 3 })
        const told = (height: number): number =>
          Math.round(height * pixels) / pixels
        const host = document.createElement('div')
        document.body.appendChild(host)
        const root = createRoot(host)
        let toCome = 0
        /** The height it is laid out at, whether told yet or not. */
        let real = 0
        const tell = async (height: number): Promise<void> => {
          real = height
          const node = host.querySelector(
            '[data-testid="Defensive field viewport"]'
          ) as unknown as { __reactLayoutHandler: (event: object) => void }
          await act(async () => {
            node.__reactLayoutHandler({
              nativeEvent: {
                layout: { x: 0, y: 0, width: 360, height: told(height) }
              }
            })
          })
        }
        /** The height it is drawn for, by its cards. */
        const drawn = (): number =>
          parseFloat(
            host.querySelector<HTMLElement>('[data-testid="Defense P card"]')!
              .style.height
          ) / 0.14
        try {
          await act(async () => {
            root.render(
              <ThemeProvider>
                <RosterDragGroup>
                  <DefensiveField
                    positions={POSITIONS}
                    defense={{ P: 1 }}
                    display={() => 'Mookie B'}
                    roomToCome={() => toCome}
                    onPlace={() => undefined}
                    onClear={() => undefined}
                  />
                </RosterDragGroup>
              </ThemeProvider>
            )
          })
          const viewport = host.querySelector(
            '[data-testid="Defensive field viewport"]'
          )!
          viewport.getBoundingClientRect = () =>
            new window.DOMRect(0, 0, 360, real)
          // A message 24 points tall grows, and the field gives way to `end`.
          for (const end of [300, 280.4]) {
            toCome = 0
            await tell(end + 24)
            const heights = new Set<number>()
            for (let frame = 1; frame <= 13; frame++) {
              const left = 24 * (1 - frame / 13.1) ** 3
              toCome = -left
              await tell(end + left)
              heights.add(drawn())
            }
            expect(heights.size, `on the way to ${end}`).equals(1)
            expect([...heights][0]).closeTo(end, 1)
            // It ends with no other height told.
            toCome = 0
            real = end
            await pass(150)
            expect(drawn()).closeTo(told(end), 0.001)
          }
          // One leaves while the phone is busy: the room to come has shrunk and
          // the field grown, but its new height is not told yet.
          toCome = 0
          await tell(300)
          toCome = 24
          await tell(276)
          expect(drawn()).closeTo(300, 0.001)
          for (const [height, left] of [
            [298, 2],
            // Still easing, a point short: nothing is drawn on the way.
            [298.6, 0.4],
            // Hidden, it has no height, and stays as it was.
            [0, 7]
          ]) {
            real = height
            toCome = left
            await pass(105)
            expect(drawn(), `${height} and ${left}`).closeTo(300, 0.001)
          }
          // Shown again, it is told its height, and ends at the real one.
          toCome = 0.4
          await tell(298.9)
          expect(drawn()).closeTo(300, 0.001)
          await pass(150)
          expect(drawn()).closeTo(told(299.3), 0.001)
          // Small steps are not lost, though each is within the point.
          toCome = 5
          for (let step = 0; step <= 12; step++) {
            await tell(200 + step / pixels)
            expect(drawn()).closeTo(205 + step / pixels, 1.001)
          }
          // The room it waited for never came to be nothing: it stands.
          await pass(150)
          expect(drawn()).closeTo(205 + 12 / pixels, 0.001)
        } finally {
          await act(async () => {
            root.unmount()
          })
          host.remove()
          Object.defineProperty(PixelRatio, 'get', ratio)
          platform()
        }
      })
    )
  it('runs the Defense roster’s two columns from margin to margin', function () {
    expect(rosterGridColumns(370, 0, ROSTER_CARD_GAP)).deep.equals([
      { left: 0, width: 177 },
      { left: 193, width: 177 }
    ])
    for (const [width, margin] of [
      [288, 0],
      [370, 8],
      [600, 16]
    ]) {
      const [left, right] = rosterGridColumns(width, margin, ROSTER_CARD_GAP)
      expect(left.left).equals(margin)
      expect(right.left + right.width).closeTo(width - margin, 1e-9)
      expect(right.left - (left.left + left.width)).closeTo(
        ROSTER_CARD_GAP,
        1e-9
      )
      expect(left.width).equals(right.width)
    }
    // Nothing measured yet.
    expect(rosterGridColumns(0, 0, ROSTER_CARD_GAP)[0].width).equals(0)
  })
})
