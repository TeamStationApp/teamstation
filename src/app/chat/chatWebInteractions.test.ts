import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  MAX_ATTACHMENT_SIZE,
  MAX_ATTACHMENTS,
  MAX_BODY
} from '../../common/chatContent'
import { attachmentProblem, sendAllowed } from './chatComposeModel'
import { pickFiles, readPicked } from './chatFiles'
import type { PickedFile } from './chatFileTypes'
import {
  bindAttachmentPaste,
  bindComposerKeys,
  bindPageTouches,
  bindUserScroll,
  bindViewerKeys,
  drawView,
  focusView,
  focusWithin,
  readDocumentActive,
  sizeComposerText,
  watchComposerWidth,
  watchReadDocumentActive
} from './chatWebInteractions'
import {
  bindAttachmentPaste as bindNativeAttachmentPaste,
  bindComposerKeys as bindNativeComposerKeys,
  bindMessageHover as bindNativeMessageHover,
  bindPageTouches as bindNativePageTouches,
  bindUserScroll as bindNativeUserScroll,
  bindViewerKeys as bindNativeViewerKeys,
  cancelUserScroll as cancelNativeUserScroll,
  drawView as drawNativeView,
  focusView as focusNativeView,
  focusWithin as focusNativeWithin,
  readDocumentActive as nativeReadDocumentActive,
  readMessageScrollPosition as readNativeMessageScrollPosition,
  watchReadDocumentActive as nativeWatchReadDocumentActive
} from './chatWebInteractions.native'

const originalPointer = Object.getOwnPropertyDescriptor(
  globalThis,
  'matchMedia'
)
let stop: (() => void) | undefined
function restoreWindow(): void {
  stop?.()
  stop = undefined
  if (originalPointer != null)
    Object.defineProperty(globalThis, 'matchMedia', originalPointer)
  else Reflect.deleteProperty(globalThis, 'matchMedia')
}

const prepared = (fileName = 'notes.pdf'): PickedFile => ({
  fileName,
  contentType: 'application/pdf',
  bytes: new Uint8Array([1])
})
function file(
  fileName: string,
  size: number,
  read: () => Promise<ArrayBuffer>
): File {
  const chosen = new File([], fileName, { type: 'application/pdf' })
  Object.defineProperty(chosen, 'size', { value: size })
  chosen.arrayBuffer = read
  return chosen
}

