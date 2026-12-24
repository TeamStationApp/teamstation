import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  androidClosedCaptureGeometry,
  androidDismissReference,
  appBack,
  type Args,
  type Chat2Device,
  flattenPublicHierarchy,
  namesTab,
  type PublicNode,
  queryExactInput,
  queryExactTap,
  readAndroidComposerKeyboard,
  readUntilGone,
  tapImportedPhoto,
  tapSectionChip,
  tapSelectAll
} from './chat2Maestro'

interface Toolbar {
  taps: string[]
  device: Pick<Chat2Device, 'assertVisible' | 'tapOn'>
}

/** A device whose selection toolbar shows `shown` until More options opens `opened`. */
function toolbar(shown: string[], opened: string[] = []): Toolbar {
  let visible = shown
  const taps: string[] = []
  const missing = (): Error =>
    Object.assign(new Error('Element not visible'), { code: 'COMMAND_FAILED' })
  const label = (args: Args): string =>
    String(args.text).replace(/^\^/, '').replace(/\$$/, '')
  return {
    taps,
    device: {
      assertVisible: async (args: Args) => {
        if (!visible.includes(label(args))) throw missing()
        return {}
      },
      tapOn: async (args: Args) => {
        const name = label(args)
        if (!visible.includes(name)) throw missing()
        taps.push(name)
        if (name === 'More options') visible = opened
        return {}
      }
    }
  }
}

