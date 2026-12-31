import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamLineups } from '../../common/api'
import type { GameSocketEvent } from '../../common/gameSocket'
import { copyState, type GameState } from '../../common/scoring/state'
import { scoringSession } from '../../test/scoringSession'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { guestRenames } from './guestRenames'
import { gameFixture } from './isUnscoredGame.test'
import { RosterEditor } from './RosterEditor'
import {
  type GameChanges,
  LineupDigests,
  listen,
  type RosterLineups,
  type RosterLive,
  useRosterLive
} from './rosterLive'
import { initialScoringState } from './scoringMachine'

const BANNER =
  'Someone else edited this roster. Saving may overwrite their changes. Cancel takes theirs.'

/** Both sides' lineups as a change or a read gives them, told by the digest. */
function lineups(digest: string): RosterLineups {
  const side = (teamId: string): TeamLineups => ({
    teamId,
    teamName: teamId,
    start: null,
    changes: [],
    current: null
  })
  return { away: side('away'), home: side('home'), digest }
}

describe('hearing a game', function () {
  it('hears nothing, and stops cleanly, where the socket cannot be had', function () {
    const stop = listen(
      {
        subscribe: () => {
          throw new Error('This platform has no WebSocket')
        }
      },
      'g1',
      () => undefined
    )
    stop()
  })
})

describe('lineups digests', function () {
  it('tells of a digest that differs from the kept one, once', function () {
    const foreign: string[] = []
    const digests = new LineupDigests(({ digest }) => foreign.push(digest))
    digests.hold()
    digests.answered('d1')
    digests.heard(lineups('d1'))
    digests.heard(lineups('d2'))
    digests.heard(lineups('d2'))
    expect(foreign).deep.equals(['d2'])
  })

  it('holds what is heard while a read is out, and drops what was read', function () {
    const foreign: string[] = []
    const digests = new LineupDigests(({ digest }) => foreign.push(digest))
    digests.hold()
    digests.heard(lineups('d1'))
    digests.answered('d1')
    expect(foreign).deep.equals([])
    digests.hold()
    digests.heard(lineups('read'))
    digests.heard(lineups('later'))
    expect(foreign).deep.equals([])
    digests.answered('read')
    expect(foreign).deep.equals(['later'])
  })

  it('drops all it heard while its own save was out, and hears it when the save fails', function () {
    const foreign: string[] = []
    const digests = new LineupDigests(({ digest }) => foreign.push(digest))
    digests.hold()
    digests.answered('d1')
    // The save replayed the game over theirs, then its own echo came.
    digests.hold()
    digests.heard(lineups('theirs'))
    digests.heard(lineups('mine'))
    digests.answered('mine', true)
    expect(foreign).deep.equals([])
    digests.heard(lineups('mine'))
    expect(foreign).deep.equals([])
    // A save that failed keeps the digest it had, and hears what was held.
    digests.hold()
    digests.heard(lineups('theirs'))
    digests.heard(lineups('again'))
    digests.answered(undefined, true)
    expect(foreign).deep.equals(['theirs', 'again'])
  })
})

/** The game socket, as a test sends to it. */
class FakeChanges implements GameChanges {
  readonly listeners = new Set<(event: GameSocketEvent) => void>()

  subscribe(
    _gameId: string,
    listener: (event: GameSocketEvent) => void
  ): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async emit(event: GameSocketEvent): Promise<void> {
    await act(async () => {
      for (const listener of [...this.listeners]) listener(event)
    })
    await settle()
  }

  async lineups(digest: string): Promise<void> {
    await this.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'lineups',
      at: '2026-10-12T12:00:00Z',
      data: lineups(digest)
    })
  }
}

