import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { Web } from '../../../core/webReads'
import { NARRATION_OFF, narrationOf } from '../../../rigs/people/namePrivacyApi'
import { anywhere } from '../../../rigs/people/namePrivacyLogic'
import {
  type PrivacyWeb,
  withPrivacyWeb
} from '../../../rigs/people/namePrivacyWeb'

/**
 * Who reads a player's full name with nothing configured (the built-in
 * First name, last initial): a reader who may read it, reads it in full —
 * Demo Hawks' coach on the roster, the box score and his game screen,
 * Alex's parent on Alex's page — while a stranger keeps the short name
 * (E1–E3). Spring's coach reads Mike Trout, a member of Spring who plays on
 * none of its teams, in full, and is still refused the name's halves, which
 * are for editing (P1). Whatever leaves the reader — the board, the board
 * view, Tess's reads and the announcer — stays short (E5). Each read is
 * logged to the run's artifacts as a `$` line and its answer.
 */

const TESS_HEADER = 'x-teamstation-tess'

/** The routes the readers' checks read. */
function routes(web: PrivacyWeb): {
  hawks: string
  boxScore: string
  gameEvents: string
} {
  return {
    hawks: `/teams/${web.ids.hawks}/roster`,
    boxScore: `/games/${web.ids.game}/box-score`,
    gameEvents: `/games/${web.ids.game}/events`
  }
}

/**
 * Whether something else is drawn over the middle of the text `name` (the
 * floating tab bar, say), so a tap there would land on it. A page function,
 * so plain ES only.
 */
async function covered(web: Web, name: string): Promise<boolean> {
  return await web.web.evaluate((text: string) => {
    const node = [...document.querySelectorAll('body *')].find(
      leaf => leaf.children.length === 0 && leaf.textContent === text
    )
    if (node === undefined) return false
    const box = node.getBoundingClientRect()
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2
    )
    return hit === null || !(node.contains(hit) || hit.contains(node))
  }, name)
}

/** E1 and E2: the coach and Alex's parent read Alex Lee in full. */
async function fullReaders(ctx: HarnessContext): Promise<void> {
  await withPrivacyWeb(ctx, async web => {
    const { ids, api } = web
    const { roster, box, player } = web.routes
    const { hawks, boxScore, gameEvents } = routes(web)
    const reader = 'reader-names.log'
    const asCoach = '-H "authorization: Bearer $COACH"'
    await web.publicNames('Nothing configured')

    // E1. The coach reads Alex Lee in full on the roster, the box score and
    // his game screen.
    const coach = await web.as('coach')
    await coach.open(roster, 'Alex Lee')
    await coach.shot('coach-roster', [{ text: anywhere('Alex Lee') }])
    await coach.open(box, 'Alex Lee')
    await coach.shot('coach-box-score', [{ text: anywhere('Alex Lee') }])
    // The screen opens on whichever tab it opens on; its Lineup tab is what
    // is read.
    await coach.open(`/games/${ids.game}/coach/${ids.hawks}`, 'Lineup')
    await coach.session.m.tapOn({ css: '[aria-label="Lineup"]' })
    await coach.batsFirst('Alex Lee')
    await coach.shot('coach-game', [{ text: anywhere('Alex Lee') }])
    const coachRoster = await api.logged(
      reader,
      `curl -s ${asCoach} "$BASE/teams/$HAWKS/roster"`,
      hawks,
      'coach'
    )
    expect(coachRoster.body).include('"shortName":"Alex Lee"')
    expect(coachRoster.body).include('"compactName":"Alex L"')
    expect(
      (
        await api.logged(
          reader,
          `curl -s ${asCoach} "$BASE/games/$GAME/box-score"`,
          boxScore,
          'coach'
        )
      ).body
    ).include('Alex Lee')
    const coachEvents = await api.logged(
      reader,
      `curl -s ${asCoach} "$BASE/games/$GAME/events"`,
      gameEvents,
      'coach'
    )
    expect(coachEvents.body).include('"readerNames"')
    expect(coachEvents.body).include('Alex Lee')

    // E2. Alex's parent reads Alex in full, and a teammate he has no link to
    // by the public label.
    const parent = await web.as('parent')
    await parent.open(player, 'Alex Lee')
    await parent.shot('parent-player', [{ text: anywhere('Alex Lee') }])
    await parent.open(roster, 'Mookie B')
    await parent.contains('Alex Lee')
    await parent.absent('Mookie Betts')
    await parent.shot('parent-roster', [
      { text: anywhere('Alex Lee') },
      { text: anywhere('Mookie B') },
      { text: anywhere('Mookie Betts'), absent: true }
    ])
    const parentPlayer = await api.logged(
      reader,
      'curl -s -H "authorization: Bearer $PARENT" "$BASE/players/$ALEX"',
      `/players/${ids.alex}`,
      'parent'
    )
    expect(parentPlayer.body).include('Alex Lee')
  })
}

