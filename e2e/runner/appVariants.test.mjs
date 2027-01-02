import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  APP_VARIANTS,
  baselineCommit,
  buildOfRun,
  DEVELOP_APP,
  ICON_FIXTURE_APP,
  isVariantKind,
  NATIVE_BASELINE,
  runKeyOf,
  SIGNING_GAP,
  SIMULATOR_VARIANT,
  VARIANT_GAP,
  VARIANT_RUNS_FILE,
  variantBuild,
  variantFor,
  variantRequest,
  variantRun
} from './appVariants.mjs'
import { buildsOf, TRIGGER_GAP } from './buildRuns.mjs'

const COMMIT = 'c0ffee0123456789c0ffee0123456789c0ffee01'
const BASELINE = '036a132501ff821fc5fcfe4cf53ec92a48b965bf'
const ORIGIN = 'https://mason.test'

/**
 * Mason's runs and builds, as a fetch: `runs` by id (each `{ status, ends,
 * reason, stages, publishes }`: `status` answered until the second read,
 * then `ends`, when its `publishes` are listed), a POST makes `run-<n>`
 * with `made`'s settings, answered with no `commit_sha`, as Mason fills it in
 * later, or answers `request` and `error`.
 */
function mason({
  runs = {},
  builds = [],
  made = {},
  request = 202,
  error
} = {}) {
  const calls = []
  const listed = [...builds]
  let count = 0
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(url)
    const method = init.method ?? 'GET'
    calls.push({
      method,
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      ...(init.body == null ? {} : { body: JSON.parse(init.body) }),
      authorization: init.headers?.authorization
    })
    if (parsed.pathname === '/api/v2/runs' && method === 'GET')
      return json(
        Object.values(runs)
          .filter(run => run.status === parsed.searchParams.get('status'))
          .map(publicRun)
      )
    if (parsed.pathname === '/api/v2/runs' && method === 'POST') {
      if (request !== 202) return json(error == null ? {} : { error }, request)
      const body = JSON.parse(init.body)
      const id = `run-${(count += 1)}`
      runs[id] = {
        id,
        number: 500 + count,
        branch: body.branch,
        workflow: body.workflow,
        params: body.params,
        commit_sha: body.commit,
        requested_commit: body.commit,
        status: 'queued',
        ends: 'succeeded',
        ...made
      }
      return json({ ...publicRun(runs[id]), commit_sha: undefined }, 202)
    }
    const runId = /^\/api\/v2\/runs\/([^/]+)$/.exec(parsed.pathname)?.[1]
    if (runId != null) {
      const run = runs[runId]
      if (run == null) return json({ error: 'No such run' }, 404)
      run.reads = (run.reads ?? 0) + 1
      if (
        run.reads >= 2 &&
        run.ends != null &&
        ['queued', 'running'].includes(run.status)
      ) {
        run.status = run.ends
        for (const build of run.publishes ?? [])
          listed.push({ commit: run.commit_sha, ...build, run: run.id })
      }
      return json(publicRun(run))
    }
    if (parsed.pathname === '/api/v2/builds') {
      const asked = name => parsed.searchParams.get(name)
      // Mason filters by every field it is given; this one leaves the variant to the caller, as an older Mason might.
      return json(
        listed.filter(
          build =>
            build.app === asked('app') &&
            build.platform === asked('platform') &&
            build.run === asked('run')
        )
      )
    }
    return json({ error: 'unexpected' }, 500)
  }
  return { calls, fetchFn, runs }
}

const publicRun = ({ reads, ends, publishes, ...run }) => run

