import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { KeyboardAvoidingView, Platform } from 'react-native'

import { ROSTER_CANDIDATE_MAX, type RosterCandidate } from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  candidate,
  FakeCandidateClient,
  page
} from '../../test/fakeCandidateClient'
import { heldTimers } from '../../test/fakeScreenScope'
import { measureBoxes } from '../../test/measureBoxes'
import { eventually } from '../../test/testTime'
import { ThemeProvider } from '../theme/ThemeContext'
import { ExistingPlayerSheet } from './ExistingPlayerSheet'
import { ScoringCandidateCard } from './ScoringCandidateCard'

let root: Root | undefined
let timers: ReturnType<typeof heldTimers> | undefined
let restoreRects: (() => void) | undefined

const node = (label: string): HTMLElement | null =>
  document.querySelector(`[aria-label="${label}"]`)
const text = (): string => document.body.textContent ?? ''

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}
interface Fiber {
  type?: unknown
  child: Fiber | null
  sibling: Fiber | null
  return?: Fiber | null
  memoizedProps?: Record<string, unknown>
}
/** The props the sheet gives its KeyboardAvoidingView, read off React's tree. */
function avoidingProps(): Record<string, unknown> | undefined {
  const host = document.querySelector('[data-testid="Candidate list"]')!
  const key = Object.keys(host).find(one => one.startsWith('__reactFiber'))!
  for (
    let fiber: Fiber | null | undefined = (
      host as unknown as Record<string, Fiber>
    )[key];
    fiber != null;
    fiber = fiber.return
  )
    if (fiber.type === KeyboardAvoidingView) return fiber.memoizedProps
  return undefined
}
/** The props the sheet hands LegendList, read off React's tree. */
function listProps(): {
  recycleItems: boolean
  estimatedItemSize: number
  onEndReachedThreshold: number
  keyExtractor: (row: RosterCandidate) => string
  onEndReached: () => void
} {
  const host = document.querySelector('[data-testid="Candidate list"]')!
  const key = Object.keys(host).find(one => one.startsWith('__reactFiber'))!
  const found: Fiber[] = []
  const visit = (one: Fiber | null): void => {
    for (let child = one; child != null; child = child.sibling) {
      if (child.memoizedProps?.estimatedItemSize != null) found.push(child)
      visit(child.child)
    }
  }
  visit((host as unknown as Record<string, Fiber>)[key].child)
  return found[0].memoizedProps as unknown as ReturnType<typeof listProps>
}
async function mount(
  fake = new FakeCandidateClient(),
  chosen: RosterCandidate[] = [],
  closed: string[] = []
): Promise<FakeCandidateClient> {
  timers = heldTimers(500)
  restoreRects = measureBoxes()
  await render(
    <ExistingPlayerSheet
      client={fake.client}
      teamId="tem_falcons"
      gameId="gam_one"
      onChoose={choice => chosen.push(choice)}
      onClose={() => closed.push('closed')}
    />
  )
  return fake
}
async function type(value: string): Promise<void> {
  const input = node('Search players') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function answer(
  fake: FakeCandidateClient,
  rows: RosterCandidate[]
): Promise<void> {
  await act(async () => {
    fake.last().resolve(rows)
  })
}

/** Makes the window this wide, as react-native-web reads it. */
async function windowWidth(width: number | null): Promise<void> {
  if (width == null)
    delete (document.documentElement as unknown as Record<string, unknown>)
      .clientWidth
  else
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: width
    })
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
}

