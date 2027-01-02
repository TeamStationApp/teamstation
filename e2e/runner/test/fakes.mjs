// Stand-ins the runner's tests share: the testing Space over S3, the Mason
// client (`@edge.app/mason`, connected to a Mason target's test devices)
// and its device handles, Mason's builds route and its leases REST routes.
// Each records what it was asked. Leases carry Mason's shape: the lease's
// `holder` is the key's principal (`key:<id>`), and the runner's holder text
// is its `label`.

import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { masonHomesOf } from '../mason.mjs'
import { SITE_SECRETS } from '../site.mjs'

/** An S3 bucket in memory, answering as Spaces does, through `fetchFn`. */
export function fakeSpace({
  bucket = 'testing-bucket',
  isPublic = false,
  page = 2,
  clock = () => Date.now()
} = {}) {
  const objects = new Map()
  const calls = []
  const xml = text =>
    String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  const fetchFn = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const signed = init.headers?.Authorization != null
    const path = decodeURIComponent(url.pathname).replace(/^\//, '')
    calls.push({ method, path, query: url.search, signed })
    const answer = (status, body = '') =>
      new Response(status === 204 || method === 'HEAD' ? null : body, {
        status
      })
    if (path === bucket) {
      if (!signed && !isPublic)
        return answer(403, '<Error><Code>AccessDenied</Code></Error>')
      const prefix = url.searchParams.get('prefix') ?? ''
      const keys = [...objects.keys()]
        .filter(key => key.startsWith(prefix))
        .sort()
      const start = Number(url.searchParams.get('continuation-token') ?? 0)
      const shown = keys.slice(start, start + page)
      const truncated = start + page < keys.length
      const contents = shown
        .map(
          key =>
            `<Contents><Key>${xml(key)}</Key><LastModified>${new Date(objects.get(key).at).toISOString()}</LastModified><Size>${objects.get(key).bytes.length}</Size><ETag>&quot;${createHash('md5').update(objects.get(key).bytes).digest('hex')}&quot;</ETag></Contents>`
        )
        .join('')
      return answer(
        200,
        `<ListBucketResult><IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${start + page}</NextContinuationToken>` : ''}${contents}</ListBucketResult>`
      )
    }
    if (!path.startsWith(`${bucket}/`)) return answer(404)
    if (!signed) return answer(403)
    const key = path.slice(bucket.length + 1)
    if (method === 'GET')
      return objects.has(key)
        ? new Response(objects.get(key).bytes, {
            status: 200,
            headers: {
              etag: `"${createHash('md5').update(objects.get(key).bytes).digest('hex')}"`
            }
          })
        : answer(404)
    if (method === 'HEAD') return answer(objects.has(key) ? 200 : 404)
    if (method === 'DELETE') {
      objects.delete(key)
      return answer(204)
    }
    if (method === 'PUT') {
      const source = init.headers['x-amz-copy-source']
      if (source != null) {
        const from = decodeURIComponent(source).slice(bucket.length + 2)
        if (!objects.has(from)) return answer(404)
        objects.set(key, { bytes: objects.get(from).bytes, at: clock() })
        return answer(200, '<CopyObjectResult/>')
      }
      objects.set(key, { bytes: Buffer.from(init.body ?? ''), at: clock() })
      return answer(200)
    }
    return answer(405)
  }
  return {
    objects,
    calls,
    fetchFn,
    writes: () => calls.filter(call => ['PUT', 'DELETE'].includes(call.method))
  }
}

/** A device handle: records each command. `info` is the device as Mason answers it, its `attached` false once detached. */
export function fakeHandle(
  id,
  calls,
  {
    installAnswer = () => ({ cached: false, etag: '"e1"' }),
    failures = {},
    platformInfo,
    info
  } = {}
) {
  const record = (name, args) => {
    calls.push([name, id, ...args])
    // A command named in `failures` throws its next error (a message, or the Error itself) after it is recorded, until none are left.
    const error = failures[name]?.shift()
    if (error != null) throw error instanceof Error ? error : new Error(error)
  }
  const handle = {
    id,
    info: { id, attached: false, ...info },
    installApp: async options => {
      record('installApp', [options])
      return installAnswer(options)
    },
    uninstallApp: async appId => record('uninstallApp', [appId]),
    openLink: async options => record('openLink', [options.link]),
    clearState: async options => record('clearState', [options.appId]),
    killApp: async options => record('killApp', [options.appId]),
    launchApp: async options => record('launchApp', [options.appId]),
    run: async steps => record('run', [steps]),
    renew: async options => record('renew', [options.ttlSec]),
    release: async () => record('release', []),
    detach: async () => {
      record('detach', [])
      handle.info = { ...handle.info, attached: false }
    },
    platformInfo: async () => {
      record('platformInfo', [])
      return {
        ...(platformInfo ?? {
          platform: 'android',
          isSimulator: false,
          osVersion: '14',
          screenWidth: 1080,
          screenHeight: 2400
        })
      }
    }
  }
  return handle
}

/** The principal a fake target's key holds its leases as. */
export const PRINCIPAL = 'key:k-e2e-1'

/** A MasonError of `code`, as the Mason client rejects with it. */
export const masonError = (code, reason, httpStatus = 500) =>
  Object.assign(new Error(`${reason} (${code})`), {
    name: 'MasonError',
    code,
    httpStatus,
    reason
  })

/** A target that is away for a while, as the Mason client rejects with it: DAEMON_UNAVAILABLE (no answer) or PEER_UNAVAILABLE (a node's link is down). */
export function hubAway(
  code = 'DAEMON_UNAVAILABLE',
  hub = 'http://localhost:7433'
) {
  return masonError(
    code,
    code === 'PEER_UNAVAILABLE'
      ? 'hub node-k is not linked'
      : `daemon ${hub}: connect ECONNREFUSED`,
    503
  )
}

/** DEVICE_IN_USE, as the Mason client rejects with it (a MasonError). */
export function deviceInUse(id, holder = 'e2e-run lane-b') {
  return masonError(
    'DEVICE_IN_USE',
    `device ${id} is leased by ${holder} until later`,
    409
  )
}

/**
 * The Mason client, connected to a target of `devices`. A device in
 * `raced` is leased by another holder between a listing and this client's
 * lease of it, once: that lease is DEVICE_IN_USE, and the device is
 * listed as held until a test frees it. `cloud` is the hub's Device Farm:
 * `trialRemaining` (a number, or an Error the account read rejects with),
 * the `id` a cloud lease launches, the `deviceMinutes` its release reports
 * (as the hub does: `{ metered, total, estimated }`),
 * and a `leaseError` a cloud lease rejects with. `platformInfo` is what
 * every device handle's platformInfo answers. `leases` are the leases other
 * callers of the same key hold (callerLease), which `claim` reads: a test
 * ends one by taking it out of the list. As the client does, `close` calls
 * `release` on every handle a claim answered.
 */
export function fakeMaestro({
  devices = [],
  hub = 'node-m',
  peers = ['node-k'],
  catalog = {},
  createdId = 'SIM-1@node-m',
  installAnswer,
  failures,
  raced = [],
  cloud = {},
  platformInfo,
  principal = PRINCIPAL,
  leases = []
} = {}) {
  const calls = []
  const claimed = []
  const racing = new Set(raced)
  const handles = new Map()
  const handleOf = id => {
    if (!handles.has(id))
      handles.set(
        id,
        fakeHandle(id, calls, {
          installAnswer,
          failures,
          platformInfo,
          info: devices.find(row => row.id === id)
        })
      )
    return handles.get(id)
  }
  const client = {
    calls,
    devices: async () => {
      calls.push(['devices'])
      return devices
    },
    hubStatus: async () => ({
      name: hub,
      peers: peers.map(name => ({ name, state: 'linked' }))
    }),
    devicefarm: {
      account: async () => {
        calls.push(['devicefarm.account'])
        const remaining = cloud.trialRemaining ?? 699.42
        if (remaining instanceof Error) throw remaining
        return {
          provider: 'devicefarm',
          hub,
          account: { trialMinutes: { total: 1000, remaining } }
        }
      }
    },
    lease: async options => {
      if (options.select != null) {
        calls.push([
          'lease cloud',
          options.select,
          options.ttlSec,
          options.cloud,
          options.attach
        ])
        if (cloud.leaseError != null) throw cloud.leaseError
        const id = cloud.id ?? `df-0a1b2c3d@${hub}`
        const handle = handleOf(id)
        handle.info = {
          id,
          platform: options.select.platform,
          kind: 'cloud',
          location: 'cloud',
          provider: 'devicefarm'
        }
        handle.lease = {
          id: `lease-${id}`,
          device: id,
          holder: principal,
          label: options.holder
        }
        const record = handle.release
        handle.release = async () => {
          await record()
          return cloud.deviceMinutes == null
            ? {}
            : {
                deviceMinutes: {
                  metered: cloud.deviceMinutes,
                  total: cloud.deviceMinutes,
                  estimated: true
                }
              }
        }
        return handle
      }
      calls.push(['lease', options.device, options.ttlSec])
      const listed = devices.find(row => row.id === options.device)
      // The first lease of a raced device loses; after that, one another holder still holds is DEVICE_IN_USE too.
      if (
        racing.delete(options.device) ||
        (listed?.lease != null && listed.lease.id !== `lease-${options.device}`)
      ) {
        if (listed != null)
          Object.assign(listed, {
            lease: listed.lease ?? { id: 'another-lane' },
            available: false
          })
        throw deviceInUse(options.device)
      }
      if (listed != null) listed.lease = { id: `lease-${options.device}` }
      const handle = handleOf(options.device)
      // As the mesh does, a released lease frees the device in the next listing.
      if (listed != null && handle.freesListing !== true) {
        const record = handle.release
        handle.release = async (...args) => {
          const answer = await record(...args)
          delete listed.lease
          listed.available = true
          return answer
        }
        handle.freesListing = true
      }
      handle.lease = {
        id: `lease-${options.device}`,
        device: options.device,
        holder: principal,
        label: options.holder
      }
      return handle
    },
    claim: async (id, options = {}) => {
      calls.push(['claim', id, options])
      const error = failures?.claim?.shift()
      if (error != null) throw error
      const lease = leases.find(row => row.id === id)
      if (lease == null) throw leaseExpired(id)
      if (lease.state === 'scheduled')
        throw masonError(
          'LEASE_NOT_STARTED',
          `lease ${id} on ${lease.device} starts later`,
          409
        )
      const row = devices.find(listed => listed.id === lease.device)
      if (row == null)
        throw masonError('DEVICE_NOT_FOUND', `no device ${lease.device}`, 404)
      const device = handleOf(lease.device)
      // Mason reads the device afresh at each claim.
      device.info = { ...device.info, ready: row.ready }
      // A handle of its own over the device's: its lease, and a detach refused as Mason refuses one.
      const handle = Object.assign(Object.create(device), {
        lease: { ...lease },
        detach: async () => {
          if (!leases.includes(lease)) {
            calls.push(['detach', lease.device])
            throw leaseExpired(id)
          }
          const { attached } = device.info
          await device.detach()
          if (attached !== true)
            throw masonError(
              'DEVICE_NOT_ATTACHED',
              `device ${lease.device} is not attached`,
              404
            )
        }
      })
      claimed.push(handle)
      return handle
    },
    attach: async options => {
      calls.push(['attach', options.device, options])
      const handle = handleOf(options.device)
      handle.info = { ...handle.info, attached: true }
      return handle
    },
    catalog: async options => {
      calls.push(['catalog', options.hub])
      return catalog[options.hub] ?? {}
    },
    createDevice: async options => {
      calls.push(['createDevice', options])
      return {
        id: createdId,
        platform: options.platform,
        kind: 'simulator',
        ready: true
      }
    },
    deleteDevice: async id => {
      calls.push(['deleteDevice', id])
      return { id }
    },
    close: async () => {
      calls.push(['close'])
      for (const handle of claimed) await handle.release()
    }
  }
  return client
}

/** LEASE_EXPIRED, as the Mason client rejects with it for a lease that has ended or that Mason does not know. */
export const leaseExpired = id =>
  masonError('LEASE_EXPIRED', `lease ${id} has ended`, 409)

/** A live lease on `device` that a run's caller holds, in Mason's shape. */
export const callerLease = (id, device, overrides = {}) => ({
  id,
  device,
  holder: PRINCIPAL,
  label: 'lane-a',
  state: 'active',
  expiresAt: '2099-01-01T00:00:00Z',
  ...overrides
})

/** A device as the Mason target lists it (`GET /api/v2/test-devices/devices`); `trafficShaping` as the listing says it (a traffic shaper configured for it). */
export const meshDevice = (
  id,
  {
    hub = 'node-m',
    kind = 'device',
    cls = 'ios-phone',
    features = [],
    lease,
    capabilities,
    location,
    trafficShaping
  } = {}
) => ({
  id: `${id}@${hub}`,
  hub,
  kind,
  platform: cls.startsWith('android') ? 'android' : 'ios',
  ready: true,
  attached: false,
  available: lease == null,
  ...(lease == null ? {} : { lease }),
  ...(location == null ? {} : { location }),
  ...(trafficShaping == null ? {} : { trafficShaping }),
  capabilities: capabilities ?? { class: cls, features }
})

/** A browser as the Mason target lists one (`platform web`, `kind browser`), with the features it carries. */
export const meshBrowser = (
  id,
  { hub = 'node-m', features, lease, model = 'Chrome/158.0.8127.0' } = {}
) => ({
  id: `${id}@${hub}`,
  hub,
  localId: id,
  platform: 'web',
  kind: 'browser',
  name: id,
  model,
  ready: true,
  attached: false,
  available: lease == null,
  location: 'mesh',
  ...(lease == null ? {} : { lease }),
  ...(features == null ? {} : { features })
})

/**
 * Mason's builds and runs routes (docs/api.md §4, §14). `GET /api/v2/builds`
 * answers `builds` for the app, platform, branch and run asked.
 * `runs` fakes the build runs: `POST /api/v2/runs` answers `request` (default
 * 202, with run `run-1` queued, the body's commit its `requested_commit` and
 * no `commit_sha`, which Mason fills in later; any other status with
 * `{ error }`); `GET /api/v2/runs/:id` answers it running, then ended as
 * `ends` (default succeeded, with `reason`, `stages`), when it publishes
 * `publishes` (with the run's id, branch and commit) among the builds;
 * `GET /api/v2/runs` answers those of `underWay` at the status and on the
 * branch asked (or `listStatus`). Without `runs`
 * every runs route answers 403. Each call is recorded with its method and body.
 */
export function fakeMason(builds = [], { secrets, runs } = {}) {
  const calls = []
  const secretRoutes = secrets == null ? undefined : fakeSecrets(secrets)
  const listed = [...builds]
  const made = new Map()
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(url)
    const method = init.method ?? 'GET'
    calls.push({
      url: String(url),
      method,
      authorization: init.headers?.authorization,
      ...(init.body == null ? {} : { body: JSON.parse(init.body) })
    })
    if (secretRoutes != null && parsed.pathname.startsWith('/api/v2/projects/'))
      return await secretRoutes.fetchFn(url, init)
    if (parsed.pathname.startsWith('/api/v2/runs')) {
      if (runs == null) return json({ error: 'This key may not do that' }, 403)
      if (method === 'POST') {
        const status = runs.request ?? 202
        if (status !== 202)
          return json({ error: runs.error ?? 'refused' }, status)
        const body = JSON.parse(init.body)
        const run = {
          id: `run-${made.size + 1}`,
          number: 400 + made.size + 1,
          project: body.project,
          workflow: body.workflow,
          branch: body.branch ?? 'master',
          status: 'queued',
          commit_sha: body.commit,
          requested_commit: body.commit,
          params: body.params,
          polls: 0
        }
        made.set(run.id, run)
        return json({ ...run, commit_sha: undefined, polls: undefined }, 202)
      }
      const id = parsed.pathname.split('/')[4]
      if (id == null) {
        if (runs.listStatus != null)
          return json({ error: 'no' }, runs.listStatus)
        const only = name => parsed.searchParams.get(name)
        return json(
          [...(runs.underWay ?? []), ...made.values()].filter(
            run =>
              (only('status') == null || run.status === only('status')) &&
              (only('branch') == null || run.branch === only('branch'))
          )
        )
      }
      const run =
        made.get(id) ?? (runs.underWay ?? []).find(row => row.id === id)
      if (run == null) return json({ error: 'No such run' }, 404)
      run.polls = (run.polls ?? 0) + 1
      if (run.polls === 1) run.status = 'running'
      else if (run.status === 'running' || run.status === 'queued') {
        run.status = runs.ends ?? 'succeeded'
        if (runs.reason != null) run.reason = runs.reason
        if (runs.stages != null) run.stages = runs.stages
        // `publishes`, or `publishes(run)` for builds that differ by run.
        for (const build of (typeof runs.publishes === 'function'
          ? runs.publishes(run)
          : runs.publishes) ?? [])
          listed.push({
            ...build,
            branch: run.branch,
            commit: build.commit ?? run.commit_sha,
            run: run.id
          })
      }
      const { polls, ...answer } = run
      return json(answer)
    }
    const asked = name => parsed.searchParams.get(name)
    const found = listed.filter(
      build =>
        build.app === asked('app') &&
        (asked('branch') == null || build.branch === asked('branch')) &&
        build.platform === asked('platform') &&
        (asked('run') == null || build.run === asked('run'))
    )
    return json(found)
  }
  return { calls, fetchFn }
}

/**
 * A stack's fault server on this machine, as e2e/faults/server.ts answers
 * `PUT /__e2e/fault`: it records each call (method, path, bearer, body) and
 * answers `status`, or `statusOf(call)`. `onCall` runs as each call arrives. `url` is the
 * handle's `faults.url`.
 */
export async function faultServer({
  status = 200,
  statusOf = () => status,
  onCall = () => {}
} = {}) {
  const { createServer } = await import('node:http')
  const calls = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      const call = {
        method: req.method,
        path: req.url,
        authorization: req.headers.authorization,
        body
      }
      calls.push(call)
      onCall(call)
      const answer = statusOf(call)
      res.writeHead(answer, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify(answer === 200 ? { fault: null } : { error: 'down' })
      )
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    calls,
    url: `http://127.0.0.1:${server.address().port}/__e2e/`,
    close: async () => await new Promise(resolve => server.close(resolve))
  }
}

/**
 * Mason's secrets routes for the `teamstation-e2e` project (docs/api.md §6),
 * as `fetchFn`: `GET …/secrets` lists `variants` without their contents,
 * and `GET …/secrets/<id>` answers one's `{ value }`, `{ text }` or
 * `{ contents }` (whichever the variant holds), recording every fetch.
 * `status` answers every request with that status instead (the project
 * missing: 404). Each variant is `{ id, name, configs?, value | text | contents }`.
 */
export function fakeSecrets(
  variants = [],
  { status, project = 'teamstation-e2e' } = {}
) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const path = new URL(url).pathname
    calls.push({ path, authorization: init.headers?.authorization })
    if (status != null)
      return new Response(JSON.stringify({ error: 'no such project' }), {
        status
      })
    const base = `/api/v2/projects/${project}/secrets`
    if (path === base)
      return Response.json(
        variants.map(({ value, text, contents, ...variant }) => ({
          kind: contents == null ? 'value' : 'file',
          configs: [],
          ...variant
        }))
      )
    const id = decodeURIComponent(path.slice(base.length + 1))
    const found = variants.find(variant => String(variant.id) === id)
    if (!path.startsWith(`${base}/`) || found == null)
      return new Response(JSON.stringify({ error: 'not found' }), {
        status: 404
      })
    const { value, text, contents } = found
    return Response.json(
      value != null ? { value } : text != null ? { text } : { contents }
    )
  }
  return { calls, fetchFn }
}

