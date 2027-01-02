// The app a role's device runs: the Mason build for the caller's app id,
// made at exactly the commit the run needs, on its refs (buildRefs.mjs; `GET /api/v2/builds`
// on the run's Mason target, mason.mjs),
// handed by its download URL (`GET /api/v2/builds/:id/download`, with the
// target's key as a bearer header) to the Mason client's `installApp` on the
// device's own node, which
// fetches it and skips it when that ETag is installed already; a build
// Android refuses as a downgrade is installed again after an uninstall of
// that app id, on a device the run holds the lease for. Then the app is
// pointed at the stack: `clearState` (not on a fresh cloud phone), the develop build's server link, and
// `killApp` and `launchApp`, so its fresh launch talks to the stack; a
// `killApp` or `launchApp` that fails is tried once more after the device is
// re-attached.
//
// A network blip is ridden out (netRetry.mjs): the builds lookup is asked
// again when the fetch fails on the network or Mason's gateway answers 502,
// 503 or 504, and `installApp` is asked again when the hub's own download of
// the build fails on the network or gets one of those, or the hub does not
// answer; an install is safe to repeat, as the hub skips a build whose ETag
// it installed already. Any other answer fails at once.
import { join } from 'node:path'

import { rememberedRuns, VARIANT_RUNS_FILE } from './appVariants.mjs'
import {
  atCommit,
  FULL_COMMIT,
  GIVE_A_BRANCH,
  RELEASE_BRANCH
} from './buildRefs.mjs'
import { MasonRefused, read, workflowFor } from './buildRuns.mjs'
import {
  BACKOFF_MS,
  describe,
  networkFailure,
  RETRY_STATUSES,
  withRetries
} from './netRetry.mjs'
import { Blocked, HarnessFault } from './secrets.mjs'

/**
 * The app kind a device launches among the spec's kinds, as the harness
 * reads it: the one ending in the Mason platform its builds are for
 * (platformOf's `builds`: `teamstation-ios` on ios, `teamstation-tvos` on
 * tvos).
 */
export function appKindFor(kinds, builds) {
  if (builds == null) return undefined
  const found = kinds.filter(kind => kind.endsWith(`-${builds}`))
  return found.length === 1 ? found[0] : undefined
}

/** The platform suffixes an app kind may carry: a phone's, and a TV's (`tvos`). */
const KIND_SUFFIX = /-(ios|android|tvos)$/

/** The platform a surface runs on (`ios-app` ios, `android-app` android), else undefined. */
export const surfacePlatform = surface =>
  /^(ios|android)(-|$)/.exec(String(surface ?? ''))?.[1]

/**
 * The kinds among `kinds` a run on `surface` needs ids for: those whose
 * suffix (-ios, -android) is the surface's platform, those of `platforms`
 * (its device roles' suffixes, an Apple TV's -tvos), and every kind with no
 * suffix.
 */
export function appsFor(kinds, surface, platforms = []) {
  const wanted = new Set(
    [surfacePlatform(surface), ...platforms].filter(Boolean)
  )
  return (kinds ?? []).filter(kind => {
    const suffix = KIND_SUFFIX.exec(kind)?.[1]
    return suffix == null || wanted.has(suffix)
  })
}

/** The gap a hold-build app kind is Blocked with: the hold build is not an app variant the runner requests (appVariants.mjs). */
export const VARIANT_GAP = 'mason-gap:test-build-variant'

/**
 * The app kinds that name a build variant, kind to the Mason build parameter
 * that makes it: TeamStation's `teamstation-hold-ios` and
 * `teamstation-hold-android` are a develop build made with `holdInputStrip`
 * (its Masonfile), published under its own `holdInputStrip` variant. They
 * are not among the app variants the runner requests a Mason run of
 * (appVariants.mjs APP_VARIANTS).
 */
export const BUILD_VARIANTS = {
  'teamstation-hold-ios': 'holdInputStrip',
  'teamstation-hold-android': 'holdInputStrip'
}

/** The VARIANT_GAP reason for a spec's app kinds, or undefined when none names a build variant. */
export function variantGap(kinds) {
  const variants = (kinds ?? []).filter(kind => BUILD_VARIANTS[kind] != null)
  if (variants.length === 0) return undefined
  const params = [...new Set(variants.map(kind => BUILD_VARIANTS[kind]))]
  return `${VARIANT_GAP}: ${variants.join(' and ')} name${variants.length === 1 ? 's' : ''} a Mason build made with ${params.join(' and ')}, which is not an app variant the runner requests a Mason run of (appVariants.mjs)`
}

