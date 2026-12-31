import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { EMPTY_SPOT } from '../../common/scoring/state'
import { layOutAll, pass, revealOf } from '../../test/easedIn'
import { mount, preferMotion, redraw, unmount } from '../../test/gameFormDom'
import { scoringSession } from '../../test/scoringSession'
import { drawnFrom, raised, stackCards } from '../../test/stackedCards'
import { onSteadyClock } from '../../test/steadyClock'
import {
  DEFENSE_CONTROL_ROW,
  FIELD_HEIGHT,
  fieldCardMetrics
} from './DefensiveField'
import { gameFixture } from './isUnscoredGame.test'
import { RosterEditor } from './RosterEditor'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { defenseRosterMinimum, RosterLists, slotKeys } from './RosterLists'
import { copyState, initialScoringState } from './scoringMachine'
import { POSITIONS } from './scoringTypes'

const node = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const tap = async (label: string): Promise<void> => {
  expect(node(label), label).not.equals(null)
  await act(async () => {
    node(label)!.click()
  })
}
const cards = (id: number): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-roster-player="${id}"]`)
]
const targets = (): string[] =>
  [...document.querySelectorAll('[data-roster-target^="lineup-"]')].map(
    each => each.getAttribute('data-roster-target') ?? ''
  )

describe('the roster lists', function () {
  onSteadyClock()
  let restores: Array<() => void> = []
  const state = initialScoringState(scoringSession(gameFixture))
  const team = state.session.liveData.boxscore.teams.away
  const names = state.session.gameData.players
  const draw = async (reduced: boolean): Promise<void> => {
    restores = [preferMotion(reduced), layOutAll(48)]
    await mount(
      <RosterEditor state={state} defaultSide="away" onSave={() => undefined} />
    )
  }
  afterEach(async function () {
    await unmount()
    // Last first: each puts back what it found.
    for (const restore of restores.reverse()) restore()
    restores = []
  })

  it("moves a batter to the roster and back, each list's row closing as the other opens", async function () {
    await draw(false)
    await tap('Lineup')
    await pass(350)
    const id = team.battingOrder[2]
    const name = names[id].fullName
    const slots = targets().length
    const slot = node(`Remove ${name}`)!
    await tap(`Remove ${name}`)
    // At once one target fewer, and one card of his: where he has come.
    expect(targets()).has.length(slots - 1)
    expect(new Set(targets()).size).equals(slots - 1)
    expect(cards(id)).has.length(1)
    const coming = revealOf(cards(id)[0], 'marginBottom', ROSTER_CARD_GAP)
    expect(parseFloat(coming.style.height)).lessThan(48)
    // The one he left is still drawn, taking no taps and unread.
    expect(slot.isConnected).equals(true)
    const going = revealOf(slot, 'marginBottom', ROSTER_CARD_GAP)
    expect(going.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(going).pointerEvents).equals('none')
    await pass(400)
    expect(slot.isConnected).equals(false)
    await tap(`Add ${name} to Lineup`)
    await pass(400)
    expect(cards(id)).has.length(1)
    expect(targets()).has.length(slots)
    expect(
      document
        .querySelector(
          `[data-roster-target="lineup-${team.battingOrder.length - 1}"]`
        )!
        .getAttribute('data-roster-player')
    ).equals(String(id))
  })

  it('starts each card at its old place and moves it once, the moved one above the rest, on a keyboard move', async function () {
    const height = 48
    const batters = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>(
        '[data-roster-target^="lineup-"][data-roster-player]'
      )
    ]
    await draw(false)
    await tap('Lineup')
    await pass(350)
    restores.push(stackCards(batters, height))
    const [first, second, third] = team.battingOrder
    const card = (id: number): HTMLElement =>
      batters().find(each => each.dataset.rosterPlayer === String(id))!
    const press = (key: string): void => {
      act(() => {
        card(third).dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    }
    for (const key of ['Enter', 'ArrowUp', 'ArrowUp', 'Enter']) press(key)
    expect(
      batters()
        .slice(0, 3)
        .map(each => each.dataset.rosterPlayer)
    ).deep.equals([third, first, second].map(String))
    const places = (): number[] =>
      [third, first, second].map(id => drawnFrom(card(id)))
    const from = [2 * height, -height, -height]
    expect(places(), 'as the change is drawn').deep.equals(from)
    let last = from
    let rose = false
    for (let frame = 0; frame < 30; frame++) {
      await pass(16)
      const now = places()
      // Nearer its place on every frame, and never past it.
      now.forEach((by, at) => {
        expect(Math.abs(by)).at.most(Math.abs(last[at]))
        if (by !== 0) expect(Math.sign(by)).equals(Math.sign(from[at]))
      })
      last = now
      rose ||= raised(card(third))
      expect(raised(card(first)) || raised(card(second))).equals(false)
    }
    expect(last.map(Math.abs)).deep.equals([0, 0, 0])
    expect(rose).equals(true)
    expect(raised(card(third)), 'at rest it stacks as before').equals(false)
  })

  it('leaves one gap where a lifted card was: his own takes back the gap beside him', async function () {
    await draw(false)
    await tap('Lineup')
    await pass(350)
    const [card] = cards(team.battingOrder[2])
    const row = card.parentElement!
    // Lifted, a card of no height takes one gap back: the row must hold that
    // gap as a view for it to take, since its padding would stay.
    expect(row.style.paddingBottom).equals('0px')
    expect(row.lastElementChild).not.equals(card)
    expect((row.lastElementChild as HTMLElement).style.height).equals(
      `${ROSTER_CARD_GAP}px`
    )
  })

  it('cross-fades the Lineup and the Defense tab, the old list dead and no target at once', async function () {
    await draw(false)
    await tap('Lineup')
    await pass(350)
    expect(targets()).not.has.length(0)
    const list = node('Batting lineup')!
    await tap('Defense')
    expect(list.isConnected).equals(true)
    expect(list.closest('[aria-hidden="true"]')).not.equals(null)
    expect(targets()).has.length(0)
    expect(
      document.querySelectorAll('[data-roster-target^="defense-"]')
    ).has.length(9)
    await pass(350)
    expect(list.isConnected).equals(false)
  })

  const at = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
  const roster = (): number =>
    parseFloat(
      (at('Roster lists').lastElementChild as HTMLElement).style.minHeight
    )
  const controls = (): number =>
    at('Defense controls row') == null ? 0 : DEFENSE_CONTROL_ROW
  /** The Defense tab's lists as they open `now` points tall, `toCome` more to come. */
  const openDefense = async (now: number, toCome: number): Promise<void> => {
    const proto = window.HTMLElement.prototype
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement) {
        const id = this.dataset.testid
        // As the browser lays them out: the field has what the list, the
        // 2-point gap and the controls' row leave, and no less than 60.
        const height =
          id === 'Roster lists'
            ? now
            : id === 'Defensive field viewport'
              ? Math.min(
                  FIELD_HEIGHT,
                  Math.max(60, now - 2 - roster() - controls())
                )
              : 0
        return { x: 0, y: 0, top: 0, left: 0, width: 300, height }
      }
    })
    restores.push(preferMotion(false), () => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    })
    const still = (): void => undefined
    await mount(
      <RosterLists
        defense
        team={team}
        names={names}
        fieldName={String}
        locked={false}
        dense
        compact
        roomToCome={() => toCome}
        atOnce={false}
        emptySpots={false}
        batting={false}
        positions={POSITIONS}
        moves={{
          place: still,
          replace: still,
          add: still,
          remove: still,
          leaveGame: still,
          removeSpot: still,
          clearLineup: still,
          field: still,
          unfield: still,
          clearDefense: still
        }}
        onHelp={still}
      />
    )
  }

  it('opens the Defense tab of a very short window at its sizes, before any layout is told', async function () {
    // The lists have 120 points as the tab opens, and 105 more to come.
    const now = 120
    const toCome = 105
    await openDefense(now, toCome)
    expect(roster()).equals(defenseRosterMinimum(now, true)).and.equals(34)
    expect(controls(), 'a row from the start').equals(DEFENSE_CONTROL_ROW)
    // The field it ends as: of the 225 points, the list takes its 64.
    const field = now + toCome - 2 - 64 - DEFENSE_CONTROL_ROW
    expect(parseFloat(at('Defense P card').style.height)).closeTo(
      fieldCardMetrics(field, true).cardHeight,
      0.01
    )
  })

  it('opens the Defense tab of a tall window with the field its list leaves as a notice grows', async function () {
    // The list under the field has 104 points over its least, and gives the
    // notice its 20 from those.
    await openDefense(500, -20)
    expect(roster()).equals(64)
    expect(parseFloat(at('Defense P card').style.height)).closeTo(
      fieldCardMetrics(FIELD_HEIGHT, true).cardHeight,
      0.01
    )
    await unmount()
    // With 4 points over, the field gives the other 16.
    await openDefense(400, -20)
    expect(parseFloat(at('Defense P card').style.height)).closeTo(
      fieldCardMetrics(FIELD_HEIGHT - 16, true).cardHeight,
      0.01
    )
  })

  it('fades a cleared fielder out of his square and into the grid, whole', async function () {
    await draw(false)
    await tap('Defense')
    await pass(350)
    const id = team.defense.SS!
    await tap('Clear SS')
    const [card] = cards(id)
    expect(card).not.equals(undefined)
    expect(card.closest('[data-testid="Defense roster grid"]')).not.equals(null)
    expect(
      document
        .querySelector('[data-roster-target="defense-SS"]')!
        .getAttribute('data-roster-player')
    ).equals(null)
    await pass(400)
    await tap('Cancel')
    await pass(400)
    expect(
      document
        .querySelector('[data-roster-target="defense-SS"]')!
        .getAttribute('data-roster-player')
    ).equals(String(id))
    expect(cards(id)).has.length(1)
  })

  it('fades the old words out of a card whose name or jersey is corrected, and fades no other', async function () {
    // A batter, whose card is in the order, and one off it, on the bench.
    const bench = team.battingOrder[8]
    const batter = team.battingOrder[2]
    const session = copyState(state.session)
    session.liveData.boxscore.teams.away.battingOrder =
      team.battingOrder.filter(id => id !== bench)
    const having = (
      id: number,
      more: Partial<(typeof names)[number]>
    ): typeof state => {
      const next = copyState(session)
      Object.assign(next.gameData.players[id], more)
      return { ...state, session: next }
    }
    let redraws = 0
    const show = async (next: typeof state): Promise<void> => {
      await redraw(
        <RosterEditor
          state={next}
          redraws={redraws++}
          defaultSide="away"
          onSave={() => undefined}
        />
      )
    }
    /** What a card's words on their way out say. */
    const leaving = (card: Element): string =>
      [...card.querySelectorAll('[aria-hidden="true"]')]
        .map(each => each.textContent ?? '')
        .join('')
    restores = [preferMotion(false), layOutAll(48)]
    await mount(
      <RosterEditor
        state={{ ...state, session }}
        redraws={redraws++}
        defaultSide="away"
        onSave={() => undefined}
      />
    )
    await tap('Lineup')
    await pass(400)
    for (const id of [batter, bench]) {
      await show({ ...state, session })
      await pass(400)
      for (const [more, old, now] of [
        [{ jersey: '77' }, `#${names[id].jersey}`, '#77'],
        [
          {
            jersey: '77',
            fullName: 'Shohei Ohtani',
            firstName: 'Shohei',
            lastName: 'Ohtani'
          },
          '#77',
          'Ohtani'
        ]
      ] as const) {
        await show(having(id, more))
        const [card] = cards(id)
        expect(leaving(card), 'the old words').includes(old)
        expect(leaving(card)).not.includes(now)
        expect(card.textContent).includes(now)
        for (const other of team.battingOrder)
          if (other !== id)
            expect(leaving(cards(other)[0]), String(other)).equals('')
        await pass(400)
        expect(leaving(cards(id)[0])).equals('')
        // Drawn again with the same words, nothing fades.
        await show(having(id, more))
        expect(leaving(cards(id)[0])).equals('')
      }
    }
  })
})