/**
 * fakeSecrets on a local HTTP server, for a child process (a CLI run) that
 * reaches Mason at `MASON_URL`: answers `{ url, calls, close }`.
 */
export async function startFakeMasonServer(variants = [], options = {}) {
  const { createServer } = await import('node:http')
  const routes = fakeSecrets(variants, options)
  const server = createServer(async (req, res) => {
    const answer = await routes.fetchFn(`http://fake.test${req.url}`, {
      headers: { authorization: req.headers.authorization }
    })
    res.writeHead(answer.status, { 'content-type': 'application/json' })
    res.end(await answer.text())
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls: routes.calls,
    close: async () => await new Promise(resolve => server.close(resolve))
  }
}

/** The testing secrets as Mason variants, one default each, from runner name to value (testingSecrets.mjs TESTING_SECRETS). */
export const masonVariants = (values, names) =>
  Object.entries(values).map(([name, value], i) => ({
    id: 100 + i,
    name: names[name],
    value: typeof value === 'string' ? value : JSON.stringify(value)
  }))

/**
 * The Mason target's leases REST routes (`GET /api/v2/test-devices/leases`,
 * `DELETE …/leases/<id>`), as `fetchFn`, over `leases` in Mason's shape.
 * A DELETE of another principal's lease answers 403; `answers` maps a lease
 * id to the status its DELETE answers instead.
 */
export function fakeLeases(
  leases = [],
  { principal = PRINCIPAL, answers = {}, origin = 'https://mason.test' } = {}
) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const path = String(url).replace(origin, '')
    calls.push({ method, path, authorization: init.headers?.authorization })
    if (method === 'GET' && path === '/api/v2/test-devices/leases')
      return Response.json({
        ok: true,
        leases: leases.map(lease => ({ ...lease }))
      })
    const id = decodeURIComponent(
      path.replace('/api/v2/test-devices/leases/', '')
    )
    const at = leases.findIndex(lease => lease.id === id)
    if (method !== 'DELETE') return new Response('', { status: 405 })
    if (answers[id] != null) return new Response('', { status: answers[id] })
    if (at < 0) return new Response('', { status: 404 })
    if (leases[at].holder !== principal)
      return new Response('', { status: 403 })
    leases.splice(at, 1)
    return Response.json({ ok: true })
  }
  return { calls, fetchFn, leases }
}

