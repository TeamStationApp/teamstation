import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { MotionReport } from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  clearSignInLimits,
  DESKTOP,
  type HeroWindow,
  originOf,
  PHONE,
  sectionPills,
  windowAs
} from '../../../rigs/app-shell/gameHero'
import { heroLabels, WEB_DEVICE } from '../../../rigs/app-shell/gameHeroLogic'
import {
  type Accepts,
  comesTo,
  crossSections,
  expectNamesStill,
  has,
  type HeroSays,
  heroSays,
  openSection,
  rightEdgeDrift,
  sectionOn,
  watchChange,
  type Watched,
  watchNames
} from '../../../rigs/app-shell/heroMotion'
import {
  movedUnseen,
  tableLineLeft
} from '../../../rigs/app-shell/heroMotionLogic'
import { latestShown, pagePosition } from '../../../rigs/plays/playsApp'
import { apiAs } from '../../../rigs/scoring/phoneScorer'
import { scoreWith } from '../../scoring/runners/scoringWorld'

/**
 * A finished game's hero offers its replay and nothing to do, and every page
 * open on a game follows a reopen and an End Game made on another device.
 */

const SECTIONS = {
  boxScore: 'Box score',
  info: 'Info',
  plays: 'Plays',
  watch: 'Videos'
} as const
type Section = keyof typeof SECTIONS

/** One person's page, on the section its address names. */
interface Viewer {
  name: string
  session: WebSession
  section: string
}

const END_GAME: ScoringAction = { type: 'gameFlow', kind: 'endGame' }
const STRIKE: ScoringAction = { type: 'pitch', call: 'C' }
const STRIKEOUT: ScoringAction[] = [
  STRIKE,
  STRIKE,
  STRIKE,
  { type: 'gameFlow', kind: 'closePlay' }
]

/** A time zone where `instant` is in the hour that starts at `hour`. */
function zoneAt(hour: number, instant: string | null): string {
  if (instant == null) throw new Error('the game has no time')
  const ahead = hour - new Date(instant).getUTCHours()
  const hours = ahead > 12 ? ahead - 24 : ahead
  // These zones are named for the hours to add to reach GMT.
  return `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}`
}

/**
 * The time zone of the pages here. The world's games start in the last hour of
 * the clock, some of them days ago, and take two: there each starts and ends
 * in one afternoon, whatever the hour, and says its times in one short line.
 */
const inAfternoon = (): string => zoneAt(14, new Date().toISOString())

/** How many lines the hero's time takes. */
async function timeLines(page: WebSession['page']): Promise<number> {
  return (await page.evaluate(`(() => {
    const lines = Array.from(document.querySelectorAll('[data-testid="event-hero-time"]'))
      .filter(node => node.closest('[aria-hidden="true"]') === null);
    const range = document.createRange();
    range.selectNodeContents(lines[0]);
    return new Set(Array.from(range.getClientRects()).map(({ top }) => Math.round(top))).size;
  })()`)) as number
}

/** What the hero draws of its date, status and gear past its card's edge. */
async function outsideCard(page: WebSession['page']): Promise<string[]> {
  return (await page.evaluate(`(() => {
    const card = document.querySelector('[data-testid="event-hero"]');
    const edge = card.getBoundingClientRect().right;
    const parts = {
      date: '[data-testid="event-hero-time"]',
      status: '[data-testid="game-hero-status"]',
      gear: '[aria-label="Event settings"]'
    };
    return Object.keys(parts).filter(name => {
      const part = card.querySelector(parts[name]);
      const { width, right } = part === null ? { width: 0, right: 0 } : part.getBoundingClientRect();
      return width === 0 || right > edge;
    });
  })()`)) as string[]
}

/** Reopens a final game as the settings' confirmation would. */
async function reopen(
  client: TeamStationClient,
  gameId: string
): Promise<void> {
  const { plays, reopen: offered } = await client.gameScheduling(gameId)
  if (plays == null || offered == null)
    throw new Error(`no reopen is offered for ${gameId}`)
  const answer = await client.reopenGame(gameId, {
    effect: offered.effect,
    playsDigest: plays.playsDigest,
    generation: plays.generation
  })
  expect(answer.reopened).equals(true)
}

/** The two sides' figures in the line score's `column`. */
async function lineFigures(
  page: WebSession['page'],
  column: string
): Promise<string[]> {
  return (await page.evaluate(`(() =>
    Array.from(document.querySelectorAll('[data-testid="eventTabContent"] [aria-label*=", ${column}, "]'))
      .map(node => String(node.getAttribute('aria-label')).split(', ').pop())
      .slice(0, 2)
  )()`)) as string[]
}

/** How many tables of figures the section has: a line score, and each side's lines. */
async function tables(page: WebSession['page']): Promise<number> {
  return (await page.evaluate(
    `document.querySelectorAll('[data-testid="eventTabContent"] [data-testid="frozen-figures"]').length`
  )) as number
}

