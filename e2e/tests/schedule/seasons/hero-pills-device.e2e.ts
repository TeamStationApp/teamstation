import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { signedOutUnlessAs } from '../../../core/accountSession'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  type Box,
  type HeroRow,
  KIND_REM,
  type Pill,
  pillOfLabel,
  PLACE_BESIDE_FROM,
  PLACE_REM,
  rowProblems
} from '../../../rigs/app/heroPillsLogic'
import {
  captureUnavailable,
  openSearch,
  PLACEHOLDER,
  typeKeys
} from '../../../rigs/app/keyboardDock'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { screenBox } from '../../../rigs/app-shell/screenBox'
import {
  barScale,
  flatten,
  type HierarchyNode,
  inside,
  label
} from '../../../rigs/people/pinnedHeadLogic'
import {
  joinMember,
  longName,
  nameWolves,
  shortName
} from '../../../rigs/schedule/heroCards'

/**
 * The top row of the League, Season, Division and Team hero cards on a phone,
 * in the app and in Safari: each pill's top edge level with the settings
 * gear's visible disc, the pills and the disc evenly spaced, and with no gear
 * the kind pill at the card's top right. Each gear is tapped and opens its
 * Settings.
 *
 * The boxes are the view hierarchy's. In the app each pill has its own; in
 * Safari the kind pill does, and the place pill's is worked out from its
 * words', which are all Safari's tree lists of it.
 *
 * It needs the phone at its default text size: larger text puts a manager's
 * place under the kind pill on a wider phone than it does here.
 *
 * Every card is photographed before it is judged, and all are judged before
 * the scenario fails, so a run on a build with the row wrong still leaves
 * every picture.
 *
 * `arrivals` films the app from the tap on Home or in Search that opens a card
 * (a link would launch the app, whose splash covers what arrives) until the
 * card has rested, for its manager, a member and a visitor: the gear, the
 * place, the record and Follow come as each is known. The films show how; the
 * scenario judges where all of it rests.
 */

/** A phone's margin beside a card, then the card's border and its padding. */
const INSET = 16 + 1 + 16

type Kind = 'League' | 'Season' | 'Division' | 'Team'

interface Card {
  file: string
  role: 'admin' | 'member' | 'visitor'
  path: string
  name: string
  kind: Kind
  place?: 'beside' | 'under'
  gear?: string
  follow?: string
  before?: () => Promise<unknown>
  after?: () => Promise<unknown>
}

interface Phone {
  ctx: HarnessContext
  m: any
  surface: 'ios' | 'android' | 'safari'
  /** Opens a page of the app, or of the web app in Safari. */
  open: (path: string) => Promise<void>
}

