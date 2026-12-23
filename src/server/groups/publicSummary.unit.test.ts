import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Page } from '../../common/api'
import type { PublicGame } from '../../common/publicGroups'
import { withQueryReplies } from '../../test/queryReplies'
import { parsePublicGamesQuery } from '../events/eventListQuery'
import { publicGamesPage } from './publicSummary'

/** Three of the Hawks' games, a week apart. */
const GAMES = [1, 8, 15].map((day, index) => ({
  id: `gam_${index + 1}`,
  home_team_id: 'tem_hawks',
  homeName: 'Demo Hawks',
  homeKind: 'full',
  away_team_id: 'tem_eagles',
  awayName: 'Demo Eagles',
  awayKind: 'full',
  division_id: 'sea_north',
  start_at: new Date(Date.UTC(2027, 3, day, 18)),
  end_at: null,
  venue: 'Demo Field',
  exhibition: false,
  timezone: 'UTC',
  status: 'scheduled',
  home_score: null,
  away_score: null,
  cancellation_reason: null,
  withdrawn_by_team_id: null,
  withdrawnName: null,
  hasScoringEvents: false
}))

/** Reads one public page over those games, with the statements it ran. */
async function page(
  ref: { kind: 'team' | 'division'; id: string },
  query: Record<string, unknown>
): Promise<{ read: Page<PublicGame>; statements: string[] }> {
  const statements: string[] = []
  let read: Page<PublicGame> | undefined
  await withQueryReplies(
    ({ sql }) => {
      statements.push(sql)
      if (sql.includes('from "games" inner join')) return GAMES
      if (sql.includes('from "videos"')) return [{ game_id: 'gam_2', count: 2 }]
      if (sql.includes('from "group_requests"')) return []
      if (sql.includes('as "counted"')) return [{ counted: 'sea_south' }]
      if (sql.includes('from "teams"') || sql.includes('from "divisions"'))
        return [{ id: ref.id, merged_into: null }]
      throw new Error('Unexpected SQL: ' + sql)
    },
    async db => {
      read = await publicGamesPage(
        db,
        ref,
        undefined,
        parsePublicGamesQuery({ public: '1', paged: '1', limit: '2', ...query })
      )
    }
  )
  return { read: read!, statements }
}

describe('a public page of a group’s games', () => {
  for (const { ref, newest } of [
    // A team's newest game says which of its divisions it counts in.
    { ref: { kind: 'team', id: 'tem_hawks' }, newest: 'sea_south' },
    // A division's is the one it is filed in, with no more to read.
    { ref: { kind: 'division', id: 'sea_north' }, newest: 'sea_north' }
  ] as const)
    it(`counts a ${ref.kind}’s whole list on its first page, and not on a later one`, async () => {
      const { read: first, statements } = await page(ref, { order: 'asc' })
      expect(first.items.map(game => game.id)).deep.equals(['gam_1', 'gam_2'])
      expect(first.anchorId).equals(null)
      expect(first.prevCursor).equals(null)
      expect(first.counts).deep.include({
        total: 3,
        withVideo: 1,
        videos: 2,
        newestDivisionId: newest
      })
      expect(statements.filter(sql => sql.includes('as "counted"'))).lengthOf(
        ref.kind === 'team' ? 1 : 0
      )

      const later = await page(ref, { cursor: first.nextCursor })
      expect(later.read.items.map(game => game.id)).deep.equals(['gam_3'])
      expect(later.read.nextCursor).equals(null)
      expect(later.read.prevCursor).not.equals(null)
      expect(later.read.anchorId).equals(null)
      expect(later.read.counts).equals(null)
      expect(later.statements.some(sql => sql.includes('as "counted"'))).equals(
        false
      )
    })
})