/**
 * A Mason target on a local HTTP server, for a child process (a CLI run)
 * that dials `<url>/api/v2/test-devices` with the Mason client: the
 * client's routes, each under `/api/v2/test-devices` as the client asks a
 * target (`/status`, `/devices`, `POST /leases`, a lease's renew and its
 * `DELETE`, `GET /leases`, which the runner's REST calls use too) over
 * `devices` in meshDevice's shape.
 * A lease is granted with `holder` the key's principal and the client's
 * holder text as its `label` (cut at 64 characters, as Mason does). A
 * request on any other route (a device's attach, a step) is never answered
 * while `stall` is set, so a scenario stays under way. `onRequest(call,
 * target)` sees each request after it is recorded; `grant(lease)` adds a
 * lease the way one granted while its call was in flight is listed, under
 * `holder` when another principal is to hold it, and `end(id)` ends one.
 * `GET /leases/<id>` and a device's detach answer as Mason does: 409
 * LEASE_EXPIRED for a lease it does not know, and for the detach then 403
 * for another principal's and 404 for a device not attached. With `attach`
 * on, a device's attach is answered too, whatever `stall` says, and any
 * other request on a device with no session is 404 DEVICE_NOT_ATTACHED, as
 * Mason answers it. Each recorded call carries the lease it was sent under (`lease`).
 * Answers `{ url, calls, devices, leases, grant, end, close }`; `say` gets a line per
 * request.
 */
