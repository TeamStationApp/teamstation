/** A message's photos from its menu: saved on a phone, copied or downloaded in a browser. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import jpeg from 'jpeg-js'

import type { MessageView } from '../../../src/app/chat/engine/apply'
import type { OutgoingFile } from '../../../src/app/chat/engine/send'
import type { HarnessContext } from '../../core/spec'
import { recordScreen, runFfmpeg } from '../../core/video'
import type { RecordingEvent } from '../../faults/chatRecording'
import { flattenPublicHierarchy, until } from '../chat2Maestro'
import type { MediaTilesChat } from './mediaTilesChat'
import { inChat, type Pass, shot } from './mediaTilesTray'
import { posted, rule, Viewer } from './mediaTilesViewer'
import { photo, type Provider, textFile, timedClip } from './mediaTilesWorld'

const SAVE = 'Save to Photos'
const COPY = 'Copy photo'
const DOWNLOAD = 'Download'
const NEW_ONES = [SAVE, COPY, DOWNLOAD]
const FAILED = '^The photos? could not be (saved|downloaded)\\. Try again\\.$'
const UNOPENED = '^That attachment could not be opened\\.$'
const REFUSED =
  '^TeamStation may not add to your photos\\. Allow it in Settings\\.$'

const digest = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex')

/** The same picture as a PNG or a GIF, made from a photo. */
async function as(
  ctx: HarnessContext,
  file: OutgoingFile,
  kind: 'png' | 'gif'
): Promise<OutgoingFile> {
  const from = ctx.artifact(file.fileName)
  const fileName = file.fileName.replace('.jpg', '.' + kind)
  const to = ctx.artifact(fileName)
  writeFileSync(from, file.bytes)
  await runFfmpeg(['-y', '-loglevel', 'error', '-i', from, to])
  const { readFile } = await import('node:fs/promises')
  return {
    ...file,
    fileName,
    contentType: 'image/' + kind,
    bytes: new Uint8Array(await readFile(to))
  }
}

async function three(ctx: HarnessContext): Promise<OutgoingFile[]> {
  return [
    photo('three-one.jpg', 900, 600, 20),
    await as(ctx, photo('three-two.jpg', 600, 900, 90), 'png'),
    await as(ctx, photo('three-three.jpg', 480, 480, 200), 'gif')
  ]
}

/** Films the screen around `action`, as `<name>.mp4`. */
async function film(
  ctx: HarnessContext,
  chat: MediaTilesChat,
  name: string,
  action: () => Promise<void>
): Promise<void> {
  await recordScreen(
    chat.web?.m ?? ctx.attached('phone'),
    ctx.runDir,
    name,
    action
  )
}

/** What a menu that is open offers, in its order. */
async function offers(chat: MediaTilesChat): Promise<string[]> {
  if (chat.web != null)
    return await chat.web.page.evaluate(() => {
      // The page has none of the helpers that `?.` and `??` are compiled to.
      const said = (node: Element): string => String(node.textContent)
      const pin = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => /^(Pin|Unpin)$/.test(said(node)))
      if (pin == null) return []
      const menu = pin.parentElement!
      return [...menu.querySelectorAll('[role="button"]')].map(said)
    })
  const known =
    /^(Reply|Edit|Copy|Copy text|Save to Photos|Copy photo|Download|Pin|Unpin|Delete|Report|Block|Report and Block)$/
  return [
    ...new Set(
      flattenPublicHierarchy(await chat.m.hierarchy()).flatMap(({ text }) =>
        text != null && known.test(text) ? [text] : []
      )
    )
  ]
}

/** Opens a message's menu by its … button, where a phone has one too. */
async function menuByButton(
  chat: MediaTilesChat,
  messageId: string
): Promise<void> {
  if (chat.web != null) {
    await chat.menu(messageId)
    return
  }
  await chat.reveal(messageId, 0)
  // By its center: on an iPhone the button's rounded edge can lie a point
  // below its message's, and `childOf` then never finds it.
  await chat.m.tapOn({
    text: '^More message actions$',
    insideOf: { id: 'chat-message-' + messageId }
  })
  await delay(600)
}

