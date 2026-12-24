import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import {
  add,
  at,
  onTop,
  peopleDrawn,
  player,
  proof,
  saveIs,
  search
} from '../../../rigs/league/assessmentPeople'
import { type Phone, shownNodes } from '../../../rigs/league/draftTurn'
import {
  PROGRAM_SEASON,
  programSeason
} from '../../../rigs/league/programSeason'
import { label } from '../../../rigs/people/pinnedHeadLogic'
import { stackSql } from '../../../rigs/umpires/seed'
import { signedIn, WIDE } from '../../../rigs/umpires/session'
import { fill, until } from '../../../rigs/umpires/web'

/** Added first, to the empty list; then `MORE`, to the short one. */
const FIRST = ['Willie Mays', 'Ernie Banks', 'Willie McCovey']
/** More than the ten rows a short list is drawn by. */
const MORE = Array.from(
  { length: 12 },
  (_, one) => 'Quick ' + String(one + 1).padStart(2, '0')
)
const NAME = 'Autumn tryouts'

/**
 * The players the new assessment holds, by name, from the database: in this
 * run's own league, as another surface may run beside it on the stack.
 */
async function saved(ctx: HarnessContext, league: string): Promise<string[]> {
  const { rows } = await stackSql(ctx)(
    'select u.display_name as name from assessment_players p join users u on u.id=p.user_id join league_assessments a on a.id=p.assessment_id where a.name=$1 and a.league_id=$2 order by 1',
    [NAME, league]
  )
  return rows.map(row => String(row.name))
}

/**
 * An administrator's first minutes with a new assessment, in a browser:
 * create it, open Players, add three, and later twelve more. Each time the
 * page shows everybody saved, with no scroll.
 */
async function inBrowser(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  await programSeason(ctx, world)
  for (const name of [...FIRST, ...MORE]) {
    const [first, last] = name.split(' ')
    await player(sql, first, last, world.ids.hawks)
  }
  const ada = await signedIn(ctx, world, 'ada', WIDE, {
    clock: false,
    path: '/groups/league/' + world.ids.league + '/assessments'
  })
  await ada.m.tapOn({ text: '^Create assessment$', timeout: 20000 })
  await fill(ada, 'Assessment name', NAME)
  await ada.m.tapOn({ text: '^Season, Choose a season$' })
  await ada.m.tapOn({ text: '^' + PROGRAM_SEASON + '$', timeout: 15000 })
  await ada.m.assertVisible({ text: '^Season, ' + PROGRAM_SEASON + '$' })
  await ada.m.tapOn({ text: '^Create$' })
  await ada.m.tapOn({ text: '^Players · 0$', timeout: 20000 })
  await onTop(ada, 'No players yet.')
  const everybody: string[] = []
  for (const [step, names] of [FIRST, MORE].entries()) {
    await ada.m.tapOn({ text: '^Add players$', timeout: 15000 })
    await at(ada, '/players/add')
    for (const name of names) {
      await search(ada, 'Search players', name)
      await add(ada, name)
    }
    everybody.push(...names)
    await saveIs(ada, true)
    await ada.m.tapOn({ text: '^Save$' })
    await at(ada, '/players')
    await ctx.checkpoint(
      step === 0 ? 'added-to-none' : 'added-to-three',
      {
        expect: [{ text: '^' + names[0] + '.*', timeout: 15000 }],
        readBack: async () => {
          expect(await saved(ctx, world.ids.league)).deep.eq(
            [...everybody].sort()
          )
          await peopleDrawn(ada)
          // Each has a row of their own, drawn and not blank.
          await until(
            ada,
            (wanted: string) => {
              const card = document.querySelector<HTMLElement>(
                '[data-scene-role="top"] [data-testid="assessment-people-rows"]'
              )
              if (card === null) return false
              const drawn = [...card.querySelectorAll('[role="button"]')].map(
                row => String(row.getAttribute('aria-label'))
              )
              return (JSON.parse(wanted) as string[]).every(name =>
                drawn.some(label => label.startsWith(name))
              )
            },
            JSON.stringify(everybody)
          )
        }
      },
      ada.m
    )
    await proof(ctx, ada, `first-players-${everybody.length}-1440.png`)
  }
}