/** The test ids in the stream that start with `prefix`. */
async function inStream(
  page: WebSession['page'],
  prefix: string
): Promise<string[]> {
  return (await page.evaluate(
    `Array.from(document.querySelectorAll('[data-testid^="${prefix}"]')).map(node => node.getAttribute('data-testid'))`
  )) as string[]
}

/**
 * A tab's place, the status's and the star's, and the room kept after a page:
 * what is in them is what fades. The floor under the pinned pills is the
 * page's own colour.
 */
const DRAWS_NOTHING =
  /^(glass-tab-place|game-hero-status|game-hero-star|pinnedSpacer|pill-band-floor)$/

/**
 * With Reduce Motion on, the boxes around what comes and goes, which take
 * their new size and place at once: what is in them fades out and in.
 */
const TAKES_ITS_SIZE_AT_ONCE =
  /^(event-hero|game-hero-replay-row|pill-band(-\w+)?|eventTabContent|plays-stream|plays-halves)$/

/** What each hero says once it has followed, by viewer. */
type Says = Record<string, HeroSays>

/** The pages open on one game, and what is asked of them around each change. */
class OpenGame {
  constructor(
    private readonly ctx: HarnessContext,
    private readonly label: string,
    readonly reducedMotion: boolean,
    private readonly gameId: string,
    readonly viewers: readonly Viewer[],
    /** Where each jump a page made is noted. */
    private readonly faults: string[]
  ) {}

  viewer(name: string): Viewer {
    const found = this.viewers.find(each => each.name === name)
    if (found == null) throw new Error(`${name} has no page open`)
    return found
  }

  /** Loads the game on every page, each on its own section. */
  async open(sections: Record<string, Section | null>): Promise<void> {
    await Promise.all(
      this.viewers.map(async viewer => {
        const tab = sections[viewer.name]
        await viewer.session.m.openLink({
          link: `${originOf(this.ctx)}/games/${this.gameId}${tab == null ? '' : `?tab=${tab}`}`
        })
        if (tab != null) {
          viewer.section = SECTIONS[tab]
          await comesTo(
            `${viewer.name}'s section`,
            async () => await sectionOn(viewer.session.page),
            viewer.section
          )
        }
      })
    )
  }

  /**
   * Makes `change` while every page is watched, and waits for each hero to
   * say `says`. `leaving` is what goes out of the status slot, whose right
   * edge stays where it was.
   */
  async follows(
    step: string,
    change: () => Promise<unknown>,
    says: Says,
    more: {
      leaving?: string
      /** What a page shows below its hero once it has followed. */
      also?: Record<string, () => Promise<void>>
      /** Viewers who chose no section, whose own place is left alone. */
      stays?: readonly string[]
      /** What may jump, by its label. */
      ignore?: RegExp[]
      /** A flag on a page that is no fault of the change. */
      accepts?: Accepts
    } = {}
  ): Promise<Map<string, MotionReport>> {
    const watched = this.viewers.map(
      ({ name, session: { page } }): Watched => ({
        name,
        page,
        follows: async () => {
          await comesTo(
            `${this.label} ${step}: ${name}'s hero`,
            async () => await heroSays(page),
            says[name]
          )
          await more.also?.[name]?.()
        }
      })
    )
    const names = await Promise.all(
      this.viewers.map(async ({ name, session: { page } }) => ({
        name,
        // One it says now is one it lost, or keeps.
        starred: (await heroSays(page))?.star != null,
        stop: await watchNames(page)
      }))
    )
    const reports = await watchChange(
      `${this.label} ${step}`,
      watched,
      change,
      {
        dir: this.ctx.artifact('motion'),
        reducedMotion: this.reducedMotion,
        // The figures of a stat line change at once.
        ignore: [
          DRAWS_NOTHING,
          ...(this.reducedMotion ? [TAKES_ITS_SIZE_AT_ONCE] : []),
          /^\d+ H · \d+ BB · /,
          ...(more.ignore ?? [])
        ]
      },
      { accepts: more.accepts, faults: this.faults }
    )
    for (const { name, starred, stop } of names)
      expectNamesStill(
        `${this.label} ${step}: ${name}`,
        await stop(),
        starred || says[name].star != null
      )
    const { leaving } = more
    if (leaving != null)
      for (const [name, report] of reports)
        expect(
          rightEdgeDrift(report, leaving),
          `${this.label} ${step}: ${name}'s ${leaving} slid as it went`
        ).at.most(1)
    for (const viewer of this.viewers) {
      if (more.stays?.includes(viewer.name) === true) continue
      expect(await sectionOn(viewer.session.page)).equals(viewer.section)
      await crossSections(viewer.session, SECTIONS.watch, viewer.section)
    }
    return reports
  }

