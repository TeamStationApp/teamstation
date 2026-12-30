/** A posted photo or video full screen: opening, pages, zoom, closing, sharing. */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import type { MessageView } from '../../../src/app/chat/engine/apply'
import type { OutgoingFile } from '../../../src/app/chat/engine/send'
import type { AttachmentRef } from '../../../src/common/chatContent'
import type { HarnessContext } from '../../core/spec'
import { runFfmpeg, screenshotText } from '../../core/video'
import type { RecordingEvent } from '../../faults/chatRecording'
import type { RuleSpec } from '../../faults/requestRules'
import { flattenPublicHierarchy, until } from '../chat2Maestro'
import type { MediaTilesChat } from './mediaTilesChat'
import { inChat, type Pass, shot } from './mediaTilesTray'
import {
  type MediaWorld,
  photo,
  type Provider,
  timedClip
} from './mediaTilesWorld'

interface Box {
  x: number
  y: number
  width: number
  height: number
}

const WORDS =
  'Practice moves to the far field on Thursday. Bring both helmets and water. '
const FRAME = 'chat-viewer-frame'
const DRAFT = 'Bring the bases'
const near = (one: number, other: number, by: number): boolean =>
  Math.abs(one - other) <= by

/** The open viewer, as a person has it. */
export class Viewer {
  constructor(
    readonly chat: MediaTilesChat,
    /** A browser of a phone's size, or a phone. */
    readonly touch: boolean
  ) {}

  async open(message: MessageView, name: string): Promise<void> {
    await this.chat.reveal(message.id, 0)
    await this.chat.pressWithin('chat-message-' + message.id, name)
    await this.stands()
  }

  /** Waits until it has come to rest. */
  async stands(): Promise<void> {
    await this.chat.shown({ id: 'chat-viewer-back' }, 20000)
    await delay(700)
  }

  async box(id = FRAME): Promise<Box> {
    const box = await this.chat.bounds(id)
    assert(box != null, `${id} must be on the screen`)
    return box
  }

  /**
   * The name over the date, or the message's words. A phone's tree leaves out
   * a view that says nothing itself, as their glass does: there it is where
   * its words are.
   */
  async words(of: 'title' | 'words', starts: string): Promise<Box> {
    const glass = await this.chat.bounds(`chat-viewer-${of}`)
    if (glass != null && glass.height > 0) return glass
    const said = flattenPublicHierarchy(await this.chat.m.hierarchy()).find(
      ({ text, bounds }) => text?.startsWith(starts) === true && bounds != null
    )?.bounds
    assert(said != null, `"${starts}" must be on the page`)
    return said
  }

  /** Whether the composer holds the draft. */
  async draft(): Promise<boolean> {
    const { web, m } = this.chat
    if (web != null)
      return await web.page.$eval(
        '[data-testid="chat-composer"]',
        (node, words) => (node as HTMLTextAreaElement).value === words,
        DRAFT
      )
    // An iPhone's tree has the field's name and not its words: they are read
    // off the screen, from the field alone, or an iPad's are too small.
    if (this.chat.platform === 'ios') {
      const { ctx } = this.chat
      const all = ctx.artifact('viewer-draft.png')
      const field = ctx.artifact('viewer-draft-field.png')
      writeFileSync(all, await m.screenshot())
      const at = await this.chat.bounds('chat-composer')
      assert(at != null, 'The composer must be on the screen')
      const [top, high] = [at.y, at.height].map(
        size => `iw*${size / this.chat.wide}`
      )
      await runFfmpeg([
        ...['-y', '-loglevel', 'error', '-i', all],
        ...['-vf', `crop=iw:${high}:0:${top}`, field]
      ])
      return screenshotText([field])[0].lines.join(' ').includes(DRAFT)
    }
    return (await this.chat.textOf('chat-composer')).includes(DRAFT)
  }

  async gone(): Promise<void> {
    await this.chat.gone({ id: 'chat-viewer-back' }, 10000)
    await delay(300)
  }

