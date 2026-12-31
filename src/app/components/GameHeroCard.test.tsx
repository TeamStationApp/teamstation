import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'

import { crossed, reads } from '../../test/crossFadeDom'
import { layOutAll as layOutEvery, pass } from '../../test/easedIn'
import { leaves, seenDuring } from '../../test/fadingCopy'
import { layOutAll } from '../../test/gameFormDom'
import { laidOut } from '../../test/laidOut'
import { rememberMotion, restoreMotion } from '../../test/motionPreference'
import { steadily } from '../../test/steadyClock'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { GameHeroCard, type GameHeroCardProps } from './GameHeroCard'
import { teamTint } from './teamTile'
import { type PaneFrame, PaneFrameProvider } from './useBreakpoint'

let root: Root | undefined
let host: HTMLElement | undefined

async function render(element: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  return host
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

/** The tile around `letters`. */
function tileOf(container: HTMLElement, letters: string): HTMLElement {
  const tile = leaf(container, letters)?.parentElement
  if (tile == null) throw new Error(`no tile with ${letters}`)
  return tile
}

function leaf(container: HTMLElement, text: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>('*')).find(
    node => node.children.length === 0 && node.textContent === text
  )
}

function hex(color: string): string {
  const parts = color.match(/\d+/g)?.slice(0, 3) ?? []
  return `#${parts.map(part => Number(part).toString(16).padStart(2, '0')).join('')}`.toUpperCase()
}

const oct4 = {
  awayName: 'Badgers (Ripken)',
  homeName: 'Amber Gardens',
  awayScore: null,
  homeScore: null,
  status: 'LIVE',
  compact: true,
  date: 'SUN, OCT 4',
  awayTeamId: 'tem_UvWF6hQArBXKj30H',
  homeTeamId: 'tem_vShybFtE3zX82D8W',
  awayLogoUrl: 'https://example.com/badgers.png',
  homeLogoUrl: null
}

