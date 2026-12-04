import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response } from 'express'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as membership from '../chat/reconciler'
import type { MediaContext } from '../media/mediaContext'
import { chatMessageRoutes } from './chatMessages'

describe('chat history change queries', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('binds the change filter to a member’s visible sequence range and preserves ordinary reads', async () => {
    const viewer = 'usr_viewer'
    const room = 'cnv_practice'
    const cutoff = new Date('2026-01-01T00:00:00Z')
    const filtered: boolean[] = []
    mock.method(membership, 'memberNow', async () => true)
    await withQueryReplies(
      ({ sql, parameters }) => {
        if (sql.includes('"birth_year"'))
          return [{ id: viewer, is_adult: true }]
        if (sql.includes('select "hidden_before"'))
          return [{ hidden_before: cutoff }]
        if (sql.includes('from "chat_messages"')) {
          expect(parameters).to.include.members([room, cutoff, 10, 101, 50])
          expect(sql)
            .to.include('"created_at" >=')
            .and.to.include('"seq" >')
            .and.to.include('"seq" <')
          filtered.push(sql.includes('"cleared_at" is not null'))
          if (filtered.at(-1) === true)
            expect(parameters).to.include.members([
              'edit',
              'delete',
              'moderatorDelete'
            ])
        }
        return []
      },
      async db => {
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
        const router = chatMessageRoutes(db, media)
        const call = async (changesOnly?: string): Promise<unknown> =>
          await new Promise((resolve, reject) =>
            router(
              {
                url: '/chat/conversations/' + room + '/messages',
                method: 'GET',
                query: { after: '10', before: '101', limit: '50', changesOnly },
                actor: { userId: viewer, sessionId: 'session' }
              } as unknown as Request,
              { json: resolve } as unknown as Response,
              reject
            )
          )
        for (const flag of ['1', undefined, '0'])
          expect(await call(flag)).deep.equals([])
        await assert.rejects(call('sometimes'), /changesOnly/)
        expect(filtered).deep.equals([true, false, false])
      }
    )
  })
})