const exactly = (text: string): string =>
  `^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function phoneOf(ctx: HarnessContext): Promise<Phone> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  if (ctx.surface === 'web-safari-ios') {
    const m = await ctx.mobileBrowser('phone', `${origin}/sign-in`)
    return {
      ctx,
      m,
      surface: 'safari',
      open: async path => {
        await m.openLink({ link: `${origin}${path}`, browser: true })
      }
    }
  }
  const ios = ctx.surface === 'ios-app'
  const m = ctx.attached('phone')
  const appId = ctx.app(ios ? 'teamstation-ios' : 'teamstation-android')
  return {
    ctx,
    m,
    surface: ios ? 'ios' : 'android',
    open: async path => {
      await openInApp(m, appId, appLink(path))
    }
  }
}

/** The boxed nodes reading `text`, from the top: the hero is above the tabs. */
const reading = (nodes: HierarchyNode[], text: string): HierarchyNode[] =>
  nodes
    .filter(
      node =>
        label(node) === text &&
        node.bounds != null &&
        node.bounds.width > 0 &&
        node.bounds.height > 0
    )
    .sort((a, b) => a.bounds!.y - b.bounds!.y)

/** A pill's own box where the tree has it, else one worked out from its words. */
function pillReading(
  nodes: HierarchyNode[],
  words: string,
  heightRem: number,
  scale: number
): Pill | undefined {
  const found = reading(nodes, words)[0]?.bounds
  if (found == null) return undefined
  const own = nodes.find(
    node =>
      node.id === 'settings-pill-badge' &&
      node.bounds != null &&
      inside(node.bounds, found)
  )?.bounds
  // Safari lists the kind pill whole, by its name: as tall as the pill is.
  const whole = Math.abs(found.height / scale - heightRem * 16) <= 1
  return {
    words,
    box: own ?? (whole ? found : pillOfLabel(found, heightRem, scale))
  }
}

interface Drawn {
  scale: number
  row: HeroRow
  whole: boolean
}

/** The card's row as the tree lists it now. */
async function read(phone: Phone, card: Card): Promise<Drawn> {
  const nodes = flatten((await phone.m.hierarchy()) as HierarchyNode)
  const scale = phone.surface === 'android' ? (barScale(nodes) ?? 1) : 1
  const screen = screenBox(nodes)
  // A phone this narrow has no room for the place beside the gear.
  const narrow = screen != null && screen.width / scale < PLACE_BESIDE_FROM
  const spot = card.place === 'beside' && narrow ? 'under' : card.place
  const kind = pillReading(nodes, card.kind, KIND_REM, scale)
  const place = pillReading(nodes, '1st Place', PLACE_REM, scale)
  const gear =
    card.gear == null ? undefined : reading(nodes, card.gear)[0]?.bounds
  const follow =
    card.follow == null ? undefined : reading(nodes, card.follow)[0]?.bounds
  // The tallest of its readings: the bar over the page says the name as well.
  const name: Box | undefined = reading(nodes, card.name)
    .map(node => node.bounds!)
    .sort((a, b) => b.height - a.height)[0]
  return {
    scale,
    row: {
      row: [spot === 'beside' ? place : undefined, kind].filter(
        pill => pill != null
      ),
      under: [
        spot === 'under' ? place : undefined,
        follow == null ? undefined : { words: 'Follow', box: follow }
      ].filter(pill => pill != null),
      target: gear,
      inner: {
        // The name beside the controls starts at the row's top.
        top: name?.y,
        right: screen == null ? 0 : screen.x + screen.width - INSET * scale
      }
    },
    whole:
      kind != null &&
      name != null &&
      (place != null) === (card.place != null) &&
      (gear != null) === (card.gear != null) &&
      (follow != null) === (card.follow != null)
  }
}

/** The card once it is whole and two reads half a second apart agree. */
async function rested(phone: Phone, card: Card): Promise<Drawn> {
  const until = Date.now() + 45000
  let last = ''
  for (;;) {
    const drawn = await read(phone, card)
    const now = JSON.stringify(drawn)
    if (drawn.whole && now === last) return drawn
    last = now
    if (Date.now() > until)
      expect.fail(`${card.file} never came to rest whole: ${now}`)
    await pause(500)
  }
}

export default defineHarness({
  id: 'schedule/seasons/hero-pills-device',
  title:
    'On a phone, the pills on a league, season, division or team card are level with its gear and evenly spaced',
  kind: 'e2e',
  covers: [
    'src/app/components/HeroTop.tsx',
    'src/app/components/HeroControls.tsx',
    'src/app/components/SlideSlot.tsx',
    'src/app/components/FollowButton.tsx',
    'src/app/components/useMayManage.ts',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/TeamScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league', 'seasonless-league'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarioOn: { arrivals: ['ios-app', 'android-app'] },
  scenarios: {
    arrivals: async ctx => {
      const world = await ctx.fixture('settings-league')
      const { ids, nonce } = world
      await joinMember(ctx, world)
      const phone = await phoneOf(ctx)
      const { m, surface } = phone
      const wolves = {
        path: `/groups/team/${ids.teamA}`,
        name: shortName(world),
        kind: 'Team'
      } as const
      const league = `Willow Woods ${nonce}`
      const cards: Array<Card & { from: 'home' | 'search' }> = [
        {
          ...wolves,
          file: 'arrivals-manager-team',
          role: 'admin',
          place: 'beside',
          gear: 'Manage',
          // Home knows the team, so its card is drawn before its page is read.
          from: 'home'
        },
        {
          file: 'arrivals-manager-division',
          role: 'admin',
          from: 'search',
          path: `/divisions/${ids.divisionA}`,
          name: `Winter Weekends ${nonce}`,
          kind: 'Division',
          gear: 'Division settings'
        },
        {
          ...wolves,
          file: 'arrivals-member-team',
          role: 'member',
          place: 'under',
          from: 'home'
        },
        {
          file: 'arrivals-visitor-league',
          role: 'visitor',
          from: 'search',
          path: `/groups/league/${ids.leagueA}`,
          name: league,
          kind: 'League',
          follow: `Follow ${league}`
        }
      ]
      const problems: string[] = []
      const readings: Record<string, Drawn> = {}
      let signedIn: string | undefined
      try {
        for (const card of cards) {
          if (signedIn !== card.role) {
            if (signedIn != null) await signedOutUnlessAs(m, undefined)
            await ctx.signIn(card.role, m)
            signedIn = card.role
          }
          if (card.from === 'search') {
            await openSearch(ctx, m)
            await m.tapOn({ text: PLACEHOLDER })
            await typeKeys(m, surface === 'ios', card.name)
          }
          // The group's row: Home's says more after the name, Search's opens it.
          const row =
            card.from === 'home'
              ? `${exactly(card.name).slice(0, -1)}, .*`
              : exactly(`Open ${card.name}`)
          await m.assertVisible({ text: row, timeout: 30000 })
          if (card.from === 'search') await m.hideKeyboard()
          let opened = false
          const arrive = async (): Promise<void> => {
            opened = true
            await m.tapOn({ text: row })
            await m.assertVisible({ text: exactly(card.name), timeout: 30000 })
            readings[card.file] = await rested(phone, card)
          }
          try {
            await recordScreen(m, ctx.runDir, `${card.file}-${surface}`, arrive)
          } catch (error) {
            if (opened || !captureUnavailable(error)) throw error
            ctx.degrade('this phone’s screen cannot be recorded: no films')
            await arrive()
          }
          await m.takeScreenshot(ctx.artifact(`${card.file}-${surface}.png`))
          const { row: drawn, scale } = readings[card.file]
          problems.push(
            ...rowProblems(drawn, { scale }).map(
              problem => `${card.file}: ${problem}`
            )
          )
        }
      } finally {
        writeFileSync(
          ctx.artifact(`arrivals-${surface}.json`),
          `${JSON.stringify({ problems, readings }, null, 1)}\n`
        )
      }
      expect(problems, 'the hero cards’ top rows').deep.equals([])
    },
    aligned: async ctx => {
      const world = await ctx.fixture('settings-league')
      const other = await ctx.fixture('seasonless-league')
      const { ids, nonce } = world
      await joinMember(ctx, world)
      const wolves = {
        path: `/groups/team/${ids.teamA}`,
        name: shortName(world),
        kind: 'Team'
      } as const
      const visitors = {
        path: `/groups/team/${ids.standaloneTeam}`,
        name: `Demo Visitors ${nonce}`,
        kind: 'Team'
      } as const
      // `admin` administers the node, so every group's gear is theirs.
      const cards: Card[] = [
        {
          ...wolves,
          file: 'team-place',
          role: 'admin',
          place: 'beside',
          gear: 'Manage'
        },
        { ...visitors, file: 'team-no-place', role: 'admin', gear: 'Manage' },
        {
          file: 'season',
          role: 'admin',
          path: `/seasons/${other.ids.spring2027}`,
          name: 'Spring 2027',
          kind: 'Season',
          gear: 'Season settings'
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
          file: 'league',
          role: 'admin',
          path: `/groups/league/${ids.leagueA}`,
          name: `Willow Woods ${nonce}`,
          kind: 'League',
          gear: 'League settings'
        },
        {
          ...wolves,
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
        { ...visitors, file: 'team-lone-pill', role: 'member' },
        { ...wolves, file: 'team-member-place', role: 'member', place: 'under' }
      ]
      const phone = await phoneOf(ctx)
      const { m, surface } = phone
      const problems: string[] = []
      const readings: Record<string, Drawn> = {}
      let signedIn: string | undefined
      try {
        for (const card of cards) {
          if (signedIn !== card.role) {
            if (signedIn != null) await signedOutUnlessAs(m, undefined)
            await ctx.signIn(card.role, m)
            signedIn = card.role
          }
          await card.before?.()
          await phone.open(card.path)
          await m.assertVisible({ text: exactly(card.name), timeout: 30000 })
          const drawn = await rested(phone, card)
          readings[card.file] = drawn
          await m.takeScreenshot(ctx.artifact(`${card.file}-${surface}.png`))
          problems.push(
            ...rowProblems(drawn.row, {
              scale: drawn.scale,
              tolerance: surface === 'safari' ? 2 : 1
            }).map(problem => `${card.file}: ${problem}`)
          )
          if (card.gear != null) {
            await m.tapOn({ text: exactly(card.gear) })
            await m
              .assertVisible({
                text: `(?i).*${card.kind} details.*`,
                timeout: 20000
              })
              .catch(() => {
                problems.push(`${card.file}: the gear opens no Settings`)
              })
          }
          await card.after?.()
        }
      } finally {
        writeFileSync(
          ctx.artifact(`aligned-${surface}.json`),
          `${JSON.stringify({ problems, readings }, null, 1)}\n`
        )
      }
      expect(problems, 'the hero cards’ top rows').deep.equals([])
    }
  }
})
