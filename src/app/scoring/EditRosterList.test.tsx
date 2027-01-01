import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Platform } from 'react-native'

import { asRosterEntry } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import {
  expectEases,
  layOutAll,
  pass,
  revealOf,
  untilGone
} from '../../test/easedIn'
import {
  layOutAll as tellLayouts,
  mount,
  preferMotion,
  unmount
} from '../../test/gameFormDom'
import { scoringSession } from '../../test/scoringSession'
import { onSteadyClock } from '../../test/steadyClock'
import { KeptLayer } from '../components/FadeLayers'
import { ThemeProvider } from '../theme/ThemeContext'
import { EditRosterList } from './EditRosterList'
import { gameFixture } from './isUnscoredGame.test'
import { RosterEditor, type RosterEditorDraft } from './RosterEditor'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { initialScoringState } from './scoringMachine'
import type { EditRosterRow } from './scoringRosterEdit'
const row = (id: number, jersey: string): EditRosterRow => ({
  id,
  key: `player:${id}`,
  userId: id > 0 ? userIdOfGumbo(id) : undefined,
  name: 'Mookie Betts',
  navigationTitle: 'Mookie B',
  sortName: 'Mookie Betts',
  jersey,
  bats: 'switch',
  throws: 'left',
  positions: ['P', 'SS', 'CF']
})
describe('Roster tab cards and selector', function () {
  it('keeps the coach switch separate from player settings and omits it for guests and scorekeepers', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let edited = 0
    const toggles: Array<[string, boolean]> = []
    const render = async (coach: boolean): Promise<void> => {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <EditRosterList
              rows={[row(1, '1'), { ...row(2, '2'), userId: undefined }]}
              onEdit={() => {
                edited++
              }}
              onEditLocal={() => {
                edited++
              }}
              unrostered={[]}
              onRosteredChange={
                coach
                  ? (id, value) => {
                      toggles.push([id, value])
                    }
                  : undefined
              }
            />
          </ThemeProvider>
        )
      })
    }
    try {
      await render(true)
      const switches = host.querySelectorAll<HTMLInputElement>(
        'input[type="checkbox"]'
      )
      expect(switches).length(1)
      const player = host.querySelector<HTMLElement>(
        '[aria-label*="Mookie Betts,"]'
      )!
      const card = player.parentElement!
      expect(card.contains(switches[0])).equals(true)
      expect(player.contains(switches[0])).equals(false)
      expect(window.getComputedStyle(card).borderTopWidth).equals('1px')
      expect(window.getComputedStyle(card).alignItems).equals('center')
      expect(window.getComputedStyle(player).borderTopWidth).equals('0px')
      expect(switches[0].checked).equals(true)
      expect(switches[0].getAttribute('aria-label')).equals(
        'Rostered for this game'
      )
      await act(async () => {
        switches[0].click()
      })
      expect(toggles).deep.equals([[userIdOfGumbo(1), false]])
      expect(edited).equals(0)
      await act(async () => {
        host
          .querySelector<HTMLElement>('[aria-label*="Mookie Betts,"]')!
          .click()
      })
      expect(edited).equals(1)
      expect(toggles).length(1)
      await render(false)
      expect(host.querySelectorAll('input[type="checkbox"]')).length(0)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })

  it('draws no card again as the list is, and calls what it was last given', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let drawn = 0
    const counted = (id: number): EditRosterRow =>
      Object.defineProperty(row(id, String(id)), 'name', {
        enumerable: true,
        get: () => {
          drawn++
          return 'Mookie Betts'
        }
      })
    const rows = [counted(1), counted(2)]
    const edits: string[] = []
    const draw = async (
      nth: string,
      unrostered: readonly number[] = []
    ): Promise<void> => {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <EditRosterList
              rows={rows}
              unrostered={unrostered}
              onEdit={userId => edits.push(`${nth} ${userId}`)}
              onRosteredChange={(userId, on) =>
                edits.push(`${nth} ${userId} ${String(on)}`)
              }
            />
          </ThemeProvider>
        )
      })
    }
    try {
      await draw('first')
      expect(drawn).greaterThan(0)
      drawn = 0
      await draw('second')
      expect(drawn).equals(0)
      const [card] = host.querySelectorAll<HTMLElement>(
        '[aria-label^="Mookie Betts,"]'
      )
      const [on] = host.querySelectorAll<HTMLElement>('input[type="checkbox"]')
      await act(async () => {
        card.click()
      })
      await act(async () => {
        on.click()
      })
      const user = userIdOfGumbo(1)
      expect(edits).deep.equals([`second ${user}`, `second ${user} false`])
      // His switch is his card's alone.
      drawn = 0
      await draw('third', [1])
      const one = drawn
      expect(one).greaterThan(0)
      drawn = 0
      await draw('fourth', [2])
      expect(drawn).equals(2 * one)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })

  it('uses the staff team once roles finish loading and preserves chosen or retained sides', async function () {
    const state = initialScoringState(scoringSession(gameFixture))
    for (const scenario of ['default', 'chosen', 'retained'] as const) {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const retained: RosterEditorDraft | undefined =
        scenario === 'retained'
          ? { draft: state.session, side: 'away', mode: 'editRoster' }
          : undefined
      const renderEditor = async (loading: boolean): Promise<void> => {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <RosterEditor
                state={state}
                defaultSide={loading ? undefined : 'home'}
                rosterLoading={loading}
                initialDraft={retained}
                onSave={() => undefined}
              />
            </ThemeProvider>
          )
        })
      }
      try {
        await renderEditor(true)
        if (scenario === 'chosen') {
          await act(async () => {
            host.querySelector<HTMLElement>('[aria-label="Away Team"]')!.click()
          })
        }
        await renderEditor(false)
        const selected = scenario === 'default' ? 'Home Team' : 'Away Team'
        expect(
          host
            .querySelector(`[aria-label="${selected}"]`)
            ?.getAttribute('aria-selected'),
          scenario
        ).equals('true')
        // Refreshing metadata never resets the established selection.
        await renderEditor(true)
        await renderEditor(false)
        expect(
          host
            .querySelector(`[aria-label="${selected}"]`)
            ?.getAttribute('aria-selected'),
          scenario
        ).equals('true')
      } finally {
        await act(async () => {
          root.unmount()
        })
        host.remove()
      }
    }
  })
  it('keeps badges fixed, exposes hands and actions, and provides empty/loading/error states', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let selected: string | undefined
    let local: number | undefined
    let retried = false
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <EditRosterList
              rows={[
                row(1, '1'),
                row(2, '12'),
                row(3, '100'),
                { ...row(-1, ''), userId: undefined }
              ]}
              onEdit={id => {
                selected = id
              }}
              onEditLocal={id => {
                local = id
              }}
            />
          </ThemeProvider>
        )
      })
      for (const element of host.querySelectorAll<HTMLElement>(
        '[data-testid^="Jersey badge"]'
      )) {
        expect(element.style.width).equals('56px')
        expect(element.style.height).equals('56px')
        expect(element.style.flexShrink).equals('0')
      }
      expect(host.textContent)
        .includes('#100')
        .and.includes('B:S · T:L · P · SS · CF')
        .and.includes('Game-only player')
      await act(async () => {
        host.querySelector<HTMLElement>('[aria-label*="jersey 12"]')!.click()
      })
      expect(selected).equals(userIdOfGumbo(2))
      await act(async () => {
        host
          .querySelector<HTMLElement>('[aria-label*="game-only player"]')!
          .click()
      })
      expect(local).equals(-1)
      await act(async () => {
        root.render(
          <ThemeProvider>
            <EditRosterList rows={[]} loading />
          </ThemeProvider>
        )
      })
      expect(
        host.querySelector<HTMLElement>('[aria-label="Loading team roster"]')
      ).not.equals(null)
      await act(async () => {
        root.render(
          <ThemeProvider>
            <EditRosterList
              rows={[]}
              error="Unable to refresh roster"
              onRetry={() => {
                retried = true
              }}
            />
          </ThemeProvider>
        )
      })
      expect(host.textContent)
        .includes('No players on this team.')
        .and.includes('Unable to refresh roster')
      await act(async () => {
        host
          .querySelector<HTMLElement>('[aria-label="Retry loading roster"]')!
          .click()
      })
      expect(retried).equals(true)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('ends with the add rows when it can add, after the players and the empty line, and holds them while busy', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const pressed: string[] = []
    const draw = async (
      props: Partial<React.ComponentProps<typeof EditRosterList>>
    ): Promise<void> => {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <EditRosterList rows={[row(1, '1')]} {...props} />
          </ThemeProvider>
        )
      })
    }
    const labels = (): string[] =>
      [...host.querySelectorAll('[role="button"]')].map(
        node => node.getAttribute('aria-label') ?? ''
      )
    const press = async (label: string): Promise<void> => {
      await act(async () => {
        host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
      })
    }
    try {
      // Without a way to create, no rows.
      await draw({})
      expect(labels()).not.includes('Create Player')
      await draw({
        onCreatePlayer: () => pressed.push('create'),
        onAddExisting: () => pressed.push('existing')
      })
      expect(labels().slice(-2)).deep.equals([
        'Create Player',
        'Add Existing Player'
      ])
      // Create Player wears the head and shoulders with a plus; Add Existing
      // Player the magnifying glass, with only the chevron after its title.
      const createBadge = host.querySelector(
        '[data-testid="Create Player badge"]'
      )!
      expect(
        createBadge.querySelector('[data-testid="addPersonGlyph"]')
      ).not.equals(null)
      expect(createBadge.textContent).equals('')
      const existingBadge = host.querySelector(
        '[data-testid="Add Existing Player badge"]'
      )!
      expect(existingBadge.textContent).equals('search')
      expect(
        existingBadge.querySelector('[data-testid="addPersonGlyph"]')
      ).equals(null)
      expect(
        host.querySelector('[aria-label="Add Existing Player"]')!.textContent
      ).equals('searchAdd Existing Player›')
      await press('Create Player')
      await press('Add Existing Player')
      expect(pressed).deep.equals(['create', 'existing'])
      // After the empty line too.
      await draw({ rows: [], onCreatePlayer: () => pressed.push('create') })
      expect(host.textContent).includes('No players on this team.')
      expect(labels().slice(-2)).deep.equals([
        'Create Player',
        'Add Existing Player'
      ])
      await draw({
        adding: 'disabled',
        onCreatePlayer: () => pressed.push('create'),
        onAddExisting: () => pressed.push('existing')
      })
      for (const label of ['Create Player', 'Add Existing Player'])
        expect(
          host
            .querySelector(`[aria-label="${label}"]`)!
            .getAttribute('aria-disabled')
        ).equals('true')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('edits a game-only roster card and cancels without changing its retained draft', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const state = initialScoringState(scoringSession(gameFixture))
    const id = state.session.liveData.boxscore.teams.away.players[0]
    let saved: typeof state.session | undefined
    let openedAccount = false
    const click = async (label: string): Promise<void> => {
      await act(async () => {
        document
          .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
          .item(document.querySelectorAll(`[aria-label="${label}"]`).length - 1)
          .click()
      })
    }
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterEditor
              state={state}
              canEditTeams={{ [state.session.gameData.teams.away.id]: false }}
              rosters={{
                [state.session.gameData.teams.away.id]: [
                  asRosterEntry({
                    userId: userIdOfGumbo(100),
                    gumboId: 100,
                    shortName: 'Mookie B',
                    jersey: '1',
                    positions: [],
                    isPlayer: true,
                    role: 'member',
                    section: 'player',
                    staffRoles: [],
                    inheritedFrom: null
                  })
                ]
              }}
              onEditPlayer={() => {
                openedAccount = true
              }}
              onSave={draft => {
                saved = draft
              }}
            />
          </ThemeProvider>
        )
      })
      await click('Roster')
      const account = host.querySelector<HTMLElement>(
        '[aria-label^="Mookie B,"]'
      )!
      expect(account.getAttribute('aria-disabled')).equals('true')
      await act(async () => {
        account.click()
      })
      expect(openedAccount).equals(false)
      const card = (): HTMLElement =>
        host.querySelector<HTMLElement>('[aria-label*="game-only player"]')!
      await act(async () => {
        card().click()
      })
      expect(document.body.textContent).includes('Edit Player')
      await click('Cancel')
      await untilGone('Save Player')
      await act(async () => {
        card().click()
      })
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="First Name"]'
      )!
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(input, 'Jose')
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      for (const loading of [true, false]) {
        await act(async () => {
          root.render(
            <ThemeProvider>
              <RosterEditor
                state={state}
                rosterLoading={loading}
                onSave={draft => {
                  saved = draft
                }}
              />
            </ThemeProvider>
          )
        })
        expect(
          document.querySelector<HTMLInputElement>('[aria-label="First Name"]')!
            .value
        ).equals('Jose')
      }
      await click('Save Player')
      await click('Save Rosters')
      expect(saved!.gameData.players[id].firstName).equals('Jose')
      expect(saved!.liveData.boxscore).deep.equals(
        state.session.liveData.boxscore
      )
      expect(state.session.gameData.players[id].firstName).not.equals('Jose')
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterEditor
              state={{ ...state, readOnly: true }}
              initialDraft={{
                draft: state.session,
                side: 'away',
                mode: 'editRoster',
                scrollOffsets: {}
              }}
              onSave={() => undefined}
            />
          </ThemeProvider>
        )
      })
      expect(card().getAttribute('aria-disabled')).equals('true')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
  it('starts on the roster and retains the draft across all three modes and teams', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const state = initialScoringState(scoringSession(gameFixture))
    let saved: unknown
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <RosterEditor
              state={state}
              onSave={draft => {
                saved = draft
              }}
            />
          </ThemeProvider>
        )
      })
      const click = async (label: string): Promise<void> => {
        await act(async () => {
          host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
        })
      }
      expect(
        host
          .querySelector('[aria-label="Roster"]')
          ?.getAttribute('aria-selected')
      ).equals('true')
      for (const mode of ['Lineup', 'Defense', 'Roster']) await click(mode)
      await click('Home Team')
      await click('Roster')
      expect(host.textContent).includes('Tap player to edit.')
      // The roster-toggle help is a coach's. A scorekeeper has no toggle.
      expect(
        host.querySelector('[aria-label="Game roster information"]')
      ).equals(null)
      // Nothing changed on the way, so Save Rosters stays dim and saves nothing.
      expect(
        host
          .querySelector('[aria-label="Save Rosters"]')
          ?.getAttribute('aria-disabled')
      ).equals('true')
      await click('Save Rosters')
      expect(saved).equals(undefined)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
})

