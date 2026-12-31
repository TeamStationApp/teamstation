import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { asRosterEntry } from '../../common/api'
import { copyState } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { layOutAll, revealOf } from '../../test/easedIn'
import { mount, unmount } from '../../test/gameFormDom'
import { preferMotion, restoreMotion } from '../../test/heldSheets'
import { scoringSession } from '../../test/scoringSession'
import { steadily } from '../../test/steadyClock'
import { gameFixture } from './isUnscoredGame.test'
import {
  RosterEditor,
  type RosterEditorState,
  sameRosterRoom,
  useRosterEditorState
} from './RosterEditor'
import { initialScoringState } from './scoringMachine'

const settle = async (milliseconds = 0): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, milliseconds))
  })
}
const byId = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const click = async (label: string): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
  })
  await settle(400)
}
/** Tells a box each height it eases past: jsdom lays out nothing. */
async function eases(id: string, heights: number[]): Promise<void> {
  const box = byId(id) as HTMLElement & {
    __reactLayoutHandler: (event: unknown) => void
  }
  for (const height of heights)
    await act(async () => {
      box.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height } }
      })
    })
}

describe('what draws the roster editor again', function () {
  afterEach(async () => {
    await unmount()
  })
  let draws = 0
  let again: (props: Partial<React.ComponentProps<typeof RosterEditor>>) => void
  const open = async (
    given: Partial<React.ComponentProps<typeof RosterEditor>> = {}
  ): Promise<void> => {
    const opened =
      given.state ?? initialScoringState(scoringSession(gameFixture))
    function Page(): React.ReactElement {
      const [props, setProps] = React.useState(given)
      again = next => {
        setProps(held => ({ ...held, ...next }))
      }
      return (
        <React.Profiler
          id="editor"
          onRender={() => {
            draws++
          }}
        >
          <RosterEditor
            defaultSide="away"
            onSave={() => undefined}
            {...props}
            state={opened}
          />
        </React.Profiler>
      )
    }
    await mount(<Page />)
    await settle(400)
  }

  it('is not its footer’s height, which only the chat’s place follows', async function () {
    await open()
    draws = 0
    await eases('Roster footer', [36, 44, 52, 60, 66])
    await settle(50)
    expect(draws).equals(0)
    expect(parseFloat(byId('Roster chat overlay').style.bottom)).equals(74)
  })

  for (const what of [
    'the footer’s problem',
    'the conflict’s banner',
    'the microphone'
  ] as const)
    it(
      `draws the field at one height while ${what} eases in, and at one as it goes`,
      // Each look at the box is a frame after the last, however long one takes.
      steadily(async () => {
        // Little room: the field is what gives way.
        const whole = 300
        const putBack = layOutAll(24)
        preferMotion(false)
        try {
          await open()
          await click('Defense')
          if (what === 'the conflict’s banner') await click('Clear Defense')
          await eases('Defensive field viewport', [whole])
          const box = (): HTMLElement | null => {
            if (what === 'the microphone') return byId('Roster mic column')
            const words =
              what === 'the conflict’s banner'
                ? byId('Roster conflict')
                : byId('Roster footer').querySelector('[role="alert"]')
            return words == null
              ? null
              : revealOf(
                  words,
                  'marginBottom',
                  what === 'the conflict’s banner' ? 8 : 6
                )
          }
          const height = (): number => {
            const drawn = box()?.style.height
            return drawn === 'auto' ? 24 : parseFloat(drawn ?? '0')
          }
          const from = what === 'the microphone' ? height() : 0
          /** The box's heights on its way, and the field's for each. */
          const follow = async (): Promise<[Set<number>, Set<string>]> => {
            const boxes = new Set<number>()
            const fields = new Set<string>()
            for (let frame = 0; frame < 25; frame++) {
              const now = height()
              boxes.add(now)
              // Told whole, as a browser tells it, while the box is not.
              await eases('Defensive field viewport', [
                Math.round(whole + from - now)
              ])
              fields.add(byId('Defense P card').style.height)
              await settle(16)
            }
            return [boxes, fields]
          }
          const change = async (on: boolean): Promise<void> => {
            await act(async () => {
              if (what === 'the conflict’s banner') again({ conflict: on })
              else if (what === 'the microphone')
                again({ dictationAvailable: on })
              else {
                // The pitcher behind the plate as well, and then not.
                const draft = copyState(scoringSession(gameFixture))
                const { defense } = draft.liveData.boxscore.teams.away
                if (on) defense.C = defense.P
                again({
                  redraws: on ? 1 : 2,
                  initialDraft: { draft, side: 'away', mode: 'defense' }
                })
              }
            })
          }
          for (const on of [true, false]) {
            await change(on)
            const [boxes, fields] = await follow()
            // The microphone goes at once.
            if (on || what !== 'the microphone')
              expect(boxes.size, 'heights on the way').greaterThan(4)
            expect([...fields]).has.length(1)
          }
        } finally {
          restoreMotion()
          putBack()
        }
      })
    )

  for (const tab of ['Lineup', 'Defense'])
    it(`is not the height of the ${tab} tab’s lists, but where the list is given another`, async function () {
      await open()
      await click(tab)
      draws = 0
      await eases('Roster lists', [500, 480, 460, 440])
      expect(draws).equals(0)
      // Too short for the field and the whole list.
      await eases('Roster lists', [150])
      expect(draws > 0).equals(tab === 'Defense')
    })

  it('tries a draft on the game once, however often it is drawn, and gives the roster’s rows once', async function () {
    const session = copyState(scoringSession(gameFixture))
    let copies = 0
    const [anybody] = Object.values(session.gameData.players)
    // Read only by what copies the whole game.
    Object.defineProperty(anybody, 'unread', {
      enumerable: true,
      get: () => {
        copies++
        return 0
      }
    })
    let listed = 0
    const entries = session.liveData.boxscore.teams.away.players.map(id => {
      const entry = asRosterEntry({
        userId: userIdOfGumbo(id),
        gumboId: id,
        shortName: session.gameData.players[id].fullName,
        jersey: '',
        positions: [],
        isPlayer: true,
        role: 'member',
        section: 'player',
        staffRoles: [],
        inheritedFrom: null
      })
      Object.defineProperty(entry, 'isPlayer', {
        get: () => {
          listed++
          return true
        }
      })
      return entry
    })
    await open({
      state: initialScoringState(session),
      rosters: { [session.gameData.teams.away.id]: entries }
    })
    expect(copies).greaterThan(0)
    expect(listed).greaterThan(0)
    copies = 0
    listed = 0
    draws = 0
    await act(async () => {
      again({ dictationAvailable: true })
    })
    expect(draws).greaterThan(0)
    expect(copies).equals(0)
    expect(listed).equals(0)
  })

  it('is not a card picked up and put back with nothing waiting for it', async function () {
    const session = scoringSession(gameFixture)
    let drawn = 0
    // Looked up each time the editor itself is drawn.
    const rosters = Object.defineProperty({}, session.gameData.teams.away.id, {
      enumerable: true,
      get: () => {
        drawn++
        return undefined
      }
    })
    await open({ state: initialScoringState(session), rosters })
    await click('Lineup')
    const card = document.querySelector('[aria-label^="Reorder "]')!
    const press = async (key: string): Promise<void> => {
      await act(async () => {
        card.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
      await settle()
    }
    expect(drawn).greaterThan(0)
    drawn = 0
    await press('Enter')
    await press('Escape')
    expect(drawn).equals(0)
  })

  it('draws no card of Choose Next Batter as the Roster tab scrolls, and draws them as one is chosen', async function () {
    const session = scoringSession(gameFixture)
    const scrolled: Array<number | undefined> = []
    await open({
      state: { ...initialScoringState(session), phase: 'awaitingBatter' },
      onDraftChange: ({ scrollOffsets }) => {
        scrolled.push(scrollOffsets?.away)
      }
    })
    /** What each card was last drawn with: another object at each drawing. */
    const drawnWith = (): unknown[] =>
      [...document.querySelectorAll('[aria-label^="Next batter "]')].map(
        card =>
          Object.entries(card).find(([key]) =>
            key.startsWith('__reactProps$')
          )![1]
      )
    const before = drawnWith()
    expect(before.length).greaterThan(1)
    const list = byId('Edit roster players')
    for (const top of [40, 80]) {
      await act(async () => {
        list.scrollTop = top
        list.dispatchEvent(new window.Event('scroll'))
      })
      await settle(150)
    }
    expect(scrolled.at(-1)).equals(80)
    const after = drawnWith()
    expect(after).has.length(before.length)
    after.forEach((props, at) => {
      expect(props === before[at], `card ${at} as it was`).equals(true)
    })
    const [, second] = document.querySelectorAll<HTMLElement>(
      '[aria-label^="Next batter "]'
    )
    await act(async () => {
      second.click()
    })
    expect(drawnWith()[1]).not.equals(after[1])
  })

  it('tells the screen its draft once drawn, and in the commit itself only as it stops holding a change', async function () {
    const order: string[] = []
    // Drawn inside the editor: its effect runs once the commit is painted,
    // ahead of the editor's own, and after every layout effect.
    function Painted(): null {
      React.useEffect(() => {
        order.push('painted')
      })
      return null
    }
    await open({
      audience: 'coach',
      fixedSide: 'away',
      renderBoxScore: () => <Painted />,
      onDraftChange: () => {
        order.push('draft told')
      },
      onHeldChange: holding => {
        order.push(holding ? 'holds' : 'holds nothing')
      }
    })
    await click('Lineup')
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label^="Remove "]')!.click()
    })
    await settle(400)
    order.length = 0
    await click('Box Score')
    expect(order.slice(0, 2)).deep.equals(['painted', 'draft told'])
    expect(order.filter(what => what === 'draft told')).has.length(1)
    order.length = 0
    await click('Cancel')
    expect(order.slice(0, 3)).deep.equals([
      'draft told',
      'holds nothing',
      'painted'
    ])
    // Not once more after it, which would undo what the screen drew then.
    expect(order.filter(what => what === 'draft told')).has.length(1)
  })

  it('tells one height from another only where it is laid out otherwise', function () {
    expect(sameRosterRoom(700, 520)).equals(true)
    expect(sameRosterRoom(440, 439)).equals(false)
    expect(sameRosterRoom(400, 331)).equals(true)
    expect(sameRosterRoom(330, 329)).equals(false)
    expect(sameRosterRoom(200, 0)).equals(false)
  })
})

describe('what an editor says of itself, for the question before it is left', function () {
  afterEach(async () => {
    await unmount()
  })
  it('draws the screen again only while the question is asked, and is up to date as it is', async function () {
    let drawn = 0
    let seen: ReturnType<typeof useRosterEditorState> | undefined
    let ask: (asked: boolean) => void = () => undefined
    function Screen(): React.ReactElement {
      const [asked, setAsked] = React.useState(false)
      ask = setAsked
      seen = useRosterEditorState(asked)
      drawn++
      return <></>
    }
    const say = async (state: RosterEditorState): Promise<void> => {
      await act(async () => {
        seen!.onState(state)
      })
    }
    await mount(<Screen />)
    drawn = 0
    await say({ edited: true, busy: false })
    await say({ edited: true, busy: false, problem: 'Assign a pitcher' })
    expect(drawn).equals(0)
    expect(seen!.now.current?.problem).equals('Assign a pitcher')
    await act(async () => {
      ask(true)
    })
    expect(seen!.question).deep.equals({
      problem: 'Assign a pitcher',
      saveDisabled: true
    })
    await say({ edited: true, busy: false })
    expect(seen!.question).deep.equals({
      problem: undefined,
      saveDisabled: false
    })
  })
})