  /** By the chevron, the only way that every surface has. */
  async close(): Promise<void> {
    await this.chat.tapId('chat-viewer-back')
    await this.gone()
  }

  /** A finger's way over the page, in shares of the window. */
  async swipe(
    from: [number, number],
    to: [number, number],
    ms = 300
  ): Promise<void> {
    const { web, m } = this.chat
    if (web == null) {
      const at = ([x, y]: [number, number]): string => `${x}%,${y}%`
      await m.swipe({ start: at(from), end: at(to), duration: ms })
      return
    }
    const { page } = web
    const size = await page.evaluate(() => [innerWidth, innerHeight] as const)
    const point = (part: number): [number, number] => [
      (size[0] * (from[0] + (to[0] - from[0]) * part)) / 100,
      (size[1] * (from[1] + (to[1] - from[1]) * part)) / 100
    ]
    const touch = await page.touchscreen.touchStart(...point(0))
    const steps = Math.max(4, Math.round(ms / 16))
    for (let n = 1; n <= steps; n++) {
      await touch.move(...point(n / steps))
      await delay(16)
    }
    await touch.end()
  }

  async tapTwice(): Promise<void> {
    const { web, m } = this.chat
    if (web == null) await m.doubleTapOn({ id: FRAME })
    else {
      // An enlarged photo's own middle may be off the screen.
      const [x, y] = await web.page.evaluate(
        () => [innerWidth / 2, innerHeight * 0.4] as const
      )
      for (let n = 0; n < 2; n++) {
        await web.page.touchscreen.tap(x, y)
        await delay(90)
      }
    }
    await delay(600)
  }

  async key(name: 'ArrowRight' | 'ArrowLeft' | 'Escape'): Promise<void> {
    assert(this.chat.web != null)
    await this.chat.web.page.keyboard.press(name)
  }

  /** To the next page, or the one before. */
  async turn(by: 1 | -1): Promise<void> {
    if (this.touch)
      await this.swipe(
        by === 1 ? [85, 45] : [15, 45],
        by === 1 ? [15, 45] : [85, 45],
        250
      )
    else await this.key(by === 1 ? 'ArrowRight' : 'ArrowLeft')
    await delay(900)
  }

  /** Whether some words are on the page or said of it. */
  async says(words: string): Promise<boolean> {
    if (this.chat.web != null)
      return await this.chat.web.page.evaluate(
        text =>
          [
            ...document.querySelectorAll('[data-testid="chat-media-viewer"] *')
          ].some(
            node =>
              node.closest('[aria-hidden="true"]') == null &&
              (node.getAttribute('aria-label') === text ||
                (node.children.length === 0 && node.textContent === text))
          ),
        words
      )
    // Android lists the pages beside this one too, off the screen.
    const [least, most] = [2, this.chat.wide - 2].map(at =>
      this.chat.points(at)
    )
    return flattenPublicHierarchy(await this.chat.m.hierarchy()).some(
      ({ text, bounds }) =>
        text === words &&
        (bounds == null || (bounds.x + bounds.width > least && bounds.x < most))
    )
  }

  /** The words over the page and under it, which no page change moves. */
  async furniture(): Promise<string> {
    const ids = ['chat-viewer-back', 'chat-viewer-title', 'chat-viewer-words']
    if (this.chat.phone) ids.push('chat-viewer-share')
    const all = await this.chat.allBounds()
    return ids
      .map(id => {
        const box = all.get(id)
        return `${id} ${box == null ? 'none' : [box.x, box.y, box.width, box.height].map(Math.round).join(',')}`
      })
      .join('\n')
  }
}