/** Presses an action, by its words, in the menu that is open. */
async function choose(chat: MediaTilesChat, words: string): Promise<void> {
  if (chat.web == null) {
    // The panel scrolls where it is taller than its room.
    if (!(await chat.sees({ text: `^${words}$` }, 1500)))
      await chat.m.scrollUntilVisible({
        element: { text: `^${words}$` },
        direction: 'DOWN',
        timeout: 8000
      })
  }
  await chat.tap(words)
}

/**
 * Leaves an iPhone's questions to the row: opened with no permission named, its
 * driver answers yes to each before anyone sees it.
 */
async function leaveQuestions(
  ctx: HarnessContext,
  chat: MediaTilesChat,
  stopApp = true
): Promise<void> {
  if (chat.platform !== 'ios') return
  const launch = {
    appId: ctx.app('teamstation-ios'),
    stopApp,
    permissions: { all: 'unset' }
  }
  await chat.m.launchApp(launch)
}

/** An iPhone asks the first time whether photos may be added. */
async function answer(
  chat: MediaTilesChat,
  allow: boolean,
  timeout = 4000
): Promise<boolean> {
  if (chat.platform !== 'ios') return false
  const words = allow ? '^(Allow|OK)$' : '^Don.t Allow$'
  if (!(await chat.sees({ text: words }, timeout))) return false
  await chat.m.tapOn({ text: words })
  return true
}

const toast = async (chat: MediaTilesChat, words: string): Promise<void> => {
  await chat.shown({ text: `^${words}$` }, 30000)
}

/**
 * The first save of a run: an iPhone that has not been answered yet asks, and
 * one that has shows the result at once, for a few seconds only.
 */
async function firstSaved(chat: MediaTilesChat, words: string): Promise<void> {
  if (chat.platform === 'ios') {
    await chat.shown({ text: `^(Allow|OK|${words})$` }, 30000)
    if (!(await answer(chat, true, 300))) return
  }
  await toast(chat, words)
}

/** The photo that Photos has as its newest, staged and sent to another chat. */
async function newestSaved(
  chat: MediaTilesChat,
  reader: Provider,
  room: string
): Promise<Uint8Array> {
  const { engine } = reader
  const before = engine.view(room)?.messages.length ?? 0
  await chat.tapId('chat-attachment-toggle')
  await chat.tap('Photos')
  const { tapImportedPhoto } = await import('../chat2Maestro')
  await tapImportedPhoto(chat.m, chat.platform)
  if (await chat.sees({ text: '^(Add|Done)$' }, 800))
    await chat.m.tapOn({ text: '^(Add|Done)$' })
  await chat.stagedOrMore(1)
  await chat.send()
  const sent = await until(
    async () => {
      await engine.refresh()
      await engine.open(room)
      const { messages = [] } = engine.view(room) ?? {}
      return messages.length > before ? messages.at(-1) : undefined
    },
    'the photo to reach the other person',
    30000
  )
  return await engine.openAttachment(sent.attachments[0])
}

