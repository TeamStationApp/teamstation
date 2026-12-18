import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import {
  allByTestId,
  byLabel,
  byTestId,
  click,
  drawnAt,
  fadeOf,
  type MotionStage,
  motionStage,
  partWay,
  render,
  rerender,
  revealOf,
  revealsDrawn,
  settle,
  stands,
  unmount
} from '../../test/tessTestKit'
import {
  Composer,
  composerBottom,
  type ComposerHandle,
  type ComposerProps,
  editAroundLine,
  insertWords,
  STOP_GUARD_MS
} from './Composer'
import type { TessAttachmentRef, TessUpload } from './tessTypes'
import type { LevelSource } from './useTessMicrophone'

interface Sent {
  text: string
  attachments: TessAttachmentRef[]
  /** An edited queued message's place. */
  seq?: number
}

function field(): HTMLTextAreaElement {
  return byLabel('Ask Tess') as HTMLTextAreaElement
}

async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    )!.set!.call(field(), value)
    field().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

/**
 * The cursor put at `start` to `end`, as a click or the arrow keys put it:
 * the field reports it on the key's release.
 */
async function caret(start: number, end = start): Promise<void> {
  await act(async () => {
    field().focus()
    field().setSelectionRange(start, end)
    // A release of the mouse, which also ends any press an earlier test
    // left down, after which the field reports no selection.
    field().dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
  })
}

/** A microphone's loudness that a test plays by hand. */
function levels(): LevelSource & { play: (level: number) => void } {
  const listeners = new Set<(level: number) => void>()
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    play: level => {
      for (const listener of listeners) listener(level)
    }
  }
}

async function key(init: KeyboardEventInit): Promise<KeyboardEvent> {
  const event = new window.KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init
  })
  await act(async () => {
    field().dispatchEvent(event)
  })
  await settle()
  return event
}

function composer(overrides: Partial<ComposerProps> = {}): {
  sent: Sent[]
  uploads: TessUpload[]
  errors: string[]
  props: ComposerProps
} {
  const sent: Sent[] = []
  const uploads: TessUpload[] = []
  const errors: string[] = []
  const props: ComposerProps = {
    busy: false,
    onSend: async (text, attachments, options) => {
      sent.push({
        text,
        attachments,
        ...(options?.seq == null ? {} : { seq: options.seq })
      })
      return true
    },
    onUpload: async upload => {
      uploads.push(upload)
      return {
        id: `a${uploads.length}`,
        name: upload.name,
        kind: 'csv',
        described: false
      }
    },
    onError: message => errors.push(message),
    ...overrides
  }
  return { sent, uploads, errors, props }
}

async function attachCsv(name: string, type = 'text/csv'): Promise<void> {
  await dropCsvs([name], type)
}

/** Opens the panel and drops these CSV files on it at once. */
async function dropCsvs(names: string[], type = 'text/csv'): Promise<void> {
  await click(byLabel('Attach a file'))
  await act(async () => {
    const event = new window.Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        files: names.map(name => new window.File(['a,b\n'], name, { type }))
      }
    })
    byTestId('Tess drop zone')!.dispatchEvent(event)
  })
  await settle()
  await settle()
}

/**
 * Checks that the field, told to change height, is drawn at the old one, then
 * part of the way, and then at the new.
 */
async function easesTo(
  stage: MotionStage,
  from: number,
  to: number
): Promise<void> {
  const height = (): number => parseFloat(field().style.height)
  expect(height()).equals(from)
  await stage.advance(48)
  expect(height())
    .greaterThan(Math.min(from, to))
    .and.lessThan(Math.max(from, to))
  await stage.advance(300)
  expect(height()).equals(to)
}

function chipCount(): number {
  return document.body.querySelectorAll('[data-testid="Tess attachment"]')
    .length
}

const TOO_MANY =
  'A message to Tess takes at most 5 files. Send these first, or remove one.'