export async function startFakeTarget({
  devices = [],
  principal = PRINCIPAL,
  stall = true,
  attach = false,
  onRequest = () => {},
  say = () => {},
  // The site's testing secrets (site.mjs), as Mason's teamstation-e2e project holds them, for a node child that loads them.
  site
} = {}) {
  const { createServer } = await import('node:http')
  const base = '/api/v2/test-devices'
  const SECRETS = '/api/v2/projects/teamstation-e2e/secrets'
  const siteVariants =
    site == null
      ? []
      : Object.entries(SITE_SECRETS).map(([name, masonName], i) => ({
          id: `site-${i}`,
          name: masonName,
          configs: [],
          value:
            typeof site[name] === 'string'
              ? site[name]
              : JSON.stringify(site[name])
        }))
  const calls = []
  const leases = []
  const pending = new Set()
  let next = 0
  const grant = ({ device, label, ttlSec = 300, holder = principal }) => {
    const lease = {
      id: `L${++next}`,
      device,
      holder,
      label: String(label).slice(0, 64),
      ttlSec,
      state: 'active',
      expiresAt: new Date(Date.now() + ttlSec * 1000).toISOString()
    }
    leases.push(lease)
    const listed = devices.find(row => row.id === device)
    if (listed != null)
      Object.assign(listed, { lease: { id: lease.id }, available: false })
    return lease
  }
  const end = id => {
    const at = leases.findIndex(lease => lease.id === id)
    if (at < 0) return undefined
    const [gone] = leases.splice(at, 1)
    const listed = devices.find(row => row.id === gone.device)
    if (listed != null) {
      delete listed.lease
      Object.assign(listed, { available: true, attached: false })
    }
    return gone
  }
  const target = { calls, devices, leases, grant, end }
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString('utf8')
    const method = req.method ?? 'GET'
    const path = decodeURIComponent(
      new URL(req.url ?? '/', 'http://fake.test').pathname
    )
    const call = {
      method,
      path,
      authorization: req.headers.authorization,
      ...(req.headers['x-maestro-lease'] == null
        ? {}
        : { lease: req.headers['x-maestro-lease'] }),
      ...(text === '' ? {} : { body: JSON.parse(text) })
    }
    calls.push(call)
    say(`fake target: ${method} ${path}`)
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const missing = what =>
      json(404, { error: { code: 'DEVICE_NOT_FOUND', message: `no ${what}` } })
    try {
      await onRequest(call, target)
    } catch {
      // A hook's failure is the test's, never the target's answer.
    }
    if (site != null && method === 'GET' && path === '/api/v2/addresses')
      return json(200, {
        pairs: site.stackAddresses.pool.map(name => ({
          name: `${name}.${site.stackAddresses.domain}`,
          region: site.stackAddresses.region,
          state: 'free'
        }))
      })
    if (site != null && method === 'GET' && path === SECRETS)
      return json(
        200,
        siteVariants.map(({ id, name, configs }) => ({ id, name, configs }))
      )
    if (site != null && method === 'GET' && path.startsWith(`${SECRETS}/`)) {
      const variant = siteVariants.find(
        row => row.id === path.slice(SECRETS.length + 1)
      )
      return variant == null
        ? missing(path)
        : json(200, { value: variant.value })
    }
    // Only the target's routes: a client that asks the origin's `/v1/…` finds nothing.
    const route = path.startsWith(base)
      ? path.slice(base.length)
      : `(outside ${base})${path}`
    if (method === 'GET' && route === '/status')
      return json(200, { daemon: { name: 'fake-target', hub: true }, devices })
    if (method === 'GET' && route === '/devices') return json(200, { devices })
    if (
      method === 'GET' &&
      route.startsWith('/devices/') &&
      !route.slice('/devices/'.length).includes('/')
    ) {
      const found = devices.find(
        row => row.id === route.slice('/devices/'.length)
      )
      return found == null ? missing(route) : json(200, { device: found })
    }
    if (method === 'POST' && route === '/leases') {
      const listed = devices.find(row => row.id === call.body?.device)
      if (listed == null) return missing(call.body?.device)
      if (listed.lease != null)
        return json(409, {
          error: {
            code: 'DEVICE_IN_USE',
            message: `device ${listed.id} is leased`
          }
        })
      const lease = grant({
        device: listed.id,
        label: call.body.holder,
        ttlSec: call.body.ttlSec
      })
      return json(200, {
        lease,
        device: {
          id: listed.id,
          platform: listed.platform,
          ready: true,
          attached: false
        }
      })
    }
    const refuse = (status, code, message) =>
      json(status, { error: { code, message } })
    const deviceRoute = /^\/devices\/([^/]+)\/(attach|detach)$/.exec(route)
    if (method === 'POST' && deviceRoute?.[2] === 'detach') {
      // The lease first, then who holds it, then the session, as Mason checks them.
      const lease = leases.find(
        row => row.id === call.lease && row.device === deviceRoute[1]
      )
      const listed = devices.find(row => row.id === deviceRoute[1])
      if (lease == null) return refuse(409, 'LEASE_EXPIRED', 'no such lease')
      if (lease.holder !== principal)
        return refuse(403, 'FORBIDDEN', 'another principal holds it')
      if (listed?.attached !== true)
        return refuse(404, 'DEVICE_NOT_ATTACHED', 'no session is open')
      listed.attached = false
      return json(200, { ok: true })
    }
    if (attach && method === 'POST' && deviceRoute?.[2] === 'attach') {
      const listed = devices.find(row => row.id === deviceRoute[1])
      if (listed == null) return missing(route)
      listed.attached = true
      return json(200, { device: listed })
    }
    const step = /^\/devices\/([^/]+)\/./.exec(route)
    if (
      attach &&
      step != null &&
      devices.find(row => row.id === step[1])?.attached !== true
    )
      return refuse(404, 'DEVICE_NOT_ATTACHED', 'no session is open')
    const leaseRoute = /^\/leases\/([^/]+)(\/renew)?$/.exec(route)
    if (leaseRoute != null && method === 'POST' && leaseRoute[2] != null) {
      const lease = leases.find(row => row.id === leaseRoute[1])
      return lease == null
        ? json(404, {
            error: { code: 'LEASE_EXPIRED', message: 'no such lease' }
          })
        : json(200, { lease })
    }
    if (leaseRoute != null && method === 'GET' && leaseRoute[2] == null) {
      const lease = leases.find(row => row.id === leaseRoute[1])
      return lease == null
        ? refuse(409, 'LEASE_EXPIRED', 'no such lease')
        : json(200, { lease })
    }
    if (leaseRoute != null && method === 'DELETE' && leaseRoute[2] == null) {
      const lease = leases.find(row => row.id === leaseRoute[1])
      if (lease == null)
        return json(404, {
          error: { code: 'LEASE_EXPIRED', message: 'no such lease' }
        })
      if (lease.holder !== principal)
        return json(403, {
          error: { code: 'FORBIDDEN', message: 'another principal holds it' }
        })
      end(lease.id)
      return json(200, { ok: true })
    }
    if (method === 'GET' && route === '/leases')
      return json(200, { ok: true, leases })
    if (!stall) return missing(route)
    // A step under way: answered only when the server closes.
    pending.add(res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    ...target,
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      for (const res of pending) res.destroy()
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    }
  }
}

