/**
 * Every state change around chat attachments, the composer band, the history
 * and what floats over it, made one after another by its reader and the other
 * members, each watched by `MotionAudit`.
 */
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import type { ChatLinkPreview } from '../../../src/common/chatLinkPreview'
import { makeId } from '../../../src/common/ids'
import type { HarnessContext, WebSession } from '../../core/spec'
import { until } from '../chat2Maestro'
import { MediaTilesChat } from './mediaTilesChat'
import {
  LONG,
  type MediaWorld,
  mediaWorld,
  openIn,
  type Person,
  photo,
  practiceClip,
  textFile
} from './mediaTilesWorld'
import { scriptPreviewPages } from './messageLinkFixture'
import { MotionAudit, watchForOverlap, watchForWords } from './motionAudit'

const BLOCKS = '/api/v1/chat/blocks'
/** What floats over the history: its own changes, not the scroll beneath. */
const OVER_THE_HISTORY =
  /^(chat-(jump-latest|latest-surface|attention|history-notice)|Go to latest|Checking mentions|Try again|Retry|\d+( unread|$))/
/** What stays as it was while its conversation is covered or slides. */
const KEPT_IN_PLACE = ['chat-pinned-band', 'chat-composer-band']
/** What a block changes in its conversation: a chat list beside it is not. */
const IN_THE_CONVERSATION =
  /^chat-(message|bubble|history|pinned|pin-|composer|avatar-lane|latest|jump|attention)/
/**
 * How long after the browser has heard of a block its rows may take to be
 * gone: their fade of 75 ms, and the frames either side of it.
 */
const HIDDEN_BY_MS = 175
/** No two lines alike: a recording tells how far rows went by their words. */
const TWELVE_LINES = [
  'Park by the north gate',
  'Cross the bridge, then keep left along the creek to the',
  'far field',
  'Bats and the big net are in the shed',
  'Code 4417',
  'Warm up on the grass and leave the infield alone',
  'Water',
  'Coach has the first aid kit and the spare helmets',
  'Two groups',
  'Pitchers throw behind the third base dugout',
  'We end at six',
  'Bring back every ball you can find in the trees'
].join('\n')

interface Rule {
  class: string
  action: string
  person?: string
  conversation?: string
  beforeAtMost?: number
  holdMs?: number
  times?: number
}

/** One pass over every step, on one phone or at one browser size. */
export async function attachmentMotion(
  ctx: HarnessContext,
  options: {
    pass: string
    size?: { width: number; height: number }
    reduced?: boolean
    /** Runs the steps with the phone's own Reduce Motion on. */
    around?: (chat: MediaTilesChat, steps: () => Promise<void>) => Promise<void>
  }
): Promise<void> {
  const reduced = options.reduced === true
  const world = await mediaWorld(ctx)
  try {
    const seeded = await seedMotion(ctx, world)
    const chat = await MediaTilesChat.start(ctx, world, {
      size: options.size,
      reduced
    })
    const audit = new MotionAudit({
      ctx,
      m: chat.m,
      web: chat.web,
      reduced,
      pass: options.pass
    })
    const steps = async (): Promise<void> => {
      await motionSteps(ctx, world, seeded, chat, audit)
      await audit.lookAgain()
    }
    if (options.around == null) await steps()
    else await options.around(chat, steps)
    await chat.web?.close()
    audit.finish()
  } finally {
    await world.stop()
  }
}

interface Seeded {
  main: string
  empty: string
  locked: string
  unread: string
  long: string
  clipId: string
  photoId: string
  documentId: string
  /** B's message in the main conversation, for replies and reports. */
  theirs: string
  /** A short message of B's in the long conversation, and three beside it. */
  short: string[]
  /** The oldest message there, beyond the first page. */
  oldest: string
}

async function postAs(
  world: MediaWorld,
  person: Person,
  conversationId: string,
  body: string,
  extra: { quoteId?: string; mentions?: string[] } = {}
): Promise<string> {
  const provider = await world.engine(person)
  await openIn(provider, conversationId)
  const sent = await provider.engine.sendText(conversationId, body, extra)
  assert(sent != null, `${person}’s message must be sent`)
  return sent.id
}

/** The conversations the steps open, written before the app is linked. */
async function seedMotion(
  ctx: HarnessContext,
  world: MediaWorld
): Promise<Seeded> {
  // C writes to A before A has any chat key, then leaves: A holds no key for
  // these until C is back.
  const c = await world.engine('C')
  const dm = await (await world.client('C')).createDm([world.people.A.userId])
  await openIn(c, dm.id)
  await c.engine.sendText(dm.id, 'Locked note one')
  await c.engine.sendText(dm.id, 'Locked note two')
  await world.leave('C')

  await world.engine('A')
  const main = await world.room(['B'])
  const empty = await world.room(['S'])
  const unread = await world.room(['B', 'S'])
  const b = (await world.engine('B')).engine
  const mention = { mentions: [world.people.A.userId] }
  const fill = async (
    conversationId: string,
    first: () => Promise<unknown>,
    count: number,
    last: () => Promise<unknown>
  ): Promise<void> => {
    await first()
    for (let i = 0; i < count; i++)
      await b.sendText(conversationId, `Practice note ${i + 1}`)
    await last()
  }
  const long = await world.room(['B', 'X'])
  let oldest = ''
  const short: string[] = []
  await Promise.all([
    fill(
      unread,
      async () => await b.sendText(unread, 'First mention', mention),
      105,
      async () => await b.sendText(unread, 'Newest mention', mention)
    ),
    fill(
      long,
      async () => {
        oldest = (await b.sendText(long, 'The oldest note'))!.id
      },
      105,
      async () => {
        for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
          short.push((await b.sendText(long, `Short note ${n}`))!.id)
        for (let i = 0; i < 14; i++)
          await b.sendText(long, `Later note ${i + 1}`)
      }
    ),
    (async () => {
      for (let i = 0; i < 14; i++)
        await b.sendText(main, `Earlier note ${i + 1}`)
    })()
  ])
  const a = await world.client('A')
  for (const id of [main, long]) {
    const row = (await a.chatConversations()).find(one => one.id === id)
    assert(row != null, 'A must list the conversation')
    await a.markChatRead(id, row.lastSeq)
  }
  const clip = await b.attach(main, [await practiceClip(ctx)], 'Practice clip')
  const file = await b.attach(main, [textFile('practice-lineup.txt')], '')
  assert(clip != null && file != null)
  const theirs = await postAs(world, 'B', main, 'See you at practice')
  const mine = (await world.engine('A')).engine
  await openIn(await world.engine('A'), main)
  const picture = await mine.attach(
    main,
    [photo('portrait.jpg', 600, 900, 40)],
    'Portrait photo'
  )
  assert(picture != null)
  return {
    main,
    empty,
    locked: dm.id,
    unread,
    long,
    clipId: clip.id,
    documentId: file.id,
    photoId: picture.id,
    theirs,
    short,
    oldest
  }
}

/**
 * The tray's add tile and Attach have one glyph, so one name, and as the tray
 * goes the audit takes the tile's place for a turn of Attach's. A turn of
 * either glyph is not seen so: their buttons, which have names of their own,
 * are judged.
 */
export const ONE_GLYPH = /^add$/

