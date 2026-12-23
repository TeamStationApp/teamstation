import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { asGameScheduleProposal } from '../../common/gameApprovals'
import { asGroupDetail } from '../../common/publicGroups'
import { propsAround } from '../../test/drawnProps'
import {
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  byId,
  cameIn,
  fadesOut,
  fadingView,
  shrinksAway,
  tap
} from '../../test/motionDom'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { GroupGameSchedule } from './GroupGameSchedule'

const proposal = (
  requestId: string,
  homeTeamId: string,
  awayTeamId: string
): ReturnType<typeof asGameScheduleProposal> =>
  asGameScheduleProposal({
    requestId,
    gameId: null,
    game: {
      homeTeamId,
      awayTeamId,
      divisionId: 'division-1',
      startAt: '2027-04-03T14:00:00.000Z',
      venue: 'Field 2',
      outsideTournament: null,
      status: 'scheduled'
    },
    previous: null,
    status: 'pending',
    sentAt: '2027-01-01T00:00:00.000Z',
    canDelete: false,
    version: null
  })

function fixture(rows: Array<ReturnType<typeof asGameScheduleProposal>>): {
  client: TeamStationClient
  read: string[]
} {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const read: string[] = []
  client.gameProposals = async () => rows
  client.group = async ref => {
    read.push(ref.id)
    return asGroupDetail({
      group: {
        kind: 'team',
        id: ref.id,
        name: 'Ravens',
        imageUrl: null,
        locality: null,
        startsOn: null,
        endsOn: null
      },
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      games: [],
      staff: [],
      canManage: true,
      nonMemberView: false,
      canViewPrivate: true
    })
  }
  return { client, read }
}

describe('GroupGameSchedule with an open side', () => {
  afterEach(unmount)

  it('names an open side TBD, reads only the named team, and links no team', async () => {
    const f = fixture([proposal('request-1', 'team-ravens', '')])
    await mount(
      <GroupGameSchedule
        client={f.client}
        groupRef={{ kind: 'team', id: 'team-ravens' }}
        onRequest={() => undefined}
      />
    )
    await settle()
    expect(text()).includes('TBD at Ravens')
    expect(f.read).deep.equals(['team-ravens'])
    expect(document.querySelectorAll('[role="link"], a[href]').length).equals(0)
  })

  it('names both sides TBD and reads no team when both are open', async () => {
    const f = fixture([proposal('request-2', '', '')])
    await mount(
      <GroupGameSchedule
        client={f.client}
        groupRef={{ kind: 'division', id: 'division-1' }}
        onRequest={() => undefined}
      />
    )
    await settle()
    expect(text()).includes('TBD at TBD')
    expect(f.read).deep.equals([])
  })
})