describe('chat document visibility read adapter', function () {
  afterEach(restoreWindow)
  it('uses intrinsic textarea sizing when supported and preserves the scroll position on older browsers', function () {
    const input = document.createElement('textarea')
    const original = Object.getOwnPropertyDescriptor(window, 'CSS')
    const properties: string[][] = []
    const set = input.style.setProperty.bind(input.style)
    input.style.setProperty = (name, value, priority) => {
      properties.push([name, value ?? ''])
      set(name, value, priority)
    }
    try {
      Object.defineProperty(window, 'CSS', {
        configurable: true,
        value: {
          supports: (name: string, value: string) =>
            name === 'field-sizing' && value === 'content'
        }
      })
      sizeComposerText(input)
      expect(properties).to.deep.include(['field-sizing', 'content'])
      Object.defineProperty(window, 'CSS', {
        configurable: true,
        value: undefined
      })
      Object.defineProperty(input, 'scrollHeight', { value: 96 })
      input.scrollTop = 12
      sizeComposerText(input)
      expect(input.style.height).equals('96px')
      expect(input.scrollTop).equals(12)
    } finally {
      if (original == null) Reflect.deleteProperty(window, 'CSS')
      else Object.defineProperty(window, 'CSS', original)
    }
  })

  it('remeasures an unchanged draft when it wraps on resize and stops after unmount', function () {
    const input = document.createElement('textarea')
    let contentHeight = 42
    Object.defineProperty(input, 'scrollHeight', { get: () => contentHeight })
    sizeComposerText(input)
    expect(input.style.height).equals('42px')
    const unbind = watchComposerWidth(input)
    try {
      contentHeight = 82
      window.dispatchEvent(new window.Event('resize'))
      expect(input.style.height).equals('82px')
      contentHeight = 42
      window.dispatchEvent(new window.Event('resize'))
      expect(input.style.height).equals('42px')
    } finally {
      unbind?.()
    }
    contentHeight = 82
    window.dispatchEvent(new window.Event('resize'))
    expect(input.style.height).equals('42px')
  })

  it('resizes for a narrower chat pane within the same window', function () {
    const globals = globalThis as { ResizeObserver?: unknown }
    const original = globals.ResizeObserver
    const input = document.createElement('textarea')
    let report: (entries: Array<{ contentRect: { width: number } }>) => void
    let disconnected = false
    let contentHeight = 42
    Object.defineProperty(input, 'scrollHeight', { get: () => contentHeight })
    globals.ResizeObserver = class {
      constructor(callback: typeof report) {
        report = callback
      }

      observe(target: HTMLElement): void {
        expect(target).equals(input)
      }

      disconnect(): void {
        disconnected = true
      }
    }
    let unbind: (() => void) | undefined
    try {
      unbind = watchComposerWidth(input)
      report!([{ contentRect: { width: 400 } }])
      expect(input.style.height).equals('42px')
      contentHeight = 82
      report!([{ contentRect: { width: 400 } }])
      expect(input.style.height).equals('42px')
      report!([{ contentRect: { width: 200 } }])
      expect(input.style.height).equals('82px')
    } finally {
      unbind?.()
      globals.ResizeObserver = original
    }
    expect(disconnected).equals(true)
  })

  it('reports current visibility changes and stops reporting after cleanup', function () {
    const original = Object.getOwnPropertyDescriptor(
      document,
      'visibilityState'
    )
    let visibility: 'visible' | 'hidden' = 'visible'
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility
    })
    const updates: boolean[] = []
    stop = watchReadDocumentActive(active => updates.push(active))
    try {
      expect(readDocumentActive()).equals(true)
      visibility = 'hidden'
      document.dispatchEvent(new window.Event('visibilitychange'))
      expect(readDocumentActive()).equals(false)
      visibility = 'visible'
      document.dispatchEvent(new window.Event('visibilitychange'))
      expect(updates).deep.equals([false, true])
      stop()
      stop = undefined
      visibility = 'hidden'
      document.dispatchEvent(new window.Event('visibilitychange'))
      expect(updates).deep.equals([false, true])
    } finally {
      if (original == null) Reflect.deleteProperty(document, 'visibilityState')
      else Object.defineProperty(document, 'visibilityState', original)
    }
  })

  it('reads no scroll position, stops no scroll and binds no hover in the native twin', function () {
    // A phone measures its rows against its own scroll viewport, and has no
    // pointer to hover with: the twin answers nothing and touches nothing.
    const host = document.createElement('div')
    let scrolled = 0
    host.addEventListener('scroll', () => {
      scrolled += 1
    })
    expect(readNativeMessageScrollPosition(host, new Map())).equals(undefined)
    cancelNativeUserScroll(host)
    const hovers: boolean[] = []
    const stop = bindNativeMessageHover(host, visible => hovers.push(visible))
    host.dispatchEvent(new window.Event('mouseenter'))
    stop()
    expect(hovers).deep.equals([])
    expect(scrolled).equals(0)
  })

  it('leaves native read visibility independent of a browser document and attaches no browser listener', function () {
    const original = Object.getOwnPropertyDescriptor(
      document,
      'visibilityState'
    )
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden'
    })
    const updates: boolean[] = []
    const nativeStop = nativeWatchReadDocumentActive(active =>
      updates.push(active)
    )
    try {
      expect(nativeReadDocumentActive()).equals(true)
      document.dispatchEvent(new window.Event('visibilitychange'))
      nativeStop()
      document.dispatchEvent(new window.Event('visibilitychange'))
      expect(updates).deep.equals([])
    } finally {
      if (original == null) Reflect.deleteProperty(document, 'visibilityState')
      else Object.defineProperty(document, 'visibilityState', original)
    }
  })

  it('does not treat a missing browser document as readable', function () {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'document')!
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: undefined
    })
    try {
      expect(readDocumentActive()).equals(false)
    } finally {
      Object.defineProperty(globalThis, 'document', original)
    }
  })
})

