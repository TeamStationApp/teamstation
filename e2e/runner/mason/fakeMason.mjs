// The tests' Mason: an in-memory `fetchFn` answering the routes machines.mjs
// calls, as the master answers them (EdgeApp/mason docs/api.md §19–22). A
// machine is `creating` when made and `ready` at the next read; an address
// pair is held from the create that names it until the machine is destroyed;
// a snapshot is `creating` when taken and `available` at the next read; a
// Space is `ready` when made and `deleting`, then `deleted`, once deleted.
// `refuse` scripts a refusal for the next call that matches; `endWith`
// scripts how the next machines end instead of becoming ready. A machine is
// made in its pair's region, else the one asked for, else sfo3; `placedIn`
// puts one without a pair there instead, whatever was asked. Every call is
// recorded in `calls`. `idOf(prefix, serial)` names what it makes; by default
// the serial padded with `a`, which remote() does not take as a machine id.
// `testingSecrets`, when given, is the teamstation-e2e project's list of
// secrets (names and variants, no values); without it the project is not
// there (404), as on a master that holds none. A machine gets its `address`
// when it turns `ready`: `addressOf(machine, pair)`, where `pair` is the pair
// it holds or undefined, and by default its own `198.51.100.<n>` (n counting
// ready machines from 1), apart from its pair's IP, as on DigitalOcean. An `addressOf` that answers undefined
// leaves the machine ready with no address. The pool's `build` awaits the
// publisher (`const publisher = await publishing`) before it reads the
// stack's address, so a publisher without an address fails `up` first.

export const FAKE_KEY = 'fake-mason-key-value'