async function motionSteps(
  ctx: HarnessContext,
  world: MediaWorld,
  s: Seeded,
  chat: MediaTilesChat,
  audit: MotionAudit
): Promise<void> {
  const control = ctx.stack.control
  assert(control != null, 'the stack has no control routes')
  const { m, web, phone, platform } = chat
  const me = world.people.A.userId
  const rule = async (spec: Rule): Promise<() => Promise<void>> => {
    const made = (await control.call('PUT', 'rules', spec)) as {
      rule: { id: string }
    }
    let on = true
    return async () => {
      if (!on) return
      on = false
      await control.call('DELETE', `rules/${made.rule.id}`)
    }
  }
  /** A list held for as long as a phone's tree takes to read. */
  const SEEN_MS = phone ? 6000 : 2000
  const slowBlocks = async (
    work: () => Promise<void>,
    holdMs = 2000
  ): Promise<void> => {
    // The reads alone: a block is saved, and told, at once.
    const quick = await rule({
      class: 'blocks',
      action: 'hold-then-release',
      person: me,
      holdMs,
      times: 100
    })
    try {
      await work()
    } finally {
      await quick()
    }
  }
  const mine = async (): Promise<
    Awaited<ReturnType<typeof world.engine>>['engine']
  > => (await world.engine('A')).engine
  const theirs = async (): Promise<
    Awaited<ReturnType<typeof world.engine>>['engine']
  > => (await world.engine('B')).engine
  const others = async (): Promise<
    Awaited<ReturnType<typeof world.engine>>['engine']
  > => (await world.engine('S')).engine
  const bubble = (id: string): Record<string, unknown> => ({
    id: 'chat-message-' + id
  })
  /** The newest message of the conversation, as its author's engine has it. */
  const newest = async (room: string): Promise<string> => {
    const engine = await mine()
    const message = (await engine.open(room)).messages.at(-1)
    assert(message != null)
    return message.id
  }

  await audit.step('02-stage-two-photos', async () => {
    await chat.open(s.main)
    await audit.change(
      'first-chip',
      1,
      async () => {
        await chat.pick(photo('landscape.jpg', 900, 600, 90))
        await chat.stagedCount(1)
      },
      { pickerOnPhone: true }
    )
    await audit.change(
      'second-chip',
      1,
      async () => {
        await chat.pick(photo('tall.jpg', 600, 900, 140))
        await chat.stagedCount(2)
      },
      { pickerOnPhone: true }
    )
  })
  await audit.step(
    '03-remove-one',
    async () => {
      await audit.change('chip-removed', 1, async () => {
        await chat.removeFirst()
        await chat.stagedCount(1)
      })
      await audit.change('last-chip-removed', 1, async () => {
        await chat.removeFirst()
        await chat.stagedCount(0)
      })
    },
    '02-stage-two-photos'
  )
  if (web != null)
    await audit.step('04-drag-a-file', async () => {
      await chat.open(s.main)
      await audit.change('drop-overlay-comes', 1, async () => {
        await chat.dragFile('over', 'notes.txt')
      })
      await audit.change('drop-overlay-leaves', 1, async () => {
        await chat.dragFile('away', 'notes.txt')
      })
      await chat.dragFile('over', 'notes.txt')
      await delay(400)
      await audit.change('file-dropped', 1, async () => {
        await chat.dragFile('drop', 'notes.txt')
        await chat.stagedCount(1)
      })
      await chat.removeFirst()
      await chat.stagedCount(0)
    })
  await audit.step('05-picture-decrypts', async () => {
    // Opened first: a phone is slow to, and the app gives a held request up
    // after ten seconds.
    await chat.open(s.main)
    const clear = await rule({
      class: 'attachment',
      action: 'hold-then-release',
      person: me,
      holdMs: 9000
    })
    try {
      const sent = await (
        await theirs()
      ).attach(s.main, [photo('field.jpg', 800, 600, 200)], 'The far field')
      assert(sent != null)
      await chat.shown(bubble(sent.id))
      await delay(800)
      await audit.change('picture-over-placeholder', 2, async () => {
        await clear()
        await delay(1200)
      })
    } finally {
      await clear()
    }
  })
  // The viewer's photo stands on its tile's from its first frame, which the
  // audit takes for a pop: here it is only recorded, and `isOneThing`
  // (mediaTilesViewer.ts) judges it.
  await audit.step('07-failed-open', async () => {
    const clear = await rule({
      class: 'attachment',
      action: 'hold-then-fail',
      person: me,
      holdMs: 2000
    })
    try {
      await chat.open(s.main)
      await chat.reveal(s.clipId)
      await audit.change('video-box-to-failure', 4, async () => {
        await chat.tap('Open practice-clip.mp4')
        await delay(3000)
      })
      await chat.tapId('chat-viewer-back')
      await chat.gone({ id: 'chat-viewer-back' })
    } finally {
      await clear()
    }
  })
  // Chrome on a Mac may draw at half its rate from its first video on, in any
  // page and until it quits: a browser's audit plays its video last.
  const openAVideo = async (): Promise<void> => {
    await audit.step('06-open-a-video', async () => {
      await chat.open(s.main)
      await chat.reveal(s.clipId)
      await audit.change('video-box-to-player', 4, async () => {
        await chat.tap('Open practice-clip.mp4')
        await chat.shown({ id: 'chat-viewer-back' }, 30000)
        await delay(1000)
      })
      await audit.change('player-to-video-box', 4, async () => {
        await chat.tapId('chat-viewer-back')
        await chat.gone({ id: 'chat-viewer-back' })
      })
    })
  }
  if (phone) await openAVideo()
  await audit.step('08-reply-and-edit', async () => {
    const own = await postAs(world, 'A', s.main, 'Bring the green bases')
    await chat.open(s.main)
    const reply = await chat.openReply(s.theirs)
    await audit.change(
      'reply-chip-comes',
      1,
      async () => {
        await reply()
        await chat.shown({ text: '^Cancel reply$' })
      },
      { menu: true }
    )
    // A reader a few points short of the end is taken there by any change.
    await chat.toEnd()
    await chat.menu(own)
    await audit.change(
      'reply-turns-into-edit',
      1,
      async () => {
        await chat.tap('Edit')
        await chat.shown({ text: '^Cancel edit$' })
      },
      { menu: true }
    )
    await audit.change('edit-turns-back-into-reply', 1, async () => {
      await chat.tap('Cancel edit')
      await chat.shown({ text: '^Cancel reply$' })
    })
    await audit.change('reply-chip-leaves', 1, async () => {
      await chat.tap('Cancel reply')
      await chat.gone({ text: '^Cancel reply$' })
    })
    await audit.change('send-comes', 1, async () => {
      await chat.type('W')
    })
    await audit.change('send-leaves', 1, async () => {
      await m.eraseText({ characters: 1 })
    })
    if (web == null) return
    await audit.change('attachment-menu-opens', 1, async () => {
      await chat.tapId('chat-attachment-toggle')
    })
    await audit.change('attachment-menu-closes', 1, async () => {
      await m.pressKey({ key: 'Escape' })
    })
  })
  await audit.step('09-delete-a-photo', async () => {
    // A's own on this screen, and B's, as the other side sees it.
    const posts: Array<{
      id: string
      as: typeof mine
      side: string
    }> = []
    for (const [as, side] of [
      [mine, 'own'],
      [theirs, 'received']
    ] as const) {
      const sent = await (
        await as()
      ).attach(s.main, [photo(`${side}.jpg`, 500, 500, 60)], `Photo, ${side}`)
      assert(sent != null)
      posts.push({ id: sent.id, as, side })
    }
    await chat.open(s.main)
    for (const { id, as, side } of posts)
      await audit.change(`${side}-photo-deleted`, 2, async () => {
        await (await as()).deleteMessage(s.main, id)
        await delay(800)
      })
  })
  await audit.step('10-typing-and-reported', async () => {
    await chat.open(s.main)
    for (const time of ['first', 'second']) {
      const typist = await world.typist('B', s.main)
      await audit.change(`typing-line-comes-${time}`, 1, async () => {
        typist.start()
        await chat.shown({ text: '.* is typing…$' })
      })
      await audit.change(
        `typing-line-leaves-${time}`,
        1,
        async () => {
          typist.stop()
          await chat.gone({ text: '.* is typing…$' }, 20000)
        },
        { maxMs: 12000 }
      )
    }
    const reported = await postAs(world, 'B', s.main, 'A note to report')
    await chat.shown(bubble(reported))
    await chat.menu(reported)
    await chat.tap('Report')
    await chat.shown({ id: 'chat-safety-confirm' })
    await delay(500)
    await audit.change(
      'reported-line-comes',
      1,
      async () => {
        await chat.tapId('chat-safety-confirm')
        await chat.shown(
          { text: '.*administrators can now read that message.*' },
          20000
        )
      },
      // The question's sheet goes down over the rows as the line comes.
      { covers: true }
    )
    await chat.toEnd()
    await chat.menu(reported)
    await audit.change(
      'reported-line-leaves',
      1,
      async () => {
        await chat.tap('Pin')
        await chat.gone({
          text: '.*administrators can now read that message.*'
        })
      },
      { menu: true, about: /chat-composer|administrators|chat-message-row/ }
    )
    await (await world.client('A')).pinChatMessage(s.main, reported, false)
  })
  await audit.step('11-latest-notice-and-jump', async () => {
    const a = await world.client('A')
    await a.pinChatMessage(s.long, s.oldest, true)
    try {
      await chat.open(s.long)
      const latest = { about: OVER_THE_HISTORY }
      await audit.change(
        'go-to-latest-comes',
        1,
        async () => {
          await chat.leaveLatest()
        },
        { ...latest, scrolls: () => chat.scrolls }
      )
      await audit.change(
        'go-to-latest-leaves',
        1,
        async () => {
          await chat.toLatest()
        },
        { ...latest, scrolls: 'latest' }
      )
      let clear = await rule({
        class: 'history-page',
        action: 'fail',
        person: me,
        conversation: s.long
      })
      try {
        await audit.change('notice-comes', 1, async () => {
          await chat.tapId('chat-pinned-summary')
          await chat.shown({ id: 'chat-history-jump-retry' }, 30000)
        })
        await clear()
        clear = await rule({
          class: 'history-page',
          action: 'defer',
          person: me,
          conversation: s.long
        })
        await audit.change(
          'notice-error-to-loading',
          1,
          async () => {
            await chat.tapId('chat-history-jump-retry')
            // The app gives the request up after ten seconds, and a phone's
            // tree takes most of them to read: the tap on Cancel finds it.
            if (phone) await delay(500)
            else await chat.shown({ id: 'chat-history-jump-cancel' })
          },
          { quick: true }
        )
        await audit.change(
          'notice-leaves',
          1,
          async () => {
            await chat.tapId('chat-history-jump-cancel')
            await chat.gone({ id: 'chat-history-jump-cancel' })
          },
          { quick: true }
        )
      } finally {
        await clear()
      }
      await audit.change(
        'jump-and-highlight',
        2,
        async () => {
          await chat.tapId('chat-pinned-summary')
          await chat.shown(bubble(s.oldest), 40000)
          await delay(2500)
        },
        {
          maxMs: 12000,
          scrolls: 'jump',
          // Go to latest scales in on the notice's edge as it rises and falls.
          turns: /^(chat-(latest-surface|jump-latest)|chevron_right)$/
        }
      )
    } finally {
      await a.pinChatMessage(s.long, s.oldest, false)
    }
  })
  await audit.step('12-read-only-and-back', async () => {
    const a = await world.client('A')
    // A's own preference hint makes the app read its chats again: a role
    // change by itself reaches it only on the next read.
    const relist = async (muted: boolean): Promise<void> => {
      await a.updateChatPreferences(world.announcements, { muted })
    }
    // Written straight to the stack: the division's own screens offer a role
    // only to somebody already on its people list.
    const mayPost = async (allowed: boolean): Promise<void> => {
      if (allowed)
        await control.sql(
          "insert into scope_roles (id, user_id, scope_type, scope_id, role) values ($1, $2, 'division', $3, 'scorekeeper')",
          [makeId('scopeRole'), me, world.division]
        )
      else
        await control.sql(
          "delete from scope_roles where user_id = $1 and scope_type = 'division' and scope_id = $2",
          [me, world.division]
        )
    }
    await mayPost(true)
    try {
      await chat.open(world.announcements)
      await chat.shown({ id: 'chat-composer' })
      await chat.pick(photo('one.jpg', 600, 600, 20))
      await chat.stagedCount(1)
      await chat.pick(photo('two.jpg', 600, 600, 220))
      await chat.stagedCount(2)
      await audit.change('composer-to-banner', 1, async () => {
        await mayPost(false)
        await relist(true)
        await chat.shown({ text: 'Only division staff post here.*' }, 20000)
      })
      await audit.change('banner-to-composer', 1, async () => {
        await mayPost(true)
        await relist(false)
        await chat.gone({ text: 'Only division staff post here.*' }, 20000)
      })
    } finally {
      await mayPost(false)
    }
  })
  if (web != null)
    await audit.step('13-second-line', async () => {
      await chat.open(s.main)
      await chat.type('First line')
      const whole = async (): Promise<string[]> =>
        await web.page.evaluate(() => {
          const field = document.querySelector('[data-testid="chat-composer"]')!
          const wrong: string[] = []
          for (const node of [
            field,
            document.querySelector('[data-testid="chat-attachment-toggle"]')!,
            document.querySelector('[data-testid="chat-send"]')!
          ]) {
            const box = node.getBoundingClientRect()
            for (
              let at = node.parentElement;
              at !== null;
              at = at.parentElement
            ) {
              if (getComputedStyle(at).overflowY === 'visible') continue
              const clip = at.getBoundingClientRect()
              if (box.top < clip.top - 1 || box.bottom > clip.bottom + 1)
                wrong.push(`${node.getAttribute('data-testid')} is clipped`)
            }
          }
          return wrong
        })
      const cut: string[] = []
      // The new line itself is not eased: only that nothing is cut is judged.
      await m.pressKey({ key: 'Shift+Enter' })
      for (let i = 0; i < 6; i++) cut.push(...(await whole()))
      await m.inputText({ text: 'Second line' })
      cut.push(...(await whole()))
      await m.eraseText({ characters: 12 })
      for (let i = 0; i < 6; i++) cut.push(...(await whole()))
      audit.hold('composer-whole-at-each-line', 1, [...new Set(cut)])
      await m.eraseText({ characters: 10 })
    })
  await audit.step('14-attention', async () => {
    // A's own engine would claim the page rule: it is A's too.
    await world.leave('A')
    let clear = await rule({
      class: 'history-page',
      action: 'hold-then-fail',
      person: me,
      conversation: s.unread,
      // The older page alone: the newest one is asked for with a cursor too.
      beforeAtMost: 60,
      holdMs: 12000
    })
    try {
      await chat.go('/chat/' + s.unread)
      await chat.shown({ id: 'chat-attention-loading' }, 60000)
      await audit.change(
        'loading-strip-to-retry',
        1,
        async () => {
          // Scrolling stops the search, which then offers Retry.
          await chat.scrollUp(chat.points(900))
          await chat.shown({ id: 'chat-attention-retry' }, 40000)
        },
        {
          maxMs: 20000,
          about: OVER_THE_HISTORY,
          scrolls: () => chat.scrolls
        }
      )
      await clear()
      clear = await rule({
        class: 'history-page',
        action: 'hold-then-release',
        person: me,
        conversation: s.unread,
        beforeAtMost: 60,
        holdMs: phone ? 9000 : 4000
      })
      await audit.change(
        'retry-to-loading-strip',
        1,
        async () => {
          await chat.tapId('chat-attention-retry')
          // Its request is held for nine seconds, and a phone's tree takes
          // most of them to read: that the badge then comes proves the strip.
          if (phone) await delay(500)
          else await chat.shown({ id: 'chat-attention-loading' })
        },
        { about: OVER_THE_HISTORY, quick: true }
      )
      await audit.change(
        'loading-strip-to-badge',
        1,
        async () => {
          await clear()
          await chat.shown({ id: 'chat-attention-count' }, 40000)
        },
        { maxMs: 20000, about: OVER_THE_HISTORY, quick: true }
      )
      await audit.change(
        'badge-1-to-2',
        1,
        async () => {
          await postAs(world, 'B', s.unread, 'Another mention', {
            mentions: [me]
          })
          await chat.shown({ text: '^2 unread mentions.*' }, 20000)
        },
        { about: OVER_THE_HISTORY }
      )
      await audit.change(
        'attention-to-latest',
        1,
        async () => {
          await chat.toLatest()
        },
        { about: OVER_THE_HISTORY, scrolls: 'latest' }
      )
    } finally {
      await clear()
      await world.engine('A')
    }
  })
  await audit.step('15-document', async () => {
    const clear = await rule({
      class: 'attachment',
      action: 'hold-then-fail',
      person: me,
      holdMs: 2000
    })
    try {
      await chat.open(s.main)
      await chat.reveal(s.documentId)
      await audit.change('document-to-failure', 2, async () => {
        await chat.tap('Save practice-lineup.txt')
        await delay(3000)
      })
    } finally {
      await clear()
    }
    await audit.change('document-opens', 2, async () => {
      await chat.tap('Save practice-lineup.txt')
      await delay(2000)
    })
    // The share sheet has no Close of its own: it is dragged down.
    if (platform === 'ios')
      await m.swipe({ start: '50%,57%', end: '50%,98%', duration: 300 })
    else if (platform === 'android') await m.back()
  })
  await audit.step('16-edits', async () => {
    const engine = await mine()
    await openIn(await world.engine('A'), s.main)
    const reader = await theirs()
    await reader.open(s.main)
    const received = await reader.attach(
      s.main,
      [photo('caption.jpg', 700, 500, 110)],
      'Short'
    )
    const note = await engine.sendText(s.main, 'The schedule is up')
    assert(received != null && note != null)
    const page = await scriptPreviewPages(ctx)
    const thumbnail = await engine.uploadPreviewThumbnail(s.main, {
      ...photo('preview.jpg', 240, 160, 180),
      width: 240,
      height: 160
    })
    const preview: ChatLinkPreview = {
      url: new URL(page.url).href,
      title: page.title,
      description: 'Fields, times and who brings the bats.',
      siteName: 'Practice Plans',
      thumbnail
    }
    await chat.open(s.main)
    for (const [side, id, as] of [
      ['own', s.photoId, engine],
      ['received', received.id, reader]
    ] as const) {
      await chat.reveal(id)
      const tall = async (): Promise<number> =>
        (await chat.bounds('chat-message-' + id))?.height ?? 0
      const height = await tall()
      await audit.change(`${side}-caption-longer`, 2, async () => {
        await as.edit(s.main, id, LONG.slice(0, 220))
        await delay(800)
      })
      // Three lines more at least: none of the words is cut off.
      const longer = await tall()
      assert(
        longer > height + 45,
        `The ${side} caption's lines must show: ${height} to ${longer}`
      )
      await audit.change(`${side}-caption-shorter`, 2, async () => {
        await as.edit(s.main, id, 'Shorter')
        await delay(800)
      })
    }
    await chat.reveal(note.id)
    await audit.change('link-card-added', 2, async () => {
      await engine.edit(
        s.main,
        note.id,
        `The schedule is up ${preview.url}`,
        [],
        preview
      )
      await delay(1200)
    })
    await audit.change('link-card-removed', 2, async () => {
      await engine.edit(s.main, note.id, 'The schedule is up')
      await delay(800)
    })
  })
  await audit.step('17-pins', async () => {
    const [first, second, third] = s.short
    await chat.open(s.long)
    await chat.leaveLatest()
    // With these here, no row has its top where the band will come, so there
    // is nothing for it to clear. Android's rows are 90 to 99 points apart by
    // the phone, so there it is the first that is placed: just under the band.
    if (platform === 'android')
      await chat.placeTop(first, await belowHeader(85))
    else await chat.placeTop(second, await belowHeader(155))
    // Read clear of the band.
    const still = async (
      id: string,
      change: string,
      from: string,
      action: 'Pin' | 'Unpin'
    ): Promise<void> => {
      const before = await chat.bounds('chat-message-' + id)
      await chat.menu(from)
      await audit.change(
        change,
        1,
        async () => {
          await chat.tap(action)
          await delay(800)
        },
        { menu: true }
      )
      const after = await chat.bounds('chat-message-' + id)
      const moved =
        before == null || after == null
          ? 'the message left the screen'
          : Math.abs(after.y - before.y) > chat.points(1)
            ? `the message moved ${((after.y - before.y) / chat.points(1)).toFixed(1)} points`
            : undefined
      audit.hold(`${change}-holds-the-reader`, 1, moved == null ? [] : [moved])
    }
    await still(second, 'first-pin-band-comes', second, 'Pin')
    await still(second, 'second-pin-count', third, 'Pin')
    await still(second, 'count-back-to-one', third, 'Unpin')
    await still(second, 'last-unpin-band-leaves', second, 'Unpin')
    // Read where the band will cover it.
    await chat.placeTop(first, await belowHeader(12))
    await chat.menu(first)
    await audit.change(
      'band-covers-a-message',
      1,
      async () => {
        await chat.tap('Pin')
        await delay(900)
      },
      { menu: true }
    )
    const band = await chat.bounds('chat-pinned-band')
    const covered = await chat.bounds('chat-message-' + first)
    audit.hold(
      'covered-message-clears-the-band',
      1,
      band == null || covered == null
        ? ['the band or the message is not on screen']
        : covered.y < band.y + band.height
          ? ['the message is still under the band']
          : []
    )
    await still(first, 'unpin-leaves-it-there', first, 'Unpin')
    await chat.toLatest()
    const last = await newest(s.long)
    await still(last, 'pin-the-newest', last, 'Pin')
    await still(last, 'unpin-the-newest', last, 'Unpin')
    // Sent, and then read by B.
    const read = await postAs(world, 'A', s.long, 'Read this')
    await chat.shown(bubble(read))
    await delay(800)
    await audit.change('sent-to-read-by', 2, async () => {
      const b = await world.client('B')
      const row = (await b.chatConversations()).find(one => one.id === s.long)
      assert(row != null)
      await b.markChatRead(s.long, row.lastSeq)
      await delay(1500)
    })
  })
  await audit.step('18-arrivals', async () => {
    await chat.open(s.main)
    await chat.toLatest()
    const b = await theirs()
    const arrive = async (change: string, body: string): Promise<void> => {
      await audit.change(
        change,
        2,
        async () => {
          const sent = await b.sendText(s.main, body)
          assert(sent != null)
          await chat.shown(bubble(sent.id))
          await delay(600)
        },
        { oneWay: true }
      )
    }
    await arrive('one-line-arrives', 'One line')
    await arrive('twelve-lines-arrive', TWELVE_LINES)
    await audit.change(
      'two-arrive-together',
      2,
      async () => {
        await Promise.all([
          b.sendText(s.main, 'Together one'),
          b.sendText(s.main, 'Together two')
        ])
        await delay(1500)
      },
      { oneWay: true }
    )
    await chat.leaveLatest()
    await rowsStay('arrival-further-up', 2, async () => {
      await b.sendText(s.main, 'While A reads further up')
      await delay(1200)
    })
    await chat.toLatest()
    await chat.menu(await newest(s.main))
    await rowsStay(
      'arrival-with-a-menu-open',
      2,
      async () => {
        await b.sendText(s.main, 'While a menu is open')
        await delay(1200)
      },
      true
    )
    await chat.closeMenu()
    await chat.toLatest()
    await audit.change(
      'drag-while-a-message-grows',
      2,
      async () => {
        const sending = b.sendText(s.main, TWELVE_LINES)
        await chat.scrollUp(chat.points(200))
        await sending
        await delay(800)
      },
      { scrolls: () => chat.scrolls }
    )
    const a = await world.client('A')
    const engine = await mine()
    const pinned = (await engine.open(s.main)).messages.slice(-2)
    for (const one of pinned) await a.pinChatMessage(s.main, one.id, true)
    await chat.toLatest()
    await chat.twoPinned()
    for (const where of ['newest', 'further-up']) {
      if (where === 'further-up') await chat.leaveLatest()
      for (const blocked of [true, false])
        await rowsStay(
          `${blocked ? 'block' : 'unblock'}-somebody-else-${where}`,
          3,
          async () => {
            await a.setChatBlock(world.people.X.userId, blocked)
            await delay(2500)
          }
        )
    }
    for (const one of pinned) await a.pinChatMessage(s.main, one.id, false)
  })
  await audit.step('19-around-the-rows', async () => {
    const a = await world.client('A')
    const engine = await mine()
    const words = await engine.sendText(s.main, 'A pinned note')
    assert(words != null)
    const held = (await engine.open(s.main)).messages.filter(
      one => one.status === 'ok' && one.id !== words.id
    )
    const [other, extra] = held.slice(-2)
    await a.pinChatMessage(s.main, other.id, true)
    await a.pinChatMessage(s.main, words.id, true)
    await chat.open(s.main)
    if (web != null) {
      const row = `[data-testid="chat-message-${other.id}"]`
      await chat.reveal(other.id)
      await audit.change('hover-actions-come', 2, async () => {
        await m.hoverOn({ css: row })
      })
      await audit.change('hover-actions-leave', 2, async () => {
        await m.hoverOn({ id: 'chat-composer' })
      })
      await audit.change('emoji-picker-opens', 1, async () => {
        await m.tapOn({ css: '[role="button"][aria-label="Emoji"]' })
      })
      await audit.change('emoji-picked', 1, async () => {
        await m.tapOn({ css: '[role="button"][aria-label="grinning face"]' })
      })
      await audit.change('emoji-picker-closes', 1, async () => {
        await m.tapOn({ css: '[role="button"][aria-label="Cancel"]' })
      })
      await chat.tapId('chat-composer')
      await m.eraseText({ characters: 2 })
    } else {
      // Clear of the pinned band, or the drag is a tap on that.
      await chat.reveal(other.id, 100)
      const box = await chat.bounds('chat-bubble-' + other.id)
      assert(box != null)
      const y = Math.round(box.y + box.height / 2)
      const x = Math.round(box.x + box.width / 3)
      await audit.change('swipe-lets-go', 2, async () => {
        // Quick enough not to be a hold, and too short to be a reply.
        await m.swipe({
          start: chat.share(x, y),
          end: chat.share(x + chat.points(40), y),
          duration: 250
        })
      })
    }
    await audit.change(
      'pin-list-opens',
      1,
      async () => {
        await chat.tapId('chat-pinned-summary')
        await chat.shown({ id: 'chat-pin-' + words.id })
      },
      { covers: true }
    )
    await audit.change('pin-added-in-the-list', 1, async () => {
      await a.pinChatMessage(s.main, extra.id, true)
      await chat.shown({ id: 'chat-pin-' + extra.id })
    })
    await audit.change('pin-removed-in-the-list', 1, async () => {
      await a.pinChatMessage(s.main, extra.id, false)
      await chat.gone({ id: 'chat-pin-' + extra.id })
    })
    await audit.change(
      'pin-reworded-in-the-list',
      1,
      async () => {
        await engine.edit(
          s.main,
          words.id,
          'A pinned note, now with a good many more words than it had before, so that it wraps on to more lines'
        )
        await delay(1000)
      },
      { about: /^(chat-pin-|Pinned messages)/ }
    )
    await audit.change(
      'pin-list-closes',
      1,
      async () => {
        await chat.closeMenu()
        await chat.gone({ id: 'chat-pin-' + words.id })
      },
      { fadesOut: true }
    )
    for (const id of [other.id, words.id])
      await a.pinChatMessage(s.main, id, false)
    // A row far below a reader further up is not drawn.
    await chat.toLatest()
    const theirNote = await postAs(world, 'B', s.main, 'One more note')
    await chat.shown(bubble(theirNote))
    await chat.menu(theirNote)
    await audit.change(
      'confirmation-opens',
      1,
      async () => {
        await chat.tap('Block')
        await chat.shown({ id: 'chat-safety-cancel' })
      },
      { menu: true }
    )
    await audit.change(
      'confirmation-closes',
      1,
      async () => {
        await chat.tapId('chat-safety-cancel')
        await chat.gone({ id: 'chat-safety-cancel' })
      },
      { fadesOut: true }
    )
  })
  await audit.step('20-history-header', async () => {
    await chat.open(s.empty)
    await chat.shown({ text: '^No messages yet$' })
    await audit.change(
      'first-message',
      2,
      async () => {
        const sent = await (
          await others()
        ).sendText(s.empty, 'The first message here')
        assert(sent != null)
        await chat.shown(bubble(sent.id))
        await delay(600)
      },
      // The box it grows in rises as the line above it closes, then opens.
      { turns: /^chat-arriving-row$/ }
    )
    const clear = await rule({
      class: 'epochs',
      action: 'defer',
      person: me,
      conversation: s.locked
    })
    try {
      await chat.open(s.locked)
      await chat.shown({ text: '^Locked message$' }, 30000)
      const engine = await mine()
      const old = (await engine.open(s.locked)).messages.at(0)
      if (old?.status === 'locked')
        await engine
          .sendText(s.locked, 'About that note', { quoteId: old.id })
          .catch((error: unknown) => {
            // Until C has granted A a key, A may not be able to write here.
            ctx.degrade(`no quote of a locked message: ${String(error)}`)
          })
      // The holder comes back; its keys reach the app once the rule goes.
      const holder = await world.engine('C')
      await openIn(holder, s.locked)
      await holder.engine.fillGrants()
      await audit.change(
        'locked-history-opens',
        2,
        async () => {
          await clear()
          await chat.shown({ text: 'Locked note one' }, 40000)
          await delay(800)
        },
        { maxMs: 15000 }
      )
    } finally {
      await clear()
    }
  })
  await audit.step('21-blocked-people', async () => {
    const a = await world.client('A')
    const { X, Y } = world.people
    for (const person of [X, Y]) await a.setChatBlock(person.userId, true)
    const names = new Map(
      (await a.chatBlocks()).flatMap(row =>
        row.userIds.map(id => [id, row.shortName] as const)
      )
    )
    const nameX = names.get(X.userId)
    const nameY = names.get(Y.userId)
    assert(nameX != null && nameY != null)
    const openScreen = async (): Promise<void> => {
      await m.tapOn({ text: 'Blocked people.*' })
    }
    /** Account, with the row in view: the tap then scrolls nothing. */
    const account = async (): Promise<void> => {
      await chat.go('/account')
      await chat.shown({ id: phone ? 'tab-home' : 'edit-badge' }, 30000)
      await m.scrollUntilVisible({
        element: { text: 'Blocked people.*' },
        direction: 'DOWN',
        centerElement: true,
        timeout: 20000
      })
      await delay(500)
    }
    await account()
    await slowBlocks(async () => {
      await audit.change(
        'blocked-people-opens',
        1,
        async () => {
          await openScreen()
          await chat.shown({ text: '^Loading…$' })
        },
        { about: /^(Blocked people|Loading…|Done)/ }
      )
      await audit.change('loading-to-list', 1, async () => {
        await chat.shown({ text: `^Unblock ${nameX}$` }, 20000)
      })
    }, SEEN_MS)
    const elsewhere = async (
      change: string,
      id: typeof X.userId,
      blocked: boolean,
      wait: () => Promise<void>
    ): Promise<void> => {
      await audit.change(change, 1, async () => {
        await a.setChatBlock(id, blocked)
        await wait()
      })
    }
    await elsewhere('person-leaves', X.userId, false, async () => {
      await chat.gone({ text: `^Unblock ${nameX}$` })
    })
    await elsewhere('last-person-leaves', Y.userId, false, async () => {
      await chat.shown({ text: '^You have not blocked anyone\\.$' })
    })
    await elsewhere('person-comes', X.userId, true, async () => {
      await chat.shown({ text: `^Unblock ${nameX}$` })
    })
    await chat.tap(`Unblock ${nameX}`)
    await chat.shown({ id: 'chat-safety-confirm' })
    await delay(500)
    await control.setFault('not-saved')
    try {
      await audit.change('failure-line-comes', 1, async () => {
        await chat.tapId('chat-safety-confirm')
        await chat.shown({ text: '^That did not save\\..*' })
      })
    } finally {
      await control.setFault(null)
    }
    await audit.change(
      'unblocked-from-the-row',
      1,
      async () => {
        await chat.tapId('chat-safety-confirm')
        await chat.shown({ text: '^You have not blocked anyone\\.$' }, 20000)
      },
      // The centred card closes up over its failure line as it slides away.
      { turns: /^(Unblock .+\?|Their messages |chat-safety-|Cancel$|\[)/ }
    )
    await audit.change(
      'blocked-people-closes',
      1,
      async () => {
        await chat.tap('Done')
        await chat.gone({ text: '^You have not blocked anyone\\.$' })
      },
      { about: /^(Blocked people|You have not|Done)/ }
    )
    if (web == null) return
    // The page's own reads of the list fail while the flag is set.
    const patched = await web.page.evaluateOnNewDocument(path => {
      const own = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const address = input instanceof Request ? input.url : String(input)
        if (
          address.endsWith(path) &&
          Reflect.get(window, 'failBlocks') === true
        )
          // An answer, not a lost connection: that would show what is cached.
          return new Response(
            JSON.stringify({ code: 'internal', message: 'Synthetic failure' }),
            { status: 500, headers: { 'content-type': 'application/json' } }
          )
        return await own(input, init)
      }
    }, BLOCKS)
    try {
      await account()
      await web.page.evaluate(() => {
        Reflect.set(window, 'failBlocks', true)
      })
      await audit.change(
        'list-fails',
        1,
        async () => {
          await openScreen()
          await chat.shown({ text: '^Try again$' })
        },
        { about: /^(Blocked people|Loading…|Done|Try again|Chat could not)/ }
      )
      await web.page.evaluate(() => {
        Reflect.set(window, 'failBlocks', false)
      })
      await audit.change('list-retried', 1, async () => {
        await chat.tap('Try again')
        await chat.shown({ text: '^You have not blocked anyone\\.$' })
      })
      await chat.tap('Done')
    } finally {
      await web.page.removeScriptToEvaluateOnNewDocument(patched.identifier)
    }
  })
  await audit.step('22-draft-link-card', async () => {
    const first = await scriptPreviewPages(ctx)
    await chat.open(s.main)
    // The field is at its tallest before a link goes in, so what moves is the
    // card: the field's own growth is not eased here.
    await chat.type(LONG.slice(0, 520) + ' ')
    const card = { id: 'chat-dismiss-link-preview' }
    const picture = async (): Promise<void> => {
      if (web == null)
        await chat.shown({ id: 'chat-draft-preview-thumbnail' }, 20000)
      else
        await web.page.waitForSelector(
          '[data-testid="chat-draft-preview-thumbnail"]',
          { timeout: 20000 }
        )
    }
    const overlaps =
      web == null
        ? undefined
        : await watchForOverlap(
            web.page,
            'Spring practice schedule',
            'Fields, times and who brings the bats.'
          )
    await audit.change(
      'card-and-its-picture-come',
      1,
      async () => {
        await chat.typeOn(first.url)
        await chat.shown(card, 20000)
        await picture()
      },
      { maxMs: 12000 }
    )
    if (overlaps != null)
      audit.hold('title-clear-of-its-description', 1, await overlaps())
    await audit.change(
      'card-sent',
      1,
      async () => {
        await chat.send()
        await chat.gone(card, 20000)
      },
      { about: /^chat-(draft|dismiss|send)/ }
    )
    const sent = await until(
      async () => {
        const view = await (await mine()).open(s.main)
        return view.messages.find(one => one.body.includes(first.url))?.id
      },
      'the sent link',
      30000
    )
    // A second script takes the first one's place, so it is made only now.
    const second = await scriptPreviewPages(ctx)
    await chat.type(LONG.slice(0, 520) + ' ' + second.url)
    await chat.shown(card, 20000)
    await picture()
    await chat.menu(sent)
    await audit.change(
      'card-to-the-edited-card',
      1,
      async () => {
        await chat.tap('Edit')
        await chat.shown({ text: '^Cancel edit$' })
      },
      { menu: true }
    )
    await audit.change('card-back-to-the-draft-card', 1, async () => {
      await chat.tap('Cancel edit')
      await chat.gone({ text: '^Cancel edit$' })
    })
    await audit.change('card-dismissed', 1, async () => {
      await chat.tapId('chat-dismiss-link-preview')
      await chat.gone(card)
    })
    await chat.tapId('chat-composer')
    await m.eraseText({ characters: 521 + second.url.length })
  })
  await audit.step('23-leave-and-return', async () => {
    const a = await world.client('A')
    const engine = await mine()
    const b = await theirs()
    const pinned = (await engine.open(s.main)).messages.slice(-2)
    for (const one of pinned) await a.pinChatMessage(s.main, one.id, true)
    await chat.open(s.main)
    await chat.toLatest()
    await chat.reply(pinned[0].id)
    if (phone) await chat.tapId('chat-attachment-toggle')
    await delay(600)
    for (const drag of platform === 'ios' ? [false, true] : [false]) {
      const by = drag ? '-by-a-drag' : ''
      const before = await placesOf()
      await audit.change(
        `information-covers${by}`,
        1,
        async () => {
          await chat.tapId('chat-conversation-identity')
          await chat.shown({ id: 'chat-info-hero' })
        },
        { covers: true, rides: KEPT_IN_PLACE }
      )
      await b.sendText(s.main, 'Sent while information covers the chat')
      await audit.change(
        `back-from-information${by}`,
        1,
        async () => {
          if (drag) await chat.dragBack()
          else await chat.back()
          await chat.gone({ id: 'chat-info-hero' })
        },
        { covers: true, maxMs: 8000, rides: KEPT_IN_PLACE }
      )
      audit.hold(
        `everything-in-place-after-information${by}`,
        1,
        differences(before, await placesOf(), chat.points(1))
      )
    }
    if (platform === 'android') {
      // Back would close the panel, and then the keyboard that takes its
      // place, before it left the chat.
      await chat.tapId('chat-attachment-toggle')
      await delay(1500)
      await m.hideKeyboard()
    } else if (await chat.sees({ id: 'chat-attachment-panel' }, 800)) {
      // The first Back closes the panel, as the hardware one does.
      await chat.back()
      await delay(1500)
    }
    await delay(500)
    await audit.change(
      'left-for-the-chat-list',
      1,
      async () => {
        await chat.back()
        await delay(800)
      },
      { covers: true, rides: KEPT_IN_PLACE }
    )
    if (platform === 'ios') {
      await m.tapOn({ id: 'chat-conversation-' + s.main })
      await chat.shown({ id: 'chat-composer' }, 30000)
      await delay(1000)
      // iOS's question about notifications comes over the chat once a message
      // of one's own was sent.
      if (await chat.sees({ text: 'Not Now' }, 800)) {
        await m.tapOn({ text: 'Not Now' })
        await delay(1000)
      }
      await audit.change(
        'left-for-the-list-by-a-drag',
        1,
        async () => {
          await chat.dragBack()
        },
        { covers: true }
      )
    }
    for (const one of pinned) await a.pinChatMessage(s.main, one.id, false)
    // Blocked from the safety words, in a chat whose newest is their photo.
    const theirPhoto = await b.attach(
      s.main,
      [photo('private.jpg', 700, 700, 250)],
      'Not for a blocked reader'
    )
    assert(theirPhoto != null)
    for (const drag of platform === 'ios' ? [false, true] : [false]) {
      const by = drag ? 'by-a-drag' : 'by-the-button'
      await chat.open(s.main)
      await chat.shown(bubble(theirPhoto.id))
      await chat.tapId('chat-conversation-identity')
      await chat.shown({ id: 'chat-info-hero' })
      await m.tapOn({ id: 'chat-info-member-' + world.people.B.userId })
      await chat.shown({ text: '^Block .+' })
      await slowBlocks(async () => {
        await m.tapOn({ text: '^Block .+' })
        await chat.shown({ id: 'chat-safety-confirm' })
        await delay(500)
        await chat.tapId('chat-safety-confirm')
        await chat.gone({ id: 'chat-safety-confirm' }, 20000)
        await chat.back()
        const watch =
          web == null
            ? undefined
            : await watchForWords(web.page, ['Not for a blocked reader'])
        await audit.change(
          `return-to-a-blocked-person-${by}`,
          3,
          async () => {
            if (drag) await chat.dragBack()
            else await chat.back()
            await delay(3000)
          },
          { maxMs: 8000, rides: ['chat-composer-band'] }
        )
        const seen = (await watch?.()) ?? []
        if (web != null)
          audit.hold(`nothing-of-a-blocked-person-${by}`, 3, summary(seen, 0))
      }, SEEN_MS)
      await a.setChatBlock(world.people.B.userId, false)
    }
  })
  /** Sends what the composer holds, whose rows go one way for it. */
  const sent = async (
    change: string,
    gone?: () => Promise<void>,
    turns?: RegExp
  ): Promise<void> => {
    await audit.change(
      change,
      2,
      async () => {
        await chat.send()
        await gone?.()
        await delay(1500)
      },
      { oneWay: true, turns }
    )
  }
  await audit.step('25-sends', async () => {
    await chat.open(s.main)
    await chat.toLatest()
    await chat.type('A plain line')
    await sent('sent-plain')
    await chat.reply(await newest(s.main))
    await chat.type('A line of my own')
    await sent('sent-with-a-reply-chip', async () => {
      await chat.gone({ text: '^Cancel reply$' })
    })
    await chat.type(LONG.slice(0, 170))
    await sent('sent-with-five-lines')
  })
  await audit.step('26-sends-with-more', async () => {
    await chat.open(s.main)
    await chat.toLatest()
    const b = await theirs()
    const page = await scriptPreviewPages(ctx)
    await chat.type('Look at ' + page.url)
    await chat.shown({ id: 'chat-dismiss-link-preview' }, 20000)
    // Its picture has come too.
    await delay(3000)
    await sent('sent-with-a-link-card', async () => {
      await chat.gone({ id: 'chat-dismiss-link-preview' })
    })
    await chat.pick(photo('sent-one.jpg', 900, 600, 30))
    await chat.stagedCount(1)
    await chat.pick(photo('sent-two.jpg', 600, 900, 160))
    await chat.stagedCount(2)
    await chat.type('Two photos')
    await sent(
      'sent-with-two-photos',
      async () => {
        await chat.stagedCount(0)
      },
      ONE_GLYPH
    )
    await chat.type('Right after yours')
    await audit.change(
      'sent-while-another-grows',
      2,
      async () => {
        // Both on their way at once. A phone takes longer over a tap.
        const other = async (): Promise<unknown> =>
          await b.sendText(s.main, TWELVE_LINES)
        if (phone) {
          await chat.send()
          await other()
        } else await Promise.all([other(), chat.send()])
        await delay(1500)
      },
      { oneWay: true }
    )
  })
  await audit.step('24-a-member-is-blocked', async () => {
    const a = await world.client('A')
    const { C } = world.people
    const room = await world.room(['B', 'C'])
    const secret = 'Words of the blocked member'
    const older = await postAs(world, 'B', room, 'An ordinary note')
    const quoted = await postAs(world, 'C', room, `${secret}, first`)
    await postAs(world, 'B', room, 'About what was said', { quoteId: quoted })
    const c = await world.engine('C')
    await openIn(c, room)
    const picture = await c.engine.attach(
      room,
      [photo('blocked.jpg', 700, 700, 10)],
      `${secret}, with a photo`
    )
    assert(picture != null)
    const last = await postAs(world, 'C', room, `${secret}, last`)
    await a.pinChatMessage(room, older, true)
    await a.pinChatMessage(room, last, true)
    await chat.open(room)
    await chat.shown(bubble(last))
    await chat.reply(last)
    const blockAndBack = async (change: string): Promise<void> => {
      const typist = await world.typist('C', room)
      typist.start()
      try {
        await chat.shown({ text: '.* is typing…$' }).catch(() => undefined)
        await slowBlocks(async () => {
          const hints = web == null ? undefined : await blockHints(web.page)
          const watch =
            web == null ? undefined : await watchForWords(web.page, [secret])
          const began = Date.now()
          await audit.change(
            `${change}-blocked`,
            3,
            async () => {
              await a.setChatBlock(C.userId, true)
              await delay(5000)
            },
            {
              maxMs: 9000,
              about: IN_THE_CONVERSATION,
              menu: change === 'menu-open'
            }
          )
          if (watch != null && hints != null) {
            const [heard] = await hints()
            assert(heard != null, 'The browser must hear of the block')
            audit.hold(
              `${change}-shows-nothing-of-theirs`,
              3,
              summary(await watch(), heard - began + HIDDEN_BY_MS)
            )
          }
        })
      } finally {
        typist.stop()
      }
      if (change === 'pin-list-open') {
        await chat.closeMenu()
        await chat.gone({ id: 'chat-pin-' + older })
      }
      await audit.change(
        `${change}-unblocked`,
        3,
        async () => {
          await a.setChatBlock(C.userId, false)
          // Their pin is back with their messages. The reader is held at the
          // end through it, and an open menu closed, only once the history is
          // held (3): until then the menu may still cover the band.
          if (change === 'menu-open') await delay(4000)
          else await chat.twoPinned()
          await delay(1000)
        },
        { maxMs: 9000, about: IN_THE_CONVERSATION }
      )
    }
    await blockAndBack('conversation')
    await chat.twoPinned()
    // Android's Back closes the keyboard before what is open over the chat.
    if (platform === 'android') await m.hideKeyboard()
    await chat.tapId('chat-pinned-summary')
    await chat.shown({ id: 'chat-pin-' + last })
    await blockAndBack('pin-list-open')
    await chat.toLatest()
    await chat.menu(picture.id)
    await chat.shown({ text: '^Copy( text)?$' })
    await blockAndBack('menu-open')
  })
  if (!phone) await openAVideo()

  /** A place `below` points under the header, where the band will come. */
  async function belowHeader(below: number): Promise<number> {
    const header = await chat.bounds('chat-conversation-identity')
    assert(header != null, 'The conversation’s identity must be on screen')
    return header.y + header.height + chat.points(below)
  }

  /** What must be where it was once the conversation is back. */
  async function placesOf(): Promise<Map<string, number[]>> {
    const places = new Map<string, number[]>()
    for (const id of [
      'chat-pinned-band',
      'chat-composer-band',
      ...(phone ? ['chat-attachment-panel'] : [])
    ]) {
      const box = await chat.bounds(id)
      if (box != null) places.set(id, [box.x, box.y, box.width, box.height])
    }
    return places
  }

  /** A change during which no row on the screen may move. */
  async function rowsStay(
    change: string,
    easedBy: 2 | 3,
    act: () => Promise<void>,
    menu = false
  ): Promise<void> {
    const rows = (await (await mine()).open(s.main)).messages
      .slice(-30)
      .map(one => 'chat-message-' + one.id)
    // Those on show, whole on a phone, whose tree tells of all in one read.
    const places = async (): Promise<Map<string, number[]>> => {
      const all = await chat.allBounds()
      const pane = all.get('chat-message-history')
      const [header, band] = [
        all.get('chat-conversation-identity'),
        all.get('chat-composer-band')
      ]
      if (pane == null) return new Map()
      const top =
        header == null || web != null ? pane.y : header.y + header.height
      const bottom = band == null || web != null ? pane.y + pane.height : band.y
      return new Map(
        rows.flatMap(id => {
          const box = all.get(id)
          if (box == null) return []
          const shows =
            web == null
              ? box.y >= top && box.y + box.height <= bottom
              : box.y < bottom && box.y + box.height > top
          return shows ? [[id, [box.y]] as const] : []
        })
      )
    }
    const before = await places()
    await audit.change(change, easedBy, act, { unseen: true })
    // A phone's tree has nothing of what a menu covers: its recording alone
    // tells whether the rows jumped there.
    if (menu && web == null) return
    const after = await chat.allBounds()
    audit.hold(
      `${change}-moves-no-row`,
      easedBy,
      before.size === 0
        ? ['no row was on the screen to begin with']
        : differences(
            before,
            new Map([...after].map(([id, box]) => [id, [box.y]])),
            chat.points(1)
          )
    )
  }
}

