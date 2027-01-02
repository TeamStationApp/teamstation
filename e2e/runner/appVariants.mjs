// The app kinds a spec may name that are not the branch's ordinary build: a
// Mason run of their own, made with a workflow and parameters, at the run's
// commit or at a pinned baseline, and its build taken by run.
//
//   kind                         app id                      workflow      what it adds
//   teamstation-bench-<p>        the develop app             build         chatBench 'true' (TS_CHAT_BENCH)
//   button-icons-fixture-<p>     app.teamstation.app.icons   icon-fixture  the icon fixture app
//   teamstation-baseline-<p>     the develop app             build         at e2e/baselines.json's native-upgrade-baseline
//   teamstation-stack-<p>        the develop app             build         seat = the run's stack host (its DSN)
//
// A variant's build is never looked up by app id and commit (apps.mjs
// findBuild), which answers whatever run published it: the run that made it
// is found in the runner's state directory (variant-runs.json, one run id per
// workflow, commit and params) and reused while it is under way or Mason
// still lists its build of the platform, whatever it ended as (succeeded,
// unstable, failed or cancelled), else requested (`POST /api/v2/runs`), then
// followed until Mason lists a ready build of it for the kind's app id,
// platform and variant (`GET /api/v2/builds?run=…`), or until it ends. A
// build run builds iOS and Android in parallel stages, and the -ios and
// -android kinds of a variant share its one run: each platform waits for its
// own build alone, an iOS variant taken once its iOS stage has published,
// without waiting for the Android stage (which may wait long for an Android
// machine), and the other way round. A stage of the needed platform that fails, or is cancelled, blocks
// at once naming it, when the run record shows its stages. An iOS run publishes its device build as the
// default variant and its simulator build as variant `simulator` (Mason's
// rule for iPhone Simulator builds): a simulator gets the second, any other
// device the first. A run that ends failed or cancelled with no such build,
// or ends with no build of the variant, is Blocked mason-gap:build-variant with Mason's reason, or
// mason-gap:ios-signing for an iOS kind when Mason's own words (the run's
// reason and description, the iOS stages' reasons; never a stage's name, nor a
// cancelled run or stage) name signing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { atCommit, FULL_COMMIT, NO_BRANCH } from './buildRefs.mjs'
import {
  branchFor,
  BUILD_POLL_MS,
  BUILD_PROJECT,
  BUILD_WAIT_MS,
  endReason,
  errorOf,
  MasonRefused,
  PUBLISHED,
  read,
  runName,
  TRIGGER_GAP,
  UNDER_WAY
} from './buildRuns.mjs'
import { describe } from './netRetry.mjs'
import { Blocked, HarnessFault } from './secrets.mjs'

/** The develop app every branch but master publishes (TeamStation's Masonfile.ts appIdOf). */
export const DEVELOP_APP = 'app.teamstation.develop'
/** The button-icons fixture app the icon-fixture workflow publishes. */
export const ICON_FIXTURE_APP = 'app.teamstation.app.icons'
/** The gap a variant run that failed, or published no build of the variant, is Blocked by. */
export const VARIANT_GAP = 'mason-gap:build-variant'
/** The gap an iOS run Mason could not sign is Blocked by. */
export const SIGNING_GAP = 'mason-gap:ios-signing'
/** The variant an iOS run publishes its simulator build as. */
export const SIMULATOR_VARIANT = 'simulator'
/** The baseline the baseline kinds are built at, in the checkout's e2e/baselines.json. */
export const NATIVE_BASELINE = 'native-upgrade-baseline'
/** The branch a baseline run is requested on: its commit is develop's, and the Masonfile builds master's app for no branch. */
export const BASELINE_BRANCH = 'develop'
/** Where the runner remembers the variant runs it requested, under its state directory. */
export const VARIANT_RUNS_FILE = 'variant-runs.json'
/** The branch whose build runs release (TeamStation's Masonfile.ts): no variant run is requested on it. */
export const MASTER = 'master'

