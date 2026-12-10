import assert from 'node:assert/strict'

import { expect } from 'chai'
import type { Request, Response } from 'express'
import { describe, it } from 'mocha'

import { type QueryStep, withQueryReplies } from '../../test/queryReplies'
import type { MediaContext } from '../media/mediaContext'
import { groupRoutes } from '../routes/groups'
import {
  decideGameRequest,
  resendGameRequest,
  withdrawGameRequest
} from '../schedule/gameApprovals'
import { withdrawRelationshipRequest } from './requests'

const actor = { userId: 'sender', scopes: [], isAdmin: false }
const account: QueryStep = ['from "users"', [{ login_enabled: true }]]
const lock: QueryStep = ['pg_advisory_xact_lock', []]
const kindLookup: QueryStep = ['select "kind"', [{ kind: 'game' }]]
const media: MediaContext = {
  ffmpegPath: '',
  mediaRoot: '',
  mediaSecret: '',
  publicUrl: '',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: ''
  }
}

describe('request decision boundaries', () => {
  for (const action of ['accept', 'decline', 'withdraw', 'resend']) {
    it(`limits relationship ${action} to sent relationship rows under lock`, async () => {
      await withQueryReplies(
        [
          ['from "system_settings"', [{ value: true }]],
          lock,
          ...(action === 'accept' || action === 'decline' ? [kindLookup] : []),
          ...(action === 'resend' ? [] : [account]),
          [
            'from "group_requests"',
            [],
            query => {
              expect(query.sql).includes('"kind" not in ($2, $3)')
              expect(query.sql).includes('"held" = $4 for update')
              expect(query.parameters).deep.equals([
                'request',
                'game',
                'gameChange',
                false
              ])
            }
          ]
        ],
        async db => {
          const path = `/relationship-requests/request/${action}`
          const router = groupRoutes(db, media)
          const request = {
            actor,
            method: 'POST',
            url: path,
            path,
            body: { idempotencyKey: 'request-retry' }
          } as unknown as Request
          await assert.rejects(
            new Promise((resolve, reject) =>
              router(request, { json: resolve } as unknown as Response, reject)
            ),
            { code: 'notFound' }
          )
        }
      )
    })
  }

  it('still recognizes a sent relationship when the sender withdraws it', async () => {
    const relationship = {
      id: 'request',
      kind: 'person',
      sender_id: actor.userId,
      status: 'cancelled'
    }
    await withQueryReplies(
      [
        lock,
        account,
        ['from "group_requests"', [relationship]],
        ['update "invites"', []],
        ['from "group_requests"', [relationship]]
      ],
      async db => {
        expect(
          await withdrawRelationshipRequest(db, actor, 'request')
        ).deep.equals(relationship)
      }
    )
  })

  for (const action of ['accept', 'decline', 'withdraw', 'resend'] as const) {
    it(`refuses game ${action} on a held game before it can change or be resent`, async () => {
      await withQueryReplies(
        [
          lock,
          account,
          [
            'from "group_requests"',
            [{ id: 'request', kind: 'game', held: true }]
          ]
        ],
        async db => {
          const decision =
            action === 'resend'
              ? resendGameRequest(db, actor, 'request', 'request-retry')
              : action === 'withdraw'
                ? withdrawGameRequest(db, actor, 'request')
                : decideGameRequest(db, actor, 'request', action)
          await assert.rejects(decision, { code: 'notFound' })
        }
      )
    })
  }
})
