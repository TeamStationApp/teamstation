import { expect } from 'chai'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { lstrings } from '../locales/strings'
import { message } from './chatViews.test.helpers'
import {
  type ChatDraft,
  ChatDraftOwner,
  type ChatSubmission,
  newChatWorkspaceState
} from './chatWorkspaceModel'
import type { MessageView } from './engine/apply'
import { UnconfirmedChatPost } from './engine/context'

describe('chat send failure messages', () => {
  it('restores the exact ordinary retry, reply and files after cancelling or acknowledging an edit', () => {
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const mine = message({ mine: true, body: 'Practice' })
    const file = {
      fileName: 'lineup.txt',
      contentType: 'text/plain',
      bytes: new Uint8Array([1]),
      stagedId: 'staged'
    }
    const retry = async (): Promise<void> => {}
    owner.write('A', {
      text: 'My unsent draft',
      replyTo: mine,
      picked: [file],
      scrollOffset: 50
    })
    const ordinary = owner.begin('A')!
    expect(owner.startEdit('A', mine)).equals(false)
    owner.finish(
      'A',
      ordinary,
      false,
      new UnconfirmedChatPost(new HttpError('offline', 'Lost reply'), retry)
    )
    expect(owner.startEdit('A', mine)).equals(true)
    expect(owner.startEdit('A', mine)).equals(false)
    expect(owner.draft('A')).includes({
      text: mine.body,
      replyTo: undefined,
      editing: mine
    })
    expect(owner.draft('A').picked).deep.equals([])
    const edit = owner.begin('A')!
    expect(edit.retry).equals(undefined)
    owner.finish('A', edit, false, new HttpError('offline', 'Send interrupted'))
    expect(owner.draft('A').editing).equals(mine)
    owner.write('B', { text: 'Other room', picked: [], scrollOffset: 0 })
    const save = owner.begin('A')!
    owner.finish('A', save, true)
    expect(owner.draft('A')).includes({
      text: 'My unsent draft',
      replyTo: mine,
      editing: undefined
    })
    expect(owner.draft('A').picked[0]).equals(file)
    expect(owner.draft('B').text).equals('Other room')
    owner.startEdit('A', mine)
    const cancelled = owner.begin('A')!
    owner.cancelEdit('A')
    owner.finish(
      'A',
      cancelled,
      false,
      new HttpError('offline', 'Late failure')
    )
    expect(owner.begin('A')?.retry).equals(retry)
    owner.cancelEdit('B')
    owner.invalidate()
    expect(owner.startEdit('B', mine)).equals(false)
    owner.cancelEdit('B')
  })

  it('replays an unchanged draft and distinguishes edits and dismissed cards', async () => {
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    owner.write('chat', { text: 'An event', picked: [], scrollOffset: 0 })
    let count = 0
    const error = new UnconfirmedChatPost(
      new HttpError('offline', 'Lost reply'),
      async () => ++count
    )
    const first = owner.begin('chat')!
    owner.finish('chat', first, false, error)
    const retry = owner.begin('chat')!
    expect(await retry.retry!()).equals(1)
    owner.write('chat', { ...owner.draft('chat'), text: 'A new event' })
    owner.finish('chat', retry, false, error)
    const other = owner.begin('chat')!
    expect(other.retry).equals(undefined)
    owner.discardRetry('chat')
    owner.finish('chat', other, false, error)
    expect(owner.begin('chat')!.retry).equals(undefined)
  })
  it('clears a draft whose card was dismissed while its post succeeded', () => {
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    owner.write('chat', {
      text: 'See the schedule',
      picked: [],
      scrollOffset: 0
    })
    const posted = owner.begin('chat')!
    owner.discardRetry('chat')
    expect(owner.finish('chat', posted, true)?.text).equals('')
    owner.write('chat', { text: 'And the map', picked: [], scrollOffset: 0 })
    const lost = owner.begin('chat')!
    owner.discardRetry('chat')
    owner.finish(
      'chat',
      lost,
      false,
      new UnconfirmedChatPost(
        new HttpError('offline', 'Lost reply'),
        async () => {}
      )
    )
    expect(owner.draft('chat').text).equals('And the map')
    expect(owner.begin('chat')!.retry).equals(undefined)
  })
  describe('a post whose end nobody heard', () => {
    const file = {
      fileName: 'lineup.txt',
      contentType: 'text/plain',
      bytes: new Uint8Array([1]),
      stagedId: 'staged'
    }
    const original = message({ id: 'msg_o', mine: true, body: 'Practice' })
    const lost = (id = 'msg_1'): UnconfirmedChatPost =>
      new UnconfirmedChatPost(
        new HttpError('offline', 'Lost reply'),
        async () => {},
        id
      )
    const arrives = (body: string, more: object = {}): MessageView[] => [
      message({ id: 'msg_0', mine: true, body: 'Another' }),
      message({ id: 'msg_1', mine: true, body, ...more })
    ]
    /** An owner whose draft was posted, and got no answer. */
    function posted(draft: Partial<ChatDraft> = {}): ChatDraftOwner {
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      owner.write('A', {
        text: 'On my way ',
        picked: [],
        scrollOffset: 0,
        ...draft
      })
      owner.finish('A', owner.begin('A')!, false, lost())
      return owner
    }
    /** The id stays, and not the signed bytes. */
    const only = (submission: ChatSubmission): void => {
      expect(submission.retry).equals(undefined)
      expect(submission.postId).equals('msg_1')
    }
    const change = (owner: ChatDraftOwner, next: Partial<ChatDraft>): void => {
      owner.write('A', { ...owner.draft('A'), ...next })
    }

    it('is done once it arrives, its reply and files with it', () => {
      const owner = posted({ replyTo: original, picked: [file] })
      expect(owner.arrived('A', arrives('On my way').slice(0, 1))).equals(
        undefined
      )
      expect(owner.failed('A')).equals(true)
      const quote = { id: 'msg_o' }
      const attachments = [{ fileName: 'lineup.txt', size: 1 }]
      expect(
        owner.arrived('A', arrives('On my way', { quote, attachments }))
      ).equals('sent')
      expect(owner.draft('A')).includes({ text: '', replyTo: undefined })
      expect(owner.draft('A').picked).deep.equals([])
      expect(owner.failed('A')).equals(false)
      const next = owner.begin('A')!
      expect([next.retry, next.postId]).deep.equals([undefined, undefined])
    })

    it('keeps its id for whatever the draft says next, until it is heard of', () => {
      const owner = posted()
      expect(owner.begin('A')!.retry).not.equals(undefined)
      for (const error of [
        lost(),
        new HttpError('forbidden', 'No'),
        new HttpError('offline', 'Before it was posted')
      ]) {
        const again = posted()
        change(again, { text: 'On my way now' })
        const next = again.begin('A')!
        only(next)
        again.finish('A', next, false, error)
        change(again, { text: 'On my way at last' })
        only(again.begin('A')!)
      }
      // Its link card dismissed: not the same bytes, and the same post.
      const card = posted()
      card.discardRetry('A')
      only(card.begin('A')!)
      // A post heard of leaves nothing behind.
      const sent = posted()
      sent.finish('A', sent.begin('A')!, true)
      expect(sent.begin('A')!.postId).equals(undefined)
    })

    it('has words changed since edit it, and gives them back on Cancel', () => {
      const owner = posted()
      change(owner, { text: 'On my way now' })
      expect(owner.arrived('A', arrives('On my way'))).equals('edits')
      expect(owner.draft('A').editing?.id).equals('msg_1')
      expect(owner.draft('A').text).equals('On my way now')
      expect(owner.failed('A')).equals(false)
      owner.cancelEdit('A')
      expect(owner.draft('A')).includes({
        text: 'On my way now',
        editing: undefined
      })
      expect(owner.begin('A')!.postId).equals(undefined)

      const saved = posted()
      change(saved, { text: 'On my way now' })
      saved.arrived('A', arrives('On my way'))
      saved.finish('A', saved.begin('A')!, true)
      expect(saved.draft('A')).includes({ text: '', editing: undefined })
    })

    it('leaves a draft that no edit could make of it', () => {
      for (const next of [
        { picked: [file] },
        { replyTo: original },
        { text: '' }
      ]) {
        const owner = posted()
        change(owner, { text: 'Something else', ...next })
        expect(owner.arrived('A', arrives('On my way'))).equals(undefined)
        expect(owner.draft('A')).deep.includes(next)
        expect(owner.draft('A').editing).equals(undefined)
        expect(owner.failed('A')).equals(false)
        expect(owner.begin('A')!.postId).equals(undefined)
      }
    })

    it('leaves a newer draft, typed as it was sent, a post apart', () => {
      const newer = (): ChatDraftOwner => {
        const owner = new ChatDraftOwner(newChatWorkspaceState())
        owner.write('A', { text: 'On my way', picked: [], scrollOffset: 0 })
        const first = owner.begin('A')!
        change(owner, { text: 'Who has the bats?' })
        owner.finish('A', first, false, lost())
        return owner
      }
      expect(newer().begin('A')!.postId).equals(undefined)
      for (const behind of [false, true]) {
        const owner = newer()
        if (behind) owner.startEdit('A', original)
        expect(owner.arrived('A', arrives('On my way'))).equals(undefined)
        if (behind) owner.cancelEdit('A')
        expect(owner.draft('A').text).equals('Who has the bats?')
        expect(owner.draft('A').editing).equals(undefined)
        expect(owner.failed('A'), 'it was sent').equals(false)
        expect(owner.begin('A')!.postId).equals(undefined)
      }
    })

    it('finishes behind the edit of another message', () => {
      const owner = posted()
      owner.startEdit('A', original)
      expect(owner.arrived('A', arrives('On my way'))).equals(undefined)
      expect(owner.draft('A').text).equals('Practice')
      owner.cancelEdit('A')
      expect(owner.draft('A').text).equals('')
      expect(owner.failed('A')).equals(false)
      // Changed words wait there for their turn.
      const changed = posted()
      change(changed, { text: 'On my way now' })
      changed.startEdit('A', original)
      changed.arrived('A', arrives('On my way'))
      changed.cancelEdit('A')
      expect(changed.draft('A').text).equals('On my way now')
      expect(changed.begin('A')!.postId).equals('msg_1')
    })

    it('says nothing while the same draft is being posted again', () => {
      const owner = posted()
      const again = owner.begin('A')!
      expect(owner.arrived('A', arrives('On my way'))).equals(undefined)
      owner.finish('A', again, true)
      expect(owner.draft('A').text).equals('')
    })
  })
  for (const [label, error, blocked] of [
    [
      'recipient block',
      new HttpError('forbidden', 'Unavailable', { reason: 'recipientBlocked' }),
      true
    ],
    ['ordinary forbidden', new HttpError('forbidden', 'Unavailable'), false],
    ['offline', new HttpError('offline', 'No connection'), false],
    [
      'unrelated reason',
      new HttpError('forbidden', 'Unavailable', { reason: 'notStaff' }),
      false
    ],
    [
      'wrong status',
      new HttpError('internal', 'Failure', { reason: 'recipientBlocked' }),
      false
    ],
    ['unexpected failure', new Error('Failure'), false]
  ] as const) {
    it(`preserves the correct message and draft for ${label}`, () => {
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      owner.write('chat', {
        text: 'Keep my draft',
        picked: [],
        scrollOffset: 0
      })
      const submission = owner.begin('chat')!
      owner.finish('chat', submission, false, error)
      expect(owner.failed('chat')).equals(true)
      expect(owner.failure('chat')).equals(
        blocked ? lstrings.chat_send_blocked : lstrings.chat_send_failed
      )
      expect(owner.draft('chat').text).equals('Keep my draft')
      expect(owner.failure('other')).equals(undefined)
      const retry = owner.begin('chat')!
      expect(owner.failure('chat')).equals(undefined)
      owner.finish('chat', retry, true)
      expect(owner.failed('chat')).equals(false)
      expect(owner.draft('chat').text).equals('')
    })
  }
})
