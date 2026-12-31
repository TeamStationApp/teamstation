import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { pass } from '../../test/easedIn'
import { preferMotion } from '../../test/gameFormDom'
import { scoringSession } from '../../test/scoringSession'
import { onSteadyClock } from '../../test/steadyClock'
import { fittedTextScale } from '../components/fittedText'
import { ModalHoldContext } from '../components/Modal'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { lineupQrFixture4 } from './lineupQr.fixtures'
import { encodeLineupQr } from './lineupQrCodec'
import { createGuest } from './lineupShareSheet.test'
import type { QrScannerProps } from './qrScannerProps'
import {
  ROSTER_MODE_LABELS,
  rosterBandGap,
  RosterEditor,
  type RosterEditorDraft,
  rosterFooterDrop,
  rosterFooterSizes,
  rosterModes,
  rosterPillModes
} from './RosterEditor'
import { ROSTER_SAVE_FIT, rosterFooterRoom } from './RosterFooterBar'
import { NOTICE_TEXT_AREA } from './scoringControlStyle'
import { copyState, initialScoringState } from './scoringMachine'
import { ScoringNoticeBand, ScoringSheetHeight } from './ScoringSheet'
import type { ScoringSessionState } from './scoringTypes'

let root: Root | undefined
let host: HTMLDivElement
const render = async (
  element: React.ReactElement,
  sheetHeight?: number
): Promise<void> => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        {sheetHeight == null ? (
          element
        ) : (
          <ScoringSheetHeight.Provider value={sheetHeight}>
            {element}
          </ScoringSheetHeight.Provider>
        )}
      </ThemeProvider>
    )
  })
}
/** Longer than any fade or move on the screen. */
const settled = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 400))
  })
}
const node = (label: string): HTMLElement | null =>
  host.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const click = async (label: string): Promise<void> => {
  const found = node(label)
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
  })
  await settled()
}
const tabs = (): string[] =>
  [...host.querySelectorAll('[role="tab"]')].map(
    tab => tab.getAttribute('aria-label') ?? ''
  )
const testId = (id: string): HTMLElement | null =>
  host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const fresh = (): ReturnType<typeof initialScoringState> =>
  initialScoringState(scoringSession(gameFixture))