/** E3: a stranger reads the public label, on the page and from the API. */
async function stranger(ctx: HarnessContext): Promise<void> {
  await withPrivacyWeb(ctx, async web => {
    const { api } = web
    const { roster, box } = web.routes
    const { hawks, boxScore, gameEvents } = routes(web)
    const reader = 'reader-names.log'
    const asStranger = '-H "authorization: Bearer $STRANGER"'
    const page = await web.as('stranger')
    await page.open(roster, 'Alex L')
    await page.absent('Alex Lee')
    await page.shot('stranger-roster', [
      { text: anywhere('Alex L') },
      { text: anywhere('Alex Lee'), absent: true }
    ])
    // A stranger's box score names nobody: it asks him to join a team.
    await page.open(box, 'member of one of these teams')
    await page.absent('Alex Lee')
    const strangerRoster = await api.logged(
      reader,
      `curl -s ${asStranger} "$BASE/teams/$HAWKS/roster"`,
      hawks,
      'stranger'
    )
    expect(strangerRoster.body).include('"shortName":"Alex L"')
    for (const [line, route] of [
      [`curl -s ${asStranger} "$BASE/games/$GAME/box-score"`, boxScore],
      [`curl -s ${asStranger} "$BASE/games/$GAME/events"`, gameEvents]
    ])
      expect(
        (await api.logged(reader, line, route, 'stranger')).body
      ).not.include('Lee')
    expect(strangerRoster.body).not.include('Lee')
  })
}

/**
 * P1: Spring's coach reads Mike Trout, a member of Spring who plays on no
 * team of it, in full on Spring's people list and on his profile opened from
 * it, and still may not change his name. No player page: he plays on no team
 * the coach can see.
 */
async function divisionMember(ctx: HarnessContext): Promise<void> {
  await withPrivacyWeb(ctx, async web => {
    const { ids, api } = web
    const coach = await web.as('divisionCoach')
    const { m } = coach.session
    await coach.open(`/groups/division/${ids.spring}?tab=people`, 'Mike Trout')
    await coach.shot('spring-people', [{ text: 'Mike Trout' }])
    // The last row of the list, which the tab bar floats over until it is
    // scrolled up: once it is on screen, the page scrolls on until nothing
    // covers it (maestro-d's web driver does not centre an element).
    await m.scrollUntilVisible({ element: { text: 'Mike Trout' } })
    for (
      let tries = 0;
      tries < 3 && (await covered(coach.session, 'Mike Trout'));
      tries++
    )
      await m.scroll({ direction: 'DOWN' })
    await m.tapOn({ text: 'Mike Trout' })
    await coach.session.web.waitFor(() =>
      location.pathname.includes('/people/')
    )
    await coach.contains('Mike Trout')
    await coach.shot('spring-profile', [{ text: anywhere('Mike Trout') }])
    const view = 'view-not-edit.log'
    const asSpringCoach = '-H "authorization: Bearer $SPRING_COACH"'
    expect(
      (
        await api.logged(
          view,
          `curl -s ${asSpringCoach} "$BASE/divisions/$SPRING/people"`,
          `/divisions/${ids.spring}/people`,
          'divisionCoach'
        )
      ).body
    ).include('"shortName":"Mike Trout"')
    expect(
      (
        await api.logged(
          view,
          `curl -s ${asSpringCoach} "$BASE/divisions/$SPRING/people/$TROUT"`,
          `/divisions/${ids.spring}/people/${ids.trout}`,
          'divisionCoach'
        )
      ).body
    ).include('"fullName":"Mike Trout"')
    const halves = await api.logged(
      view,
      `curl -s ${asSpringCoach} "$BASE/players/$TROUT/name"`,
      `/players/${ids.trout}/name`,
      'divisionCoach'
    )
    expect(halves.status, 'the name halves are for editing').equals(404)
  })
}

