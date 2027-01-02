// The app build a device role installs, requested when Mason has none.
//
// The runner first looks the build up (apps.mjs findBuild). When Mason has
// no build of the app at the commit the run needs, it asks for one with the
// build key (mason.mjs buildKeyOf; docs/api.md §4 Runs and §14 Builds):
//
//   1 follow   a run of the platform's workflow (workflowFor: `tvos` for a
//              tvOS build, the Masonfile's request-only workflow that alone
//              publishes the TV app; `build` for iOS and Android) of project
//              teamstation already queued or running at exactly that commit
//              with the workflow's default params, never a variant's
//              (`GET /api/v2/runs`), when the key may list runs: on any
//              branch but master for an app named by its commit, on its
//              branch for one named by that (buildRefs.mjs); of several, a
//              running one, then one on the branch preferred, and a queued one
//              of a branch the app is not requested on only when none of its
//              own is idle (toFollow). One whose stage of the platform
//              needed has failed already is passed over on any branch: it
//              may go on for hours with its other platform, which still
//              takes its build from it. A run being cancelled is no run under
//              way: neither followed nor waited behind. One cancelled while
//              it is followed, without the build, as another lane cancels its
//              run once it has its own platform's build, sends the runner
//              back to this step; else
//   2 request  one: `POST /api/v2/runs` with the project, that workflow,
//              the commit, the branch and the seat `production`, a
//              string (the TeamStation Masonfile's `seat`: a branch other
//              than master left on production builds the develop app
//              against the standing develop environment; the run points the
//              app at its stack itself). A run is never requested without a
//              branch: the Masonfile reads a missing branch as master and
//              builds the production app. Mason runs one run of a workflow
//              per branch at a time, so of the branches the app may be built
//              on (buildRefs.mjs resolveAppBuild: develop a second one only
//              for its own tip) it is the first with no
//              run of the workflow under way, else the first, and the run
//              ahead is named (branchFor); with no branch, the run is Blocked
//              naming `--build-ref <branch>`, or saying to fetch a commit the
//              checkout lacks. Nor is one requested on master
//              (RELEASE_BRANCH): there the Masonfile's `release` and `play`
//              stages, whose `when` is master on seat production, would
//              upload the build to TestFlight or Google Play; a master
//              build no run is under way for is Blocked saying so. A 403 is Blocked mason-gap:build-trigger-key: the
//              key may not request runs, and no other key is tried. Any
//              other refusal is Blocked with Mason's error;
//   3 follow   the run (`GET /api/v2/runs/:id`) every BUILD_POLL_MS until
//              Mason lists a ready build of it for the app id and platform,
//              default variant (`GET /api/v2/builds?run=…`), or until it
//              ends, each change of status said (appVariants.mjs
//              followForBuild): the build is taken at once, without waiting
//              for the run's other platform's stages, which may never start.
//              A stage of the platform that fails, is cancelled or times out
//              while the run goes on is Blocked at once naming it; past
//              BUILD_WAIT_MS queued, or as long again once it has started,
//              with no build it is a harness fault naming the run, which is
//              left as it is. A run that ends other than
//              succeeded or unstable with no such build is Blocked with
//              Mason's reason and its failed stages;
//   4 build    that build, at that commit, handed back with its download URL
//              as findBuild hands one; a run that ended with none is
//              Blocked.
//
// Each (commit, app, platform) build is obtained once (`builds`, by
// buildSlot), before any device is leased: a sweep obtains every build its
// Mac items install before its Mac pass and hands them to its runs (sweep.mjs
// sweepBuilds); a lone run obtains its own before its first lease. At most one
// run is requested per commit and workflow (`requested`, by runSlot, a sweep's
// shared by all its runs): an iOS and an Android build share the same `build`
// run, a tvOS build has its own `tvos` run. Each looks for a run to follow by
// itself, so the two phone platforms end on different runs when the one under
// way can serve only one of them. A read that fails on the network
// or meets a gateway's 502, 503 or 504 is asked again (netRetry.mjs); the
// request itself never is, so a blip cannot request two runs.
import { appKindFor, findBuild, isOrdinaryRun } from './apps.mjs'
import { failedStage, followForBuild, isVariantKind } from './appVariants.mjs'
import {
  atCommit,
  FULL_COMMIT,
  GIVE_A_BRANCH,
  namedByCommit,
  NO_BRANCH,
  RELEASE_BRANCH
} from './buildRefs.mjs'
import { needOf, platformOf } from './capabilities.mjs'
import {
  BACKOFF_MS,
  describe,
  networkFailure,
  RETRY_STATUSES,
  withRetries
} from './netRetry.mjs'
import { Blocked, HarnessFault } from './secrets.mjs'

