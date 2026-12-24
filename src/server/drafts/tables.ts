import type { ColumnType, Generated } from 'kysely'

import type { DraftMetricMapping } from '../../common/draftRatings'
import type { DraftPickOrder, DraftState } from '../../common/leagueDrafts'

export interface DraftTables {
  league_drafts: {
    id: string
    league_id: string
    season_id: string
    name: string
    state: Generated<DraftState>
    version: Generated<number>
    mappings: ColumnType<DraftMetricMapping[], string | undefined, string>
    pick_order: Generated<DraftPickOrder>
    created_at: Generated<Date>
  }
  league_player_registrations: {
    league_id: string
    user_id: string
    birth_date: ColumnType<Date | null, string | null, string | null>
    version: Generated<number>
  }
  league_pool_identities: { user_id: string; league_id: string }
  draft_confirmations: {
    draft_id: string
    mode: 'publish' | 'announce'
    token: string
    version: number
  }
  draft_teams: {
    draft_id: string
    team_id: string
    position: number
    allow_proxy: Generated<boolean>
  }
  draft_players: { draft_id: string; user_id: string }
  draft_player_sources: {
    draft_id: string
    user_id: string
    assessment_id: string
  }
  draft_picks: {
    draft_id: string
    id: string
    player_id: string
    team_id: string
    turn: number
    actor_id: string
    proxy: boolean
    created_at: Generated<Date>
    undone_by: string | null
    undone_at: Date | null
    /** The season this pick claims its player for, while it stands. */
    season_id: string | null
  }
  draft_placements: {
    draft_id: string
    pick_id: string
    outcome: 'existing' | 'added' | 'pending'
    request_id: string | null
  }
  draft_announcements: {
    draft_id: string
    pick_id: string
    recipient_id: string
    sent_at: Generated<Date>
  }
}
