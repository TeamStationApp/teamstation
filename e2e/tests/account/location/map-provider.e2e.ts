import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type StackControl
} from '../../../core/spec'
import {
  coachToken,
  controlOf,
  directions,
  expression,
  fill,
  HARBOR,
  mapProvider,
  openMap,
  pan,
  PHONE,
  scriptPlace,
  teamDinner,
  WATCH_DIRECTIONS
} from './mapEvent'

/**
 * Records, in the page, each press, click, focus change and scroll from here
 * on, with the labelled control it reached, each change of the address
 * field's value, and how many keys went where. Plain script: a page callback
 * cannot use the test transform's helpers.
 */
const WATCH_VENUE_FORM = `(() => {
  const log = []
  const keys = {}
  window.__venueForm = { log, keys }
  const started = performance.now()
  const labelOf = node => {
    const held = node instanceof Element ? node.closest('[aria-label]') : null
    return held === null ? String(node && node.nodeName) : held.getAttribute('aria-label')
  }
  const at = () => Math.round(performance.now() - started)
  document.addEventListener('keydown', event => {
    const target = labelOf(event.target)
    keys[target] = (keys[target] || 0) + 1
  }, true)
  for (const type of ['pointerdown', 'click', 'focusin', 'focusout', 'scroll']) {
    document.addEventListener(type, event => {
      const last = log[log.length - 1]
      if (type === 'scroll' && last !== undefined && last.type === 'scroll') return
      log.push({
        at: at(),
        type,
        target: labelOf(event.target),
        ...(type === 'focusout' ? { to: labelOf(event.relatedTarget) } : {})
      })
    }, true)
  }
  let last = null
  const poll = () => {
    const field = document.querySelector('input[aria-label="Venue address (optional)"]')
    const value = field === null ? null : field.value
    if (value !== last) {
      log.push({ at: at(), type: 'address', value })
      last = value
    }
  }
  setInterval(poll, 50)
  poll()
})()`

/** The address field's value, the focus, the suggestions on show, and what the page recorded. */
const VENUE_FORM_STATE = `(() => {
  const field = document.querySelector('input[aria-label="Venue address (optional)"]')
  const focused = document.activeElement
  const watched = window.__venueForm || { log: [], keys: {} }
  return {
    address: field === null ? null : field.value,
    focused: focused === null ? null : (focused.getAttribute('aria-label') || focused.nodeName),
    choices: [...document.querySelectorAll('[aria-label^="Choose "]')].map(node => node.getAttribute('aria-label')),
    poweredByGoogle: document.body.innerText.includes('Powered by Google'),
    keys: watched.keys,
    events: watched.log.slice(-25)
  }
})()`

async function opened(ctx: HarnessContext): Promise<{
  web: Awaited<ReturnType<HarnessContext['browser']>>
  origin: string
  team: string
  token: string
}> {
  const world = await ctx.fixture('team-with-roster')
  const web = await ctx.browser(PHONE, {
    touch: PHONE,
    beforeLoad: WATCH_DIRECTIONS
  })
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await web.m.openLink({ link: `${origin}/sign-in` })
  await ctx.signIn('coach')
  return {
    web,
    origin,
    team: world.ids.team,
    token: await coachToken(ctx, world.accounts.coach)
  }
}

interface UpstreamCounts {
  google: number
  photon: number
}
interface ProviderSearch {
  provider: string
  places: Array<{ name: string | null }>
}
interface ProviderEvent {
  web: Awaited<ReturnType<HarnessContext['browser']>>
  origin: string
  team: string
  event: string
  address: string
  control: StackControl
  search: (query: string) => Promise<ProviderSearch>
  location: () => Promise<Response>
}

async function configureUpstreams(
  control: StackControl,
  mode: 'answer' | 'empty',
  reset = false
): Promise<UpstreamCounts> {
  return (await control.call('PUT', 'map-providers', {
    mode,
    reset
  })) as UpstreamCounts
}
async function upstreamCounts(control: StackControl): Promise<UpstreamCounts> {
  return (await control.call('GET', 'map-providers')) as UpstreamCounts
}

