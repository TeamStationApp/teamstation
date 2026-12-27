import { expect } from 'chai'
import React, { act } from 'react'

import type { AttachmentRef } from '../../common/chatContent'
import { lstrings } from '../locales/strings'
import { AttachmentView, type LoadedChatPicture } from './AttachmentView'
import type { StagedFile } from './chatFileTypes'
import { chatHold } from './chatHold'
import {
  all,
  find,
  get,
  labelled,
  motionPage,
  press,
  put,
  render,
  step,
  watch
} from './chatMotion.test.helpers'
import { chat, message, PHONE_ROOM } from './chatViews.test.helpers'
import { HeldContent } from './HeldContent'
import { MessageBubble } from './MessageBubble'
import { useDraftPreview } from './useDraftPreview'

const KEY = 'A'.repeat(43)
const poster = {
  id: 'cat_poster',
  key: KEY,
  digest: KEY,
  size: 3,
  contentType: 'image/jpeg',
  width: 480,
  height: 270
}
const clip = (more: Partial<AttachmentRef> = { poster }): AttachmentRef => ({
  id: 'cat_clip',
  key: KEY,
  digest: KEY,
  size: 2_000_000,
  contentType: 'video/mp4',
  fileName: 'clip.mp4',
  ...more
})

describe('a video’s poster on its tile', () => {
  motionPage()

  const images: Array<{ src: string; onload?: (event: object) => void }> = []
  const log: string[] = []
  let made = ''
  let count = 0
  const files = {
    bytesUri: async (bytes: Uint8Array, type: string, name: string) => {
      log.push(`write ${name} ${type}`)
      // React Native Web asks for an address it has loaded no more.
      made = `blob:${name}-${bytes[0]}-${++count}`
      return made
    },
    releaseUri: async (uri: string) => {
      log.push(`release ${uri}`)
    },
    saveFile: async () => {}
  }
  beforeEach(() => {
    images.length = 0
    log.length = 0
    put(window, 'Image', {
      value: class {
        onload?: (event: object) => void
        src = ''
        decode = undefined
        constructor() {
          images.push(this)
        }
      }
    })
  })
  const loaded = async (): Promise<void> => {
    await act(async () => {
      images.at(-1)?.onload?.({ target: {} })
    })
    // It is told of in a turn of its own.
    await step(1)
  }
  const tile = (
    attachment: AttachmentRef,
    engine: React.ComponentProps<typeof AttachmentView>['engine'],
    onPicture?: (picture: LoadedChatPicture | undefined) => void
  ): React.ReactElement => (
    <AttachmentView
      attachment={attachment}
      engine={engine}
      files={files}
      side={130}
      onPicture={onPicture}
    />
  )
  const movie = async (): Promise<Uint8Array> => {
    log.push('movie')
    return new Uint8Array([9])
  }
  const opens = async (): Promise<Uint8Array> => {
    log.push('poster')
    return new Uint8Array([1])
  }
  const covers = (): number => {
    const over = find('chat-tile-backdrop')
    if (over == null) return 0
    return over.style.opacity === '' ? 1 : Number(over.style.opacity)
  }
  const discs = (): HTMLElement[] =>
    [...document.querySelectorAll<HTMLElement>('*')].filter(
      at => getComputedStyle(at).backgroundColor === 'rgba(0, 0, 0, 0.55)'
    )

  it('fades in under the mark, which stays, and asks for no movie', async () => {
    await render(tile(clip(), { openAttachment: movie, openPoster: opens }))
    await step(20)
    expect(log).deep.equals(['poster', 'write poster.jpg image/jpeg'])
    expect(covers(), 'until it is drawn').equals(1)
    const [disc] = discs()
    await loaded()
    const fading = await watch(covers, 300)
    expect(fading.some(at => at > 0 && at < 1)).equals(true)
    expect(fading).deep.equals([...fading].sort((a, b) => b - a))
    expect(find('chat-tile-backdrop'), 'gone for good').equals(undefined)
    expect(discs()).deep.equals([disc])
    // At rest it is plain: one picture more than a tile with none.
    const drawn = get('chat-video-poster').closest('[style*="opacity"]')
    expect(drawn).equals(null)
    expect(labelled('Open clip.mp4')).not.equals(null)
    await render(<></>)
    expect(log.at(-1)).equals('release ' + made)
  })

  it('leaves the grey tile with its mark where there is none, or none to be had', async () => {
    for (const [attachment, openPoster] of [
      [clip({}), opens],
      [clip(), undefined],
      [
        clip(),
        async () => {
          throw new Error('gone')
        }
      ]
    ] as const) {
      log.length = 0
      await render(
        <React.Fragment key={String(openPoster) + attachment.id}>
          {tile({ ...attachment }, { openAttachment: movie, openPoster })}
        </React.Fragment>
      )
      await step(20)
      expect(find('chat-video-poster')).equals(undefined)
      expect(covers()).equals(1)
      expect(discs()).has.length(1)
      expect(document.body.textContent).not.contains(
        lstrings.chat_attachment_failed
      )
      expect(log).not.includes('poster')
      await press(labelled('Open clip.mp4'))
      expect(log).includes('movie')
      await render(<></>)
    }
  })

  it('is asked for no longer once its tile has gone', async () => {
    let heard: AbortSignal | undefined
    const openPoster = async (
      _ref: unknown,
      signal?: AbortSignal
    ): Promise<Uint8Array> => {
      heard = signal
      return await new Promise(() => {})
    }
    await render(tile(clip(), { openAttachment: movie, openPoster }))
    expect(heard?.aborted).equals(false)
    await render(<></>)
    expect(heard?.aborted).equals(true)
  })

  it('is under a spinner on the mark’s disc, and under the grey for the words of a failure', async () => {
    let fail = (): void => {}
    const openAttachment = async (): Promise<Uint8Array> =>
      await new Promise((resolve, reject) => {
        fail = () => {
          reject(new Error('offline'))
        }
      })
    await render(tile(clip(), { openAttachment, openPoster: opens }))
    await step(20)
    await loaded()
    expect((await watch(covers, 300)).at(-1)).equals(0)
    await press(labelled('Open clip.mp4'))
    await watch(covers, 300)
    expect(discs()).has.length(1)
    expect(
      discs()[0].querySelector('[role="progressbar"]'),
      'a spinner that reads over any frame'
    ).not.equals(null)
    await act(async () => {
      fail()
    })
    const coming = await watch(covers, 300)
    expect(coming.some(at => at > 0 && at < 1)).equals(true)
    expect(coming.at(-1)).equals(1)
    expect(document.body.textContent).contains(lstrings.chat_attachment_failed)
    expect(find('chat-video-poster'), 'still under it').not.equals(undefined)
  })

  it('is asked for again when a new block list overtook it out of sight', async () => {
    let doubt: number | undefined = 1
    let hear = (): void => {}
    const hold = chatHold(
      {
        doubtOf: () => doubt,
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
    const answers: Array<{
      resolve: (bytes: Uint8Array) => void
      reject: (error: Error) => void
    }> = []
    const openPoster = async (): Promise<Uint8Array> =>
      await new Promise((resolve, reject) => {
        answers.push({ resolve, reject })
      })
    const attachment = clip()
    const engine = { openAttachment: movie, openPoster }
    const held = (from: number): React.ReactElement => (
      <HeldContent hold={hold} from={from} testID="piece">
        {tile(attachment, engine)}
      </HeldContent>
    )
    await render(held(1))
    expect(answers).has.length(1)
    await act(async () => {
      doubt = undefined
      hear()
    })
    await act(async () => {
      answers[0].reject(new Error('The list has changed'))
    })
    expect(answers, 'not while it is out of sight').has.length(1)
    doubt = 2
    await render(held(2))
    await act(async () => {
      hear()
    })
    expect(answers).has.length(2)
    await act(async () => {
      answers[1].resolve(new Uint8Array([1]))
    })
    await step(20)
    expect(find('chat-video-poster')).not.equals(undefined)
  })

  it('is drawn by the copy a menu lifts from the tile itself, which asks for nothing', async () => {
    const pictures = new Map<string, LoadedChatPicture>()
    const attachment = clip()
    await render(
      tile(
        attachment,
        { openAttachment: movie, openPoster: opens },
        picture => {
          if (picture != null) pictures.set(attachment.id, picture)
        }
      )
    )
    await step(20)
    expect(pictures.get(attachment.id)?.valid(), 'not drawn yet').equals(false)
    await loaded()
    const lifted = pictures.get(attachment.id)!
    expect([lifted.uri, lifted.valid()]).deep.equals([made, true])
    log.length = 0
    const copy = message({ attachments: [attachment] })
    await render(
      <MessageBubble
        message={copy}
        conversation={chat()}
        members={[]}
        engine={{ openAttachment: movie, openPoster: opens }}
        files={files}
        maxWidth={273}
        media={PHONE_ROOM}
        swipe={false}
        selected
        pictures={new Map([[attachment.id, { ...lifted, valid: () => true }]])}
        onLongPress={() => {}}
        onReply={() => {}}
        onToggleReaction={() => {}}
      />
    )
    expect(all('chat-bubble-' + copy.id)[0].querySelectorAll('img')).has.length(
      1
    )
    expect(discs()).has.length(1)
    expect(log.filter(line => !line.startsWith('release'))).deep.equals([])
  })

  it('is what a staged video’s tile shows, and a video without one shows nothing', async () => {
    const seen: Array<string | undefined> = []
    function Preview(props: { file: StagedFile }): null {
      seen.push(useDraftPreview(props.file, files))
      return null
    }
    const staged = (more: Partial<StagedFile>): StagedFile => ({
      stagedId: 'one',
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      bytes: new Uint8Array([9]),
      ...more
    })
    await render(<Preview file={staged({})} />)
    await step()
    expect(log).deep.equals([])
    await render(
      <Preview
        file={staged({
          stagedId: 'two',
          poster: {
            bytes: new Uint8Array([4]),
            contentType: 'image/jpeg',
            width: 2,
            height: 2
          }
        })}
      />
    )
    await step()
    expect(seen.at(-1)).equals(made)
    await render(<></>)
    await step()
    expect(log).deep.equals(['write poster.jpg image/jpeg', 'release ' + made])
  })
})
