import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Dimensions, NativeModules } from 'react-native'

import {
  asRosterEntry,
  type RosterEntry,
  TeamStationClient
} from '../../common/api'
import { tagTargets } from '../../common/eventTags'
import { rulesForGame } from '../../common/gameRules/forGame'
import type { SoftballSettings } from '../../common/gameRules/types'
import type { ScoringAction } from '../../common/scoring/actions'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import { storedRecordOf } from '../../common/scoring/gumbo'
import { baseIds, freshGame, overrideOf } from '../../common/scoring/rules'
import { applyAction, ScoringSession } from '../../common/scoring/session'
import { EMPTY_SPOT, SELF_PITCH_ID, setupOf } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { fadeDone } from '../../test/drawnFade'
import { pass, untilGone } from '../../test/easedIn'
import { propsOf } from '../../test/fiberProps'
import { stubFieldInsets } from '../../test/fieldInsetsStub'
import { mintedRosterEntry } from '../../test/mintedRosterEntry'
import { onShow } from '../../test/onShow'
import {
  priorRunnerFixture,
  priorRunnerRoster
} from '../../test/priorRunnerFixture'
import { leaveRosters } from '../../test/rosterSheet'
import { F } from '../../test/scoringGames'
import { scoringRoster, scoringSession } from '../../test/scoringSession'
import { ipride, softballGame } from '../../test/softballRules'
import { steadily } from '../../test/steadyClock'
import { testCachingClient } from '../../test/testCachingClient'
import { ENTER_MS } from '../components/stateMotion'
import { BaseballScreen, FieldKeeper } from '../field/BaseballScreen'
import { topLift } from '../field/fieldSafeArea'
import type {
  BaseProjection,
  FieldCanvasProps,
  FieldPlacement
} from '../field/fieldTypes'
import type { CachingClient } from '../sync/cachingClient'
import type { OutboxNotice } from '../sync/outbox'
import { localTagRevision } from '../sync/tagRevisions'
import { ThemeProvider } from '../theme/ThemeContext'
import webMusic from '../walkup/walkUpMusic'
import type { WalkUpMusic } from '../walkup/walkUpMusicTypes'
import type { UseDictationOptions } from './dictationTypes'
import type { EventTagEditor } from './EventTagEditor'
import { FieldMotion } from './FieldMotion'
import { gameFixture } from './isUnscoredGame.test'
import type { RemoteScoringUpdatesProps } from './RemoteScoringUpdates'
import { scoringClock } from './scoringClock'
import { ScoringScreen } from './ScoringScreen'
import { playerRef } from './scoringSelectors'
import {
  DevelopmentScoringSource,
  memoryStore,
  type ScoringSource
} from './scoringSource'
import { POSITIONS, type ScoringSessionState } from './scoringTypes'
import { TagBaseLabels } from './TagBaseLabels'

type Props = Parameters<typeof BaseballScreen>[0]
type FieldProps = NonNullable<Props['field']>
interface Rendered {
  id: string
  playerId?: number
  team: string
}
interface Fiber {
  type?: { name?: string } | string | null
  memoizedProps?: unknown
  child?: Fiber | null
  sibling?: Fiber | null
  memoizedState?: { memoizedState?: unknown; next?: Fiber['memoizedState'] }
}

// The screen's props to the field are read from React's own tree, so each
// field callback can be driven the way a gesture on the 3D field drives it.
let container: HTMLElement | undefined
function find(
  fiber: Fiber | null | undefined,
  name: string
): Fiber | undefined {
  for (let node = fiber; node != null; node = node.sibling) {
    if (typeof node.type === 'function' || typeof node.type === 'object')
      if (node.type?.name === name) return node
    const inside = find(node.child, name)
    if (inside != null) return inside
  }
  return undefined
}
function componentProps<T>(name: string): T {
  const key = Object.keys(container ?? {}).find(name =>
    name.startsWith('__reactContainer$')
  )
  const host = (container as unknown as Record<string, Fiber>)[key ?? '']
  // The container keeps the fiber it was created with; the tree on screen is
  // whichever of the two buffers its root committed last.
  const root = (host as { stateNode?: { current?: Fiber } }).stateNode
  const found = find(root?.current ?? host, name)
  if (found == null) throw new Error('The screen has not rendered')
  return found.memoizedProps as T
}
function props(): Props {
  return componentProps<Props>('BaseballScreen')
}
function dictate(
  transcript: string,
  actions: ScoringAction[] = [{ type: 'pitch', call: 'B' }],
  undo = false
): void {
  const key = Object.keys(container ?? {}).find(name =>
    name.startsWith('__reactContainer$')
  )!
  const host = (
    container as unknown as Record<
      string,
      Fiber & { stateNode?: { current?: Fiber } }
    >
  )[key]
  const panel = find(host.stateNode?.current ?? host, 'ScoringPanel')!
  for (let hook = panel.memoizedState; hook != null; hook = hook.next) {
    const ref = hook.memoizedState as
      { current?: Partial<UseDictationOptions> } | undefined
    if (ref?.current != null && typeof ref.current.onActions === 'function') {
      ref.current.onActions(transcript, actions, [], undo)
      return
    }
  }
  throw new Error('Missing dictated scoring callback')
}
function field(): FieldProps {
  const value = props().field
  if (value == null) throw new Error('The screen rendered no field')
  return value
}
function players(): Rendered[] {
  return (field() as unknown as { players: Rendered[] }).players
}
interface Presented {
  id: string
  generation: number
  stage: string
}
interface Moving {
  motion?: { id: string; generation: number; reported?: boolean }
}
// Plays out every presentation and every runner movement, as the field would.
async function settle(): Promise<void> {
  for (let round = 0; round < 50; round++) {
    const presented = field().presentation as Presented | null | undefined
    if (presented != null) {
      await step(() =>
        field().onPresentationContact?.(presented.id, presented.generation)
      )
      await step(() =>
        field().onPresentationDone?.(
          presented.id,
          presented.generation,
          presented.stage as never
        )
      )
      continue
    }
    const moving = (players() as Array<Rendered & Moving>).find(
      player => player.motion != null
    )
    if (moving?.motion == null) return
    const { id, generation } = moving.motion
    await step(() => field().onMovementComplete?.(id, generation))
  }
}
async function step(run: () => void): Promise<void> {
  await act(async () => {
    run()
  })
}
/**
 * Waits out the notice bar's way out, and its words' cross-fade, both run on
 * Reanimated's clock, which `fadeDone` does not end.
 */
async function noticeLeft(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 400))
  })
}

function placement(entityId: string): FieldPlacement {
  const event: FieldPlacement = {
    entityId,
    point: { x: 0, z: -30 },
    generation: 0,
    gestureId: 1
  }
  return event
}

let root: Root | undefined
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
type ScreenProps = React.ComponentProps<typeof ScoringScreen>
/** Renders the screen, and returns a render with some of its props changed. */
async function mount(
  source?: ScoringSource,
  rosters: Record<string, RosterEntry[]> = {
    away: scoringRoster(1),
    home: scoringRoster(10)
  },
  extra: Partial<ScreenProps> = {},
  /** Changes the client before the screen opens with it. */
  prepare?: (client: CachingClient) => void
): Promise<(changed: Partial<ScreenProps>) => Promise<void>> {
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
  const client = testCachingClient()
  client.game = async () => gameFixture
  client.roster = async teamId => rosters[teamId] ?? []
  client.createGuestPlayer = async (_gameId, _side, player) =>
    mintedRosterEntry(player)
  client.createRosterPlayer = async (_teamId, player) =>
    mintedRosterEntry(player)
  prepare?.(client)
  const node = document.createElement('div')
  document.body.appendChild(node)
  container = node
  root = createRoot(node)
  const render = async (changed: Partial<ScreenProps>): Promise<void> => {
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            userId={21}
            onExit={() => undefined}
            source={source}
            {...extra}
            {...changed}
          />
        </ThemeProvider>
      )
    })
  }
  await render({})
  return render
}

