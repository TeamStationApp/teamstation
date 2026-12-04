import { expect } from 'chai'
import { describe, it } from 'mocha'

import { lstrings } from '../locales/strings'
import { searchCachedChats, type SearchConversation } from './chatSearch'
import { chat, message } from './chatViews.test.helpers'

const at = (day: number): string =>
  new Date(Date.UTC(2026, 10, day)).toISOString()
const room = (
  overrides: Partial<SearchConversation> = {}
): SearchConversation => ({
  chat: chat({ lastPostAt: at(3) }),
  memberNames: ['Clayton Kershaw'],
  messages: [],
  ...overrides
})

describe('message search of the viewer’s local chat history', () => {
  it('returns one conversation for visible member names, group titles and scope names', () => {
    const chats = [
      room({ memberNames: ['Hawks', 'Hawks Members', 'Clayton Kershaw'] })
    ]
    for (const term of [
      ' hawKs ',
      'members',
      'ersha',
      'Team Members',
      'Hawks · Team Members'
    ]) {
      const hits = searchCachedChats(chats, term)
      expect(hits).to.have.length(1)
      expect(hits[0]).to.include({ kind: 'chat', at: at(3) })
    }
    for (const term of ['', '   ', '\u0301', 'not present']) {
      expect(searchCachedChats(chats, term)).deep.equals([])
    }
  })

  it('returns each readable original with its current text and original send time', () => {
    const bodies = [
      message({ id: 'msg_1', body: 'Field practice', sentAt: at(1) }),
      message({
        id: 'msg_2',
        body: 'PRACTICE moved',
        sentAt: at(5),
        edited: true
      }),
      ...(['removed', 'locked', 'invalid', 'lost'] as const).map(status =>
        message({ id: status, status, body: 'Hidden practice' })
      )
    ]
    const chats = [
      room({
        chat: chat({ id: 'cnv_b', scopeName: 'Practice', lastPostAt: at(3) }),
        messages: bodies
      }),
      room({
        chat: chat({
          id: 'cnv_a',
          title: 'Practice B',
          kind: 'dm',
          lastMessageAt: at(3)
        })
      })
    ]
    const hits = searchCachedChats(chats, 'practice')
    expect(
      hits.map(hit => (hit.kind === 'message' ? hit.messageId : hit.chat.id))
    ).deep.equals(['msg_2', 'cnv_a', 'cnv_b', 'msg_1'])
    expect(hits[0]).to.deep.include({
      senderName: 'Hank C',
      excerpt: { before: '', match: 'PRACTICE', after: ' moved' }
    })
  })

  it('identifies the viewer and only labels an absent sender as former after the roster is known', () => {
    const messages = [
      message({ id: 'msg_1', senderName: undefined, mine: true }),
      message({ id: 'msg_2', senderName: undefined })
    ]
    for (const rosterKnown of [false, true]) {
      const hits = searchCachedChats([room({ rosterKnown, messages })], 'game')
      expect(hits[0]).to.include({ senderName: lstrings.chat_you })
      expect(hits[1]).to.include({
        senderName: rosterKnown
          ? lstrings.chat_former_member
          : lstrings.chat_search_sender_unavailable
      })
    }
  })

  it('preserves original offsets and combining marks without Intl.Segmenter', () => {
    const segmenter = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')!
    try {
      Reflect.deleteProperty(Intl, 'Segmenter')
      const body = '🧢 Straße Cafe\u0301'
      const [hit] = searchCachedChats(
        [room({ messages: [message({ body })] })],
        'sse cafe'
      )
      expect(hit).to.deep.include({
        excerpt: { before: '🧢 Stra', match: 'ße Cafe\u0301', after: '' }
      })
      for (const [glyph, part] of [
        ['👨‍👩‍👧‍👦', '👧'],
        ['🇵🇷', '🇷'],
        ['👍🏽', '👍']
      ]) {
        const [emoji] = searchCachedChats(
          [room({ messages: [message({ body: 'Bat ' + glyph + ' day' })] })],
          part
        )
        expect(emoji).to.deep.include({
          excerpt: { before: 'Bat ', match: glyph, after: ' day' }
        })
      }
    } finally {
      Object.defineProperty(Intl, 'Segmenter', segmenter)
    }
  })

  for (const [text, term, match] of [
    ['Team Café time', 'afe', 'afé'],
    ['Team Cafe\u0301 time', 'fe', 'fe\u0301'],
    ['Team STRAẞE time', 'ss', 'ẞ'],
    ['Team Ægir time', 'egir', 'Ægir'],
    ['Team O’Brien time', "o'brien", 'O’Brien'],
    ['Team 👨‍👩‍👧‍👦 time', '👧', '👨‍👩‍👧‍👦'],
    ['Team ΟΣ time', 'ος', 'ΟΣ']
  ]) {
    it('highlights the original graphemes matched by ' + term, () => {
      const body = '⚾'.repeat(50) + text + '⚾'.repeat(60)
      const [hit] = searchCachedChats(
        [room({ messages: [message({ body })] })],
        term
      )
      if (hit?.kind !== 'message')
        throw new Error('Expected an original message match')
      expect(hit.excerpt.match).to.equal(match)
      expect(hit.excerpt.before.startsWith('…')).to.equal(true)
      expect(hit.excerpt.after.endsWith('…')).to.equal(true)
    })
  }
})