describe('GameHeroCard', function () {
  it('labels pending approval in the status position and suppresses final scores and winner treatment', async function () {
    const container = await render(
      <GameHeroCard
        {...oct4}
        pendingApproval
        live
        awayScore={4}
        homeScore={0}
        status="FINAL"
        winner="away"
      />
    )
    expect(container.textContent).includes('Pending approval')
    expect(leaf(container, 'FINAL')).equals(undefined)
    expect(leaf(container, '4')).equals(undefined)
    expect(container.querySelector('[aria-label="Live now"]')).equals(null)
  })
  it('places a pending chip above a retained recording instead of a final-score overlay', async function () {
    const container = await render(
      <GameHeroCard
        {...oct4}
        compact={false}
        posterUrl="https://example.com/recording.png"
        pendingApproval
        awayScore={4}
        homeScore={0}
        status="FINAL"
      />
    )
    const chip = leaf(container, 'Pending approval')!.parentElement!
    expect(getComputedStyle(chip).position).equals('absolute')
    expect(getComputedStyle(chip).top).not.equals('')
    expect(container.textContent).not.includes('FINAL')
    expect(container.textContent).not.includes('Badgers (Ripken) 4')
  })
  for (const stacked of [true, false])
    it(`crosses the scores and moves the winner’s star as an official result is recorded, the sides ${stacked ? 'stacked' : 'across the card'}`, async function () {
      const card = (
        homeScore: number,
        winner: 'away' | 'home'
      ): React.ReactElement => (
        <ThemeProvider>
          <PaneFrameProvider
            frame={{ x: 0, y: 0, width: stacked ? 390 : 1200, height: 800 }}
          >
            <GameHeroCard
              {...oct4}
              status="FINAL"
              awayScore={4}
              homeScore={homeScore}
              winner={winner}
            />
          </PaneFrameProvider>
        </ThemeProvider>
      )
      const container = await render(card(2, 'away'))
      // Drawn again as it is drawn below, with no provider around its own.
      await act(async () => {
        root?.render(card(2, 'away'))
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      const stars = (): string[] =>
        [...container.querySelectorAll('[data-testid="game-hero-star"]')].map(
          star => star.textContent ?? ''
        )
      expect(stars().map(star => star.includes('★'))).deep.equals([true, false])
      expect(
        await crossed(
          async () => {
            await act(async () => {
              root?.render(card(7, 'home'))
            })
          },
          reads('2'),
          reads('7')
        )
      ).equals(true)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      expect(stars().map(star => star.includes('★'))).deep.equals([false, true])
    })

  it('gives a side with no logo a tile of its initials in its team id’s colour', async function () {
    const container = await render(<GameHeroCard {...oct4} />)
    const tile = tileOf(container, 'AG')
    expect(hex(getComputedStyle(tile).backgroundColor)).equals(
      teamTint(oct4.homeTeamId)
    )
  })

  it('shows a live game as the red live pill on the date’s line, and nowhere between the teams', async function () {
    const container = await render(<GameHeroCard {...oct4} live />)
    const pill = container.querySelector<HTMLElement>('[aria-label="Live now"]')
    if (pill == null) throw new Error('no live pill')
    expect(pill.textContent).equals('live')
    expect(leaf(container, 'LIVE')).equals(undefined)
    const date = leaf(container, 'SUN, OCT 4')
    if (date == null) throw new Error('no date')
    // The line that holds both holds neither team.
    let row: Element | null = pill
    while (row != null && !row.contains(date)) row = row.parentElement
    for (const team of [oct4.awayName, oct4.homeName])
      expect(row?.textContent).not.includes(team)
  })

  it('has the date and the ground give way to the status and the gear', async function () {
    const container = await render(
      <GameHeroCard {...oct4} venue="Field 1" onSettings={() => undefined} />
    )
    const status = container.querySelector('[data-testid="game-hero-status"]')!
    const row = status.parentElement!.parentElement!
    const [words, actions] = Array.from(row.children)
    expect(words.contains(leaf(container, 'SUN, OCT 4')!)).equals(true)
    expect(getComputedStyle(words).flexShrink).equals('1')
    expect(getComputedStyle(actions).flexShrink).equals('0')
  })

  it('keeps the status chip for a game that is not live', async function () {
    const container = await render(<GameHeroCard {...oct4} status="FINAL" />)
    expect(container.querySelector('[aria-label="Live now"]')).equals(null)
    expect(leaf(container, 'FINAL')).not.equals(undefined)
  })

  it('cross-fades the status pill’s words when a forfeit arrives, and draws the last ones as it goes', async function () {
    const container = await render(<GameHeroCard {...oct4} status="FINAL" />)
    const show = async (status: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GameHeroCard {...oct4} status={status} />
          </ThemeProvider>
        )
      })
    }
    const drawn = (words: string, going: boolean): boolean =>
      Array.from(container.querySelectorAll('*')).some(
        node =>
          node.children.length === 0 &&
          node.textContent === words &&
          (node.closest('[aria-hidden="true"]') != null) === going
      )
    await show('DBL FORFEIT')
    expect(drawn('FINAL', true)).equals(true)
    expect(drawn('DBL FORFEIT', false)).equals(true)
    await layOutAll()
    await show('')
    expect(drawn('DBL FORFEIT', false)).equals(false)
    expect(drawn('DBL FORFEIT', true)).equals(true)
  })

  for (const [width, fades] of [
    [390, true],
    [1280, false]
  ] as const)
    it(`${fades ? 'cross-fades' : 'leaves alone'} the date and time as the gear comes beside them, ${width} points wide`, async function () {
      const card = (onSettings?: () => void): React.ReactElement => (
        <PaneFrameProvider frame={{ x: 0, y: 0, width, height: 800 }}>
          <GameHeroCard
            {...oct4}
            dateLines={['Tuesday, March 2', '6:00 PM – 8:00 PM']}
            onSettings={onSettings}
          />
        </PaneFrameProvider>
      )
      const container = await render(card())
      const times = (going: boolean): number =>
        [
          ...container.querySelectorAll('[data-testid="event-hero-time"]')
        ].filter(
          line => (line.closest('[aria-hidden="true"]') != null) === going
        ).length
      expect(times(false)).equals(1)
      await act(async () => {
        root!.render(<ThemeProvider>{card(() => undefined)}</ThemeProvider>)
      })
      expect(times(false), 'the lines beside the gear').equals(1)
      expect(times(true), 'the lines as they stood').equals(fades ? 1 : 0)
    })

  for (const [width, fades] of [
    [390, true],
    [1280, false]
  ] as const)
    it(`${fades ? 'cross-fades' : 'leaves alone'} the date and time once the pill beside them has gone, ${width} points wide`, async function () {
      const card = (status: string): React.ReactElement => (
        <PaneFrameProvider frame={{ x: 0, y: 0, width, height: 800 }}>
          <GameHeroCard
            {...oct4}
            dateLines={['Tuesday, March 2', '6:00 PM – 8:00 PM']}
            status={status}
          />
        </PaneFrameProvider>
      )
      const container = await render(card('FORFEIT 7–0'))
      await layOutAll()
      const pill = (): boolean => container.textContent!.includes('FORFEIT 7–0')
      const seen = await seenDuring(
        async () => {
          await act(async () => {
            root!.render(<ThemeProvider>{card('')}</ThemeProvider>)
          })
          for (let waited = 0; pill() && waited < 5000; waited += 20)
            await act(async () => {
              await new Promise(resolve => setTimeout(resolve, 20))
            })
        },
        () => ({
          pill: pill(),
          leaving: [
            ...container.querySelectorAll('[data-testid="event-hero-time"]')
          ].some(line => line.closest('[aria-hidden="true"]') != null)
        })
      )
      expect(pill(), 'the pill').equals(false)
      expect(
        seen.some(at => at.pill && at.leaving),
        'while the pill takes its room'
      ).equals(false)
      expect(
        seen.some(at => !at.pill && at.leaving),
        'once it has gone'
      ).equals(fades)
    })

  it('keeps the picture for a side with a logo', async function () {
    const container = await render(<GameHeroCard {...oct4} />)
    expect(leaf(container, 'BR')).equals(undefined)
    expect(container.innerHTML).includes('badgers.png')
  })

  it('colours a tile by its team id', async function () {
    const container = await render(
      <GameHeroCard {...oct4} awayLogoUrl={null} />
    )
    const tile = tileOf(container, 'BR')
    expect(hex(getComputedStyle(tile).backgroundColor)).equals(
      teamTint(oct4.awayTeamId)
    )
  })

  it('draws a renamed team on the same colour', async function () {
    const container = await render(
      <GameHeroCard {...oct4} awayName="Demo Comets" awayLogoUrl={null} />
    )
    expect(
      hex(getComputedStyle(tileOf(container, 'DC')).backgroundColor)
    ).equals(teamTint(oct4.awayTeamId))
  })

  /** The rule above the summary: a top border on the card's last block. */
  function separators(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>('div')).filter(
      node => getComputedStyle(node).borderTopWidth === '1px'
    )
  }

  it('draws a member’s summary under a rule', async function () {
    const line = { h: 7, bb: 2, k: 3, hr: 1, e: 0, kDef: 4 }
    const container = await render(
      <GameHeroCard {...oct4} teamStats={{ away: line, home: null }} />
    )
    expect(container.textContent).includes('7 H · 2 BB · 3 K · 1 HR')
    // The summary's block is the one carrying the rule.
    expect(
      separators(container).some(node =>
        (node.textContent ?? '').startsWith('Badgers (Ripken)7 H')
      )
    ).equals(true)
  })

  for (const [why, teamStats] of [
    ['a non-member’s card, which is given none', null],
    ['a game whose plays were never counted', { away: null, home: null }]
  ] as const)
    it(`leaves out the summary and its rule for ${why}`, async function () {
      const withSummary = await render(
        <GameHeroCard
          {...oct4}
          teamStats={{
            away: { h: 7, bb: 2, k: 3, hr: 1, e: 0, kDef: 4 },
            home: null
          }}
        />
      )
      const ruled = separators(withSummary).length
      await act(async () => root?.unmount())
      host?.remove()
      const container = await render(
        <GameHeroCard
          {...oct4}
          awayScore={3}
          homeScore={5}
          status="FINAL"
          awayRecord="0–2"
          homeRecord="2–0"
          teamStats={teamStats}
        />
      )
      // The score and the records stay.
      for (const words of ['3', '5', 'Away · 0–2', 'Home · 2–0'])
        expect(leaf(container, words), words).not.equals(undefined)
      expect(container.textContent).not.includes(' H · ')
      expect(container.textContent).not.includes('Def:')
      expect(separators(container).length).equals(ruled - 1)
    })

  it('opens a side’s team from its tile as well as its name', async function () {
    const opened: string[] = []
    const container = await render(
      <GameHeroCard
        {...oct4}
        onOpenAwayTeam={() => opened.push('away')}
        onOpenHomeTeam={() => opened.push('home')}
      />
    )
    const marks = Array.from(
      container.querySelectorAll<HTMLElement>('[aria-label="Amber Gardens"]')
    )
    expect(marks.length).at.least(1)
    await act(async () => {
      marks[0].click()
    })
    expect(opened).deep.equals(['home'])
  })

  describe('the game hero’s Live / Replay row', function () {
    const replay = {
      kind: 'replay' as const,
      label: 'Replay',
      onPress: () => undefined
    }
    const actions = <div data-testid="game-hero-actions">Score</div>

    for (const [layout, extra] of [
      ['compact', { compact: true }],
      [
        'poster',
        { compact: false, posterUrl: 'https://example.com/recording.png' }
      ]
    ] as const)
      it(`is the card’s last row, after the actions and centred, in the ${layout} layout`, async function () {
        const container = await render(
          <GameHeroCard
            {...oct4}
            {...extra}
            testID="event-hero"
            actions={actions}
            replay={replay}
          />
        )
        const card = container.querySelector<HTMLElement>(
          '[data-testid="event-hero"]'
        )!
        const children = Array.from(card.children)
        const outer = children[children.length - 1] as HTMLElement
        expect(
          children[children.length - 2].querySelector(
            '[data-testid="game-hero-actions"]'
          )
        ).not.equals(null)
        const row = outer.querySelector<HTMLElement>(
          '[data-testid="game-hero-replay-row"]'
        )!
        expect(
          getComputedStyle(
            row.firstElementChild!.firstElementChild!.firstElementChild!
          ).alignItems
        ).equals('center')
        // The actions row holds it off what is above.
        expect(getComputedStyle(row).paddingTop).equals('0px')
        expect(getComputedStyle(row).paddingBottom).not.equals('0px')
        expect(
          row.querySelector('[data-testid="game-hero-replay"]')?.textContent
        ).equals('Replay')
      })

    const stats = { h: 7, bb: 2, k: 5, hr: 1, e: 0, kDef: 4 }
    for (const [under, extra] of [
      ['the score rows', {}],
      ['the stats line', { teamStats: { away: stats, home: stats } }],
      [
        'the poster’s stats line',
        {
          compact: false,
          posterUrl: 'https://example.com/recording.png',
          teamStats: { away: stats, home: stats }
        }
      ]
    ] as const)
      it(`takes no top inset under ${under}, which already ends in the inset`, async function () {
        const container = await render(
          <GameHeroCard {...oct4} {...extra} replay={replay} />
        )
        const row = container.querySelector<HTMLElement>(
          '[data-testid="game-hero-replay-row"]'
        )!
        expect(getComputedStyle(row).paddingTop).equals('0px')
        expect(getComputedStyle(row).paddingBottom).not.equals('0px')
      })

    it('holds the stats and the button in the card’s inset on a phone, where what eases them takes room around itself', async function () {
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
      try {
        const container = await render(
          <GameHeroCard
            {...oct4}
            teamStats={{ away: stats, home: stats }}
            replay={replay}
          />
        )
        for (const part of ['game-hero-stats', 'game-hero-replay-row']) {
          const held = container.querySelector<HTMLElement>(
            `[data-testid="${part}"]`
          )!
          const inner = held.parentElement!
          // The room it takes is given back inside, all round.
          for (const side of ['Left', 'Right', 'Top', 'Bottom'] as const) {
            const taken = getComputedStyle(inner.parentElement!)
            const given = getComputedStyle(inner)
            expect(taken[`margin${side}`], `${part} ${side}`).equals('-8px')
            expect(given[`padding${side}`], `${part} ${side}`).equals('8px')
          }
          const insets = getComputedStyle(held)
          expect(insets.paddingLeft, part).equals('16px')
          expect(insets.paddingRight, part).equals('16px')
          expect(insets.paddingBottom, part).equals('16px')
        }
      } finally {
        Object.defineProperty(Platform, 'OS', os)
      }
    })

    it('takes a top inset of its own straight under the poster', async function () {
      const container = await render(
        <GameHeroCard
          {...oct4}
          compact={false}
          posterUrl="https://example.com/recording.png"
          replay={replay}
        />
      )
      const row = container.querySelector<HTMLElement>(
        '[data-testid="game-hero-replay-row"]'
      )!
      expect(getComputedStyle(row).paddingTop).not.equals('0px')
      expect(getComputedStyle(row).paddingTop).equals(
        getComputedStyle(row).paddingBottom
      )
    })

    it('leaves a live game’s status slot empty with no live label', async function () {
      const container = await render(
        <GameHeroCard {...oct4} live liveLabel={false} />
      )
      expect(container.querySelector('[aria-label="Live now"]')).equals(null)
      expect(leaf(container, 'LIVE')).equals(undefined)
    })

    it('keeps the inline live label by default, as the home screen draws it', async function () {
      const container = await render(<GameHeroCard {...oct4} live />)
      expect(container.querySelector('[aria-label="Live now"]')).not.equals(
        null
      )
      expect(
        container.querySelector('[data-testid="game-hero-replay-row"]')
      ).equals(null)
    })

    it('keeps a game that is not live its status chip with no live label', async function () {
      const container = await render(
        <GameHeroCard {...oct4} status="FINAL" liveLabel={false} />
      )
      expect(leaf(container, 'FINAL')).not.equals(undefined)
    })
  })

  describe('following a reopen and an End Game', function () {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- restored below
    const query = AccessibilityInfo.isReduceMotionEnabled
    let restore: () => void = () => undefined
    beforeEach(() => {
      restore = laidOut()
      AccessibilityInfo.isReduceMotionEnabled = async () => false
    })
    afterEach(() => {
      restore()
      AccessibilityInfo.isReduceMotionEnabled = query
      Reflect.deleteProperty(
        window.HTMLElement.prototype,
        'getBoundingClientRect'
      )
    })
    const line = { h: 7, bb: 2, k: 3, hr: 1, e: 0, kDef: 4 }
    const replay = {
      kind: 'replay' as const,
      label: 'Replay',
      onPress: () => undefined
    }
    const live = { ...replay, kind: 'live' as const, label: 'Live' }
    const final: GameHeroCardProps = {
      ...oct4,
      testID: 'event-hero',
      awayScore: 5,
      homeScore: 14,
      status: 'FINAL',
      winner: 'home',
      awayRecord: '0–1',
      homeRecord: '1–0',
      teamStats: { away: line, home: line },
      replay
    }
    const open: GameHeroCardProps = {
      ...final,
      status: 'IN PROGRESS',
      live: true,
      liveLabel: false,
      winner: undefined,
      awayRecord: null,
      homeRecord: null,
      actions: <div data-testid="game-hero-actions">Score</div>,
      replay: live
    }
    /** Where the page is, or null for the window. */
    let pane: PaneFrame | null = null
    /** Draws the card, then each next one in the same page. */
    async function show(card: GameHeroCardProps): Promise<HTMLElement> {
      if (host == null) {
        await render(
          <PaneFrameProvider frame={pane}>
            <GameHeroCard {...card} />
          </PaneFrameProvider>
        )
        await wait(0)
      } else
        await act(async () => {
          root?.render(
            <ThemeProvider>
              <PaneFrameProvider frame={pane}>
                <GameHeroCard {...card} />
              </PaneFrameProvider>
            </ThemeProvider>
          )
        })
      return host!
    }
    async function wait(ms: number): Promise<void> {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    const found = (testID: string): HTMLElement | null =>
      host!.querySelector<HTMLElement>(`[data-testid="${testID}"]`)
    /** What stands in a place, without what is fading out of it. */
    const says = (node: Element | null): string => {
      const copy = node!.cloneNode(true) as HTMLElement
      for (const gone of copy.querySelectorAll('[aria-hidden="true"]'))
        if (!gone.textContent!.includes('★')) gone.remove()
      return copy.textContent!
    }
    /** Every view that comes or goes by an animation just now. */
    const moving = (): HTMLElement[] =>
      [...host!.querySelectorAll<HTMLElement>('*')].filter(
        ({ style, textContent }) =>
          // A closed slot with nothing in it is not on its way anywhere.
          textContent !== '' &&
          (style.visibility === 'hidden' ||
            style.animationName !== '' ||
            (style.opacity !== '' && Number(style.opacity) < 1) ||
            (style.height !== '' &&
              style.height !== 'auto' &&
              style.overflow === 'hidden'))
      )

    it('brings the actions and Live in with a reopen, and takes them out with an End Game', async function () {
      await show(final)
      expect(found('game-hero-actions')).equals(null)
      expect(moving()).length(0)
      await show(open)
      const actions = found('game-hero-actions')!
      expect(actions.closest('[aria-hidden="true"]')).equals(null)
      expect(says(found('game-hero-replay-row'))).equals('Live')
      // Grown and faded in from nothing, not there at once.
      expect(moving().some(node => node.contains(actions))).equals(true)
      await wait(350)
      await show(final)
      // Going, it takes no taps and is not read out.
      const going = found('game-hero-actions')!.closest<HTMLElement>(
        '[aria-hidden="true"]'
      )!
      expect(getComputedStyle(going).pointerEvents).equals('none')
      expect(says(found('game-hero-replay-row'))).equals('Replay')
      await wait(350)
      expect(found('game-hero-actions')).equals(null)
    })

    it('takes the stats out with their last numbers when neither side has any, and brings them back', async function () {
      const none = { ...open, teamStats: { away: null, home: null } }
      const container = await show(final)
      await show(none)
      expect(container.textContent).includes('7 H · 2 BB · 3 K · 1 HR')
      await wait(350)
      expect(container.textContent).not.includes(' H · ')
      await show({
        ...open,
        teamStats: { away: { ...line, h: 8 }, home: null }
      })
      expect(container.textContent).includes('8 H · 2 BB')
    })

    it('leaves the Live / Replay row out once there is nothing to open', async function () {
      await show(final)
      await show({ ...final, replay: undefined })
      expect(
        found('game-hero-replay')!.closest('[aria-hidden="true"]')
      ).not.equals(null)
      await wait(350)
      expect(found('game-hero-replay-row')).equals(null)
    })

    for (const width of [430, 1200])
      for (const onSettings of [undefined, () => undefined])
        it(`changes the status in one slot, what goes held to its right edge, ${width} px wide ${onSettings == null ? 'without' : 'with'} the gear`, async function () {
          pane = { x: 0, y: 0, width, height: 900 }
          await show({ ...final, onSettings })
          const slot = found('game-hero-status')!
          expect(says(slot)).equals('FINAL')
          for (const [next, words] of [
            [{ live: false, status: 'IN PROGRESS' }, 'IN PROGRESS'],
            [{ live: true, liveLabel: true }, 'live'],
            [{ live: true, liveLabel: false }, ''],
            [{ live: false, status: 'FINAL' }, 'FINAL']
          ] as const) {
            const before = says(slot)
            await show({ ...final, onSettings, ...next })
            expect(found('game-hero-status')).equals(slot)
            expect(says(slot), words).equals(words)
            const going = slot.querySelector('[aria-hidden="true"]')
            expect(going?.textContent ?? '').equals(before)
            // One that takes its place leaves by the edge the pill stands at.
            if (before !== '' && words !== '') {
              const { position, right } = getComputedStyle(going!)
              expect([position, right]).deep.equals(['absolute', '0px'])
            }
            await wait(350)
            expect(slot.textContent).equals(words)
          }
          pane = null
        })

    /** The room it keeps, in its own font's line, and the star itself. */
    const STAR = '\u00a0★\u00a0★'

    it('draws one star, on the baseline of the gap before it', async function () {
      const container = await show(final)
      const home = container.querySelectorAll<HTMLElement>(
        '[data-testid="game-hero-star"]'
      )[1]
      const drawn = [...home.querySelectorAll<HTMLElement>('*')].filter(
        node =>
          node.children.length === 0 && getComputedStyle(node).opacity !== '0'
      )
      expect(drawn.map(node => node.textContent)).deep.equals(['\u00a0', '★'])
      expect(getComputedStyle(drawn[0].parentElement!).alignItems).equals(
        'baseline'
      )
    })

    for (const [layout, width] of [
      ['stacked', 430],
      ['side by side', 1200]
    ] as const) {
      const stacked = width === 430
      /** The view that holds the winner's name, in the one with its star. */
      const nameBox = (): HTMLElement =>
        leaf(host!, 'Amber Gardens')!.parentElement!

      it(`${layout} stands the name ${stacked ? 'in the middle' : 'at the top'} of the star’s line, with the star on its baseline`, async function () {
        pane = { x: 0, y: 0, width, height: 900 }
        await show(final)
        const named = getComputedStyle(nameBox().parentElement!)
        expect(named.alignItems).equals(stacked ? 'center' : 'flex-start')
        const [slot] = nameBox().parentElement!.querySelectorAll<HTMLElement>(
          '[data-testid="game-hero-star"]'
        )
        // Its line is the taller, and gives the name's no height.
        const { marginTop, marginBottom } = getComputedStyle(slot)
        expect([marginTop, marginBottom]).deep.equals(
          stacked ? ['-16px', '-16px'] : ['0px', '-16px']
        )
        const drawn = [...slot.querySelectorAll<HTMLElement>('*')].find(
          node => node.textContent === '★'
        )!
        const place = getComputedStyle(drawn.parentElement!.parentElement!)
        expect([place.position, place.top, place.bottom]).deep.equals([
          'absolute',
          '0px',
          stacked ? '0px' : 'auto'
        ])
        if (stacked) expect(place.justifyContent).equals('center')
        pane = null
      })
    }

    it('fades the star in its slot, says it with the name, and eases the score to its colour', async function () {
      const container = await show(final)
      const [away, home] = container.querySelectorAll<HTMLElement>(
        '[data-testid="game-hero-star"]'
      )
      expect([away.textContent, home.textContent]).deep.equals(['', STAR])
      expect(
        leaf(container, 'Amber Gardens')!.getAttribute('aria-label')
      ).equals('Amber Gardens ★')
      const score = leaf(container, '14')!
      const color = (value: string): string => {
        const probe = document.createElement('span')
        probe.style.color = value
        return probe.style.color.replace(/\s|rgba?|,1\)|\)|\(/g, '')
      }
      const drawn = (): string =>
        getComputedStyle(score).color.replace(/\s|rgba?|,1\)|\)|\(/g, '')
      expect(drawn()).equals(color(tsBallpark.activeColor))
      await show(open)
      // Its room closes over it, out of reach at once.
      expect(home.textContent).equals(STAR)
      expect(home.firstElementChild!.getAttribute('aria-hidden')).equals('true')
      expect(
        leaf(container, 'Amber Gardens')!.getAttribute('aria-label')
      ).equals(null)
      await wait(300)
      expect(home.textContent).equals('')
      expect(drawn()).equals(color(tsBallpark.primaryTextColor))
      expect(leaf(container, '14')).equals(score)
      await show(final)
      await wait(300)
      expect(home.textContent).equals(STAR)
      expect(drawn()).equals(color(tsBallpark.activeColor))
    })

    it('has a slot of no width, not one as wide as what it holds, when a star comes', async function () {
      const container = await show(open)
      // The star is measured out of sight before it comes.
      await act(async () => {
        for (const node of container.querySelectorAll('*'))
          if (
            node.textContent === STAR &&
            node.closest('[data-testid]') != null
          )
            (
              node as unknown as {
                __reactLayoutHandler?: (event: unknown) => void
              }
            ).__reactLayoutHandler?.({
              nativeEvent: { layout: { x: 0, y: 0, width: 20, height: 24 } }
            })
      })
      await wait(50)
      const [, home] = container.querySelectorAll<HTMLElement>(
        '[data-testid="game-hero-star"]'
      )
      const slot = home.querySelector<HTMLElement>(
        '[data-testid="slide-slot"]'
      )!
      expect(home.textContent).equals('')
      expect(slot.style.width).equals('0px')
      await show(final)
      expect(home.textContent).equals(STAR)
      await wait(300)
      expect(slot.style.width).equals('20px')
    })

    it('cross-fades a side’s record as the standings change it', async function () {
      const container = await show(final)
      expect(leaf(container, 'Home · 1–0')).not.equals(undefined)
      await show(open)
      expect(
        leaf(container, 'Home · 1–0')!.closest('[aria-hidden="true"]')
      ).not.equals(null)
      expect(leaf(container, 'Home')!.closest('[aria-hidden="true"]')).equals(
        null
      )
      await wait(200)
      expect(leaf(container, 'Home · 1–0')).equals(undefined)
    })

    describe('beside a time that takes another line', function () {
      const lines: GameHeroCardProps = {
        ...final,
        date: undefined,
        dateLines: [
          'Saturday, December 19',
          '11:18 PM – Sunday, December 20, 1:18 AM'
        ]
      }
      const longer: GameHeroCardProps = {
        ...lines,
        status: 'IN PROGRESS',
        winner: undefined
      }
      /**
       * A page where the time takes one line beside a status up to 80 px wide
       * and two beside a longer one, at 20 px a line and 10 px a letter, and
       * where all below the date stands that much lower.
       */
      function wrapping(): void {
        const proto = window.HTMLElement.prototype
        const slotWidth = (): number => {
          const slot = found('game-hero-status')!
          const own = slot.style.width
          return own === '' ? says(slot).length * 10 : parseFloat(own)
        }
        const tall = (): number => (slotWidth() > 80 ? 60 : 40)
        const holdsTime = (node: HTMLElement): boolean =>
          node.querySelector('[data-testid="event-hero-time"]') != null
        Object.defineProperty(proto, 'offsetHeight', {
          configurable: true,
          get(this: HTMLElement) {
            return holdsTime(this) ? tall() : 20
          }
        })
        Object.defineProperty(proto, 'getBoundingClientRect', {
          configurable: true,
          value(this: HTMLElement) {
            const width = says(this).length * 10
            return holdsTime(this)
              ? new window.DOMRect(0, 0, width, tall())
              : new window.DOMRect(0, tall(), width, 20)
          }
        })
      }
      /** The box around the date's lines, whose height eases. */
      const box = (): HTMLElement => {
        let node = [
          ...host!.querySelectorAll<HTMLElement>(
            '[data-testid="event-hero-time"]'
          )
        ].find(time => time.closest('[aria-hidden="true"]') == null)!
        while (node.style.height === '') node = node.parentElement!
        return node
      }

      for (const width of [360, 430, 620])
        for (const onSettings of [undefined, () => undefined])
          it(`eases what is below to its new place, ${width} px wide ${onSettings == null ? 'without' : 'with'} the gear`, async function () {
            pane = { x: 0, y: 0, width, height: 900 }
            await show({ ...lines, onSettings })
            wrapping()
            // Laid out so before the status changes.
            await show({ ...lines, onSettings })
            await wait(350)
            expect(box().style.height).equals('auto')
            await show({ ...longer, onSettings })
            expect(parseFloat(box().style.height)).within(40, 55)
            await wait(350)
            expect(box().style.height).equals('auto')
            await show({ ...lines, onSettings })
            expect(parseFloat(box().style.height)).within(45, 60)
            await wait(350)
            expect(box().style.height).equals('auto')
            pane = null
          })
    })

    it('cross-fades the status over a poster, and with no date between the two sides', async function () {
      const poster = {
        ...final,
        compact: false,
        posterUrl: 'https://example.com/recording.png'
      }
      const container = await show(poster)
      expect(leaf(container, 'FINAL')).not.equals(undefined)
      await show({ ...poster, status: 'IN PROGRESS' })
      expect(says(found('game-hero-status'))).equals('IN PROGRESS')
      await wait(200)
      expect(leaf(container, 'FINAL')).equals(undefined)
      await show({ ...final, date: undefined })
      expect(says(found('game-hero-status'))).equals('FINAL')
      await show({ ...final, date: undefined, status: 'IN PROGRESS' })
      await wait(200)
      expect(found('game-hero-status')!.textContent).equals('IN PROGRESS')
    })
  })
})

