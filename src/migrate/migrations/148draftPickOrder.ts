import type { Migration } from '../runner'

/**
 * Drafts that already exist were run round robin, so they keep that order;
 * only drafts created from now on default to snake.
 */
export const migration148DraftPickOrder: Migration = {
  name: '148draftPickOrder',
  up: `alter table league_drafts add column pick_order text not null default 'round_robin'
    check (pick_order in ('snake','round_robin'));
alter table league_drafts alter column pick_order set default 'snake'`,
  down: 'alter table league_drafts drop column pick_order'
}