/** Every read answered, and what comes or goes in its place. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 300))
  })
}

describe('a roster screen following the lineups', function () {
  let root: Root | undefined
  let host: HTMLDivElement
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  const state = initialScoringState(scoringSession(gameFixture))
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
  const banner = (): string | null =>
    host.querySelector('[data-testid="Roster conflict"]')?.textContent ?? null
  const lineup = (): number =>
    host.querySelectorAll('[aria-label^="Reorder "]').length
  /** The last batter taken out of the lineup: the draft is dirty. */
  const dirty = async (): Promise<void> => {
    await click('Lineup')
    const remove = [
      ...host.querySelectorAll<HTMLElement>('[aria-label^="Remove "]')
    ].at(-1)
    await act(async () => {
      remove!.click()
    })
    await settle()
  }

  /**
   * A roster screen as a scorekeeper's sheet or a coach's screen draws it,
   * following the socket from the start. A coach's Save waits on `save`.
   */
  async function mount(
    audience: 'scorekeeper' | 'coach',
    options: {
      save?: () => Promise<string>
      read?: () => Promise<string>
      concerns?: (lineups: RosterLineups) => boolean
      readIn?: (lineups: RosterLineups) => boolean
    } = {}
  ): Promise<{
    changes: FakeChanges
    /** The lineups each reload the hook asked for was told of. */
    reloadedOver: string[]
    setUndrawn: (lineups: RosterLineups | undefined) => Promise<void>
    reloads: () => number
    closes: () => number
    live: () => RosterLive
  }> {
    const changes = new FakeChanges()
    let reloads = 0
    let closes = 0
    let live: RosterLive | undefined
    const reloadedOver: string[] = []
    let undraw = (_lineups: RosterLineups | undefined): void => undefined
    function Screen(): React.ReactElement {
      const [undrawn, setUndrawn] = useState<RosterLineups>()
      undraw = setUndrawn
      const [changed, setChanged] = useState(false)
      const [read, setRead] = useState(0)
      const following = useRosterLive({
        socket: changes,
        gameId: 'g1',
        dirty: changed,
        read: async () => lineups((await options.read?.()) ?? 'd1'),
        concerns: options.concerns,
        readIn: options.readIn,
        undrawn,
        onReload: ({ digest }) => {
          reloadedOver.push(digest)
          reloads++
          setRead(value => value + 1)
        }
      })
      live = following
      const { start, stop } = following
      useEffect(() => {
        start()
        return stop
      }, [start, stop])
      return (
        <RosterEditor
          redraws={read}
          state={state}
          audience={audience}
          {...(audience === 'coach' ? { fixedSide: 'away' as const } : {})}
          conflict={following.conflict}
          onDirtyChange={setChanged}
          onClose={() => {
            closes++
          }}
          onReload={() => {
            following.clear()
            reloads++
            setRead(value => value + 1)
          }}
          onSave={() => {
            if (options.save != null) following.saving(options.save())
          }}
        />
      )
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Screen />
        </ThemeProvider>
      )
    })
    await settle()
    return {
      changes,
      reloadedOver,
      setUndrawn: async lineups => {
        await act(async () => {
          undraw(lineups)
        })
        await settle()
      },
      reloads: () => reloads,
      closes: () => closes,
      live: () => live!
    }
  }

  it('reads a clean draft in again on another device’s change', async function () {
    const { changes, reloads } = await mount('scorekeeper')
    await changes.lineups('d1')
    expect(reloads()).equals(0)
    await changes.lineups('d2')
    expect(reloads()).equals(1)
    expect(banner()).equals(null)
  })

  it('warns over a dirty draft and keeps it; Cancel goes back to theirs', async function () {
    expect(lstrings.scoring_roster_conflict).equals(BANNER)
    const { changes, reloads, closes } = await mount('scorekeeper')
    await dirty()
    expect(lineup()).equals(8)
    await changes.lineups('d2')
    expect(reloads()).equals(0)
    expect(banner()).equals(BANNER)
    expect(lineup()).equals(8)
    await click('Cancel')
    expect(reloads()).equals(1)
    expect(closes()).equals(0)
    expect(banner()).equals(null)
    expect(lineup()).equals(9)
  })

  it('reads theirs in once a warned draft is clean again', async function () {
    const { changes, reloads } = await mount('scorekeeper')
    await dirty()
    await changes.lineups('d2')
    expect(banner()).equals(BANNER)
    // Back to the lineup it was opened with: the batter added at the end.
    await undone()
    expect(banner()).equals(null)
    expect(reloads()).equals(1)
  })

  /** The batter `dirty` took out put back at the end: a clean draft. */
  const undone = async (): Promise<void> => {
    const add = host.querySelector<HTMLElement>(
      '[aria-label^="Add "][aria-label$=" to Lineup"]'
    )
    await act(async () => {
      add!.click()
    })
    await settle()
  }

  it('warns of a change only when it concerns the draft, asked with its own lineups', async function () {
    const asked: RosterLineups[] = []
    let concerned = false
    const { changes, reloads } = await mount('coach', {
      concerns: heard => {
        asked.push(heard)
        return concerned
      }
    })
    // Over a clean draft nobody is asked: it is read in.
    await changes.lineups('d2')
    expect(asked).deep.equals([])
    expect(reloads()).equals(1)
    await dirty()
    await changes.lineups('d3')
    expect(asked).deep.equals([lineups('d3')])
    expect(banner()).equals(null)
    expect(lineup()).equals(8)
    concerned = true
    await changes.lineups('d4')
    expect(asked).deep.equals([lineups('d3'), lineups('d4')])
    expect(banner()).equals(BANNER)
    expect(reloads()).equals(1)
    // One that does not concern him leaves the warning of the one that did.
    concerned = false
    await changes.lineups('d5')
    expect(banner()).equals(BANNER)
  })

  it('asks of a change held during a save that fails, with that change’s lineups', async function () {
    const asked: RosterLineups[] = []
    let fail = (): void => undefined
    const { changes } = await mount('coach', {
      save: async () =>
        await new Promise<string>((_resolve, reject) => {
          fail = () => {
            reject(new Error('offline'))
          }
        }),
      concerns: heard => {
        asked.push(heard)
        return false
      }
    })
    await dirty()
    await click('Save Rosters')
    await changes.lineups('d2')
    await changes.lineups('d3')
    expect(asked).deep.equals([])
    await act(async () => {
      fail()
    })
    await settle()
    expect(asked).deep.equals([lineups('d2'), lineups('d3')])
    expect(banner()).equals(null)
  })

  it('judges lineups not drawn as soon as the draft is dirty, and reads them in once it is clean', async function () {
    const asked: string[] = []
    const { changes, reloadedOver, setUndrawn } = await mount('coach', {
      concerns: ({ digest }) => {
        asked.push(digest)
        return digest !== 'quiet'
      }
    })
    await setUndrawn(lineups('quiet'))
    expect(asked).deep.equals([])
    await dirty()
    expect(asked).deep.equals(['quiet'])
    expect(banner()).equals(null)
    await setUndrawn(lineups('loud'))
    expect(asked).deep.equals(['quiet', 'loud'])
    expect(banner()).equals(BANNER)
    await setUndrawn(undefined)
    expect(banner()).equals(BANNER)
    await undone()
    expect(banner()).equals(null)
    expect(reloadedOver).deep.equals(['loud'])
    await changes.lineups('d2')
    expect(reloadedOver).deep.equals(['loud', 'd2'])
  })

  it('keeps the warning under a save that replaces no lineup', async function () {
    const { changes, live } = await mount('coach')
    await dirty()
    await changes.lineups('d2')
    await act(async () => {
      live().saving(Promise.resolve('d3'), false)
    })
    await settle()
    expect(banner()).equals(BANNER)
    await act(async () => {
      live().saving(Promise.resolve('d4'))
    })
    await settle()
    expect(banner()).equals(null)
  })

  it('asks of what a reconnect reads', async function () {
    let digest = 'd1'
    const asked: RosterLineups[] = []
    const { changes } = await mount('coach', {
      read: async () => digest,
      concerns: heard => {
        asked.push(heard)
        return false
      }
    })
    await dirty()
    digest = 'd2'
    await changes.emit({ type: 'resync', gameId: 'g1' })
    expect(asked).deep.equals([lineups('d2')])
    expect(banner()).equals(null)
  })

  it('reads the game again once a draft a change was passed over is clean by hand, and not otherwise', async function () {
    const { changes, reloads } = await mount('coach', {
      concerns: () => false,
      save: async () => 'saved'
    })
    // Nothing heard: nothing to read.
    await dirty()
    await undone()
    expect(reloads()).equals(0)
    await dirty()
    await changes.lineups('d2')
    expect(reloads()).equals(0)
    await undone()
    expect(reloads()).equals(1)
    // Once: the next clean draft has nothing passed over.
    await dirty()
    await undone()
    expect(reloads()).equals(1)
    // Cancel reads the game itself.
    await dirty()
    await changes.lineups('d3')
    await click('Cancel')
    expect(reloads()).equals(2)
    // A save's answer is newer than what was passed over before it.
    await dirty()
    await changes.lineups('d4')
    await click('Save Rosters')
    await undone()
    expect(reloads()).equals(2)
  })

  it('shows nothing for its own save, before or after the answer', async function () {
    let answer = (_digest: string): void => undefined
    const { changes, reloads } = await mount('coach', {
      save: async () =>
        await new Promise<string>(resolve => {
          answer = resolve
        })
    })
    await dirty()
    await click('Save Rosters')
    // Its echo arrives before the answer: held, and dropped.
    await changes.lineups('d2')
    expect(banner()).equals(null)
    await act(async () => {
      answer('d2')
    })
    await settle()
    expect(banner()).equals(null)
    expect(reloads()).equals(0)
    // And again after it.
    await changes.lineups('d2')
    expect(banner()).equals(null)
    expect(reloads()).equals(0)
  })

  it('drops another device’s change heard during its save, which was written over it', async function () {
    let answer = (_digest: string): void => undefined
    const { changes, reloads } = await mount('coach', {
      save: async () =>
        await new Promise<string>(resolve => {
          answer = resolve
        })
    })
    await dirty()
    await changes.lineups('d2')
    expect(banner()).equals(BANNER)
    await click('Save Rosters')
    await changes.lineups('d4')
    await changes.lineups('d3')
    expect(banner()).equals(BANNER)
    await act(async () => {
      answer('d3')
    })
    await settle()
    // The save cleared the warning, and nothing heard before it answered
    // raises it again or reads the game in a second time.
    expect(banner()).equals(null)
    expect(reloads()).equals(0)
    await changes.lineups('d3')
    expect(banner()).equals(null)
    expect(reloads()).equals(0)
    // Somebody else's change after it is heard.
    await changes.lineups('d5')
    expect(banner()).equals(BANNER)
  })

  it('clears the warning with a save, and keeps it when the save fails', async function () {
    let fail = true
    const { changes } = await mount('coach', {
      save: async () => {
        if (fail) throw new Error('offline')
        return 'd3'
      }
    })
    await dirty()
    await changes.lineups('d2')
    await click('Save Rosters')
    expect(banner()).equals(BANNER)
    fail = false
    await click('Save Rosters')
    expect(banner()).equals(null)
  })

  it('a coach’s Cancel discards and reads theirs in, once', async function () {
    const { changes, reloads } = await mount('coach')
    await dirty()
    await changes.lineups('d2')
    expect(banner()).equals(BANNER)
    await click('Cancel')
    expect(banner()).equals(null)
    expect(reloads()).equals(1)
    expect(lineup()).equals(9)
  })

  it('reads the digest again after a reconnect, and stops on close', async function () {
    let digest = 'd1'
    const { changes, reloads, live } = await mount('scorekeeper', {
      read: async () => digest
    })
    await changes.emit({ type: 'resync', gameId: 'g1' })
    expect(reloads()).equals(0)
    digest = 'd2'
    await changes.emit({ type: 'resync', gameId: 'g1' })
    expect(reloads()).equals(1)
    await act(async () => {
      live().stop()
    })
    await changes.lineups('d5')
    expect(reloads()).equals(1)
    // A save with nothing followed is not waited on.
    live().saving(Promise.resolve('d6'))
    await settle()
    await changes.lineups('d6')
    expect(reloads()).equals(1)
  })

  it("tells a save's guest corrections against the game it was opened over, not one followed since", async function () {
    const opened = scoringSession(gameFixture)
    const guest = opened.liveData.boxscore.teams.away.players[0]
    Object.assign(opened.gameData.players[guest], {
      local: true,
      fullName: 'Jon L',
      firstName: 'Jon',
      lastName: 'Lester'
    })
    // Another device corrected him since; this screen followed it behind
    // the sheet, and the draft still holds the name it was opened with.
    const followed = copyState(opened)
    Object.assign(followed.gameData.players[guest], {
      fullName: 'John L',
      firstName: 'John'
    })
    let follow = (): void => undefined
    const saves: Array<{ draft: GameState; openedOver: GameState }> = []
    function Screen(): React.ReactElement {
      const [shown, setShown] = useState(() => initialScoringState(opened))
      follow = () => {
        setShown(initialScoringState(followed))
      }
      return (
        <RosterEditor
          state={shown}
          audience="scorekeeper"
          onSave={(draft, _nextBatter, _runners, openedOver) => {
            saves.push({ draft, openedOver })
          }}
        />
      )
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Screen />
        </ThemeProvider>
      )
    })
    await settle()
    await dirty()
    await act(async () => {
      follow()
    })
    await settle()
    await click('Save Rosters')
    expect(saves).has.length(1)
    const [{ draft, openedOver }] = saves
    expect(openedOver.gameData.players[guest].firstName).equals('Jon')
    expect(draft.gameData.players[guest].firstName).equals('Jon')
    // Told against the game it was opened over, the draft corrects nobody;
    // against the one followed since it would undo the other device's.
    expect(guestRenames(openedOver, draft)).deep.equals([])
    expect(guestRenames(followed, draft)).deep.equals([
      { gumboId: guest, firstName: 'Jon', lastName: 'Lester' }
    ])
  })

  it('keeps what was heard, beside the lineups before the first change not read in', async function () {
    const read = new Set<string>()
    const { changes, live } = await mount('scorekeeper', {
      readIn: ({ digest }) => read.has(digest)
    })
    const heard = (): Array<string | undefined> => [
      live().heard?.was?.digest,
      live().heard?.now.digest
    ]
    expect(heard()).deep.equals([undefined, undefined])
    await changes.lineups('d2')
    await changes.lineups('d3')
    expect(heard()).deep.equals(['d1', 'd3'])
    read.add('d3')
    await changes.lineups('d4')
    expect(heard()).deep.equals(['d3', 'd4'])
    await act(async () => {
      live().clear()
    })
    expect(heard()).deep.equals(['d3', 'd4'])
    await act(async () => {
      live().start()
    })
    expect(live().heard).equals(undefined)
  })

  it('keeps nothing heard for a screen that does not say what it has read', async function () {
    const { changes, live } = await mount('scorekeeper')
    await changes.lineups('d2')
    expect(live().heard).equals(undefined)
  })

  it('treats every change as another device’s when the first read fails', async function () {
    const { changes, reloads } = await mount('scorekeeper', {
      read: async () => {
        throw new Error('offline')
      }
    })
    await changes.lineups('d1')
    expect(reloads()).equals(1)
  })
})