/**
 * Taps the button reading `text` once two reads, further apart than an
 * iPhone's keyboard takes to go and come back after typing, find it in one
 * place: the dialog it is in stands above the keyboard.
 */
async function tapStill(m: Phone, text: string): Promise<void> {
  let last = ''
  for (let tries = 0; tries < 8; tries++) {
    const nodes = await shownNodes(m)
    const now = JSON.stringify(
      nodes.filter(node => label(node) === text).map(node => node.bounds)
    )
    if (now === last && now !== '[]') break
    last = now
    await new Promise(resolve => setTimeout(resolve, 1500))
  }
  await m.tapOn({ text: '^' + text + '$' })
}

/**
 * Types `name`'s last name into the search field in focus until a row reads
 * `row`: an iPhone's driver can lose letters as the keyboard rises, and its
 * field does not say what it holds. The last name alone, so the field itself
 * never reads as the row.
 */
async function find(m: Phone, name: string, row: string): Promise<void> {
  const wanted = new RegExp(row)
  for (let tries = 0; tries < 3; tries++) {
    await m.inputText({ text: name.split(' ')[1] })
    for (let look = 0; look < 8; look++) {
      if ((await shownNodes(m)).some(node => wanted.test(label(node)))) return
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    await m.tapOn({ text: '^Clear search$' })
    await m.tapOn({ id: 'search-field-input' })
  }
  throw new Error('The search never found ' + name)
}

/** The same on a phone, three players into the empty list. */
async function onPhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  await programSeason(ctx, world)
  for (const name of FIRST) {
    const [first, last] = name.split(' ')
    await player(sql, first, last, world.ids.hawks)
  }
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  await openInApp(
    m,
    appId,
    appLink('/groups/league/' + world.ids.league + '/assessments')
  )
  await m.tapOn({ text: '^Create assessment$', timeout: 20000 })
  await m.tapOn({ text: '^Assessment name$', timeout: 15000 })
  await m.inputText({ text: NAME })
  await tapStill(m, 'Season, Choose a season')
  await m.tapOn({ text: '^' + PROGRAM_SEASON + '$', timeout: 15000 })
  await m.assertVisible({ text: '^Season, ' + PROGRAM_SEASON + '$' })
  await tapStill(m, 'Create')
  await m.tapOn({ text: '^Players · 0$', timeout: 20000 })
  await m.assertVisible({ text: '^No players yet.$', timeout: 20000 })
  await m.tapOn({ text: '^Add players$' })
  for (const name of FIRST) {
    await m.tapOn({ id: 'search-field-input', timeout: 15000 })
    const row = '^' + name + '(,.*)?$'
    await find(m, name, row)
    // The last by the row's switch, the others by the row.
    if (name === FIRST[FIRST.length - 1]) await tapStill(m, 'Add ' + name)
    else await m.tapOn({ text: row })
    await m.assertVisible({ text: '^Remove ' + name + '$', timeout: 15000 })
  }
  await m.tapOn({ text: '^Save$' })
  // Nothing scrolls the page: the names are there as it comes back.
  await ctx.checkpoint(
    'added-to-none',
    {
      expect: FIRST.map(name => ({
        text: '^' + name + '(,.*)?$',
        timeout: 20000
      })),
      readBack: async () => {
        expect(await saved(ctx, world.ids.league)).deep.eq([...FIRST].sort())
      }
    },
    m
  )
  await m.assertVisible({ text: '^Add players$' })
  await m.takeScreenshot({
    path: ctx.artifact('first-players-' + platform + '.png')
  })
}

export default defineHarness({
  id: 'league/assessments/first-players',
  title:
    'An administrator creates an assessment and adds its first players, who are all listed at once on the web and on a phone',
  kind: 'e2e',
  covers: [
    'src/app/assessments/AssessmentPeople.tsx',
    'src/app/assessments/LeagueAssessmentsScreen.tsx',
    'src/app/assessments/PoolSearch.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarios: {
    'all-listed': async ctx => {
      if (ctx.surface === 'web-chromium') await inBrowser(ctx)
      else await onPhone(ctx)
    }
  }
})
