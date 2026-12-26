import { expect } from 'chai'
import React, { act } from 'react'
import { AppState } from 'react-native'

import { MAX_ATTACHMENTS } from '../../common/chatContent'
import { HttpError } from '../../common/errors'
import { lstrings, sprintf } from '../locales/strings'
import { trayItems } from './AttachmentTray'
import type { PickedFile, PrepareFiles, StagedFile } from './chatFileTypes'
import {
  all,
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
  reveal,
  step,
  unmount,
  VIEWPORT,
  watch
} from './chatMotion.test.helpers'
import { message } from './chatViews.test.helpers'
import { ChatDraftOwner, newChatWorkspaceState } from './chatWorkspaceModel'
import { Composer, type ComposerPicker, type ComposerProps } from './Composer'
import { UnconfirmedChatPost } from './engine/context'
import {
  placeStaged,
  type Preparation,
  type Preparations,
  usePreparations
} from './usePreparations'

const staged = (fileName: string, stagedId = fileName): StagedFile => ({
  stagedId,
  fileName,
  contentType: fileName.endsWith('.png')
    ? 'image/png'
    : fileName.endsWith('.mp4')
      ? 'video/mp4'
      : 'application/pdf',
  bytes: new Uint8Array(2048)
})
const picked = (fileName: string): PickedFile => staged(fileName)
const preparing = (over: Partial<Preparation> = {}): Preparation => ({
  id: 7,
  status: 'running',
  retry: () => {},
  cancel: () => {},
  ...over
})
const TILE = 'chat-attachment-chip'

function Drafting(props: Partial<ComposerProps>): React.ReactElement {
  const [picker, setPicker] = React.useState<ComposerPicker>()
  return (
    <Composer
      text=""
      onText={() => {}}
      enabled
      sending={false}
      context={undefined}
      onCancelContext={() => {}}
      attachments={[]}
      onRemoveAttachment={() => {}}
      sources={['photos', 'files']}
      onAttach={() => {}}
      onSend={() => {}}
      picker={picker}
      onPickerChange={setPicker}
      files={{
        bytesUri: async (_bytes, _type, name) => `blob:${name}`,
        releaseUri: async () => {}
      }}
      {...props}
    />
  )
}