describe('GameHeroCard on a page that stays on show', function () {
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(restoreMotion)

  const none = { h: 0, bb: 0, k: 0, hr: 0, e: 0, kDef: 0 }
  const card = (live: boolean, ended = false): React.ReactElement => (
    <GameHeroCard
      {...oct4}
      status={live ? '' : 'SUN 10:00 AM'}
      live={live}
      liveLabel={false}
      teamStats={live ? { away: none, home: none } : null}
      actions={live ? <span>Score</span> : undefined}
      replay={
        live
          ? ended
            ? { kind: 'replay', label: 'Replay', onPress: () => undefined }
            : { kind: 'live', label: 'Live', onPress: () => undefined }
          : undefined
      }
    />
  )
  const draw = async (element: React.ReactElement): Promise<void> => {
    await act(async () => {
      root!.render(<ThemeProvider>{element}</ThemeProvider>)
    })
  }
  /** The stats line, the actions and the Live button, as they are drawn. */
  const rows = (): Array<HTMLElement | undefined> =>
    ['Def:', 'Score', 'Live'].map(words => leaf(host!, words))
  /** The `Reveal` a line is in: the view around it that clips as it eases. */
  const boxOf = (row: HTMLElement): HTMLElement => {
    let box = row
    while (box.style.height === '' || box.style.opacity === '')
      box = box.parentElement!
    return box
  }
  /** How strongly words are drawn: a button has an opacity of its own too. */
  const seenAt = (node: HTMLElement): number => {
    let faintest = 1
    for (let at: HTMLElement | null = node; at != null; at = at.parentElement)
      if (at.style.opacity !== '')
        faintest = Math.min(faintest, Number(at.style.opacity))
    return faintest
  }
  const moving = (run: () => Promise<void>): (() => Promise<void>) =>
    steadily(async () => {
      const putBack = layOutEvery()
      try {
        await run()
      } finally {
        putBack()
      }
    })

  it(
    'eases its lines in as the game goes live and out again',
    moving(async () => {
      await render(card(false))
      expect(rows()).deep.equals([undefined, undefined, undefined])
      await draw(card(true))
      const coming = rows().map(row => boxOf(row!))
      for (const box of coming)
        expect(parseFloat(box.style.height)).lessThan(40)
      await pass(400)
      for (const box of coming) expect(box.style.height).equals('auto')
      await draw(card(false))
      for (const row of rows())
        expect(row!.closest('[aria-hidden="true"]')).not.equals(null)
      await pass(400)
      expect(rows()).deep.equals([undefined, undefined, undefined])
    })
  )

  it(
    'cross-fades Live to Replay in its place as the game ends',
    moving(async () => {
      await render(card(true))
      const live = leaf(host!, 'Live')!
      await draw(card(true, true))
      expect(leaves(live)).equals(true)
      expect(seenAt(leaf(host!, 'Replay')!)).lessThan(1)
      await pass(400)
      expect(leaf(host!, 'Live')).equals(undefined)
      expect(seenAt(leaf(host!, 'Replay')!)).equals(1)
    })
  )
})