// buildRuns.mjs's BUILD_WORKFLOW and BUILD_SEAT, spelled here: the table is made as this module loads, and apps.mjs, buildRuns.mjs and this module import one another.
const BUILD = 'build'
const PRODUCTION = 'production'
const short = value => String(value ?? '').slice(0, 7)

/** A kind's two entries, one per platform suffix. */
const perPlatform = (name, entry) => [
  [`${name}-ios`, { ...entry, platform: 'ios' }],
  [`${name}-android`, { ...entry, platform: 'android' }]
]

/**
 * The variant kinds: app kind to `{ appId, platform, workflow, params?,
 * baseline?, stackSeat? }`. `baseline` names the checkout's pinned commit the
 * run is made at; `stackSeat` makes the run's `seat` the stack's host.
 */
export const APP_VARIANTS = Object.freeze(
  Object.fromEntries([
    ...perPlatform('teamstation-bench', {
      appId: DEVELOP_APP,
      workflow: BUILD,
      params: { chatBench: 'true' }
    }),
    ...perPlatform('button-icons-fixture', {
      appId: ICON_FIXTURE_APP,
      workflow: 'icon-fixture'
    }),
    ...perPlatform('teamstation-baseline', {
      appId: DEVELOP_APP,
      workflow: BUILD,
      params: { seat: PRODUCTION },
      baseline: NATIVE_BASELINE
    }),
    ...perPlatform('teamstation-stack', {
      appId: DEVELOP_APP,
      workflow: BUILD,
      stackSeat: true
    })
  ])
)

/** Whether `kind` is a variant kind, whose build comes from a run of its own. */
export const isVariantKind = kind =>
  typeof kind === 'string' && Object.hasOwn(APP_VARIANTS, kind)

/** The variant a leased device installs from an iOS run: `simulator` for an iOS simulator, else the default (''). */
export const variantFor = (builds, device, { created = false } = {}) =>
  builds === 'ios' && (created || device?.kind === 'simulator')
    ? SIMULATOR_VARIANT
    : ''

/** The full commit `name` pins in the checkout's e2e/baselines.json; Blocked when the file, the name or a full sha is missing. */
export function baselineCommit(checkout, name) {
  const file = join(checkout, 'e2e', 'baselines.json')
  let pins
  try {
    pins = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Blocked(
      `the baseline ${name} is read from e2e/baselines.json, which the checkout has no readable copy of (${describe(error)})`
    )
  }
  const sha = pins?.[name]?.sha
  if (typeof sha !== 'string' || !FULL_COMMIT.test(sha))
    throw new Blocked(`e2e/baselines.json pins no full commit for ${name}`)
  return sha.toLowerCase()
}

/**
 * The Mason run `kind` needs: `{ kind, appId, platform, workflow, params,
 * commit, branches, noBranch? }`. `commit` and `branches` are the run's own (the commit
 * its app is built at, and the branches a run may be requested on: buildRefs.mjs
 * resolveAppBuild, whose `noBranch` says why there is none), a baseline's its pin and develop; `stackHost` is the run's stack's host, which a per-stack kind's
 * seat is. Blocked for a kind the table lacks, a per-stack kind with no
 * stack, and a baseline the checkout does not pin.
 */
export function variantRequest(
  kind,
  { commit, branches, noBranch, stackHost, checkout }
) {
  const entry = APP_VARIANTS[kind]
  if (entry == null)
    throw new Blocked(
      `${kind} is not an app variant the runner knows (e2e/runner/appVariants.mjs)`
    )
  let params = { ...(entry.params ?? {}) }
  if (entry.stackSeat === true) {
    if (typeof stackHost !== 'string' || stackHost === '')
      throw new Blocked(
        `${kind} is built for the run's stack (its seat is the stack's host), and the run has no stack`
      )
    params = { ...params, seat: stackHost }
  }
  const at =
    entry.baseline == null
      ? { commit, branches, ...(noBranch == null ? {} : { noBranch }) }
      : {
          commit: baselineCommit(checkout, entry.baseline),
          branches: [BASELINE_BRANCH]
        }
  // Master's production build run goes on to the Masonfile's release stages (TestFlight, Google Play): a variant is never built there.
  if (at.branches.includes(MASTER))
    throw new Blocked(
      `${kind} is built by a Mason run of its own, and the run's branch is master, whose build runs release to TestFlight and Google Play; a variant run is never requested on master: name another branch with --build-ref <branch>`
    )
  return {
    kind,
    appId: entry.appId,
    platform: entry.platform,
    workflow: entry.workflow,
    params,
    ...at
  }
}