/** #672's Save to Photos, on a phone. */
export async function saveToPhotos(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const them = await world.engine('B')
    const room = await world.room(['B'])
    const other = await world.room(['B', 'S'])
    const me = world.people.A.userId
    const log: string[] = []
    const note = (line: string): void => {
      log.push(line)
      writeFileSync(ctx.artifact(`photos-saved-${pass}.log`), log.join('\n'))
    }
    await leaveQuestions(ctx, chat)
    await chat.open(room)
    const field = photo('field.jpg', 900, 600, 140)
    const single = await posted(them, chat, room, [field], 'The far field')
    const several = await posted(
      them,
      chat,
      room,
      await three(ctx),
      'Three of them'
    )
    const beside = await posted(
      them,
      chat,
      room,
      [photo('beside.jpg', 640, 480, 60), await timedClip(ctx)],
      'With a video'
    )

    // Once by a hold and once by the … button.
    await chat.reveal(single.id, 0)
    await chat.menu(single.id)
    const held = await offers(chat)
    assert.deepEqual(held, [
      'Reply',
      'Copy',
      SAVE,
      'Pin',
      'Report',
      'Block',
      'Report and Block'
    ])
    await shot(chat, `photo-menu-${pass}`)
    await choose(chat, SAVE)
    await firstSaved(chat, 'Photo saved')
    const sent = digest(field.bytes)
    const reader = await world.engine('B')
    await chat.open(other)
    const saved = await newestSaved(chat, reader, other)
    note(`sent  ${sent}  ${field.bytes.length} field.jpg`)
    note(`saved ${digest(saved)}  ${saved.length}`)
    if (digest(saved) !== sent) {
      // The phone's own picker may write a photo anew; it is the same one.
      const [one, two] = [field.bytes, saved].map(bytes =>
        jpeg.decode(bytes, { useTArray: true })
      )
      assert.deepEqual([two.width, two.height], [one.width, one.height])
      note('the picker wrote it anew: the same size')
    }

    await chat.open(room)
    await menuByButton(chat, several.id)
    assert.deepEqual(await offers(chat), held, 'The same by the … button')
    await choose(chat, SAVE)
    await toast(chat, '3 photos saved')
    await menuByButton(chat, beside.id)
    await choose(chat, SAVE)
    await toast(chat, 'Photo saved')

    // A photo without words, from each side.
    const bare = await posted(them, chat, room, [field])
    await chat.menu(bare.id)
    const theirs = await offers(chat)
    assert(!theirs.includes('Copy'))
    for (const action of [SAVE, 'Report', 'Block', 'Report and Block'])
      assert(theirs.includes(action), action)
    await chat.closeMenu()
    await delay(800)
    const mine = await (
      await world.engine('A')
    ).engine.attach(room, [field], '')
    assert(mine != null)
    await chat.shown({ id: 'chat-message-' + mine.id }, 30000)
    await delay(3000)
    await chat.menu(mine.id)
    const own = await offers(chat)
    assert(
      own.includes(SAVE) && own.includes('Delete') && !own.includes('Copy')
    )
    await chat.closeMenu()
    await delay(800)

    // Its end is told over a viewer that was opened meanwhile.
    const {
      id: late,
      clear: slow,
      asked
    } = await heldPhotos(
      ctx,
      chat,
      me,
      // Two, so that the photo above them is on the screen as it is.
      async () =>
        await them.engine.attach(
          room,
          (await three(ctx)).slice(0, 2),
          'Slow ones'
        )
    )
    try {
      await chat.menu(late)
      await choose(chat, SAVE)
      const view = new Viewer(chat, true)
      let began = Date.now()
      const until = began + 20000
      while ((await asked()) < 2) {
        assert(Date.now() < until, 'The photos must be asked for')
        await delay(100)
        began = Date.now()
      }
      // The one just above: the app gives a photo it waits for up in the end.
      await chat.pressWithin('chat-message-' + mine.id, 'field.jpg')
      await view.stands()
      const stood = Date.now() - began
      note(`the viewer stood ${stood} ms after the photos were asked for`)
      assert(stood < DEADLINE_MS, 'The viewer must stand before the deadline')
      await slow()
      await toast(chat, '2 photos saved')
      await shot(chat, `photos-saved-viewer-${pass}`)
      await view.close()
    } finally {
      await slow()
    }
  })
}

/** Turns adding photos on or off on the app's own page in an iPhone's Settings. */
async function setAdding(chat: MediaTilesChat, allow: boolean): Promise<void> {
  await chat.m.tapOn({ text: '^Photos.*' })
  await delay(1000)
  await chat.m.tapOn({ text: allow ? '^Add Photos Only$' : '^None$' })
  await delay(800)
}