/** The rgb() a browser computes for a #rrggbb colour. */
const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`

describe('roster screen bottom bar and slider', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  it('labels the tabs Roster, Lineup and Defense, with a Box Score pill first and Plan last for a coach', async function () {
    expect(rosterModes('scorekeeper')).deep.equals([
      'editRoster',
      'lineup',
      'defense'
    ])
    expect(rosterModes('coach')).deep.equals([
      'boxScore',
      'editRoster',
      'lineup',
      'defense',
      'plan'
    ])
    // The box score is a pill of its own, not one of the tabs.
    expect(rosterPillModes('scorekeeper')).deep.equals(
      rosterModes('scorekeeper')
    )
    expect(rosterPillModes('coach')).deep.equals([
      'editRoster',
      'lineup',
      'defense',
      'plan'
    ])
    expect(ROSTER_MODE_LABELS).deep.equals({
      boxScore: 'Box Score',
      editRoster: 'Roster',
      lineup: 'Lineup',
      defense: 'Defense',
      plan: 'Plan'
    })
    await render(<RosterEditor state={fresh()} onSave={() => undefined} />)
    expect(tabs()).deep.equals([
      'Away Team',
      'Home Team',
      'Roster',
      'Lineup',
      'Defense'
    ])
    // The visible words are the accessible names.
    for (const label of ['Roster', 'Lineup', 'Defense'])
      expect(node(label)!.textContent).equals(label)
    // The roster first: who is on the team, and how to add somebody.
    expect(node('Roster')!.getAttribute('aria-selected')).equals('true')
    expect(testId('Box Score pill')).equals(null)
    await act(async () => {
      root!.unmount()
    })
    host.remove()
    await render(
      <RosterEditor
        state={fresh()}
        audience="coach"
        fixedSide="home"
        renderBoxScore={() => <Text>Line score</Text>}
        onSave={() => undefined}
      />
    )
    expect(tabs()).deep.equals([
      'Box Score',
      'Roster',
      'Lineup',
      'Defense',
      'Plan'
    ])
    expect(testId('Box Score pill')!.getAttribute('aria-label')).equals(
      'Box Score'
    )
  })

  it('ends the roster with Create Player and Add Existing Player rows, and Create Player opens the player sheet', async function () {
    await render(<RosterEditor state={fresh()} onSave={() => undefined} />)
    const add = node('Create Player')!
    expect(add.getAttribute('role')).equals('button')
    expect(add.textContent).includes('Create Player').and.includes('›')
    // Create Player wears the head and shoulders with a plus, Add Existing
    // Player the magnifying glass, each with only a chevron after it.
    expect(add.querySelector('[data-testid="addPersonGlyph"]')).not.equals(null)
    const existing = node('Add Existing Player')!
    expect(existing.textContent).equals('searchAdd Existing Player›')
    expect(existing.querySelector('[data-testid="addPersonGlyph"]')).equals(
      null
    )
    // Nothing opens it yet without a way to search.
    expect(existing.getAttribute('aria-disabled')).equals('true')
    // The two rows end the list, after the last player.
    const list = testId('Edit roster players')!
    const cards = [...list.querySelectorAll('[role="button"]')].map(
      card => card.getAttribute('aria-label') ?? ''
    )
    expect(cards.slice(-2)).deep.equals([
      'Create Player',
      'Add Existing Player'
    ])
    // The footer no longer carries a text action.
    expect(testId('Roster footer bar')!.textContent).not.includes(
      'Create Player'
    )
    const field = (): Element | null =>
      document.querySelector('[aria-label="First Name"]')
    expect(field()).equals(null)
    await click('Create Player')
    expect(field()).not.equals(null)
    const close = [
      ...document.querySelectorAll<HTMLElement>('[aria-label="Cancel"]')
    ].at(-1)!
    await act(async () => {
      close.click()
    })
    await pass(50)
    expect(field()).equals(null)
  })

  it('hides the microphone when the server does not dictate', async function () {
    await render(<RosterEditor state={fresh()} onSave={() => undefined} />)
    expect(testId('Roster mic')).equals(null)
    // Its column is there, with no width and no share of the gap.
    const bar = testId('Roster footer bar')!
    const column = testId('Roster mic column')!
    expect([...bar.children].indexOf(column)).equals(1)
    expect(column.childElementCount).equals(0)
    expect(column.style.width).equals('0px')
    expect(column.style.marginLeft).equals('-12px')
    expect(bar.textContent).equals('chevron_leftBackSave Rosters')
  })

  it('centres a round microphone, twelve points taller than Save Rosters', async function () {
    expect(rosterFooterSizes(false, false)).deep.equals({ save: 36, mic: 48 })
    expect(rosterFooterSizes(true, false)).deep.equals({ save: 36, mic: 48 })
    expect(rosterFooterSizes(true, true)).deep.equals({ save: 28, mic: 40 })
    await render(
      <RosterEditor
        state={fresh()}
        dictationAvailable
        onSave={() => undefined}
      />
    )
    const bar = testId('Roster footer bar')!
    const [left, column, right] = [...bar.children] as HTMLElement[]
    expect(column.getAttribute('data-testid')).equals('Roster mic column')
    expect(column.style.width).equals('48px')
    expect(column.style.marginLeft).equals('0px')
    const mic = testId('Roster mic')!
    expect(column.contains(mic)).equals(true)
    expect(left.style.flexGrow).equals('1')
    expect(right.style.flexGrow).equals('1')
    expect(bar.style.alignItems).equals('center')
    expect(right.style.height).equals('36px')
    expect(left.style.height).equals('36px')
    expect(mic.style.width).equals('48px')
    expect(mic.style.height).equals('48px')
    expect(mic.style.borderTopLeftRadius).equals('24px')
    expect(mic.querySelector('[aria-label]')).equals(null)
    await act(async () => {
      root!.unmount()
    })
    host.remove()
    // A short sheet shrinks the Defense tab's Save, and the microphone with it.
    await render(
      <RosterEditor
        state={fresh()}
        dictationAvailable
        onSave={() => undefined}
      />,
      260
    )
    await click('Defense')
    const save = testId('Roster footer bar')!.lastElementChild as HTMLElement
    expect(save.style.height).equals('28px')
    expect(testId('Roster mic')!.style.width).equals('40px')
  })

  it('shrinks Save Rosters’ and Cancel’s labels together to fit a narrow bar whole, down to three quarters of their size, and keeps their height', async function () {
    // Its 87 points in 72 of room on a 320-point screen.
    expect(fittedTextScale(87, 72, ROSTER_SAVE_FIT)).equals(0.81)
    expect(fittedTextScale(87, 87, ROSTER_SAVE_FIT)).equals(1)
    expect(fittedTextScale(87, 200, ROSTER_SAVE_FIT)).equals(1)
    expect(fittedTextScale(87, 40, ROSTER_SAVE_FIT)).equals(0.75)
    // Nothing measured yet: full size.
    expect(fittedTextScale(0, 72, ROSTER_SAVE_FIT)).equals(1)
    expect(fittedTextScale(87, 0, ROSTER_SAVE_FIT)).equals(1)
    // The microphone has its place in the room before it has come.
    expect(rosterFooterRoom(288, 48, true)).equals(108)
    expect(rosterFooterRoom(288, 48, false)).equals(138)
    expect(rosterFooterRoom(0, 48, true)).equals(0)
    for (const audience of ['scorekeeper', 'coach'] as const) {
      await render(
        <RosterEditor
          state={fresh()}
          audience={audience}
          {...(audience === 'coach' ? { fixedSide: 'away' as const } : {})}
          dictationAvailable
          onSave={() => undefined}
        />
      )
      const labelOf = (name: string): HTMLElement =>
        [...node(name)!.querySelectorAll<HTMLElement>('[dir="auto"]')].at(-1)!
      const sizes = (): number[] =>
        [...(audience === 'coach' ? [] : ['Back']), 'Save Rosters'].map(name =>
          parseFloat(getComputedStyle(labelOf(name)).fontSize)
        )
      for (const size of sizes()) expect(size).equals(14)
      // The test page has no layout: the widths a browser reads.
      const lay = async (testID: string, width: number): Promise<void> => {
        await act(async () => {
          ;(
            host.querySelector(`[data-testid="${testID}"]`) as unknown as {
              __reactLayoutHandler: (event: unknown) => void
            }
          ).__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width, height: 36 } }
          })
        })
      }
      // Save Rosters' 87 points and Cancel's 48, at full size, each in half
      // of what a 288-point bar leaves beside the microphone and both gaps:
      // 108, so 72 inside the pill's padding. All shrink alike.
      await lay('Roster footer label 0', 48)
      await lay('Roster footer label 1', 87)
      await lay('Roster footer label 2', 34)
      await lay('Roster footer bar', 288)
      for (const size of sizes()) expect(size).closeTo(14 * 0.81, 0.001)
      expect(testId('Roster cancel box')!.style.height).equals('36px')
      // A wider bar again: full size.
      await lay('Roster footer bar', 472)
      for (const size of sizes()) expect(size).equals(14)
      // Never below three quarters.
      await lay('Roster footer bar', 192)
      for (const size of sizes()) expect(size).closeTo(14 * 0.75, 0.001)
      // The full-size copies are hidden from screen readers.
      const copy = host.querySelector('[data-testid="Roster footer label 0"]')!
      expect(copy.closest('[aria-hidden="true"]')).not.equals(null)
      await act(async () => {
        root!.unmount()
      })
      host.remove()
    }
  })

  for (const audience of ['scorekeeper', 'coach'] as const)
    it(`puts the ${audience}’s Cancel, a red button as large as Save Rosters, left of the microphone`, async function () {
      const closes: number[] = []
      const reloads: ScoringSessionState[] = []
      const state = fresh()
      const order = state.session.liveData.boxscore.teams.away.battingOrder
      const last = state.session.gameData.players[order.at(-1)!].fullName
      await render(
        <RosterEditor
          state={state}
          audience={audience}
          defaultSide="away"
          {...(audience === 'coach' ? { fixedSide: 'away' as const } : {})}
          dictationAvailable
          onClose={() => closes.push(1)}
          onReload={base => reloads.push(base)}
          onSave={() => undefined}
        />
      )
      const bar = testId('Roster footer bar')!
      // Nothing to cancel: a scorekeeper goes back, and a coach has only his
      // screen's own way out.
      expect(testId('Roster cancel')).equals(null)
      expect(testId('Roster back') != null).equals(audience === 'scorekeeper')
      if (audience === 'scorekeeper') {
        const back = testId('Roster back')!
        expect(back).equals(node('Back'))
        const look = getComputedStyle(back)
        expect(back.style.backgroundColor).equals('rgba(0, 0, 0, 0)')
        expect(look.borderTopWidth).equals('1px')
        expect(look.borderTopColor).equals(rgb('#ffffff'))
        expect(back.textContent).equals('chevron_leftBack')
      } else expect(testId('Roster cancel box')!.textContent).equals('')
      await click('Lineup')
      await click(`Remove ${last}`)
      expect(testId('Roster back')).equals(null)
      const cancel = testId('Roster cancel')!
      expect(cancel).equals(node('Cancel'))
      expect(bar.contains(cancel)).equals(true)
      const mic = testId('Roster mic')!
      expect(
        cancel.compareDocumentPosition(mic) & Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      expect(
        mic.compareDocumentPosition(node('Save Rosters')!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      // A red button with white words, in a box as tall and as wide as Save
      // Rosters' own: each fills its half of the bar.
      const save = node('Save Rosters')!
      expect(cancel.getAttribute('role')).equals('button')
      expect(getComputedStyle(cancel).backgroundColor).equals(
        rgb(getTheme().scoringOutColor)
      )
      expect(getComputedStyle(cancel.firstElementChild!).color).equals(
        rgb('#ffffff')
      )
      expect(getComputedStyle(save.firstElementChild!).color).equals(
        rgb('#ffffff')
      )
      expect(cancel.style.borderTopLeftRadius).equals(
        save.style.borderTopLeftRadius
      )
      for (const property of ['fontFamily', 'fontSize', 'fontWeight'] as const)
        expect(
          getComputedStyle(cancel.firstElementChild!)[property],
          property
        ).equals(getComputedStyle(save.firstElementChild!)[property])
      const [left, , right] = [...bar.children] as HTMLElement[]
      expect(left.contains(cancel)).equals(true)
      expect(right.contains(save)).equals(true)
      expect(left.style.height).equals('36px')
      expect(right.style.height).equals('36px')
      expect(left.style.flexGrow).equals('1')
      expect(right.style.flexGrow).equals('1')
      // Nothing is left below the bar.
      const footer = testId('Roster footer')!
      expect(footer.lastElementChild).equals(bar)
      // Cancel puts the batter back and stays on the screen, clean again.
      await click('Cancel')
      expect(reloads).length(1)
      expect(reloads[0].liveData.boxscore.teams.away.battingOrder).deep.equals(
        order
      )
      expect(closes).deep.equals([])
      expect(node(`Remove ${last}`)).not.equals(null)
      expect(testId('Roster cancel')).equals(null)
      expect(node('Save Rosters')!.getAttribute('aria-disabled')).equals('true')
      if (audience === 'coach') return
      await click('Back')
      expect(closes).deep.equals([1])
    })

  it('lowers the bar ten points into the bottom safe area, or the whole of a smaller one', async function () {
    expect(rosterFooterDrop({ bottom: 34 })).equals(10)
    expect(rosterFooterDrop({ bottom: 6 })).equals(6)
    expect(rosterFooterDrop({ bottom: 0 })).equals(0)
    await render(
      <RosterEditor state={fresh()} bottomInset={34} onSave={() => undefined} />
    )
    expect(testId('Roster footer bar')!.style.marginBottom).equals('-10px')
    await act(async () => {
      root!.unmount()
    })
    host.remove()
    // A browser has no inset: nothing moves.
    await render(<RosterEditor state={fresh()} onSave={() => undefined} />)
    const margin = testId('Roster footer bar')!.style.marginBottom
    expect(margin === '' ? 0 : Number.parseFloat(margin)).equals(0)
  })

  it('keeps the scorekeeper’s bar and its buttons clear above a sheet’s notice band, lowering it into nothing, and the coach’s drop where there is none', async function () {
    const bar = (): { margin: number; gap: number } => {
      const style = testId('Roster footer bar')!.style
      const px = (value: string): number =>
        value === '' ? 0 : Number.parseFloat(value)
      // RN Web writes a drop of 0 as -0px.
      return {
        margin: px(style.marginBottom) + 0,
        gap: px(style.paddingBottom)
      }
    }
    // The inset lies under the strip: the bar stands a rem clear of the
    // band, as a page's last card stands over the floating bar, so the strip
    // never touches Cancel, Save Rosters or the microphone, whatever the
    // inset (an iPhone's 34, an Android phone's 48 with its button bar).
    for (const inset of [34, 48]) {
      await render(
        <ScoringNoticeBand.Provider value={NOTICE_TEXT_AREA}>
          <RosterEditor
            state={fresh()}
            bottomInset={inset}
            onSave={() => undefined}
          />
        </ScoringNoticeBand.Provider>
      )
      expect(bar(), `inset ${inset}`).deep.equals({
        margin: 0,
        gap: rosterBandGap(getTheme())
      })
      expect(bar().gap).equals(16)
      await act(async () => {
        root!.unmount()
      })
      host.remove()
    }
    // No band (the coach's screen, or any sheet without a notice): the
    // drop is today's.
    await render(
      <ScoringNoticeBand.Provider value={0}>
        <RosterEditor
          state={fresh()}
          audience="coach"
          fixedSide="home"
          bottomInset={34}
          onSave={() => undefined}
        />
      </ScoringNoticeBand.Provider>
    )
    expect(bar()).deep.equals({
      margin: -rosterFooterDrop({ bottom: 34 }),
      gap: 0
    })
    expect(bar().margin).equals(-10)
  })

  it('draws dictation’s own control in the microphone’s place, and its chat over the top of the screen', async function () {
    await render(
      <RosterEditor
        state={fresh()}
        dictation={{
          control: <Text accessibilityLabel="Round control">mic</Text>,
          chat: <Text accessibilityLabel="Roster chat">said</Text>
        }}
        onSave={() => undefined}
      />
    )
    const mic = testId('Roster mic')!
    expect(mic.style.width).equals('48px')
    expect(mic.querySelector('[aria-label="Round control"]')).not.equals(null)
    // An overlay at the top, above the footer: it takes no room of its own.
    const chat = node('Roster chat')!
    const overlay = testId('Roster chat overlay')!
    expect(overlay.contains(chat)).equals(true)
    expect(overlay.style.position).equals('absolute')
    expect(overlay.style.top).equals('0px')
    expect(overlay.contains(testId('Roster editor top'))).equals(false)
    expect(overlay.contains(testId('Roster footer'))).equals(false)
    const footer = testId('Roster footer') as unknown as {
      __reactLayoutHandler: (event: unknown) => void
    }
    await act(async () => {
      footer.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 60 } }
      })
    })
    // Clear of the footer and the gap above it.
    expect(testId('Roster chat overlay')!.style.bottom).equals('68px')
  })

  it('lights Save Rosters only while the draft differs from the game', async function () {
    const state = fresh()
    const order = state.session.liveData.boxscore.teams.away.battingOrder
    const last = state.session.gameData.players[order.at(-1)!].fullName
    const first = state.session.gameData.players[order[0]].fullName
    let saved = 0
    await render(
      <RosterEditor
        state={state}
        defaultSide="away"
        onSave={() => {
          saved++
        }}
      />
    )
    const disabled = (): string | null =>
      node('Save Rosters')!.getAttribute('aria-disabled')
    expect(disabled()).equals('true')
    await click('Lineup')
    // Taking the last batter out changes the lineup; putting him back at the
    // end restores it, by hand, and Save dims again.
    await click(`Remove ${last}`)
    expect(disabled()).equals(null)
    await click(`Add ${last} to Lineup`)
    expect(disabled()).equals('true')
    await click('Save Rosters')
    expect(saved).equals(0)
    // The first batter put back at the end is a new order.
    await click(`Remove ${first}`)
    await click(`Add ${first} to Lineup`)
    expect(disabled()).equals(null)
    await click('Save Rosters')
    expect(saved).equals(1)
  })

  it('lights Save Rosters with no change while a default waits to be applied, and saves it as it stands', async function () {
    const state = fresh()
    const order = state.session.liveData.boxscore.teams.away.battingOrder
    const last = state.session.gameData.players[order.at(-1)!].fullName
    const saved: number[][] = []
    await render(
      <RosterEditor
        state={state}
        defaultSide="away"
        defaultWaiting
        onSave={draft => {
          saved.push([...draft.liveData.boxscore.teams.away.battingOrder])
        }}
      />
    )
    const disabled = (): string | null =>
      node('Save Rosters')!.getAttribute('aria-disabled')
    expect(disabled()).equals(null)
    await click('Lineup')
    // A change made and undone by hand leaves it lit.
    await click(`Remove ${last}`)
    await click(`Add ${last} to Lineup`)
    expect(disabled()).equals(null)
    await click('Save Rosters')
    expect(saved).deep.equals([order])
  })

  it('keeps Save Rosters dim for a waiting default that does not validate', async function () {
    const state = fresh()
    const defense = state.session.liveData.boxscore.teams.away.defense
    // A saved duplicate can come from a merge; an opposing defender is invalid.
    defense.C = state.session.liveData.boxscore.teams.home.defense.P
    await render(
      <RosterEditor
        state={state}
        defaultSide="away"
        defaultWaiting
        onSave={() => undefined}
      />
    )
    expect(node('Save Rosters')!.getAttribute('aria-disabled')).equals('true')
  })
  it('accepts retained defensive placements that share a merged identity', async function () {
    const state = fresh()
    const defense = state.session.liveData.boxscore.teams.away.defense
    defense.C = defense.P
    let saved = false
    await render(
      <RosterEditor
        state={state}
        defaultSide="away"
        defaultWaiting
        onSave={() => {
          saved = true
        }}
      />
    )
    expect(node('Save Rosters')!.getAttribute('aria-disabled')).equals(null)
    await click('Save Rosters')
    expect(saved).equals(true)
  })
})

describe('the roster footer’s motion', function () {
  onSteadyClock()
  let restore: () => void = () => undefined
  let show: (props: Partial<React.ComponentProps<typeof RosterEditor>>) => void
  function Page(): React.ReactElement {
    const [props, setProps] = React.useState<
      Partial<React.ComponentProps<typeof RosterEditor>>
    >({})
    show = next => {
      setProps(held => ({ ...held, ...next }))
    }
    return (
      <RosterEditor
        state={initial}
        defaultSide="away"
        onSave={() => undefined}
        {...props}
      />
    )
  }
  let initial = fresh()
  const start = async (): Promise<void> => {
    initial = fresh()
    restore = preferMotion(false)
    await render(<Page />)
    await settled()
  }
  const update = async (
    props: Partial<React.ComponentProps<typeof RosterEditor>>
  ): Promise<void> => {
    await act(async () => {
      show(props)
    })
  }
  const part = async (milliseconds: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  const last = (): string => {
    const { teams } = initial.session.liveData.boxscore
    return initial.session.gameData.players[teams.away.battingOrder.at(-1)!]
      .fullName
  }
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    restore()
  })

  it('makes room for a microphone that comes late, easing it open', async function () {
    await start()
    const column = (): CSSStyleDeclaration => testId('Roster mic column')!.style
    expect(column().width).equals('0px')
    await update({ dictationAvailable: true })
    await part(60)
    const width = parseFloat(column().width)
    const margin = parseFloat(column().marginLeft)
    expect(Number(column().opacity)).greaterThan(0).and.lessThan(1)
    expect(width).greaterThan(0).and.lessThan(48)
    expect(margin).greaterThan(-12).and.lessThan(0)
    // Whole while its column opens, and dead until there is room.
    expect(testId('Roster mic')!.style.width).equals('48px')
    expect(column().pointerEvents).equals('none')
    await settled()
    expect(column().width).equals('48px')
    expect(column().marginLeft).equals('0px')
    expect(column().opacity).equals('1')
    expect(column().pointerEvents).not.equals('none')
    // A redraw in place moves nothing.
    await update({ redraws: 1 })
    expect(column().width).equals('48px')
    await update({ dictationAvailable: false })
    await settled()
    expect(column().width).equals('0px')
  })

  it('fades Back into Cancel and back in one box, the old one dead', async function () {
    await start()
    await click('Lineup')
    await act(async () => {
      node(`Remove ${last()}`)!.click()
    })
    const box = testId('Roster cancel box')!
    expect(box.textContent).includes('Back').and.includes('Cancel')
    const back = testId('Roster back')!
    expect(back.closest('[aria-hidden="true"]')).not.equals(null)
    await settled()
    expect(box.textContent).equals('Cancel')
    await act(async () => {
      node('Cancel')!.click()
    })
    expect(testId('Roster cancel')!.closest('[aria-hidden="true"]')).not.equals(
      null
    )
    await settled()
    expect(box.textContent).equals('chevron_leftBack')
  })

  it('offers Cancel for a draft that does not validate, beside a dark Save Rosters drawn at half', async function () {
    await start()
    // The pitcher behind the plate as well.
    const draft = copyState(initial.session)
    const { defense } = draft.liveData.boxscore.teams.away
    defense.C = defense.P
    await update({
      redraws: 1,
      initialDraft: { draft, side: 'away', mode: 'defense' }
    })
    await settled()
    expect(node('Save Rosters')!.getAttribute('aria-disabled')).equals('true')
    expect(testId('Roster cancel')).not.equals(null)
    let opacity = 1
    for (
      let at: HTMLElement | null = node('Save Rosters');
      at != null && at !== testId('Roster footer bar');
      at = at.parentElement
    ) {
      const own = getComputedStyle(at).opacity
      opacity *= own === '' ? 1 : Number(own)
    }
    expect(opacity).equals(0.5)
  })

  it('says why a save was refused until the draft changes, is cancelled, redrawn or saved', async function () {
    await start()
    let refuse = true
    await update({
      onSave: async () => {
        if (refuse) throw new Error('The game is locked')
      }
    })
    const said = (): boolean =>
      String(testId('Roster footer')!.textContent).includes(
        'The game is locked'
      )
    await click('Lineup')
    const names = initial.session.gameData.players
    const order = [
      ...initial.session.liveData.boxscore.teams.away.battingOrder
    ].map(id => names[id].fullName)
    await click(`Remove ${order[0]}`)
    await click(`Add ${order[0]} to Lineup`)
    await click('Save Rosters')
    expect(said()).equals(true)
    // An edit.
    await click(`Remove ${order[1]}`)
    await click(`Add ${order[1]} to Lineup`)
    expect(said()).equals(false)
    // Cancel.
    await click('Save Rosters')
    expect(said()).equals(true)
    await click('Cancel')
    expect(said()).equals(false)
    // A redraw.
    await click(`Remove ${order[0]}`)
    await click(`Add ${order[0]} to Lineup`)
    await click('Save Rosters')
    expect(said()).equals(true)
    await update({ redraws: 1 })
    await settled()
    expect(said()).equals(false)
    // The next save, as it is sent.
    await click(`Remove ${order[0]}`)
    await click(`Add ${order[0]} to Lineup`)
    await click('Save Rosters')
    expect(said()).equals(true)
    refuse = false
    await click('Save Rosters')
    expect(said()).equals(false)
  })
})

/** A camera the test drives, as Share Lineup's scan step sees one. */
const camera: { props?: QrScannerProps } = {}
function FakeScanner(props: QrScannerProps): null {
  camera.props = props
  return null
}
const scanner = { component: FakeScanner, supported: true, devBuild: false }
const SHARE = 'Share or import team lineup'
/** The Roster tab's share row, which opens Share Lineup. */
const openShare = async (): Promise<void> => {
  await click('Roster')
  await click(SHARE)
}
/** A control in an open sheet, which renders outside the editor's host. */
const tap = async (label: string): Promise<void> => {
  const found = [
    ...document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
  ].at(-1)
  expect(found, label).not.equals(undefined)
  await act(async () => {
    found!.click()
  })
}

describe('roster screen Share Lineup', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    camera.props = undefined
    document.body.innerHTML = ''
  })

  it('leads the Roster tab with a share row styled as a player row', async function () {
    await render(<RosterEditor state={fresh()} onSave={() => undefined} />)
    await click('Roster')
    const list = testId('Edit roster players')!
    const cards = list.querySelectorAll<HTMLElement>('[role="button"]')
    expect(cards[0].getAttribute('aria-label')).equals(SHARE)
    // One bold title, then the chevron.
    // A hidden copy measures the title, which the line shown follows.
    expect(cards[0].textContent).equals(`${SHARE}${SHARE}›`)
    const title = testId('Share lineup title')!
    const line = [...title.querySelectorAll<HTMLElement>('[dir="auto"]')].at(
      -1
    )!
    expect(line.textContent).equals(SHARE)
    expect(getComputedStyle(line).fontWeight).equals('700')
    // The same box as a jersey's, with the QR in the jersey number's mint.
    const box = testId('Share lineup badge')!
    const jersey = list.querySelector<HTMLElement>(
      '[data-testid^="Jersey badge"]'
    )!
    for (const property of [
      'width',
      'height',
      'backgroundColor',
      'borderColor',
      'borderRadius'
    ] as const)
      expect(getComputedStyle(box)[property], property).equals(
        getComputedStyle(jersey)[property]
      )
    const number = jersey.querySelector<HTMLElement>('[dir="auto"]')!
    expect(number.textContent).matches(/^#\d+$/)
    const mint = getComputedStyle(number).color
    const glyph = box.querySelector<SVGElement>(
      '[data-testid="lineupQrGlyph-qr"]'
    )!
    expect(rgb(glyph.querySelector('path')!.getAttribute('stroke')!)).equals(
      mint
    )
    // As wide as the badge's inside, so its squares leave half the margin.
    expect(glyph.getAttribute('width')).equals('54')
    // Share Lineup has left the footer: Back and Save Rosters, on one row.
    expect(testId('Roster footer bar')!.textContent).equals(
      'chevron_leftBackSave Rosters'
    )
    expect(testId('Roster footer actions')).equals(null)
  })

  it('shares his own lineup and scans only the opponent’s', async function () {
    await render(
      <RosterEditor
        state={fresh()}
        defaultSide="away"
        scorekeeperSide="away"
        lineupScanner={scanner}
        onSave={() => undefined}
      />
    )
    await click('Roster')
    expect(node('Share Team Lineup')).not.equals(null)
    expect(node('Scan to Import Team Lineup')).equals(null)
    expect(node('Share or import team lineup')).equals(null)
    expect(node('Game roster information')).equals(null)
    expect(host.textContent).includes('Tap player to edit.')
    expect(
      testId('Share lineup badge')!.querySelector(
        '[data-testid="lineupQrGlyph-qr"]'
      )
    ).not.equals(null)
    await click('Share Team Lineup')
    expect(document.body.textContent).includes('Share Lineup')
    expect(document.body.textContent).not.includes('Share/Import Lineup')
    expect(
      document.querySelector('[aria-label="Generate QR to share lineup"]')
    ).equals(null)
    expect(
      document.querySelector('[aria-label="Scan QR code to import lineup"]')
    ).equals(null)
    expect(document.querySelector('svg[data-testid="qrCode"]')).not.equals(null)
    await tap('Cancel')
    await click('Home Team')
    expect(node('Scan to Import Team Lineup')).not.equals(null)
    expect(node('Share Team Lineup')).equals(null)
    expect(
      testId('Share lineup badge')!.querySelector(
        '[data-testid="lineupQrGlyph-scan"]'
      )
    ).not.equals(null)
    await click('Scan to Import Team Lineup')
    expect(document.body.textContent).includes('Import Lineup')
    expect(document.body.textContent).not.includes('Share/Import Lineup')
    expect(
      document.querySelector('[aria-label="Generate QR to share lineup"]')
    ).equals(null)
    expect(document.querySelector('svg[data-testid="qrCode"]')).equals(null)
    expect(camera.props).not.equals(undefined)
  })

  it('opens the chooser for the team on the slider', async function () {
    await render(<RosterEditor state={fresh()} onSave={() => undefined} />)
    await openShare()
    expect(document.body.textContent).includes('Share/Import Lineup')
    expect(document.body.textContent).includes('Owls')
    await tap('Cancel')
    await pass(50)
    expect(document.body.textContent).not.includes('Share/Import Lineup')
    await click('Home Team')
    await openShare()
    const heading = document.querySelector('[role="heading"]')!
    expect(heading.textContent).equals('Hawks')
  })

  it('loads a scanned lineup as unsaved changes that Save Rosters keeps', async function () {
    const saves: ScoringSessionState[] = []
    const batters: Array<number | undefined> = []
    const state = fresh()
    await render(
      <RosterEditor
        state={state}
        // A next batter chosen before the scan, whom the import benches.
        initialDraft={{
          draft: state.session,
          side: 'away',
          mode: 'lineup',
          nextBatter: state.session.liveData.boxscore.teams.away.battingOrder[0]
        }}
        lineupScanner={scanner}
        onCreateGuest={createGuest}
        onSave={(draft, nextBatter) => {
          saves.push(draft)
          batters.push(nextBatter)
        }}
      />
    )
    await openShare()
    await tap('Scan QR code to import lineup')
    await act(async () => {
      camera.props!.onCode(lineupQrFixture4.text)
    })
    // The sheet is drawn until a timer has ended its way out.
    await pass(50)
    expect(document.body.textContent).not.includes('Import Lineup')
    const note = 'Imported 12 players · 9 benched'
    expect(host.textContent).includes(note)
    expect(node('Save Rosters')!.getAttribute('aria-disabled')).equals(null)
    // The next change clears the line.
    await click('Remove Corey Seager')
    expect(host.textContent).not.includes(note)
    await click('Save Rosters')
    expect(saves).has.length(1)
    const team = saves[0].liveData.boxscore.teams.away
    expect(team.battingOrder).has.length(10)
    expect(batters).deep.equals([undefined])
  })

  it('drops the line when the team switches, and Cancel discards the import without saving', async function () {
    const saves: ScoringSessionState[] = []
    const reloads: number[] = []
    await render(
      <RosterEditor
        state={fresh()}
        lineupScanner={{ ...scanner, devBuild: undefined }}
        onCreateGuest={createGuest}
        onReload={() => reloads.push(1)}
        onSave={draft => {
          saves.push(draft)
        }}
      />
    )
    await openShare()
    await tap('Scan QR code to import lineup')
    await act(async () => {
      camera.props!.onCode(
        encodeLineupQr({
          ...lineupQrFixture4.lineup,
          h: lineupQrFixture4.lineup.h.slice(0, 1),
          n: []
        })
      )
    })
    expect(host.textContent).includes('Imported 1 player · 2 benched')
    await click('Home Team')
    expect(host.textContent).not.includes('Imported 1 player')
    // Back on the team it was for, the line stays gone.
    await click('Away Team')
    expect(host.textContent).not.includes('Imported 1 player')
    await click('Cancel')
    expect(reloads).deep.equals([1])
    expect(saves).deep.equals([])
  })

  it('drops a scan still making its players when its sheet is closed and the draft cancelled', async function () {
    let answer: () => void = () => undefined
    const until = new Promise<void>(resolve => {
      answer = resolve
    })
    await render(
      <RosterEditor
        state={fresh()}
        lineupScanner={scanner}
        onCreateGuest={async (side, player) => {
          await until
          return await createGuest(side, player)
        }}
        onSave={() => undefined}
      />
    )
    await click('Lineup')
    await click(
      host.querySelector('[aria-label^="Remove "]')!.getAttribute('aria-label')!
    )
    await openShare()
    await tap('Scan QR code to import lineup')
    await act(async () => {
      camera.props!.onCode(lineupQrFixture4.text)
    })
    await tap('Cancel')
    await act(async () => {
      host.querySelector<HTMLElement>('[aria-label="Cancel"]')!.click()
    })
    await pass(400)
    expect(node('Save Rosters')!.getAttribute('aria-disabled')).equals('true')
    await act(async () => {
      answer()
    })
    await pass(400)
    expect(host.textContent).not.includes('Imported')
    expect(node('Save Rosters')!.getAttribute('aria-disabled')).equals('true')
  })

  for (const practice of [false, true])
    it(`${practice ? 'leaves both teams of a practice game alone' : 'has the other team follow the game'} under an unsaved change`, async function () {
      let edit: RosterEditorDraft | undefined
      const editor = (state: ReturnType<typeof fresh>): React.ReactElement => (
        <RosterEditor
          state={state}
          practice={practice}
          onDraftChange={next => {
            edit = next
          }}
          onSave={() => undefined}
        />
      )
      const state = fresh()
      await render(editor(state))
      await click('Lineup')
      await click('Home Team')
      await click(
        host
          .querySelector('[aria-label^="Remove "]')!
          .getAttribute('aria-label')!
      )
      const his = edit!.draft
      const session = copyState(state.session)
      const { battingOrder } = session.liveData.boxscore.teams.away
      const before = [...battingOrder]
      battingOrder.reverse()
      await act(async () => {
        root!.render(
          <ThemeProvider>{editor({ ...state, session })}</ThemeProvider>
        )
      })
      await pass(400)
      expect(edit!.draft.liveData.boxscore.teams.away.battingOrder).deep.equals(
        practice ? before : battingOrder
      )
      expect(edit!.draft.liveData.boxscore.teams.home).deep.equals(
        his.liveData.boxscore.teams.home
      )
    })

  it('follows nothing while it leaves with its sheet', async function () {
    const editor = (
      state: ReturnType<typeof fresh>,
      visible: boolean
    ): React.ReactElement => (
      <ModalHoldContext.Provider
        value={{ visible, onDismiss: () => undefined }}
      >
        <RosterEditor state={state} onSave={() => undefined} />
      </ModalHoldContext.Provider>
    )
    const draw = async (
      state: ReturnType<typeof fresh>,
      visible: boolean
    ): Promise<void> => {
      await act(async () => {
        root!.render(<ThemeProvider>{editor(state, visible)}</ThemeProvider>)
      })
      await pass(400)
    }
    const order = (): Array<string | null> =>
      [...host.querySelectorAll('[aria-label^="Remove "]')].map(button =>
        button.getAttribute('aria-label')
      )
    const state = fresh()
    await render(editor(state, true))
    await click('Lineup')
    await click('Home Team')
    await click(order()[0]!)
    await click('Away Team')
    await pass(400)
    const before = order()
    expect(before.length).greaterThan(1)
    const session = copyState(state.session)
    session.liveData.boxscore.teams.away.battingOrder.reverse()
    await draw({ ...state, session }, false)
    expect(order()).deep.equals(before)
    await draw({ ...state, session }, true)
    expect(order()).deep.equals([...before].reverse())
  })

  for (const end of ['lands', 'fails'] as const)
    it(`loads nothing from a scan that ${end} once its sheet is closed, and has the team scanned follow the game`, async function () {
      let answer: () => void = () => undefined
      const until = new Promise<void>(resolve => {
        answer = resolve
      })
      let edit: RosterEditorDraft | undefined
      const editor = (state: ReturnType<typeof fresh>): React.ReactElement => (
        <RosterEditor
          state={state}
          lineupScanner={scanner}
          onCreateGuest={async (side, player) => {
            await until
            if (end === 'fails') throw new Error('Temporary connection loss')
            return await createGuest(side, player)
          }}
          onDraftChange={next => {
            edit = next
          }}
          onSave={() => undefined}
        />
      )
      const state = fresh()
      await render(editor(state))
      // His change is to the home team; the scan is of the visitors.
      await click('Lineup')
      await click('Home Team')
      await click(
        host
          .querySelector('[aria-label^="Remove "]')!
          .getAttribute('aria-label')!
      )
      const his = edit!.draft.liveData.boxscore.teams.home
      await click('Away Team')
      await openShare()
      await tap('Scan QR code to import lineup')
      await act(async () => {
        camera.props!.onCode(lineupQrFixture4.text)
      })
      await tap('Cancel')
      await pass(400)
      // Another device saves the visitors meanwhile.
      const session = copyState(state.session)
      const visitors = (from: ScoringSessionState): number[] =>
        from.liveData.boxscore.teams.away.battingOrder
      const theirs = visitors(session).reverse()
      await act(async () => {
        root!.render(
          <ThemeProvider>{editor({ ...state, session })}</ThemeProvider>
        )
      })
      await pass(400)
      const expectTheirs = (): void => {
        expect(visitors(edit!.base!)).deep.equals(theirs)
        expect(visitors(edit!.draft)).deep.equals(theirs)
        expect(edit!.draft.liveData.boxscore.teams.home).deep.equals(his)
      }
      expectTheirs()
      await act(async () => {
        answer()
      })
      await pass(400)
      expect(host.textContent).not.includes('Imported')
      expectTheirs()
    })

  it('puts a dense Defense tab’s problem on a line of its own above the footer bar', async function () {
    const state = fresh()
    // An edit that puts the pitcher behind the plate as well.
    const draft = copyState(state.session)
    const defense = draft.liveData.boxscore.teams.away.defense
    defense.C = defense.P
    // A wide window: react-native-web reads the document's size.
    const element = document.documentElement
    const width = Object.getOwnPropertyDescriptor(element, 'clientWidth')
    Object.defineProperty(element, 'clientWidth', {
      configurable: true,
      value: 900
    })
    window.dispatchEvent(new window.Event('resize'))
    try {
      await render(
        <RosterEditor
          state={state}
          dictationAvailable
          initialDraft={{ draft, side: 'away', mode: 'defense' }}
          onSave={() => undefined}
        />,
        400
      )
      const bar = testId('Roster footer bar')!
      const [half, column, save] = [...bar.children] as HTMLElement[]
      // Cancel, the microphone and Save Rosters, and nothing else in the bar.
      expect(half.contains(node('Cancel'))).equals(true)
      expect(bar.querySelector('[role="alert"]')).equals(null)
      // The problem, just above the bar.
      const problem = testId('Roster footer problem')!
      expect(problem.getAttribute('role')).equals('alert')
      expect(problem.textContent).includes('invalid or duplicate defender')
      // One line, its whole text its name.
      expect(problem.getAttribute('aria-label')).equals(problem.textContent)
      expect(getComputedStyle(problem).whiteSpace).equals('nowrap')
      expect(getComputedStyle(problem).textOverflow).equals('ellipsis')
      expect(column.contains(testId('Roster mic'))).equals(true)
      expect(save.contains(node('Save Rosters'))).equals(true)
      // It is not also drawn above the bar.
      expect(
        testId('Roster footer')!.querySelectorAll('[role="alert"]')
      ).has.length(1)
      expect(node('Share Lineup')).equals(null)
    } finally {
      if (width == null) Reflect.deleteProperty(element, 'clientWidth')
      else Object.defineProperty(element, 'clientWidth', width)
      window.dispatchEvent(new window.Event('resize'))
    }
  })

  it('offers the coach no share row', async function () {
    await render(
      <RosterEditor
        state={fresh()}
        audience="coach"
        fixedSide="away"
        onSave={() => undefined}
      />
    )
    await click('Roster')
    expect(node(SHARE)).equals(null)
  })
})
