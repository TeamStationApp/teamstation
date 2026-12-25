import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { Text } from 'react-native'
import { useSharedValue } from 'react-native-reanimated'

import { asRosterEntry } from '../../common/api'
import { copyState } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { scoringSession } from '../../test/scoringSession'
import { endModalMotion } from '../../test/tessTestKit'
import { eventually } from '../../test/testTime'
import { Expanding } from '../components/Expanding'
import { FADE_OUT_MS } from '../components/presenceMotion'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  EXIT_MS,
  MOVE_MS,
  REDUCED_MS,
  STALL_MS
} from '../components/stateMotion'
import { SharedMotionPreference } from '../components/useMotionPreference'
import { ThemeProvider } from '../theme/ThemeContext'
import type { Dictation } from './dictationTypes'
import {
  cardLayoutArranged,
  EditRosterList,
  enteringKeys,
  movedKeys
} from './EditRosterList'
import { gameFixture } from './isUnscoredGame.test'
import { PushToTalkButton } from './PushToTalkButton'
import { RosterDragGroup } from './RosterDrag'
import {
  AREA_SETTLED,
  defenseRosterMinimum,
  RosterEditor,
  type RosterEditorDraft
} from './RosterEditor'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { RosterSelector } from './RosterSelector'
import { initialScoringState } from './scoringMachine'
import { ScoringPlayerCard } from './ScoringPlayerCard'
import type { EditRosterRow } from './scoringRosterEdit'
import { ScoringSheetHeight } from './ScoringSheet'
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
      const card = player.closest<HTMLElement>('[data-testid^="Player card "]')!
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
      // The card shown, not one whose old text fades out over it.
      const card = (): HTMLElement =>
        host.querySelector<HTMLElement>(
          '[aria-label*="game-only player"]:not([aria-hidden="true"] *)'
        )!
      await act(async () => {
        card().click()
      })
      expect(document.body.textContent).includes('Edit Player')
      await click('Cancel')
      // Edit Player slides back down, still drawn, until its modal has gone.
      expect(document.querySelector('[aria-label="Save Player"]')).not.equals(
        null
      )
      await endModalMotion()
      expect(document.querySelector('[aria-label="Save Player"]')).equals(null)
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

/** What a test reads of a component React drew: its type, key and props. */
interface Fiber {
  type: unknown
  key: string | null
  memoizedProps: Record<string, any> | null
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
  alternate: Fiber | null
  stateNode?: unknown
}

/** Every component in the current tree under `host`'s root. */
function fibersOf(host: HTMLElement): Fiber[] {
  const key = Object.keys(host).find(one => one.startsWith('__reactContainer'))!
  const container = (host as unknown as Record<string, any>)[key]
  const root = container.stateNode.current as Fiber
  const all: Fiber[] = []
  const visit = (one: Fiber | null): void => {
    for (let child = one; child != null; child = child.sibling) {
      all.push(child)
      visit(child.child)
    }
  }
  visit(root)
  return all
}

/** A layout animation builder's class: FadeIn, LinearTransition and so on. */
const builder = (one: unknown): string | undefined =>
  one == null
    ? undefined
    : (one as { constructor: { name: string } }).constructor.name.replace(
        /^_/,
        ''
      )

/** The roster list's card wrappers, by row key, as last drawn. */
function wrappersOf(host: HTMLElement): Map<string, Record<string, any>> {
  return new Map(
    fibersOf(host)
      .filter(
        one =>
          one.key != null &&
          one.memoizedProps != null &&
          'exiting' in one.memoizedProps
      )
      .map(one => [one.key!, one.memoizedProps!])
  )
}

/** Whether a component of `type` is an ancestor of `fiber`. */
const under = (fiber: Fiber, type: unknown): boolean => {
  for (let up = fiber.return; up != null; up = up.return)
    if (up.type === type) return true
  return false
}

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** A frame or two past a fade, as the page draws them. */
const SETTLED = 80

/**
 * Waits until `element()`'s opacity is `to`. A fade ends on its frames, and
 * its first frame starts it: on a busy machine (the commit gate runs the
 * whole suite at once) that frame comes late, so the fade's end is waited
 * for, not timed.
 */
const fadedTo = async (element: () => Element, to: string): Promise<void> => {
  await eventually(
    `opacity ${to}`,
    async () => {
      await wait(1)
      return getComputedStyle(element()).opacity
    },
    opacity => opacity === to
  )
}

/** The first match outside what is leaving. */
const shownIn = (within: ParentNode, css: string): HTMLElement | null =>
  [...within.querySelectorAll<HTMLElement>(css)].find(
    found => found.closest('[aria-hidden="true"]') == null
  ) ?? null

/** Calls the layout handler react-native-web set on a drawn view. */
const layOut = async (
  element: Element,
  layout: { width?: number; height?: number }
): Promise<void> => {
  await act(async () => {
    ;(
      element as unknown as { __reactLayoutHandler: (event: unknown) => void }
    ).__reactLayoutHandler({
      nativeEvent: {
        layout: { x: 0, y: 0, width: 300, height: 40, ...layout }
      }
    })
  })
}

