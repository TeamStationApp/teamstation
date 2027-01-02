import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { RELEASE_BRANCH } from './buildRefs.mjs'
import {
  branchFor,
  BUILD_SEAT,
  BUILD_WORKFLOW,
  buildSlot,
  buildsOf,
  endReason,
  obtainBuild,
  obtainOnce,
  TRIGGER_GAP,
  TV_WORKFLOW,
  workflowFor
} from './buildRuns.mjs'
import { fakeMason } from './test/fakes.mjs'

const AT = 'beef000123456789beef000123456789beef0001'
const OTHER = 'c0ffee0123456789c0ffee0123456789c0ffee01'
const BUILD = {
  id: 41,
  app: 'app.x',
  branch: 'paul/x',
  platform: 'ios',
  version: '1.2',
  buildNumber: '7',
  commit: AT,
  download: '/api/v2/builds/41/download'
}
const PUBLISHED = [{ ...BUILD, id: 50, download: undefined, commit: undefined }]

/** A lookup of app.x for ios at AT on paul/x, on `mason`, saying into `said`. */
const lookupOf = (mason, said = [], extra = {}) => ({
  origin: 'https://m/',
  key: 'build-key',
  appId: 'app.x',
  platform: 'ios',
  refs: ['paul/x'],
  commit: AT,
  fetchFn: mason.fetchFn,
  say: line => said.push(line),
  sleep: async () => {},
  ...extra
})
const follow = {
  branches: ['paul/x'],
  keySource: 'MASON_BUILD_API_KEY',
  pollMs: 0
}
const posts = mason => mason.calls.filter(call => call.method === 'POST')

