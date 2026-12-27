/** The reader's app, on a phone or in a browser, one action a method. */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { OutgoingFile } from '../../../src/app/chat/engine/send'
import { dismissNotificationAskOn } from '../../../src/test/notificationAsk'
import type { HarnessContext, WebSession } from '../../core/spec'
import { appLink, openInApp } from '../app/pointAtStack'
import {
  exactText,
  flattenPublicHierarchy,
  type PublicNode,
  tapImportedPhoto,
  until
} from '../chat2Maestro'
import { type MediaWorld, photo, textFile } from './mediaTilesWorld'
import { seedPickerMedia } from './messageLinkFixture'
import {
  chatAppKind,
  type ChatDevice,
  chatLinkUi,
  revealChatTarget
} from './messageLinkUi'
import type { RigScroll } from './motionAudit'

export type Platform = 'ios' | 'android' | 'web'
type Bounds = NonNullable<PublicNode['bounds']>

export function platformOf(ctx: HarnessContext): Platform {
  return ctx.surface === 'ios-app'
    ? 'ios'
    : ctx.surface === 'android-app'
      ? 'android'
      : 'web'
}

/** What opens the choices of a file, by its test id. */
const OPENERS = {
  attach: 'chat-attachment-toggle',
  tile: 'chat-add-tile'
} as const

export class MediaTilesChat {
  private staged = 0
  /** The device's own pixels in one point, as its hierarchy gives bounds. */
  private unit = 1
  private window = { width: 1, height: 1 }

  private constructor(
    readonly ctx: HarnessContext,
    readonly world: MediaWorld,
    readonly m: ChatDevice,
    readonly web: WebSession | undefined,
    readonly platform: Platform
  ) {}

