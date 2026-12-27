import { expect } from 'chai'

import { pickNewest, pressAccept } from './sponsorAdmin'

type Tree = Record<string, unknown>

const WAITS = { settle: 1, card: 1, gone: 30, look: 1 }
const at = (x: number, y: number, width = 130, height = 130): Tree => ({
  bounds: { x, y, width, height }
})
/** The iPhone picker's tab, which only the picker draws. */
const COLLECTIONS = {
  type: 'Button',
  text: 'Collections',
  ...at(196, 73, 96, 48)
}
const APP = { type: 'StaticText', text: 'Sponsor Video Logos', ...at(16, 143) }
/** The iPhone picker's grid, which reads its cells' labels joined. */
const grid = (cells: string[]): Tree => ({
  type: 'Other',
  text: cells.join(', '),
  ...at(0, 137, 393, 525),
  children: cells.map((text, i) => ({
    type: 'Image',
    text,
    ...at(i * 131, 137)
  }))
})

/** A phone that shows each of `screens` for one look, and the last from then on. */
function phone(screens: Tree[][]): { device: unknown; taps: string[] } {
  const taps: string[] = []
  let look = 0
  return {
    taps,
    device: {
      assertVisible: async () => {},
      hierarchy: async () => ({
        children: screens[Math.min(look++, screens.length - 1)]
      }),
      tapOn: async (target: unknown) => {
        taps.push(JSON.stringify(target))
      }
    }
  }
}

async function failure(work: Promise<void>): Promise<string> {
  try {
    await work
  } catch (error) {
    return String(error)
  }
  return ''
}

describe('picking the newest item in the system photo picker', () => {
  for (const [clock, first, second] of [
    ['12-hour', 'Photo, December 23, 4:15 PM', 'Photo, December 17, 6:37 AM'],
    ['24-hour', 'Photo, 23 December, 16:15', 'Photo, 17 December, 06:37'],
    ['a video', 'Video, December 23, 4:15 PM, 8 seconds', 'Photo, December 17']
  ])
    it(`taps the first cell, not the grid that reads them all (${clock})`, async () => {
      const { device, taps } = phone([
        [COLLECTIONS, grid([first, second])],
        [APP]
      ])
      await pickNewest(device, 'ios', WAITS)
      expect(taps).to.have.length(1)
      expect(taps[0]).to.include('65,202')
    })

  it('taps an Android cell, whatever its type', async () => {
    const heading = { text: 'Photos', ...at(0, 60) }
    const cell = { text: 'Photo taken on Dec 5, 2026', ...at(0, 400) }
    const { device, taps } = phone([[heading, cell], [APP]])
    await pickNewest(device, 'android', WAITS)
    expect(taps).to.have.length(1)
    expect(taps[0]).to.include('65,465')
  })

  it('passes over iPhone cells that are not on the screen', async () => {
    const cell = (y: number, height = 130): Tree => ({
      type: 'Image',
      text: 'Photo, December 23, 4:15 PM',
      ...at(0, y, 130, height)
    })
    const screen = { type: 'Application', text: 'App', ...at(0, 0, 393, 852) }
    const { device, taps } = phone([
      [screen, COLLECTIONS, cell(-140), cell(130, 0), cell(268), cell(900)],
      [APP]
    ])
    await pickNewest(device, 'ios', WAITS)
    expect(taps).to.have.length(1)
    expect(taps[0]).to.include('65,333')
  })

  // iOS 27's limited-access card, as its title reads. No run has recorded
  // one yet, so these hold the rules the picker follows, not Apple's tree.
  const title = {
    type: 'StaticText',
    text: 'Private Access to Photos',
    ...at(16, 150, 250, 20)
  }
  for (const [kind, close] of [
    ['a named close control', { type: 'Button', text: 'Close' }],
    ['a close control with no label', { type: 'Button' }]
  ] as Array<[string, Tree]>)
    it(`closes a limited-access card that hides the grid by ${kind}`, async () => {
      const { device, taps } = phone([
        [COLLECTIONS, title, { ...close, ...at(350, 145, 30, 30) }],
        [COLLECTIONS, grid(['Photo, December 23, 4:15 PM'])],
        [APP]
      ])
      await pickNewest(device, 'ios', WAITS)
      expect(taps).to.have.length(2)
      expect(taps[0]).to.include('365,160')
      expect(taps[1]).to.include('65,202')
    })

  it('picks a cell below the card, not one the card covers', async () => {
    const cell = (y: number): Tree => ({
      type: 'Image',
      text: 'Photo, December 23, 4:15 PM',
      ...at(0, y, 130, 40)
    })
    const { device, taps } = phone([
      [COLLECTIONS, title, cell(125), cell(300)],
      [APP]
    ])
    await pickNewest(device, 'ios', WAITS)
    expect(taps).to.have.length(1)
    expect(taps[0]).to.include('65,320')
  })

  it('returns when the picker leaves after its wait has ended', async () => {
    const up = [COLLECTIONS, grid(['Photo, December 23, 4:15 PM'])]
    const { device, taps } = phone([up, [COLLECTIONS], [APP]])
    await pickNewest(device, 'ios', { ...WAITS, gone: 0 })
    expect(taps).to.have.length(1)
  })

  it('does not take an empty screen for a picker that left', async () => {
    const up = [COLLECTIONS, grid(['Photo, December 23, 4:15 PM'])]
    const { device } = phone([up, []])
    expect(await failure(pickNewest(device, 'ios', WAITS))).to.include(
      'stayed up after 1 taps'
    )
  })

  it('names the labels it saw when the picker shows no cell', async () => {
    const { device, taps } = phone([[COLLECTIONS]])
    const said = await failure(pickNewest(device, 'ios', WAITS))
    expect(said).to.include('showed no photo cell')
    expect(said).to.include('Collections')
    expect(taps).to.deep.equal([])
  })
})