  /** Moves `name` to another section, which later changes leave it on. */
  async chooses(name: string, section: Section): Promise<void> {
    const viewer = this.viewer(name)
    viewer.section = SECTIONS[section]
    await openSection(viewer.session, viewer.section)
    await comesTo(
      `${name}'s section`,
      async () => await sectionOn(viewer.session.page),
      viewer.section
    )
  }
}

/** A final game's hero, whoever looks: no actions. */
const final = (
  replay: boolean,
  winner: 'away' | 'home' | null,
  stats: boolean
): HeroSays => ({
  actions: [],
  replay: replay ? 'Replay' : null,
  status: 'FINAL',
  star: winner,
  winnerColoured: winner != null,
  stats
})

/** Each viewer's hero on a game under way. */
const underWay = (
  actions: Record<string, string[]>,
  hero: { live: boolean; status: string; stats: boolean }
): Says =>
  Object.fromEntries(
    Object.entries(actions).map(([name, labels]) => [
      name,
      {
        actions: labels,
        replay: hero.live ? 'Live' : null,
        status: hero.status,
        star: null,
        winnerColoured: false,
        stats: hero.stats
      }
    ])
  )

const everyone = (viewers: readonly Viewer[], says: HeroSays): Says =>
  Object.fromEntries(viewers.map(({ name }) => [name, says]))

/** The two widths the plan names: a phone's and a wide window's. */
const WIDTHS: HeroWindow[] = [
  { name: '430', size: { width: 430, height: 932 }, touch: true },
  { name: '1200', size: { width: 1200, height: 900 }, touch: false }
]

/** A narrow phone's. */
const NARROW: HeroWindow = {
  name: '360',
  size: { width: 360, height: 780 },
  touch: true
}

/** The stat line and the actions each person has on a game under way. */
const LABELS: Record<string, string[]> = {
  all: heroLabels(
    ['coach', 'scorekeeper', 'songkeeper', 'videographer'],
    WEB_DEVICE,
    'inProgress'
  ),
  scorer: heroLabels(['scorekeeper'], WEB_DEVICE, 'inProgress'),
  coach: heroLabels(['coach'], WEB_DEVICE, 'inProgress'),
  member: []
}
const labelsOf = (...names: string[]): Record<string, string[]> =>
  Object.fromEntries(names.map(name => [name, LABELS[name]]))