/** The files the app asks for, from now on. */
export async function asks(
  ctx: HarnessContext,
  world: MediaWorld
): Promise<() => Promise<string[]>> {
  const { control } = ctx.stack
  assert(control != null, 'the stack has no control routes')
  const read = async (after: number): Promise<RecordingEvent[]> => {
    const { events } = (await control.call(
      'GET',
      `recording?type=media-request&after=${after}&person=${world.people.A.userId}`
    )) as { events: RecordingEvent[] }
    return events
  }
  const from = (await read(0)).at(-1)?.event ?? 0
  return async () =>
    (await read(from)).flatMap(event =>
      event.type === 'media-request' ? [event.path.split('/').at(-1)!] : []
    )
}

export async function rule(
  ctx: HarnessContext,
  spec: RuleSpec
): Promise<() => Promise<void>> {
  const { control } = ctx.stack
  assert(control != null, 'the stack has no control routes')
  const made = (await control.call('PUT', 'rules', spec)) as {
    rule: { id: string }
  }
  let cleared = false
  return async () => {
    if (cleared) return
    cleared = true
    await control.call('DELETE', `rules/${made.rule.id}`)
  }
}

export async function posted(
  { engine }: Provider,
  chat: MediaTilesChat,
  room: string,
  files: OutgoingFile[],
  words = ''
): Promise<MessageView> {
  const sent = await engine.attach(room, files, words)
  assert(sent != null)
  await chat.shown({ id: 'chat-message-' + sent.id }, 30000)
  // Its photos have decrypted.
  await delay(3500)
  return sent
}

interface Seen {
  x: number
  y: number
  width: number
  height: number
  opacity: number
}

