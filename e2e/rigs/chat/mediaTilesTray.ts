/** The staged tray and the posted tiles: every route in, its limits, and both sides. */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { OutgoingFile } from '../../../src/app/chat/engine/send'
import { mediaGrid, mediaTileSide } from '../../../src/app/chat/mediaTileLayout'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { flattenPublicHierarchy, until } from '../chat2Maestro'
import { MediaTilesChat, platformOf } from './mediaTilesChat'
import { ONE_GLYPH } from './mediaTilesMotion'
import {
  type MediaWorld,
  mediaWorld,
  photo,
  practiceClip,
  textFile
} from './mediaTilesWorld'
import { MotionAudit } from './motionAudit'

const LONG_NAME = 'a-very-long-file-name-for-the-spring-schedule-final-v3.pdf'
const LIMIT = 'A message can include up to 10 attachments.'
const MAX = 10
const MAX_BYTES = 100 * 1024 * 1024

export interface Pass {
  /** Names its files. */
  pass: string
  size?: { width: number; height: number }
  /** A browser with a finger, as a phone's. */
  touch?: boolean
  /** The device's role in the spec. */
  role?: string
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** The square with this accessible name inside a view, in the page's points. */
async function squares(
  chat: MediaTilesChat,
  within: string,
  names: string[]
): Promise<Box[]> {
  const found: Box[] = []
  if (chat.web != null) {
    for (const name of names) {
      const box = await chat.web.page.evaluate(
        (id, label) => {
          const node = [
            ...document.querySelectorAll(
              `[data-testid="${id}"] [aria-label="${label}"]`
            )
          ].find(at => at.getBoundingClientRect().width > 0)
          if (node == null) return undefined
          const { x, y, width, height } = node.getBoundingClientRect()
          return { x, y, width, height }
        },
        within,
        name
      )
      assert(box != null, `${name} must be drawn in ${within}`)
      found.push(box)
    }
    return found
  }
  const nodes = flattenPublicHierarchy(await chat.m.hierarchy())
  const around = nodes.find(node => node.id === within)?.bounds
  assert(around != null, `${within} must be on the screen`)
  for (const name of names) {
    const box = nodes.find(
      ({ text, bounds }) =>
        text === name &&
        bounds != null &&
        bounds.height > chat.points(60) &&
        bounds.x >= around.x - 1 &&
        bounds.y >= around.y - 1 &&
        bounds.y + bounds.height <= around.y + around.height + 1
    )?.bounds
    assert(box != null, `${name} must be drawn in ${within}`)
    const one = chat.points(1)
    found.push({
      x: box.x / one,
      y: box.y / one,
      width: box.width / one,
      height: box.height / one
    })
  }
  return found
}

/** The side a tile is to have in this window. */
async function targetSide(chat: MediaTilesChat): Promise<number> {
  if (chat.web != null)
    return await chat.web.page
      .evaluate(() => ({
        windowWidth: window.innerWidth,
        finePointer: matchMedia('(any-pointer: fine)').matches
      }))
      .then(mediaTileSide)
  return mediaTileSide({ windowWidth: chat.wide, finePointer: false })
}

function isSide(box: Box, side: number, what: string): void {
  assert(
    Math.abs(box.width - side) <= 1 && Math.abs(box.height - side) <= 1,
    `${what} must be a square of ${side}, and is ${box.width} by ${box.height}`
  )
}

/** The files staged, by the names under their tiles, in their order. */
async function stagedNames(chat: MediaTilesChat): Promise<string[]> {
  assert(chat.web != null)
  return await chat.web.page.$$eval(
    '[data-testid="chat-attachment-chip"]',
    // The last words in it: a name that came late lies over its empty line. (No
    // `?.` in what runs in the page: its helper is not there.)
    nodes =>
      nodes.map(node =>
        String([...node.querySelectorAll('[dir="auto"]')].at(-1)!.textContent)
      )
  )
}

/** Sees that a name is on one line, cut short where it is too long. */
async function namesFit(chat: MediaTilesChat): Promise<void> {
  if (chat.web == null) return
  const lines = await chat.web.page.$$eval(
    '[data-testid="chat-attachment-chip"]',
    nodes =>
      nodes.map(node => {
        const name = [...node.querySelectorAll<HTMLElement>('[dir="auto"]')].at(
          -1
        )!
        const style = getComputedStyle(name)
        return {
          text: name.textContent,
          tall: name.getBoundingClientRect().height,
          line: parseFloat(style.fontSize),
          cut: name.scrollWidth > name.clientWidth,
          ellipsis: style.textOverflow === 'ellipsis',
          wide: name.getBoundingClientRect().width,
          tile: node.getBoundingClientRect().width
        }
      })
  )
  for (const line of lines) {
    assert(line.tall < line.line * 2, `${line.text} must be on one line`)
    assert(line.ellipsis && line.wide <= line.tile + 1)
    if (line.text === LONG_NAME) assert(line.cut, 'A long name is cut short')
  }
}

/** The last tile of an overflowing tray, whole inside it. */
async function endIsInside(chat: MediaTilesChat, id: string): Promise<void> {
  if (chat.web == null) return
  await until(
    async () => {
      const [tray, tile] = [
        await chat.bounds('chat-attachment-tray'),
        await chat.web!.page.$$eval(
          `[data-testid="${id}"]`,
          nodes => nodes.at(-1)!.getBoundingClientRect().toJSON() as DOMRect
        )
      ]
      return tray != null &&
        tile.x >= tray.x - 1 &&
        tile.x + tile.width <= tray.x + tray.width + 1
        ? true
        : undefined
    },
    `${id} to end whole inside the tray`,
    4000
  )
}

/** Scrolls the tray as a finger or a wheel does. */
async function scrollTray(
  chat: MediaTilesChat,
  to: 'end' | 'start'
): Promise<void> {
  if (chat.web != null) {
    await chat.web.page.$eval(
      '[data-testid="chat-attachment-tray"]',
      (node, end) => {
        // Its `scrollTo` is React Native's own here.
        node.scrollLeft = end ? node.scrollWidth : 0
      },
      to === 'end'
    )
    await delay(300)
    return
  }
  const tray = await chat.bounds('chat-attachment-tray')
  assert(tray != null)
  const y = tray.y + tray.height / 2
  const [near, far] = [tray.x + 0.12 * tray.width, tray.x + 0.88 * tray.width]
  await chat.m.swipe({
    start: chat.share(to === 'end' ? far : near, y),
    end: chat.share(to === 'end' ? near : far, y),
    duration: 400
  })
  await delay(900)
}

/** Makes every file read in the page wait, and then fail, until it is undone. */
async function readsFail(chat: MediaTilesChat): Promise<() => Promise<void>> {
  assert(chat.web != null)
  const { page } = chat.web
  await page.evaluate(() => {
    const blob = Blob.prototype as unknown as { real?: unknown }
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back below.
    blob.real = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async () => {
      await new Promise(resolve => setTimeout(resolve, 4000))
      throw new Error('Read unavailable')
    }
  })
  return async () => {
    await page.evaluate(() => {
      const blob = Blob.prototype as unknown as {
        real: Blob['arrayBuffer']
      }
      Blob.prototype.arrayBuffer = blob.real
    })
  }
}

/** Sees that words come in over several frames, rather than at once. */
async function fadesIn(chat: MediaTilesChat, words: string): Promise<void> {
  assert(chat.web != null)
  const seen = await chat.web.page.evaluate(async text => {
    // By how much an element is seen, whatever holds it.
    const drawn = (): number => {
      const last = [
        ...document.querySelectorAll('[data-testid="chat-attachment-tray"] *')
      ]
        .filter(node => node.children.length === 0 && node.textContent === text)
        .at(-1)
      let opacity = last == null ? 0 : 1
      for (let at = last; at != null; at = at.parentElement!)
        opacity *= Number(getComputedStyle(at).opacity)
      return opacity
    }
    const before = drawn()
    const found: number[] = []
    const end = performance.now() + 8000
    while (performance.now() < end) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const now = drawn()
      if (now !== before || found.length > 0) found.push(now)
      if (found.length > 0 && now === 1) break
    }
    return found
  }, words)
  assert(
    seen.at(-1) === 1 && seen.some(at => at > 0 && at < 1),
    `"${words}" must fade in, and was seen at ${JSON.stringify(seen)}`
  )
}

