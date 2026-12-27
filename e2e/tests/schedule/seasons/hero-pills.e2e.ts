import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { waitForExpression, type Web } from '../../../core/webReads'
import {
  type Arrivals,
  type Change,
  change,
  recordOf
} from '../../../rigs/app/heroArrivals'
import {
  type Drawn,
  type HeroCard,
  rested,
  rowOf
} from '../../../rigs/app/heroPage'
import {
  discOf,
  overName,
  type Piece,
  rowProblems
} from '../../../rigs/app/heroPillsLogic'
import { sql } from '../../../rigs/eventWeb'
import { holdRequests } from '../../../rigs/league/assessmentMotion'
import {
  joinMember,
  longName,
  nameWolves,
  shortName
} from '../../../rigs/schedule/heroCards'
import { apiAs, contains, visit } from '../divisions/divisionWeb'
import { scrolledAsOnPhones } from './seasonlessWeb'

/**
 * The top row of the League, Season, Division and Team hero cards in a
 * browser, over the `settings-league` and `seasonless-league` worlds: at three
 * widths, for a viewer who manages the group, one who belongs to it and one
 * who follows it, each pill's top edge is level with the settings gear's
 * visible disc and the pills and the disc are evenly spaced; with no gear the
 * kind pill ends at the card's padding.
 *
 * Every card is photographed once it has rested and before it is judged, and
 * all are judged before the scenario fails, so a run on a build with the row
 * wrong still leaves every picture.
 *
 * `arrivals-motion` holds what a card waits for (who may manage it, its
 * standings, the viewer's follows, a changed role, a new name), lets it come
 * with the card on show, and judges what a person sees: each piece eases in,
 * out or along, and with Reduce Motion only fades. It needs a browser whose
 * frames, requests and motion setting can be reached.
 */

const WIDTHS = [
  { width: 320, height: 700 },
  { width: 390, height: 844 },
  { width: 1440, height: 900 }
] as const

/** The width from which a manager's place is beside the kind pill. */
const PLACE_BESIDE_FROM = 333

/** A hero card as one of the world's people sees it. */
interface Card extends HeroCard {
  role: string
  path: string
  before?: () => Promise<unknown>
  after?: () => Promise<unknown>
}

/** Signs whoever the browser holds out, and `role` in. */
async function become(
  web: Web & { m: any },
  origin: string,
  signIn: (role: string, on: any) => Promise<unknown>,
  role: string
): Promise<void> {
  await web.web.evaluate(async () => {
    await fetch('/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'include'
    }).catch(() => undefined)
    localStorage.clear()
    sessionStorage.clear()
    return true
  })
  await web.m.openLink({ link: `${origin}/sign-in` })
  await signIn(role, web.m)
}

const PHONE = { width: 390, height: 844 }
const DESK = { width: 1440, height: 900 }

/** The world as the arrivals change it, and what they are judged in. */
interface Stage extends Arrivals {
  origin: string
  /** One of the world's people asks the server for something. */
  request: (
    role: string,
    method: string,
    path: string,
    body?: unknown
  ) => Promise<void>
}

const KIND: Piece = {
  what: 'the kind pill',
  label: 'hero-kind-pill',
  does: 'stays'
}
const PLACE = {
  what: 'the place',
  label: '1st Place',
  inside: 'badge'
} as const
const FOLLOW = { what: 'Follow', label: 'Follow', inside: 'button' } as const
const FOLLOWING = {
  what: 'Following',
  label: 'Following',
  inside: 'button'
} as const
/** Follow's button while its answer is waited for: a spinner for its words. */
const WAITING = {
  what: 'the waiting pill',
  label: '[progressbar]',
  inside: 'button'
} as const
const gearOf = (label: string): Omit<Piece, 'does'> => ({
  what: 'the gear',
  label,
  disc: true
})
const words = (label: string): Omit<Piece, 'does'> => ({
  what: `"${label}"`,
  label,
  words: true
})
/** A name of a level below the league: its own, and the world's nonce. */
const named = (world: FixtureManifest, name: string): string =>
  `${name} ${world.nonce}`
/** The initials a tile without a picture shows. */
const initials = (name: string): string =>
  name
    .split(' ')
    .slice(0, 2)
    .map(word => word.charAt(0))
    .join('')