/** The key a run is remembered by: its workflow, commit and params (sorted). */
export const runKeyOf = ({ workflow, commit, params }) =>
  JSON.stringify([
    workflow,
    String(commit).toLowerCase(),
    Object.entries(params ?? {}).sort(([a], [b]) => a.localeCompare(b))
  ])

/** Mason's reason for an iOS run it could not sign. */
const SIGNING = /\b(sign(ing|ed)?|codesign|provisioning|certificate)\b/i

/**
 * The runs this runner requested (variant-runs.json in `stateDir`) and
 * recorded as `{ workflow, params }`, by run id: what findBuild knows of a
 * run whose read Mason refuses the key.
 */
export function rememberedRuns(stateDir) {
  const runs = new Map()
  for (const [runKey, id] of Object.entries(remembered(stateDir))) {
    let workflow
    let entries
    try {
      ;[workflow, , entries] = JSON.parse(runKey)
    } catch {
      continue
    }
    if (
      typeof id !== 'string' ||
      id === '' ||
      typeof workflow !== 'string' ||
      !Array.isArray(entries)
    )
      continue
    runs.set(id, {
      id,
      workflow,
      params: Object.fromEntries(
        entries.filter(entry => Array.isArray(entry) && entry.length === 2)
      )
    })
  }
  return runs
}

/**
 * The variant run's Blocked for `reason`: SIGNING_GAP only for an iOS
 * request (`platform`) that was not cancelled and whose `mason` text (what
 * Mason wrote of the run and of the platform's own stages: masonSaid) names
 * signing; else VARIANT_GAP. A stage's name is never read for signing: an
 * Android `build/android/sign` stage names no iOS signing failure.
 */
const gapOf = (reason, { platform, mason = '', cancelled = false } = {}) =>
  new Blocked(
    `${platform === 'ios' && !cancelled && SIGNING.test(mason) ? SIGNING_GAP : VARIANT_GAP}: ${reason}`
  )

/**
 * What Mason wrote of `run` that may name signing for `platform`: the run's
 * reason and description, and the reasons (never the names) of its stages
 * that build `platform` (or of `stages`, when given), each word that is a
 * stage's path (`build/android/sign`) left out.
 */
const masonSaid = (
  run,
  platform,
  stages = (run.stages ?? []).filter(stage => stageFor(stage, platform))
) =>
  [run.reason, run.description, ...stages.map(stage => stage?.reason)]
    .filter(text => typeof text === 'string' && text !== '')
    .join('; ')
    .replace(/\S+\/\S+/g, ' ')

/** The runs remembered in `stateDir`, by runKeyOf; none when the file is missing or unreadable. */
export function remembered(stateDir) {
  if (stateDir == null) return {}
  try {
    const held = JSON.parse(
      readFileSync(join(stateDir, VARIANT_RUNS_FILE), 'utf8')
    )
    return held != null && typeof held === 'object' && !Array.isArray(held)
      ? held
      : {}
  } catch {
    return {}
  }
}

