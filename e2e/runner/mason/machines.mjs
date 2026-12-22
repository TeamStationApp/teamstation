// Mason's test machines, address pairs, snapshots and test storage, over the
// master's /api/v2 routes (EdgeApp/mason docs/api.md §19–22). Every machine
// the end-to-end runner and the daily tools use is one of these: Mason makes
// it on its cloud account, reaches it through its SSH relay (remote.mjs), and
// destroys it at the end of its TTL whatever happens here. No cloud token is
// held on this side; the caller's Mason key is the only credential.
//
//   masonMachines({ url, key })          the client
//     .make(request)                     a machine, once `ready`
//     .addresses()                       the testing names (address pairs)
//     .snapshot(name) / .takeSnapshot()  images
//     .createSpace() / .deleteSpace()    a Space of the stack's own
//
// Every call is given CALL_TIMEOUT_MS to answer, a Space's create
// SPACE_CREATE_CALL_MS. A read that fails on the network, times out, or that
// a gateway answers 502, 503 or 504, is asked again three times, a second
// apart. A write is never repeated: a create that
// may have happened is not made twice.
import { readFileSync } from 'node:fs'

import { masonTarget } from '../mason.mjs'
import { networkFailure, RETRY_STATUSES } from '../netRetry.mjs'
import { hide, rememberSecret } from '../redact.mjs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Where a key-less script entry finds Mason: ../mason.mjs's, the one place a target is resolved. */

/** How long one call may take, its answer read to the end: a stalled read is then asked again. */
export const CALL_TIMEOUT_MS = 60_000

/** How many times a read is asked again, and the pause between. */
export const READ_RETRIES = 3
export const READ_PAUSE_MS = 1000

/** The waits before asking again for a machine whose create DigitalOcean rate-limited (L101). */
export const RATE_BACKOFF_MS = [15_000, 30_000, 60_000]

/** How long a machine may take to be `ready`: Mason itself gives up on SSH after 15 minutes. */
export const READY_TIMEOUT_MS = 20 * 60 * 1000
/** How long a snapshot may take: Mason fails one an hour after its action started. */
export const SNAPSHOT_TIMEOUT_MS = 70 * 60 * 1000

/** How long a delete waits for a Space whose create is still running: a create takes at most about three minutes. */
export const SPACE_CREATE_WAIT_MS = 5 * 60 * 1000

/** How long a Space's create may take to answer: longer than the longest create, about three minutes. */
export const SPACE_CREATE_CALL_MS = SPACE_CREATE_WAIT_MS

/** A refusal from Mason: its status and its own sentence. */
export class MasonError extends Error {
  constructor(method, path, status, error) {
    super(
      `Mason ${method} ${path} answered ${status}${error == null || error === '' ? '' : `: ${error}`}`
    )
    this.name = 'MasonError'
    this.status = status
    this.error = error
  }
}

/** A Mason test machine's states. */
export const READY = 'ready'
export const ENDED = ['init-failed', 'destroying', 'destroyed']

/** Mason's rule for a machine label: 1–60 letters, digits, `:`, `-` or `_`, not under `mason-`. */
export function validLabel(label) {
  if (
    typeof label !== 'string' ||
    !/^[A-Za-z0-9:_-]{1,60}$/.test(label) ||
    label.startsWith('mason-')
  )
    throw new Error(`${label} is not a Mason machine label`)
  return label
}

/** The sizes sizeOf takes, as a usage names them. */
export const SIZE_FORMS =
  'a DigitalOcean slug that names its cores and memory (s-4vcpu-8gb-amd, so-8vcpu-64gb, gd-4vcpu-16gb, s-1vcpu-512mb-10gb), or <cores>x<GB> (4x8)'

/**
 * A size as Mason's minimums: a DigitalOcean slug that names its cores and
 * memory (`s-4vcpu-8gb-amd`, `so-8vcpu-64gb`; memory in MB is rounded up to
 * whole GB), or `<cores>x<GB>` (`4x8`). A slug that names neither, such as
 * `c-8`, is refused: Mason is asked for minimums, not a slug.
 */