describe('obtainBuild', () => {
  it('downloads a build that exists, requesting none', async () => {
    const mason = fakeMason([BUILD], { runs: {} })
    const build = await obtainBuild(lookupOf(mason), follow)
    assert.equal(build.url, 'https://m/api/v2/builds/41/download')
    assert.deepEqual(posts(mason), [])
  })

  it('requests a missing build with the seat as a string, follows the run, and hands back its build at the commit', async () => {
    const mason = fakeMason([], { runs: { publishes: PUBLISHED } })
    const said = []
    const build = await obtainBuild(lookupOf(mason, said), follow)
    assert.equal(build.url, 'https://m/api/v2/builds/50/download')
    assert.deepEqual(posts(mason)[0].body, {
      project: 'teamstation',
      workflow: 'build',
      branch: 'paul/x',
      commit: AT,
      params: { seat: 'production' }
    })
    assert.equal(typeof BUILD_SEAT, 'string')
    assert.ok(
      mason.calls.every(call => call.authorization === 'Bearer build-key')
    )
    const runBuilds = new URL(mason.calls.at(-1).url).searchParams
    assert.deepEqual(
      [runBuilds.get('run'), runBuilds.get('variant')],
      ['run-1', '']
    )
    assert.deepEqual(said.slice(-5), [
      'requested Mason run #401 (run-1) of teamstation on paul/x at beef000 (seat production) with MASON_BUILD_API_KEY',
      'Mason run #401 (run-1) of teamstation on paul/x at beef000: queued',
      'Mason run #401 (run-1) of teamstation on paul/x at beef000: running',
      'Mason run #401 (run-1) of teamstation on paul/x at beef000: succeeded',
      'Mason build 50 of app.x (ios) from Mason run #401 (run-1) of teamstation on paul/x at beef000: 1.2 (7)'
    ])
  })

  it('requests one run per commit for every role, both asking at once, on the branch', async () => {
    const mason = fakeMason([], {
      runs: {
        publishes: [
          ...PUBLISHED,
          { ...PUBLISHED[0], id: 51, platform: 'android' }
        ]
      }
    })
    const requested = new Map()
    const options = { ...follow, requested }
    const [ios, android] = await Promise.all([
      obtainBuild(lookupOf(mason), options),
      obtainBuild(lookupOf(mason, [], { platform: 'android' }), options)
    ])
    assert.deepEqual([ios.id, android.id], [50, 51])
    assert.equal(posts(mason).length, 1)
    assert.equal(posts(mason)[0].body.branch, 'paul/x')
  })

  it("requests a missing tvOS build from the tvos workflow, which alone publishes the TV app, beside the phone's build run", async () => {
    const TV = { ...PUBLISHED[0], id: 52, app: 'app.tv', platform: 'tvos' }
    const mason = fakeMason([], { runs: { publishes: [...PUBLISHED, TV] } })
    const requested = new Map()
    const options = { ...follow, requested }
    const said = []
    const [ios, tv] = await Promise.all([
      obtainBuild(lookupOf(mason), options),
      obtainBuild(
        lookupOf(mason, said, { appId: 'app.tv', platform: 'tvos' }),
        options
      )
    ])
    assert.deepEqual([ios.id, tv.id], [50, 52])
    assert.deepEqual(
      posts(mason).map(post => post.body),
      ['build', 'tvos'].map(workflow => ({
        project: 'teamstation',
        workflow,
        branch: 'paul/x',
        commit: AT,
        params: { seat: 'production' }
      }))
    )
    assert.deepEqual([...requested.keys()], [`${AT}|build`, `${AT}|tvos`])
    assert.equal(workflowFor('tvos'), TV_WORKFLOW)
    assert.deepEqual(['ios', 'android'].map(workflowFor), [
      BUILD_WORKFLOW,
      BUILD_WORKFLOW
    ])
    assert.ok(
      said.includes(
        'requested Mason run #402 (run-2) of teamstation tvos on paul/x at beef000 (seat production) with MASON_BUILD_API_KEY'
      ),
      said.join('\n')
    )
    // A tvos run under way at the commit is followed, never a build run: no request is sent.
    const underWay = [
      {
        id: 'run-7',
        number: 7,
        workflow: 'build',
        status: 'running',
        commit_sha: AT
      },
      {
        id: 'run-9',
        number: 9,
        workflow: 'tvos',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT,
        params: { seat: 'production' }
      }
    ]
    const following = fakeMason([], { runs: { underWay, publishes: [TV] } })
    const seen = []
    assert.equal(
      (
        await obtainBuild(
          lookupOf(following, seen, { appId: 'app.tv', platform: 'tvos' }),
          follow
        )
      ).id,
      52
    )
    assert.deepEqual(posts(following), [])
    assert.equal(
      new URL(
        following.calls.find(call => call.url.includes('/runs?')).url
      ).searchParams.get('workflow'),
      'tvos'
    )
    assert.ok(
      seen.includes(
        'following Mason run #9 (run-9) of teamstation tvos on paul/x at beef000, under way already'
      ),
      seen.join('\n')
    )
  })

  it('never requests a run without a branch: a commit no branch holds is Blocked naming --build-ref', async () => {
    const mason = fakeMason([], { runs: { publishes: PUBLISHED } })
    await assert.rejects(
      obtainBuild(lookupOf(mason, [], { refs: [AT] }), {
        ...follow,
        branches: []
      }),
      error =>
        error.name === 'Blocked' &&
        /requested only on a branch/.test(error.message) &&
        error.message.includes('--build-ref <branch>')
    )
    assert.deepEqual(posts(mason), [])
    // Every branch's builds fill Mason's answer, as they do: the fault names it too.
    const full = Array.from({ length: 500 }, (_, id) => ({
      ...BUILD,
      id,
      commit: OTHER
    }))
    const crowded = fakeMason(full, { runs: { publishes: PUBLISHED } })
    await assert.rejects(
      obtainBuild(lookupOf(crowded, [], { refs: [AT] }), {
        ...follow,
        branches: []
      }),
      error =>
        error.name === 'HarnessFault' &&
        error.message.includes('--build-ref <branch>')
    )
    assert.deepEqual(posts(crowded), [])
    // A build Mason has at the commit is still found on a commit ref: only a request needs the branch.
    const found = fakeMason([BUILD], { runs: {} })
    assert.equal(
      (
        await obtainBuild(lookupOf(found, [], { refs: [AT] }), {
          ...follow,
          branches: []
        })
      ).id,
      41
    )
  })

  it('never requests a run on master, whose release stages would upload to TestFlight or Google Play, and still follows one under way there', async () => {
    assert.equal(RELEASE_BRANCH, 'master')
    for (const [appId, platform, workflow] of [
      ['app.tv', 'tvos', 'tvos'],
      ['app.x', 'ios', 'build']
    ]) {
      const mason = fakeMason([], {
        runs: { publishes: [{ ...PUBLISHED[0], app: appId, platform }] }
      })
      const requested = new Map()
      await assert.rejects(
        obtainBuild(
          lookupOf(mason, [], { appId, platform, refs: ['master'] }),
          { ...follow, branches: ['master'], requested }
        ),
        error =>
          error.name === 'Blocked' &&
          error.message.includes(`no ${workflow} run under way there`) &&
          error.message.includes('never requested on master') &&
          error.message.includes('TestFlight')
      )
      assert.deepEqual(posts(mason), [], platform)
    }
    // A tvos run someone requested on master is followed: the runner sends nothing.
    const TV = { ...PUBLISHED[0], id: 52, app: 'app.tv', platform: 'tvos' }
    const underWay = [
      {
        id: 'run-9',
        number: 9,
        workflow: 'tvos',
        branch: 'master',
        status: 'running',
        commit_sha: AT,
        params: { seat: 'production' }
      }
    ]
    const following = fakeMason([], { runs: { underWay, publishes: [TV] } })
    assert.equal(
      (
        await obtainBuild(
          lookupOf(following, [], {
            appId: 'app.tv',
            platform: 'tvos',
            refs: ['master']
          }),
          { ...follow, branches: ['master'] }
        )
      ).id,
      52
    )
    assert.deepEqual(posts(following), [])
  })

  it('follows a build run already under way at the commit instead of requesting another', async () => {
    const underWay = [
      {
        id: 'run-9',
        number: 9,
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT,
        params: { seat: 'production' }
      },
      { id: 'run-8', status: 'running', commit_sha: OTHER, params: {} }
    ]
    const mason = fakeMason([], { runs: { underWay, publishes: PUBLISHED } })
    const said = []
    const build = await obtainBuild(lookupOf(mason, said), follow)
    assert.equal(build.id, 50)
    assert.deepEqual(posts(mason), [])
    assert.ok(
      said.includes(
        'following Mason run #9 (run-9) of teamstation on paul/x at beef000, under way already'
      ),
      said.join('\n')
    )
  })

  it("never follows a variant's run under way at the commit (chatBench, holdInputStrip, a stack's seat) or one listed with no params: it requests an ordinary run", async () => {
    const underWay = [
      {
        id: 'run-7',
        number: 7,
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT,
        params: { chatBench: 'true' }
      },
      {
        id: 'run-6',
        number: 6,
        workflow: 'build',
        branch: 'paul/x',
        status: 'queued',
        commit_sha: AT,
        params: { seat: 'stack.example.test' }
      },
      {
        id: 'run-5',
        number: 5,
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT
      },
      {
        id: 'run-4',
        number: 4,
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT,
        params: { seat: 'production', holdInputStrip: true }
      }
    ]
    const mason = fakeMason([], { runs: { underWay, publishes: PUBLISHED } })
    const said = []
    const build = await obtainBuild(lookupOf(mason, said), follow)
    assert.equal(build.id, 50)
    assert.deepEqual(
      posts(mason).map(post => post.body.params),
      [{ seat: 'production' }]
    )
    assert.ok(
      !said.some(line => line.includes('under way already')),
      said.join('\n')
    )
    const runBuilds = new URL(mason.calls.at(-1).url).searchParams
    assert.equal(runBuilds.get('run'), 'run-1')
  })

  it('requests a run when the key may not list runs, saying so', async () => {
    const mason = fakeMason([], {
      runs: { listStatus: 403, publishes: PUBLISHED }
    })
    const said = []
    assert.equal((await obtainBuild(lookupOf(mason, said), follow)).id, 50)
    assert.ok(
      said.includes(
        'Mason answered 403 to the runs of teamstation: no; requesting a run without looking for one under way'
      ),
      said.join('\n')
    )
  })

  it(`is Blocked ${TRIGGER_GAP} on a 403, naming the key's variable, and tries no other key`, async () => {
    const mason = fakeMason([], {
      runs: { request: 403, error: 'This key may not request runs' }
    })
    await assert.rejects(obtainBuild(lookupOf(mason), follow), {
      name: 'Blocked',
      message: `${TRIGGER_GAP}: Mason refused the build key (MASON_BUILD_API_KEY) the request of a teamstation build at beef000 (403 This key may not request runs); the key needs the run-request permission on project teamstation, and no other key is used`
    })
    assert.equal(posts(mason).length, 1)
    assert.ok(
      mason.calls.every(call => call.authorization === 'Bearer build-key')
    )
    // A 403 with no JSON body still names the gap.
    const bare = async (url, init = {}) =>
      init.method === 'POST'
        ? new Response('nope', { status: 403 })
        : await mason.fetchFn(url, init)
    await assert.rejects(obtainBuild(lookupOf({ fetchFn: bare }), follow), {
      name: 'Blocked',
      message: /^mason-gap:build-trigger-key: .*\(403\);/
    })
  })

  it("is Blocked with Mason's error for any other refusal, and a harness fault when the request gets no answer", async () => {
    const mason = fakeMason([], {
      runs: { request: 400, error: 'Parameter seat is not declared' }
    })
    await assert.rejects(obtainBuild(lookupOf(mason), follow), {
      name: 'Blocked',
      message:
        'Mason refused the request of a teamstation build of paul/x at beef000: 400 Parameter seat is not declared'
    })
    const silent = async (url, init = {}) => {
      if (init.method === 'POST') throw new TypeError('fetch failed')
      return await fakeMason([], { runs: {} }).fetchFn(url, init)
    }
    await assert.rejects(obtainBuild(lookupOf({ fetchFn: silent }), follow), {
      name: 'HarnessFault',
      message:
        'Mason did not answer the request of a teamstation build at beef000: fetch failed'
    })
  })

  it("is Blocked with Mason's reason when the run fails, and when it publishes no build of the app", async () => {
    const failed = fakeMason([], {
      runs: {
        ends: 'failed',
        stages: [
          { name: 'compile', status: 'failed' },
          { name: 'archive', status: 'succeeded' }
        ]
      }
    })
    await assert.rejects(obtainBuild(lookupOf(failed), follow), {
      name: 'Blocked',
      message:
        'Mason run #401 (run-1) of teamstation on paul/x at beef000 ended failed: stage compile failed'
    })
    const empty = fakeMason([], {
      runs: { publishes: [{ ...PUBLISHED[0], platform: 'android' }] }
    })
    await assert.rejects(obtainBuild(lookupOf(empty), follow), {
      name: 'Blocked',
      message:
        'Mason run #401 (run-1) of teamstation on paul/x at beef000 ended succeeded and published no build of app.x for ios'
    })
  })

  it('is a harness fault when the run publishes at another commit, outlasts the wait, or the commit is not full', async () => {
    const elsewhere = fakeMason([], {
      runs: { publishes: [{ ...PUBLISHED[0], commit: OTHER }] }
    })
    await assert.rejects(obtainBuild(lookupOf(elsewhere), follow), {
      name: 'HarnessFault',
      message:
        'Mason run #401 (run-1) of teamstation on paul/x at beef000 published build 50 of app.x at c0ffee0, and the run needs beef000'
    })
    const slow = fakeMason([], { runs: {} })
    await assert.rejects(
      obtainBuild(lookupOf(slow), { ...follow, waitMs: 0 }),
      {
        name: 'HarnessFault',
        message:
          'Mason run #401 (run-1) of teamstation on paul/x at beef000 never started: it was still queued after 0 minutes, and another run of its branch may hold it; it is left queued'
      }
    )
    await assert.rejects(
      obtainBuild(lookupOf(fakeMason([]), [], { commit: 'beef000' }), follow),
      {
        name: 'HarnessFault',
        message:
          'a build is requested at a full commit, and the run needs beef000'
      }
    )
  })

  it('rethrows a lookup that failed for another reason, and rides out a gateway while following, until the network fails for good', async () => {
    const refusing = async () => new Response('{}', { status: 401 })
    await assert.rejects(
      obtainBuild(lookupOf({ fetchFn: refusing }), follow),
      /Mason answered 401/
    )
    const mason = fakeMason([], { runs: { publishes: PUBLISHED } })
    let gateway = 1
    const flaky = async (url, init = {}) =>
      /\/runs\/run-1$/.test(new URL(url).pathname) && gateway-- > 0
        ? new Response('{"error":"down"}', { status: 503 })
        : await mason.fetchFn(url, init)
    const said = []
    assert.equal(
      (await obtainBuild(lookupOf({ fetchFn: flaky }, said), follow)).id,
      50
    )
    assert.ok(
      said.some(line =>
        /^Mason run #401 .* failed \(Mason answered 503\); retry 1 of 3/.test(
          line
        )
      ),
      said.join('\n')
    )
    const fresh = fakeMason([], { runs: {} })
    const down = async (url, init = {}) => {
      if (/\/runs\/run-1$/.test(new URL(url).pathname))
        throw new TypeError('fetch failed')
      return await fresh.fetchFn(url, init)
    }
    await assert.rejects(obtainBuild(lookupOf({ fetchFn: down }), follow), {
      name: 'HarnessFault',
      message:
        /^Mason did not answer Mason run #401 \(run-1\) of teamstation on paul\/x at beef000, 4 tries: fetch failed/
    })
  })

  it("takes the run's build once Mason lists it, while the run is still running (its Android stage never started)", async () => {
    const underWay = [
      {
        id: 'run-9',
        number: 9,
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT,
        params: { seat: 'production' },
        stages: [
          { name: 'build/ios/archive', status: 'succeeded' },
          { name: 'build/android/compile', status: 'queued' }
        ]
      }
    ]
    const mason = fakeMason([], { runs: { underWay } })
    // Listed by run only: the lookup by app and commit has not caught up with it.
    const byRun = async (url, init = {}) =>
      new URL(url).searchParams.get('run') === 'run-9'
        ? new Response(
            JSON.stringify([{ ...PUBLISHED[0], commit: AT, run: 'run-9' }]),
            { status: 200 }
          )
        : await mason.fetchFn(url, init)
    const said = []
    const build = await obtainBuild(lookupOf({ fetchFn: byRun }, said), follow)
    assert.equal(build.id, 50)
    assert.equal(build.url, 'https://m/api/v2/builds/50/download')
    assert.ok(
      !mason.calls.some(call =>
        /\/runs\/run-9$/.test(new URL(call.url).pathname)
      ),
      'the run is never polled once its build is listed'
    )
    assert.ok(
      said.includes(
        'Mason run #9 (run-9) of teamstation on paul/x at beef000 is still running, and has published its ios build of app.x: taken without waiting for its other stages'
      ),
      said.join('\n')
    )
  })

  it('keeps following a running run that has not listed the build, past a failed stage of the other platform', async () => {
    const underWay = [
      {
        id: 'run-9',
        number: 9,
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT,
        params: { seat: 'production' }
      }
    ]
    // Failed once the run is followed: one that has failed already is not chosen.
    const stages = [{ name: 'build/android/compile', status: 'failed' }]
    let reads = 0
    const mason = fakeMason([], { runs: { underWay } })
    const running = async (url, init = {}) => {
      if (/\/runs\/run-9$/.test(new URL(url).pathname)) {
        reads += 1
        return Response.json({ ...underWay[0], stages })
      }
      return await mason.fetchFn(url, init)
    }
    await assert.rejects(
      obtainBuild(lookupOf({ fetchFn: running }), {
        ...follow,
        clock: () => (reads >= 3 ? 1 : 0),
        waitMs: 1
      }),
      {
        name: 'HarnessFault',
        message:
          'Mason run #9 (run-9) of teamstation on paul/x at beef000 was still running after 0 minutes with no ios build of app.x; it is left running'
      }
    )
    assert.equal(reads, 3)
    assert.deepEqual(posts(mason), [])
  })

  it("blocks at once when the platform's stage failed, was cancelled or timed out while the run goes on, naming the stage", async () => {
    for (const status of ['failed', 'cancelled', 'timed_out']) {
      const underWay = [
        {
          id: 'run-9',
          number: 9,
          workflow: 'build',
          branch: 'paul/x',
          status: 'running',
          commit_sha: AT,
          params: { seat: 'production' }
        }
      ]
      const stages = [
        {
          name: 'build/ios/archive',
          status,
          reason: 'xcodebuild exited 65'
        },
        { name: 'build/android/compile', status: 'queued' }
      ]
      let reads = 0
      const mason = fakeMason([], { runs: { underWay } })
      const fetchFn = async (url, init = {}) => {
        if (!/\/runs\/run-9$/.test(new URL(url).pathname))
          return await mason.fetchFn(url, init)
        reads += 1
        return Response.json({ ...underWay[0], stages })
      }
      await assert.rejects(obtainBuild(lookupOf({ fetchFn }), follow), {
        name: 'Blocked',
        message: `Mason run #9 (run-9) of teamstation on paul/x at beef000 is still running, and its ios stage build/ios/archive ${status}: xcodebuild exited 65`
      })
      assert.equal(reads, 1, status)
      assert.deepEqual(posts(mason), [])
    }
  })

  it("blocks a run it requested that was cancelled with Mason's reason alone, never a signing gap, for either platform", async () => {
    for (const platform of ['android', 'ios']) {
      const mason = fakeMason([], {
        runs: {
          ends: 'cancelled',
          reason: 'cancelled by Paul',
          stages: [{ name: 'build/android/sign', status: 'cancelled' }]
        }
      })
      await assert.rejects(
        obtainBuild(lookupOf(mason, [], { platform }), follow),
        {
          name: 'Blocked',
          message:
            'Mason run #401 (run-1) of teamstation on paul/x at beef000 ended cancelled: cancelled by Paul; stage build/android/sign cancelled'
        }
      )
    }
  })

  it("gives the iOS and Android roles of one run each its own platform's build, neither waiting for the other's", async () => {
    const underWay = [
      {
        id: 'run-9',
        number: 9,
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: AT,
        params: { seat: 'production' },
        stages: [{ name: 'build/android/compile', status: 'queued' }]
      }
    ]
    const mason = fakeMason([], { runs: { underWay } })
    // The iOS build is listed by run; the Android one never is, and the run never ends.
    const byRun = async (url, init = {}) => {
      const query = new URL(url).searchParams
      if (query.get('run') === 'run-9')
        return new Response(
          JSON.stringify(
            query.get('platform') === 'ios'
              ? [{ ...PUBLISHED[0], commit: AT, run: 'run-9' }]
              : []
          ),
          { status: 200 }
        )
      if (/\/runs\/run-9$/.test(new URL(url).pathname))
        return new Response(JSON.stringify(underWay[0]), { status: 200 })
      return await mason.fetchFn(url, init)
    }
    const requested = new Map()
    let now = 0
    const options = {
      ...follow,
      requested,
      clock: () => (now += 60_000),
      waitMs: 600_000
    }
    const android = obtainBuild(
      lookupOf({ fetchFn: byRun }, [], { platform: 'android' }),
      options
    )
    assert.equal(
      (await obtainBuild(lookupOf({ fetchFn: byRun }), options)).id,
      50
    )
    await assert.rejects(android, {
      name: 'HarnessFault',
      message: /with no android build of app\.x; it is left running$/
    })
    assert.deepEqual(posts(mason), [])
  })

  it('takes a build Mason still lists from a run that ended cancelled, requesting none', async () => {
    const cancelled = {
      id: 'run-c',
      number: 3,
      workflow: 'build',
      branch: 'paul/x',
      status: 'cancelled',
      commit_sha: AT,
      params: { seat: 'production' }
    }
    const mason = fakeMason([{ ...BUILD, run: 'run-c' }], {
      runs: { underWay: [cancelled] }
    })
    assert.equal((await obtainBuild(lookupOf(mason), follow)).id, 41)
    assert.deepEqual(posts(mason), [])
  })

  it('names why a run ended: its reason, its description, the stages that did not succeed, else none', () => {
    assert.equal(
      endReason({
        reason: 'cancelled by Paul',
        description: 'build',
        stages: [
          { name: 'a', status: 'cancelled', reason: 'stopped' },
          { name: 'b', status: 'skipped' }
        ]
      }),
      'cancelled by Paul; build; stage a cancelled: stopped'
    )
    assert.equal(endReason({}), 'Mason gave no reason')
  })
})