/** Remembers (or, with no id, forgets) the run for `key` in `stateDir`. */
function remember(stateDir, key, id) {
  if (stateDir == null) return
  const file = join(stateDir, VARIANT_RUNS_FILE)
  const held = remembered(stateDir)
  if (id == null) delete held[key]
  else held[key] = id
  if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(held, null, 2)}\n`)
}

/** Requests the variant's run: `POST /api/v2/runs { project, branch, workflow, params, commit }`, never sent twice, on the branch branchFor chooses. */
async function requestRun(
  base,
  request,
  { key, keySource, fetchFn, sleep, say }
) {
  const body = {
    project: BUILD_PROJECT,
    branch: await branchFor(base, {
      key,
      fetchFn,
      sleep,
      say,
      workflow: request.workflow,
      branches: request.branches
    }),
    workflow: request.workflow,
    params: request.params,
    commit: request.commit
  }
  const what = `a ${request.workflow} run of ${BUILD_PROJECT} for ${request.kind} at ${short(request.commit)}`
  let reply
  try {
    reply = await fetchFn(`${base}/api/v2/runs`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000)
    })
  } catch (error) {
    throw new HarnessFault(
      `Mason did not answer the request of ${what}: ${describe(error)}`
    )
  }
  if (reply.status === 403) {
    const error = await errorOf(reply)
    throw new Blocked(
      `${TRIGGER_GAP}: Mason refused the build key (${keySource}) the request of ${what} (403${error == null ? '' : ` ${error}`}); the key needs the run-request permission on project ${BUILD_PROJECT}`
    )
  }
  if (!reply.ok) {
    const error = await errorOf(reply)
    throw gapOf(
      `Mason refused the request of ${what}: ${reply.status}${error == null ? '' : ` ${error}`}`,
      { platform: request.platform, mason: error ?? '' }
    )
  }
  const run = await reply.json()
  say(
    `requested ${runName(run)} (${request.workflow}, ${JSON.stringify(request.params)}) for ${request.kind} with ${keySource}`
  )
  return run
}

/**
 * The run that makes `request` (variantRequest), once Mason lists a build of
 * it for the request's app id and platform (any variant) or it has ended.
 * One run per workflow, commit and params is shared by both platforms' kinds
 * (`requested`, a Map, by runKeyOf): a run remembered in `stateDir` that is
 * under way (followed), or that ended (succeeded, unstable, failed or
 * cancelled) and whose build of the request's platform Mason still lists
 * unexpired (reused); else one requested and remembered. Each platform then
 * waits for its own build of that run (followForBuild), never for the other
 * platform's: the -ios kind of a variant takes its iOS build while the
 * -android kind still waits for an Android builder. A remembered run that
 * ended with only the other platform's build is replaced, once, by a run
 * requested for both. The run handed back may still be running its other
 * platform's stages. `fresh` requests one whatever is remembered. A run that
 * ends other than succeeded or unstable with no such build, or whose
 * platform's stage failed, is Blocked by its reason (gapOf); one still
 * queued, or without the build, past `waitMs` is a harness fault
 * (followForBuild), and so is a run at another commit than the request's.
 * A request on master is Blocked, and one with no branch once a run has to be
 * requested: nothing is sent.
 */
export async function variantRun(
  request,
  {
    origin,
    key,
    keySource,
    stateDir,
    fetchFn = fetch,
    sleep,
    say = () => {},
    clock = () => Date.now(),
    pollMs = BUILD_POLL_MS,
    waitMs = BUILD_WAIT_MS,
    requested = new Map(),
    fresh = false
  }
) {
  const base = String(origin).replace(/\/+$/, '')
  // Master's build runs release (variantRequest's rule), and a request made by hand (run.mjs's fresh second build) meets it here too.
  if (request.branches.includes(MASTER))
    throw new Blocked(
      `${request.kind} is built by a Mason run of its own, and the run's branch is master, whose build runs release to TestFlight and Google Play; no run is requested on master here: name another branch with --build-ref <branch>`
    )
  if (!FULL_COMMIT.test(String(request.commit)))
    throw new HarnessFault(
      `a variant run is requested at a full commit, and ${request.kind} needs ${request.commit}`
    )
  const runKey = runKeyOf(request)
  const slot = `${fresh ? 'fresh' : 'any'}|${runKey}`
  const asked = { key, fetchFn, sleep, say }
  const once = (at, make) => {
    if (!requested.has(at)) {
      const promise = make()
      promise.catch(() => undefined)
      requested.set(at, promise)
    }
    return requested.get(at)
  }
  const requestNew = async () => {
    if (request.branches.length === 0)
      throw new Blocked(
        `${request.kind} is built by a Mason run requested on a branch: ${request.noBranch ?? NO_BRANCH}`
      )
    const run = await requestRun(base, request, {
      key,
      keySource,
      fetchFn,
      sleep,
      say
    })
    remember(stateDir, runKey, run.id)
    say(`${runName(run)}: ${run.status}`)
    return run
  }
  // The run both platforms share: `{ run, remembered, listed }`, `listed` the platform whose build a remembered ended run was reused for.
  const shared = await once(slot, async () => {
    const known = fresh ? undefined : remembered(stateDir)[runKey]
    let run
    if (known != null) {
      try {
        run = await read(`${base}/api/v2/runs/${encodeURIComponent(known)}`, {
          ...asked,
          what: `the remembered run ${known} of ${request.kind}`
        })
      } catch (error) {
        if (!(error instanceof MasonRefused)) throw error
        say(`${error.message}; requesting another`)
      }
    }
    if (run != null && UNDER_WAY.has(run.status)) {
      say(`following ${runName(run)} for ${request.kind}, under way already`)
      return { run, remembered: true }
    }
    // Mason lists only ready, unexpired builds (a build expires 14 days after it is published): an ended run, cancelled or failed too, is reused while it lists the build.
    if (
      run != null &&
      (await listsBuildOf(base, run, request, { ...asked, clock }))
    ) {
      say(`reusing ${runName(run)} for ${request.kind}: ${run.status}`)
      return { run, remembered: true, listed: request.platform }
    }
    if (run != null)
      say(
        `${runName(run)} for ${request.kind} ${run.status}, and Mason lists no unexpired build of ${request.appId} for ${request.platform} from it; requesting another`
      )
    return { run: await requestNew(), remembered: false }
  })
  // Each platform's own wait on the shared run.
  return await once(`${slot}|${request.platform}`, async () => {
    let { run } = shared
    if (
      shared.remembered &&
      !UNDER_WAY.has(run.status) &&
      shared.listed !== request.platform &&
      !(await listsBuildOf(base, run, request, { ...asked, clock }))
    ) {
      say(
        `${runName(run)} for ${request.kind} ${run.status}, and Mason lists no unexpired build of ${request.appId} for ${request.platform} from it; requesting another`
      )
      run = await once(`${slot}|again`, requestNew)
    }
    ;({ run } = await followForBuild(
      base,
      run,
      { appId: request.appId, platform: request.platform, variant: null },
      { ...asked, clock, pollMs, waitMs }
    ))
    // Mason's answer to a request has no commit_sha, and is what is handed back when the build was listed at the first look.
    if (run.commit_sha == null)
      run = await read(`${base}/api/v2/runs/${encodeURIComponent(run.id)}`, {
        ...asked,
        what: runName(run)
      })
    if (!atCommit(run.commit_sha, request.commit))
      throw new HarnessFault(
        `${runName(run)} was made for ${request.kind} at ${short(run.commit_sha)}, and the run needs ${short(request.commit)}`
      )
    return run
  })
}

