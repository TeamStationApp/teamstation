import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type QueryStep, withQueryReplies } from '../../test/queryReplies'
import {
  readPlayerRegistrations,
  savePlayerRegistration
} from './playerRegistrations'

const person = { id: 'player', merged_into: null }
const canonical: QueryStep = ['from "users"', [person]]
const date = '2015-08-15'
const inherited = {
  survivor: 'player',
  userId: 'alias',
  birthDate: date,
  version: 2
}
describe('resolving private registrations across account merges', () => {
  it('resolves a page of people once, requires agreement among merged dates and keeps independent people separate', async () => {
    await withQueryReplies(
      [
        [
          'from "users"',
          [
            person,
            { id: 'alias', merged_into: 'player' },
            { id: 'other', merged_into: null },
            { id: 'blank', merged_into: null }
          ]
        ],
        [
          'with recursive family',
          [
            inherited,
            { ...inherited, userId: 'second', version: 1 },
            { survivor: 'other', userId: 'other', birthDate: null, version: 5 },
            {
              survivor: 'other',
              userId: 'earlier',
              birthDate: date,
              version: 1
            }
          ],
          query =>
            expect(query.parameters).deep.eq([
              ['player', 'other', 'blank'],
              'league'
            ])
        ]
      ],
      async db => {
        expect(await readPlayerRegistrations(db, 'league', [])).deep.eq(
          new Map()
        )
        const results = await readPlayerRegistrations(db, 'league', [
          'player',
          'alias',
          'other',
          'blank'
        ])
        expect(results.get('player')).deep.eq({ birthDate: date, version: 3 })
        expect(results.get('alias')).deep.eq(results.get('player'))
        expect(results.get('other')).deep.eq({ birthDate: null, version: 6 })
        expect(results.get('blank')).deep.eq({ birthDate: null, version: 0 })
      }
    )
  })

  it('binds corrections to the reviewed version and consolidates a cleared date on the surviving identity', async () => {
    const conflictRows: QueryStep = [
      'with recursive family',
      [
        inherited,
        { ...inherited, userId: 'second', birthDate: '2015-08-14', version: 1 }
      ]
    ]
    await withQueryReplies(
      [
        canonical,
        conflictRows,
        canonical,
        conflictRows,
        [
          'delete from "league_player_registrations"',
          [],
          query =>
            expect(query.parameters).deep.eq(['league', 'alias', 'second'])
        ],
        [
          'insert into "league_player_registrations"',
          [],
          query =>
            expect(query.parameters).deep.eq(['league', 'player', null, 4])
        ]
      ],
      async db => {
        await db.transaction().execute(async trx => {
          expect(
            await savePlayerRegistration(
              trx,
              'league',
              'player',
              date,
              2
            ).catch((error: unknown) => error)
          ).property('code', 'conflict')
          expect(
            await savePlayerRegistration(trx, 'league', 'player', null, 3)
          ).deep.eq({ birthDate: null, version: 4 })
        })
      }
    )
  })

  it('replays a completed correction without writing again and records a deliberate first clear', async () => {
    await withQueryReplies(
      [
        canonical,
        ['with recursive family', [{ ...inherited, userId: 'player' }]],
        canonical,
        ['with recursive family', []],
        ['insert into "league_player_registrations"', []]
      ],
      async db => {
        await db.transaction().execute(async trx => {
          expect(
            await savePlayerRegistration(trx, 'league', 'player', date, 0)
          ).deep.eq({ birthDate: date, version: 2 })
          expect(
            await savePlayerRegistration(trx, 'league', 'player', null, 0)
          ).deep.eq({ birthDate: null, version: 1 })
        })
      }
    )
  })
})
