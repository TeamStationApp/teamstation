import { expect } from 'chai'

import { gamesFor } from '../../../../src/app/screens/whenFilter'
import { userIdOfGumbo } from '../../../../src/common/userId'
import {
  defineHarness,
  type E2eContext,
  type Scenario,
  type WebSession
} from '../../../core/spec'
import type { Web } from '../../../core/webReads'

/**
 * The list screens on a stack's own web build, with the API answered by
 * maestro-d's network mocks, at a desktop and a phone size.
 */

interface Size {
  name: string
  width: number
  height: number
}

const SIZES: Size[] = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 393, height: 852 }
]

const USER = {
  id: userIdOfGumbo(7),
  gumboId: 7,
  displayName: 'Pat Neshek',
  email: 'pat@example.test',
  isAdmin: false
}

const GAME = {
  id: 'gam_1',
  homeTeamId: 'tem_home',
  awayTeamId: 'tem_away',
  homeTeamName: 'Sox',
  awayTeamName: 'Badgers',
  homeTeamExternal: false,
  awayTeamExternal: false,
  divisionId: 'sea_1',
  startAt: '2026-10-04T23:45:00.000Z',
  venue: 'Field 2',
  status: 'final',
  homeScore: 0,
  awayScore: 4,
  ingestStatus: 'done',
  videoCount: 1,
  durationSec: 5400,
  posterUrl: '/fixture-poster.svg',
  homeLogoUrl: null,
  awayLogoUrl: null,
  isLive: false,
  externalIds: []
}

/**
 * The zone the scenarios' browsers run in. A schedule row writes a game's
 * start in the viewer's own zone (`scheduleDate` formats with the page's
 * local time), so the text a row should show is worked out in this zone
 * too, never in the zone of the machine that runs the spec.
 */
const VIEWER_TIME_ZONE = 'America/Los_Angeles'

/** `scheduleDate`'s month, day and time for `iso`, as a viewer in `VIEWER_TIME_ZONE` reads them. */
function viewerScheduleDate(iso: string): {
  month: string
  day: string
  time: string
} {
  const when = new Date(iso)
  return {
    month: when.toLocaleDateString('en-US', {
      month: 'short',
      timeZone: VIEWER_TIME_ZONE
    }),
    day: when.toLocaleDateString('en-US', {
      day: '2-digit',
      timeZone: VIEWER_TIME_ZONE
    }),
    time: when.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: VIEWER_TIME_ZONE
    })
  }
}

const RTMP_URL = 'rtmp://ingest.example/live/lst_own-key'
/** The clock the scenarios pin, so a paged list can be cut the way the server cuts it. */
const PINNED_NOW = Date.parse('2026-10-04T12:00:00.000Z')

const OWN_CAMERA = {
  id: 'lst_own',
  gameId: 'gam_rtmp',
  userId: userIdOfGumbo(7),
  ownerName: 'Pat Neshek',
  slot: 1,
  label: 'Dugout',
  keyPrefix: 'lst_own',
  deviceId: 'dev_own',
  state: 'idle',
  opensAt: '2026-10-02T20:00:00.000Z',
  closesAt: null
}

const OTHER_CAMERA = {
  id: 'lst_other',
  gameId: 'gam_rtmp',
  userId: userIdOfGumbo(8),
  ownerName: 'Sam Fuld',
  slot: 1,
  label: 'Third base',
  keyPrefix: 'lst_other',
  state: 'idle',
  opensAt: '2026-10-02T20:00:00.000Z',
  closesAt: null
}

type Listed = Array<
  Omit<typeof GAME, 'awayScore' | 'homeScore' | 'venue'> & {
    awayScore: number | null
    homeScore: number | null
    venue: string | null
    /** A game being scored. A publishing camera is `isLive`, and draws no pill. */
    isGameLive?: boolean
  }
>

/**
 * One scenario's own state: its browser, its stack's origin and the games
 * the mocked API lists. Each scenario makes its own, so scenarios a sweep
 * runs at once share nothing.
 */
interface ListRun {
  session: WebSession
  origin: string
  listed: Listed
}