describe('scoring screen field wiring', function () {
  it('restores a saved unfinished pitch on a dictated Undo of End Game', async function () {
    const live = ScoringSession.start(
      memoryStore(),
      'g1',
      scoringSession(gameFixture)
    )
    const batted = { type: 'ballInPlay', contact: 'swing' } as const
    live.apply(batted)
    live.apply({ type: 'gameFlow', kind: 'endGame' })
    await live.flush()
    await mount({ open: async () => live })
    await step(() => {
      dictate('Undo', [], true)
    })
    expect(live.state.final).equals(false)
    expect(live.actions).deep.equals([batted])
    expect(props().summary).includes('Pitches 1')
  })

  it('offers no End Game on a runner decision, and Cancel returns to the play as it stood', async function () {
    const live = ScoringSession.start(
      memoryStore(),
      'g1',
      scoringSession(gameFixture)
    )
    live.apply({ type: 'gameFlow', kind: 'placeRunner', runner: 2, base: '1B' })
    live.apply({ type: 'pitch', call: 'B' })
    await mount({ open: async () => live })
    await step(() =>
      field().onRunnerDrop?.(
        'offense-2',
        2,
        'safe',
        field().interaction!.generation
      )
    )
    const press = async (label: string): Promise<void> => {
      const control = document.querySelector<HTMLElement>(
        `[aria-label="${label}"]`
      )
      expect(control, label).not.equals(null)
      await step(() => {
        control!.click()
      })
    }
    await press('Passed Ball')
    expect(document.body.textContent).includes(
      'Was the passed ball the previous pitch?'
    )
    expect(document.querySelector('[aria-label="End Game"]')).equals(null)
    await press('Cancel')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(document.body.textContent).not.includes(
      'Was the passed ball the previous pitch?'
    )
    expect(live.state.final).equals(false)
    expect(baseIds(live.state)).deep.equals([2, null, null])
    expect(props().summary).includes('1 balls')
  })

  it('centres the second-base tag label above the projected diamond', async function () {
    const second = { x: 150, y: 100 }
    const projection: BaseProjection = {
      bases: [{ x: 0, y: 0 }, { x: 260, y: 160 }, second],
      width: 390,
      height: 300
    }
    const node = document.createElement('div')
    document.body.appendChild(node)
    const labelsRoot = createRoot(node)
    try {
      await step(() => {
        labelsRoot.render(
          <ThemeProvider>
            <TagBaseLabels projection={projection} bases={[2]} />
          </ThemeProvider>
        )
      })
      const label = node.querySelector<HTMLElement>('[aria-label="Tag 2nd"]')!
      expect(label.textContent).equals('Tag 2nd')
      const style = getComputedStyle(label)
      expect(parseFloat(style.left) + parseFloat(style.width) / 2).equals(
        second.x
      )
      expect(parseFloat(style.top) + parseFloat(style.height)).lessThan(
        second.y
      )
    } finally {
      await step(() => {
        labelsRoot.unmount()
      })
      node.remove()
    }
  })

  it(
    'keeps the outcome menu above the field until its panels have left, the field taking input at once',
    steadily(async function () {
      await mount()
      const press = async (label: string): Promise<void> => {
        await step(() => {
          onShow(`[aria-label="${label}"]`)!.click()
        })
      }
      expect(props().controlsAbove).equals(false)
      await press('Swing in Play')
      expect(props().controlsAbove).equals(true)
      const panel = onShow('[aria-label="Swing in Play outcomes"]')!
      const { right, bottom } = panel.style
      await press('Single')
      // The choice is in and the field asks for the fielder, while the panel
      // shrinks where it stood.
      expect(props().summary).includes('Tap or drag a player to where the ball')
      expect(field().interaction?.selectableIds).not.deep.equals([])
      expect(props().controlsAbove).equals(true)
      expect(panel.isConnected).equals(true)
      expect([panel.style.right, panel.style.bottom]).deep.equals([
        right,
        bottom
      ])
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      expect(panel.isConnected).equals(false)
      expect(props().controlsAbove).equals(false)
    })
  )

  it(
    'keeps More above the field until its panels have left, the field taking input at once',
    steadily(async function () {
      await mount()
      const press = async (label: string): Promise<void> => {
        await step(() => {
          onShow(`[aria-label="${label}"]`)!.click()
        })
      }
      const wait = async (ms: number): Promise<void> => {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, ms))
        })
      }
      const taking = field().interaction?.selectableIds
      expect(taking).not.deep.equals([])
      expect(props().controlsAbove).equals(false)
      await press('More')
      expect(props().controlsAbove).equals(true)
      expect(field().interaction?.selectableIds).deep.equals([])
      const panel = onShow('[aria-label="More scoring actions"]')!
      await press('Dismiss More')
      expect(onShow('[aria-label="Dismiss More"]')).equals(null)
      expect(field().interaction?.selectableIds).deep.equals(taking)
      expect(
        onShow('[aria-label="Swing in Play"]')!.matches(':disabled')
      ).equals(false)
      expect(panel.isConnected).equals(true)
      expect(props().controlsAbove).equals(true)
      await wait(300)
      expect(panel.isConnected).equals(false)
      expect(props().controlsAbove).equals(false)
      // A flick that opens and closes it before a panel is drawn.
      const more = onShow('[aria-label="More"]')!
      await step(() => {
        for (const [type, clientY] of [
          ['pointerdown', 800],
          ['pointermove', 700],
          ['pointerup', 700]
        ] as const) {
          const event = new window.MouseEvent(type, {
            bubbles: true,
            button: 0,
            clientX: 50,
            clientY
          })
          Object.defineProperty(event, 'pointerId', { value: 1 })
          more.dispatchEvent(event)
        }
      })
      await wait(300)
      expect(onShow('[role="menu"]')).equals(null)
      expect(props().controlsAbove).equals(false)
    })
  )

  it('hides a runner’s pop-up behind a menu and brings it back', async function () {
    const live = ScoringSession.start(
      memoryStore(),
      'g1',
      scoringSession(gameFixture)
    )
    live.apply({ type: 'gameFlow', kind: 'placeRunner', runner: 2, base: '1B' })
    live.apply({ type: 'gameFlow', kind: 'placeRunner', runner: 3, base: '2B' })
    await mount({ open: async () => live })
    const press = async (label: string): Promise<void> => {
      await step(() => {
        onShow(`[aria-label="${label}"]`)!.click()
      })
    }
    await step(() =>
      field().onBaseProjection?.({
        width: 390,
        height: 844,
        bases: [
          { x: 195, y: 580 },
          { x: 280, y: 450 },
          { x: 195, y: 360 },
          { x: 110, y: 450 }
        ]
      })
    )
    await press('Swing in Play')
    await press('Double Play')
    await press('6-4-3')
    await step(() =>
      field().onTrajectoryAccepted?.(5, field().interaction!.generation, true)
    )
    await settle()
    const popUp = '[aria-label^="Pushed runner decision for"]'
    expect(onShow(popUp)).not.equals(null)
    await step(() => {
      props().onMenu()
    })
    expect(onShow(popUp)).equals(null)
    // Still leaving, unless the menu took longer than that to draw.
    for (const leaving of document.querySelectorAll(popUp))
      expect(getComputedStyle(leaving).pointerEvents).equals('none')
    await step(() => {
      props().onMenu()
    })
    expect(onShow(popUp)).not.equals(null)
    // Answered, it goes for good.
    await press('Back Player 3')
    expect(onShow(popUp)).equals(null)
    await settle()
    expect(baseIds(live.state)).deep.equals([null, 3, null])
  })

  // Steady: the window for a correction must not run on as this reads it.
  it(
    'labels the bases a Caught out may tag, only while it waits for the drop',
    steadily(async function () {
      const live = ScoringSession.start(
        memoryStore(),
        'g1',
        scoringSession(gameFixture)
      )
      live.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 2,
        base: '1B'
      })
      live.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 4,
        base: '3B'
      })
      await mount({ open: async () => live })
      const press = async (label: string): Promise<void> => {
        const control = document.querySelector<HTMLElement>(
          `[aria-label="${label}"]`
        )
        expect(control, label).not.equals(null)
        await step(() => {
          control!.click()
        })
      }
      const fielder = (label: string): Rendered =>
        (players() as Array<Rendered & { label?: string }>).find(
          player => player.team === 'defense' && player.label === label
        )!
      const projection: BaseProjection = {
        width: 390,
        height: 844,
        bases: [
          { x: 195, y: 580 },
          { x: 280, y: 450 },
          { x: 195, y: 360 },
          { x: 110, y: 450 }
        ]
      }
      const labels = (): string[] =>
        [...document.querySelectorAll('[aria-label^="Tag "]')].map(node =>
          node.getAttribute('aria-label')!
        )
      await step(() => field().onBaseProjection?.(projection))
      expect(labels()).deep.equals([])
      await press('Swing in Play')
      await press('Double Play')
      await press('Caught out')
      await step(() =>
        field().onFieldPlacement?.({
          ...placement(fielder('RF').id),
          point: { x: 50, z: -70 },
          generation: field().interaction!.generation
        })
      )
      await step(() =>
        field().onTrajectoryAccepted?.(
          25,
          field().interaction!.generation,
          true
        )
      )
      await settle()
      expect(field().tagBases).deep.equals([1, 3])
      expect(document.body.textContent).includes(
        'Drag the defender who tagged a base to that base.'
      )
      // Any defender may be dragged, the one holding the ball too.
      expect(field().interaction?.selectableIds).includes(fielder('RF').id)
      expect(field().interaction?.selectableIds).includes(fielder('1B').id)
      expect(field().deferDefenderPlacement).equals(true)
      expect(labels()).deep.equals(['Tag 1st', 'Tag 3rd'])
      const style = (label: string): CSSStyleDeclaration =>
        getComputedStyle(
          document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
        )
      // Right of 1st, left of 3rd.
      expect(parseFloat(style('Tag 1st').left)).greaterThan(280)
      expect(parseFloat(style('Tag 3rd').right)).greaterThan(390 - 110)
      // Dropped away from a base: nothing changes.
      await step(() =>
        field().onFieldPlacement?.({
          ...placement(fielder('1B').id),
          point: { x: 5, z: -40 },
          generation: field().interaction!.generation
        })
      )
      await settle()
      expect(baseIds(live.state)).deep.equals([2, null, 4])
      expect(labels()).deep.equals(['Tag 1st', 'Tag 3rd'])
      // On 1st: the runner there is doubled off, and the labels go.
      await step(() =>
        field().onFieldPlacement?.({
          ...placement(fielder('1B').id),
          point: { x: 19.4, z: -19.4 },
          generation: field().interaction!.generation
        })
      )
      await settle()
      expect(baseIds(live.state)).deep.equals([null, null, 4])
      expect(live.state.liveData.linescore.outs).equals(2)
      expect(field().tagBases).equals(undefined)
      expect(props().remainingMs).equals(5000)
      await untilGone('Tag 1st')
      await untilGone('Tag 3rd')
      expect(labels()).deep.equals([])
      // Undo brings the drop back.
      await step(() => {
        props().onUndo()
      })
      expect(baseIds(live.state)).deep.equals([2, null, 4])
      expect(labels()).deep.equals(['Tag 1st', 'Tag 3rd'])
    })
  )

  for (const previous of [false, true])
    it(`limits passed-ball pitch entry to three controls, previous pitch ${previous}`, async () => {
      const initial = scoringSession(gameFixture)
      const live = ScoringSession.start(memoryStore(), 'g1', initial, {
        requireCurrentSetup: true
      })
      live.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 2,
        base: '1B'
      })
      if (previous) live.apply({ type: 'pitch', call: 'B' })
      await mount({ persistent: false, open: async () => live })
      await step(() =>
        field().onRunnerDrop?.(
          'offense-2',
          2,
          'safe',
          field().interaction!.generation
        )
      )
      const click = async (label: string): Promise<void> => {
        await step(() => {
          document
            .querySelector<HTMLElement>(`[aria-label="${label}"]`)!
            .click()
        })
      }
      await click('Passed Ball')
      if (previous) {
        expect(document.body.textContent).includes(
          'Was the passed ball the previous pitch?'
        )
        await click('NO')
      }
      expect(props().instruction).includes('Tap Ball')
      expect(props().enabledPitchKinds).deep.equals(['ball', 'called', 'swing'])
      expect(props().canPitch).equals(true)
      for (const label of ['Ball', 'Called Strike', 'Swing and Miss'])
        expect(
          document
            .querySelector(`[aria-label="${label}"]`)
            ?.getAttribute('aria-disabled')
        ).not.equals('true')
      for (const label of ['Foul Ball', 'Swing in Play', 'Bunt in Play']) {
        const control = document.querySelector(`[aria-label="${label}"]`)!
        expect(
          control.hasAttribute('disabled') ||
            control.getAttribute('aria-disabled') === 'true',
          label
        ).equals(true)
      }
      const count = live.state.liveData.linescore.balls
      await step(() => {
        props().onPitch('foul')
      })
      expect(live.state.liveData.linescore.balls).equals(count)
      await step(() => {
        props().onPitch('called')
      })
      await settle()
      expect(baseIds(live.state)).deep.equals([null, 2, null])
      expect(live.state.liveData.linescore.strikes).equals(1)
      expect(props().enabledPitchKinds).equals(undefined)
      await step(() => {
        props().onUndo()
      })
      expect(baseIds(live.state)).deep.equals([2, null, null])
    })
  for (const reason of ['Throwing Error', 'Fielding Error'])
    it(`requires tapping a defender on the field for ${reason}`, async () => {
      const initial = scoringSession(gameFixture)
      const live = ScoringSession.start(memoryStore(), 'g1', initial, {
        requireCurrentSetup: true
      })
      expect(
        live.apply({
          type: 'gameFlow',
          kind: 'placeRunner',
          runner: 2,
          base: '1B'
        }).problems
      ).deep.equals([])
      expect(live.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      await mount({ persistent: false, open: async () => live })
      await step(() =>
        field().onRunnerDrop?.(
          'offense-2',
          2,
          'safe',
          field().interaction!.generation
        )
      )
      await step(() => {
        document.querySelector<HTMLElement>(`[aria-label="${reason}"]`)!.click()
      })
      expect(props().instruction).equals(
        `Tap the defender who made the ${reason.toLowerCase()}.`
      )
      expect(field().acceptDefenderTap).equals(true)
      const pitcher = players().find(
        player =>
          player.playerId === initial.liveData.linescore.defense.P!.id &&
          player.team === 'defense'
      )!
      expect(field().interaction!.selectableIds).includes(pitcher.id)
      await step(() =>
        field().onFieldPlacement?.({
          ...placement(pitcher.id),
          generation: field().interaction!.generation
        })
      )
      await settle()
      expect(baseIds(live.state)).deep.equals([null, 2, null])
      expect(live.state.liveData.linescore.teams.home.errors).equals(1)
      expect(
        live.state.liveData.plays.currentPlay!.runners.at(-1)!.credits[0].player
          ?.id
      ).equals(pitcher.playerId)
      await step(() => {
        props().onUndo?.()
      })
      expect(baseIds(live.state)).deep.equals([2, null, null])
      expect(live.state.liveData.linescore.teams.home.errors).equals(0)
    })
  it('names the team it opened on for a placeholder, so a swap read since is refused', async () => {
    // A reload took up another device's swap before its notice came: the
    // session holds the swapped teams, the screen the ones it opened on.
    const swapped = {
      ...gameFixture,
      homeTeamId: gameFixture.awayTeamId,
      awayTeamId: gameFixture.homeTeamId,
      homeTeamName: gameFixture.awayTeamName,
      awayTeamName: gameFixture.homeTeamName
    }
    const initial = scoringSession(swapped)
    initial.liveData.boxscore.teams.home.defense.P = null
    const live = ScoringSession.start(memoryStore(), 'g1', initial, {
      requireCurrentSetup: true
    })
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    const sent: Array<string | undefined> = []
    client.createGuestPlayer = async (_gameId, side, player, teamId) => {
      sent.push(teamId)
      // As the server does: the side is the other team's now.
      if (
        teamId !== (side === 'home' ? swapped.homeTeamId : swapped.awayTeamId)
      )
        throw new Error("This game's teams changed. Open it again.")
      return mintedRosterEntry(player)
    }
    await mount({ persistent: false, open: async () => live }, {}, { client })
    const players = live.state.liveData.boxscore.teams.home.players.length
    const click = async (label: string): Promise<void> => {
      await step(() => {
        Array.from(
          document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
        )
          .at(-1)!
          .click()
      })
    }
    await step(() => field().onPlayerTap?.('empty-P'))
    await click('Create Player')
    await click('Create Placeholder Player')
    await click('Player count 2')
    await click('Create')
    expect(sent[0]).equals(gameFixture.homeTeamId)
    expect(live.state.liveData.boxscore.teams.home.players).has.length(players)
  })
  it('does not overwrite a defensive choice when cancelled roster player creation finishes', async () => {
    const initial = scoringSession(gameFixture)
    initial.liveData.boxscore.teams.home.defense.P = null
    const live = ScoringSession.start(memoryStore(), 'g1', initial, {
      requireCurrentSetup: true
    })
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    let finish!: (entry: RosterEntry) => void
    let requested = false
    client.createGuestPlayer = async (_gameId, _side, player) =>
      mintedRosterEntry(player)
    client.createRosterPlayer = async () => {
      requested = true
      return await new Promise(resolve => {
        finish = resolve
      })
    }
    await mount({ persistent: false, open: async () => live }, {}, { client })
    const click = async (label: string): Promise<void> => {
      await step(() => {
        const selector =
          label === 'Create Player'
            ? '[aria-label="Create Player"], [aria-label="Add Player"]'
            : `[aria-label="${label}"]`
        Array.from(document.querySelectorAll<HTMLElement>(selector))
          .at(-1)!
          .click()
      })
    }
    await step(() => field().onPlayerTap?.('empty-P'))
    await click('Create Player')
    await step(() => {
      const input = document.querySelector('[aria-label="First Name"]')!
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, 'Mookie')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await click('Create Player')
    expect(requested).equals(true)
    await click('Cancel')
    await click('Assign P #2 Player 2')
    const assigned = live.state.liveData.boxscore.teams.home.defense.P
    expect(assigned).not.equals(null)
    await step(() => {
      finish(
        mintedRosterEntry({
          firstName: 'Mookie',
          lastName: '',
          jersey: '',
          positions: [],
          bats: 'right',
          throws: 'right'
        })
      )
    })
    expect(live.state.liveData.boxscore.teams.home.defense.P).equals(assigned)
    expect(live.state.liveData.boxscore.teams.home.players).has.length(
      initial.liveData.boxscore.teams.home.players.length
    )
  })
  for (const stage of ['settings', 'bases', 'runner'] as const)
    it(`does not open Undo history during tiebreaker ${stage} selection`, async () => {
      const source = new DevelopmentScoringSource()
      const game = await source.open(
        gameFixture,
        scoringRoster(1),
        scoringRoster(10)
      )
      game.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 9,
        base: '2B'
      })
      await game.flush()
      await mount(source)
      expect(props().onHistoryOpen).to.be.a('function')
      const press = async (label: string): Promise<void> => {
        await step(() => {
          document
            .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
            .item(
              document.querySelectorAll(`[aria-label="${label}"]`).length - 1
            )
            .click()
        })
      }
      await press('More')
      await press('Place a Runner (Tiebreaker)')
      if (stage !== 'settings') {
        await press('Place runner on base')
        await step(() =>
          field().onBaseProjection?.({
            width: 390,
            height: 844,
            bases: [
              { x: 195, y: 580 },
              { x: 280, y: 450 },
              { x: 195, y: 360 },
              { x: 110, y: 450 }
            ]
          })
        )
      }
      if (stage === 'runner') await press('Place runner on 1B')
      const undo = document.querySelector<HTMLElement>(
        '[aria-label="Undo Last play"]'
      )!
      expect(undo).not.equals(null)
      // Exercise BaseballScreen's actual press responder beyond its 500ms
      // threshold: a guarded parent callback alone would still open the popup.
      await act(async () => {
        undo.dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
        )
        await new Promise(resolve => setTimeout(resolve, 650))
      })
      expect(
        document.querySelector('[aria-label="Dismiss scoring history"]')
      ).equals(null)
      expect(props().onHistoryOpen).equals(undefined)
      expect(baseIds(game.state)).deep.equals([null, 9, null])
      expect(props().canPitch).equals(false)
      expect(document.body.textContent).includes(
        stage === 'runner'
          ? 'Select Runner for 1B'
          : stage === 'settings'
            ? 'Place runner on base'
            : 'Cancel'
      )
      await step(() => {
        document.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
        )
      })
      expect(
        document.querySelector('[aria-label="Dismiss scoring history"]')
      ).equals(null)
    })

  for (const change of ['runner', 'outs'] as const)
    it(`keeps the ${change} setup description after persistence and reopening`, async () => {
      const initial = scoringSession(gameFixture)
      const store = memoryStore()
      const original = ScoringSession.start(store, 'g1', initial, {
        requireCurrentSetup: true
      })
      original.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 9,
        base: '2B'
      })
      if (change === 'outs')
        original.apply({
          type: 'gameFlow',
          kind: 'override',
          ...overrideOf(original.state),
          batter: overrideOf(original.state).batter ?? undefined,
          pitcher: overrideOf(original.state).pitcher ?? undefined,
          outs: 2
        })
      await original.flush()
      const live = await ScoringSession.open(
        store,
        'g1',
        {
          gamePk: 'g1',
          teams: initial.gameData.teams,
          setup: setupOf(initial),
          rules: BASEBALL_GAME_RULES
        },
        { requireCurrentSetup: true }
      )
      await mount({ persistent: true, open: async () => live })
      expect(props().historyDetail?.primary).equals(
        change === 'runner' ? 'Player 9. placed on 2B' : 'Set outs to 2'
      )
    })
  it('makes its menu’s rows only while the menu is open, and draws them as it leaves', async () => {
    const live = ScoringSession.start(
      memoryStore(),
      'g1',
      scoringSession(gameFixture)
    )
    await mount({ open: async () => live })
    /** What the menu's motion is handed: it grows out of its button's corner. */
    const rows = (): React.ReactNode =>
      propsOf<React.ComponentProps<typeof FieldMotion>>(FieldMotion).find(
        ({ origin }) => origin?.[0] === '100%' && origin[1] === 0
      )?.children
    expect(rows()).equals(false)
    await step(() => {
      props().onMenu()
    })
    expect(rows()).not.equals(false)
    const menu = (): Element | null =>
      document.querySelector('[data-testid="scoring-menu"]')
    expect(menu()).not.equals(null)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Dismiss scoring menu"]')!
        .click()
    })
    expect(rows()).equals(false)
    expect(menu()?.textContent).contains('Set Team Rosters')
  })
  it('places runners through projected bases, preserves outs setup and unwinds each change with normal Undo', async () => {
    const initial = scoringSession(gameFixture)
    const live = ScoringSession.start(memoryStore(), 'g1', initial, {
      requireCurrentSetup: true
    })
    await mount({ open: async () => live })
    const press = async (label: string): Promise<void> => {
      const control = document.querySelector<HTMLElement>(
        `[aria-label="${label}"]`
      )
      expect(control, label).not.equals(null)
      await step(() => {
        control!.click()
      })
    }
    await press('More')
    await press('Place a Runner (Tiebreaker)')
    expect(document.body.textContent).includes('Place runner on base')
    expect(props().canPitch).equals(false)
    expect(
      document.querySelector('[aria-label="Set Outs 0"][aria-selected="true"]')
    ).not.equals(null)
    await press('Place runner on base')
    expect(players().some(player => player.team === 'defense')).equals(false)
    expect(field().interaction?.gestures).deep.equals([])
    expect(field().interaction?.selectableIds).deep.equals([])
    expect(field().tapIds).deep.equals([])
    await step(() => {
      props().onPitch('ball')
    })
    await step(() => {
      props().onMenu()
    })
    await press('Dismiss scoring menu')
    expect(live.actions).has.length(0)
    await step(() =>
      field().onBaseProjection?.({
        width: 390,
        height: 844,
        bases: [
          { x: 195, y: 580 },
          { x: 280, y: 450 },
          { x: 195, y: 360 },
          { x: 110, y: 450 }
        ]
      })
    )
    expect(
      document.querySelectorAll('[aria-label^="Place runner on "]')
    ).has.length(3)
    expect(document.querySelector('[aria-label="Place runner on 4B"]')).equals(
      null
    )
    await press('Place runner on 2B')
    expect(document.body.textContent).includes('Select Runner for 2B')
    expect(document.body.textContent).includes('Recently Batted Players')
    expect(
      [...document.querySelectorAll('[aria-label^="Select runner "]')].map(
        node => node.getAttribute('aria-label')
      )
    ).deep.equals(
      Array.from(
        { length: 8 },
        (_, i) => `Select runner #${9 - i} Player ${9 - i}`
      )
    )
    await press('Select runner #9 Player 9')
    expect(props().historyLabel).equals('Place Player 9 on 2B')
    expect(props().historyDetail?.primary).equals('Player 9. placed on 2B')
    expect(baseIds(live.state)).deep.equals([null, 9, null])
    expect(document.body.textContent).includes('Place runner on base')
    await press('Set Outs 1')
    await press('Set Outs 2')
    expect(props().historyLabel).equals('Set Outs')
    expect(props().historyDetail?.primary).equals('Set outs to 2')
    expect(live.state.liveData.linescore.outs).equals(2)
    expect(baseIds(live.state)).deep.equals([null, 9, null])
    expect(live.state.liveData.boxscore).deep.equals(initial.liveData.boxscore)
    await press('Place runner on base')
    expect(
      document.querySelector(
        '[aria-label="Place runner on 2B"][aria-disabled="true"]'
      )
    ).not.equals(null)
    await press('Place runner on 1B')
    expect(
      document.querySelector('[aria-label="Select runner #9 Player 9"]')
    ).equals(null)
    await press('Select runner #8 Player 8')
    await press('Cancel')
    expect(props().canPitch).equals(true)
    expect(players().some(player => player.team === 'defense')).equals(true)
    for (const [outs, bases] of [
      [2, [null, 9, null]],
      [1, [null, 9, null]],
      [0, [null, 9, null]],
      [0, [null, null, null]]
    ] as const) {
      await step(() => {
        props().onUndo()
      })
      expect(live.state.liveData.linescore.outs).equals(outs)
      expect(baseIds(live.state)).deep.equals(bases)
    }
    await step(() => {
      props().onPitch('ball')
    })
    await press('More')
    expect(
      document.querySelector(
        '[aria-label="Place a Runner (Tiebreaker)"]:disabled'
      )
    ).not.equals(null)
    await press('Dismiss More')
    await step(() => {
      props().onUndo()
    })
    await press('More')
    expect(
      document.querySelector(
        '[aria-label="Place a Runner (Tiebreaker)"]:disabled'
      )
    ).equals(null)
    await press('Dismiss More')
  })

  it('cancels runner selection back to bases, restores the field on cancellation and dismisses on account/game changes', async () => {
    await mount()
    const press = async (label: string): Promise<void> => {
      await step(() => {
        document
          .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
          .item(document.querySelectorAll(`[aria-label="${label}"]`).length - 1)
          .click()
      })
    }
    await press('More')
    await press('Place a Runner (Tiebreaker)')
    await press('Place runner on base')
    await step(() =>
      field().onBaseProjection?.({
        width: 390,
        height: 844,
        bases: Array.from({ length: 4 }, () => ({ x: 195, y: 420 }))
      })
    )
    await press('Place runner on 3B')
    await press('Cancel')
    expect(
      document.querySelector('[aria-label="Place runner on 3B"]')
    ).not.equals(null)
    await press('Cancel runner placement')
    expect(props().canPitch).equals(true)
    expect(players().some(player => player.team === 'defense')).equals(true)
    await press('More')
    await press('Place a Runner (Tiebreaker)')
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    await step(() => {
      root!.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g2"
            userId={22}
            onExit={() => undefined}
          />
        </ThemeProvider>
      )
    })
    expect(document.querySelector('[aria-label="Set Outs 0"]')).equals(null)
    expect(props().canPitch).equals(true)
  })
  it("numbers the board's batter from the team roster, as the batter's uniform is", async function () {
    const initial = scoringSession(gameFixture)
    const batter = initial.liveData.linescore.offense.batter
    if (batter == null) throw new Error('Missing batter')
    const person = initial.gameData.players[batter.id]
    person.local = false
    person.jersey = '7'
    const live = ScoringSession.start(memoryStore(), 'g1', initial)
    await mount(
      { open: async () => live },
      {
        [person.teamId]: [
          asRosterEntry({
            userId: userIdOfGumbo(batter.id),
            gumboId: batter.id,
            shortName: person.fullName,
            jersey: '12',
            positions: [],
            isPlayer: true,
            role: 'member',
            section: 'player',
            staffRoles: [],
            inheritedFrom: null
          })
        ]
      }
    )
    expect(live.state.gameData.players[batter.id].jersey).equals('7')
    expect(
      field().players.find(player => player.playerId === batter.id)?.jersey
    ).equals('12')
    expect(field().scoreboard?.batterJersey).equals('12')
  })
  describe('a team whose full names its reader may no longer read', function () {
    // The game names two players in full for a coach of both teams; then
    // he loses both roles, and the screen returns to their public labels.
    const named = {
      1: ['Mookie Betts', 'Mookie B'],
      2: ['Aaron Judge', 'Aaron J'],
      10: ['Shohei Ohtani', 'Shohei O']
    } as const
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const heldRoles = TeamStationClient.prototype.myRoles
    let roles: Awaited<ReturnType<TeamStationClient['myRoles']>>
    afterEach(function () {
      TeamStationClient.prototype.myRoles = heldRoles
    })
    const click = async (label: string): Promise<void> => {
      const nodes = document.querySelectorAll<HTMLElement>(
        `[aria-label="${label}"]`
      )
      expect(nodes.length, label).greaterThan(0)
      await step(() => {
        nodes.item(nodes.length - 1).click()
      })
    }
    const fullNamesShown = (): string[] =>
      Object.values(named)
        .map(([full]) => full)
        .filter(full => document.body.innerHTML.includes(full))
    /** Opens `live` as a coach of both teams, then takes the roles away. */
    const openThenRevoke = async (
      live: ScoringSession,
      source: Partial<ScoringSource> = {},
      rosters?: Record<string, RosterEntry[]>
    ): Promise<void> => {
      roles = {
        teams: { away: ['coach'], home: ['coach'] },
        guardianOf: []
      }
      TeamStationClient.prototype.myRoles = async () => roles
      const render = await mount(
        {
          persistent: false,
          open: async () => live,
          ...source
        },
        rosters
      )
      roles = { teams: {}, guardianOf: [] }
      await render({ active: false })
      await render({ active: true })
      await step(() => undefined)
    }
    const session = (): ReturnType<typeof scoringSession> => {
      const initial = scoringSession(gameFixture)
      for (const [id, [full, label]] of Object.entries(named)) {
        const person = initial.gameData.players[Number(id)]
        person.local = false
        person.fullName = full
        person.nameFormat = 'full'
        person.compactName = label
      }
      return initial
    }
    it('draws the runner decision and the steps it takes by public labels', async function () {
      const live = ScoringSession.start(memoryStore(), 'g1', session(), {
        requireCurrentSetup: true
      })
      expect(live.state.liveData.linescore.offense.batter?.id).equals(1)
      live.apply({ type: 'pitch', call: 'C' })
      live.apply({ type: 'pitch', call: 'C' })
      await openThenRevoke(live)
      const more = props().moreControl as React.ReactElement<{
        onChoose: (input: { action: string }) => void
      }>
      await step(() => {
        more.props.onChoose({ action: 'Dropped Third Strike' })
      })
      await settle()
      expect(
        document.querySelector('[aria-label="Runner decision for Mookie B"]')
      ).not.equals(null)
      await click('Out')
      await settle()
      expect(fullNamesShown()).deep.equals([])
      expect(live.state.gameData.players[1].fullName).equals('Mookie Betts')
    })
    it('draws the error credit sheet by public labels, and credits the player', async function () {
      const live = ScoringSession.start(memoryStore(), 'g1', session())
      await openThenRevoke(live)
      const outcome = props().ballInPlayControl as React.ReactElement<{
        onChoose: (outcome: string, contact?: string) => void
      }>
      await step(() => {
        outcome.props.onChoose('Error')
      })
      const fielder = players().find(
        player => player.playerId === 10 && player.team !== 'offense'
      )!
      await step(() => field().onLandingPreview?.({ x: 0, z: -30 }))
      await step(() => field().onFieldPlacement?.(placement(fielder.id)))
      await step(() => field().onTrajectoryAccepted?.(25, 0))
      await settle()
      await step(() => field().onFieldPlacement?.(placement(fielder.id)))
      await step(() => props().onFinish?.())
      expect(
        document.querySelector('[aria-label="Error by 1 Shohei O"]')
      ).not.equals(null)
      expect(fullNamesShown()).deep.equals([])
      await click('Error by 1 Shohei O')
      await settle()
      expect(
        document.querySelector('[aria-label="Error by 1 Shohei O"]')
      ).equals(null)
      expect(fullNamesShown()).deep.equals([])
      expect(live.state.gameData.players[10].fullName).equals('Shohei Ohtani')
    })
    it('logs a dictated play by public labels', async function () {
      const live = ScoringSession.start(memoryStore(), 'g1', session())
      await openThenRevoke(live)
      await step(() => {
        dictate('Strike three', [
          { type: 'pitch', call: 'C' },
          { type: 'pitch', call: 'C' },
          { type: 'pitch', call: 'C' }
        ])
      })
      await settle()
      // The dictation log's lines, as the panel holds them.
      const panel = find(
        (
          container as unknown as Record<
            string,
            Fiber & { stateNode?: { current?: Fiber } }
          >
        )[
          Object.keys(container ?? {}).find(name =>
            name.startsWith('__reactContainer$')
          )!
        ].stateNode?.current,
        'ScoringPanel'
      )!
      const lines: string[] = []
      for (let hook = panel.memoizedState; hook != null; hook = hook.next) {
        const value: unknown = hook.memoizedState
        if (
          Array.isArray(value) &&
          value.some(
            (entry: unknown) =>
              (entry as { kind?: string } | null)?.kind === 'play'
          )
        )
          for (const entry of value as Array<{ kind: string; text: string }>)
            if (entry.kind === 'play') lines.push(entry.text)
      }
      expect(lines.join(' ')).includes('Mookie B')
      expect(lines.join(' ')).not.includes('Mookie Betts')
      expect(live.state.gameData.players[1].fullName).equals('Mookie Betts')
    })
    it('draws a per-event History row by public labels', async function () {
      const live = ScoringSession.start(memoryStore(), 'g1', session(), {
        requireCurrentSetup: true
      })
      live.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 2,
        base: '1B'
      })
      live.apply({ type: 'baseRunning', kind: 'steal', runner: 2, to: '2B' })
      await openThenRevoke(live, {
        saveTag: async (_game, targetId, tag) => ({
          targetId,
          tag,
          revision: '1'
        })
      })
      await step(() => {
        props().onHistoryOpen?.()
      })
      const rows = props().historyRows ?? []
      const stolen = rows.find(row => row.title.includes('Aaron'))
      expect(stolen, JSON.stringify(rows)).not.equals(undefined)
      expect(stolen!.title).includes('Aaron J')
      expect(JSON.stringify(rows)).not.includes('Aaron Judge')
      await step(() => {
        props().onTagSelect?.(stolen!)
      })
      // The Undo strip's words from before, with the name, fade out first.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 400))
      })
      expect(fullNamesShown()).deep.equals([])
      expect(live.state.gameData.players[2].fullName).equals('Aaron Judge')
    })
    it('draws the Overrides batter and field pitcher lists by public labels', async function () {
      const initial = session()
      initial.liveData.boxscore.teams.home.defense.P = null
      const live = ScoringSession.start(memoryStore(), 'g1', initial, {
        requireCurrentSetup: true
      })
      const publicNames = new Map(
        Object.entries(named).map(([id, [, label]]) => [Number(id), label])
      )
      const roster = (first: number): RosterEntry[] =>
        scoringRoster(first).map(row => ({
          ...row,
          shortName: publicNames.get(row.gumboId ?? 0) ?? row.shortName
        }))
      await openThenRevoke(live, {}, { away: roster(1), home: roster(10) })
      await click('Open scoring menu')
      await click('Overrides')
      await click('Batter')
      expect(document.querySelector('[aria-label^="1. Mookie B"]')).not.equals(
        null
      )
      expect(fullNamesShown()).deep.equals([])
      // The picker's Cancel, and once that has gone the sheet's.
      await click('Cancel')
      await pass(50)
      await click('Cancel')
      await pass(50)
      await step(() => field().onPlayerTap?.('empty-P'))
      expect(
        document.querySelector(
          '[aria-label^="Assign P "][aria-label$=" Shohei O"]'
        )
      ).not.equals(null)
      expect(fullNamesShown()).deep.equals([])
    })
  })
  it('keeps the short name on the diamond and the board for a batter its reader reads in full', async function () {
    const initial = scoringSession(gameFixture)
    const batter = initial.liveData.linescore.offense.batter
    if (batter == null) throw new Error('Missing batter')
    const person = initial.gameData.players[batter.id]
    person.local = false
    person.fullName = 'Mookie B'
    const live = ScoringSession.start(memoryStore(), 'g1', initial)
    await mount(
      { open: async () => live },
      {
        [person.teamId]: [
          asRosterEntry({
            userId: userIdOfGumbo(batter.id),
            gumboId: batter.id,
            shortName: 'Mookie Betts',
            nameFormat: 'full',
            compactName: 'Mookie B',
            jersey: person.jersey,
            positions: [],
            isPlayer: true,
            role: 'member',
            section: 'player',
            staffRoles: [],
            inheritedFrom: null
          })
        ]
      }
    )
    const drawn = field().players.find(player => player.playerId === batter.id)
    expect(drawn?.displayName).equals('Mookie B')
    expect(field().scoreboard?.batter).deep.equals({
      firstName: 'Mookie',
      lastName: 'B'
    })
    // The spoken summary names him as the lineup does.
    expect(props().accessibilitySummary).includes('Batter Mookie Betts')
    expect(live.state.gameData.players[batter.id].fullName).equals('Mookie B')
  })
  for (const route of ['menu', 'lineup'] as const)
    for (const jersey of ['99', null])
      it(`keeps saved player details when saving ${route} with current jersey ${String(jersey)}`, async function () {
        const initial = scoringSession(gameFixture)
        const away = initial.liveData.boxscore.teams.away
        away.battingOrder.pop()
        const id = away.players[0]
        const person = initial.gameData.players[id]
        person.local = false
        person.id = id
        person.fullName = 'Mookie B'
        person.jersey = '7'
        const savedPlayer = { ...person }
        const store = memoryStore()
        const live = ScoringSession.start(store, 'g1', initial)
        await mount(
          { open: async () => live },
          {
            away: [
              asRosterEntry({
                userId: userIdOfGumbo(id),
                gumboId: id,
                shortName: 'Mike T',
                jersey,
                positions: [],
                isPlayer: true,
                role: 'member',
                section: 'player',
                staffRoles: [],
                inheritedFrom: null
              })
            ]
          }
        )
        const click = async (label: string): Promise<void> => {
          const node = document.querySelector<HTMLElement>(
            `[aria-label="${label}"]`
          )
          expect(node, label).not.equals(null)
          await step(() => {
            node!.click()
          })
        }
        const openEditor = async (): Promise<void> => {
          if (route === 'menu') {
            await click('Open scoring menu')
            await click('Set Team Rosters')
            await click('Lineup')
          } else
            await step(() => {
              props().setupToast?.onSetLineup?.()
            })
        }
        await openEditor()
        expect(document.body.textContent).includes(
          jersey == null ? '1. Mike T' : '1. #99 Mike T'
        )
        expect(live.state.gameData.players[id]).deep.equals(savedPlayer)
        // The roster's current labels are shown, not saved: they change
        // nothing, so Save Rosters is dark, and Back logs no roster.
        expect(
          document
            .querySelector('[aria-label="Save Rosters"]')!
            .getAttribute('aria-disabled')
        ).equals('true')
        await leaveRosters()
        expect(
          live.actions.some(
            action => action.type === 'lineup' && action.kind === 'roster'
          )
        ).equals(false)
        await openEditor()
        await click('Remove Player 2')
        await click('Save Rosters')
        await live.flush()
        expect(live.state.gameData.players[id]).deep.equals(savedPlayer)
        const roster = live.actions.findLast(
          action => action.type === 'lineup' && action.kind === 'roster'
        )
        expect(roster?.type).equals('lineup')
        if (roster?.type === 'lineup' && roster.kind === 'roster')
          expect(roster.setup?.players[id]).deep.equals(savedPlayer)
        const reopened = await ScoringSession.open(store, 'g1', {
          gamePk: 'g1',
          teams: initial.gameData.teams,
          setup: setupOf(initial),
          rules: BASEBALL_GAME_RULES
        })
        expect(reopened.state.gameData.players[id]).deep.equals(savedPlayer)
      })
  it('keeps a two-ball appearance gated after a resting move off the mound', async function () {
    const initial = scoringSession(gameFixture)
    const live = ScoringSession.start(memoryStore(), 'g1', initial, {
      requireCurrentSetup: true
    })
    live.apply({ type: 'pitch', call: 'B' })
    live.apply({ type: 'pitch', call: 'B' })
    await mount({ open: async () => live })
    await step(() =>
      field().onPlayerTap?.(
        field().players.find(player => player.label === 'C')!.id
      )
    )
    await step(() => {
      document
        .querySelector<HTMLElement>('[aria-label="Assign C #1 Player 1"]')!
        .click()
    })
    expect(props().canPitch).equals(false)
    expect(props().instruction).equals('Assign a pitcher')
    expect(props().summary).includes('2 balls')
    await step(() => {
      props().onPitch('ball')
    })
    expect(props().summary).includes('2 balls')
    expect(live.state.liveData.boxscore.teams.home.defense.P).equals(null)
  })
  for (const problem of ['partial', 'defense'] as const)
    it(`resolves reopened pending play with ${problem} setup, then ${problem === 'partial' ? 'blocks' : 'allows'} the next action`, async function () {
      const initial = scoringSession(gameFixture)
      if (problem === 'partial')
        initial.liveData.boxscore.teams.away.battingOrder.pop()
      // A stand-in plays an empty catcher's spot: only the lineup blocks.
      else initial.liveData.boxscore.teams.home.defense.C = null
      const store = memoryStore()
      const context = {
        gamePk: 'g1',
        teams: initial.gameData.teams,
        setup: setupOf(initial),
        rules: BASEBALL_GAME_RULES
      }
      const legacy = ScoringSession.start(
        store,
        'g1',
        freshGame(
          'g1',
          initial.gameData.teams,
          setupOf(initial),
          undefined,
          BASEBALL_GAME_RULES
        )
      )
      for (const action of [
        { type: 'gameFlow', kind: 'placeRunner', runner: 2, base: '1B' },
        {
          type: 'ballInPlay',
          contact: 'swing',
          fielder: initial.liveData.boxscore.teams.home.defense.SS!,
          location: { x: 0, z: -30 }
        },
        { type: 'result', eventType: 'fielders_choice' }
      ] as ScoringAction[])
        expect(legacy.apply(action).problems).deep.equals([])
      await legacy.flush()
      const live = await ScoringSession.open(store, 'g1', context, {
        requireCurrentSetup: true
      })
      await mount({ persistent: true, open: async () => live })
      expect(field().interaction?.runnerIds).deep.equals([])
      expect(field().tapIds ?? []).deep.equals([])
      // A reopened choice collects its fielding sequence before runner calls.
      await step(() =>
        field().onBaseProjection?.({
          width: 1200,
          height: 900,
          bases: [
            { x: 600, y: 700 },
            { x: 850, y: 500 },
            { x: 600, y: 300 },
            { x: 350, y: 500 }
          ]
        })
      )
      const fielder = players().find(
        player =>
          player.playerId ===
            initial.liveData.boxscore.teams.home.defense['1B'] &&
          player.team === 'defense'
      )!
      await step(() =>
        field().onFieldPlacement?.({
          ...placement(fielder.id),
          generation: field().interaction!.generation
        })
      )
      await step(() => props().onFinish?.())
      await settle()
      await step(() => {
        document
          .querySelector<HTMLElement>(
            `[aria-label="Out ${initial.gameData.players[2].fullName}"]`
          )!
          .click()
      })
      await settle()
      await step(() => props().onFinish?.())
      await live.flush()
      expect(live.state.pending).equals(null)
      expect(live.state.liveData.plays.allPlays).has.length(1)
      expect(props().canPitch).equals(problem === 'defense')
      if (problem === 'partial')
        expect(field().interaction?.runnerIds).deep.equals([])
      const reopened = await ScoringSession.open(store, 'g1', context)
      expect(reopened.state.liveData.plays.allPlays).has.length(1)
    })
  for (const problem of ['defense', 'lineup'] as const)
    it(`repairs ${problem} setup after reopening an automatically closed third out`, async function () {
      const initial = scoringSession(gameFixture)
      const away = initial.liveData.boxscore.teams.away
      const home = initial.liveData.boxscore.teams.home
      const pitcher = away.defense.P!
      if (problem === 'defense') away.defense.P = null
      else home.battingOrder = []
      const store = memoryStore()
      const context = {
        gamePk: 'g1',
        teams: initial.gameData.teams,
        setup: setupOf(initial),
        rules: BASEBALL_GAME_RULES
      }
      const original = ScoringSession.start(store, 'g1', initial, {
        requireCurrentSetup: true
      })
      for (let i = 0; i < 9; i++)
        expect(
          original.apply({ type: 'pitch', call: 'C' }).problems
        ).deep.equals([])
      await original.flush()
      const live = await ScoringSession.open(store, 'g1', context, {
        requireCurrentSetup: true
      })
      expect(live.state.pending).not.equals(null)
      expect(live.actions).has.length(9)
      await mount({ persistent: true, open: async () => live })
      expect(props().summary).includes('Bottom 1st')
      expect(props().canPitch).equals(false)
      const click = async (label: string): Promise<void> => {
        const button = document.querySelector<HTMLElement>(
          `[aria-label="${label}"]`
        )
        expect(button, label).not.equals(null)
        await step(() => {
          button!.click()
        })
      }
      if (problem === 'defense') {
        await step(() => field().onPlayerTap?.('empty-P'))
        expect(
          document.querySelector('[aria-label="Defensive roster"]')
        ).not.equals(null)
        await click('Create Player')
        await click('Create Placeholder Player')
        await click('Create')
        expect(
          document.querySelector('[aria-label="Defensive roster"]')
        ).not.equals(null)
        expect(live.state.liveData.boxscore.teams.away.players).has.length(10)
        expect(live.state.liveData.boxscore.teams.away.defense.P).equals(null)
        await click(
          `Assign P #${initial.gameData.players[pitcher].jersey} ${initial.gameData.players[pitcher].fullName}`
        )
        expect(live.state.liveData.boxscore.teams.away.defense.P).equals(
          pitcher
        )
      } else {
        await step(() => props().setupToast?.onSetLineup?.())
        expect(
          document.querySelector(
            '[aria-label="Home Team"][aria-selected="true"]'
          )
        ).not.equals(null)
        for (const id of home.players)
          await click(`Add ${initial.gameData.players[id].fullName} to Lineup`)
        await click('Save Rosters')
        expect(live.state.liveData.boxscore.teams.home.battingOrder).has.length(
          9
        )
      }
      await live.flush()
      const rosterIndex = live.actions.findIndex(
        action => action.type === 'lineup' && action.kind === 'roster'
      )
      expect(rosterIndex).greaterThan(9)
      expect(live.actions[9]).deep.equals({
        type: 'gameFlow',
        kind: 'closePlay'
      })
      const reopened = await ScoringSession.open(store, 'g1', context, {
        requireCurrentSetup: true
      })
      expect(reopened.state.liveData.linescore.isTopInning).equals(false)
      expect(reopened.state.liveData.plays.allPlays).has.length(3)
      expect(props().canPitch).equals(true)
      await step(() => {
        props().onPitch('ball')
      })
      await live.flush()
      expect(live.state.liveData.linescore.balls).equals(1)
    })
  it('saves only the completed prior-half dictated prefix before newly current lineup acceptance', async function () {
    const initial = scoringSession(gameFixture)
    initial.liveData.boxscore.teams.home.battingOrder.pop()
    const store = memoryStore()
    const session = ScoringSession.start(store, 'g1', initial, {
      requireCurrentSetup: true
    })
    for (let i = 0; i < 8; i++)
      expect(session.apply({ type: 'pitch', call: 'C' }).problems).deep.equals(
        []
      )
    await mount({ open: async () => session })
    await step(() => {
      dictate('Strike three, then Ball', [
        { type: 'pitch', call: 'C' },
        { type: 'pitch', call: 'B' }
      ])
    })
    await settle()
    expect(props().summary).includes('Bottom 1st')
    expect(props().summary).includes('0 balls')
    expect(props().canPitch).equals(false)
    await session.flush()
    expect(session.state.liveData.plays.allPlays).has.length(3)
    expect(
      session.actions.some(
        action => action.type === 'pitch' && action.call === 'B'
      )
    ).equals(false)
    const reopened = await ScoringSession.open(store, 'g1', {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    })
    expect(reopened.state.liveData.plays.allPlays).has.length(3)
    expect(reopened.state.liveData.linescore.balls).equals(0)
  })
  for (const problem of ['partial', 'defense'] as const)
    it(`locks resting runner entry while ${problem} setup is incomplete`, async function () {
      const initial = scoringSession(gameFixture)
      if (problem === 'partial')
        initial.liveData.boxscore.teams.away.battingOrder.pop()
      else initial.liveData.boxscore.teams.home.defense.P = null
      const game = freshGame(
        'g1',
        initial.gameData.teams,
        setupOf(initial),
        undefined,
        BASEBALL_GAME_RULES
      )
      game.liveData.linescore.offense.first = {
        id: 2,
        fullName: game.gameData.players[2].fullName
      }
      await mount({
        open: async () => ScoringSession.start(memoryStore(), 'g1', game)
      })
      expect(props().canPitch).equals(false)
      expect(field().interaction?.runnerIds).deep.equals([])
      expect(field().interaction?.selectableIds).not.includes('offense-2')
      if (problem === 'partial') {
        await step(() => props().setupToast?.onAcceptLineup?.())
        expect(field().interaction?.runnerIds).includes('offense-2')
      }
    })
  it('refuses the same-index peer replacement of the originally unresolved play without writing', async function () {
    const initial = scoringSession(gameFixture)
    const store = memoryStore()
    const context = {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    }
    const legacy = ScoringSession.start(store, 'g1', initial)
    const ball: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: initial.liveData.boxscore.teams.home.defense.RF!,
      location: { x: 20, z: -60 },
      launchAngle: 15
    }
    legacy.apply(ball)
    await legacy.flush()
    const live = await ScoringSession.open(store, 'g1', context, {
      requireCurrentSetup: true
    })
    await mount({ persistent: true, open: async () => live })
    const peer = await ScoringSession.open(store, 'g1', context, {
      requireCurrentSetup: true
    })
    peer.undo()
    peer.apply({ type: 'pitch', call: 'B' })
    peer.apply({ ...ball, location: { x: -10, z: -50 } })
    await peer.flush()
    const saved = JSON.stringify(store.games.get('g1'))
    await step(() =>
      field().onPlayerTap?.(
        field().players.find(player => player.label === 'P')!.id
      )
    )
    await live.flush()
    expect(JSON.stringify(store.games.get('g1'))).equals(saved)
    // The sheet closes once its background read has answered.
    await untilGone('Defensive roster')
    const reopened = await ScoringSession.open(store, 'g1', context)
    expect(
      reopened.actions.some(action => action.type === 'ballInPlay')
    ).equals(true)
  })
  it('offers safe setup for an old unresolved partial-defense play without writing when the picker opens', async function () {
    const initial = scoringSession(gameFixture)
    const setup = setupOf(initial)
    setup.sides.home.defense.C = null
    const before = applyAction(initial, {
      type: 'lineup',
      kind: 'roster',
      setup
    }).state
    const store = memoryStore()
    const legacy = ScoringSession.start(store, 'g1', before)
    legacy.apply({
      type: 'ballInPlay',
      contact: 'swing',
      fielder: initial.liveData.boxscore.teams.home.defense.RF!,
      launchAngle: 15,
      location: { x: 20, z: -60 }
    })
    await legacy.flush()
    const context = {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    }
    const live = await ScoringSession.open(store, 'g1', context, {
      requireCurrentSetup: true
    })
    const saved = JSON.stringify(store.games.get('g1'))
    await mount({ persistent: true, open: async () => live })
    // The empty catcher's spot no longer holds scoring up: a stand-in plays
    // it, and the plate still offers the picker.
    expect(props().canPitch).equals(true)
    await step(() => field().onPlayerTap?.('empty-C'))
    expect(JSON.stringify(store.games.get('g1'))).equals(saved)
    expect(
      document.querySelector('[aria-label="Defensive roster"]')
    ).not.equals(null)
    await step(() => {
      document
        .querySelector<HTMLElement>('[aria-label="Assign C #2 Player 2"]')!
        .click()
    })
    expect(props().canPitch).equals(true)
    expect(live.state.liveData.plays.allPlays).has.length(0)
  })
  it('closes the picker over a peer-started active play its background read finds, writing nothing', async function () {
    const initial = scoringSession(gameFixture)
    const store = memoryStore()
    const context = {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    }
    const first = await ScoringSession.open(store, 'g1', context)
    const peer = await ScoringSession.open(store, 'g1', context)
    await mount({ persistent: true, open: async () => first })
    peer.apply({
      type: 'ballInPlay',
      contact: 'swing',
      fielder: initial.liveData.boxscore.teams.home.defense.RF!
    })
    await peer.flush()
    const saved = JSON.stringify(store.games.get('g1'))
    await step(() =>
      field().onPlayerTap?.(
        field().players.find(player => player.label === 'P')!.id
      )
    )
    expect(JSON.stringify(store.games.get('g1'))).equals(saved)
    // The sheet closes once its background read has answered.
    await untilGone('Defensive roster')
  })
  it('gates the actual dictated callback until a partial current lineup is accepted', async function () {
    const initial = scoringSession(gameFixture)
    initial.liveData.boxscore.teams.away.battingOrder.pop()
    await mount({
      open: async () => ScoringSession.start(memoryStore(), 'g1', initial)
    })
    await step(() => {
      dictate('Ball')
    })
    expect(props().summary).includes('0 balls')
    await step(() => props().setupToast?.onAcceptLineup?.())
    await step(() => {
      dictate('Ball')
    })
    expect(props().summary).includes('1 balls')
  })
  for (const route of ['lineup', 'defender', 'placeholder'] as const)
    it(`preserves another scorer's saved pitches through ${route} setup`, async function () {
      const initial = scoringSession(gameFixture)
      initial.liveData.boxscore.teams.away.battingOrder.pop()
      if (route === 'placeholder') {
        const home = initial.liveData.boxscore.teams.home
        home.players.pop()
        home.battingOrder.pop()
        home.defense.RF = null
      }
      const prepared = freshGame(
        initial.gamePk,
        initial.gameData.teams,
        setupOf(initial),
        undefined,
        BASEBALL_GAME_RULES
      )
      const context = {
        gamePk: 'g1',
        teams: prepared.gameData.teams,
        setup: setupOf(prepared),
        rules: BASEBALL_GAME_RULES
      }
      const store = memoryStore()
      const first = await ScoringSession.open(store, 'g1', context)
      const peer = await ScoringSession.open(store, 'g1', context)
      await mount({ persistent: true, open: async () => first })
      // Saved before the setup opens: its background read follows them, and
      // the setup is applied over them at once.
      expect(peer.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      expect(peer.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      await peer.flush()
      if (route === 'defender')
        await step(() =>
          field().onPlayerTap?.(
            field().players.find(player => player.label === 'P')!.id
          )
        )
      if (route === 'placeholder')
        await step(() => field().onPlayerTap?.('empty-RF'))
      if (route === 'lineup') {
        await step(() => props().setupToast?.onSetLineup?.())
        // An edit: an unchanged roster has nothing to save.
        await step(() => {
          document
            .querySelector<HTMLElement>(
              '[aria-label="Add Player 9 to Lineup"]'
            )!
            .click()
        })
        await step(() => {
          document
            .querySelector<HTMLElement>('[aria-label="Save Rosters"]')!
            .click()
        })
      } else if (route === 'defender') {
        await step(() => {
          document
            .querySelector<HTMLElement>('[aria-label="Assign P #2 Player 2"]')!
            .click()
        })
      } else {
        await step(() => {
          document
            .querySelectorAll<HTMLElement>('[aria-label="Create Player"]')
            .item(
              document.querySelectorAll('[aria-label="Create Player"]').length -
                1
            )
            .click()
        })
        await step(() => {
          document
            .querySelector<HTMLElement>(
              '[aria-label="Create Placeholder Player"]'
            )!
            .click()
        })
        await step(() => {
          document
            .querySelector<HTMLElement>('[aria-label="Player count 2"]')!
            .click()
        })
        await step(() => {
          document.querySelector<HTMLElement>('[aria-label="Create"]')!.click()
        })
      }
      await step(() => undefined)
      await first.flush()
      const saved = await ScoringSession.open(store, 'g1', context)
      expect(saved.state.liveData.linescore.balls).equals(2)
      if (route === 'lineup')
        expect(
          saved.state.liveData.boxscore.teams.away.battingOrder
        ).has.length(9)
      if (route === 'defender')
        expect(saved.state.liveData.linescore.defense.P?.id).equals(
          prepared.liveData.boxscore.teams.home.defense.C
        )
      if (route === 'placeholder')
        expect(saved.state.liveData.boxscore.teams.home.players).has.length(10)
    })
  it('revalidates the defending side when its background read finds a peer changed halves', async function () {
    const initial = scoringSession(gameFixture)
    const context = {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    }
    const store = memoryStore()
    const first = await ScoringSession.open(store, 'g1', context)
    const peer = await ScoringSession.open(store, 'g1', context)
    await mount({ persistent: true, open: async () => first })
    peer.apply({ type: 'gameFlow', kind: 'endHalf' })
    await peer.flush()
    await step(() =>
      field().onPlayerTap?.(
        field().players.find(player => player.label === 'P')!.id
      )
    )
    await first.flush()
    expect(first.state.liveData.linescore.isTopInning).equals(false)
    expect(first.state.liveData.boxscore.teams.away.defense).deep.equals(
      initial.liveData.boxscore.teams.away.defense
    )
    expect(first.state.liveData.boxscore.teams.home.defense).deep.equals(
      initial.liveData.boxscore.teams.home.defense
    )
    // The sheet closes once its background read has answered.
    await untilGone('Defensive roster')
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    HTMLCanvasElement.prototype.getContext = getContext
    container?.remove()
    container = undefined
  })

  for (const microphone of [false, true]) {
    it(`places Done beside the catcher with microphone present = ${microphone}`, async function () {
      await mount()
      await act(async () => {
        props().onRootSize!({ width: 393, height: 852 })
      })
      const args = props()
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <BaseballScreen
              {...args}
              instruction="Finish"
              onFinish={() => undefined}
              canFinish
              walkUpControl={<button aria-label="Walk up" />}
              dictationControl={
                microphone ? <button aria-label="Microphone" /> : undefined
              }
            />
          </ThemeProvider>
        )
      })
      const row = container!.querySelector<HTMLElement>(
        '[data-testid="walk-up-row"]'
      )!
      const box = row.querySelector<HTMLElement>(
        '[data-testid="scoring-done-box"]'
      )!
      const deck = container!.querySelector<HTMLElement>(
        '[data-testid="scoring-deck"]'
      )!
      expect(row.style.bottom).equals('128px')
      expect(row.style.height).equals('56px')
      expect(deck.parentElement!.style.top).equals(`${args.frame!.deckTop}px`)
      expect(box.style.marginRight).equals(microphone ? '6px' : '0px')
      const { cardInterval } = args.frame!.camera
      const rightPadding = parseFloat(deck.parentElement!.style.right)
      const doneRight =
        393 -
        rightPadding -
        (microphone
          ? parseFloat((row.lastElementChild as HTMLElement).style.width) + 6
          : 0)
      expect(
        doneRight - parseFloat(box.style.width) - cardInterval!.right
      ).at.least(8 - 0.01)
    })
  }
  it(
    'keeps the microphone’s place while it is away, so Done’s box stands still',
    steadily(async function () {
      await mount()
      await act(async () => {
        props().onRootSize!({ width: 393, height: 852 })
      })
      const draw = async (away: boolean): Promise<string[]> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <BaseballScreen
                {...props()}
                dictationControl={<button aria-label="Microphone" />}
                dictationAway={away}
              />
            </ThemeProvider>
          )
        })
        const row = container!.querySelector('[data-testid="walk-up-row"]')!
        return [...row.children].map(
          child => child.getAttribute('style') ?? 'none'
        )
      }
      const microphone = (): Element | null =>
        container!.querySelector('[aria-label="Microphone"]')
      const there = await draw(false)
      expect(microphone()).not.equals(null)
      const seen = (): number =>
        Number(getComputedStyle(microphone()!.parentElement!).opacity)
      expect(seen(), 'it opens with the screen').equals(1)
      expect(await draw(true)).deep.equals(there)
      // It fades where it is, and takes no tap as it goes.
      expect(microphone()?.closest('[aria-hidden="true"]')).not.equals(null)
      await untilGone('Microphone')
      expect(await draw(false)).deep.equals(there)
      expect(seen(), 'it fades in').lessThan(1)
      await pass(ENTER_MS + 60)
      expect(seen()).equals(1)
      // Dictation gone from the server, it fades out before its place goes.
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <BaseballScreen {...props()} dictationControl={undefined} />
          </ThemeProvider>
        )
      })
      expect(microphone()?.closest('[aria-hidden="true"]')).not.equals(null)
      await untilGone('Microphone')
    })
  )
  it('lets dimmed pitch controls catch a tap, as Ball in Play does, so nothing under the deck gets it', async function () {
    await mount()
    await act(async () => {
      props().onRootSize!({ width: 393, height: 852 })
    })
    const pitched: string[] = []
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <BaseballScreen
            {...props()}
            canPitch={false}
            ballInPlayControl={undefined}
            onPitch={kind => pitched.push(kind)}
          />
        </ThemeProvider>
      )
    })
    const deck = container!.querySelector<HTMLElement>(
      '[data-testid="scoring-deck"]'
    )!
    const control = (label: string): HTMLElement =>
      deck.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
    // Each control takes the tap as the disabled Ball in Play beside it
    // does: nothing between it and the deck lets the tap through.
    const swing = control('Swing in Play')
    for (const label of [
      'Ball',
      'Called Strike',
      'Swing and Miss',
      'Foul Ball',
      'Swing in Play'
    ]) {
      const each = control(label)
      expect(getComputedStyle(each).pointerEvents, label).equals(
        getComputedStyle(swing).pointerEvents
      )
      for (
        let node = each.parentElement;
        node != null && node !== deck.parentElement;
        node = node.parentElement
      )
        expect(getComputedStyle(node).pointerEvents, label).not.equals('none')
      await act(async () => {
        each.click()
      })
    }
    expect(pitched).deep.equals([])
  })
  for (const [title, screen, expected] of [
    [
      'allows native rotation on a tablet only while scoring is the active route',
      { width: 834, height: 1194 },
      ['allow', 'portrait', 'allow', 'portrait']
    ],
    [
      'keeps a phone upright while scoring, as it always was',
      { width: 393, height: 852 },
      []
    ]
  ] as const)
    it(title, async function () {
      const calls: string[] = []
      const original = NativeModules.TSOrientation
      const saved = Object.getOwnPropertyDescriptor(Dimensions, 'get')!
      const get = Dimensions.get.bind(Dimensions)
      NativeModules.TSOrientation = {
        allowRotation: () => calls.push('allow'),
        lockPortrait: () => calls.push('portrait')
      }
      Dimensions.get = dimension =>
        dimension === 'screen'
          ? { ...get(dimension), ...screen }
          : get(dimension)
      try {
        const render = await mount(undefined, undefined, { active: false })
        await render({ active: true })
        await render({ active: false })
        await render({ active: true })
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        expect(calls).deep.equals(expected)
      } finally {
        NativeModules.TSOrientation = original
        Object.defineProperty(Dimensions, 'get', saved)
      }
    })

  for (const [width, height] of [
    [393, 852],
    [1000, 742],
    [1133, 744],
    [744, 1133]
  ]) {
    it(`sizes the scoring camera from the measured ${width}×${height} root with the deck directly beneath its catcher`, async function () {
      await mount()
      await act(async () => {
        props().onRootSize!({ width, height })
      })
      const frame = props().frame!
      const side = width >= 820
      expect(frame.fieldWidth).equals(side ? width - 360 : width)
      const el = (id: string): HTMLElement | null =>
        container!.querySelector<HTMLElement>(`[data-testid="${id}"]`)
      expect(el('scoring-side') != null).equals(side)
      if (side) {
        expect(el('scoring-side')!.style.width).equals('360px')
        expect(el('replay-box-score')).not.equals(null)
        expect(el('scoring-log-band')).equals(null)
      }
      expect(el('scoring-field-holder')!.style.width).equals(
        `${frame.fieldWidth}px`
      )
      expect(el('scoring-notice-strip')!.style.width).equals(
        `${frame.fieldWidth}px`
      )
      // A side field column taller than wide drops the gap under its deck.
      const tall = side && width - 360 < height
      expect(frame.camera).to.include({
        top: 64,
        bottom: tall ? 164 : 172,
        corners: side && !tall
      })
      expect(componentProps<FieldProps>('FieldCanvas').frame).deep.equals(
        frame.camera
      )
      const deck = container!.querySelector<HTMLElement>(
        '[data-testid="scoring-deck"]'
      )!
      expect(deck.style.height).equals('120px')
      expect(parseFloat(deck.parentElement!.style.top)).equals(frame.deckTop)
      expect(frame.deckTop).equals(frame.catcherCardBottom + 4)
    })
  }
  for (const top of [0, 59])
    it(`moves the canvas and every point it reports by the inset lift: inset ${top}`, async function () {
      const restore = stubFieldInsets(() =>
        top === 0 ? null : { top, bottom: 34, left: 0, right: 0 }
      )
      try {
        const lift = topLift(top, 'web')
        const offset = -lift
        expect(lift).equals(top === 59 ? 24 : 0)
        const bases: BaseProjection[] = []
        const game = {
          gameId: 'g1',
          accepted: undefined,
          subscribe: () => () => undefined
        } as unknown as RemoteScoringUpdatesProps['game']
        container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <BaseballScreen
                field={{
                  players: [],
                  selected: '',
                  onSelect: () => undefined,
                  view: 'home',
                  zoom: 1,
                  onBaseProjection: projection => bases.push(projection)
                }}
                remoteUpdates={{ game, userId: 'me' }}
                onMenu={() => undefined}
                onUndo={() => undefined}
                onPitch={() => undefined}
                canPitch
                summary="Game"
                instruction="Tap a fielder"
              />
            </ThemeProvider>
          )
        })
        const moved = [...container.querySelectorAll<HTMLElement>('div')]
          .map(node => node.style.transform)
          // The toast at rest stands moved by nothing.
          .filter(
            transform =>
              transform.startsWith('translateY(') &&
              transform !== 'translateY(0px)'
          )
        expect(moved).deep.equals(
          offset === 0 ? [] : [`translateY(${offset}px)`]
        )
        // The taller canvas still reaches the bottom when the holder is lifted.
        const holder = [...container.querySelectorAll<HTMLElement>('div')].find(
          node => node.style.transform.startsWith('translateY(')
        )
        const full = topLift(top, 'web')
        expect(holder?.style.marginBottom ?? '').equals(
          full > 0 ? `${-full}px` : ''
        )
        const canvas = componentProps<FieldProps>('FieldCanvas')
        const point = { x: 100, y: 400 }
        await act(async () => {
          canvas.onBaseProjection?.({
            width: 402,
            height: 874,
            bases: [point, point, point, point]
          })
          canvas.onScoreboardBounds?.({
            x: 20,
            y: 60,
            width: 300,
            height: 90
          })
          canvas.onCatcherBounds?.({ x: 190, y: 500, width: 20, height: 30 })
        })
        expect(bases.at(-1)?.bases[0]).deep.equals({
          x: 100,
          y: 400 + offset
        })
        expect(
          componentProps<{ bounds?: { y: number } }>('InstructionToast').bounds
            ?.y
        ).equals(60 + offset)
        // Without a frame there is no room for the log, so none is mounted.
        expect(() => componentProps('RemoteScoringUpdates')).throws(
          'The screen has not rendered'
        )
      } finally {
        restore()
      }
    })

  for (const change of ['close', 'reselect', 'account', 'unmount'] as const)
    it(`${change === 'account' ? 'issues no tag request' : 'still saves the tag'} after ${change} while scoring flush is pending`, async () => {
      const source = new DevelopmentScoringSource()
      await mount(source)
      await step(() => {
        props().onPitch?.('ball')
      })
      await settle()
      const document = source.store.games.get('g1')?.currentPlay
      expect(document).not.equals(null)
      const target = tagTargets(document!)[0]
      await step(() => {
        props().onTagSelect?.(target)
      })
      const editor =
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
      const panel = componentProps<{
        game: { handedOff: () => Promise<void> }
        client: TeamStationClient
      }>('ScoringPanel')
      let release!: () => void
      // The play's save not yet in its store's hands: the tag waits on that.
      panel.game.handedOff = async () => {
        await new Promise<void>(resolve => {
          release = resolve
        })
      }
      let calls = 0
      source.saveTag = async (_game, targetId, tag) => {
        calls++
        return { targetId, tag, revision: '1' }
      }
      const saving = editor
        .saveTag('great catch')
        .catch((error: unknown) => error)
      if (change === 'unmount') {
        await act(async () => {
          root?.unmount()
        })
        root = undefined
      } else if (change === 'account') {
        panel.client.token = 'changed-account-test-token'
      } else {
        await step(() => {
          editor.onClose()
        })
        if (change === 'reselect')
          await step(() => {
            props().onTagSelect?.(target)
          })
      }
      release()
      const result = await saving
      // The editor closes as the save starts: only another account stops it.
      expect(result).equals(undefined)
      expect(calls).equals(change === 'account' ? 0 : 1)
    })

  it('keeps a pitch description when a deferred batting-team roster change is the newest Undo action', async () => {
    const source = new DevelopmentScoringSource()
    const original = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    original.apply({ type: 'pitch', call: 'B' })
    const setup = setupOf(original.state)
    const defense = setup.sides.away.defense
    ;[defense.P, defense.SS] = [defense.SS, defense.P]
    original.apply({ type: 'lineup', kind: 'roster', setup, keepSlot: true })
    await original.flush()
    const target = original.eventTargets[0]
    await mount(source)
    expect(props().historyDetail?.primary).equals('Roster changed')
    await step(() => {
      props().onHistoryOpen?.()
    })
    expect(props().historyRows).has.length(1)
    expect(props().historyRows![0]).deep.includes({
      id: target.id,
      title: 'Ball',
      description: 'Ball'
    })
    expect(props().tagHistoryDetail).equals(undefined)
    await step(() => {
      props().onTagSelect?.(props().historyRows![0])
    })
    const editor =
      componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
    expect(editor.target.description).equals('Ball')
    await editor.saveTag('pitch label')
    expect(
      tagTargets(source.store.games.get('g1')!.currentPlay!)[0]
    ).deep.includes({ id: target.id, tag: 'pitch label' })
  })

  it('tags the visible resumed ball rather than the stored unfinished in-play pitch', async () => {
    const source = new DevelopmentScoringSource()
    const original = await source.open(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    original.apply({ type: 'pitch', call: 'B' })
    original.apply({
      type: 'ballInPlay',
      contact: 'swing',
      location: { x: 0, z: -30 },
      fielder: F.CF
    })
    await original.flush()
    const targets = original.eventTargets
    expect(targets).has.length(2)
    await mount(source)
    await step(() => {
      props().onHistoryOpen?.()
    })
    const visible = props().historyRows!
    expect(visible).has.length(1)
    expect(visible[0].id).equals(targets[0].id)
    expect(visible[0].title).equals('Ball')
    await step(() => {
      props().onTagSelect?.(visible[0])
    })
    await componentProps<Parameters<typeof EventTagEditor>[0]>(
      'EventTagEditor'
    ).saveTag('correct pitch')
    const stored = tagTargets(source.store.games.get('g1')!.currentPlay!)
    expect(stored[0]).deep.includes({ id: targets[0].id, tag: 'correct pitch' })
    expect(stored[1].tag).equals(null)
  })

  it('takes a tag sent to the server after one the phone queued, whose revision is its own', async () => {
    const source = new DevelopmentScoringSource()
    await mount(source)
    await step(() => {
      props().onPitch?.('ball')
    })
    await settle()
    const target = tagTargets(source.store.games.get('g1')!.currentPlay!)[0]
    const answers = [
      // Queued: the phone's revision, far longer than the server's.
      { tag: 'queued tag', revision: localTagRevision(Date.now() * 1000) },
      // Sent directly afterwards: the server's own short revision.
      { tag: 'sent tag', revision: '8' }
    ]
    source.saveTag = async (_game, targetId) => ({
      targetId,
      ...answers.shift()!
    })
    for (const tag of ['queued tag', 'sent tag']) {
      await step(() => {
        props().onTagSelect?.(target)
      })
      await act(async () => {
        await componentProps<Parameters<typeof EventTagEditor>[0]>(
          'EventTagEditor'
        ).saveTag(tag)
      })
    }
    await step(() => {
      props().onHistoryOpen?.()
    })
    expect(props().historyRows![0].tag).equals('sent tag')
  })

  for (const opening of ['before', 'after'] as const)
    it(`reconciles a dismissed save when history opens ${opening} acknowledgment`, async () => {
      const source = new DevelopmentScoringSource()
      await mount(source)
      await step(() => {
        props().onPitch?.('ball')
      })
      await settle()
      const target = tagTargets(source.store.games.get('g1')!.currentPlay!)[0]
      let finish!: () => void
      const save = source.saveTag.bind(source)
      source.saveTag = async (...args) => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return await save(...args)
      }
      await step(() => {
        props().onTagSelect?.(target)
      })
      const editor =
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
      let saving!: Promise<void>
      await act(async () => {
        saving = editor.saveTag('great pitch')
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      await step(() => {
        editor.onClose()
      })
      if (opening === 'before')
        await step(() => {
          props().onHistoryOpen?.()
        })
      await act(async () => {
        finish()
        await saving
      })
      expect(
        tagTargets(source.store.games.get('g1')!.currentPlay!)[0].tag
      ).equals('great pitch')
      expect(container?.textContent).not.includes('New tag')
      if (opening === 'after')
        await step(() => {
          props().onHistoryOpen?.()
        })
      expect(props().historyRows![0].tag).equals('great pitch')
      await step(() => {
        props().onTagSelect?.(props().historyRows![0])
      })
      expect(
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
          .target.tag
      ).equals('great pitch')
      expect(
        document.querySelector<HTMLInputElement>('[aria-label="New tag"]')!
          .value
      ).equals('great pitch')
      expect(document.body.textContent).includes('Remove tag')
    })

  for (const selection of ['after', 'pristine', 'empty', 'draft'] as const) {
    const input = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>('[aria-label="New tag"]')!
    const select = async (): Promise<void> => {
      await step(() => props().onTagSelect?.(props().historyRows!.at(-1)!))
      if (selection === 'empty' || selection === 'draft')
        await act(async () => {
          if (selection === 'empty') {
            Object.getOwnPropertyDescriptor(
              window.HTMLInputElement.prototype,
              'value'
            )!.set!.call(input(), 'discarded draft')
            input().dispatchEvent(new window.Event('input', { bubbles: true }))
          }
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          )!.set!.call(input(), selection === 'draft' ? 'my draft' : '')
          input().dispatchEvent(new window.Event('input', { bubbles: true }))
        })
    }
    const expected = (tag: string): string =>
      selection === 'draft' ? 'my draft' : selection === 'empty' ? '' : tag

    it(`refreshes open history after roster reload with ${selection} editor selection`, async () => {
      const development = new DevelopmentScoringSource()
      const source: ScoringSource = {
        persistent: true,
        open: development.open.bind(development),
        saveTag: development.saveTag.bind(development),
        tagChoices: development.tagChoices.bind(development)
      }
      await mount(source)
      await step(() => {
        props().onPitch?.('ball')
      })
      await settle()
      const game = componentProps<{ game: ScoringSession }>('ScoringPanel').game
      const target = game.eventTargets[0]
      await development.saveTag(game, target.id, 'peer roster tag', 'peer')
      const load = development.store.load.bind(development.store)
      let release!: () => void
      let reads = 0
      development.store.load = async (...args) => {
        const snapshot = structuredClone(await load(...args))
        if (++reads === 1)
          await new Promise<void>(resolve => {
            release = resolve
          })
        return snapshot
      }
      await step(() => {
        props().onMenu()
      })
      await step(() => {
        document
          .querySelector<HTMLElement>('[aria-label="Set Team Rosters"]')!
          .click()
      })
      await step(() => {
        componentProps<{ onClose: () => void }>('ScoringSheet').onClose()
      })
      await step(() => props().onHistoryOpen?.())
      expect(props().historyRows![0].tag).equals(null)
      if (selection !== 'after') await select()
      await act(async () => {
        release()
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      expect(game.eventTargets[0].tag).equals('peer roster tag')
      expect(props().historyRows![0]).deep.includes({
        id: target.id,
        tag: 'peer roster tag'
      })
      if (selection === 'after') await select()
      expect(
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
          .target.tag
      ).equals('peer roster tag')
      expect(input().value).equals(expected('peer roster tag'))
      expect(document.querySelector('[aria-label="Remove tag"]')).not.equals(
        null
      )
    })

    it(`refreshes completed terminal history with ${selection} editor selection`, async () => {
      const original = { ...scoringClock }
      let time = 0
      let serial = 0
      const timers = new Map<number, () => void>()
      scoringClock.now = () => time
      scoringClock.schedule = callback => {
        timers.set(++serial, callback)
        return serial
      }
      scoringClock.cancel = id => {
        timers.delete(id as number)
      }
      try {
        const source = new DevelopmentScoringSource()
        await mount(source)
        const outcome = props().ballInPlayControl as React.ReactElement<{
          onChoose: (value: string) => void
        }>
        await step(() => {
          outcome.props.onChoose('Single')
        })
        const fielder = players().find(
          player => player.playerId === 10 && player.team !== 'offense'
        )
        await step(() =>
          field().onFieldPlacement?.(placement(fielder?.id ?? ''))
        )
        await step(() =>
          field().onTrajectoryAccepted?.(
            25,
            field().interaction?.generation ?? 0
          )
        )
        await settle()
        const game = componentProps<{ game: ScoringSession }>(
          'ScoringPanel'
        ).game
        await act(async () => {
          await game.flush()
        })
        const target = game.eventTargets.at(-1)!
        const save = source.saveTag.bind(source)
        let finish!: () => void
        source.saveTag = async (...args) => {
          await new Promise<void>(resolve => {
            finish = resolve
          })
          return await save(...args)
        }
        await step(() => props().onTagSelect?.(target))
        const old =
          componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
        let saving!: Promise<void>
        await act(async () => {
          saving = old.saveTag('late terminal tag')
          await new Promise(resolve => setTimeout(resolve, 0))
        })
        await step(() => {
          old.onClose()
        })
        await act(async () => {
          time += 10000
          const due = [...timers.values()]
          timers.clear()
          for (const callback of due) callback()
        })
        await settle()
        await act(async () => {
          await game.flush()
        })
        await step(() => props().onHistoryOpen?.())
        const completed = props().historyRows!.at(-1)!
        expect(completed.completed).equals(true)
        expect(completed.id).not.equals(target.id)
        expect(completed.tag).equals(null)
        if (selection !== 'after') await select()
        await act(async () => {
          finish()
          await saving
        })
        expect(props().historyRows!.at(-1)).deep.includes({
          id: target.id,
          tag: 'late terminal tag',
          completed: true
        })
        if (selection === 'after') await select()
        expect(
          componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
            .target
        ).deep.includes({
          id: target.id,
          tag: 'late terminal tag',
          completed: true
        })
        expect(input().value).equals(expected('late terminal tag'))
        expect(document.querySelector('[aria-label="Remove tag"]')).not.equals(
          null
        )
      } finally {
        Object.assign(scoringClock, original)
      }
    })
  }

  for (const editing of [false, true])
    it(`updates a reopened pending tag editor while preserving ${editing ? 'new typing' : 'pristine input'}`, async () => {
      const source = new DevelopmentScoringSource()
      await mount(source)
      await step(() => {
        props().onPitch?.('ball')
      })
      await settle()
      const target = tagTargets(source.store.games.get('g1')!.currentPlay!)[0]
      let finish!: () => void
      const save = source.saveTag.bind(source)
      source.saveTag = async (...args) => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return await save(...args)
      }
      await step(() => {
        props().onTagSelect?.(target)
      })
      const old =
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
      let saving!: Promise<void>
      await act(async () => {
        saving = old.saveTag('great pitch')
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      await step(() => {
        old.onClose()
      })
      await step(() => {
        props().onHistoryOpen?.()
      })
      await step(() => {
        props().onTagSelect?.(props().historyRows![0])
      })
      if (editing)
        await act(async () => {
          const input = document.querySelector<HTMLInputElement>(
            '[aria-label="New tag"]'
          )!
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          )!.set!.call(input, 'my draft')
          input.dispatchEvent(new window.Event('input', { bubbles: true }))
        })
      await act(async () => {
        finish()
        await saving
      })
      expect(
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
          .target.tag
      ).equals('great pitch')
      expect(
        document.querySelector<HTMLInputElement>('[aria-label="New tag"]')!
          .value
      ).equals(editing ? 'my draft' : 'great pitch')
      expect(document.querySelector('[aria-label="Remove tag"]')).not.equals(
        null
      )
    })

  for (const order of ['response', 'commit'] as const)
    it(`retains authoritative tags after peer roster reload when A's ${order} is delayed`, async () => {
      const development = new DevelopmentScoringSource()
      const write = development.saveTag.bind(development)
      let finish!: () => void
      const source: ScoringSource = {
        persistent: true,
        open: development.open.bind(development),
        tagChoices: development.tagChoices.bind(development),
        saveTag: async (...args) => {
          const gate = async (): Promise<void> => {
            await new Promise<void>(resolve => {
              finish = resolve
            })
          }
          if (order === 'commit') await gate()
          const result = await write(...args)
          if (order === 'response') await gate()
          return result
        }
      }
      await mount(source)
      await step(() => {
        props().onPitch?.('ball')
      })
      await settle()
      const target = tagTargets(
        development.store.games.get('g1')!.currentPlay!
      )[0]
      const game = componentProps<{ game: ScoringSession }>('ScoringPanel').game
      await step(() => {
        props().onTagSelect?.(target)
      })
      const old =
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
      let saving!: Promise<void>
      await act(async () => {
        saving = old.saveTag('older label')
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      await step(() => {
        old.onClose()
      })
      await write(game, target.id, 'newer label', 'peer')
      await step(() => {
        props().onMenu()
      })
      await step(() => {
        document
          .querySelector<HTMLElement>('[aria-label="Set Team Rosters"]')!
          .click()
      })
      expect(game.eventTargets[0].tag).equals('newer label')
      await act(async () => {
        finish()
        await saving
      })
      const expected = order === 'commit' ? 'older label' : 'newer label'
      expect(game.eventTargets[0].tag).equals(expected)
      expect(
        tagTargets(development.store.games.get('g1')!.currentPlay!)[0].tag
      ).equals(expected)
    })

  for (const change of ['reload', 'account'] as const)
    it(`guards a tag refresh when ${change} changes during its authoritative read`, async () => {
      const development = new DevelopmentScoringSource()
      const write = development.saveTag.bind(development)
      let finish!: () => void
      const source: ScoringSource = {
        persistent: true,
        open: development.open.bind(development),
        tagChoices: development.tagChoices.bind(development),
        saveTag: async (...args) => {
          const result = await write(...args)
          await new Promise<void>(resolve => {
            finish = resolve
          })
          return result
        }
      }
      await mount(source)
      await step(() => {
        props().onPitch?.('ball')
      })
      await settle()
      const target = tagTargets(
        development.store.games.get('g1')!.currentPlay!
      )[0]
      const game = componentProps<{ game: ScoringSession }>('ScoringPanel').game
      await step(() => {
        props().onTagSelect?.(target)
      })
      const old =
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
      let saving!: Promise<unknown>
      await act(async () => {
        saving = old.saveTag('older label').catch((error: unknown) => error)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      await step(() => {
        old.onClose()
      })
      await write(game, target.id, 'newer label', 'peer')
      await act(async () => {
        await game.reload()
      })
      const load = development.store.load.bind(development.store)
      let finishRead!: () => void
      let reads = 0
      development.store.load = async (...args) => {
        const result = await load(...args)
        if (++reads === 1)
          await new Promise<void>(resolve => {
            finishRead = resolve
          })
        return result
      }
      await act(async () => {
        finish()
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      expect(reads).equals(1)
      if (change === 'reload')
        await act(async () => {
          await write(game, target.id, 'latest label', 'peer')
          await game.reload()
        })
      else
        componentProps<{ client: TeamStationClient }>(
          'ScoringPanel'
        ).client.token = 'SyntheticReplacementSession'
      let result: unknown
      await act(async () => {
        finishRead()
        result = await saving
      })
      if (change === 'reload') {
        expect(game.eventTargets[0].tag).equals('latest label')
        expect(reads).equals(3)
        expect(result).equals(undefined)
      } else {
        expect(game.eventTargets[0].tag).equals('newer label')
        expect(result).instanceOf(Error)
        expect((result as Error).message).includes('selection changed')
      }
    })

  for (const order of ['response', 'commit'] as const)
    it(`reconciles committed tags when A's ${order} follows B on the same target`, async () => {
      const source = new DevelopmentScoringSource()
      await mount(source)
      await step(() => {
        props().onPitch?.('ball')
      })
      await settle()
      const target = tagTargets(source.store.games.get('g1')!.currentPlay!)[0]
      const finish = new Map<string, () => void>()
      const save = source.saveTag.bind(source)
      source.saveTag = async (...args) => {
        const label = args[2]!
        const gate = async (): Promise<void> => {
          await new Promise<void>(resolve => {
            finish.set(label, resolve)
          })
        }
        if (order === 'commit' && label === 'older label') await gate()
        const result = await save(...args)
        if (order === 'response' || label === 'newer label') await gate()
        return result
      }
      await step(() => {
        props().onTagSelect?.(target)
      })
      const older =
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
      let oldSave!: Promise<unknown>
      await act(async () => {
        oldSave = older.saveTag('older label').catch((error: unknown) => error)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      await step(() => {
        older.onClose()
        props().onTagSelect?.(target)
      })
      const newer =
        componentProps<Parameters<typeof EventTagEditor>[0]>('EventTagEditor')
      let newSave!: Promise<void>
      await act(async () => {
        newSave = newer.saveTag('newer label')
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      await act(async () => {
        finish.get('newer label')!()
        await newSave
      })
      const game = componentProps<{
        game: { eventTargets: Array<typeof target> }
      }>('ScoringPanel').game
      expect(game.eventTargets[0].tag).equals('newer label')
      await act(async () => {
        finish.get('older label')!()
        await oldSave
      })
      const expected = order === 'commit' ? 'older label' : 'newer label'
      expect(game.eventTargets[0].tag).equals(expected)
      expect(
        tagTargets(source.store.games.get('g1')!.currentPlay!)[0].tag
      ).equals(expected)
    })

  it('resumes the correction countdown after history dismissal and tag save', async function () {
    const original = { ...scoringClock }
    let time = 0
    let serial = 0
    const timers = new Map<number, () => void>()
    scoringClock.now = () => time
    scoringClock.schedule = callback => {
      timers.set(++serial, callback)
      return serial
    }
    scoringClock.cancel = id => {
      timers.delete(id as number)
    }
    const advance = async (ms: number): Promise<void> => {
      await act(async () => {
        time += ms
        const due = [...timers.values()]
        timers.clear()
        for (const callback of due) callback()
      })
    }
    try {
      const source = new DevelopmentScoringSource()
      await mount(source)
      const outcome = props().ballInPlayControl as React.ReactElement<{
        onChoose: (outcome: string) => void
      }>
      await step(() => {
        outcome.props.onChoose('Single')
      })
      const fielder = players().find(
        player => player.playerId === 10 && player.team !== 'offense'
      )
      await step(() => field().onFieldPlacement?.(placement(fielder?.id ?? '')))
      await step(() =>
        field().onTrajectoryAccepted?.(25, field().interaction?.generation ?? 0)
      )
      await settle()
      const remaining = props().remainingMs
      expect(remaining).to.be.a('number')
      expect(timers.size).greaterThan(0)
      await step(() => props().onHistoryOpen?.())
      const detail = props().historyDetail?.primary
      if (detail != null) {
        expect(props().historyRows?.at(-1)?.description).includes(detail)
        expect(props().historyRows?.at(-1)?.display).deep.equals(
          props().historyDetail
        )
      }
      expect(timers.size).equals(0)
      await advance(10000)
      expect(props().remainingMs).equals(remaining)
      await step(() => props().onHistoryClose?.())
      expect(timers.size).greaterThan(0)
      await advance(250)
      expect(props().remainingMs).lessThan(remaining!)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      const current = source.store.games.get('g1')?.currentPlay
      expect(current).not.equals(null)
      const target = tagTargets(current!)[0]
      await step(() => props().onTagSelect?.(target))
      expect(timers.size).equals(0)
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="New tag"]'
      )!
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(input, 'quick release')
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
        document.querySelector<HTMLElement>('[aria-label="Save tag"]')!.click()
      })
      expect(document.querySelector('[aria-label="New tag"]')).equals(null)
      expect(timers.size).greaterThan(0)
      const resumed = props().remainingMs
      await advance(250)
      expect(props().remainingMs).lessThan(resumed!)
      await advance(10000)
      await step(() => {
        props().onPitch?.('ball')
      })
      await step(() => {
        props().onHistoryOpen?.()
      })
      const older = props().historyRows?.find(row => row.completed === true)
      expect(detail).to.be.a('string')
      expect(older?.description).includes(detail!)
      expect(older?.display?.primary).equals(detail)
      expect(props().historyRows?.at(-1)?.completed).not.equals(true)
      await step(() => {
        props().onHistoryClose?.()
      })
    } finally {
      await act(async () => {
        root?.unmount()
        root = undefined
      })
      Object.assign(scoringClock, original)
    }
  })

  it('counts pitches from the pitch control and ignores the play button', async function () {
    await mount()
    expect(props().summary).includes('0 balls')
    await step(() => {
      props().onPitch?.('ball')
    })
    expect(props().summary).includes('1 balls')
    await step(() => {
      props().onPitch?.('play')
    })
    expect(props().summary).includes('1 balls')
    await step(() => {
      props().onUndo?.()
    })
    expect(props().summary).includes('0 balls')
  })

  it('opens and closes the game menu, and records camera gestures', async function () {
    await mount()
    await step(() => {
      props().onMenu?.()
    })
    await step(() => {
      props().onMenu?.()
    })
    await step(() => props().onCameraGesture?.(true))
    await step(() => props().onCameraGesture?.(false))
    expect(props().canPitch).equals(true)
  })

  it('switches a switch hitter by placing the batter on the other side', async function () {
    await mount()
    const selectable = field().selectableIds ?? []
    for (const id of selectable)
      await step(() => field().onPlayerPlacement?.(id, { x: 3, z: 0 }))
    await step(() => field().onPlayerPlacement?.('nobody', { x: 3, z: 0 }))
    await step(() => props().onDismissHint?.())
    expect(props().accessibilitySummary).includes('Batter')
  })

  it('plays a ball to an empty position with a nameless stand-in, then shows the plate again (U14)', async function () {
    const initial = scoringSession(gameFixture)
    initial.liveData.boxscore.teams.home.defense.SS = null
    const game = freshGame(
      'g1',
      initial.gameData.teams,
      setupOf(initial),
      undefined,
      BASEBALL_GAME_RULES
    )
    const live = ScoringSession.start(memoryStore(), 'g1', game, {
      requireCurrentSetup: true
    })
    await mount({ open: async () => live })
    // A pitcher is all scoring waits for.
    expect(props().instruction).equals(undefined)
    expect(props().canPitch).equals(true)
    const plate = ():
      | (Rendered & {
          emptyPosition?: boolean
          displayName?: string
          standIn?: string
        })
      | undefined => players().find(player => player.id === 'empty-SS')
    expect(plate()).includes({ emptyPosition: true, displayName: 'SS' })
    const outcome = props().ballInPlayControl as React.ReactElement<{
      onChoose: (outcome: string, contact?: string) => void
    }>
    await step(() => {
      outcome.props.onChoose('Ball Caught')
    })
    // The empty position takes the ball while the play is open.
    expect(field().interaction?.selectableIds).includes('empty-SS')
    await step(() => field().onFieldPlacement?.(placement('empty-SS')))
    const standIn = plate()!
    expect(standIn.emptyPosition).not.equals(true)
    expect(standIn.standIn).equals('SS')
    expect(standIn.displayName).equals('')
    expect(players().filter(player => player.id === 'empty-SS')).has.length(1)
    await step(() => field().onTrajectoryAccepted?.(60, 0))
    await settle()
    const caught = live.state.liveData.plays.allPlays.find(
      play => play.hitData?.position === 'SS'
    )!
    expect(caught.hitData?.fielder).equals(undefined)
    expect(caught.runners.at(-1)!.credits).deep.equals([
      { credit: 'f_putout', position: 'SS' }
    ])
    await step(() => props().onFinish?.())
    await settle()
    await live.flush()
    expect(live.state.pending).equals(null)
    expect(plate()).includes({ emptyPosition: true, displayName: 'SS' })
    expect(plate()?.standIn).equals(undefined)
  })

  it('scores an error from outcome to fielder, trajectory and defender', async function () {
    await mount()
    const outcome = props().ballInPlayControl as React.ReactElement<{
      onActive: (active: boolean) => void
      onChoose: (outcome: string, contact?: string) => void
    }>
    await step(() => {
      outcome.props.onActive(true)
    })
    await step(() => {
      outcome.props.onActive(false)
    })
    await step(() => {
      outcome.props.onChoose('Error')
    })
    expect(props().instruction).not.equals(undefined)

    const fielder = players().find(
      player => player.playerId === 10 && player.team !== 'offense'
    )
    expect(fielder, 'shortstop on the field').not.equals(undefined)
    await step(() => field().onLandingPreview?.({ x: 0, z: -30 }))
    await step(() => field().onFieldPlacement?.(placement(fielder?.id ?? '')))
    await step(() => field().onTrajectoryAccepted?.(25, 0))
    expect(props().instructionDetail ?? '').not.includes('°')

    await settle()
    expect(props().onFinish, 'the defender can be confirmed').to.be.a(
      'function'
    )
    // Confirming the defender dispatches through the screen's runner wrapper.
    await step(() => props().onFinish?.())
    await settle()

    const runner = players().find(player => player.team === 'runner')
    if (runner != null) {
      const verdict = field().runnerSafeError?.(runner.id, 2)
      expect(verdict === undefined || typeof verdict === 'string').equals(true)
      await step(() => field().onRunnerDrag?.(null))
      await step(() => field().onRunnerDrop?.(runner.id, 2, 'safe', 99))
    }
    expect(field().runnerSafeError?.('nobody', 2)).equals('Runner unavailable')
    await step(() => field().onGestureActive?.(true))
    await step(() => field().onGestureActive?.(false))
    await step(() => props().onFinish?.())
    await settle()
    for (let undo = 0; undo < 8; undo++)
      await step(() => {
        props().onUndo?.()
      })
    expect(props().accessibilitySummary).includes('0 outs')
  })

  it("sends the launch angle as the scorer's only when he moved it", async function () {
    const source = new DevelopmentScoringSource()
    await mount(source)
    const outcome = props().ballInPlayControl as React.ReactElement<{
      onChoose: (outcome: string, contact?: string) => void
    }>
    const shortstop = players().find(
      player => player.playerId === 10 && player.team !== 'offense'
    )
    /** The launch angle on the stored ball in play, if it has one. */
    const storedAngle = async (): Promise<unknown> => {
      await settle()
      const stored = source.store.games.get(String(gameFixture.id))
      const play = stored?.currentPlay ?? stored?.plays.at(-1)
      const events = (play?.playEvents ?? []) as Array<{
        details: { isInPlay?: boolean }
        hitData?: { launchAngle?: number }
      }>
      const hit = events.find(event => event.details.isInPlay === true)
      expect(hit, 'the ball in play is stored').not.equals(undefined)
      return hit?.hitData?.launchAngle
    }
    const generation = (): number => field().interaction?.generation ?? 0
    const accept = async (
      angle: number,
      dragged?: boolean
    ): Promise<unknown> => {
      await step(() => {
        outcome.props.onChoose('Single')
      })
      await step(() =>
        field().onFieldPlacement?.({
          ...placement(shortstop?.id ?? ''),
          generation: generation()
        })
      )
      await step(() =>
        field().onTrajectoryAccepted?.(angle, generation(), dragged)
      )
      const stored = await storedAngle()
      for (let undo = 0; undo < 8; undo++)
        await step(() => {
          props().onUndo?.()
        })
      return stored
    }
    // A tap on the untouched 45°, and the keyboard's Enter on it: no angle.
    expect(await accept(45, false)).equals(undefined)
    expect(await accept(45)).equals(undefined)
    // A drag that turned it, even back to 45°, and the keyboard's arrows
    // moving it off 45° then Enter or a tap: the scorer's own.
    expect(await accept(45, true)).equals(45)
    expect(await accept(30)).equals(30)
    expect(await accept(30, false)).equals(30)
  })

  it('offers the more menu and a runner draft that can be cancelled', async function () {
    await mount()
    const more = props().moreControl as React.ReactElement<{
      onActive: (active: boolean) => void
      onChoose: (input: unknown) => void
    }>
    await step(() => {
      more.props.onActive(true)
    })
    await step(() => {
      more.props.onActive(false)
    })
    await step(() => {
      more.props.onChoose({ action: 'Place a Runner (Tiebreaker)' })
    })
    await step(() => {
      more.props.onChoose({ action: 'Hit by Pitch' })
    })
    expect(props().summary).to.be.a('string')
  })
  it('never offers a Baseball game a team that pitches to itself', async function () {
    await mount()
    const pitcher = field().players.find(player => player.label === 'P')!
    await step(() => field().onPlayerTap?.(pitcher.id))
    expect(document.querySelector('[aria-label^="Assign P "]')).not.equals(null)
    expect(
      document.querySelector('[aria-label^="Team pitches to itself"]')
    ).equals(null)
  })
  it('puts the team at P from the field, shows it chosen, and gives P back to a player', async function () {
    const session = scoringSession(gameFixture)
    const softball = freshGame(
      session.gamePk,
      session.gameData.teams,
      setupOf(session),
      undefined,
      softballGame({ homeRunLimit: 1, fielders: 9 })
    )
    const live = ScoringSession.start(memoryStore(), 'g1', softball)
    await mount({ open: async () => live })
    const pitcher = (): number | null | undefined =>
      live.state.liveData.boxscore.teams.home.defense.P
    const before = pitcher()!
    const card =
      '[aria-label^="Team pitches to itself"]:not([aria-hidden="true"] *)'
    const click = async (selector: string): Promise<void> => {
      await step(() => {
        document.querySelector<HTMLElement>(selector)!.click()
      })
      await untilGone('Defensive roster')
    }
    const tapOn = async (label: string): Promise<void> => {
      const shown = field().players.find(player => player.label === label)!
      await step(() => field().onPlayerTap?.(shown.id))
    }
    await tapOn('C')
    expect(document.querySelector(card)).equals(null)
    await step(() => {
      document.querySelector<HTMLElement>('[aria-label="Cancel"]')!.click()
    })
    await untilGone('Defensive roster')
    await tapOn('P')
    await click(card)
    expect(pitcher()).equals(SELF_PITCH_ID)
    expect(props().canPitch).equals(true)
    expect(props().accessibilitySummary).includes('Pitcher Team')
    // The square on the field opens the sheet again, the card chosen.
    await tapOn('P')
    expect(document.querySelector(card)!.getAttribute('aria-selected')).equals(
      'true'
    )
    const length = live.actions.length
    await click(card)
    expect(live.actions).has.length(length)
    await tapOn('P')
    await click(
      `[aria-label^="Assign P "][aria-label*="${
        session.gameData.players[before].jersey
      } "]`
    )
    expect(pitcher()).equals(before)
    expect(props().accessibilitySummary).not.includes('Pitcher Team')
  })
  it('assigns current defense from the field, reuses placeholder quantity and dismisses complete warnings', async function () {
    const session = scoringSession(gameFixture)
    const home = session.liveData.boxscore.teams.home
    home.players = home.players.slice(0, 8)
    home.battingOrder = [...home.players]
    for (const slot of POSITIONS) home.defense[slot] = null
    const prepared = freshGame(
      session.gamePk,
      session.gameData.teams,
      setupOf(session),
      undefined,
      BASEBALL_GAME_RULES
    )
    await mount({
      open: async () => ScoringSession.start(memoryStore(), 'g1', prepared)
    })
    expect(props().canPitch).equals(false)
    expect(
      field().players.filter(player => player.emptyPosition === true)
    ).has.length(9)
    await step(() => field().onPlayerTap?.('empty-P'))
    expect(document.body.textContent).includes('Create Player')
    const click = async (label: string): Promise<void> => {
      await step(() => {
        document
          .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
          .item(document.querySelectorAll(`[aria-label="${label}"]`).length - 1)
          .click()
      })
    }
    await click('Create Player')
    await click('Create Placeholder Player')
    await click('Player count 2')
    await click('Create')
    expect(document.querySelectorAll('[aria-label^="Assign P "]')).has.length(
      10
    )
    expect(document.querySelector('[aria-label="Create Player"]')).not.equals(
      null
    )
    expect(props().canPitch).equals(false)
    await click('Assign P #1 Player 1')
    // Only a pitcher is needed: the rest stay empty plates to fill.
    expect(props().instruction).equals(undefined)
    expect(props().canPitch).equals(true)
    expect(
      field().players.filter(player => player.emptyPosition === true)
    ).has.length(8)
    const pitcher = field().players.find(player => player.label === 'P')!
    await step(() => field().onPlayerTap?.(pitcher.id))
    expect(document.querySelector('[aria-label="Create Player"]')).not.equals(
      null
    )
    await click('Cancel')
    for (const [index, slot] of POSITIONS.entries()) {
      if (slot === 'P') continue
      await step(() => field().onPlayerTap?.(`empty-${slot}`))
      await click(
        index < 8
          ? `Assign ${slot} #${index + 1} Player ${index + 1}`
          : `Assign ${slot} HAWKS A`
      )
    }
    expect(props().instruction).equals(undefined)
    expect(props().canPitch).equals(true)
  })
  for (const [cover, title] of [
    [
      'runner error reuse',
      'holds the walk-up songs notice until the runner error choice closes'
    ],
    [
      'hidden scorer',
      'holds the walk-up songs notice while the scorer is retained behind Settings'
    ],
    [
      'defensive roster',
      'holds the walk-up songs notice while the defensive roster is open'
    ],
    [
      'tag history',
      'holds the walk-up songs notice while the tag history is open'
    ],
    [
      'tiebreaker setup',
      'holds the walk-up songs notice while the tiebreaker setup is open'
    ],
    [
      'tiebreaker runner',
      'holds the walk-up songs notice while the tiebreaker runner roster is open'
    ],
    [
      'scorer change',
      'shows the walk-up songs notice once a new scorer’s panel replaces one with a sheet up'
    ]
  ] as const)
    it(
      title,
      steadily(async function (this: Mocha.Context) {
        // Each case waits out the notice's settle twice; on a loaded machine
        // that is slow, not wrong. On a steady clock, so that the notice cannot
        // come up between two of the case's own presses.
        this.timeout(30000)
        const session = scoringSession(gameFixture)
        if (cover !== 'runner error reuse')
          for (const slot of POSITIONS)
            session.liveData.boxscore.teams.home.defense[slot] = null
        const prepared = freshGame(
          session.gamePk,
          session.gameData.teams,
          setupOf(session),
          undefined,
          BASEBALL_GAME_RULES
        )
        const phone: WalkUpMusic = {
          ...webMusic,
          available: true,
          djSupported: true,
          prepareOffline: async ids => ({
            authorized: true,
            subscribed: true,
            syncLibrary: true,
            songs: ids.map(providerId => ({ providerId, state: 'pending' }))
          })
        }
        const live = ScoringSession.start(
          memoryStore(),
          'g1',
          cover === 'runner error reuse' ? session : prepared
        )
        if (cover === 'runner error reuse') {
          live.apply({
            type: 'gameFlow',
            kind: 'placeRunner',
            runner: 2,
            base: '1B'
          })
          live.apply({ type: 'pitch', call: 'B' })
          expect(
            live.apply({
              type: 'runnerMovement',
              runner: 2,
              to: '2B',
              reason: 'Throwing Error',
              error: session.liveData.linescore.defense.P!.id,
              fielders: [session.liveData.linescore.defense.P!.id]
            }).problems
          ).deep.equals([])
        }
        // The tag history needs a source that saves tags, and a pitch to show.
        const tagging = new DevelopmentScoringSource()
        if (cover === 'tag history') {
          const game = await tagging.open(
            gameFixture,
            scoringRoster(1),
            scoringRoster(10)
          )
          game.apply({ type: 'pitch', call: 'B' })
          await game.flush()
        }
        const rerender = await mount(
          cover === 'tag history' ||
            cover === 'tiebreaker setup' ||
            cover === 'tiebreaker runner'
            ? tagging
            : {
                open: async () => live
              },
          {
            [gameFixture.awayTeamId]: [
              asRosterEntry({
                userId: userIdOfGumbo(1),
                gumboId: 1,
                shortName: 'Mike T',
                jersey: '7',
                positions: [],
                isPlayer: true,
                role: 'member',
                section: 'player',
                staffRoles: [],
                inheritedFrom: null,
                walkUpSong: {
                  provider: 'appleMusic',
                  providerId: '111',
                  isrc: null,
                  title: 'Centerfield',
                  artist: 'Band',
                  album: null,
                  artworkUrl: null,
                  durationMs: 90000,
                  startMs: 10000,
                  endMs: 25000
                }
              }),
              ...scoringRoster(1).slice(1)
            ],
            [gameFixture.homeTeamId]: scoringRoster(10)
          },
          {
            music: phone,
            readiness: {
              read: async () => ({ onboarded: true, promptShown: false }),
              write: async () => undefined
            }
          }
        )
        const notice = 'Some walk-up songs still need to be downloaded.'
        const settle = async (): Promise<void> => {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 700))
          })
        }
        // The sheet before it leaves the page first.
        const says = async (words: string): Promise<void> => {
          const there = (): boolean =>
            document.body.textContent?.includes(words) === true
          for (let turn = 0; turn < 20 && !there(); turn++) await pass(16)
          expect(document.body.textContent, props().instruction).includes(words)
        }
        const press = async (label: string): Promise<void> => {
          await step(() => {
            document
              .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
              .item(
                document.querySelectorAll(`[aria-label="${label}"]`).length - 1
              )
              .click()
          })
        }
        if (cover === 'runner error reuse') {
          await step(() =>
            field().onRunnerDrop?.(
              'offense-2',
              3,
              'safe',
              field().interaction!.generation
            )
          )
          await press('Throwing Error')
          const pitcher = players().find(
            player =>
              player.playerId === session.liveData.linescore.defense.P!.id &&
              player.team === 'defense'
          )!
          await step(() =>
            field().onFieldPlacement?.({
              ...placement(pitcher.id),
              generation: field().interaction!.generation
            })
          )
          await says('Was this the same error?')
          await settle()
          expect(document.body.textContent).not.includes(notice)
          await press('Cancel')
          await settle()
          expect(document.body.textContent).includes(notice)
          return
        }
        if (cover === 'hidden scorer') {
          await rerender({ active: false })
          await settle()
          expect(document.body.textContent).not.includes(notice)
          await rerender({ active: true })
          await settle()
          expect(document.body.textContent).includes(notice)
          expect(field().presentationPaused).equals(true)
          return
        }
        if (cover === 'tiebreaker setup' || cover === 'tiebreaker runner') {
          await press('More')
          await press('Place a Runner (Tiebreaker)')
          expect(document.body.textContent).includes('Place runner on base')
        }
        if (cover === 'tiebreaker runner') {
          // The bases on the field are no Modal; the runner roster is.
          await press('Place runner on base')
          await step(() =>
            field().onBaseProjection?.({
              width: 390,
              height: 844,
              bases: [
                { x: 195, y: 580 },
                { x: 280, y: 450 },
                { x: 195, y: 360 },
                { x: 110, y: 450 }
              ]
            })
          )
          await press('Place runner on 2B')
          await says('Select Runner for 2B')
        } else if (cover === 'tiebreaker setup') {
          // Opened above.
        } else if (cover !== 'tag history') {
          await step(() => field().onPlayerTap?.('empty-P'))
          expect(document.body.textContent).includes('Create Player')
        } else {
          expect(props().onHistoryOpen).not.equals(undefined)
          await step(() => props().onHistoryOpen?.())
        }
        await settle()
        expect(document.body.textContent).not.includes(notice)
        if (
          cover === 'defensive roster' ||
          cover === 'tiebreaker setup' ||
          cover === 'tiebreaker runner'
        ) {
          await press('Cancel')
        } else if (cover === 'scorer change') {
          // A new scorer is a new panel: the old one goes with its sheet up.
          await rerender({ userId: userIdOfGumbo(22) })
          expect(document.body.textContent).not.includes('Create Player')
        } else {
          await step(() => props().onHistoryClose?.())
        }
        await settle()
        expect(document.body.textContent).includes(notice)
        // A replay waits under the notice, as the clock does.
        expect(field().presentationPaused).equals(true)
      })
    )
  for (const persistent of [false, true])
    it(`creates named and placeholder bench players through the same picker and persists them (${persistent})`, async function () {
      const initial = scoringSession(gameFixture)
      initial.liveData.boxscore.teams.home.defense.P = null
      const store = memoryStore()
      const live = persistent
        ? await ScoringSession.open(
            store,
            'g1',
            {
              gamePk: 'g1',
              teams: initial.gameData.teams,
              setup: setupOf(initial),
              rules: BASEBALL_GAME_RULES
            },
            { requireCurrentSetup: true }
          )
        : ScoringSession.start(store, 'g1', initial, {
            requireCurrentSetup: true
          })
      await mount({ persistent, open: async () => live })
      const click = async (label: string): Promise<void> => {
        await step(() => {
          document
            .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
            .item(
              document.querySelectorAll(`[aria-label="${label}"]`).length - 1
            )
            .click()
        })
      }
      const input = async (label: string, value: string): Promise<void> => {
        await step(() => {
          const node = document.querySelector(`[aria-label="${label}"]`)!
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          )!.set!.call(node, value)
          node.dispatchEvent(new window.Event('input', { bubbles: true }))
        })
      }
      await step(() => field().onPlayerTap?.('empty-P'))
      await click('Create Player')
      await input('First Name', 'Mookie')
      await input('Last Name', 'Betts')
      await input('Jersey Number', '0')
      await click('Save and Create Another Player')
      await input('First Name', 'Mike')
      await input('Last Name', 'Trout')
      await click('Create Player')
      expect(document.body.textContent).includes('Assign pitcher')
      expect(document.body.textContent).includes('Mookie B #0')
      expect(document.body.textContent).includes('Mike T')
      // The form closes once the player is made, after its last read.
      await untilGone('First Name')
      await click('Create Player')
      await click('Create Placeholder Player')
      await click('Player count 2')
      await click('Create')
      expect(document.body.textContent).includes('HAWKS A')
      await untilGone('First Name')
      expect(live.state.liveData.boxscore.teams.home.players).has.length(13)
      expect(live.state.liveData.boxscore.teams.home.battingOrder).deep.equals(
        initial.liveData.boxscore.teams.home.battingOrder
      )
      expect(live.state.liveData.boxscore.teams.home.defense).deep.equals(
        initial.liveData.boxscore.teams.home.defense
      )
      await live.flush()
      const reopened = await ScoringSession.open(store, 'g1', {
        gamePk: 'g1',
        teams: initial.gameData.teams,
        setup: setupOf(initial),
        rules: BASEBALL_GAME_RULES
      })
      expect(reopened.state.liveData.boxscore.teams.home.players).has.length(13)
      expect(
        Object.values(reopened.state.gameData.players).some(
          player => player.fullName === 'Mookie B' && player.jersey === '0'
        )
      ).equals(true)
      await click('Assign P #0 Mookie B')
      expect(props().canPitch).equals(true)
      await step(() =>
        field().onPlayerTap?.(
          field().players.find(player => player.label === 'P')!.id
        )
      )
      await click('Assign P #2 Player 2')
      expect(live.state.liveData.boxscore.teams.home.defense.C).equals(null)
      await step(() => {
        props().onUndo?.()
      })
      expect(live.state.liveData.boxscore.teams.home.defense.C).equals(
        initial.liveData.boxscore.teams.home.defense.C
      )
      await step(() => {
        props().onUndo?.()
      })
      await step(() => {
        props().onUndo?.()
      })
      expect(live.state.liveData.boxscore.teams.home.players).has.length(11)
    })

  it('creates a player at once with the game unreachable, reading nothing (U38)', async function () {
    const initial = scoringSession(gameFixture)
    const store = memoryStore()
    const load = store.load
    let fail = false
    let reads = 0
    store.load = async id => {
      reads++
      if (fail) throw new Error('Offline')
      return await load(id)
    }
    const live = await ScoringSession.open(store, 'g1', {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    })
    await mount({ persistent: true, open: async () => live })
    fail = true
    await step(() =>
      field().onPlayerTap?.(
        field().players.find(player => player.label === 'P')!.id
      )
    )
    // The sheet is over the game as the screen holds it; the read behind it
    // failed and says nothing.
    expect(
      document.querySelector('[aria-label="Defensive roster"]')
    ).not.equals(null)
    await step(() => {
      document
        .querySelectorAll<HTMLElement>('[aria-label="Create Player"]')
        .item(
          document.querySelectorAll('[aria-label="Create Player"]').length - 1
        )
        .click()
    })
    await step(() => {
      const node = document.querySelector('[aria-label="First Name"]')!
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(node, 'Mookie')
      node.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    const before = reads
    await step(() => {
      document
        .querySelectorAll<HTMLElement>('[aria-label="Create Player"]')
        .item(
          document.querySelectorAll('[aria-label="Create Player"]').length - 1
        )
        .click()
    })
    expect(reads).equals(before)
    expect(document.body.textContent).not.includes(
      'Unable to create the player. Please try again.'
    )
    expect(live.state.liveData.boxscore.teams.home.players).has.length(10)
    // The form closes once the player is made.
    await untilGone('First Name')
  })

  it('keeps a completed game out of defensive setup', async function () {
    const initial = scoringSession(gameFixture)
    const live = ScoringSession.start(memoryStore(), 'g1', initial)
    expect(
      live.apply({ type: 'gameFlow', kind: 'endGame' }).problems
    ).deep.equals([])
    await mount({ open: async () => live })
    const pitcher = field().players.find(player => player.label === 'P')!
    expect(field().tapIds).not.includes(pitcher.id)
    await step(() => field().onPlayerTap?.(pitcher.id))
    expect(document.querySelector('[aria-label="Defensive roster"]')).equals(
      null
    )
    expect(document.body.textContent).includes('Game over')
    expect(props().setupToast).equals(undefined)
    expect(live.state.liveData.boxscore.teams.home.players).has.length(9)
  })

  for (const change of ['half', 'active', 'read-only', 'final'] as const)
    it(`closes player creation when its background read finds a peer made the game ${change}`, async function () {
      const initial = scoringSession(gameFixture)
      const context = {
        gamePk: 'g1',
        teams: initial.gameData.teams,
        setup: setupOf(initial),
        rules: BASEBALL_GAME_RULES
      }
      const store = memoryStore()
      const live = await ScoringSession.open(store, 'g1', context)
      const peer = await ScoringSession.open(store, 'g1', context)
      await mount({ persistent: true, open: async () => live })
      if (change === 'read-only')
        Object.defineProperty(live, 'readOnly', { get: () => true })
      else {
        expect(
          peer.apply(
            change === 'half'
              ? { type: 'gameFlow', kind: 'endHalf' }
              : change === 'final'
                ? { type: 'gameFlow', kind: 'endGame' }
                : {
                    type: 'ballInPlay',
                    contact: 'swing',
                    fielder: initial.liveData.boxscore.teams.home.defense.SS!,
                    location: { x: 0, z: -30 }
                  }
          ).problems
        ).deep.equals([])
        await peer.flush()
      }
      await step(() =>
        field().onPlayerTap?.(
          field().players.find(player => player.label === 'P')!.id
        )
      )
      expect(live.state.liveData.boxscore.teams.home.players).has.length(9)
      expect(live.state.liveData.boxscore.teams.away.players).has.length(9)
      // The sheet closes once its background read has answered.
      await untilGone('Defensive roster')
    })

  it('shows zero and partial current batting warnings with accurate routes, acceptance and guards', async function () {
    const session = scoringSession(gameFixture)
    session.liveData.boxscore.teams.away.battingOrder = []
    const prepared = freshGame(
      session.gamePk,
      session.gameData.teams,
      setupOf(session),
      undefined,
      BASEBALL_GAME_RULES
    )
    await mount({
      open: async () => ScoringSession.start(memoryStore(), 'g1', prepared)
    })
    expect(props().canPitch).equals(false)
    expect(field().scoreboard?.batter.firstName).equals('')
    await step(() => {
      props().onPitch('ball')
    })
    expect(props().summary).includes('0 balls')
    expect(props().instruction).equals('Insufficient batting lineup.')
    expect(props().setupToast?.message).equals('No players in lineup')
    expect(props().setupToast?.onAcceptLineup).equals(undefined)
    await step(() => props().setupToast?.onSetLineup?.())
    expect(
      document.querySelector('[aria-label="Away Team"][aria-selected="true"]')
    ).not.equals(null)
    await step(() => {
      document
        .querySelector<HTMLElement>('[aria-label="Add Player 1 to Lineup"]')!
        .click()
    })
    await step(() => {
      document
        .querySelector<HTMLElement>('[aria-label="Save Rosters"]')!
        .click()
    })
    expect(props().setupToast?.message).equals('Only one player in lineup')
    expect(props().canPitch).equals(false)
    await step(() => props().setupToast?.onAcceptLineup?.())
    expect(props().instruction).equals(undefined)
    expect(props().canPitch).equals(true)
    await step(() => {
      props().onPitch('ball')
    })
    expect(props().summary).includes('1 balls')
  })
})

describe('prior-play runner field corrections and scoring sheet', () => {
  it('keeps a runner on second after a single and the actual Done countdown', async () => {
    const originalClock = { ...scoringClock }
    let time = 0
    let serial = 0
    const timers = new Map<number, () => void>()
    scoringClock.now = () => time
    scoringClock.schedule = callback => {
      timers.set(++serial, callback)
      return serial
    }
    scoringClock.cancel = id => {
      timers.delete(id as number)
    }
    try {
      const { session } = priorRunnerFixture('second')
      expect(session.sync([])).deep.equals([])
      await mount(
        { persistent: false, open: async () => session },
        { away: priorRunnerRoster('away'), home: priorRunnerRoster('home') }
      )
      for (const hit of ['Double', 'Single']) {
        const outcome = props().ballInPlayControl as React.ReactElement<{
          onChoose: (outcome: string) => void
        }>
        await step(() => {
          outcome.props.onChoose(hit)
        })
        const fielder = players().find(player => player.playerId === 207)!
        await step(() => field().onFieldPlacement?.(placement(fielder.id)))
        await step(() =>
          field().onTrajectoryAccepted?.(25, field().interaction!.generation)
        )
        await settle()
        expect(props().remainingMs).to.be.a('number')
        await step(() => {
          time += 10000
          const due = [...timers.values()]
          timers.clear()
          for (const callback of due) callback()
        })
      }
      expect(baseIds(session.state)).deep.equals([101, null, 100])
      expect(field().interaction!.retreatIds).includes('offense-100')
      await step(() => field().onGestureActive?.(true))
      await step(() =>
        field().onRunnerDrop?.(
          'offense-100',
          2,
          'safe',
          field().interaction!.generation
        )
      )
      await step(() => field().onGestureActive?.(false))
      expect(baseIds(session.state)).deep.equals([101, 100, null])
      expect(document.body.textContent).includes(
        'Runner did not advance on prior play. Sent back to 2nd.'
      )
    } finally {
      Object.assign(scoringClock, originalClock)
    }
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    HTMLCanvasElement.prototype.getContext = getContext
    container?.remove()
    container = undefined
  })
  const drop = async (to: number): Promise<void> => {
    await step(() =>
      field().onRunnerDrop?.(
        'offense-100',
        to,
        'safe',
        field().interaction!.generation
      )
    )
  }
  const click = async (label: string): Promise<void> => {
    await step(() => {
      document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
    })
  }
  it('leaves a runner called safe at home off the field, with no drag back', async () => {
    const { session } = priorRunnerFixture('home')
    await mount(
      { persistent: false, open: async () => session },
      { away: priorRunnerRoster('away'), home: priorRunnerRoster('home') }
    )
    expect(session.state.liveData.linescore.teams.away.runs).equals(1)
    expect(baseIds(session.state)).deep.equals([101, null, null])
    expect(
      players().some(
        player => player.playerId === 100 && player.team === 'runner'
      )
    ).equals(false)
    expect(field().interaction!.retreatIds ?? []).not.includes('offense-100')
  })
  it('leaves a runner dragged home and called safe off the field, through the next pitch (U22)', async () => {
    const { session } = priorRunnerFixture('occupied')
    for (const action of [
      { type: 'ballInPlay', contact: 'swing', fielder: 207 },
      { type: 'result', eventType: 'single' },
      { type: 'runnerMovement', runner: 100, to: 'home' },
      { type: 'gameFlow', kind: 'closePlay' }
    ] as ScoringAction[])
      expect(session.apply(action).problems).deep.equals([])
    await mount(
      { persistent: false, open: async () => session },
      { away: priorRunnerRoster('away'), home: priorRunnerRoster('home') }
    )
    const gone = (): void => {
      expect(session.state.liveData.linescore.teams.away.runs).equals(1)
      expect(
        players().some(
          player => player.playerId === 100 && player.team === 'runner'
        )
      ).equals(false)
      expect(field().interaction?.retreatIds ?? []).not.includes('offense-100')
    }
    gone()
    await step(() => {
      props().onPitch('ball')
    })
    expect(props().summary).includes('1 balls')
    gone()
  })
  for (const [scenario, to] of [
    ['first', 1],
    ['second', 2]
  ] as const)
    it(`returns the closed ${scenario} runner and displays the notice`, async () => {
      const { session } = priorRunnerFixture(scenario)
      await mount(
        { persistent: false, open: async () => session },
        { away: priorRunnerRoster('away'), home: priorRunnerRoster('home') }
      )
      expect(field().interaction!.retreatIds).includes('offense-100')
      expect(field().runnerSafeError?.('offense-100', to)).equals(undefined)
      const beforeDrag = field().players
      await step(() => field().onGestureActive?.(true))
      expect(field().players).equals(beforeDrag)
      await drop(to)
      await step(() => field().onGestureActive?.(false))
      expect(baseIds(session.state)[to - 1]).equals(100)
      expect(document.body.textContent).includes(
        `Runner did not advance on prior play. Sent back to ${['', '1st', '2nd', '3rd'][to]}.`
      )
      expect(
        document.querySelector('[aria-label="Yes, send back runner"]')
      ).equals(null)
      await step(() => {
        document.querySelector<HTMLElement>('[role="alert"]')!.click()
      })
      expect(document.body.textContent).not.includes('Runner did not advance')
    })
  it('cancels without changing the game, then confirms with the same pitches and times', async () => {
    const { session } = priorRunnerFixture('pitched')
    await mount(
      { persistent: false, open: async () => session },
      { away: priorRunnerRoster('away'), home: priorRunnerRoster('home') }
    )
    const original = JSON.stringify(session.picture().current)
    const log = JSON.stringify(session.actions)
    await step(() => field().onGestureActive?.(true))
    await drop(1)
    await step(() => field().onGestureActive?.(false))
    expect(JSON.stringify(session.actions)).equals(log)
    expect(document.querySelector('[role="heading"]')?.textContent).equals(
      'Pitch events have occurred since the runner advanced. Are you sure you want to send back the runner from the prior play?'
    )
    await click('Cancel')
    expect(JSON.stringify(session.picture().current)).equals(original)
    await drop(1)
    await click('Yes, send back runner')
    expect(baseIds(session.state)[0]).equals(100)
    const before = JSON.parse(original)
    expect(session.picture().current!.playEvents).deep.equals(before.playEvents)
    expect(storedRecordOf(session.picture().current)!.actionTimes).deep.equals(
      before.teamStation.actionTimes
    )
    await step(() => {
      props().onUndo?.()
    })
    expect(baseIds(session.state)[0]).equals(100)
    expect(session.state.liveData.linescore.balls).equals(1)
  })

  for (const cause of ['pitch', 'inactive', 'readonly', 'unmounted'] as const)
    it(`ignores a confirmation that became stale after ${cause}`, async () => {
      const { session } = priorRunnerFixture('pitched')
      const render = await mount(
        { persistent: false, open: async () => session },
        { away: priorRunnerRoster('away'), home: priorRunnerRoster('home') }
      )
      await drop(1)
      const confirm = componentProps<{ confirm: () => void }>(
        'PriorRunnerOverlay'
      ).confirm
      if (cause === 'pitch')
        await step(() => {
          props().onPitch('ball')
        })
      if (cause === 'inactive') await render({ active: false })
      if (cause === 'readonly')
        Object.defineProperty(session, 'readOnly', { get: () => true })
      if (cause === 'unmounted')
        await step(() => {
          root!.unmount()
        })
      const log = JSON.stringify(session.actions)
      await step(confirm)
      expect(JSON.stringify(session.actions)).equals(log)
      expect(baseIds(session.state)[1]).equals(100)
    })
})

describe('a field kept under the screens that take it', function () {
  let root: Root | undefined
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })
  interface Fiber {
    type?: { name?: string } | string | null
    memoizedProps?: unknown
    child?: Fiber | null
    sibling?: Fiber | null
  }
  /** Every `FieldCanvas` the page draws, by the props it was given. */
  const canvases = (host: HTMLElement): FieldCanvasProps[] => {
    const key = Object.keys(host).find(name =>
      name.startsWith('__reactContainer$')
    )!
    const found: FieldCanvasProps[] = []
    const walk = (fiber: Fiber | null | undefined): void => {
      for (let node = fiber; node != null; node = node.sibling) {
        if (typeof node.type === 'function' || typeof node.type === 'object')
          if (node.type?.name === 'FieldCanvas')
            found.push(node.memoizedProps as FieldCanvasProps)
        walk(node.child)
      }
    }
    walk((host as unknown as Record<string, Fiber>)[key])
    return found
  }
  const screen = (
    name: string,
    bases: BaseProjection[],
    catchers: unknown[]
  ): React.ReactElement => (
    <BaseballScreen
      key={name}
      field={{
        players: [],
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1,
        onBaseProjection: value => bases.push(value),
        onCatcherBounds: value => catchers.push(value)
      }}
      onMenu={() => undefined}
      onUndo={() => undefined}
      onPitch={() => undefined}
      canPitch
      summary={name}
    />
  )
  it('tells a screen that takes the field where the bases, the board and the catcher are, on the one field', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const first = { bases: [] as BaseProjection[], catchers: [] as unknown[] }
    const second = { bases: [] as BaseProjection[], catchers: [] as unknown[] }
    const draw = async (element: React.ReactElement): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <FieldKeeper>{element}</FieldKeeper>
          </ThemeProvider>
        )
      })
    }
    await draw(screen('first', first.bases, first.catchers))
    expect(canvases(host)).length(1)
    const bases: BaseProjection = {
      bases: [{ x: 1, y: 2 }],
      width: 390,
      height: 844
    }
    const catcher = { x: 3, y: 4, width: 5, height: 6 }
    const board = { x: 0, y: 0, width: 100, height: 40 }
    await act(async () => {
      const field = canvases(host)[0]
      field.onBaseProjection?.(bases)
      field.onCatcherBounds?.(catcher)
      field.onScoreboardBounds?.(board)
    })
    expect(first.bases).deep.equals([bases])
    expect(first.catchers).deep.equals([catcher])
    // Another screen takes the field: the same one, which says nothing new.
    await draw(screen('second', second.bases, second.catchers))
    expect(canvases(host)).length(1)
    expect(second.bases).deep.equals([bases])
    expect(second.catchers).deep.equals([catcher])
    expect(first.bases).length(1)
    // What the field says next goes to the screen on it now.
    await act(async () => {
      canvases(host)[0].onCatcherBounds?.({ ...catcher, x: 9 })
    })
    expect(second.catchers).deep.equals([catcher, { ...catcher, x: 9 }])
    expect(first.catchers).length(1)
  })

  it('is not drawn again as the screen on it changes on its own', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <FieldKeeper>{screen('first', [], [])}</FieldKeeper>
        </ThemeProvider>
      )
    })
    const [drawn] = canvases(host)
    const own = host.querySelector<
      HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    >('[data-testid="baseball-screen"]')
    await act(async () => {
      own!.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } }
      })
    })
    expect(canvases(host)[0]).equals(drawn)
  })

  it('dims the pitch buttons with a menu, and brings them back as it goes', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const draw = async (canPitch: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <FieldKeeper>
              <BaseballScreen
                suspended
                field={{
                  players: [],
                  selected: '',
                  onSelect: () => undefined,
                  view: 'home',
                  zoom: 1
                }}
                onMenu={() => undefined}
                onUndo={() => undefined}
                onPitch={() => undefined}
                canPitch={canPitch}
                enabledPitchKinds={['ball', 'play']}
                summary="Game"
              />
            </FieldKeeper>
          </ThemeProvider>
        )
      })
    }
    const dim = (label: string): string[] => {
      const style = window.getComputedStyle(
        host.querySelector(`[aria-label="${label}"]`)!
      )
      return [style.opacity, style.transitionDuration, style.transitionProperty]
    }
    await draw(true)
    expect(dim('Ball')).deep.equals(['1', '120ms', 'opacity'])
    expect(dim('Swing in Play')).deep.equals(['1', '120ms', 'opacity'])
    // One the play does not take is dimmed on its own.
    expect(dim('Called Strike')).deep.equals(['0.5', '160ms', 'opacity'])
    await draw(false)
    expect(dim('Ball')).deep.equals(['0.5', '160ms', 'opacity'])
    expect(dim('Swing in Play')).deep.equals(['0.5', '160ms', 'opacity'])
  })

  it('draws no field while the screen on it is suspended', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <FieldKeeper>
            <BaseballScreen
              suspended
              field={{
                players: [],
                selected: '',
                onSelect: () => undefined,
                view: 'home',
                zoom: 1
              }}
              onMenu={() => undefined}
              onUndo={() => undefined}
              onPitch={() => undefined}
              canPitch
              summary="Game"
            />
          </FieldKeeper>
        </ThemeProvider>
      )
    })
    expect(canvases(host)).length(0)
  })
})

