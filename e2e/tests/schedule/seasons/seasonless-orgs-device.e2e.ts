import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  type Bounds,
  flatten,
  type HierarchyNode,
  label
} from '../../../rigs/people/pinnedHeadLogic'
import { pause } from '../../../rigs/people/pinnedHeadPhone'

/**
 * The Division and Team Orgs tabs on the phone app over the
 * `seasonless-league` world, the device half of
 * `schedule/seasons/seasonless-divisions#orgs-tabs` (whose web half draws
 * the motion): 12U's Orgs tab is the strip's last, reached by scrolling the
 * strip, and lists Parent League Riverside LL and Parent Season Spring 2027;
 * Majors' lists the league alone; the Labor Day Classic has no Orgs tab; the
 * Tigers' lists the league, then 12U above Minors. Each screen is opened by
 * the develop build's own link, as `leagueAdmin`.
 */

/** The develop build's link scheme (`rigs/app/pointAtStack.ts`'s `PHONE_SCHEME`). */
const SCHEME = 'teamstation-develop'
const SPRING = 'Spring 2027'

interface Phone {
  ctx: HarnessContext
  m: any
  appId: string
  lines: string[]
}

/** A regular expression matching `text` exactly. */
const exactly = (text: string): string =>
  `^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`

/** A regular expression matching a label that holds `text`. */
const holding = (text: string): string =>
  `.*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*`

function check(phone: Phone, ok: boolean, message: string): void {
  phone.lines.push(`${ok ? 'ok' : 'FAIL'}: ${message}`)
  expect(ok, message).equals(true)
}

async function nodesOf(phone: Phone): Promise<HierarchyNode[]> {
  return flatten((await phone.m.hierarchy()) as HierarchyNode)
}

async function seen(
  phone: Phone,
  text: string,
  timeout = 20000
): Promise<boolean> {
  return await phone.m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )
}

/** Opens a page by its link from a stopped app, and waits for `text`. */
async function open(phone: Phone, path: string, text: string): Promise<void> {
  const { m, appId } = phone
  await m.stopApp({ appId })
  await m.openLink({ link: `${SCHEME}://${path.replace(/^\//, '')}` })
  // iOS may ask once whether to open the link in the app.
  if (await seen(phone, '^Open$', 2500)) await m.tapOn({ text: '^Open$' })
  check(phone, await seen(phone, holding(text), 30000), `${path} shows ${text}`)
  await pause(1500)
}

/** The box of the strip's tab named `name`, if the hierarchy has it. */
async function tabBox(phone: Phone, name: string): Promise<Bounds | undefined> {
  return (await nodesOf(phone)).find(
    node => label(node) === name && node.bounds != null
  )?.bounds
}

/**
 * Brings the strip's Orgs tab into view: a phone's strip can hold it past
 * its right edge, so the strip is swiped left along its own row until Orgs
 * shows, then Orgs is tapped.
 */
async function chooseOrgs(phone: Phone): Promise<void> {
  for (let i = 0; i < 4 && !(await seen(phone, '^Orgs$', 1500)); i++) {
    const strip =
      (await tabBox(phone, 'Chats')) ?? (await tabBox(phone, 'People'))
    if (strip == null) break
    const y = Math.round(strip.y + strip.height / 2)
    const info = (await phone.m.platformInfo().catch(() => ({}))) as {
      screenWidth?: number
    }
    const width = info.screenWidth ?? strip.x + strip.width * 3
    await phone.m.swipe({
      start: `${Math.round(width * 0.8)},${y}`,
      end: `${Math.round(width * 0.2)},${y}`,
      duration: 600
    })
    await pause(800)
  }
  check(phone, await seen(phone, '^Orgs$', 5000), 'the strip reaches Orgs')
  await phone.m.tapOn({ text: '^Orgs$' })
  await pause(1000)
}