describe('chat desktop send eligibility', function () {
  afterEach(restoreWindow)
  const state = {
    enabled: true,
    sending: false,
    preparing: false,
    text: ' Draft body ',
    attachments: [] as PickedFile[]
  }
  it('requires a usable nonempty draft and applies sending, preparation and encrypted-content limits', function () {
    expect(sendAllowed(state)).equals(true)
    expect(sendAllowed({ ...state, text: ' \n ' })).equals(false)
    expect(
      sendAllowed({ ...state, text: '', attachments: [prepared()] })
    ).equals(true)
    for (const patch of [
      { enabled: false },
      { sending: true },
      { preparing: true }
    ])
      expect(sendAllowed({ ...state, ...patch })).equals(false)
    expect(sendAllowed({ ...state, text: 'a'.repeat(MAX_BODY) })).equals(true)
    expect(sendAllowed({ ...state, text: 'a'.repeat(MAX_BODY + 1) })).equals(
      false
    )
    expect(
      sendAllowed({
        ...state,
        attachments: Array.from({ length: MAX_ATTACHMENTS + 1 }, () =>
          prepared()
        )
      })
    ).equals(false)
    const bytes = Object.create(Uint8Array.prototype) as Uint8Array
    Object.defineProperty(bytes, 'length', { value: MAX_ATTACHMENT_SIZE + 1 })
    expect(
      sendAllowed({ ...state, attachments: [{ ...prepared(), bytes }] })
    ).equals(false)
  })

  it('validates aggregate capacity and the exact100MiB boundary by metadata', function () {
    expect(
      attachmentProblem([{ fileName: 'large.pdf', size: MAX_ATTACHMENT_SIZE }])
    ).equals(undefined)
    expect(
      attachmentProblem([
        { fileName: 'large.pdf', size: MAX_ATTACHMENT_SIZE + 1 }
      ])
    ).equals('large.pdf is too large: files can be at most 100 MB.')
    expect(
      attachmentProblem(
        [
          { fileName: 'first.pdf', size: 1 },
          { fileName: 'second.pdf', size: 1 }
        ],
        1
      )
    ).equals('A message can include up to 10 attachments.')
    expect(attachmentProblem([], 0)).equals(undefined)
  })
})

describe('chat desktop composer keyboard adapter', function () {
  afterEach(restoreWindow)
  function mount(fine = true): {
    input: HTMLTextAreaElement
    sends: () => number
  } {
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: fine })
    })
    const input = document.createElement('textarea')
    document.body.append(input)
    let sent = 0
    stop = bindComposerKeys(input, () => {
      sent += 1
    })
    return { input, sends: () => sent }
  }
  function key(
    input: HTMLElement,
    over: KeyboardEventInit = {}
  ): KeyboardEvent {
    const event = new window.KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...over
    })
    input.dispatchEvent(event)
    return event
  }

  it('sends once for desktop Enter and suppresses repeating the held key', function () {
    const { input, sends } = mount()
    expect(key(input).defaultPrevented).equals(true)
    expect(sends()).equals(1)
    expect(key(input, { repeat: true }).defaultPrevented).equals(true)
    expect(sends()).equals(1)
    expect(key(input, { key: 'a' }).defaultPrevented).equals(false)
    expect(key(input, { shiftKey: true }).defaultPrevented).equals(false)
    expect(sends()).equals(1)
    stop?.()
    expect(key(input).defaultPrevented).equals(false)
    expect(sends()).equals(1)
  })

  it('leaves tracked composition, isComposing and legacy229 confirmation to the IME', function () {
    const { input, sends } = mount()
    input.dispatchEvent(new window.Event('compositionstart'))
    expect(key(input).defaultPrevented).equals(false)
    input.dispatchEvent(new window.Event('compositionend'))
    expect(key(input, { isComposing: true }).defaultPrevented).equals(false)
    expect(key(input, { keyCode: 229 }).defaultPrevented).equals(false)
    expect(sends()).equals(0)
    key(input)
    expect(sends()).equals(1)
    stop?.()
    input.dispatchEvent(new window.Event('compositionstart'))
    input.dispatchEvent(new window.Event('compositionend'))
    expect(sends()).equals(1)
  })

  it('preserves a touch browser and the native keyboard, including when no DOM view exists', function () {
    const { input, sends } = mount(false)
    expect(key(input).defaultPrevented).equals(false)
    expect(sends()).equals(0)
    stop?.()
    stop = undefined
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: true })
    })
    let nativeSent = 0
    const nativeStop = bindNativeComposerKeys(input, () => {
      nativeSent += 1
    })
    expect(key(input).defaultPrevented).equals(false)
    nativeStop()
    expect(nativeSent).equals(0)
    expect(() => {
      bindComposerKeys(undefined, () => {})()
    }).not.throws()
  })
})

