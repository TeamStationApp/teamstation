import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asRosterEntry, type RosterEntry } from '../../common/api'
import type { SaidRosterCommand } from '../../common/scoring/rosterCommands'
import { copyState } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import {
  dictatingHealth,
  type FakeDictation,
  fakeDictation
} from '../../test/dictationFakes'
import { scoringSession } from '../../test/scoringSession'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import type { PlayerDraft } from './playerDraft'
import type { RosterDictationOptions } from './rosterDictation'
import { RosterEditor, type RosterEditorDraft } from './RosterEditor'
import { initialScoringState } from './scoringMachine'

let root: Root | undefined
let host: HTMLDivElement
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  document.body.innerHTML = ''
})

const node = (label: string): HTMLElement | null =>
  document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`)
async function settle(milliseconds = 0): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, milliseconds))
  })
}
/** Longer than what comes and goes on the screen takes. */
const EASED = 400
const click = async (label: string): Promise<void> => {
  const found = node(label)
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
  })
  await settle(EASED)
}
const saveDisabled = (): boolean =>
  node('Save Rosters')!.getAttribute('aria-disabled') === 'true'
const all = (testId: string): string[] =>
  [...document.querySelectorAll(`[data-testid="${testId}"]`)].map(each =>
    String(each.textContent)
  )

const made = (player: PlayerDraft): RosterEntry =>
  asRosterEntry({
    userId: userIdOfGumbo(7001),
    gumboId: 7001,
    shortName: player.firstName,
    jersey: player.jersey,
    isPlayer: true,
    role: 'member',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null,
    positions: [],
    bats: player.bats,
    throws: player.throws
  })

interface Screen {
  fake: FakeDictation
  latest: () => RosterEditorDraft
  redraw: () => Promise<void>
  /** Presses and lets go of the microphone, and answers the sentence's id. */
  begin: () => Promise<string>
  /** The server's answer to it. */
  answer: (id: string, roster: SaidRosterCommand[]) => Promise<void>
}
const state = initialScoringState(scoringSession(gameFixture))
const names = state.session.gameData.players
const away = state.session.liveData.boxscore.teams.away.battingOrder

/** A scorekeeper's roster sheet, on the visitors' lineup. */
async function open(
  props: Partial<React.ComponentProps<typeof RosterEditor>> = {},
  dictate: Partial<RosterDictationOptions> = {}
): Promise<Screen> {
  const fake = fakeDictation()
  let latest: RosterEditorDraft | undefined
  let again: () => void = () => undefined
  function Page(): React.ReactElement {
    const [redraws, setRedraws] = React.useState(0)
    again = () => {
      setRedraws(count => count + 1)
    }
    return (
      <RosterEditor
        state={state}
        defaultSide="away"
        redraws={redraws}
        dictate={{
          health: dictatingHealth,
          url: 'ws://host/api/v1/dictation',
          gameId: 'g1',
          log: [],
          startEnabled: true,
          tapMs: 0,
          tailMs: 0,
          openSocket: fake.openSocket,
          openMicrophone: fake.openMicrophone,
          ...dictate
        }}
        onDraftChange={draft => {
          latest = draft
        }}
        onSave={() => undefined}
        {...props}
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
  await settle()
  if (dictate.startEnabled !== false)
    await act(async () => {
      fake.socket().open()
    })
  return {
    fake,
    latest: () => latest!,
    redraw: async () => {
      await act(async () => {
        again()
      })
      await settle(EASED)
    },
    begin: async () => {
      await press()
      return String(
        fake
          .socket()
          .frames.filter(frame => frame.kind === 'start')
          .at(-1)!.id
      )
    },
    answer: async (id, roster) => {
      await act(async () => {
        fake.socket().reply({
          kind: 'actions',
          id,
          transcript: 'What was said',
          actions: [],
          roster,
          dropped: []
        })
      })
      await settle(EASED)
    }
  }
}
async function press(): Promise<void> {
  for (const type of ['pointerdown', 'pointerup'])
    await act(async () => {
      node('Dictation')!.dispatchEvent(
        new window.MouseEvent(type, { bubbles: true })
      )
    })
}
/** The leadoff man off the order: a change for Cancel to discard. */
async function stage(): Promise<void> {
  await click('Lineup')
  await click(`Remove ${names[away[0]].fullName}`)
  expect(saveDisabled()).equals(false)
}
const fourth: SaidRosterCommand[] = [
  {
    type: 'placeInLineup',
    side: 'away',
    places: [{ player: { jersey: '1' }, slot: 4 }]
  }
]

describe('what a roster Cancel drops', function () {
  this.timeout(10000)

  it('a sentence still being worked out: its answer stages nothing', async function () {
    const screen = await open()
    await stage()
    const late = await screen.begin()
    await click('Cancel')
    expect(saveDisabled()).equals(true)
    // Its turn, of which no word was heard, goes too.
    expect(all('Roster chat said')).deep.equals([])
    expect(all('Roster chat line')).deep.equals(['Changes discarded'])
    await screen.answer(late, fourth)
    expect(saveDisabled()).equals(true)
    expect(
      screen.latest().draft.liveData.boxscore.teams.away.battingOrder
    ).deep.equals(away)
    expect(all('Roster chat line')).deep.equals(['Changes discarded'])
    // The next one is staged as ever.
    await screen.answer(await screen.begin(), fourth)
    expect(saveDisabled()).equals(false)
  })

  it('the question a sentence left, the model’s own, and one it asks later', async function () {
    const screen = await open()
    // Both teams have a number 1.
    await screen.answer(await screen.begin(), [
      {
        type: 'setPositions',
        places: [{ player: { jersey: '1' }, position: '3B' }]
      }
    ])
    expect(node('Dictation question')).not.equals(null)
    await stage()
    await click('Cancel')
    expect(node('Dictation question')).equals(null)

    const ask = async (id: string): Promise<void> => {
      await act(async () => {
        screen.fake.socket().reply({
          kind: 'ask',
          id,
          question: 'Which one?',
          options: [{ label: 'This one' }, { label: 'That one' }]
        })
      })
      await settle(EASED)
    }
    const dismissed = (): unknown[] =>
      screen.fake
        .socket()
        .frames.filter(frame => frame.kind === 'dismiss')
        .map(frame => frame.id)
    await stage()
    const asked = await screen.begin()
    await ask(asked)
    expect(node('Dictation question')).not.equals(null)
    await click('Cancel')
    expect(node('Dictation question')).equals(null)
    expect(dismissed()).deep.equals([asked])

    await stage()
    const later = await screen.begin()
    await click('Cancel')
    await ask(later)
    expect(node('Dictation question')).equals(null)
    expect(dismissed()).deep.equals([asked, later])
  })

  for (const how of ['a sentence', 'the sheet'] as const)
    it(`a player ${how} is still creating: on the roster, and not on the draft`, async function () {
      let answer: () => void = () => undefined
      const screen = await open({
        onCreatePlayer: async (_teamId, player) =>
          await new Promise(resolve => {
            answer = () => {
              resolve(made(player))
            }
          })
      })
      await stage()
      if (how === 'a sentence')
        await screen.answer(await screen.begin(), [
          { type: 'addPlayer', side: 'away', name: 'Shohei Ohtani' }
        ])
      else {
        await click('Roster')
        await click('Create Player')
        const first = node('First Name') as HTMLInputElement
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          )!.set!.call(first, 'Shohei')
          first.dispatchEvent(new window.Event('input', { bubbles: true }))
        })
        const last = (label: string): HTMLElement =>
          [
            ...document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
          ].at(-1)!
        await act(async () => {
          last('Create Player').click()
        })
        // The sheet is closed before the server answers.
        await act(async () => {
          last('Cancel').click()
        })
        await settle(EASED)
      }
      await act(async () => {
        host.querySelector<HTMLElement>('[aria-label="Cancel"]')!.click()
      })
      await settle(EASED)
      expect(saveDisabled()).equals(true)
      await act(async () => {
        answer()
      })
      await settle(EASED)
      expect(saveDisabled()).equals(true)
      expect(screen.latest().draft.gameData.players[7001]).equals(undefined)
      if (node('Roster')!.getAttribute('aria-selected') !== 'true')
        await click('Roster')
      expect(
        host.querySelector('[data-testid="Edit roster players"]')!.textContent
      ).includes('Shohei')
    })

  it('a slot given to a player whose availability change is refused later', async function () {
    const session = copyState(state.session)
    const side = session.liveData.boxscore.teams.home
    for (const id of side.players) session.gameData.players[id].local = false
    const bench = side.battingOrder.pop()!
    const other = side.battingOrder[0]
    const order = [...side.battingOrder]
    let refuse: () => void = () => undefined
    const screen = await open({
      state: initialScoringState(session),
      audience: 'coach',
      fixedSide: 'home',
      unrostered: { away: [], home: [] },
      rosters: {
        [session.gameData.teams.home.id]: side.players.map(id =>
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
      },
      onRosteredChange: async () =>
        await new Promise((_resolve, reject) => {
          refuse = () => {
            reject(new Error('No longer yours to change'))
          }
        })
    })
    const name = (id: number): string => session.gameData.players[id].fullName
    await click('Lineup')
    await click(`Add ${name(bench)} to Lineup`)
    await click(`Remove ${name(other)}`)
    await click('Roster')
    const rostered = host.querySelector<HTMLInputElement>(
      `input[data-testid="Rostered ${userIdOfGumbo(bench)}"], [data-testid="Rostered ${userIdOfGumbo(bench)}"] input`
    )!
    await act(async () => {
      rostered.click()
    })
    expect(rostered.checked).equals(false)
    await settle(EASED)
    await click('Cancel')
    await act(async () => {
      refuse()
    })
    await settle(EASED)
    const home = screen.latest().draft.liveData.boxscore.teams.home
    expect(home.battingOrder).deep.equals(order)
    expect(home.players).includes(bench)
    expect(saveDisabled()).equals(true)
  })

  it('says so over the redraw it brings, and a redraw of its own says nothing', async function () {
    const screen = await open()
    await screen.answer(await screen.begin(), fourth)
    await click('Cancel')
    await screen.redraw()
    expect(all('Roster chat said')).deep.equals(['What was said'])
    expect(all('Roster chat line').at(-1)).equals('Changes discarded')
    await screen.answer(await screen.begin(), fourth)
    await screen.redraw()
    expect(node('Dictation chat')).equals(null)
  })
})

describe('what a redrawn roster says of the microphone', function () {
  this.timeout(10000)

  it('that it cannot be opened', async function () {
    const screen = await open(
      {},
      {
        startEnabled: false,
        openMicrophone: async () => {
          throw new Error('Permission denied')
        }
      }
    )
    await screen.redraw()
    await press()
    await settle(EASED)
    expect(all('Roster chat problem').join()).includes('Permission denied')
  })

  it('nothing of a sentence begun before it', async function () {
    const screen = await open()
    const id = await screen.begin()
    await screen.redraw()
    await act(async () => {
      screen.fake
        .socket()
        .reply({ kind: 'error', id, message: 'Nothing was heard' })
    })
    await settle(EASED)
    expect(node('Dictation chat')).equals(null)
  })
})