/**
 * Whether Mason still lists a build of `request`'s app and platform (any
 * variant) from `run` whose `expiresAt`, when given, is still ahead.
 */
async function listsBuildOf(
  base,
  run,
  request,
  { key, fetchFn, sleep, say, clock }
) {
  const query = new URLSearchParams({
    run: run.id,
    app: request.appId,
    platform: request.platform,
    limit: '500'
  })
  const listed = await read(`${base}/api/v2/builds?${query}`, {
    key,
    fetchFn,
    sleep,
    say,
    what: `the builds of ${runName(run)}`
  })
  const now = clock()
  return (Array.isArray(listed) ? listed : (listed?.builds ?? [])).some(
    row =>
      row.app === request.appId &&
      row.platform === request.platform &&
      (row.run == null || row.run === run.id) &&
      !(Date.parse(row.expiresAt) <= now)
  )
}

/** Mason's statuses for a stage that ended without its builds. */
const STAGE_FAILED = new Set([
  'failed',
  'cancelled',
  'timed_out',
  'interrupted'
])

/** Whether `stage` builds `platform`: a part of its name is the platform (Mason names a parallel sequence's stage `<group>/<member>/<stage>`, as build/ios/archive). */
const stageFor = (stage, platform) =>
  typeof stage?.name === 'string' &&
  stage.name.split(/[/_-]/).includes(platform)

