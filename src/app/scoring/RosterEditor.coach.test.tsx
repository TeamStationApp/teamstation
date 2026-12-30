import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { asRosterEntry } from '../../common/api'
import { applyAction } from '../../common/scoring/session'
import { copyState, SELF_PITCH_ID } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { expectEases, layOutAll } from '../../test/easedIn'
import { preferMotion, settle } from '../../test/gameFormDom'
import { scoringSession } from '../../test/scoringSession'
import { steadily } from '../../test/steadyClock'
import { fakeWindowSize } from '../../test/windowSize'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { ThemeProvider } from '../theme/ThemeContext'
import { DefensiveField } from './DefensiveField'
import { guestRenames } from './guestRenames'
import { gameFixture } from './isUnscoredGame.test'
import { RosterEditor, type RosterEditorDraft } from './RosterEditor'
import { initialScoringState } from './scoringMachine'
import { ScoringSheetHeight } from './ScoringSheet'
import type { ScoringSessionState, ScoringState } from './scoringTypes'
import { HeldSheets } from './useHeldSheet'

/** Longer than a sheet takes to leave. */
const SHEET_MS = 700
let root: Root | undefined
let host: HTMLDivElement
const node = (label: string): HTMLElement | null =>
  host.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const click = async (label: string): Promise<void> => {
  const found = node(label)
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
  })
  await settle()
}
/** The drawn field's own drop, read from React's tree: no box here has a size. */
function placeOf(
  within: HTMLElement
): React.ComponentProps<typeof DefensiveField>['onPlace'] {
  interface Fiber {
    type?: unknown
    memoizedProps?: unknown
    return?: Fiber | null
  }
  const drawn = within.querySelector('[data-testid="Defensive field"]')!
  const key = Object.keys(drawn).find(name => name.startsWith('__reactFiber$'))!
  let fiber: Fiber | null | undefined = (
    drawn as unknown as Record<string, Fiber>
  )[key]
  while (fiber != null && fiber.type !== DefensiveField) fiber = fiber.return
  return (fiber!.memoizedProps as React.ComponentProps<typeof DefensiveField>)
    .onPlace
}
const saveDisabled = (): string | null =>
  node('Save Rosters')!.getAttribute('aria-disabled')

