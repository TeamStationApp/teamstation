import { expect } from 'chai'

import { BlockedError } from '../../core/result'
import { chromeFirstRun } from '../chat/receivedPreviewFixtures'
import {
  type Bounds,
  bringOnScreen,
  buttonsInRaw,
  chosenLayout,
  type Clock,
  eachToolbarLayout,
  type LayoutNode,
  optionPlace,
  setToolbarLayout,
  type ToolbarLayout
} from './browserToolbarLayout'

const IOS = ['compact', 'bottom', 'top'] as const

describe('chosenLayout', () => {
  it('reads the selected Safari Tabs option', () => {
    const root: LayoutNode = {
      children: [
        { text: 'Compact', selected: false },
        { text: 'Bottom', selected: true },
        { text: 'Top' }
      ]
    }
    expect(chosenLayout(root, 'ios', [...IOS])).equals('bottom')
  })

  it('reads a checkmark under the option and an accessibility value', () => {
    const root: LayoutNode[] = [
      { text: 'Compact', children: [{ id: 'checkmark', value: '1' }] },
      { attributes: { label: 'Top', value: '0' } }
    ]
    expect(chosenLayout(root, 'ios', [...IOS])).equals('compact')
  })

  it('reads the radio button Chrome draws beside a label, and no picture', () => {
    const row = (text: string, checked: boolean): LayoutNode => ({
      type: 'RelativeLayout',
      children: [
        {
          type: 'RelativeLayout',
          children: [
            { type: 'RadioButton', checked },
            { type: 'TextView', text }
          ]
        }
      ]
    })
    const page = (top: boolean, bottom: boolean): LayoutNode => ({
      children: [
        // The picture reads as selected whichever layout is chosen.
        { type: 'ImageView', text: 'Address bar', selected: true },
        {
          type: 'RadioGroup',
          children: [row('Top', top), row('Bottom', bottom)]
        }
      ]
    })
    const read = (top: boolean, bottom: boolean): ToolbarLayout | undefined =>
      chosenLayout(page(top, bottom), 'android', ['top', 'bottom'])
    expect(read(true, false)).equals('top')
    expect(read(false, true)).equals('bottom')
    expect(read(false, false)).equals(undefined)
    expect(read(true, true)).equals(undefined)
  })

  it('takes no mark from a parent that holds both of Chrome’s options', () => {
    const root = {
      children: [
        { text: 'Top' },
        { text: 'Bottom' },
        { type: 'ImageView', selected: true }
      ]
    }
    expect(chosenLayout(root, 'android', ['top', 'bottom'])).equals(undefined)
  })

  it('reads Chrome’s checked address bar radio', () => {
    const root: LayoutNode = {
      children: [
        { attributes: { text: 'Top address bar', checked: 'false' } },
        { attributes: { text: 'Bottom address bar', checked: 'true' } }
      ]
    }
    expect(chosenLayout(root, 'android', ['top', 'bottom'])).equals('bottom')
  })

  it('reads nothing when none or several read as chosen', () => {
    expect(chosenLayout(undefined, 'ios', [...IOS])).equals(undefined)
    expect(
      chosenLayout(
        [
          { text: 'Compact', checked: true },
          { text: 'Top', checked: true }
        ],
        'ios',
        [...IOS]
      )
    ).equals(undefined)
    expect(
      chosenLayout([{ text: 'Topology', selected: true }], 'ios', [...IOS])
    ).equals(undefined)
  })
})

const at = (x: number, y: number, width: number, height: number): Bounds => ({
  x,
  y,
  width,
  height
})
const SCREEN = at(0, 0, 393, 852)

