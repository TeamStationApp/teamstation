import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import {
  asGameDetail,
  type GameDetail,
  type GameDivision,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { asGameScheduling } from '../../common/gameApprovals'
import type { ForfeitBody, GameForfeit } from '../../common/officialResult'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import { SWAP_SCORED_ELSEWHERE } from '../../common/scoring/playsLost'
import {
  animationsEnd,
  fill,
  find,
  goingOut,
  layOutAll,
  mount as mountElement,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { CachingClient, OFFLINE_CREATE_MESSAGE } from '../sync/cachingClient'
import { afterForfeit, FORFEIT_SWAP_MS } from './GameForfeitCard'
import { GameFormScreen, type GameSettingsResult } from './GameFormScreen'

/**
 * Game Settings' Forfeit section, over a server that keeps one game: what
 * each caller sees, what each confirmation says, and what stays of the form
 * once a forfeit, or its undo, has changed the game under it.
 */

const home = asPublicGroup({
  id: 'team_home',
  kind: 'team',
  name: 'Demo Hawks',
  imageUrl: null,
  locality: {
    city: 'Demo City',
    region: 'Demo Region',
    country: 'US',
    timezone: 'UTC',
    placeId: null
  }
})
const away = asPublicGroup({ ...home, id: 'team_away', name: 'Demo Eagles' })
const NORTH = 'division_north'
const SOUTH = 'division_south'

const allowed: GameForfeit = {
  teamIds: [home.id, away.id],
  both: true,
  undo: false,
  result: null,
  score: { winner: 7, loser: 0 }
}
const nothing: GameForfeit = {
  teamIds: [],
  both: false,
  undo: false,
  result: null,
  score: null
}

interface World {
  client: TeamStationClient
  /** What the server holds now, for a test to change under the form. */
  now: {
    read: GameForfeit
    game: Record<string, unknown>
    version: string
    /** A caller who schedules neither team. */
    refuses: boolean
    failing: boolean
  }
  sent: Array<ForfeitBody | 'undo'>
  proposals: Array<{ expected?: string; notes?: string | null }>
  swaps: unknown[]
  saved: GameSettingsResult[]
  backs: number
  /** Answers the next forfeit request, in place of the server. */
  next?: () => Promise<void>
}

function world(
  read: Partial<GameForfeit> = {},
  client?: TeamStationClient
): World {
  const it: World = {
    client: client ?? new TeamStationClient({ baseUrl: '/api/v1' }),
    now: {
      read: { ...allowed, ...read },
      game: {
        homeTeamId: home.id,
        awayTeamId: away.id,
        divisionId: NORTH,
        startAt: '2026-03-02T18:00:00.000Z',
        timezone: 'UTC',
        exhibition: false,
        venue: 'Demo Field',
        notes: 'Bring water',
        outsideTournament: null,
        status: 'scheduled'
      },
      version: 'a'.repeat(64),
      refuses: false,
      failing: false
    },
    sent: [],
    proposals: [],
    swaps: [],
    saved: [],
    backs: 0
  }
  const c = it.client
  const held = (): boolean => it.now.read.result != null
  c.gameForfeit = async () => {
    if (it.now.failing) throw new Error('The game could not be read.')
    return { ...it.now.read }
  }
  c.gameScheduling = async () => {
    if (it.now.refuses)
      throw new HttpError('forbidden', 'Only a scheduler may see this')
    return asGameScheduling({
      game: it.now.game,
      version: it.now.version,
      canPropose: true,
      canSwap: true,
      plays: {
        atBats: 0,
        innings: 0,
        generation: 1,
        playsDigest: 'd'.repeat(64),
        resets: false,
        swap: held() ? 'scoredElsewhere' : 'keeps'
      },
      withdrawTeamIds: [home.id],
      administeredTeamIds: [home.id]
    })
  }
  c.gameDivision = async (): Promise<GameDivision> => ({
    divisionId: NORTH,
    canMove: true,
    movable: !held(),
    options: [
      {
        divisionId: NORTH,
        name: 'Demo North',
        teamId: home.id,
        canMove: false
      },
      { divisionId: SOUTH, name: 'Demo South', teamId: away.id, canMove: true }
    ]
  })
  c.game = async (): Promise<GameDetail> =>
    asGameDetail({
      id: 'game_demo',
      nonMemberView: true,
      homeTeamId: home.id,
      awayTeamId: away.id,
      homeTeamName: home.name,
      awayTeamName: away.name,
      divisionId: NORTH,
      startAt: '2026-03-02T18:00:00Z',
      endAt: null,
      arrivalTimeDelta: 45,
      notes: 'Bring water',
      address: '1 Demo Way',
      venue: 'Demo Field',
      status: held() ? 'final' : 'scheduled',
      homeScore: null,
      awayScore: null,
      officialResult: it.now.read.result,
      ingestStatus: 'none',
      ingestMessage: null,
      videos: [],
      canScore: false,
      hasScoringEvents: false
    })
  c.group = async ref =>
    asGroupDetail({
      nonMemberView: false,
      group: ref.id === away.id ? away : home,
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage: true
    })
  c.ownGroups = async () => [home]
  c.forfeitGame = async (_id, body) => {
    it.sent.push(body)
    const { next } = it
    it.next = undefined
    await next?.()
    const result =
      'both' in body
        ? {
            kind: 'doubleForfeit' as const,
            forfeitingTeamId: null,
            homeScore: 0,
            awayScore: 0
          }
        : {
            kind: 'forfeit' as const,
            forfeitingTeamId: body.forfeitingTeamId,
            homeScore: body.forfeitingTeamId === home.id ? 0 : 7,
            awayScore: body.forfeitingTeamId === home.id ? 7 : 0
          }
    it.now.read = { ...it.now.read, result, undo: true }
    return { status: 'final', officialResult: result }
  }
  c.undoForfeit = async () => {
    it.sent.push('undo')
    it.now.read = { ...it.now.read, result: null, undo: false }
    return { status: 'scheduled', officialResult: null }
  }
  c.proposeGame = async body => {
    it.proposals.push({ expected: body.expected, notes: body.game.notes })
    if (body.expected !== it.now.version)
      throw new HttpError('conflict', 'This game changed. Reload it.')
    return {
      id: 'request_demo',
      status: 'accepted',
      gameId: 'game_demo',
      proposedGameId: 'game_demo',
      replacesGameId: null
    }
  }
  c.swapGameSides = async (_id, body) => {
    it.swaps.push(body)
    throw new HttpError('conflict', 'This game changed. Reload it.')
  }
  return it
}

async function open(w: World): Promise<void> {
  await mountElement(
    <GameFormScreen
      client={w.client}
      mode={{ kind: 'edit', gameId: 'game_demo' }}
      onSaved={result => w.saved.push(result)}
      onCancel={() => {
        w.backs++
      }}
    />
  )
  await settle()
}

/** Confirms what is asked, and lets the sheet and the form come to rest. */
async function confirm(label: string): Promise<void> {
  await press(label)
  await animationsEnd()
  await settle()
}

const disabled = (label: string): boolean =>
  find(label)!.getAttribute('aria-disabled') === 'true'

/** The words on show, without those a fade is still taking away. */
const shown = (): string => {
  const copy = document.body.cloneNode(true) as HTMLElement
  for (const node of copy.querySelectorAll('[aria-hidden="true"]'))
    node.remove()
  return copy.textContent ?? ''
}

const BY_HAWKS = 'Forfeit by Demo Hawks'
const BY_BOTH = 'Forfeit by both teams'

describe('Game Settings, forfeit', () => {
  let restore: () => void
  beforeEach(() => {
    restore = preferMotion(false)
  })
  afterEach(async () => {
    await unmount()
    restore()
  })

  it('offers each allowed team and both, and only those', async () => {
    await open(world())
    for (const label of [BY_HAWKS, 'Forfeit by Demo Eagles', BY_BOTH])
      expect(find(label), label).not.equals(undefined)
    await unmount()
    await open(world({ teamIds: [away.id], both: false }))
    expect(find(BY_HAWKS)).equals(undefined)
    expect(find('Forfeit by Demo Eagles')).not.equals(undefined)
    expect(find(BY_BOTH)).equals(undefined)
  })

  it('opens without the section when nothing is allowed or the server has no such read', async () => {
    await open(world(nothing))
    expect(find('Save')).not.equals(undefined)
    expect(shown()).not.includes('FORFEIT')
    await unmount()
    const old = world()
    old.client.gameForfeit = async () => {
      throw new HttpError('notFound', 'No such route')
    }
    await open(old)
    expect(find('Save')).not.equals(undefined)
    expect(shown()).not.includes('FORFEIT')
  })

  it('names the winner, the score and what follows, then holds the forfeit', async () => {
    const w = world()
    await open(w)
    await press(BY_HAWKS)
    expect(shown()).includes('Record a forfeit by Demo Hawks?')
    expect(shown()).includes('Demo Eagles win 7–0')
    expect(shown()).includes('Plays already scored are kept')
    expect(shown()).includes('You can undo this here')
    expect(shown()).not.includes('once its start time passes')
    await confirm('Confirm forfeit by Demo Hawks')
    expect(w.sent).deep.equals([{ forfeitingTeamId: home.id }])
    expect(shown()).includes('Demo Hawks forfeited7–0')
    expect(find(BY_BOTH)).equals(undefined)
  })

  it('says how a double forfeit counts, and that a game ahead counts later', async () => {
    const w = world()
    w.now.game.startAt = new Date(Date.now() + 86_400_000).toISOString()
    await open(w)
    await press(BY_BOTH)
    expect(shown()).includes('Demo Eagles and Demo Hawks both forfeit')
    expect(shown()).includes('0–0, a loss for both teams')
    expect(shown()).includes('once its start time passes')
    await confirm('Confirm forfeit by both teams')
    expect(w.sent).deep.equals([{ both: true }])
    expect(shown()).includes('Both teams forfeited0–0')
  })

  it('holds the swap and Counts in after a forfeit, and frees both on undo, keeping the draft', async () => {
    const w = world()
    await open(w)
    await fill('Notes (optional)', 'Bring ice')
    await press(BY_HAWKS)
    await confirm('Confirm forfeit by Demo Hawks')
    expect(shown()).includes(SWAP_SCORED_ELSEWHERE)
    expect(disabled('Swap home and away')).equals(true)
    expect(shown()).includes('Counts in can change only before the first pitch')
    expect(shown()).includes('Bring ice')
    await press('Undo forfeit')
    expect(shown()).includes('Undo this forfeit?')
    expect(shown()).includes('with its played score')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="confirm-forfeit-undo"]')!
        .click()
    })
    await animationsEnd()
    await settle()
    expect(w.sent[1]).equals('undo')
    expect(shown()).not.includes(SWAP_SCORED_ELSEWHERE)
    expect(disabled('Swap home and away')).equals(false)
    expect(find(BY_HAWKS)).not.equals(undefined)
    expect(shown()).includes('Bring ice')
    // The edit is still an edit: Counts in waits for it to be saved.
    expect(shown()).includes('Save or cancel your changes')
    // The edit taken back, nothing holds it.
    await fill('Notes (optional)', 'Bring water')
    await settle(600)
    expect(shown()).not.includes('Save or cancel your changes')
    expect(shown()).not.includes('Counts in can change only before')
  })

  it('takes a reopen and its open question away with a forfeit, and offers it again on undo, for the plays as they then stand', async () => {
    const w = world()
    const scheduling = w.client.gameScheduling.bind(w.client)
    let generation = 1
    w.client.gameScheduling = async id => {
      const read = await scheduling(id)
      return {
        ...read,
        plays: { ...read.plays!, generation },
        ...(w.now.read.result == null
          ? { reopen: { effect: 'undo', atBats: 5, innings: 2 } }
          : {})
      }
    }
    const confirmed: unknown[] = []
    w.client.reopenGame = async (_id, body) => {
      confirmed.push(body)
      return { status: 'inProgress', generation, reopened: true }
    }
    await open(w)
    await press('Reopen game')
    expect(shown()).includes('Reopen this game?')
    await press(BY_HAWKS)
    await confirm('Confirm forfeit by Demo Hawks')
    await settle(600)
    expect(find('Reopen game')).equals(undefined)
    expect(shown()).not.includes('Reopen this game?')
    generation = 2
    await press('Undo forfeit')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="confirm-forfeit-undo"]')!
        .click()
    })
    await animationsEnd()
    await settle(600)
    // The offer is back; the question waits to be asked again.
    expect(find('Reopen game')).not.equals(undefined)
    expect(shown()).not.includes('Reopen this game?')
    await press('Reopen game')
    await press('Confirm reopen')
    expect(confirmed).deep.equals([
      { effect: 'undo', playsDigest: 'd'.repeat(64), generation: 2 }
    ])
  })

  it('says a swap is held only once the section has swapped its rows, however soon the game is read', async () => {
    const w = world()
    await open(w)
    let answered = 0
    let said = 0
    const forfeitGame = w.client.forfeitGame.bind(w.client)
    w.client.forfeitGame = async (...args) => {
      const answer = await forfeitGame(...args)
      answered = performance.now()
      return answer
    }
    const watcher = new MutationObserver(() => {
      if (said === 0 && shown().includes(SWAP_SCORED_ELSEWHERE))
        said = performance.now()
    })
    watcher.observe(document.body, { childList: true, subtree: true })
    await press(BY_HAWKS)
    await confirm('Confirm forfeit by Demo Hawks')
    watcher.disconnect()
    expect(answered).greaterThan(0)
    // A timer may be told of a millisecond early.
    expect(said - answered).at.least(FORFEIT_SWAP_MS - 2)
  })

  it('shows a held forfeit the caller may not undo with no action', async () => {
    const w = world()
    await w.client.forfeitGame('game_demo', { forfeitingTeamId: away.id })
    w.now.read = { ...w.now.read, undo: false }
    await open(w)
    expect(shown()).includes('Demo Eagles forfeited7–0')
    expect(find('Undo forfeit')).equals(undefined)
  })

  it('keeps a refusal retryable and sends one request for two presses', async () => {
    const w = world()
    await open(w)
    let refuse: () => void = () => undefined
    w.next = async () => {
      await new Promise((_resolve, reject) => {
        refuse = () => {
          reject(new HttpError('forbidden', 'Not your game to forfeit'))
        }
      })
    }
    await press(BY_HAWKS)
    const button = find('Confirm forfeit by Demo Hawks')!
    await act(async () => {
      button.click()
      button.click()
    })
    expect(w.sent).length(1)
    await act(async () => {
      refuse()
    })
    await settle()
    expect(shown()).includes('Not your game to forfeit')
    expect(find(BY_HAWKS)).not.equals(undefined)
    await confirm('Confirm forfeit by Demo Hawks')
    expect(w.sent).length(2)
    expect(shown()).includes('Demo Hawks forfeited')
  })

  it('is held while the form saves', async () => {
    const w = world()
    await open(w)
    let finish: () => void = () => undefined
    const propose = w.client.proposeGame.bind(w.client)
    w.client.proposeGame = async body => {
      await new Promise<void>(resolve => {
        finish = resolve
      })
      return await propose(body)
    }
    expect(disabled(BY_HAWKS)).equals(false)
    await press('Save')
    expect(disabled(BY_HAWKS)).equals(true)
    expect(disabled(BY_BOTH)).equals(true)
    await act(async () => {
      finish()
    })
    await settle()
    expect(disabled(BY_HAWKS)).equals(false)
  })

  it('is held while the game moves to another division', async () => {
    const w = world()
    await open(w)
    let refuse: () => void = () => undefined
    w.client.moveGameDivision = async () =>
      await new Promise((_resolve, reject) => {
        refuse = () => {
          reject(new Error('The move was refused.'))
        }
      })
    await press('Counts in Demo South')
    expect(disabled(BY_HAWKS)).equals(true)
    expect(disabled(BY_BOTH)).equals(true)
    await act(async () => {
      refuse()
    })
    await settle()
    expect(shown()).includes('The move was refused.')
    expect(disabled(BY_HAWKS)).equals(false)
    expect(w.sent).deep.equals([])
  })

  it('is held while a saved swap asks whether the game moves too', async () => {
    const w = world()
    w.client.swapGameSides = async (_id, body) => {
      w.swaps.push(body)
      return {
        homeTeamId: away.id,
        awayTeamId: home.id,
        generation: 3,
        reset: { atBats: 0, innings: 0 },
        lineupsDigest: 'swapped'
      }
    }
    await open(w)
    await press('Swap home and away')
    await press('Save')
    await settle()
    expect(w.swaps).length(1)
    expect(find('Move to Demo South')).not.equals(undefined)
    expect(disabled(BY_HAWKS)).equals(true)
    expect(disabled(BY_BOTH)).equals(true)
  })

  it('opens on Retry after the game could not be read', async () => {
    const w = world()
    const read = w.client.gameScheduling.bind(w.client)
    w.client.gameScheduling = async () => {
      throw new Error('No answer.')
    }
    await open(w)
    expect(shown()).includes('No answer.')
    w.client.gameScheduling = read
    await press('Retry game settings')
    await settle()
    expect(shown()).not.includes('No answer.')
    expect(find(BY_HAWKS)).not.equals(undefined)
  })

  it('keeps the held line when the refresh fails, with a Reload that reads again', async () => {
    const w = world()
    await open(w)
    w.next = async () => {
      w.now.failing = true
    }
    await press(BY_HAWKS)
    await confirm('Confirm forfeit by Demo Hawks')
    expect(shown()).includes('Demo Hawks forfeited')
    expect(shown()).includes('The game could not be read.')
    w.now.failing = false
    await press('Reload game settings')
    await settle()
    expect(shown()).not.includes('The game could not be read.')
    expect(shown()).includes('Demo Hawks forfeited')
  })

  it('leaves a change somebody else made for Save to be refused by', async () => {
    for (const other of [
      { notes: 'Moved to the far lot' },
      { venue: 'Else' }
    ]) {
      const w = world()
      await open(w)
      w.next = async () => {
        w.now.game = { ...w.now.game, ...other }
        w.now.version = 'b'.repeat(64)
      }
      await press(BY_HAWKS)
      await confirm('Confirm forfeit by Demo Hawks')
      await fill('Notes (optional)', 'Bring ice')
      await press('Save')
      await settle()
      expect(w.proposals.map(sent => sent.expected)).deep.equals([
        'a'.repeat(64)
      ])
      expect(w.saved).deep.equals([])
      expect(shown()).includes('This game changed')
      await unmount()
    }
  })

  it('still swaps the sides this form shows after somebody else swapped them', async () => {
    const w = world()
    await open(w)
    w.next = async () => {
      w.now.game = {
        ...w.now.game,
        homeTeamId: away.id,
        awayTeamId: home.id
      }
      w.now.version = 'b'.repeat(64)
    }
    await press(BY_HAWKS)
    await confirm('Confirm forfeit by Demo Hawks')
    await press('Undo forfeit')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="confirm-forfeit-undo"]')!
        .click()
    })
    await animationsEnd()
    await settle()
    await press('Swap home and away')
    await press('Save')
    await settle()
    expect(w.swaps).length(1)
    expect(w.swaps[0]).deep.includes({
      homeTeamId: home.id,
      awayTeamId: away.id
    })
  })

  it('is off with no connection, and says when it is back', async () => {
    const phone = new CachingClient({
      baseUrl: '/api/v1',
      openCache: async () => {
        throw new Error('No cache in this test')
      },
      outbox: { setTimer: () => 0, clearTimer: () => undefined },
      fetch: async () => {
        throw new TypeError('Network request failed')
      }
    })
    const w = world({}, phone)
    let tell: (offline: boolean) => void = () => undefined
    phone.subscribeOffline = heard => {
      tell = heard
      return () => undefined
    }
    await open(w)
    expect(disabled(BY_HAWKS)).equals(false)
    // Lost while the sheet is up: the request says so, and nothing changes.
    w.next = async () => {
      throw new HttpError('offline', 'Failed to fetch')
    }
    await press(BY_HAWKS)
    await press('Confirm forfeit by Demo Hawks')
    await settle()
    expect(shown()).includes(OFFLINE_CREATE_MESSAGE)
    expect(find('Undo forfeit')).equals(undefined)
    await press('Cancel')
    await animationsEnd()
    await act(async () => {
      tell(true)
    })
    await settle()
    expect(shown()).includes(OFFLINE_CREATE_MESSAGE)
    expect(disabled(BY_HAWKS)).equals(true)
    // Laid out, the line has a height to shrink from as it goes.
    await layOutAll()
    await act(async () => {
      tell(false)
    })
    expect(goingOut(OFFLINE_CREATE_MESSAGE), 'the line leaves').equals(true)
    await settle()
    expect(disabled(BY_HAWKS)).equals(false)
  })

  it('takes what may be done next from the answer alone', () => {
    const result = {
      kind: 'forfeit' as const,
      forfeitingTeamId: home.id,
      homeScore: 0,
      awayScore: 7
    }
    const held = afterForfeit(allowed, {
      status: 'final',
      officialResult: result
    })
    expect(held).deep.equals({ ...allowed, result, undo: true })
    expect(
      afterForfeit(held, { status: 'scheduled', officialResult: null })
    ).deep.equals(allowed)
  })
})