describe('the roster screen for a coach', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  const state = initialScoringState(scoringSession(gameFixture))
  const home = state.session.liveData.boxscore.teams.home
  const name = (id: number): string =>
    state.session.gameData.players[id].fullName
  const mount = async (
    props: {
      initialDraft?: RosterEditorDraft
      onReload?: () => void
      onSave?: () => void
      onClose?: () => void
      state?: ScoringState
      sheetHeight?: number
      hiddenTeams?: readonly string[]
    } = {}
  ): Promise<void> => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ScoringSheetHeight.Provider value={props.sheetHeight}>
            <RosterEditor
              state={props.state ?? state}
              audience="coach"
              fixedSide="home"
              renderBoxScore={() => <Text>Line score here</Text>}
              hiddenTeams={props.hiddenTeams}
              initialDraft={props.initialDraft}
              onReload={props.onReload}
              onClose={props.onClose}
              onSave={props.onSave ?? (() => undefined)}
            />
          </ScoringSheetHeight.Provider>
        </ThemeProvider>
      )
    })
  }

  it('shows his side alone, with the box score as a tab', async function () {
    await mount({
      initialDraft: {
        draft: copyState(state.session),
        side: 'away',
        mode: 'boxScore'
      }
    })
    expect(node('Away Team')).equals(null)
    expect(node('Home Team')).equals(null)
    expect(node('Box Score')!.getAttribute('aria-selected')).equals('true')
    expect(host.textContent).includes('Line score here')
    expect(host.querySelector('[aria-label="Batting lineup"]')).equals(null)
    // The box score has no instruction and no lineup of its own on show.
    expect(host.textContent).not.includes('Tap to add to lineup.')
    // The footer is on every tab.
    expect(node('Create Player')).not.equals(null)
    await click('Lineup')
    expect(host.textContent).not.includes('Line score here')
    // His own side, though the draft he came back to named the other.
    expect(node(`Remove ${name(home.battingOrder[0])}`)).not.equals(null)
  })

  it(
    'fades the box score pill’s light in and out',
    steadily(async () => {
      await mount()
      const fill = document.querySelector(
        '[data-testid="Box Score pill fill"]'
      )!
      const pill = (): string => getComputedStyle(fill).backgroundColor
      const idle = pill()
      const seen: string[] = []
      const watch = new window.MutationObserver(() => {
        seen.push(pill())
      })
      watch.observe(fill, { attributes: true })
      await click('Box Score')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 400))
      })
      watch.disconnect()
      const lit = pill()
      expect(lit).not.equals(idle)
      expect(seen.some(color => color !== idle && color !== lit)).equals(true)
    })
  )

  it('draws a long name as its first and last name, each a line of its own at full size', async function () {
    const session = copyState(state.session)
    // Every player of this game bats, so the second is taken out of the
    // lineup to show a roster card.
    const [batter, benched] = home.battingOrder
    Object.assign(session.gameData.players[batter], {
      fullName: 'Ke Bryan Hayes',
      firstName: 'Ke Bryan',
      lastName: 'Hayes',
      jersey: '3'
    })
    Object.assign(session.gameData.players[benched], {
      fullName: 'Christian Encarnacion-Strand',
      firstName: 'Christian',
      lastName: 'Encarnacion-Strand',
      jersey: '4'
    })
    await mount({ state: initialScoringState(session) })
    await click('Lineup')
    await click('Remove Christian Encarnacion-Strand')
    // A name's two lines: the slot, jersey and first name, then the last.
    const linesOf = (card: Element): string[] =>
      [
        ...card.querySelectorAll<HTMLElement>(
          '[data-testid="Roster name"] [dir="auto"]'
        )
      ].map(text => String(text.textContent))
    const lineupCard = host.querySelector('[data-roster-target="lineup-0"]')!
    expect(linesOf(lineupCard)).deep.equals(['1. #3 Ke Bryan ', 'Hayes'])
    // Read whole, the card still says the name as it always did.
    expect(lineupCard.textContent).includes('1. #3 Ke Bryan Hayes')
    const rosterCard = host.querySelector(`[data-roster-player="${benched}"]`)!
    expect(linesOf(rosterCard)).deep.equals([
      '#4 Christian ',
      'Encarnacion-Strand'
    ])
    for (const card of [lineupCard, rosterCard])
      for (const text of card.querySelectorAll<HTMLElement>(
        '[data-testid="Roster name"] [dir="auto"]'
      )) {
        const style = getComputedStyle(text)
        // One line each, at the cards' own 14 points: nothing shrinks.
        expect(style.whiteSpace).equals('nowrap')
        expect(style.textOverflow).equals('ellipsis')
        expect(style.fontSize).equals('14px')
      }
  })

  it('runs the Roster cards from the left margin and the Lineup cards to the right, a rem apart', async function () {
    await mount()
    await click('Lineup')
    const content = (name: string): HTMLElement =>
      host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!
        .firstElementChild as HTMLElement
    for (const name of ['Roster players', 'Batting lineup']) {
      const style = getComputedStyle(content(name))
      expect(style.paddingLeft, name).equals('0px')
      expect(style.paddingRight, name).equals('0px')
    }
    // The row that holds the two columns.
    let row: HTMLElement | null = host.querySelector<HTMLElement>(
      '[aria-label="Batting lineup"]'
    )
    while (row != null && getComputedStyle(row).flexDirection !== 'row')
      row = row.parentElement
    expect(getComputedStyle(row!).gap).equals('16px')
  })

  it('names each fielder on the Defense field by the scoring field’s short name', async function () {
    const session = copyState(state.session)
    const pitcher = home.defense.P!
    Object.assign(session.gameData.players[pitcher], {
      fullName: 'Christian Encarnacion-Strand',
      firstName: 'Christian',
      lastName: 'Encarnacion-Strand',
      jersey: '4'
    })
    await mount({ state: initialScoringState(session) })
    await click('Defense')
    // How much the card shows follows the field's measured height; the name
    // is the same in its text or, on a card too short for it, its label.
    const said = [
      ...host
        .querySelector('[data-testid="Defense P card"]')!
        .querySelectorAll<HTMLElement>('[dir="auto"]')
    ].flatMap(text => [
      String(text.textContent),
      text.getAttribute('aria-label') ?? ''
    ])
    expect(said.some(text => text.endsWith('Christian E'))).equals(true)
    expect(said.join(' ')).not.includes('Encarnacion')
    // A screen reader hears him in full.
    expect(
      host
        .querySelector('[data-roster-target="defense-P"]')!
        .getAttribute('aria-description')
    ).equals('#4 Christian Encarnacion-Strand')
  })

  it('discards a tapped change on Cancel, reloads and is clean again', async function () {
    let reloads = 0
    let closes = 0
    await mount({
      onReload: () => {
        reloads++
      },
      onClose: () => {
        closes++
      }
    })
    const last = name(home.battingOrder.at(-1)!)
    expect(saveDisabled()).equals('true')
    // The sheet opens on the roster; the lineup is a tab away.
    await click('Lineup')
    await click(`Remove ${last}`)
    expect(node(`Remove ${last}`)).equals(null)
    expect(saveDisabled()).equals(null)
    // Cancel is on Save Rosters' row, in the footer bar.
    expect(
      host
        .querySelector('[data-testid="Roster footer bar"]')!
        .contains(node('Cancel'))
    ).equals(true)
    await click('Cancel')
    expect(reloads).equals(1)
    expect(closes).equals(0)
    expect(node(`Remove ${last}`)).not.equals(null)
    expect(saveDisabled()).equals('true')
    // Still on the screen: a coach leaves by the screen's own back chevron.
    expect(node('Lineup')!.getAttribute('aria-selected')).equals('true')
  })

  it('discards a staged change on Cancel too', async function () {
    let reloads = 0
    const staged = copyState(state.session)
    const order = staged.liveData.boxscore.teams.home.battingOrder
    ;[order[0], order[1]] = [order[1], order[0]]
    await mount({
      initialDraft: { draft: staged, side: 'home', mode: 'lineup' },
      onReload: () => {
        reloads++
      }
    })
    expect(saveDisabled()).equals(null)
    await click('Cancel')
    expect(reloads).equals(1)
    expect(saveDisabled()).equals('true')
    expect(
      host.querySelector('[data-roster-target="lineup-0"]')!.textContent
    ).includes(name(home.battingOrder[0]))
  })

  it('explains the roster toggle and offers no lineup QR', async function () {
    await mount()
    await click('Roster')
    expect(host.textContent).includes('Tap player to edit.')
    for (const label of [
      'Share or import team lineup',
      'Share Team Lineup',
      'Scan to Import Team Lineup'
    ])
      expect(node(label), label).equals(null)
    await click('Game roster information')
    expect(document.body.textContent)
      .includes(
        "Toggle a player off to remove them from this current game's roster."
      )
      .and.includes('batting lineup and defensive positions.')
      .and.includes('where all players are rostered by default.')
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Done"]')!.click()
    })
    await settle(SHEET_MS)
    expect(document.body.textContent).not.includes('Toggle a player off')
  })

  it('keeps the game-only player sheet, as his state is not read-only', async function () {
    expect(state.readOnly).not.equals(true)
    await mount()
    await click('Roster')
    const card = host.querySelector<HTMLElement>(
      '[aria-label*="game-only player"]'
    )!
    expect(card.getAttribute('aria-disabled')).not.equals('true')
    await act(async () => {
      card.click()
    })
    expect(document.body.textContent).includes('Edit Player')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[aria-label="Cancel"]')]
        .at(-1)!
        .click()
    })
    await settle(SHEET_MS)
    expect(document.querySelector('[aria-label="Save Player"]')).equals(null)
  })

  /** The lineup column's numbered rows, as their player ids. */
  const lineupIds = (): number[] =>
    Array.from(
      host.querySelectorAll(
        '[data-roster-target^="lineup-"][data-roster-player]'
      )
    ).map(each => Number(each.getAttribute('data-roster-player')))
  /** Whether a text node is drawn whole: no ellipsis, no clipped line. */
  const unclipped = (text: string): boolean => {
    const found = Array.from(
      host.querySelectorAll<HTMLElement>('[data-testid="Lineup header"] *')
    ).find(each => each.textContent === text && each.children.length === 0)
    expect(found, text).not.equals(undefined)
    const style = window.getComputedStyle(found!)
    return style.textOverflow !== 'ellipsis' && style.overflow !== 'hidden'
  }

  it('clears his lineup before the first pitch, the players back on the roster (U26)', async function () {
    // A dense sheet still shows the header, both words whole.
    await mount({ sheetHeight: 300 })
    await click('Lineup')
    expect(unclipped('Lineup')).equals(true)
    expect(unclipped('Clear')).equals(true)
    // The sheet's red, as the Plan and Defense tabs' Clear.
    expect(
      window.getComputedStyle(node('Clear Lineup')!.firstElementChild!).color
    ).equals('rgb(248, 113, 113)')
    const order = [...home.battingOrder]
    expect(lineupIds()).deep.equals(order)
    await click('Clear Lineup')
    expect(lineupIds()).deep.equals([])
    const roster = host.querySelector('[data-roster-target="roster"]')!
    for (const id of order)
      expect(
        roster.querySelector(`[data-roster-player="${id}"]`),
        name(id)
      ).not.equals(null)
    expect(saveDisabled()).equals(null)
  })

  it('offers no Clear and no removal after the first pitch, and marks the slot that bats (U27)', async function () {
    const pitched = initialScoringState(
      applyAction(state.session, { type: 'pitch', call: 'B' }).state
    )
    await mount({ state: pitched })
    await click('Lineup')
    expect(node('Clear Lineup')).equals(null)
    expect(node(`Remove ${name(home.battingOrder[0])}`)).equals(null)
    // The hosts are due to lead off: the bat is on their first slot.
    const bat = host.querySelector('[data-testid="batIcon"]')!
    expect(bat.getAttribute('aria-label')).equals(
      `${name(home.battingOrder[home.battingIndex])} bats`
    )
    expect(
      bat.closest('[data-roster-target]')!.getAttribute('data-roster-target')
    ).equals(`lineup-${home.battingIndex}`)
    expect(host.querySelectorAll('[data-testid="batIcon"]')).lengthOf(1)
    expect(host.textContent).not.includes('Drop here to remove')
  })
  it('draws a hidden team’s player named in full by his public label, and only that team’s', async function () {
    const named = copyState(state.session)
    const id = named.liveData.boxscore.teams.home.battingOrder[0]
    named.gameData.players[id] = {
      ...named.gameData.players[id],
      fullName: 'Shohei Ohtani',
      nameFormat: 'full',
      compactName: 'Shohei O'
    }
    const homeId = named.gameData.teams.home.id
    const awayId = named.gameData.teams.away.id
    for (const [hidden, shown, gone] of [
      [[homeId], 'Shohei O', 'Ohtani'],
      [[awayId], 'Shohei Ohtani', undefined],
      [[], 'Shohei Ohtani', undefined]
    ] as const) {
      await mount({ state: initialScoringState(named), hiddenTeams: hidden })
      await click('Lineup')
      expect(node(`Remove ${shown}`), shown).not.equals(null)
      if (gone != null) expect(host.textContent).not.includes(gone)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host.remove()
    }
  })
  it('opens a hidden team’s guest named in full on his public label, and keeps his name when only the jersey changes', async function () {
    const named = copyState(state.session)
    const guestId = named.liveData.boxscore.teams.home.players.find(
      id => named.gameData.players[id].local
    )!
    expect(guestId, 'a game-only player').not.equals(undefined)
    named.gameData.players[guestId] = {
      ...named.gameData.players[guestId],
      firstName: 'Shohei',
      lastName: 'Ohtani',
      fullName: 'Shohei Ohtani',
      nameFormat: 'full',
      compactName: 'Shohei O'
    }
    const drafts: RosterEditorDraft[] = []
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <RosterEditor
            state={initialScoringState(named)}
            audience="coach"
            fixedSide="home"
            hiddenTeams={[named.gameData.teams.home.id]}
            renderBoxScore={() => <Text>Line score here</Text>}
            onDraftChange={draft => drafts.push(draft)}
            onSave={() => undefined}
          />
        </ThemeProvider>
      )
    })
    await click('Roster')
    const card = host.querySelector<HTMLElement>(
      '[aria-label^="Shohei O,"][aria-label*="game-only player"]'
    )
    expect(card, 'the guest by his public label').not.equals(null)
    await act(async () => {
      card!.click()
    })
    const input = (label: string): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    expect(input('First Name').value).equals('Shohei')
    expect(input('Last Name').value).equals('O')
    expect(document.body.innerHTML).not.includes('Ohtani')
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input('Jersey Number'), '17')
      input('Jersey Number').dispatchEvent(
        new window.Event('input', { bubbles: true })
      )
    })
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Save Player"]')!.click()
    })
    expect(drafts.at(-1)!.draft.gameData.players[guestId]).include({
      firstName: 'Shohei',
      lastName: 'Ohtani',
      fullName: 'Shohei Ohtani',
      jersey: '17'
    })
    expect(document.body.innerHTML).not.includes('Ohtani')
  })
  it('keeps a guest’s name when his sheet opened on his public label and his name is read in full by the save', async function () {
    const named = copyState(state.session)
    const guestId = named.liveData.boxscore.teams.home.players.find(
      id => named.gameData.players[id].local
    )!
    named.gameData.players[guestId] = {
      ...named.gameData.players[guestId],
      firstName: 'Shohei',
      lastName: 'Ohtani',
      fullName: 'Shohei Ohtani',
      nameFormat: 'full',
      compactName: 'Shohei O'
    }
    const opened = initialScoringState(named)
    const drafts: RosterEditorDraft[] = []
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const render = async (hiddenTeams: readonly string[]): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <RosterEditor
              state={opened}
              audience="coach"
              fixedSide="home"
              hiddenTeams={hiddenTeams}
              renderBoxScore={() => <Text>Line score here</Text>}
              onDraftChange={draft => drafts.push(draft)}
              onSave={() => undefined}
            />
          </ThemeProvider>
        )
      })
    }
    // Every team is hidden while the reader's rights are read again.
    await render([named.gameData.teams.home.id])
    await click('Roster')
    const card = host.querySelector<HTMLElement>(
      '[aria-label^="Shohei O,"][aria-label*="game-only player"]'
    )
    expect(card, 'the guest by his public label').not.equals(null)
    await act(async () => {
      card!.click()
    })
    const input = (label: string): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    expect(input('Last Name').value).equals('O')
    // The rights land: his name may be read in full, the sheet still open.
    await render([])
    expect(input('Last Name').value).equals('O')
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input('Jersey Number'), '17')
      input('Jersey Number').dispatchEvent(
        new window.Event('input', { bubbles: true })
      )
    })
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Save Player"]')!.click()
    })
    const saved = drafts.at(-1)!.draft
    expect(saved.gameData.players[guestId]).include({
      firstName: 'Shohei',
      lastName: 'Ohtani',
      fullName: 'Shohei Ohtani',
      jersey: '17'
    })
    expect(guestRenames(named, saved)).deep.equals([])
  })
  it('keeps a guest named in full by his public label when a player is left out', async function () {
    const named = copyState(state.session)
    const guestId = named.liveData.boxscore.teams.home.players.find(
      id => named.gameData.players[id].local
    )!
    expect(guestId, 'a game-only player').not.equals(undefined)
    named.gameData.players[guestId] = {
      ...named.gameData.players[guestId],
      fullName: 'Shohei Ohtani',
      nameFormat: 'full',
      compactName: 'Shohei O'
    }
    const teamId = named.gameData.teams.home.id
    // The rest of the side are his team's roster players.
    const rostered = named.liveData.boxscore.teams.home.players.filter(
      id => id !== guestId
    )
    for (const id of rostered) named.gameData.players[id].local = false
    const rosters = {
      [teamId]: rostered.map(id =>
        asRosterEntry({
          userId: userIdOfGumbo(id),
          gumboId: id,
          shortName: named.gameData.players[id].fullName,
          jersey: named.gameData.players[id].jersey,
          positions: [],
          isPlayer: true,
          role: 'member',
          section: 'player',
          staffRoles: [],
          inheritedFrom: null
        })
      )
    }
    const drafts: RosterEditorDraft[] = []
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <RosterEditor
            state={initialScoringState(named)}
            audience="coach"
            fixedSide="home"
            renderBoxScore={() => <Text>Line score here</Text>}
            rosters={rosters}
            unrostered={{ away: [], home: [] }}
            onRosteredChange={async (side, userId, on) => ({
              away: [],
              home: on ? [] : [rostered[0]]
            })}
            onDraftChange={draft => drafts.push(draft)}
            onSave={() => undefined}
          />
        </ThemeProvider>
      )
    })
    await click('Roster')
    const left = host.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Rostered for this game"]'
    )!
    await act(async () => {
      left.click()
    })
    const last = drafts.at(-1)!.draft
    expect(last.liveData.boxscore.teams.home.players).not.include(rostered[0])
    expect(last.gameData.players[guestId]).include({
      fullName: 'Shohei Ohtani',
      nameFormat: 'full',
      compactName: 'Shohei O'
    })
  })

  it('clears his whole defense, the pitcher too, from the red Clear at the field’s top right (U34)', async function () {
    await mount()
    await click('Defense')
    // No title over the roster cards, and no instruction line: the tab pill
    // still reads Roster, so the old row is looked for by its testID.
    expect(host.querySelector('[data-testid="Defense roster header"]')).equals(
      null
    )
    expect(host.textContent).not.includes('Drag a player into position')
    const field = host.querySelector('[data-testid="Defensive field"]')!
    const clear = node('Clear Defense')!
    expect(field.contains(clear)).equals(true)
    expect(clear.style.position).equals('absolute')
    expect(clear.style.top).equals('4px')
    expect(clear.style.right).equals('4px')
    expect(clear.textContent).equals('Clear')
    expect(
      host
        .querySelector('[data-roster-target="defense-P"]')!
        .getAttribute('data-roster-player')
    ).not.equals(null)
    await click('Clear Defense')
    expect(host.querySelectorAll('[data-roster-target^="defense-"]')).lengthOf(
      9
    )
    expect(
      host.querySelectorAll(
        '[data-roster-target^="defense-"][data-roster-player]'
      )
    ).lengthOf(0)
    expect(saveDisabled()).equals(null)
  })

  it('reads Team at P for his team pitching to itself: a tap empties it, and Cancel brings it back', async function () {
    const session = copyState(state.session)
    session.liveData.boxscore.teams.home.defense.P = SELF_PITCH_ID
    await mount({ state: initialScoringState(session) })
    await click('Defense')
    const square = (): HTMLElement =>
      host.querySelector('[data-roster-target="defense-P"]')!
    expect(square().getAttribute('aria-description')).equals('Team')
    expect(square().getAttribute('data-roster-player')).equals(null)
    expect(host.textContent).not.includes('Team pitches to itself')
    await click('Clear P')
    expect(square().getAttribute('aria-label')).equals('Assign P')
    expect(saveDisabled()).equals(null)
    await click('Cancel')
    expect(square().getAttribute('aria-description')).equals('Team')
    await click('Clear Defense')
    expect(square().getAttribute('aria-label')).equals('Assign P')
  })

  it('gives P to a fielder dropped on Team, and leaves the place they came from empty', async function () {
    const session = copyState(state.session)
    session.liveData.boxscore.teams.home.defense.P = SELF_PITCH_ID
    await mount({ state: initialScoringState(session) })
    await click('Defense')
    const catcher = home.defense.C!
    const holder = (position: string): string | null =>
      host
        .querySelector(`[data-roster-target="defense-${position}"]`)!
        .getAttribute('data-roster-player')
    expect(holder('C')).equals(String(catcher))
    await act(async () => {
      placeOf(host)(catcher, 'P')
    })
    await settle()
    expect(holder('P')).equals(String(catcher))
    expect(holder('C')).equals(null)
    expect(node('Assign C')).not.equals(null)
    expect(saveDisabled()).equals(null)
  })

  it('opens the Defense help from the blue Help at the field’s top left, and a tap outside closes it', async function () {
    await mount()
    await click('Defense')
    const help = node('Defense help')!
    expect(
      host.querySelector('[data-testid="Defensive field"]')!.contains(help)
    ).equals(true)
    expect(help.style.position).equals('absolute')
    expect(help.style.top).equals('4px')
    expect(help.style.left).equals('4px')
    expect(help.textContent).equals('Help')
    const sheetText = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-testid="Help sheet text"]')
    expect(sheetText()).equals(null)
    await click('Defense help')
    expect(sheetText()!.textContent).equals(
      'Tap and drag players into positions.'
    )
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Dismiss sheet"]')!
        .click()
    })
    await settle(SHEET_MS)
    expect(sheetText()).equals(null)
    // Done closes it too.
    await click('Defense help')
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Done"]')!.click()
    })
    await settle(SHEET_MS)
    expect(sheetText()).equals(null)
  })

  it('runs the Defense roster cards from margin to margin, in two columns', async function () {
    await mount()
    await click('Defense')
    await click('Clear Defense')
    const grid = host.querySelector<HTMLElement>(
      '[data-testid="Defense roster grid"]'
    )!
    // No inset either side of the cards.
    const content = grid.closest(
      '[data-roster-target="roster"]'
    )!.parentElement!
    expect(content.style.paddingLeft).equals('0px')
    expect(content.style.paddingRight).equals('0px')
    await act(async () => {
      ;(
        grid as unknown as { __reactLayoutHandler: (event: object) => void }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 370, height: 200 } }
      })
    })
    const cards = [...grid.children] as HTMLElement[]
    expect(cards.length).greaterThan(1)
    for (const card of cards) expect(card.style.width).equals('177px')
    expect(grid.style.columnGap).equals('16px')
  })

  /** His side as roster players, so a switch leaves each on or off. */
  const rosteredHome = (): {
    ids: number[]
    session: ScoringSessionState
    rosters: Record<string, Array<ReturnType<typeof asRosterEntry>>>
  } => {
    const session = copyState(state.session)
    const ids = [...session.liveData.boxscore.teams.home.players]
    for (const id of ids) session.gameData.players[id].local = false
    return {
      ids,
      session,
      rosters: {
        [session.gameData.teams.home.id]: ids.map(id =>
          asRosterEntry({
            userId: userIdOfGumbo(id),
            gumboId: id,
            shortName: session.gameData.players[id].fullName,
            jersey: session.gameData.players[id].jersey,
            positions: [],
            isPlayer: true,
            role: 'member',
            section: 'player',
            staffRoles: [],
            inheritedFrom: null
          })
        )
      }
    }
  }

  for (const answer of ['a refusal', 'a yes'] as const)
    it(`takes ${answer} to an availability change sent before a redraw as about a draft that has gone`, async function () {
      const { ids, session, rosters } = rosteredHome()
      const opened = initialScoringState(session)
      const none = { away: [], home: [] }
      let settleChange: { yes: () => void; no: () => void } | undefined
      let latest: RosterEditorDraft | undefined
      let redraw: () => void = () => undefined
      function Page(): React.ReactElement {
        const [redraws, setRedraws] = React.useState(0)
        redraw = () => {
          setRedraws(count => count + 1)
        }
        return (
          <RosterEditor
            state={opened}
            audience="coach"
            fixedSide="home"
            renderBoxScore={() => <Text>Line score here</Text>}
            rosters={rosters}
            unrostered={none}
            redraws={redraws}
            onRosteredChange={async () =>
              await new Promise((resolve, reject) => {
                settleChange = {
                  yes: () => {
                    resolve({ away: [], home: [ids[0]] })
                  },
                  no: () => {
                    reject(new Error('No longer yours to change'))
                  }
                }
              })
            }
            onDraftChange={draft => {
              latest = draft
            }}
            onSave={() => undefined}
          />
        )
      }
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <Page />
          </ThemeProvider>
        )
      })
      await click('Roster')
      const switches = (): HTMLInputElement[] => [
        ...host.querySelectorAll<HTMLInputElement>(
          'input[type="checkbox"][aria-label="Rostered for this game"]'
        )
      ]
      const players = (): number[] =>
        latest!.draft.liveData.boxscore.teams.home.players
      const on = (): number => switches().filter(each => each.checked).length
      const whole = on()
      await act(async () => {
        switches()[0].click()
      })
      expect(on()).equals(whole - 1)
      expect(players()).has.length(ids.length - 1)
      await act(async () => {
        redraw()
      })
      await settle()
      // As the screen reads it: everybody rostered, whatever was sent.
      expect(on()).equals(whole)
      expect(players()).deep.equals(ids)
      await act(async () => {
        if (answer === 'a yes') settleChange!.yes()
        else settleChange!.no()
      })
      await settle()
      expect(on()).equals(whole)
      expect(players()).deep.equals(ids)
      expect(host.textContent).not.includes('No longer yours to change')
    })

  it(
    'eases a refused availability change in, and out as it is tried again',
    steadily(async () => {
      const restore = preferMotion(false)
      const putBack = layOutAll()
      try {
        const { session, rosters } = rosteredHome()
        let refuse = true
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <RosterEditor
                state={initialScoringState(session)}
                audience="coach"
                fixedSide="home"
                renderBoxScore={() => <Text>Line score here</Text>}
                rosters={rosters}
                unrostered={{ away: [], home: [] }}
                onRosteredChange={async () => {
                  if (refuse) throw new Error('No longer yours to change')
                  return { away: [], home: [] }
                }}
                onSave={() => undefined}
              />
            </ThemeProvider>
          )
        })
        await click('Roster')
        const change = async (): Promise<void> => {
          await act(async () => {
            host
              .querySelector<HTMLElement>(
                'input[type="checkbox"][aria-label="Rostered for this game"]'
              )!
              .click()
          })
        }
        await expectEases({
          find: () =>
            [...document.querySelectorAll('*')].find(
              one =>
                one.children.length === 0 &&
                one.textContent === 'No longer yours to change'
            ) ?? null,
          side: 'marginBottom',
          gap: 8,
          show: change,
          hide: async () => {
            refuse = false
            await change()
          }
        })
      } finally {
        putBack()
        restore()
      }
    })
  )

  it(
    'closes its open sheet as it is redrawn, which leaves as it came, and starts afresh when opened again on its way out',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        let redraw: () => void = () => undefined
        const opened = state
        function Page(): React.ReactElement {
          const [redraws, setRedraws] = React.useState(0)
          redraw = () => {
            setRedraws(count => count + 1)
          }
          return (
            <RosterEditor
              state={opened}
              audience="coach"
              fixedSide="home"
              renderBoxScore={() => <Text>Line score here</Text>}
              redraws={redraws}
              onSave={() => undefined}
            />
          )
        }
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <ModalPresenceProvider presence={createModalPresence(50)}>
                <HeldSheets>
                  <Page />
                </HeldSheets>
              </ModalPresenceProvider>
            </ThemeProvider>
          )
        })
        await click('Create Player')
        await settle(SHEET_MS)
        const first = (): HTMLInputElement | null =>
          document.querySelector<HTMLInputElement>('[aria-label="First Name"]')
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          )!.set!.call(first()!, 'Mookie')
          first()!.dispatchEvent(new window.Event('input', { bubbles: true }))
        })
        expect(first()!.value).equals('Mookie')
        await act(async () => {
          redraw()
        })
        await settle(40)
        // Still drawn, as it was, on its way out.
        expect(first()!.value).equals('Mookie')
        // Asked for again before it has gone: it goes, and comes back empty.
        await act(async () => {
          node('Create Player')!.click()
        })
        await settle(SHEET_MS * 2)
        expect(first()!.value).equals('')
        await act(async () => {
          redraw()
        })
        await settle(SHEET_MS)
        expect(first()).equals(null)
        // The Game roster sheet leaves the same way on its Done.
        const help = (): boolean =>
          document.body.textContent!.includes('Toggle a player off')
        await act(async () => {
          node('Game roster information')!.click()
        })
        await settle(SHEET_MS)
        expect(help()).equals(true)
        await act(async () => {
          document.querySelector<HTMLElement>('[aria-label="Done"]')!.click()
        })
        await settle(20)
        expect(help(), 'on its way out').equals(true)
        await settle(SHEET_MS)
        expect(help()).equals(false)
      } finally {
        restore()
      }
    })
  )

  it(
    'cross-fades the box score and a tab in one box, and eases its pill',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        await mount({
          initialDraft: {
            draft: copyState(state.session),
            side: 'home',
            mode: 'boxScore'
          }
        })
        await settle()
        const fill = (): string =>
          getComputedStyle(
            host.querySelector('[data-testid="Box Score pill fill"]')!
          ).backgroundColor
        const chosen = fill()
        await act(async () => {
          node('Lineup')!.click()
        })
        expect(host.textContent).includes('Line score here')
        expect(node('Batting lineup')).not.equals(null)
        const drawn = new Set([fill()])
        for (let turn = 0; turn < 20; turn++) {
          await settle(5)
          drawn.add(fill())
        }
        await settle()
        expect(host.textContent).not.includes('Line score here')
        expect(fill()).not.equals(chosen)
        drawn.delete(chosen)
        drawn.delete(fill())
        expect([...drawn], 'colors between the two').not.deep.equals([])
      } finally {
        restore()
      }
    })
  )

  it(
    'keeps the Box Score pill’s padding at half its height as a crowded tab eases it',
    steadily(async () => {
      const restoreMotion = preferMotion(false)
      const restoreWindow = fakeWindowSize({ width: 500, height: 400 })
      try {
        await mount({ sheetHeight: 380 })
        await settle()
        const pill = (): number[] => {
          const { minHeight, paddingLeft, paddingRight } =
            host.querySelector<HTMLElement>(
              '[data-testid="Box Score pill fill"]'
            )!.style
          return [minHeight, paddingLeft, paddingRight].map(parseFloat)
        }
        expect(pill()).deep.equals([36, 18, 18])
        await click('Defense')
        await settle(400)
        expect(pill()).deep.equals([40, 20, 20])
        await click('Lineup')
        await settle(400)
        expect(pill()).deep.equals([36, 18, 18])
      } finally {
        restoreWindow()
        restoreMotion()
      }
    })
  )
})
