import type { Migration } from '../runner'

export const migration148DraftPickOrder: Migration = {
  name: '148draftPickOrder',
  up: `alter table league_drafts add column pick_order text not null default 'snake'
    check (pick_order in ('snake','round_robin'))`,
  down: 'alter table league_drafts drop column pick_order'
}
