import { expect } from 'chai'
import { beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { AppState, StatusBar } from 'react-native'

import type { AttachmentRef } from '../../common/chatContent'
import { lstrings } from '../locales/strings'
import { changeTheme } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { chatHold, type HoldDoubt } from './chatHold'
import { ChatMediaViewer, type ChatMediaViewerProps } from './ChatMediaViewer'
import {
  type Chat,
  conversation,
  find,
  get,
  labelled,
  motionPage,
  open,
  platform,
  posts,
  press,
  put,
  render,
  sizes,
  step,
  unmount,
  watch,
  watchUntil
} from './chatMotion.test.helpers'
import type { MediaShare, MediaSharing } from './chatPhotos'
import { message } from './chatViews.test.helpers'
import type { MessageView } from './engine/apply'
import { frameClock } from './frameClock.test.helpers'

const KEY = 'A'.repeat(43)
const file = (
  id: string,
  more: Partial<AttachmentRef> = {}
): AttachmentRef => ({
  id,
  key: KEY,
  digest: KEY,
  size: 10,
  contentType: 'image/jpeg',
  fileName: id + '.jpg',
  width: 600,
  height: 400,
  ...more
})
const clip = (id = 'clip', more: Partial<AttachmentRef> = {}): AttachmentRef =>
  file(id, { contentType: 'video/mp4', fileName: id + '.mp4', ...more })

/** Where every tile stands on the page. */
const TILE = { x: 40, y: 300, width: 130, height: 130 }
const viewer = (): HTMLElement | undefined => find('chat-media-viewer')
const opacityOf = (node: Element | null | undefined): number => {
  let shown = 1
  for (let at = node ?? null; at != null; at = at.parentElement) {
    const { opacity } = getComputedStyle(at)
    if (opacity !== '') shown *= Number(opacity)
  }
  return shown
}
/** What of the photo or video is on the screen: its centre and its size. */
function frame(): { x: number; y: number; width: number; height: number } {
  const node = get('chat-viewer-frame')
  const { transform, width, height } = node.style
  const part = (name: string): number =>
    Number(new RegExp(`${name}\\((-?[\\d.e-]+)`).exec(transform)?.[1])
  const [across, down] = [parseFloat(width), parseFloat(height)]
  return {
    x: part('translateX') + across / 2,
    y: part('translateY') + down / 2,
    width: across * part('scaleX'),
    height: down * part('scaleY')
  }
}
const near = (one: number, other: number, by = 1.5): void => {
  expect(Math.abs(one - other), `${one} is not ${other}`).lessThan(by)
}
const key = async (name: string): Promise<void> => {
  await act(async () => {
    ;(document.activeElement ?? document.body).dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true
      })
    )
  })
  await step()
}
const gone = async (): Promise<void> => {
  await watch(() => undefined, 420)
  expect(viewer(), 'the viewer has gone').equals(undefined)
}