describe('GroupGameSchedule as its proposals change', () => {
  let still: (() => void) | undefined
  let unsized: (() => void) | undefined
  afterEach(async () => {
    await unmount()
    still?.()
    unsized?.()
    still = undefined
    unsized = undefined
  })
  type Row = ReturnType<typeof asGameScheduleProposal>
  const first = proposal('first', 'team-ravens', '')
  const second = proposal('second', '', 'team-ravens')
  const declined = (row: Row): Row => ({
    ...row,
    status: 'declined',
    canDelete: true
  })

  /** Shows these proposals; `now` has the next read find others. */
  async function shows(rows: Row[]): Promise<{
    client: TeamStationClient
    set: (next: Row[]) => void
    now: (next: Row[]) => Promise<void>
    reads: () => Promise<void>
  }> {
    const notices = new ScreenNotices()
    const { client } = fixture(rows)
    const set = (next: Row[]): void => {
      client.gameProposals = async () => next
    }
    await mount(
      <NoticesProvider notices={notices}>
        <GroupGameSchedule
          client={client}
          groupRef={{ kind: 'team', id: 'team-ravens' }}
          onRequest={() => undefined}
        />
      </NoticesProvider>
    )
    await settle(300)
    const reads = async (): Promise<void> => {
      await notices.changed()
      await settle(0)
    }
    return {
      client,
      set,
      now: async next => {
        set(next)
        await reads()
      },
      reads
    }
  }

  it('grows a new card in and shrinks an answered one away, the heading with the last', async () => {
    still = preferMotion(false)
    const { now } = await shows([first])
    expect(byId('game-proposals-heading')).not.equals(null)
    const kept = byId('game-proposal-first')
    await now([second, first])
    expect(byId('game-proposal-second')).not.equals(null)
    expect(byId('game-proposal-first')).equals(kept)
    await settle(300)
    await shrinksAway('game-proposal-second', async () => {
      await now([first])
    })
    await shrinksAway('game-proposals-heading', async () => {
      await now([])
    })
    expect(byId('game-proposal-first')).equals(null)
  })

  it('brings the first reading’s cards with the page, and draws none again for a reading that says the same', async () => {
    still = preferMotion(false)
    const Real = Intl.DateTimeFormat
    let formatters = 0
    Intl.DateTimeFormat = class extends Real {
      constructor(...args: ConstructorParameters<typeof Real>) {
        super(...args)
        formatters++
      }
    } as unknown as typeof Real
    try {
      const { now } = await shows([first, second])
      // One formatter for the reading, not one a card.
      expect(formatters).equals(1)
      const card = (id: string): Record<string, unknown> =>
        propsAround(byId(`game-proposal-${id}`)!, 'gapBefore')!
      expect(card('first').appear).equals(false)
      expect(card('second').appear).equals(false)
      const drawn = card('first')
      await now([{ ...first }, declined(second)])
      expect(card('first')).equals(drawn)
      expect(byId('game-proposal-status-second')!.textContent).equals(
        'Declined'
      )
    } finally {
      Intl.DateTimeFormat = Real
    }
  })

  it('keeps a declined card and fades its status, its Delete button growing in', async () => {
    const { now } = await shows([first, second])
    const card = byId('game-proposal-first')
    const status = byId('game-proposal-status-first')!
    expect(cameIn(status)).equals(false)
    // The status stands in a view that eases its height.
    expect(fadingView(status.parentElement!)).not.equals(fadingView(status))
    await fadesOut(status, async () => {
      await now([declined(first), second])
    })
    expect(byId('game-proposal-first')).equals(card)
    expect(byId('game-proposal-status-first')!.textContent).equals('Declined')
    expect(cameIn(byId('game-proposal-status-first'))).equals(true)
    expect(byId('game-proposal-delete-first')!.style.animationName).equals(
      'FadeIn'
    )
    expect(byId('game-proposal-delete-second')).equals(null)
  })

  it('draws a deleted entry until it has gone, and brings in what else changed', async () => {
    still = preferMotion(false)
    const { client, set } = await shows([declined(first)])
    const removed: string[] = []
    client.deleteDeclinedGame = async id => {
      removed.push(id)
      set([second])
    }
    await shrinksAway('game-proposal-first', async () => {
      await press('Delete declined entry')
    })
    expect(removed).deep.equals(['first'])
    expect(byId('game-proposal-second')!.textContent).includes('Ravens at TBD')
  })

  it('eases only as many cards as fit the screen when a failed read takes them all, and one alone anywhere', async () => {
    still = preferMotion(false)
    const page = document.documentElement
    Object.defineProperty(page, 'clientHeight', {
      configurable: true,
      value: 720
    })
    unsized = () => {
      delete (page as { clientHeight?: number }).clientHeight
      window.dispatchEvent(new window.Event('resize'))
    }
    window.dispatchEvent(new window.Event('resize'))
    const rows = Array.from({ length: 60 }, (_, at) =>
      proposal(`row-${at}`, 'team-ravens', '')
    )
    const { client, now, reads } = await shows(rows)
    const leaves = (at: number): unknown => {
      const card = byId(`game-proposal-row-${at}`)
      return card == null
        ? 'gone'
        : propsAround(card, 'gapBefore')!.leavesAtOnce
    }
    // One answered far down the list eases: its reader may be looking at it.
    await shrinksAway('game-proposal-row-59', async () => {
      await now(rows.slice(0, 59))
    })
    client.gameProposals = async () => {
      throw new Error('Load offline')
    }
    await reads()
    expect(text()).includes('Load offline')
    expect(leaves(0)).equals(false)
    expect(leaves(9)).equals(false)
    expect(leaves(10)).equals('gone')
    expect(leaves(58)).equals('gone')
    await settle(400)
    expect(byId('game-proposal-row-0')).equals(null)
  })

  it('takes no tap on a card’s buttons while another comes or goes', async () => {
    still = preferMotion(false)
    const { client, now, set } = await shows([declined(first)])
    const removed: string[] = []
    client.deleteDeclinedGame = async id => {
      removed.push(id)
      set([declined(second)])
    }
    const remove = 'Delete declined entry'
    await settle(300)
    // What a read finds unchanged moves nothing.
    await now([declined(first)])
    expect(await tap(find(remove))).equals(true)
    // The next entry stands where the deleted one stood: a second tap there
    // deletes nothing.
    const next = byId('game-proposal-delete-second')!
    expect(await tap(next.querySelector('[role="button"]'))).equals(false)
    expect(removed).deep.equals(['first'])
    await settle(400)
    expect(await tap(find('Open game proposal'))).equals(true)
  })

  it('shows a failed read on a line that comes and goes', async () => {
    still = preferMotion(false)
    const { client, set } = await shows([first])
    client.gameProposals = async () => {
      throw new Error('Load offline')
    }
    client.deleteDeclinedGame = async () => undefined
    await unmount()
    await mount(
      <GroupGameSchedule
        client={client}
        groupRef={{ kind: 'team', id: 'team-ravens' }}
        onRequest={() => undefined}
      />
    )
    await settle(300)
    expect(byId('game-proposals-error')!.textContent).includes('Load offline')
    set([first])
    await shrinksAway('game-proposals-error', async () => {
      await press('Retry game proposals')
      await act(async () => undefined)
    })
    expect(text()).includes('TBD at Ravens')
  })
})