/** Where the photo is drawn, frame after frame, from now for `ms`. */
async function watched(
  chat: MediaTilesChat,
  ms: number,
  act: () => Promise<void>
): Promise<Seen[]> {
  assert(chat.web != null)
  const { page } = chat.web
  await page.evaluate(last => {
    const seen: Seen[] = []
    ;(window as unknown as { viewerFrames: Seen[] }).viewerFrames = seen
    const end = performance.now() + last
    const look = (): void => {
      const node = document.querySelector('[data-testid="chat-viewer-frame"]')
      if (node != null) {
        const { x, y, width, height } = node.getBoundingClientRect()
        let opacity = 1
        for (let at: Element | null = node; at != null; at = at.parentElement)
          opacity *= Number(getComputedStyle(at).opacity)
        seen.push({ x, y, width, height, opacity })
      }
      if (performance.now() < end) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, ms)
  await act()
  await delay(ms)
  const all = await page.evaluate(
    () => (window as unknown as { viewerFrames: Seen[] }).viewerFrames
  )
  return all.filter(({ opacity }) => opacity > 0)
}

/**
 * The photo leaves its tile, or comes back into it, as one thing: whole from
 * its first frame, at the tile's own place, and nowhere in a leap. The motion
 * audit cannot tell this from a photo that pops up over the page.
 */
function isOneThing(seen: Seen[], tile: Box, what: string): void {
  assert(seen.length >= 6, `${what} is seen on its way: ${seen.length} frames`)
  assert(
    seen.every(({ opacity }) => opacity > 0.99),
    `${what} never fades`
  )
  const [first, last] = [seen[0], seen.at(-1)!]
  const far = (one: Box, other: Box): number =>
    Math.max(
      Math.abs(one.x - other.x),
      Math.abs(one.y - other.y),
      Math.abs(one.width - other.width),
      Math.abs(one.height - other.height)
    )
  const way = far(first, last)
  const atTile = Math.min(far(first, tile), far(last, tile))
  assert(
    atTile <= way * 0.35,
    `${what} is ${atTile.toFixed(0)} px from its tile, of ${way.toFixed(0)} in all`
  )
  for (let n = 1; n < seen.length; n++) {
    const step = far(seen[n - 1], seen[n])
    assert(
      step <= way * 0.45,
      `${what} leaps ${step.toFixed(0)} of ${way.toFixed(0)} px in a frame`
    )
  }
}

/** #672's viewer for photos. */
export async function photoViewer(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const touch = chat.phone || options.touch === true
    const view = new Viewer(chat, touch)
    const them = await world.engine('B')
    const room = await world.room(['B'])
    for (let n = 1; n <= 8; n++)
      await them.engine.sendText(room, `Practice note ${n}`)
    const long = WORDS.repeat(8)
    // Larger than a phone's screen, as a camera's are: enlarged, they are drawn
    // again at that size.
    const portrait = photo('portrait.jpg', 1800, 2700, 40)
    const landscape = photo('landscape.jpg', 2700, 1800, 140)
    await chat.open(room)
    const several = await posted(
      them,
      chat,
      room,
      [portrait, landscape, await timedClip(ctx)],
      long
    )
    const seen = await asks(ctx, world)

    // It opens on the photo that was tapped, whole between header and words.
    await view.open(several, 'landscape.jpg')
    await shot(chat, `viewer-photo-${pass}`)
    const sender = world.people.B.name
    assert(await view.says(`Photo 2 of 3 from ${sender}`), 'The tapped photo')
    const [frame, title, words] = [
      await view.box(),
      await view.words('title', `${sender}, `),
      await view.words('words', WORDS.slice(0, 40))
    ]
    assert(near(frame.width / frame.height, 1.5, 0.03), 'All of the photo')
    assert(title.y + title.height <= frame.y + 1, 'Under the title')
    assert(frame.y + frame.height <= words.y + 1, 'Over the words')
    assert.equal(await chat.sees({ id: 'chat-viewer-share' }, 800), chat.phone)

    if (chat.web != null) {
      await view.close()
      const tile = await chat.web.page.$eval(
        `[data-testid="chat-message-${several.id}"] [aria-label$="landscape.jpg"]`,
        node => {
          const { x, y, width, height } = node.getBoundingClientRect()
          return { x, y, width, height }
        }
      )
      const opens = await watched(chat, 900, async () => {
        await chat.pressWithin('chat-message-' + several.id, 'landscape.jpg')
      })
      isOneThing(opens, tile, 'The opening photo')
      await view.stands()
      const closes = await watched(chat, 700, async () => {
        await chat.tapId('chat-viewer-back')
      })
      isOneThing(closes, tile, 'The closing photo')
      await view.gone()
      await view.open(several, 'landscape.jpg')
    }

    // Its header, words and Share stay where they are on every page.
    const still = await view.furniture()
    await view.turn(1)
    await shot(chat, `viewer-video-page-${pass}`)
    assert.equal(await view.furniture(), still, 'Nothing beside the page moves')
    await view.turn(-1)
    await view.turn(-1)
    assert(await view.says(`Photo 1 of 3 from ${sender}`), 'The first photo')
    assert.deepEqual(await seen(), [], 'Its tiles had opened the photos')
    await view.close()

    // The place in the history and the draft are as they were.
    await chat.type(DRAFT)
    // Opening puts a phone's keyboard away, and it stays so.
    await view.open(several, 'landscape.jpg')
    await view.close()
    await chat.reveal(several.id, 0)
    const before = await chat.bounds('chat-message-' + several.id)
    const ways: Array<[string, () => Promise<void>]> = [
      [
        'the chevron',
        async () => {
          await chat.tapId('chat-viewer-back')
        }
      ]
    ]
    if (touch)
      ways.push([
        'a swipe down',
        async () => {
          await view.swipe([50, 40], [50, 75], 400)
        }
      ])
    if (chat.web != null)
      ways.push([
        'Escape',
        async () => {
          await view.key('Escape')
        }
      ])
    if (chat.platform === 'android')
      ways.push([
        'Back',
        async () => {
          await chat.m.back()
        }
      ])
    for (const [way, close] of ways) {
      await chat.pressWithin('chat-message-' + several.id, 'landscape.jpg')
      await view.stands()
      await close()
      await view.gone()
      const after = await chat.bounds('chat-message-' + several.id)
      assert(
        before != null &&
          after != null &&
          near(before.y, after.y, chat.points(2)),
        `${way} returns to the same place: ${before?.y} and ${after?.y}`
      )
      assert.equal(await view.draft(), true, `${way} keeps the draft`)
    }

    if (touch) {
      // To it by a swipe: what a phone's list opened on is another page.
      await view.open(several, 'portrait.jpg')
      await view.turn(1)
      // A short swipe goes back; an enlarged photo moves and does not close.
      await view.swipe([50, 40], [50, 47], 700)
      await delay(600)
      const back = await view.box()
      assert(near(back.y, frame.y, chat.points(2)), 'A short swipe goes back')
      await view.tapTwice()
      const large = await view.box()
      assert(
        large.height > frame.height * 1.8 || large.width > frame.width * 1.8,
        'Two taps enlarge it'
      )
      assert(
        await view.says(`Photo 2 of 3 from ${sender}`),
        'Enlarged, it stays on its page'
      )
      await shot(chat, `viewer-zoomed-${pass}`)
      await view.swipe([50, 40], [50, 70], 400)
      await delay(700)
      assert(await chat.sees({ id: 'chat-viewer-back' }, 1000), 'It stays open')
      await view.swipe([80, 45], [20, 45], 300)
      await delay(700)
      assert(
        await view.says(`Photo 2 of 3 from ${sender}`),
        'An enlarged photo turns no page'
      )
      await view.tapTwice()
      const small = await view.box()
      assert(
        near(small.width, frame.width, 2) && near(small.y, frame.y, 2),
        'Two more take it back'
      )
      await view.close()
    }

    // An edit shows in it, and a photo without words has no bubble.
    await them.engine.edit(room, several.id, 'The near field')
    await delay(1500)
    await view.open(several, 'portrait.jpg')
    assert(await view.says('The near field'), 'The words as they are now')
    await view.close()
    const alone = await posted(await world.engine('A'), chat, room, [
      photo('tall.jpg', 500, 1500, 90)
    ])
    await view.open(alone, 'tall.jpg')
    await view.words('title', 'You')
    if (chat.web != null)
      assert((await chat.textOf('chat-viewer-title')).startsWith('You'))
    const bubble = await chat.bounds('chat-viewer-words')
    assert(bubble == null || bubble.height < 1, 'No words, no bubble')
    await shot(chat, `viewer-own-${pass}`)
    await view.close()

    if (touch) {
      // A held photo opens its message's menu, and never the viewer.
      await chat.pressAndHold('chat-message-' + alone.id, 'tall.jpg')
      await chat.shown({ id: 'chat-message-spotlight' })
      assert.equal(await chat.sees({ id: 'chat-viewer-back' }, 1200), false)
      await chat.closeMenu('8%,30%')
      await chat.gone({ id: 'chat-message-spotlight' })
    }
    if (chat.web != null) {
      const odd = await posted(them, chat, room, [
        {
          fileName: 'odd.heic',
          contentType: 'image/heic',
          bytes: new TextEncoder().encode('no browser draws this'),
          width: 900,
          height: 600
        }
      ])
      await view.open(odd, 'odd.heic')
      assert(await view.says("This device can't show this photo."))
      assert.equal(await view.says('Try again'), false)
      await shot(chat, `viewer-undrawable-${pass}`)
      await view.close()
    }
  })
}