describe('the build of an app named by its commit', () => {
  const ON = { ...follow, branches: ['paul/x', 'develop'] }
  const named = (mason, said, extra) =>
    lookupOf(mason, said, { refs: [AT, 'paul/x', 'develop'], ...extra })
  const runOf = (id, branch, extra = {}) => ({
    id,
    number: Number(id.slice(4)),
    workflow: 'build',
    branch,
    status: 'running',
    commit_sha: OTHER,
    params: { seat: 'production' },
    ...extra
  })
  const listed = mason =>
    mason.calls
      .filter(
        call =>
          call.method === 'GET' && new URL(call.url).pathname === '/api/v2/runs'
      )
      .map(call => Object.fromEntries(new URL(call.url).searchParams))

  it('follows an ordinary run at the exact commit running on any branch, and never one on master', async () => {
    const other = fakeMason([], {
      runs: {
        underWay: [runOf('run-9', 'paul/other', { commit_sha: AT })],
        publishes: PUBLISHED
      }
    })
    assert.equal((await obtainBuild(named(other), ON)).id, 50)
    assert.deepEqual(posts(other), [])
    assert.deepEqual(
      listed(other),
      ['queued', 'running'].map(status => ({
        project: 'teamstation',
        workflow: 'build',
        status,
        limit: '100'
      }))
    )
    const master = fakeMason([], {
      runs: {
        underWay: [runOf('run-9', 'master', { commit_sha: AT })],
        publishes: PUBLISHED
      }
    })
    await obtainBuild(named(master), ON)
    assert.deepEqual(
      posts(master).map(post => post.body.branch),
      ['paul/x']
    )
    // With no branch to request on, one under way is followed still.
    const nowhere = fakeMason([], {
      runs: {
        underWay: [runOf('run-9', 'paul/other', { commit_sha: AT })],
        publishes: PUBLISHED
      }
    })
    assert.equal(
      (await obtainBuild(named(nowhere), { ...follow, branches: [] })).id,
      50
    )
  })

  it("follows a run only queued on another lane's branch when each branch a request could go on has a run under way, else requests one on the idle branch", async () => {
    const queued = runOf('run-9', 'paul/other', {
      status: 'queued',
      commit_sha: AT
    })
    const own = runOf('run-8', 'paul/x')
    for (const [underWay, requestedOn] of [
      [[queued], ['paul/x']],
      [[queued, own], ['develop']],
      [[queued, own, runOf('run-7', 'develop')], []]
    ]) {
      const mason = fakeMason([], {
        runs: {
          underWay: underWay.map(run => ({ ...run })),
          publishes: PUBLISHED
        }
      })
      assert.equal((await obtainBuild(named(mason), ON)).id, 50)
      assert.deepEqual(
        posts(mason).map(post => post.body.branch),
        requestedOn
      )
    }
  })

  it('follows, of several runs at the commit, a running one before a queued one, then the one on the preferred branch', async () => {
    const at = (id, branch, status) =>
      runOf(id, branch, { status, commit_sha: AT })
    for (const [underWay, expected] of [
      [
        [
          at('run-1', 'develop', 'queued'),
          at('run-2', 'paul/x', 'queued'),
          at('run-3', 'paul/other', 'running')
        ],
        'run-3'
      ],
      [
        [
          at('run-1', 'paul/other', 'running'),
          at('run-2', 'develop', 'running'),
          at('run-3', 'paul/x', 'running')
        ],
        'run-3'
      ],
      [
        [at('run-1', 'paul/other', 'queued'), at('run-2', 'develop', 'queued')],
        'run-2'
      ]
    ]) {
      const mason = fakeMason([], { runs: { underWay, publishes: PUBLISHED } })
      const said = []
      assert.equal((await obtainBuild(named(mason, said), ON)).id, 50)
      assert.ok(
        said.some(line =>
          new RegExp(`^following .*\\(${expected}\\)`).test(line)
        ),
        said.join('\n')
      )
      assert.deepEqual(posts(mason), [])
    }
  })

  it('follows a queued run Mason has not prepared yet, which lists only the commit it was requested at', async () => {
    const mason = fakeMason([], {
      runs: {
        underWay: [
          runOf('run-9', 'develop', {
            status: 'queued',
            commit_sha: undefined,
            requested_commit: AT
          })
        ],
        publishes: [{ ...PUBLISHED[0], commit: AT }]
      }
    })
    const said = []
    assert.equal((await obtainBuild(named(mason, said), ON)).id, 50)
    assert.deepEqual(posts(mason), [])
    assert.ok(
      said.includes(
        'following Mason run #9 (run-9) of teamstation on develop at beef000, under way already'
      ),
      said.join('\n')
    )
  })

  it('takes a run being cancelled for none under way: it is not followed, and holds no branch', async () => {
    const mason = fakeMason([], {
      runs: {
        underWay: [
          runOf('run-9', 'paul/other', { commit_sha: AT, cancel: 1 }),
          runOf('run-8', 'paul/x', { cancel: 1 })
        ],
        publishes: PUBLISHED
      }
    })
    const said = []
    assert.equal((await obtainBuild(named(mason, said), ON)).id, 50)
    assert.deepEqual(
      posts(mason).map(post => post.body.branch),
      ['paul/x']
    )
    assert.ok(!said.some(line => /^following|waits behind/.test(line)))
  })

  it('uses a finished build or a run under way at a commit the checkout lacks, and blocks only a request, saying to fetch it', async () => {
    const noBranch =
      'this checkout lacks commit beef000, so which branch on origin holds it is not known: fetch the commit and run again'
    const UNKNOWN = { ...follow, branches: [], noBranch }
    // The builds of every branch fill Mason's answer, as they do: none of these hides a build or a run.
    const full = Array.from({ length: 500 }, (_, id) => ({
      ...BUILD,
      id: 1000 + id,
      branch: 'develop',
      commit: OTHER
    }))
    const built = fakeMason([...full, BUILD], { runs: {} })
    assert.equal((await obtainBuild(named(built), UNKNOWN)).id, 41)
    for (const status of ['running', 'queued']) {
      const underWay = fakeMason(full, {
        runs: {
          underWay: [runOf('run-9', 'paul/other', { status, commit_sha: AT })],
          publishes: PUBLISHED
        }
      })
      assert.equal((await obtainBuild(named(underWay), UNKNOWN)).id, 50)
      assert.deepEqual(posts(underWay), [])
    }
    for (const builds of [[], full]) {
      const none = fakeMason(builds, { runs: { publishes: PUBLISHED } })
      await assert.rejects(obtainBuild(named(none), UNKNOWN), {
        name: 'Blocked',
        message: `Mason has no build of app.x (ios) at beef000, and a build run is requested only on a branch: ${noBranch}`
      })
      assert.deepEqual(posts(none), [])
    }
  })

  const IOS = 'build/ios/archive'
  const ANDROID = 'build/android/compile'
  /** A run at the commit whose stages `names` have ended `status`. */
  const failed = (id, branch, names, status = 'failed') =>
    runOf(id, branch, {
      commit_sha: AT,
      stages: [
        { name: '@setup', status: 'succeeded' },
        ...[names].flat().map(name => ({ name, status }))
      ]
    })
  /** What `run` publishes: both platforms' builds, less those whose stage of it failed. */
  const publishes = run =>
    [PUBLISHED[0], { ...PUBLISHED[0], id: 51, platform: 'android' }].filter(
      ({ platform }) =>
        !(run.stages ?? []).some(
          stage =>
            stage.status === 'failed' && stage.name.includes(`/${platform}/`)
        )
    )
  const followedIn = said =>
    said.flatMap(line => /^following .*\((run-\d+)\)/.exec(line)?.[1] ?? [])
  const branchesOf = mason => posts(mason).map(post => post.body.branch)

  it('passes over a run whose stage of the platform needed has failed already, on any branch, and follows one whose other platform failed', async () => {
    for (const [platform, mine, others] of [
      ['ios', IOS, ANDROID],
      ['android', ANDROID, IOS]
    ])
      for (const [underWay, followed, requestedOn] of [
        ...['failed', 'cancelled', 'timed_out', 'interrupted'].map(status => [
          [failed('run-9', 'paul/other', mine, status)],
          [],
          ['paul/x']
        ]),
        // On its own branch it still holds the branch: the request goes on the idle one.
        [[failed('run-9', 'paul/x', mine)], [], ['develop']],
        // A good one queued at the commit is followed in its place.
        [
          [
            failed('run-9', 'paul/other', mine),
            runOf('run-8', 'paul/x', { status: 'queued', commit_sha: AT })
          ],
          ['run-8'],
          []
        ],
        // Another platform's stage, one that builds none, or one that has not failed leaves the run one to follow.
        [[failed('run-9', 'paul/other', others)], ['run-9'], []],
        [[failed('run-9', 'paul/x', others)], ['run-9'], []],
        [[failed('run-9', 'paul/other', 'report')], ['run-9'], []],
        [[failed('run-9', 'paul/other', mine, 'skipped')], ['run-9'], []]
      ]) {
        const mason = fakeMason([], {
          runs: { underWay, publishes: run => publishes(run) }
        })
        const said = []
        const build = await obtainBuild(named(mason, said, { platform }), ON)
        assert.equal(build.platform, platform)
        assert.deepEqual(branchesOf(mason), requestedOn)
        assert.deepEqual(followedIn(said), followed)
      }
    // An app named by its branch goes by the same rule: it follows the run there, or waits behind it.
    for (const [stage, requests] of [
      [ANDROID, 0],
      [IOS, 1]
    ]) {
      const mason = fakeMason([], {
        runs: { underWay: [failed('run-9', 'paul/x', stage)], publishes }
      })
      const said = []
      assert.equal((await obtainBuild(lookupOf(mason, said), follow)).id, 50)
      assert.equal(posts(mason).length, requests)
      assert.equal(
        said.includes(
          'a run requested on paul/x waits behind Mason run #9 (run-9) of teamstation on paul/x at beef000, running'
        ),
        requests === 1,
        said.join('\n')
      )
    }
  })

  it('ends two platforms on different runs when the one under way can serve only one: the other requests its own, once', async () => {
    for (const [branch, stages, requestedOn] of [
      ['paul/other', [IOS], ['paul/x']],
      ['paul/other', [ANDROID], ['paul/x']],
      ['paul/x', [ANDROID], ['develop']],
      ['paul/other', [IOS, ANDROID], ['paul/x']]
    ])
      // Whichever asks first.
      for (const order of [
        ['ios', 'android'],
        ['android', 'ios']
      ]) {
        const mason = fakeMason([], {
          runs: { underWay: [failed('run-9', branch, stages)], publishes }
        })
        const options = { ...ON, requested: new Map() }
        const builds = await Promise.all(
          order.map(platform =>
            obtainBuild(named(mason, [], { platform }), options)
          )
        )
        assert.deepEqual(
          builds.map(({ platform, run }) => [platform, run]),
          order.map(platform => [
            platform,
            stages.some(name => name.includes(platform)) ? 'run-1' : 'run-9'
          ])
        )
        assert.deepEqual(branchesOf(mason), requestedOn)
      }
  })

  /** Mason with run-9 of another branch under way at the commit, answered as `later` once it is followed, and a request's run that publishes both platforms. */
  const cancelledMason = later => {
    const run = runOf('run-9', 'paul/other', { commit_sha: AT })
    const mason = fakeMason([], {
      runs: {
        underWay: [run],
        publishes: [
          ...PUBLISHED,
          { ...PUBLISHED[0], id: 51, platform: 'android' }
        ]
      }
    })
    const fetchFn = async (url, init = {}) =>
      /\/runs\/run-9$/.test(new URL(url).pathname)
        ? new Response(JSON.stringify(Object.assign(run, later)), {
            status: 200
          })
        : await mason.fetchFn(url, init)
    return { calls: mason.calls, fetchFn }
  }

  it('requests one run, for both platforms, when the run another lane made is cancelled without the build', async () => {
    for (const later of [
      { status: 'cancelled', reason: 'Cancelled', cancel: 1 },
      {
        cancel: 1,
        stages: ['ios', 'android'].map(platform => ({
          name: `build/${platform}/archive`,
          status: 'cancelled'
        }))
      }
    ]) {
      const mason = cancelledMason(later)
      const said = []
      const options = { ...ON, requested: new Map() }
      const [ios, android] = await Promise.all([
        obtainBuild(named(mason, said), options),
        obtainBuild(named(mason, [], { platform: 'android' }), options)
      ])
      assert.deepEqual([ios.id, android.id], [50, 51])
      assert.deepEqual(
        posts(mason).map(post => [post.body.branch, post.body.commit]),
        [['paul/x', AT]]
      )
      assert.ok(
        said.some(line =>
          /^Mason run #9 .* cancelled.*: another run is looked for, else requested$/.test(
            line
          )
        ),
        said.join('\n')
      )
      // One asked for later takes the same.
      assert.equal((await obtainBuild(named(mason), options)).id, 50)
      assert.equal(posts(mason).length, 1)
    }
  })

  it("takes the run its other platform requested when the one it follows is cancelled, and that request's refusal", async () => {
    for (const request of [202, 403]) {
      const run = failed('run-9', 'paul/other', ANDROID)
      const mason = fakeMason([], {
        runs: { underWay: [run], publishes, request }
      })
      const fetchFn = async (url, init) => {
        if (/\/runs\/run-9$/.test(new URL(url).pathname))
          Object.assign(run, { status: 'cancelled', cancel: 1, polls: 9 })
        return await mason.fetchFn(url, init)
      }
      const options = { ...ON, requested: new Map() }
      const both = await Promise.allSettled(
        ['ios', 'android'].map(platform =>
          obtainBuild(named({ fetchFn }, [], { platform }), options)
        )
      )
      assert.equal(posts(mason).length, 1)
      assert.deepEqual(
        both.map(({ value, reason }) => value?.run ?? reason.name),
        request === 202 ? ['run-1', 'run-1'] : ['Blocked', 'Blocked']
      )
    }
  })

  it('requests nothing more when its own request is cancelled, also for the platform that found that run under way', async () => {
    const mason = fakeMason([], { runs: { ends: 'cancelled' } })
    const options = { ...ON, requested: new Map() }
    const said = []
    let android
    const ios = obtainBuild(
      named(mason, [], {
        sleep: async () => {
          android ??= obtainBuild(
            named(mason, said, { platform: 'android' }),
            options
          )
          android.catch(() => undefined)
          while (followedIn(said).length === 0)
            await new Promise(resolve => setImmediate(resolve))
        }
      }),
      options
    )
    await assert.rejects(ios, { name: 'Blocked', message: /ended cancelled/ })
    await assert.rejects(android, {
      name: 'Blocked',
      message: /ended cancelled/
    })
    assert.deepEqual(followedIn(said), ['run-1'])
    assert.equal(posts(mason).length, 1)
  })

  it("blocks the platform whose stage fails while its run is followed, and takes the other's build from that run", async () => {
    const mason = fakeMason([], {
      runs: {
        underWay: [runOf('run-9', 'paul/other', { commit_sha: AT })],
        stages: [{ name: ANDROID, status: 'failed' }],
        ends: 'unstable',
        publishes
      }
    })
    const options = { ...ON, requested: new Map() }
    const [ios, android] = await Promise.allSettled(
      ['ios', 'android'].map(platform =>
        obtainBuild(named(mason, [], { platform }), options)
      )
    )
    assert.equal(ios.value?.run, 'run-9')
    assert.equal(android.reason?.name, 'Blocked')
    assert.deepEqual(posts(mason), [])
  })

  it("sends one request when two runners follow the run that is cancelled: the second follows the first one's", async () => {
    const mason = cancelledMason({ status: 'cancelled', cancel: 1 })
    const tick = () => new Promise(resolve => setImmediate(resolve))
    const second = []
    const followsIt = () =>
      second.some(line => /^following .*\(run-1\)/.test(line))
    // The second hears of the cancel once the first has requested its run, which goes on until the second follows it.
    const [a, b] = await Promise.all([
      obtainBuild(
        named(mason, [], {
          sleep: async () => {
            while (posts(mason).length > 0 && !followsIt()) await tick()
          }
        }),
        ON
      ),
      obtainBuild(
        named(mason, second, {
          sleep: async () => {
            while (posts(mason).length === 0) await tick()
          }
        }),
        ON
      )
    ])
    assert.deepEqual([a.id, b.id], [50, 50])
    assert.equal(posts(mason).length, 1)
  })

  it('stays blocked when the followed run failed, timed out, or its stage failed before it was cancelled, and when its own request is cancelled', async () => {
    const stage = { name: 'build/ios/archive', status: 'failed' }
    for (const later of [
      { status: 'failed', stages: [stage] },
      { cancel: 1, stages: [stage] },
      // Past its workflow's timeout, which Mason stops as a cancelled run: while it winds down, and once it has ended.
      ...['running', 'timed_out'].map(status => ({
        status,
        cancel: 1,
        reason: 'The run passed its workflow timeout',
        stages: [{ ...stage, status: 'cancelled' }]
      })),
      // Another platform's failure stopped this one's stage (failFast): nobody cancelled the run.
      { stages: [{ ...stage, status: 'cancelled' }] }
    ]) {
      const mason = cancelledMason(later)
      await assert.rejects(obtainBuild(named(mason), ON), { name: 'Blocked' })
      assert.deepEqual(posts(mason), [])
    }
    const own = fakeMason([], { runs: { ends: 'cancelled' } })
    await assert.rejects(obtainBuild(named(own), ON), {
      name: 'Blocked',
      message: /ended cancelled/
    })
    assert.equal(posts(own).length, 1)
  })

  it('follows a run that starts between the two reads, reading the running ones only once the queued ones are in', async () => {
    // The queued ones are read while it is queued, or just after it left: either way the second read has it.
    for (const inFirst of [true, false]) {
      const run = runOf('run-9', 'paul/other', {
        status: 'queued',
        commit_sha: AT
      })
      const mason = fakeMason([], {
        runs: { underWay: [run], publishes: PUBLISHED }
      })
      let answered = false
      const fetchFn = async (url, init = {}) => {
        const status = new URL(url).searchParams.get('status')
        if (status === 'running')
          assert.ok(answered, 'sent before the queued ones were read')
        if (status === 'queued' && !inFirst) run.status = 'running'
        const reply = await mason.fetchFn(url, init)
        if (status === 'queued') {
          await new Promise(resolve => setImmediate(resolve))
          answered = true
          run.status = 'running'
        }
        return reply
      }
      const said = []
      const build = await obtainBuild(named({ fetchFn }, said), ON)
      assert.equal(build.id, 50)
      assert.ok(
        said.includes(
          'Mason run #9 (run-9) of teamstation on paul/other at beef000: running'
        ),
        said.join('\n')
      )
      assert.deepEqual(posts(mason), [])
    }
  })

  it('takes neither a build nor a run at a commit that shares its first characters, nor one that lists a shortened commit, and builds it again', async () => {
    const NEAR = `${AT.slice(0, 10)}${'0'.repeat(30)}`
    for (const commit of [NEAR, AT.slice(0, 10)]) {
      const mason = fakeMason([{ ...BUILD, commit }], {
        runs: {
          underWay: [runOf('run-9', 'develop', { commit_sha: commit })],
          publishes: PUBLISHED
        }
      })
      assert.equal((await obtainBuild(named(mason), ON)).id, 50, commit)
      assert.deepEqual(
        posts(mason).map(post => [post.body.branch, post.body.commit]),
        [['paul/x', AT]],
        commit
      )
    }
  })

  it('finds the exact build filed under a shortened commit with no request', async () => {
    const mason = fakeMason([{ ...BUILD, branch: AT.slice(0, 10) }], {
      runs: { publishes: PUBLISHED }
    })
    assert.equal((await obtainBuild(named(mason), ON)).id, 41)
    assert.deepEqual(posts(mason), [])
  })

  it('requests on develop when the own branch has a run under way and develop has none, else on the own branch, naming the run ahead', async () => {
    const own = runOf('run-7', 'paul/x', { status: 'queued' })
    const busy = fakeMason([], {
      runs: { underWay: [own], publishes: PUBLISHED }
    })
    const said = []
    await obtainBuild(named(busy, said), ON)
    assert.deepEqual(
      posts(busy).map(post => post.body.branch),
      ['develop']
    )
    assert.ok(!said.some(line => line.includes('waits behind')))
    const both = fakeMason([], {
      runs: {
        underWay: [
          own,
          runOf('run-6', 'paul/x'),
          runOf('run-5', 'develop', { status: 'queued' })
        ],
        publishes: PUBLISHED
      }
    })
    await obtainBuild(named(both, said), ON)
    assert.deepEqual(
      posts(both).map(post => post.body.branch),
      ['paul/x']
    )
    assert.ok(
      said.includes(
        'a run requested on paul/x waits behind Mason run #6 (run-6) of teamstation on paul/x at c0ffee0, running'
      ),
      said.join('\n')
    )
    // A key that may not list runs: the first.
    const blind = fakeMason([], {
      runs: { listStatus: 403, publishes: PUBLISHED }
    })
    await obtainBuild(named(blind), ON)
    assert.equal(posts(blind)[0].body.branch, 'paul/x')
    assert.equal(listed(blind).length, 1)
    // Asked with no runs read and one branch, Mason is not.
    const silent = fakeMason([], { runs: {} })
    assert.equal(
      await branchFor('https://m', {
        branches: ['paul/x'],
        workflow: 'build',
        key: 'k',
        fetchFn: silent.fetchFn,
        say: () => {}
      }),
      'paul/x'
    )
    assert.deepEqual(silent.calls, [])
  })

  /** obtainBuild of a run that leaves its queue at `starts` and lists its build at `lists` (minutes), polled every ten, with two hours' wait. */
  const followed = async ({ starts, lists }) => {
    let now = 0
    const minutes = () => now / 60_000
    const run = () =>
      runOf('run-1', 'paul/x', {
        commit_sha: AT,
        status: minutes() < starts ? 'queued' : 'running'
      })
    const fetchFn = async (url, init = {}) => {
      const { pathname, searchParams } = new URL(url)
      const body =
        pathname === '/api/v2/runs' && init.method !== 'POST'
          ? []
          : pathname.startsWith('/api/v2/runs')
            ? run()
            : searchParams.get('run') == null || minutes() < lists
              ? []
              : [{ ...PUBLISHED[0], commit: AT, run: 'run-1' }]
      return new Response(JSON.stringify(body), { status: 200 })
    }
    return await obtainBuild(
      named({ fetchFn }, [], { sleep: async ms => (now += ms) }),
      { ...ON, clock: () => now, pollMs: 600_000, waitMs: 7_200_000 }
    )
  }

  it('counts the two hours from when the run leaves its queue, which has two hours of its own', async () => {
    assert.equal((await followed({ starts: 110, lists: 200 })).id, 50)
    await assert.rejects(followed({ starts: Infinity, lists: Infinity }), {
      name: 'HarnessFault',
      message:
        'Mason run #1 (run-1) of teamstation on paul/x at beef000 never started: it was still queued after 120 minutes, and another run of its branch may hold it; it is left queued'
    })
    await assert.rejects(followed({ starts: 30, lists: Infinity }), {
      name: 'HarnessFault',
      message:
        'Mason run #1 (run-1) of teamstation on paul/x at beef000 was still running after 120 minutes with no ios build of app.x; it is left running'
    })
  })
})