/** Pastes a file into the field, as a browser does, with words beside it. */
async function paste(
  chat: MediaTilesChat,
  file: { name: string; type: string; bytes: number },
  words = ''
): Promise<boolean> {
  assert(chat.web != null)
  return await chat.web.page.$eval(
    '[data-testid="chat-composer"]',
    (field, { name, type, bytes }, text) => {
      const data = new DataTransfer()
      data.items.add(new File([new Uint8Array(bytes)], name, { type }))
      if (text !== '') data.setData('text/plain', text)
      const event = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: data
      })
      field.dispatchEvent(event)
      return event.defaultPrevented
    },
    file,
    words
  )
}

export async function shot(chat: MediaTilesChat, name: string): Promise<void> {
  await chat.m.waitForAnimationToEnd({ timeout: 3000 })
  writeFileSync(chat.ctx.artifact(`${name}.png`), await chat.m.screenshot())
}

export async function inChat(
  ctx: HarnessContext,
  options: Pass,
  run: (chat: MediaTilesChat, world: MediaWorld) => Promise<void>
): Promise<void> {
  const world = await mediaWorld(ctx)
  try {
    const chat = await MediaTilesChat.start(ctx, world, options)
    await run(chat, world)
    await chat.web?.close()
  } finally {
    await world.stop()
  }
}