describe('pressing Accept', () => {
  // What a Galaxy S23 reads with the keyboard away: Accept under the bar.
  const bar = { id: 'tab-bar-capsule', ...at(0, 1947, 1080, 186) }
  const pad = { type: 'Keyboard', ...at(0, 1314, 1080, 1026) }

  /**
   * A form whose Accept is at `y(look, swipes)`, and whose number pad closes
   * on a `hide`, on a `drag` that starts above it, or `never`; `answers`
   * false when the driver cannot say whether it is up.
   */
  function form(
    y: (look: number, swipes: number) => number,
    {
      tree = [bar],
      closes,
      answers = true
    }: {
      tree?: Tree[]
      closes?: 'hide' | 'drag' | 'never'
      answers?: boolean
    } = {}
  ): { device: unknown; did: string[] } {
    const did: string[] = []
    let look = 0
    let swipes = 0
    let up = closes != null
    return {
      did,
      device: {
        hierarchy: async () => ({
          children: [
            ...tree,
            ...(up && answers ? [pad] : []),
            { text: 'Accept', ...at(99, y(look++, swipes), 882, 144) }
          ]
        }),
        keyboardVisible: async () => {
          if (!answers) throw new Error('the driver cannot say')
          return { data: { visible: up } }
        },
        hideKeyboard: async () => {
          if (closes === 'hide') up = false
          did.push('hide')
        },
        swipe: async ({ start }: { start: string }) => {
          swipes++
          const above = Number(/,(\d+)%/.exec(start)?.[1]) < 56
          if (closes === 'drag' && above) up = false
          did.push(above ? 'drag' : 'swipe')
        },
        tapOn: async ({ point }: { point: string }) => {
          did.push(point)
        }
      }
    }
  }

  it('scrolls the button out from under the tab bar first', async () => {
    const { device, did } = form((_, swipes) => 2042 - 500 * swipes)
    await pressAccept(device, 1)
    expect(did).to.deep.equal(['swipe', '540,1614'])
  })

  it('presses where the button is clear, or no bar is drawn', async () => {
    const clear = form(() => 912)
    await pressAccept(clear.device, 1)
    expect(clear.did).to.deep.equal(['540,984'])
    const bare = form(() => 2042, { tree: [] })
    await pressAccept(bare.device, 1)
    expect(bare.did).to.deep.equal(['540,2114'])
  })

  it('puts the number pad away before it presses', async () => {
    const { device, did } = form(() => 912, { closes: 'hide' })
    await pressAccept(device, 1)
    expect(did).to.deep.equal(['hide', '540,984'])
  })

  it("drags away an iPhone's number pad, which no hide closes", async () => {
    const { device, did } = form(() => 912, { closes: 'drag' })
    await pressAccept(device, 1)
    expect(did).to.deep.equal(['hide', 'drag', '540,984'])
  })

  it('hides once when the driver cannot say whether the pad is up', async () => {
    const { device, did } = form(() => 912, { closes: 'hide', answers: false })
    await pressAccept(device, 1)
    expect(did).to.deep.equal(['hide', '540,984'])
  })

  it('waits for the button to stop moving', async () => {
    const { device, did } = form(look => Math.max(912, 1400 - 100 * look))
    await pressAccept(device, 1)
    expect(did).to.deep.equal(['540,984'])
  })

  it('fails rather than press the bar or a key', async () => {
    for (const [{ device, did }, why] of [
      [form(() => 2042), 'it is under the tab bar'],
      [form(() => 912, { closes: 'never' }), 'the keyboard is up']
    ] as const) {
      let error = ''
      await pressAccept(device, 1).catch((caught: unknown) => {
        error = String(caught)
      })
      expect(error).to.include(`never clear to press: ${why}`)
      expect(did.filter(step => step.includes(','))).to.deep.equal([])
    }
  })
})