describe('Composer', function () {
  afterEach(async () => {
    await unmount()
  })

  it('leaves a margin of at least 1 rem under itself in a browser', function () {
    const theme = { rem: (size: number) => size * 16, spaceSmRem: 0.5 }
    const bottom = (inset: number): number =>
      composerBottom(
        theme as unknown as Parameters<typeof composerBottom>[0],
        inset
      )
    expect(bottom(0)).equals(16)
    // A browser reports no inset; one given is not added.
    expect(bottom(34)).equals(16)
  })

  it('sends on Enter and clears the field', async function () {
    const { sent, props } = composer()
    await render(<Composer {...props} />)
    await type('  Where are my team settings?  ')
    const enter = await key({ key: 'Enter' })
    expect(enter.defaultPrevented).equals(true)
    expect(sent).deep.equals([
      { text: 'Where are my team settings?', attachments: [] }
    ])
    expect(field().value).equals('')
  })

  it('leaves Shift+Enter to the field as a new line', async function () {
    const { sent, props } = composer()
    await render(<Composer {...props} />)
    await type('First line')
    const shifted = await key({ key: 'Enter', shiftKey: true })
    expect(shifted.defaultPrevented).equals(false)
    // The iOS field's native name is not the web's element id.
    expect(field().hasAttribute('id')).equals(false)
    await key({ key: 'Enter', isComposing: true })
    await key({ key: 'a' })
    expect(sent).deep.equals([])
    expect(field().value).equals('First line')
  })

  it('is one line, and grows with what it holds to six lines, then scrolls', async function () {
    const stage = await motionStage()
    try {
      const { props } = composer()
      await render(<Composer {...props} />)
      expect(field().getAttribute('rows')).equals('1')
      // jsdom lays nothing out: the field's content is as tall as this says,
      // its padding (24) and its lines (22 each).
      let lines = 1
      Object.defineProperty(field(), 'scrollHeight', {
        configurable: true,
        get: () => 24 + 22 * lines
      })
      await type('a')
      await stage.advance(300)
      expect(field().style.height).equals('48px')
      lines = 3
      await type('a\nb\nc')
      await easesTo(stage, 48, 92)
      // A scroll bar only for more than it grows to.
      expect(field().style.overflowY).equals('hidden')
      lines = 9
      await type('a\nb\nc\nd\ne\nf\ng\nh\ni')
      // Six lines, and it scrolls.
      await easesTo(stage, 92, 158)
      expect(field().style.overflowY).equals('auto')
      lines = 1
      await key({ key: 'Enter' })
      expect(field().value).equals('')
      await easesTo(stage, 158, 48)
    } finally {
      await unmount()
      stage.restore()
    }
  })

  it('measures its height again when its width changes, as the draft wraps anew', async function () {
    const stage = await motionStage()
    // What the browser would tell of the field's size, by hand; what else is
    // watched (`Reveal`) hears nothing.
    const observed: Array<(entries: unknown[]) => void> = []
    let disconnected = 0
    const realObserver = (globalThis as { ResizeObserver?: unknown })
      .ResizeObserver
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      private onField = false

      constructor(private readonly report: (entries: unknown[]) => void) {}

      observe(node: unknown): void {
        if (node !== field()) return
        this.onField = true
        observed.push(this.report)
      }

      unobserve(): void {}

      disconnect(): void {
        if (this.onField) disconnected += 1
      }
    }
    try {
      const { props } = composer()
      await render(<Composer {...props} />)
      let lines = 2
      Object.defineProperty(field(), 'scrollHeight', {
        configurable: true,
        get: () => 24 + 22 * lines
      })
      await type('a long draft that wraps')
      await easesTo(stage, 48, 70)
      expect(observed).length(1)
      const resized = async (width: number): Promise<void> => {
        await act(async () => {
          observed[0]([{ contentRect: { width } }])
        })
      }
      // Narrower, it wraps to four lines, with nothing else drawn again; the
      // same width again measures nothing new; and a report without an entry
      // is no width.
      lines = 4
      expect(
        await revealsDrawn(async () => {
          await resized(240)
        })
      ).length(0)
      await easesTo(stage, 70, 114)
      await resized(240)
      await act(async () => {
        observed[0]([])
      })
      lines = 1
      await resized(520)
      await easesTo(stage, 114, 48)
      await unmount()
      expect(disconnected).equals(1)
    } finally {
      stage.restore()
      ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver =
        realObserver
    }
  })

  it('has a small + with no border or fill, in the secondary text colour', async function () {
    const { props } = composer()
    await render(<Composer {...props} />)
    const plus = byLabel('Attach a file')
    const style = getComputedStyle(plus)
    expect([style.width, style.height]).deep.equals(['32px', '32px'])
    // jsdom leaves a property no style set empty.
    expect(['', '0px']).includes(style.borderTopWidth)
    expect(['', 'rgba(0, 0, 0, 0)']).includes(style.backgroundColor)
    expect(getComputedStyle(plus.firstElementChild!).color).equals(
      'rgb(92, 107, 85)'
    )
  })

  it('sends with the button only when there is something to send', async function () {
    const { sent, props } = composer()
    await render(<Composer {...props} />)
    const send = byLabel('Send')
    expect(send.getAttribute('aria-disabled')).equals('true')
    await click(send)
    await key({ key: 'Enter' })
    expect(sent).deep.equals([])
    await type('Hello')
    await click(byLabel('Send'))
    await settle()
    expect(sent).deep.equals([{ text: 'Hello', attachments: [] }])
  })

  it('sends while Tess answers, with the button or Enter, for the chat to queue', async function () {
    const { sent, props } = composer({ busy: true, onStop: () => undefined })
    await render(<Composer {...props} />)
    await type('Then the playoffs')
    const send = byLabel('Send')
    expect(send.getAttribute('aria-disabled')).not.equals('true')
    await click(send)
    await settle()
    expect(field().value).equals('')
    await type('And the roster')
    const enter = await key({ key: 'Enter' })
    expect(enter.defaultPrevented).equals(true)
    expect(sent).deep.equals([
      { text: 'Then the playoffs', attachments: [] },
      { text: 'And the roster', attachments: [] }
    ])
  })

  it('edits a queued message in place of the draft, and sends it back to its place', async function () {
    const handle = React.createRef<ComposerHandle>()
    const { sent, props } = composer({ busy: true })
    await render(<Composer {...props} handle={handle} />)
    await attachCsv('draft.csv')
    await type('An unsent draft')
    const files = [
      { id: 'a7', name: 'runs.csv', kind: 'csv' as const, described: false }
    ]
    await act(async () => {
      handle.current!.edit({ text: 'Queued words', attachments: files, seq: 4 })
    })
    // The draft, its file too, is gone.
    expect(field().value).equals('Queued words')
    expect(
      [
        ...document.body.querySelectorAll('[data-testid="Tess attachment"]')
      ].map(chip => chip.textContent)
    ).deep.equals(['attach_fileruns.csvclose'])
    await type('Queued words, edited')
    // The draft as it is now, for the chat to put back if another is edited.
    expect(handle.current!.draft()).deep.equals({
      text: 'Queued words, edited',
      attachments: files
    })
    await key({ key: 'Enter' })
    // The next send is a plain one.
    await type('Something new')
    await key({ key: 'Enter' })
    expect(sent).deep.equals([
      { text: 'Queued words, edited', attachments: files, seq: 4 },
      { text: 'Something new', attachments: [] }
    ])
  })

  it('keeps an edited message’s place when its send is given back', async function () {
    const handle = React.createRef<ComposerHandle>()
    let answer = false
    const seqs: Array<number | undefined> = []
    const { props } = composer({
      onSend: async (_text, _attachments, options) => {
        seqs.push(options?.seq)
        return answer
      }
    })
    await render(<Composer {...props} handle={handle} />)
    await act(async () => {
      handle.current!.edit({ text: 'Queued words', attachments: [], seq: 2 })
    })
    await key({ key: 'Enter' })
    expect(field().value).equals('Queued words')
    answer = true
    await key({ key: 'Enter' })
    expect(seqs).deep.equals([2, 2])
  })

  it('keeps a queued message being edited through an emptied field, and sends what is typed next at its place', async function () {
    const handle = React.createRef<ComposerHandle>()
    const { sent, props } = composer({ busy: true })
    await render(<Composer {...props} handle={handle} />)
    await act(async () => {
      handle.current!.edit({ text: 'Queued words', attachments: [], seq: 3 })
    })
    await type('')
    await type('Reworded')
    await key({ key: 'Enter' })
    // The next send is a plain one.
    await type('Something new')
    await key({ key: 'Enter' })
    expect(sent).deep.equals([
      { text: 'Reworded', attachments: [], seq: 3 },
      { text: 'Something new', attachments: [] }
    ])
  })

  it('is Stop only while Tess answers and the draft is empty, and Send once there is something', async function () {
    let stops = 0
    const { sent, props } = composer({
      busy: true,
      onStop: () => {
        stops += 1
      }
    })
    const labelled = (label: string): HTMLElement | null =>
      document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    await render(<Composer {...props} />)
    expect(labelled('Send')).equals(null)
    expect(labelled('Stop Tess')!.textContent).equals('stop')
    await click(byLabel('Stop Tess'))
    expect(stops).equals(1)
    // A letter typed: Send, which the chat queues.
    await type('A')
    expect(labelled('Stop Tess')).equals(null)
    expect(byLabel('Send').getAttribute('aria-disabled')).not.equals('true')
    expect(sent).deep.equals([])
    // Only white space is nothing to send.
    await type('  ')
    expect(labelled('Stop Tess')).not.equals(null)
    // A file is something to send.
    await type('')
    await attachCsv('runs.csv')
    expect(labelled('Stop Tess')).equals(null)
    expect(byLabel('Send').getAttribute('aria-disabled')).not.equals('true')
    // Free again, and empty: Send, disabled.
    await rerender(<Composer {...props} busy={false} />)
    await click(byLabel('Remove runs.csv'))
    expect(labelled('Stop Tess')).equals(null)
    expect(byLabel('Send').getAttribute('aria-disabled')).equals('true')
    // With no way to stop, it stays Send while she answers.
    await rerender(<Composer {...props} onStop={undefined} />)
    expect(labelled('Stop Tess')).equals(null)
    expect(stops).equals(1)
  })

  it('sends once and stops nothing on a double press of Send while Tess answers', async function () {
    let stops = 0
    const { sent, props } = composer({
      busy: true,
      onStop: () => {
        stops += 1
      }
    })
    const realNow = Date.now
    let now = 1000
    Date.now = () => now
    try {
      await render(<Composer {...props} />)
      await type('Then the playoffs')
      await click(byLabel('Send'))
      // The draft is empty: the second press lands on Stop, and is ignored.
      await click(byLabel('Stop Tess'))
      now += STOP_GUARD_MS - 1
      await click(byLabel('Stop Tess'))
      expect(sent).deep.equals([{ text: 'Then the playoffs', attachments: [] }])
      expect(stops).equals(0)
      // Pressed once the moment has passed, it stops her.
      now += 1
      await click(byLabel('Stop Tess'))
      expect(stops).equals(1)
    } finally {
      Date.now = realNow
    }
  })

  it('gives the draft and its files back when the send fails', async function () {
    const { props } = composer({ onSend: async () => false })
    await render(<Composer {...props} />)
    await attachCsv('runs.csv')
    await type('Chart these')
    await key({ key: 'Enter' })
    await settle()
    expect(field().value).equals('Chart these')
    expect(byTestId('Tess attachment')!.textContent).includes('runs.csv')
  })

  it('attaches through the panel, shows chips with remove buttons, and sends them', async function () {
    const { sent, uploads, props } = composer()
    await render(<Composer {...props} />)
    expect(byTestId('Tess attach panel')).equals(null)
    await attachCsv('runs.csv')
    await attachCsv('hits.csv')
    expect(uploads.map(upload => upload.name)).deep.equals([
      'runs.csv',
      'hits.csv'
    ])
    expect(byTestId('Tess attach panel')).equals(null)
    const chips = [
      ...document.body.querySelectorAll('[data-testid="Tess attachment"]')
    ].map(chip => chip.textContent)
    expect(chips).deep.equals([
      'attach_fileruns.csvclose',
      'attach_filehits.csvclose'
    ])
    await click(byLabel('Remove runs.csv'))
    await click(byLabel('Send'))
    await settle()
    expect(sent).deep.equals([
      {
        text: '',
        attachments: [
          { id: 'a2', name: 'hits.csv', kind: 'csv', described: false }
        ]
      }
    ])
    expect(byTestId('Tess attachment')).equals(null)
  })

  it('refuses a sixth file as it is taken, and + says so rather than open', async function () {
    const { sent, uploads, errors, props } = composer()
    await render(<Composer {...props} />)
    await dropCsvs(['1.csv', '2.csv', '3.csv', '4.csv', '5.csv', '6.csv'])
    expect(uploads.map(upload => upload.name)).deep.equals([
      '1.csv',
      '2.csv',
      '3.csv',
      '4.csv',
      '5.csv'
    ])
    expect(errors).deep.equals([TOO_MANY])
    expect(chipCount()).equals(5)
    await click(byLabel('Attach a file'))
    expect(byTestId('Tess attach panel')).equals(null)
    expect(errors).deep.equals([TOO_MANY, TOO_MANY])
    // One removed, there is room for one more.
    await click(byLabel('Remove 1.csv'))
    await attachCsv('7.csv')
    expect(chipCount()).equals(5)
    expect(errors.length).equals(2)
    await click(byLabel('Send'))
    await settle()
    expect(sent[0].attachments.map(attachment => attachment.name)).deep.equals([
      '2.csv',
      '3.csv',
      '4.csv',
      '5.csv',
      '7.csv'
    ])
  })

  it('holds a draft that came back with more files than a message takes, until one is removed', async function () {
    let fail: (sent: boolean) => void = () => undefined
    const { sent, errors, props } = composer({
      onSend: async (text, attachments) => {
        sent.push({ text, attachments })
        return await new Promise<boolean>(resolve => {
          fail = resolve
        })
      }
    })
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...props} handle={handle} />)
    await dropCsvs(['1.csv', '2.csv', '3.csv'])
    await click(byLabel('Send'))
    await settle()
    // More taken while the first three are out.
    await dropCsvs(['4.csv', '5.csv', '6.csv'])
    await act(async () => {
      fail(false)
    })
    await settle()
    expect(chipCount()).equals(6)
    expect(errors).deep.equals([TOO_MANY])
    expect(byLabel('Send').getAttribute('aria-disabled')).equals('true')
    // What is said waits in the field.
    await act(async () => {
      handle.current!.insertDictation('Chart them')
    })
    expect(sent.length).equals(1)
    expect(field().value).equals('Chart them')
    await click(byLabel('Remove 6.csv'))
    expect(byLabel('Send').getAttribute('aria-disabled')).not.equals('true')
  })

  it('toggles the panel with +, and shows nothing for a refused upload', async function () {
    const { props } = composer({ onUpload: async () => null })
    await render(<Composer {...props} />)
    await click(byLabel('Attach a file'))
    expect(byLabel('Attach a file').getAttribute('aria-expanded')).equals(
      'true'
    )
    await click(byLabel('Attach a file'))
    expect(byTestId('Tess attach panel')).equals(null)
    await attachCsv('runs.csv')
    expect(byTestId('Tess attachment')).equals(null)
  })

  it('waits for an upload before it sends', async function () {
    let finish: (attachment: TessAttachmentRef) => void = () => undefined
    const { props } = composer({
      onUpload: async () =>
        await new Promise<TessAttachmentRef>(resolve => {
          finish = resolve
        })
    })
    await render(<Composer {...props} />)
    await attachCsv('runs.csv')
    expect(document.body.textContent).includes('Attaching…')
    await type('Chart these')
    expect(byLabel('Send').getAttribute('aria-disabled')).equals('true')
    await act(async () => {
      finish({ id: 'a1', name: 'runs.csv', kind: 'csv', described: false })
    })
    await settle()
    expect(document.body.textContent).not.includes('Attaching…')
    expect(byLabel('Send').getAttribute('aria-disabled')).not.equals('true')
  })

  it('counts a dropped file as uploading while it is still being read, so Enter does not send without it', async function () {
    const { sent, uploads, errors, props } = composer()
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...props} handle={handle} />)
    await type('Chart these')
    let read: () => void = () => undefined
    const csv = new window.File(['a,b\n'], 'runs.csv', { type: 'text/csv' })
    csv.arrayBuffer = async () =>
      await new Promise<ArrayBuffer>(resolve => {
        read = () => {
          resolve(new Uint8Array(Buffer.from('a,b\n')).buffer)
        }
      })
    await click(byLabel('Attach a file'))
    await act(async () => {
      const event = new window.Event('drop', {
        bubbles: true,
        cancelable: true
      })
      Object.defineProperty(event, 'dataTransfer', { value: { files: [csv] } })
      byTestId('Tess drop zone')!.dispatchEvent(event)
    })
    // The panel has closed and the file is still being read.
    expect(byTestId('Tess attach panel')).equals(null)
    expect(uploads).deep.equals([])
    expect(document.body.textContent).includes('Attaching…')
    expect(byLabel('Send').getAttribute('aria-disabled')).equals('true')
    await key({ key: 'Enter' })
    await caret('Chart these'.length)
    await act(async () => {
      handle.current!.insertDictation('by game')
    })
    expect(sent).deep.equals([])
    expect(field().value).equals('Chart these by game')

    await act(async () => {
      read()
    })
    await settle()
    await settle()
    expect(uploads.map(upload => upload.name)).deep.equals(['runs.csv'])
    await key({ key: 'Enter' })
    expect(sent).deep.equals([
      {
        text: 'Chart these by game',
        attachments: [
          { id: 'a1', name: 'runs.csv', kind: 'csv', described: false }
        ]
      }
    ])
    expect(errors).deep.equals([])
  })

  it('says why a file could not be read, and lets the message go without it', async function () {
    const { sent, errors, props } = composer()
    await render(<Composer {...props} />)
    await type('Chart these')
    await attachCsv('scores.pdf', 'application/pdf')
    expect(errors).deep.equals([
      'Tess reads images, CSV, TSV, JSON, plain text and Markdown files.'
    ])
    expect(document.body.textContent).not.includes('Attaching…')
    await key({ key: 'Enter' })
    expect(sent).deep.equals([{ text: 'Chart these', attachments: [] }])
  })

  it('puts what was said at the cursor, a space from the words beside it, and sends nothing', async function () {
    const { sent, props } = composer()
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...props} handle={handle} />)
    // An empty field takes the words as they are.
    await act(async () => {
      handle.current!.insertDictation('  Hello world  ')
    })
    expect(field().value).equals('Hello world')
    expect(field().selectionStart).equals('Hello world'.length)
    // After "Hello": spaced both sides, the cursor after them.
    await caret('Hello'.length)
    await act(async () => {
      handle.current!.insertDictation('there')
    })
    expect(field().value).equals('Hello there world')
    expect([field().selectionStart, field().selectionEnd]).deep.equals([11, 11])
    // A selection is replaced.
    await caret('Hello '.length, 'Hello there'.length)
    await act(async () => {
      handle.current!.insertDictation('again')
    })
    expect(field().value).equals('Hello again world')
    // Nothing heard is nothing put in.
    await act(async () => {
      handle.current!.insertDictation(' ')
    })
    expect(field().value).equals('Hello again world')
    expect(sent).deep.equals([])
    await key({ key: 'Enter' })
    expect(sent).deep.equals([{ text: 'Hello again world', attachments: [] }])
  })

  it('puts what was said after a send given back at the end of its words, where the cursor shows', async function () {
    const { props } = composer({ onSend: async () => false })
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...props} handle={handle} />)
    await type('Plan the division')
    await key({ key: 'Enter' })
    await settle()
    expect(field().value).equals('Plan the division')
    expect([field().selectionStart, field().selectionEnd]).deep.equals([
      'Plan the division'.length,
      'Plan the division'.length
    ])
    await act(async () => {
      handle.current!.insertDictation('and the playoffs')
    })
    expect(field().value).equals('Plan the division and the playoffs')
  })

  it('spaces inserted words from a word either side, and not from closing punctuation', function () {
    const at = (
      start: number,
      end = start
    ): { start: number; end: number } => ({
      start,
      end
    })
    expect(insertWords('', at(0), 'Hi')).deep.equals({ text: 'Hi', caret: 2 })
    expect(insertWords('Hello', at(5), 'there')).deep.equals({
      text: 'Hello there',
      caret: 11
    })
    expect(insertWords('world', at(0), 'Hello')).deep.equals({
      text: 'Hello world',
      caret: 5
    })
    expect(insertWords('Hello world', at(6), 'big')).deep.equals({
      text: 'Hello big world',
      caret: 9
    })
    expect(insertWords('Hello world', at(5), 'there').text).equals(
      'Hello there world'
    )
    for (const mark of ['.', ',', '?', '!', ';', ':', ')', '’'])
      expect(insertWords(`Hello${mark}`, at(5), 'there').text).equals(
        `Hello there${mark}`
      )
    expect(insertWords('Hello\nworld', at(5), 'there').text).equals(
      'Hello there\nworld'
    )
    expect(insertWords('Hello (world)', at(6), 'big').text).equals(
      'Hello big (world)'
    )
    // A cursor past the end, or backwards, is held within the text.
    expect(insertWords('Hello', at(9), 'there').text).equals('Hello there')
    expect(insertWords('Hello', at(4, 2), 'p').text).equals('Hell p o')
  })

  it('adds an empty line for the waveform while recording with text, and takes it away after', async function () {
    const { sent, props } = composer()
    const handle = React.createRef<ComposerHandle>()
    const heard = levels()
    await render(<Composer {...props} handle={handle} />)
    await type('Hello world')
    await caret('Hello'.length)
    expect(byTestId('Tess waveform')).equals(null)
    await rerender(<Composer {...props} handle={handle} dictating={heard} />)
    // The field shows a line after the words for the waveform; the cursor
    // stays after "Hello".
    expect(field().value).equals('Hello world\n')
    expect(field().selectionStart).equals(5)
    const wave = byTestId('Tess waveform')!
    expect(field().parentElement!.contains(wave)).equals(true)
    const strip = getComputedStyle(revealOf(wave).parentElement!)
    expect([strip.position, strip.left]).deep.equals(['absolute', '80%'])
    // Typed while it records, the words are the draft's, the line is not.
    await type('Hello world!\n')
    expect(field().value).equals('Hello world!\n')
    await rerender(<Composer {...props} handle={handle} />)
    expect(field().value).equals('Hello world!')
    expect(byTestId('Tess waveform')).equals(null)
    // Its words go in where the cursor was, and the line has gone.
    await rerender(<Composer {...props} handle={handle} dictating={heard} />)
    await caret('Hello'.length)
    await act(async () => {
      heard.play(0.2)
    })
    await rerender(<Composer {...props} handle={handle} />)
    await act(async () => {
      handle.current!.insertDictation('there')
    })
    expect(field().value).equals('Hello there world!')
    expect(sent).deep.equals([])
    await key({ key: 'Enter' })
    expect(sent).deep.equals([{ text: 'Hello there world!', attachments: [] }])
  })

  it('tells the waveform’s line from the draft by where the edit is', function () {
    // Within the draft.
    expect(editAroundLine('Hello', 'Hallo\n')).deep.equals({
      text: 'Hallo',
      lineGone: false
    })
    expect(editAroundLine('Hello', 'Hello!\n')).deep.equals({
      text: 'Hello!',
      lineGone: false
    })
    // The line taken away: the draft's own newline stays.
    expect(editAroundLine('hello\n', 'hello\n')).deep.equals({
      text: 'hello\n',
      lineGone: true
    })
    expect(editAroundLine('Hello', '')).deep.equals({
      text: '',
      lineGone: true
    })
    // Typed on the line: the draft's, at its end, without the line's newline.
    expect(editAroundLine('hello\n', 'hello\n\nX')).deep.equals({
      text: 'hello\nX',
      lineGone: false,
      caret: 7
    })
    expect(editAroundLine('hello', 'hello\nX')).deep.equals({
      text: 'helloX',
      lineGone: false,
      caret: 6
    })
  })

  it('keeps the draft’s own newline when the waveform’s line is taken away, and sends none of the line', async function () {
    const { sent, props } = composer()
    const heard = levels()
    await render(<Composer {...props} />)
    await type('hello\n')
    await rerender(<Composer {...props} dictating={heard} />)
    expect(field().value).equals('hello\n\n')
    // Backspace on the line: it goes, and the draft keeps its newline.
    await type('hello\n')
    expect(field().value).equals('hello\n')
    await type('hello\nthere')
    expect(field().value).equals('hello\nthere')
    await key({ key: 'Enter' })
    expect(sent).deep.equals([{ text: 'hello\nthere', attachments: [] }])
    // Gone until the next recording; typed on its line then, the words are
    // the draft's and the line stays.
    await type('hello')
    expect(field().value).equals('hello')
    await rerender(<Composer {...props} />)
    await rerender(<Composer {...props} dictating={heard} />)
    expect(field().value).equals('hello\n')
    await type('hello\nX')
    expect(field().value).equals('helloX\n')
    expect(field().selectionStart).equals(6)
    await key({ key: 'Enter' })
    expect(sent.at(-1)).deep.equals({ text: 'helloX', attachments: [] })
  })

  it('records on the single line of an empty field, adding none', async function () {
    const { props } = composer()
    await render(<Composer {...props} dictating={levels()} />)
    expect(field().value).equals('')
    expect(byTestId('Tess waveform')).not.equals(null)
  })

  it('gives a failed draft back ahead of what was said since', async function () {
    let fail: (delivered: boolean) => void = () => undefined
    const { props } = composer({
      onSend: async () =>
        await new Promise<boolean>(resolve => {
          fail = resolve
        })
    })
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...props} handle={handle} />)
    await type('Add a game')
    await key({ key: 'Enter' })
    expect(field().value).equals('')
    await rerender(<Composer {...props} busy handle={handle} />)
    await act(async () => {
      handle.current!.insertDictation('on Saturday')
    })
    await act(async () => {
      fail(false)
    })
    await settle()
    expect(field().value).equals('Add a game on Saturday')
  })

  it('shows the error under the field, and the microphone right of Send, with text too', async function () {
    const { props } = composer()
    await render(
      <Composer
        {...props}
        error="Tess could not answer. Please try again."
        mic={<Text testID="mic">mic</Text>}
      />
    )
    expect(byTestId('Tess error')!.textContent).equals(
      'Tess could not answer. Please try again.'
    )
    const row = (): HTMLElement => byLabel('Send').parentElement!
    expect(row().lastElementChild!.contains(byTestId('mic'))).equals(true)
    await type('Hello')
    expect(row().lastElementChild!.contains(byTestId('mic'))).equals(true)
    expect(row().contains(field())).equals(true)
  })
})

