import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'

import { laidOut } from '../../test/laidOut'
import { movesOf } from '../../test/reanimatedMoves'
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
    const row = pill.closest('[data-testid="game-hero-status"]')
    expect(row?.parentElement?.parentElement?.contains(date)).equals(true)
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
        // In the view that moves it with Reduce Motion on.
        const outer = children[children.length - 1]
          .firstElementChild as HTMLElement
        expect(outer.getAttribute('data-testid')).equals('game-hero-replay-row')
        expect(
          children[children.length - 2].querySelector(
            '[data-testid="game-hero-actions"]'
          )
        ).not.equals(null)
        const row = outer.firstElementChild as HTMLElement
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
          '[data-testid="game-hero-replay-row"] > div'
        )!
        expect(getComputedStyle(row).paddingTop).equals('0px')
        expect(getComputedStyle(row).paddingBottom).not.equals('0px')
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
        '[data-testid="game-hero-replay-row"] > div'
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
    async function show(
      card: GameHeroCardProps,
      reduced = false
    ): Promise<HTMLElement> {
      if (host == null) {
        AccessibilityInfo.isReduceMotionEnabled = async () => reduced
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
        ({ style }) =>
          style.visibility === 'hidden' ||
          style.animationName !== '' ||
          (style.opacity !== '' && Number(style.opacity) < 1) ||
          (style.height !== '' &&
            style.height !== 'auto' &&
            style.overflow === 'hidden')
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

    for (const onSettings of [undefined, () => undefined])
      it(`changes the status in one slot, held to its right edge, ${onSettings == null ? 'without' : 'with'} the gear`, async function () {
        pane = { x: 0, y: 0, width: 1200, height: 900 }
        await show({ ...final, onSettings })
        const slot = (): HTMLElement => found('game-hero-status')!
        const inner = slot().firstElementChild as HTMLElement
        const look = [inner.getAttribute('class'), inner.getAttribute('style')]
        expect(says(slot())).equals('FINAL')
        for (const [next, words] of [
          [{ live: false, status: 'IN PROGRESS' }, 'IN PROGRESS'],
          [{ live: true, liveLabel: true }, 'live'],
          [{ live: true, liveLabel: false }, ''],
          [{ live: false, status: 'FINAL' }, 'FINAL']
        ] as const) {
          const before = says(slot())
          await show({ ...final, onSettings, ...next })
          expect(says(slot()), words).equals(words)
          // The old one fades where it stood, in the same box.
          expect(slot().textContent).includes(before)
          expect(slot().firstElementChild).equals(inner)
          expect(getComputedStyle(inner).right).equals('0px')
          await wait(250)
          expect(slot().textContent).equals(words)
          expect([
            inner.getAttribute('class'),
            inner.getAttribute('style')
          ]).deep.equals(look)
        }
        pane = null
      })

    for (const onSettings of [undefined, () => undefined])
      it(`on a phone changes the status in one slot, what goes held to its right edge, ${onSettings == null ? 'without' : 'with'} the gear`, async function () {
        pane = { x: 0, y: 0, width: 430, height: 900 }
        await show({ ...final, onSettings })
        const slot = found('game-hero-status')!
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
          const going = slot.querySelector<HTMLElement>(
            ':scope > [aria-hidden="true"]'
          )
          expect(going?.textContent ?? '').equals(before)
          if (going != null) {
            const at = getComputedStyle(going)
            expect([at.position, at.top, at.right]).deep.equals([
              'absolute',
              '0px',
              '0px'
            ])
          }
          await wait(250)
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
        // As its box grows and shrinks, the star keeps to the same place.
        const room = slot.firstElementChild!
        expect(getComputedStyle(room).top).equals(stacked ? '50%' : '0px')
        await show({ ...final, winner: undefined })
        const going = getComputedStyle(
          slot.querySelector('[aria-hidden="true"]')!
        )
        expect([going.top, going.bottom]).deep.equals([
          '0px',
          stacked ? '0px' : 'auto'
        ])
        pane = null
      })

      it(`${layout} with Reduce Motion on ${stacked ? 'never fades the name, which moves with its mark' : 'fades a name the star moves'}`, async function () {
        pane = { x: 0, y: 0, width, height: 900 }
        await show(final, true)
        // A page where the star's line has all in its row stand 2 px lower.
        Object.defineProperty(
          window.HTMLElement.prototype,
          'getBoundingClientRect',
          {
            configurable: true,
            value(this: HTMLElement) {
              const starred = leaf(host!, 'Amber Gardens')!.hasAttribute(
                'aria-label'
              )
              return new window.DOMRect(0, starred ? 10 : 8, 100, 20)
            }
          }
        )
        for (const [next, from] of [
          [{ ...final, winner: undefined }, 2],
          [final, -2]
        ] as const) {
          await show(next)
          const { transform } = nameBox().style
          if (stacked) expect(transform).not.includes('px')
          else expect(transform).includes(`translateY(${from}px)`)
          await wait(350)
          expect(nameBox().style.transform).not.includes('px')
        }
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
      expect(home.textContent).equals(STAR)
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

    for (const [motion, reduced] of [
      ['slides away with the name', false],
      ['with Reduce Motion on fades where it stood', true]
    ] as const)
      it(`on a wide window the star of the side at the right edge ${motion}`, async function () {
        pane = { x: 0, y: 0, width: 1200, height: 900 }
        await show(final, reduced)
        await show(open)
        const star = host!.querySelectorAll<HTMLElement>(
          '[data-testid="game-hero-star"]'
        )[1]
        expect(star.textContent).equals(STAR)
        const leaving = star.querySelector<HTMLElement>('[aria-hidden="true"]')!
        const held = getComputedStyle(leaving)
        expect([held.left, held.right]).deep.equals(
          reduced ? ['auto', '0px'] : ['0px', 'auto']
        )
        await wait(300)
        expect(star.textContent).equals('')
        pane = null
      })

    describe('on the phones with Reduce Motion on', function () {
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      afterEach(() => {
        pane = null
        Object.defineProperty(Platform, 'OS', os)
      })
      /** How much of a view is seen, in all that holds it. */
      const seen = (view: HTMLElement): number => {
        let all = 1
        for (
          let at: HTMLElement | null = view;
          at != null;
          at = at.parentElement
        )
          if (at.style.opacity !== '') all *= Number(at.style.opacity)
        return all
      }

      it('has every row, the date, the status, a star and a name in place at once', async function () {
        for (const width of [430, 1200]) {
          pane = { x: 0, y: 0, width, height: 900 }
          await show({ ...final, testID: `phone ${width}` }, true)
          Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
          // As a phone first draws it, before what changes.
          const playing = {
            ...open,
            live: false,
            status: 'IN PROGRESS'
          }
          const shows = [final, open, playing, final].map(each => ({
            ...each,
            testID: `phone ${width}, drawn there`
          }))
          await show(shows[0])
          for (const next of shows.slice(1)) {
            await show(next)
            const said = [
              next.awayName,
              next.homeName,
              'SUN, OCT 4',
              ...(next.live === true ? [] : [next.status]),
              next.actions == null ? 'Runs' : 'Score'
            ]
            for (const words of said) {
              const drawn = [...host!.querySelectorAll<HTMLElement>('*')]
                .filter(
                  node =>
                    node.children.length === 0 && node.textContent === words
                )
                .map(seen)
              if (words !== 'Runs')
                expect(drawn, `${words} at ${width}`).not.deep.equals([])
              for (const each of drawn) expect(each, words).equals(1)
            }
            // No second date, status or row on its way out.
            expect(leaf(host!, 'Score') != null).equals(next.actions != null)
            for (const star of host!.querySelectorAll(
              '[data-testid="game-hero-star"]'
            ))
              expect(
                star.querySelector('[aria-hidden="true"] [aria-hidden]')
              ).equals(null)
            for (const name of [next.awayName, next.homeName])
              expect(movesOf(leaf(host!, name)!)).deep.equals([])
          }
          Object.defineProperty(Platform, 'OS', os)
        }
      })

      it('cross-fades only Live and Replay, in the one box they share', async function () {
        pane = { x: 0, y: 0, width: 430, height: 900 }
        await show(final, true)
        Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
        await show({ ...final, testID: 'phone' })
        const row = found('game-hero-replay-row')!
        await show({ ...open, testID: 'phone' })
        expect(found('game-hero-replay-row')).equals(row)
        const [was, is] = ['Replay', 'Live'].map(label => leaf(row, label)!)
        expect(seen(is)).lessThan(1)
        // What goes is cut at the end of what comes, and says nothing.
        const going = was.closest<HTMLElement>('[aria-hidden="true"]')!
        const { position, bottom, overflowY } = getComputedStyle(going)
        expect([position, bottom, overflowY]).deep.equals([
          'absolute',
          '0px',
          'hidden'
        ])
        await wait(300)
        expect(row.textContent).equals('Live')
        expect(seen(leaf(row, 'Live')!)).equals(1)
      })

      it('has the row of Live or Replay come and go at once', async function () {
        pane = { x: 0, y: 0, width: 430, height: 900 }
        await show(final, true)
        Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
        await show({ ...open, testID: 'phone', replay: undefined })
        expect(found('game-hero-replay-row')).equals(null)
        await show({ ...open, testID: 'phone' })
        const row = found('game-hero-replay-row')!
        expect(seen(leaf(row, 'Live')!)).equals(1)
        expect(movesOf(leaf(row, 'Live')!)).deep.equals([])
        await show({ ...open, testID: 'phone', replay: undefined })
        expect(found('game-hero-replay-row')).equals(null)
      })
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

    for (const [where, width] of [
      ['a phone', 430],
      ['a wide window', 1200]
    ] as const)
      it(`on ${where} ${width < 600 ? 'fades the date to the width a new status leaves it' : 'leaves the date standing beside a new status'}`, async function () {
        pane = { x: 0, y: 0, width, height: 900 }
        const container = await show(final)
        const date = leaf(container, 'SUN, OCT 4')!
        await show(open)
        const drawn = [...container.querySelectorAll('*')].filter(
          node =>
            node.children.length === 0 && node.textContent === 'SUN, OCT 4'
        )
        if (width < 600) {
          expect(drawn).length(2)
          expect(drawn[0].closest('[aria-hidden="true"]')).not.equals(null)
          expect(drawn[1].closest('[aria-hidden="true"]')).equals(null)
          await wait(350)
          expect(leaf(container, 'SUN, OCT 4')).not.equals(date)
        } else expect(drawn).deep.equals([date])
        pane = null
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
      const box = (): HTMLElement =>
        [
          ...host!.querySelectorAll<HTMLElement>(
            '[data-testid="event-hero-time"]'
          )
        ].find(node => node.closest('[aria-hidden="true"]') == null)!
          .parentElement!.parentElement!.parentElement!.parentElement!

      for (const width of [360, 430])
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

      it('eases it as the status takes its width in a wide window', async function () {
        pane = { x: 0, y: 0, width: 620, height: 900 }
        let tall = 40
        Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
          configurable: true,
          get: () => tall
        })
        const layOut = async (height: number): Promise<void> => {
          tall = height
          const inner = box().firstElementChild as HTMLElement & {
            __reactLayoutHandler?: (event: unknown) => void
          }
          await act(async () => {
            inner.__reactLayoutHandler?.({
              nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }
            })
          })
        }
        await show(lines)
        // A font that comes late moves nothing.
        await layOut(60)
        expect(box().style.height).equals('auto')
        await layOut(40)
        await show(longer)
        await layOut(60)
        expect(parseFloat(box().style.height)).within(40, 55)
        await wait(350)
        expect(box().style.height).equals('auto')
        pane = null
      })

      for (const width of [430, 1200])
        it(`with Reduce Motion on draws all below where it was as it fades out, ${width} px wide`, async function () {
          pane = { x: 0, y: 0, width, height: 900 }
          await show(lines, true)
          wrapping()
          const below = [...found('event-hero')!.children].slice(
            1
          ) as HTMLElement[]
          await show(longer)
          for (const view of [below[0], below[1], below.at(-1)!])
            expect(view.style.transform).includes('translateY(-20px)')
          // The winner's name goes along with the rest, in no move of its own.
          const { transform } = leaf(host!, 'Amber Gardens')!.parentElement!
            .style
          expect(transform).not.includes('px')
          expect(box().style.height).oneOf(['', 'auto'])
          await wait(350)
          for (const view of below)
            expect(view.style.transform).not.includes('px')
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

    it('with Reduce Motion on only fades, what is below taking its place in a fade of its own', async function () {
      const none = { ...open, teamStats: { away: null, home: null } }
      await show(final, true)
      expect(moving()).length(0)
      await show(none)
      // Nothing grows or shrinks.
      for (const node of moving())
        expect(node.style.height, node.outerHTML.slice(0, 200)).oneOf([
          '',
          'auto'
        ])
      await wait(300)
      expect(found('game-hero-replay-row')!.textContent).equals('Live')
    })

    it('with Reduce Motion on draws Live / Replay where it was as it fades out, when the stats above it go', async function () {
      const none = { ...open, teamStats: { away: null, home: null } }
      const statsGoing = (): boolean =>
        [...host!.querySelectorAll('[aria-hidden="true"]')].some(node =>
          node.textContent!.includes('7 H')
        )
      // The stats stand 60 px above the rows under them, until they go.
      Object.defineProperty(
        window.HTMLElement.prototype,
        'getBoundingClientRect',
        {
          configurable: true,
          value: () => new window.DOMRect(0, statsGoing() ? 100 : 160, 9, 9)
        }
      )
      await show(open, true)
      const row = found('game-hero-replay-row')!.parentElement!
      expect(row.style.transform).not.includes('px')
      await show(none)
      expect(row.style.transform).includes('translateY(60px)')
    })
  })
})