describe('chat desktop file preparation', function () {
  afterEach(restoreWindow)
  it('rejects excess count and existing-draft capacity before reading any bytes', async function () {
    let reads = 0
    const files = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, index) =>
      file(`notes-${index}.pdf`, 1, async () => {
        reads += 1
        return new Uint8Array([1]).buffer
      })
    )
    for (const [chosen, remaining] of [
      [files, MAX_ATTACHMENTS],
      [files.slice(0, 2), 1]
    ] as const) {
      let failure: unknown
      await readPicked(chosen, undefined, remaining).catch((error: unknown) => {
        failure = error
      })
      expect(String(failure)).contains('up to 10 attachments')
    }
    expect(reads).equals(0)
  })

  it('rejects an oversized selection before reading even its preceding valid file', async function () {
    let reads = 0
    const read = async (): Promise<ArrayBuffer> => {
      reads += 1
      return new Uint8Array([1]).buffer
    }
    let failure: unknown
    await readPicked([
      file('valid.pdf', 1, read),
      file('huge.pdf', MAX_ATTACHMENT_SIZE + 1, read)
    ]).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('huge.pdf is too large')
    expect(reads).equals(0)
    expect(
      await readPicked([file('boundary.pdf', MAX_ATTACHMENT_SIZE, read)])
    ).length(1)
    expect(reads).equals(1)
  })

  it('preserves original file order and fails without returning a partial result after a read error', async function () {
    const files = [
      file('first.pdf', 1, async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
        return new Uint8Array([1]).buffer
      }),
      file('second.pdf', 1, async () => new Uint8Array([2]).buffer)
    ]
    expect(
      (await readPicked(files)).map(chosen => [
        chosen.fileName,
        [...chosen.bytes]
      ])
    ).deep.equals([
      ['first.pdf', [1]],
      ['second.pdf', [2]]
    ])
    let failure: unknown
    await readPicked([
      files[0],
      file('unreadable.pdf', 1, async () => {
        throw new Error('Read unavailable')
      })
    ]).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('Read unavailable')
  })

  it('reads three files at a time, in their order, and none after it is stopped', async function () {
    const waiting: Array<() => void> = []
    let most = 0
    let now = 0
    const slow = (name: string): File =>
      file(name, 1, async () => {
        most = Math.max(most, ++now)
        await new Promise<void>(resolve => waiting.push(resolve))
        now -= 1
        return new Uint8Array([1]).buffer
      })
    const names = ['a', 'b', 'c', 'd', 'e'].map(name => `${name}.pdf`)
    const letGo = async (): Promise<void> => {
      // The last first: the order is the picker's all the same.
      for (const go of waiting.splice(0).reverse()) go()
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const read = readPicked(names.map(slow))
    await letGo()
    await letGo()
    await letGo()
    expect((await read).map(chosen => chosen.fileName)).deep.equals(names)
    expect(most).equals(3)
    const stop = new AbortController()
    const stopped = readPicked(names.map(slow), undefined, 10, stop.signal)
    const failed = stopped.then(
      () => undefined,
      (error: unknown) => error
    )
    stop.abort()
    await letGo()
    expect(await failed).not.equals(undefined)
    expect(waiting, 'no further file is read').deep.equals([])
  })

  it('lets a picker go that is stopped while it is open', async function () {
    const stop = new AbortController()
    const chosen = pickFiles('photos', 10, stop.signal)
    stop.abort()
    expect(await chosen).deep.equals([])
    expect(document.querySelector('input[type="file"]')).equals(null)
  })

  it('takes pasted files, but words where there are any', async function () {
    const field = document.createElement('textarea')
    document.body.append(field)
    const taken: string[][] = []
    const stop = bindAttachmentPaste(field, (work, asked) => {
      taken.push([asked?.name ?? ''])
      work(10, new AbortController().signal).then(
        files => {
          taken.push(files.map(chosen => chosen.fileName))
        },
        () => {}
      )
    })
    const paste = (files: File[], words = ''): boolean => {
      const event = new window.Event('paste', { cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: { files, getData: () => words }
      })
      field.dispatchEvent(event)
      return event.defaultPrevented
    }
    const pasted = (name: string): File =>
      file(name, 1, async () => new Uint8Array([1]).buffer)
    const photo = pasted('photo.pdf')
    expect(paste([], 'Bring water')).equals(false)
    expect(paste([photo], 'Monday\t5 pm')).equals(false)
    expect(taken).deep.equals([])
    expect(paste([photo])).equals(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(taken).deep.equals([['photo.pdf'], ['photo.pdf']])
    expect(paste([photo, pasted('b.pdf')], 'photo.pdf\r\nb.pdf')).equals(true)
    stop()
    expect(paste([photo])).equals(false)
    const nativeStop = bindNativeAttachmentPaste(field, () => {
      taken.push(['on a phone'])
    })
    expect(paste([photo]), 'a phone’s files come from its pickers').equals(
      false
    )
    nativeStop()
    expect(taken).not.deep.include(['on a phone'])
    field.remove()
    bindAttachmentPaste(undefined, () => {})()
  })

  it('applies the same remaining-count validation through the browser attachment picker and cleans up on cancel', async function () {
    let reads = 0
    const selected = [
      file('first.pdf', 1, async () => {
        reads += 1
        return new Uint8Array([1]).buffer
      }),
      file('second.pdf', 1, async () => {
        reads += 1
        return new Uint8Array([2]).buffer
      })
    ]
    const result = pickFiles('files', 1)
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: selected })
    input.dispatchEvent(new window.Event('change'))
    let failure: unknown
    await result.catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('up to 10 attachments')
    expect(reads).equals(0)
    expect(document.querySelector('input[type="file"]')).equals(null)
    const cancelled = pickFiles('files')
    document
      .querySelector('input[type="file"]')!
      .dispatchEvent(new window.Event('cancel'))
    expect(await cancelled).deep.equals([])
    expect(document.querySelector('input[type="file"]')).equals(null)
  })
})

