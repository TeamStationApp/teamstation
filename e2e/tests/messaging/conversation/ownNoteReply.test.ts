import { expect } from 'chai'
import { describe, it } from 'mocha'

import { NEUTRAL_CHAT2_TEXT } from '../../../fixtures/chat2Fixture'
import { postOwnNoteWithReply } from './ownNoteReply'

interface Call {
  who: string
  body: string
  options?: { quoteId?: string }
}

function recorder(failOn?: number): {
  calls: Call[]
  post: (
    who: string,
    body: string,
    options?: { quoteId?: string }
  ) => Promise<{ id: string }>
} {
  const calls: Call[] = []
  return {
    calls,
    post: async (who, body, options) => {
      calls.push({ who, body, options })
      if (calls.length === failOn) throw new Error('reply refused')
      return { id: `message-${calls.length}` }
    }
  }
}

describe('postOwnNoteWithReply', function () {
  it('posts the viewer note, then one peer reply quoting it', async function () {
    const { calls, post } = recorder()
    await postOwnNoteWithReply(post, {
      viewer: 'viewer',
      peer: 'peer',
      body: 'I can bring the pitching net.'
    })
    expect(calls).deep.equal([
      {
        who: 'viewer',
        body: 'I can bring the pitching net.',
        options: undefined
      },
      {
        who: 'peer',
        body: NEUTRAL_CHAT2_TEXT.reply,
        options: { quoteId: 'message-1' }
      }
    ])
  })

  it('returns the note as outgoing and the quoting post as reply', async function () {
    const { post } = recorder()
    const result = await postOwnNoteWithReply(post, {
      viewer: 'viewer',
      peer: 'peer',
      body: 'I can bring the pitching net.'
    })
    expect(result).deep.equal({
      outgoing: { id: 'message-1' },
      reply: { id: 'message-2' }
    })
  })

  it('rejects with the reply post’s error and posts nothing more', async function () {
    const { calls, post } = recorder(2)
    const error = await postOwnNoteWithReply(post, {
      viewer: 'viewer',
      peer: 'peer',
      body: 'I can bring the pitching net.'
    }).catch((caught: unknown) => caught)
    expect(error).instanceOf(Error)
    expect((error as Error).message).equal('reply refused')
    expect(calls).length(2)
  })

  it('rejects when the reply comes back as the note itself', async function () {
    const error = await postOwnNoteWithReply(
      async () => await Promise.resolve({ id: 'message-1' }),
      { viewer: 'viewer', peer: 'peer', body: 'I can bring the pitching net.' }
    ).catch((caught: unknown) => caught)
    expect(error).instanceOf(Error)
    expect((error as Error).message).contains('message-1')
  })
})