/** What the page's one video does; a phone's is read from its screen. */
async function playing(
  chat: MediaTilesChat
): Promise<{ at: number; paused: boolean } | undefined> {
  assert(chat.web != null)
  return await chat.web.page.evaluate(() => {
    const video = document.querySelector<HTMLVideoElement>(
      '[data-testid="chat-media-viewer"] video'
    )
    return video == null || video.readyState < 2
      ? undefined
      : { at: video.currentTime, paused: video.paused }
  })
}

/** Sees that the picture moves. */
async function moves(chat: MediaTilesChat): Promise<void> {
  if (chat.web != null) {
    const first = await until(
      async () => {
        const now = await playing(chat)
        return now?.paused === false && now.at > 0 ? now : undefined
      },
      'the video to play',
      30000
    )
    await delay(700)
    assert((await playing(chat))!.at > first.at, 'Its time goes on')
    return
  }
  await delay(1500)
  const first = await chat.m.screenshot()
  await delay(900)
  assert(
    !Buffer.from(first).equals(Buffer.from(await chat.m.screenshot())),
    'Its picture moves'
  )
}

export async function oneTapVideo(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const touch = chat.phone || options.touch === true
    const view = new Viewer(chat, touch)
    const them = await world.engine('B')
    const room = await world.room(['B'])
    await chat.open(room)
    const clip = await timedClip(ctx)
    const sent = await posted(
      them,
      chat,
      room,
      [clip, photo('beside.jpg', 900, 600, 140)],
      'The warm up'
    )
    const name = 'Open ' + clip.fileName
    const seen = await asks(ctx, world)
    await view.open(sent, name)
    await moves(chat)
    await shot(chat, `viewer-video-${pass}`)
    const [player, words] = [
      await view.box(),
      await view.words('words', 'The warm up')
    ]
    assert(
      player.y + player.height <= words.y + 1,
      'Its controls are clear of the words'
    )
    assert.deepEqual(await seen(), [sent.attachments[0].id], 'One download')
    const still = await view.furniture()
    if (chat.web != null) {
      // From the player, Right seeks; from Back it turns the page.
      const focus = async (css: string): Promise<void> => {
        await chat.web!.page.$eval(css, node => {
          ;(node as HTMLElement).focus()
        })
      }
      await focus('[data-testid="chat-media-viewer"] video')
      await view.key('ArrowRight')
      await delay(600)
      assert.notEqual(await playing(chat), undefined, 'It stays on its page')
      await focus('[data-testid="chat-viewer-back"]')
    }
    await view.turn(1)
    assert.equal(await view.furniture(), still, 'Nothing beside the page moves')
    if (chat.web != null)
      assert.equal(
        await chat.web.page.$$eval(
          '[data-testid="chat-media-viewer"] video',
          nodes => nodes.filter(node => !node.paused).length
        ),
        0,
        'Its page left, it stops'
      )
    await view.close()
    if (chat.web != null)
      assert.equal(await chat.web.page.$('video'), null, 'Closed, it is gone')

    // It is there already the next time, and its tile shows a frame of it.
    const again = await asks(ctx, world)
    await view.open(sent, name)
    await moves(chat)
    assert.deepEqual(await again(), [], 'A reopen downloads nothing')
    await view.close()
    await chat.shown(
      chat.web == null
        ? { id: 'chat-video-poster' }
        : {
            css: `[data-testid="chat-message-${sent.id}"] [data-testid="chat-video-poster"]`
          }
    )
    await shot(chat, `viewer-video-closed-${pass}`)
  })
}