/** The first stage of `run` that builds one of `platforms` and ended without its build, or undefined. */
export const failedStage = (run, platforms) =>
  (run.stages ?? []).find(
    stage =>
      STAGE_FAILED.has(stage?.status) &&
      platforms.some(platform => stageFor(stage, platform))
  )

/** The reason Mason gives a run past its workflow's timeout, which it stops as a cancelled one (`cancel` set) before the run ends `timed_out`. */
const TIMED_OUT = 'The run passed its workflow timeout'

/** Whether someone cancelled `run` (ended so, or with `cancel` set by no timeout) and no stage of `platform` failed by itself: another run may well build it. */
const stoppedFor = (run, platform) =>
  run.status !== 'timed_out' &&
  run.reason !== TIMED_OUT &&
  (run.status === 'cancelled' || Boolean(run.cancel)) &&
  !(run.stages ?? []).some(
    stage =>
      stage?.status !== 'cancelled' &&
      STAGE_FAILED.has(stage?.status) &&
      stageFor(stage, platform)
  )

/** The builds Mason lists of `run` for `appId` and `platform` (`rows`), and the one of `variant` ('' the default; null any), or undefined. */
async function listedOf(
  base,
  run,
  { appId, platform, variant },
  { key, fetchFn, sleep, say }
) {
  const query = new URLSearchParams({
    run: run.id,
    app: appId,
    platform,
    ...(variant == null ? {} : { variant }),
    limit: '500'
  })
  const listed = await read(`${base}/api/v2/builds?${query}`, {
    key,
    fetchFn,
    sleep,
    say,
    what: `the builds of ${runName(run)}`
  })
  const rows = (Array.isArray(listed) ? listed : (listed?.builds ?? [])).filter(
    row =>
      row.app === appId &&
      row.platform === platform &&
      (row.run == null || row.run === run.id)
  )
  return {
    rows,
    build: rows.find(row => variant == null || (row.variant ?? '') === variant)
  }
}

/**
 * Follows `run` until Mason lists a (ready) build of it for `wanted`'s app id,
 * platform and variant, or until it ends, every `pollMs`, each change of
 * status said: `{ run, build, rows }`, `build` undefined for a run that
 * published without it. The run's other stages are never waited for. A stage
 * of the platform that failed while the run goes on is Blocked at once naming
 * it; a run that ended other than succeeded or unstable with no such build,
 * Blocked by its reason. Mason runs one run of a workflow per branch at a
 * time, so a run may wait behind another: one still queued past `waitMs`, or
 * without the build `waitMs` after it was first seen past queued, is a harness
 * fault naming the run, which is left as it is. `blocked(reason, { platform,
 * mason, cancelled, stopped })` makes the Blocked: gapOf for a variant's run
 * (signing only from what Mason wrote of the platform, never for a cancelled
 * run or stage), a plain Blocked for an ordinary build's (buildRuns.mjs
 * obtainBuild), which looks for another run when someone stopped this one (stoppedFor).
 */