/** E11 and E12: every kind of final game, reopened and ended elsewhere. */
async function followsStatus(
  ctx: HarnessContext,
  window: HeroWindow,
  reducedMotion: boolean
): Promise<void> {
  const world = await ctx.fixture('reopen-games')
  const { ids } = world
  await clearSignInLimits(ctx)
  const { client }: { client: TeamStationClient } = await apiAs(
    ctx,
    world.accounts.admin
  )
  // The book is the home team's to keep; a reopen is an administrator's too.
  const scorer = (await apiAs(ctx, world.accounts.scorer))
    .client as TeamStationClient
  const people: Viewer[] = []
  const faults: string[] = []
  try {
    for (const name of ['all', 'member', 'scorer', 'coach'])
      people.push({
        name,
        session: await windowAs(ctx, name, window, {
          reducedMotion,
          timeZone: inAfternoon()
        }),
        section: ''
      })
    const open = (
      label: string,
      gameId: string,
      ...names: string[]
    ): OpenGame =>
      new OpenGame(
        ctx,
        `${window.name} ${label}`,
        reducedMotion,
        gameId,
        people.filter(({ name }) => names.includes(name)),
        faults
      )

    await followsRecorded(
      open('recorded', ids.recordedFinal, 'all', 'member', 'scorer'),
      client,
      scorer,
      ids.recordedFinal
    )
    await ctx.checkpoint(
      `recorded-${window.name}`,
      { expect: [{ text: 'Replay' }] },
      people[0].session.m
    )

    // A score alone: nothing to follow or replay until an out is scored.
    const scoreOnly = open('score only', ids.scoreOnlyFinal, 'all', 'member')
    await scoreOnly.open({ all: 'boxScore', member: 'info' })
    const allPage = scoreOnly.viewer('all').session.page
    const memberPage = scoreOnly.viewer('member').session.page
    const hasPlays = async (page: WebSession['page']): Promise<boolean> =>
      (await sectionPills(page)).some(({ label }) => label === 'Plays')
    await comesTo(
      'the score-only final',
      async () => await heroSays(allPage),
      final(false, 'home', true)
    )
    await scoreOnly.follows(
      'reopen',
      async () => {
        await reopen(client, ids.scoreOnlyFinal)
      },
      underWay(labelsOf('all', 'member'), {
        live: false,
        status: 'live',
        stats: false
      }),
      {
        leaving: 'FINAL',
        also: {
          all: async () => {
            for (const column of ['H', 'E', 'HR'])
              await comesTo(
                `the line score's ${column}`,
                async () => await lineFigures(allPage, column),
                ['–', '–']
              )
          },
          member: async () => {
            await comesTo(
              'the Plays pill',
              async () => await hasPlays(memberPage),
              true
            )
          }
        }
      }
    )
    await scoreOnly.chooses('all', 'info')
    await scoreOnly.follows(
      'out',
      async () => {
        await scoreWith(scorer, ids.scoreOnlyFinal, STRIKEOUT)
      },
      underWay(labelsOf('all', 'member'), {
        live: true,
        status: '',
        stats: true
      }),
      { leaving: 'live' }
    )
    await scoreOnly.chooses('all', 'boxScore')
    await scoreOnly.follows(
      'end',
      async () => {
        await scoreWith(scorer, ids.scoreOnlyFinal, [END_GAME])
      },
      everyone(scoreOnly.viewers, final(true, 'home', true))
    )

    // Another scorer's plays that TeamStation now keeps: FINAL to nothing.
    const converted = open('converted', ids.convertedFinal, 'all', 'member')
    await converted.open({ all: 'boxScore', member: 'info' })
    const before = await settledFinal(converted, true)
    await converted.follows(
      'reopen',
      async () => {
        await reopen(client, ids.convertedFinal)
      },
      underWay(labelsOf('all', 'member'), {
        live: true,
        status: '',
        stats: true
      }),
      { leaving: 'FINAL' }
    )
    await converted.follows(
      'end',
      async () => {
        await scoreWith(scorer, ids.convertedFinal, [END_GAME])
      },
      everyone(converted.viewers, before)
    )

    await followsImported(
      open('imported', ids.importedFinal, 'all', 'scorer'),
      client,
      ids.importedFinal
    )
    await ctx.checkpoint(
      `imported-${window.name}`,
      { expect: [{ text: 'No plays yet' }] },
      people[2].session.m
    )

    // Two totals and the lineups saved before it: a line score comes with
    // the reopen, and TeamStation's lineups make it one to follow live.
    const totals = open('totals only', ids.totalsOnlyFinal, 'all')
    await totals.open({ all: 'boxScore' })
    const totalsPage = totals.viewer('all').session.page
    await comesTo(
      'the totals-only final',
      async () => await heroSays(totalsPage),
      final(false, 'home', false)
    )
    expect(await lineFigures(totalsPage, 'R')).deep.equals([])
    await totals.follows(
      'reopen',
      async () => {
        await reopen(client, ids.totalsOnlyFinal)
      },
      underWay(labelsOf('all'), {
        live: true,
        status: 'IN PROGRESS',
        stats: false
      }),
      {
        leaving: 'FINAL',
        also: {
          all: async () => {
            await comesTo(
              'the line score',
              async () => await lineFigures(totalsPage, 'R'),
              ['2', '6']
            )
          }
        }
      }
    )

    await followsUnpitched(
      open('unpitched', ids.unpitchedFinal, 'all', 'member', 'coach'),
      client,
      scorer,
      ids.unpitchedFinal
    )
    expect(faults, 'what jumped').deep.equals([])
  } finally {
    for (const { session } of people) await session.close()
  }
}

/**
 * A game that ends after midnight says two days in its time, which can take
 * another line beside a longer status: with the gear (`all`) and without it.
 */