describe('the error under the field, as it comes and goes', function () {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  const { props } = composer()
  const FAILED = 'Tess could not answer. Please try again.'
  const HEARD = 'Nothing was heard. Hold the microphone while you speak.'
  /** The box that eases, around the live region and the words on show. */
  const box = (): HTMLElement =>
    revealOf(byTestId('Tess error')!.closest('[aria-live]'))

  it('grows in and shrinks away with its words', async function () {
    stage = await motionStage()
    await render(<Composer {...props} />)
    await rerender(<Composer {...props} error={FAILED} />)
    await stage.advance(48)
    partWay(box())
    await stage.advance(300)
    stands(box())
    await rerender(<Composer {...props} />)
    await stage.advance(48)
    partWay(box())
    expect(byTestId('Tess error')!.textContent).equals(FAILED)
    await stage.advance(300)
    expect(byTestId('Tess error')).equals(null)
  })

  it('fades one error into the next, in the one live region', async function () {
    stage = await motionStage()
    await render(<Composer {...props} error={FAILED} />)
    const region = byTestId('Tess error')!.closest('[aria-live]')!
    expect(region.getAttribute('aria-live')).equals('polite')
    await rerender(<Composer {...props} error={HEARD} />)
    await stage.advance(16)
    expect(
      allByTestId('Tess error')
        .map(node => `${fadeOf(node)} ${node.textContent}`)
        .sort()
    ).deep.equals([`in ${HEARD}`, `out ${FAILED}`])
    expect(region.textContent).includes(HEARD)
    stands(box())
  })

  it('eases to the height of a longer error on a phone too, taking no touch beside it', async function () {
    let tall = 20
    stage = await motionStage({
      phone: true,
      layout: node =>
        node.querySelector('[data-testid="Tess error"]') == null
          ? undefined
          : { height: tall }
    })
    await render(<Composer {...props} error={FAILED} />)
    await stage.advance(300)
    expect(drawnAt(box()).height).equals(20)
    // The room around it lies over the foot of the row above.
    const through = [box().firstElementChild!, byTestId('Tess error')!]
    expect(
      through.map(node => getComputedStyle(node).pointerEvents)
    ).deep.equals(['none', 'auto'])
    // The box's own style is inline, where a browser has no `box-none`: as a
    // phone is given it.
    const given = Object.entries(box()).find(([name]) =>
      name.startsWith('__reactProps$')
    )![1] as { style: { pointerEvents?: string } }
    expect(given.style.pointerEvents).equals('box-none')
    tall = 60
    await rerender(<Composer {...props} error={HEARD} />)
    expect(drawnAt(box()).height).equals(20)
    await stage.advance(48)
    expect(drawnAt(box()).height).greaterThan(20).and.lessThan(60)
    await stage.advance(300)
    expect(drawnAt(box()).height).equals(60)
  })

  it('only fades with Reduce Motion on', async function () {
    stage = await motionStage({ reduced: true })
    await render(<Composer {...props} />)
    await rerender(<Composer {...props} error={FAILED} />)
    await stage.advance(16)
    expect(box().style.height).equals('')
    expect(fadeOf(byTestId('Tess error')!)).equals('in')
    await rerender(<Composer {...props} />)
    expect(fadeOf(byTestId('Tess error')!)).equals('out')
  })
})

