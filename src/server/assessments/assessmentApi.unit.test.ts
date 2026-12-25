import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { type Request, type Response, Router } from 'express'
import type { CompiledQuery, Kysely } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { RatingDefinition } from '../../common/assessmentRubric'
import type { AssessmentResults } from '../../common/leagueAssessments'
import { type QueryStep, withQueryReplies } from '../../test/queryReplies'
import * as scopes from '../access'
import type { Database } from '../db/database'
import * as rights from '../groups/rights'
import { imageUrl } from '../media/imageUrls'
import { registerLeagueAssessmentRoutes } from '../routes/leagueAssessments'
import { PERSON_ASSOCIATIONS_MAX } from '../search/engine'
import * as names from '../users/nameBook'
import * as affiliations from '../users/personAffiliations'
import { assessmentPaths } from './openApi'

const user = { userId: 'assessor', isAdmin: false, scopes: [] }
const ratings: RatingDefinition[] = [
  {
    id: 'run',
    letter: 'A',
    name: 'Run',
    description: '',
    type: 'integer',
    minimum: 0,
    maximum: 5
  },
  {
    id: 'scale',
    letter: 'B',
    name: 'Scaled',
    description: '',
    type: 'formula',
    formula: '=A/2'
  },
  {
    id: 'note',
    letter: 'C',
    name: 'Field notes',
    description: '',
    type: 'text'
  }
]
const migratedRubric = ratings.map(field => ({
  ...field,
  origin: 'legacy:' + JSON.stringify(['spring', field.id])
}))
const record = {
  id: 'spring',
  league_id: 'league1',
  season_id: 'season',
  name: 'Spring',
  state: 'open',
  version: 5,
  rubric: ratings,
  created_at: new Date('2025-01-01'),
  closed_at: null,
  closed_by: null,
  first_entry_at: null
}
const season: QueryStep = [
  'from "seasons"',
  [{ id: 'season', name: 'Spring 2027' }]
]
const lock: QueryStep = ['pg_advisory_xact_lock_shared', []]
const row: QueryStep = ['for update', [record]]
/** Adding or numbering a player holds off account merges first. */
const merges: QueryStep = ['pg_advisory_xact_lock_shared', []]
/** Whoever joins an assessment joins its season. */
const joins = (userId: string): QueryStep => [
  'insert into season_players',
  [{ user_id: userId }],
  q => expect(q.parameters).deep.includes([userId])
]
const setupRow: QueryStep = ['for update', [{ ...record, state: 'setup' }]]
const changed: QueryStep = ['update "league_assessments" set "version"', []]
const assigned: QueryStep = [
  'from "assessment_assessors" as "s"',
  [{ user_id: 'assessor' }]
]
const player: QueryStep = ['from "assessment_players"', [{ user_id: 'runner' }]]
const selected: QueryStep = ['from "users"', [{ id: 'runner' }]]
const collection = '/leagues/league1/assessments'
const space = {
  endpoint: 'https://media.example.test',
  region: 'test',
  bucket: 'media',
  accessKeyId: 'key',
  secretAccessKey: 'secret'
}
const url = collection + '/spring'

async function request(
  db: Kysely<Database>,
  method: string,
  path: string,
  body?: unknown,
  query: Record<string, unknown> = {}
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const res = {
      json: resolve,
      send: resolve,
      status: () => res,
      attachment: () => res,
      type: () => res
    }
    const router = Router()
    registerLeagueAssessmentRoutes(router, db, space)
    router(
      { method, url: path, actor: user, body, query } as unknown as Request,
      res as unknown as Response,
      reject
    )
  })
}