describe('Select all in an Android text field', function () {
  it('taps Select all where the selection toolbar shows it', async function () {
    const { device, taps } = toolbar(['Cut', 'Copy', 'Select all'])
    await tapSelectAll(device)
    expect(taps).to.deep.equal(['Select all'])
  })

  it('opens More options first where Select all sits behind it, as on a Galaxy', async function () {
    const { device, taps } = toolbar(
      ['Cut', 'Copy', 'Translate', 'More options'],
      ['Select all', 'Paste', 'Share']
    )
    await tapSelectAll(device)
    expect(taps).to.deep.equal(['More options', 'Select all'])
  })

  it('fails naming the missing action when the toolbar never offers it', async function () {
    const { device, taps } = toolbar(['Cut', 'Copy'])
    let failure: unknown
    try {
      await tapSelectAll(device, 50)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('Select all')
    expect(taps).to.deep.equal([])
  })

  it('fails in time when More options stays open but never offers Select all', async function () {
    const { device, taps } = toolbar(
      ['Cut', 'Copy', 'More options'],
      ['Paste', 'Share', 'More options']
    )
    let failure: unknown
    try {
      await tapSelectAll(device, 300)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('Select all')
    expect(taps).to.deep.equal(['More options'])
  })

  it('passes on a driver error that is not a missing element', async function () {
    const device = {
      assertVisible: async () => {
        throw Object.assign(new Error('session lost'), { code: 'DEVICE_ERROR' })
      },
      tapOn: async () => ({})
    }
    let failure: unknown
    try {
      await tapSelectAll(device)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('session lost')
  })
})

describe("the app's own Back", function () {
  const bounds = { x: 0, y: 100, width: 80, height: 60 }
  const systemBack: PublicNode = {
    id: 'com.android.systemui:id/back',
    text: 'Back',
    bounds: { x: 300, y: 2300, width: 100, height: 100 }
  }

  it("finds the app's Back beside the three-button navigation bar's", function () {
    const app: PublicNode = { text: 'Back', bounds }
    expect(appBack(flattenPublicHierarchy([systemBack, app]))).to.deep.include({
      text: 'Back',
      bounds
    })
  })

  it("finds nothing when only the system's Back is on screen, as at the app's root on a Galaxy", function () {
    expect(
      appBack(flattenPublicHierarchy([systemBack, { text: 'Chat', bounds }]))
    ).to.equal(undefined)
  })

  it('finds nothing on a gesture-navigation phone at the root', function () {
    expect(appBack([{ text: 'Chat', bounds }])).to.equal(undefined)
  })
})

describe("reading a Galaxy's screen", function () {
  it("leaves out the three-button navigation bar's buttons and keeps the status bar", function () {
    const nodes = flattenPublicHierarchy({
      type: 'Root',
      children: [
        { id: 'com.android.systemui:id/status_bar', type: 'FrameLayout' },
        { id: 'app-header-back', label: 'Back', type: 'Button' },
        {
          id: 'com.android.systemui:id/back',
          label: 'Back',
          type: 'ImageView'
        },
        {
          id: 'com.android.systemui:id/home',
          label: 'Home',
          type: 'ImageView'
        },
        {
          id: 'com.android.systemui:id/recent_apps',
          label: 'Recents',
          type: 'ImageView'
        }
      ]
    })
    expect(nodes.map(node => node.id)).to.deep.equal([
      undefined,
      'com.android.systemui:id/status_bar',
      'app-header-back'
    ])
  })
})

describe("an entity's section chips", function () {
  const screen = { x: 0, y: 0, width: 393, height: 852 }
  const tabBar: PublicNode[] = [
    { text: 'Videos', bounds: { x: 88, y: 773, width: 85, height: 54 } },
    { text: 'Schedule', bounds: { x: 152, y: 773, width: 89, height: 54 } }
  ]
  /** The chip row scrolled `left` points, as on an iPhone 15 at 393 wide. */
  const chipRow = (left: number): PublicNode[] =>
    [
      ['Videos', 16, 82],
      ['Schedule', 105, 100],
      ['Team', 212, 72],
      ['Stats', 291, 73],
      ['Chats', 372, 75]
    ].map(([text, x, width]) => ({
      text: String(text),
      bounds: { x: Number(x) - left, y: 241, width: Number(width), height: 48 }
    }))

  /** A device that shows `screens` in turn, the last one from then on. */
  function chips(screens: PublicNode[][]): {
    calls: string[]
    device: Parameters<typeof tapSectionChip>[0]
  } {
    const calls: string[] = []
    let shown = 0
    return {
      calls,
      device: {
        hierarchy: async () => {
          const nodes = screens[Math.min(shown, screens.length - 1)]
          shown++
          return [...nodes, { text: 'TeamStation', bounds: screen }]
        },
        swipe: async args => {
          calls.push(`swipe ${String(args.start)} ${String(args.end)}`)
          return {}
        },
        dragAndDrop: async args => {
          calls.push(`drag ${JSON.stringify(args)}`)
          return {}
        },
        tapOnPoint: async args => {
          calls.push(`tap ${String(args.point)}`)
          return {}
        }
      }
    }
  }

  it("waits for the entity's page to draw its chips, past the tab bar's Videos and Schedule", async function () {
    const { device, calls } = chips([
      tabBar,
      tabBar,
      [...chipRow(80), ...tabBar]
    ])
    await tapSectionChip(device, 'Chats', 2000)
    expect(calls).to.deep.equal(['tap 330,265'])
  })

  it('swipes the row at its own height until the chip is whole', async function () {
    const { device, calls } = chips([chipRow(0), chipRow(80)])
    await tapSectionChip(device, 'Chats', 2000)
    expect(calls).to.deep.equal(['swipe 80%,31% 20%,31%', 'tap 330,265'])
  })

  it("reads the screen's size from its largest node, past a Galaxy's navigation bar frame listed first", async function () {
    const navBar: PublicNode = {
      id: 'com.android.systemui:id/navigation_bar_frame',
      bounds: { x: 0, y: 760, width: 393, height: 92 }
    }
    const { device, calls } = chips([
      [navBar, ...chipRow(0)],
      [navBar, ...chipRow(80)]
    ])
    await tapSectionChip(device, 'Chats', 2000)
    expect(calls).to.deep.equal(['swipe 80%,31% 20%,31%', 'tap 330,265'])
  })

  it("places the swipe's height as a share of the whole device, below a largest frame that starts lower down", async function () {
    let left = 0
    const calls: string[] = []
    const frame = { x: 0, y: 100, width: 393, height: 752 }
    const device: Parameters<typeof tapSectionChip>[0] = {
      hierarchy: async () => [
        ...chipRow(left),
        { text: 'Content', bounds: frame }
      ],
      swipe: async args => {
        calls.push(`swipe ${String(args.start)} ${String(args.end)}`)
        left = 80
        return {}
      },
      dragAndDrop: async () => ({}),
      tapOnPoint: async args => {
        calls.push(`tap ${String(args.point)}`)
        return {}
      }
    }
    await tapSectionChip(device, 'Chats', 2000)
    // The row's middle, 265, of the 852-point device: maestro's percentages are the device's.
    expect(calls).to.deep.equal(['swipe 80%,31% 20%,31%', 'tap 330,265'])
  })

  it('drags the row at its own point where a swipe leaves it in place', async function () {
    let left = 0
    const calls: string[] = []
    const device: Parameters<typeof tapSectionChip>[0] = {
      hierarchy: async () => [
        ...chipRow(left),
        { text: 'TeamStation', bounds: screen }
      ],
      swipe: async () => {
        calls.push('swipe')
        return {}
      },
      dragAndDrop: async () => {
        calls.push('drag')
        left = 80
        return {}
      },
      tapOnPoint: async args => {
        calls.push(`tap ${String(args.point)}`)
        return {}
      }
    }
    await tapSectionChip(device, 'Chats', 2000)
    expect(calls).to.deep.equal(['swipe', 'drag', 'tap 330,265'])
  })

  it('fails when the page never draws its chips', async function () {
    const { device, calls } = chips([tabBar])
    let failure: unknown
    try {
      await tapSectionChip(device, 'Chats', 300)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('The section chips must be on screen')
    expect(calls).to.deep.equal([])
  })
})

describe('picking the imported photo on Android', function () {
  const screen = { x: 0, y: 0, width: 1080, height: 2340 }
  const tile: PublicNode = {
    text: 'Photo taken on Dec 5, 2026',
    bounds: { x: 0, y: 400, width: 260, height: 260 }
  }
  const pickerDone: PublicNode = {
    text: 'Done',
    bounds: { x: 900, y: 120, width: 150, height: 90 }
  }
  // A Galaxy's keyboard is up over the chat: its action key reads Done.
  const keyboardDone: PublicNode = {
    text: 'Done',
    bounds: { x: 916, y: 2048, width: 141, height: 116 }
  }
  const chat: PublicNode = { id: 'chat-composer', bounds: screen }

  /** A device whose screen is `before` until the first tap, then each of `after` in turn, the last from then on. */
  function picker(
    before: PublicNode[],
    after: PublicNode[][]
  ): { taps: string[]; device: Parameters<typeof tapImportedPhoto>[0] } {
    const taps: string[] = []
    let shown = -1
    return {
      taps,
      device: {
        hierarchy: async () => [
          { text: 'Root', bounds: screen },
          ...(shown < 0 ? before : after[Math.min(shown, after.length - 1)])
        ],
        tapOnPoint: async ({ point }) => {
          taps.push(point)
          shown++
          return {}
        }
      }
    }
  }

  it("leaves the chat's keyboard Done alone when the system picker returns at once", async function () {
    const { device, taps } = picker([tile], [[chat, keyboardDone]])
    await tapImportedPhoto(device, 'android', 1000)
    expect(taps).to.deep.equal(['130,530'])
  })

  it("taps the picker's own Done where it waits for one, as Google Photos does", async function () {
    const { device, taps } = picker([tile], [[tile, pickerDone], [chat]])
    await tapImportedPhoto(device, 'android', 1000)
    expect(taps).to.deep.equal(['130,530', '975,165'])
  })

  it("leaves the keyboard Done alone when the chat's own image bubble reads Photo", async function () {
    const bubble: PublicNode = {
      text: 'Photo, 2 MB',
      bounds: { x: 300, y: 1200, width: 600, height: 400 }
    }
    const { device, taps } = picker([tile], [[chat, bubble, keyboardDone]])
    await tapImportedPhoto(device, 'android', 1000)
    expect(taps).to.deep.equal(['130,530'])
  })

  it('taps Done once while the picker animates closed, its tiles still listed for a few reads', async function () {
    const taps: string[] = []
    let state: 'grid' | 'selected' | 'closing' | 'chat' = 'grid'
    let closingReads = 0
    const device: Parameters<typeof tapImportedPhoto>[0] = {
      hierarchy: async () => {
        if (state === 'closing' && ++closingReads > 3) state = 'chat'
        const shown =
          state === 'chat' ? [chat, keyboardDone] : [tile, pickerDone]
        return [{ text: 'Root', bounds: screen }, ...shown]
      },
      tapOnPoint: async ({ point }) => {
        taps.push(point)
        state = state === 'grid' ? 'selected' : 'closing'
        return {}
      }
    }
    await tapImportedPhoto(device, 'android', 5000)
    expect(taps).to.deep.equal(['130,530', '975,165'])
  })

  it('fails when the picker never closes', async function () {
    const { device } = picker([tile], [[tile]])
    let failure: unknown
    try {
      await tapImportedPhoto(device, 'android', 300)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('picker')
  })
})

describe("the Android navigation's tabs", function () {
  const viewport = { width: 1080, height: 2400 }
  const box = (x: number, y: number, width: number, height: number): Args => ({
    x,
    y,
    width,
    height
  })
  /** A closed, empty chat whose Chat tab reads `chat`. */
  const screen = (chat: string): Args => ({
    type: 'ScrollView',
    id: 'chat-message-history',
    bounds: box(0, 0, 1080, 2400),
    children: [
      {
        type: 'ViewGroup',
        id: 'chat-composer-band',
        bounds: box(0, 2000, 1080, 150),
        children: [
          {
            type: 'EditText',
            id: 'chat-composer',
            text: 'Message',
            bounds: box(150, 2020, 780, 110)
          },
          { type: 'Button', text: 'Attach', bounds: box(20, 2020, 110, 110) }
        ]
      },
      {
        type: 'ViewGroup',
        bounds: box(0, 2200, 1080, 200),
        children: ['Home', 'Videos', 'Schedule', 'Search', chat].map(
          (text, index) => ({
            type: 'View',
            text,
            selected: index === 4,
            bounds: box(index * 216, 2200, 216, 200)
          })
        )
      }
    ]
  })
  const closed = (chat: string): Args =>
    androidClosedCaptureGeometry(
      screen(chat),
      androidDismissReference(
        screen(chat),
        { state: 'already-closed', flags: {} },
        viewport,
        ''
      )
    )

  it('reads a tab by its name, or its name and what it says after it', function () {
    expect(namesTab('Chat', 'Chat')).to.equal(true)
    expect(namesTab('Chat, Unread', 'Chat')).to.equal(true)
    expect(namesTab('Chats', 'Chat')).to.equal(false)
    expect(namesTab('Chat,Unread', 'Chat')).to.equal(false)
    expect(namesTab('Unread, Chat', 'Chat')).to.equal(false)
    expect(namesTab(undefined, 'Chat')).to.equal(false)
  })

  it('finds the Chat tab while its unread dot shows', function () {
    for (const chat of ['Chat', 'Chat, Unread'])
      expect((closed(chat).navigation as Args[]).at(-1)).to.deep.equal({
        text: chat,
        bounds: box(864, 2200, 216, 200),
        selected: true
      })
  })

  it('does not take another word for the Chat tab', function () {
    expect(() => closed('Chats')).to.throw(
      'Unique actually visible navigation target required: Chat'
    )
  })
})

describe('reading the focused Android composer and its keyboard', function () {
  it("gives its geometry and the IME read's viewport", async function () {
    const viewport = { width: 1080, height: 2424 }
    const keyboard = { x: 0, y: 1466, width: 1080, height: 958 }
    const composer = { x: 170, y: 1321, width: 866, height: 111 }
    const band = { x: 42, y: 1165, width: 996, height: 280 }
    const tree = {
      type: 'ViewGroup',
      id: 'chat-composer-band',
      bounds: band,
      children: [
        {
          type: 'EditText',
          id: 'chat-composer',
          focused: true,
          bounds: composer
        }
      ]
    }
    const ui = {
      device: {
        assertVisible: async () => ({}),
        hierarchy: async () => tree
      },
      readAndroidIme: async () => ({ bounds: keyboard, viewport })
    } as unknown as Parameters<typeof readAndroidComposerKeyboard>[0]
    const read = await readAndroidComposerKeyboard(
      ui,
      AbortSignal.timeout(5000)
    )
    expect(read.geometry).deep.equals({ composer, band, keyboard })
    expect(read.viewport).deep.equals(viewport)
  })
})

describe('queryExact taps', function () {
  const failed = (): Error =>
    Object.assign(new Error('Element not found'), { code: 'COMMAND_FAILED' })

  it('taps a text the snapshot left out at its centre, in the point form', async function () {
    const taps: Args[] = []
    await queryExactTap(
      async () => {
        throw failed()
      },
      async () => ({
        element: {
          text: 'Send',
          bounds: { x: 10, y: 20, width: 41, height: 31 }
        }
      }),
      async args => {
        taps.push(args)
      },
      { text: '^Send$' }
    )
    expect(taps).deep.equals([{ point: '31,36' }])
  })

  it('taps a capped input field at its centre, in the point form, before typing', async function () {
    const calls: Args[] = []
    await queryExactInput(
      async args => {
        calls.push({ input: args })
      },
      async args => {
        if (args.timeout === 1) throw failed()
        return {
          element: {
            id: 'chat-composer',
            bounds: { x: 0, y: 700, width: 390, height: 45 }
          }
        }
      },
      async args => {
        calls.push(args)
      },
      { id: 'chat-composer', text: 'hi' }
    )
    expect(calls).deep.equals([{ point: '195,723' }, { input: { text: 'hi' } }])
  })
})

describe('words gone from the whole screen', function () {
  const history = { id: 'chat-message-history' }
  const asked = (
    text: string,
    timeout = 5000
  ): { text: string; screen: string; timeout: number } => ({
    text,
    screen: 'chat-message-history',
    timeout
  })
  /** Answers each read in turn, and the last one from then on. */
  const reads = (...screens: unknown[]): (() => Promise<unknown>) => {
    let at = 0
    return async () => screens[Math.min(at++, screens.length - 1)]
  }

  it('reads on while the words are on it, also inside a longer label', async function () {
    let count = 0
    const read = reads(
      [history, { text: 'A probe' }],
      [history, { text: 'Hugo S, A probe, 3:54 PM' }],
      [history, { text: 'Message deleted' }]
    )
    await readUntilGone(async () => {
      count += 1
      return await read()
    }, asked('A probe'))
    expect(count).equals(3)
  })

  it('takes no answer from a read without the screen', async function () {
    let count = 0
    const read = reads(undefined, [], [history])
    await readUntilGone(async () => {
      count += 1
      return await read()
    }, asked('A probe'))
    expect(count).equals(3)
  })

  it('finds words a tree writes escaped', async function () {
    const error = await readUntilGone(
      reads([history, { text: 'Say "hi"\nnow' }]),
      asked('Say "hi"\nnow', 1)
    ).catch((caught: unknown) => caught)
    expect(String(error)).contains('is still on the screen')
  })

  it('says which of the two it never saw', async function () {
    const stays = await readUntilGone(
      reads([history, { text: 'A probe' }]),
      asked('A probe', 1)
    ).catch((caught: unknown) => caught)
    expect(String(stays)).contains('A probe is still on the screen')
    const away = await readUntilGone(reads([]), asked('A probe', 1)).catch(
      (caught: unknown) => caught
    )
    expect(String(away)).contains('chat-message-history is not shown')
  })
})
