import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import {
  type CapturedPush,
  capturedPushes,
  pushBody,
  pushesTo,
  pushMessage
} from './captured'

/** A context whose stack's control answers `push` with `reply`, keeping each `since`. */
function stub(reply: unknown): {
  ctx: Pick<HarnessContext, 'stack'>
  asked: number[]
} {
  const asked: number[] = []
  const ctx = {
    stack: {
      control: {
        push: async (since: number) => {
          asked.push(since)
          return reply
        }
      }
    }
  } as unknown as Pick<HarnessContext, 'stack'>
  return { ctx, asked }
}

const push = (
  registrationId: string,
  payload: unknown,
  at = 1
): CapturedPush => ({
  at,
  via: 'web',
  to: `{"endpoint":"https://push.example.com/${registrationId}"}`,
  registrationId,
  payload
})

describe('the captured pushes', function () {
  it('passes since to the control route and answers its pushes in order', async function () {
    const pushes = [push('a', '{"t":"chat"}', 1), push('b', '{}', 2)]
    const { ctx, asked } = stub({ pushes })
    expect(await capturedPushes(ctx, 1234)).deep.equals(pushes)
    expect(asked).deep.equals([1234])
  })

  it('answers an empty list when the reply has no pushes', async function () {
    const { ctx } = stub({})
    expect(await capturedPushes(ctx, 0)).deep.equals([])
  })

  it('blocks, naming push-capture, on a stack with no control routes', async function () {
    const ctx = { stack: {} } as unknown as Pick<HarnessContext, 'stack'>
    let caught: unknown
    try {
      await capturedPushes(ctx, 0)
    } catch (error) {
      caught = error
    }
    expect(caught).instanceOf(BlockedError)
    expect((caught as Error).message).includes('push-capture')
  })

  it('reads a payload as text, as a message with a payload or data, or as itself', function () {
    expect(pushBody(push('a', '{"t":"chat","c":"x"}'))).deep.equals({
      t: 'chat',
      c: 'x'
    })
    expect(
      pushBody(push('a', { platform: 'web', payload: '{"t":"read"}' }))
    ).deep.equals({ t: 'read' })
    expect(pushBody(push('a', { data: { t: 'event', u: 'p' } }))).deep.equals({
      t: 'event',
      u: 'p'
    })
    expect(pushBody(push('a', { t: 'chat' }))).deep.equals({ t: 'chat' })
    expect(pushBody(push('a', 'not json'))).deep.equals({})
    expect(pushBody(push('a', '"text"'))).deep.equals({})
    expect(pushBody(push('a', 7))).deep.equals({})
    expect(pushBody(push('a', null))).deep.equals({})
  })

  it('keeps the pushes to one registration, by its id, not its address', function () {
    const all = [push('a', '{}', 1), push('b', '{}', 2), push('a', '{}', 3)]
    expect(pushesTo(all, 'a').map(row => row.at)).deep.equals([1, 3])
    expect(pushesTo(all, 'c')).deep.equals([])
    expect(pushesTo(all, all[0].to)).deep.equals([])
  })

  it("answers an APNs push's message, not its payload, which is the app's body", function () {
    const aps = { alert: { body: 'You have a new message' } }
    const body = { aps, t: 'chat', c: 'x' }
    const message = {
      platform: 'ios',
      pushType: 'alert',
      priority: 10,
      payload: body
    }
    const apns = { ...push('a', body), via: 'apns', message }
    expect(pushMessage(apns)).deep.equals(message)
    expect(pushMessage(apns).payload.aps.alert.body).equals(
      'You have a new message'
    )
    expect(pushBody(apns)).deep.equals(body)
  })

  it('answers an empty message when the capture kept none', function () {
    expect(pushMessage(push('a', '{}'))).deep.equals({})
    expect(pushMessage({ message: 'text' })).deep.equals({})
    expect(pushMessage({ message: null })).deep.equals({})
  })
})