export async function followForBuild(
  base,
  run,
  wanted,
  { key, fetchFn, sleep, say, clock, pollMs, waitMs, blocked = gapOf }
) {
  const asked = { key, fetchFn, sleep, say }
  // Since when the run has been queued, as far as this follower knows, or has been seen past it.
  let since = clock()
  let status = run.status
  for (;;) {
    const { rows, build } = await listedOf(base, run, wanted, asked)
    if (build != null) {
      if (UNDER_WAY.has(run.status))
        say(
          `${runName(run)} is still ${run.status}, and has published its ${wanted.platform} build of ${wanted.appId}: taken without waiting for its other stages`
        )
      return { run, build, rows }
    }
    if (!UNDER_WAY.has(run.status)) {
      if (!PUBLISHED.has(run.status))
        throw blocked(
          `${runName(run)} ended ${run.status}: ${endReason(run)}`,
          {
            platform: wanted.platform,
            mason: masonSaid(run, wanted.platform),
            cancelled: run.status === 'cancelled',
            stopped: stoppedFor(run, wanted.platform)
          }
        )
      return { run, rows }
    }
    const stage = failedStage(run, [wanted.platform])
    if (stage != null)
      throw blocked(
        `${runName(run)} is still ${run.status}, and its ${wanted.platform} stage ${stage.name} ${stage.status}${typeof stage.reason === 'string' && stage.reason !== '' ? `: ${stage.reason}` : ''}`,
        {
          platform: wanted.platform,
          mason: masonSaid(run, wanted.platform, [stage]),
          cancelled: stage.status === 'cancelled',
          stopped: stoppedFor(run, wanted.platform)
        }
      )
    if (clock() - since >= waitMs)
      throw new HarnessFault(
        run.status === 'queued'
          ? `${runName(run)} never started: it was still queued after ${Math.round(waitMs / 60_000)} minutes, and another run of its branch may hold it; it is left queued`
          : `${runName(run)} was still ${run.status} after ${Math.round(waitMs / 60_000)} minutes with no ${wanted.platform} build of ${wanted.appId}; it is left running`
      )
    await sleep(pollMs)
    run = await read(`${base}/api/v2/runs/${encodeURIComponent(run.id)}`, {
      ...asked,
      what: `${runName(run)}`
    })
    if (run.status !== status) {
      if (status === 'queued') since = clock()
      say(`${runName(run)}: ${(status = run.status)}`)
    }
  }
}

/**
 * The build `run` published of `appId` for `platform` and `variant` ('' the
 * default; null any, for its build number), listed by run
 * (`GET /api/v2/builds?run=…`), with its download URL as findBuild hands one.
 * A run still under way with none of that variant yet is followed until it
 * lists one or ends (followForBuild). None of that variant from an ended run
 * is Blocked VARIANT_GAP.
 */
export async function buildOfRun(
  run,
  {
    origin,
    key,
    appId,
    platform,
    variant = '',
    fetchFn = fetch,
    sleep,
    say = () => {},
    clock = () => Date.now(),
    pollMs = BUILD_POLL_MS,
    waitMs = BUILD_WAIT_MS
  }
) {
  const base = String(origin).replace(/\/+$/, '')
  const wanted = { appId, platform, variant }
  let { rows, build } = await listedOf(base, run, wanted, {
    key,
    fetchFn,
    sleep,
    say
  })
  if (build == null && UNDER_WAY.has(run.status))
    ({ run, rows, build } = await followForBuild(base, run, wanted, {
      key,
      fetchFn,
      sleep,
      say,
      clock,
      pollMs,
      waitMs
    }))
  if (build == null) {
    const named =
      variant == null ? 'any' : variant === '' ? 'default' : `${variant}`
    const others = [...new Set(rows.map(row => row.variant || 'default'))]
    throw new Blocked(
      `${VARIANT_GAP}: ${runName(run)} ended ${run.status} and published no ${named} build of ${appId} for ${platform}${others.length === 0 ? '' : ` (only ${others.join(', ')})`}`
    )
  }
  say(
    `Mason build ${build.id} of ${appId} (${platform}${(build.variant ?? '') === '' ? '' : `, ${build.variant}`}) from ${runName(run)}: ${build.version} (${build.buildNumber})`
  )
  return {
    ...build,
    url: `${base}${build.download ?? `/api/v2/builds/${build.id}/download`}`
  }
}

/** The build of `request`'s run for `variant`: variantRun, then buildOfRun. */
export async function variantBuild(request, { variant = '', ...options }) {
  const run = await variantRun(request, options)
  return await buildOfRun(run, {
    ...options,
    appId: request.appId,
    platform: request.platform,
    variant
  })
}
