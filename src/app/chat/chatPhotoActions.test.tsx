import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { act } from 'react'
import { Linking } from 'react-native'

import type { AttachmentRef } from '../../common/chatContent'
import { lstrings } from '../locales/strings'
import {
  type Chat,
  conversation,
  find,
  get,
  labelled,
  layOut,
  motionPage,
  open,
  posts,
  press,
  put,
  step,
  unmount,
  VIEWPORT,
  watch
} from './chatMotion.test.helpers'
import type { PhotoAction } from './chatPhotoModel'
import type { HandedOver, PhotoSaving, PhotoWork } from './chatPhotos'
import { message } from './chatViews.test.helpers'
import type { ConversationScreenProps } from './ConversationScreen'
import type { MessageView } from './engine/apply'
import {
  CASEY,
  type HeldChat,
  heldChat,
  ME
} from './engine/heldChat.test.helpers'
import type { HeldFile } from './openedMedia'
import {
  FAILURE_MS,
  openPhotos,
  type PhotoOutcome,
  photoWords,
  SLOW_MS
} from './usePhotoActions'

const MIB = 1024 * 1024
const KEY = 'A'.repeat(43)
const file = (
  id: string,
  size = 10,
  more: Partial<AttachmentRef> = {}
): AttachmentRef => ({
  id,
  key: KEY,
  digest: KEY,
  size,
  contentType: 'image/jpeg',
  fileName: id + '.jpg',
  width: 600,
  height: 400,
  ...more
})
const text = (): string => document.body.textContent ?? ''

describe('opening a message’s photos together', () => {
  /** A store whose files come when they are told to. */
  function store(): {
    acquire: (ref: AttachmentRef, signal?: AbortSignal) => Promise<HeldFile>
    asked: string[]
    opening: Map<string, { come: () => void; fail: () => void }>
    released: string[]
  } {
    const asked: string[] = []
    const released: string[] = []
    const opening = new Map<string, { come: () => void; fail: () => void }>()
    return {
      asked,
      released,
      opening,
      acquire: async (ref, signal) => {
        asked.push(ref.id)
        return await new Promise<HeldFile>((resolve, reject) => {
          const end = (): void => {
            opening.delete(ref.id)
          }
          signal?.addEventListener('abort', () => {
            end()
            reject(new Error('cancelled'))
          })
          opening.set(ref.id, {
            come: () => {
              end()
              resolve({
                file: { uri: 'blob:' + ref.id },
                release: () => released.push(ref.id)
              })
            },
            fail: () => {
              end()
              reject(new Error('gone'))
            }
          })
        })
      }
    }
  }
  const settle = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 0))
  }

  for (const [size, atOnce] of [
    [4 * MIB, 3],
    [20 * MIB, 2],
    [40 * MIB, 1]
  ])
    it(`opens ten of ${size / MIB} MiB ${atOnce} at a time, in their order`, async () => {
      const from = store()
      const photos = Array.from({ length: 10 }, (_, at) => file(`p${at}`, size))
      const opened = openPhotos(from, photos, new AbortController().signal)
      let most = 0
      while (from.asked.length < 10 || from.opening.size > 0) {
        most = Math.max(most, from.opening.size)
        // The last asked for comes first: their order is the message's anyway.
        ;[...from.opening.values()].at(-1)!.come()
        await settle()
      }
      expect(most).equals(atOnce)
      expect((await opened).map(held => held.file.uri)).deep.equals(
        photos.map(({ id }) => 'blob:' + id)
      )
      expect(from.released).deep.equals([])
    })

  it('opens one larger than the limit alone', async () => {
    const from = store()
    const photos = [file('a', MIB), file('big', 60 * MIB), file('b', MIB)]
    const opened = openPhotos(from, photos, new AbortController().signal)
    expect([...from.opening.keys()]).deep.equals(['a'])
    from.opening.get('a')!.come()
    await settle()
    expect([...from.opening.keys()]).deep.equals(['big'])
    from.opening.get('big')!.come()
    await settle()
    from.opening.get('b')!.come()
    expect(await opened).has.length(3)
  })

  it('lets go of all of them when one fails, or when it is stopped', async () => {
    for (const how of ['fails', 'stopped'] as const) {
      const from = store()
      const stop = new AbortController()
      const photos = ['a', 'b', 'c', 'd'].map(id => file(id))
      let failed = false
      const opened = openPhotos(from, photos, stop.signal).catch(() => {
        failed = true
      })
      from.opening.get('b')!.come()
      await settle()
      if (how === 'fails') from.opening.get('a')!.fail()
      else stop.abort()
      await opened
      expect(failed, how).equals(true)
      expect(from.opening.size, 'its downloads are stopped').equals(0)
      expect(from.released).deep.equals(['b'])
    }
    const stopped = new AbortController()
    stopped.abort()
    const from = store()
    let failed = false
    await openPhotos(from, [file('a')], stopped.signal).catch(() => {
      failed = true
    })
    expect(failed).equals(true)
    expect(from.asked, 'none is asked for').deep.equals([])
  })
})