/** Mason's error status, which fails the lookup unless it is a gateway's (RETRY_STATUSES). */
class MasonAnswered extends Blocked {
  constructor(status, appId) {
    super(`Mason answered ${status} for the builds of ${appId}`)
    this.status = status
  }
}

/** No build of the app at the commit on any ref: Blocked, which the runner answers by requesting one (buildRuns.mjs). */
export class NoBuild extends Blocked {
  constructor(reason) {
    super(reason)
    this.missing = true
  }
}

/** Builds on the ref, none at the commit (the ref moved on, or its build lags): a harness fault, which the runner answers by requesting one. */
export class LaggingBuild extends HarnessFault {
  constructor(reason) {
    super(reason)
    this.missing = true
  }
}

/** Says a retry of `what`. */
const retrySaid =
  (say, what) =>
  ({ attempt, of, waitMs, why }) =>
    say(
      `${what} failed (${why}); retry ${attempt} of ${of} in ${waitMs / 1000} s`
    )

/**
 * The most builds one answer of Mason's builds API lists (its `limit`
 * cap). The API takes no commit to ask by and no cursor to page with, so a
 * build older than the newest this many on the ref is out of reach.
 */
export const MASON_LIST_LIMIT = 500

/**
 * The newest build of `appId` for `platform` made at `commit` (the commit
 * the run needs, in full: buildRefs.mjs atCommit), on the first of `refs`
 * that lists one: its default variant (`variant` empty), never a named
 * variant the same run published beside it. A ref that is a full commit lists
 * that commit's builds on every branch but master, whose builds are for
 * production: the TV app has the same id there. Each lookup asks for the newest
 * MASON_LIST_LIMIT, the most Mason lists. With none on any ref: only
 * variants' builds at the commit is NoBuild, since a listing reached it; else
 * a full answer for one of `branches` (those a run may be requested on; every
 * ref by default), or for a commit that was the only ref (no branch may be
 * asked after it: the fault says how to give one), is a harness
 * fault, since the build may be older than it lists, where one for any other
 * branch is only said; else builds on a branch
 * but none at `commit` (the branch moved on, or its build lags) is
 * LaggingBuild naming both commits; else NoBuild naming the app, the platform
 * and the refs. A lookup that fails on the network,
 * or that Mason's gateway answers 502, 503 or 504, is asked again after
 * each of BACKOFF_MS; once they run out, a network failure is a harness
 * fault naming the last error. Any other error status blocks at once.
 * A build a variant's run made (chatBench 'true', or a seat other than
 * production: isOrdinaryRun, its run read once per call) is passed over for
 * the next at the commit; only such builds there is NoBuild, so an ordinary
 * run is requested. A key Mason refuses the run's read (a builds-only key)
 * judges the run by what this runner recorded of it (variant-runs.json in
 * `stateDir`, the variant runs it requested): one recorded as a variant is
 * passed over, any other taken as ordinary, and said so: another machine's
 * variant run cannot be told apart with such a key, and ordinary app rows
 * never block on it.
 */