describe('the tray of a draft', () => {
  motionPage()
  beforeEach(() => {
    // A finger, on a phone 390 points wide.
    put(globalThis, 'matchMedia', { value: () => ({ matches: false }) })
  })

  /** Reads what a horizontal list was told to scroll to. */
  function watchTray(): number[] {
    const asked: number[] = []
    put(window.HTMLElement.prototype, 'scroll', {
      value(this: HTMLElement, to: ScrollToOptions) {
        if (this.dataset.testid === 'chat-attachment-tray')
          asked.push(to.left ?? 0)
      }
    })
    return asked
  }
  /** The `layout` a view around this node is given. */
  function slideOf(node: HTMLElement): {
    build: () => (values: object) => { animations: object }
  } {
    interface Fiber {
      memoizedProps: Record<string, unknown> | null
      return: Fiber | null
    }
    const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))!
    let fiber: Fiber | null = (node as unknown as Record<string, Fiber>)[key]
    while (fiber != null && fiber.memoizedProps?.layout == null)
      fiber = fiber.return
    return fiber!.memoizedProps!.layout as ReturnType<typeof slideOf>
  }
  async function wide(node: HTMLElement, width: number): Promise<void> {
    await act(async () => {
      ;(
        node as HTMLElement & {
          __reactLayoutHandler?: (event: unknown) => void
        }
      ).__reactLayoutHandler!({
        nativeEvent: { layout: { x: 0, y: 0, width, height: 150 } }
      })
    })
  }
  async function scrolledTo(x: number): Promise<void> {
    const tray = get('chat-attachment-tray')
    await act(async () => {
      tray.scrollLeft = x
      tray.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    })
    await step(40)
  }

  it('holds photos, videos and documents in the order they were picked, and an add tile', async () => {
    await render(
      <Drafting
        attachments={[
          staged('field.png', '1:0'),
          staged('clip.mp4', '1:1'),
          staged('lineup.pdf', '2:0')
        ]}
      />
    )
    expect(
      all(TILE).map(tile => tile.lastElementChild?.textContent)
    ).deep.equals(['field.png', 'clip.mp4', 'lineup.pdf'])
    expect(all(TILE)[0].style.width).equals('130px')
    expect(all('chat-draft-photo')).has.length(1)
    expect(get('chat-add-tile').getAttribute('aria-label')).equals(
      lstrings.chat_add_attachment
    )
    expect(getComputedStyle(get('chat-add-tile')).borderTopWidth).equals('2px')
  })

  it('removes the one asked for, though another has its name', async () => {
    const removed: number[] = []
    await render(
      <Drafting
        attachments={[staged('same.pdf', '1:0'), staged('same.pdf', '1:1')]}
        onRemoveAttachment={index => removed.push(index)}
      />
    )
    await press(
      [
        ...document.querySelectorAll<HTMLElement>(
          `[aria-label="${sprintf(lstrings.chat_remove_attachment, 'same.pdf')}"]`
        )
      ][1]
    )
    expect(removed).deep.equals([1])
  })

  it('draws no tile again for a letter typed under them, and still does what its composer would', async () => {
    let draws = 0
    const one = staged('one.png', '1:0')
    Object.defineProperty(one, 'contentType', {
      get: () => {
        draws += 1
        return 'image/png'
      }
    })
    const attachments = [one]
    const files = {
      bytesUri: async () => 'blob:one',
      releaseUri: async () => {}
    }
    const removed: string[] = []
    const typed = async (text: string): Promise<void> => {
      await render(
        <Drafting
          text={text}
          attachments={attachments}
          files={files}
          onRemoveAttachment={index => removed.push(`${text} ${index}`)}
        />
      )
    }
    await typed('')
    await step(50)
    const before = draws
    for (const text of ['O', 'On', 'On my way']) await typed(text)
    expect(draws).equals(before)
    await press(labelled(sprintf(lstrings.chat_remove_attachment, 'one.png')))
    expect(removed, 'by the newest render').deep.equals(['On my way 0'])
  })

  it('has the first file of a pick take over the tile it was prepared in', async () => {
    await render(<Drafting preparations={[preparing()]} />)
    const tile = get('chat-preparing-tile')
    expect(tile.querySelector('[role="progressbar"]')).not.equals(null)
    const box = reveal(tile)
    await watch(() => undefined, 300)
    await render(
      <Drafting
        attachments={[staged('field.png', '7:0'), staged('lineup.pdf', '7:1')]}
      />
    )
    expect(get(TILE), 'the same view').equals(tile)
    expect(find('chat-preparing-tile')).equals(undefined)
    expect(all(TILE)).has.length(2)
    expect(box.isConnected, 'the tray stands').equals(true)
  })

  it('puts what is being prepared where its pick was made', () => {
    const items = trayItems(
      [staged('a.pdf', '1:0'), staged('c.pdf', '3:0')],
      [preparing({ id: 2 }), preparing({ id: 9 })]
    )
    expect(items.map(item => item.key)).deep.equals([
      '1:0',
      '2:0',
      '3:0',
      '9:0'
    ])
    expect(
      placeStaged([staged('a.pdf', '1:0'), staged('c.pdf', '3:0')], 2, [
        picked('b.pdf')
      ]).map(file => file.stagedId)
    ).deep.equals(['1:0', '2:0', '3:0'])
  })

  it('stops or puts away a preparation, and asks for a failed one again', async () => {
    const calls: string[] = []
    const one = {
      cancel: () => calls.push('cancel'),
      retry: () => calls.push('retry')
    }
    await render(<Drafting preparations={[preparing(one)]} />)
    await press(labelled(lstrings.chat_cancel_attachment))
    await render(
      <Drafting
        preparations={[
          preparing({ ...one, status: 'failed', name: 'field.png' })
        ]}
      />
    )
    await press(labelled(lstrings.common_retry))
    await press(labelled(sprintf(lstrings.chat_remove_attachment, 'field.png')))
    expect(calls).deep.equals(['cancel', 'retry', 'cancel'])
  })

  it('adds no more while a file is prepared or a message is sent', async () => {
    const file = staged('field.png', '1:0')
    const able = (): boolean =>
      get('chat-add-tile').getAttribute('aria-disabled') !== 'true'
    await render(<Drafting attachments={[file]} />)
    expect(able()).equals(true)
    await render(<Drafting attachments={[file]} preparations={[preparing()]} />)
    expect(able()).equals(false)
    await render(<Drafting attachments={[file]} sending />)
    expect(able()).equals(false)
    await render(
      <Drafting
        attachments={[file]}
        preparations={[preparing({ status: 'failed' })]}
      />
    )
    expect(able(), 'a failed one holds nothing up').equals(true)
    expect(
      get('chat-send').getAttribute('aria-disabled'),
      'nor Send'
    ).not.equals('true')
  })

  it('takes the add tile away at the tenth file, and brings it back at nine', async () => {
    const files = Array.from({ length: MAX_ATTACHMENTS }, (_, at) =>
      staged(`${at}.pdf`, `${at}:0`)
    )
    await render(<Drafting attachments={files.slice(1)} />)
    expect(find('chat-add-tile')).not.equals(undefined)
    await render(<Drafting attachments={files} />)
    await watch(() => undefined, 300)
    expect(find('chat-add-tile')).equals(undefined)
    await render(<Drafting attachments={files.slice(1)} />)
    expect(find('chat-add-tile')).not.equals(undefined)
  })

  it('opens the same menu over the add tile, and the phone’s panel', async () => {
    const asked: string[] = []
    await render(
      <Drafting
        attachments={[staged('field.png', '1:0')]}
        onAttach={source => asked.push(source)}
      />
    )
    const add = get('chat-add-tile')
    add.getBoundingClientRect = () => new window.DOMRect(134, 100, 130, 130)
    get(
      'chat-composer-field'
    ).parentElement!.parentElement!.getBoundingClientRect = () =>
      new window.DOMRect(0, 250, 358, 44)
    await press(add)
    const menu = get('chat-attachment-panel')
    expect([menu.style.left, menu.style.bottom]).deep.equals(['134px', '194px'])
    await press(labelled(lstrings.chat_photo_library))
    expect(asked).deep.equals(['photos'])
    await press(get('chat-attachment-toggle'))
    expect(
      get('chat-attachment-panel').style.left,
      'back over Attach'
    ).not.equals('134px')
    await press(get('chat-attachment-toggle'))
    platform('ios')
    let opened = 0
    await render(
      <Drafting
        attachments={[staged('field.png', '1:0')]}
        onOpenAttachments={() => {
          opened += 1
        }}
      />
    )
    await press(get('chat-add-tile'))
    expect(opened).equals(1)
  })

  it('turns Attach’s plus to a cross as its sources open, and back', async () => {
    await render(<Drafting />)
    const turned = (): number =>
      Number(
        /rotate\((-?[\d.]+)deg\)/.exec(
          get('chat-attachment-turn').style.transform
        )?.[1]
      )
    expect(turned()).equals(0)
    for (const to of [45, 0]) {
      await press(get('chat-attachment-toggle'))
      const seen = await watch(turned, 300)
      expect(
        seen.filter(at => at > 0 && at < 45).length,
        'on its way'
      ).greaterThan(2)
      expect(turned()).equals(to)
    }
  })

  it('lets nothing of the messages under it show through the add tile or a name', async () => {
    await render(
      <Drafting
        attachments={[staged('field.png', '1:0')]}
        preparations={[preparing()]}
      />
    )
    const fill = (node: Element): string =>
      getComputedStyle(node).backgroundColor
    const solid = fill(get('chat-add-tile'))
    expect(solid).match(/^rgb\(/)
    const line = get(TILE).lastElementChild!
    expect(line.textContent).equals('field.png')
    expect(fill(line)).equals(solid)
    // The line kept for a name not known yet is bare.
    const kept = get('chat-preparing-tile').lastElementChild!
    expect(fill(kept.firstElementChild!)).not.equals(solid)
  })

  it('brings an added tile into sight, and eases the end back to a shorter tray', async () => {
    const asked = watchTray()
    const files = ['a', 'b', 'c', 'd'].map((name, at) =>
      staged(`${name}.pdf`, `${at}:0`)
    )
    await render(<Drafting attachments={files.slice(0, 3)} />)
    const tray = get('chat-attachment-tray')
    await wide(get('chat-attachment-room'), 358)
    expect(asked, 'a restored draft stands at its start').deep.equals([])
    await render(<Drafting attachments={files} />)
    await watch(() => undefined, 350)
    expect(asked.length, 'a step a frame').greaterThan(3)
    expect(asked).deep.equals([...asked].sort((a, b) => a - b))
    expect(asked.at(-1)).equals(682 - 358)
    // Five tiles of 130 and four gaps of 8, seen to their end.
    await scrolledTo(682 - 358)
    asked.length = 0
    await render(<Drafting attachments={files.slice(0, 3)} />)
    const content = tray.firstElementChild as HTMLElement
    expect(content.style.minWidth, 'as wide as it was').equals('682px')
    await watch(() => undefined, 350)
    expect(asked.length).greaterThan(3)
    expect(asked).deep.equals([...asked].sort((a, b) => b - a))
    expect(asked.at(-1)).equals(544 - 358)
    await scrolledTo(544 - 358)
    expect(content.style.minWidth).equals('')
  })

  for (const os of ['android', 'ios'] as const)
    it(`eases the end back in step with the tiles that slide over, on ${os}`, async () => {
      platform(os)
      const asked = watchTray()
      const files = ['a', 'b', 'c', 'd'].map((name, at) =>
        staged(`${name}.pdf`, `${at}:0`)
      )
      const tray = (): HTMLElement => get('chat-attachment-tray')
      const content = (): string =>
        (tray().firstElementChild as HTMLElement).style.minWidth
      await render(<Drafting attachments={files} />)
      await wide(get('chat-attachment-room'), 358)
      await scrolledTo(682 - 358)
      asked.length = 0
      await render(<Drafting attachments={files.slice(0, 3)} />)
      expect(asked, 'nothing before the tiles are laid out').deep.equals([])
      expect(content()).equals('682px')
      // The phone begins each tile's slide itself: the add tile's, then as a
      // tile's that stands.
      const slide = slideOf(get('chat-add-tile')).build()
      const box = { OriginX: 0, OriginY: 0, Width: 130, Height: 130 }
      const places = Object.fromEntries(
        ['current', 'target'].flatMap(when =>
          Object.entries(box).map(([name, at]) => [when + name, at])
        )
      )
      await act(async () => {
        expect(Object.keys(slide(places).animations)).contains('originX')
        slide(places)
      })
      await watch(() => undefined, 350)
      expect(asked.length, 'a step a frame').greaterThan(3)
      expect(asked).deep.equals([...asked].sort((a, b) => b - a))
      expect(asked.at(-1)).equals(544 - 358)
      const steps = asked.length
      await scrolledTo(544 - 358)
      expect(content()).equals('')
      await watch(() => undefined, 100)
      expect(asked, 'once').lengthOf(steps)
    })

  it('joins tiles that slid over before it was told where to, as on Android', async () => {
    platform('android')
    const asked = watchTray()
    const files = ['a', 'b', 'c', 'd'].map((name, at) =>
      staged(`${name}.pdf`, `${at}:0`)
    )
    await render(<Drafting attachments={files} />)
    await wide(get('chat-attachment-room'), 358)
    await scrolledTo(682 - 358)
    asked.length = 0
    await act(async () => {
      slideOf(get('chat-add-tile')).build()({})
    })
    await step(60)
    await render(<Drafting attachments={files.slice(0, 3)} />)
    await watch(() => undefined, 350)
    expect(asked[0], 'most of the way, as the tiles are').lessThan(
      682 - 358 - 138 / 2
    )
    expect(asked).deep.equals([...asked].sort((a, b) => b - a))
    expect(asked.at(-1)).equals(544 - 358)
  })

  it('does not scroll for a removal that leaves the tray filled', async () => {
    const asked = watchTray()
    const files = ['a', 'b', 'c', 'd'].map((name, at) =>
      staged(`${name}.pdf`, `${at}:0`)
    )
    await render(<Drafting attachments={files} />)
    await wide(get('chat-attachment-room'), 358)
    await render(<Drafting attachments={files.slice(1)} />)
    expect(asked).deep.equals([])
  })

  for (const os of ['android', 'ios'] as const)
    it(`is no wider than its tiles on ${os}, once one that goes has gone`, async () => {
      platform(os)
      const files = ['a', 'b'].map((name, at) =>
        staged(`${name}.pdf`, `${at}:0`)
      )
      const width = (): string => get('chat-attachment-tray').style.width
      await render(<Drafting attachments={files.slice(1)} />)
      await wide(get('chat-attachment-room'), 358)
      // A tile of 130, a gap of 8 and the add tile.
      expect(width()).equals('268px')
      expect(
        getComputedStyle(get('chat-attachment-tray')).maxWidth,
        'nor than its room'
      ).equals('100%')
      await render(<Drafting attachments={files} />)
      expect(width()).equals('406px')
      await render(<Drafting attachments={files.slice(1)} />)
      expect(width(), 'the tiles still move').equals('406px')
      await watch(() => undefined, 400)
      expect(width()).equals('268px')
    })
})

