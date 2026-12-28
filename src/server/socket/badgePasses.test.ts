import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { ROLES } from '../../common/roles'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as inbox from '../notifications/inbox'
import {
  badgeAudienceOf,
  type BadgeHolder,
  BadgePasses,
  badgeReach,
  PASS_NOTICES
} from './badgePasses'

const holder = (userId: string, isAdmin = false): BadgeHolder => ({
  actor: { userId, isAdmin }
})

type Held = Partial<
  Record<
    'admin' | 'coach' | 'assistant' | 'scorekeeper',
    { team?: string; division?: string; league?: string }
  >
>

/** The roles of a person who holds these and no other. */
function roles(held: Held, isAdmin = false): access.RoleScopes {
  const empty = Object.fromEntries(
    ROLES.map(role => {
      const at = held[role as keyof Held]
      return [
        role,
        {
          teamIds: new Set(at?.team == null ? [] : [at.team]),
          divisionIds: new Set(at?.division == null ? [] : [at.division]),
          leagueIds: new Set(at?.league == null ? [] : [at.league])
        }
      ]
    })
  )
  return { ...empty, isAdmin } as unknown as access.RoleScopes
}

/** Answers `roleScopesForUsers` from these people, and says who it was asked. */
function withRoles(people: Record<string, access.RoleScopes>): {
  asked: () => string[][]
} {
  const read = mock.method(
    access,
    'roleScopesForUsers',
    async (_db: unknown, userIds: readonly string[]) =>
      new Map(userIds.flatMap(id => (id in people ? [[id, people[id]]] : [])))
  )
  return {
    asked: () => read.mock.calls.map(call => [...(call.arguments[1] ?? [])])
  }
}

describe('who a set of bell notices names', () => {
  it('is each person, side and request once, whatever fields a notice leaves out', () => {
    expect(
      badgeAudienceOf([
        { r: 'r1', u: ['a'], s: [] },
        { r: 'r1', u: ['a'], s: [['team', 't1']] },
        {
          r: 'r2',
          u: ['b', 'a'],
          s: [
            ['team', 't1'],
            ['division', 't1']
          ]
        },
        { s: [['user', 'c']] },
        { u: ['d'] }
      ])
    ).deep.equals({
      users: ['a', 'b', 'd'],
      sides: [
        ['team', 't1'],
        ['division', 't1'],
        ['user', 'c']
      ],
      requests: ['r1', 'r2']
    })
    expect(badgeAudienceOf([])).deep.equals({
      users: [],
      sides: [],
      requests: []
    })
  })
})