export async function viewerLifetimes(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const touch = chat.phone || options.touch === true
    const view = new Viewer(chat, touch)
    const them = await world.engine('B')
    const room = await world.room(['B'])
    const other = await world.room(['S'])
    const me = world.people.A.userId
    const field = photo('field.jpg', 900, 600, 140)
    await chat.open(room)
    const unread = async (): Promise<number> => {
      const { engine } = await world.engine('A')
      await engine.refresh()
      const found = engine.conversations().find(({ id }) => id === room)
      return found?.unread ?? 0
    }

    // What comes behind it waits unread, and its row may leave the page.
    const first = await posted(them, chat, room, [field], 'The far field')
    await view.open(first, 'field.jpg')
    for (let n = 1; n <= 30; n++)
      await them.engine.sendText(room, `Behind it ${n}`)
    await delay(2500)
    assert(await chat.sees({ id: 'chat-viewer-back' }, 1000), 'It stays open')
    assert((await unread()) >= 25, 'What came behind it is not read')
    await shot(chat, `viewer-over-thirty-${pass}`)
    await view.close()
    await until(
      async () => ((await unread()) === 0 ? true : undefined),
      'the messages to be read once it has closed',
      20000
    )

    // It goes with its message, its sender and its conversation.
    const gone = await posted(them, chat, room, [field], 'To be deleted')
    await view.open(gone, 'field.jpg')
    await them.engine.deleteMessage(room, gone.id)
    await view.gone()

    const client = await world.client('A')
    const theirs = await posted(them, chat, room, [field], 'To be hidden')
    await view.open(theirs, 'field.jpg')
    await client.setChatBlock(world.people.B.userId, true)
    try {
      await view.gone()
      assert.equal(await chat.sees({ text: '^To be hidden$' }, 1000), false)
    } finally {
      await client.setChatBlock(world.people.B.userId, false)
    }
    await chat.shown({ id: 'chat-message-' + theirs.id }, 30000)
    await delay(2500)

    await view.open(theirs, 'field.jpg')
    await chat.open(other)
    assert.equal(await chat.sees({ id: 'chat-viewer-back' }, 1000), false)
    await chat.open(room)

    // What fails can be tried again.
    const lost: OutgoingFile = {
      ...(await timedClip(ctx)),
      fileName: 'lost.mp4'
    }
    const video = await posted(them, chat, room, [lost], 'It will fail once')
    const clear = await rule(ctx, {
      class: 'attachment',
      action: 'fail',
      person: me
    })
    try {
      await view.open(video, 'Open lost.mp4')
      await chat.shown({ text: '^Try again$' }, 20000)
      await shot(chat, `viewer-failed-${pass}`)
    } finally {
      await clear()
    }
    await chat.tap('Try again')
    await moves(chat)
    await view.close()

    const broken = await posted(them, chat, room, [
      {
        fileName: 'broken.mp4',
        contentType: 'video/mp4',
        bytes: new TextEncoder().encode('this is no video'),
        width: 640,
        height: 360
      }
    ])
    await view.open(broken, 'Open broken.mp4')
    await chat.shown({ text: '^Play again$' }, 20000)
    await view.close()
  })
}

