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
  children: [{ type: 'Button', text, bounds: at(16, y, 361, height) }]
})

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

  async hierarchy(): Promise<LayoutNode> {
    this.time += 2000
    const { row: name, y } = PAGES[this.page]
    const top = y - this.scroll
    if (this.page !== 'Safari')
      return page(
        this.page,
        // A row far below is not listed at all.
        [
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
        id: 'com.example.launcher:id/trigger_container',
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

/** A Chrome tab as the phone lists it, its web page saying `words`. */
const tabWindow = (...words: string[]): LayoutNode => ({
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
        text,
        bounds: at(0, 400 + 100 * i, 1080, 80)
      }))
    },
    {
      type: 'FrameLayout',
      id: chromeId('control_container'),
      bounds: at(0, 98, 1080, 171),
      children: [
        {
          type: 'FrameLayout',
          id: chromeId('menu_button_wrapper'),
          bounds: at(936, 98, 144, 168),
          children: [
            {
              type: 'ImageButton',
              id: chromeId('menu_button'),
              text: 'Customize and control Google Chrome',
              bounds: at(936, 98, 144, 168)
            }
          ]
        }
      ]
    }
  ]
})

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
            : tabWindow('History', 'Bookmarks')
        ]
      case 'menu':
        return [
          list(
            MENU_AT,
            this.menuIds.list,
            rowsIn(MENU_AT, this.menuWords, this.scroll, this.menuIds.item)
          ),
          tabWindow()
        ]
      case 'settings':
        return [
          list(
            SETTINGS_AT,
            chromeId('recycler_view'),
            rowsIn(SETTINGS_AT, this.settingsWords, this.scroll)
          )
        ]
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
            children: chromeFirstRun.children?.map(node => ({
              ...node,
              bounds: at(0, 1800, 1080, 150)
            }))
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
    this.time += 500
    return { type: 'Root', children: [...OTHER_WINDOWS, ...this.windows()] }
  }

  async screenshot(): Promise<Uint8Array> {
    return Buffer.from(`shows ${this.chosen}`)
  }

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
  const MENU_TAP = 'tap Customize and control Google Chrome'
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
      .contains('Customize and control Google Chrome')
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
      'Chrome’s first-run questions were not answered, showing Edge panels, Accept & continue'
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
      'Chrome shows no menu button after going back 3 times, showing Edge panels, Tab groups'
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
    expect(unchosen.message).contains('showing Edge panels, Nothing here')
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
    body: (layout: ToolbarLayout) => Promise<void> = async () => undefined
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
      'left in top or compact, its own layout is top'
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