export function startFakeMason({
  key = FAKE_KEY,
  pairs = [],
  filtersByLabel = false,
  snapshots = [],
  spaces = [],
  machines = [],
  testingSecrets,
  idOf = (prefix, serial) => `${prefix}-${String(serial).padStart(10, 'a')}`,
  addressOf
} = {}) {
  const state = {
    machines: new Map(machines.map(row => [row.id, { labels: [], ...row }])),
    filtersByLabel,
    ignoresCors: false,
    placedIn: undefined,
    pairs: pairs.map(row => ({ state: 'free', region: 'sfo3', ...row })),
    snapshots: new Map(
      snapshots.map(row => [row.id ?? row.name, { state: 'available', ...row }])
    ),
    spaces: new Map(spaces.map(row => [row.name, { state: 'ready', ...row }])),
    calls: [],
    refusals: [],
    endings: [],
    logs: new Map()
  }
  let serial = 0
  const nextId = prefix => idOf(prefix, ++serial)
  let readied = 0
  const ownAddress = () => `198.51.100.${(readied++ % 254) + 1}`
  const answer = (status, body) => ({
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body))
  })
  const refusal = (status, error) => answer(status, { error })

  const pairOf = machine =>
    state.pairs.find(pair => pair.machine === machine.id)
  const view = machine => {
    const pair = pairOf(machine)
    return {
      ...machine,
      ...(pair == null || ['free', 'outside', 'invalid'].includes(pair.state)
        ? {}
        : { addressPair: { name: pair.name, ip: pair.ip } })
    }
  }
  const release = machine => {
    for (const pair of state.pairs) {
      if (pair.machine === machine.id) {
        pair.state = 'free'
        delete pair.machine
      }
    }
  }

  /** Moves a machine on at a read: creating → ready, or → its scripted ending. */
  const advance = machine => {
    if (machine.state === 'creating') {
      const ending = machine.ending
      if (ending == null) {
        Object.assign(machine, { state: 'ready', readyAt: Date.now() })
        const address =
          addressOf == null ? ownAddress() : addressOf(machine, pairOf(machine))
        if (address !== undefined) machine.address = address
      } else {
        Object.assign(machine, ending)
        if (ending.log != null) state.logs.set(machine.id, ending.log)
        if (machine.state === 'destroyed') release(machine)
      }
    } else if (machine.state === 'destroying') {
      machine.state = 'destroyed'
      release(machine)
    }
  }

  const routes = [
    [
      'GET',
      /^\/api\/v2\/projects\/teamstation-e2e\/secrets$/,
      () =>
        testingSecrets == null
          ? refusal(404, 'No project teamstation-e2e')
          : answer(200, testingSecrets)
    ],
    [
      'POST',
      /^\/api\/v2\/test-machines$/,
      (_, body) => {
        const pairName = body.addressPairName
        const pair =
          pairName == null
            ? undefined
            : state.pairs.find(row => row.name === pairName)
        if (pairName != null && pair == null)
          return refusal(422, `No address pair ${pairName}`)
        if (pair != null && pair.state !== 'free')
          return refusal(422, `Address pair ${pairName} is ${pair.state}`)
        if (body.fromSnapshot != null) {
          const snap = [...state.snapshots.values()].find(
            row =>
              row.id === body.fromSnapshot ||
              (row.name === body.fromSnapshot &&
                ['creating', 'available'].includes(row.state))
          )
          if (snap == null)
            return refusal(404, `No snapshot ${body.fromSnapshot}`)
          if (snap.state !== 'available')
            return refusal(409, `Snapshot ${snap.id} is ${snap.state}`)
        }
        const id = nextId('tm')
        const machine = {
          id,
          state: 'creating',
          region: pair?.region ?? state.placedIn ?? body.region ?? 'sfo3',
          labels: body.labels ?? [],
          purpose: body.purpose,
          request: body,
          createdAt: Date.now(),
          expiresAt: Date.now() + (body.ttlMinutes ?? 60) * 60_000,
          ending: state.endings.shift()
        }
        state.machines.set(id, machine)
        if (pair != null)
          Object.assign(pair, { state: 'assigned', machine: id })
        return answer(201, view(machine))
      }
    ],
    [
      'GET',
      /^\/api\/v2\/test-machines$/,
      () => answer(200, [...state.machines.values()].reverse().map(view))
    ],
    [
      'GET',
      /^\/api\/v2\/test-machines\/([^/]+)\/logs$/,
      ([id]) =>
        state.machines.has(id)
          ? answer(200, {
              state: state.machines.get(id).state,
              chunks: [{ seq: 1, at: 0, data: state.logs.get(id) ?? '' }],
              done: true
            })
          : refusal(404, `No test machine ${id}`)
    ],
    [
      'GET',
      /^\/api\/v2\/test-machines\/([^/]+)$/,
      ([id]) => {
        const machine = state.machines.get(id)
        if (machine == null) return refusal(404, `No test machine ${id}`)
        advance(machine)
        return answer(200, view(machine))
      }
    ],
    [
      'DELETE',
      /^\/api\/v2\/test-machines\/([^/]+)$/,
      ([id]) => {
        const machine = state.machines.get(id)
        if (machine == null || machine.state === 'destroyed')
          return refusal(404, `No test machine ${id}`)
        machine.state = 'destroying'
        // Every destroy releases the machine's pair (docs/api.md §21).
        const shown = view(machine)
        release(machine)
        return answer(202, shown)
      }
    ],
    [
      'POST',
      /^\/api\/v2\/test-machines\/([^/]+)\/snapshots$/,
      ([id], body) => {
        const machine = state.machines.get(id)
        if (machine == null) return refusal(404, `No test machine ${id}`)
        const taken = [...state.snapshots.values()].find(
          row =>
            row.name === body.name &&
            ['creating', 'available'].includes(row.state)
        )
        if (taken != null)
          return refusal(
            409,
            `Snapshot name ${body.name} is taken by ${taken.id}`
          )
        const snap = {
          id: nextId('ts'),
          name: body.name ?? `${id}-snap`,
          machine: id,
          state: 'creating',
          mode: body.mode,
          ttlHours: body.ttlHours,
          regions: [machine.region]
        }
        state.snapshots.set(snap.id, snap)
        return answer(202, snap)
      }
    ],
    [
      'GET',
      /^\/api\/v2\/snapshots\/([^/]+)$/,
      ([which]) => {
        const snap =
          state.snapshots.get(which) ??
          [...state.snapshots.values()].find(
            row =>
              row.name === which &&
              ['creating', 'available'].includes(row.state)
          )
        if (snap == null) return refusal(404, `No snapshot ${which}`)
        const shown = { ...snap }
        if (snap.state === 'creating') snap.state = snap.ending ?? 'available'
        return answer(200, shown)
      }
    ],
    // `?label=`: a Mason that filters by a lane label (filtersByLabel) answers its pairs; one that does not, every pair.
    [
      'GET',
      /^\/api\/v2\/addresses$/,
      (_, __, query) =>
        answer(200, {
          pairs: state.pairs
            .filter(
              pair =>
                (query.get('available') !== '1' || pair.state === 'free') &&
                (!state.filtersByLabel ||
                  query.get('label') == null ||
                  (pair.labels ?? []).includes(query.get('label')))
            )
            .map(pair => ({ ...pair }))
        })
    ],
    [
      'POST',
      /^\/api\/v2\/test-storage$/,
      (_, body) => {
        if (state.spaces.has(body.name))
          return refusal(409, `A test Space named ${body.name} already exists`)
        // `cors`, as Mason 2.3.0 checks it: a Mason before it (ignoresCors) makes the Space without one and answers none.
        const cors = state.ignoresCors ? undefined : body.cors
        if (
          cors != null &&
          !(
            Array.isArray(cors.origins) &&
            cors.origins.length >= 1 &&
            cors.origins.length <= 20 &&
            cors.origins.every(
              origin => origin === '*' || /^https?:\/\/[^/?#]+$/.test(origin)
            )
          )
        )
          return refusal(
            400,
            'cors.origins is 1 to 20 origins, each * or an http(s) origin with no path, as https://example.com'
          )
        if (
          cors != null &&
          !(
            Array.isArray(cors.methods) &&
            cors.methods.length >= 1 &&
            cors.methods.every(method =>
              ['GET', 'HEAD', 'PUT', 'POST', 'DELETE'].includes(method)
            )
          )
        )
          return refusal(
            400,
            'cors.methods is 1 to 5 of GET, HEAD, PUT, POST, DELETE'
          )
        const space = {
          name: body.name,
          region: body.region,
          endpoint: `https://${body.region}.digitaloceanspaces.com`,
          bucketUrl: `https://${body.name}.${body.region}.digitaloceanspaces.com`,
          state: 'ready',
          ttlHours: body.ttlHours,
          createdAt: Date.now(),
          ...(cors == null
            ? {}
            : { cors: { allowedHeaders: ['*'], maxAgeSeconds: 3000, ...cors } })
        }
        state.spaces.set(body.name, space)
        return answer(201, {
          ...space,
          accessKeyId: `DO00${body.name.length}FAKEKEY`,
          secretAccessKey: `fake-space-secret-${body.name}`
        })
      }
    ],
    [
      'GET',
      /^\/api\/v2\/test-storage$/,
      () =>
        answer(200, {
          spaces: [...state.spaces.values()].filter(
            space => space.state !== 'deleted'
          )
        })
    ],
    [
      'GET',
      /^\/api\/v2\/test-storage\/([^/]+)$/,
      ([spaceName]) => {
        const space = state.spaces.get(spaceName)
        if (space == null) return refusal(404, `No test Space ${spaceName}`)
        const shown = { ...space }
        if (space.state === 'deleting') space.state = 'deleted'
        return answer(200, shown)
      }
    ],
    [
      'DELETE',
      /^\/api\/v2\/test-storage\/([^/]+)$/,
      ([spaceName]) => {
        const space = state.spaces.get(spaceName)
        if (space == null || space.state === 'deleted')
          return refusal(404, `No test Space ${spaceName}`)
        space.state = 'deleting'
        return answer(202, { ...space })
      }
    ]
  ]

  const fetchFn = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const { pathname, searchParams } = new URL(url)
    const parsed = body == null ? undefined : JSON.parse(body)
    state.calls.push({
      method,
      path: pathname + (searchParams.size > 0 ? `?${searchParams}` : ''),
      body: parsed
    })
    const at = state.refusals.findIndex(
      row =>
        row.method === method &&
        row.path.test(pathname) &&
        (row.when == null || row.when(parsed))
    )
    if (at >= 0) {
      const [row] = state.refusals.splice(at, 1)
      if (row.throws != null) throw row.throws
      return answer(row.status, {
        error: row.error,
        ...(row.code == null ? {} : { code: row.code })
      })
    }
    if (headers.Authorization !== `Bearer ${key}`)
      return refusal(401, 'Not signed in')
    for (const [verb, pattern, handle] of routes) {
      const match = verb === method ? pattern.exec(pathname) : null
      if (match != null)
        return handle(
          match.slice(1).map(decodeURIComponent),
          parsed,
          searchParams
        )
    }
    return refusal(404, `No route ${method} ${pathname}`)
  }

  return {
    url: 'https://mason.example.test',
    key,
    fetchFn,
    state,
    calls: state.calls,
    /** The next `method` call whose path matches (and whose body `when` accepts) answers `status`, `error` and `code`, or throws `throws`. */
    refuse: (method, path, status, error, throws, when, code) =>
      state.refusals.push({ method, path, status, error, throws, when, code }),
    /** The next machines made end this way at their first read, one each, in order. */
    endWith: (...endings) => state.endings.push(...endings),
    machine: id => state.machines.get(id),
    live: () =>
      [...state.machines.values()].filter(
        machine => !['destroying', 'destroyed'].includes(machine.state)
      )
  }
}