/**
 * E5: whatever leaves the reader stays short, after the coach's reads: the
 * board, the box score's board view, Tess's roster read and the announcer.
 */
async function outboundShort(ctx: HarnessContext): Promise<void> {
  await withPrivacyWeb(ctx, async web => {
    const { ids, api } = web
    const { hawks, boxScore, gameEvents } = routes(web)
    const reader = 'reader-names.log'
    const asCoach = '-H "authorization: Bearer $COACH"'
    // The coach's reads, which name Alex in full to him alone.
    for (const [line, route] of [
      [`curl -s ${asCoach} "$BASE/teams/$HAWKS/roster"`, hawks],
      [`curl -s ${asCoach} "$BASE/games/$GAME/box-score"`, boxScore],
      [`curl -s ${asCoach} "$BASE/games/$GAME/events"`, gameEvents]
    ])
      expect((await api.logged(reader, line, route, 'coach')).body).include(
        'Alex Lee'
      )
    const outbound = 'outbound-names.log'
    for (const [line, route, role, headers] of [
      ['curl -s "$BASE/scoreboard/$GAME"', `/scoreboard/${ids.game}`],
      [
        `curl -s ${asCoach} "$BASE/games/$GAME/box-score?view=board"`,
        `${boxScore}?view=board`,
        'coach'
      ],
      [
        `curl -s ${asCoach} -H "${TESS_HEADER}: 1" "$BASE/teams/$HAWKS/roster"`,
        hawks,
        'coach',
        { [TESS_HEADER]: '1' }
      ]
    ] as const) {
      const answer = await api.logged(outbound, line, route, role, headers)
      expect(answer.body, line).not.include('Lee')
    }
    // Last, so every check before it has run on a stack without speech.
    const narrated = await narrationOf(ctx, api, ids.game, 'coach')
    if (narrated == null) throw new BlockedError(NARRATION_OFF)
    appendFileSync(
      ctx.artifact(outbound),
      `$ narrations of $GAME  # after the coach's reads\n${narrated}\n\n`
    )
    expect(narrated).include('Alex L')
    expect(narrated).not.include('Lee')
  })
}

export default defineHarness({
  id: 'people/name-privacy/readers',
  title:
    'A reader who may read a player’s full name reads it; a stranger and everything that leaves the reader keep the short name',
  kind: 'e2e',
  covers: [
    'src/server/groups/playerNamePrivacy.ts',
    'src/server/users/readerNames.ts',
    'src/server/users/nameBook.ts',
    'src/server/teams/teamRoster.ts',
    'src/server/teams/personProfile.ts',
    'src/server/routes/users.ts',
    'src/server/routes/events.ts',
    'src/server/routes/scoreboard.ts',
    'src/server/replay/narrationAudio.ts',
    'src/common/scoring/readerNames.ts',
    'src/app/screens/PersonProfileScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  // The announcer speaks only with a speech key: its narration is read back.
  services: ['real-dictation'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'full-readers': fullReaders,
    stranger,
    'division-member': divisionMember,
    'outbound-short': outboundShort
  }
})