/** The Mason project that builds the TeamStation apps. */
export const BUILD_PROJECT = 'teamstation'
/** The workflow a phone build run runs. */
export const BUILD_WORKFLOW = 'build'
/** The workflow a tvOS build run runs: the Masonfile's `build` never builds the TV app. */
export const TV_WORKFLOW = 'tvos'
/** The seat a requested build is made for: a string, as the Masonfile's parameter is. */
export const BUILD_SEAT = 'production'
/** The gap a build key that may not request runs is Blocked by. */
export const TRIGGER_GAP = 'mason-gap:build-trigger-key'
/** How often a requested run is asked after. */
export const BUILD_POLL_MS = 30_000
/** How long a run is followed while it is queued, and again once it has started, before the run gives up on it. */
export const BUILD_WAIT_MS = 2 * 60 * 60_000

/** The most runs queued and running Mason holds in all, and lists in one answer. */
const UNDER_WAY_LIMIT = 100
/** A run's statuses before it ends. */
export const UNDER_WAY = new Set(['queued', 'running'])
/** The ends whose builds are published. */
export const PUBLISHED = new Set(['succeeded', 'unstable'])
const short = value => String(value ?? '').slice(0, 7)

/** The workflow whose run publishes a build for the Mason platform `platform`. */
export const workflowFor = platform =>
  platform === 'tvos' ? TV_WORKFLOW : BUILD_WORKFLOW

/** Where a requested run is held in `requested`: one per commit and workflow. */
export const runSlot = (commit, workflow) => `${commit}|${workflow}`

/** Where a build is held in `builds`: one per commit, app and Mason platform. */
export const buildSlot = (commit, appId, platform) =>
  `${commit}|${appId}|${platform}`

/** The promise `builds` holds for `slot`, obtained by `obtain` the first time it is asked for (its rejection heard here, and again by each who awaits it). */
export function obtainOnce(builds, slot, obtain) {
  if (!builds.has(slot)) {
    const promise = Promise.resolve().then(obtain)
    promise.catch(() => undefined)
    builds.set(slot, promise)
  }
  return builds.get(slot)
}

/**
/**
 * The app kinds `item`'s `role` installs, for `platform` (capabilities.mjs
 * platformOf's), each ending in the build platform's suffix (an Apple TV's
 * `tvos`): the spec's installs for the item's scenario (its first kind and
 * any second), each with that suffix, as a run takes them (run.mjs
 * installsOf); else the one kind of the suffix among the item's `apps`
 * (appKindFor); else none.
 */
export function roleKindsOf(item, role, platform) {
  const suffix = platform?.builds
  const named = item.installs?.[item.scenario]?.[role.role]
  if (Array.isArray(named) && suffix != null)
    return named.map(kind => `${kind}-${suffix}`)
  const kind = appKindFor(item.apps ?? [], suffix)
  return kind == null ? [] : [kind]
}

/** Each device role of `items` that names one class: `{ item, role, platform, kinds }` (roleKindsOf). */
export function roleInstalls(items) {
  const found = []
  for (const item of items) {
    for (const role of item.roles ?? []) {
      let platform
      try {
        platform = platformOf(needOf(role.needs ?? []).class)
      } catch {
        // A role naming no one class: its run says so.
        continue
      }
      found.push({
        item,
        role,
        platform,
        kinds: roleKindsOf(item, role, platform)
      })
    }
  }
  return found
}

/**
 * The builds `items`' device roles install (variant kinds aside), each
 * `{ appId, platform }` (Mason's platform) once: the kinds roleKindsOf names
 * (the scenario's installs, else its `apps`), their ids from `apps`.
 */
export function buildsOf(items, apps) {
  const found = new Map()
  for (const { platform, kinds } of roleInstalls(items)) {
    for (const kind of kinds) {
      // A variant kind's build comes from a run of its own (appVariants.mjs): the sweep starts it (sweep.mjs sweepVariants), and the item's run follows it.
      if (isVariantKind(kind)) continue
      const appId = apps?.[kind]
      if (typeof appId !== 'string' || appId === '') continue
      found.set(`${appId}|${platform.builds}`, {
        appId,
        platform: platform.builds
      })
    }
  }
  return [...found.values()]
}