/** A distinct address gives this run its own persistent Photon cache entry. */
async function providerEvent(ctx: HarnessContext): Promise<ProviderEvent> {
  const { web, origin, team, token } = await opened(ctx)
  const control = controlOf(ctx)
  await configureUpstreams(control, 'answer', true)
  const address = '1 Demo Way, ' + team
  const event = await teamDinner(
    ctx,
    token,
    team,
    '2037-04-10T18:00:00.000Z',
    address
  )
  const request = async (path: string): Promise<Response> =>
    await fetch(origin + '/api/v1' + path, {
      headers: { authorization: 'Bearer ' + token }
    })
  const search = async (query: string): Promise<ProviderSearch> => {
    const response = await request(
      '/locations?kind=venue&query=' + encodeURIComponent(query)
    )
    expect(response.status).equals(200)
    return await response.json()
  }
  const location = async (): Promise<Response> =>
    await request('/events/' + encodeURIComponent(event) + '/location')
  return { web, origin, team, event, address, control, search, location }
}

/** Return the isolated stack to its starting provider settings even if a check fails. */
function withProviders(
  profile: 'keyless' | 'unconfigured' | 'google-down' | 'keyed',
  check: (ctx: HarnessContext) => Promise<void>
): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    const control = controlOf(ctx)
    const set = async (value: string): Promise<void> => {
      const result = await control.call('PUT', 'map-providers/profile', value)
      if (result.changed === true) await control.restartApi()
    }
    try {
      if (profile !== 'keyed') await set(profile)
      await check(ctx)
    } finally {
      try {
        await control.call('PUT', 'map-providers', null)
      } finally {
        if (profile !== 'keyed') await set('restore')
      }
    }
  }
}

