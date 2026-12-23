import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { preferMotion, restoreMotion } from '../../test/heldSheets'
import { scoringSession } from '../../test/scoringSession'
import { steadily } from '../../test/steadyClock'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { initialScoringState, scoringReducer } from './scoringMachine'
import type { ScoringState } from './scoringTypes'
import { TiebreakerBases, TiebreakerSheet } from './TiebreakerSheets'
import { useTiebreakerSetup } from './useTiebreakerSetup'

let root: Root | undefined
let control: ReturnType<typeof useTiebreakerSetup>
let current: ScoringState
let setGame: (state: ScoringState) => void
let setAllowed: (allowed: boolean) => void
let dispatched = 0
function Harness(): React.ReactElement {
  const [state, setState] = useState(() =>
    initialScoringState(scoringSession(gameFixture))
  )
  const [allowed, allow] = useState(true)
  current = state
  setGame = setState
  setAllowed = allow
  control = useTiebreakerSetup(state, allowed, event => {
    dispatched++
    setState(previous => scoringReducer(previous, event))
  })
  return <div />
}
const step = async (run: () => void): Promise<void> => {
  await act(async () => {
    run()
  })
}
async function mount(children: React.ReactNode = <Harness />): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await step(() => {
    root!.render(<ThemeProvider>{children}</ThemeProvider>)
  })
}
describe('tiebreaker selection lifecycle', () => {
  afterEach(async () => {
    await step(() => root?.unmount())
    root = undefined
    dispatched = 0
  })
  it('reports stale players and occupied-base failures, and safely ignores invalid or inactive selections', async () => {
    await mount()
    await step(() => {
      control.handleChooseBase(1)
    })
    await step(() => {
      control.handleChooseRunner(9)
    })
    await step(() => {
      control.handleSetOuts(2)
    })
    expect(dispatched).equals(0)
    await step(() => {
      control.handleOpen()
    })
    await step(() => {
      control.handlePlace()
    })
    await step(() => {
      control.handleChooseBase(0)
    })
    expect(control.mode).equals('bases')
    await step(() => {
      control.handleChooseBase(2)
    })
    await step(() => {
      control.handleChooseRunner(1)
    })
    expect(control.problem).includes('no longer available')
    expect(dispatched).equals(0)
    await step(() => {
      setGame(
        scoringReducer(current, {
          type: 'MORE',
          input: { action: 'Place a Runner (Tiebreaker)', playerId: 9, base: 2 }
        })
      )
    })
    await step(() => {
      control.handleChooseRunner(8)
    })
    expect(control.problem).includes('empty base')
    expect(control.mode).equals(2)
    await step(() => {
      control.handleBack()
    })
    await step(() => {
      control.handleChooseBase(2)
    })
    expect(control.mode).equals('bases')
    await step(() => {
      control.handleChooseBase(1)
    })
    await step(() => {
      control.handleChooseRunner(8)
    })
    expect(control.mode).equals('settings')
    expect(dispatched).equals(1)
    await step(() => {
      control.handleSetOuts(2)
    })
    expect(current.session.liveData.linescore.outs).equals(2)
    await step(() => {
      control.handleClose()
    })
    expect(control.active).equals(false)
  })
  for (const changed of ['permission', 'pitch', 'bottom'] as const)
    it(`dismisses immediately and rejects a stale runner callback after a ${changed} change`, async () => {
      await mount()
      await step(() => {
        control.handleOpen()
      })
      await step(() => {
        control.handlePlace()
      })
      await step(() => {
        control.handleChooseBase(1)
      })
      const stale = control.handleChooseRunner
      await step(() => {
        if (changed === 'permission') setAllowed(false)
        else if (changed === 'pitch')
          setGame(scoringReducer(current, { type: 'PITCH', kind: 'ball' }))
        else
          setGame({
            ...current,
            session: {
              ...current.session,
              liveData: {
                ...current.session.liveData,
                linescore: {
                  ...current.session.liveData.linescore,
                  isTopInning: false
                }
              }
            }
          })
      })
      expect(control.active).equals(false)
      expect(control.mode).equals(undefined)
      await step(() => {
        stale(9)
        // The new half may be set up afresh; the old selection is gone.
        if (changed === 'bottom') return
        control.handlePlace()
        control.handleBack()
        control.handleOpen()
        control.handleChooseBase(3)
        control.handleSetOuts(1)
      })
      expect(dispatched).equals(0)
    })

  it('renders no home target, keeps large dashed targets within the viewport and honors disabled occupied bases', async () => {
    let chosen = 0
    let canceled = false
    await mount(
      <TiebreakerBases
        shown
        projection={{
          width: 390,
          height: 844,
          bases: [
            { x: 0, y: 0 },
            { x: 0, y: 0 },
            { x: 900, y: 900 },
            { x: 195, y: 430 }
          ]
        }}
        occupied={[null, 2, null]}
        onChoose={base => {
          chosen = base
        }}
        onCancel={() => {
          canceled = true
        }}
      />
    )
    expect(
      document.querySelectorAll('[aria-label^="Place runner on "]')
    ).has.length(3)
    const first = document.querySelector<HTMLElement>(
      '[aria-label="Place runner on 1B"]'
    )!
    expect(first.style.left).equals('0px')
    expect(first.style.top).equals('0px')
    expect(first.style.width).equals('56px')
    expect(first.style.height).equals('48px')
    expect(window.getComputedStyle(first).borderTopStyle).equals('dashed')
    const second = document.querySelector<HTMLElement>(
      '[aria-label="Place runner on 2B"]'
    )!
    expect(second.style.left).equals('334px')
    expect(second.style.top).equals('796px')
    await step(() => {
      second.click()
    })
    expect(chosen).equals(0)
    await step(() => {
      first.click()
    })
    expect(chosen).equals(1)
    await step(() => {
      document
        .querySelector<HTMLElement>('[aria-label="Cancel runner placement"]')!
        .click()
    })
    expect(canceled).equals(true)
  })
  it('draws the bases and their Cancel above the controls the field draws after them', async () => {
    await mount(
      <TiebreakerBases
        shown
        projection={{
          width: 390,
          height: 844,
          bases: [
            { x: 0, y: 0 },
            { x: 280, y: 400 },
            { x: 195, y: 350 },
            { x: 110, y: 400 }
          ]
        }}
        occupied={[null, null, null]}
        onChoose={() => undefined}
        onCancel={() => undefined}
      />
    )
    const cancel = document.querySelector<HTMLElement>(
      '[aria-label="Cancel runner placement"]'
    )!
    // Above the controls is the overlay's outermost view, which they are
    // drawn beside: one inside it is only above what the overlay holds.
    const layer = cancel.parentElement!
    const overlay = layer.parentElement!
    expect(overlay.parentElement!.children.length).equals(1)
    expect(window.getComputedStyle(overlay).zIndex).equals('1')
    // box-none, as React Native for Web draws it: the overlay takes no
    // touch, its buttons do.
    expect(window.getComputedStyle(overlay).pointerEvents).equals('none')
    expect(window.getComputedStyle(layer).pointerEvents).equals('none')
    expect(window.getComputedStyle(cancel).pointerEvents).equals('auto')
    expect(window.getComputedStyle(cancel).backgroundColor).not.equals('')
    expect(window.getComputedStyle(cancel).backgroundColor).not.equals(
      'rgba(0, 0, 0, 0)'
    )
  })
  /** The tiebreaker's sheet with what it is asked, and what was chosen in it. */
  function sheet(
    props: Partial<React.ComponentProps<typeof TiebreakerSheet>>
  ): React.ReactElement {
    return (
      <TiebreakerSheet
        mode={undefined}
        session={scoringSession(gameFixture)}
        outs={1}
        onPlace={() => undefined}
        onOuts={() => undefined}
        onClose={() => undefined}
        onChoose={() => undefined}
        onBack={() => undefined}
        {...props}
      />
    )
  }
  const redraw = async (view: React.ReactElement): Promise<void> => {
    await step(() => {
      root!.render(<ThemeProvider>{view}</ThemeProvider>)
    })
  }
  const settle = async (ms = 20): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  const node = (label: string): HTMLElement | null =>
    document.querySelector(`[aria-label="${label}"]`)

  for (const reduced of [false, true])
    it(
      `only fades the bases in and out, where they stand, with Reduce Motion ${reduced ? 'on' : 'off'}`,
      steadily(async () => {
        preferMotion(reduced)
        try {
          const bases = (shown: boolean): React.ReactElement => (
            <TiebreakerBases
              shown={shown}
              projection={{
                width: 390,
                height: 844,
                bases: [
                  { x: 0, y: 0 },
                  { x: 280, y: 400 },
                  { x: 195, y: 350 },
                  { x: 110, y: 400 }
                ]
              }}
              occupied={[null, null, null]}
              onChoose={() => undefined}
              onCancel={() => undefined}
            />
          )
          const first = (): HTMLElement | null => node('Place runner on 1B')
          /** How it is drawn: where, how strong, and whether anything moves it. */
          const drawn = (): { opacity: number; moved: string[] } => {
            let opacity = 1
            const moved: string[] = []
            expect(first()!.style.left).equals('252px')
            for (let at = first(); at != null; at = at.parentElement) {
              const look = getComputedStyle(at)
              if (look.opacity !== '') opacity *= Number(look.opacity)
              if (!['', 'none'].includes(look.transform))
                moved.push(look.transform)
            }
            return { opacity, moved }
          }
          await mount(bases(false))
          await settle()
          expect(first()).equals(null)
          await redraw(bases(true))
          expect(drawn().opacity).lessThan(0.5)
          await settle(60)
          expect(drawn().opacity).greaterThan(0).and.lessThan(1)
          expect(drawn().moved).deep.equals([])
          await settle(300)
          expect(drawn()).deep.equals({ opacity: 1, moved: [] })
          await redraw(bases(false))
          await settle(48)
          expect(drawn().opacity).greaterThan(0).and.lessThan(1)
          expect(drawn().moved).deep.equals([])
          await settle(300)
          expect(first()).equals(null)
        } finally {
          restoreMotion()
        }
      })
    )

  it('shows an empty runner roster and actionable setup errors without fabricating a player', async () => {
    const session = scoringSession(gameFixture)
    session.liveData.boxscore.teams.away.battingOrder = []
    await mount(sheet({ mode: 3, session, problem: 'Try another base' }))
    expect(document.body.textContent).includes(
      'No eligible players in the batting order.'
    )
    expect(document.body.textContent).includes('Try another base')
    await redraw(sheet({ mode: 'settings', problem: 'Please try again' }))
    expect(document.body.textContent).includes('Please try again')
  })
  it('asks for a runner two to a row, and takes the choice back to the setup in the same sheet', async () => {
    const calls: string[] = []
    const session = scoringSession(gameFixture)
    session.gameData.players[9].jersey = ''
    const drawn = (
      mode: 'settings' | 'bases' | number | undefined
    ): React.ReactElement =>
      sheet({
        mode,
        session,
        onPlace: () => calls.push('place'),
        onOuts: outs => calls.push(`outs ${outs}`),
        onClose: () => calls.push('close'),
        onChoose: id => calls.push(`runner ${id}`),
        onBack: () => calls.push('back')
      })
    await mount(drawn(2))
    const options = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Select runner"]')
    ]
    expect(options.length).greaterThan(2)
    for (const [index, option] of options.entries()) {
      expect(window.getComputedStyle(option).backgroundColor).equals(
        'rgb(102, 102, 102)'
      )
      const row = option.parentElement!.parentElement!
      expect(row.childElementCount, 'a row keeps two columns').equals(2)
      expect(window.getComputedStyle(row).gap).equals('16px')
      expect(row.contains(options[index - (index % 2)])).equals(true)
    }
    await step(() => {
      options[0].click()
    })
    expect(calls.at(-1)).match(/^runner \d+$/)
    await step(() => {
      node('Cancel')!.click()
    })
    expect(calls.at(-1)).equals('back')
    expect(node('End Game')).equals(null)

    const open = document.querySelector('[data-testid="Scoring sheet"]')
    await redraw(drawn('settings'))
    await settle(300)
    expect(document.querySelector('[data-testid="Scoring sheet"]')).equals(open)
    expect(document.querySelector('[aria-label^="Select runner"]')).equals(null)
    await step(() => {
      node('Place runner on base')!.click()
    })
    expect(calls.at(-1)).equals('place')
    await step(() => {
      node('Set Outs 2')!.click()
    })
    expect(calls.at(-1)).equals('outs 2')
    await step(() => {
      node('Cancel')!.click()
    })
    expect(calls.at(-1)).equals('close')
    expect(node('End Game')).equals(null)

    // The bases are chosen on the field, with the sheet gone.
    await redraw(drawn('bases'))
    await settle()
    expect(document.querySelector('[data-testid="Scoring sheet"]')).equals(null)
  })
})