async function followsPastMidnight(
  ctx: HarnessContext,
  reducedMotion: boolean
): Promise<void> {
  const faults: string[] = []
  const wrapped: string[] = []
  for (const window of [NARROW, ...WIDTHS]) {
    const { ids, accounts } = await ctx.fixture('reopen-games')
    await clearSignInLimits(ctx)
    const { client }: { client: TeamStationClient } = await apiAs(
      ctx,
      accounts.admin
    )
    const scorer = (await apiAs(ctx, accounts.scorer))
      .client as TeamStationClient
    const { startAt } = await client.game(ids.recordedFinal)
    const viewers: Viewer[] = []
    try {
      for (const name of ['all', 'member'])
        viewers.push({
          name,
          session: await windowAs(ctx, name, window, {
            reducedMotion,
            timeZone: zoneAt(23, startAt)
          }),
          section: ''
        })
      const game = new OpenGame(
        ctx,
        `${window.name} past midnight`,
        reducedMotion,
        ids.recordedFinal,
        viewers,
        faults
      )
      // A long name in the box score runs by itself, past any change.
      await game.open({ all: 'info', member: 'info' })
      const ended = await settledFinal(game, true)
      const lines = async (): Promise<number[]> =>
        await Promise.all(
          viewers.map(async ({ session }) => await timeLines(session.page))
        )
      const onCard = async (when: string): Promise<void> => {
        for (const { name, session } of viewers)
          expect(
            (await outsideCard(session.page)).filter(
              part => name === 'all' || part !== 'gear'
            ),
            `${window.name} ${when}: parts off ${name}'s card`
          ).deep.equals([])
      }
      const before = await lines()
      await onCard('final')
      await game.follows(
        'reopen',
        async () => {
          await reopen(client, ids.recordedFinal)
        },
        underWay(labelsOf('all', 'member'), {
          live: true,
          status: 'IN PROGRESS',
          stats: true
        }),
        { leaving: 'FINAL' }
      )
      const after = await lines()
      await onCard('reopened')
      after.forEach((count, index) => {
        if (count !== before[index])
          wrapped.push(`${window.name} ${viewers[index].name}`)
      })
      await game.follows(
        'end',
        async () => {
          await scoreWith(scorer, ids.recordedFinal, [END_GAME])
        },
        everyone(viewers, ended)
      )
      expect(await lines(), 'the lines it had').deep.equals(before)
      await onCard('ended')

      // A score alone, whose row for Live comes with its first out.
      const scoreOnly = new OpenGame(
        ctx,
        `${window.name} score only past midnight`,
        reducedMotion,
        ids.scoreOnlyFinal,
        viewers,
        faults
      )
      await scoreOnly.open({ all: 'info', member: 'info' })
      const scored = await settledFinal(scoreOnly, false)
      await scoreOnly.follows(
        'reopen',
        async () => {
          await reopen(client, ids.scoreOnlyFinal)
        },
        underWay(labelsOf('all', 'member'), {
          live: false,
          status: 'live',
          stats: false
        }),
        { leaving: 'FINAL' }
      )
      await onCard('score only reopened')
      await scoreOnly.follows(
        'out',
        async () => {
          await scoreWith(scorer, ids.scoreOnlyFinal, STRIKEOUT)
        },
        underWay(labelsOf('all', 'member'), {
          live: true,
          status: '',
          stats: true
        }),
        { leaving: 'live' }
      )
      await scoreOnly.follows(
        'end',
        async () => {
          await scoreWith(scorer, ids.scoreOnlyFinal, [END_GAME])
        },
        everyone(viewers, { ...scored, replay: 'Replay' })
      )
      await onCard('score only ended')
    } finally {
      for (const { session } of viewers) await session.close()
    }
  }
  // Else nothing here was seen to wrap.
  expect(wrapped, 'where the time took another line').includes('430 member')
  expect(faults, 'what jumped').deep.equals([])
}

/** The hero every viewer of a final game shows, read once it has come. */
async function settledFinal(
  game: OpenGame,
  replay: boolean
): Promise<HeroSays> {
  let says: HeroSays | null = null
  for (const { name, session } of game.viewers) {
    await comesTo(
      `${name}'s final hero`,
      async () => {
        says = await heroSays(session.page)
        return [says?.status, says?.replay, says?.actions]
      },
      ['FINAL', replay ? 'Replay' : null, []]
    )
  }
  return says!
}