export function sizeOf(size) {
  const slug = /^[a-z][a-z0-9]*-(\d+)vcpu-(\d+)(gb|mb)(?:-[a-z0-9-]+)?$/.exec(
    String(size)
  )
  if (slug != null)
    return {
      minCores: Number(slug[1]),
      minMemoryGb:
        slug[3] === 'mb' ? Math.ceil(Number(slug[2]) / 1024) : Number(slug[2])
    }
  const short = /^(\d+)x(\d+)$/.exec(String(size))
  if (short == null) throw new Error(`${size} is no size: give ${SIZE_FORMS}`)
  return { minCores: Number(short[1]), minMemoryGb: Number(short[2]) }
}

/** The platform of a DigitalOcean base image slug (`ubuntu-24-04-x64`), as Mason names it. */
export function platformOf(
  base = JSON.parse(
    readFileSync(new URL('../images/stack.json', import.meta.url), 'utf8')
  ).base
) {
  const found = /^([a-z]+(?:-[a-z]+)*?)-(\d+(?:-\d+)*)-x64$/.exec(String(base))
  if (found == null)
    throw new Error(`${base} is not a <distribution>-<version>-x64 image`)
  return { os: found[1], version: found[2].replaceAll('-', '.') }
}

/**
 * The body of a machine request. `size` gives the minimums; `fromSnapshot`
 * makes it on an image, whose platform it takes; otherwise `platform`
 * (images/stack.json's base by default).
 */
export function requestOf({
  purpose,
  labels = [],
  ttlMinutes,
  size,
  fromSnapshot,
  platform,
  addressPairName,
  publicIp,
  initScript,
  region
}) {
  if (labels.length > 10)
    throw new Error(`a machine takes at most 10 labels, not ${labels.length}`)
  return {
    ...(fromSnapshot == null
      ? { platform: platform ?? platformOf() }
      : { fromSnapshot }),
    ...(size == null ? {} : sizeOf(size)),
    ttlMinutes,
    purpose: String(purpose).slice(0, 200),
    labels: labels.map(validLabel),
    ...(addressPairName == null ? {} : { addressPair: true, addressPairName }),
    ...(publicIp == null ? {} : { publicIp }),
    ...(region == null ? {} : { region }),
    ...(initScript == null ? {} : { initScript })
  }
}

/** Whether a destroyed machine's reason is DigitalOcean's rate limit on its create. */
export const rateLimited = machine =>
  machine?.state === 'destroyed' &&
  /^create-failed/.test(String(machine.reason)) &&
  /\b429\b|\brate\b|too many requests/i.test(String(machine.reason))

/** Whether a Space is gone, or going: Mason finishes and retries a teardown it has begun. */
export const spaceGone = space =>
  space == null || space.state === 'deleting' || space.state === 'deleted'

/** The init log's last lines, for a machine whose script failed. */
const tail = (logs, lines = 15) =>
  (logs?.chunks ?? [])
    .map(chunk => chunk.data)
    .join('')
    .trimEnd()
    .split('\n')
    .slice(-lines)
    .join('\n')

/** The address a droplet's link-local metadata service gives its public interface; each try is short. */
export const PUBLIC_ADDRESS_COMMAND =
  'curl -fsS --max-time 5 http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address'

/**
 * How long publicAddressOf reads the metadata service in all, tries and pauses
 * together; the longest one try may take through the relay; and the shortest
 * a try may be given (curl's 5 s and the relay's start), so none starts that
 * the bound would cut short.
 */
export const PUBLIC_ADDRESS_WAIT_MS = 120_000
export const PUBLIC_ADDRESS_TRY_MS = 30_000
export const PUBLIC_ADDRESS_MIN_TRY_MS = 8000
/** The pauses between its tries: doubling from the first, never past the last. */
export const PUBLIC_ADDRESS_PAUSE_MS = [2000, 15_000]

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

/**
 * A machine's own public address. Mason's machine answer `machine` gives it
 * as `address` once the machine has one (a machine on a VM host has no
 * metadata service at all): that is taken without asking the machine.
 * Otherwise it is read on the machine through `host`, its remote() (ssh over
 * Mason's relay), from the metadata service, which may not answer a machine
 * just ready: a try that fails (connect, timeout, an error status, a relay
 * failure) or answers no address is asked again after a pause (doubling,
 * capped), for up to `waitMs` in all, and then fails with the last miss. The
 * bound holds the tries' time too: each try's timeout is cut to what is left,
 * and no pause is taken unless a try of PUBLIC_ADDRESS_MIN_TRY_MS still fits
 * after it. Only the first try runs whatever is left (`waitMs` 0 still asks
 * once).
 */