describe('Roster tab cards: spacing and motion', function () {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const mount = (): void => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  const draw = async (
    element: React.ReactElement,
    reduced?: boolean
  ): Promise<void> => {
    await act(async () => {
      root.render(
        <ThemeProvider>
          {reduced == null ? (
            element
          ) : (
            <SharedMotionPreference.Provider value={reduced}>
              {element}
            </SharedMotionPreference.Provider>
          )}
        </ThemeProvider>
      )
    })
  }
  const list = (): HTMLElement =>
    host.querySelector<HTMLElement>('[data-testid="Edit roster players"]')!
  const listOf = (
    props: Partial<React.ComponentProps<typeof EditRosterList>>
  ): React.ReactElement => (
    <EditRosterList
      rows={[row(1, '1'), row(2, '2')]}
      onEdit={() => undefined}
      onShareLineup={() => undefined}
      onCreatePlayer={() => undefined}
      onAddExisting={() => undefined}
      {...props}
    />
  )
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
  })

  it('L1, L2: puts the cards a rem apart with no side inset, 8 points from the list’s ends', async function () {
    mount()
    await draw(listOf({}))
    const content = list().firstElementChild as HTMLElement
    const style = getComputedStyle(content)
    expect(style.gap).equals(`${ROSTER_CARD_GAP}px`)
    expect(style.paddingTop).equals('8px')
    expect(style.paddingBottom).equals('8px')
    for (const side of [style.paddingLeft, style.paddingRight])
      expect(['', '0px']).includes(side)
    // The status lines keep their 8 points above the list.
    expect(getComputedStyle(list().parentElement!).gap).equals('8px')
    // No wrapper insets its card.
    for (const wrapper of [...content.children]) {
      const own = getComputedStyle(wrapper)
      for (const margin of [own.marginLeft, own.marginRight])
        expect(['', '0px']).includes(margin)
    }
  })

  it('L3: fades in only the cards that come after the list is drawn', function () {
    const drawn = new Set(['player:1', 'create'])
    expect([...enteringKeys(drawn, ['player:1', 'create'])]).deep.equals([])
    expect([
      ...enteringKeys(drawn, ['player:1', 'player:2', 'create'])
    ]).deep.equals(['player:2'])
    // A key that left was forgotten: back, it fades in again.
    expect([...enteringKeys(new Set(['create']), ['player:1'])]).deep.equals([
      'player:1'
    ])
    // The order does not matter.
    expect([...enteringKeys(drawn, ['create', 'player:1'])]).deep.equals([])
  })

  it('L7: cross-fades a card whose number changes as it moves, its text never swapped in one frame', async function () {
    mount()
    const rows = [row(1, '1'), row(2, '27'), row(3, '40')]
    const props = {
      unrostered: [] as number[],
      onRosteredChange: () => undefined
    }
    await draw(listOf({ rows, ...props }))
    const labelled = (jersey: string): HTMLElement[] => [
      ...host.querySelectorAll<HTMLElement>(`[aria-label*="jersey ${jersey},"]`)
    ]
    /** How much of `element` shows: its opacity and its ancestors'. */
    const shown = (element: HTMLElement): number => {
      let opacity = 1
      for (
        let at: HTMLElement | null = element;
        at != null && at !== host;
        at = at.parentElement
      ) {
        const own = getComputedStyle(at).opacity
        opacity *= own === '' ? 1 : Number(own)
      }
      return opacity
    }
    // A rostered switch turned off says nothing new: no cross-fade.
    await draw(listOf({ rows, ...props, unrostered: [3] }))
    expect(labelled('40')).length(1)
    // 27 becomes 99 and sorts last.
    await draw(
      listOf({ rows: [row(1, '1'), row(3, '40'), row(2, '99')], ...props })
    )
    const [was, ...more] = labelled('27')
    const [now] = labelled('99')
    expect(more).length(0)
    expect(was.textContent).includes('#27')
    expect(now.textContent).includes('#99')
    // The old card stays drawn over the new, untouchable, fading out; the
    // new one fades in from nothing. Both go with the card as it moves.
    expect(was.closest('[aria-hidden="true"]')).not.equals(null)
    expect(now.closest('[aria-hidden="true"]')).equals(null)
    expect(shown(was)).greaterThan(0)
    expect(shown(now)).equals(0)
    const wrapper = (element: HTMLElement): Element | null =>
      element.closest('[data-testid="Edit roster players"] > * > *')
    expect(wrapper(was)).equals(wrapper(now))
    await wait(EXIT_MS + STALL_MS + SETTLED)
    expect(labelled('27')).length(0)
    expect(labelled('99')).length(1)
  })

  it('L7: never draws a name made private, not even in a fading copy', async function () {
    mount()
    const props = {
      unrostered: [] as number[],
      onRosteredChange: () => undefined
    }
    const hidden = (at: EditRosterRow): EditRosterRow => ({
      ...at,
      name: at.navigationTitle,
      sortName: at.navigationTitle
    })
    /** Fails if the full name is drawn or labelled anywhere, in any layer. */
    const unseen = (): void => {
      expect(host.textContent).not.includes('Mookie Betts')
      expect(host.querySelector('[aria-label*="Mookie Betts"]')).equals(null)
    }
    /** Checks every few frames until any cross-fade has long gone. */
    const unseenThrough = async (): Promise<void> => {
      unseen()
      for (let at = 0; at < EXIT_MS + STALL_MS + SETTLED; at += 40) {
        await wait(40)
        unseen()
      }
    }
    await draw(listOf({ rows: [row(1, '1'), row(2, '27')], ...props }))
    expect(host.textContent).includes('Mookie Betts')
    // At a label change: the name goes private as the number changes.
    await draw(
      listOf({ rows: [hidden(row(1, '1')), hidden(row(2, '99'))], ...props })
    )
    await unseenThrough()
    expect(host.textContent).includes('Mookie B')
    // During one: a number change is fading when the name goes private.
    await draw(listOf({ rows: [row(1, '1'), row(2, '27')], ...props }))
    await wait(EXIT_MS + STALL_MS + SETTLED)
    await draw(listOf({ rows: [row(1, '1'), row(2, '99')], ...props }))
    expect(
      host.querySelector('[aria-hidden="true"] [aria-label*="jersey 27,"]')
    ).not.equals(null)
    await draw(
      listOf({ rows: [hidden(row(1, '1')), hidden(row(2, '99'))], ...props })
    )
    await unseenThrough()
  })

  it('L7: names the cards a re-sort carries past others, and raises them while they move', async function () {
    expect(movedKeys(['a', 'b', 'c'], ['a', 'b', 'c'])).deep.equals([])
    expect(movedKeys(['a', 'b', 'c', 'd'], ['b', 'c', 'a', 'd'])).deep.equals([
      'a'
    ])
    expect(movedKeys(['a', 'b', 'c', 'd'], ['a', 'd', 'b', 'c'])).deep.equals([
      'd'
    ])
    // Joining and leaving are not moves.
    expect(movedKeys(['a', 'b'], ['a', 'x', 'b'])).deep.equals([])
    expect(movedKeys(['a', 'b', 'c'], ['a', 'c'])).deep.equals([])
    expect(movedKeys(['a', 'b'], ['b', 'a'])).length(1)
    mount()
    const rows = [row(1, '1'), row(2, '2'), row(3, '3')]
    await draw(listOf({ rows }))
    // The list's rows in order: the share row, the cards, Create, Existing.
    const wrapper = (at: number): HTMLElement =>
      list().firstElementChild!.children[at] as HTMLElement
    // A game-only edit sorts the first card last.
    await draw(
      listOf({ rows: [rows[1], rows[2], { ...rows[0], jersey: '9' }] })
    )
    expect(wrapper(3).textContent).includes('#9')
    expect(wrapper(3).style.zIndex).equals('1')
    expect(wrapper(1).style.zIndex).equals('')
    await wait(MOVE_MS + SETTLED)
    expect(wrapper(3).style.zIndex).equals('')
  })

  it('L4: wraps each card in a view that fades it in and out and moves it only when the cards move', async function () {
    mount()
    const rows = [row(1, '1'), row(2, '2')]
    await draw(listOf({ rows }), false)
    let wrappers = wrappersOf(host)
    expect([...wrappers.keys()]).deep.equals([
      'share',
      'player:1',
      'player:2',
      'create',
      'existing'
    ])
    for (const [key, props] of wrappers) {
      expect(builder(props.exiting), key).equals('FadeOut')
      // Drawn with the list: no fade of its own, and nothing moves yet.
      expect(props.entering, key).equals(undefined)
      expect(props.layout, key).equals(undefined)
    }
    // A player created: his card fades in, and the cards below move.
    await draw(listOf({ rows: [...rows, row(3, '3')] }), false)
    wrappers = wrappersOf(host)
    expect(builder(wrappers.get('player:3')!.entering)).equals('FadeIn')
    expect(wrappers.get('player:1')!.entering).equals(undefined)
    for (const props of wrappers.values())
      expect(builder(props.layout)).equals('LinearTransition')
    // The next render, with the same cards, moves nothing.
    await draw(
      listOf({ rows: [...rows, row(3, '3')], rosterBusy: true }),
      false
    )
    for (const props of wrappersOf(host).values())
      expect(props.layout).equals(undefined)
    // A card whose height changes (a longer name) is not moved either.
    await draw(
      listOf({
        rows: [
          { ...rows[0], name: 'Mookie Markus Lynn Betts' },
          rows[1],
          row(3, '3')
        ]
      }),
      false
    )
    for (const props of wrappersOf(host).values())
      expect(props.layout).equals(undefined)
    // Hidden, a card joins; shown again, nothing moves and nothing fades.
    await draw(listOf({ rows, visible: false }), false)
    await draw(listOf({ rows: [...rows, row(4, '4')], visible: false }), false)
    await draw(listOf({ rows: [...rows, row(4, '4')], visible: true }), false)
    wrappers = wrappersOf(host)
    for (const [key, props] of wrappers) {
      expect(props.layout, key).equals(undefined)
      expect(props.entering, key).equals(undefined)
    }
    // The rule itself, as a phone takes it: visible in both renders.
    const one = { arrangement: 'a', visible: true }
    expect(cardLayoutArranged(one, one, false)).equals(true)
    expect(cardLayoutArranged(one, one, true)).equals(false)
    expect(cardLayoutArranged(one, { ...one, arrangement: 'b' }, true)).equals(
      true
    )
    expect(
      cardLayoutArranged({ ...one, visible: false }, one, false),
      'shown again'
    ).equals(false)
    expect(cardLayoutArranged(undefined, one, false), 'first').equals(false)
    expect(cardLayoutArranged(one, { ...one, visible: false }, false)).equals(
      false
    )
  })

  it('L4: fades the empty line out as the first card comes, and grows and collapses each status line', async function () {
    mount()
    await draw(listOf({ rows: [], loading: true }), false)
    const expandings = (): Array<Record<string, any>> =>
      fibersOf(host)
        .filter(one => one.type === Expanding)
        .map(one => one.memoizedProps!)
    // The spinner, the unavailable line and the error, each its own line.
    expect(expandings()).length(3)
    for (const props of expandings()) {
      expect(props.gap).equals(8)
      expect(props.appear ?? false).equals(false)
    }
    expect(expandings().map(props => props.open)).deep.equals([
      true,
      false,
      false
    ])
    expect(wrappersOf(host).has('empty')).equals(false)
    // Loading ends with nobody: the empty line fades in.
    await draw(listOf({ rows: [], loading: false }), false)
    expect(builder(wrappersOf(host).get('empty')!.entering)).equals('FadeIn')
    expect(expandings()[0].open).equals(false)
    // The first player: his card fades in, and the empty line goes.
    await draw(listOf({ rows: [row(1, '1')] }), false)
    const wrappers = wrappersOf(host)
    expect(wrappers.has('empty')).equals(false)
    expect(builder(wrappers.get('player:1')!.entering)).equals('FadeIn')
    // The list itself stands in the column, with no motion of its own.
    const scroller = fibersOf(host).find(
      one => one.memoizedProps?.testID === 'Edit roster players'
    )!
    expect(scroller.memoizedProps!.layout).equals(undefined)
    expect(list().parentElement!.style.flexGrow).equals('1')
    await draw(
      listOf({ rows: [row(1, '1')], error: 'Unable to refresh roster' })
    )
    expect(expandings()[2].open).equals(true)
  })

  it('L5: under Reduce Motion fades the cards in and out briefly and cross-fades a re-sorted card', async function () {
    mount()
    const rows = [row(1, '1'), row(2, '2')]
    await draw(listOf({ rows }), true)
    await draw(listOf({ rows: [...rows, row(3, '3')] }), true)
    let wrappers = wrappersOf(host)
    const joined = wrappers.get('player:3')!
    expect(builder(joined.entering)).equals('FadeIn')
    expect(joined.entering.durationV).equals(REDUCED_MS)
    expect(joined.exiting.durationV).equals(REDUCED_MS)
    // A re-sort: the moved card fades out and in, nothing slides.
    await draw(listOf({ rows: [rows[1], row(3, '3'), rows[0]] }), true)
    wrappers = wrappersOf(host)
    for (const props of wrappers.values())
      expect(builder(props.layout)).equals('FadingTransition')
    // The setting changing between renders keeps the hooks in order.
    await draw(listOf({ rows }), false)
    await draw(listOf({ rows: [rows[1], rows[0]] }), true)
    await draw(listOf({ rows }), false)
    expect(builder(wrappersOf(host).get('player:1')!.layout)).equals(
      'LinearTransition'
    )
  })

  it('L6: restores the scroll offset once and reports scrolls, with the cards wrapped', async function () {
    mount()
    const offsets: number[] = []
    const rows = Array.from({ length: 12 }, (_, at) => row(at + 1, `${at + 1}`))
    await draw(
      listOf({
        rows,
        initialScrollOffset: 211,
        onScrollOffset: offset => offsets.push(offset)
      })
    )
    expect(list().scrollTop).equals(211)
    await act(async () => {
      list().scrollTop = 300
      list().dispatchEvent(new window.Event('scroll'))
      await new Promise(resolve => setTimeout(resolve, 150))
    })
    expect(offsets.at(-1)).equals(300)
  })

  it('L8: eases a card’s dim on a wrapper, beside its switch', async function () {
    mount()
    const card = (
      props: Partial<React.ComponentProps<typeof ScoringPlayerCard>>
    ): React.ReactElement => (
      <ScoringPlayerCard label="Card" onPress={() => undefined} {...props} />
    )
    await draw(card({ disabled: true, width: '48%' }))
    const pressable = (): HTMLElement =>
      host.querySelector<HTMLElement>('[aria-label="Card"]')!
    const wrapper = (): HTMLElement => pressable().parentElement!
    // Dim from its first frame, with no fade at mount.
    expect(getComputedStyle(wrapper()).opacity).equals('0.4')
    expect(pressable().style.opacity).equals('')
    expect(wrapper().style.width).equals('48%')
    await draw(card({ disabled: false, width: '48%' }))
    expect(Number(getComputedStyle(wrapper()).opacity)).lessThan(1)
    await fadedTo(wrapper, '1')
    // Beside a switch, the wrapper takes the card's share of the row.
    await draw(
      card({
        disabled: true,
        trailing: <Text accessibilityLabel="Switch">on</Text>
      })
    )
    const bordered = host.querySelector<HTMLElement>(
      '[data-testid="Player card Card"]'
    )!
    const [eased, slot] = [...bordered.children] as HTMLElement[]
    expect(eased).equals(wrapper())
    expect(eased.style.flexGrow).equals('1')
    expect(getComputedStyle(eased).minWidth).equals('0px')
    expect(eased.contains(host.querySelector('[aria-label="Switch"]'))).equals(
      false
    )
    expect(slot.contains(host.querySelector('[aria-label="Switch"]'))).equals(
      true
    )
    expect(slot.style.opacity).equals('')
  })

  describe('RosterEditor around the list', function () {
    const state = initialScoringState(scoringSession(gameFixture))
    const button = (label: string): HTMLElement | null =>
      shownIn(host, `[aria-label="${label}"]`)
    const press = async (label: string): Promise<void> => {
      const found = button(label)
      expect(found, label).not.equals(null)
      await act(async () => {
        found!.click()
      })
    }
    /**
     * `press` in a synchronous `act`, for a read of what the tap leaves
     * drawn only for `FADE_OUT_MS` (a leaving pane, a lagged arrangement):
     * the tap's renders and effects are all flushed before it returns, and
     * no timer runs until the reads after it are done. An awaited `act`
     * yields to the event loop between its flushes, and on a busy machine
     * (the commit gate runs the whole suite at once) the pane's timer can
     * run out inside it.
     */
    const pressNow = (label: string): void => {
      const found = button(label)
      expect(found, label).not.equals(null)
      act(() => {
        found!.click()
      })
    }
    const testId = (id: string): HTMLElement =>
      host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
    const lists = (): HTMLElement[] => [
      ...host.querySelectorAll<HTMLElement>(
        '[data-testid="Edit roster players"]'
      )
    ]
    const layerOf = (element: HTMLElement): HTMLElement =>
      element.closest<HTMLElement>('[aria-hidden="true"]')!
    /** The Lineup/Defense panel's fade and its drag group, by their keys. */
    const panelFades = (): Fiber[] =>
      fibersOf(host).filter(
        one =>
          one.type === StateCrossFade &&
          String(one.memoizedProps?.id).includes(':')
      )
    const dragKey = (): string =>
      `${panelFades()[0].key}/${
        fibersOf(host).find(one => one.type === RosterDragGroup)!.key
      }`
    /** The panel's cross-fade layers: what each holds, and its timing. */
    const panelLayers = (): Array<Record<string, any>> =>
      fibersOf(host)
        .filter(
          one =>
            one.memoizedProps != null &&
            'holds' in one.memoizedProps &&
            'exitMs' in one.memoizedProps &&
            String(one.memoizedProps.holds).includes(':')
        )
        .map(one => one.memoizedProps!)
    const areas = (): HTMLElement[] => [
      ...host.querySelectorAll<HTMLElement>(
        '[data-testid="Roster lineup area"]'
      )
    ]
    const groups = (): Array<string | null> =>
      fibersOf(host)
        .filter(one => one.type === RosterDragGroup)
        .map(one => one.key)
    /** The players in the lineup slots under `within`, in order. */
    const lineupIn = (within: Element): number[] =>
      [
        ...within.querySelectorAll(
          '[data-roster-target^="lineup-"][data-roster-player]'
        )
      ].map(one => Number(one.getAttribute('data-roster-player')))

    it('L9: cross-fades a team switch, each team’s list keeping its own scroll', async function () {
      mount()
      const drafts: RosterEditorDraft[] = []
      await draw(
        <RosterEditor
          state={state}
          initialDraft={{
            draft: state.session,
            side: 'away',
            mode: 'editRoster',
            scrollOffsets: { home: 123 }
          }}
          onDraftChange={draft => drafts.push(draft)}
          onSave={() => undefined}
        />
      )
      expect(lists()).length(1)
      await press('Home Team')
      const [away, home] = lists()
      // The away list stays drawn over the home one, fading out.
      const leaving = layerOf(away)
      expect(leaving).not.equals(null)
      expect(getComputedStyle(leaving).position).equals('absolute')
      expect(getComputedStyle(leaving).pointerEvents).equals('none')
      expect(home.closest('[aria-hidden="true"]')).equals(null)
      // The home cards are a fresh mount: none fades on its own.
      const homeKeys = state.session.liveData.boxscore.teams.home.players.map(
        id => `local:${id}`
      )
      const wrappers = wrappersOf(host)
      for (const key of homeKeys)
        if (wrappers.has(key))
          expect(wrappers.get(key)!.entering, key).equals(undefined)
      expect(home.scrollTop).equals(123)
      // A late scroll of the leaving list is the away team's.
      await act(async () => {
        away.scrollTop = 40
        away.dispatchEvent(new window.Event('scroll'))
        await new Promise(resolve => setTimeout(resolve, 150))
      })
      const offsets = drafts.at(-1)!.scrollOffsets!
      expect(offsets.home).equals(123)
      expect(offsets.away).equals(40)
      await wait(EXIT_MS + STALL_MS)
      expect(lists()).length(1)
    })

    it('L4: draws a created player’s card unseen until its fade in starts, the Create Player sheet sliding away', async function () {
      mount()
      // A new element each time, so the editor and its list render again.
      const editor = (): React.ReactElement => (
        <RosterEditor
          state={state}
          onCreatePlayer={async (_team, player) =>
            asRosterEntry({
              userId: userIdOfGumbo(4242),
              gumboId: 4242,
              shortName: `${player.firstName} ${player.lastName.slice(0, 1)}`,
              jersey: '',
              positions: [],
              isPlayer: true,
              role: 'member',
              section: 'player',
              staffRoles: [],
              inheritedFrom: null
            })
          }
          onSave={() => undefined}
        />
      )
      await draw(editor())
      const before = new Set(wrappersOf(host).keys())
      await press('Create Player')
      for (const [label, value] of [
        ['First Name', 'Larry'],
        ['Last Name', 'Doby']
      ]) {
        const field = document.querySelector<HTMLInputElement>(
          `[aria-label="${label}"]`
        )!
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          )!.set!.call(field, value)
          field.dispatchEvent(new window.Event('input', { bubbles: true }))
        })
      }
      const sheet = document.querySelector<HTMLElement>(
        '[data-testid="Scoring sheet"]'
      )!
      // The sheet's own Create Player, not the list's.
      const save = [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-label="Create Player"]'
        )
      ].find(one => sheet.contains(one))!
      await act(async () => {
        save.click()
      })
      const joined = [...wrappersOf(host).keys()].filter(
        key => !before.has(key)
      )
      expect(joined).length(1)
      const fiber = fibersOf(host).find(one => one.key === joined[0])!
      expect(fiber.memoizedProps?.entering, 'its entering').not.equals(
        undefined
      )
      let element: Fiber | null = fiber
      while (element != null && !(element.stateNode instanceof HTMLElement))
        element = element.child
      const box = element!.stateNode as HTMLElement
      expect(box.textContent).includes('Larry')
      // Reanimated starts the fade in the next animation frame (never, in
      // JSDOM): until then the card is hidden, through every render before
      // it, as the list renders again when the cards below are laid out.
      expect(getComputedStyle(box).visibility).equals('hidden')
      await draw(editor())
      expect(getComputedStyle(box).visibility).equals('hidden')
      // The sheet slides back down, still drawn, until its modal reports
      // that it has gone (its animation's end, which JSDOM never plays).
      expect(document.body.contains(sheet)).equals(true)
      await wait(FADE_OUT_MS + SETTLED)
      expect(document.body.contains(sheet)).equals(true)
      await endModalMotion()
      expect(document.body.contains(sheet)).equals(false)
      expect(document.querySelector('[aria-label="First Name"]')).equals(null)
    })

    it('L9: cross-fades the Roster and Lineup panels, and rebuilds the drag group at each showing', async function () {
      mount()
      await draw(<RosterEditor state={state} onSave={() => undefined} />)
      const roster = (): HTMLElement => testId('Roster panel')
      const lineup = (): HTMLElement => testId('Lineup panel')
      pressNow('Lineup')
      const first = dragKey()
      // Leaving, the Roster panel lies over the Lineup one, fading out.
      expect(getComputedStyle(roster()).position).equals('absolute')
      expect(roster().getAttribute('aria-hidden')).equals('true')
      await wait(FADE_OUT_MS + SETTLED)
      expect(getComputedStyle(roster()).display).equals('none')
      await fadedTo(roster, '0')
      await press('Defense')
      pressNow('Roster')
      // Shown again, faded in from nothing; nothing in it moves.
      expect(Number(getComputedStyle(roster()).opacity)).lessThan(1)
      for (const props of wrappersOf(host).values())
        expect(props.layout).equals(undefined)
      // The panel left still draws Defense while it fades out over it.
      expect(getComputedStyle(lineup()).display).not.equals('none')
      expect(getComputedStyle(lineup()).position).equals('absolute')
      expect(getComputedStyle(lineup()).pointerEvents).equals('none')
      expect(lineup().getAttribute('aria-hidden')).equals('true')
      expect(
        lineup().querySelector('[data-testid="Defense roster grid"]')
      ).not.equals(null)
      await wait(FADE_OUT_MS + SETTLED)
      expect(getComputedStyle(lineup()).display).equals('none')
      await fadedTo(roster, '1')
      await press('Lineup')
      expect(dragKey()).not.equals(first)
    })

    it('L9: never leaves a team’s list behind on the coach’s screen, and cross-fades Box Score and Plan', async function () {
      mount()
      const coach = (mode: RosterEditorDraft['mode']): React.ReactElement => (
        <RosterEditor
          state={state}
          audience="coach"
          fixedSide="home"
          renderBoxScore={() => <Text>Line score here</Text>}
          initialDraft={{ draft: state.session, side: 'home', mode }}
          onSave={() => undefined}
        />
      )
      await draw(coach('boxScore'))
      const box = (): HTMLElement => testId('Roster box score')
      const plan = (): HTMLElement => testId('Roster plan')
      const panels = testId('Roster panels')
      // Opened on it, the box score does not fade in.
      expect(getComputedStyle(box()).opacity).equals('1')
      // The panels' area is the column's one flexible view under the header.
      const column = panels.parentElement!
      expect(
        [...column.children].filter(
          child => getComputedStyle(child).flexGrow === '1'
        )
      ).deep.equals([panels])
      expect(getComputedStyle(box()).position).not.equals('absolute')
      await wait(FADE_OUT_MS + SETTLED)
      for (const id of ['Roster panel', 'Lineup panel', 'Roster plan'])
        expect(getComputedStyle(testId(id)).display, id).equals('none')
      // The tabs' thumb is drawn faded out, its place kept.
      const thumb = shownIn(host, '[data-testid="Roster selector thumb"]')!
      expect(getComputedStyle(thumb).opacity).equals('0')
      const fill = testId('Box Score pill fill')
      expect(getComputedStyle(fill).opacity).equals('1')
      expect(fill.getAttribute('aria-hidden')).equals('true')
      const pillColor = getComputedStyle(
        testId('Box Score pill')
      ).backgroundColor
      pressNow('Plan')
      // Box Score fades out over Plan, still drawn, untouchable.
      expect(getComputedStyle(box()).position).equals('absolute')
      expect(getComputedStyle(box()).pointerEvents).equals('none')
      expect(box().getAttribute('aria-hidden')).equals('true')
      expect(box().textContent).includes('Line score here')
      expect(getComputedStyle(plan()).position).not.equals('absolute')
      expect(Number(getComputedStyle(plan()).opacity)).lessThan(1)
      await wait(FADE_OUT_MS + SETTLED)
      expect(getComputedStyle(box()).display).equals('none')
      expect(box().textContent).equals('')
      await fadedTo(() => thumb, '1')
      await fadedTo(() => fill, '0')
      // The pill's own colour is the idle one whether or not it is chosen.
      expect(getComputedStyle(testId('Box Score pill')).backgroundColor).equals(
        pillColor
      )
      pressNow('Box Score')
      expect(getComputedStyle(plan()).position).equals('absolute')
      expect(plan().getAttribute('aria-hidden')).equals('true')
      await wait(FADE_OUT_MS + SETTLED)
      expect(getComputedStyle(plan()).display).equals('none')
      // Box Score to Roster: the box score fades out over the roster.
      pressNow('Roster')
      expect(getComputedStyle(box()).position).equals('absolute')
      expect(box().getAttribute('aria-hidden')).equals('true')
      // His one team: a press of every tab never leaves a list behind.
      for (const tab of ['Lineup', 'Roster', 'Defense', 'Roster']) {
        await press(tab)
        expect(lists(), tab).length(1)
      }
      await wait(FADE_OUT_MS + SETTLED)
      // Roster to Box Score: the roster fades out over it.
      pressNow('Box Score')
      expect(getComputedStyle(testId('Roster panel')).position).equals(
        'absolute'
      )
      expect(testId('Roster panel').getAttribute('aria-hidden')).equals('true')
      await wait(FADE_OUT_MS + SETTLED)
      expect(getComputedStyle(testId('Roster panel')).display).equals('none')
    })

    it('L10: cross-fades Lineup and Defense and a team switch on Lineup, each layer with its own drag group', async function () {
      mount()
      await draw(
        <RosterEditor
          state={state}
          initialDraft={{ draft: state.session, side: 'away', mode: 'lineup' }}
          onSave={() => undefined}
        />
      )
      expect(areas()).length(1)
      expect(groups()).deep.equals(['away:lineup'])
      const leaves = async (
        tab: string,
        from: string,
        to: string
      ): Promise<[HTMLElement, HTMLElement]> => {
        await press(tab)
        const [leaving, arriving] = areas()
        // The old content stays the same view, over the new and untouchable.
        const layer = layerOf(leaving)
        expect(layer, tab).not.equals(null)
        expect(getComputedStyle(layer).position).equals('absolute')
        expect(getComputedStyle(layer).pointerEvents).equals('none')
        expect(arriving.closest('[aria-hidden="true"]')).equals(null)
        // First in the page, as a first-match reader would find it.
        expect(leaving.compareDocumentPosition(arriving) & 4).equals(4)
        // A fresh drag group in the new layer, the old one kept in its own.
        expect(groups()).deep.equals([from, to])
        return [leaving, arriving]
      }
      const goes = async (): Promise<void> => {
        await wait(EXIT_MS + STALL_MS)
        expect(areas()).length(1)
        expect(panelLayers()).length(1)
      }
      const grid = '[data-testid="Defense roster grid"]'
      const lineup = '[aria-label="Batting lineup"]'
      {
        const [leaving, arriving] = await leaves(
          'Defense',
          'away:lineup',
          'away:defense'
        )
        expect(leaving.querySelector(lineup)).not.equals(null)
        // Drawn at once, with no wait.
        expect(arriving.querySelector(grid)).not.equals(null)
        expect(arriving.querySelector(lineup)).equals(null)
      }
      await goes()
      expect(groups()).deep.equals(['away:defense'])
      {
        const [leaving, arriving] = await leaves(
          'Lineup',
          'away:defense',
          'away:lineup'
        )
        expect(leaving.querySelector(grid)).not.equals(null)
        expect(arriving.querySelector(lineup)).not.equals(null)
        expect(arriving.querySelector(grid)).equals(null)
      }
      await goes()
      {
        const [leaving, arriving] = await leaves(
          'Home Team',
          'away:lineup',
          'home:lineup'
        )
        const away = state.session.liveData.boxscore.teams.away.battingOrder
        const home = state.session.liveData.boxscore.teams.home.battingOrder
        expect(lineupIn(leaving)).deep.equals(away)
        expect(lineupIn(arriving)).deep.equals(home)
      }
      await goes()
      expect(groups()).deep.equals(['home:lineup'])
    })

    it('L10: sizes the Defense grid only from the layer that shows', async function () {
      mount()
      // A pitcher off the field on each side, so each grid has a card.
      const draft = copyState(state.session)
      for (const side of ['away', 'home'] as const)
        draft.liveData.boxscore.teams[side].defense.P = null
      await draw(
        <RosterEditor
          state={state}
          initialDraft={{ draft, side: 'away', mode: 'defense' }}
          onSave={() => undefined}
        />
      )
      await press('Home Team')
      const [leaving, arriving] = areas()
      expect(layerOf(leaving)).not.equals(null)
      const minimum = (area: HTMLElement): string =>
        (area.lastElementChild as HTMLElement).style.minHeight
      const unmeasured = `${defenseRosterMinimum(0, false)}px`
      expect(minimum(arriving)).equals(unmeasured)
      // The leaving panel's height resizes nothing.
      await layOut(leaving, { height: 100 })
      expect(minimum(arriving)).equals(unmeasured)
      await layOut(arriving, { height: 100 })
      const measured = `${defenseRosterMinimum(100, false)}px`
      expect(minimum(arriving)).equals(measured)
      await layOut(leaving, { height: AREA_SETTLED })
      expect(minimum(arriving)).equals(measured)
      // Nor does the leaving grid's width: the cards stay nearly half.
      const grids = [
        ...host.querySelectorAll<HTMLElement>(
          '[data-testid="Defense roster grid"]'
        )
      ]
      expect(grids).length(2)
      const cardWidth = (): string =>
        (grids[1].firstElementChild as HTMLElement).style.width
      expect(cardWidth()).equals('47%')
      await layOut(grids[0], { width: 500 })
      expect(cardWidth()).equals('47%')
      await layOut(grids[1], { width: 500 })
      expect(cardWidth()).equals(`${(500 - ROSTER_CARD_GAP) / 2}px`)
    })

    it('L10: draws the panel at once on a visit after a team switch, and cross-fades it under Reduce Motion and for the coach', async function () {
      mount()
      await draw(<RosterEditor state={state} onSave={() => undefined} />)
      await press('Home Team')
      await press('Lineup')
      // A fresh fade for the visit: one layer, drawn at once, no fade of it.
      expect(panelFades()).length(1)
      expect(panelLayers()).length(1)
      expect(panelLayers()[0].holds).equals('home:lineup')
      expect(areas()).length(1)
      // Nothing between the panel and its content fades: only the panel's
      // own fade runs.
      const panel = testId('Lineup panel')
      for (
        let up = areas()[0].parentElement!;
        up !== panel;
        up = up.parentElement!
      )
        expect(['', '1']).includes(getComputedStyle(up).opacity)
      expect(
        testId('Lineup panel').querySelector('[aria-hidden="true"]')
      ).equals(null)
      // Under Reduce Motion both layers take the short cross-fade.
      await draw(
        <RosterEditor
          state={state}
          initialDraft={{ draft: state.session, side: 'home', mode: 'lineup' }}
          onSave={() => undefined}
        />,
        true
      )
      await press('Defense')
      expect(panelLayers().map(one => one.holds)).deep.equals([
        'home:lineup',
        'home:defense'
      ])
      for (const layer of panelLayers()) {
        expect(layer.exitMs).equals(REDUCED_MS)
        expect(layer.enterMs).equals(REDUCED_MS)
      }
      await act(async () => {
        root.unmount()
      })
      host.remove()
      // The coach's one team: Lineup and Defense still cross-fade.
      mount()
      await draw(
        <RosterEditor
          state={state}
          audience="coach"
          fixedSide="home"
          initialDraft={{ draft: state.session, side: 'home', mode: 'lineup' }}
          onSave={() => undefined}
        />
      )
      expect(button('Away Team')).equals(null)
      await press('Defense')
      expect(panelLayers().map(one => one.holds)).deep.equals([
        'home:lineup',
        'home:defense'
      ])
      expect(layerOf(areas()[0])).not.equals(null)
      await press('Lineup')
      await wait(EXIT_MS + STALL_MS)
      expect(panelLayers().map(one => one.holds)).deep.equals(['home:lineup'])
    })

    it('L11: eases the mode line, the crowded sizes and the footer, with no clip over the bar', async function () {
      mount()
      let renders = 0
      const editor = (
        props: Partial<React.ComponentProps<typeof RosterEditor>>
      ): React.ReactElement => (
        <Profiler
          id="editor"
          onRender={() => {
            renders++
          }}
        >
          <ScoringSheetHeight.Provider value={300}>
            <RosterEditor
              state={state}
              bottomInset={34}
              dictation={{
                control: <Text accessibilityLabel="Round control">mic</Text>,
                chat: <Text accessibilityLabel="Roster chat">said</Text>
              }}
              onSave={() => undefined}
              {...props}
            />
          </ScoringSheetHeight.Provider>
        </Profiler>
      )
      await draw(editor({}))
      const line = (): Fiber =>
        fibersOf(host).find(
          one => one.type === Expanding && one.memoizedProps?.gap === 4
        )!
      const fade = (within: Fiber): Record<string, any> => {
        for (let one = within.child; one != null; one = one.child)
          if (one.type === StateCrossFade) return one.memoizedProps!
        throw new Error('No cross-fade in the line')
      }
      expect(line().memoizedProps!.resize).equals(true)
      expect(line().memoizedProps!.open).equals(true)
      expect(fade(line()).id).equals('editRoster')
      await press('Lineup')
      expect(fade(line()).id).equals('lineup')
      // The Roster's line stays drawn, leaving, while the Lineup's shows.
      const instruction = 'Tap player to edit.'
      const leaving = [...host.querySelectorAll('[aria-hidden="true"]')].find(
        one => (one.textContent ?? '').includes(instruction)
      )
      expect(leaving).not.equals(undefined)
      expect(host.textContent).includes('Tap to add to lineup.')
      await wait(EXIT_MS + STALL_MS)
      expect(host.textContent).not.includes(instruction)
      const header = testId('Roster editor top')
      const headerContent = header.firstElementChild!
        .firstElementChild as HTMLElement
      const column = header.parentElement!
      const footer = testId('Roster footer')
      const box = (id: string): string => testId(id).style.height
      const mic = testId('Roster mic')
      expect(header.style.maxHeight).equals('48px')
      expect(['0px', '']).includes(headerContent.style.marginTop)
      expect(getComputedStyle(column).gap).equals('4px')
      expect(getComputedStyle(footer).gap).equals('6px')
      expect(box('Roster cancel box')).equals('36px')
      expect(box('Roster save box')).equals('36px')
      expect(mic.style.width).equals('48px')
      await press('Defense')
      // At the tap the sizes are still Lineup's: they ease to Defense's.
      expect(header.style.maxHeight).not.equals('28px')
      expect(box('Roster save box')).not.equals('28px')
      expect(line().memoizedProps!.open).equals(false)
      await wait(EXIT_MS + STALL_MS)
      expect(header.style.maxHeight).equals('28px')
      expect(headerContent.style.marginTop).equals('-6px')
      expect(getComputedStyle(column).gap).equals('2px')
      expect(getComputedStyle(footer).gap).equals('2px')
      expect(box('Roster cancel box')).equals('28px')
      expect(box('Roster save box')).equals('28px')
      expect(mic.style.width).equals('40px')
      expect(mic.style.height).equals('40px')
      expect(mic.style.borderTopLeftRadius).equals('20px')
      const cancel = button('Cancel')!
      expect(cancel.style.height).equals('100%')
      expect(cancel.style.minHeight).equals('0px')
      // Shut, the line draws nothing.
      expect(host.textContent).not.includes('Tap to add to lineup.')
      await press('Lineup')
      expect(line().memoizedProps!.open).equals(true)
      await wait(EXIT_MS + STALL_MS)
      // The bar carries its own drop, and nothing that clips sits above it.
      const bar = testId('Roster footer bar')
      expect(bar.style.marginBottom).equals('-10px')
      const barFiber = fibersOf(host).find(
        one => one.memoizedProps?.testID === 'Roster footer bar'
      )!
      expect(under(barFiber, Expanding)).equals(false)
      expect(under(barFiber, StateCrossFade)).equals(false)
      // The chat follows the footer's height without a render.
      const before = renders
      await layOut(footer, { height: 60 })
      await wait(50)
      expect(renders).equals(before)
      expect(testId('Roster chat overlay').style.bottom).equals('64px')
    })

    it('L11: grows each line above the bar in and out on its own', async function () {
      mount()
      const draft = copyState(state.session)
      const field = draft.liveData.boxscore.teams.away.defense
      field.C = field.P
      // A wide window: react-native-web reads the document's size.
      const element = document.documentElement
      const width = Object.getOwnPropertyDescriptor(element, 'clientWidth')
      Object.defineProperty(element, 'clientWidth', {
        configurable: true,
        value: 900
      })
      window.dispatchEvent(new window.Event('resize'))
      try {
        await draw(
          <ScoringSheetHeight.Provider value={400}>
            <RosterEditor
              state={state}
              initialDraft={{ draft, side: 'away', mode: 'lineup' }}
              onSave={() => undefined}
            />
          </ScoringSheetHeight.Provider>
        )
        const lines = (): Array<Record<string, any>> =>
          fibersOf(host)
            .filter(
              one =>
                one.type === Expanding &&
                (one.memoizedProps?.gap === 6 || one.memoizedProps?.gap === 2)
            )
            .map(one => one.memoizedProps!)
        const [error, note, problem] = lines()
        expect(error.open).equals(true)
        expect(error.gap).equals(6)
        expect(note.open).equals(false)
        expect(problem.open).equals(false)
        // A crowded Defense tab moves the problem onto its own line.
        await press('Defense')
        const [error2, , problem2] = lines()
        expect(error2.open).equals(false)
        expect(problem2.open).equals(true)
        expect(problem2.gap).equals(2)
        // Collapsing, the old line still holds its words until shut.
        const alerts = (): number =>
          testId('Roster footer').querySelectorAll('[role="alert"]').length
        expect(alerts()).equals(2)
        await wait(EXIT_MS + STALL_MS)
        expect(alerts()).equals(1)
        await press('Clear P')
        expect(lines()[2].open).equals(false)
        expect(testId('Roster footer').textContent).includes('duplicate')
        await wait(EXIT_MS + STALL_MS)
        expect(alerts()).equals(0)
      } finally {
        if (width == null) Reflect.deleteProperty(element, 'clientWidth')
        else Object.defineProperty(element, 'clientWidth', width)
        window.dispatchEvent(new window.Event('resize'))
      }
    })

    it('L11: rearranges the selectors only while they are faded out, on the same two pills', async function () {
      mount()
      const element = document.documentElement
      const width = Object.getOwnPropertyDescriptor(element, 'clientWidth')
      const sized = async (to: number): Promise<void> => {
        Object.defineProperty(element, 'clientWidth', {
          configurable: true,
          value: to
        })
        await act(async () => {
          window.dispatchEvent(new window.Event('resize'))
        })
      }
      const editor = (height: number): React.ReactElement => (
        <ScoringSheetHeight.Provider value={height}>
          <RosterEditor
            state={state}
            initialDraft={{
              draft: state.session,
              side: 'away',
              mode: 'lineup'
            }}
            onSave={() => undefined}
          />
        </ScoringSheetHeight.Provider>
      )
      const block = (): HTMLElement => testId('Roster selectors')
      const thumbs = (): HTMLElement[] => [
        ...block().querySelectorAll<HTMLElement>(
          '[data-testid="Roster selector thumb"]'
        )
      ]
      const selectors = (): Array<Record<string, any>> =>
        fibersOf(host)
          .filter(one => one.type === RosterSelector)
          .map(one => one.memoizedProps!)
      try {
        // Between 330 and 440: Defense alone is crowded, a row.
        await sized(900)
        await draw(editor(400))
        expect(block().style.flexDirection).equals('column')
        const [team, mode] = thumbs()
        // A pill with a segment chosen shows its thumb from the first frame.
        expect(getComputedStyle(team).opacity).equals('1')
        // The pills measured: three tabs in 300 points.
        await layOut(mode.parentElement!, { width: 300 })
        await layOut(team.parentElement!, { width: 300 })
        await wait(50)
        /** A thumb's `left`, 0 while it has none. */
        const leftOf = (thumb: HTMLElement): number =>
          thumb.style.left === '' ? 0 : Number.parseFloat(thumb.style.left)
        const left = (): number => leftOf(mode)
        expect(left()).equals(100)
        const blockFiber = fibersOf(host).find(
          one => one.memoizedProps?.testID === 'Roster selectors'
        )!
        let up = blockFiber.return
        while (up != null && up.type !== Expanding) up = up.return
        expect(up?.memoizedProps?.resize).equals(true)
        const selectorFibers = (): Fiber[] =>
          fibersOf(host).filter(one => one.type === RosterSelector)
        const before = selectorFibers()
        pressNow('Defense')
        // At the tap the block keeps its arrangement and fades out, while
        // the thumb is already on its way to Defense.
        expect(block().style.flexDirection).equals('column')
        expect(left()).at.least(100)
        await wait(FADE_OUT_MS / 2)
        expect(Number(getComputedStyle(block()).opacity)).lessThan(1)
        await wait(FADE_OUT_MS / 2 + SETTLED)
        expect(block().style.flexDirection).equals('row')
        await fadedTo(block, '1')
        // The same two pills throughout: neither was mounted again. (The team
        // pill's captions go in a row, so its views under them are new.)
        const after = selectorFibers()
        expect(after).length(2)
        after.forEach((fiber, at) => {
          expect(
            fiber === before[at] || fiber.alternate === before[at],
            `pill ${at}`
          ).equals(true)
        })
        expect(thumbs()[1]).equals(mode)
        expect(left()).at.least(100)
        expect(leftOf(thumbs()[0])).equals(0)
        for (const fiber of fibersOf(host).filter(
          one => one.type === RosterSelector
        ))
          expect(under(fiber, StateCrossFade)).equals(false)
        // Under 330 and narrow: the mode pill turns compact once faded out.
        await act(async () => {
          root.unmount()
        })
        host.remove()
        mount()
        await sized(500)
        await draw(editor(300))
        expect(selectors()[1].fitContent).equals(true)
        await press('Defense')
        expect(selectors()[1].fitContent).equals(true)
        expect(selectors()[1].compact).equals(false)
        await wait(FADE_OUT_MS + SETTLED)
        expect(selectors()[1].fitContent).equals(false)
        expect(selectors()[1].compact).equals(true)
      } finally {
        if (width == null) Reflect.deleteProperty(element, 'clientWidth')
        else Object.defineProperty(element, 'clientWidth', width)
        window.dispatchEvent(new window.Event('resize'))
      }
    })

    it('L11: keeps the Defense grid’s minimum from the panel’s height only below where it settles', async function () {
      for (const dense of [false, true])
        for (const height of [AREA_SETTLED, AREA_SETTLED + 1, 2000])
          expect(defenseRosterMinimum(height, dense)).equals(
            defenseRosterMinimum(AREA_SETTLED, dense)
          )
      expect(defenseRosterMinimum(AREA_SETTLED - 10, false)).lessThan(
        defenseRosterMinimum(AREA_SETTLED, false)
      )
      mount()
      let renders = 0
      await draw(
        <Profiler
          id="editor"
          onRender={() => {
            renders++
          }}
        >
          <RosterEditor
            state={state}
            initialDraft={{
              draft: state.session,
              side: 'away',
              mode: 'defense'
            }}
            onSave={() => undefined}
          />
        </Profiler>
      )
      const area = testId('Roster lineup area')
      const minimum = (): string =>
        (area.lastElementChild as HTMLElement).style.minHeight
      await layOut(area, { height: AREA_SETTLED + 20 })
      const settled = renders
      expect(minimum()).equals(`${defenseRosterMinimum(AREA_SETTLED, false)}px`)
      await layOut(area, { height: AREA_SETTLED + 40 })
      expect(renders).equals(settled)
      await layOut(area, { height: 100 })
      expect(minimum()).equals(`${defenseRosterMinimum(100, false)}px`)
    })
  })

  it('L11: draws the round button from an eased diameter, or from its size without one', async function () {
    mount()
    const dictation: Dictation = {
      enabled: true,
      connected: true,
      holding: false,
      busy: false,
      text: null,
      message: null,
      ask: null,
      setEnabled: () => undefined,
      hold: () => true,
      release: () => undefined,
      answer: () => undefined,
      dismiss: () => undefined
    }
    function Eased({ to }: { to?: number }): React.ReactElement {
      const diameter = useSharedValue(48)
      useEffect(() => {
        if (to != null) diameter.value = to
      }, [diameter, to])
      return (
        <PushToTalkButton
          dictation={dictation}
          shape="round"
          size={48}
          diameter={to == null ? undefined : diameter}
        />
      )
    }
    const round = (): HTMLElement =>
      host.querySelector<HTMLElement>('[aria-label="Dictation"]')!
    await draw(<Eased />)
    expect(round().style.width).equals('48px')
    await draw(<Eased to={48} />)
    await draw(<Eased to={40} />)
    await wait(50)
    expect(round().style.width).equals('40px')
    expect(round().style.height).equals('40px')
    expect(round().style.borderTopLeftRadius).equals('20px')
  })
})