describe('a photo or video full screen', () => {
  motionPage()

  const images: Array<{
    src: string
    onload?: (event: object) => void
    onerror?: () => void
  }> = []
  /** Every picture that has been asked for comes, or fails. */
  const pictures = async (how: 'load' | 'fail' = 'load'): Promise<void> => {
    await act(async () => {
      for (const image of images.splice(0))
        if (how === 'load') image.onload?.({ target: {} })
        else image.onerror?.()
    })
    await step(1)
  }
  let asked: string[] = []
  let released: string[] = []
  let calls: string[] = []
  let opens: (ref: AttachmentRef) => Promise<Uint8Array>
  let plays: () => Promise<void>
  let made = 0
  const files = {
    PICK_SOURCES: ['files' as const],
    pickFiles: async () => [],
    bytesUri: async (_bytes: Uint8Array, _type: string, name: string) =>
      `blob:${name}#${++made}`,
    releaseUri: async (uri: string) => {
      released.push(uri.split('#')[0])
    },
    saveFile: async () => {}
  }
  beforeEach(() => {
    images.length = 0
    asked = []
    released = []
    calls = []
    opens = async () => new Uint8Array([1])
    plays = async () => undefined
    put(window, 'Image', {
      value: class {
        src = ''
        naturalWidth = 300
        naturalHeight = 600
        onload?: (event: object) => void
        onerror?: () => void
        decode = undefined
        constructor() {
          images.push(this)
        }
      }
    })
    const media = window.HTMLMediaElement.prototype
    let paused = true
    put(media, 'paused', { get: () => paused })
    put(media, 'load', {
      value: () => {
        calls.push('load')
      }
    })
    put(media, 'pause', {
      value: () => {
        paused = true
        calls.push('pause')
      }
    })
    put(media, 'play', {
      async value(this: HTMLVideoElement) {
        paused = false
        calls.push('play ' + this.src.split('#')[0])
        this.dispatchEvent(new window.Event('play'))
        await plays()
      }
    })
  })

  const tileOf = (name: string): HTMLElement => {
    const node = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(
      button =>
        button.getAttribute('aria-label')?.endsWith(name) === true &&
        button.closest('[data-testid="chat-media-viewer"]') == null
    )
    expect(node, name).not.equals(undefined)
    return node!
  }

  async function shown(
    attachments: AttachmentRef[],
    over: Partial<MessageView> = {},
    engine: Partial<Chat['engine']> = {}
  ): Promise<Chat> {
    const chat = conversation({
      messages: [
        ...posts(3),
        message({
          id: 'msg_4',
          seq: 4,
          senderName: 'Jose Reyes',
          sentAt: '2026-12-21T12:00:00Z',
          body: 'The far field',
          attachments,
          ...over
        })
      ]
    })
    Object.assign(chat.engine, {
      openAttachment: async (ref: AttachmentRef) => {
        asked.push(ref.id)
        return await opens(ref)
      },
      blockRevision: 1,
      ...engine
    })
    chat.props = { files }
    // A tile is where a page would have laid it out.
    const proto = window.HTMLElement.prototype
    const { value: rect } = Object.getOwnPropertyDescriptor(
      proto,
      'getBoundingClientRect'
    ) as { value: () => DOMRect }
    put(proto, 'getBoundingClientRect', {
      value(this: HTMLElement) {
        return this.querySelector(':scope > [role="button"]') != null &&
          this.closest('[data-testid^="chat-bubble-"]') != null &&
          this.closest('[data-testid="chat-media-viewer"]') == null
          ? new window.DOMRect(TILE.x, TILE.y, TILE.width, TILE.height)
          : rect.call(this)
      }
    })
    await open(chat)
    await pictures()
    await watch(() => undefined, 250)
    return chat
  }
  /** Taps a tile, and waits until it is open. */
  async function opened(name: string): Promise<void> {
    await press(tileOf(name))
    await pictures()
    await watch(() => undefined, 420)
  }
  /** Frame after frame from now, however long the machine takes over each. */
  async function frames<T>(
    read: () => T,
    ms: number,
    begins: () => Promise<void>
  ): Promise<T[]> {
    const clock = frameClock()
    try {
      await begins()
      const seen = await clock.sample(read, ms, clock.now())
      return seen.map(({ value }) => value)
    } finally {
      clock.stop()
    }
  }
  /** Turns to a page, as a finger or the arrow keys end up. */
  async function turn(to: number): Promise<void> {
    const list = get('chat-viewer-pages')
    await act(async () => {
      list.scrollLeft = to * 390
      list.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    })
    await step(30)
  }

  it('grows from its tile with the picture in it, and goes back into it', async () => {
    await shown([file('field')])
    await press(tileOf('field.jpg'))
    await step(30)
    expect(
      opacityOf(get('chat-viewer-frame')),
      'not before it is there'
    ).equals(0)
    expect(opacityOf(get('chat-viewer-page'))).equals(0)
    const all = await frames(
      () => ({
        ...frame(),
        seen: opacityOf(get('chat-viewer-frame')),
        page: opacityOf(get('chat-viewer-page'))
      }),
      420,
      pictures
    )
    const way = all.filter(({ seen }) => seen > 0)
    const [begins] = way
    near(begins.x, TILE.x + 65, 60)
    expect(begins.width, 'from the size of its tile').lessThan(260)
    const widths = way.map(({ width }) => width)
    expect(widths).deep.equals([...widths].sort((a, b) => a - b))
    near(widths.at(-1)!, 390)
    near(way.at(-1)!.height, 260)
    expect(way.at(-1)!.page).equals(1)
    expect(asked, 'the tile had it already').deep.equals(['field'])
    // Its tile stands empty meanwhile.
    expect(tileOf('field.jpg').parentElement!.style.opacity).equals('0')
    expect(document.activeElement).equals(get('chat-viewer-back'))
    expect(
      [...get('chat-viewer-back').querySelectorAll<HTMLElement>('*')].map(
        node => getComputedStyle(node).fontSize
      ),
      'the chevron of a header'
    ).includes('40px')

    const back = await frames(
      () => (viewer() == null ? undefined : frame()),
      420,
      async () => {
        await press(get('chat-viewer-back'))
      }
    )
    const last = back.filter(at => at != null).at(-1)!
    near(last.x, TILE.x + 65)
    near(last.y, TILE.y + 65)
    near(last.width, TILE.width)
    near(last.height, TILE.height)
    expect(viewer()).equals(undefined)
    expect(tileOf('field.jpg').parentElement!.style.opacity).equals('')
    expect(document.activeElement).equals(tileOf('field.jpg'))
  })

  it('has the clock over it drawn against its own page, from its opening to its closing', async () => {
    interface Fiber {
      elementType?: unknown
      memoizedProps?: { barStyle?: string }
      child?: Fiber | null
      sibling?: Fiber | null
      stateNode?: { current?: Fiber }
    }
    const bars = (): Array<string | undefined> => {
      const found: Array<string | undefined> = []
      const look = (fiber: Fiber | null | undefined): void => {
        for (let at = fiber; at != null; at = at.sibling) {
          if (at.elementType === StatusBar)
            found.push(at.memoizedProps?.barStyle)
          look(at.child)
        }
      }
      for (const node of document.body.children) {
        const key = Object.keys(node).find(name =>
          name.startsWith('__reactContainer')
        )
        if (key != null)
          look(
            // A root that was taken down leaves none.
            (node as unknown as Record<string, Fiber | null>)[key]?.stateNode
              ?.current
          )
      }
      return found
    }
    for (const [theme, style] of [
      [tsDark, 'light-content'],
      [tsBallpark, 'dark-content']
    ] as const) {
      await act(async () => {
        changeTheme(theme)
      })
      await shown([file('field')])
      expect(bars()).deep.equals([])
      await press(tileOf('field.jpg'))
      expect(bars(), 'nothing is there yet').deep.equals([])
      await pictures()
      await step(30)
      expect(bars()).deep.equals([style])
      await watch(() => undefined, 420)
      await press(get('chat-viewer-back'))
      expect(bars(), 'as it leaves').deep.equals([])
      await gone()
      await unmount()
    }
  })

  it('says who sent it and when, over the message’s words, on every page', async () => {
    const chat = await shown([file('one'), file('two'), clip()])
    await opened('two.jpg')
    const pill = get('chat-viewer-title')
    expect(pill.textContent).contains('Jose Reyes').and.contains('Dec 21, 2026')
    expect(get('chat-viewer-words').parentElement!.textContent).equals(
      'The far field'
    )
    const labels = (): string[] =>
      [...viewer()!.querySelectorAll('[role="img"]')]
        .filter(node => node.closest('[aria-hidden="true"]') == null)
        .map(node => node.getAttribute('aria-label') ?? '')
        .filter(label => label !== '')
    expect(labels()).includes('Photo 2 of 3 from Jose Reyes')
    await turn(0)
    expect(labels()).includes('Photo 1 of 3 from Jose Reyes')
    expect(get('chat-viewer-title')).equals(pill)
    expect(find('chat-viewer-share'), 'a browser shares nothing').equals(
      undefined
    )
    // An edit shows in it.
    const now = chat.engine.view('cnv_1')!.messages
    await chat.update({
      messages: now.map(one =>
        one.id === 'msg_4' ? { ...one, body: 'The near field' } : one
      )
    })
    await watch(() => undefined, 300)
    expect(get('chat-viewer-words').parentElement!.textContent).equals(
      'The near field'
    )
    // It goes back to the tile of the one on show.
    await key('Escape')
    await gone()
    expect(document.activeElement).equals(tileOf('one.jpg'))
  })

  it('calls the person’s own “You”, and has no bubble without words', async () => {
    await shown([file('mine')], { mine: true, body: '' })
    await opened('mine.jpg')
    expect(get('chat-viewer-title').textContent).contains(lstrings.chat_you)
    expect(
      Number.parseFloat(
        `0${get('chat-viewer-words').parentElement!.style.height}`
      )
    ).equals(0)
  })

  it('names somebody who has left', async () => {
    await shown([file('old')], { senderName: undefined })
    await opened('old.jpg')
    expect(get('chat-viewer-title').textContent).contains(
      lstrings.chat_former_member
    )
  })

  it('opens grey after a moment when its picture does not come, which then fades in', async () => {
    await shown([file('late')])
    const from = Date.now()
    await press(tileOf('late.jpg'))
    const seen = (): number => opacityOf(get('chat-viewer-frame'))
    const way = await watchUntil(
      () => ({ after: Date.now() - from, seen: seen() }),
      () => seen() === 1 && frame().width > 389
    )
    const first = way.find(at => at.seen > 0)!
    expect(first.after, 'not at once').greaterThan(180)
    near(frame().width, 390)
    expect(opacityOf(get('chat-viewer-frame'))).equals(1)
    const picture = get('chat-viewer-photo').parentElement!
    expect(opacityOf(picture)).equals(0)
    const coming = await frames(() => opacityOf(picture), 260, pictures)
    expect(coming.some(at => at > 0 && at < 1)).equals(true)
    expect(coming.at(-1)).equals(1)
  })

  it('measures a photo whose message does not say its size', async () => {
    await shown([file('bare', { width: undefined, height: undefined })])
    await opened('bare.jpg')
    await pictures()
    await watchUntil(
      () => undefined,
      () => frame().height > 1.9 * frame().width
    )
    near(frame().height / frame().width, 2, 0.02)
  })

  it('goes at once when it is closed before it has shown anything', async () => {
    await shown([file('quick')])
    await press(tileOf('quick.jpg'))
    await key('Escape')
    await step(40)
    expect(viewer()).equals(undefined)
    expect(tileOf('quick.jpg').parentElement!.style.opacity).equals('')
  })

  it('fades where its tile cannot be seen any more', async () => {
    const chat = await shown([file('far')])
    await opened('far.jpg')
    const { value: rect } = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      'getBoundingClientRect'
    ) as { value: () => DOMRect }
    put(window.HTMLElement.prototype, 'getBoundingClientRect', {
      value(this: HTMLElement) {
        const at = rect.call(this)
        return at.width === TILE.width && at.height === TILE.height
          ? new window.DOMRect(40, -900, 130, 130)
          : at
      }
    })
    await key('Escape')
    const way = await watch(
      () => (viewer() == null ? undefined : frame().width),
      420
    )
    for (const at of way) if (at != null) expect(at).greaterThan(370)
    expect(viewer()).equals(undefined)
    expect(chat.history().isConnected).equals(true)
  })

  it('stands at the photo that was tapped, on Android by a scroll alone', async () => {
    const to: number[] = []
    put(window.HTMLElement.prototype, 'scroll', {
      value(this: HTMLElement, { left }: { left: number }) {
        if (this.dataset.testid === 'chat-viewer-pages') to.push(left)
      }
    })
    platform('android')
    await shown([file('one'), file('two')])
    await opened('two.jpg')
    expect(to[0]).equals(390)
    expect(new Set(to).size, 'and nowhere else').equals(1)
  })

  it('turns by the arrow keys, but not past an end, nor from a player', async () => {
    await shown([file('one'), clip()])
    await opened('one.jpg')
    const turned: number[] = []
    put(get('chat-viewer-pages'), 'scrollTo', {
      value: ({ x }: { x: number }) => {
        turned.push(x)
      }
    })
    await key('ArrowLeft')
    expect(turned).deep.equals([])
    await key('ArrowRight')
    expect(turned).deep.equals([390])
  })

  it('says that a photo cannot be drawn here, with nothing to try again', async () => {
    await shown([file('odd', { contentType: 'image/heic' })])
    await press(tileOf('odd.jpg'))
    await pictures('fail')
    await watch(() => undefined, 420)
    expect(viewer()!.textContent).contains(lstrings.chat_photo_undrawable)
    expect(viewer()!.textContent).not.contains(lstrings.common_retry)
    expect(viewer()!.querySelector('[role="progressbar"]')).equals(null)
  })

  it('tries a photo again that did not come', async () => {
    let fails = true
    opens = async ({ id }) => {
      if (fails && id === 'lost') throw new Error('offline')
      return new Uint8Array([1])
    }
    // The tile of one that failed offers its own Retry.
    await shown([file('lost'), file('here')])
    await opened('here.jpg')
    await turn(0)
    await watch(() => undefined, 250)
    expect(viewer()!.textContent).contains(lstrings.chat_attachment_failed)
    fails = false
    const retry = [
      ...viewer()!.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(
      node =>
        node.textContent === lstrings.common_retry &&
        node.closest('[aria-hidden="true"]') == null
    )
    await press(retry!)
    await step(20)
    await pictures()
    await watch(() => undefined, 300)
    expect(viewer()!.textContent).not.contains(lstrings.chat_attachment_failed)
  })

  it('plays a video from its one tap, and stops it as it closes', async () => {
    await shown([clip()])
    expect(asked, 'nothing until it is tapped').deep.equals([])
    await press(tileOf('clip.mp4'))
    expect(calls[0], 'in the tap itself').equals('load')
    await watch(() => undefined, 420)
    expect(asked).deep.equals(['clip'])
    expect(calls.at(-1)).equals('play blob:clip.mp4')
    const video = viewer()!.querySelector('video')!
    expect(video.controls).equals(true)
    calls = []
    await key('Escape')
    expect(calls[0]).equals('pause')
    await gone()
    expect(video.hasAttribute('src'), 'its decoder is let go').equals(false)
    // Opened again, it is there.
    await press(tileOf('clip.mp4'))
    await watch(() => undefined, 420)
    expect(asked).deep.equals(['clip'])
  })

  it('gives a phone’s player its picture’s own size, and the page shows around it', async () => {
    const boxOf = async (): Promise<number[]> => {
      await press(tileOf('clip.mp4'))
      await watch(() => undefined, 420)
      const { width, height } = get('chat-viewer-frame').style
      await press(get('chat-viewer-back'))
      await gone()
      return [parseFloat(width), Math.round(parseFloat(height))]
    }
    await shown([clip()])
    const [, room] = await boxOf()
    expect(room, 'a browser’s fills the room').greaterThan(400)
    platform('ios')
    expect(await boxOf()).deep.equals([390, 260])
  })

  it('offers to play again when the browser or the file refuses', async () => {
    plays = async () => {
      throw Object.assign(new Error('no'), { name: 'NotAllowedError' })
    }
    await shown([clip()])
    await press(tileOf('clip.mp4'))
    await watch(() => undefined, 420)
    expect(viewer()!.textContent).contains(lstrings.chat_video_failed)
    plays = async () => undefined
    calls = []
    await press(labelled(lstrings.chat_play_again))
    await watch(() => undefined, 250)
    expect(calls).includes('play blob:clip.mp4')
    expect(viewer()!.textContent).not.contains(lstrings.chat_video_failed)
  })

  it('leaves a video reached by a swipe alone until it is tapped, and stops it as its page is left', async () => {
    await shown([file('one'), clip()])
    await opened('one.jpg')
    calls = []
    await turn(1)
    await watch(() => undefined, 200)
    expect([asked, calls]).deep.equals([['one'], []])
    const play = [
      ...viewer()!.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(
      node => node.getAttribute('aria-label')?.endsWith('clip.mp4') === true
    )!
    await press(play)
    await watch(() => undefined, 200)
    expect(calls.at(-1)).equals('play blob:clip.mp4')
    await turn(0)
    expect(calls.at(-1)).equals('pause')
  })

  it('makes a poster of a video sent without one, for its tile', async () => {
    const kept = new Map<string, Uint8Array>()
    Object.assign(files, {
      framePoster: async () => new Uint8Array([7])
    })
    try {
      await shown(
        [clip()],
        {},
        {
          localPoster: ({ id }: AttachmentRef) => kept.get(id),
          rememberLocalPoster: ({ id }: AttachmentRef, bytes: Uint8Array) => {
            kept.set(id, bytes)
          }
        }
      )
      expect(find('chat-video-poster')).equals(undefined)
      await press(tileOf('clip.mp4'))
      await watch(() => undefined, 420)
      expect([...kept.keys()]).deep.equals(['clip'])
      await key('Escape')
      await gone()
      expect(find('chat-video-poster')).not.equals(undefined)
    } finally {
      Reflect.deleteProperty(files, 'framePoster')
    }
  })

  it('fades when its message goes, with its video out at once', async () => {
    const chat = await shown([clip()])
    await press(tileOf('clip.mp4'))
    await watch(() => undefined, 420)
    expect(viewer()!.querySelector('video')).not.equals(null)
    await chat.update({ messages: posts(3) })
    expect(viewer()?.querySelector('video') ?? null).equals(null)
    await gone()
  })

  it('goes with its conversation in the same commit', async () => {
    const chat = await shown([file('field')])
    await opened('field.jpg')
    await chat.show({ active: false })
    expect(viewer()).equals(undefined)
  })

  it('stays closed when the person is removed from the chat and added again', async () => {
    const chat = await shown([file('field')])
    await opened('field.jpg')
    expect(viewer()).not.equals(undefined)
    const { view } = chat.engine
    chat.engine.view = () => undefined
    await chat.update({})
    // With the chat, which fades out.
    await gone()
    expect(document.body.textContent).contains(lstrings.chat_cannot_load)
    chat.engine.view = view
    await chat.update({})
    await watch(() => undefined, 420)
    expect(tileOf('field.jpg')).not.equals(undefined)
    expect(viewer()).equals(undefined)
  })

  it('reads nothing that comes behind it until it has closed', async () => {
    let marks = 0
    const chat = await shown(
      [file('field')],
      {},
      {
        markRead: async () => {
          marks += 1
        }
      }
    )
    await opened('field.jpg')
    marks = 0
    const { messages } = chat.engine.view('cnv_1')!
    await chat.update({
      messages: [...messages, ...posts(1, 5)],
      conversation: { ...chat.engine.view('cnv_1')!.conversation, lastSeq: 5 }
    })
    await watch(() => undefined, 200)
    expect(marks).equals(0)
    await key('Escape')
    await gone()
    await watch(() => undefined, 200)
    expect(marks).greaterThan(0)
  })

  it('tells of a link that did not open, over its own page', async () => {
    const chat = await shown([file('field')], {
      body: 'See https://example.com/a'
    })
    chat.props = {
      ...chat.props,
      onOpenLink: async () => {
        throw new Error('no browser')
      }
    }
    await chat.show()
    await opened('field.jpg')
    const link = [
      ...viewer()!.querySelectorAll<HTMLElement>('a,[role="link"]')
    ].find(node => node.textContent?.includes('example.com') === true)!
    await press(link)
    await watch(() => undefined, 200)
    expect(viewer()!.textContent).contains(lstrings.chat_link_failed)
  })

  describe('with a share sheet, and through a doubt', () => {
    let shares: MediaShare[] = []
    let copies: boolean[] = []
    let ends: Array<() => void> = []
    let sheet: (media: MediaShare) => Promise<boolean>
    let doubt: HoldDoubt | undefined
    let hear = (): void => {}
    const sharing: MediaSharing = {
      canShareMedia: true,
      shareMedia: async media => {
        shares.push(media)
        return await sheet(media)
      },
      shareClosed: async () => {
        await new Promise<void>(resolve => {
          ends.push(resolve)
        })
      },
      allowCopy: allowed => {
        copies.push(allowed)
      }
    }
    const engine = {
      openAttachment: async (ref: AttachmentRef) => {
        asked.push(ref.id)
        return await opens(ref)
      },
      blockRevision: 1
    }
    let props: ChatMediaViewerProps
    const draw = async (
      over: Partial<ChatMediaViewerProps> = {}
    ): Promise<void> => {
      props = { ...props, ...over }
      await render(<ChatMediaViewer {...props} />)
    }
    const own = { ...engine }
    beforeEach(async () => {
      shares = []
      copies = []
      ends = []
      doubt = 1
      sheet = async media => {
        if (!media.may()) return false
        media.onOpens()
        return true
      }
      sizes['chat-viewer-title'] = 44
      const hold = chatHold(
        {
          doubtOf: () => doubt ?? undefined,
          subscribe: listener => {
            hear = () => {
              listener({ type: 'conversations' })
            }
            return () => {}
          }
        },
        'cnv_1',
        () => true
      )
      props = {
        message: message({
          id: 'msg_4',
          senderName: 'Jose Reyes',
          attachments: [file('one'), clip()]
        }),
        attachmentId: 'one',
        engine: { ...own },
        files,
        sharing,
        hold,
        from: 1,
        measure: (_id, accept) => {
          accept(TILE)
          return () => {}
        },
        onClose: () => {
          calls.push('close')
        },
        onClosed: id => {
          calls.push('closed ' + id)
        }
      }
      await draw()
      await step(20)
      await pictures()
      await watch(() => undefined, 420)
      copies = []
    })
    const share = (): HTMLElement => get('chat-viewer-share')

    it('hands over the file on show, and is ready for the next once the sheet has gone', async () => {
      expect(share().getAttribute('aria-label')).equals(
        lstrings.chat_share_photo
      )
      await press(share())
      await step(20)
      expect(shares).has.length(1)
      expect(shares[0].attachment.fileName).equals('one.jpg')
      expect(shares[0].uri).matches(/^blob:one\.jpg#/)
      expect(asked, 'no second download').deep.equals(['one'])
      await press(share())
      expect(shares, 'one sheet at a time').has.length(1)
      await act(async () => {
        ends.splice(0).forEach(end => {
          end()
        })
      })
      await press(share())
      await step(20)
      expect(shares).has.length(2)
    })

    it('names a video’s, pauses it for the sheet, and downloads one never tapped without playing it', async () => {
      await turn(1)
      expect(share().getAttribute('aria-label')).equals(
        lstrings.chat_share_video
      )
      calls = []
      await press(share())
      await step(20)
      expect(shares[0].attachment.fileName).equals('clip.mp4')
      expect(asked).deep.equals(['one', 'clip'])
      expect(calls.filter(call => call.startsWith('play'))).deep.equals([])
    })

    it('waits under a spinner, and drops it as the page is left', async () => {
      let come = (): void => {}
      opens = async () =>
        await new Promise(resolve => {
          come = () => {
            resolve(new Uint8Array([1]))
          }
        })
      await turn(1)
      await press(share())
      const spins = (): boolean =>
        share().querySelector('[role="progressbar"]') != null
      expect(spins()).equals(true)
      await turn(0)
      await watch(() => undefined, 250)
      expect(spins()).equals(false)
      await act(async () => {
        come()
      })
      await step(20)
      expect(shares).deep.equals([])
      expect(viewer()!.textContent).not.contains(
        lstrings.chat_video_share_failed
      )
    })

    it('says that it failed, in the item’s own words, and tries again', async () => {
      sheet = async () => {
        throw new Error('declined')
      }
      await press(share())
      await step(30)
      expect(viewer()!.textContent).contains(lstrings.chat_photo_share_failed)
      sheet = async media => {
        media.onOpens()
        return true
      }
      await press(share())
      await step(20)
      expect(shares).has.length(2)
    })

    it('can share again when the app was not in front as the copy was ready', async () => {
      let state = 'inactive'
      put(AppState, 'currentState', { get: () => state })
      await press(share())
      await step(20)
      expect(shares).has.length(1)
      expect(share().querySelector('[role="progressbar"]')).equals(null)
      expect(viewer()!.textContent).not.contains(
        lstrings.chat_photo_share_failed
      )
      state = 'active'
      await press(share())
      await step(20)
      expect(shares).has.length(2)
      expect(ends, 'its sheet is open').has.length(1)
    })

    it('opens no sheet for what a doubt has hidden, says nothing of it, and takes the Copy back', async () => {
      let go = (): void => {}
      let may: boolean | undefined
      sheet = async media => {
        await new Promise<void>(resolve => {
          go = resolve
        })
        may = media.may()
        return may
      }
      await press(share())
      await step(10)
      doubt = undefined
      await act(async () => {
        hear()
      })
      await act(async () => {
        go()
      })
      await step(20)
      expect(may).equals(false)
      expect(copies.at(-1)).equals(false)
      await watch(() => undefined, 200)
      expect(share().getAttribute('aria-label')).equals(lstrings.common_loading)
      for (const id of ['chat-viewer-title', 'chat-viewer-words-scroll'])
        for (const node of get(id).querySelectorAll('*'))
          if (node.children.length === 0 && node.textContent !== '')
            expect(
              opacityOf(node) === 0 ||
                node.closest('[aria-hidden="true"]') != null,
              node.textContent ?? ''
            ).equals(true)
      // Back is there all the while.
      await press(get('chat-viewer-back'))
      expect(calls.at(-1)).equals('close')
    })

    it('gives the open sheet its Copy again once the doubt has passed', async () => {
      await press(share())
      await step(20)
      copies = []
      doubt = undefined
      await act(async () => {
        hear()
      })
      expect(copies).deep.equals([false])
      doubt = 2
      await draw({ from: 2 })
      await act(async () => {
        hear()
      })
      expect(copies.at(-1)).equals(true)
    })

    it('leaves by a fade that nobody can stop, and tells which one was on show', async () => {
      await turn(1)
      await draw({ closing: 'fade' })
      calls = []
      await press(get('chat-viewer-back'))
      expect(calls).deep.equals([])
      await watch(() => undefined, 420)
      expect(calls).deep.equals(['closed clip'])
    })
  })
})