describe('the field and its buttons, as they change', function () {
  let stage: MotionStage | undefined
  const proto = window.HTMLTextAreaElement.prototype

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
    Reflect.deleteProperty(proto, 'scrollHeight')
    Reflect.deleteProperty(proto, 'scrollTop')
  })

  /**
   * Lays every textarea out by the lines it holds, 22 each, and its padding,
   * and lets it scroll no further than their end, as a browser does.
   */
  const byLines = (): void => {
    const scrolled = new WeakMap<HTMLTextAreaElement, number>()
    Object.defineProperty(proto, 'scrollTop', {
      configurable: true,
      get(this: HTMLTextAreaElement) {
        const end = this.scrollHeight + 2 - parseFloat(this.style.height)
        const top = Math.min(scrolled.get(this) ?? 0, Math.max(0, end))
        scrolled.set(this, top)
        return top
      },
      set(this: HTMLTextAreaElement, top: number) {
        scrolled.set(this, Math.max(0, top))
      }
    })
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get(this: HTMLTextAreaElement) {
        return 24 + 22 * this.value.split('\n').length
      }
    })
  }
  const height = (): number => parseFloat(field().style.height)

  it('turns to each new height from where it is, however fast the lines come', async function () {
    stage = await motionStage()
    byLines()
    await render(<Composer {...composer().props} />)
    expect(height()).equals(48)
    const drawn: number[] = []
    for (const draft of ['a\nb', 'a\nb\nc', 'a\nb\nc\nd']) {
      const before = height()
      await type(draft)
      // Nothing jumps as a line comes.
      expect(height()).equals(before)
      await stage.advance(32)
      drawn.push(height())
    }
    expect(drawn).deep.equals([...drawn].sort((a, b) => a - b))
    expect(drawn[0]).greaterThan(48)
    // It keeps up: over two of the three lines are there 32 ms after the last.
    expect(drawn[2])
      .greaterThan(48 + 44)
      .and.lessThan(114)
    await stage.advance(300)
    expect(height()).equals(114)
    // Turned back on its way.
    await type('')
    await stage.advance(32)
    const back = height()
    expect(back).lessThan(114).and.greaterThan(48)
    await type('a\nb\nc')
    expect(height()).equals(back)
    await stage.advance(300)
    expect(height()).equals(92)
  })

  it('keeps the cursor in sight while the field grows to words put in from here', async function () {
    stage = await motionStage()
    byLines()
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...composer().props} handle={handle} />)
    await type('a')
    const areas = document.querySelectorAll('textarea').length
    await act(async () => {
      handle.current!.edit({ text: 'a\nb\nc\nd', attachments: [], seq: 1 })
    })
    // Still one line tall: the last, where the cursor is, is the one shown.
    expect(height()).equals(48)
    expect(field().scrollTop).equals(66)
    expect(document.querySelectorAll('textarea')).length(areas)
    await stage.advance(300)
    // Said after the first line: that line stays in sight, not the last.
    await caret(1)
    field().scrollTop = 0
    await act(async () => {
      handle.current!.insertDictation('and\nmore')
    })
    expect(field().value).equals('a and\nmore\nb\nc\nd')
    expect(field().scrollTop).equals(0)
    await stage.advance(300)
    expect(height()).equals(136)
  })

  /** A draft of this many lines, `a` to a line. */
  const draftOf = (lines: number): string =>
    Array.from({ length: lines }, () => 'a').join('\n')
  /**
   * Checks that the field, as tall as it is drawn now, shows the line that is
   * `line`th of what it holds, whole, and is scrolled no further than its end.
   */
  const shows = (line: number): void => {
    const bottom = 24 + 22 * line + 2
    const top = field().scrollTop
    expect(top + height(), `line ${line}, foot`).least(bottom)
    expect(top, `line ${line}, head`).most(bottom - 48)
  }

  for (const reduced of [false, true])
    it(`scrolls to words put in at the end of a draft of any length${reduced ? ' with Reduce Motion on' : ''}`, async function () {
      stage = await motionStage({ reduced })
      byLines()
      for (const lines of [1, 3, 5, 6, 8]) {
        const handle = React.createRef<ComposerHandle>()
        await render(<Composer {...composer().props} handle={handle} />)
        const draft = draftOf(lines)
        await type(draft)
        await stage.advance(300)
        // As a browser leaves it: typed to the end, which is in sight.
        const before = Math.max(0, 24 + 22 * lines + 2 - height())
        field().scrollTop = before
        await caret(draft.length)
        const stood = height()
        await act(async () => {
          handle.current!.insertDictation('one\ntwo\nthree\nfour')
        })
        expect(field().value).equals(`${draft} one\ntwo\nthree\nfour`)
        // In the frame that draws them, before the field has grown.
        if (!reduced) expect(height()).equals(stood)
        const end = 24 + 22 * (lines + 3) + 2
        expect(field().scrollTop, `${lines} lines`).equals(end - height())
        await stage.advance(300)
        expect(height()).equals(Math.min(158, end))
        shows(lines + 3)
        await unmount()
        document.body.replaceChildren()
      }
    })

  it('scrolls to the end of a queued message taken to edit in a field at its most', async function () {
    stage = await motionStage()
    byLines()
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...composer().props} handle={handle} />)
    await type(draftOf(6))
    await stage.advance(300)
    expect(height()).equals(158)
    const edit = async (lines: number): Promise<void> => {
      await act(async () => {
        handle.current!.edit({
          text: draftOf(lines),
          attachments: [],
          seq: lines
        })
      })
      expect(height()).equals(158)
    }
    for (const [lines, top] of [
      [9, 66],
      [12, 132],
      // Shorter, though as tall: its end is higher up.
      [7, 22]
    ]) {
      await edit(lines)
      expect(field().scrollTop).equals(top)
      shows(lines)
    }
    // One that fits is shown from its start.
    await edit(2)
    expect(field().scrollTop).equals(0)
    await stage.advance(300)
    expect(height()).equals(70)
  })

  it('leaves a full field where it is for words put in on a line in sight, and scrolls up to one above', async function () {
    stage = await motionStage()
    byLines()
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...composer().props} handle={handle} />)
    await type(draftOf(10))
    await stage.advance(300)
    const say = async (): Promise<void> => {
      await act(async () => {
        handle.current!.insertDictation('and')
      })
    }
    // Lines 3 to 8 in sight, and the cursor on the fifth.
    field().scrollTop = 44
    await caret(9)
    await say()
    expect(field().scrollTop).equals(44)
    // On the second, above what is shown: that line comes to the top.
    await caret(3)
    await say()
    expect(field().scrollTop).equals(22)
    shows(2)
  })

  it('takes its height at once with Reduce Motion on', async function () {
    stage = await motionStage({ reduced: true })
    byLines()
    await render(<Composer {...composer().props} />)
    await type('a\nb\nc')
    expect(height()).equals(92)
    await stage.advance(300)
    expect(height()).equals(92)
  })

  it('leaves a phone’s field to size itself', async function () {
    stage = await motionStage({ phone: true })
    byLines()
    await render(<Composer {...composer().props} />)
    await type('a\nb\nc')
    await stage.advance(300)
    expect(field().style.height).equals('')
  })

  const opacity = (node: HTMLElement): string => {
    const own = getComputedStyle(node).opacity
    return own === '' ? '1' : own
  }
  /** Send's one circle: it never fades into a copy of itself. */
  const circle = (): HTMLElement => {
    const drawn = allByTestId('Tess send')
    expect(drawn).length(1)
    expect(fadeOf(drawn[0])).equals(undefined)
    return drawn[0]
  }
  const dim = (): number => Number(opacity(circle()))
  /** The icons drawn, and how each fades, a fading copy's too. */
  const icons = (): string[] =>
    [...document.body.querySelectorAll('*')]
      .filter(
        node =>
          node.childElementCount === 0 &&
          ['send', 'stop'].includes(node.textContent ?? '')
      )
      .map(node => `${node.textContent} ${fadeOf(node)}`)
      .sort()

  it('eases Send between dimmed and ready, and from Stop to dimmed, in its one circle', async function () {
    stage = await motionStage()
    const eased = async (from: number, to: number): Promise<void> => {
      expect(dim()).equals(from)
      await stage!.advance(48)
      expect(dim())
        .greaterThan(Math.min(from, to))
        .and.lessThan(Math.max(from, to))
      await stage!.advance(200)
      expect(dim()).equals(to)
    }
    const { props } = composer({ onStop: () => undefined })
    await render(<Composer {...props} />)
    const button = byLabel('Send')
    const drawn = circle()
    expect(dim()).equals(0.4)
    await type('a')
    await eased(0.4, 1)
    await type('')
    await eased(1, 0.4)
    // The same icon all along: it fades with nothing.
    expect(icons()).deep.equals(['send undefined'])
    expect(byLabel('Send')).equals(button)
    expect(circle()).equals(drawn)
    await unmount()
    document.body.replaceChildren()
    await render(<Composer {...props} busy />)
    await rerender(<Composer {...props} />)
    await eased(1, 0.4)
    expect(icons()).deep.equals(['send in', 'stop out'])
  })

  it('keeps Send’s circle whole while Stop and Send trade places on it', async function () {
    stage = await motionStage()
    const { props } = composer({ busy: true, onStop: () => undefined })
    await render(<Composer {...props} />)
    const drawn = circle()
    const fill = getComputedStyle(drawn).backgroundColor
    const whole = async (): Promise<void> => {
      for (let ms = 0; ms <= 208; ms += 16) {
        expect(circle()).equals(drawn)
        expect(dim(), `${ms} ms`).equals(1)
        expect(getComputedStyle(drawn).backgroundColor).equals(fill)
        await stage!.advance(16)
      }
    }
    // The first letter typed while Tess answers, and that message queued.
    await type('A')
    await whole()
    expect(icons()).deep.equals(['send in', 'stop out'])
    await key({ key: 'Enter' })
    expect(byLabel('Stop Tess').contains(drawn)).equals(true)
    await whole()
    expect(icons()).includes('stop in').and.includes('send out')
  })

  it('fades the waveform in and out over the field', async function () {
    stage = await motionStage()
    const { props } = composer()
    await render(<Composer {...props} />)
    await rerender(<Composer {...props} dictating={levels()} />)
    await stage.advance(16)
    expect(fadeOf(byTestId('Tess waveform')!)).equals('in')
    await rerender(<Composer {...props} />)
    expect(allByTestId('Tess waveform').map(fadeOf)).deep.equals(['out'])
  })

  it('widens the microphone’s place from nothing as it fades in, and back', async function () {
    stage = await motionStage()
    const { props } = composer()
    const mic = <Text testID="mic">mic</Text>
    const place = (): HTMLElement => byTestId('Tess mic place')!
    const width = (): number => parseFloat(place().style.width)
    await render(<Composer {...props} />)
    expect(width()).equals(0)
    await rerender(<Composer {...props} mic={mic} />)
    expect(width()).equals(0)
    await stage.advance(48)
    expect(width()).greaterThan(0).and.lessThan(56)
    expect(fadeOf(byTestId('mic')!)).equals('in')
    await stage.advance(300)
    // The button and the row's gap before it, which it then stands clear of.
    expect(width()).equals(56)
    expect(place().style.overflowX).equals('visible')
    await rerender(<Composer {...props} />)
    await stage.advance(48)
    expect(width()).greaterThan(0).and.lessThan(56)
    expect(fadeOf(byTestId('mic')!)).equals('out')
    await stage.advance(300)
    expect(width()).equals(0)
    // One there as the composer opens stands.
    await unmount()
    document.body.replaceChildren()
    await render(<Composer {...props} mic={mic} />)
    expect(width()).equals(56)
    expect(fadeOf(byTestId('mic')!)).equals(undefined)
  })

  it('only fades the microphone in with Reduce Motion on', async function () {
    stage = await motionStage({ reduced: true })
    const { props } = composer()
    await render(<Composer {...props} />)
    await rerender(<Composer {...props} mic={<Text testID="mic">mic</Text>} />)
    await stage.advance(16)
    expect(byTestId('Tess mic place')!.style.width).equals('56px')
    expect(fadeOf(byTestId('mic')!)).equals('in')
  })

  it('only fades the microphone out with Reduce Motion on, in a place that goes after it', async function () {
    stage = await motionStage({ reduced: true })
    const { props } = composer()
    const mic = <Text testID="mic">mic</Text>
    const place = (): HTMLElement => byTestId('Tess mic place')!
    await render(<Composer {...props} mic={mic} />)
    await rerender(<Composer {...props} />)
    // The whole of its fade, 120 ms, is in a place that cuts none of it.
    for (let ms = 0; ms <= 112; ms += 16) {
      expect(place().style.width, `${ms} ms`).equals('56px')
      expect(place().style.overflowX).equals('visible')
      expect(fadeOf(byTestId('mic')!)).equals('out')
      await stage.advance(16)
    }
    await stage.advance(48)
    expect(place().style.width).equals('0px')
    // Back before its place has gone, it keeps it.
    await rerender(<Composer {...props} mic={mic} />)
    await stage.advance(16)
    await rerender(<Composer {...props} />)
    await stage.advance(48)
    await rerender(<Composer {...props} mic={mic} />)
    await stage.advance(300)
    expect(place().style.width).equals('56px')
  })
})