export default defineHarness({
  id: 'schedule/seasons/seasonless-orgs-device',
  title:
    'The Division and Team Orgs tabs are reachable on the phone app and list the parent league and season',
  kind: 'e2e',
  covers: [
    'src/app/screens/OrgsTab.tsx',
    'src/app/screens/teamOrgs.ts',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/TeamPage.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/components/PillTabs.tsx',
    'src/app/components/KindPill.tsx',
    'src/server/dev/fixtures/seasonlessLeague.ts'
  ],
  stack: 'isolated',
  fixtures: ['seasonless-league'],
  exclusive: false,
  surfaces: {
    'ios-app': {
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
  costUsd: 0.1,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'orgs-tabs': async ctx => {
      const world = await ctx.fixture('seasonless-league')
      const ids = world.ids
      const n = (name: string): string => `${name} ${world.nonce}`
      const ios = ctx.surface === 'ios-app'
      const m = ctx.attached('phone')
      const phone: Phone = {
        ctx,
        m,
        appId: ctx.app(ios ? 'teamstation-ios' : 'teamstation-android'),
        lines: []
      }
      try {
        await ctx.signIn('leagueAdmin', m)

        // 12U: the Division pill; Orgs, the strip's last, lists the league
        // and the season.
        await open(phone, `/divisions/${ids.twelveU}`, n('12U'))
        check(
          phone,
          await seen(phone, '^Division$'),
          '12U has the Division pill'
        )
        check(
          phone,
          // The row reads "Spring 2027 • Season"; iOS names it by its label.
          await seen(
            phone,
            `(${holding(`${SPRING} • Season`)}|${exactly(`Open season ${SPRING}`)})`
          ),
          '12U shows its season row'
        )
        await chooseOrgs(phone)
        check(
          phone,
          await seen(phone, holding('Parent League')),
          'Parent League'
        )
        check(
          phone,
          await seen(phone, holding('Parent Season')),
          'Parent Season'
        )
        check(
          phone,
          await seen(phone, holding(n('Riverside LL'))),
          '12U’s league is Riverside LL'
        )
        check(
          phone,
          await seen(phone, holding(`${SPRING}, Season`)),
          '12U’s season is Spring 2027'
        )
        await m.takeScreenshot(
          ctx.artifact(`division-orgs-${ios ? 'ios' : 'android'}.png`)
        )
        await m.tapOn({ text: holding(n('Riverside LL')) })
        check(
          phone,
          await seen(phone, exactly('Divisions'), 20000),
          'the league row opens Riverside LL'
        )

        // Majors: the league alone.
        await open(phone, `/divisions/${ids.majors}`, n('Majors'))
        await chooseOrgs(phone)
        check(
          phone,
          await seen(phone, holding('Parent League')),
          'Majors: Parent League'
        )
        check(
          phone,
          !(await seen(phone, holding('Parent Season'), 2000)),
          'Majors: no Parent Season'
        )

        // The Labor Day Classic: no Orgs tab.
        await open(
          phone,
          `/groups/division/${ids.laborDay}`,
          n('Labor Day Classic')
        )
        check(
          phone,
          !(await seen(phone, '^Orgs$', 2000)) &&
            (await tabBox(phone, 'Orgs')) == null,
          'the Labor Day Classic has no Orgs tab'
        )

        // Tigers: the Team pill; Orgs lists the league, then 12U above
        // Minors.
        await open(phone, `/teams/${ids.tigers}`, n('Tigers'))
        check(
          phone,
          await seen(phone, '^Team$'),
          'the Tigers have the Team pill'
        )
        await chooseOrgs(phone)
        check(
          phone,
          await seen(phone, holding('Parent League')),
          'Tigers: Parent League'
        )
        const twelve = (await nodesOf(phone)).find(node =>
          label(node).startsWith(n('12U'))
        )?.bounds
        const minors = (await nodesOf(phone)).find(node =>
          label(node).startsWith(n('Minors'))
        )?.bounds
        check(
          phone,
          twelve != null && minors != null && twelve.y < minors.y,
          'Tigers: 12U above Minors'
        )
        await m.takeScreenshot(
          ctx.artifact(`team-orgs-${ios ? 'ios' : 'android'}.png`)
        )
      } finally {
        writeFileSync(
          ctx.artifact('orgs-tabs.txt'),
          phone.lines.join('\n') + '\n'
        )
      }
    }
  }
})