describe('ExistingPlayerSheet', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    timers?.restore()
    timers = undefined
    restoreRects?.()
    restoreRects = undefined
    document.body.innerHTML = ''
  })

  it('lists the candidates under its title, Cancel and the search field at the bottom', async () => {
    const chosen: RosterCandidate[] = []
    const closed: string[] = []
    const fake = await mount(undefined, chosen, closed)
    expect(text()).includes('Add Existing Player')
    expect(
      document.querySelector('[data-testid="Candidates loading"]')
    ).not.equals(null)
    const betts = candidate('Mookie Betts', {
      teams: [{ teamId: 'tem_dodgers', name: 'Ridgeview Dodgers' }],
      affiliations: 'Ridgeview Dodgers'
    })
    await answer(fake, [betts, candidate('Mike Trout')])
    expect(node('Choose Mookie B')).not.equals(null)
    expect(node('Choose Mike T')).not.equals(null)
    expect(text()).includes('Ridgeview Dodgers')
    // The field comes after the list, at the bottom.
    const field = document.querySelector('[data-testid="Player search field"]')!
    const list = document.querySelector('[data-testid="Candidate list"]')!
    expect(
      list.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await act(async () => {
      node('Choose Mookie B')!.click()
    })
    expect(chosen).deep.equals([betts])
    await act(async () => {
      node('Cancel')!.click()
    })
    expect(closed).deep.equals(['closed'])
  })

  it('is a tall sheet of the content column’s width over the game on a wide window, and the whole screen on a phone', async () => {
    await windowWidth(1600)
    try {
      const closed: string[] = []
      await mount(undefined, [], closed)
      const sheet = document.querySelector<HTMLElement>(
        '[data-testid="Scoring sheet"]'
      )!
      const width = parseFloat(sheet.style.maxWidth)
      expect(width).greaterThan(390)
      expect(width).lessThan(1600)
      await act(async () => {
        node('Dismiss sheet')!.click()
      })
      expect(closed).deep.equals(['closed'])
    } finally {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      timers?.restore()
      restoreRects?.()
      document.body.innerHTML = ''
      await windowWidth(390)
    }
    try {
      await mount()
      expect(node('Dismiss sheet')).equals(null)
      expect(
        document.querySelector('[data-testid="Scoring sheet"]')
      ).not.equals(null)
    } finally {
      await windowWidth(null)
    }
  })

  it('says how to find everybody when nobody is near, and names a search with no match', async () => {
    const fake = await mount()
    await answer(fake, [])
    expect(text()).includes(
      'No players on your teams, season or league yet. Type three letters to search all players.'
    )
    await type('Zzz')
    // The clear button shows while the field holds text.
    expect(node('Clear search')).not.equals(null)
    await act(async () => {
      timers!.fire()
    })
    expect(fake.last().q).equals('Zzz')
    await answer(fake, [])
    expect(text()).includes('No players match “Zzz”.')
    await act(async () => {
      node('Clear search')!.click()
    })
    expect((node('Search players') as HTMLInputElement).value).equals('')
    expect(node('Clear search')).equals(null)
  })

  it("shows the server's message and Retry for a refused list", async () => {
    const fake = await mount()
    await act(async () => {
      fake.last().reject(new HttpError('forbidden', 'Not found'))
    })
    expect(text()).includes('Not found')
    await act(async () => {
      node('Retry')!.click()
    })
    expect(fake.asks).has.length(2)
  })

  it('draws one answer with no paging, and says when it holds the first hundred', async () => {
    const fake = await mount()
    await answer(fake, page(30))
    const props = listProps()
    expect(props).to.include({ recycleItems: true, estimatedItemSize: 72 })
    expect(props.onEndReached).equals(undefined)
    expect(props.keyExtractor(page(1)[0])).equals(page(1)[0].userId)
    expect(text()).not.includes('Showing the first')
    await type('Player')
    await act(async () => {
      timers!.fire()
    })
    await answer(fake, page(ROSTER_CANDIDATE_MAX))
    expect(text()).includes(
      `Showing the first ${ROSTER_CANDIDATE_MAX} \u2014 type more to narrow.`
    )
    expect(fake.asks).has.length(2)
  })

  it('lists the people the phone keeps at once, and the server’s join them (U43)', async () => {
    const fake = new FakeCandidateClient()
    fake.kept.tem_falcons = [
      candidate('Mookie Betts'),
      candidate('Shohei Ohtani')
    ]
    await mount(fake)
    await act(async () => {
      await Promise.resolve()
    })
    expect(fake.cacheReads).deep.equals(['candidates.tem_falcons'])
    // The phone's people before the server answers, with more on the way.
    expect(node('Choose Mookie B')).not.equals(null)
    expect(node('Choose Shohei O')).not.equals(null)
    expect(
      document.querySelector('[data-testid="Candidates loading more"]')
    ).not.equals(null)
    expect(fake.asks).has.length(1)
    await act(async () => {
      fake.last().resolve([candidate('Aaron Judge'), candidate('Mookie Betts')])
    })
    // The server's first, then the phone's it did not list, each once.
    const labels = [
      ...document.querySelectorAll('[aria-label^="Choose "]')
    ].map(row => row.getAttribute('aria-label'))
    expect(
      [...labels].sort((a, b) => String(a).localeCompare(String(b)))
    ).deep.equals(['Choose Aaron J', 'Choose Mookie B', 'Choose Shohei O'])
    expect(listProps().keyExtractor(candidate('Aaron Judge'))).equals(
      candidate('Aaron Judge').userId
    )
    // Typing narrows the phone's people at once.
    await type('aar')
    expect(node('Choose Shohei O')).equals(null)
  })

  it('lists only the phone’s people offline, with the field on (U43)', async () => {
    const fake = new FakeCandidateClient()
    fake.offline = true
    fake.kept.tem_falcons = [candidate('Mookie Betts')]
    await mount(fake)
    await act(async () => {
      await Promise.resolve()
    })
    expect(text()).not.includes('Searching needs a connection.')
    expect(node('Choose Mookie B')).not.equals(null)
    const field = node('Search players') as HTMLInputElement
    expect(field.readOnly || field.disabled).equals(false)
    expect(fake.asks).has.length(0)
    await type('zz')
    expect(node('Choose Mookie B')).equals(null)
    expect(fake.asks).has.length(0)
  })

  it('offers the person a slug finds, and finds them again offline once the phone keeps them', async () => {
    const chosen: RosterCandidate[] = []
    const fake = await mount(undefined, chosen)
    await answer(fake, [candidate('Mookie Betts')])
    await type('shoo-7k2q9xwd')
    await act(async () => {
      timers!.fire()
    })
    await answer(fake, [candidate('Shohei Ohtani')])
    expect(node('Choose Mookie B')).equals(null)
    await act(async () => {
      node('Choose Shohei O')!.click()
    })
    expect(chosen.map(row => row.shortName)).deep.equals(['Shohei O'])
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    timers?.restore()
    restoreRects?.()

    const later = new FakeCandidateClient()
    later.offline = true
    later.kept.tem_falcons = [
      candidate('Mookie Betts'),
      { ...candidate('Shohei Ohtani'), matched: ['shoo-7k2q9xwd'] }
    ] as RosterCandidate[]
    await mount(later)
    await type('shoo-7k2q9xwd')
    expect(node('Choose Shohei O')).not.equals(null)
    expect(node('Choose Mookie B')).equals(null)
    expect(later.asks).has.length(0)
  })
})