const SHEET = { ios: /^Save (Image|Video)$/, android: /^(Quick Share|Copy)$/ }
const SHEET_WORDS =
  /^(Sharing|Image preview|Photo \d|Share (photo|video)|Save (Image|Video)|Quick Share$|Copy$|AirDrop$|Back to chat|Open |field|practice-clip|next|JPEG Image|Video ·)/

/** Share, on a phone: the system's own sheet with the file that was sent. */
export async function mediaShare(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    assert(chat.platform !== 'web', 'A browser shares nothing')
    const { platform } = chat
    const view = new Viewer(chat, true)
    const them = await world.engine('B')
    const room = await world.room(['B'])
    const me = world.people.A.userId
    const log: string[] = []
    await chat.open(room)
    const clip = await timedClip(ctx)
    const sent = await posted(
      them,
      chat,
      room,
      [
        photo('field.jpg', 900, 600, 140),
        clip,
        { ...clip, fileName: 'next.mp4' }
      ],
      'The warm up'
    )
    const words = async (): Promise<string[]> =>
      flattenPublicHierarchy(await chat.m.hierarchy()).flatMap(
        ({ text }) => text ?? []
      )
    const sheet = async (kind: string): Promise<void> => {
      const said = await until(
        async () => {
          const all = await words()
          return all.some(text => SHEET[platform as 'ios'].test(text))
            ? all
            : undefined
        },
        `the sheet of the ${kind}`,
        30000
      )
      // The sheet also lists the phone's own contacts and the devices near it:
      // only its known words are kept.
      const known = [...new Set(said)].filter(text => SHEET_WORDS.test(text))
      log.push(`${platform} ${kind}: ${known.join(' | ')}`)
      writeFileSync(ctx.artifact(`share-sheet-${pass}.log`), log.join('\n'))
      assert(said.includes('Copy'), `The sheet of the ${kind} offers Copy`)
      assert(
        !said.some(text => text.includes('could not be shared')),
        'It has not failed behind its own sheet'
      )
      await shot(chat, `share-${kind}-${pass}`)
    }
    const dismiss = async (): Promise<void> => {
      if (platform === 'android') await chat.m.back()
      else
        await chat.m.swipe({ start: '50%,58%', end: '50%,98%', duration: 250 })
      await chat.shown({ id: 'chat-viewer-share' }, 15000)
      await delay(800)
    }

    await view.open(sent, 'field.jpg')
    await chat.tapId('chat-viewer-share')
    await sheet('photo')
    await dismiss()

    // A video that nobody has tapped is fetched for the sheet alone.
    await view.turn(1)
    const seen = await asks(ctx, world)
    await chat.tapId('chat-viewer-share')
    await sheet('video')
    await dismiss()
    assert.deepEqual(await seen(), [sent.attachments[1].id], 'One download')

    // Its page left, a share that is still waited for opens nothing.
    const next: AttachmentRef = sent.attachments[2]
    await view.turn(1)
    const clear = await rule(ctx, {
      class: 'attachment',
      action: 'hold-then-release',
      person: me,
      holdMs: 6000
    })
    try {
      await chat.tapId('chat-viewer-share')
      await delay(1000)
      await view.turn(-1)
      await delay(7000)
      assert(
        !(await words()).some(text => SHEET[platform as 'ios'].test(text)),
        `No sheet opens for ${next.fileName}`
      )
    } finally {
      await clear()
    }

    // One that fails says so, and can be tried again.
    await view.turn(1)
    const fail = await rule(ctx, {
      class: 'attachment',
      action: 'fail',
      person: me
    })
    try {
      await chat.tapId('chat-viewer-share')
      await chat.shown({ text: '^That video could not be shared\\.$' }, 15000)
    } finally {
      await fail()
    }
    await chat.gone({ text: 'That video could not be shared\\.' })
    await chat.tapId('chat-viewer-share')
    await sheet('second-video')
    await dismiss()
    await view.close()

    // Its sender blocked, or its message deleted, while the file is on its
    // way: the viewer goes with it, and no sheet opens once the file is there.
    const client = await world.client('A')
    const stopped = async (
      said: string,
      stop: (message: MessageView) => Promise<void>
    ): Promise<void> => {
      const message = await posted(
        them,
        chat,
        room,
        [photo('field.jpg', 900, 600, 140), clip],
        said
      )
      await view.open(message, 'field.jpg')
      // A video not tapped yet: Share alone asks for it.
      await view.turn(1)
      const asked = await asks(ctx, world)
      const arrives = await rule(ctx, {
        class: 'attachment',
        action: 'hold-then-release',
        person: me,
        holdMs: 8000
      })
      try {
        await chat.tapId('chat-viewer-share')
        await delay(500)
        assert.deepEqual(await asked(), [message.attachments[1].id])
        await stop(message)
        await view.gone()
        await delay(9000)
        assert(
          !(await words()).some(text => SHEET[platform as 'ios'].test(text)),
          `No sheet opens for a video: ${said}`
        )
        assert.equal(await chat.sees({ text: `^${said}$` }, 1000), false)
        log.push(`${platform} ${said}: the viewer closed, no sheet opened`)
        writeFileSync(ctx.artifact(`share-sheet-${pass}.log`), log.join('\n'))
      } finally {
        await arrives()
      }
    }
    await stopped('Deleted on its way', async message => {
      await them.engine.deleteMessage(room, message.id)
    })
    try {
      await stopped('Blocked on its way', async () => {
        await client.setChatBlock(world.people.B.userId, true)
      })
    } finally {
      await client.setChatBlock(world.people.B.userId, false)
    }
  })
}