describe('a game’s length on the scoring screen', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    HTMLCanvasElement.prototype.getContext = getContext
    container?.remove()
    container = undefined
  })
  const press = async (label: string): Promise<void> => {
    const control = Array.from(
      document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
    ).at(-1)
    expect(control, label).not.equals(undefined)
    await step(() => {
      control!.click()
    })
    await fadeDone()
  }
  const text = (): string => document.body.textContent ?? ''
  /** An iPride game at the start of the top of an inning. */
  const open = async (
    inning: number,
    [away, home]: [number, number],
    change: Partial<SoftballSettings> = {},
    outs = 0,
    begin: {
      prepare?: (session: ScoringSessionState) => void
      play?: ScoringAction[]
    } = {}
  ): Promise<ScoringSession> => {
    const session = scoringSession(gameFixture)
    // The fixture's nine bat, a full lineup unless `change` asks for more.
    const rules = { ...ipride({ homeRunLimit: 1, fielders: 9 }), ...change }
    session.gameData.rules = rulesForGame({
      homeRules: rules,
      awayRules: rules
    })
    const line = session.liveData.linescore
    line.currentInning = inning
    line.outs = outs
    line.teams.away.runs = away
    line.teams.home.runs = home
    session.liveData.plays.currentPlay!.about.inning = inning
    begin.prepare?.(session)
    const live = ScoringSession.start(memoryStore(), 'g1', session)
    for (const action of begin.play ?? [])
      expect(live.apply(action).problems).deep.equals([])
    await mount({ open: async () => live })
    return live
  }

  it('accepts a short lineup with its empty spot', async function () {
    const live = await open(1, [0, 0], { fielders: 10 })
    expect(props().setupToast?.message).equals(
      'Only nine players in lineup. The empty spot is an automatic out.'
    )
    expect(props().canPitch).equals(false)
    await step(() => props().setupToast?.onAcceptLineup?.())
    expect(live.state.liveData.boxscore.teams.away.battingOrder).deep.equals([
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      EMPTY_SPOT
    ])
    expect(props().canPitch).equals(true)
  })

  it('says the out an empty spot takes until it is tapped, and again after an Undo', async function () {
    const strikeOut: ScoringAction[] = [
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' }
    ]
    const endHalf: ScoringAction = { type: 'gameFlow', kind: 'endHalf' }
    // Eight have struck out: the ninth is up, with nobody on or out.
    const live = await open(1, [0, 0], { fielders: 10 }, 0, {
      prepare: session => {
        session.liveData.boxscore.teams.away.battingOrder.push(EMPTY_SPOT)
      },
      play: [
        { type: 'pitch', call: 'C' },
        ...strikeOut,
        ...strikeOut,
        ...strikeOut,
        endHalf,
        ...strikeOut,
        ...strikeOut,
        ...strikeOut,
        endHalf,
        ...strikeOut,
        ...strikeOut,
        endHalf,
        endHalf
      ]
    })
    const line = (): ScoringSessionState['liveData']['linescore'] =>
      live.state.liveData.linescore
    expect([line().offense.batter?.id, line().outs]).deep.equals([9, 0])
    const strike = async (): Promise<void> => {
      await press('Called Strike')
      await settle()
    }
    const NOTICE = 'Empty spot — automatic out. 2 outs.'
    await strike()
    await strike()
    expect([line().offense.batter?.id, line().outs]).deep.equals([1, 2])
    expect(text()).includes(NOTICE)

    // Undo takes the out back with the strikeout, and it is said again.
    await step(() => {
      props().onUndo()
    })
    await settle()
    await fadeDone()
    await noticeLeft()
    expect([line().offense.batter?.id, line().outs]).deep.equals([9, 0])
    expect(text()).not.includes('Empty spot')
    await strike()
    expect(text()).includes(NOTICE)

    // It stays through the next batter's pitch.
    await strike()
    expect(text()).includes(NOTICE)
    await press(`${NOTICE} Dismiss`)
    await noticeLeft()
    expect(text()).not.includes('Empty spot')
  })

  it('lets a rule notice leave by itself after five seconds, then says who was told of an add its full time', async function () {
    this.timeout(40000)
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    const TOLD = 'Mookie B was added. Their guardians were notified.'
    const told = new Set<(notice: OutboxNotice) => void>()
    // The spot after the batter up is empty: his strikeout brings its out.
    const session = scoringSession(gameFixture)
    const rules = ipride({ homeRunLimit: 1, fielders: 9 })
    session.gameData.rules = rulesForGame({
      homeRules: rules,
      awayRules: rules
    })
    const { battingIndex, battingOrder } = session.liveData.boxscore.teams.away
    battingOrder[(battingIndex + 1) % battingOrder.length] = EMPTY_SPOT
    const live = ScoringSession.start(memoryStore(), 'g1', session)
    await mount({ open: async () => live }, undefined, {}, client => {
      client.subscribeOutboxNotices = listener => {
        told.add(listener)
        return () => {
          told.delete(listener)
        }
      }
    })
    for (let strike = 0; strike < 3; strike++) {
      await press('Called Strike')
      await settle()
    }
    expect(text()).includes('Empty spot — automatic out. 2 outs.')
    // The add lands while the rule's notice stands.
    await act(async () => {
      for (const listener of [...told])
        listener({ teamId: 'home', message: TOLD, added: true })
    })
    await wait(3500)
    expect(text(), 'still up').includes('Empty spot — automatic out. 2 outs.')
    expect(text()).not.includes(TOLD)
    await wait(1500)
    await noticeLeft()
    await wait(500)
    expect(text(), 'gone by itself').not.includes('Empty spot')
    expect(text(), 'after it').includes(TOLD)
    // Its full time: still up near the end of its 8 s.
    await wait(6500)
    expect(text(), 'standing').includes(TOLD)
    await wait(1500)
    await noticeLeft()
    expect(text(), 'gone after its time').not.includes(TOLD)
  })
})

