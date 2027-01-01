import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { KeyboardAvoidingView, Platform } from 'react-native'

import { ROSTER_CANDIDATE_MAX, type RosterCandidate } from '../../common/api'
import { HttpError } from '../../common/errors'
import { pass } from '../../test/easedIn'
import {
  candidate,
  FakeCandidateClient,
  FakeCandidateSearch,
  page
} from '../../test/fakeCandidateClient'
import { heldTimers } from '../../test/fakeScreenScope'
import {
  endModalAnimations,
  preferMotion,
  restoreMotion
} from '../../test/heldSheets'
import { measureBoxes } from '../../test/measureBoxes'
import { takeTime } from '../../test/realTimings'
import { eventually } from '../../test/testTime'
import { ModalPresenceProvider } from '../components/modalPresence'
import { SearchSocketFactoryContext } from '../hooks/searchSocketFactory'
import { ThemeProvider } from '../theme/ThemeContext'
import { ExistingPlayerSheet } from './ExistingPlayerSheet'
import { ScoringCandidateCard } from './ScoringCandidateCard'
import { ScoringSheet } from './ScoringSheet'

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
  const host = document.querySelector('[data-testid="Player search field"]')!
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
/** The box the search field stands in, and a layout of it at a height. */
function fieldBox(): {
  box: HTMLElement
  lay: (height: number) => Promise<void>
} {
  const host = document.querySelector('[data-testid="Player search field"]')!
  const key = Object.keys(host).find(one => one.startsWith('__reactFiber'))!
  let fiber: Fiber | null | undefined = (
    host as unknown as Record<string, Fiber>
  )[key]
  while (
    fiber != null &&
    (fiber.memoizedProps?.pointerEvents !== 'box-none' ||
      fiber.memoizedProps.onLayout == null)
  )
    fiber = fiber.return
  const laidOut = fiber!.memoizedProps!.onLayout as (event: unknown) => void
  let box = host.parentElement!
  while (window.getComputedStyle(box).bottom !== '0px') box = box.parentElement!
  return {
    box,
    lay: async height => {
      await act(async () => {
        laidOut({ nativeEvent: { layout: { height } } })
      })
    }
  }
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
      'No players on your teams, division or league yet. Type three letters to search all players.'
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
    // The button fades out with the text.
    await pass(200)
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
    await pass(200)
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
    await pass(200)
    expect(node('Choose Mookie B')).equals(null)
    expect(fake.asks).has.length(0)
  })

  it('leaves its list the room the field takes, also while the field is away', async () => {
    const fake = await mount()
    await answer(fake, [candidate('Mookie Betts')])
    // What the list is drawn with, its content's room under the last row.
    const leaves = (px: number): boolean =>
      [...document.querySelectorAll('[data-testid="Candidate list"] *')].some(
        part => window.getComputedStyle(part).paddingBottom === `${px}px`
      )
    const { lay } = fieldBox()
    expect(leaves(60)).equals(true)
    await lay(60)
    expect(leaves(72)).equals(true)
    await lay(0)
    expect(leaves(72)).equals(true)
  })
})