describe('the batting order’s keys', () => {
  const E = EMPTY_SPOT
  it('keeps an empty spot’s key as a batter ahead of it goes, and gives a new spot a new key', () => {
    const first = slotKeys(undefined, [5, E, 7, E])
    expect(first.keys).deep.equals([5, -1, 7, -2])
    // The batter ahead of both spots goes: each keeps its key.
    const fewer = slotKeys(first, [E, 7, E])
    expect(fewer.keys).deep.equals([-1, 7, -2])
    // A new spot ahead of them gets a key no spot has had; theirs stay.
    const more = slotKeys(fewer, [E, E, 7, E])
    expect(more.keys[0]).equals(-1)
    expect(more.keys.slice(2)).deep.equals([7, -2])
    expect([-1, -2, 5, 7]).not.includes(more.keys[1])
    expect(more.keys[1]).below(0)
  })
  it('keeps the key of the spot that stays when an empty spot ahead of it goes', () => {
    const first = slotKeys(undefined, [E, 7, E])
    expect(slotKeys(first, [7, E]).keys).deep.equals([7, -2])
  })
  it('keeps a spot’s key as it moves, and the same keys for the same order', () => {
    const first = slotKeys(undefined, [E, 5, 7])
    expect(slotKeys(first, [5, 7, E]).keys).deep.equals([5, 7, -1])
    expect(slotKeys(first, [E, 5, 7])).equals(first)
    // A spot filled by a batter gives its key up; the next spot is new.
    const filled = slotKeys(first, [9, 5, 7])
    expect(filled.keys).deep.equals([9, 5, 7])
    expect(slotKeys(filled, [9, 5, 7, E]).keys).deep.equals([9, 5, 7, -2])
  })
})