/** Settings’ floating search bar, as iOS 27 lists it: its toolbar is as large as the screen. */
const SEARCH_BAR: LayoutNode = {
  type: 'Toolbar',
  text: 'Toolbar',
  bounds: SCREEN,
  children: [
    {
      type: 'Other',
      bounds: at(0, 59, 393, 793),
      children: [
        {
          type: 'Other',
          bounds: at(0, 59, 0, 0),
          children: [
            {
              type: 'Other',
              bounds: at(28, 776, 337, 48),
              children: [
                {
                  type: 'SearchField',
                  text: 'Search',
                  bounds: at(28, 786, 337, 28)
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}

/** A Settings page as iOS 27 lists it: its own bar, its cells, its toolbar. */
const page = (
  title: string,
  cells: LayoutNode[],
  searchBar: boolean
): LayoutNode => ({
  type: 'Application',
  text: 'Settings',
  bounds: SCREEN,
  children: [
    {
      type: 'NavigationBar',
      id: title,
      bounds: at(0, 59, 393, 54),
      children: [
        { type: 'Button', text: 'Apps', bounds: at(16, 59, 44, 44) },
        { type: 'StaticText', text: title, bounds: at(173, 70, 47, 22) }
      ]
    },
    { type: 'Table', bounds: SCREEN, children: cells },
    ...(searchBar ? [SEARCH_BAR] : [])
  ]
})

const row = (text: string, y: number, height = 52): LayoutNode => ({
  type: 'Cell',
  bounds: at(16, y, 361, height),
  children: [
    {
      type: 'Button',
      id: `com.apple.settings.${text}`,
      text,
      bounds: at(16, y, 361, height)
    }
  ]
})

/** The account row of Settings’ first page, under every kind of node and id. */
const accountRow = (y: number): LayoutNode => {
  const bounds = at(16, y, 361, 40)
  return {
    type: 'Cell',
    id: 'com.apple.settings.primaryAppleAccount',
    text: 'Sam Sample, Apple Account',
    bounds,
    children: [
      {
        type: 'Button',
        id: 'com.apple.settings.primaryAppleAccount',
        text: 'Sam Sample, Apple Account',
        bounds
      },
      { type: 'Button', text: 'Sam Sample', bounds },
      { type: 'StaticText', id: 'Sam Sample', text: 'Sam Sample', bounds }
    ]
  }
}

/** The options as the phone lists them on screen, from the cell’s top. */
const OPTIONS: Array<[string, Bounds, Bounds]> = [
  ['Bottom', at(165, 15, 63, 138), at(171, 105, 51, 20)],
  ['Top', at(288, 15, 63, 138), at(306, 105, 26, 20)],
  ['Compact', at(42, 15, 64, 138), at(42, 105, 64, 20)]
]

/**
 * The picker’s cell. Off the screen, iOS lists its labels at y 113, where
 * they are not drawn.
 */
const picker = (y: number, trueLabels: boolean): LayoutNode => ({
  type: 'Cell',
  id: 'SEARCH_POSITION',
  bounds: at(16, y, 361, 168),
  children: OPTIONS.map(([text, button, label]) =>
    trueLabels
      ? {
          type: 'Button',
          text,
          bounds: { ...button, y: button.y + y },
          children: [
            { type: 'StaticText', text, bounds: { ...label, y: label.y + y } }
          ]
        }
      : { type: 'StaticText', text, bounds: at(0, 113, label.width, 19) }
  )
})

/** The picker’s buttons in the raw tree, as recorded with `chosen` chosen. */
const rawPicker = (...chosen: string[]): string =>
  OPTIONS.map(([word]) => {
    const on = chosen.includes(word)
    return `<XCUIElementTypeButton type="XCUIElementTypeButton" ${on ? 'value="1" ' : ''}name="${word}" label="${word}" enabled="true" visible="true" accessible="true" index="0" traits="${on ? 'Selected, ' : ''}Button">
<XCUIElementTypeStaticText type="XCUIElementTypeStaticText" value="${word}" name="${word}" label="${word}" traits="StaticText"/>
</XCUIElementTypeButton>`
  }).join('\n')

const WORDS: Record<ToolbarLayout, string> = {
  compact: 'Compact',
  bottom: 'Bottom',
  top: 'Top'
}

type Page = 'Settings' | 'Apps' | 'Safari'
/** Each page’s rows, by their place in the list, and how far it scrolls. */
const PAGES: Record<Page, { row: string; y: number; end: number }> = {
  Settings: { row: 'Apps', y: 1800, end: 1300 },
  Apps: { row: 'Safari', y: 2600, end: 2200 },
  Safari: { row: 'SEARCH_POSITION', y: 1037, end: 2200 }
}

/** An iPhone’s Settings, scrolled by swipes and moved by taps. */
class FakePhone {
  time = 0
  page: Page = 'Settings'
  scroll = 0
  chosen: ToolbarLayout
  /** What was asked of the phone, but for its reads. */
  calls: string[] = []
  /** The rows and options tapped. */
  taps: string[] = []
  /** Settings launches and option taps that fail, by their number from 1. */
  brokenVisits = new Set<number>()
  deafTaps = new Set<number>()
  deafRowTaps = 0
  /** Whether the raw tree marks nothing from the first option tap on. */
  marksLostAfterTap = false
  marks = true
  visits = 0
  optionTaps = 0
  /** Whether Settings’ first page has the account holder’s row. */
  account = false

  constructor(chosen: ToolbarLayout = 'compact') {
    this.chosen = chosen
  }

  clock: Clock = {
    now: () => this.time,
    pause: async ms => {
      this.time += ms
    }
  }

  async launchApp({ appId }: { appId: string }): Promise<void> {
    this.calls.push(`launch ${appId}`)
    if (appId !== 'com.apple.Preferences') return
    this.visits++
    if (this.brokenVisits.has(this.visits)) throw new Error('Settings is gone')
    this.page = 'Settings'
    this.scroll = 0
  }

  async setOrientation(turn: { orientation: string }): Promise<void> {
    this.calls.push(`turn ${turn.orientation}`)
  }

  async hierarchy(): Promise<LayoutNode> {
    this.time += 2000
    const { row: name, y } = PAGES[this.page]
    const top = y - this.scroll
    if (this.page !== 'Safari')
      return page(
        this.page,
        // A row far below is not listed at all.
        [
          ...(this.account && this.page === 'Settings'
            ? [accountRow(114 - this.scroll)]
            : []),
          row('General', 150 - this.scroll),
          ...(top < 1000 ? [row(name, top)] : [])
        ],
        true
      )
    return page(
      'Safari',
      [row('AutoFill', 709 - this.scroll), picker(top, top < 852)],
      false
    )
  }

  async hierarchyRaw(): Promise<Uint8Array> {
    this.time += 4000
    return Buffer.from(rawPicker(...(this.marks ? [WORDS[this.chosen]] : [])))
  }

  async screenshot(): Promise<Uint8Array> {
    return Buffer.from(`shows ${this.chosen}`)
  }

  async swipe({ start, end }: { start: string; end: string }): Promise<void> {
    this.time += 1000
    this.calls.push('swipe')
    const y = (point: string): number =>
      (parseFloat(point.split(',')[1]) / 100) * SCREEN.height
    this.scroll = Math.round(
      Math.min(
        PAGES[this.page].end,
        Math.max(0, this.scroll + y(start) - y(end))
      )
    )
  }

  async tapOn({ point }: { point: string }): Promise<void> {
    this.time += 1000
    this.calls.push(`tap ${point}`)
    const [x, y] = point.split(',').map(Number)
    const { row: name, y: listY } = PAGES[this.page]
    const top = listY - this.scroll
    if (this.page !== 'Safari') {
      expect(y).equals(top + 26)
      this.taps.push(name)
      if (this.deafRowTaps-- > 0) return
      this.page = name as Page
      this.scroll = 0
      return
    }
    const hit = OPTIONS.find(
      ([, button]) =>
        x >= button.x &&
        x <= button.x + button.width &&
        y >= top + button.y &&
        y <= top + button.y + button.height
    )
    if (hit == null) throw new Error(`nothing at ${point}`)
    this.taps.push(hit[0])
    this.optionTaps++
    if (this.marksLostAfterTap) this.marks = false
    if (this.deafTaps.has(this.optionTaps)) return
    this.chosen = hit[0].toLowerCase() as ToolbarLayout
  }
}

const failureOf = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work
  } catch (error) {
    return error as Error
  }
  throw new Error('nothing failed')
}

/** A phone that answers one tree per look, the last one from then on. */
const scripted = (
  ...trees: LayoutNode[]
): { swipes: string[]; m: any; clock: Clock } => {
  let time = 0
  let look = 0
  const swipes: string[] = []
  return {
    swipes,
    clock: {
      now: () => time,
      pause: async ms => {
        time += ms
      }
    },
    m: {
      hierarchy: async () => {
        time += 2000
        return trees[Math.min(look++, trees.length - 1)]
      },
      swipe: async ({ start, end }: { start: string; end: string }) => {
        swipes.push(
          parseFloat(start.slice(4)) > parseFloat(end.slice(4)) ? 'up' : 'down'
        )
      }
    }
  }
}

describe('bringOnScreen', () => {
  const find = async (
    name: string,
    ...trees: LayoutNode[]
  ): Promise<{ y: number; swipes: string[] }> => {
    const { m, clock, swipes } = scripted(...trees)
    const { place } = await bringOnScreen(
      m,
      name,
      listed =>
        listed.filter(({ node }) => node.text === name || node.id === name),
      60_000,
      clock
    )
    return { y: place.y, swipes }
  }
  const settings = (y: number, searchBar = true): LayoutNode =>
    page('Settings', [row('Apps', y)], searchBar)

  it('swipes past a picker that is listed but below the screen', async () => {
    const found = await find(
      'SEARCH_POSITION',
      page('Safari', [picker(1037, false)], false),
      page('Safari', [picker(476, true)], false)
    )
    expect(found).deep.equals({ y: 476, swipes: ['up'] })
  })

  it('takes a label listed outside its cell to be where the cell is', async () => {
    const found = await find(
      'Compact',
      page('Safari', [picker(1037, false)], false),
      page('Safari', [picker(476, true)], false)
    )
    expect(found).deep.equals({ y: 491, swipes: ['up'] })
  })

  it('brings on a row that is absent, below, above or cut off', async () => {
    const none = page('Settings', [row('General', 300)], true)
    for (const [first, swipe] of [
      [none, 'up'],
      [settings(900), 'up'],
      [settings(730), 'up'],
      [settings(90), 'down'],
      [settings(-200), 'down']
    ] as const)
      expect(await find('Apps', first, settings(400))).deep.equals({
        y: 400,
        swipes: [swipe]
      })
  })

  it('brings back a row that a swipe took too far', async () => {
    const found = await find('Apps', settings(900), settings(20), settings(340))
    expect(found).deep.equals({ y: 340, swipes: ['up', 'down'] })
  })

  it('does not count a row under the floating search bar', async () => {
    const found = await find('Apps', settings(760), settings(430))
    expect(found).deep.equals({ y: 430, swipes: ['up'] })
    expect(await find('Apps', settings(724))).deep.equals({
      y: 724,
      swipes: []
    })
  })

  it('takes the foot of the screen where no bar floats over the list', async () => {
    const found = await find('Apps', settings(760, false))
    expect(found).deep.equals({ y: 760, swipes: [] })
  })

  it('reads a bar with no part of its own by its search field', async () => {
    const tree = settings(760, false)
    tree.children?.push({
      type: 'Toolbar',
      bounds: SCREEN,
      children: [{ type: 'SearchField', bounds: at(28, 786, 337, 28) }]
    })
    const found = await find('Apps', tree, settings(400))
    expect(found).deep.equals({ y: 400, swipes: ['up'] })
  })

  it('looks again while the list still moves', async () => {
    const found = await find(
      'Apps',
      settings(600),
      settings(520),
      settings(500),
      settings(500)
    )
    expect(found).deep.equals({ y: 500, swipes: [] })
  })

  it('waits for a screen to be listed', async () => {
    const found = await find('Apps', {}, settings(400))
    expect(found).deep.equals({ y: 400, swipes: [] })
  })

  it('finds a row of a page whose rows come after several looks', async () => {
    const loading = page('Settings', [], true)
    const found = await find('Apps', ...Array(5).fill(loading), settings(400))
    expect(found).deep.equals({ y: 400, swipes: [] })
  })

  it('fails at its budget, without a swipe, when no row ever comes', async () => {
    const { m, clock, swipes } = scripted(page('Apps', [], true))
    const error = await failureOf(
      bringOnScreen(m, 'the Safari row', () => [], 10_000, clock)
    )
    expect(error.message).equals(
      'the Safari row was not on screen and at rest within 10 s and 0 swipes, showing no label'
    )
    expect(swipes).deep.equals([])
  })

  it('fails at the end of the list, naming what it shows', async () => {
    const { m, clock, swipes } = scripted(
      page('Settings', [row('General', 300), row('Hidden', 900)], true)
    )
    const error = await failureOf(
      bringOnScreen(m, 'the Apps row', () => [], 60_000, clock)
    )
    expect(error.message).equals(
      'the Apps row is not in the list: it ended after 2 swipes, showing General'
    )
    expect(swipes).deep.equals(['up', 'up'])
  })

  it('fails at its budget, naming what is on screen', async () => {
    const { m, clock } = scripted(
      ...Array.from({ length: 9 }, (_, i) =>
        page('Settings', [row(`Row ${i}`, 300 + i)], true)
      )
    )
    const error = await failureOf(
      bringOnScreen(m, 'the Apps row', () => [], 10_000, clock)
    )
    expect(error.message).equals(
      'the Apps row was not on screen and at rest within 10 s and 5 swipes, showing Row 4'
    )
  })

  it('names no account holder and no network on Settings’ first page', async () => {
    const barless = (tree: LayoutNode): LayoutNode => ({
      ...tree,
      children: tree.children?.filter(({ type }) => type !== 'NavigationBar')
    })
    const first = page(
      'Settings',
      [accountRow(130), row('Wi-Fi, Sample Network', 300)],
      true
    )
    const sidebar: LayoutNode = {
      type: 'CollectionView',
      id: 'com.apple.settings.sidebar.collectionView',
      bounds: SCREEN
    }
    const leaving = page('Apps', [accountRow(130), row('Wi-Fi', 300)], true)
    leaving.children?.push(sidebar)
    const unnamed = barless(page('', [accountRow(130)], true))
    const unsized = { ...first, bounds: undefined }
    for (const [tree, shown] of [
      [first, 'Wi-Fi'],
      [barless(first), 'Wi-Fi'],
      [leaving, 'Wi-Fi'],
      [unnamed, 'no known label'],
      [unsized, 'Wi-Fi']
    ] as const) {
      const { m, clock } = scripted(tree)
      const error = await failureOf(
        // Too short for the list to be known to have ended.
        bringOnScreen(m, 'the Apps row', () => [], 3000, clock)
      )
      expect(error.message)
        .contains('was not on screen and at rest')
        .match(new RegExp(`showing ${shown}, and 2 more not named$`))
    }
  })
})

describe('optionPlace', () => {
  const centres = (tree: LayoutNode): number[][] =>
    IOS.map(layout => {
      const place = optionPlace(tree, 'ios', layout)
      if (place == null) throw new Error(`no place for ${layout}`)
      return [place.x + place.width / 2, place.y + place.height / 2].map(
        Math.floor
      )
    })

  it('is the label where it is listed inside the picker', () => {
    expect(centres(page('Safari', [picker(476, true)], false))).deep.equals([
      [74, 591],
      [196, 591],
      [319, 591]
    ])
  })

  it('is a third of the picker where the labels are listed elsewhere', () => {
    const thirds = (y: number): number[][] => [
      [76, y],
      [196, y],
      [316, y]
    ]
    expect(centres(page('Safari', [picker(476, false)], false))).deep.equals(
      thirds(560)
    )
    // Level with the labels' untrue bounds, which start left of the cell.
    expect(centres(page('Safari', [picker(113, false)], false))).deep.equals(
      thirds(197)
    )
  })

  it('is the option’s own label where there is no picker cell', () => {
    const label = {
      type: 'StaticText',
      text: 'Top',
      bounds: at(36, 300, 26, 20)
    }
    expect(optionPlace([label], 'ios', 'top')).deep.equals(label.bounds)
    expect(optionPlace([label], 'ios', 'bottom')).equals(undefined)
  })

  it('is Chrome’s own row', () => {
    const bounds = at(0, 400, 1080, 160)
    const option = { attributes: { text: 'Bottom address bar' }, bounds }
    expect(optionPlace([option], 'android', 'bottom')).deep.equals(bounds)
  })
})

describe('buttonsInRaw', () => {
  it('gives the chosen layout from each recording of the picker', () => {
    for (const layout of IOS)
      expect(
        chosenLayout(buttonsInRaw(rawPicker(WORDS[layout])), 'ios', [...IOS])
      ).equals(layout)
  })

  it('gives none when none or two are marked', () => {
    for (const raw of ['', rawPicker(), rawPicker('Top', 'Compact')])
      expect(chosenLayout(buttonsInRaw(raw), 'ios', [...IOS])).equals(undefined)
  })
})

describe('setToolbarLayout', () => {
  it('opens the picker, tells what it found, taps and reads back', async () => {
    const phone = new FakePhone('compact')
    const { clock } = phone
    const set = await setToolbarLayout(phone, 'ios', 'top', {
      clock,
      onFound: found => {
        expect(phone.taps).deep.equals(['Apps', 'Safari'])
        phone.calls.push(`found ${found}`)
      }
    })
    expect(set).deep.equals({ found: 'compact', now: 'top' })
    expect(phone.taps).deep.equals(['Apps', 'Safari', 'Top'])
    expect(phone.calls.at(-2)).equals('found compact')
  })

  it('taps no option when the layout is already chosen', async () => {
    const phone = new FakePhone('bottom')
    const set = await setToolbarLayout(phone, 'ios', 'bottom', phone)
    expect(set).deep.equals({ found: 'bottom', now: 'bottom' })
    expect(phone.taps).deep.equals(['Apps', 'Safari'])
  })

  it('taps a row again when its page did not open, and then fails', async () => {
    const phone = new FakePhone()
    phone.deafRowTaps = 1
    await setToolbarLayout(phone, 'ios', 'compact', phone)
    expect(phone.taps).deep.equals(['Apps', 'Apps', 'Safari'])

    phone.deafRowTaps = 2
    const error = await failureOf(
      setToolbarLayout(phone, 'ios', 'compact', phone)
    )
    expect(error.message).contains(
      'Settings’ Apps row did not open its page: the navigation bar shows Settings'
    )
  })

  it('reads a mark in the tree itself without the raw tree', async () => {
    const phone = new FakePhone('compact')
    const marked = phone.hierarchy.bind(phone)
    phone.hierarchy = async () => {
      const tree = await marked()
      const mark = (node: LayoutNode): void => {
        if (node.text === WORDS[phone.chosen]) node.selected = true
        node.children?.forEach(mark)
      }
      mark(tree)
      return tree
    }
    phone.hierarchyRaw = async () => {
      throw new Error('the raw tree was read')
    }
    const set = await setToolbarLayout(phone, 'ios', 'bottom', phone)
    expect(set.now).equals('bottom')
  })

  it('fails when the tap changes nothing', async () => {
    const phone = new FakePhone('compact')
    phone.deafTaps.add(1)
    const error = await failureOf(setToolbarLayout(phone, 'ios', 'top', phone))
    expect(error.message).equals(
      'the browser toolbar layout reads compact after choosing top'
    )
  })

  it('names and saves what it looked at when it cannot read the setting', async () => {
    const phone = new FakePhone('compact')
    phone.marks = false
    const saved: string[] = []
    const error = await failureOf(
      setToolbarLayout(phone, 'ios', 'top', {
        clock: phone.clock,
        evidence: name => saved.push(name)
      })
    )
    expect(error.message)
      .contains('the Safari Tabs setting has chosen from the phone’s raw tree')
      .contains('top {"type":"Button","selected":false}')
    expect(saved).deep.equals([
      'toolbar-unread-top.xml',
      'toolbar-unread-top.json',
      'toolbar-unread-top.png'
    ])
    expect(phone.optionTaps).equals(0)
  })

  it('looks again when the raw tree cannot be read once', async () => {
    const phone = new FakePhone('compact')
    const read = phone.hierarchyRaw.bind(phone)
    let reads = 0
    phone.hierarchyRaw = async () => {
      if (reads++ > 0) return await read()
      // The option is tapped where the picker is by the look that is read.
      phone.scroll += 100
      throw new Error('socket hang up')
    }
    const set = await setToolbarLayout(phone, 'ios', 'top', phone)
    expect(set).deep.equals({ found: 'compact', now: 'top' })
    expect(phone.taps).deep.equals(['Apps', 'Safari', 'Top'])
  })

  it('says why when the raw tree can never be read', async () => {
    for (const [read, why] of [
      [
        async () => {
          throw new Error('socket hang up')
        },
        'Error: socket hang up'
      ],
      [async () => Buffer.from(''), 'it came back empty']
    ] as const) {
      const phone = new FakePhone('compact')
      phone.hierarchyRaw = read
      const saved: string[] = []
      const error = await failureOf(
        setToolbarLayout(phone, 'ios', 'top', {
          clock: phone.clock,
          evidence: name => saved.push(name)
        })
      )
      expect(error.message).equals(
        `could not read which toolbar layout the Safari Tabs setting has chosen: the phone’s raw tree could not be read: ${why}`
      )
      expect(saved).deep.equals([
        'toolbar-unread-top.json',
        'toolbar-unread-top.png'
      ])
      expect(phone.taps).deep.equals(['Apps', 'Safari'])
    }
  })

  it('reports the setting, not its evidence, when that cannot be saved', async () => {
    const phone = new FakePhone()
    phone.marks = false
    const error = await failureOf(
      setToolbarLayout(phone, 'ios', 'top', {
        clock: phone.clock,
        evidence: () => {
          throw new Error('disk full')
        }
      })
    )
    expect(error.message).contains('could not read which toolbar layout')
  })
})

const ANDROID = at(0, 0, 1080, 2340)
const chromeId = (name: string): string => `com.android.chrome:id/${name}`

/** The windows a phone lists beside Chrome's: its two bars and an edge panel. */
const OTHER_WINDOWS: LayoutNode[] = [
  {
    type: 'FrameLayout',
    id: 'com.android.systemui:id/navigation_bar_frame',
    bounds: at(0, 2196, 1080, 144),
    children: [
      {
        type: 'ImageView',
        id: 'com.android.systemui:id/home',
        text: 'Home',
        bounds: at(420, 2196, 239, 144)
      }
    ]
  },
  {
    type: 'FrameLayout',
    bounds: at(1033, 433, 47, 352),
    children: [
      {
        type: 'ViewGroup',
        id: 'com.sec.android.app.launcher:id/trigger_container',
        text: 'Edge panels',
        bounds: at(1033, 433, 47, 352)
      }
    ]
  },
  {
    type: 'FrameLayout',
    bounds: at(0, 0, 1080, 98),
    children: [
      {
        type: 'TextView',
        id: 'com.android.systemui:id/clock',
        text: '6:22',
        bounds: at(55, 14, 83, 72)
      }
    ]
  }
]

const MENU_BUTTON = 'Customize and control Google Chrome'

/** A control of Chrome's toolbar. */
const control = (
  id: string,
  text: string,
  x: number,
  width: number
): LayoutNode => ({
  type: 'ImageButton',
  id: chromeId(id),
  text,
  bounds: at(x, 98, width, 168)
})

/** The toolbar of a tab as the phone lists it, but for its menu button. */
const TOOLBAR = [
  control('home_button', 'Open the home page', 0, 144),
  control('location_bar_status_icon', 'Connection is secure', 156, 72),
  control('url_bar', 'app.example.com', 240, 396),
  control('optional_toolbar_button', 'Ask Gemini', 636, 156),
  control('tab_switcher_button', 'See 3 tabs', 792, 144)
]

/** A Chrome tab as the phone lists it, its web page saying `words`. */
const tabWindow = (
  words: string[],
  toolbar = TOOLBAR,
  pageId?: string
): LayoutNode => ({
  type: 'FrameLayout',
  id: chromeId('action_bar_root'),
  bounds: ANDROID,
  children: [
    {
      type: 'FrameLayout',
      id: chromeId('compositor_view_holder'),
      bounds: at(0, 98, 1080, 2098),
      children: words.map((text, i) => ({
        type: 'TextView',
        id: pageId,
        text,
        bounds: at(0, 400 + 100 * i, 1080, 80)
      }))
    },
    {
      type: 'FrameLayout',
      id: chromeId('control_container'),
      bounds: at(0, 98, 1080, 171),
      children: [
        ...toolbar,
        {
          type: 'FrameLayout',
          id: chromeId('menu_button_wrapper'),
          bounds: at(936, 98, 144, 168),
          children: [control('menu_button', MENU_BUTTON, 936, 144)]
        }
      ]
    }
  ]
})

/** `tab` with `words` of Chrome's over its page, its toolbar folded away or not. */
const coveredWindow = (
  tab: LayoutNode,
  folded: boolean,
  words: string[]
): LayoutNode => ({
  ...tab,
  children: [
    ...(tab.children ?? []).slice(0, folded ? 1 : 2),
    ...words.map(text => ({
      type: 'TextView',
      text,
      bounds: at(0, 1800, 1080, 150)
    }))
  ]
})

/**
 * Chrome's settings page as a phone lists it, its title bar inside the outer
 * scroll view, or, as `plain`, with no scrolling list and no ids.
 */
const titledSettings = (rows: LayoutNode[], plain: boolean): LayoutNode => {
  const typed = (type: string): string => (plain ? 'FrameLayout' : type)
  return {
    type: 'FrameLayout',
    bounds: ANDROID,
    children: [
      {
        type: typed('ScrollView'),
        bounds: at(0, 98, 1080, 2098),
        children: [
          {
            type: 'ViewGroup',
            id: plain ? undefined : chromeId('action_bar'),
            bounds: at(0, 98, 1080, 168),
            children: [
              {
                type: 'ImageButton',
                text: 'Navigate up',
                bounds: at(0, 98, 168, 168)
              },
              {
                type: 'TextView',
                text: 'Settings',
                bounds: at(180, 134, 360, 96)
              },
              {
                type: 'Button',
                text: 'Help & feedback',
                bounds: at(936, 110, 144, 144)
              }
            ]
          },
          { type: typed('RecyclerView'), bounds: SETTINGS_AT, children: rows }
        ]
      }
    ]
  }
}

/** The rows of a list `scroll` far down, clipped to it as Android lists them. */
const rowsIn = (
  list: Bounds,
  words: string[],
  scroll: number,
  id?: string
): LayoutNode[] =>
  words.flatMap((text, i) => {
    const top = Math.max(list.y, list.y + 150 * i - scroll)
    const foot = Math.min(list.y + list.height, list.y + 150 * (i + 1) - scroll)
    return foot <= top
      ? []
      : [
          {
            type: 'TextView',
            id,
            text,
            bounds: at(list.x, top, list.width, foot - top)
          }
        ]
  })

const MENU_AT = at(480, 110, 580, 900)
const MENU_WORDS = [
  'New tab',
  'New Incognito tab',
  'History',
  'Downloads',
  'Bookmarks',
  'Recent tabs',
  'Find in page',
  'Desktop site',
  'Settings',
  'Help & feedback'
]
const SETTINGS_AT = at(0, 266, 1080, 2074)
const SETTINGS_WORDS = [
  ...['Google services', 'Search engine', 'Privacy and security', 'Tabs'],
  ...['Notifications', 'Theme', 'Homepage', 'Downloads', 'Languages'],
  ...['Accessibility', 'Site settings', 'Toolbar shortcut', 'Address bar'],
  ...['About Chrome', 'Payment methods', 'Developer options']
]

type ChromeScreen =
  'tab' | 'menu' | 'settings' | 'address' | 'first run' | 'gone'

/** Chrome on an Android phone, driven by what it lists. */
class FakeChrome {
  time = 0
  /** How long a look at the screen takes. */
  lookMs = 500
  /** When each label was last tapped. */
  tappedAt: Record<string, number> = {}
  screen: ChromeScreen = 'tab'
  scroll = 0
  chosen: 'Top' | 'Bottom' = 'Top'
  calls: string[] = []
  /** Screens the next starts open on, before a tab. */
  startsOn: ChromeScreen[] = []
  /** Screens over the tab that back leaves, one a press. */
  covers = 0
  /** Whether an answer clears the first-run screen. */
  answers = true
  deafMenuTaps = 0
  deafRowTap = false
  /** Whether nothing reads as chosen from an option tap to the next start. */
  marksLostAfterTap = false
  marks = true
  menuIds: { list?: string; item?: string } = {
    list: chromeId('app_menu_list'),
    item: chromeId('menu_item_text')
  }

  menuWords = MENU_WORDS
  settingsWords = SETTINGS_WORDS
  /** How the settings page lists its title bar, if it does. */
  titled?: 'scrolling' | 'plain'
  /** Looks at the settings page before its rows are listed. */
  looksToLoad = 0
  /** What the first-run screen shows beside its button. */
  firstRunWords: string[] = []
  /** Whether the tab is scrolled down, its toolbar folded away. */
  folded = false
  /** What Chrome shows over the tab's page. */
  overPage: string[] = []
  /** Windows that are not Chrome's, beside those every screen has. */
  over: LayoutNode[] = []
  others = OTHER_WINDOWS
  toolbar = TOOLBAR
  /** The id of the page's nodes: a web page's have none of Chrome's. */
  pageId?: string
  choices = ['Top', 'Bottom']

  clock: Clock = {
    now: () => this.time,
    pause: async ms => {
      this.time += ms
    }
  }

  go(screen: ChromeScreen): void {
    this.screen = screen
    this.scroll = 0
  }

  async launchApp(app: { appId: string; stopApp: boolean }): Promise<void> {
    this.calls.push(`launch ${app.stopApp ? 'afresh' : 'again'}`)
    if (!app.stopApp) return
    this.marks = true
    this.folded = false
    this.go(this.startsOn.shift() ?? 'tab')
  }

  windows(): LayoutNode[] {
    const list = (
      bounds: Bounds,
      id: string | undefined,
      children: LayoutNode[]
    ): LayoutNode => ({
      type: 'FrameLayout',
      bounds,
      children: [{ type: 'RecyclerView', id, bounds, children }]
    })
    switch (this.screen) {
      case 'tab':
        return [
          this.covers > 0
            ? {
                type: 'FrameLayout',
                bounds: ANDROID,
                children: [
                  { type: 'TextView', text: 'Tab groups', bounds: SCREEN }
                ]
              }
            : coveredWindow(
                tabWindow(['History', 'Bookmarks'], this.toolbar, this.pageId),
                this.folded,
                this.overPage
              )
        ]
      case 'menu':
        return [
          list(
            MENU_AT,
            this.menuIds.list,
            rowsIn(MENU_AT, this.menuWords, this.scroll, this.menuIds.item)
          ),
          tabWindow([], this.toolbar)
        ]
      case 'settings': {
        const rows =
          this.looksToLoad > 0
            ? []
            : rowsIn(SETTINGS_AT, this.settingsWords, this.scroll)
        return [
          this.titled == null
            ? list(SETTINGS_AT, chromeId('recycler_view'), rows)
            : titledSettings(rows, this.titled === 'plain')
        ]
      }
      case 'address':
        return [
          list(
            SETTINGS_AT,
            undefined,
            rowsIn(SETTINGS_AT, this.choices, 0).map(node => ({
              ...node,
              checked: this.marks && node.text === this.chosen
            }))
          )
        ]
      case 'first run':
        return [
          {
            type: 'FrameLayout',
            bounds: ANDROID,
            children: [
              ...(chromeFirstRun.children ?? []),
              ...this.firstRunWords.map(text => ({ type: 'Button', text }))
            ].map(node => ({ ...node, bounds: at(0, 1800, 1080, 150) }))
          }
        ]
      case 'gone':
        return [
          {
            type: 'FrameLayout',
            bounds: ANDROID,
            children: [{ type: 'TextView', text: 'Play Store', bounds: SCREEN }]
          }
        ]
    }
  }

  async hierarchy(): Promise<LayoutNode> {
    this.time += this.lookMs
    const windows = this.windows()
    if (this.screen === 'settings') this.looksToLoad--
    return {
      type: 'Root',
      children: [...this.others, ...this.over, ...windows]
    }
  }

  async screenshot(): Promise<Uint8Array> {
    return Buffer.from(`shows ${this.chosen}`)
  }

  async setOrientation(): Promise<void> {}

  async back(): Promise<void> {
    this.calls.push('back')
    if (this.screen === 'first run') this.go('gone')
    else this.covers--
  }

  async assertVisible({ text }: { text: string }): Promise<void> {
    if (this.screen !== 'first run' || text !== 'Accept & continue')
      throw new Error('not visible')
  }

  async swipe({ start, end }: { start: string; end: string }): Promise<void> {
    this.time += 1000
    this.calls.push(`swipe ${this.screen}`)
    const [from, to] = [start, end].map(point => {
      const [x, y] = point.split(',').map(part => parseFloat(part) / 100)
      return { x: x * ANDROID.width, y: y * ANDROID.height }
    })
    const [list, words] =
      this.screen === 'menu'
        ? [MENU_AT, this.menuWords]
        : [SETTINGS_AT, this.settingsWords]
    for (const { x, y } of [from, to]) {
      expect(x).within(list.x, list.x + list.width)
      expect(y).within(list.y, list.y + list.height)
    }
    const furthest = Math.max(0, words.length * 150 - list.height)
    this.scroll = Math.round(
      Math.min(furthest, Math.max(0, this.scroll + from.y - to.y))
    )
  }

  async tapOn(target: { point?: string; text?: string }): Promise<void> {
    if (target.point == null) {
      this.calls.push(`answer ${target.text}`)
      if (this.answers) this.go('tab')
      return
    }
    const [x, y] = target.point.split(',').map(Number)
    const hit = (node: LayoutNode): LayoutNode[] => [
      ...(node.children ?? []).flatMap(hit),
      ...(node.text != null &&
      node.bounds != null &&
      x >= node.bounds.x &&
      x <= node.bounds.x + node.bounds.width &&
      y >= node.bounds.y &&
      y <= node.bounds.y + node.bounds.height
        ? [node]
        : [])
    ]
    // The system bars lie over Chrome's windows.
    const word = [...OTHER_WINDOWS, ...this.windows()].flatMap(hit)[0]?.text
    this.calls.push(`tap ${word}`)
    this.tappedAt[String(word)] = this.time
    if (word?.startsWith('Customize') === true) {
      if (this.deafMenuTaps-- <= 0)
        this.go(this.screen === 'menu' ? 'tab' : 'menu')
    } else if (word === 'Settings') this.go('settings')
    else if (word === 'Address bar') {
      if (!this.deafRowTap) this.go('address')
    } else if (word === 'Top' || word === 'Bottom') {
      this.chosen = word
      this.marks = !this.marksLostAfterTap
      this.marksLostAfterTap = false
    } else throw new Error(`a tap on ${word}`)
  }

  count(call: string): number {
    return this.calls.filter(made => made === call).length
  }
}

describe('setToolbarLayout on Chrome', () => {
  const MENU_TAP = `tap ${MENU_BUTTON}`
  const toBottom = async (
    phone: FakeChrome
  ): Promise<{ found: ToolbarLayout; now: ToolbarLayout }> =>
    await setToolbarLayout(phone, 'android', 'bottom', { clock: phone.clock })

  it('opens the menu with one tap and scrolls inside each list', async () => {
    const phone = new FakeChrome()
    expect(await toBottom(phone)).deep.equals({ found: 'top', now: 'bottom' })
    expect(phone.calls.filter(call => !call.startsWith('swipe'))).deep.equals([
      'launch afresh',
      MENU_TAP,
      'tap Settings',
      'tap Address bar',
      'tap Bottom'
    ])
    expect(phone.count('swipe menu')).greaterThan(0)
  })

  it('clears a row of the navigation bar the list runs under', async () => {
    const phone = new FakeChrome()
    // Listed at y 2216 to 2340, where a tap would press Home.
    phone.settingsWords = [
      ...SETTINGS_WORDS.filter(word => word !== 'Address bar').slice(0, 13),
      'Address bar',
      'About',
      'More',
      'Last'
    ]
    await toBottom(phone)
    expect(phone.count('swipe settings')).greaterThan(0)
    expect(phone.chosen).equals('Bottom')
  })

  it('knows a menu under other ids by its items', async () => {
    const phone = new FakeChrome()
    phone.menuIds = {}
    await toBottom(phone)
    expect(phone.count(MENU_TAP)).equals(1)
    expect(phone.count('swipe menu')).greaterThan(0)
  })

  it('taps the menu button again only when no menu opened', async () => {
    const phone = new FakeChrome()
    phone.deafMenuTaps = 1
    await toBottom(phone)
    expect(phone.count(MENU_TAP)).equals(2)
  })

  it('fails when the menu never opens, naming what was on screen', async () => {
    const phone = new FakeChrome()
    phone.deafMenuTaps = 9
    const error = await failureOf(toBottom(phone))
    expect(error).not.instanceOf(BlockedError)
    expect(error.message)
      .contains('Chrome’s menu did not open')
      .contains(MENU_BUTTON)
      .not.contain('6:22')
    expect(phone.count(MENU_TAP)).equals(2)
  })

  it('names the items of a menu without Settings', async () => {
    const phone = new FakeChrome()
    phone.menuWords = ['New tab', 'History', 'Bookmarks']
    const error = await failureOf(toBottom(phone))
    expect(error.message).equals(
      'Chrome’s menu opened, but its Settings item is not in the list: it ended after 2 swipes, showing New tab, History, Bookmarks'
    )
  })

  it('answers the first-run questions, and never goes back from them', async () => {
    const phone = new FakeChrome()
    phone.startsOn = ['first run']
    await toBottom(phone)
    expect(phone.calls.slice(0, 3)).deep.equals([
      'launch afresh',
      'answer Accept & continue',
      MENU_TAP
    ])
    expect(phone.count('back')).equals(0)

    const stuck = new FakeChrome()
    stuck.startsOn = ['first run']
    stuck.answers = false
    const error = await failureOf(toBottom(stuck))
    expect(error.message).equals(
      'Chrome’s first-run questions were not answered, showing Accept & continue, and 1 more not named'
    )
    expect(stuck.count('back')).equals(0)
  })

  it('goes back to the tab, three times at most', async () => {
    const phone = new FakeChrome()
    phone.covers = 3
    await toBottom(phone)
    expect(phone.count('back')).equals(3)

    const lost = new FakeChrome()
    lost.covers = 9
    const error = await failureOf(toBottom(lost))
    expect(error.message).equals(
      'Chrome shows no menu button after going back 3 times, showing no known label, and 2 more not named'
    )
    expect(lost.count('back')).equals(3)
  })

  it('starts Chrome afresh to put its layout back after an unread tap', async () => {
    const phone = new FakeChrome()
    phone.marksLostAfterTap = true
    const saved: string[] = []
    const error = await failureOf(
      eachToolbarLayout(
        phone,
        {
          platform: 'android',
          appId: 'com.android.chrome',
          clock: phone.clock,
          evidence: name => saved.push(name)
        },
        async () => undefined
      )
    )
    expect(error.message)
      .contains('could not read which toolbar layout the Chrome Address bar')
      .contains('from the phone’s tree: top {')
    expect(phone.count('tap Bottom')).equals(1)
    expect(phone.count('tap Top')).equals(1)
    expect(phone.chosen).equals('Top')
    expect(phone.count('launch afresh')).equals(2)
    expect(phone.count('tap Address bar')).equals(2)
    expect(phone.count('back')).equals(0)
    expect(saved.at(-1)).equals('settings-after.png')
  })

  describe('on a phone signed in to an account', () => {
    const ACCOUNT = ['Sam Sample', 'sam@example.com']
    const CONTROLS = [...TOOLBAR.map(({ text }) => text ?? ''), MENU_BUTTON]
    /** The error and the evidence of a run whose layout or `body` fails. */
    const failedRun = async (
      phone: FakeChrome,
      body: () => void = () => undefined
    ): Promise<{ error: Error; saved: Map<string, string> }> => {
      const saved = new Map<string, string>()
      const error = await failureOf(
        eachToolbarLayout(
          phone,
          {
            platform: 'android',
            appId: 'com.android.chrome',
            clock: phone.clock,
            evidence: (name, data) => saved.set(name, data.toString())
          },
          async () => {
            body()
            throw new Error('no toolbar')
          }
        )
      )
      return { error, saved }
    }
    const expectUnnamed = (
      { error, saved }: { error: Error; saved: Map<string, string> },
      labels: string[],
      others: number
    ): void => {
      for (const secret of ACCOUNT)
        expect(error.message + JSON.stringify([...saved])).not.contain(secret)
      expect([...saved.keys()]).not.contain('toolbar-failed.png')
      expect(JSON.parse(saved.get('toolbar-failed.json') ?? '')).deep.equals({
        page: 'not a plain Chrome tab',
        labels,
        others
      })
    }

    it('names and saves only known labels of a settings page', async () => {
      const phone = new FakeChrome()
      phone.settingsWords = [...ACCOUNT, 'Tabs', 'Theme']
      const failed = await failedRun(phone)
      expect(failed.error).instanceOf(BlockedError)
      expect(failed.error.message).match(
        /showing Tabs, Theme, and 2 more not named$/
      )
      // The edge panel is the third.
      expectUnnamed(failed, ['Tabs', 'Theme'], 3)
    })

    it('names and saves only known labels of a first-run sheet', async () => {
      const phone = new FakeChrome()
      phone.startsOn = ['first run']
      phone.answers = false
      phone.firstRunWords = ['Continue as Sam Sample', 'sam@example.com']
      const failed = await failedRun(phone)
      expect(failed.error.message).match(
        /were not answered, showing Accept & continue, and 3 more not named$/
      )
      expectUnnamed(failed, ['Accept & continue'], 3)
    })

    it('saves only known labels when the body fails on either', async () => {
      const phone = new FakeChrome()
      const onSettings = await failedRun(phone, () => {
        phone.settingsWords = [...ACCOUNT, ...SETTINGS_WORDS]
        phone.go('settings')
      })
      expect(onSettings.error.message).equals('no toolbar')
      expect(phone.chosen).equals('Top')
      expectUnnamed(onSettings, SETTINGS_WORDS.slice(0, 12), 3)

      const other = new FakeChrome()
      other.firstRunWords = ['Continue as Sam Sample', 'sam@example.com']
      const onFirstRun = await failedRun(other, () => {
        other.go('first run')
      })
      expect(onFirstRun.error.message).equals('no toolbar')
      expectUnnamed(onFirstRun, ['Accept & continue'], 3)
    })

    it('saves a tab whole, its toolbar shown or folded', async () => {
      for (const folded of [false, true]) {
        const phone = new FakeChrome()
        const { saved } = await failedRun(phone, () => {
          phone.go('tab')
          phone.folded = folded
        })
        expect(saved.get('toolbar-failed.json')).contains('"History"')
        expect([...saved.keys()]).contains('toolbar-failed.png')
      }
    })

    /** A window of another app's, saying `words`. */
    const foreignWindow = (
      app: string,
      bounds: Bounds,
      words: string[]
    ): LayoutNode => ({
      type: 'FrameLayout',
      bounds,
      children: words.map(text => ({
        type: 'TextView',
        id: `${app}:id/title`,
        text,
        bounds
      }))
    })
    const SYSTEM = 'com.android.systemui'
    const LAUNCHER = 'com.sec.android.app.launcher'
    // Each has a label that would be named were it Chrome's own.
    const COVERS: Record<string, LayoutNode> = {
      shade: foreignWindow(SYSTEM, ANDROID, [...ACCOUNT, 'Settings']),
      'a notification just in': foreignWindow(SYSTEM, at(0, 0, 1080, 420), [
        ...ACCOUNT,
        'Settings'
      ]),
      'a sheet': foreignWindow(
        'com.google.android.gms',
        at(0, 1500, 1080, 696),
        [...ACCOUNT, 'Not now']
      ),
      'a small window': foreignWindow(
        'com.example.messages',
        at(1033, 433, 47, 352),
        [...ACCOUNT, 'Got it']
      ),
      'an open edge panel': foreignWindow(LAUNCHER, at(700, 200, 380, 1900), [
        ...ACCOUNT,
        'Downloads'
      ])
    }

    for (const [what, cover] of Object.entries(COVERS))
      it(`names and saves no label of ${what} over a plain tab`, async () => {
        const shut = new FakeChrome()
        shut.over = [cover]
        shut.deafMenuTaps = 9
        const unopened = await failedRun(shut)
        // The cover's three, the page's two and the edge panel.
        expect(unopened.error.message)
          .contains('Chrome’s menu did not open')
          .contains('and 6 more not named')
        expectUnnamed(unopened, CONTROLS, 6)

        const phone = new FakeChrome()
        const onTab = await failedRun(phone, () => {
          phone.go('tab')
          phone.over = [cover]
        })
        expect(onTab.error.message).equals('no toolbar')
        expectUnnamed(onTab, CONTROLS, 6)
        // Still there once the layout is put back, so no picture of that.
        expect([...onTab.saved.keys()]).deep.equals([
          'toolbar-original.json',
          'settings-before.png',
          'toolbar-failed.json'
        ])
      })

    it('takes no picture of the settings with the shade over them', async () => {
      const phone = new FakeChrome()
      phone.over = [COVERS.shade]
      const { saved } = await failedRun(phone)
      expect([...saved.keys()]).deep.equals([
        'toolbar-original.json',
        'toolbar-failed.json'
      ])
    })

    it('saves a tab whole on a phone held sideways, its bars at the sides', async () => {
      const phone = new FakeChrome()
      phone.setOrientation = async () => {
        phone.others = OTHER_WINDOWS
      }
      const { saved } = await failedRun(phone, () => {
        phone.go('tab')
        phone.others = [
          foreignWindow(SYSTEM, at(0, 0, 2340, 98), ['6:22']),
          foreignWindow(SYSTEM, at(2196, 0, 144, 1080), ['Home'])
        ]
      })
      expect(saved.get('toolbar-failed.json')).contains('"History"')
      expect([...saved.keys()]).contains('toolbar-failed.png')
    })

    it('leaves out the words of a notification in the status bar', async () => {
      const phone = new FakeChrome()
      phone.others = [
        ...OTHER_WINDOWS,
        foreignWindow(SYSTEM, at(0, 0, 1080, 98), [
          `Messages notification: ${ACCOUNT.join('\n')}`
        ])
      ]
      const { saved } = await failedRun(phone, () => {
        phone.go('tab')
      })
      expect(saved.get('toolbar-failed.json'))
        .contains('"Messages notification: …"')
        .contains('"History"')
      for (const secret of ACCOUNT)
        expect(JSON.stringify([...saved])).not.contain(secret)
    })

    it('saves the open menu whole over a web page', async () => {
      const phone = new FakeChrome()
      const { saved } = await failedRun(phone, () => {
        phone.go('menu')
      })
      expect(saved.get('toolbar-failed.json')).contains('"New Incognito tab"')
      expect([...saved.keys()]).contains('toolbar-failed.png')
    })

    /** The toolbar with an account button of the given id. */
    const accountToolbar = (id: string): LayoutNode[] => [
      ...TOOLBAR.filter(node => node.text !== 'Ask Gemini'),
      control(id, `Signed in as ${ACCOUNT.join(' ')}`, 636, 156)
    ]

    it('saves only known labels of a sheet over a tab', async () => {
      for (const folded of [false, true]) {
        const phone = new FakeChrome()
        const failed = await failedRun(phone, () => {
          phone.go('tab')
          phone.folded = folded
          phone.overPage = [...ACCOUNT, 'Not now']
        })
        // The page's two and the edge panel are among them.
        expectUnnamed(failed, [...(folded ? [] : CONTROLS), 'Not now'], 5)
      }
    })

    it('leaves out an account button in the toolbar', async () => {
      const known = CONTROLS.filter(label => label !== 'Ask Gemini')
      // The toolbar's changing button is known by its label, not its id.
      for (const id of ['optional_toolbar_button', 'account_button']) {
        const shut = new FakeChrome()
        shut.toolbar = accountToolbar(id)
        shut.deafMenuTaps = 9
        const unopened = await failedRun(shut)
        expect(unopened.error.message)
          .contains('Chrome’s menu did not open')
          .contains(MENU_BUTTON)
          .contains('and 4 more not named')
        expectUnnamed(unopened, known, 4)

        const phone = new FakeChrome()
        const onTab = await failedRun(phone, () => {
          phone.toolbar = accountToolbar(id)
          phone.go('tab')
        })
        expect(onTab.error.message).equals('no toolbar')
        expectUnnamed(onTab, known, 4)
      }
    })

    it('leaves out an account button behind the open menu', async () => {
      const phone = new FakeChrome()
      phone.toolbar = accountToolbar('optional_toolbar_button')
      phone.menuWords = ['New tab', 'History', 'Downloads']
      const failed = await failedRun(phone)
      expect(failed.error.message).contains(
        'its Settings item is not in the list'
      )
      expect(failed.error.message).contains('showing Downloads, and 2 more')
      expectUnnamed(
        failed,
        ['Downloads', ...CONTROLS.filter(label => label !== 'Ask Gemini')],
        4
      )
    })

    it('saves only known labels of Chrome’s own new tab page', async () => {
      const phone = new FakeChrome()
      const failed = await failedRun(phone, () => {
        phone.go('tab')
        phone.pageId = chromeId('ntp_content')
      })
      expectUnnamed(failed, CONTROLS, 3)
    })
  })

  it('has no compact layout', async () => {
    const phone = new FakeChrome()
    const error = await failureOf(setToolbarLayout(phone, 'android', 'compact'))
    expect(error.message).contains('no compact toolbar layout')
  })

  it('is blocked on a Chrome with no address bar setting or choices', async () => {
    const phone = new FakeChrome()
    phone.settingsWords = ['Tabs', 'Theme']
    const without = await failureOf(toBottom(phone))
    expect(without).instanceOf(BlockedError)
    expect(without.message).contains('showing Tabs, Theme')

    const bare = new FakeChrome()
    bare.choices = ['Nothing here']
    const unchosen = await failureOf(toBottom(bare))
    expect(unchosen).instanceOf(BlockedError)
    expect(unchosen.message).contains(
      'showing no known label, and 2 more not named'
    )
  })

  it('has longer than 15 s to scroll a long settings list', async () => {
    const long = Array.from({ length: 60 }, (_, i) => `Row ${i}`)
    const phone = new FakeChrome()
    phone.lookMs = 2000
    // The two rows after it keep it clear of the navigation bar.
    phone.settingsWords = [...long, 'Address bar', 'About', 'Last']
    await toBottom(phone)
    expect(phone.chosen).equals('Bottom')
    expect(phone.tappedAt['Address bar'] - phone.tappedAt.Settings).greaterThan(
      15_000
    )

    const without = new FakeChrome()
    without.lookMs = 2000
    without.settingsWords = long
    const error = await failureOf(toBottom(without))
    expect(error).instanceOf(BlockedError)
    expect(error.message).contains('has no Address bar setting')
    expect(without.time - without.tappedAt.Settings).greaterThan(15_000)
  })

  it('waits for the rows of a settings page still loading', async () => {
    for (const titled of [undefined, 'scrolling', 'plain'] as const) {
      const phone = new FakeChrome()
      phone.titled = titled
      phone.looksToLoad = 6
      await toBottom(phone)
      expect(phone.chosen).equals('Bottom')

      const stuck = new FakeChrome()
      stuck.titled = titled
      stuck.looksToLoad = Infinity
      const error = await failureOf(toBottom(stuck))
      expect(error).not.instanceOf(BlockedError)
      expect(error.message).contains(
        'Chrome’s Address bar setting was not on screen and at rest within 110 s and 0 swipes'
      )
      expect(stuck.count('swipe settings')).equals(0)
    }
  })

  it('is blocked on a titled page whose rows end without the setting', async () => {
    for (const titled of ['scrolling', 'plain'] as const) {
      const phone = new FakeChrome()
      phone.titled = titled
      phone.settingsWords = ['Tabs', 'Theme']
      expect(await failureOf(toBottom(phone))).instanceOf(BlockedError)
    }
  })

  it('fails, not blocked, when the Address bar page does not open', async () => {
    const phone = new FakeChrome()
    phone.deafRowTap = true
    const error = await failureOf(toBottom(phone))
    expect(error).not.instanceOf(BlockedError)
    expect(error.message).contains('Address bar setting did not open')
  })
})

describe('eachToolbarLayout', () => {
  const run = async (
    phone: FakePhone,
    body: (layout: ToolbarLayout) => Promise<void> = async () => undefined,
    layouts?: ToolbarLayout[]
  ): Promise<{
    saved: Array<[string, string]>
    ran: string[]
    error?: Error
  }> => {
    const saved: Array<[string, string]> = []
    const ran: string[] = []
    const error = await eachToolbarLayout(
      phone,
      {
        platform: 'ios',
        appId: 'browser',
        clock: phone.clock,
        layouts,
        evidence: (name, data) => {
          saved.push([name, data.toString()])
          phone.calls.push(`save ${name}`)
        }
      },
      async layout => {
        expect(phone.chosen).equals(layout)
        expect(phone.calls.at(-1)).equals('launch browser')
        ran.push(layout)
        await body(layout)
      }
    ).then(
      () => undefined,
      (failure: unknown) => failure as Error
    )
    return { saved, ran, error }
  }

  it('runs in every layout and puts the phone’s own back', async () => {
    const phone = new FakePhone('bottom')
    const { saved, ran, error } = await run(phone)
    expect(error).equals(undefined)
    expect(ran).deep.equals(['compact', 'bottom', 'top'])
    expect(phone.chosen).equals('bottom')
    expect(saved).deep.equals([
      [
        'toolbar-original.json',
        '{\n  "platform": "ios",\n  "layout": "bottom"\n}\n'
      ],
      ['settings-before.png', 'shows bottom'],
      ['settings-after.png', 'shows bottom']
    ])
    expect(phone.calls.at(-1)).equals('launch browser')
    const firstOption = phone.calls.findIndex(
      (call, i) =>
        call.startsWith('tap') && phone.calls[i - 1].startsWith('save')
    )
    expect(phone.calls[firstOption - 1]).equals('save settings-before.png')
  })

  it('runs in the layouts asked for alone, and puts the phone’s own back', async () => {
    const phone = new FakePhone('bottom')
    const { ran, error } = await run(phone, undefined, ['top'])
    expect(error).equals(undefined)
    expect(ran).deep.equals(['top'])
    expect(phone.chosen).equals('bottom')

    const failed = new FakePhone('compact')
    const after = await run(failed, async () => {
      throw new Error('drawn too high')
    }, ['top'])
    expect(after.error?.message).equals('drawn too high')
    expect(after.ran).deep.equals(['top'])
    expect(failed.chosen).equals('compact')
  })

  it('puts it back after the body fails, and fails as the body did', async () => {
    const phone = new FakePhone('compact')
    const { error, saved } = await run(phone, async layout => {
      if (layout === 'bottom') throw new BlockedError('no toolbar')
    })
    expect(error).instanceOf(BlockedError)
    expect(error?.message).equals('no toolbar')
    expect(phone.chosen).equals('compact')
    // The screen the body failed on is saved before the phone is put back.
    expect(saved.slice(-3).map(([name]) => name)).deep.equals([
      'toolbar-failed.json',
      'toolbar-failed.png',
      'settings-after.png'
    ])
    expect(saved.at(-2)?.[1]).equals('shows bottom')
    expect(saved.at(-1)?.[1]).equals('shows compact')
  })

  it('turns a phone left on its side upright before it opens Settings', async () => {
    const phone = new FakePhone('compact')
    let sideways = true
    const turn = phone.setOrientation.bind(phone)
    phone.setOrientation = async to => {
      sideways = to.orientation !== 'PORTRAIT'
      await turn(to)
    }
    const launch = phone.launchApp.bind(phone)
    phone.launchApp = async app => {
      expect(sideways).equals(false)
      await launch(app)
    }
    const { error, ran } = await run(phone)
    expect(error).equals(undefined)
    expect(ran).deep.equals(['compact', 'bottom', 'top'])
    expect(phone.calls.slice(0, 2)).deep.equals([
      'turn PORTRAIT',
      'launch com.apple.Preferences'
    ])
  })

  it('fails with nothing tapped when the phone does not turn at the start', async () => {
    const phone = new FakePhone('compact')
    phone.setOrientation = async () => {
      throw new Error('no turn')
    }
    const { error, ran, saved } = await run(phone)
    expect(error?.message).equals('no turn')
    expect(phone.calls).deep.equals([])
    expect(ran).deep.equals([])
    expect(saved).deep.equals([])
  })

  it('turns the phone upright before it puts the layout back', async () => {
    const phone = new FakePhone('compact')
    let failedAt = 0
    const { error } = await run(phone, async layout => {
      if (layout !== 'bottom') return
      await phone.setOrientation({ orientation: 'LANDSCAPE_LEFT' })
      failedAt = phone.calls.length
      throw new Error('no cover')
    })
    expect(error?.message).equals('no cover')
    expect(phone.chosen).equals('compact')
    const after = phone.calls
      .slice(failedAt)
      .filter(call => /^(turn|launch)/.test(call))
    expect(after).deep.equals([
      'turn PORTRAIT',
      'launch com.apple.Preferences',
      'launch browser'
    ])
  })

  it('puts it back though the phone does not turn, and then fails', async () => {
    const stuck = (): FakePhone => {
      const phone = new FakePhone('compact')
      let turns = 0
      phone.setOrientation = async () => {
        // It turned for the first layout.
        if (++turns > 1) throw new Error('no turn')
      }
      return phone
    }
    const phone = stuck()
    const { error, saved } = await run(phone)
    expect(error?.message).equals('no turn')
    expect(phone.chosen).equals('compact')
    expect(saved.at(-1)?.[0]).equals('settings-after.png')

    const other = stuck()
    const failed = await run(other, async () => {
      throw new Error('no cover')
    })
    expect(failed.error?.message).equals('no cover')
    expect(other.chosen).equals('compact')
  })

  it('saves no account holder’s name when it fails on Settings’ first page', async () => {
    const failing = new FakePhone('compact')
    failing.account = true
    const { error, saved } = await run(failing, async () => {
      await failing.launchApp({ appId: 'com.apple.Preferences' })
      throw new Error('no toolbar')
    })
    expect(error?.message).equals('no toolbar')
    expect(JSON.stringify(saved)).not.contain('Sam Sample')
    expect(saved.map(([name]) => name)).not.contain('toolbar-failed.png')
    expect(saved.find(([name]) => name === 'toolbar-failed.json')?.[1]).equals(
      '{\n  "page": "Settings",\n  "labels": [\n    "General"\n  ],\n  "others": 2\n}'
    )
  })

  it('puts it back when the first tap is not read back', async () => {
    const phone = new FakePhone('top')
    phone.marksLostAfterTap = true
    const launch = phone.launchApp.bind(phone)
    phone.launchApp = async app => {
      phone.marks = true
      phone.marksLostAfterTap = phone.optionTaps === 0
      await launch(app)
    }
    const { error, ran } = await run(phone)
    expect(error?.message).contains('could not read which toolbar layout')
    expect(ran).deep.equals([])
    expect(phone.taps.filter(tap => tap in { Compact: 0, Top: 0 })).deep.equals(
      ['Compact', 'Top']
    )
    expect(phone.chosen).equals('top')
  })

  it('taps nothing when the phone’s own layout was never read', async () => {
    const phone = new FakePhone('top')
    phone.marks = false
    const { error, saved } = await run(phone)
    expect(error?.message).contains('could not read which toolbar layout')
    expect(phone.optionTaps).equals(0)
    expect(phone.visits).equals(1)
    expect(saved.map(([name]) => name)).not.contain('toolbar-original.json')
  })

  it('puts it back on the second try', async () => {
    const phone = new FakePhone('compact')
    phone.brokenVisits.add(4)
    const { error } = await run(phone)
    expect(error).equals(undefined)
    expect(phone.visits).equals(5)
    expect(phone.chosen).equals('compact')
  })

  it('fails when it cannot be put back, naming both layouts and the body’s failure', async () => {
    const phone = new FakePhone('compact')
    phone.brokenVisits = new Set([4, 5])
    const passed = await run(phone)
    expect(passed.error?.message).equals(
      'the phone was left in top, its own layout is compact: Error: Settings is gone'
    )
    expect(passed.saved.map(([name]) => name)).not.contain('settings-after.png')

    const other = new FakePhone('compact')
    other.brokenVisits = new Set([3, 4])
    const failed = await run(other, async layout => {
      if (layout === 'bottom') throw new Error('the strip is covered')
    })
    expect(failed.error?.message)
      .contains('left in bottom, its own layout is compact')
      .contains('before that: Error: the strip is covered')
    expect(failed.error?.cause).instanceOf(Error)
  })

  it('names both layouts the phone may be in after an unread tap', async () => {
    const phone = new FakePhone('top')
    phone.marksLostAfterTap = true
    const { error } = await run(phone)
    expect(error?.message).contains(
      'the phone may have been left in top or compact, its own layout is top'
    )
  })

  it('names its own layout too once a tap to put it back was not read', async () => {
    const phone = new FakePhone('compact')
    phone.brokenVisits.add(5)
    const { error } = await run(phone, async layout => {
      phone.marksLostAfterTap = layout === 'top'
    })
    expect(phone.visits).equals(5)
    expect(error?.message).equals(
      'the phone may have been left in top or compact, its own layout is compact: Error: Settings is gone'
    )
  })

  it('fails when the browser does not come back', async () => {
    const phone = new FakePhone('compact')
    const launch = phone.launchApp.bind(phone)
    phone.launchApp = async app => {
      if (app.appId === 'browser' && phone.visits === 4)
        throw new Error('no browser')
      await launch(app)
    }
    const { error } = await run(phone)
    expect(error?.message).equals('no browser')
  })
})