/** Files come into the tray from every route, and leave as one message. */
export async function trayRoutes(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const room = await world.room(['B'])
    const other = await world.room(['S'])
    const { engine } = await world.engine('B')
    for (let n = 1; n <= 12; n++)
      await engine.sendText(room, `Practice note ${n}`)
    const clip = await practiceClip(ctx)
    const portrait = photo('portrait.jpg', 600, 900, 40)
    const landscape = photo('landscape.jpg', 900, 600, 140)
    // Pickers on a phone rename what they give.
    const audit = new MotionAudit({
      ctx,
      m: chat.m,
      web: chat.web,
      reduced: false,
      pass: `${platformOf(ctx) === 'web' ? '' : platformOf(ctx) + '-'}tray-${pass}`
    })
    const picks = { pickerOnPhone: true }
    let staged = 0
    /**
     * Changes the tray at one end, and waits for that many files. Android's
     * tree leaves out what a tray has scrolled away, and two photos of its
     * library have one name, so past two files another name at that end, or
     * time enough for one of the same name, is all there is to wait for: what
     * was sent tells how many there were.
     */
    const changes = async (
      end: 'first' | 'last',
      by: 1 | -1,
      act: () => Promise<void>
    ): Promise<void> => {
      staged += by
      if (platformOf(ctx) !== 'android' || staged === 1) {
        await act()
        await chat.stagedCount(staged)
        return
      }
      const at = async (): Promise<string | undefined> =>
        (await chat.removable()).at(end === 'first' ? 0 : -1)
      const before = await at()
      await act()
      if (by === 1 && staged === 2) {
        await chat.stagedOrMore(2)
        return
      }
      const acted = Date.now()
      await until(
        async () => {
          const now = await at()
          if (now == null) return undefined
          return now !== before || Date.now() - acted > 5000 ? true : undefined
        },
        `a file ${end} in the tray after ${before}`,
        30000
      )
    }
    const pick = async (
      file: OutgoingFile,
      from: 'attach' | 'tile' = 'attach'
    ): Promise<void> => {
      await changes('last', 1, async () => {
        await chat.pick(file, from)
      })
    }
    await chat.open(room)
    await audit.step('01-every-route', async () => {
      await audit.change(
        'tray-grows',
        1,
        async () => {
          await pick(portrait)
        },
        picks
      )
      await audit.change(
        'second-tile',
        1,
        async () => {
          await pick(landscape, 'tile')
        },
        picks
      )
      if (chat.web == null) {
        await audit.change(
          'clip',
          1,
          async () => {
            await pick(clip, 'tile')
          },
          picks
        )
        await audit.change(
          'fourth-tile',
          1,
          async () => {
            await pick(photo('fourth.jpg', 700, 700, 220), 'tile')
          },
          picks
        )
        return
      }
      await chat.dragFile('over', LONG_NAME)
      await chat.shown({ text: '^Drop to attach$' })
      await audit.change('dropped-file', 1, async () => {
        await chat.dragFile('drop', LONG_NAME, 'application/pdf')
        await chat.stagedCount(++staged)
      })
      assert(
        !(await paste(
          chat,
          { name: 'cells.png', type: 'image/png', bytes: 4 },
          'Monday\t5 pm'
        )),
        'Words on the clipboard are pasted as words'
      )
      await audit.change('pasted-file', 1, async () => {
        assert(
          await paste(chat, {
            name: 'pasted.txt',
            type: 'text/plain',
            bytes: 2048
          }),
          'A pasted file is taken'
        )
        await chat.stagedCount(++staged)
      })
      await endIsInside(chat, 'chat-add-tile')
    })
    const side = await targetSide(chat)
    if (chat.web != null) {
      const tiles = await chat.web.page.$$eval(
        '[data-testid="chat-attachment-chip"], [data-testid="chat-add-tile"]',
        nodes =>
          nodes.map(node => {
            const { x, y, width, height } = (
              node.getAttribute('data-testid') === 'chat-add-tile'
                ? node
                : node.firstElementChild!
            ).getBoundingClientRect()
            return { x, y, width, height }
          })
      )
      for (const tile of tiles) isSide(tile, side, 'A staged tile')
      await namesFit(chat)
    } else {
      // The one square the tray's end always shows whole: Android gives only
      // the part of a tile that is in view.
      const add = await chat.bounds('chat-add-tile')
      assert(add != null)
      const wide = add.width / chat.points(1)
      assert(
        Math.abs(wide - side) <= 1,
        `A staged tile must be ${side} wide, and is ${wide}`
      )
    }
    await scrollTray(chat, 'start')
    await shot(chat, `tray-start-${pass}`)
    await scrollTray(chat, 'end')
    await shot(chat, `tray-end-${pass}`)
    if (chat.web != null) {
      await chat.tapId('chat-add-tile')
      await chat.shown({ text: '^Photos$' })
      const [menu, tile] = [
        await chat.bounds('chat-attachment-panel'),
        await chat.bounds('chat-add-tile')
      ]
      assert(menu != null && tile != null)
      const gap = tile.y - (menu.y + menu.height)
      assert(gap > 0 && gap < 12, `The menu stands ${gap} over the add tile`)
      await shot(chat, `tray-menu-${pass}`)
      await chat.m.pressKey({ key: 'Escape' })
      await delay(400)
    }

    await audit.step('02-remove-and-add-back', async () => {
      await scrollTray(chat, 'start')
      await audit.change('first-removed', 1, async () => {
        await changes('first', -1, async () => {
          await chat.removeFirst()
        })
      })
      await scrollTray(chat, 'end')
      await audit.change('last-removed-at-the-end', 1, async () => {
        await changes('last', -1, async () => {
          await chat.removeLast()
        })
      })
      await endIsInside(chat, 'chat-add-tile')
      await audit.change(
        'added-at-the-end',
        1,
        async () => {
          await pick(portrait, 'tile')
        },
        picks
      )
      await endIsInside(chat, 'chat-add-tile')
    })
    if (chat.web != null)
      await audit.step('03-preparations', async () => {
        const undo = await readsFail(chat)
        try {
          await audit.change('preparing-tile-comes', 1, async () => {
            await chat.dragFile('drop', 'slow.txt')
            await chat.shown({ id: 'chat-preparing-tile' })
          })
          // One view goes on under another name and label, unseen, which the
          // audit reads as a swap: what is seen in it is looked at here.
          await fadesIn(chat, 'Try again')
          await shot(chat, `tray-failed-${pass}`)
        } finally {
          await undo()
        }
        await chat.tap('Try again')
        await fadesIn(chat, '14 B')
        await chat.stagedCount(++staged)
        const slow = await readsFail(chat)
        try {
          await chat.dragFile('drop', 'cancelled.txt')
          await chat.shown({ id: 'chat-preparing-tile' })
          await audit.change('preparation-cancelled', 1, async () => {
            await chat.tap('Cancel attachment')
            await chat.gone({ id: 'chat-preparing-tile' })
          })
        } finally {
          await slow()
        }
        await delay(4500)
        await chat.stagedCount(staged)
      })
    const names = chat.web == null ? undefined : await stagedNames(chat)
    await chat.switchTo(other)
    await chat.gone({ id: 'chat-attachment-tray' })
    await chat.switchTo(room)
    await chat.stagedOrMore(1)
    if (names != null)
      assert.deepEqual(await stagedNames(chat), names, 'The draft is restored')
    await audit.step('04-send', async () => {
      await chat.dismissAsk()
      await chat.type('Tiles from E2')
      if (chat.phone) await chat.hideKeyboard()
      await audit.change('sent', 1, async () => {
        await chat.send()
        await chat.gone({ id: 'chat-attachment-tray' }, 60000)
      })
    })
    const arrived = await until(
      async () => {
        const { messages } = await engine.open(room)
        const found = messages.filter(({ body }) => body === 'Tiles from E2')
        return found.length > 0 ? found : undefined
      },
      'the message to arrive',
      30000
    )
    assert.equal(arrived.length, 1, 'One message')
    if (names != null)
      assert.deepEqual(
        arrived[0].attachments.map(({ fileName }) => fileName),
        names
      )
    else assert.equal(arrived[0].attachments.length, staged)
    await delay(1500)
    await shot(chat, `tray-sent-${pass}`)
    audit.finish()
  })
}