export async function publicAddressOf(
  host,
  {
    machine,
    waitMs = PUBLIC_ADDRESS_WAIT_MS,
    sleep = wait,
    clock = () => Date.now()
  } = {}
) {
  const recorded = String(machine?.address ?? '').trim()
  if (IPV4.test(recorded)) return recorded
  const until = clock() + waitMs
  let [pause] = PUBLIC_ADDRESS_PAUSE_MS
  for (let attempt = 1; ; attempt++) {
    const read = await host.ssh(PUBLIC_ADDRESS_COMMAND, undefined, {
      timeoutMs: Math.max(
        PUBLIC_ADDRESS_MIN_TRY_MS,
        Math.min(PUBLIC_ADDRESS_TRY_MS, until - clock())
      )
    })
    const address = String(read.stdout ?? '').trim()
    if (read.code === 0 && IPV4.test(address)) return address
    const miss =
      String(read.stderr ?? '').trim() || address || `exit ${read.code}`
    if (clock() + pause + PUBLIC_ADDRESS_MIN_TRY_MS > until)
      throw new Error(
        `could not read ${host.machine ?? 'the machine'}'s public address in ${attempt} ${attempt === 1 ? 'try' : 'tries'} over ${Math.round(waitMs / 1000)} s: ${miss}`
      )
    await sleep(pause)
    pause = Math.min(pause * 2, PUBLIC_ADDRESS_PAUSE_MS[1])
  }
}

/**
 * The Mason client. `fetchFn`, `sleep` and `clock` stand in for the network
 * and the time in tests; `pollMs` is how often a wait asks again, and
 * `timeoutMs` how long one call may take.
 */