describe('the preparations of a draft', () => {
  motionPage()

  interface Held {
    now: Preparations
    staged: StagedFile[]
    problems: string[]
    takes: boolean
    stillTakes: boolean
  }
  function Hook(props: { held: Held; id: string }): null {
    const { held } = props
    held.now = usePreparations({
      conversationId: props.id,
      staged: () => held.staged,
      takes: () => held.takes,
      stillTakes: () => held.stillTakes,
      onStaged: next => {
        held.staged = next
      },
      onProblem: message => {
        if (message != null) held.problems.push(message)
      }
    })
    return null
  }
  async function start(id = 'cnv_1'): Promise<Held> {
    const held = {
      staged: [],
      problems: [],
      takes: true,
      stillTakes: true
    } as unknown as Held
    await render(<Hook held={held} id={id} />)
    return held
  }
  /** Work that waits to be answered. */
  function waiting(): {
    work: Parameters<PrepareFiles>[0]
    answer: (files: PickedFile[]) => void
    refuse: (error: Error) => void
    signals: AbortSignal[]
  } {
    const signals: AbortSignal[] = []
    const held: Array<(files: PickedFile[]) => void> = []
    const refusals: Array<(error: Error) => void> = []
    return {
      signals,
      work: async (_remaining, signal) => {
        signals.push(signal)
        return await new Promise((resolve, reject) => {
          held.push(resolve)
          refusals.push(reject)
        })
      },
      answer: files => {
        held.at(-1)!(files)
      },
      refuse: error => {
        refusals.at(-1)!(error)
      }
    }
  }
  const settled = async (run: () => void): Promise<void> => {
    await act(async () => {
      run()
    })
    await step(20)
  }

  it('stops one, drops its late answer and begins the next at once', async () => {
    const held = await start()
    const slow = waiting()
    const next = waiting()
    await settled(() => {
      held.now.prepare(slow.work)
      held.now.prepare(next.work, { name: 'b.pdf' })
    })
    expect([slow.signals.length, next.signals.length]).deep.equals([1, 0])
    expect(held.now.running()).equals(true)
    await settled(() => {
      held.now.list[0].cancel()
    })
    expect(slow.signals[0].aborted).equals(true)
    expect(next.signals).has.length(1)
    expect(held.now.list.map(one => one.name)).deep.equals(['b.pdf'])
    await settled(() => {
      slow.answer([picked('a.pdf')])
      next.answer([picked('b.pdf')])
    })
    expect(held.staged.map(file => file.fileName)).deep.equals(['b.pdf'])
    expect(held.now.list).deep.equals([])
  })

  it('opens a second system picker only once the first is done', async () => {
    const held = await start()
    const first = waiting()
    const second = waiting()
    await settled(() => {
      held.now.prepare(first.work, { picker: true })
      held.now.prepare(second.work, { picker: true })
    })
    expect(second.signals).has.length(0)
    await settled(() => {
      held.now.list[0].cancel()
      held.now.prepare(second.work, { picker: true })
    })
    expect(second.signals).has.length(1)
  })

  it('keeps one that could not be read, and reads the same files again in its place', async () => {
    const held = await start()
    const read = waiting()
    await settled(() => {
      held.now.prepare(read.work, { name: 'a.pdf' })
    })
    await settled(() => {
      read.refuse(new Error('Read unavailable'))
    })
    const [failed] = held.now.list
    expect([failed.status, failed.name]).deep.equals(['failed', 'a.pdf'])
    expect([held.now.running(), held.problems]).deep.equals([false, []])
    held.staged = [staged('later.pdf', `${failed.id + 1}:0`)]
    await settled(() => {
      failed.retry()
    })
    expect(held.now.list.map(one => [one.id, one.status])).deep.equals([
      [failed.id, 'running']
    ])
    await settled(() => {
      read.answer([picked('a.pdf')])
    })
    expect(held.staged.map(file => file.fileName)).deep.equals([
      'a.pdf',
      'later.pdf'
    ])
  })

  it('says why it refuses, and leaves no tile for it', async () => {
    const held = await start()
    for (const said of [
      lstrings.chat_attachment_limit,
      lstrings.chat_camera_permission,
      lstrings.chat_camera_unavailable,
      sprintf(lstrings.chat_too_large, 'big.mov')
    ]) {
      const read = waiting()
      await settled(() => {
        held.now.prepare(read.work)
      })
      await settled(() => {
        read.refuse(new Error(said))
      })
      expect(held.problems.at(-1)).equals(said)
      expect(held.now.list).deep.equals([])
    }
    held.staged = Array.from({ length: 9 }, (_, at) =>
      staged(`${at}.pdf`, `${at}:0`)
    )
    const two = waiting()
    await settled(() => {
      held.now.prepare(two.work)
    })
    await settled(() => {
      two.answer([picked('a.pdf'), picked('b.pdf')])
    })
    expect(held.problems.at(-1)).equals(lstrings.chat_attachment_limit)
    expect(held.staged).has.length(9)
    held.takes = false
    await settled(() => {
      held.now.prepare(two.work)
    })
    expect(held.problems.at(-1)).equals(lstrings.chat_attachment_blocked)
    expect(held.now.list).deep.equals([])
  })

  it('says so when the draft takes none any more once the files are read', async () => {
    const held = await start()
    held.stillTakes = false
    for (const [files, problems] of [
      [[], []],
      [[picked('a.pdf')], [lstrings.chat_attachment_blocked]]
    ]) {
      const read = waiting()
      await settled(() => {
        held.now.prepare(read.work)
      })
      await settled(() => {
        read.answer(files as PickedFile[])
      })
      expect(held.problems).deep.equals(problems)
      expect(held.staged).deep.equals([])
      expect(held.now.list).deep.equals([])
    }
  })

  it('forgets them with a sent draft, and stops them with the conversation', async () => {
    const held = await start()
    const read = waiting()
    await settled(() => {
      held.now.prepare(read.work)
    })
    await settled(() => {
      read.refuse(new Error('Read unavailable'))
    })
    await settled(() => {
      held.now.sent()
    })
    expect(held.now.list).deep.equals([])
    await settled(() => {
      held.now.prepare(read.work)
    })
    await render(<Hook held={held} id="cnv_2" />)
    await step(20)
    expect(read.signals.at(-1)?.aborted).equals(true)
    expect(held.now.list).deep.equals([])
  })
})