/**
 * Tiles sent, one to ten of them: the reader stands at the newest message as
 * each is staged, a phone's picker over the app meanwhile, and as they are sent
 * the rows go one way.
 */
export async function tileSends(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const room = await world.room(['B'])
    const { engine } = await world.engine('B')
    for (let n = 1; n <= 14; n++)
      await engine.sendText(room, `Practice note ${n}`)
    const mine = (await world.engine('A')).engine
    const newest = async (): Promise<string> =>
      (await mine.open(room)).messages.at(-1)!.id
    const clip = await practiceClip(ctx)
    const audit = new MotionAudit({
      ctx,
      m: chat.m,
      web: chat.web,
      reduced: false,
      pass: `${platformOf(ctx) === 'web' ? '' : platformOf(ctx) + '-'}sends-${pass}`
    })
    const short: string[] = []
    const send = async (
      what: string,
      stage: Array<() => Promise<void>>
    ): Promise<void> => {
      await audit.step(what, async () => {
        await chat.open(room)
        await chat.toEnd()
        const last = await newest()
        const stood = await chat.overTheBand(last)
        for (const [at, one] of stage.entries()) {
          await one()
          await chat.stagedOrMore(1)
          await delay(1500)
          const stands = await chat.overTheBand(last)
          if (Math.abs(stands - stood) > 3)
            short.push(
              `${what}, file ${at + 1}: the newest message stood ${stood.toFixed(1)} over the composer, and then ${stands.toFixed(1)}`
            )
        }
        await chat.dismissAsk()
        await audit.change(
          what,
          2,
          async () => {
            await chat.send()
            await chat.gone({ id: 'chat-attachment-tray' }, 60000)
            await delay(1500)
          },
          { oneWay: true, turns: ONE_GLYPH }
        )
        const over = await chat.overTheBand(await newest())
        if (Math.abs(over - stood) > 3)
          short.push(`${what}: once sent it stands ${over.toFixed(1)} over`)
      })
    }
    const pick = (file: OutgoingFile) => async (): Promise<void> => {
      await chat.pick(file)
    }
    const some = (count: number): Array<() => Promise<void>> =>
      Array.from({ length: count }, (_, n) =>
        pick(
          photo(`sent-${count}-${n}.jpg`, n % 2 === 0 ? 900 : 600, 700, n * 24)
        )
      )
    await send('one-photo', some(1))
    await send('two-photos', some(2))
    await send('a-video', [pick(clip)])
    await send('ten-photos', some(MAX))
    // Last, for a phone's Files may not be given a document.
    let unsent: BlockedError | undefined
    await send('a-document', [
      async () => {
        await chat.pickDocument()
      }
    ]).catch((error: unknown) => {
      if (!(error instanceof BlockedError)) throw error
      unsent = error
    })
    writeFileSync(ctx.artifact(`sends-${pass}-short.txt`), short.join('\n'))
    assert.deepEqual(short, [], 'The reader stands at the newest message')
    audit.finish()
    if (unsent != null) ctx.degrade(`no document sent: ${unsent.message}`)
  })
}