export function masonMachines({
  url,
  key,
  why,
  fetchFn = fetch,
  sleep = wait,
  clock = () => Date.now(),
  pollMs = 5000,
  timeoutMs = CALL_TIMEOUT_MS
} = {}) {
  if (key == null || key === '')
    throw new Error(
      `no Mason key was given: ${why ?? 'set MASON_API_KEY (and MASON_URL), or run mason login'}`
    )
  rememberSecret(key)
  const base = String(url).replace(/\/+$/, '')

  const send = async (method, path, body, callMs) => {
    const response = await fetchFn(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body == null ? {} : { 'Content-Type': 'application/json' })
      },
      body: body == null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(callMs)
    })
    const text = await response.text()
    let parsed
    try {
      parsed = text === '' ? {} : JSON.parse(text)
    } catch {
      parsed = { error: text.slice(0, 300) }
    }
    return { status: response.status, body: parsed }
  }

  /** One call, its JSON answered; an answer of 300 or more throws MasonError. `callMs` replaces `timeoutMs` for a call known to take longer. */
  const call = async (method, path, body, { callMs = timeoutMs } = {}) => {
    for (let attempt = 0; ; attempt++) {
      let answer
      try {
        answer = await send(method, path, body, callMs)
      } catch (error) {
        if (
          method !== 'GET' ||
          networkFailure(error) == null ||
          attempt >= READ_RETRIES
        )
          throw new Error(
            hide(
              `Mason ${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`
            )
          )
        await sleep(READ_PAUSE_MS)
        continue
      }
      if (
        method === 'GET' &&
        RETRY_STATUSES.has(answer.status) &&
        attempt < READ_RETRIES
      ) {
        await sleep(READ_PAUSE_MS)
        continue
      }
      if (answer.status >= 300)
        throw new MasonError(
          method,
          path,
          answer.status,
          hide(answer.body?.error ?? '')
        )
      return answer.body
    }
  }

  /** A GET, with 404 as undefined. */
  const found = async path => {
    try {
      return await call('GET', path)
    } catch (error) {
      if (error instanceof MasonError && error.status === 404) return undefined
      throw error
    }
  }

  const name = text => encodeURIComponent(String(text))

  const machines = {
    url: base,
    call,
    create: async request =>
      await call('POST', '/api/v2/test-machines', request),
    get: async id => await found(`/api/v2/test-machines/${name(id)}`),
    /** The key's own machines, newest first. */
    list: async () => await call('GET', '/api/v2/test-machines'),
    logs: async id => await found(`/api/v2/test-machines/${name(id)}/logs`),
    /** Destroys a machine; one already gone, or never seen, is done. */
    destroy: async id => {
      try {
        return await call('DELETE', `/api/v2/test-machines/${name(id)}`)
      } catch (error) {
        if (
          error instanceof MasonError &&
          (error.status === 404 || error.status === 409)
        )
          return undefined
        throw error
      }
    },
    /** Asks again until the machine is in one of `states`; answers it. A machine gone from Mason throws. */
    waitFor: async (
      id,
      states,
      { timeoutMs = READY_TIMEOUT_MS, onState = () => {} } = {}
    ) => {
      const until = clock() + timeoutMs
      let last
      for (;;) {
        const now = await machines.get(id)
        if (now == null) throw new Error(`Mason has no machine ${id}`)
        if (now.state !== last) onState(now)
        last = now.state
        if (states.includes(now.state)) return now
        if (clock() >= until)
          throw new Error(
            `${id} is still ${now.state} after ${Math.round(timeoutMs / 1000)} s`
          )
        await sleep(pollMs)
      }
    },
    /**
     * Makes a machine and waits for it to be `ready`. `init-failed` and
     * `destroyed` throw with Mason's reason (and the init log's end). A machine
     * whose create DigitalOcean rate-limited is asked for again after each of
     * RATE_BACKOFF_MS, each retry said (L101: Mason does not retry it yet).
     */
    make: async (
      request,
      {
        say = () => {},
        onCreated = () => {},
        timeoutMs = READY_TIMEOUT_MS
      } = {}
    ) => {
      for (let attempt = 0; ; attempt++) {
        const made = await machines.create(request)
        onCreated(made)
        const ended = await machines.waitFor(made.id, [READY, ...ENDED], {
          timeoutMs
        })
        if (ended.state === READY) return ended
        if (rateLimited(ended) && attempt < RATE_BACKOFF_MS.length) {
          say(
            `${made.id}'s create was rate-limited (${ended.reason}); asking for another in ${RATE_BACKOFF_MS[attempt] / 1000} s, retry ${attempt + 1} of ${RATE_BACKOFF_MS.length}`
          )
          await sleep(RATE_BACKOFF_MS[attempt])
          continue
        }
        const log =
          ended.state === 'init-failed'
            ? tail(await machines.logs(made.id).catch(() => undefined))
            : ''
        if (ended.state === 'init-failed') await machines.destroy(made.id)
        throw new Error(
          `${made.id} is ${ended.state}${ended.reason == null ? '' : `: ${ended.reason}`}${log === '' ? '' : `\n${log}`}`
        )
      }
    },

    /** The testing names: Mason's address pairs, each `{ name, ip, region, state, machine? }`; `available` only the free. */
    // `label`: a lane's label on its pairs (`?label=`); a Mason that does not filter by it answers every pair.
    addresses: async ({ available = false, label } = {}) => {
      const query = new URLSearchParams({
        ...(available ? { available: '1' } : {}),
        ...(label == null || label === '' ? {} : { label })
      }).toString()
      return (
        (
          await call(
            'GET',
            `/api/v2/addresses${query === '' ? '' : `?${query}`}`
          )
        ).pairs ?? []
      )
    },

    /** A snapshot by id or by the name of a live one, or undefined. */
    snapshot: async snapshotName =>
      await found(`/api/v2/snapshots/${name(snapshotName)}`),
    takeSnapshot: async (
      id,
      { name: snapshotName, ttlHours, mode = 'stop' } = {}
    ) =>
      await call('POST', `/api/v2/test-machines/${name(id)}/snapshots`, {
        ...(snapshotName == null ? {} : { name: snapshotName }),
        ...(ttlHours == null ? {} : { ttlHours }),
        mode
      }),
    /** Asks again until the snapshot is `available`; `failed`, `deleted` or gone throws. */
    waitSnapshot: async (
      snapshotName,
      { timeoutMs = SNAPSHOT_TIMEOUT_MS } = {}
    ) => {
      const until = clock() + timeoutMs
      for (;;) {
        const now = await machines.snapshot(snapshotName)
        if (now == null) throw new Error(`the snapshot ${snapshotName} is gone`)
        if (now.state === 'available') return now
        if (now.state !== 'creating')
          throw new Error(
            `the snapshot ${snapshotName} is ${now.state}${now.reason == null ? '' : `: ${now.reason}`}`
          )
        if (clock() >= until)
          throw new Error(
            `the snapshot ${snapshotName} is still creating after ${Math.round(timeoutMs / 1000)} s`
          )
        await sleep(pollMs)
      }
    },

    /**
     * Makes a private Space and its key, which reads and writes that Space
     * alone. The secret is answered once, so the call waits out the longest
     * create (SPACE_CREATE_CALL_MS, or `timeoutMs` when that is longer).
     * `cors` is the Space's one CORS rule (`{ origins, methods,
     * allowedHeaders?, maxAgeSeconds? }`), set by Mason before it answers.
     */
    createSpace: async ({ name: spaceName, region, ttlHours, cors }) => {
      const made = await call(
        'POST',
        '/api/v2/test-storage',
        {
          name: spaceName,
          region,
          ...(ttlHours == null ? {} : { ttlHours }),
          ...(cors == null ? {} : { cors })
        },
        { callMs: Math.max(timeoutMs, SPACE_CREATE_CALL_MS) }
      )
      rememberSecret(made.secretAccessKey)
      return made
    },
    space: async spaceName =>
      await found(`/api/v2/test-storage/${name(spaceName)}`),
    spaces: async () =>
      (await call('GET', '/api/v2/test-storage')).spaces ?? [],
    /**
     * Revokes the Space's key and deletes it in the background; one gone
     * already, or going, is done. One whose create is still running is
     * refused (409) until the create ends: it is read until it leaves
     * `creating`, for up to SPACE_CREATE_WAIT_MS, and then deleted.
     */
    deleteSpace: async spaceName => {
      const until = clock() + SPACE_CREATE_WAIT_MS
      for (;;) {
        try {
          return await call('DELETE', `/api/v2/test-storage/${name(spaceName)}`)
        } catch (error) {
          if (error instanceof MasonError && error.status === 404)
            return undefined
          if (
            !(error instanceof MasonError) ||
            error.status !== 409 ||
            !/still being created/.test(error.message)
          )
            throw error
          if (clock() >= until)
            throw new Error(
              `the Space ${spaceName} was still being created after ${SPACE_CREATE_WAIT_MS / 1000} s; delete it once its create ends`
            )
          await sleep(pollMs)
        }
      }
    }
  }
  return machines
}