export default defineHarness({
  id: 'account/location/map-provider',
  title:
    "An event's venue search answers from Google, keeps a typed venue name, and its map pans and gives directions",
  kind: 'e2e',
  covers: [
    'src/app/components/EventVenueFields.tsx',
    'src/app/components/EventMap.tsx',
    'src/app/components/MapFrame.tsx',
    'src/app/components/eventMapDocument.ts',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/EventInfoTab.tsx',
    'src/app/sync/documentKeys.ts',
    'src/common/eventInfo.ts',
    'src/server/location/googlePlaces.ts',
    'src/server/location/eventGeocoder.ts',
    'src/server/location/googleOutage.ts',
    'src/server/routes/location.ts',
    'src/server/routes/eventInfo.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['google-maps'],
  apps: [],
  secrets: ['googleMaps'],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'google-search-keeps-venue': withProviders('keyless', async ctx => {
      const control = controlOf(ctx)
      for (const query of ['Harbor', 'Demo Way'])
        await scriptPlace(control, query, HARBOR)
      await scriptPlace(control, 'No match', null)
      const { web, origin, team } = await opened(ctx)
      const { m } = web
      await m.openLink({
        link: `${origin}/groups/team/${encodeURIComponent(team)}/create-game`
      })
      await m.assertVisible({ text: 'Other', timeout: 20000 })
      await m.tapOn({ text: 'Other' })
      await fill(m, 'Title', 'Team dinner')
      // `fill` brings the field to the middle, so its suggestions are in
      // view under it once they come. They are waited for, not scrolled to:
      // on a form already at its foot, a swipe that cannot scroll is a tap,
      // and one starting on a suggestion chose it (the address became the
      // place's, its suggestions gone, before "Powered by Google" showed).
      await fill(m, 'Venue name (optional)', 'Harbor')
      await m.assertVisible({ text: 'Choose Harbor Field', timeout: 20000 })
      await m.tapOn({ text: 'Choose Harbor Field' })
      await fill(m, 'Venue name (optional)', 'Custom venue')
      // The address once kept Harbor Field's with no suggestions because the
      // tap's focus did not hold and every key went to the page (`fill` says
      // why, and now fails when the focus is elsewhere). Should suggestions
      // still not come, what the page did from here says where things went.
      await m.evalBrowserScript({ script: WATCH_VENUE_FORM })
      await fill(m, 'Venue address (optional)', 'Demo Way')
      const typed = await expression<object>(web, VENUE_FORM_STATE)
      try {
        await m.assertVisible({ text: 'Powered by Google', timeout: 20000 })
        await m.assertVisible({ text: 'Choose Harbor Field', timeout: 20000 })
      } catch (error) {
        throw new Error(
          `${String(error)}\nafter typing: ${JSON.stringify(typed)}\nnow: ${JSON.stringify({ ...(await expression<object>(web, VENUE_FORM_STATE)), events: undefined })}`
        )
      }
      expect(
        await web.web.evaluate(() => document.body.innerText)
      ).not.includes('OpenStreetMap')
      await m.tapOn({ text: 'Choose Harbor Field' })
      expect(
        await web.web.evaluate(
          () =>
            document.querySelector<HTMLInputElement>(
              'input[aria-label="Venue name (optional)"]'
            )!.value
        )
      ).equals('Custom venue')
      await m.scrollUntilVisible({
        element: { text: 'Create event' },
        direction: 'DOWN',
        centerElement: true
      })
      await m.tapOn({ text: 'Create event', role: 'button' })
      await ctx.checkpoint('event-made', {
        expect: [{ id: 'event-info', timeout: 20000 }],
        readBack: async () => {
          const { rows } = await control.sql(
            'SELECT id FROM team_events WHERE team_id = $1',
            [team]
          )
          expect(rows).lengthOf(1)
          const info = await web.web.evaluate(async (id: string) => {
            const response = await fetch(`/api/v1/events/${id}/info`, {
              credentials: 'include'
            })
            return await response.json()
          }, String(rows[0].id))
          expect(info.venue).equals('Custom venue')
          expect(info.address).equals('1 Demo Way, Demo City')
        }
      })
      await m.scrollUntilVisible({
        element: { id: 'event-location-map' },
        direction: 'DOWN',
        centerElement: true
      })
      // No Maps key on this stack: the map is OpenStreetMap's.
      await mapProvider(web, 'openstreetmap')
      await pan(web)
      await directions(web)
      const empty = await web.web.evaluate(async () => {
        const response = await fetch(
          '/api/v1/locations?kind=venue&query=No%20match',
          { credentials: 'include' }
        )
        return await response.json()
      })
      expect(empty.provider).equals('google')
      expect(empty.places).deep.equals([])
    }),
    'map-without-key': withProviders('keyless', async ctx => {
      const control = controlOf(ctx)
      await scriptPlace(control, '1 Demo Way, Demo City', HARBOR)
      await scriptPlace(control, 'Harbor', HARBOR)
      const { web, origin, team, token } = await opened(ctx)
      const event = await teamDinner(
        ctx,
        token,
        team,
        '2037-04-10T18:00:00.000Z'
      )
      await openMap(web, origin, event)
      await mapProvider(web, 'openstreetmap')
      await pan(web)
      await directions(web)
      // The settings page's venue search answers from Google too.
      await web.m.openLink({
        link: `${origin}/games/${encodeURIComponent(event)}/settings`
      })
      await web.m.assertVisible({ text: 'Venue name', timeout: 20000 })
      await fill(web.m, 'Venue name (optional)', 'Harbor')
      await web.m.scrollUntilVisible({
        element: { text: 'Powered by Google' },
        direction: 'DOWN',
        centerElement: true
      })
      await ctx.checkpoint('settings-search', {
        expect: [{ text: 'Powered by Google' }, { text: 'Harbor Field' }]
      })
    }),
    'places-unconfigured': withProviders('unconfigured', async ctx => {
      const { web, origin, event, location, control } = await providerEvent(ctx)
      const response = await location()
      expect(response.status).equals(200)
      const point = await response.json()
      expect(point.latitude).equals(35)
      expect(point).not.to.have.property('googleMapsApiKey')
      await openMap(web, origin, event)
      await mapProvider(web, 'openstreetmap')
      await pan(web)
      await directions(web)
      expect(await upstreamCounts(control)).deep.equals({
        google: 0,
        photon: 1
      })
    }),
    'google-down-no-map': withProviders('google-down', async ctx => {
      const { web, origin, team, event, address, control, search, location } =
        await providerEvent(ctx)
      // Google refuses every request: no suggestions and no map, and no
      // other provider is asked.
      expect(await search('Harbor ' + team)).deep.equals({
        places: [],
        provider: 'google',
        attribution: ''
      })
      const point = await location()
      expect(point.status).equals(200)
      expect(await point.json()).includes({
        latitude: null,
        longitude: null,
        mapUnavailable: true
      })
      await web.m.openLink({
        link:
          origin + '/groups/team/' + encodeURIComponent(team) + '/create-game'
      })
      await web.m.assertVisible({ text: 'Other', timeout: 20000 })
      await web.m.tapOn({ text: 'Other' })
      await fill(web.m, 'Venue name (optional)', 'Harbor ' + team)
      await ctx.checkpoint('venue-without-suggestions', {
        expect: [
          {
            text: 'No suggestions. You can keep the details you enter.',
            timeout: 20000
          },
          { text: '© OpenStreetMap contributors', absent: true },
          { text: 'Powered by Google', absent: true }
        ]
      })
      await web.m.openLink({
        link: origin + '/games/' + encodeURIComponent(event)
      })
      await ctx.checkpoint('event-without-map', {
        expect: [
          { id: 'event-address', timeout: 20000 },
          { text: 'Loading map', absent: true, timeout: 20000 },
          { id: 'event-location-map', absent: true },
          { text: 'Retry map', absent: true },
          { text: 'The address could not be located.*', absent: true }
        ],
        readBack: async () => {
          const { rows } = await control.sql(
            'SELECT 1 FROM event_geocodes WHERE address=$1',
            [address.toLowerCase()]
          )
          expect(rows).lengthOf(0)
          expect(await upstreamCounts(control)).deep.equals({
            google: 0,
            photon: 0
          })
        }
      })
      await web.m.takeScreenshot(ctx.artifact('event-without-map.png'))
    }),
    'no-photon-when-google-answers': withProviders('keyed', async ctx => {
      const { web, origin, team, event, control, search, location } =
        await providerEvent(ctx)
      const answer = await search('Harbor ' + team)
      expect(answer.provider).equals('google')
      expect(answer.places.map(p => p.name)).includes('Harbor Field')
      const point = await location()
      expect(point.status).equals(200)
      expect((await point.json()).latitude).equals(34)
      expect(await upstreamCounts(control)).deep.equals({
        google: 2,
        photon: 0
      })
      // The page as it opens, at the top of its Info tab with nothing
      // scrolled: the same framing as google-down-no-map's event-without-map,
      // with Google's map drawn.
      await web.m.openLink({
        link: origin + '/games/' + encodeURIComponent(event)
      })
      await web.m.assertVisible({ id: 'event-location-map', timeout: 20000 })
      await mapProvider(web, 'google')
      await ctx.checkpoint('event-with-map', {
        expect: [
          { id: 'event-address', timeout: 20000 },
          { id: 'event-location-map', timeout: 20000 },
          { text: 'Loading map', absent: true, timeout: 20000 },
          { text: 'Retry map', absent: true },
          { text: 'The address could not be located.*', absent: true }
        ]
      })
      await web.m.takeScreenshot(ctx.artifact('event-with-map.png'))
      // The rest of openMap, on the page already open: the map to the middle.
      await web.m.scrollUntilVisible({
        element: { id: 'event-location-map' },
        direction: 'DOWN',
        centerElement: true
      })
      await pan(web)
      await directions(web)
      const before = await configureUpstreams(control, 'empty')
      expect(before.photon).equals(0)
      const absent = await search('No match ' + team)
      expect(absent.provider).equals('google')
      expect(absent.places).deep.equals([])
      expect(await upstreamCounts(control)).deep.equals({
        google: before.google + 1,
        photon: 0
      })
    })
  }
})