/** Mason's error answer to a call: its status and `{ error }` message. */
export class MasonRefused extends Error {
  constructor(status, error, what) {
    super(
      `Mason answered ${status} to ${what}${error == null ? '' : `: ${error}`}`
    )
    this.status = status
    this.error = error
  }
}

/** Mason's `{ error }` message in a refusal, when it sent one. */
export async function errorOf(reply) {
  try {
    const body = await reply.json()
    return typeof body?.error === 'string' ? body.error : undefined
  } catch {
    return undefined
  }
}

/** A Mason read (GET), asked again on the network or a gateway's answer; a network failure past the retries is a harness fault. */
export async function read(url, { key, fetchFn, sleep, say, what }) {
  const ask = async () => {
    const reply = await fetchFn(url, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(60_000)
    })
    if (!reply.ok)
      throw new MasonRefused(reply.status, await errorOf(reply), what)
    return await reply.json()
  }
  const retryable = ({ error }) =>
    error == null
      ? undefined
      : error instanceof MasonRefused
        ? RETRY_STATUSES.has(error.status)
          ? `Mason answered ${error.status}`
          : undefined
        : networkFailure(error)
  try {
    return await withRetries(ask, {
      retryable,
      sleep,
      onRetry: ({ attempt, of, waitMs, why }) =>
        say(
          `${what} failed (${why}); retry ${attempt} of ${of} in ${waitMs / 1000} s`
        )
    })
  } catch (error) {
    if (!(error instanceof MasonRefused) && networkFailure(error) != null)
      throw new HarnessFault(
        `Mason did not answer ${what}, ${BACKOFF_MS.length + 1} tries: ${describe(error)}`
      )
    throw error
  }
}

/** The commit `run` is made at; the one it was requested at until Mason prepares it, which alone fills in `commit_sha`: its answer to the request has none. */
const commitOf = run => run.commit_sha ?? run.requested_commit

/** How a run is named in what is said: its number, its id and its commit. */
export const runName = run =>
  `Mason run ${run.number == null ? '' : `#${run.number} `}(${run.id}) of ${BUILD_PROJECT}${run.workflow == null || run.workflow === BUILD_WORKFLOW ? '' : ` ${run.workflow}`}${run.branch == null ? '' : ` on ${run.branch}`} at ${short(commitOf(run))}`

/** Why a run ended as it did: its reason and description, then each stage that did not succeed, with its own reason. */
export function endReason(run) {
  const parts = [run.reason, run.description].filter(
    text => typeof text === 'string' && text !== ''
  )
  for (const stage of run.stages ?? []) {
    if (['succeeded', 'skipped', 'unstable'].includes(stage?.status)) continue
    parts.push(
      `stage ${stage.name} ${stage.status}${typeof stage.reason === 'string' && stage.reason !== '' ? `: ${stage.reason}` : ''}`
    )
  }
  return parts.length === 0 ? 'Mason gave no reason' : parts.join('; ')
}

/** The project's runs of `workflow` queued or running that Mason lists for `filter`, less those being cancelled, which Mason lets others of their branch pass; undefined, said, when the key may not list runs. */
async function listUnderWay(
  base,
  filter,
  { key, workflow, fetchFn, sleep, say }
) {
  const query = new URLSearchParams({
    project: BUILD_PROJECT,
    workflow,
    ...filter
  })
  let runs
  try {
    runs = await read(`${base}/api/v2/runs?${query}`, {
      key,
      fetchFn,
      sleep,
      say,
      what: `the runs of ${BUILD_PROJECT}`
    })
  } catch (error) {
    if (!(error instanceof MasonRefused)) throw error
    say(`${error.message}; requesting a run without looking for one under way`)
    return undefined
  }
  const listed = Array.isArray(runs) ? runs : (runs?.runs ?? [])
  return listed.filter(
    run =>
      UNDER_WAY.has(run?.status) &&
      !run.cancel &&
      (run.workflow ?? BUILD_WORKFLOW) === workflow
  )
}

/**
 * Every run of `workflow` queued or running, on any branch, each once as last
 * read. Mason holds at most UNDER_WAY_LIMIT of them in all. The queued ones
 * are read first and the running ones after that answer: a run only goes from
 * queued to running, so one that starts between the two is in the second.
 */
async function everyRunUnderWay(base, asked) {
  const limit = String(UNDER_WAY_LIMIT)
  const queued = await listUnderWay(base, { status: 'queued', limit }, asked)
  if (queued == null) return []
  const running = await listUnderWay(base, { status: 'running', limit }, asked)
  return [
    ...new Map(
      [...queued, ...(running ?? [])].map(run => [run.id, run])
    ).values()
  ]
}