describe('a conversation’s tray', () => {
  motionPage()

  it('takes Android’s follower the rest of the way once the photo picker has gone', async () => {
    const heard: Array<(state: string) => void> = []
    put(AppState, 'addEventListener', {
      value: (_type: string, listener: (state: string) => void) => {
        heard.push(listener)
        return { remove: () => heard.splice(heard.indexOf(listener), 1) }
      }
    })
    platform('android')
    const chat = conversation({ messages: posts(40) })
    await open(chat)
    const app = async (state: string): Promise<void> => {
      await act(async () => {
        for (const listener of [...heard]) listener(state)
      })
    }
    const short = (): number =>
      chat.history().scrollHeight - VIEWPORT - chat.history().scrollTop
    chat.history().scrollTop = chat.history().scrollHeight
    await step(50)
    expect(short()).equals(0)
    // The tray grew at the end behind the picker, and the list missed it.
    await app('background')
    chat.extent.more = 170
    expect(short()).equals(170)
    await app('active')
    await watch(() => undefined, 600)
    expect(short()).closeTo(0, 1)
    // A reader further up is left there.
    await chat.scrollTo(900)
    await app('background')
    chat.extent.more = 340
    await app('active')
    await watch(() => undefined, 600)
    expect(chat.history().scrollTop).equals(900)
    await unmount()
    expect(heard).deep.equals([])
  })

  it('lets a press beside its tiles through to the message it lies over', async () => {
    const chat = conversation({ messages: posts(3) })
    chat.props = {
      draft: { text: '', picked: [staged('a.pdf', '1:0')], scrollOffset: 0 }
    }
    await open(chat)
    const takes = (node: Element): boolean =>
      getComputedStyle(node).pointerEvents !== 'none'
    const tray = get('chat-attachment-tray')
    const band = get('chat-composer-band')
    const over: Element[] = [band]
    for (let node: Element = tray; node !== band; node = node.parentElement!)
      over.push(node)
    expect(
      over.filter(takes).map(node => node.outerHTML.slice(0, 120))
    ).deep.equals([])
    for (const node of [
      tray.firstElementChild!,
      get(TILE),
      get('chat-add-tile'),
      get('chat-composer-field')
    ])
      expect(takes(node), node.outerHTML.slice(0, 120)).equals(true)
  })

  it('refuses a file aloud when a lost post has made an edit of its draft meanwhile', async () => {
    const chat = conversation({ messages: posts(3) })
    chat.engine.sendText = async () => {
      throw new UnconfirmedChatPost(
        new HttpError('offline', 'Lost reply'),
        async () => {},
        'msg_lost'
      )
    }
    let answer: (files: PickedFile[]) => void = () => {}
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    owner.write('cnv_1', { text: 'At five', picked: [], scrollOffset: 0 })
    chat.props = {
      draftOwner: owner,
      draft: owner.draft('cnv_1'),
      files: {
        PICK_SOURCES: ['files'],
        pickFiles: async () =>
          await new Promise(resolve => {
            answer = resolve
          }),
        bytesUri: async () => 'blob:photo',
        releaseUri: async () => {},
        saveFile: async () => {}
      }
    }
    await open(chat)
    await press(get('chat-send'))
    await step(40)
    expect(owner.failed('cnv_1')).equals(true)
    const field = get('chat-composer-field')
    const input = (
      field.matches('textarea') ? field : field.querySelector('textarea')
    ) as HTMLTextAreaElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )!.set!.call(input, 'At six')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await press(labelled(lstrings.chat_attach))
    await press(labelled(lstrings.chat_file))
    await step(40)
    await chat.update({
      messages: [
        ...posts(3),
        message({ id: 'msg_lost', seq: 4, mine: true, body: 'At five' })
      ]
    })
    await step(40)
    expect(owner.draft('cnv_1').editing?.id).equals('msg_lost')
    await act(async () => {
      answer([picked('a.pdf')])
    })
    await step(40)
    expect(find(TILE)).equals(undefined)
    expect(document.body.textContent).contains(lstrings.chat_attachment_blocked)
    expect(owner.cancelEdit('cnv_1')).equals(true)
    expect(owner.draft('cnv_1')).deep.includes({ text: 'At six', picked: [] })
  })

  it('keeps a failed file while a message fails to send, and lets it go with a sent one', async () => {
    const chat = conversation({ messages: posts(3) })
    let fails = true
    chat.engine.attach = async () => {
      if (fails) throw new Error('offline')
      return undefined
    }
    let reads = 0
    chat.props = {
      draft: { text: '', picked: [staged('a.pdf', '1:0')], scrollOffset: 0 },
      files: {
        PICK_SOURCES: ['files'],
        pickFiles: async () => {
          reads += 1
          throw new Error('Read unavailable')
        },
        bytesUri: async () => 'blob:photo',
        releaseUri: async () => {},
        saveFile: async () => {}
      }
    }
    await open(chat)
    await press(labelled(lstrings.chat_attach))
    await press(labelled(lstrings.chat_file))
    await step(40)
    expect(get('chat-preparing-tile').textContent).contains(
      lstrings.chat_attachment_failed
    )
    await press(labelled(lstrings.common_retry))
    await step(40)
    expect(reads).equals(2)
    await press(get('chat-send'))
    await step(40)
    expect([all(TILE).length, all('chat-preparing-tile').length]).deep.equals([
      1, 1
    ])
    fails = false
    await press(get('chat-send'))
    await watch(() => undefined, 400)
    expect(find('chat-attachment-tray')).equals(undefined)
  })
})