/** Scored in TeamStation, with `scorer` halfway down its plays. */
async function followsRecorded(
  game: OpenGame,
  admin: TeamStationClient,
  scorer: TeamStationClient,
  id: string
): Promise<void> {
  await game.open({ all: 'boxScore', member: 'info', scorer: 'plays' })
  const final = await settledFinal(game, true)
  expect(final.star, 'a winner to take the star from').not.equals(null)
  const web = game.viewer('scorer').session
  const { page } = web
  await playsDrawn(page)
  const summaries = await inStream(page, 'plays-summary-')
  const lines = await inStream(page, 'plays-line-')
  await scrollTo(page, 0.5)
  expect(
    (await pagePosition({ web })).y,
    'the plays are longer than the window'
  ).above(100)
  const stream = async (): Promise<unknown> => [
    (await inStream(page, 'plays-summary-')).length,
    (await inStream(page, 'plays-line-')).length
  ]
  // The rows above come and go in the hero, and the plays stay where they
  // were being read.
  let read = await lineRead(page)
  const kept = async (): Promise<void> => {
    const now = await lineRead(page, read!.id)
    expect(now?.top, 'where the line being read was').closeTo(read!.top, 1)
  }
  const live = underWay(labelsOf('all', 'member', 'scorer'), {
    live: true,
    status: 'IN PROGRESS',
    stats: true
  })
  const records = await notes(game.viewer('all').session.page)
  await game.follows(
    'reopen',
    async () => {
      await reopen(admin, id)
    },
    live,
    {
      leaving: 'FINAL',
      // The browser scrolls the page down by the row the hero gains, and the
      // app's tab bar makes way as for any scroll, at once with Reduce Motion.
      ignore: game.reducedMotion
        ? [/^(tab-.+|Home|Videos|Schedule|Search|Chat)$/]
        : [],
      also: {
        all: async () => {
          // The result is out of the standings, and out of both records.
          await comesTo(
            'the records without the result',
            async () =>
              (await notes(game.viewer('all').session.page)).join() !==
              records.join(),
            true
          )
        },
        scorer: async () => {
          // It ended with a half, so a new one starts with its first batter.
          await comesTo('the plays and the next batter', stream, [
            summaries.length,
            lines.length + 1
          ])
          await comesTo(
            'the way to the newest play',
            async () => await latestShown({ web }),
            true
          )
          await kept()
        }
      }
    }
  )
  /** An End Game, after which Plays has `after`. */
  const end = async (step: string, after: number[]): Promise<void> => {
    // Back from Videos the page follows the newest play, until it is scrolled.
    await playsDrawn(page)
    for (let turn = 0; turn < 3; turn++) await web.m.scroll({ direction: 'up' })
    await new Promise(resolve => setTimeout(resolve, 500))
    const { y, end: last } = await pagePosition({ web })
    expect(y, 'scrolled up from the newest play').below(last - 200)
    read = await lineRead(page)
    await game.follows(
      step,
      async () => {
        await scoreWith(scorer, id, [END_GAME])
      },
      everyone(game.viewers, final),
      {
        also: {
          all: async () => {
            await comesTo(
              'the records with the result',
              async () => await notes(game.viewer('all').session.page),
              records
            )
          },
          scorer: async () => {
            await comesTo('the half summed up', stream, after)
            await kept()
          }
        }
      }
    )
  }
  // An out, and an at-bat with one pitch: End Game says that it ended with
  // the half and sums the half up, and a reopen takes both back.
  await scoreWith(scorer, id, [...STRIKEOUT, STRIKE])
  const pitched = [summaries.length, lines.length + 2]
  await comesTo('the at-bat under way', stream, pitched)
  await end('end', [summaries.length + 1, lines.length + 2])
  await scrollTo(page, 0.5)
  read = await lineRead(page)
  await game.follows(
    'reopen again',
    async () => {
      await reopen(admin, id)
    },
    live,
    {
      leaving: 'FINAL',
      also: {
        scorer: async () => {
          await comesTo('the at-bat under way again', stream, pitched)
          await kept()
        }
      }
    }
  )
  // Struck out: the next batter has seen no pitch, and his line goes.
  await scoreWith(scorer, id, STRIKEOUT.slice(1))
  await comesTo('the next batter', stream, [summaries.length, lines.length + 3])
  await end('end again', [summaries.length + 1, lines.length + 2])
}

/** An outside scorer's plays, which a reopen takes away. */
async function followsImported(
  game: OpenGame,
  admin: TeamStationClient,
  id: string
): Promise<void> {
  await game.open({ all: 'boxScore', scorer: 'plays' })
  // TeamStation recorded none of it, so there is nothing to replay.
  await settledFinal(game, false)
  const web = game.viewer('scorer').session
  const box = game.viewer('all').session.page
  await playsDrawn(web.page)
  // The innings, and each side's batting and pitching.
  await comesTo('the box score', async () => await tables(box), 5)
  await scrollTo(web.page, 0.5)
  const at = (await pagePosition({ web })).y
  await game.follows(
    'reopen',
    async () => {
      await reopen(admin, id)
    },
    underWay(labelsOf('all', 'scorer'), {
      live: false,
      status: 'IN PROGRESS',
      stats: false
    }),
    {
      leaving: 'FINAL',
      // A tall table closes fast enough that its edge passes over a whole
      // line in one frame. With Reduce Motion on, none closes.
      // The plays have faded out where they stood when the page comes back to
      // its start: none of them moves with it. The hero above does, by itself
      // when it takes its new height in the same frame.
      accepts: (name, flag, all) =>
        name === 'all'
          ? !game.reducedMotion && tableLineLeft(flag, all)
          : flag.kind === 'snap' &&
            flag.elements.some(label =>
              /^(plays-stream|event-hero)$/.test(label)
            ) &&
            !flag.elements.some(label =>
              /^plays-(half|line|summary)-/.test(label)
            ),
      also: {
        all: async () => {
          await comesTo('the innings alone', async () => await tables(box), 1)
        },
        scorer: async () => {
          await comesTo(
            'no plays',
            async () => [
              await inStream(web.page, 'plays-half-'),
              await has(web.page, '[data-testid="plays-none"]'),
              await latestShown({ web })
            ],
            [[], true, false]
          )
          const { y, end } = await pagePosition({ web })
          expect(y, 'where the reader was, or the end').closeTo(
            Math.min(at, end),
            1
          )
        }
      }
    }
  )
}

/** A side's score, which changes at once, as when a run scores. */
const SCORE = /^(0|–)$/