  /** Signs A in and links the app's own chat device. */
  static async start(
    ctx: HarnessContext,
    world: MediaWorld,
    options: {
      size?: { width: number; height: number }
      reduced?: boolean
      /** A browser of that size with a finger, not a mouse. */
      touch?: boolean
      /** The device's role in the spec. */
      role?: string
    } = {}
  ): Promise<MediaTilesChat> {
    const platform = platformOf(ctx)
    const ui = await chatLinkUi(
      ctx,
      world.f,
      await world.engine('A'),
      platform,
      {
        h264: true,
        reducedMotion: options.reduced === true,
        ...(options.touch === true && options.size != null
          ? { touch: options.size }
          : {})
      },
      options.role ?? 'phone',
      // The window opens at this size: a screenshot shows the whole window.
      options.size
    )
    await ui.enter()
    await dismissNotificationAskOn(ui.m, 3000)
    const chat = new MediaTilesChat(ctx, world, ui.m, ui.web, platform)
    const toggle = await chat.bounds('chat-attachment-toggle')
    assert(toggle != null, 'Attach must be on screen')
    // Attach is 44 points wide everywhere.
    chat.unit = toggle.width / 44
    if (ui.web == null) {
      // The window is the largest frame in the tree, whatever comes first.
      const screen = flattenPublicHierarchy(await ui.m.hierarchy())
        .flatMap(node => (node.bounds == null ? [] : [node.bounds]))
        .sort((a, b) => b.width * b.height - a.width * a.height)[0]
      assert(screen != null, 'The app’s window must have a frame')
      chat.window = screen
    } else
      chat.window = await ui.web.page.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight
      }))
    return chat
  }

  get phone(): boolean {
    return this.web == null
  }

  async go(path: string): Promise<void> {
    if (this.web != null)
      await this.m.openLink({ link: this.world.f.origin + path })
    else {
      assert(this.platform !== 'web')
      await openInApp(
        this.m,
        this.ctx.app(chatAppKind(this.platform)),
        appLink(path)
      )
    }
  }

  /** Opens a conversation and waits for its history to come to rest. */
  async open(conversationId: string): Promise<void> {
    await this.go('/chat/' + encodeURIComponent(conversationId))
    await this.shown({ id: 'chat-message-history' }, 60000)
    await delay(1500)
  }

  /** Goes to another conversation as a person does, by the chat list. */
  async switchTo(conversationId: string): Promise<void> {
    await this.dismissAsk()
    const row = { id: 'chat-conversation-' + conversationId }
    // A desktop has the list beside the conversation.
    if (this.wide < 600) await this.back()
    await this.shown(row)
    await delay(800)
    if (this.web == null) await this.m.tapOn(row)
    else
      await this.web.page.$eval(`[data-testid="${row.id}"]`, node => {
        ;(node as HTMLElement).click()
      })
    await this.shown({ id: 'chat-message-history' }, 60000)
    await delay(1500)
  }

  async shown(target: Record<string, unknown>, timeout = 15000): Promise<void> {
    await this.m.assertVisible({ ...target, timeout })
  }

  async gone(
    target: { id?: string; text?: string },
    timeout = 15000
  ): Promise<void> {
    const { id, text } = target
    const words = text == null ? undefined : new RegExp(`^(?:${text})$`)
    await until(
      async () => {
        if (this.web != null)
          return await this.m
            .assertNotVisible({ ...target, timeout: 500 })
            .then(
              () => true as const,
              () => undefined
            )
        // A slow phone takes longer over one look than an assertion waits.
        const still = flattenPublicHierarchy(await this.m.hierarchy()).some(
          node =>
            (id != null && node.id === id) ||
            words?.test(node.text ?? '') === true
        )
        return still ? undefined : true
      },
      `${JSON.stringify(target)} to go`,
      timeout
    )
  }

  async sees(
    target: Record<string, unknown>,
    timeout: number
  ): Promise<boolean> {
    return await this.m.assertVisible({ ...target, timeout }).then(
      () => true,
      () => false
    )
  }

  /** Taps a control by its words or its accessible name. */
  async tap(words: string, timeout = 15000): Promise<void> {
    await this.m.tapOn({ text: exactText(words), timeout })
  }

  async tapId(id: string, timeout = 15000): Promise<void> {
    await this.m.tapOn({ id, timeout })
  }

  async type(text: string): Promise<void> {
    await this.tapId('chat-composer')
    await this.typeOn(text)
  }

  /** Types where the caret is: a tap on a full field would move it. */
  async typeOn(text: string): Promise<void> {
    const keyPress = this.platform === 'android'
    // A slow phone takes too long over a long text's keys for one command.
    for (let at = 0; at < text.length; at += 100)
      await this.m.inputText({ text: text.slice(at, at + 100), keyPress })
  }

  async send(): Promise<void> {
    if (this.platform === 'ios')
      await this.m.tapOn({ id: 'chat-send', enabled: true })
    else await this.tap('Send')
  }

  /** Where a view is on the screen now. */
  async bounds(id: string): Promise<Bounds | undefined> {
    if (this.web != null)
      return await this.web.page.evaluate(testId => {
        const nodes = Array.from(
          document.querySelectorAll('[data-testid="' + testId + '"]')
        ).map(node => node.getBoundingClientRect())
        const box = nodes.find(rect => rect.width > 0 && rect.height > 0)
        return box === undefined
          ? undefined
          : { x: box.x, y: box.y, width: box.width, height: box.height }
      }, id)
    return flattenPublicHierarchy(await this.m.hierarchy()).find(
      node => node.id === id && node.bounds != null
    )?.bounds
  }

  /** Where every named view is on the screen, in one read of it: the first of a name. */
  async allBounds(): Promise<Map<string, Bounds>> {
    const all =
      this.web != null
        ? await this.web.page.evaluate(() =>
            Array.from(document.querySelectorAll('[data-testid]')).map(node => {
              const { x, y, width, height } = node.getBoundingClientRect()
              return {
                id: node.getAttribute('data-testid')!,
                bounds: { x, y, width, height }
              }
            })
          )
        : flattenPublicHierarchy(await this.m.hierarchy())
    const found = new Map<string, Bounds>()
    for (const { id, bounds } of all)
      if (
        id != null &&
        bounds != null &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        !found.has(id)
      )
        found.set(id, bounds)
    return found
  }

  /** A place on a phone's screen as a swipe takes it: shares of the window. */
  share(x: number, y: number): string {
    return `${((100 * x) / this.window.width).toFixed(2)}%,${((100 * y) / this.window.height).toFixed(2)}%`
  }

  /** `points` in the units `bounds` answers in. */
  points(points: number): number {
    return points * this.unit
  }

  /** The window's width in points. */
  get wide(): number {
    return this.window.width / this.unit
  }

  /** How far the history goes for a drag of one, as the last ones showed. */
  private carry = 1

  /** The scrolls made in a browser, for the audit to know its own by. */
  readonly scrolls: RigScroll[] = []

  /** Scrolls the history: `by`, in `bounds`' units, towards older messages. */
  async scrollUp(by: number): Promise<void> {
    const history = await this.bounds('chat-message-history')
    const band = await this.bounds('chat-composer-band')
    assert(history != null && band != null, 'The history must be on screen')
    const x = Math.round(history.x + history.width / 2)
    if (this.web != null) {
      // The app reads the wheel as the person's own scroll, then the scroll.
      const made = await this.web.page.evaluate(up => {
        const list = Array.from(
          document.querySelectorAll('[data-testid="chat-message-history"]')
        ).find(node => node.getBoundingClientRect().height > 0)!
        list.dispatchEvent(
          new WheelEvent('wheel', { bubbles: true, deltaY: -up })
        )
        const before = list.scrollTop
        list.scrollBy({ top: -up, behavior: 'instant' })
        return { at: performance.now(), by: before - list.scrollTop }
      }, by)
      this.scrolls.push(made)
      await delay(300)
      return
    }
    const top = history.y + (band.y - history.y) * 0.3
    const span = (band.y - top) * 0.8
    let left = Math.abs(by)
    do {
      const move = Math.min(span, left)
      const from = by > 0 ? top : top + span
      // A finger moves a few points before the list goes with it.
      const drag = Math.sign(by) * (move + this.points(8))
      const to = Math.round(from + drag)
      const aside = this.points(80)
      // A short one goes further and comes back, or it would be taken for a
      // swipe to the side. It lifts while it goes sideways, so it leaves the
      // list no way to go, and starts fast enough not to be a press.
      const out = Math.sign(by) * Math.max(Math.abs(drag), this.points(60))
      await this.m.dragPath({
        points: [
          `${x},${Math.round(from)}`,
          ...(out === drag ? [] : [`${x},${Math.round(from + out)}`]),
          `${x},${to}`,
          `${Math.round(x + aside)},${to}`
        ],
        duration: Math.round(
          (2 * Math.abs(out) - Math.abs(drag) + aside) / this.points(0.4)
        )
      })
      left -= move
    } while (left > this.points(3))
    await delay(700)
  }

  /** Goes up a phone's history by about `by` points, and reads nothing. */
  async swipeUp(by: number): Promise<void> {
    const [aside, from] = [this.window.width / 2, this.window.height * 0.3]
    await this.m.swipe({
      start: this.share(aside, from),
      end: this.share(aside, from + this.points(by)),
      duration: 500
    })
    await delay(300)
  }

  /** Scrolls up until Go to latest shows. */
  async leaveLatest(): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (await this.sees({ id: 'chat-jump-latest' }, 800)) return
      await this.scrollUp(this.points(500))
    }
    assert.fail('Go to latest must show once the reader is further up')
  }

  async toLatest(): Promise<void> {
    if (await this.sees({ id: 'chat-jump-latest' }, 800)) {
      await this.tapId('chat-jump-latest')
      await this.gone({ id: 'chat-jump-latest' })
      await delay(500)
    }
  }

  /**
   * Waits for the band to count two pins. On a phone the band is one button,
   * whose name says it: what is inside is not in the tree for certain.
   */
  async twoPinned(): Promise<void> {
    await this.shown(
      this.web != null
        ? { id: 'chat-pinned-count' }
        : { text: '^Pinned messages: 2$' },
      20000
    )
  }

  /** To the very end: a scroll that brings a row in view can stop short of it. */
  async toEnd(): Promise<void> {
    await this.toLatest()
    if (this.web != null) await this.scrollUp(-10000)
  }

  /**
   * Scrolls a message that stands at `top` by `by`. How far a list goes with
   * a finger differs from one phone to another: each drag tells how far the
   * next one really carries.
   */
  private async scrollFrom(
    messageId: string,
    top: number,
    by: number
  ): Promise<void> {
    await this.scrollUp(by / this.carry)
    if (this.web != null) return
    const now = await this.bounds('chat-message-' + messageId)
    if (now == null) return
    const share = (now.y - top) / by
    // One that hardly moves it asks for more the next time.
    this.carry = Math.min(2, Math.max(0.2, this.carry * Math.max(share, 0.6)))
  }

  /** Brings a message's top to `y`, within what one more drag can tell. */
  async placeTop(messageId: string, y: number): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const box = await this.bounds('chat-message-' + messageId)
      if (box == null) {
        await this.scrollUp(this.points(400))
        continue
      }
      if (Math.abs(box.y - y) <= this.points(6)) return
      await this.scrollFrom(messageId, box.y, y - box.y)
    }
    assert.fail('The message must reach its place under the header')
  }

  /** Brings a message whole between the header and the composer. */
  async reveal(messageId: string, below = 70): Promise<void> {
    const id = 'chat-message-' + messageId
    for (let attempt = 0; attempt < 30; attempt++) {
      const box = await this.bounds(id)
      const band = await this.bounds('chat-composer-band')
      const header = await this.bounds('chat-conversation-identity')
      assert(band != null && header != null, 'The chat must be on screen')
      const top = header.y + header.height + this.points(below)
      // A row that is not drawn may be on either side: from the newest, up.
      if (box == null && attempt === 0) await this.toLatest()
      else if (box == null) await this.scrollUp(this.points(450))
      else if (box.height > band.y - top) {
        // Taller than the room: its foot, where its actions are, is shown.
        const over = box.y + box.height - (band.y - this.points(8))
        if (Math.abs(over) <= this.points(10)) return
        await this.scrollFrom(messageId, box.y, -over)
      } else if (box.y < top && box.y + box.height < band.y)
        await this.scrollFrom(
          messageId,
          box.y,
          Math.min(this.points(400), top - box.y + this.points(8))
        )
      else if (box.y + box.height > band.y && box.y > top + this.points(20))
        await this.scrollFrom(
          messageId,
          box.y,
          -Math.min(box.y - top, box.y + box.height - band.y + this.points(8))
        )
      else {
        await delay(500)
        return
      }
    }
    assert.fail('The message must come on to the screen')
  }

  /** Opens a message's menu from the message itself. */
  async menu(messageId: string): Promise<void> {
    const id = 'chat-message-' + messageId
    if (this.web != null) {
      const css = `[data-testid="${id}"]`
      await this.reveal(messageId, 0)
      const box = await this.bounds(id)
      // Mason's hover brings a view's top on screen first, which would put
      // the foot of a tall message, with its actions, under the composer.
      if (box != null && box.y < 0)
        await this.web.page.mouse.move(
          box.x + box.width / 2,
          box.y + box.height - 40
        )
      else await this.m.hoverOn({ css, timeout: 15000 })
      await this.m.tapOn({
        css: `${css} [aria-label="More message actions"]`,
        timeout: 15000
      })
    } else {
      const bubble = 'chat-bubble-' + messageId
      if ((await this.bounds(bubble)) == null) await this.reveal(messageId)
      await revealChatTarget(this.m, node => node.id === bubble)
      await this.m.longPressOn({ id: bubble })
    }
    await delay(600)
  }

  /** Starts a reply: a row's own action on the web, the menu's on a phone. */
  async openReply(messageId: string): Promise<() => Promise<void>> {
    if (this.web == null) {
      await this.menu(messageId)
      return async () => {
        await this.tap('Reply')
      }
    }
    const css = `[data-testid="chat-message-${messageId}"]`
    await this.reveal(messageId)
    await this.m.hoverOn({ css, timeout: 15000 })
    return async () => {
      await this.m.tapOn({ css: `${css} [aria-label="Reply"]`, timeout: 15000 })
    }
  }

  async reply(messageId: string): Promise<void> {
    await (
      await this.openReply(messageId)
    )()
    await this.shown({ text: '^Cancel reply$' })
  }

  /** Closes a menu, on an iPhone by a tap beside the lifted message. */
  async closeMenu(beside = '5%,15%'): Promise<void> {
    if (this.web != null) await this.m.pressKey({ key: 'Escape' })
    else if (this.platform === 'android') await this.m.back()
    else await this.m.tapOnPoint({ point: beside })
  }

  /** Has the browser's file picker answer with a file on disk. */
  async pickPath(path: string, opener: string = OPENERS.attach): Promise<void> {
    assert(this.web != null)
    await this.tapId(opener)
    const [chooser] = await Promise.all([
      this.web.page.waitForFileChooser(),
      this.tap('Photos')
    ])
    await chooser.accept([path])
  }

  /** Presses what is named in a message. */
  async pressWithin(within: string, name: string): Promise<void> {
    await this.m.tapOn(
      this.web == null
        ? { text: exactText(name), childOf: { id: within } }
        : { css: `[data-testid="${within}"] [aria-label="${name}"]` }
    )
  }

  /** Holds a finger, or a browser's touch, on what is named in a message. */
  async pressAndHold(within: string, name: string): Promise<void> {
    if (this.web == null) {
      await this.m.longPressOn({
        text: exactText(name),
        childOf: { id: within }
      })
      return
    }
    const { page } = this.web
    const [x, y, fine] = await page.$eval(
      `[data-testid="${within}"] [aria-label="${name}"]`,
      node => {
        const box = node.getBoundingClientRect()
        return [
          box.x + box.width / 2,
          box.y + box.height / 2,
          matchMedia('(any-pointer: fine)').matches
        ] as const
      }
    )
    if (fine) {
      // A mouse opens it from the row's own control.
      await this.menu(within.replace('chat-message-', ''))
      return
    }
    const touch = await page.touchscreen.touchStart(x, y)
    await delay(800)
    await touch.end()
  }

  /** The words in a view. */
  async textOf(id: string): Promise<string> {
    if (this.web != null)
      return await this.web.page.$eval(`[data-testid="${id}"]`, node =>
        String(node.textContent)
      )
    const nodes = flattenPublicHierarchy(await this.m.hierarchy())
    const at = nodes.findIndex(node => node.id === id)
    return at < 0
      ? ''
      : nodes
          .slice(at)
          .map(node => node.text ?? '')
          .join('\n')
  }

  /** The app asks about notifications after some use of a chat. */
  async dismissAsk(): Promise<void> {
    await dismissNotificationAskOn(this.m, 1500)
  }

  async hideKeyboard(): Promise<void> {
    await this.m.hideKeyboard().catch(() => undefined)
    await delay(600)
  }

  /**
   * Picks one photo through Photos, from Attach or the tray's add tile. Each is
   * the library's newest.
   */
  async pick(
    file: OutgoingFile,
    from: keyof typeof OPENERS = 'attach'
  ): Promise<void> {
    const path = join(this.ctx.runDir, `pick-${++this.staged}-${file.fileName}`)
    writeFileSync(path, file.bytes)
    if (this.web != null) {
      await this.pickPath(path, OPENERS[from])
      return
    }
    await this.m.addMedia({ files: [path] })
    await this.tapId(OPENERS[from])
    await this.tap('Photos')
    if (file.contentType.startsWith('video/')) await this.tapImportedVideo()
    else await tapImportedPhoto(this.m, this.platform)
    if (await this.sees({ text: '^(Add|Done)$' }, 800))
      await this.m.tapOn({ text: '^(Add|Done)$' })
  }

  /** Picks a document through File, of the phone's Downloads there. */
  async pickDocument(): Promise<void> {
    const { bytes } = photo('beside.jpg', 192, 192, 90)
    const beside = join(this.ctx.runDir, 'beside.jpg')
    const path = join(this.ctx.runDir, 'practice-lineup.txt')
    writeFileSync(beside, bytes)
    writeFileSync(path, textFile('practice-lineup.txt').bytes)
    if (this.web != null) {
      await this.tapId(OPENERS.attach)
      const [chooser] = await Promise.all([
        this.web.page.waitForFileChooser(),
        this.tap('File')
      ])
      await chooser.accept([path])
      return
    }
    assert(this.platform !== 'web')
    const { m } = this
    const { documentFolders } = await seedPickerMedia(
      m,
      this.platform,
      { path: beside, width: 192, height: 192 },
      path
    )
    await this.tapId(OPENERS.attach)
    await this.tap('File')
    for (const folder of documentFolders) await m.tapOn({ text: folder })
    if (this.platform === 'ios')
      await m.tapOn({ id: 'practice-lineup, txt', point: '50%,24%' })
    else await m.tapOn({ text: '^practice-lineup(?:\\.txt)?$' })
    if (await this.sees({ text: '^Open$' }, 800))
      await m.tapOn({ text: '^Open$' })
  }

  /** How far a message's foot stands over the composer's band, in points. */
  async overTheBand(messageId: string): Promise<number> {
    const all = await this.allBounds()
    const row = all.get('chat-message-' + messageId)
    const band = all.get('chat-composer-band')
    assert(row != null && band != null, 'The newest message must be drawn')
    return (band.y - (row.y + row.height)) / this.unit
  }

  /** The system picker's newest video, tapped where it has settled. */
  private async tapImportedVideo(): Promise<void> {
    let last = ''
    const point = await until(
      async () => {
        // The newest is the first of the grid, whatever order the tree is in.
        const [box] = flattenPublicHierarchy(await this.m.hierarchy())
          .flatMap(node =>
            /^Video(?: taken|,)/.test(node.text ?? '') && node.bounds != null
              ? [node.bounds]
              : []
          )
          // An older one, below the screen, is there before the new one is.
          .filter(at => at.y + at.height / 2 < this.window.height * 0.85)
          .sort((one, other) =>
            one.y === other.y ? one.x - other.x : one.y - other.y
          )
        if (box == null) return undefined
        const at = `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`
        const settled = at === last
        last = at
        return settled ? at : undefined
      },
      'the newly imported video in the system picker',
      30000
    )
    await this.m.tapOnPoint({ point })
  }

  /** Waits for `count` staged files, by their Remove controls. */
  async stagedCount(count: number): Promise<void> {
    await until(
      async () => {
        const found =
          this.web != null
            ? await this.web.page.$$eval(
                '[data-testid="chat-attachment-chip"]',
                nodes => nodes.length
              )
            : flattenPublicHierarchy(await this.m.hierarchy()).filter(node =>
                /^Remove .+/.test(node.text ?? '')
              ).length
        return found === count ? true : undefined
      },
      `${count} staged file(s)`,
      30000
    )
  }

  /** What each remove control in the tray's view names, first to last. */
  async removable(): Promise<string[]> {
    return flattenPublicHierarchy(await this.m.hierarchy())
      .map(node => node.text ?? '')
      .filter(text => /^Remove .+/.test(text))
  }

  /**
   * Waits for files to be staged where a phone's tray may show only some of
   * them, the rest scrolled out of its tree.
   */
  async stagedAtLeast(count: number): Promise<void> {
    if (this.web != null) await this.stagedCount(count)
    else await this.stagedOrMore(Math.min(count, 2))
  }

  async stagedOrMore(count: number): Promise<void> {
    await until(
      async () => {
        const found =
          this.web != null
            ? await this.web.page.$$eval(
                '[data-testid="chat-attachment-chip"]',
                nodes => nodes.length
              )
            : flattenPublicHierarchy(await this.m.hierarchy()).filter(node =>
                /^Remove .+/.test(node.text ?? '')
              ).length
        return found >= count ? true : undefined
      },
      `${count} staged file(s) or more`,
      30000
    )
  }

  async removeFirst(): Promise<void> {
    await this.m.tapOn({ text: '^Remove .+', index: 0 })
  }

  async removeLast(): Promise<void> {
    if (this.web != null) {
      const last = (
        await this.web.page.$$(
          '[data-testid="chat-attachment-chip"] [aria-label^="Remove "]'
        )
      ).at(-1)
      assert(last != null, 'A file must be staged')
      await last.click()
      return
    }
    const boxes = flattenPublicHierarchy(await this.m.hierarchy()).flatMap(
      node =>
        /^Remove .+/.test(node.text ?? '') && node.bounds != null
          ? [node.bounds]
          : []
    )
    const last = boxes.sort((one, other) => one.x - other.x).at(-1)
    assert(last != null, 'A staged file must be on the screen')
    await this.m.tapOnPoint({
      point: `${Math.round(last.x + last.width / 2)},${Math.round(last.y + last.height / 2)}`
    })
  }

  /** Drags a file over the pane, and then away or down on to it. */
  async dragFile(
    kind: 'over' | 'away' | 'drop',
    name: string,
    type = 'text/plain'
  ): Promise<void> {
    assert(this.web != null)
    await this.web.page.evaluate(
      (what, fileName, contentType) => {
        const pane = document.querySelector('[data-testid="chat-drop-target"]')!
        const transfer = new DataTransfer()
        transfer.items.add(
          new File(['Practice notes'], fileName, { type: contentType })
        )
        const at = { bubbles: true, cancelable: true, dataTransfer: transfer }
        pane.dispatchEvent(
          new DragEvent(
            what === 'over'
              ? 'dragenter'
              : what === 'away'
                ? 'dragleave'
                : 'drop',
            at
          )
        )
      },
      kind,
      name,
      type
    )
  }

  /** Back, by the header's button or Android's own. */
  async back(): Promise<void> {
    if (this.platform === 'android') await this.m.back()
    else await this.tap('Back')
  }

  /** The iPhone's drag back from the left edge, slow enough to watch. */
  async dragBack(): Promise<void> {
    await this.m.swipe({ start: '0%,50%', end: '92%,50%', duration: 3000 })
  }
}