export async function findBuild({
  origin,
  key,
  appId,
  platform,
  refs,
  branches = refs,
  commit,
  stateDir,
  fetchFn = fetch,
  say = () => {},
  sleep
}) {
  const base = String(origin).replace(/\/+$/, '')
  const short = value => String(value ?? '').slice(0, 7)
  // Each run a candidate came from, read once per call.
  const runs = new Map()
  // The runs this runner requested, read once per call, when a run's read is refused.
  let own
  const ownRuns = () => (own ??= rememberedRuns(stateDir))
  const ordinaryRun = async row => {
    if (row.run == null || row.run === '') return true
    if (!runs.has(row.run)) {
      const reading = readRun(base, row, {
        key,
        appId,
        fetchFn,
        sleep,
        say,
        ownRuns,
        stateDir
      })
      reading.catch(() => undefined)
      runs.set(row.run, reading)
    }
    const run = await runs.get(row.run)
    if (run === REFUSED_RUN) return true
    return isOrdinaryRun(run, row, appId)
  }
  // Why each ref gave no build, by what it comes to once every ref is asked.
  let outOfReach
  let fromVariants
  let lagging
  for (const [index, ref] of refs.entries()) {
    const byCommit = FULL_COMMIT.test(ref)
    const limit = String(MASON_LIST_LIMIT)
    // The default variant alone (`variant=`, the file a stage published with none): a run's named variants are builds at the same commit.
    const query = new URLSearchParams(
      byCommit
        ? { app: appId, platform, variant: '', limit }
        : { app: appId, platform, branch: ref, variant: '', limit }
    )
    const ask = async () => {
      const reply = await fetchFn(`${base}/api/v2/builds?${query}`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(60_000)
      })
      if (!reply.ok) throw new MasonAnswered(reply.status, appId)
      return await reply.json()
    }
    const retryable = ({ error }) =>
      error == null
        ? undefined
        : error instanceof MasonAnswered
          ? RETRY_STATUSES.has(error.status)
            ? `Mason answered ${error.status}`
            : undefined
          : networkFailure(error)
    let body
    try {
      body = await withRetries(ask, {
        retryable,
        sleep,
        onRetry: retrySaid(
          say,
          `asking Mason for the builds of ${appId} on ${ref}`
        )
      })
    } catch (error) {
      if (!(error instanceof MasonAnswered) && networkFailure(error) != null)
        throw new HarnessFault(
          `Mason did not answer for the builds of ${appId} on ${ref}, ${BACKOFF_MS.length + 1} tries: ${describe(error)}`
        )
      throw error
    }
    // Newest first, as Mason lists them; a full answer may leave older builds out.
    const listed = Array.isArray(body) ? body : (body?.builds ?? [])
    const window =
      listed.length >= MASON_LIST_LIMIT
        ? ` among the newest ${MASON_LIST_LIMIT} Mason lists (it takes no commit to ask by)`
        : ''
    // A Mason that does not filter by variant lists them all: a named variant is kept out here too.
    const builds = listed.filter(
      row =>
        row.app === appId &&
        row.platform === platform &&
        (row.variant ?? '') === '' &&
        (!byCommit ||
          (row.branch !== RELEASE_BRANCH && atCommit(row.commit, ref)))
    )
    // Said when a later ref is asked; the last ref's reason is the error's.
    const goOn = reason => {
      if (index < refs.length - 1) say(reason)
    }
    // A full answer: the build may be out of reach, not missing, and is not requested again, unless the request would go elsewhere.
    const beyond = reason => {
      if (byCommit || branches.includes(ref)) {
        outOfReach ??= new HarnessFault(reason)
        goOn(reason)
      } else say(reason)
    }
    if (builds.length === 0) {
      // A commit older than the newest builds Mason lists is out of reach, not without a build, unless its branches are asked too.
      if (window !== '') {
        const reason = `no Mason build of ${appId} for ${platform} at ${short(ref)}${window}`
        if (!byCommit) beyond(reason)
        else if (refs.length === 1)
          beyond(
            `${reason}, and no branch to look it up or request it on: none on origin but master holds the commit, and the checkout is detached or on master; ${GIVE_A_BRANCH}`
          )
        else goOn(reason)
      } else say(`no Mason build of ${appId} for ${platform} on ${ref}`)
      continue
    }
    // The builds at the commit, newest first, less those a variant's run made (a bench or per-stack build of the same app).
    let build
    let variants = 0
    for (const row of builds.filter(candidate =>
      atCommit(candidate.commit, commit)
    )) {
      if (await ordinaryRun(row)) {
        build = row
        break
      }
      variants += 1
    }
    if (build == null && variants > 0) {
      fromVariants ??= new NoBuild(
        `the ${variants} Mason build${variants === 1 ? '' : 's'} of ${appId} (${platform}) at ${short(commit)} came from variant runs (chatBench, or a seat other than production), none from the build workflow's default params`
      )
      goOn(fromVariants.message)
      continue
    }
    if (build == null) {
      const reason = `the Mason build of ${appId} (${platform}, ${ref}) is at ${short(builds[0].commit)}, the run needs ${short(commit)}`
      if (window !== '')
        beyond(`${reason}, and none at ${short(commit)}${window}`)
      else {
        lagging ??= new LaggingBuild(reason)
        goOn(reason)
      }
      continue
    }
    say(
      `Mason build ${build.id} of ${appId} (${platform}, ${ref}): ${build.version} (${build.buildNumber}) at ${short(build.commit)}, the run needs ${short(commit)}`
    )
    return {
      ...build,
      url: `${base}${build.download ?? `/api/v2/builds/${build.id}/download`}`
    }
  }
  throw (
    fromVariants ??
    outOfReach ??
    lagging ??
    new NoBuild(
      `no Mason build of ${appId} for ${platform} on ${refs.join(' or ')}`
    )
  )
}

