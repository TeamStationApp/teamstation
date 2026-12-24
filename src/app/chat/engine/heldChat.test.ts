import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { HttpError } from '../../../common/errors'
import {
  ChatPostStands,
  UnconfirmedChatBlock,
  UnconfirmedChatPost
} from './context'
import {
  BLAIR,
  CASEY,
  flush,
  type HeldChat,
  heldChat,
  ME
} from './heldChat.test.helpers'

describe('what a doubt about the block list overtakes', () => {
  let made: HeldChat[] = []
  afterEach(() => {
    for (const each of made) each.engine.stop()
    made = []
  })
  const make = (options: Parameters<typeof heldChat>[0] = {}): HeldChat => {
    const f = heldChat(options)
    made.push(f)
    return f
  }
  async function opened(
    options: Parameters<typeof heldChat>[0] = {}
  ): Promise<HeldChat> {
    const f = make(options)
    const mine = f.say('cnv_1', ME, 'Mine')
    const casey = f.say('cnv_1', CASEY, 'From Casey')
    f.say('cnv_1', BLAIR, 'From Blair')
    f.pin('cnv_1', casey.id, mine.id)
    await f.engine.refresh()
    await f.engine.open('cnv_1')
    await f.engine.idle()
    f.log.length = 0
    return f
  }
  const bodies = (f: HeldChat): string[] =>
    f.engine.view('cnv_1')?.messages.map(message => message.body) ?? []
  const previews = (f: HeldChat): Array<string | undefined> =>
    f.engine.conversations().map(chat => chat.preview)
  const shows = (f: HeldChat): boolean =>
    f.engine.doubtOf('cnv_1') === f.engine.view('cnv_1')?.doubt
  const turns = async (count = 50): Promise<void> => {
    for (let i = 0; i < count; i += 1) await flush()
  }
  const failure = async (work: Promise<unknown>): Promise<unknown> =>
    await work.then(
      () => undefined,
      (error: unknown) => error
    )
  const sleep = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }

  it('does not keep a new doubt waiting behind another chat’s alerts', async () => {
    const f = await opened({ chats: ['cnv_1', 'cnv_2'] })
    const { seq } = f.say('cnv_2', BLAIR, 'Elsewhere')
    const slow = f.hold('messages', 'cnv_2')
    f.hint({
      type: 'chat',
      conversationId: 'cnv_2',
      kind: 'message',
      seq,
      at: ''
    })
    await slow.asked
    f.log.length = 0
    f.blocksHint()
    await turns()
    const asked = [...f.log]
    const ended = shows(f)
    slow.release()
    await f.engine.idle()
    expect(asked).includes('blocks')
    expect(ended).equals(true)
  })

  it('keeps no pins that were asked for before the list changed', async () => {
    const f = await opened()
    const seen = new Set<number>()
    f.engine.subscribe(() => {
      const view = f.engine.view('cnv_1')
      if (view != null && f.engine.isBlocked(CASEY) && shows(f))
        seen.add(view.pins!.length)
    })
    f.engine.close('cnv_1')
    const pins = f.hold('pins', 'cnv_1')
    const opening = f.engine.open('cnv_1')
    await pins.asked
    f.blockElsewhere(CASEY)
    f.blocksHint()
    await turns()
    expect(f.engine.isBlocked(CASEY)).equals(true)
    // The next read of the pins, which would have put this right, fails.
    f.failNext('pins')
    pins.release()
    await opening.catch(() => undefined)
    await f.engine.idle()
    expect(shows(f)).equals(true)
    // Casey's pin and the person's own: 2. Without Casey's: 1, or 0 until read.
    expect(Math.max(...seen, f.engine.view('cnv_1')!.pins!.length)).lessThan(2)
  })

  for (const saved of [true, false])
    it(`doubts the list after a block that got no answer: ${saved ? 'saved' : 'not saved'}`, async () => {
      const f = await opened()
      // No hint comes: the socket is down.
      if (!saved) f.failNext('setBlock')
      const write = saved ? f.hold('setBlock') : undefined
      const done = failure(f.engine.setBlocked(CASEY, true))
      await write?.asked
      write?.fail(new HttpError('offline', 'No answer in time'))
      const error = await done
      expect(error).instanceOf(UnconfirmedChatBlock)
      expect(shows(f), 'in doubt').equals(false)
      expect(await (error as UnconfirmedChatBlock).saved()).equals(saved)
      await f.engine.idle()
      expect(bodies(f).includes('From Casey')).equals(!saved)
      expect(shows(f)).equals(true)
    })

  for (const block of [true, false])
    it(`${block ? 'doubts the list after a report that blocks' : 'doubts nothing after a report alone'}, and got no answer`, async () => {
      const f = await opened()
      const casey = f.engine.view('cnv_1')!.messages[1]
      const send = f.client.reportChatMessage.bind(f.client)
      f.client.reportChatMessage = async report => {
        await send(report)
        throw new HttpError('offline', 'No answer in time')
      }
      const error = await failure(f.engine.report('cnv_1', casey.id, block))
      expect(error).includes({ code: 'offline' })
      expect(error instanceof UnconfirmedChatBlock).equals(block)
      expect(shows(f)).equals(!block)
      if (error instanceof UnconfirmedChatBlock)
        expect(await error.saved()).equals(true)
      await f.engine.idle()
      expect(bodies(f).includes('From Casey')).equals(!block)
    })

  it('takes a refused block for refused, with no doubt', async () => {
    const f = await opened()
    f.client.setChatBlock = async () => {
      throw new HttpError('forbidden', 'No')
    }
    const error = await failure(f.engine.setBlocked(CASEY, true))
    expect(error).not.instanceOf(UnconfirmedChatBlock)
    expect(shows(f)).equals(true)
  })

  it('brings the previews back after a reconnect whose list failed, with no chat open', async () => {
    const f = await opened()
    f.engine.close('cnv_1')
    expect(previews(f)).deep.equals(['From Blair'])
    f.failNext('blocks')
    f.resync()
    await f.engine.idle()
    await sleep(1800)
    await f.engine.idle()
    expect(previews(f)).deep.equals(['From Blair'])
  })

  it('brings the previews after a doubt that came during the first list read', async () => {
    const f = make()
    f.say('cnv_1', BLAIR, 'From Blair')
    const list = f.hold('blocks')
    const first = f.engine.refresh()
    await list.asked
    f.resync()
    list.release()
    await first
    await f.engine.idle()
    await f.engine.loadPreview('cnv_1')
    await sleep(1800)
    await f.engine.idle()
    expect(previews(f)).deep.equals(['From Blair'])
  })

  it('loses nothing said between a block and an unblock made elsewhere', async () => {
    const f = await opened()
    const slow = f.hold('list')
    f.resync()
    await slow.asked
    f.blockElsewhere(CASEY)
    f.say('cnv_1', CASEY, 'Said while blocked')
    const { seq } = f.say('cnv_1', BLAIR, 'After')
    f.blocksHint()
    f.hint({
      type: 'chat',
      conversationId: 'cnv_1',
      kind: 'message',
      seq,
      at: ''
    })
    await turns()
    f.blockElsewhere(CASEY, false)
    f.blocksHint()
    slow.release()
    await f.engine.idle()
    f.engine.close('cnv_1')
    await f.engine.open('cnv_1')
    expect(bodies(f)).deep.equals([
      'Mine',
      'From Casey',
      'From Blair',
      'Said while blocked',
      'After'
    ])
  })

  /**
   * The chat list is slow to answer, so the block list is not asked for while
   * Casey is blocked elsewhere, speaks, and is unblocked again.
   */
  async function between(
    f: HeldChat,
    read: () => Promise<void>
  ): Promise<void> {
    const slow = f.hold('list')
    f.resync()
    await slow.asked
    await turns()
    f.blockElsewhere(CASEY)
    f.blocksHint()
    await read()
    f.blockElsewhere(CASEY, false)
    f.blocksHint()
    slow.release()
  }

  it('asks again for an older page on its way as the doubt ends', async () => {
    const f = make({ pageSize: 4 })
    f.say('cnv_1', CASEY, 'Casey first')
    for (let i = 0; i < 6; i += 1) f.say('cnv_1', BLAIR, `Post ${i}`)
    await f.engine.refresh()
    await f.engine.open('cnv_1')
    await f.engine.idle()
    // Left, the chat is no part of the rereads: the list settles without it.
    f.engine.close('cnv_1')
    const page = f.hold('messages', 'cnv_1')
    let loading: Promise<unknown> | undefined
    await between(f, async () => {
      loading = f.engine.loadEarlier('cnv_1')
      await page.asked
    })
    await f.engine.idle()
    expect(shows(f), 'settled').equals(true)
    page.release()
    await loading
    // Not taken: it is asked for once more, as the person does.
    await f.engine.open('cnv_1')
    await f.engine.loadEarlier('cnv_1')
    expect(bodies(f)).has.length(7)
    expect(bodies(f)[0]).equals('Casey first')
  })

  it('reads an older page again that a doubt left short', async () => {
    const f = make({ pageSize: 4 })
    f.say('cnv_1', CASEY, 'Casey first')
    for (let i = 0; i < 6; i += 1) f.say('cnv_1', BLAIR, `Post ${i}`)
    await f.engine.refresh()
    await f.engine.open('cnv_1')
    await f.engine.idle()
    expect(bodies(f)).has.length(4)
    await between(f, async () => {
      await f.engine.loadEarlier('cnv_1')
    })
    await f.engine.idle()
    expect(bodies(f)).has.length(7)
    expect(bodies(f)[0]).equals('Casey first')
  })

  it('reads the pins again that a doubt left short, though they fail at its end', async () => {
    const f = await opened()
    await between(f, async () => {
      f.hint({ type: 'chatUser', kind: 'preferences' })
      await turns()
    })
    // One reread ends in the doubt, and the next one ends it.
    f.failNext('pins', 2)
    await f.engine.idle()
    expect(f.engine.view('cnv_1')!.pins).has.length(1)
    await sleep(2300)
    await f.engine.idle()
    expect(f.engine.view('cnv_1')!.pins).has.length(2)
  })

  describe('new words for a post that nobody heard the end of', () => {
    /** A post that gave up, stored or not, and its id. */
    async function lost(f: HeldChat, stored: boolean): Promise<string> {
      const post = f.client.postChatMessage.bind(f.client)
      f.client.postChatMessage = async (id, envelope) => {
        f.client.postChatMessage = post
        if (stored) await post(id, envelope)
        throw new HttpError('offline', 'No answer in time')
      }
      const error = await failure(f.engine.sendText('cnv_1', 'On my way'))
      expect(error).instanceOf(UnconfirmedChatPost)
      const { messageId } = error as UnconfirmedChatPost
      expect(messageId).not.equals(undefined)
      return messageId!
    }
    const mine = (f: HeldChat): string[] => bodies(f).slice(3)

    it('take its id, when it was not stored', async () => {
      const f = await opened()
      const id = await lost(f, false)
      const sent = await f.engine.sendText('cnv_1', 'On my way now', {
        replaces: id
      })
      expect(sent).includes({ id, body: 'On my way now' })
      expect(mine(f)).deep.equals(['On my way now'])
    })

    it('post nothing beside it, when it was', async () => {
      const f = await opened()
      const id = await lost(f, true)
      const error = await failure(
        f.engine.sendText('cnv_1', 'On my way now', { replaces: id })
      )
      expect(error).instanceOf(ChatPostStands)
      expect(mine(f)).deep.equals(['On my way'])
    })

    it('make a post of their own, when it was and has been deleted', async () => {
      const f = await opened()
      const id = await lost(f, true)
      const post = f.client.postChatMessage.bind(f.client)
      f.client.postChatMessage = async (chat, envelope) => {
        const stored = await post(chat, envelope)
        return stored.id === id
          ? { ...stored, ciphertext: '', clearedAt: stored.createdAt }
          : stored
      }
      const sent = await f.engine.sendText('cnv_1', 'On my way now', {
        replaces: id
      })
      expect(sent!.id).not.equals(id)
      expect(sent!.body).equals('On my way now')
    })
  })

  it('gives a send with a link card up after one deadline, not two', async () => {
    const f = await opened()
    let posts = 0
    f.client.postChatMessage = async () => {
      posts += 1
      throw new HttpError('offline', 'No answer in time')
    }
    const failed = await f.engine
      .sendText('cnv_1', 'See https://a.example', {
        preview: {
          url: 'https://a.example',
          title: 'A',
          description: '',
          siteName: ''
        }
      })
      .catch((error: unknown) => error)
    expect(failed).instanceOf(Error)
    expect(posts).equals(1)
  })
})