/**
 * Destroys the key's own machines that carry `label` and are not ended yet;
 * with `olderThan`, only those made before it, so a run still going keeps its
 * own. Answers their ids. A label is the only thing this destroys by; each
 * machine's labels are checked all the same.
 */
export async function destroyLabelled(machines, label, { olderThan } = {}) {
  const gone = []
  for (const machine of await machines.list()) {
    if (
      !(machine.labels ?? []).includes(label) ||
      ['destroying', 'destroyed'].includes(machine.state)
    )
      continue
    if (
      olderThan != null &&
      machine.createdAt != null &&
      machine.createdAt >= olderThan.getTime()
    )
      continue
    await machines.destroy(machine.id)
    gone.push(machine.id)
  }
  return gone
}

/**
 * The runner's Mason for its machines and Spaces: the Mason target
 * (../mason.mjs masonTarget: MASON_TARGET's, else MASON_API_KEY with
 * MASON_URL, else `mason login`'s config's default), the same that serves its devices, builds and testing
 * secrets. Without one it answers no key, and `why`: the first machine call
 * then says so, so a run that makes no machine needs none.
 */
export function masonFor(env = process.env, resolveTarget = masonTarget) {
  try {
    const target = resolveTarget({ env })
    return { url: target.origin, key: target.key }
  } catch (error) {
    if (error?.name !== 'Blocked') throw error
    return { url: undefined, key: undefined, why: error.message }
  }
}

/**
 * The environment remote() hands `mason ssh` and `mason scp`, so the relay
 * is asked with the same key and URL the machines were made with; undefined
 * without a key, leaving the CLI its own. MASON_TARGET and MASON_PIN are
 * cleared: the CLI reads a target before MASON_URL, and a pin belongs to its
 * own target, so one the caller's shell exports would send the relay to
 * another master. Nothing is lost by it: masonTarget took MASON_TARGET's
 * target first, as the CLI does, so `url` and `key` are that target's.
 */
export const relayEnvOf = ({ url, key } = {}) =>
  key == null || key === '' || url == null
    ? undefined
    : {
        MASON_URL: String(url).replace(/\/+$/, ''),
        MASON_API_KEY: String(key),
        MASON_TARGET: '',
        MASON_PIN: ''
      }