/** The gap a build whose run records no params is Blocked by: an ordinary build cannot be told from a variant's. */
export const RUN_PARAMS_GAP = 'mason-gap:run-params'

/** The build workflow's parameters as a run with none recorded takes them (TeamStation's Masonfile.ts: seat, chatBench). */
export const DEFAULT_BUILD_PARAMS = Object.freeze({
  seat: 'production',
  chatBench: 'false'
})

/** What readRun answers for a run Mason refuses to read to the key. */
const REFUSED_RUN = Symbol('refused run')

/**
 * The run that published `row` (`GET /api/v2/runs/:id`). A refusal is the
 * run as this runner recorded it (`ownRuns`, its variant runs), else
 * REFUSED_RUN (taken as ordinary), said with its reason either way.
 */
async function readRun(
  base,
  row,
  { key, appId, fetchFn, sleep, say, ownRuns, stateDir }
) {
  try {
    return await read(`${base}/api/v2/runs/${encodeURIComponent(row.run)}`, {
      key,
      fetchFn,
      sleep,
      say,
      what: `the run ${row.run} of build ${row.id} of ${appId}`
    })
  } catch (error) {
    if (!(error instanceof MasonRefused)) throw error
    const recorded = ownRuns().get(row.run)
    const where =
      stateDir == null ? VARIANT_RUNS_FILE : join(stateDir, VARIANT_RUNS_FILE)
    if (recorded != null) {
      const variant = !isOrdinaryRun(recorded, row, appId)
      say(
        `${error.message}: build ${row.id} of ${appId} is judged by its run as this runner requested it (${where}: ${recorded.workflow}, ${JSON.stringify(recorded.params)}), ${variant ? 'a variant run, passed over' : "the build workflow's default"}`
      )
      return recorded
    }
    say(
      `${error.message}: build ${row.id} of ${appId} is taken as the build workflow's default (${RUN_PARAMS_GAP} unchecked: this runner requested no variant run ${row.run} (${where}), and another machine's variant run cannot be told apart with a key that cannot read runs)`
    )
    return REFUSED_RUN
  }
}

/**
 * Whether `run` is the workflow that publishes builds for the build's
 * platform (`workflow`, buildRuns.mjs workflowFor: `tvos` for a tvOS build,
 * else `build`) with its default params: each missing
 * key read as DEFAULT_BUILD_PARAMS has it (Mason records a run's params as
 * requested, a branch-polled run's as `{}`). A run made with chatBench 'true',
 * holdInputStrip (its builds are published under that variant alone) or a seat
 * other than production made a variant. A run record with no
 * params object is Blocked RUN_PARAMS_GAP, rather than risk the wrong build.
 */
export function isOrdinaryRun(
  run,
  row = {},
  appId = row.app,
  workflow = workflowFor(row.platform)
) {
  const params = run?.params
  if (params == null || typeof params !== 'object' || Array.isArray(params))
    throw new Blocked(
      `${RUN_PARAMS_GAP}: Mason's run ${run?.id ?? row.run} of build ${row.id} of ${appId} records no params, so an ordinary build cannot be told from a variant's`
    )
  if ((run.workflow ?? 'build') !== workflow) return false
  const seat =
    params.seat == null || params.seat === ''
      ? DEFAULT_BUILD_PARAMS.seat
      : String(params.seat)
  const chatBench =
    params.chatBench == null
      ? DEFAULT_BUILD_PARAMS.chatBench
      : String(params.chatBench)
  return (
    seat === DEFAULT_BUILD_PARAMS.seat &&
    chatBench !== 'true' &&
    String(params.holdInputStrip) !== 'true'
  )
}