describe('ExistingPlayerSheet motion', function () {
  let atOnce: (() => void) | undefined
  afterEach(async () => {
    atOnce?.()
    atOnce = undefined
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    timers?.restore()
    timers = undefined
    restoreRects?.()
    restoreRects = undefined
    restoreMotion()
    document.body.innerHTML = ''
  })
  const spinner = (): Element | null =>
    document.querySelector('[data-testid="Candidates loading"]')
  /** The layer of the box a node is drawn in. */
  const layerOf = (one: Element): HTMLElement =>
    one.closest<HTMLElement>('[style*="opacity"][style*="absolute"]')!

  it('cross-fades its spinner, list and message in one box', async () => {
    preferMotion(false)
    const fake = await mount()
    const waiting = spinner()!
    // The box in the commit that begins the fade, before any frame of it:
    // on a busy machine the fade can be over by the test's next line.
    const old = layerOf(waiting)
    const crossing = old.parentElement!
    let began: { waits: boolean; next: Element; opacity: number } | undefined
    const watch = new window.MutationObserver(() => {
      if (began != null || old.getAttribute('aria-hidden') !== 'true') return
      const next = crossing.lastElementChild as HTMLElement
      began = {
        waits: waiting.isConnected && crossing.contains(old),
        next,
        opacity: Number(next.style.opacity)
      }
    })
    watch.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true
    })
    await answer(fake, [candidate('Mookie Betts')])
    watch.disconnect()
    expect(began?.waits, 'fading out').equals(true)
    const row = node('Choose Mookie B')!
    expect(layerOf(row)).equals(began!.next).and.not.equals(old)
    expect(began!.opacity).lessThan(1)
    await pass(200)
    expect(waiting.isConnected).equals(false)
    expect(layerOf(row).style.opacity).equals('1')
    const list = document.querySelector('[data-testid="Candidate list"]')!
    // More rows join the same list.
    await type('Moo')
    expect(document.querySelector('[data-testid="Candidate list"]')).equals(
      list
    )
    await act(async () => {
      timers!.fire()
    })
    await answer(fake, [])
    expect(text()).includes('No players match “Moo”.')
    if (row.isConnected)
      expect(window.getComputedStyle(layerOf(row)).pointerEvents).equals('none')
    await pass(200)
    expect(node('Choose Mookie B')).equals(null)
  })

  it('never fades people the phone lists into themselves as they are searched for', async () => {
    preferMotion(false)
    const betts = candidate('Mookie Betts')
    const fake = new FakeCandidateClient()
    fake.kept.tem_falcons = [betts]
    await mount(fake)
    await answer(fake, [betts])
    await pass(200)
    const layer = layerOf(node('Choose Mookie B')!)
    const box = layer.parentElement!
    const settle = async (): Promise<void> => {
      await act(async () => {
        timers!.fire()
      })
    }
    await type('Moo')
    await settle()
    expect(fake.last().q).equals('Moo')
    expect([...box.children], 'as it is asked').deep.equals([layer])
    // Others join the same list.
    await answer(fake, [betts, candidate('Mookie Wilson')])
    expect([...box.children], 'as it is answered').deep.equals([layer])
    expect(layer.style.opacity).equals('1')
    expect(node('Choose Mookie W')).not.equals(null)
    // Somebody else's search gives way to a spinner, then to its own list.
    await type('Springer')
    await settle()
    await answer(fake, [candidate('George Springer')])
    await pass(200)
    expect(layer.isConnected).equals(false)
    expect(node('Choose George S')).not.equals(null)
  })

  it('keeps one list through searches that find other people, and fades their rows out before the new ones come', async () => {
    preferMotion(false)
    const people = [
      candidate('Mookie Betts'),
      candidate('Mookie Wilson'),
      candidate('George Springer')
    ]
    const search = new FakeCandidateSearch(frame =>
      people.filter(one =>
        one.shortName.toLowerCase().startsWith(frame.text.toLowerCase())
      )
    )
    const fake = new FakeCandidateClient()
    fake.kept.tem_falcons = people
    timers = heldTimers(500)
    restoreRects = measureBoxes()
    await render(
      <SearchSocketFactoryContext.Provider value={search.factory}>
        <ExistingPlayerSheet
          client={fake.client}
          teamId="tem_falcons"
          onChoose={() => undefined}
          onClose={() => undefined}
        />
      </SearchSocketFactoryContext.Provider>
    )
    await pass(200)
    const list = document.querySelector('[data-testid="Candidate list"]')!
    expect(node('Choose Mookie B')).not.equals(null)
    await type('Geo')
    // They stand as they were while they fade.
    expect(node('Choose Mookie B')).not.equals(null)
    await pass(600)
    expect(node('Choose Mookie B')).equals(null)
    expect(node('Choose George S')).not.equals(null)
    await type('Moo')
    await pass(600)
    expect(node('Choose Mookie W')).not.equals(null)
    expect(node('Choose George S')).equals(null)
    expect(document.querySelector('[data-testid="Candidate list"]')).equals(
      list
    )
  })

  it('fades the phone’s own rows as the search changes, before the typing pauses', async () => {
    preferMotion(false)
    const fake = new FakeCandidateClient()
    fake.kept.tem_falcons = [
      candidate('Mookie Betts'),
      candidate('Mookie Wilson'),
      candidate('George Springer')
    ]
    // Asked over HTTP, half a second after the last key: held, it never is.
    await mount(fake)
    await pass(200)
    expect(node('Choose Mookie B')).not.equals(null)
    await type('Geo')
    // They stand as they were while they fade.
    expect(node('Choose Mookie B')).not.equals(null)
    await pass(600)
    expect(node('Choose Mookie B')).equals(null)
    expect(node('Choose George S')).not.equals(null)
  })

  it('hides its field while a sheet over it is drawn, its slide out included', async () => {
    preferMotion(false)
    atOnce = takeTime()
    timers = heldTimers(500)
    restoreRects = measureBoxes()
    const fake = new FakeCandidateClient()
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const draw = async (over: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <ModalPresenceProvider>
              <ExistingPlayerSheet
                client={fake.client}
                teamId="tem_falcons"
                onChoose={() => undefined}
                onClose={() => undefined}
              >
                {over && (
                  <ScoringSheet title="Over" onClose={() => undefined}>
                    {null}
                  </ScoringSheet>
                )}
              </ExistingPlayerSheet>
            </ModalPresenceProvider>
          </ThemeProvider>
        )
      })
    }
    await draw(false)
    expect(node('Search players')).not.equals(null)
    // Its box keeps its height for as long as the field is away: the field
    // fades out of the page's flow, and would drop with an empty box's top.
    const { box, lay } = fieldBox()
    const kept = (): string => window.getComputedStyle(box).minHeight
    await lay(60)
    expect(kept(), 'free to change size on show').not.equals('60px')
    await draw(true)
    expect(kept(), 'as the field begins to go').equals('60px')
    await pass(200)
    expect(node('Search players')).equals(null)
    expect(kept(), 'while it is away').equals('60px')
    expect(window.getComputedStyle(box).pointerEvents).equals('none')
    await draw(false)
    await pass(200)
    expect(text()).includes('Over')
    expect(node('Search players'), 'the sheet is still leaving').equals(null)
    await act(async () => {
      endModalAnimations()
    })
    expect(text()).not.includes('Over')
    expect(node('Search players')).not.equals(null)
    expect(kept(), 'back on show').not.equals('60px')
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
      let shell: Element | null = document.querySelector(
        '[data-testid="Player search field"]'
      )
      while (
        shell != null &&
        shell.parentElement?.dataset.testid !== 'Scoring sheet content'
      )
        shell = shell.parentElement
      const holder = shell as HTMLElement & {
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