/** Ten files and 100 MB each, whichever way a file comes. */
export async function trayLimits(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const log: string[] = []
    const room = await world.room(['B'])
    await chat.open(room)
    const refused = async (
      route: string,
      said: string,
      staged: number,
      act: () => Promise<void>
    ): Promise<void> => {
      await act()
      await chat.shown({ text: said }, 30000)
      await chat.stagedAtLeast(staged)
      log.push(
        `${ctx.surface} ${options.pass} ${route}: "${said}"; ${staged} staged before and after`
      )
      writeFileSync(
        ctx.artifact(`tray-limits-${options.pass}.log`),
        log.join('\n') + '\n'
      )
    }
    const small = (n: number): OutgoingFile =>
      photo(`photo-${n}.jpg`, 120, 160, n * 20)
    const tooLarge = '.* is too large: files can be at most 100 MB\\.'
    const oversize = { name: 'match.mov', type: 'video/quicktime' }
    await chat.pick(small(1))
    await chat.stagedCount(1)
    if (chat.web != null) {
      const { page } = chat.web
      const path = join(ctx.runDir, `${options.pass}-match.mov`)
      writeFileSync(path, Buffer.alloc(MAX_BYTES + 1))
      await refused('oversize by picker', tooLarge, 1, async () => {
        await chat.pickPath(path)
      })
      await refused('oversize by drop', tooLarge, 1, async () => {
        await page.evaluate(
          (size, { name, type }) => {
            const transfer = new DataTransfer()
            transfer.items.add(new File([new Uint8Array(size)], name, { type }))
            document
              .querySelector('[data-testid="chat-drop-target"]')!
              .dispatchEvent(
                new DragEvent('drop', {
                  bubbles: true,
                  cancelable: true,
                  dataTransfer: transfer
                })
              )
          },
          MAX_BYTES + 1,
          oversize
        )
      })
      await refused('oversize by paste', tooLarge, 1, async () => {
        await paste(chat, { ...oversize, bytes: MAX_BYTES + 1 })
      })
    }
    for (let n = 2; n <= MAX; n++) {
      await chat.pick(small(n))
      await chat.stagedAtLeast(n)
    }
    await chat.gone({ id: 'chat-add-tile' })
    await refused(
      'an 11th by picker',
      LIMIT.replace('.', '\\.'),
      MAX,
      async () => {
        await chat.pick(small(11))
      }
    )
    if (chat.web != null) {
      await refused(
        'an 11th by drop',
        LIMIT.replace('.', '\\.'),
        MAX,
        async () => {
          await chat.dragFile('drop', 'eleventh.txt')
        }
      )
      await refused(
        'an 11th by paste',
        LIMIT.replace('.', '\\.'),
        MAX,
        async () => {
          await paste(chat, { name: 'p.txt', type: 'text/plain', bytes: 3 })
        }
      )
      assert.equal((await stagedNames(chat)).length, MAX)
    }
    await scrollTray(chat, 'end')
    await shot(chat, `tray-limits-${options.pass}`)
  })
}

