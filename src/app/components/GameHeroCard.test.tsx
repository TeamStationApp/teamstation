import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import * as dom from '../../test/gameFormDom'
import {
  byId,
  cameIn,
  fadesOut,
  shrinksAway,
  wentOut
} from '../../test/motionDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameHeroCard, type GameHeroCardProps } from './GameHeroCard'
import { teamTint } from './teamTile'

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
    const row = pill.parentElement?.parentElement
    expect(row?.contains(date)).equals(true)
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

  it('draws an open side as TBD with no team link, logo or colour', async function () {
    const opened: string[] = []
    const container = await render(
      <GameHeroCard
        {...oct4}
        awayTeamId={null}
        awayName="TBD"
        onOpenAwayTeam={() => opened.push('away')}
        onOpenHomeTeam={() => opened.push('home')}
      />
    )
    expect(leaf(container, 'TBD')).not.equals(undefined)
    // The logo it was handed is not drawn, and its tile takes no team's colour.
    expect(container.innerHTML).not.includes('badgers.png')
    const tint = hex(getComputedStyle(tileOf(container, 'TB')).backgroundColor)
    expect(tint).not.equals(teamTint(oct4.awayTeamId))
    expect(tint).not.equals(teamTint(''))
    // Nothing of the open side answers a press; the named side still does.
    expect(container.querySelector('[aria-label="TBD"]')).equals(null)
    await act(async () => {
      leaf(container, 'TBD')?.click()
    })
    expect(opened).deep.equals([])
    const home = container.querySelector<HTMLElement>(
      '[aria-label="Amber Gardens"]'
    )
    await act(async () => {
      home?.click()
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
        const row = children[children.length - 1] as HTMLElement
        expect(row.getAttribute('data-testid')).equals('game-hero-replay-row')
        expect(
          children[children.length - 2].getAttribute('data-testid')
        ).equals('game-hero-actions')
        expect(getComputedStyle(row).alignItems).equals('center')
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
})

describe('GameHeroCard as its game changes', function () {
  let still: (() => void) | undefined
  let width: number | undefined
  afterEach(async function () {
    await dom.unmount()
    still?.()
    still = undefined
    if (width != null) {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: width
      })
      // The page measures itself again, for the suites after this one.
      await act(async () => {
        delete (document.documentElement as unknown as Record<string, unknown>)
          .clientWidth
        window.dispatchEvent(new window.Event('resize'))
      })
    }
    width = undefined
  })
  async function resize(to: number): Promise<void> {
    width ??= window.innerWidth
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: to
    })
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: to
    })
    await act(async () => {
      window.dispatchEvent(new window.Event('resize'))
    })
  }
  const stats = { h: 7, bb: 2, k: 5, hr: 1, e: 0, kDef: 4 }
  const base: GameHeroCardProps = {
    awayName: 'TBD',
    homeName: 'Amber Gardens',
    awayScore: null,
    homeScore: null,
    status: '',
    compact: true,
    awayTeamId: null,
    homeTeamId: 'tem_vShybFtE3zX82D8W',
    fadesSides: true,
    testID: 'card'
  }
  /** Draws the card; the function returned then changes what it is given. */
  async function drawn(
    first: Partial<GameHeroCardProps> = {}
  ): Promise<(next: Partial<GameHeroCardProps>) => Promise<void>> {
    let change!: (next: Partial<GameHeroCardProps>) => void
    function Card(): React.ReactElement {
      const [props, setProps] = useState<GameHeroCardProps>({
        ...base,
        ...first
      })
      change = next => {
        setProps(held => ({ ...held, ...next }))
      }
      return <GameHeroCard {...props} />
    }
    await dom.mount(<Card />)
    return async next => {
      await act(async () => {
        change(next)
      })
    }
  }
  const said = (words: string): HTMLElement =>
    leaf(byId('card')!, words) ??
    [...byId('card')!.querySelectorAll<HTMLElement>('[dir]')].find(
      node => node.textContent === words
    )!

  for (const layout of ['stacked', 'side by side'])
    it(`swaps a TBD side for its team in place, ${layout}`, async function () {
      await resize(layout === 'stacked' ? 390 : 1200)
      const give = await drawn({ dateLines: ['SAT, MAY 1', '6:00 PM'] })
      const tile = said('TB')
      const press = tile.closest<HTMLElement>('[tabindex], [aria-disabled]')!
      expect(press.getAttribute('role')).equals(null)
      const home = said('AG')
      const note = said('Away')
      await fadesOut(tile, async () => {
        await fadesOut(said('TBD'), async () => {
          await give({
            awayName: 'Badgers',
            awayTeamId: 'tem_badgers',
            awayRecord: '3–1'
          })
        })
      })
      expect(wentOut(note)).equals(true)
      for (const words of ['Badgers', 'Away · 3–1', 'BA'])
        expect(cameIn(said(words)), words).equals(true)
      expect(said('AG')).equals(home)
      // Its page, known later, links the same tile.
      const letters = said('BA')
      const opened: string[] = []
      await give({ onOpenAwayTeam: () => opened.push('away') })
      expect(said('BA')).equals(letters)
      const link = byId('card')!.querySelector<HTMLElement>(
        '[aria-label="Badgers"]'
      )!
      expect(link).equals(press)
      expect(link.getAttribute('role')).equals('link')
      await act(async () => {
        link.click()
      })
      expect(opened).deep.equals(['away'])
    })

  it('changes the score, the stats and the Live row after a play, its tiles kept', async function () {
    still = dom.preferMotion(false)
    const give = await drawn({
      awayTeamId: 'tem_badgers',
      awayName: 'Badgers',
      awayScore: 0,
      homeScore: 1
    })
    const tiles = [said('BA'), said('AG')]
    expect(byId('game-hero-stats')).equals(null)
    expect(byId('game-hero-replay-place')).equals(null)
    await fadesOut(said('0'), async () => {
      await give({
        awayScore: 2,
        teamStats: { away: null, home: stats },
        replay: { kind: 'live', label: 'Live', onPress: () => undefined }
      })
    })
    expect(cameIn(said('2'))).equals(true)
    expect([said('BA'), said('AG')]).deep.equals(tiles)
    const block = byId('game-hero-stats')!
    expect(byId('game-hero-replay-place')).not.equals(null)
    // Away's line comes above Home's: the block gives way as a whole.
    await fadesOut(block.firstElementChild!.children[0], async () => {
      await give({ teamStats: { away: stats, home: stats } })
    })
    expect(byId('game-hero-stats')).equals(block)
    const numbers = [...block.querySelectorAll('[dir]')].find(node =>
      (node.textContent ?? '').startsWith('7 H')
    )!
    await fadesOut(numbers, async () => {
      await give({ teamStats: { away: { ...stats, h: 8 }, home: stats } })
    })
    expect(block.textContent).includes('8 H')
    await dom.settle(300)
    await shrinksAway('game-hero-stats', async () => {
      await give({ teamStats: null })
    })
    await shrinksAway('game-hero-replay-place', async () => {
      await give({ replay: undefined })
    })
  })

  it('ends the game with fades: Replay, FINAL, the winner and the records', async function () {
    const onPress = (): void => undefined
    const give = await drawn({
      dateLines: ['SAT, MAY 1', '6:00 PM'],
      awayTeamId: 'tem_badgers',
      awayName: 'Badgers',
      awayScore: 4,
      homeScore: 1,
      live: true,
      liveLabel: false,
      replay: { kind: 'live', label: 'Live', onPress }
    })
    expect(byId('game-hero-status')).equals(null)
    const [name, score, note] = [said('Badgers'), said('4'), said('Away')]
    await fadesOut(byId('game-hero-replay')!.parentElement, async () => {
      await give({
        live: false,
        status: 'FINAL',
        winner: 'away',
        awayRecord: '1–0',
        replay: { kind: 'replay', label: 'Replay', onPress }
      })
    })
    for (const node of [name, score, note])
      expect(wentOut(node), node.textContent!).equals(true)
    for (const words of ['Badgers ★', '4', 'Away · 1–0'])
      expect(cameIn(said(words)), words).equals(true)
    expect(cameIn(byId('game-hero-status'))).equals(true)
    expect(byId('game-hero-status')!.textContent).equals('FINAL')
    expect(cameIn(byId('game-hero-replay')!.parentElement)).equals(true)
    expect(said('1').style.animationName).equals('')
  })

  it('swaps the live pill and the chip, and draws the chip anew beside a gear', async function () {
    const give = await drawn({
      dateLines: ['SAT, MAY 1', '6:00 PM'],
      live: true
    })
    const status = (): HTMLElement => byId('game-hero-status')!
    expect(cameIn(status())).equals(false)
    await fadesOut(status(), async () => {
      await give({ live: false, status: 'FINAL' })
    })
    const row = byId('game-hero-meta')
    await fadesOut(status(), async () => {
      await give({ onSettings: () => undefined })
    })
    expect(cameIn(status())).equals(true)
    const gear = (): HTMLElement | null =>
      byId('card')!.querySelector('[aria-label="Event settings"]')
    expect(cameIn(gear())).equals(true)
    await fadesOut(gear(), async () => {
      await give({ onSettings: undefined })
    })
    expect(gear()).equals(null)
    expect(byId('game-hero-meta')).equals(row)
  })

  it('fades a changed date and time', async function () {
    const give = await drawn({ dateLines: ['SAT, MAY 1', '6:00 PM'] })
    const time = byId('event-hero-time')!
    await fadesOut(byId('event-hero-date'), async () => {
      await give({ dateLines: ['SUN, MAY 2', '7:00 PM'] })
    })
    expect(wentOut(time)).equals(true)
    expect(cameIn(byId('event-hero-date'))).equals(true)
    expect(byId('event-hero-time')!.textContent).equals('7:00 PM')
  })

  for (const layout of ['stacked', 'side by side'])
    it(`moves the status from between the sides to the top row with a first date, ${layout}`, async function () {
      still = dom.preferMotion(false)
      await resize(layout === 'stacked' ? 390 : 1200)
      const give = await drawn({ status: 'SCHEDULED' })
      const between = byId('game-hero-side-status')!
      expect(between.textContent).equals('SCHEDULED')
      expect(byId('game-hero-meta')).equals(null)
      await dom.layOutAll()
      await give({ dateLines: ['SAT, MAY 1', '6:00 PM'] })
      expect(byId('game-hero-meta')!.textContent).includes('SCHEDULED')
      if (layout === 'side by side') expect(wentOut(between)).equals(true)
      else expect(between.getAttribute('aria-hidden')).equals('true')
      await dom.settle(500)
      expect(byId('game-hero-side-status')).equals(null)
      await shrinksAway('game-hero-meta', async () => {
        await give({ dateLines: undefined })
      })
    })

  const full: Partial<GameHeroCardProps> = {
    dateLines: ['SAT, MAY 1', '6:00 PM'],
    awayTeamId: 'tem_badgers',
    awayName: 'Badgers',
    awayScore: 4,
    homeScore: 1,
    status: 'FINAL',
    winner: 'away',
    teamStats: { away: stats, home: stats },
    onSettings: () => undefined,
    replay: { kind: 'replay', label: 'Replay', onPress: () => undefined }
  }
  const fading = (): HTMLElement[] =>
    [...byId('card')!.querySelectorAll<HTMLElement>('*')].filter(
      node => node.style.animationName !== ''
    )

  it('fades and grows nothing when it is first drawn', async function () {
    await drawn(full)
    expect(fading()).deep.equals([])
  })

  it('changes at once, with no Reveal, unless its page asks for the fades', async function () {
    const give = await drawn({ ...full, fadesSides: false })
    const old = [said('Badgers ★'), said('BA'), byId('event-hero-date')!]
    await give({
      awayName: 'Comets',
      awayTeamId: 'tem_comets',
      awayScore: 7,
      dateLines: ['SUN, MAY 2', '7:00 PM'],
      teamStats: { away: null, home: stats },
      replay: undefined
    })
    await dom.settle(40)
    expect(fading()).deep.equals([])
    for (const node of old) expect(wentOut(node)).equals(false)
    for (const place of ['meta', 'stats', 'replay-place', 'side-status'])
      expect(byId(`game-hero-${place}`), place).equals(null)
  })
})