describe('what a photo action says', () => {
  it('counts one and several, and names nobody', () => {
    const said = (
      action: PhotoAction,
      photos: number,
      result: PhotoOutcome['result']
    ): string => photoWords({ action, photos, result, conversationId: 'cnv_1' })
    expect(said('savePhotos', 1, 'done')).equals('Photo saved')
    expect(said('savePhotos', 3, 'done')).equals('3 photos saved')
    expect(said('downloadPhotos', 1, 'done')).equals('Photo downloaded')
    expect(said('downloadPhotos', 3, 'done')).equals('3 photos downloaded')
    expect(said('savePhotos', 1, 'failed')).equals(
      lstrings.chat_photo_save_failed
    )
    expect(said('savePhotos', 2, 'failed')).equals(
      lstrings.chat_photos_save_failed
    )
    expect(said('downloadPhotos', 1, 'failed')).equals(
      lstrings.chat_photo_download_failed
    )
    expect(said('downloadPhotos', 2, 'failed')).equals(
      lstrings.chat_photos_download_failed
    )
    expect(said('savePhotos', 2, 'refused')).equals(
      lstrings.chat_photos_refused
    )
  })
})

describe('the message menu’s work with photos', () => {
  motionPage()
  let undo: Array<() => void> = []
  afterEach(() => {
    for (const each of undo) each()
    undo = []
  })
  let notices: Array<[string, string | undefined]> = []
  /** What the platform was given, and how each of them ends. */
  let given: Array<{ action: PhotoAction; work: PhotoWork; uris?: string[] }>
  let ends: (work: PhotoWork) => Promise<HandedOver>
  let handed: string[][] = []
  let released: string[] = []
  let made = 0
  const files = {
    PICK_SOURCES: ['files' as const],
    pickFiles: async () => [],
    bytesUri: async (_bytes: Uint8Array, _type: string, name: string) =>
      `blob:${name}#${++made}`,
    releaseUri: async (uri: string) => {
      released.push(uri)
    },
    saveFile: async () => {}
  }
  const saving = (actions: readonly PhotoAction[]): PhotoSaving => {
    const run =
      (action: PhotoAction) =>
      async (work: PhotoWork): Promise<HandedOver> => {
        given.push({ action, work })
        return await ends(work)
      }
    return {
      photoActions: () => actions,
      savePhotos: run('savePhotos'),
      downloadPhotos: run('downloadPhotos'),
      copyPhoto: run('copyPhoto')
    }
  }
  const APP: readonly PhotoAction[] = ['savePhotos']
  const DESKTOP: readonly PhotoAction[] = ['copyPhoto', 'downloadPhotos']
  /** As the twins do: open them, ask, and hand them over. */
  const handsOver = async (work: PhotoWork): Promise<HandedOver> => {
    const uris = await work.open()
    if (!work.may()) return 'stopped'
    handed.push(uris.map(uri => uri.split('#')[0]))
    return 'done'
  }
  let fine = false
  beforeEach(() => {
    notices = []
    given = []
    handed = []
    released = []
    ends = handsOver
    fine = false
    put(globalThis, 'matchMedia', {
      value: (query: string) => ({
        matches: fine && query.includes('pointer'),
        media: query,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      })
    })
  })
  const props = (
    actions: readonly PhotoAction[]
  ): Partial<ConversationScreenProps> => ({
    files,
    saving: saving(actions),
    onNotice: (words, tone) => {
      notices.push([words, tone])
    }
  })
  const button = (label: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[role="button"]')]
      .reverse()
      .find(node => node.textContent === label)
  /** Opens the menu of a message, by its … button. */
  const menuOf = async (id: string): Promise<void> => {
    const row = get('chat-message-row-' + id)
    const more = [...row.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node =>
        node.getAttribute('aria-label') === lstrings.chat_more_message_actions
    )
    expect(more, 'the … button of ' + id).not.equals(undefined)
    await press(more!)
    await watch(() => undefined, 300)
  }
  const choose = async (label: string): Promise<void> => {
    const node = button(label)
    expect(node, label).not.equals(undefined)
    await press(node!)
    await watch(() => undefined, 300)
  }
  async function shown(
    attachments: AttachmentRef[],
    actions = APP,
    over: Partial<MessageView> = {}
  ): Promise<Chat> {
    const page = conversation({
      messages: [
        ...posts(3),
        message({
          id: 'msg_4',
          seq: 4,
          body: 'The far field',
          attachments,
          ...over
        })
      ]
    })
    page.engine.openAttachment = async () => new Uint8Array([1])
    page.props = props(actions)
    await open(page)
    return page
  }
  const noticeShown = (): string =>
    find('chat-history-notice')?.textContent ?? ''
  /** The chat's own toasts: those on show, not one sinking away. */
  const told = (): string[] =>
    [...get('chat-done').querySelectorAll<HTMLElement>('[role="alert"]')].map(
      node => node.textContent ?? ''
    )

  for (const [label, action] of [
    [lstrings.chat_save_photos, 'savePhotos'],
    [lstrings.chat_download_photos, 'downloadPhotos']
  ] as const)
    it(`closes the menu at once and tells of the photos: ${action}`, async () => {
      await shown(
        [
          file('one'),
          file('clip', 10, { contentType: 'video/mp4', fileName: 'clip.mp4' }),
          file('two')
        ],
        [action]
      )
      let end!: () => void
      ends = async work => {
        await new Promise<void>(resolve => {
          end = resolve
        })
        return await handsOver(work)
      }
      await menuOf('msg_4')
      await choose(label)
      expect(button(label), 'the menu has gone').equals(undefined)
      expect(given.map(one => one.action)).deep.equals([action])
      expect(notices).deep.equals([])
      // Pressed again meanwhile, nothing more is begun.
      await menuOf('msg_4')
      await choose(label)
      expect(given).has.length(1)
      await act(async () => {
        end()
      })
      await step(20)
      expect(handed, 'the photos alone, in their order').deep.equals([
        ['blob:one.jpg', 'blob:two.jpg']
      ])
      const words =
        action === 'savePhotos' ? '2 photos saved' : '2 photos downloaded'
      expect(told()).deep.equals([words])
      expect(notices, 'not the app’s too').deep.equals([])
      await watch(() => undefined, 400)
      expect(noticeShown()).equals('')
      // It has ended: the next press is a new one.
      ends = handsOver
      await menuOf('msg_4')
      await choose(label)
      expect(handed).has.length(2)
    })

  it('says that it failed over the messages, until the next try', async () => {
    await shown([file('one')])
    ends = async () => {
      throw new Error('no room')
    }
    await menuOf('msg_4')
    await choose(lstrings.chat_save_photos)
    expect(noticeShown()).contains(lstrings.chat_photo_save_failed)
    expect(notices).deep.equals([])
    ends = handsOver
    await menuOf('msg_4')
    await choose(lstrings.chat_save_photos)
    await watch(() => undefined, 300)
    expect(noticeShown()).not.contains(lstrings.chat_photo_save_failed)
    expect(told()).deep.equals(['Photo saved'])
  })

  it('uncovers the newest message by itself after a failure, not a refusal', async () => {
    await shown([file('one')])
    for (const refuses of [false, true]) {
      ends = async () => {
        if (refuses) return 'refused'
        throw new Error('no room')
      }
      await menuOf('msg_4')
      await choose(lstrings.chat_save_photos)
      const words = refuses
        ? lstrings.chat_photos_refused
        : lstrings.chat_photo_save_failed
      expect(noticeShown()).contains(words)
      await watch(() => undefined, FAILURE_MS - 1500)
      expect(noticeShown(), 'long enough to read').contains(words)
      await watch(() => undefined, 2000)
      expect(noticeShown().includes(words), words).equals(refuses)
    }
  })

  it('offers Settings where the person refused, each time', async () => {
    let opened = 0
    put(Linking, 'openSettings', {
      value: async () => {
        opened += 1
        throw new Error('none')
      }
    })
    await shown([file('one')])
    ends = async () => 'refused'
    for (const time of [1, 2]) {
      await menuOf('msg_4')
      await choose(lstrings.chat_save_photos)
      expect(noticeShown()).contains(lstrings.chat_photos_refused)
      await press(get('chat-photos-settings'))
      expect(opened).equals(time)
    }
  })

  it('says that slow work goes on, with no Cancel', async () => {
    await shown([file('one')])
    let end!: () => void
    ends = async work => {
      await new Promise<void>(resolve => {
        end = resolve
      })
      return await handsOver(work)
    }
    await menuOf('msg_4')
    await choose(lstrings.chat_save_photos)
    expect(find('chat-photos-loading')).equals(undefined)
    await watch(() => undefined, SLOW_MS)
    expect(get('chat-photos-loading').textContent).equals(
      lstrings.common_loading
    )
    expect(find('chat-history-jump-cancel')).equals(undefined)
    await act(async () => {
      end()
    })
    await watch(() => undefined, 400)
    expect(find('chat-photos-loading')).equals(undefined)
    expect(told()).deep.equals(['Photo saved'])
  })

  it('stands clear of the draft as its dock grows, easing up, and goes by itself', async () => {
    await shown([file('one')])
    const inset = 16
    const foot = (): number => {
      const node = get('notice-toast')
      return (
        parseFloat(getComputedStyle(node).bottom) -
        Number(
          /translateY\((-?[\d.]+)px\)/.exec(node.style.transform)?.[1] ?? 0
        )
      )
    }
    const dock = async (height: number): Promise<number> => {
      await layOut(get('chat-composer-band'), height)
      return parseFloat(get('chat-composer-band').style.bottom) + height
    }
    const low = await dock(60)
    await menuOf('msg_4')
    await choose(lstrings.chat_save_photos)
    await watch(() => undefined, 300)
    expect(told()).deep.equals(['Photo saved'])
    expect(foot()).equals(low + inset)
    // Two photos are put in the draft.
    const high = await dock(220)
    const way = await watch(foot, 350)
    expect(
      way.filter(at => at > low + inset + 1 && at < high + inset - 1).length,
      'on its way'
    ).greaterThan(2)
    expect(way).deep.equals([...way].sort((a, b) => a - b))
    expect(foot()).equals(high + inset)
    await watch(() => undefined, 5000)
    expect(find('notice-toast')).equals(undefined)
  })

  it('leaves a jump its own row and Cancel, and tells the newer failure', async () => {
    const page = await shown([file('one')])
    let end!: () => void
    ends = async () => {
      await new Promise<void>(resolve => {
        end = resolve
      })
      throw new Error('no room')
    }
    await menuOf('msg_4')
    await choose(lstrings.chat_save_photos)
    // A quote of a message further back than any that is loaded.
    let loads!: () => void
    page.engine.loadEarlier = async () => {
      await new Promise<void>(resolve => {
        loads = resolve
      })
      return page.engine.view('cnv_1')!
    }
    await page.update({
      hasEarlier: true,
      messages: [
        ...posts(3),
        message({ id: 'msg_4', seq: 4, attachments: [file('one')] }),
        message({
          id: 'msg_5',
          seq: 5,
          body: 'An answer',
          quote: {
            id: 'msg_0',
            authorId: message().senderUserId,
            authorName: 'Mookie B',
            snippet: 'Long ago',
            status: 'unavailable'
          }
        })
      ]
    })
    await watch(() => undefined, 300)
    const quote = [
      ...get('chat-message-row-msg_5').querySelectorAll<HTMLElement>(
        '[role="button"]'
      )
    ].find(
      node => node.textContent?.includes(lstrings.chat_quote_show) === true
    )
    expect(quote, 'the quote').not.equals(undefined)
    await press(quote!)
    await watch(() => undefined, SLOW_MS)
    expect(find('chat-history-jump-cancel'), 'the jump’s Cancel').not.equals(
      undefined
    )
    expect(find('chat-photos-loading')).equals(undefined)
    await press(get('chat-history-jump-cancel'))
    await watch(() => undefined, 300)
    // The jump alone was cancelled.
    expect(get('chat-photos-loading').textContent).equals(
      lstrings.common_loading
    )
    await act(async () => {
      end()
      loads()
    })
    await watch(() => undefined, 300)
    expect(noticeShown()).contains(lstrings.chat_photo_save_failed)
    expect(find('chat-history-jump-retry')).equals(undefined)
  })

  it('tells the viewer that stands over the messages', async () => {
    const page = await shown([file('one')])
    let how: () => Promise<HandedOver> = async () => 'done'
    let end: (() => void) | undefined
    ends = async () => {
      await new Promise<void>(resolve => {
        end = resolve
      })
      return await how()
    }
    for (const [result, words] of [
      [async () => 'done' as const, 'Photo saved'],
      [
        async () => {
          throw new Error('no room')
        },
        lstrings.chat_photo_save_failed
      ],
      [async () => 'refused' as const, lstrings.chat_photos_refused]
    ] as const) {
      how = result
      await menuOf('msg_4')
      await choose(lstrings.chat_save_photos)
      await press(labelled('one.jpg'))
      await watch(() => undefined, 700)
      await act(async () => {
        end!()
      })
      await step(50)
      expect(get('chat-media-viewer').textContent).contains(words)
      expect(notices, 'the app’s own toast lies under it').deep.equals([])
      expect(told(), 'and so does the chat’s').deep.equals([])
      const refused = words === lstrings.chat_photos_refused
      expect(noticeShown().includes(words), words).equals(refused)
      await press(get('chat-viewer-back'))
      await watch(() => undefined, 500)
      expect(find('chat-media-viewer')).equals(undefined)
      expect(find('chat-photos-settings') != null).equals(refused)
    }
    expect(page.engine.view('cnv_1')).not.equals(undefined)
  })

  it('goes on once the conversation has been left, and tells the app', async () => {
    for (const how of ['covered', 'gone'] as const)
      for (const fails of [false, true]) {
        notices = []
        const page = await shown([file('one')])
        let end!: () => void
        ends = async work => {
          await new Promise<void>(resolve => {
            end = resolve
          })
          if (fails) throw new Error('no room')
          return await handsOver(work)
        }
        await menuOf('msg_4')
        await choose(lstrings.chat_save_photos)
        if (how === 'covered') await page.show({ active: false })
        else await unmount()
        await act(async () => {
          end()
          await new Promise(resolve => setTimeout(resolve, 30))
        })
        expect(notices, how).deep.equals([
          fails
            ? [lstrings.chat_photo_save_failed, 'error']
            : ['Photo saved', undefined]
        ])
        await unmount()
      }
  })

  it('is told over the composer of the chat on show, once it was left', async () => {
    for (const viewed of [false, true])
      for (const fails of [false, true]) {
        notices = []
        await shown([file('one')])
        let end!: () => void
        ends = async work => {
          await new Promise<void>(resolve => {
            end = resolve
          })
          if (fails) throw new Error('no room')
          return await handsOver(work)
        }
        await menuOf('msg_4')
        await choose(lstrings.chat_save_photos)
        await unmount()
        await shown([file('two')])
        if (viewed) {
          await press(labelled('two.jpg'))
          await watch(() => undefined, 500)
        }
        await act(async () => {
          end()
          await new Promise(resolve => setTimeout(resolve, 30))
        })
        const words = fails ? lstrings.chat_photo_save_failed : 'Photo saved'
        const place = get(viewed ? 'chat-media-viewer' : 'chat-done')
        expect(place.querySelector('[role="alert"]')?.textContent).equals(words)
        // Told once, and not by the app, whose notice covers the composer.
        expect(text().split(words)).lengthOf(2)
        expect(notices).deep.equals([])
        await unmount()
      }
  })

  describe('Copy photo', () => {
    beforeEach(() => {
      fine = true
    })

    it('begins inside the press, dims, and closes the menu once it is there', async () => {
      await shown([file('one')], DESKTOP)
      let end!: () => void
      let begun = false
      ends = async work => {
        begun = true
        await new Promise<void>(resolve => {
          end = resolve
        })
        return await handsOver(work)
      }
      await menuOf('msg_4')
      const copy = button(lstrings.chat_copy_photo)!
      act(() => {
        copy.click()
        expect(begun, 'before the click has returned').equals(true)
      })
      await step(20)
      expect(
        button(lstrings.chat_copy_photo)?.getAttribute('aria-disabled')
      ).equals('true')
      await act(async () => {
        end()
      })
      await watch(() => undefined, 200)
      expect(button(lstrings.chat_copy_photo)).equals(undefined)
      // As with Copy text, nothing more is said.
      expect(notices).deep.equals([])
      expect(told()).deep.equals([])
      expect(noticeShown()).equals('')
    })

    it('says in the menu that it failed, and tries again', async () => {
      await shown([file('one')], DESKTOP)
      ends = async () => {
        throw new Error('denied')
      }
      await menuOf('msg_4')
      await choose(lstrings.chat_copy_photo)
      const line = get('chat-message-copy-failed')
      expect(line.textContent).equals(lstrings.chat_photo_copy_failed)
      expect(noticeShown()).equals('')
      ends = handsOver
      await choose(lstrings.chat_copy_photo)
      expect(button(lstrings.chat_copy_photo)).equals(undefined)
      expect(handed).deep.equals([['blob:one.jpg']])
    })

    it('is there for one photo alone', async () => {
      await shown([file('one'), file('two')], DESKTOP)
      await menuOf('msg_4')
      expect(button(lstrings.chat_copy_photo)).equals(undefined)
      expect(button(lstrings.chat_download_photos)).not.equals(undefined)
      expect(button(lstrings.chat_copy_text)).not.equals(undefined)
    })
  })

  describe('with the engine itself', () => {
    const CHAT = 'cnv_1'
    interface Stage {
      f: HeldChat
      page: Chat
      id: string
      refs: AttachmentRef[]
    }
    /** A chat whose newest message is Casey's, with three photos. */
    async function stage(): Promise<Stage> {
      const f = heldChat({ chats: [CHAT] })
      const refs = ['a', 'b', 'c'].map(name =>
        f.file(new TextEncoder().encode(name), 'image/png', {
          width: 40,
          height: 40,
          fileName: `casey-${name}.png`
        })
      )
      f.say(CHAT, ME, 'Mine to keep')
      const { id } = f.say(CHAT, CASEY, 'From the far field', {
        attachments: refs
      })
      let drawn: MessageView[] = []
      const view = f.engine.view.bind(f.engine)
      f.engine.view = asked => {
        const now = view(asked)
        if (now != null && now.rereading !== true) drawn = now.messages
        return now
      }
      await f.engine.refresh()
      const page = conversation({}, { engine: f.engine, drawn: () => drawn })
      page.props = { userId: ME, ...props(APP) }
      undo.push(() => {
        f.engine.stop()
      })
      await open(page)
      await layOut(page.history(), VIEWPORT)
      await layOut(page.history().firstElementChild as HTMLElement, 5000)
      await watch(() => undefined, 200)
      return { f, page, id, refs }
    }
    /** Lets the engine finish, and the screen with it. */
    const settle = async (f: HeldChat): Promise<void> => {
      await act(async () => {
        await f.engine.idle()
      })
      await watch(() => undefined, 400)
    }
    /** Work that has its files and waits, as under the system's question. */
    let goOn!: () => void
    const waits = async (work: PhotoWork): Promise<HandedOver> => {
      const uris = await work.open()
      await new Promise<void>(resolve => {
        goOn = resolve
      })
      if (!work.may()) return 'stopped'
      handed.push(uris)
      return 'done'
    }
    const failedQuietly = (): void => {
      expect(handed, 'nothing was handed over').deep.equals([])
      const said = noticeShown() + notices.flat().join(' ')
      expect(said).contains(lstrings.chat_photos_save_failed)
      expect(said).not.contains('Casey')
    }

    it('hands over the files that were sent, and asks for none it has', async () => {
      const { f, id } = await stage()
      f.log.length = 0
      await menuOf(id)
      await choose(lstrings.chat_save_photos)
      await settle(f)
      expect(
        handed.map(uris => uris.map(uri => uri.split('#')[0]))
      ).deep.equals([
        ['blob:casey-a.png', 'blob:casey-b.png', 'blob:casey-c.png']
      ])
      expect(f.log.filter(name => name.startsWith('bytes'))).deep.equals([])
      expect(told()).deep.equals(['3 photos saved'])
    })

    for (const how of [
      'a reconnect',
      'a block',
      'a deletion',
      'signing out'
    ] as const)
      it(`stops at ${how}, and says so without a name`, async () => {
        const { f, id } = await stage()
        ends = waits
        await menuOf(id)
        await choose(lstrings.chat_save_photos)
        expect(given).has.length(1)
        await act(async () => {
          if (how === 'a reconnect') f.resync()
          if (how === 'a block') {
            f.blockElsewhere(CASEY)
            f.blocksHint()
          }
          if (how === 'a deletion') {
            f.change(CHAT, f.messageOf(id))
            f.hint({
              type: 'chat',
              conversationId: CHAT,
              kind: 'message',
              seq: 3,
              at: ''
            })
          }
          if (how === 'signing out') f.engine.stop()
        })
        if (how !== 'signing out') await settle(f)
        await act(async () => {
          goOn()
        })
        await watch(() => undefined, 400)
        failedQuietly()
        if (how !== 'a reconnect') return
        // Pressed again once the chat is back, it saves them all.
        ends = handsOver
        await menuOf(id)
        await choose(lstrings.chat_save_photos)
        await settle(f)
        expect(handed).has.length(1)
        expect(handed[0]).has.length(3)
      })

    it('drops its downloads as a doubt begins, and holds nothing after', async () => {
      const { f, page, id } = await stage()
      // The chat is left, so that no tile has any of them.
      ends = handsOver
      const store = new Set<string>()
      page.engine.openAttachment = async (ref, signal) =>
        await new Promise((_resolve, reject) => {
          store.add(ref.id)
          signal?.addEventListener('abort', () => {
            store.delete(ref.id)
            reject(new Error('cancelled'))
          })
        })
      const fresh = { ...files }
      await page.show({ files: fresh })
      await menuOf(id)
      await choose(lstrings.chat_save_photos)
      expect(store.size, 'on their way').equals(3)
      await act(async () => {
        f.resync()
      })
      await settle(f)
      failedQuietly()
      expect(text()).contains('Mine to keep')
    })
  })
})