/**
 * A stand-in for an installed mason under `root`: `bin/mason`, which says
 * `version` and otherwise runs `script`, its `drivers/` beside its `bin/`.
 * Answers the binary's path.
 */
export function fakeInstalledMason(
  root,
  { version = '2.8.0', script = 'exit 1' } = {}
) {
  const bin = join(root, 'bin', 'mason')
  mkdirSync(join(root, 'drivers'), { recursive: true })
  mkdirSync(join(root, 'bin'), { recursive: true })
  writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$1" = --version ]; then echo "mason ${version} (engine 4.0.0)"; exit 0; fi\n${script}\n`,
    { mode: 0o755 }
  )
  return bin
}

/** This process's Mason variables a readying (fakeReadyLocalDaemon's, or the real one's) sets or unsets, as they are now; the answer puts them back. */
export function keepMasonProcessEnv(env = process.env) {
  const kept = Object.fromEntries(
    [
      'MASON_DAEMON_HOME',
      'MASON_CLI_BIN',
      'MASON_CONFIG',
      'MASON_TARGET',
      'MASON_PIN'
    ].map(name => [name, env[name]])
  )
  return () => {
    for (const [name, value] of Object.entries(kept)) {
      if (value == null) delete env[name]
      else env[name] = value
    }
  }
}

/**
 * A stand-in for mason.mjs readyLocalDaemon: the run's homes under its
 * scratch (masonHomesOf, nothing made), MASON_DAEMON_HOME and MASON_CONFIG
 * set in `setEnv` (the process's, where the in-process client reads them)
 * and MASON_TARGET and MASON_PIN unset, as the real one does, `bin` and
 * `version`; its release puts nothing back. `calls` records each call's options.
 */
export function fakeReadyLocalDaemon({
  bin = '/mason/bin/mason',
  version = '2.8.0',
  calls = []
} = {}) {
  const ready = async (options = {}) => {
    calls.push(options)
    const homes = masonHomesOf(options.scratch)
    const setEnv = options.setEnv ?? process.env
    setEnv.MASON_DAEMON_HOME = homes.daemon
    setEnv.MASON_CONFIG = homes.config
    delete setEnv.MASON_TARGET
    delete setEnv.MASON_PIN
    return { home: homes.daemon, homes, bin, version, release: () => {} }
  }
  ready.calls = calls
  return ready
}
