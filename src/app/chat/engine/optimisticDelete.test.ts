import { expect } from 'chai'
import { describe, it } from 'mocha'

import { HttpError } from '../../../common/errors'
import type { MessageView } from './apply'
import { ChatEngineError, UnconfirmedChatPost } from './context'
import {
  deferred,
  type DeleteFixture,
  deleteFixture
} from './optimisticDelete.test.helpers'

function message(f: DeleteFixture, id: string): MessageView | undefined {
  return f.engine.view('cnv_1')!.messages.find(view => view.id === id)
}

/** Counts the chat's `conversation` events and what each showed of `id`. */
function watch(
  f: DeleteFixture,
  id: string
): { events: number; seen: Array<MessageView | undefined>; stop: () => void } {
  const result = {
    events: 0,
    seen: [] as Array<MessageView | undefined>,
    stop: () => {}
  }
  result.stop = f.engine.subscribe(event => {
    if (event.type !== 'conversation' || event.conversationId !== 'cnv_1') {
      return
    }
    result.events++
    result.seen.push(message(f, id))
  })
  return result
}

function pending(f: DeleteFixture): Map<string, Set<string>> {
  return (f.engine as unknown as { removing: Map<string, Set<string>> })
    .removing
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  return expect.fail('must reject')
}

describe('optimistic own delete', function () {
  it('D3: shows an own post removed at once and keeps it so once the delete lands', async function () {
    const f = await deleteFixture()
    const watched = watch(f, 'msg_1')
    const deleting = f.engine.deleteMessage('cnv_1', 'msg_1')
    expect(message(f, 'msg_1')).include({
      status: 'removed',
      removedBy: 'author',
      body: ''
    })
    expect(watched.events).equals(1)
    expect(f.posts).has.length(1)
    expect(f.posts[0]).include({ kind: 'delete' })
    expect(f.posts[0].targetIds).deep.equals(['msg_1', 'msg_2'])
    expect(message(f, 'msg_3')).include({ status: 'ok' })

    f.land(f.posts[0])
    f.posts[0].result.resolve(undefined)
    await deleting
    expect(message(f, 'msg_1')).include({ status: 'removed', body: '' })
    expect(pending(f).size).equals(0)
    expect(watched.events).equals(3)
    for (const seen of watched.seen) {
      expect(seen).include({ status: 'removed', body: '' })
    }
    watched.stop()
    f.engine.stop()
  })

  it('D4: puts the post back and passes the error on when the delete fails', async function () {
    const f = await deleteFixture()
    const before = message(f, 'msg_1')!
    expect(before).include({ status: 'ok', body: 'my first words, edited' })
    const deleting = f.engine.deleteMessage('cnv_1', 'msg_1')
    const watched = watch(f, 'msg_1')
    expect(message(f, 'msg_1')).include({ status: 'removed' })
    const error = new HttpError('forbidden', 'Not allowed')
    f.posts[0].result.reject(error)
    expect(await rejection(deleting)).equals(error)
    expect(message(f, 'msg_1')).deep.equals(before)
    expect(watched.events).equals(1)
    expect(watched.seen[0]).include({
      status: 'ok',
      body: 'my first words, edited',
      edited: true
    })
    expect(pending(f).size).equals(0)
    watched.stop()
    f.engine.stop()
  })

  it('D5: puts the post back when the delete may not have reached the server', async function () {
    const f = await deleteFixture()
    const before = message(f, 'msg_1')!
    const deleting = f.engine.deleteMessage('cnv_1', 'msg_1')
    const watched = watch(f, 'msg_1')
    const error = new UnconfirmedChatPost(
      new HttpError('offline', 'No connection'),
      async () => undefined
    )
    f.posts[0].result.reject(error)
    const thrown = await rejection(deleting)
    expect(thrown).equals(error)
    expect(thrown).instanceOf(UnconfirmedChatPost)
    expect(message(f, 'msg_1')).deep.equals(before)
    expect(watched.events).equals(1)
    expect(pending(f).size).equals(0)
    watched.stop()
    f.engine.stop()
  })

  it('D6: refuses another member’s post or an unknown id without showing it removed', async function () {
    const f = await deleteFixture()
    const watched = watch(f, 'msg_4')
    for (const id of ['msg_4', 'msg_99']) {
      const error = await rejection(f.engine.deleteMessage('cnv_1', id))
      expect(error).instanceOf(ChatEngineError)
      expect((error as ChatEngineError).code).equals('target')
    }
    expect(watched.events).equals(0)
    expect(f.posts).has.length(0)
    expect(message(f, 'msg_4')).include({ status: 'ok', body: 'their words' })
    expect(pending(f).size).equals(0)
    watched.stop()
    f.engine.stop()
  })

  it('D7: restores only the delete that failed when two are on their way', async function () {
    const f = await deleteFixture()
    const first = f.engine.deleteMessage('cnv_1', 'msg_1')
    const second = f.engine.deleteMessage('cnv_1', 'msg_3')
    expect(message(f, 'msg_1')).include({ status: 'removed' })
    expect(message(f, 'msg_3')).include({ status: 'removed' })
    const error = new HttpError('internal', 'Server error')
    f.posts[1].result.reject(error)
    expect(await rejection(second)).equals(error)
    expect(message(f, 'msg_3')).include({
      status: 'ok',
      body: 'my second words'
    })
    expect(message(f, 'msg_1')).include({ status: 'removed' })
    expect([...pending(f).get('cnv_1')!]).deep.equals(['msg_1'])
    f.land(f.posts[0])
    f.posts[0].result.resolve(undefined)
    await first
    expect(message(f, 'msg_1')).include({ status: 'removed' })
    expect(pending(f).size).equals(0)
    f.engine.stop()
  })

  it('D8: shows the post removed while the delete waits behind the visit sync', async function () {
    const f = await deleteFixture()
    const visit = deferred<undefined>()
    const posted = deferred<undefined>()
    let ran = false
    const sync = f.serial('cnv_1', async () => {
      await visit.promise
    })
    ;(
      f.engine as unknown as {
        post: (conversationId: string) => Promise<undefined>
      }
    ).post = async conversationId => {
      await f.serial(conversationId, async () => {
        ran = true
        await posted.promise
      })
      return undefined
    }
    const deleting = f.engine.deleteMessage('cnv_1', 'msg_1')
    await Promise.resolve()
    expect(ran).equals(false)
    expect(message(f, 'msg_1')).include({ status: 'removed', body: '' })
    visit.resolve(undefined)
    await sync
    expect(message(f, 'msg_1')).include({ status: 'removed' })
    posted.resolve(undefined)
    await deleting
    expect(ran).equals(true)
    f.engine.stop()
  })
})