describe('the files, the panel and Send, as they change', function () {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  const file = (name: string): TessAttachmentRef => ({
    id: name,
    name,
    kind: 'csv',
    described: false
  })
  /** The composer, and a way to hold these files in its draft. */
  const holding = async (): Promise<(names: string[]) => Promise<void>> => {
    const handle = React.createRef<ComposerHandle>()
    await render(<Composer {...composer().props} handle={handle} />)
    return async names => {
      await act(async () => {
        handle.current!.edit({
          text: '',
          attachments: names.map(file),
          seq: 1
        })
      })
    }
  }
  /** The box that eases the files' whole row, around the row on show. */
  const files = (): HTMLElement =>
    revealOf(revealOf(byTestId('Tess attachment')))
  const panel = (): HTMLElement => revealOf(byTestId('Tess attach panel'))
  /** How each of an icon's drawings is fading, its fading copy's too. */
  const fades = (icon: string): Array<string | undefined> =>
    [...document.body.querySelectorAll('*')]
      .filter(node => node.childElementCount === 0 && node.textContent === icon)
      .map(fadeOf)

  it('grows the files in with the first and shrinks them away with the last, one row fading into the next between', async function () {
    stage = await motionStage()
    const hold = await holding()
    await hold(['runs.csv'])
    await stage.advance(48)
    partWay(files())
    await stage.advance(300)
    stands(files())
    await hold(['runs.csv', 'hits.csv'])
    await stage.advance(16)
    stands(files())
    expect(
      allByTestId('Tess attachment')
        .map(chip => `${chip.textContent} ${fadeOf(chip)}`)
        .sort()
    ).deep.equals([
      'attach_filehits.csvclose in',
      'attach_fileruns.csvclose in',
      'attach_fileruns.csvclose out'
    ])
    await hold([])
    await stage.advance(48)
    partWay(files())
    expect(files().style.pointerEvents).equals('none')
    await stage.advance(300)
    // Only the copy the fade between the two rows left, which a browser takes
    // away as it ends.
    expect(allByTestId('Tess attachment').map(fadeOf)).deep.equals(['out'])
  })

  it('grows the panel in from + and shrinks it away, taking no press as it goes', async function () {
    stage = await motionStage()
    await holding()
    await click(byLabel('Attach a file'))
    await stage.advance(48)
    partWay(panel())
    await stage.advance(300)
    stands(panel())
    await click(byLabel('Attach a file'))
    await stage.advance(48)
    partWay(panel())
    expect(panel().style.pointerEvents).equals('none')
    await stage.advance(300)
    expect(byTestId('Tess attach panel')).equals(null)
  })

  it('fades Stop into Send and back in the one button', async function () {
    stage = await motionStage()
    const { props } = composer({ busy: true, onStop: () => undefined })
    await render(<Composer {...props} />)
    const button = byLabel('Stop Tess')
    expect(fades('stop')).deep.equals([undefined])
    await type('A')
    await stage.advance(16)
    expect(byLabel('Send')).equals(button)
    expect(fades('send')).deep.equals(['in'])
    expect(fades('stop')).deep.equals(['out'])
    await type('')
    await stage.advance(16)
    expect(byLabel('Stop Tess')).equals(button)
    expect(fades('stop')).includes('in')
    expect(fades('send')).deep.equals(['out'])
  })

  it('only fades with Reduce Motion on', async function () {
    stage = await motionStage({ reduced: true })
    const hold = await holding()
    await hold(['runs.csv'])
    await click(byLabel('Attach a file'))
    await stage.advance(16)
    for (const box of [files(), panel()]) {
      expect(box.style.height).equals('')
      expect(fadeOf(box.firstElementChild!)).equals('in')
    }
    await hold([])
    await click(byLabel('Attach a file'))
    for (const id of ['Tess attachment', 'Tess attach panel'])
      expect(fadeOf(byTestId(id)!)).equals('out')
  })
})