/** An iPhone whose owner said no, and then yes. */
export async function photosRefused(ctx: HarnessContext): Promise<void> {
  await inChat(ctx, { pass: 'refused' }, async (chat, world) => {
    const them = await world.engine('B')
    const room = await world.room(['B'])
    await leaveQuestions(ctx, chat)
    await chat.open(room)
    const sent = await posted(
      them,
      chat,
      room,
      [photo('field.jpg', 900, 600, 140)],
      'The far field'
    )
    await film(ctx, chat, 'photos-refused', async () => {
      await chat.menu(sent.id)
      await choose(chat, SAVE)
      assert(
        await answer(chat, false, 8000),
        'A newly installed app asks: the phone has an answer from before'
      )
      await chat.shown({ text: REFUSED })
      await shot(chat, 'photos-refused')
      // Asked once alone: the notice comes again.
      await chat.menu(sent.id)
      await choose(chat, SAVE)
      assert(!(await answer(chat, false, 1500)), 'It asks nobody again')
      await chat.shown({ text: REFUSED })
      await chat.tap('Open Settings')
      await delay(2000)
      await setAdding(chat, true)
      await leaveQuestions(ctx, chat, false)
      await chat.open(room)
      await chat.menu(sent.id)
      await choose(chat, SAVE)
      await toast(chat, 'Photo saved')
    })
  })
}

interface Downloaded {
  name: string
  digest: string
}

/** Every file the page gives its browser from now on, by name and content. */
async function downloads(
  chat: MediaTilesChat
): Promise<() => Promise<Downloaded[]>> {
  assert(chat.web != null)
  const { page } = chat.web
  await page.evaluate(() => {
    const state = window as unknown as { given?: Array<Promise<unknown>> }
    if (state.given != null) {
      state.given = []
      return
    }
    state.given = []
    const files = new Map<string, Blob>()
    const make = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (file: Blob) => {
      const url = make(file)
      files.set(url, file)
      return url
    }
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Called on each link.
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      const file = files.get(this.href)
      const name = this.download
      if (file != null)
        state.given!.push(
          file
            .arrayBuffer()
            .then(async bytes => await crypto.subtle.digest('SHA-256', bytes))
            .then(sum => ({
              name,
              digest: [...new Uint8Array(sum)]
                .map(byte => byte.toString(16).padStart(2, '0'))
                .join('')
            }))
        )
      click.call(this)
    }
  })
  return async () =>
    await page.evaluate(
      async () =>
        (await Promise.all(
          (window as unknown as { given: Array<Promise<unknown>> }).given
        )) as Downloaded[]
    )
}

const sentAs = (files: OutgoingFile[]): Downloaded[] =>
  files.map(({ fileName, bytes }) => ({
    name: fileName,
    digest: digest(bytes)
  }))

/** The picture on the clipboard, pasted by its keys into a page of its own. */
async function pastedElsewhere(
  chat: MediaTilesChat
): Promise<{ width: number; height: number; pixels: number[]; types: string }> {
  assert(chat.web != null)
  const { page } = chat.web
  const other = await page.browserContext().newPage()
  try {
    await other.goto(new URL('/robots.txt', page.url()).href)
    await other.bringToFront()
    await other.evaluate(() => {
      document.body.replaceChildren()
      document.body.contentEditable = 'true'
      document.body.focus()
      const state = window as unknown as { pasted?: Promise<unknown> }
      state.pasted = new Promise(resolve => {
        document.addEventListener('paste', event => {
          event.preventDefault()
          const [file] = event.clipboardData!.files
          const types = [...event.clipboardData!.types].join() + ' ' + file.type
          createImageBitmap(file)
            .then(picture => {
              const canvas = document.createElement('canvas')
              canvas.width = picture.width
              canvas.height = picture.height
              const draw = canvas.getContext('2d')!
              draw.drawImage(picture, 0, 0)
              const pixels: number[] = []
              for (let y = 20; y < picture.height; y += 60)
                for (let x = 20; x < picture.width; x += 60)
                  pixels.push(...draw.getImageData(x, y, 1, 1).data)
              const { width, height } = picture
              resolve({ width, height, pixels, types })
            })
            .catch(resolve)
        })
      })
    })
    await other.keyboard.down('Control')
    await other.keyboard.press('KeyV', { commands: ['Paste'] })
    await other.keyboard.up('Control')
    return (await other.evaluate(
      async () =>
        await (window as unknown as { pasted: Promise<unknown> }).pasted
    )) as Awaited<ReturnType<typeof pastedElsewhere>>
  } finally {
    await other.close()
    await page.bringToFront()
  }
}