describe('a home run under a home-run limit on the scoring screen', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    HTMLCanvasElement.prototype.getContext = getContext
    container?.remove()
    container = undefined
  })
  const press = async (label: string): Promise<void> => {
    const control = Array.from(
      document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
    ).at(-1)
    expect(control, label).not.equals(undefined)
    await step(() => {
      control!.click()
    })
  }
  const text = (): string => document.body.textContent ?? ''
  /** Home Run from Swing in Play, its landing dropped over the fence. */
  const overTheFence = async (): Promise<void> => {
    await press('Swing in Play')
    await press('Home Run')
    await step(() =>
      field().onLandingAccepted?.(
        { target: { x: 0, z: -129 }, angle: 45, landingHeight: 7.75 },
        field().interaction!.generation
      )
    )
  }

  it('takes the out past the limit at once, and says so until it is tapped', async function () {
    const session = scoringSession(gameFixture)
    session.gameData.rules = softballGame({
      homeRunLimit: 0,
      overLimit: 'out',
      fielders: 9
    })
    const live = ScoringSession.start(memoryStore(), 'g1', session)
    const render = await mount({ open: async () => live })
    await overTheFence()
    expect(document.querySelector('[role="radio"]')).equals(null)
    await step(() =>
      field().onTrajectoryAccepted?.(45, field().interaction!.generation)
    )
    await settle()
    if (live.state.liveData.plays.allPlays.length === 0)
      await press('Finish at-bat')
    expect(live.state.liveData.plays.allPlays.at(-1)?.result.eventType).equals(
      'ts_hr_over_limit'
    )
    expect(text()).includes('Over the home-run limit — batter out.')
    await press('Over the home-run limit — batter out. Dismiss')
    // It fades away where it stands (Reduce Motion, as here), then is gone.
    await fadeDone()
    await noticeLeft()
    expect(text()).not.includes('Over the home-run limit')
    // Put away, it stays away across a redraw.
    await render({})
    expect(text()).not.includes('Over the home-run limit')
  })

  it('leaves a rule notice from before the screen opened unsaid', async function () {
    const session = scoringSession(gameFixture)
    session.liveData.plays.allPlays.push({
      ...session.liveData.plays.currentPlay!,
      about: { ...session.liveData.plays.currentPlay!.about, atBatIndex: 99 },
      result: {
        ...session.liveData.plays.currentPlay!.result,
        eventType: 'ts_hr_over_limit'
      }
    })
    const live = ScoringSession.start(memoryStore(), 'g1', session)
    await mount({ open: async () => live })
    expect(text()).not.includes('Over the home-run limit')
  })
})