describe('the builds a run or a sweep obtains once', () => {
  it('obtains each slot once, a failure heard by each who asks and by none who does not', async () => {
    const builds = new Map()
    let asked = 0
    const obtain = async () => ++asked
    const slot = buildSlot(AT, 'app.x', 'ios')
    assert.equal(slot, `${AT}|app.x|ios`)
    assert.deepEqual(
      await Promise.all([
        obtainOnce(builds, slot, obtain),
        obtainOnce(builds, slot, obtain)
      ]),
      [1, 1]
    )
    assert.equal(asked, 1)
    // A synchronous throw is a rejection, which nothing leaves unhandled.
    obtainOnce(builds, 'failing', () => {
      throw new Error('no key')
    })
    await assert.rejects(builds.get('failing'), /no key/)
  })

  it("lists each app and Mason platform the items' device roles install, once", () => {
    const apps = {
      'teamstation-ios': 'app.ios',
      'teamstation-android': 'app.android',
      'teamstation-tvos': 'app.tvos',
      'teamstation-tv': 'app.tv'
    }
    const items = [
      {
        apps: ['teamstation-ios', 'teamstation-android'],
        roles: [
          { role: 'a', needs: ['ios-phone'] },
          { role: 'b', needs: ['android-phone'] }
        ]
      },
      // A TV's kind is its build platform's (teamstation-tvos), never the phone's beside it.
      {
        apps: ['teamstation-ios', 'teamstation-tvos'],
        roles: [
          { role: 'a', needs: ['ipad'] },
          { role: 'tv', needs: ['apple-tv'] }
        ]
      },
      {
        apps: ['teamstation-ios'],
        roles: [{ role: 'tv', needs: ['apple-tv'] }]
      },
      // No app for the platform, no id for the kind, a role naming no class, no roles: none.
      {
        apps: ['teamstation-android'],
        roles: [{ role: 'a', needs: ['ios-phone'] }]
      },
      { apps: ['fixture-ios'], roles: [{ role: 'a', needs: ['ios-phone'] }] },
      { apps: ['teamstation-ios'], roles: [{ role: 'a', needs: ['video'] }] },
      { apps: ['teamstation-ios'] }
    ]
    assert.deepEqual(buildsOf(items, apps), [
      { appId: 'app.ios', platform: 'ios' },
      { appId: 'app.android', platform: 'android' },
      { appId: 'app.tvos', platform: 'tvos' }
    ])
    // A TV's kind ends in its build platform, tvos: the old teamstation-tv names no build.
    const tv = [
      { apps: ['teamstation-tv'], roles: [{ role: 'tv', needs: ['apple-tv'] }] }
    ]
    assert.deepEqual(buildsOf(tv, apps), [])
    assert.deepEqual(
      buildsOf([{ roles: [{ needs: ['ios-phone'] }] }], apps),
      []
    )
  })

  it("takes a role's kinds from the spec's installs for the item's scenario, in place of its apps", () => {
    const apps = {
      'teamstation-ios': 'app.ios',
      'teamstation-android': 'app.android'
    }
    const installs = {
      recorded: { phone: ['teamstation-baseline'] },
      upgrade: { phone: ['teamstation-baseline', 'teamstation'] }
    }
    const item = scenario => ({
      scenario,
      apps: ['teamstation-ios', 'teamstation-android'],
      installs,
      roles: [{ role: 'phone', needs: ['android-phone'] }]
    })
    // Only the baseline, a variant run's: no ordinary build is obtained that no device installs.
    assert.deepEqual(buildsOf([item('recorded')], apps), [])
    // The baseline, then the ordinary build over it: that one is obtained.
    assert.deepEqual(buildsOf([item('upgrade')], apps), [
      { appId: 'app.android', platform: 'android' }
    ])
    // A scenario the installs do not name, or a role they do not, installs its apps' kind.
    assert.deepEqual(buildsOf([item('other')], apps), [
      { appId: 'app.android', platform: 'android' }
    ])
    assert.deepEqual(
      buildsOf(
        [
          {
            ...item('recorded'),
            roles: [{ role: 'viewer', needs: ['ios-phone'] }]
          }
        ],
        apps
      ),
      [{ appId: 'app.ios', platform: 'ios' }]
    )
  })
})
