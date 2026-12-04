import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import type { MediaContext } from '../media/mediaContext'
import { conversationFor, conversationsFor } from './listing'

const media: MediaContext = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: 'https://example.test',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: ''
  }
}

describe('viewer-specific chat list timestamps', () => {
  it('uses the current member and visible original posts in a single grouped query per list', async () => {
    const viewer = 'usr_viewer'
    const room = 'con_practice'
    const cutoff = new Date('2026-01-01T00:00:00Z')
    const mine = new Date('2026-02-01T00:00:00Z')
    const newest = new Date('2026-03-01T00:00:00Z')
    const row = {
      id: room,
      kind: 'teamMembers',
      scope_type: 'team',
      scope_id: 'team_practice',
      closed_at: null,
      last_seq: 17,
      hidden_before: cutoff
    }
    let aggregates = 0
    await withQueryReplies(
      ({ sql, parameters }) => {
        if (sql.includes('"login_enabled"'))
          return [{ id: viewer, is_adult: true }]
        if (
          sql.includes('inner join "chat_conversations"') ||
          sql.includes('from "chat_conversations" inner join "chat_members"')
        ) {
          expect(parameters).to.include(viewer)
          expect(sql).to.include('"chat_members"."left_at" is null')
          expect(sql).to.include('hidden_before')
          return [row]
        }
        if (sql.includes('as "ownAt"')) {
          ++aggregates
          expect(sql).to.include('filter(where')
          expect(sql).to.include('"m"."sender_user_id" =')
          expect(sql).to.include('"m"."kind" =')
          expect(sql).to.include('m.created_at >= me.hidden_before')
          expect(sql).to.include('group by "m"."conversation_id"')
          expect(sql).not.to.include('cleared_at')
          expect(parameters).to.include(viewer).and.to.include('post')
          return [{ conversation_id: room, at: newest, ownAt: mine }]
        }
        return []
      },
      async db => {
        const list = await conversationsFor(db, media, viewer, false)
        const individual = await conversationFor(db, media, room, viewer, false)
        for (const summary of [list[0], individual]) {
          expect(summary.lastMessageAt).to.equal(newest.toISOString())
          expect(summary.lastOwnPostAt).to.equal(mine.toISOString())
          expect(summary.hiddenBefore).to.equal(cutoff.toISOString())
        }
        expect(aggregates).to.equal(2)
      }
    )
  })
})