async function rename(
  ctx: HarnessContext,
  division: string,
  name: string
): Promise<void> {
  await sql(ctx, 'update divisions set name = $2 where id = $1', [
    division,
    name
  ])
}

/** Opens a page while every request of `hold`'s is answered `body`, until the card rests. */
async function openAnswering(
  s: Stage,
  hold: Awaited<ReturnType<typeof holdRequests>>,
  body: unknown,
  path: string,
  card: HeroCard
): Promise<void> {
  const page = { opening: true }
  const answering = (async () => {
    while (page.opening) {
      await hold.answer(body)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  })()
  try {
    await visit(s.ctx, s.web, path)
    await contains(s.web, card.name)
    await rested(s.web, card)
  } finally {
    page.opening = false
    await answering
  }
}

/** The gear of a division its manager opens by its link. */
async function gearArrives(s: Stage): Promise<void> {
  const { ids } = s.world
  const name = 'Winter Weekends'
  await rename(s.ctx, ids.divisionA, name)
  const card: HeroCard = { file: 'division', name, kind: 'Division' }
  const hold = await holdRequests(s.web, '*/invites?*')
  try {
    await visit(s.ctx, s.web, `/divisions/${ids.divisionA}`)
    await hold.caught()
    await change(s, {
      label: 'division-gear-arrives',
      strip: 'division-gear-arrives',
      act: hold.release,
      before: card,
      after: { ...card, gear: 'Division settings' },
      pieces: [
        { ...KIND, slides: true },
        { ...gearOf('Division settings'), does: 'comes', slides: true },
        { ...words(name), does: 'stays' }
      ],
      name: 'beside',
      rewraps: [1, 2]
    })
  } finally {
    await hold.stop()
    await rename(s.ctx, ids.divisionA, named(s.world, name))
  }
}

/**
 * The standings of a team already on show: its first are none, and those of
 * its next read, which a person added to it starts, are held and let go.
 */
async function placeArrives(
  s: Stage,
  label: string,
  name: string,
  {
    card,
    pieces,
    moves,
    rests,
    strip
  }: {
    card: Partial<HeroCard>
    pieces: Piece[]
    /** The name goes below the controls. */
    moves: boolean
    /** Where it is throughout, for one that stays. */
    rests?: 'beside' | 'below'
    strip?: string
  },
  ready?: () => Promise<void>
): Promise<void> {
  const { ids, accounts } = s.world
  await nameWolves(s.ctx, s.world, name)
  const before: HeroCard = { file: label, name, kind: 'Team', ...card }
  const people = `/manage/team/${ids.teamA}/people`
  const hold = await holdRequests(s.web, '*/standings*')
  try {
    await openAnswering(s, hold, [], `/groups/team/${ids.teamA}`, before)
    await ready?.()
    await s.request('admin', 'POST', people, {
      userId: accounts.coach.userId,
      admin: false,
      flags: []
    })
    await hold.caught()
    let record = ''
    const drawn = pieces
    await change(s, {
      label,
      strip,
      act: async () => {
        await hold.release()
        // Read as it comes: what it says is the world's own.
        for (let wait = 0; record === '' && wait < 100; wait++) {
          record = await recordOf(s.web)
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        drawn.push({ ...words(record), does: 'comes' })
      },
      before,
      after: { ...before, place: card.gear == null ? 'under' : 'beside' },
      pieces: drawn,
      name: moves ? 'below' : (rests ?? 'beside')
    })
  } finally {
    await hold.stop()
    await s.request('admin', 'DELETE', `${people}/${accounts.coach.userId}`)
    await nameWolves(s.ctx, s.world, shortName(s.world))
  }
}

/** A team's place and record, for the person who manages it. */
async function managerPlace(s: Stage): Promise<void> {
  const short = shortName(s.world)
  const arrives = async (
    label: string,
    name: string,
    moves: boolean,
    strip?: string,
    rests?: 'below'
  ): Promise<void> => {
    await placeArrives(s, label, name, {
      card: { gear: 'Manage' },
      moves,
      rests,
      strip,
      pieces: [
        KIND,
        { ...gearOf('Manage'), does: 'stays' },
        { ...PLACE, does: 'comes' },
        { ...words(name), does: moves ? 'replaced' : 'stays' }
      ]
    })
  }
  await arrives('team-place-arrives', short, true, 'team-place-arrives')
  // Its longest word does not fit beside the gear: it is below from the start.
  await arrives(
    'team-place-arrives-long-name',
    longName(s.world),
    false,
    undefined,
    'below'
  )
  await s.web.resize(DESK)
  await arrives('team-place-arrives-wide', short, false)
  await s.web.resize(PHONE)
}

/** Follow, on the three cards a visitor is offered it on. */
async function followArrives(s: Stage): Promise<void> {
  const { ids } = s.world
  const short = shortName(s.world)
  const cards: Array<[HeroCard, string, 'beside' | 'below', string?]> = [
    [
      {
        file: 'league',
        name: named(s.world, 'Willow Woods'),
        kind: 'League'
      },
      `/groups/league/${ids.leagueA}`,
      'beside',
      'follow-arrives'
    ],
    [
      {
        file: 'division',
        name: named(s.world, 'Winter Weekends'),
        kind: 'Division'
      },
      `/groups/division/${ids.divisionA}`,
      'beside'
    ],
    [
      { file: 'team', name: short, kind: 'Team', place: 'under' },
      `/groups/team/${ids.teamA}`,
      'below'
    ]
  ]
  for (const [card, path, name, strip] of cards) {
    const hold = await holdRequests(s.web, '*/me/follows*', 'GET')
    try {
      await visit(s.ctx, s.web, path)
      await hold.caught()
      await change(s, {
        label: `follow-arrives-${card.file}`,
        strip,
        act: hold.release,
        before: card,
        after: { ...card, follow: 'Follow' },
        pieces: [
          KIND,
          ...(card.place == null ? [] : [{ ...PLACE, does: 'stays' } as const]),
          { ...FOLLOW, does: 'comes' },
          { ...words(card.name), does: 'stays' }
        ],
        name
      })
    } finally {
      await hold.stop()
    }
  }
}

/** A place that comes above a visitor's Follow, which goes down once. */
async function visitorPlace(s: Stage): Promise<void> {
  const three = `Winter Wolves Baseball Club ${s.world.nonce}`
  for (const [label, name, wide] of [
    ['visitor-place-arrives', shortName(s.world), false],
    ['visitor-place-arrives-three-lines', three, false],
    ['visitor-place-arrives-wide', three, true]
  ] as const) {
    if (wide) await s.web.resize(DESK)
    const card = { follow: 'Follow' } as const
    await placeArrives(
      s,
      label,
      name,
      {
        card,
        moves: !wide,
        pieces: [
          KIND,
          { ...PLACE, does: 'comes' },
          { ...FOLLOW, does: 'stays', slides: true },
          { ...words(name), does: wide ? 'stays' : 'replaced' }
        ]
      },
      async () => {
        if (name !== three || wide) return
        const drawn = await rested(s.web, {
          ...card,
          file: label,
          name,
          kind: 'Team'
        })
        const lines = new Set(drawn.name.map(({ y }) => Math.round(y))).size
        expect(lines, `${name} beside Follow, in lines`).equals(3)
      }
    )
    if (wide) await s.web.resize(PHONE)
  }
}

/** Follow pressed, its answer held, then Following pressed the same way. */
async function followPressed(s: Stage): Promise<void> {
  const { ids } = s.world
  const name = shortName(s.world)
  const card: HeroCard = { file: 'team', name, kind: 'Team', place: 'under' }
  const pills = { Follow: FOLLOW, Following: FOLLOWING }
  const labels = { Follow: `Follow ${name}`, Following: `Unfollow ${name}` }
  await visit(s.ctx, s.web, `/groups/team/${ids.teamA}`)
  await contains(s.web, name)
  await rested(s.web, { ...card, follow: 'Follow' })
  for (const [from, to, method] of [
    ['Follow', 'Following', 'PUT'],
    ['Following', 'Follow', 'DELETE']
  ] as const) {
    const hold = await holdRequests(s.web, '*/me/follows/team/*', method)
    const step = {
      name: 'below',
      together: [FOLLOW, WAITING, FOLLOWING]
    } as const
    const pressed = `${from.toLowerCase()}-pressed`
    const answered = `${from.toLowerCase()}-answered`
    const rest: Piece[] = [
      KIND,
      { ...PLACE, does: 'stays' },
      { ...words(name), does: 'stays' }
    ]
    try {
      await change(s, {
        ...step,
        label: pressed,
        strip: pressed,
        act: async () => {
          await s.web.m.tapOn({ css: `[aria-label="${labels[from]}"]` })
          await hold.caught()
        },
        before: { ...card, follow: from },
        // The waiting pill has a spinner where its words were.
        after: { ...card, follow: 'waiting' },
        pieces: [
          ...rest,
          { ...pills[from], does: 'goes' },
          { ...WAITING, does: 'comes', waits: 'after' }
        ]
      })
      await change(s, {
        ...step,
        label: answered,
        strip: answered,
        act: hold.release,
        before: { ...card, follow: 'waiting' },
        after: { ...card, follow: to },
        pieces: [
          ...rest,
          { ...WAITING, does: 'goes', waits: 'before' },
          { ...pills[to], does: 'comes' }
        ]
      })
    } finally {
      await hold.stop()
    }
  }
}

/**
 * Runs a change whose page reads its group again (`/divisions/:id`,
 * `/teams/:id`), that read held.
 */
async function onReread(
  s: Stage,
  read: string,
  change_: () => Promise<void>,
  step: Omit<Change, 'act'>
): Promise<void> {
  const hold = await holdRequests(s.web, `*${read}`, 'GET')
  try {
    await change_()
    await hold.caught()
    await change(s, { ...step, act: hold.release })
  } finally {
    await hold.stop()
  }
}

/**
 * A name that fits on one line beside the gear, and not beside the gear with
 * Following still under the pill: laid out as Following leaves, it would break
 * and come back.
 */
async function tightName(s: Stage, drawn: Drawn): Promise<string> {
  const { kind, follow, inner, name } = drawn
  if (follow == null) throw new Error('No Following to measure beside')
  // The gear's disc and the gap before it, then the name's own gap.
  const beside = inner.right - name[0].x - 40 - 8
  const over = beside - Math.max(kind.box.width, follow.box.width)
  const under = beside - kind.box.width
  const found = await s.web.web.evaluate(
    (shown: string, least: number, most: number) => {
      // The card's own: a row under it may say the name too, smaller.
      const node = [...document.querySelectorAll('[dir="auto"]')]
        .filter(each => each.textContent === shown)
        .sort(
          (a, b) =>
            parseFloat(getComputedStyle(b).fontSize) -
            parseFloat(getComputedStyle(a).fontSize)
        )
        .shift()
      const pen = document.createElement('canvas').getContext('2d')
      if (node === undefined || pen === null) throw new Error('No name')
      const style = getComputedStyle(node)
      pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      const days = [
        'Days',
        'Games',
        'Sunday',
        'Evening',
        'Saturday',
        'Weekends'
      ]
      const names = ['Fall', 'Winter', 'Spring', 'Summer'].flatMap(season =>
        days.flatMap(day => [`${season} ${day}`, `${season} ${day} II`])
      )
      const fits = names.filter(each => {
        const { width } = pen.measureText(each)
        return width > least && width < most
      })
      return fits.length === 0 ? '' : fits[0]
    },
    drawnName(s),
    over + 3,
    under - 3
  )
  if (found === '')
    throw new Error(`No name is between ${over} and ${under} wide`)
  return found
}
const drawnName = (s: Stage): string => named(s.world, 'Winter Weekends')

/** A visitor made an admin of the division on show, and back. */
async function divisionRole(s: Stage): Promise<void> {
  const { ids, accounts } = s.world
  const path = `/groups/division/${ids.divisionA}`
  const follow = `/me/follows/division/${ids.divisionA}`
  const people = `/manage/division/${ids.divisionA}/people`
  const card: HeroCard = {
    file: 'division-role',
    name: drawnName(s),
    kind: 'Division',
    follow: 'Following'
  }
  await s.request('visitor', 'PUT', follow)
  try {
    await visit(s.ctx, s.web, path)
    await contains(s.web, card.name)
    const name = await tightName(s, await rested(s.web, card))
    await rename(s.ctx, ids.divisionA, name)
    await visit(s.ctx, s.web, path)
    await contains(s.web, name)
    const visitor = { ...card, name }
    const admin: HeroCard = {
      ...visitor,
      follow: undefined,
      gear: 'Division settings'
    }
    const pieces = (does: 'comes' | 'goes'): Piece[] => [
      { ...KIND, slides: true },
      { ...gearOf('Division settings'), does, slides: true },
      {
        ...FOLLOWING,
        does: does === 'comes' ? 'goes' : 'comes',
        // It leaves with the pill above it as the gear comes in.
        slides: true
      },
      { ...words(name), does: 'stays' },
      ...['TEAMS', 'GAMES', 'VIDEOS'].map(label => ({ ...words(label), does }))
    ]
    await onReread(
      s,
      `/divisions/${ids.divisionA}`,
      async () => {
        await s.request('admin', 'POST', people, {
          userId: accounts.visitor.userId,
          admin: true,
          flags: []
        })
      },
      {
        label: 'division-role-given',
        strip: 'division-role-given',
        before: visitor,
        after: admin,
        pieces: pieces('comes'),
        name: 'beside'
      }
    )
    await onReread(
      s,
      `/divisions/${ids.divisionA}`,
      async () => {
        await s.request(
          'admin',
          'DELETE',
          `${people}/${accounts.visitor.userId}`
        )
      },
      {
        label: 'division-role-taken',
        strip: 'division-role-taken',
        before: admin,
        after: visitor,
        pieces: pieces('goes'),
        name: 'beside'
      }
    )
  } finally {
    await rename(s.ctx, ids.divisionA, drawnName(s))
    await s.request('visitor', 'DELETE', follow)
  }
}

/** The division renamed by its admin while a visitor has it open. */
async function divisionRenamed(s: Stage): Promise<void> {
  const { ids } = s.world
  const path = `/groups/division/${ids.divisionA}`
  const [name, next] = ['Winter Days', 'Spring Baseball Saturdays']
  await rename(s.ctx, ids.divisionA, name)
  const card: HeroCard = {
    file: 'division-renamed',
    name,
    kind: 'Division',
    follow: 'Follow'
  }
  try {
    await visit(s.ctx, s.web, path)
    await contains(s.web, name)
    await rested(s.web, card)
    await onReread(
      s,
      `/divisions/${ids.divisionA}`,
      async () => {
        await s.request('admin', 'PUT', path, { name: next })
      },
      {
        label: 'division-renamed',
        strip: 'division-renamed',
        before: card,
        after: { ...card, name: next },
        pieces: [
          KIND,
          { ...words(name), does: 'goes' },
          { ...words(next), does: 'comes' },
          { ...words(initials(name)), does: 'goes' },
          { ...words(initials(next)), does: 'comes' }
        ],
        name: 'beside'
      }
    )
  } finally {
    await rename(s.ctx, ids.divisionA, drawnName(s))
  }
}

/** A member of the team on show made its manager, and back. */
async function teamRole(s: Stage): Promise<void> {
  const { ids, accounts } = s.world
  const path = `/groups/team/${ids.teamA}`
  const role = `/manage/team/${ids.teamA}/people/${accounts.member.userId}/roles/admin`
  const name = shortName(s.world)
  const member: HeroCard = {
    file: 'team-role',
    name,
    kind: 'Team',
    place: 'under'
  }
  const manager: HeroCard = { ...member, place: 'beside', gear: 'Manage' }
  const give = async (): Promise<void> => {
    await s.request('admin', 'PUT', role, {})
  }
  const take = async (): Promise<void> => {
    await s.request('admin', 'DELETE', role)
  }
  for (const wide of [false, true]) {
    if (wide) await s.web.resize(DESK)
    await visit(s.ctx, s.web, path)
    await contains(s.web, name)
    await rested(s.web, member)
    const record = await recordOf(s.web)
    const pieces = (does: 'comes' | 'goes'): Piece[] => [
      { ...KIND, slides: true },
      { ...gearOf('Manage'), does, slides: true },
      // From under the pill to beside it, or back, each riding with the pill.
      { ...PLACE, does: 'replaced', slides: true },
      { ...words(name), does: wide ? 'stays' : 'replaced' },
      { ...words(record), does: wide ? 'stays' : 'replaced' }
    ]
    const at = wide ? '-wide' : ''
    await onReread(s, `/teams/${ids.teamA}`, give, {
      label: `team-role-given${at}`,
      strip: wide ? undefined : 'team-role-given',
      before: member,
      after: manager,
      pieces: pieces('comes'),
      name: wide ? 'beside' : 'below'
    })
    await onReread(s, `/teams/${ids.teamA}`, take, {
      label: `team-role-taken${at}`,
      strip: wide ? undefined : 'team-role-taken',
      before: manager,
      after: member,
      pieces: pieces('goes'),
      name: 'beside'
    })
    // The role again, and then a read of the standings that has none.
    const hold = await holdRequests(s.web, '*/standings*')
    try {
      await give()
      await hold.caught()
      await rested(s.web, manager)
      await change(s, {
        label: `team-place-goes${at}`,
        strip: wide ? undefined : 'team-place-goes',
        act: async () => {
          await hold.answer([])
        },
        before: manager,
        after: { ...manager, place: undefined },
        pieces: [
          KIND,
          { ...gearOf('Manage'), does: 'stays' },
          { ...PLACE, does: 'goes' },
          { ...words(name), does: wide ? 'stays' : 'replaced' },
          { ...words(record), does: 'goes' }
        ],
        name: 'beside'
      })
    } finally {
      await hold.stop()
      await take()
    }
    if (wide) await s.web.resize(PHONE)
  }
}

export default defineHarness({
  id: 'schedule/seasons/hero-pills',
  title:
    'The pills on a league, season, division or team card are level with its gear and evenly spaced',
  kind: 'e2e',
  covers: [
    'src/app/components/HeroTop.tsx',
    'src/app/components/HeroControls.tsx',
    'src/app/components/SlideSlot.tsx',
    'src/app/components/FollowButton.tsx',
    'src/app/components/useMayManage.ts',
    'src/app/components/StatGrid.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/TeamScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league', 'seasonless-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: ['hidden-element'],
  manual: false,
  scenarios: {
    aligned: async ctx => {
      const world = await ctx.fixture('settings-league')
      const other = await ctx.fixture('seasonless-league')
      const { ids, nonce } = world
      const origin = ctx.stack.origin.replace(/\/+$/, '')
      await joinMember(ctx, world)
      const wolves = `/groups/team/${ids.teamA}`
      const visitors = {
        path: `/groups/team/${ids.standaloneTeam}`,
        name: `Demo Visitors ${nonce}`,
        kind: 'Team'
      } as const
      const willow = {
        path: `/groups/league/${ids.leagueA}`,
        name: `Willow Woods ${nonce}`,
        kind: 'League'
      } as const
      const asVisitor = async (method: 'PUT' | 'DELETE'): Promise<void> => {
        const { status } = await apiAs(
          ctx,
          world,
          'visitor',
          method,
          `/me/follows/team/${ids.teamA}`
        )
        expect(status, `${method} the follow`).lessThan(300)
      }
      const team = {
        path: wolves,
        name: shortName(world),
        kind: 'Team'
      } as const
      const cards: Card[] = [
        {
          ...team,
          file: 'team-place',
          role: 'admin',
          place: 'beside',
          gear: 'Manage'
        },
        {
          ...team,
          file: 'team-long-name',
          role: 'admin',
          name: longName(world),
          place: 'beside',
          gear: 'Manage',
          before: async () => {
            await nameWolves(ctx, world, longName(world))
          },
          after: async () => {
            await nameWolves(ctx, world, shortName(world))
          }
        },
        {
          ...willow,
          file: 'league',
          role: 'admin',
          gear: 'League settings'
        },
        {
          file: 'division',
          role: 'admin',
          path: `/groups/division/${ids.divisionA}`,
          name: `Winter Weekends ${nonce}`,
          kind: 'Division',
          gear: 'Division settings'
        },
        {
          ...visitors,
          file: 'team-no-place',
          role: 'coach',
          gear: 'Manage'
        },
        {
          file: 'season',
          role: 'leagueAdmin',
          path: `/seasons/${other.ids.spring2027}`,
          name: 'Spring 2027',
          kind: 'Season',
          gear: 'Season settings'
        },
        {
          file: 'division-refused',
          role: 'divisionMember',
          path: `/divisions/${other.ids.twelveU}`,
          name: `12U ${other.nonce}`,
          kind: 'Division',
          refused: true
        },
        {
          ...willow,
          file: 'league-visitor',
          role: 'visitor',
          follow: 'Follow'
        },
        {
          ...team,
          file: 'team-visitor',
          role: 'visitor',
          place: 'under',
          follow: 'Follow'
        },
        {
          ...team,
          file: 'team-follower',
          role: 'visitor',
          place: 'under',
          follow: 'Following',
          before: async () => {
            await asVisitor('PUT')
          },
          after: async () => {
            await asVisitor('DELETE')
          }
        },
        { ...visitors, file: 'team-lone-pill', role: 'member' },
        { ...team, file: 'team-member-place', role: 'member', place: 'under' }
      ]
      const problems: string[] = []
      const read: Record<string, Drawn> = {}
      for (const size of WIDTHS) {
        const web = await ctx.browser(size)
        await web.m.openLink({ link: `${origin}/sign-in` })
        let signedIn: string | undefined
        for (const given of cards) {
          // A phone this narrow has no room for the place beside the gear.
          const card: Card =
            given.place === 'beside' && size.width < PLACE_BESIDE_FROM
              ? { ...given, place: 'under' }
              : given
          const at = `${card.file}-${size.width}`
          if (signedIn !== card.role) {
            if (signedIn == null) await ctx.signIn(card.role, web.m)
            else await become(web, origin, ctx.signIn, card.role)
            signedIn = card.role
          }
          await card.before?.()
          await visit(ctx, web, card.path)
          await contains(web, card.name)
          const drawn = await rested(web, card)
          read[at] = drawn
          await web.m.takeScreenshot(ctx.artifact(`${at}.png`))
          const row = rowOf(card, drawn)
          const { target } = row
          problems.push(
            ...[
              ...rowProblems(row),
              ...overName(drawn.name, [
                ...row.row,
                ...(row.under ?? []),
                ...(target == null
                  ? []
                  : [{ words: 'the gear', box: discOf(target) }])
              ]),
              ...(drawn.sideways > 0 ? ['the page scrolls sideways'] : [])
            ].map(problem => `${at}: ${problem}`)
          )
          if (target != null) {
            // The target's empty left edge, over the pill's end.
            await web.m.tapOnPoint({
              point: `${Math.ceil(target.x) + 1},${Math.round(target.y + target.height / 2)}`
            })
            await waitForExpression(
              web,
              `document.body.innerText.includes('${card.kind.toUpperCase()} DETAILS')`
            ).catch(() => {
              problems.push(
                `${at}: a press at the gear's left edge opens nothing`
              )
            })
          }
          await card.after?.()
        }
        await web.close()
      }
      writeFileSync(
        ctx.artifact('aligned.json'),
        `${JSON.stringify({ problems, read }, null, 1)}\n`
      )
      expect(problems, 'the hero cards’ top rows').deep.equals([])
    },
    'arrivals-motion': async ctx => {
      const world = await ctx.fixture('settings-league')
      const origin = ctx.stack.origin.replace(/\/+$/, '')
      await joinMember(ctx, world)
      const problems: string[] = []
      const reports: Arrivals['reports'] = []
      try {
        for (const reduced of [false, true])
          for (const [role, steps] of [
            ['admin', [gearArrives, managerPlace]],
            [
              'visitor',
              [
                followArrives,
                visitorPlace,
                followPressed,
                divisionRole,
                divisionRenamed
              ]
            ],
            ['member', [teamRole]]
          ] as const) {
            const web = await ctx.browser(PHONE, {
              widest: DESK,
              ...(reduced ? { reducedMotion: true } : {})
            })
            await web.m.openLink({ link: `${origin}/sign-in` })
            await ctx.signIn(role, web.m)
            const stage: Stage = {
              ctx,
              world,
              web,
              reduced,
              origin,
              problems,
              reports,
              around: scrolledAsOnPhones,
              request: async (asker, method, path, body) => {
                const { status } = await apiAs(
                  ctx,
                  world,
                  asker,
                  method,
                  path,
                  body
                )
                expect(status, `${asker}: ${method} ${path}`).lessThan(300)
              }
            }
            for (const step of steps) await step(stage)
            await web.close()
          }
      } finally {
        writeFileSync(
          ctx.artifact('arrivals.json'),
          `${JSON.stringify(
            {
              problems,
              flags: reports.map(({ label, flags, frames, frameMs }) => ({
                label,
                frames,
                frameMs,
                flags: flags.map(({ kind, detail }) => `${kind}: ${detail}`)
              }))
            },
            null,
            1
          )}\n`
        )
      }
      expect(problems, 'what a person sees go wrong').deep.equals([])
    }
  }
})