async function open(run: ListRun, path: string): Promise<WebSession> {
  const { session, origin, listed } = run
  const { m } = session
  const json = (status: number, body: unknown): Record<string, unknown> => ({
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  await m.mockNetwork({
    url: '*fixture-poster.svg',
    response: {
      status: 200,
      headers: { 'content-type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#224466"/></svg>'
    }
  })
  await m.mockNetwork({
    url: '*/api/v1/games/gam_rtmp/live-streams/lst_own/reveal',
    method: 'POST',
    response: json(200, { ...OWN_CAMERA, url: RTMP_URL })
  })
  // A mock matches the first pattern that fits, and a parent path also
  // fits its children, so the longer paths are registered first.
  const pageOfListed = (
    games: Listed
  ): {
    items: Listed
    nextCursor: null
    prevCursor: null
    anchorId: null
    counts: null
  } => ({
    items: games,
    nextCursor: null,
    prevCursor: null,
    anchorId: null,
    counts: null
  })
  const routes: Array<[string, number, unknown]> = [
    ['*/api/v1/auth/me', 200, USER],
    ['*/api/v1/me/roles', 200, { teams: {} }],
    [
      '*/api/v1/events*when=upcoming*',
      200,
      pageOfListed(gamesFor(listed, 'upcoming', PINNED_NOW))
    ],
    [
      '*/api/v1/events*when=past*',
      200,
      pageOfListed(gamesFor(listed, 'past', PINNED_NOW))
    ],
    [
      '*/api/v1/events*hasVideo=1*',
      200,
      pageOfListed(listed.filter(game => game.videoCount > 0))
    ],
    ['*/api/v1/events*', 200, pageOfListed(listed)],
    [
      '*/api/v1/games/gam_box/box-score',
      200,
      {
        batting: [
          {
            userId: userIdOfGumbo(1),
            gumboId: 1,
            shortName: 'Alex L',
            teamId: 'away',
            pa: 2,
            ab: 2,
            h: 1,
            singles: 1,
            doubles: 0,
            triples: 0,
            hr: 0,
            bb: 0,
            k: 1,
            hbp: 0,
            rbi: 1,
            rates: { avg: 0.5, obp: 0.5, slg: 0.5, ops: 1 }
          }
        ],
        pitching: []
      }
    ],
    [
      '*/api/v1/games/gam_box',
      200,
      {
        id: 'gam_box',
        homeTeamId: 'home',
        awayTeamId: 'away',
        homeTeamName: 'Hawks',
        awayTeamName: 'Owls',
        divisionId: null,
        startAt: null,
        venue: null,
        status: 'final',
        homeScore: 0,
        awayScore: 1,
        ingestStatus: 'done',
        ingestMessage: null,
        nonMemberView: false,
        videos: [],
        linescore: {
          away: { runs: [1], r: 1, h: 2, e: 0 },
          home: { runs: [0], r: 0, h: 1, e: 0 }
        }
      }
    ],
    [
      '*/api/v1/games/gam_rtmp/stream-access',
      200,
      {
        canFilm: true,
        canRequest: false,
        requested: false,
        teamId: 'tem_home'
      }
    ],
    [
      '*/api/v1/games/gam_rtmp/live-streams',
      200,
      {
        gameId: 'gam_rtmp',
        mine: [OWN_CAMERA],
        others: [OTHER_CAMERA],
        canAdd: 3,
        maxCameras: 4
      }
    ],
    [
      '*/api/v1/games/gam_rtmp',
      200,
      {
        id: 'gam_rtmp',
        homeTeamId: 'tem_home',
        awayTeamId: 'tem_away',
        homeTeamName: 'Sox',
        awayTeamName: 'Badgers',
        divisionId: null,
        startAt: '2026-10-04T23:45:00.000Z',
        venue: null,
        status: 'final',
        homeScore: 0,
        awayScore: 4,
        ingestStatus: 'done',
        ingestMessage: null,
        nonMemberView: false,
        videos: []
      }
    ],
    [
      '*/api/v1/divisions',
      200,
      [
        {
          id: 'sea_1',
          leagueId: null,
          name: 'Spring 2026',
          year: 2026,
          term: null,
          ageGroup: null,
          teams: 2,
          games: 2,
          videos: 0,
          logoUrl: null
        }
      ]
    ]
  ]
  for (const [url, status, body] of routes) {
    await m.mockNetwork({ url, method: 'GET', response: json(status, body) })
  }
  await m.mockNetwork({
    url: '*/api/*',
    method: 'GET',
    response: json(200, [])
  })
  await m.mockNetwork({
    url: '*/api/*',
    response: json(404, { error: 'not found' })
  })
  await m.openLink({ link: origin + path })
  return session
}

async function until<T>(
  what: string,
  read: () => T | undefined | Promise<T | undefined>
): Promise<T> {
  const end = Date.now() + 20000
  for (;;) {
    const value = await read()
    if (value != null && value !== false) return value
    if (Date.now() > end) expect.fail(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

interface Thumb {
  width: number
  height: number
  textHeight: number
  rowHeight: number
  objectFit: string
  objectPosition: string
}

async function thumb(web: Web): Promise<Thumb | undefined> {
  return await web.web.evaluate(() => {
    const row = document.querySelector('[aria-label^="Badgers"]')
    if (row === null) return undefined
    const img = row.querySelector('img')
    if (img === null) return undefined
    if (img.parentElement === null) return undefined
    const frame = img.parentElement.parentElement
    if (frame === null) return undefined
    const name = Array.from(row.querySelectorAll('*')).find(function (node) {
      return node.children.length === 0 && node.textContent === 'Badgers'
    })
    if (name == null) return undefined
    if (name.parentElement === null) return undefined
    if (name.parentElement.parentElement === null) return undefined
    const frameBox = frame.getBoundingClientRect()
    const textBox = name.parentElement.parentElement.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    const style = getComputedStyle(img)
    return {
      width: frameBox.width,
      height: frameBox.height,
      textHeight: textBox.height,
      rowHeight: rowBox.height,
      objectFit: style.objectFit,
      objectPosition: style.objectPosition
    }
  })
}

const scenarios: Record<string, Scenario> = {}

function scenario(
  name: string,
  size: Size,
  body: (ctx: E2eContext, run: ListRun) => Promise<void>
): void {
  scenarios[`${name}-${size.name}`] = async ctx => {
    const session = await ctx.browser(
      { width: size.width, height: size.height },
      { clock: '2026-10-04T12:00:00.000Z', timeZone: VIEWER_TIME_ZONE }
    )
    await body(ctx, { session, origin: ctx.stack.origin, listed: [GAME] })
  }
}

for (const size of SIZES) {
  scenario('thumbnails', size, async function (ctx, run) {
    run.listed = [GAME]
    const session = await open(run, '/videos')
    const box = await until('the thumbnail', async () => {
      const read = await thumb(session)
      if (read == null || read.width < 1) return undefined
      return read
    })
    expect(box.height / box.width).closeTo(3 / 4, 0.02)
    expect(box.width / box.textHeight).closeTo(16 / 9, 0.02)
    expect(box.height).greaterThan(box.textHeight)
    expect(box.objectFit).equals('cover')
    expect(
      box.objectPosition.includes('center') ||
        box.objectPosition.includes('50%')
    ).equals(true)
    expect(Math.abs(box.rowHeight - box.height)).lessThan(2)
    await ctx.checkpoint('videos-list', {
      expect: [{ text: 'Badgers' }],
      golden: {}
    })
  })

  scenario('location-row', size, async function (ctx, run) {
    run.listed = [
      {
        ...GAME,
        id: 'gam_venue',
        awayTeamName: 'Natives',
        venue: 'Poway National Little League'
      },
      {
        ...GAME,
        id: 'gam_plain',
        awayTeamName: 'Otters',
        venue: null
      }
    ]
    const session = await open(run, '/videos')
    const boxes = await until('both thumbnails', async () => {
      return await session.web.evaluate(() => {
        function read(name: string):
          | {
              width: number
              height: number
              row: number
              venueBottom: number | null
              venueHeight: number | null
              rowBottom: number
            }
          | undefined {
          const row = document.querySelector(`[aria-label^="${name}"]`)
          if (row == null) return undefined
          const img = row.querySelector('img')
          if (img === null) return undefined
          if (img.parentElement === null) return undefined
          const frame = img.parentElement.parentElement
          if (frame == null) return undefined
          const frameBox = frame.getBoundingClientRect()
          const rowBox = row.getBoundingClientRect()
          if (frameBox.width < 1) return undefined
          const venueNode = Array.from(row.querySelectorAll('*')).find(
            function (node) {
              return (
                node.children.length === 0 &&
                node.textContent === 'Poway National Little League'
              )
            }
          )
          const venueBox =
            venueNode == null ? null : venueNode.getBoundingClientRect()
          return {
            width: frameBox.width,
            height: frameBox.height,
            row: rowBox.height,
            rowBottom: rowBox.bottom,
            venueBottom: venueBox == null ? null : venueBox.bottom,
            venueHeight: venueBox == null ? null : venueBox.height
          }
        }
        const placed = read('Natives')
        const plain = read('Otters')
        if (placed == null || plain == null) return undefined
        return { placed, plain }
      })
    })
    expect(boxes.placed.width).closeTo(boxes.plain.width, 1)
    expect(boxes.placed.height).closeTo(boxes.plain.height, 1)
    expect(boxes.placed.row).closeTo(boxes.plain.row, 2)
    expect(boxes.placed.venueHeight ?? 0).greaterThan(0)
    expect(boxes.placed.venueBottom ?? 0).lessThanOrEqual(
      boxes.placed.rowBottom + 1
    )
    await ctx.checkpoint('videos-list', {
      expect: [{ text: 'Poway National Little League' }, { text: 'Otters' }],
      golden: {}
    })
  })

  scenario('result-pill', size, async function (ctx, run) {
    run.listed = [GAME]
    const session = await open(run, '/videos')
    const pill = await until('the result pill', async () => {
      const read = await session.web.evaluate(() => {
        const row = document.querySelector('[aria-label^="Badgers"]')
        if (row === null) return undefined
        const textOf = function (value: string): Element | undefined {
          const found = Array.from(row.querySelectorAll('*')).find(
            function (node) {
              return node.children.length === 0 && node.textContent === value
            }
          )
          return found
        }
        const first = textOf('Badgers')
        const second = textOf('@ Sox')
        const detail = Array.from(row.querySelectorAll('*')).find(
          function (node) {
            const label = node.textContent
            if (label === null) return false
            return node.children.length === 0 && label.includes('·')
          }
        )
        const score = textOf('4–0')
        const chevron = textOf('chevron_right')
        if (
          first === undefined ||
          second === undefined ||
          detail === undefined ||
          score === undefined ||
          first.parentElement === null ||
          score.parentElement === null ||
          row.parentElement === null
        ) {
          return undefined
        }
        const line = first.parentElement.getBoundingClientRect()
        const pillBox = score.parentElement.getBoundingClientRect()
        const secondBox = second.getBoundingClientRect()
        const detailBox = detail.getBoundingClientRect()
        const card = row.parentElement.getBoundingClientRect()
        const cardStyle = getComputedStyle(row.parentElement)
        const contentRight =
          card.right -
          Number.parseFloat(cardStyle.paddingRight) -
          Number.parseFloat(cardStyle.borderRightWidth)
        const hits = function (box: DOMRect): boolean {
          return !(
            pillBox.right <= box.left ||
            pillBox.left >= box.right ||
            pillBox.bottom <= box.top ||
            pillBox.top >= box.bottom
          )
        }
        let chevronOnFirst = false
        if (chevron !== undefined) {
          chevronOnFirst = chevron.parentElement === first.parentElement
        }
        return {
          hitsFirst: hits(line),
          hitsSecond: hits(secondBox),
          hitsDetail: hits(detailBox),
          secondPastPill: secondBox.right > pillBox.right,
          secondRight: secondBox.right,
          pillRight: pillBox.right,
          secondFromCard: contentRight - secondBox.right,
          chevronOnFirst,
          hasChevron: chevron !== undefined
        }
      })
      if (read == null) return undefined
      return read
    })
    expect(pill.hitsFirst).equals(true)
    expect(pill.hitsSecond).equals(false)
    expect(pill.hitsDetail).equals(false)
    // The second line runs to the card. On a phone the pill is that same
    // edge; on a desktop the chevron sits after the pill, so the line runs
    // past it.
    expect(pill.secondFromCard).lessThan(8)
    expect(pill.secondFromCard).greaterThan(-1)
    if (size.width < 600) {
      expect(pill.hasChevron).equals(false)
      expect(Math.abs(pill.secondRight - pill.pillRight)).lessThan(2)
    } else {
      expect(pill.chevronOnFirst).equals(true)
      expect(pill.secondPastPill).equals(true)
    }
    await ctx.checkpoint('videos-list', {
      expect: [{ text: '4–0' }],
      golden: {}
    })
  })

  scenario('schedule-row', size, async function (_ctx, run) {
    const finalStart = '2026-10-04T23:45:00.000Z'
    const dated = viewerScheduleDate(finalStart)
    run.listed = [
      {
        ...GAME,
        id: 'gam_final',
        startAt: finalStart,
        status: 'final',
        awayScore: 4,
        homeScore: 0,
        videoCount: 1,
        isLive: false
      },
      {
        ...GAME,
        id: 'gam_now',
        awayTeamName: 'Comets',
        homeTeamName: 'Hawks',
        startAt: '2026-10-04T20:00:00.000Z',
        status: 'inProgress',
        awayScore: 2,
        homeScore: 1,
        videoCount: 0,
        isLive: true,
        isGameLive: true
      },
      {
        ...GAME,
        id: 'gam_next',
        awayTeamName: 'Rivals',
        homeTeamName: 'Oaks',
        startAt: '2026-10-20T23:00:00.000Z',
        status: 'scheduled',
        awayScore: null,
        homeScore: null,
        videoCount: 0,
        isLive: true,
        venue: null
      }
    ]
    const session = await open(run, '/schedule?when=all')
    const read = await until('the schedule rows', async () => {
      const rows = await session.web.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('[role="button"]'))
        const games = buttons.filter(function (node) {
          const label = node.getAttribute('aria-label')
          if (label === null) return false
          return label.includes(' @ ')
        })
        if (games.length < 3) return undefined
        return games.map(function (node) {
          const label = node.getAttribute('aria-label')
          const live = Array.from(node.querySelectorAll('*')).find(
            function (child) {
              return child.children.length === 0 && child.textContent === 'LIVE'
            }
          )
          let badge: Element | null = null
          if (live !== undefined) badge = live.parentElement
          let spoken = ''
          if (label !== null) spoken = label
          let body = ''
          if (node.textContent !== null) body = node.textContent
          let liveColor = ''
          if (badge !== null) {
            liveColor = getComputedStyle(badge).backgroundColor
          }
          return {
            label: spoken,
            text: body,
            images: node.querySelectorAll('img').length,
            video: node.querySelector('[aria-label="Video"]') !== null,
            liveColor
          }
        })
      })
      return rows
    })
    for (const game of read) expect(game.images).equals(0)
    const final = read.find(game => game.label.includes('Badgers'))
    const now = read.find(game => game.label.includes('Comets'))
    const next = read.find(game => game.label.includes('Rivals'))
    if (final == null || now == null || next == null) {
      throw new Error('a schedule row is missing')
    }
    expect(final.text).includes(dated.month)
    expect(final.text).includes(dated.day)
    expect(final.text).includes(dated.time)
    expect(final.text).includes('4–0')
    expect(final.video).equals(true)
    expect(now.text).includes('LIVE')
    expect(now.text).not.includes('2–1')
    expect(now.liveColor).equals('rgb(210, 43, 43)')
    expect(next.text).not.includes('LIVE')
    expect(next.video).equals(false)
    const place = await session.web.evaluate(() => {
      const row = document.querySelector('[aria-label^="Badgers"]')
      if (row === null) return undefined
      const camera = row.querySelector('[aria-label="Video"]')
      if (camera === null) return undefined
      const rowBox = row.getBoundingClientRect()
      const cameraBox = camera.getBoundingClientRect()
      return {
        fromRight: rowBox.right - cameraBox.right,
        fromBottom: rowBox.bottom - cameraBox.bottom,
        belowMiddle: cameraBox.top > rowBox.top + rowBox.height / 2
      }
    })
    if (place == null) throw new Error('no camera')
    expect(place.fromRight).lessThan(16)
    expect(place.fromBottom).lessThan(16)
    expect(place.belowMiddle).equals(true)
  })

  scenario('schedule-filter', size, async function (_ctx, run) {
    run.listed = [
      {
        ...GAME,
        id: 'gam_final',
        status: 'final',
        awayScore: 4,
        homeScore: 0,
        videoCount: 1,
        isLive: false
      },
      {
        ...GAME,
        id: 'gam_now',
        awayTeamName: 'Comets',
        homeTeamName: 'Hawks',
        status: 'inProgress',
        awayScore: 2,
        homeScore: 1,
        videoCount: 0,
        isLive: false
      },
      {
        ...GAME,
        id: 'gam_next',
        awayTeamName: 'Rivals',
        homeTeamName: 'Oaks',
        startAt: '2026-10-20T23:00:00.000Z',
        status: 'scheduled',
        awayScore: null,
        homeScore: null,
        videoCount: 0,
        isLive: false,
        venue: null
      }
    ]
    const session = await open(run, '/schedule')
    const strip = await until(
      'the schedule filter',
      async () => await whenStrip(session)
    )
    expect(strip.selected).equals('Upcoming')
    expect(strip.upcoming).lessThan(strip.past)
    expect(strip.past).lessThan(strip.all)
    const upcomingRows = await until('the upcoming row', async () => {
      const labels = await rowLabels(session)
      if (!labels.some(label => label.includes('Rivals'))) return undefined
      return labels
    })
    expect(upcomingRows.some(label => label.includes('Badgers'))).equals(false)
    await pressLabel(session, 'Past')
    const pastRows = await until('the past rows', async () => {
      const labels = await rowLabels(session)
      if (!labels.some(label => label.includes('Badgers'))) return undefined
      if (labels.some(label => label.includes('Rivals'))) return undefined
      return labels
    })
    expect(pastRows.some(label => label.includes('Comets'))).equals(true)

    const round = await open(run, '/videos')
    await until('the videos list', async () => {
      const ready = await round.web.evaluate(() => {
        const text = document.body.textContent
        if (text === null) return false
        if (!text.includes('GAME VIDEOS')) return false
        return document.querySelector('[aria-label="Upcoming"]') === null
      })
      if (!ready) return undefined
      return true
    })
    await pressLabel(round, 'Schedule')
    await until('schedule upcoming', async () => {
      const read = await whenStrip(round)
      if (read == null) return undefined
      if (read.selected !== 'Upcoming') return undefined
      return read
    })
    await pressLabel(round, 'Past')
    await until('past selected', async () => {
      const read = await whenStrip(round)
      if (read == null) return undefined
      if (read.selected !== 'Past') return undefined
      return read
    })
    await pressLabel(round, 'Videos')
    const videosAddress = await until('videos address', async () => {
      const url = new URL(await round.web.url())
      if (url.pathname !== '/videos') return undefined
      return url.pathname + url.search
    })
    expect(videosAddress).equals('/videos')
    await pressLabel(round, 'Schedule')
    const back = await until('schedule still past', async () => {
      const read = await whenStrip(round)
      if (read == null) return undefined
      if (read.selected !== 'Past') return undefined
      return read
    })
    expect(back.selected).equals('Past')

    const division = await open(run, '/divisions/sea_1?tab=schedule')
    const divisionStrip = await until('the division filter', async () => {
      const read = await whenStrip(division)
      if (read == null) return undefined
      if (read.selected !== 'Past') return undefined
      return read
    })
    expect(divisionStrip.past).lessThan(divisionStrip.upcoming)
    await division.close()
  })

  scenario('box-score', size, async function (_ctx, run) {
    const session = await open(run, '/games/gam_box?tab=boxScore')
    const text = await until('the box score', async () => {
      const body = await session.web.evaluate(() => document.body.textContent)
      if (body == null) return undefined
      if (!body.includes('Alex L')) return undefined
      return body
    })
    expect(text).includes('Batting')
    expect(text).not.includes('Pitching')
    expect(text).not.includes('No individual lines')
    expect(text).includes('Owls')
    expect(text).includes('Hawks')
  })

  scenario('stream-address', size, async function (_ctx, run) {
    const session = await open(run, '/games/gam_rtmp?tab=watch')
    await session.web.evaluate(() => {
      const recorded: string[] = []
      const view = window as { __copied?: string[] }
      view.__copied = recorded
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          async writeText(text: string): Promise<void> {
            recorded.push(text)
          }
        }
      })
    })
    await until('the other camera', async () => {
      const text = await session.web.evaluate(() => document.body.textContent)
      if (text == null) return undefined
      if (!text.includes('Third base') || !text.includes('Dugout'))
        return undefined
      if (!text.includes('Show stream URL')) return undefined
      return true
    })
    await session.web.evaluate(() => {
      const found = Array.from(
        document.querySelectorAll('[role="button"]')
      ).find(node => node.textContent === 'Show stream URL')
      if (found instanceof HTMLElement) found.click()
    })
    const before = await until('the stream address', async () => {
      const read = await session.web.evaluate((address: string) => {
        const text = document.body.textContent
        if (text == null) return undefined
        if (!text.includes(address)) return undefined
        if (document.querySelector('[aria-label="Copy stream URL"]') == null)
          return undefined
        return { count: text.split('rtmp://').length - 1 }
      }, RTMP_URL)
      if (read == null) return undefined
      if (read.count !== 1) return undefined
      return read
    })
    expect(before.count).equals(1)
    await session.web.evaluate(() => {
      const found = document.querySelector('[aria-label="Copy stream URL"]')
      if (found instanceof HTMLElement) found.click()
    })
    const copied = await until('copied', async () => {
      const read = await session.web.evaluate(() => {
        const text = document.body.textContent
        const held = (window as { __copied?: string[] }).__copied
        if (text == null) return undefined
        if (held == null) return undefined
        if (!text.includes('Copied')) return undefined
        if (held.length === 0) return undefined
        return held[0]
      })
      return read
    })
    expect(copied).equals(RTMP_URL)
  })
}
export default defineHarness({
  id: 'app-shell/lists/list-screens',
  title:
    'List screens lay out their thumbnails, rows, filters and stream address',
  kind: 'e2e',
  covers: ['src/app/screens/**', 'src/app/components/**'],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: ['layout-shift', 'hidden-element', 'missing-font', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios
})

interface WhenStrip {
  upcoming: number
  past: number
  all: number
  selected: string
}

async function whenStrip(web: Web): Promise<WhenStrip | undefined> {
  return await web.web.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'))
    const leftOf = function (label: string): number | undefined {
      const nodes = tabs.filter(function (item) {
        return item.getAttribute('aria-label') === label
      })
      for (const node of nodes) {
        const rect = node.getBoundingClientRect()
        if (rect.width > 0) return rect.left
      }
      return undefined
    }
    const upcoming = leftOf('Upcoming')
    const past = leftOf('Past')
    const all = leftOf('All')
    if (upcoming == null || past == null || all == null) return undefined
    let selected = ''
    for (const tab of tabs) {
      if (tab.getAttribute('aria-selected') !== 'true') continue
      const label = tab.getAttribute('aria-label')
      if (label === 'Upcoming' || label === 'Past' || label === 'All') {
        selected = label
        break
      }
    }
    if (selected === '') return undefined
    return { upcoming, past, all, selected }
  })
}

async function rowLabels(web: Web): Promise<string[]> {
  return await web.web.evaluate(() => {
    return Array.from(document.querySelectorAll('[role="button"]'))
      .filter(function (node) {
        // A filter pill keeps the page it left, hidden, so its rows are
        // still in the document.
        return getComputedStyle(node).visibility !== 'hidden'
      })
      .map(function (node) {
        const label = node.getAttribute('aria-label')
        if (label === null) return ''
        return label
      })
      .filter(function (label) {
        return label.includes(' @ ')
      })
  })
}

async function pressLabel(web: Web, label: string): Promise<void> {
  const clicked = await web.web.evaluate((name: string) => {
    const found = Array.from(document.querySelectorAll('[role="tab"]')).find(
      function (node) {
        return node.getAttribute('aria-label') === name
      }
    )
    if (found instanceof HTMLElement) {
      found.click()
      return true
    }
    return false
  }, label)
  expect(clicked, label).equals(true)
}