describe('whom a set of bell notices reaches', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('is everybody who may answer: each side’s staff, its keeper’s admins, the people named and site admins, never a plain member', async () => {
    withRoles({
      siteAdminByRole: roles({}, true),
      teamAdmin: roles({ admin: { team: 't1' } }),
      coach: roles({ coach: { team: 't1' } }),
      assistant: roles({ assistant: { team: 't1' } }),
      scorekeeper: roles({ scorekeeper: { team: 't1' } }),
      otherCoach: roles({ coach: { team: 't9' } }),
      divisionAdmin: roles({ admin: { division: 'd1' } }),
      divisionCoach: roles({ coach: { division: 'd1' } }),
      leagueAdmin: roles({ admin: { league: 'l1' } }),
      keepingTeam: roles({ admin: { team: 'k1' } }),
      keepingDivision: roles({ admin: { division: 'k2' } }),
      keepingLeague: roles({ admin: { league: 'k3' } }),
      member: roles({})
    })
    const people = [
      'siteAdminByRole',
      'teamAdmin',
      'coach',
      'assistant',
      'scorekeeper',
      'otherCoach',
      'divisionAdmin',
      'divisionCoach',
      'leagueAdmin',
      'keepingTeam',
      'keepingDivision',
      'keepingLeague',
      'member',
      'sideItself',
      'gone',
      'named'
    ]
    const told: string[] = []
    await withQueryReplies(
      [
        [
          'from "teams"',
          [
            { custodian_type: 'team', custodian_id: 'k1' },
            { custodian_type: 'division', custodian_id: 'k2' },
            { custodian_type: 'league', custodian_id: 'k3' },
            { custodian_type: 'league', custodian_id: null }
          ],
          q => {
            expect(q.parameters).deep.include(['t1', 't2'])
          }
        ]
      ],
      async db => {
        await badgeReach(
          db,
          {
            users: ['named'],
            sides: [
              ['team', 't1'],
              ['team', 't2'],
              ['division', 'd1'],
              ['league', 'l1'],
              ['user', 'sideItself']
            ]
          },
          () => [
            holder('siteAdminBySession', true),
            ...people.map(id => holder(id))
          ],
          each => {
            told.push(each.actor.userId)
          }
        )
      }
    )
    expect(told).to.have.length(new Set(told).size)
    expect(told).to.have.members([
      'named',
      'siteAdminBySession',
      'siteAdminByRole',
      'teamAdmin',
      'coach',
      'assistant',
      'divisionAdmin',
      'leagueAdmin',
      'keepingTeam',
      'keepingDivision',
      'keepingLeague',
      'sideItself'
    ])
  })

  it('reads no roles when there is no side, or nobody but the people named holds the bell', async () => {
    const { asked } = withRoles({})
    const told: string[] = []
    const tell = (each: BadgeHolder): void => {
      told.push(each.actor.userId)
    }
    await withQueryReplies([], async db => {
      await badgeReach(
        db,
        { users: ['a'] },
        () => [holder('a'), holder('b')],
        tell
      )
      await badgeReach(
        db,
        { users: ['a'], sides: [['team', 't1']] },
        () => [holder('a')],
        tell
      )
      await badgeReach(
        db,
        { users: [], sides: [['team', 't1']] },
        () => [],
        tell
      )
    })
    expect(told).deep.equals(['a', 'a'])
    expect(asked()).deep.equals([])
  })

  it('asks who holds the bell once the requests are read, and tells the named before it reads roles', async () => {
    const steps: string[] = []
    mock.method(
      inbox,
      'requestAnswerers',
      async (_db: unknown, ids: readonly string[]) => {
        steps.push(`requests ${ids.join(' ')}`)
        return { userIds: ['answerer'], divisionIds: ['d1'] }
      }
    )
    mock.method(
      access,
      'roleScopesForUsers',
      async (_db: unknown, userIds: readonly string[]) => {
        steps.push(`roles ${userIds.join(' ')}`)
        return new Map([
          ['divisionAdmin', roles({ admin: { division: 'd1' } })]
        ])
      }
    )
    await withQueryReplies([], async db => {
      await badgeReach(
        db,
        { users: ['sender'], requests: ['r1', 'r2'] },
        () => {
          steps.push('holders')
          return ['sender', 'answerer', 'divisionAdmin', 'divisionAdmin'].map(
            id => holder(id)
          )
        },
        each => {
          steps.push(`tell ${each.actor.userId}`)
        }
      )
    })
    expect(steps).deep.equals([
      'requests r1 r2',
      'holders',
      'tell sender',
      'tell answerer',
      'roles divisionAdmin',
      // Two sockets of one person.
      'tell divisionAdmin',
      'tell divisionAdmin'
    ])
  })
})

/** Lets every promise already settled run what waits on it. */
const turn = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