/** The run of `runs` that holds `branch`, a running one first; undefined when it is idle. */
const holding = (runs, branch) =>
  runs.find(run => run.branch === branch && run.status === 'running') ??
  runs.find(run => run.branch === branch)

/**
 * The branch of `branches` (at least one, preferred first) a run of
 * `workflow` is requested on. Mason runs one run of a workflow per branch at
 * a time, so it is the first with none under way, else the first, the run it
 * waits behind said. `runs` are those under way, when already read; else
 * they are read only when there are two branches to choose from.
 */
export async function branchFor(base, { branches, runs, ...asked }) {
  const underWay =
    runs ?? (branches.length > 1 ? await everyRunUnderWay(base, asked) : [])
  const chosen =
    branches.find(branch => holding(underWay, branch) == null) ?? branches[0]
  const before = holding(underWay, chosen)
  if (before != null)
    asked.say(
      `a run requested on ${chosen} waits behind ${runName(before)}, ${before.status}`
    )
  return chosen
}

/**
 * The run to follow for `platform` among `runs`, every one under way, or undefined: an
 * ordinary one of `workflow` at `commit`, a running one before a queued one,
 * which may wait long behind another of its branch, then the one whose branch
 * comes first in `branches`, any other's last. A queued one of another branch
 * is followed only when a request would wait too: none of `branches` is idle.
 * One with a stage of `platform` failed already is none to follow on any
 * branch; another platform's failure leaves it one.
 */
function toFollow(runs, { branches, commit, workflow, platform }) {
  const idle = branches.some(branch => holding(runs, branch) == null)
  const waits = run => (run.status === 'running' ? 0 : 1)
  const place = run => {
    const at = branches.indexOf(run.branch)
    return at < 0 ? branches.length : at
  }
  return runs
    .filter(
      run =>
        atCommit(commitOf(run), commit) &&
        ordinaryListed(run, workflow) &&
        failedStage(run, [platform]) == null &&
        !(idle && waits(run) && place(run) === branches.length)
    )
    .sort((a, b) => waits(a) - waits(b) || place(a) - place(b))[0]
}

/** Whether a listed run is `workflow`'s default (isOrdinaryRun); false for one listed with no params. */
function ordinaryListed(run, workflow) {
  try {
    return isOrdinaryRun(run, {}, undefined, workflow)
  } catch (error) {
    if (error instanceof Blocked) return false
    throw error
  }
}

/** Requests the run of `workflow`: `POST /api/v2/runs`, never sent twice. A 403 is TRIGGER_GAP; any other refusal Blocked with Mason's error. */
async function requestRun(
  base,
  { key, keySource, workflow, branch, commit, fetchFn }
) {
  const body = {
    project: BUILD_PROJECT,
    workflow,
    branch,
    commit,
    params: { seat: BUILD_SEAT }
  }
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
      `Mason did not answer the request of a ${BUILD_PROJECT} build at ${short(commit)}: ${describe(error)}`
    )
  }
  if (reply.status === 403) {
    const error = await errorOf(reply)
    throw new Blocked(
      `${TRIGGER_GAP}: Mason refused the build key (${keySource}) the request of a ${BUILD_PROJECT} build at ${short(commit)} (403${error == null ? '' : ` ${error}`}); the key needs the run-request permission on project ${BUILD_PROJECT}, and no other key is used`
    )
  }
  if (!reply.ok) {
    const error = await errorOf(reply)
    throw new Blocked(
      `Mason refused the request of a ${BUILD_PROJECT} build of ${branch} at ${short(commit)}: ${reply.status}${error == null ? '' : ` ${error}`}`
    )
  }
  return await reply.json()
}

/**
 * The build findBuild finds; else, when Mason has none at `lookup.commit`
 * (findBuild's NoBuild or LaggingBuild), the build of a run made for it, as
 * this module's head describes. `branches` are those a run may be requested
 * on, preferred first, and `lookup.refs` the refs beside them (buildRefs.mjs
 * resolveAppBuild): with no branch, a run that has to be requested is Blocked
 * saying why, `noBranch` (by default naming `--build-ref <branch>`); `keySource` names the key's variable;
 * `requested` (a Map) holds the one run requested for each commit and
 * workflow (runSlot), which both platforms' builds share.
 */