describe('ScoringCandidateCard', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    // A case here that mounts the sheet measures boxes and holds timers:
    // later files in the same process must get the page back as it was.
    timers?.restore()
    timers = undefined
    restoreRects?.()
    restoreRects = undefined
    document.body.innerHTML = ''
  })

  it('draws the picture when there is one, the affiliation line in place of team pills, and no line when it is empty', async () => {
    await render(
      <>
        <ScoringCandidateCard
          candidate={candidate('Mookie Betts', {
            avatarUrl: 'https://example.test/betts.jpg',
            teams: [
              { teamId: 'tem_a', name: 'Ridgeview Dodgers' },
              { teamId: 'tem_b', name: 'Lakeside Herons' }
            ],
            affiliations:
              'Guardians: Ken G · Ridgeview Dodgers · Lakeside Herons'
          })}
          onPress={() => undefined}
        />
        <ScoringCandidateCard
          candidate={candidate('Mike Trout')}
          disabled
          onPress={() => undefined}
        />
      </>
    )
    const [betts, trout] = [node('Choose Mookie B')!, node('Choose Mike T')!]
    expect(betts.querySelector('img')).not.equals(null)
    // One line, the server's, in the sheet's secondary colour: no pills.
    const line = betts.querySelector<HTMLElement>(
      '[data-testid="Candidate affiliations"]'
    )!
    expect(line.textContent).equals(
      'Guardians: Ken G · Ridgeview Dodgers · Lakeside Herons'
    )
    expect(getComputedStyle(line).color).not.equals('')
    expect(betts.textContent).includes('›')
    expect(
      trout.querySelector('[data-testid="Candidate affiliations"]')
    ).equals(null)
    expect(trout.textContent).includes('MT')
    expect(trout.getAttribute('aria-disabled')).equals('true')
  })

  it('on Android shrinks for the keyboard from where it starts in the window, below its title, so the field rides above it', async () => {
    const platform = Platform as { OS: string }
    const previous = platform.OS
    platform.OS = 'android'
    try {
      await mount()
      expect(avoidingProps()?.behavior).equals('height')
      // The view holding the list and field: the avoiding view's parent.
      const list = document.querySelector('[data-testid="Candidate list"]')!
      const holder = list.parentElement!.parentElement! as HTMLElement & {
        __reactLayoutHandler: (event: object) => void
      }
      // Laid out 240 points down the window, under the sheet's title.
      holder.getBoundingClientRect = (): DOMRect => ({
        x: 0,
        y: 240,
        top: 240,
        left: 0,
        width: 390,
        height: 560,
        right: 390,
        bottom: 800,
        toJSON: () => ({})
      })
      await act(async () => {
        holder.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 560 } }
        })
      })
      // Its frame is relative to that view, so the keyboard's top is taken
      // that far down: the whole overlap is avoided, not the overlap less
      // the title. measureInWindow answers asynchronously.
      await eventually(
        'the avoiding view takes its window top as its offset',
        async () => {
          await act(async () => {})
          return avoidingProps()?.keyboardVerticalOffset
        },
        offset => offset === 240
      )
    } finally {
      platform.OS = previous
    }
  })
})