describe('the fielders of an out between pitches on the scoring screen', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    container?.remove()
    HTMLCanvasElement.prototype.getContext = getContext
  })
  const fielder = (id: number): FieldProps['players'][number] =>
    field().players.find(
      player => player.playerId === id && player.team === 'defense'
    )!

  /** Ends the throw shown, its catcher left where the throw took him. */
  const finishThrow = async (receiver: number): Promise<object> => {
    const shown = field().presentation
    if (shown?.kind !== 'throw') throw new Error('No throw is shown')
    expect(shown.receiver).equals(receiver)
    const { x, z } = shown.to
    const player = fielder(receiver)
    player.position = { x, z }
    player.target = { x, z }
    await step(() => {
      field().onPresentationDone?.(shown.id, shown.generation, shown.stage)
    })
    return { x, z }
  }

  it('holds the third baseman on his base while another such out is still to be shown, then sends him home (U9)', async function () {
    const session = scoringSession(gameFixture)
    const { linescore } = session.liveData
    linescore.offense.first = playerRef(session, 5)
    linescore.offense.third = playerRef(session, 7)
    const live = ScoringSession.start(memoryStore(), 'g1', session)
    await mount({ open: async () => live })
    // With a canvas that could draw, a picture shows until the test ends it.
    HTMLCanvasElement.prototype.getContext = (() => ({
      getExtension: () => null
    })) as unknown as typeof getContext
    await step(() => {
      const again = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent === 'Try again')
      again!.click()
    })
    const [second, third] = [F['2B'], F['3B']].map(id => ({
      ...fielder(id).position
    }))
    await step(() => {
      dictate('said', [
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: 5,
          to: '2B',
          fielders: [F.C, F['2B']]
        },
        {
          type: 'baseRunning',
          kind: 'pickoff',
          runner: 7,
          to: '3B',
          fielders: [F.P, F['3B']]
        }
      ])
    })
    // The lead runner's out is shown first.
    const corner = await finishThrow(F['3B'])
    // The next throw waits for the runner just put out to walk off.
    expect(field().presentation ?? null).equals(null)
    expect(fielder(F['3B']).position).deep.equals(corner)
    expect(fielder(F['3B']).target).deep.equals(corner)
    expect(fielder(F['2B']).position).deep.equals(second)
    for (let count = 0; field().presentation == null; count++) {
      expect(count, 'the second throw').lessThan(10)
      const { id, generation } = field().players.find(
        player => player.motion != null && !player.motion.reported
      )!.motion!
      await step(() => {
        field().onMovementComplete?.(id, generation)
      })
    }
    const bag = await finishThrow(F['2B'])
    await settle()
    expect(live.state.liveData.linescore.outs).equals(2)
    for (const [id, left, home] of [
      [F['3B'], corner, third],
      [F['2B'], bag, second]
    ] as const) {
      expect(fielder(id).position).deep.equals(left)
      expect(fielder(id).target).deep.equals(home)
    }
  })
})