describe('physical history motion before RNW throttling', function () {
  afterEach(restoreWindow)
  it('observes exact history X/Y changes without manufacturing read intent and ignores duplicate/child events', function () {
    const node = document.createElement('div')
    const child = document.createElement('div')
    node.append(child)
    document.body.append(node)
    let reads = 0
    const positions: number[] = []
    let motions = 0
    const stop = bindUserScroll(
      node,
      () => {
        reads += 1
      },
      top => positions.push(top),
      () => {
        motions += 1
      }
    )
    try {
      node.scrollTop = 700
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      node.scrollTop = 701
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      expect(motions).equals(2)
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      child.scrollTop = 10
      child.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      expect(motions).equals(2)
      node.scrollLeft = 1
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      expect(motions).equals(3)
      Object.defineProperty(node, 'scrollHeight', {
        configurable: true,
        value: 3000
      })
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      expect(motions, 'Content extent alone is not physical motion').equals(3)
      expect(reads).equals(0)
      expect(positions).deep.equals([])
    } finally {
      stop()
    }
    node.scrollTop = 702
    node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    expect(motions, 'Detached listener cannot cancel a later owner').equals(3)
    node.remove()
  })

  it('reports an uncertain raw coordinate conservatively and leaves native listeners untouched', function () {
    const node = document.createElement('div')
    document.body.append(node)
    let motions = 0
    const stop = bindUserScroll(
      node,
      () => {},
      undefined,
      () => {
        motions += 1
      }
    )
    try {
      Object.defineProperty(node, 'scrollLeft', {
        configurable: true,
        value: Number.NaN
      })
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      expect(motions).equals(1)
    } finally {
      stop()
    }
    const nativeStop = bindNativeUserScroll(
      node,
      () => {},
      undefined,
      () => {
        motions += 1
      }
    )
    node.scrollTop = 10
    node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    nativeStop()
    expect(motions).equals(1)
    expect(() => {
      bindUserScroll(
        undefined,
        () => {},
        undefined,
        () => {}
      )()
    }).not.throws()
    node.remove()
  })
})

