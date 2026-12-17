import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { gameField } from '../events/eventInfo'
import { fieldSummary } from '../schedule/gameApprovals'
import { byVenueSql, ensureMainField } from './mainFields'

describe('a venue’s Main field', () => {
  it('inserts a sizeless Main field under the venue’s lock, only while the venue has no live field', async () => {
    const seen: CompiledQuery[] = []
    await withQueryReplies(
      query => {
        seen.push(query)
        return []
      },
      async db => {
        await db.transaction().execute(async trx => {
          await ensureMainField(trx, 'ven_one')
        })
      }
    )
    expect(seen).length(2)
    // The lock adding and deleting a field take, first.
    expect(seen[0].sql).includes('pg_advisory_xact_lock')
    expect(seen[0].parameters).deep.equals([['venue:ven_one']])
    const [insert] = seen.slice(1)
    expect(insert.sql.replace(/\s+/g, ' ')).equals(
      "insert into venue_fields (id, venue_id, name, sizes) select $1::text, $2::text, 'Main field', '{}'::text[] where not exists ( select 1 from venue_fields where venue_id = $3 and deleted_at is null )"
    )
    expect(insert.parameters[0]).matches(/^fld_[A-Za-z0-9_-]{16}$/)
    expect(insert.parameters.slice(1)).deep.equals(['ven_one', 'ven_one'])
  })

  it('names a field by its venue alone while it is live, still Main field and its venue’s only live field', async () => {
    await withQueryReplies(
      query => {
        expect(query.sql.replace(/\s+/g, ' ')).equals(
          'select ("f"."deleted_at" is null and "f"."name" = \'Main field\' and not exists ( select 1 from venue_fields main_sibling where main_sibling.venue_id = "f"."venue_id" and main_sibling.id <> "f"."id" and main_sibling.deleted_at is null )) as "by_venue" from "venue_fields" as "f"'
        )
        // A literal, so a reader's own parameters keep their places.
        expect(query.parameters).deep.equals([])
        return [{ by_venue: true }]
      },
      async db => {
        expect(
          await db
            .selectFrom('venue_fields as f')
            .select(byVenueSql('f').as('by_venue'))
            .execute()
        ).deep.equals([{ by_venue: true }])
      }
    )
  })

  it('answers the game form’s and Event Info’s field with whether its venue alone names it', async () => {
    for (const byVenue of [true, false, undefined]) {
      await withQueryReplies(
        query => {
          expect(query.sql).includes('main_sibling')
          return [
            {
              venue_id: 'ven_one',
              venue_name: 'Example Park',
              address: '1 Example Way',
              field_name: 'Main field',
              name: 'Main field',
              pin_latitude: null,
              pin_longitude: null,
              latitude: 40,
              longitude: -75,
              ...(byVenue == null ? {} : { by_venue: byVenue })
            }
          ]
        },
        async db => {
          expect(await fieldSummary(db, 'fld_main', '50/70')).deep.equals({
            venueId: 'ven_one',
            venueName: 'Example Park',
            fieldId: 'fld_main',
            fieldName: 'Main field',
            size: '50/70',
            address: '1 Example Way',
            byVenue: byVenue === true
          })
          expect(await gameField(db, 'fld_main', '50/70')).deep.equals({
            id: 'fld_main',
            name: 'Main field',
            size: '50/70',
            latitude: 40,
            longitude: -75,
            byVenue: byVenue === true
          })
        }
      )
    }
    // No field, or a field gone from the registry, names nothing.
    await withQueryReplies(
      () => [],
      async db => {
        expect(await fieldSummary(db, null, null)).equals(null)
        expect(await fieldSummary(db, 'fld_gone', '50/70')).equals(null)
        expect(await gameField(db, null, null)).equals(undefined)
        expect(await gameField(db, 'fld_gone', '50/70')).equals(undefined)
      }
    )
  })
})