/** Android's refusal of a build older than the one the device holds. */
const DOWNGRADE = /INSTALL_FAILED_VERSION_DOWNGRADE/

/** A download that failed short of the network: the hub's disk, which a retry does not mend. */
const DISK = /no space left|ENOSPC|read-only file system/i

/**
 * Why an `installApp` failed on the network, or undefined. The hub
 * downloads the build itself: a download that fails on the network or ends
 * short is DEVICE_ERROR `install: download …`, and one Mason's gateway
 * answers 502, 503 or 504 is USAGE with that `details.status`. A hub that
 * did not answer is DAEMON_UNAVAILABLE. Any other error is the install's own.
 */
export function installNetworkFailure(error) {
  const reason = String(error?.reason ?? error?.message ?? '')
  if (
    error?.code === 'DEVICE_ERROR' &&
    /install: download /.test(reason) &&
    !DISK.test(reason)
  )
    return `the hub's download: ${reason.replace(/^.*install: download \S+: /, '')}`
  if (
    error?.code === 'USAGE' &&
    RETRY_STATUSES.has(Number(error?.details?.status))
  )
    return `Mason answered the hub ${error.details.status}`
  if (error?.code === 'DAEMON_UNAVAILABLE')
    return `the hub did not answer: ${reason}`
  return networkFailure(error)
}

/** Whether `lease` is this run's lease on `device`: the same device, by its id with or without the hub. */
export function holdsLease(lease, device) {
  if (lease?.device == null || device?.id == null) return false
  const bare = id => String(id).split('@')[0]
  return bare(lease.device) === bare(device.id)
}

/**
 * Installs the build through the device's hub; answers whether its ETag was
 * installed already. A shared phone can hold a newer build of the app than
 * the run's (Android refuses it, INSTALL_FAILED_VERSION_DOWNGRADE): on a
 * device the run holds the lease for (`lease`), that app id alone is
 * uninstalled and the build installed again, which is said. With
 * `keepData` (a second install over the first, whose data the scenario
 * keeps) nothing is uninstalled: a downgrade fails, naming the build's
 * version and the one installed (`installed`). An install
 * that failed on the network (installNetworkFailure) is asked again after
 * each of BACKOFF_MS, and the last error fails it once they run out. Any
 * other failure, or a device the run holds no lease for, fails the install.
 */
export async function installBuild(
  device,
  build,
  { key, appId, lease, keepData = false, installed, say = () => {}, sleep }
) {
  const request = {
    url: build.url,
    headers: { Authorization: `Bearer ${key}` },
    appId
  }
  const install = async () =>
    await withRetries(async () => await device.installApp(request), {
      retryable: ({ error }) =>
        error == null ? undefined : installNetworkFailure(error),
      sleep,
      onRetry: retrySaid(say, `installApp ${appId} on ${device.id}`)
    })
  let answer
  try {
    answer = await install()
  } catch (error) {
    if (keepData && DOWNGRADE.test(String(error?.message))) {
      const held =
        installed == null
          ? 'a newer build'
          : `build ${installed.id}, ${installed.version} (${installed.buildNumber})`
      throw new HarnessFault(
        `installApp ${appId} over the installed app, keeping its data: ${device.id} refused build ${build.id}, ${build.version} (${build.buildNumber}), as a downgrade of ${held}; nothing was uninstalled`
      )
    }
    if (!DOWNGRADE.test(String(error?.message)) || !holdsLease(lease, device))
      throw error
    say(
      `installApp ${appId}: ${device.id} holds a newer build (INSTALL_FAILED_VERSION_DOWNGRADE); uninstalling ${appId} and installing build ${build.id} again`
    )
    await device.uninstallApp(appId)
    answer = await install()
  }
  const cached = answer?.cached === true
  say(
    cached
      ? `installApp ${appId}: cached (ETag ${answer.etag ?? '?'})`
      : `installApp ${appId}: installed build ${build.id}`
  )
  return { cached, etag: answer?.etag }
}

/** Mason's (maestro-d's) answer when a physical iOS device cannot have its app's state cleared. */
const NO_CLEAR_STATE = /clearState on real iOS devices requires --app-file/

/** The develop build's own test-control scheme: the TV app's on tvOS, the phone app's elsewhere (TeamStation's Masonfile.ts). */
export const developScheme = builds =>
  builds === 'tvos' ? 'teamstationtv-develop' : 'teamstation-develop'

