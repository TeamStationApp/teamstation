import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { waitForExpression, type Web } from '../../../core/webReads'
import {
  type Box,
  discOf,
  type HeroRow,
  overName,
  type Pill,
  rowProblems
} from '../../../rigs/app/heroPillsLogic'
import {
  joinMember,
  longName,
  nameWolves,
  shortName
} from '../../../rigs/schedule/heroCards'
import { apiAs, contains, visit } from '../divisions/divisionWeb'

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
 */

const WIDTHS = [
  { width: 320, height: 700 },
  { width: 390, height: 844 },
  { width: 1440, height: 900 }
] as const

type Kind = 'League' | 'Season' | 'Division' | 'Team'

/** A hero card as one of the world's people sees it. */
interface Card {
  file: string
  role: string
  path: string
  name: string
  kind: Kind
  /** Where its place is: before the kind pill, or under it. */
  place?: 'beside' | 'under'
  follow?: 'Follow' | 'Following'
  /** The gear's label, for somebody who manages it. */
  gear?: string
  /** A gear the server is asked for, and refuses. */
  refused?: boolean
  before?: () => Promise<unknown>
  after?: () => Promise<unknown>
}

/** What the page draws of a hero card. */
interface Drawn {
  name: Box[]
  inner: { top: number; right: number }
  kind: Pill
  place: Pill | null
  follow: Pill | null
  gear: { label: string; box: Box } | null
  /** Whether the server has answered who may manage the group. */
  asked: boolean
  sideways: number
}

/** Reads the hero card on top. Runs in the page. */
function readHero(name: string): Drawn | null {
  const top = document.querySelector('[data-scene-role="top"]')
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
  const root = top === null ? document.body : top
  const boxOf = (rect: DOMRect): Box => ({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height
  })
  const shown = (node: Element): boolean =>
    node.getClientRects().length > 0 && node.closest('[inert]') === null
  const holder = [
    ...root.querySelectorAll('[data-testid="hero-kind-pill"]')
  ].find(shown)
  if (holder === undefined) return null
  // The card: the first box round the pill with a border and a padding.
  let card: Element | null = holder.parentElement
  while (card !== null) {
    const style = getComputedStyle(card)
    if (
      parseFloat(style.borderTopWidth) > 0 &&
      parseFloat(style.paddingRight) >= 12
    )
      break
    card = card.parentElement
  }
  if (card === null) return null
  const frame = card.getBoundingClientRect()
  const style = getComputedStyle(card)
  const badges = [
    ...card.querySelectorAll('[data-testid="settings-pill-badge"]')
  ].filter(shown)
  const kind = badges.find(badge => holder.contains(badge))
  const words = [...card.querySelectorAll('*')].find(
    node =>
      node.childElementCount === 0 && node.textContent === name && shown(node)
  )
  if (kind === undefined || words === undefined) return null
  const place = badges.find(badge =>
    String(badge.textContent).endsWith(' Place')
  )
  const buttons = [...card.querySelectorAll('[role="button"]')].filter(shown)
  const labelOf = (node: Element): string =>
    String(node.getAttribute('aria-label'))
  const follow = buttons.find(node => /^(Unf|F)ollow /.test(labelOf(node)))
  const gear = buttons.find(node =>
    /^(Manage|.* settings)$/.test(labelOf(node))
  )
  const line = document.createRange()
  line.selectNodeContents(words)
  const pill = (node: Element): Pill => ({
    words: String(node.textContent),
    box: boxOf(node.getBoundingClientRect())
  })
  const page = document.scrollingElement
  return {
    name: [...line.getClientRects()].map(boxOf),
    inner: {
      top:
        frame.top +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.paddingTop),
      right:
        frame.right -
        parseFloat(style.borderRightWidth) -
        parseFloat(style.paddingRight)
    },
    kind: pill(kind),
    place: place === undefined ? null : pill(place),
    follow: follow === undefined ? null : pill(follow),
    gear:
      gear === undefined
        ? null
        : { label: labelOf(gear), box: boxOf(gear.getBoundingClientRect()) },
    asked: performance
      .getEntriesByType('resource')
      .some(entry => entry.name.includes('/invites?')),
    sideways: page === null ? 0 : page.scrollWidth - page.clientWidth
  }
}

/** Whether `drawn` has every part `card` ends with, and no other. */
function whole(card: Card, drawn: Drawn): boolean {
  return (
    drawn.kind.words === card.kind &&
    (drawn.place != null) === (card.place != null) &&
    (drawn.follow?.words ?? undefined) === card.follow &&
    drawn.gear?.label === card.gear &&
    (card.refused !== true || drawn.asked)
  )
}

/** The card once it is whole and three reads 300 ms apart agree. */
async function rested(web: Web, card: Card): Promise<Drawn> {
  const until = Date.now() + 30000
  let last = ''
  let same = 0
  for (;;) {
    const drawn = await web.web.evaluate(readHero, card.name)
    const now = JSON.stringify(drawn)
    same = drawn != null && whole(card, drawn) && now === last ? same + 1 : 0
    last = now
    if (drawn != null && same >= 2) return drawn
    if (Date.now() > until)
      expect.fail(`${card.file} never came to rest whole: ${now}`)
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

/** The card's row, as `rowProblems` takes it. */
function rowOf(card: Card, drawn: Drawn): HeroRow {
  const { kind, place, follow, gear, inner } = drawn
  return {
    row: card.place === 'beside' && place != null ? [place, kind] : [kind],
    under: [card.place === 'under' ? place : null, follow].filter(
      pill => pill != null
    ),
    target: gear?.box,
    inner
  }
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

export default defineHarness({
  id: 'schedule/seasons/hero-pills',
  title:
    'The pills on a league, season, division or team card are level with its gear and evenly spaced',
  kind: 'e2e',
  covers: [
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
  sendsNoMail: true,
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
        for (const card of cards) {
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
    }
  }
})