async function write(
  method: string,
  suffix: string,
  body: Record<string, unknown>,
  steps: QueryStep[],
  expected: object = { version: 6 }
): Promise<void> {
  await withQueryReplies(steps, async db => {
    expect(await request(db, method, url + suffix, body)).deep.equals(expected)
  })
}
describe('assessment API decisions with independent database replies', () => {
  // One mock per test: a second `mock.method` on it would leave this one in
  // place after `restoreAll`, leaking into every later test file.
  let administers: ReturnType<typeof mock.method>
  beforeEach(() => {
    mock.method(rights, 'currentActor', async () => user)
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    administers = mock.method(rights, 'canAdminister', async () => true)
    mock.method(
      names,
      'shortNamesOf',
      async () => new Map([['runner', 'R. Runner']])
    )
  })
  afterEach(() => {
    mock.restoreAll()
  })

  it('copies only the source rubric and eligible sign-in assessors into the new pool', async () => {
    await withQueryReplies(
      [
        lock,
        season,
        ['pg_advisory_xact_lock(', []],
        ['from "league_assessments"', []],
        ['for share', [record]],
        [
          'insert into "league_assessments"',
          [],
          q => {
            expect(q.parameters).includes('season')
            expect(JSON.parse(String(q.parameters[4]))).deep.eq(migratedRubric)
          }
        ],
        [
          'insert into "assessment_assessors"',
          [],
          q => expect(q.sql).includes('"users"."disabled_at" is null')
        ]
      ],
      async db => {
        expect(
          await request(db, 'POST', collection, {
            id: 'copy',
            seasonId: 'season',
            name: 'Sunday',
            copyFrom: 'spring'
          })
        ).deep.equals({ id: 'copy' })
      }
    )
  })

  it('validates setup before changing state and stamps the league admin on closure', async () => {
    await write('PATCH', '', { version: 5, name: 'Sat' }, [
      lock,
      row,
      ['set "name"', []],
      changed
    ])
    await write('PUT', '/rubric', { version: 5, ratings }, [
      lock,
      setupRow,
      [
        'set "rubric"',
        [],
        q => expect(JSON.parse(String(q.parameters[0]))).deep.eq(migratedRubric)
      ],
      changed
    ])
    for (const [from, to] of [
      ['setup', 'open'],
      ['open', 'closed']
    ]) {
      await write('PATCH', '', { version: 5, state: to }, [
        lock,
        ['for update', [{ ...record, state: from }]],
        [
          'set "state"',
          [],
          q => {
            expect(q.parameters).includes(to)
            if (to === 'closed') expect(q.parameters).includes(user.userId)
          }
        ],
        changed
      ])
    }
    await withQueryReplies([lock, row], async db => {
      await assert.rejects(
        request(db, 'PATCH', url, { version: 4, state: 'closed' }),
        /changed/
      )
    })
    for (const [from, to] of [
      ['open', 'completed'],
      ['setup', 'completed'],
      ['setup', 'closed']
    ]) {
      await withQueryReplies(
        [lock, ['for update', [{ ...record, state: from }]]],
        async db => {
          await assert.rejects(
            request(db, 'PATCH', url, { version: 5, state: to }),
            /cannot make that change/
          )
        }
      )
    }
    // Starting locks the ratings, before any entry exists.
    await withQueryReplies([lock, row], async db => {
      await assert.rejects(
        request(db, 'PUT', url + '/rubric', { version: 5, ratings }),
        /started, so its ratings are locked/
      )
    })
  })

  it('preserves the original participant when a league admin re-adds a merged identity or edits its tryout number', async () => {
    const steps = (id: string): QueryStep[] => [
      lock,
      merges,
      row,
      [
        'with recursive up',
        ['runner', 'before'].map(alias => ({
          start: id,
          survivor: 'runner',
          id: alias
        }))
      ],
      selected,
      ['from "assessment_players"', [{ user_id: 'before', number: 9 }]]
    ]
    await write('PUT', '/players/runner', { version: 5, number: 9 }, [
      ...steps('runner'),
      changed
    ])
    await withQueryReplies(steps('runner'), async db => {
      await assert.rejects(
        request(db, 'PUT', url + '/players/runner', { version: 5, number: 7 }),
        /different tryout number/
      )
    })
    await write('PUT', '/players/before', { version: 5, number: 7 }, [
      ...steps('before'),
      ['from "assessment_players"', []],
      [
        'insert into "assessment_players"',
        [],
        q => expect(q.parameters).includes('before')
      ],
      changed
    ])
  })

  it('numbers only unnumbered players, in last-name order, with the lowest free numbers, and counts them', async () => {
    const numbers: unknown[][] = []
    // One write, whatever their number.
    const update: QueryStep = [
      'update assessment_players',
      [],
      q => {
        const [ids, given] = q.parameters as [string[], number[]]
        numbers.push(...ids.map((id, i): [string, unknown] => [id, given[i]]))
      }
    ]
    await write(
      'POST',
      '/numbering',
      { version: 5 },
      [
        lock,
        row,
        [
          'from "assessment_players" as "p"',
          [
            { user_id: 'aaron', number: null },
            { user_id: 'banks', number: 2 },
            { user_id: 'clemente', number: null },
            { user_id: 'dawson', number: null }
          ],
          q =>
            expect(q.sql).includes(
              'order by "users"."last_name", "users"."first_name", "p"."user_id"'
            )
        ],
        update,
        changed
      ],
      { version: 6, numbered: 3 }
    )
    expect(numbers).deep.eq([
      ['aaron', 1],
      ['clemente', 3],
      ['dawson', 4]
    ])
    await write(
      'POST',
      '/numbering',
      { version: 5 },
      [
        lock,
        row,
        [
          'from "assessment_players" as "p"',
          [
            { user_id: 'aaron', number: 1 },
            { user_id: 'banks', number: 2 }
          ]
        ],
        changed
      ],
      { version: 6, numbered: 0 }
    )
  })

  it('deletes a removed player’s entries only when asked, and never an assessor’s', async () => {
    await write(
      'DELETE',
      '/players/runner',
      { version: 5, discardEntries: true },
      [
        lock,
        row,
        [
          'delete from "assessment_entries"',
          [],
          q => expect(q.sql).includes('"player_id" =')
        ],
        ['delete from "assessment_inclusions"', []],
        ['delete from "assessment_players"', []],
        changed
      ]
    )
    for (const [method, table, flag] of [
      ['DELETE', 'assessors', true],
      ['PUT', 'players', true],
      ['DELETE', 'players', 'yes']
    ] as const)
      await withQueryReplies([], async db => {
        await assert.rejects(
          request(db, method, url + '/' + table + '/runner', {
            version: 5,
            discardEntries: flag
          }),
          /discard/
        )
      })
  })

  it('verifies candidates, preserves occupied numbers and removes unused registrations', async () => {
    await write('PUT', '/assessors/new', { version: 5 }, [
      lock,
      row,
      selected,
      ['insert into "assessment_assessors"', []],
      changed
    ])
    await write('PUT', '/players/runner', { version: 5, number: 1 }, [
      lock,
      merges,
      row,
      [
        'with recursive up',
        [{ start: 'runner', survivor: 'runner', id: 'runner' }]
      ],
      [
        'from "users"',
        [{ id: 'runner' }],
        q => expect(q.sql).includes('league_pool_identities')
      ],
      ['from "assessment_players"', []],
      ['from "assessment_players"', []],
      [
        'insert into "assessment_players"',
        [],
        q => expect(q.parameters).includes(1)
      ],
      joins('runner'),
      changed
    ])
    for (const table of ['players', 'assessors']) {
      await write('DELETE', '/' + table + '/runner', { version: 5 }, [
        lock,
        row,
        ['from "assessment_entries"', []],
        ['delete from "assessment_inclusions"', []],
        ['delete from "assessment_' + table + '"', []],
        changed
      ])
    }
  })

  it('edits the tryout number of an enrolled player whose account has closed, and refuses a closed account not yet enrolled', async () => {
    const closed = (enrolled: unknown[]): QueryStep[] => [
      lock,
      merges,
      row,
      [
        'with recursive up',
        [{ start: 'runner', survivor: 'runner', id: 'runner' }]
      ],
      ['from "users"', []],
      [
        'from "assessment_players"',
        enrolled,
        q => expect(q.parameters).includes('runner')
      ]
    ]
    await write('PUT', '/players/runner', { version: 5, number: 4 }, [
      ...closed([{ user_id: 'runner' }]),
      ['from "assessment_players"', [{ user_id: 'runner', number: 2 }]],
      ['from "assessment_players"', []],
      [
        'insert into "assessment_players"',
        [],
        q => expect(q.parameters).includes(4)
      ],
      changed
    ])
    await withQueryReplies(closed([]), async db => {
      await assert.rejects(
        request(db, 'PUT', url + '/players/runner', { version: 5, number: 4 }),
        /Choose an eligible participant/
      )
    })
  })

  it('records own numeric zero and shared notes under the correct compound key, then recognizes a replay', async () => {
    for (const [id, value] of [
      ['run', 0],
      ['note', 'Clear follow-through']
    ] as const) {
      await write(
        'PUT',
        '/entries/runner/' + id,
        { version: 0, value },
        [
          lock,
          row,
          assigned,
          player,
          ['from "assessment_entries"', []],
          [
            'insert into "assessment_entries"',
            [],
            q =>
              expect(q.parameters).to.include.members([
                'spring',
                'runner',
                'assessor',
                id,
                value
              ])
          ],
          ['set "first_entry_at"', []],
          [
            'update "assessment_assessors"',
            [],
            q => {
              if (id === 'run') expect(q.sql).includes('last_rating_id')
              else expect(q.sql).not.includes('last_rating_id')
            }
          ]
        ],
        { version: 1 }
      )
    }
    await write(
      'PUT',
      '/entries/runner/run',
      { version: 0, value: 0 },
      [
        lock,
        row,
        assigned,
        player,
        ['from "assessment_entries"', [{ version: 1, reading: 0 }]]
      ],
      { version: 1 }
    )
    await withQueryReplies(
      [lock, row, ['from "assessment_assessors"', []]],
      async db => {
        await assert.rejects(
          request(db, 'PUT', url + '/entries/runner/run', {
            version: 0,
            value: 5
          }),
          /assigned assessor/
        )
      }
    )
  })

  it('saves an entry with no reviewed definition and reads a stored rubric without the retired review flag', async () => {
    const flagged = {
      ...record,
      rubric: ratings.map(r => ({ ...r, requiresReviewedDefinition: true }))
    }
    await write(
      'PUT',
      '/entries/runner/run',
      { version: 0, value: 3 },
      [
        lock,
        ['for update', [flagged]],
        assigned,
        player,
        ['from "assessment_entries"', []],
        ['insert into "assessment_entries"', []],
        ['set "first_entry_at"', []],
        ['update "assessment_assessors"', []]
      ],
      { version: 1 }
    )
    for (const state of ['setup', 'open', 'closed'])
      await withQueryReplies(
        [
          ['for share', [{ ...flagged, state }]],
          ['from "assessment_players" as "p"', []],
          ['from "assessment_assessors" as "s"', []],
          season
        ],
        async db => {
          const detail = (await request(db, 'GET', url)) as {
            rubric: object[]
            rubricLocked: boolean
          }
          expect(detail.rubric).deep.equals(ratings)
          expect(detail.rubricLocked).equals(state !== 'setup')
        }
      )
  })

  it('scopes inclusion to exactly one player and assessor with its own version', async () => {
    const exists: QueryStep = [
      'from "assessment_assessors"',
      [{ user_id: 'assessor' }]
    ]
    await write(
      'PUT',
      '/inclusions/runner/assessor',
      { version: 0, included: false },
      [
        lock,
        row,
        player,
        exists,
        ['from "assessment_inclusions"', []],
        [
          'insert into "assessment_inclusions"',
          [],
          q =>
            expect(q.parameters).to.include.members([
              'spring',
              'runner',
              'assessor',
              false
            ])
        ]
      ],
      { version: 1 }
    )
    await write(
      'PUT',
      '/inclusions/runner/assessor',
      { version: 0, included: false },
      [
        lock,
        row,
        player,
        exists,
        ['from "assessment_inclusions"', [{ version: 1, included: false }]]
      ],
      { version: 1 }
    )
  })

  it('presents the public player label, authored notes and each formula result through both result formats', async () => {
    const detail: QueryStep[] = [
      ['for share', [record]],
      [
        'from "assessment_players" as "p"',
        [
          {
            userId: 'runner',
            number: 2,
            firstName: 'Private',
            lastName: 'Runner',
            displayName: 'Private Runner'
          }
        ]
      ],
      [
        'from "assessment_assessors" as "s"',
        [
          {
            userId: 'assessor',
            name: 'Coach',
            started: true,
            last_player_id: 'runner',
            last_rating_id: 'run'
          }
        ]
      ],
      selected,
      [
        'count(distinct "player_id")',
        [{ rated: '1' }],
        q => {
          expect(q.sql).includes('"reading" is not null')
          expect(q.parameters).deep.equals(['spring', 'assessor'])
        }
      ],
      season
    ]
    const scores: QueryStep[] = [
      [
        'from "assessment_entries"',
        [
          {
            player_id: 'runner',
            assessor_id: 'assessor',
            rating_id: 'run',
            reading: 4,
            version: 2
          },
          {
            player_id: 'runner',
            assessor_id: 'assessor',
            rating_id: 'note',
            note: 'Good arm',
            version: 1
          }
        ]
      ],
      ['from "assessment_inclusions"', []]
    ]
    await withQueryReplies(
      [
        ['from "users"', [{ id: 'assessor' }]],
        [
          'from "league_assessments" as "a"',
          [{ ...record, playerCount: '1', assessorCount: '1', mine: true }]
        ]
      ],
      async db => {
        expect(await request(db, 'GET', collection)).deep.includes({
          canAdmin: true
        })
      }
    )
    await withQueryReplies([...detail], async db => {
      expect(await request(db, 'GET', url)).includes({
        assigned: true,
        myRatedPlayerCount: 1,
        lastPlayerId: 'runner'
      })
    })
    // Its versions first, then what they stand for.
    const versions: QueryStep = ['concat_ws', [{ held: '5.3.0' }]]
    await withQueryReplies([versions, ...detail, ...scores], async db => {
      const results = (await request(
        db,
        'GET',
        url + '/results'
      )) as AssessmentResults & { token: string }
      expect(results.token).matches(/^[\w-]{43}\.[0-9a-z]+$/)
      expect(results.players[0]).includes({
        firstName: 'R.',
        lastName: 'Runner',
        name: 'R. Runner',
        observed: 1
      })
      expect(results.players[0].combined.scale).deep.equals({
        value: 2,
        contributors: 1
      })
      expect(results.players[0].observations[0]).includes({ note: 'Good arm' })
    })
    await withQueryReplies([...detail, ...scores], async db => {
      const csv = await request(db, 'GET', url + '/results', undefined, {
        format: 'csv',
        mine: '1',
        coverage: 'complete',
        column: ['number', 'firstName']
      })
      expect(csv).is.a('string').and.includes('R.')
    })
  })

  it('refuses a token with a CSV export, and a format it does not know, before any read', async () => {
    for (const query of [
      { format: 'csv', since: 'held.1' },
      { format: 'csv-json', since: 'held.1' },
      { format: 'xml', since: 'held.1' }
    ])
      await withQueryReplies([], async db => {
        let status = 0
        try {
          await request(db, 'GET', url + '/results', undefined, query)
        } catch (error) {
          status = (error as { status: number }).status
        }
        expect(status, query.format).equals(400)
      })
  })

  it('lists each assessment with whether this person is its assessor and may rate, in one eligibility read, filtered by state', async () => {
    const listed = (
      eligible: boolean,
      mine: boolean,
      check?: (q: CompiledQuery) => void
    ): QueryStep[] => [
      [
        'from "users"',
        eligible ? [{ id: 'assessor' }] : [],
        q => {
          // The detail's rule: league-associated, and a full account.
          expect(q.sql).includes('"users"."disabled_at" is null')
          expect(q.parameters).includes('assessor')
        }
      ],
      [
        'from "league_assessments" as "a"',
        [{ ...record, playerCount: '300', assessorCount: '2', mine }],
        q => {
          expect(q.sql).includes('exists (select "m"."user_id"')
          expect(q.parameters).includes('assessor')
          check?.(q)
        }
      ]
    ]
    const assignedOf = async (
      steps: QueryStep[],
      query: Record<string, unknown> = {}
    ): Promise<unknown> => {
      let answer: unknown
      await withQueryReplies(steps, async db => {
        answer = (
          (await request(db, 'GET', collection, undefined, query)) as {
            assessments: Array<{ assigned: unknown }>
          }
        ).assessments.map(a => a.assigned)
      })
      return answer
    }
    // Assigned and eligible; assigned to none; assigned but no longer eligible.
    expect(await assignedOf(listed(true, true))).deep.eq([true])
    expect(await assignedOf(listed(true, false))).deep.eq([false])
    expect(await assignedOf(listed(false, true))).deep.eq([false])
    // Unfiltered, every state; `?state=open`, only the open ones, in SQL.
    await assignedOf(
      listed(true, true, q => expect(q.sql).not.includes('"a"."state" in'))
    )
    await assignedOf(
      listed(true, true, q => {
        expect(q.sql).includes('"a"."state" in ($')
        expect(q.parameters).includes('open')
      }),
      { state: 'open' }
    )
    await assignedOf(
      listed(true, true, q =>
        expect(q.parameters).includes.members(['setup', 'open'])
      ),
      { state: ['setup', 'open'] }
    )
    // A state it does not take answers 400 naming it, and reads nothing.
    for (const state of ['bogus', ['open', 'bogus']])
      await withQueryReplies([], async db => {
        await assert.rejects(
          request(db, 'GET', collection, undefined, { state }),
          (e: unknown) => {
            expect(e).to.have.property('code', 'badRequest')
            expect(String((e as Error).message)).includes('bogus')
            return true
          }
        )
      })
  })

  it('documents the list’s state filter and its assigned flag', () => {
    interface Listed {
      parameters: Array<{ name: string }>
      responses: Record<
        number,
        {
          content: Record<
            string,
            {
              schema: {
                properties: {
                  assessments: {
                    items: {
                      required: string[]
                      properties: Record<
                        string,
                        { type?: string; enum?: string[] }
                      >
                    }
                  }
                }
              }
            }
          >
        }
      >
    }
    const paths = assessmentPaths({ description: 'Error' }) as Record<
      string,
      Record<string, unknown>
    >
    const list = paths['/leagues/{leagueId}/assessments'].get as Listed
    expect(list.parameters.filter(p => p.name === 'state')).deep.eq([
      {
        name: 'state',
        in: 'query',
        required: false,
        schema: {
          type: 'array',
          items: { type: 'string', enum: ['setup', 'open', 'closed'] }
        },
        style: 'form',
        explode: true,
        description:
          'Only assessments in these states; repeat it for several. Left out, every state.'
      }
    ])
    const item =
      list.responses[200].content['application/json'].schema.properties
        .assessments.items
    expect(item.required).includes('assigned')
    expect(item.properties.assigned.type).eq('boolean')
    expect(item.properties.state.enum).deep.eq(['setup', 'open', 'closed'])
  })

  it('PE1: answers the added players’ and assessors’ pictures and lines in one read after the access check', async () => {
    const avatar = 'images/user/' + '0123456789abcdef'.repeat(2)
    const visible = { leagueIds: new Set(['league1']) }
    const grants = { reader: 'assessor' }
    mock.method(scopes, 'visibleScopes', async () => visible)
    mock.method(scopes, 'fullNameGrants', async () => grants)
    const lines = mock.method(
      affiliations,
      'personAffiliations',
      async (_db: unknown, ids: string[]) =>
        new Map(ids.map(id => [id, 'Guardian of ' + id]))
    )
    // The assessment row, read without a row lock, then the page's people
    // with their picture paths, in one statement.
    const assessment: QueryStep = [
      'from "league_assessments"',
      [{ id: 'spring' }],
      q => {
        expect(q.sql).not.includes('for share')
        expect(q.parameters).deep.eq(['spring', 'league1'])
      }
    ]
    await withQueryReplies(
      [
        assessment,
        [
          'from "assessment_players" as "p" inner join "users"',
          [{ userId: 'runner', avatarPath: avatar }],
          q => expect(q.sql).includes('"users"."avatar_path"')
        ]
      ],
      async db => {
        expect(
          await request(db, 'GET', url + '/people', undefined, {
            role: 'player'
          })
        ).deep.eq({
          people: [
            {
              userId: 'runner',
              avatarUrl: imageUrl(space, avatar),
              associations: 'Guardian of runner'
            }
          ]
        })
        const [, ids, options] = lines.mock.calls[0].arguments
        expect(ids).deep.eq(['runner'])
        expect(options).deep.eq({
          reader: { userId: user.userId, isAdmin: false },
          scopes: visible,
          grants,
          budget: PERSON_ASSOCIATIONS_MAX
        })
      }
    )
    await withQueryReplies(
      [
        assessment,
        [
          'from "assessment_assessors" as "s" inner join "users"',
          [{ userId: 'assessor', avatarPath: null }]
        ]
      ],
      async db => {
        expect(
          await request(db, 'GET', url + '/people', undefined, {
            role: 'assessor'
          })
        ).deep.eq({
          people: [
            {
              userId: 'assessor',
              avatarUrl: null,
              associations: 'Guardian of assessor'
            }
          ]
        })
      }
    )
    // Nobody added: nothing more is read.
    await withQueryReplies(
      [assessment, ['from "assessment_assessors" as "s"', []]],
      async db => {
        expect(
          await request(db, 'GET', url + '/people', undefined, {
            role: 'assessor'
          })
        ).deep.eq({ people: [] })
      }
    )
    expect(lines.mock.callCount()).eq(2)
    for (const role of [undefined, 'coach', ['player']])
      await withQueryReplies([], async db => {
        await assert.rejects(
          request(db, 'GET', url + '/people', undefined, { role }),
          { code: 'badRequest' }
        )
      })
    // An assessment of another league, and a reader without its access.
    await withQueryReplies([['from "league_assessments"', []]], async db => {
      await assert.rejects(
        request(db, 'GET', url + '/people', undefined, { role: 'player' }),
        { code: 'notFound' }
      )
    })
    administers.mock.mockImplementation(async () => false)
    const none = {
      leagueIds: new Set(),
      divisionIds: new Set(),
      teamIds: new Set()
    }
    mock.method(scopes, 'roleScopes', async () => ({
      coach: none,
      assistant: none
    }))
    await withQueryReplies(
      [assessment, ['from "assessment_assessors" as "x"', []]],
      async db => {
        await assert.rejects(
          request(db, 'GET', url + '/people', undefined, { role: 'player' }),
          { code: 'notFound' }
        )
      }
    )
    expect(lines.mock.callCount()).eq(2)
  })
})