/** Ids remote() takes as Mason machine ids: the serial in letters, `tm-aaaaaaaaab` for 1. */
export const lettersId = (prefix, serial) =>
  `${prefix}-${[...String(serial)]
    .map(digit => 'abcdefghij'[digit])
    .join('')
    .padStart(10, 'a')}`

/**
 * A machine's ssh for the tests, in the shape of remote.mjs's `remote(id)`:
 * each call goes to `exec` as `ssh <id> <command>` or `scp <from> <to>` with
 * `<id>:` on the machine's side, so a fake exec answers for the machine.
 * fakeRemote.mjs's `fakeRemote()` records calls as `{ op, args }` instead;
 * this one stays because the suites' fake execs, written for the droplet
 * runs, script each answer by its ssh command or scp path and answer the
 * local programs (git, curl, tar, npm) the same runs call, through one `exec`.
 */
export const fakeRemoteFor = exec => id => ({
  machine: id,
  ssh: async (command, input) => await exec('ssh', [id, command], { input }),
  copyTo: async (from, to) => await exec('scp', [from, `${id}:${to}`]),
  copyBack: async (from, to) => await exec('scp', [`${id}:${from}`, to]),
  waitForSsh: async () => {}
})

/**
 * The fake served over HTTP on the loopback, at a port the OS assigns, for a
 * test that runs the runner as a child process. Answers `{ url, close }`.
 */
export async function serveFakeMason(fake) {
  const { createServer } = await import('node:http')
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    const answer = await fake.fetchFn(`http://fake${request.url}`, {
      method: request.method,
      headers: { Authorization: request.headers.authorization },
      body: body === '' ? undefined : body
    })
    const text = await answer.text()
    response.writeHead(answer.status, { 'content-type': 'application/json' })
    response.end(text)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => await new Promise(resolve => server.close(resolve))
  }
}