describe('a full-screen photo or video in a browser', function () {
  let page: HTMLElement
  let done: string[] = []
  let unbind = (): void => {}
  const at = (name: string): HTMLElement =>
    page.querySelector<HTMLElement>(`#${name}`)!
  const press = (
    key: string,
    shiftKey = false,
    more: KeyboardEventInit = {}
  ): boolean =>
    document.activeElement!.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        ...more,
        key,
        shiftKey,
        bubbles: true,
        cancelable: true
      })
    )
  beforeEach(function () {
    done = []
    page = document.createElement('div')
    page.innerHTML = `
      <button id="behind">Behind</button>
      <div id="viewer">
        <div role="button" tabindex="0" id="back"></div>
        <div aria-hidden="true"><button id="hidden"></button></div>
        <video tabindex="0" id="player"></video>
        <div tabindex="0" id="words"><a href="#x" id="link">x</a></div>
        <div role="button" aria-disabled="true" tabindex="0" id="off"></div>
      </div>`
    document.body.append(page)
    unbind = bindViewerKeys(at('viewer'), {
      close: () => done.push('close'),
      page: by => done.push(String(by))
    })
    at('back').focus()
  })
  afterEach(function () {
    unbind()
    page.remove()
  })

  it('closes by Escape from anywhere in it', function () {
    for (const from of ['back', 'words', 'player']) {
      at(from).focus()
      expect(press('Escape')).equals(false)
    }
    expect(done).deep.equals(['close', 'close', 'close'])
    unbind()
    press('Escape')
    expect(done).has.length(3)
  })

  it('turns the page by Left and Right, but for the player, which seeks by them', function () {
    press('ArrowRight')
    press('ArrowLeft')
    at('player').focus()
    expect(press('ArrowRight'), 'left to the player').equals(true)
    expect(done).deep.equals(['1', '-1'])
  })

  it('leaves the browser its own Back and Forward', function () {
    for (const held of ['altKey', 'ctrlKey', 'metaKey'])
      for (const key of ['ArrowLeft', 'ArrowRight'])
        expect(press(key, false, { [held]: true }), held).equals(true)
    expect(done).deep.equals([])
    // Held, they change nothing of the others.
    expect(press('Escape', false, { altKey: true })).equals(false)
    expect(press('Tab', false, { altKey: true })).equals(false)
    expect(done).deep.equals(['close'])
  })

  it('keeps Tab going round its own stops', function () {
    const seen: string[] = []
    for (let i = 0; i < 5; i++) {
      press('Tab')
      seen.push(document.activeElement!.id)
    }
    expect(seen).deep.equals(['player', 'words', 'link', 'back', 'player'])
    press('Tab', true)
    press('Tab', true)
    expect(document.activeElement!.id).equals('link')
  })

  it('leaves every other key to what has the focus', function () {
    for (const key of [' ', 'Enter', 'ArrowUp', 'ArrowDown', 'Home', 'End'])
      expect(press(key), key).equals(true)
    expect(done).deep.equals([])
  })

  it('lets a finger turn the pages, none once a photo is enlarged, and two fingers never', function () {
    const rules = (): string =>
      [...document.head.querySelectorAll('style')]
        .map(node => node.textContent)
        .join('')
    const move = (fingers: number): boolean => {
      const event = new window.Event('touchmove', {
        bubbles: true,
        cancelable: true
      })
      Object.defineProperty(event, 'touches', { value: { length: fingers } })
      return at('back').dispatchEvent(event)
    }
    let stops = bindPageTouches(at('viewer'), false)
    expect(rules()).contains('touch-action: pan-x !important')
    expect(at('viewer').matches('[data-page-touches]')).equals(true)
    expect([move(1), move(2)]).deep.equals([true, false])
    stops()
    stops = bindPageTouches(at('viewer'), true)
    expect(rules()).contains('touch-action: none !important')
    expect(rules()).not.contains('pan-x !important')
    stops()
    expect(rules()).not.contains('data-page-touches')
    expect(move(2)).equals(true)
  })

  it('empties a tile and draws it again, and puts the focus in it', function () {
    drawView(at('viewer'), false)
    expect(at('viewer').style.opacity).equals('0')
    drawView(at('viewer'), true)
    expect(at('viewer').style.opacity).equals('')
    at('player').focus()
    expect(focusWithin(at('viewer'))).equals(true)
    expect(document.activeElement).equals(at('back'))
    focusView(at('player'))
    expect(document.activeElement).equals(at('player'))
    expect(focusWithin(undefined)).equals(false)
  })

  it('does nothing without a page, and on a phone only empties the tile', function () {
    bindViewerKeys(undefined, { close: () => {}, page: () => {} })()
    bindPageTouches(undefined, false)()
    drawView(undefined, false)
    focusView(undefined)
    bindNativeViewerKeys(undefined, { close: () => {}, page: () => {} })()
    bindNativePageTouches(undefined, false)()
    focusNativeView(undefined)
    expect(focusNativeWithin(undefined)).equals(false)
    const set: object[] = []
    drawNativeView(
      { setNativeProps: (props: object) => set.push(props) },
      false
    )
    drawNativeView({ setNativeProps: (props: object) => set.push(props) }, true)
    drawNativeView(null, true)
    expect(set).deep.equals([{ opacity: 0 }, { opacity: 1 }])
  })
})