export async function desktopCopyAndDownload(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    assert(chat.web != null)
    const { page } = chat.web
    const them = await world.engine('B')
    const room = await world.room(['B'])
    const me = world.people.A.userId
    const lines: string[] = []
    await chat.open(room)
    const field = photo('field.jpg', 900, 600, 140)
    const files = await three(ctx)
    const single = await posted(them, chat, room, [field], 'The far field')
    const several = await posted(them, chat, room, files, 'Three of them')
    const beside = await posted(
      them,
      chat,
      room,
      [photo('beside.jpg', 640, 480, 60), textFile('lineup.txt')],
      'With a document'
    )
    const words = await them.engine.sendText(room, 'Words alone')
    assert(words != null)

    // One photo is copied as a PNG of its full size, and pastes elsewhere.
    await chat.menu(single.id)
    assert.deepEqual(await offers(chat), [
      'Copy text',
      COPY,
      DOWNLOAD,
      'Pin',
      'Report',
      'Block',
      'Report and Block'
    ])
    await shot(chat, 'photo-menu-web')
    await chat.tap(COPY)
    await chat.gone({ text: COPY })
    const pasted = await pastedElsewhere(chat)
    const source = jpeg.decode(field.bytes, { useTArray: true })
    lines.push(
      `$ Copy photo, then paste into another page`,
      `types ${pasted.types}; ${pasted.width}x${pasted.height}, sent ${source.width}x${source.height}`
    )
    assert(pasted.types.includes('image/png'), pasted.types)
    assert.deepEqual([pasted.width, pasted.height], [900, 600])
    let at = 0
    let furthest = 0
    for (let y = 20; y < 600; y += 60)
      for (let x = 20; x < 900; x += 60) {
        for (let part = 0; part < 3; part++)
          furthest = Math.max(
            furthest,
            Math.abs(
              pasted.pixels[at + part] - source.data[(y * 900 + x) * 4 + part]
            )
          )
        at += 4
      }
    lines.push(`${at / 4} points differ by ${furthest} of 255 at most`)
    assert(furthest <= 12, `The same picture: ${furthest}`)
    await page.focus('[data-testid="chat-composer"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyV', { commands: ['Paste'] })
    await page.keyboard.up('Control')
    await chat.stagedCount(1)
    await chat.removeFirst()
    await chat.stagedCount(0)

    // Each comes by its own name, with the bytes that were sent.
    const got = async (
      message: MessageView,
      sent: OutgoingFile[],
      said: string
    ): Promise<void> => {
      const given = await downloads(chat)
      await chat.menu(message.id)
      await chat.tap(DOWNLOAD)
      await toast(chat, said)
      const all = await given()
      lines.push(
        `$ Download: ${said}`,
        ...all.map(one => `got  ${one.digest}  ${one.name}`),
        ...sentAs(sent).map(one => `sent ${one.digest}  ${one.name}`)
      )
      assert.deepEqual(all, sentAs(sent))
    }
    await got(single, [field], 'Photo downloaded')
    await delay(5500)
    await got(several, files, '3 photos downloaded')

    await chat.menu(several.id)
    const many = await offers(chat)
    assert(many.includes(DOWNLOAD) && !many.includes(COPY))
    await chat.closeMenu()
    await chat.menu(beside.id)
    assert((await offers(chat)).includes(COPY))
    await chat.closeMenu()
    await chat.menu(words.id)
    const plain = await offers(chat)
    assert(!plain.some(one => NEW_ONES.includes(one)), plain.join())
    await chat.tap('Copy text')
    await delay(500)
    assert.equal(
      await page.evaluate(async () => await navigator.clipboard.readText()),
      'Words alone'
    )

    // One that cannot be read says so, and gives nothing.
    const clear = await rule(ctx, {
      class: 'attachment',
      action: 'fail',
      person: me
    })
    try {
      const lost = await them.engine.attach(room, [field], 'Lost')
      assert(lost != null)
      await chat.shown({ id: 'chat-message-' + lost.id }, 30000)
      const given = await downloads(chat)
      await chat.menu(lost.id)
      await chat.tap(DOWNLOAD)
      await chat.shown({ text: FAILED }, 20000)
      assert.deepEqual(await given(), [])
      // It lies over this message's own actions until it goes by itself.
      await chat.gone({ text: FAILED })
      await chat.menu(lost.id)
      await chat.tap(COPY)
      await chat.shown({ text: '^Could not copy this photo\\.$' }, 20000)
      await chat.closeMenu()
    } finally {
      await clear()
    }
    writeFileSync(ctx.artifact('photo-actions-web.log'), lines.join('\n'))
  })
}