describe('Game Settings for somebody who may only forfeit', () => {
  let restore: () => void
  beforeEach(() => {
    restore = preferMotion(false)
  })
  afterEach(async () => {
    await unmount()
    restore()
  })

  it('shows the teams and the section, and nothing of notes, address or arrival', async () => {
    const w = world()
    w.now.refuses = true
    await open(w)
    expect(shown()).includes('Demo Hawks')
    expect(shown()).includes('Demo Eagles')
    expect(find(BY_HAWKS)).not.equals(undefined)
    expect(document.querySelectorAll('input, textarea')).length(0)
    expect(shown()).includes('March 2')
    for (const word of ['Bring water', '1 Demo Way', 'Demo Field', 'rrival'])
      expect(text(), word).not.includes(word)
    for (const label of ['Save', 'Swap home and away'])
      expect(find(label), label).equals(undefined)
    await press('Back')
    expect(w.backs).equals(1)
  })

  it('forfeits, says how the game stands, and undoes it', async () => {
    const w = world()
    w.now.refuses = true
    await open(w)
    expect(shown()).not.includes('FORFEIT 7–0')
    await press(BY_HAWKS)
    await confirm('Confirm forfeit by Demo Hawks')
    expect(shown()).includes('Demo Hawks forfeited7–0')
    expect(shown()).includes('FORFEIT 7–0')
    await press('Undo forfeit')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="confirm-forfeit-undo"]')!
        .click()
    })
    await animationsEnd()
    await settle()
    expect(find(BY_HAWKS)).not.equals(undefined)
    expect(shown()).not.includes('FORFEIT 7–0')
  })

  it('keeps the held line when its refresh fails, and reads again on Reload', async () => {
    const w = world()
    w.now.refuses = true
    await open(w)
    w.next = async () => {
      w.now.failing = true
    }
    await press(BY_HAWKS)
    await confirm('Confirm forfeit by Demo Hawks')
    expect(shown()).includes('Demo Hawks forfeited')
    expect(shown()).includes('The game could not be read.')
    w.now.failing = false
    await press('Reload game settings')
    await settle()
    expect(shown()).not.includes('The game could not be read.')
    expect(shown()).includes('FORFEIT 7–0')
  })

  it('is refused as before when nothing is allowed', async () => {
    const w = world(nothing)
    w.now.refuses = true
    await open(w)
    expect(shown()).includes('Only a scheduler may see this')
    expect(find('Retry game settings')).not.equals(undefined)
  })
})