/** Received and sent tiles: their grid, their sides and their message's menu. */
/** Answers the widest a posted tile was drawn, in points. */
export async function postedTiles(
  ctx: HarnessContext,
  options: Pass
): Promise<number> {
  let widest = 0
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const room = await world.room(['B'])
    const theirs = (await world.engine('B')).engine
    const ours = (await world.engine('A')).engine
    const clip = await practiceClip(ctx)
    const several = [
      photo('portrait.jpg', 600, 900, 40),
      photo('landscape.jpg', 900, 600, 140),
      clip,
      textFile('practice-lineup.txt')
    ]
    const side = await targetSide(chat)
    const maxWidth = Math.min(chat.wide * 0.7, 352)
    const seen = [
      { by: 'received', engine: theirs, room: maxWidth - 26 },
      { by: 'sent', engine: ours, room: maxWidth - 24 }
    ]
    await chat.open(room)
    for (const { by, engine, room: available } of seen) {
      const many = await engine.attach(room, several, `Four ${by}`)
      const one = await engine.attach(room, [several[0]], `One ${by}`)
      assert(many != null && one != null)
      const names = ['portrait.jpg', 'landscape.jpg', 'Open practice-clip.mp4']
      await chat.shown({ id: 'chat-message-' + one.id }, 30000)
      await chat.reveal(many.id, 0)
      await delay(4000)
      const grid = mediaGrid({ count: 3, side, available, gap: 4 })
      const tiles = await squares(chat, 'chat-message-' + many.id, names)
      for (const tile of tiles) isSide(tile, grid.side, `A ${by} tile`)
      widest = Math.max(widest, ...tiles.map(tile => tile.width))
      assert.equal(grid.columns, 2)
      assert(
        Math.abs(tiles[0].y - tiles[1].y) <= 1 && tiles[2].y > tiles[0].y + 1,
        'Two tiles to a row'
      )
      assert(Math.abs(tiles[1].x - tiles[0].x - grid.side - 4) <= 1.5)
      await shot(chat, `posted-${by}-${pass}`)
      await chat.pressAndHold('chat-message-' + many.id, names[1])
      if (chat.web != null && options.touch !== true)
        // Beside a mouse the menu stands by the message, which is not lifted.
        await chat.shown({ text: '^Reply$' })
      else {
        await chat.shown({ id: 'chat-message-spotlight' })
        const spotlight = await chat.textOf('chat-message-spotlight')
        assert(spotlight.includes(`Four ${by}`), 'The menu is of that message')
      }
      await delay(700)
      await shot(chat, `posted-menu-${by}-${pass}`)
      // To the right of a received message, and to the left of one's own.
      await chat.closeMenu(by === 'received' ? '90%,30%' : '8%,30%')
      await chat.gone({ id: 'chat-message-spotlight' })
      await delay(500)
      await chat.reveal(one.id, 0)
      const [single] = await squares(chat, 'chat-message-' + one.id, [
        'portrait.jpg'
      ])
      isSide(single, Math.min(side, available), `One ${by} photo`)
      widest = Math.max(widest, single.width)
      await shot(chat, `posted-one-${by}-${pass}`)
    }
  })
  return widest
}