/** A phone's own browser, or one of its size with a finger. */
export async function phoneBrowserDownload(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    assert(chat.web != null)
    const them = await world.engine('B')
    const room = await world.room(['B'])
    await chat.open(room)
    const field = photo('field.jpg', 900, 600, 140)
    const files = await three(ctx)
    for (const [sent, said] of [
      [[field], 'Photo downloaded'],
      [files, '3 photos downloaded']
    ] as const) {
      const message = await posted(them, chat, room, [...sent], said + ' next')
      const given = await downloads(chat)
      await chat.reveal(message.id, 0)
      await chat.pressAndHold('chat-message-' + message.id, sent[0].fileName)
      await delay(700)
      assert(await chat.sees({ text: `^${DOWNLOAD}$` }, 5000))
      for (const none of [COPY, SAVE])
        assert(!(await chat.sees({ text: `^${none}$` }, 300)), none)
      await chat.tap(DOWNLOAD)
      await toast(chat, said)
      assert.deepEqual(await given(), sentAs([...sent]))
      await delay(5500)
    }
  })
}

/** How long the app waits for a photo's answer to begin before it gives up. */
const DEADLINE_MS = 10000

/**
 * Sends photos whose tiles could not open them, so that a save asks for them
 * itself, with the app's whole deadline before it. What it asks for is then
 * held back until the rule is cleared.
 */
async function heldPhotos(
  ctx: HarnessContext,
  chat: MediaTilesChat,
  person: string,
  send: () => Promise<MessageView | undefined>
): Promise<{
  id: string
  clear: () => Promise<void>
  /** How many photos the app has asked for since. */
  asked: () => Promise<number>
}> {
  const refuse = await rule(ctx, {
    class: 'attachment',
    action: 'fail',
    person
  })
  let id = ''
  try {
    const sent = await send()
    assert(sent != null)
    ;({ id } = sent)
    await chat.shown({ id: 'chat-message-' + id }, 30000)
    await chat.shown(
      chat.web == null
        ? { text: UNOPENED, childOf: { id: 'chat-message-' + id } }
        : { text: UNOPENED },
      30000
    )
    await delay(1500)
  } finally {
    await refuse()
  }
  const { control } = ctx.stack
  assert(control != null, 'the stack has no control routes')
  const recorded = async (
    after: number
  ): Promise<{ events: RecordingEvent[]; lastEvent: number }> =>
    (await control.call(
      'GET',
      `recording?after=${after}&person=${encodeURIComponent(person)}`
    )) as { events: RecordingEvent[]; lastEvent: number }
  const { lastEvent } = await recorded(0)
  const clear = await rule(ctx, {
    class: 'attachment',
    action: 'defer',
    person
  })
  return {
    id,
    clear,
    asked: async () =>
      (await recorded(lastEvent)).events.filter(
        event => event.type === 'rule-matched' && event.class === 'attachment'
      ).length
  }
}

