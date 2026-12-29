/** Videos' posters: made by the app, shown by the app, and asked for once. */
import assert from 'node:assert/strict'
import { copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { MessageView } from '../../../src/app/chat/engine/apply'
import type { AttachmentRef, PosterRef } from '../../../src/common/chatContent'
import type { HarnessContext } from '../../core/spec'
import { screenshotText } from '../../core/video'
import type { Page } from '../../core/web'
import type { RecordingEvent } from '../../faults/chatRecording'
import type { RuleSpec } from '../../faults/requestRules'
import { until } from '../chat2Maestro'
import { MediaTilesChat, platformOf } from './mediaTilesChat'
import { mediaWorld, photo, type Provider, timedClip } from './mediaTilesWorld'
import { MotionAudit } from './motionAudit'

/** Over a sealed poster, and far under the clip. */
const POSTER_BYTES = 102_400
const VIDEOS = 40
const PREVIEWS = 10
const OPEN_CLIP = /^Open .*\.(mp4|mov)$/i

export async function videoPoster(
  ctx: HarnessContext,
  options: { pass: string; size?: { width: number; height: number } }
): Promise<void> {
  const world = await mediaWorld(ctx)
  try {
    const { pass } = options
    const control = ctx.stack.control
    assert(control != null, 'the stack has no control routes')
    const me = world.people.A.userId
    const rule = async (spec: RuleSpec): Promise<() => Promise<void>> => {
      const made = (await control.call('PUT', 'rules', spec)) as {
        rule: { id: string }
      }
      return async () => {
        await control.call('DELETE', `rules/${made.rule.id}`)
      }
    }
    /** The attachments the app has asked for since `after`, by their ids. */
    const asked = async (
      after: number
    ): Promise<{ ids: string[]; at: number[]; last: number }> => {
      const { events } = (await control.call(
        'GET',
        `recording?type=media-request&after=${after}&person=${me}`
      )) as { events: RecordingEvent[] }
      return {
        ids: events.flatMap(event =>
          event.type === 'media-request' ? [event.path.split('/').at(-1)!] : []
        ),
        at: events.map(({ at }) => at),
        last: events.at(-1)?.event ?? after
      }
    }
    const log: string[] = []
    const note = (line: string): void => {
      log.push(`${ctx.surface} ${pass}: ${line}`)
      writeFileSync(
        ctx.artifact(`poster-network-${pass}.log`),
        log.join('\n') + '\n'
      )
    }

    const { engine } = await world.engine('B')
    const clip = await timedClip(ctx)
    assert(clip.bytes.length > 1_000_000, 'The clip is far over a poster')
    const room = await world.room(['B'])
    const long = await world.room(['S'])
    const seeded = await seedLong(await world.engine('S'), long, clip.bytes)
    const chat = await MediaTilesChat.start(ctx, world, options)
    const audit = new MotionAudit({
      ctx,
      m: chat.m,
      web: chat.web,
      pass: `${platformOf(ctx) === 'web' ? '' : platformOf(ctx) + '-'}poster-${pass}`
    })
    const shot = async (name: string): Promise<void> => {
      await chat.m.waitForAnimationToEnd({ timeout: 3000 })
      writeFileSync(
        ctx.artifact(`${name}-${pass}.png`),
        await chat.m.screenshot()
      )
    }
    const sendClip = async (words: string): Promise<MessageView> => {
      await chat.pick(clip)
      await chat.stagedCount(1)
      if (words === 'With a poster') await shot('poster-staged')
      await chat.dismissAsk()
      await chat.type(words)
      if (chat.phone) await chat.hideKeyboard()
      await chat.send()
      return await until(
        async () =>
          (await engine.open(room)).messages.find(({ body }) => body === words),
        `"${words}" to arrive`,
        60000
      )
    }

    // The app makes one.
    await chat.open(room)
    const sent = await sendClip('With a poster')
    const video = sent.attachments[0]
    assert(video.poster != null, 'The app must send a poster with its video')
    assert(video.poster.size <= 96 * 1024)
    const frame = await engine.openPoster(video.poster)
    const picture = ctx.artifact(`poster-made-${pass}.jpg`)
    writeFileSync(picture, frame)
    const said = screenshotText([picture])[0]?.lines.join(' ') ?? ''
    const time = /0\D?0\D?0?1\D([0-5])|0\D?0\D?0?0\D(9)/.exec(
      said.replace(/[Oo]/g, '0')
    )
    note(
      `sent ${video.poster.width}x${video.poster.height}, ${video.poster.size} bytes, reading "${said}"`
    )
    assert(time != null, `The poster must be of about one second: "${said}"`)
    await delay(1500)
    await shot('poster-sent')
    const own = await asked(0)
    assert(
      !own.ids.includes(video.poster.id) && !own.ids.includes(video.id),
      'The sender downloads neither'
    )

    // The app shows one that comes to it, and leaves the movie where it is.
    await audit.step('01-poster-arrives', async () => {
      const release = await rule({
        class: 'attachment',
        action: 'hold-then-release',
        person: me,
        holdMs: 60000
      })
      const { last } = await asked(0)
      let badge: Array<number | undefined> = []
      let shown: AttachmentRef | undefined
      try {
        const back = await engine.attach(
          room,
          [
            {
              ...clip,
              poster: {
                bytes: frame,
                contentType: 'image/jpeg',
                width: video.poster!.width,
                height: video.poster!.height
              }
            }
          ],
          'Back with its poster'
        )
        assert(back != null)
        shown = back.attachments[0]
        await chat.shown({ id: 'chat-message-' + back.id }, 30000)
        await until(
          async () => ((await asked(last)).ids.length > 0 ? true : undefined),
          'the poster to be asked for',
          20000
        )
        await delay(1000)
        await audit.change('poster-fades-in', 2, async () => {
          const moves =
            chat.web == null
              ? undefined
              : watchBadge(chat.web.page, 'chat-message-' + back.id)
          await release()
          // A browser tells when the poster is there; a phone is given time.
          if (moves == null) await delay(4000)
          else badge = await moves
        })
      } finally {
        await release().catch(() => undefined)
      }
      if (chat.web != null)
        assert(
          badge.length > 5 && new Set(badge).size === 1 && badge[0] != null,
          `The mark must stay where it is: ${JSON.stringify([...new Set(badge)])}`
        )
      const { ids } = await asked(last)
      note(
        `received: asked for ${ids.join(', ')}; the poster is ${shown?.poster?.id}, the movie ${shown?.id}`
      )
      assert.deepEqual(ids, [shown?.poster?.id], 'The poster alone is fetched')
    })
    if (chat.web == null)
      copyFileSync(
        join(
          ctx.runDir,
          `${platformOf(ctx)}-poster-${pass}-01-poster-arrives.mp4`
        ),
        ctx.artifact(`poster-arrival-${pass}.mp4`)
      )
    await shot('poster-received')

    // One whose poster is lost on its way is sent all the same, and plays.
    const clear = await rule({
      class: 'attachment-part',
      action: 'fail',
      person: me,
      bytesAtMost: POSTER_BYTES
    })
    let without: MessageView
    try {
      without = await sendClip('Without a poster')
    } finally {
      await clear()
    }
    assert.equal(without.attachments.length, 1)
    assert.equal(without.attachments[0].poster, undefined)
    note('a lost poster: the video was sent without one')
    await chat.reveal(without.id, 0)
    await delay(1000)
    await shot('poster-none')
    const name = 'Open ' + without.attachments[0].fileName
    assert(OPEN_CLIP.test(name))
    await chat.pressWithin('chat-message-' + without.id, name)
    await delay(4000)
    if (chat.web != null)
      assert(
        await chat.web.page.$eval(
          '[data-testid="chat-media-viewer"] video',
          node => node.readyState >= 2 && node.error == null
        ),
        'It opens on a tap'
      )
    await shot('poster-none-opened')
    await chat.tapId('chat-viewer-back')
    await chat.gone({ id: 'chat-viewer-back' })

    // A long history asks for each once, however often it is scrolled over.
    const { last: start } = await asked(0)
    await chat.open(long)
    const over = async (): Promise<void> => {
      const top = 'chat-message-' + seeded.first
      const there = async (): Promise<boolean> =>
        (await chat.bounds(top)) != null
      for (let drags = 0; !(await there()); drags++) {
        assert(drags < 80, 'The history must reach its top')
        if (chat.web != null) await chat.scrollUp(380)
        // A phone's tree takes seconds to read: it is looked at now and then.
        else for (let n = 0; n < 5; n++) await chat.swipeUp(300)
      }
      await delay(1500)
      await chat.toEnd()
      await delay(1500)
    }
    await over()
    const first = await asked(start)
    await over()
    const second = await asked(first.last)
    const again = first.ids.flatMap((id, n) => {
      const before = first.ids.indexOf(id)
      return before === n
        ? []
        : [
            `${seeded.posters.has(id) ? 'poster' : 'preview'} at ${first.at[before] - first.at[0]} and ${first.at[n] - first.at[0]} ms`
          ]
    })
    if (again.length > 0) note(`asked for twice: ${again.join('; ')}`)
    const posters = first.ids.filter(id => seeded.posters.has(id))
    const previews = first.ids.filter(id => seeded.previews.has(id))
    note(
      `${VIDEOS} videos and ${PREVIEWS} previews: ${first.ids.length} requests on the way over (${posters.length} posters, ${previews.length} previews), ${second.ids.length} on the second`
    )
    // A tile that leaves before its picture has come gives the picture up, and
    // asks anew when it is back: a phone's flings may do that to a few.
    assert(
      again.length <= (chat.web == null ? 2 : 0),
      `Each once: ${again.join('; ')}`
    )
    assert.equal(first.ids.length, posters.length + previews.length)
    assert(new Set(first.ids).size <= VIDEOS + PREVIEWS)
    assert(new Set(posters).size >= VIDEOS - 2, 'The way over passes them all')
    assert.deepEqual(second.ids, [], 'Nothing is asked for again')
    await shot('poster-history')
    audit.finish()
    await chat.web?.close()
  } finally {
    await world.stop()
  }
}

/** Where the mark of a video stands, frame after frame, until its poster has come. */
async function watchBadge(
  page: Page,
  id: string
): Promise<Array<number | undefined>> {
  return await page.evaluate(async within => {
    const seen: Array<number | undefined> = []
    const message = `[data-testid="${within}"]`
    const limit = performance.now() + 20000
    let end = limit
    while (performance.now() < end) {
      const poster = document.querySelector<HTMLImageElement>(
        `${message} [data-testid="chat-video-poster"] img`
      )
      // Its way in is watched to the end. No `?.` here: it is compiled to a
      // helper that the page does not have.
      const there = poster != null && poster.complete && poster.naturalWidth > 0
      if (end === limit && there) end = performance.now() + 800
      const disc = [...document.querySelectorAll(`${message} *`)].find(
        node => getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0.55)'
      )
      const box = disc == null ? null : disc.getBoundingClientRect()
      seen.push(box == null ? undefined : Math.round(box.x * 1e4 + box.y))
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    if (end === limit) throw new Error('The poster never came')
    return seen
  }, id)
}

/** Forty videos with a poster each and ten link previews, among one another. */
async function seedLong(
  { engine }: Provider,
  room: string,
  movie: Uint8Array
): Promise<{ first: string; posters: Set<string>; previews: Set<string> }> {
  const posters = new Set<string>()
  const previews = new Set<string>()
  let first: string | undefined
  for (let n = 0; n < VIDEOS; n++) {
    const { bytes } = photo('poster.jpg', 480, 270, n * 6)
    const sent = await engine.attach(
      room,
      [
        {
          bytes: movie.slice(0, 2000),
          contentType: 'video/mp4',
          fileName: `drill-${n + 1}.mp4`,
          width: 480,
          height: 270,
          poster: { bytes, contentType: 'image/jpeg', width: 480, height: 270 }
        }
      ],
      `Drill ${n + 1}`
    )
    const poster: PosterRef | undefined = sent?.attachments[0].poster
    assert(sent != null && poster != null, 'Each video is seeded with a poster')
    first ??= sent.id
    posters.add(poster.id)
    if (n % (VIDEOS / PREVIEWS) !== 0) continue
    const thumbnail: AttachmentRef = await engine.uploadPreviewThumbnail(room, {
      ...photo('preview.jpg', 240, 160, n * 6)
    })
    const url = `https://example.org/drill-${n + 1}`
    await engine.sendText(room, url, {
      preview: {
        url,
        title: `Drill ${n + 1}`,
        description: 'Where it was first shown.',
        siteName: 'Practice Plans',
        thumbnail
      }
    })
    previews.add(thumbnail.id)
  }
  assert(first != null)
  return { first, posters, previews }
}