/** Ended before a pitch: Info comes to the front, and `coach` with it. */
async function followsUnpitched(
  game: OpenGame,
  admin: TeamStationClient,
  scorer: TeamStationClient,
  id: string
): Promise<void> {
  await game.open({ all: 'boxScore', member: 'info', coach: null })
  // TeamStation recorded its End Game, and that is what it replays.
  const says = await settledFinal(game, true)
  const coach = game.viewer('coach').session.page
  const first = async (): Promise<string> => {
    const pills = await sectionPills(game.viewer('all').session.page)
    return pills.sort((a, b) => a.left - b.left)[0].label
  }
  const lands =
    (label: string): (() => Promise<void>) =>
    async () => {
      await comesTo(
        "coach's section",
        async () => await sectionOn(coach),
        label
      )
    }
  const comesFirst =
    (label: string): (() => Promise<void>) =>
    async () => {
      await comesTo('the first section', first, label)
    }
  await lands('Box score')()
  await game.follows(
    'reopen',
    async () => {
      await reopen(admin, id)
    },
    Object.fromEntries(
      game.viewers.map(({ name }) => [
        name,
        {
          actions: LABELS[name],
          replay: null,
          status: '',
          star: null,
          winnerColoured: false,
          stats: false
        }
      ])
    ),
    {
      leaving: 'FINAL',
      ignore: [SCORE],
      accepts: (name, flag, all, samples) => {
        if (name !== 'coach') return false
        const { kind, elements, times } = flag
        // Info, just come to, is drawn once it has been read, and makes room
        // for its map once that has been. Read while its page still slides in,
        // it is too little in view to be seen to come: its loading line goes.
        const drawn = all.find(
          ({ kind, elements: [label] }) =>
            (kind === 'pop-in' && label === 'event-info') ||
            (kind === 'pop-out' && label === 'Loading event information')
        )
        return (
          (drawn != null && times.at(-1) === drawn.times.at(-1)) ||
          elements.some(label =>
            /^(event-location(-map)?|Loading map)$/.test(label)
          ) ||
          // Its tab changes place before the pill leaves it: with Reduce
          // Motion on, both only while they are faded out.
          (game.reducedMotion &&
            kind === 'backwards' &&
            elements.every(label => label.startsWith('glass-tab-')) &&
            movedUnseen(flag, samples))
        )
      },
      also: { all: comesFirst('Info'), coach: lands('Info') },
      stays: ['coach']
    }
  )
  await game.follows(
    'end',
    async () => {
      await scoreWith(scorer, id, [END_GAME])
    },
    everyone(game.viewers, says),
    {
      ignore: [SCORE],
      also: { all: comesFirst('Box score'), coach: lands('Box score') },
      stays: ['coach']
    }
  )
}

/** The words under each side's name: `Home · 2–1`. */
async function notes(page: WebSession['page']): Promise<string[]> {
  return (await page.evaluate(`(() =>
    Array.from(document.querySelectorAll('[data-testid="event-hero"] div'))
      .filter(node => node.children.length === 0 && /^(Home|Away)( · |$)/.test(node.textContent))
      .map(node => node.textContent)
  )()`)) as string[]
}

/** A line of the plays, `id` or the one in the middle of the window, and where its top is. */
async function lineRead(
  page: WebSession['page'],
  id?: string
): Promise<{ id: string; top: number } | null> {
  return (await page.evaluate(`(() => {
    const lines = Array.from(document.querySelectorAll('[data-testid^="plays-line-"]'))
      .map(node => ({ id: node.getAttribute('data-testid'), top: node.getBoundingClientRect().top }));
    const id = ${id == null ? 'null' : JSON.stringify(id)};
    return lines.find(line => id === null ? line.top > innerHeight / 2 : line.id === id) ?? null;
  })()`)) as { id: string; top: number } | null
}

async function playsDrawn(page: WebSession['page']): Promise<void> {
  await comesTo(
    'the plays',
    async () => (await inStream(page, 'plays-line-')).length > 0,
    true
  )
}

/** Scrolls the page under the pills to `to`, or to that share of its length when below 1. */
async function scrollTo(page: WebSession['page'], to: number): Promise<void> {
  // Back from another section, Plays reads them again.
  await playsDrawn(page)
  await page.evaluate(`(() => {
    let node = document.querySelector('[data-testid="eventTabContent"]');
    while (node !== null && !/auto|scroll/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
    if (node === null) return;
    const to = ${to};
    node.scrollTop = Math.round(to < 1 ? to * (node.scrollHeight - node.clientHeight) : to);
  })()`)
  await new Promise(resolve => setTimeout(resolve, 500))
}