/** A save, or a download, that a block cuts short. */
export async function saveStopped(
  ctx: HarnessContext,
  options: Pass
): Promise<void> {
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const action = chat.web == null ? SAVE : DOWNLOAD
    const done = chat.web == null ? '3 photos saved' : '3 photos downloaded'
    const them = await world.engine('C')
    const room = await world.room(['B', 'C'])
    const me = world.people.A.userId
    const client = await world.client('A')
    const lines: string[] = []
    const say = (line: string): void => {
      lines.push(line)
      writeFileSync(ctx.artifact(`save-stopped-${pass}.log`), lines.join('\n'))
    }
    await leaveQuestions(ctx, chat)
    await chat.open(room)
    const files = await three(ctx)
    for (const how of [
      'a block of the sender',
      'a block of another'
    ] as const) {
      const person = how === 'a block of the sender' ? 'C' : 'X'
      const given = chat.web == null ? undefined : await downloads(chat)
      const { id, clear, asked } = await heldPhotos(
        ctx,
        chat,
        me,
        async () => await them.engine.attach(room, files, `Cut short by ${how}`)
      )
      try {
        await chat.menu(id)
        await choose(chat, action)
        // An iPhone asks for the photos only once it may add them.
        const until = Date.now() + 20000
        let before = Date.now()
        while ((await asked()) < files.length) {
          assert(Date.now() < until, 'The photos must be asked for')
          await answer(chat, true, 500)
          await delay(100)
          before = Date.now()
        }
        await client.setChatBlock(world.people[person].userId, true)
        const blocked = Date.now()
        say(`$ ${action}, then ${how}`)
        await chat.shown({ text: FAILED }, 20000)
        const told = Date.now()
        say(
          `blocked ${blocked - before} ms after the photos were asked for, told ${told - before} ms after`
        )
        // The app gives up on a photo by itself in the end: this was sooner.
        assert(
          told - before < DEADLINE_MS,
          'The block must end it, not the deadline'
        )
        await shot(chat, `save-stopped-${person}-${pass}`)
        // What was held back comes now, and is not saved.
        await clear()
        await delay(4000)
        assert(
          !(await chat.sees({ text: `^${done}$` }, 500)),
          'Nothing is told'
        )
        const got = (await given?.()) ?? []
        assert.deepEqual(got, [])
        say('it failed, and nothing was handed over')
      } finally {
        await clear()
        await client.setChatBlock(world.people[person].userId, false)
      }
      await chat.shown({ id: 'chat-message-' + id }, 30000)
      await chat.gone({ text: FAILED })
      await delay(4000)
      await chat.menu(id)
      await choose(chat, action)
      await toast(chat, done)
      say(`$ ${action} again\n${done}`)
      if (given != null) assert.deepEqual(await given(), sentAs(files))
      await delay(5500)
    }
  })
}

/**
 * A tap on a photo, its closing, and what its menu does, on film. Returns how
 * often the photo opened, and the photo actions its menu had.
 */
export async function capturePhotos(
  ctx: HarnessContext,
  options: Pass
): Promise<{ opened: number; offered: string[] }> {
  const seen = { opened: 0, offered: [] as string[] }
  await inChat(ctx, options, async (chat, world) => {
    const { pass } = options
    const them = await world.engine('B')
    const room = await world.room(['B'])
    await leaveQuestions(ctx, chat)
    await chat.open(room)
    const sent = await posted(
      them,
      chat,
      room,
      [photo('field.jpg', 900, 600, 140)],
      'The far field'
    )
    if (chat.platform === 'ios') {
      // The system's question is asked before the film.
      await chat.menu(sent.id)
      if (await chat.sees({ text: `^${SAVE}$` }, 1000)) {
        await choose(chat, SAVE)
        await answer(chat, true)
        await delay(7000)
      } else await chat.closeMenu()
    }
    const view = new Viewer(chat, chat.phone)
    const tile = 'chat-message-' + sent.id
    await film(ctx, chat, `photos-${pass}`, async () => {
      await delay(800)
      for (const way of ['back', 'away'] as const) {
        await chat.pressWithin(tile, 'field.jpg')
        await delay(1800)
        // On develop a tap opens nothing.
        if (!(await chat.sees({ id: 'chat-viewer-back' }, 500))) break
        seen.opened += 1
        if (way === 'back') await chat.tapId('chat-viewer-back')
        else if (chat.phone) await view.swipe([50, 40], [50, 85], 260)
        else await view.key('Escape')
        await delay(1200)
      }
      await chat.menu(sent.id)
      await delay(1500)
      const own = (await offers(chat)).filter(one => NEW_ONES.includes(one))
      seen.offered = own
      if (own.length === 0) await chat.closeMenu()
      for (const [n, action] of own.entries()) {
        if (n > 0) await chat.menu(sent.id)
        await choose(chat, action)
        await delay(2500)
      }
      await delay(1500)
    })
    writeFileSync(join(ctx.runDir, 'captured.txt'), pass)
  })
  return seen
}
