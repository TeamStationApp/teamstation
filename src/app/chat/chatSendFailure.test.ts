import { expect } from 'chai'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import { lstrings } from '../locales/strings'
import { member, message } from './chatViews.test.helpers'
import {
  type ChatDraft,
  ChatDraftOwner,
  type ChatSubmission,
  newChatWorkspaceState
} from './chatWorkspaceModel'
import type { MessageView } from './engine/apply'
import { ChatPostStands, UnconfirmedChatPost } from './engine/context'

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
        expect(owner.arrived('A', arrives('On my way'))).equals('apart')
        expect(owner.draft('A')).deep.includes(next)
        expect(owner.draft('A').editing).equals(undefined)
        expect(owner.failed('A')).equals(false)
        expect(owner.begin('A')!.postId).equals(undefined)
      }
    })

    it('has an emptied caption edit it, the files being the same', () => {
      const attachments = [{ fileName: 'lineup.txt', size: 1 }]
      const owner = posted({ picked: [file] })
      change(owner, { text: ' ' })
      expect(owner.arrived('A', arrives('On my way', { attachments }))).equals(
        'edits'
      )
      expect(owner.draft('A').editing?.id).equals('msg_1')
      expect(owner.draft('A').picked).deep.equals([])
      // Words alone that were emptied leave nothing to send, and no edit.
      const words = posted()
      change(words, { text: '' })
      expect(words.arrived('A', arrives('On my way'))).equals('apart')
      expect(words.draft('A').editing).equals(undefined)
      // Without its file, the caption is a message of its own.
      const bare = posted({ picked: [file] })
      change(bare, { picked: [] })
      expect(bare.arrived('A', arrives('On my way', { attachments }))).equals(
        'apart'
      )
    })

    it('has the same words edit it where they mention another', () => {
      const text = 'Ask @Hank C'
      const members = [
        member(userIdOfGumbo(2), 'Hank C'),
        member(userIdOfGumbo(3), 'Hank C')
      ]
      const mentionTokens = [
        { userId: userIdOfGumbo(3), start: 4, end: 11, label: '@Hank C' }
      ]
      const said = (...mentions: string[]): MessageView[] =>
        arrives(text, { mentions })
      const same = posted({ text, mentionTokens })
      expect(same.arrived('A', said(userIdOfGumbo(3)), members)).equals('sent')
      const other = posted({ text, mentionTokens })
      expect(other.arrived('A', said(userIdOfGumbo(2)), members)).equals(
        'edits'
      )
      expect(other.draft('A').mentionTokens).deep.equals(mentionTokens)
      // The words are in the chat: Cancel does not offer them again.
      other.cancelEdit('A')
      expect(other.draft('A').text).equals('')
      // Somebody who has left since is no difference.
      const left = posted({ text, mentionTokens })
      expect(
        left.arrived('A', said(userIdOfGumbo(3)), members.slice(0, 1))
      ).equals('sent')
    })

    it('waits for one that is not open yet, and is apart from one deleted', () => {
      const owner = posted()
      expect(owner.arrived('A', arrives('', { status: 'locked' }))).equals(
        undefined
      )
      expect(owner.failed('A')).equals(true)
      expect(owner.arrived('A', arrives('On my way'))).equals('sent')
      const gone = posted()
      expect(gone.arrived('A', arrives('', { status: 'removed' }))).equals(
        'apart'
      )
      expect(gone.draft('A').text).equals('On my way ')
      expect(gone.begin('A')!.postId).equals(undefined)
      const behind = posted()
      behind.startEdit('A', original)
      behind.arrived('A', arrives('', { status: 'locked' }))
      behind.cancelEdit('A')
      expect(behind.begin('A')!.postId).equals('msg_1')
    })

    it('is not posted again by a draft that was changed back', () => {
      const back = (when: 'in flight' | 'after'): ChatDraftOwner => {
        const owner = new ChatDraftOwner(newChatWorkspaceState())
        const draft = { text: 'On my way', picked: [], scrollOffset: 0 }
        owner.write('A', draft)
        const first = owner.begin('A')!
        change(owner, { text: 'On my way!' })
        if (when === 'in flight') change(owner, draft)
        owner.finish('A', first, false, lost())
        if (when === 'after') change(owner, draft)
        return owner
      }
      for (const when of ['in flight', 'after'] as const) {
        expect(back(when).arrived('A', arrives('On my way')), when).equals(
          'sent'
        )
        only(back(when).begin('A')!)
        const behind = back(when)
        behind.startEdit('A', original)
        behind.arrived('A', arrives('On my way'))
        behind.cancelEdit('A')
        expect(behind.draft('A').text, when).equals('')
      }
      const parked = back('after')
      parked.startEdit('A', original)
      parked.cancelEdit('A')
      only(parked.begin('A')!)
    })

    describe('and others were sent since', () => {
      const first = { text: 'On my way', picked: [], scrollOffset: 0 }
      const refused = new HttpError('forbidden', 'No')
      /** Another draft, typed as the first was sent, was sent as well. */
      function apart(error: Error): ChatDraftOwner {
        const owner = new ChatDraftOwner(newChatWorkspaceState())
        owner.write('A', first)
        const token = owner.begin('A')!
        change(owner, { text: 'Who has the bats?' })
        owner.finish('A', token, false, lost())
        const other = owner.begin('A')!
        expect(other.postId).equals(undefined)
        owner.finish('A', other, false, error)
        return owner
      }
      /** Another took its place, and was changed back as it was sent. */
      function inPlace(error: Error): ChatDraftOwner {
        const owner = new ChatDraftOwner(newChatWorkspaceState())
        owner.write('A', first)
        owner.finish('A', owner.begin('A')!, false, lost())
        change(owner, { text: 'On my way now' })
        const other = owner.begin('A')!
        change(owner, first)
        owner.finish('A', other, false, error)
        return owner
      }

      it('is found again by its own words', () => {
        for (const error of [lost('msg_2'), refused]) {
          const owner = apart(error)
          // A space that the keyboard adds makes no other message of it.
          change(owner, { text: 'On my way ' })
          only(owner.begin('A')!)
        }
        for (const error of [lost(), refused]) only(inPlace(error).begin('A')!)
      })

      it('is done once it arrives, with its words in the draft', () => {
        for (const error of [lost('msg_2'), refused]) {
          const owner = apart(error)
          change(owner, first)
          expect(owner.arrived('A', arrives('On my way'))).equals('sent')
          expect(owner.draft('A').text).equals('')
          expect(owner.failed('A')).equals(false)
          const behind = apart(error)
          change(behind, first)
          behind.startEdit('A', original)
          behind.arrived('A', arrives('On my way'))
          behind.cancelEdit('A')
          expect(behind.draft('A').text).equals('')
        }
      })

      it('keeps its draft as the other one arrives', () => {
        for (const behind of [false, true]) {
          const owner = apart(lost('msg_2'))
          change(owner, first)
          if (behind) owner.startEdit('A', original)
          const other = message({
            id: 'msg_2',
            mine: true,
            body: 'Who has the bats?'
          })
          expect(owner.arrived('A', [other])).equals(undefined)
          if (behind) owner.cancelEdit('A')
          expect(owner.draft('A').text).equals('On my way')
          expect(owner.failed('A'), 'nobody heard of it').equals(true)
          only(owner.begin('A')!)
        }
      })

      it('is a new message once the first was heard of or read', () => {
        const read = apart(refused)
        expect(read.arrived('A', arrives('On my way'))).equals(undefined)
        expect(read.failed('A'), 'the other was refused').equals(true)
        change(read, first)
        expect(read.arrived('A', arrives('On my way'))).equals(undefined)
        expect(read.draft('A').text).equals('On my way')
        expect(read.begin('A')!.postId).equals(undefined)
        const heard = apart(refused)
        change(heard, first)
        heard.finish('A', heard.begin('A')!, true)
        change(heard, first)
        expect(heard.begin('A')!.postId).equals(undefined)
      })

      it('goes by the id of what was posted in its place', () => {
        const owner = inPlace(lost('msg_2'))
        expect(owner.begin('A')!.postId).equals('msg_2')
      })

      it('keeps that its card was dismissed', () => {
        const owner = apart(refused)
        change(owner, first)
        owner.discardRetry('A')
        const again = owner.begin('A')!
        only(again)
        expect(again.cardless).equals(true)
      })

      it('is found by the same file, picked again', () => {
        const owner = posted({ text: 'On my way', picked: [file] })
        const next = { text: 'Who has the bats?', picked: [] }
        const again = owner.begin('A')!
        change(owner, next)
        owner.finish('A', again, false, lost())
        owner.finish('A', owner.begin('A')!, false, refused)
        change(owner, { ...first, picked: [{ ...file, stagedId: 'again' }] })
        only(owner.begin('A')!)
      })
    })

    it('is found again where a mention was in the draft in between', () => {
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      owner.write('A', { text: 'On my way', picked: [], scrollOffset: 0 })
      const first = owner.begin('A')!
      change(owner, {
        text: '@Hank C bring the bats',
        mentionTokens: [
          { userId: userIdOfGumbo(3), start: 0, end: 7, label: '@Hank C' }
        ]
      })
      owner.finish('A', first, false, lost())
      const other = owner.begin('A')!
      expect(other.postId).equals(undefined)
      owner.finish('A', other, false, new HttpError('forbidden', 'No'))
      change(owner, { text: 'On my way', mentionTokens: [] })
      only(owner.begin('A')!)
    })

    describe('and its file was corrected since', () => {
      const corrected = { ...file, bytes: new Uint8Array([2]) }
      const attachments = [{ fileName: 'lineup.txt', size: 1 }]

      it('has the corrected one posted apart', () => {
        const owner = posted({ picked: [file] })
        change(owner, { picked: [corrected] })
        const next = owner.begin('A')!
        expect([next.retry, next.postId]).deep.equals([undefined, undefined])
        owner.finish('A', next, false, lost('msg_2'))
        expect(
          owner.arrived('A', arrives('On my way', { attachments }))
        ).equals(undefined)
        expect(owner.draft('A').picked).deep.equals([corrected])
        expect(owner.failed('A')).equals(true)
        expect(owner.begin('A')!.postId).equals('msg_2')
      })

      it('leaves the corrected one in the draft as the first arrives', () => {
        for (const behind of [false, true]) {
          const owner = posted({ picked: [file] })
          change(owner, { picked: [corrected] })
          if (behind) owner.startEdit('A', original)
          owner.arrived('A', arrives('On my way', { attachments }))
          if (behind) owner.cancelEdit('A')
          expect(owner.draft('A').picked).deep.equals([corrected])
          expect(owner.draft('A').editing).equals(undefined)
          // The first was all that had been sent.
          expect(owner.failed('A')).equals(false)
          expect(owner.begin('A')!.postId).equals(undefined)
        }
      })

      it('takes the same file, picked again, for the one that was sent', () => {
        const owner = posted({ picked: [file] })
        change(owner, {
          picked: [{ ...file, bytes: file.bytes.slice(), stagedId: 'again' }]
        })
        expect(
          owner.arrived('A', arrives('On my way', { attachments }))
        ).equals('sent')
        expect(owner.draft('A').picked).deep.equals([])
      })
    })

    describe('and a later send was refused', () => {
      /** Others were sent in its place, and refused. */
      function refusedSince(typed?: string): ChatDraftOwner {
        const owner = posted()
        change(owner, { text: 'On my way now' })
        const later = owner.begin('A')!
        if (typed != null) change(owner, { text: typed })
        owner.finish('A', later, false, new HttpError('forbidden', 'No'))
        return owner
      }

      it('keeps the failure behind the edit of another message', () => {
        const owner = refusedSince('Bring water')
        owner.startEdit('A', original)
        owner.arrived('A', arrives('On my way'))
        owner.cancelEdit('A')
        expect(owner.draft('A').text).equals('Bring water')
        expect(owner.failure('A')).equals(lstrings.chat_send_failed)
        expect(owner.begin('A')!.postId).equals(undefined)
      })

      it('keeps the failure as the edit of it is cancelled, not saved', () => {
        const cancelled = refusedSince()
        expect(cancelled.arrived('A', arrives('On my way'))).equals('edits')
        cancelled.cancelEdit('A')
        expect(cancelled.draft('A').text).equals('On my way now')
        expect(cancelled.failed('A')).equals(true)
        const saved = refusedSince()
        saved.arrived('A', arrives('On my way'))
        saved.finish('A', saved.begin('A')!, true)
        expect(saved.draft('A').text).equals('')
        expect(saved.failed('A')).equals(false)
      })

      it('leaves nothing of it where more was typed as the edit was saved', () => {
        const owner = refusedSince()
        owner.arrived('A', arrives('On my way'))
        const saving = owner.begin('A')!
        change(owner, { text: 'On my way now, with water' })
        owner.finish('A', saving, true)
        expect(owner.draft('A').text).equals('On my way now, with water')
        expect(owner.draft('A').editing?.id).equals('msg_1')
        owner.cancelEdit('A')
        expect(owner.draft('A').text).equals('')
        expect(owner.failed('A')).equals(false)
      })

      it('gives its words back once another message was edited instead', () => {
        const owner = refusedSince()
        owner.arrived('A', arrives('On my way'))
        expect(owner.startEdit('A', original)).equals(true)
        owner.finish('A', owner.begin('A')!, true)
        expect(owner.draft('A')).includes({
          text: 'On my way now',
          editing: undefined
        })
        expect(owner.failed('A')).equals(true)
      })
    })

    it('leaves the failure of a later send that came to nothing', () => {
      for (const error of [
        new ChatPostStands(),
        new HttpError('forbidden', 'No'),
        lost()
      ])
        for (const [next, how] of [
          [{ picked: [file] }, 'apart'],
          [{ text: 'On my way now' }, 'edits']
        ] as Array<[Partial<ChatDraft>, string]>) {
          const owner = posted()
          change(owner, next)
          expect(owner.stands('A')).equals(false)
          owner.finish('A', owner.begin('A')!, false, error)
          expect(owner.stands('A')).equals(error instanceof ChatPostStands)
          expect(owner.arrived('A', arrives('On my way'))).equals(how)
          expect(owner.failed('A')).equals(true)
          expect(owner.stands('A')).equals(false)
        }
      // One changed since is not the draft that was sent.
      const changed = posted()
      change(changed, { text: 'On my way now' })
      changed.finish('A', changed.begin('A')!, false, new ChatPostStands())
      change(changed, { text: 'On my way, and then' })
      expect(changed.stands('A')).equals(false)
    })

    it('has the same words edit it when they were sent without its card', () => {
      const preview = { url: 'https://example.org/', title: 'Schedule' }
      for (const when of ['in flight', 'after'] as const) {
        const owner = new ChatDraftOwner(newChatWorkspaceState())
        owner.write('A', { text: 'On my way', picked: [], scrollOffset: 0 })
        const first = owner.begin('A')!
        if (when === 'in flight') owner.discardRetry('A')
        owner.finish('A', first, false, lost())
        if (when === 'after') owner.discardRetry('A')
        const again = owner.begin('A')!
        only(again)
        owner.finish('A', again, false, new ChatPostStands())
        expect(owner.stands('A')).equals(true)
        expect(owner.arrived('A', arrives('On my way', { preview }))).equals(
          'edits'
        )
        owner.cancelEdit('A')
        expect(owner.draft('A').text, when).equals('')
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