describe('Roster tab motion', function () {
  onSteadyClock()
  let restores: Array<() => void> = []
  let set: (props: Partial<React.ComponentProps<typeof EditRosterList>>) => void
  function Page(
    props: React.ComponentProps<typeof EditRosterList>
  ): React.ReactElement {
    const [more, setMore] = React.useState<
      Partial<React.ComponentProps<typeof EditRosterList>>
    >({})
    set = next => {
      setMore(held => ({ ...held, ...next }))
    }
    const drawn = { ...props, ...more }
    // In the layer that hides it, once it has faded, while it is not `visible`.
    return (
      <KeptLayer shown={drawn.visible !== false}>
        <EditRosterList {...drawn} />
      </KeptLayer>
    )
  }
  const draw = async (
    reduced: boolean,
    props: React.ComponentProps<typeof EditRosterList>
  ): Promise<void> => {
    restores = [preferMotion(reduced), layOutAll()]
    await mount(<Page {...props} />)
  }
  const update = async (
    props: Partial<React.ComponentProps<typeof EditRosterList>>
  ): Promise<void> => {
    await act(async () => {
      set(props)
    })
  }
  const badge = (id: number): Element | null =>
    document.querySelector(`[data-testid="Jersey badge player:${id}"]`)
  const words = (text: string) => (): Element | null =>
    [...document.querySelectorAll('[dir="auto"]')].find(
      node => node.textContent === text
    ) ?? null
  afterEach(async function () {
    await unmount()
    for (const restore of restores) restore()
    restores = []
  })

  it('stands the cards a rem apart, with no side inset of their own, eight points from the list’s ends', async function () {
    await draw(false, {
      rows: [row(1, '1'), row(2, '2')],
      onEdit: () => undefined
    })
    const list = document.querySelector('[data-testid="Edit roster players"]')!
    const style = getComputedStyle(list.firstElementChild!)
    expect(style.gap).equals('16px')
    expect(style.paddingTop).equals('8px')
    expect(style.paddingBottom).equals('8px')
    for (const side of [style.paddingLeft, style.paddingRight])
      expect(['', '0px']).includes(side)
    // The messages keep their eight points above the list.
    expect(getComputedStyle(list.parentElement!).gap).equals('8px')
  })

  const how = 'with its gap'

  it(`brings a player's row and takes it away, ${how}`, async function () {
    await draw(false, { rows: [row(1, '1')], onEdit: () => undefined })
    await expectEases({
      find: () => badge(2),
      side: 'marginBottom',
      gap: ROSTER_CARD_GAP,
      show: async () => {
        await update({ rows: [row(1, '1'), row(2, '2')] })
      },
      hide: async () => {
        await update({ rows: [row(1, '1')] })
      }
    })
    expect(badge(1)).not.equals(null)
  })

  it(`brings the empty line and takes it away, ${how}`, async function () {
    await draw(false, { rows: [row(1, '1')], onEdit: () => undefined })
    await expectEases({
      find: words('No players on this team.'),
      side: 'marginBottom',
      gap: ROSTER_CARD_GAP,
      show: async () => {
        await update({ rows: [] })
      },
      hide: async () => {
        await update({ rows: [row(1, '1')] })
      }
    })
  })

  it(`brings the load error with its Retry and takes both away, ${how}`, async function () {
    await draw(false, {
      rows: [row(1, '1')],
      onEdit: () => undefined,
      onRetry: () => undefined
    })
    await expectEases({
      find: () => document.querySelector('[aria-label="Retry loading roster"]'),
      side: 'marginBottom',
      gap: 8,
      show: async () => {
        await update({ error: 'Unable to refresh the roster.' })
        expect(document.body.textContent).includes(
          'Unable to refresh the roster.'
        )
      },
      hide: async () => {
        await update({ error: undefined })
      }
    })
  })

  it('fades out each line of a card that changed, and no line that did not', async function () {
    const was = row(1, '1')
    const all = (first: EditRosterRow): EditRosterRow[] => [first, row(2, '2')]
    await draw(false, { rows: all(was), onEdit: () => undefined })
    /** The words on their way out of the two cards. */
    const leaving = (): string[] =>
      [
        ...document.querySelectorAll(
          '[data-testid="Edit roster players"] [aria-hidden="true"]'
        )
      ]
        .map(each => each.textContent ?? '')
        .filter(text => text !== '')
    const hands = 'B:S · T:L · P · SS · CF'
    const cases: Array<[Partial<EditRosterRow>, string[]]> = [
      [{}, []],
      [{ jersey: '77' }, ['#1']],
      [{ name: 'Shohei Ohtani' }, ['Mookie Betts']],
      [{ bats: 'left' }, [hands]],
      [{ throws: 'right' }, [hands]],
      [{ positions: ['P'] }, [hands]],
      [{ name: 'Shohei Ohtani', bats: 'left' }, ['Mookie Betts', hands]]
    ]
    for (const [more, words] of cases) {
      await update({ rows: all(was) })
      await pass(400)
      expect(leaving()).deep.equals([])
      await update({ rows: all({ ...was, ...more }) })
      expect(leaving(), JSON.stringify(more)).deep.equals(words)
      await pass(400)
      expect(leaving()).deep.equals([])
    }
  })

  it('draws the rows a read brings at their full height while a scroll position waits', async function () {
    const list = (): Element =>
      document.querySelector('[data-testid="Edit roster players"]')!
    await draw(false, {
      rows: [],
      loading: true,
      initialScrollOffset: 240,
      onEdit: () => undefined
    })
    expect(list().scrollTop).equals(0)
    await update({ rows: [row(1, '1'), row(2, '2')], loading: false })
    const box = revealOf(badge(2)!, 'marginBottom', ROSTER_CARD_GAP)
    expect(['', 'auto']).includes(box.style.height)
    expect(list().scrollTop).equals(240)
  })

  it('stands the rows that came or went behind another tab, and grows none as it is shown', async function () {
    await draw(false, {
      rows: [row(1, '1')],
      visible: false,
      onEdit: () => undefined
    })
    await update({ rows: [row(2, '2'), row(3, '3')] })
    expect(badge(1)).equals(null)
    await update({ visible: true })
    for (const id of [2, 3]) {
      const box = revealOf(badge(id)!, 'marginBottom', ROSTER_CARD_GAP)
      expect(['', 'auto']).includes(box.style.height)
      expect(['', '1']).includes(box.style.opacity)
    }
    // Shown, a row that comes grows in.
    await update({ rows: [row(2, '2'), row(3, '3'), row(4, '4')] })
    const box = revealOf(badge(4)!, 'marginBottom', ROSTER_CARD_GAP)
    expect(parseFloat(box.style.height)).lessThan(40)
  })

  for (const os of ['web', 'ios'] as const)
    it(`grows the next row in after a row was added to a scrolled list and its tab left, on ${os}`, async function () {
      const was = Platform.OS
      Platform.OS = os
      try {
        const first = [row(1, '1')]
        await draw(false, {
          rows: first,
          initialScrollOffset: 240,
          onEdit: () => undefined
        })
        const second = [...first, row(2, '2')]
        await update({ rows: second })
        await pass(350)
        await update({ visible: false })
        // Drawn again behind the other tab, as by any change to the game.
        await update({ rosterBusy: true })
        await pass(350)
        await update({ rosterBusy: false })
        await update({ visible: true })
        await pass(350)
        await update({ rows: [...second, row(3, '3')] })
        const box = revealOf(badge(3)!, 'marginBottom', ROSTER_CARD_GAP)
        expect(parseFloat(box.style.height)).lessThan(40)
      } finally {
        Platform.OS = was
      }
    })

  const list = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="Edit roster players"]')!
  const hidden = (): boolean => {
    let node: HTMLElement | null = list()
    while (node != null && node.style.display !== 'none')
      node = node.parentElement
    return node != null
  }
  /** The list scrolled there by hand, until its scroll has ended. */
  const scrollListTo = async (top: number): Promise<void> => {
    await act(async () => {
      list().scrollTop = top
      list().dispatchEvent(new window.Event('scroll'))
    })
    await pass(150)
  }
  /** A scrolled list on this platform, laid out, and what it reports. */
  const drawScrolled = async (): Promise<number[]> => {
    const reported: number[] = []
    await draw(false, {
      rows: [row(1, '1')],
      initialScrollOffset: 240,
      onScrollOffset: offset => reported.push(offset),
      onEdit: () => undefined
    })
    await tellLayouts()
    expect(list().scrollTop).equals(240)
    return reported
  }

  for (const slow of [false, true])
    it(`keeps a phone's list where it is scrolled after a ${
      slow ? 'return to its hidden tab' : 'return before its tab has faded'
    }, with no layout told`, async function () {
      const was = Platform.OS
      Platform.OS = 'ios'
      try {
        const reported = await drawScrolled()
        await update({ visible: false })
        await pass(slow ? 350 : 48)
        expect(hidden()).equals(slow)
        if (slow) {
          // Read again behind the other tab.
          await update({ loading: true })
          await update({ loading: false })
        }
        await update({ visible: true })
        expect(hidden()).equals(false)
        expect(list().scrollTop).equals(240)
        await scrollListTo(500)
        expect(reported.at(-1)).equals(500)
        await update({ rows: [row(1, '1'), row(2, '2')] })
        await tellLayouts()
        await pass(350)
        await tellLayouts()
        expect(list().scrollTop).equals(500)
        expect(reported.at(-1)).equals(500)
      } finally {
        Platform.OS = was
      }
    })

  it('puts the position back in a browser, whose hidden tab lost it', async function () {
    const reported = await drawScrolled()
    await scrollListTo(300)
    await update({ visible: false })
    await pass(350)
    expect(hidden()).equals(true)
    await scrollListTo(0)
    expect(reported.at(-1)).equals(300)
    await update({ visible: true })
    expect(list().scrollTop).equals(300)
  })
})