/** Passes the test ends by hand, in the order they started. */
function byHand(): {
  passes: BadgePasses
  /** The requests each pass was asked, in order. */
  asked: string[][]
  logged: string[]
  /** Ends the pass under way, and lets the next start. */
  end: (error?: Error) => Promise<void>
} {
  const asked: string[][] = []
  const logged: string[] = []
  let running: { end: (error?: Error) => void } | undefined
  const passes = new BadgePasses({
    answer: async ({ requests }) => {
      if (running != null) throw new Error('two passes at once')
      asked.push([...(requests ?? [])])
      await new Promise<void>((resolve, reject) => {
        running = {
          end: error => {
            running = undefined
            if (error == null) resolve()
            else reject(error)
          }
        }
      })
    },
    log: message => {
      logged.push(message)
    }
  })
  return {
    passes,
    asked,
    logged,
    end: async error => {
      if (running == null) throw new Error('no pass is running')
      running.end(error)
      await turn()
    }
  }
}

describe('passes over the bell notices', () => {
  it('answer all that arrived together at once, and one that arrives meanwhile in the next, never two at a time', async () => {
    const { passes, asked, logged, end } = byHand()
    passes.add({ r: 'r1' })
    passes.add({ r: 'r2' })
    passes.add({ r: 'r1' })
    expect(asked, 'nothing before the turn ends').deep.equals([])
    await turn()
    expect(asked).deep.equals([['r1', 'r2']])
    passes.add({ r: 'r3' })
    passes.add({ r: 'r1' })
    await turn()
    expect(asked, 'the running pass is not joined').deep.equals([['r1', 'r2']])
    await end()
    expect(asked).deep.equals([
      ['r1', 'r2'],
      ['r3', 'r1']
    ])
    await end()
    expect(asked, 'nothing waits').to.have.length(2)
    passes.add({ r: 'r4' })
    await turn()
    expect(asked[2]).deep.equals(['r4'])
    await end()
    expect(logged).deep.equals([])
  })

  it('answer no more than a pass’s notices at a time', async () => {
    const { passes, asked, end } = byHand()
    for (let i = 0; i <= PASS_NOTICES; i++) passes.add({ r: `r${i}` })
    await turn()
    expect(asked.map(ids => ids.length)).deep.equals([PASS_NOTICES])
    await end()
    expect(asked.map(ids => ids.length)).deep.equals([PASS_NOTICES, 1])
    expect(asked[1]).deep.equals([`r${PASS_NOTICES}`])
    await end()
    expect(asked).to.have.length(2)
  })

  it('try a failed pass’s notices once more, with those that came since, then drop them', async () => {
    const { passes, asked, logged, end } = byHand()
    passes.add({ r: 'r1' })
    passes.add({ r: 'r2' })
    await turn()
    passes.add({ r: 'r3' })
    await end(new Error('no connection'))
    expect(logged).to.have.length(1)
    expect(logged[0]).contains('2').and.contains('no connection')
    expect(asked[1]).deep.equals(['r1', 'r2', 'r3'])
    await end(new Error('no connection'))
    expect(logged).to.have.length(2)
    expect(asked[2], 'only the newer one has a try left').deep.equals(['r3'])
    await end(new Error('no connection'))
    expect(logged).to.have.length(3)
    expect(asked, 'nothing left to try').to.have.length(3)
    passes.add({ r: 'r4' })
    await turn()
    expect(asked[3]).deep.equals(['r4'])
    await end()
    expect(asked).to.have.length(4)
    expect(logged).to.have.length(3)
  })

  it('stop at the close: what waits is forgotten, a failed pass is not tried again, and nothing more is taken', async () => {
    for (const error of [undefined, new Error('the pool is gone')]) {
      const { passes, asked, logged, end } = byHand()
      passes.add({ r: 'r1' })
      await turn()
      passes.add({ r: 'r2' })
      passes.close()
      passes.add({ r: 'r3' })
      await end(error)
      expect(asked).deep.equals([['r1']])
      expect(logged).to.have.length(error == null ? 0 : 1)
      passes.add({ r: 'r4' })
      await turn()
      expect(asked).to.have.length(1)
    }
    // Closed before its first pass began.
    const { passes, asked } = byHand()
    passes.add({ r: 'r1' })
    passes.close()
    await turn()
    expect(asked).deep.equals([])
  })
})