function differences(
  before: Map<string, number[]>,
  after: Map<string, number[]>,
  point: number
): string[] {
  return [...before].flatMap(([id, was]) => {
    const now = after.get(id)
    if (now == null) return [`${id} is gone`]
    return was.some((value, i) => Math.abs(value - now[i]) > point)
      ? [`${id} went from ${was.join(',')} to ${now.join(',')}`]
      : []
  })
}

/** What was seen after `from` ms, one line for each way it was seen. */
/** When a page's socket brought word of a block, from now on. */
async function blockHints(
  page: WebSession['page']
): Promise<() => Promise<number[]>> {
  const heard: number[] = []
  const session = await page.createCDPSession()
  session.on(
    'Network.webSocketFrameReceived',
    (event: { response: { payloadData: string } }) => {
      if (event.response.payloadData.includes('"blocks"'))
        heard.push(Date.now())
    }
  )
  await session.send('Network.enable')
  return async () => {
    await session.detach()
    return heard
  }
}

function summary(
  seen: Array<{ at: number; words: string; how: string }>,
  from: number
): string[] {
  const late = seen.filter(one => one.at > from)
  return [...new Set(late.map(one => one.how))].map(how => {
    const times = late.filter(one => one.how === how).map(one => one.at)
    return `${how} from ${Math.min(...times)} ms to ${Math.max(...times)} ms`
  })
}