describe('the app variants', () => {
  let dir
  let said
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'app-variants-'))
    said = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const options = (fake, extra = {}) => ({
    origin: ORIGIN,
    key: 'build-key-value-24',
    keySource: 'MASON_BUILD_API_KEY',
    stateDir: join(dir, 'state'),
    fetchFn: fake.fetchFn,
    sleep: async () => {},
    say: line => said.push(line),
    pollMs: 0,
    ...extra
  })
  const checkout = () => {
    mkdirSync(join(dir, 'ts', 'e2e'), { recursive: true })
    writeFileSync(
      join(dir, 'ts', 'e2e', 'baselines.json'),
      JSON.stringify({
        [NATIVE_BASELINE]: {
          sha: BASELINE,
          reason: 'the oldest develop app a stack can point'
        }
      })
    )
    return join(dir, 'ts')
  }

  it('maps each variant kind to its app id, platform, workflow and params, and knows no other kind', () => {
    assert.deepEqual(APP_VARIANTS['teamstation-bench-ios'], {
      appId: DEVELOP_APP,
      workflow: 'build',
      params: { chatBench: 'true' },
      platform: 'ios'
    })
    assert.deepEqual(APP_VARIANTS['teamstation-bench-android'], {
      appId: DEVELOP_APP,
      workflow: 'build',
      params: { chatBench: 'true' },
      platform: 'android'
    })
    assert.deepEqual(APP_VARIANTS['button-icons-fixture-ios'], {
      appId: ICON_FIXTURE_APP,
      workflow: 'icon-fixture',
      platform: 'ios'
    })
    assert.deepEqual(APP_VARIANTS['teamstation-baseline-android'], {
      appId: DEVELOP_APP,
      workflow: 'build',
      params: { seat: 'production' },
      baseline: NATIVE_BASELINE,
      platform: 'android'
    })
    assert.deepEqual(APP_VARIANTS['teamstation-stack-ios'], {
      appId: DEVELOP_APP,
      workflow: 'build',
      stackSeat: true,
      platform: 'ios'
    })
    assert.equal(Object.keys(APP_VARIANTS).length, 8)
    assert.equal(isVariantKind('teamstation-bench-ios'), true)
    for (const kind of [
      'teamstation-ios',
      'teamstation-bench',
      undefined,
      'toString'
    ])
      assert.equal(isVariantKind(kind), false, String(kind))
    assert.throws(
      () =>
        variantRequest('teamstation-ios', { commit: COMMIT, branches: ['b'] }),
      /^Blocked: teamstation-ios is not an app variant the runner knows/
    )
  })

  it("resolves a request: the run's commit and branches, a stack kind's seat, a baseline's pin on develop", () => {
    assert.deepEqual(
      variantRequest('teamstation-bench-android', {
        commit: COMMIT,
        branches: ['paul/x']
      }),
      {
        kind: 'teamstation-bench-android',
        appId: DEVELOP_APP,
        platform: 'android',
        workflow: 'build',
        params: { chatBench: 'true' },
        commit: COMMIT,
        branches: ['paul/x']
      }
    )
    // A pool stack's host, as pool.mjs makes it: `<name>.stacks.example.test`.
    assert.deepEqual(
      variantRequest('teamstation-stack-ios', {
        commit: COMMIT,
        branches: ['paul/x'],
        stackHost: 'pool-28.stacks.example.test'
      }).params,
      { seat: 'pool-28.stacks.example.test' }
    )
    assert.throws(
      () =>
        variantRequest('teamstation-stack-ios', {
          commit: COMMIT,
          branches: ['paul/x']
        }),
      /^Blocked: teamstation-stack-ios is built for the run's stack .* and the run has no stack$/
    )
    // Never on master, whose build runs release: refused before any request; a baseline's run is develop's whatever the checkout's branch.
    for (const kind of [
      'teamstation-bench-ios',
      'button-icons-fixture-android',
      'teamstation-stack-android'
    ]) {
      assert.throws(
        () =>
          variantRequest(kind, {
            commit: COMMIT,
            branches: ['master'],
            stackHost: 'pool-28.stacks.example.test'
          }),
        new RegExp(
          `^Blocked: ${kind} is built by a Mason run of its own, and the run's branch is master, whose build runs release to TestFlight and Google Play; a variant run is never requested on master`
        )
      )
    }
    assert.deepEqual(
      variantRequest('teamstation-baseline-android', {
        commit: COMMIT,
        branches: ['master'],
        checkout: checkout()
      }).branches,
      ['develop']
    )
    const baseline = variantRequest('teamstation-baseline-ios', {
      commit: COMMIT,
      branches: ['paul/x'],
      checkout: checkout()
    })
    assert.deepEqual(
      [baseline.commit, baseline.branches, baseline.params],
      [BASELINE, ['develop'], { seat: 'production' }]
    )
    assert.equal(baselineCommit(join(dir, 'ts'), NATIVE_BASELINE), BASELINE)
    assert.throws(
      () => baselineCommit(join(dir, 'ts'), 'unknown'),
      /^Blocked: e2e\/baselines.json pins no full commit for unknown$/
    )
    writeFileSync(
      join(dir, 'ts', 'e2e', 'baselines.json'),
      JSON.stringify({ [NATIVE_BASELINE]: { sha: '036a132' } })
    )
    assert.throws(
      () => baselineCommit(join(dir, 'ts'), NATIVE_BASELINE),
      /pins no full commit/
    )
    assert.throws(
      () => baselineCommit(join(dir, 'missing'), NATIVE_BASELINE),
      /^Blocked: the baseline native-upgrade-baseline is read from e2e\/baselines.json, which the checkout has no readable copy of/
    )
  })

  it('gives an iOS simulator the simulator variant and every other device the default', () => {
    assert.equal(variantFor('ios', { kind: 'simulator' }), SIMULATOR_VARIANT)
    assert.equal(
      variantFor('ios', { kind: 'device' }, { created: true }),
      SIMULATOR_VARIANT
    )
    assert.equal(variantFor('ios', { kind: 'device' }), '')
    assert.equal(variantFor('ios', { kind: 'cloud' }), '')
    assert.equal(
      variantFor('android', { kind: 'simulator' }, { created: true }),
      ''
    )
  })

  it('requests a run with the project, branch, workflow, params and commit, follows it, remembers it, and takes its build by run', async () => {
    const fake = mason({
      made: {
        publishes: [
          {
            id: 71,
            app: DEVELOP_APP,
            platform: 'android',
            variant: '',
            version: '1.0',
            buildNumber: '26120801',
            download: '/api/v2/builds/71/download'
          }
        ]
      }
    })
    const request = variantRequest('teamstation-bench-android', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const build = await variantBuild(request, options(fake))
    assert.deepEqual(
      [build.id, build.url, build.run],
      [71, `${ORIGIN}/api/v2/builds/71/download`, 'run-1']
    )
    const post = fake.calls.find(call => call.method === 'POST')
    assert.deepEqual(post.body, {
      project: 'teamstation',
      branch: 'paul/x',
      workflow: 'build',
      params: { chatBench: 'true' },
      commit: COMMIT
    })
    assert.equal(post.authorization, 'Bearer build-key-value-24')
    const listed = fake.calls.findLast(call => call.path === '/api/v2/builds')
    assert.deepEqual(listed.query, {
      run: 'run-1',
      app: DEVELOP_APP,
      platform: 'android',
      variant: '',
      limit: '500'
    })
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'state', VARIANT_RUNS_FILE), 'utf8')),
      { [runKeyOf(request)]: 'run-1' }
    )
    assert.ok(
      said.some(line =>
        line.startsWith(
          'requested Mason run #501 (run-1) of teamstation on paul/x'
        )
      )
    )
    // The same run again, in this process: one run, never a second request.
    const requested = new Map()
    const again = mason({
      runs: {
        'run-1': {
          id: 'run-1',
          number: 501,
          status: 'succeeded',
          commit_sha: COMMIT,
          publishes: []
        }
      },
      builds: [
        {
          id: 71,
          app: DEVELOP_APP,
          platform: 'android',
          variant: '',
          run: 'run-1',
          buildNumber: '26120801'
        }
      ]
    })
    const [one, two] = await Promise.all([
      variantBuild(request, options(again, { requested })),
      variantBuild(request, options(again, { requested }))
    ])
    assert.deepEqual([one.id, two.id], [71, 71])
    assert.equal(again.calls.filter(call => call.method === 'POST').length, 0)
    assert.equal(
      again.calls.filter(call => call.path === '/api/v2/runs/run-1').length,
      1
    )
  })

  it('reuses a remembered run that published, follows one under way, and requests another for one that failed or Mason no longer has', async () => {
    const request = variantRequest('button-icons-fixture-android', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    mkdirSync(join(dir, 'state'), { recursive: true })
    const remembered = id =>
      writeFileSync(
        join(dir, 'state', VARIANT_RUNS_FILE),
        JSON.stringify({ [runKeyOf(request)]: id })
      )
    remembered('run-old')
    const ready = mason({
      runs: {
        'run-old': {
          id: 'run-old',
          number: 9,
          status: 'succeeded',
          commit_sha: COMMIT
        }
      },
      builds: [
        {
          id: 8,
          app: ICON_FIXTURE_APP,
          platform: 'android',
          variant: '',
          run: 'run-old',
          buildNumber: '3'
        }
      ]
    })
    assert.equal((await variantBuild(request, options(ready))).id, 8)
    assert.equal(ready.calls.filter(call => call.method === 'POST').length, 0)
    // With no branch to request a run on too: only a request needs one.
    assert.equal(
      (await variantBuild({ ...request, branches: [] }, options(ready))).id,
      8
    )
    assert.ok(
      said.includes(
        'reusing Mason run #9 (run-old) of teamstation at c0ffee0 for button-icons-fixture-android: succeeded'
      )
    )
    // Under way: followed to its end.
    const underWay = mason({
      runs: {
        'run-old': {
          id: 'run-old',
          number: 9,
          status: 'running',
          ends: 'unstable',
          commit_sha: COMMIT,
          publishes: [
            { id: 9, app: ICON_FIXTURE_APP, platform: 'android', variant: '' }
          ]
        }
      }
    })
    assert.equal((await variantBuild(request, options(underWay))).id, 9)
    assert.equal(
      underWay.calls.filter(call => call.method === 'POST').length,
      0
    )
    // Failed, or gone: another is requested and remembered.
    for (const runs of [
      { 'run-old': { id: 'run-old', status: 'failed', commit_sha: COMMIT } },
      {}
    ]) {
      remembered('run-old')
      const fake = mason({
        runs,
        made: {
          publishes: [
            { id: 10, app: ICON_FIXTURE_APP, platform: 'android', variant: '' }
          ]
        }
      })
      assert.equal((await variantBuild(request, options(fake))).id, 10)
      assert.equal(fake.calls.filter(call => call.method === 'POST').length, 1)
      assert.equal(
        JSON.parse(readFileSync(join(dir, 'state', VARIANT_RUNS_FILE), 'utf8'))[
          runKeyOf(request)
        ],
        'run-1'
      )
    }
    // Published, but its builds expired (Mason lists none, or each is past expiresAt): forgotten and another requested.
    for (const builds of [
      [],
      [
        {
          id: 7,
          app: ICON_FIXTURE_APP,
          platform: 'android',
          variant: '',
          run: 'run-old',
          expiresAt: '2026-01-01T00:00:00Z'
        }
      ]
    ]) {
      remembered('run-old')
      said.length = 0
      const expired = mason({
        runs: {
          'run-old': {
            id: 'run-old',
            number: 9,
            status: 'succeeded',
            commit_sha: COMMIT
          }
        },
        builds,
        made: {
          publishes: [
            { id: 14, app: ICON_FIXTURE_APP, platform: 'android', variant: '' }
          ]
        }
      })
      assert.equal(
        (
          await variantBuild(
            request,
            options(expired, {
              clock: () => Date.parse('2026-12-09T00:00:00Z')
            })
          )
        ).id,
        14
      )
      assert.equal(
        expired.calls.filter(call => call.method === 'POST').length,
        1
      )
      assert.equal(
        JSON.parse(readFileSync(join(dir, 'state', VARIANT_RUNS_FILE), 'utf8'))[
          runKeyOf(request)
        ],
        'run-1'
      )
      assert.ok(
        said.includes(
          `Mason run #9 (run-old) of teamstation at c0ffee0 for button-icons-fixture-android succeeded, and Mason lists no unexpired build of ${ICON_FIXTURE_APP} for android from it; requesting another`
        )
      )
    }
    // fresh: requested whatever is remembered.
    remembered('run-old')
    const fresh = mason({
      runs: {
        'run-old': { id: 'run-old', status: 'succeeded', commit_sha: COMMIT }
      },
      made: {
        publishes: [
          { id: 11, app: ICON_FIXTURE_APP, platform: 'android', variant: '' }
        ]
      }
    })
    assert.equal(
      (await variantBuild(request, options(fresh, { fresh: true }))).id,
      11
    )
    assert.equal(
      fresh.calls.some(call => call.path === '/api/v2/runs/run-old'),
      false
    )
    // A state file that is not an object is as none.
    writeFileSync(join(dir, 'state', VARIANT_RUNS_FILE), '[1]')
    const none = mason({
      made: {
        publishes: [
          { id: 12, app: ICON_FIXTURE_APP, platform: 'android', variant: '' }
        ]
      }
    })
    assert.equal((await variantBuild(request, options(none))).id, 12)
    // No state directory: nothing remembered, a run requested.
    const stateless = mason({
      made: {
        publishes: [
          { id: 13, app: ICON_FIXTURE_APP, platform: 'android', variant: '' }
        ]
      }
    })
    assert.equal(
      (await variantBuild(request, options(stateless, { stateDir: undefined })))
        .id,
      13
    )
  })

  it('blocks a failed run with build-variant and its reason, a signing failure with ios-signing, and a refused request by its status', async () => {
    const request = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const failed = mason({
      made: {
        ends: 'failed',
        reason: 'stage compile-android failed',
        stages: [
          {
            name: 'compile-android',
            status: 'failed',
            reason: 'gradle exited 1'
          }
        ]
      }
    })
    await assert.rejects(
      variantBuild(request, options(failed)),
      error =>
        error.name === 'Blocked' &&
        error.message.startsWith(
          `${VARIANT_GAP}: Mason run #501 (run-1) of teamstation on paul/x at c0ffee0 ended failed: stage compile-android failed`
        )
    )
    const unsigned = mason({
      made: {
        ends: 'failed',
        stages: [
          {
            name: 'archive-ios',
            status: 'failed',
            reason: 'No provisioning profile matches app.teamstation.develop'
          }
        ]
      }
    })
    await assert.rejects(
      variantBuild(request, options(unsigned)),
      error =>
        error.name === 'Blocked' &&
        error.message.startsWith(`${SIGNING_GAP}: `) &&
        error.message.includes('No provisioning profile')
    )
    const refused = mason({
      request: 400,
      error: 'Unknown parameter chatBench'
    })
    await assert.rejects(
      variantBuild(request, options(refused)),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          `${VARIANT_GAP}: Mason refused the request of a build run of teamstation for teamstation-bench-ios at c0ffee0: 400 Unknown parameter chatBench`
    )
    const forbidden = mason({ request: 403, error: 'This key may not do that' })
    await assert.rejects(
      variantBuild(request, options(forbidden)),
      error =>
        error.name === 'Blocked' &&
        error.message.startsWith(
          `${TRIGGER_GAP}: Mason refused the build key (MASON_BUILD_API_KEY)`
        )
    )
    const down = {
      fetchFn: async () =>
        Promise.reject(
          Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED'
          })
        )
    }
    await assert.rejects(
      variantBuild(request, options(down, { stateDir: undefined })),
      error =>
        error.name === 'HarnessFault' &&
        /did not answer the request of a build run/.test(error.message)
    )
    // No branch to request on, and a commit that is not full.
    await assert.rejects(
      variantRun(
        { ...request, branches: [] },
        options(failed, { stateDir: undefined })
      ),
      /^Blocked: teamstation-bench-ios is built by a Mason run requested on a branch: no branch on origin it may be requested on holds the commit/
    )
    await assert.rejects(
      variantRun(
        { ...request, branches: [], noBranch: 'fetch it' },
        options(failed, { stateDir: undefined })
      ),
      /^Blocked: teamstation-bench-ios is built by a Mason run requested on a branch: fetch it$/
    )
    // A request made by hand on master (run.mjs's fresh second build) is refused too, sending nothing.
    const onMaster = mason()
    await assert.rejects(
      variantRun(
        {
          ...request,
          workflow: 'build',
          params: { seat: 'production' },
          branches: ['master']
        },
        options(onMaster)
      ),
      /^Blocked: teamstation-bench-ios is built by a Mason run of its own, and the run's branch is master, whose build runs release/
    )
    assert.deepEqual(onMaster.calls, [])
    await assert.rejects(
      variantRun({ ...request, commit: 'c0ffee0' }, options(failed)),
      /^HarnessFault: a variant run is requested at a full commit/
    )
    // Past its wait: a harness fault, the run left queued.
    const slow = mason({ made: { ends: undefined } })
    let now = 0
    await assert.rejects(
      variantRun(
        request,
        options(slow, { clock: () => (now += 60_000), waitMs: 120_000 })
      ),
      error =>
        error.name === 'HarnessFault' &&
        /never started: .* left queued/.test(error.message)
    )
  })

  it("requests on develop when the checkout's own branch has a run of the workflow under way, and reads no runs for one branch", async () => {
    const request = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x', 'develop']
    })
    const made = {
      publishes: [{ id: 21, app: DEVELOP_APP, platform: 'ios', variant: '' }]
    }
    const other = (branch, workflow = 'build') => ({
      id: `run-${branch}`,
      number: 4,
      branch,
      workflow,
      status: 'running',
      commit_sha: BASELINE
    })
    const chosen = async (runs, asked = request) => {
      const fake = mason({ runs, made })
      await variantBuild(asked, options(fake, { stateDir: undefined }))
      return [
        fake.calls.find(call => call.method === 'POST').body.branch,
        fake.calls.filter(
          call => call.method === 'GET' && call.path === '/api/v2/runs'
        ).length
      ]
    }
    assert.deepEqual(await chosen({}), ['paul/x', 2])
    assert.deepEqual(await chosen({ a: other('paul/x') }), ['develop', 2])
    // Another workflow's run holds no build run up.
    assert.deepEqual(await chosen({ a: other('paul/x', 'tvos') }), [
      'paul/x',
      2
    ])
    assert.deepEqual(
      await chosen({ a: other('paul/x'), b: other('develop') }),
      ['paul/x', 2]
    )
    assert.ok(
      said.some(line =>
        /^a run requested on paul\/x waits behind Mason run #4 /.test(line)
      ),
      said.join('\n')
    )
    assert.deepEqual(
      await chosen(
        { a: other('paul/x') },
        { ...request, branches: ['paul/x'] }
      ),
      ['paul/x', 0]
    )
  })

  it("is a harness fault when the run it followed or remembered is at another commit than the request's", async () => {
    const request = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const built = { app: DEVELOP_APP, platform: 'ios', variant: '' }
    for (const [madeAt, at] of [
      [BASELINE, '036a132'],
      [COMMIT.slice(0, 10), 'c0ffee0']
    ]) {
      const followed = mason({
        made: { commit_sha: madeAt, publishes: [{ ...built, id: 22 }] }
      })
      const reused = mason({
        runs: {
          'run-1': { id: 'run-1', status: 'succeeded', commit_sha: madeAt }
        },
        builds: [{ ...built, id: 23, run: 'run-1' }]
      })
      // The second finds the first's run-1 remembered.
      for (const fake of [followed, reused])
        await assert.rejects(variantRun(request, options(fake)), error => {
          assert.equal(error.name, 'HarnessFault')
          assert.ok(
            error.message.endsWith(
              `was made for teamstation-bench-ios at ${at}, and the run needs c0ffee0`
            ),
            error.message
          )
          return true
        })
      assert.ok(reused.calls.every(call => call.method === 'GET'))
    }
  })

  it('takes the second platform a shared run whose build is out by its first look, reading the commit the answer to the request lacks', async () => {
    const fake = mason({
      made: {
        publishes: ['ios', 'android'].map((platform, n) => ({
          id: 24 + n,
          app: DEVELOP_APP,
          platform,
          variant: ''
        }))
      }
    })
    const shared = options(fake, { requested: new Map(), fresh: true })
    for (const platform of ['ios', 'android']) {
      const run = await variantRun(
        variantRequest(`teamstation-bench-${platform}`, {
          commit: COMMIT,
          branches: ['paul/x']
        }),
        shared
      )
      assert.equal(run.commit_sha, COMMIT, platform)
    }
    assert.equal(fake.calls.filter(call => call.method === 'POST').length, 1)
  })

  it("takes an iOS run's build once Mason lists it, without waiting for the run's Android stage", async () => {
    const request = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const stages = [
      { name: 'build/ios/archive', status: 'succeeded' },
      {
        name: 'build/android/compile',
        status: 'queued',
        reason: 'Waiting for a android machine to start'
      }
    ]
    // The device build is listed already; the simulator build follows on the run's second read; the run never ends.
    const fake = mason({
      builds: [
        {
          id: 81,
          app: DEVELOP_APP,
          platform: 'ios',
          variant: '',
          run: 'run-1',
          buildNumber: '26120802'
        }
      ],
      made: {
        status: 'running',
        ends: 'running',
        stages,
        publishes: [
          {
            id: 82,
            app: DEVELOP_APP,
            platform: 'ios',
            variant: SIMULATOR_VARIANT,
            buildNumber: '26120802'
          }
        ]
      }
    })
    const requested = new Map()
    const run = await variantRun(request, options(fake, { requested }))
    assert.deepEqual([run.id, run.status], ['run-1', 'running'])
    // Read once, for the commit Mason's answer to the request lacks, and never followed.
    assert.equal(fake.runs['run-1'].reads, 1)
    assert.ok(
      said.includes(
        `Mason run #501 (run-1) of teamstation on paul/x at c0ffee0 is still running, and has published its ios build of ${DEVELOP_APP}: taken without waiting for its other stages`
      ),
      said.join('\n')
    )
    assert.equal(
      (await variantBuild(request, options(fake, { requested }))).id,
      81
    )
    // The simulator variant is not listed yet: the run is followed until it is.
    const simulator = await variantBuild(
      request,
      options(fake, { requested, variant: SIMULATOR_VARIANT })
    )
    assert.equal(simulator.id, 82)
    assert.equal(fake.runs['run-1'].reads, 2)
    assert.equal(fake.runs['run-1'].status, 'running')
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'state', VARIANT_RUNS_FILE), 'utf8')),
      { [runKeyOf(request)]: 'run-1' }
    )
  })

  it('keeps following a running run that has not listed the build, past a failed stage of the other platform', async () => {
    const request = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const fake = mason({
      made: {
        status: 'running',
        ends: 'running',
        stages: [
          {
            name: 'build/android/compile',
            status: 'failed',
            reason: 'gradle exited 1'
          }
        ],
        publishes: [{ id: 91, app: DEVELOP_APP, platform: 'ios', variant: '' }]
      }
    })
    assert.equal((await variantBuild(request, options(fake))).id, 91)
    assert.equal(fake.runs['run-1'].reads, 2)
    assert.equal(
      fake.calls.filter(call => call.path === '/api/v2/builds').length,
      4
    )
    // Ended failed, with the build published: taken.
    const ended = mason({
      made: {
        ends: 'failed',
        reason: 'stage build/android/compile failed',
        publishes: [{ id: 92, app: DEVELOP_APP, platform: 'ios', variant: '' }]
      }
    })
    assert.equal((await variantBuild(request, options(ended))).id, 92)
    // Still running with no build past its wait: a harness fault naming the platform.
    const never = mason({ made: { status: 'running', ends: undefined } })
    let now = 0
    await assert.rejects(
      variantBuild(
        request,
        options(never, { clock: () => (now += 60_000), waitMs: 120_000 })
      ),
      error =>
        error.name === 'HarnessFault' &&
        error.message.endsWith(
          `was still running after 2 minutes with no ios build of ${DEVELOP_APP}; it is left running`
        )
    )
  })

  it("blocks at once when the needed platform's stage failed while the run goes on, naming the stage", async () => {
    const request = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const fake = mason({
      made: {
        status: 'running',
        ends: undefined,
        stages: [
          {
            name: 'build/ios/archive',
            status: 'failed',
            reason: 'xcodebuild exited 65'
          },
          { name: 'build/android/compile', status: 'queued' }
        ]
      }
    })
    await assert.rejects(
      variantBuild(request, options(fake)),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          `${VARIANT_GAP}: Mason run #501 (run-1) of teamstation on paul/x at c0ffee0 is still running, and its ios stage build/ios/archive failed: xcodebuild exited 65`
    )
    assert.equal(fake.runs['run-1'].reads ?? 0, 0)
    const cancelled = mason({
      made: {
        status: 'running',
        ends: undefined,
        stages: [{ name: 'build/ios/archive', status: 'cancelled' }]
      }
    })
    await assert.rejects(
      variantBuild(request, options(cancelled)),
      error =>
        error.message ===
        `${VARIANT_GAP}: Mason run #501 (run-1) of teamstation on paul/x at c0ffee0 is still running, and its ios stage build/ios/archive cancelled`
    )
    // buildOfRun of a run still under way meets the same.
    const run = {
      id: 'run-7',
      number: 7,
      status: 'running',
      commit_sha: COMMIT,
      stages: [{ name: 'build/ios/archive', status: 'timed_out' }]
    }
    const listed = mason({ runs: { 'run-7': run } })
    await assert.rejects(
      buildOfRun(run, {
        ...options(listed),
        appId: DEVELOP_APP,
        platform: 'ios'
      }),
      error =>
        error.message.endsWith('its ios stage build/ios/archive timed_out')
    )
  })

  it('takes the default build for a physical iPhone and the simulator build for a simulator from one iOS run, and blocks a variant the run lacks', async () => {
    const run = {
      id: 'run-7',
      number: 7,
      status: 'succeeded',
      commit_sha: COMMIT
    }
    const builds = [
      {
        id: 81,
        app: DEVELOP_APP,
        platform: 'ios',
        variant: '',
        run: 'run-7',
        buildNumber: '26120802'
      },
      {
        id: 82,
        app: DEVELOP_APP,
        platform: 'ios',
        variant: SIMULATOR_VARIANT,
        run: 'run-7',
        buildNumber: '26120802'
      },
      {
        id: 83,
        app: DEVELOP_APP,
        platform: 'ios',
        variant: '',
        run: 'run-other'
      }
    ]
    const fake = mason({ runs: { 'run-7': run }, builds })
    const base = { ...options(fake), appId: DEVELOP_APP, platform: 'ios' }
    assert.equal(
      (
        await buildOfRun(run, {
          ...base,
          variant: variantFor('ios', { kind: 'device' })
        })
      ).id,
      81
    )
    assert.equal(
      (
        await buildOfRun(run, {
          ...base,
          variant: variantFor('ios', { kind: 'simulator' })
        })
      ).id,
      82
    )
    assert.deepEqual(fake.calls.at(-1).query, {
      run: 'run-7',
      app: DEVELOP_APP,
      platform: 'ios',
      variant: SIMULATOR_VARIANT,
      limit: '500'
    })
    const onlyDevice = mason({ runs: { 'run-7': run }, builds: [builds[0]] })
    await assert.rejects(
      buildOfRun(run, {
        ...base,
        fetchFn: onlyDevice.fetchFn,
        variant: SIMULATOR_VARIANT
      }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          `${VARIANT_GAP}: Mason run #7 (run-7) of teamstation at c0ffee0 ended succeeded and published no simulator build of ${DEVELOP_APP} for ios (only default)`
    )
    const onlySimulator = mason({ runs: { 'run-7': run }, builds: [builds[1]] })
    await assert.rejects(
      buildOfRun(run, { ...base, fetchFn: onlySimulator.fetchFn }),
      error =>
        error.message.endsWith(
          'published no default build of app.teamstation.develop for ios (only simulator)'
        )
    )
    const none = mason({ runs: { 'run-7': run } })
    await assert.rejects(
      buildOfRun(run, { ...base, fetchFn: none.fetchFn }),
      error =>
        error.message.endsWith(
          'published no default build of app.teamstation.develop for ios'
        )
    )
  })

  it("never maps a cancelled run, or an Android stage's name, to ios-signing; an iOS stage's signing reason still is", async () => {
    const stages = [
      { name: 'build/ios/archive', status: 'cancelled' },
      {
        name: 'build/android/sign',
        status: 'cancelled',
        reason: 'waiting for the android-signing node'
      }
    ]
    for (const kind of ['teamstation-bench-android', 'teamstation-bench-ios']) {
      const fake = mason({
        made: { status: 'cancelled', reason: 'cancelled by Paul', stages }
      })
      await assert.rejects(
        variantBuild(
          variantRequest(kind, { commit: COMMIT, branches: ['paul/x'] }),
          options(fake)
        ),
        error =>
          error.name === 'Blocked' &&
          error.message.startsWith(
            `${VARIANT_GAP}: Mason run #501 (run-1) of teamstation on paul/x at c0ffee0 ended cancelled: cancelled by Paul; stage build/ios/archive cancelled; stage build/android/sign cancelled`
          ),
        kind
      )
    }
    // Failed, not cancelled: the Android stage's name and its reason never make an iOS row's gap signing, nor a run reason naming the stage.
    const failed = mason({
      made: {
        ends: 'failed',
        reason: 'stage build/android/sign failed',
        stages: [
          {
            name: 'build/ios/archive',
            status: 'failed',
            reason: 'xcodebuild exited 65'
          },
          {
            name: 'build/android/sign',
            status: 'failed',
            reason: 'apksigner: no signing key'
          }
        ]
      }
    })
    await assert.rejects(
      variantBuild(
        variantRequest('teamstation-bench-ios', {
          commit: COMMIT,
          branches: ['paul/x']
        }),
        options(failed)
      ),
      error => error.message.startsWith(`${VARIANT_GAP}: `)
    )
    // An Android row is never ios-signing, whatever its own stage says.
    const android = mason({
      made: {
        status: 'running',
        ends: undefined,
        stages: [
          {
            name: 'build/android/sign',
            status: 'failed',
            reason: 'apksigner: no signing key'
          }
        ]
      }
    })
    await assert.rejects(
      variantBuild(
        variantRequest('teamstation-bench-android', {
          commit: COMMIT,
          branches: ['paul/x']
        }),
        options(android)
      ),
      error =>
        error.message ===
        `${VARIANT_GAP}: Mason run #501 (run-1) of teamstation on paul/x at c0ffee0 is still running, and its android stage build/android/sign failed: apksigner: no signing key`
    )
    // The iOS stage's own reason names signing: ios-signing, while the run goes on and once it has ended.
    const ios = mason({
      made: {
        status: 'running',
        ends: undefined,
        stages: [
          {
            name: 'build/ios/archive',
            status: 'failed',
            reason: 'Code signing failed: no certificate'
          }
        ]
      }
    })
    await assert.rejects(
      variantBuild(
        variantRequest('teamstation-bench-ios', {
          commit: COMMIT,
          branches: ['paul/x']
        }),
        options(ios)
      ),
      error =>
        error.message.startsWith(`${SIGNING_GAP}: `) &&
        error.message.endsWith(
          'its ios stage build/ios/archive failed: Code signing failed: no certificate'
        )
    )
    const iosEnded = mason({
      made: {
        ends: 'failed',
        stages: [
          {
            name: 'build/ios/archive',
            status: 'failed',
            reason: 'Code signing failed'
          },
          { name: 'build/android/compile', status: 'cancelled' }
        ]
      }
    })
    await assert.rejects(
      variantBuild(
        variantRequest('teamstation-bench-ios', {
          commit: COMMIT,
          branches: ['paul/x']
        }),
        options(iosEnded)
      ),
      error => error.message.startsWith(`${SIGNING_GAP}: `)
    )
  })

  it("gives a variant's -ios and -android kinds each its own platform's build from one run, neither waiting for the other's", async () => {
    const ios = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const android = variantRequest('teamstation-bench-android', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    // The run never ends; its iOS build is listed, its Android build never is.
    const fake = mason({
      builds: [
        {
          id: 81,
          app: DEVELOP_APP,
          platform: 'ios',
          variant: '',
          run: 'run-1',
          buildNumber: '5'
        }
      ],
      made: { status: 'running', ends: undefined }
    })
    const requested = new Map()
    let now = 0
    const extra = { requested, clock: () => (now += 60_000), waitMs: 600_000 }
    // The Android kind asks first: its wait is its own.
    const androidBuild = variantBuild(android, options(fake, extra))
    const iosBuild = await variantBuild(ios, options(fake, extra))
    assert.equal(iosBuild.id, 81)
    await assert.rejects(
      androidBuild,
      error =>
        error.name === 'HarnessFault' &&
        error.message.endsWith(
          `with no android build of ${DEVELOP_APP}; it is left running`
        )
    )
    assert.equal(fake.calls.filter(call => call.method === 'POST').length, 1)
    // Both followed the one run, each its own platform's builds.
    const platforms = new Set(
      fake.calls
        .filter(call => call.path === '/api/v2/builds')
        .map(call => `${call.query.run} ${call.query.platform}`)
    )
    assert.deepEqual([...platforms].sort(), ['run-1 android', 'run-1 ios'])
    // Both platforms listed: each kind takes its own.
    const both = mason({
      made: {
        status: 'running',
        ends: 'running',
        publishes: [
          { id: 83, app: DEVELOP_APP, platform: 'android', variant: '' }
        ]
      },
      builds: [
        { id: 84, app: DEVELOP_APP, platform: 'ios', variant: '', run: 'run-1' }
      ]
    })
    const shared = new Map()
    const [a, i] = await Promise.all([
      variantBuild(android, options(both, { requested: shared })),
      variantBuild(ios, options(both, { requested: shared }))
    ])
    assert.deepEqual(
      [a.id, a.platform, i.id, i.platform],
      [83, 'android', 84, 'ios']
    )
    assert.equal(both.calls.filter(call => call.method === 'POST').length, 1)
  })

  it('reuses a remembered run that ended cancelled or failed while Mason lists its build, and replaces it only for a platform it has none of', async () => {
    const ios = variantRequest('teamstation-bench-ios', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    const android = variantRequest('teamstation-bench-android', {
      commit: COMMIT,
      branches: ['paul/x']
    })
    mkdirSync(join(dir, 'state'), { recursive: true })
    const remembered = id =>
      writeFileSync(
        join(dir, 'state', VARIANT_RUNS_FILE),
        JSON.stringify({ [runKeyOf(ios)]: id })
      )
    for (const status of ['cancelled', 'failed']) {
      remembered('run-old')
      said.length = 0
      const fake = mason({
        runs: {
          'run-old': { id: 'run-old', number: 9, status, commit_sha: COMMIT }
        },
        builds: [
          {
            id: 8,
            app: DEVELOP_APP,
            platform: 'ios',
            variant: '',
            run: 'run-old'
          }
        ]
      })
      assert.equal((await variantBuild(ios, options(fake))).id, 8)
      assert.equal(
        fake.calls.filter(call => call.method === 'POST').length,
        0,
        status
      )
      assert.ok(
        said.includes(
          `reusing Mason run #9 (run-old) of teamstation at c0ffee0 for teamstation-bench-ios: ${status}`
        ),
        said.join('\n')
      )
    }
    // The lane cancelled it once its iOS build was taken: the Android kind gets a new run, the iOS kind keeps the old one's build.
    remembered('run-old')
    said.length = 0
    const fake = mason({
      runs: {
        'run-old': {
          id: 'run-old',
          number: 9,
          status: 'cancelled',
          commit_sha: COMMIT
        }
      },
      builds: [
        {
          id: 8,
          app: DEVELOP_APP,
          platform: 'ios',
          variant: '',
          run: 'run-old'
        }
      ],
      made: {
        publishes: [
          { id: 15, app: DEVELOP_APP, platform: 'android', variant: '' }
        ]
      }
    })
    const requested = new Map()
    assert.equal((await variantBuild(ios, options(fake, { requested }))).id, 8)
    assert.equal(
      (await variantBuild(android, options(fake, { requested }))).id,
      15
    )
    assert.equal(fake.calls.filter(call => call.method === 'POST').length, 1)
    assert.equal(
      JSON.parse(readFileSync(join(dir, 'state', VARIANT_RUNS_FILE), 'utf8'))[
        runKeyOf(ios)
      ],
      'run-1'
    )
    assert.ok(
      said.includes(
        `Mason run #9 (run-old) of teamstation at c0ffee0 for teamstation-bench-android cancelled, and Mason lists no unexpired build of ${DEVELOP_APP} for android from it; requesting another`
      ),
      said.join('\n')
    )
  })

  it("leaves variant kinds out of a sweep's builds: each run requests its own", () => {
    const items = [
      {
        apps: ['teamstation-bench-android'],
        roles: [{ needs: ['android-phone'] }]
      },
      { apps: ['teamstation-android'], roles: [{ needs: ['android-phone'] }] }
    ]
    assert.deepEqual(
      buildsOf(items, {
        'teamstation-bench-android': DEVELOP_APP,
        'teamstation-android': DEVELOP_APP
      }),
      [{ appId: DEVELOP_APP, platform: 'android' }]
    )
    assert.deepEqual(
      buildsOf([items[0]], { 'teamstation-bench-android': DEVELOP_APP }),
      []
    )
  })
})