export async function obtainBuild(
  lookup,
  {
    branches,
    noBranch = NO_BRANCH,
    keySource,
    requested = new Map(),
    clock = () => Date.now(),
    pollMs = BUILD_POLL_MS,
    waitMs = BUILD_WAIT_MS
  }
) {
  const {
    origin,
    key,
    appId,
    platform,
    commit,
    fetchFn = fetch,
    say = () => {},
    sleep
  } = lookup
  try {
    return await findBuild({ ...lookup, branches })
  } catch (error) {
    if (error?.missing !== true) throw error
    say(`${error.message}: a build is requested`)
  }
  if (!FULL_COMMIT.test(String(commit)))
    throw new HarnessFault(
      `a build is requested at a full commit, and the run needs ${commit}`
    )
  const base = String(origin).replace(/\/+$/, '')
  const asked = { key, fetchFn, sleep, say }
  const workflow = workflowFor(platform)
  // An app named by its commit is followed on every branch but master, whose runs publish another app; one named by a branch, or only master's, there alone.
  const anywhere = namedByCommit(lookup.refs) && branches[0] !== RELEASE_BRANCH
  const runsUnderWay = async () =>
    anywhere
      ? await everyRunUnderWay(base, { ...asked, workflow })
      : ((await listUnderWay(
          base,
          { branch: branches[0], limit: '50' },
          { ...asked, workflow }
        )) ?? [])
  // The run requested for this commit, never a branch-less one: Mason's Masonfile builds master's production app for one.
  const requestOne = async runs => {
    if (branches.length === 0)
      throw new Blocked(
        `Mason has no build of ${appId} (${platform}) at ${short(commit)}, and a build run is requested only on a branch: ${noBranch}`
      )
    if (branches[0] === RELEASE_BRANCH)
      throw new Blocked(
        `Mason has no build of ${appId} (${platform}) at ${short(commit)} and no ${workflow} run under way there, and a build run is never requested on ${RELEASE_BRANCH}: its release stages would upload the build to TestFlight or Google Play; request the run by hand, or ${GIVE_A_BRANCH}`
      )
    const run = await requestRun(base, {
      key,
      keySource,
      workflow,
      branch: await branchFor(base, { ...asked, workflow, branches, runs }),
      commit,
      fetchFn
    })
    say(`requested ${runName(run)} (seat ${BUILD_SEAT}) with ${keySource}`)
    say(`${runName(run)}: ${run.status}`)
    return run
  }
  const slot = runSlot(commit, workflow)
  // A run under way to follow, else the one requested.
  const followOrRequest = async () => {
    const runs = (await runsUnderWay()).filter(
      run => !anywhere || (run.branch ?? RELEASE_BRANCH) !== RELEASE_BRANCH
    )
    const run = toFollow(runs, { branches, commit, workflow, platform })
    if (run == null)
      return await obtainOnce(
        requested,
        slot,
        async () => await requestOne(runs)
      )
    say(`following ${runName(run)}, under way already`)
    say(`${runName(run)}: ${run.status}`)
    return run
  }
  // Taken as soon as Mason lists it: the run's other platform's stages are never waited for (the live Mason may never start an Android builder).
  const publishedBy = async run =>
    await followForBuild(
      base,
      run,
      { appId, platform, variant: '' },
      {
        ...asked,
        clock,
        pollMs,
        waitMs,
        blocked: (reason, { stopped }) =>
          Object.assign(new Blocked(reason), { stopped })
      }
    )
  let ended
  while (ended == null) {
    const run = await followOrRequest()
    try {
      ended = await publishedBy(run)
    } catch (error) {
      // Another lane's run, cancelled: Mason is looked over again, since another runner that followed it may have requested one already. Never for the run requested here, which the other platform may have found under way.
      const own = await requested.get(slot)?.catch(() => undefined)
      if (error?.stopped !== true || run.id === own?.id) throw error
      say(`${error.message}: another run is looked for, else requested`)
    }
  }
  const { run, build } = ended
  if (build == null)
    throw new Blocked(
      `${runName(run)} ended ${run.status} and published no build of ${appId} for ${platform}`
    )
  if (!atCommit(build.commit, commit))
    throw new HarnessFault(
      `${runName(run)} published build ${build.id} of ${appId} at ${short(build.commit)}, and the run needs ${short(commit)}`
    )
  say(
    `Mason build ${build.id} of ${appId} (${platform}) from ${runName(run)}: ${build.version} (${build.buildNumber})`
  )
  return {
    ...build,
    url: `${base}${build.download ?? `/api/v2/builds/${build.id}/download`}`
  }
}