export default defineHarness({
  id: 'app-shell/game-hero/final-game',
  title:
    'A finished game’s hero shows only Replay, and every open page follows a reopen and an End Game without a jump',
  kind: 'e2e',
  covers: [
    'src/app/components/CrossFade.tsx',
    'src/app/components/FadesIn.tsx',
    'src/app/components/FrozenNameTable.tsx',
    'src/app/components/GameHeroCard.tsx',
    'src/app/components/GlassTabs.tsx',
    'src/app/components/HeldBox.tsx',
    'src/app/components/MovedView.tsx',
    'src/app/components/PillTabs.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/easedSize.ts',
    'src/app/components/fromFirstFrame.ts',
    'src/app/components/pinnedHead.ts',
    'src/app/components/useMotionPreference.ts',
    'src/app/components/usePinnedHead.ts',
    'src/app/plays/PlaysTab.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/gameTabs.ts'
  ],
  stack: 'isolated',
  fixtures: ['reopen-games'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    // Nobody is offered anything on a finished game but its replay.
    'replay-only': async ctx => {
      const { ids, accounts } = await ctx.fixture('reopen-games')
      for (const window of [PHONE, DESKTOP])
        for (const role of ['all', 'scorer', 'coach', 'member', undefined]) {
          const session = await windowAs(ctx, role, window)
          try {
            const who = `${role ?? 'signed-out'}-${window.name}`
            const says = async (): Promise<unknown> => {
              const hero = await heroSays(session.page)
              return [hero?.status, hero?.actions, hero?.replay]
            }
            const rows = async (): Promise<boolean> =>
              await has(
                session.page,
                '[data-testid="event-hero"] :is([data-testid="game-hero-actions"], [data-testid="game-hero-replay-row"] [role="button"])'
              )
            await session.m.openLink({
              link: `${originOf(ctx)}/games/${ids.recordedFinal}`
            })
            await comesTo(`${who}: a recorded final`, says, [
              'FINAL',
              [],
              'Replay'
            ])
            await ctx.checkpoint(`recorded-${who}`, {
              expect: [{ text: 'Replay' }]
            })
            await session.m.openLink({
              link: `${originOf(ctx)}/games/${ids.scoreOnlyFinal}`
            })
            await comesTo(`${who}: a score alone`, says, ['FINAL', [], null])
            expect(await rows(), `${who}: a row on a score alone`).equals(false)
            await ctx.checkpoint(`score-only-${who}`, {
              expect: [{ text: 'FINAL' }]
            })
          } finally {
            await session.close()
          }
        }
      // A game past midnight has the longest words beside the status: they give
      // way to it and to the gear, which stay on the card.
      const { client } = await apiAs(ctx, accounts.admin)
      const { startAt } = await client.game(ids.recordedFinal)
      const late = await windowAs(ctx, 'all', PHONE, {
        timeZone: zoneAt(23, startAt)
      })
      try {
        await late.m.openLink({
          link: `${originOf(ctx)}/games/${ids.recordedFinal}`
        })
        await comesTo(
          'the parts of a hero past midnight that leave its card',
          async () => await outsideCard(late.page),
          []
        )
        await ctx.checkpoint(
          'past-midnight',
          { expect: [{ text: '.*–.*day,.*AM' }, { text: 'FINAL' }] },
          late.m
        )
      } finally {
        await late.close()
      }
    },
    'follows-status': async ctx => {
      for (const window of WIDTHS) await followsStatus(ctx, window, false)
    },
    'follows-status-reduced': async ctx => {
      for (const window of WIDTHS) await followsStatus(ctx, window, true)
    },
    'past-midnight': async ctx => {
      await followsPastMidnight(ctx, false)
    },
    'past-midnight-reduced': async ctx => {
      await followsPastMidnight(ctx, true)
    },
    // Home's card is the same card, and follows the same way.
    'home-card': async ctx => {
      for (const window of WIDTHS) {
        const world = await ctx.fixture('reopen-games')
        const session = await windowAs(ctx, 'member', window, {
          timeZone: inAfternoon()
        })
        try {
          await clearSignInLimits(ctx)
          const { client }: { client: TeamStationClient } = await apiAs(
            ctx,
            world.accounts.admin
          )
          await session.m.openLink({ link: `${originOf(ctx)}/` })
          const { page } = session
          await comesTo(
            "Home's recent game",
            async () => await heroSays(page),
            final(false, 'home', false)
          )
          const names = await watchNames(page)
          const reports = await watchChange(
            `home ${window.name}`,
            [
              {
                name: 'member',
                page,
                follows: async () => {
                  await comesTo(
                    "Home's card once it is reopened",
                    async () => await heroSays(page),
                    {
                      actions: [],
                      replay: null,
                      status: 'live',
                      star: null,
                      winnerColoured: false,
                      stats: false
                    }
                  )
                }
              }
            ],
            async () => {
              await reopen(client, world.ids.scoreOnlyFinal)
            },
            {
              dir: ctx.artifact('motion'),
              ignore: [
                DRAWS_NOTHING,
                // The record in the row under Your Teams, not the card's.
                /^(.+, )?Reopen Season \w+ · \d+–\d+–\d+$/
              ]
            }
          )
          expectNamesStill(`home ${window.name}`, await names(), true)
          expect(rightEdgeDrift(reports.get('member')!, 'FINAL')).at.most(1)
          await ctx.checkpoint(`home-${window.name}`, {
            expect: [{ text: 'live' }]
          })
        } finally {
          await session.close()
        }
      }
    }
  }
})