/** The develop build's link that keeps `origin` as its server for the next launch. */
export const serverLink = (origin, builds) =>
  `${developScheme(builds)}://server?origin=${encodeURIComponent(origin)}`

/** How long the app is given to keep the server after its link opens, before it is killed. */
export const LINK_SETTLE_MS = 3000

/**
 * Runs `name` (`killApp` or `launchApp`) on the device. A failure is tried
 * once more on the device `reattach` answers, a fresh driver session (a
 * WebDriverAgent that dropped its connection mid-sequence answers EOF), which
 * is said; a second failure, or a first with no `reattach`, fails the run
 * with a harness message naming the step, the device and both errors.
 */
async function appStep(state, name, { appId, reattach, say }) {
  const message = error =>
    error instanceof Error ? error.message : String(error)
  try {
    await state.device[name]({ appId })
  } catch (error) {
    if (reattach == null)
      throw new HarnessFault(
        `${name} ${appId} failed on ${state.device.id} while pointing the app at the stack: ${message(error)}`
      )
    say(
      `${name} ${appId} failed on ${state.device.id} (${message(error)}); re-attaching and trying once more`
    )
    let again
    try {
      state.device = await reattach()
      await state.device[name]({ appId })
      return
    } catch (second) {
      again = second
    }
    throw new HarnessFault(
      `${name} ${appId} failed twice on ${state.device.id} while pointing the app at the stack, re-attached between: ${message(error)}; then ${message(again)}`
    )
  }
}

/**
 * Points the app at the stack so that its next fresh launch talks to it:
 * `clearState` first, as it wipes the app's storage and with it any server
 * kept before; then `openLink` the develop build's server link, which keeps
 * the stack's origin for the next launch and changes nothing now (the app
 * says "Server set to <host>. Restart TeamStation to use it."); then
 * `killApp` and `launchApp`, a fresh launch that reads it and shows the
 * stack's sign-in. The order is the same on every platform: on Android the
 * kill (a force-stop) also ends the task the link opened, alert and all, so
 * the launch starts a new one from the launcher, without the link. A
 * physical iPhone or iPad whose app maestro-d cannot reset keeps its state,
 * which is said. A `killApp` or `launchApp` that fails is tried once more on
 * the device `reattach` answers; a second failure fails the run with a
 * harness message. A `fresh` device (a cloud phone, launched for this run
 * with the app just installed) has no state to clear, and Device Farm
 * refuses clearState, so it is skipped there, which is said. `onStep` hears
 * each step as it begins (clearState, serverLink, launch), for the run's
 * setupFailed. With `keepData` (a second install over the first) the
 * app's state is kept: no clearState, which is said. Answers the device the
 * launch ran on.
 */
export async function pointAtStack(
  device,
  {
    appId,
    origin,
    builds,
    reattach,
    fresh = false,
    keepData = false,
    onStep = () => {},
    say = () => {},
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  }
) {
  onStep('clearState')
  if (keepData)
    say(
      `clearState ${appId}: skipped, the app keeps the data of the build installed before`
    )
  else if (fresh)
    say(
      `clearState ${appId}: skipped on a cloud phone, launched fresh for this run`
    )
  else {
    say(`clearState ${appId}`)
    try {
      await device.clearState({ appId })
    } catch (error) {
      if (!NO_CLEAR_STATE.test(String(error?.message))) throw error
      say(
        `clearState ${appId}: not available on a physical iOS device, whose installed app maestro-d cannot reset; the app keeps its state`
      )
    }
  }
  const link = serverLink(origin, builds)
  onStep('serverLink')
  say(`openLink ${link}`)
  // A cloud phone's Appium driver opens a custom-scheme link only into a
  // named package (maestro-d #35), and nothing has launched the app yet. Only
  // there: a hub before #35 refuses openLink's unknown appId field.
  await device.openLink(fresh ? { link, appId } : { link })
  await sleep(LINK_SETTLE_MS)
  const state = { device }
  onStep('launch')
  say(`killApp ${appId}`)
  await appStep(state, 'killApp', { appId, reattach, say })
  say(`launchApp ${appId}`)
  await appStep(state, 'launchApp', { appId, reattach, say })
  return state.device
}
