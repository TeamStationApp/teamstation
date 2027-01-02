// Which app build a run installs: the commit it is built at, the branches a
// Mason run of it may be requested on, and the refs a finished one is looked
// up on. A lone run (run.mjs) and a sweep (sweep/sweep.mjs) ask once each;
// nothing else interprets --build-ref.
//
// --build-ref is read as:
//
//   nothing            the checkout's branch; on a detached checkout, the
//                      server's commit
//   40 hex characters  that commit
//   HEAD               the checkout's commit
//   4 to 39 of them    a branch when origin has one of exactly that name,
//                      else the server's commit when it starts with them,
//                      else the checkout's commit git names by them; none of
//                      those, or several commits, is Blocked, since a
//                      shortened commit taken for a branch would name the
//                      build in Mason's run list
//   anything else      a branch
//
// The app is built at the commit the server runs: a --build-ref naming another
// one is Blocked, unless --app-at-build-ref says it is on purpose (an older app
// on a newer server, or the reverse), which then builds exactly that commit and
// needs one named. An app named by a commit is
// requested under a branch that holds it on origin, in this order:
//
//   1  the checkout's own, unless that is develop
//   2  develop, when the commit is its tip
//   3  another whose tip it is, the first by name
//   4  develop, when it holds the commit
//   5  any other, the first by name
//   6  a backup branch (BACKUP), one whose tip it is first, then by name
//
// A request keeps Mason from making runs of its branch's pushes until it
// ends, and one of an older commit becomes the branch's newest build. So an
// older commit of develop goes there, never on one of the many lanes'
// branches started since, which hold it too. master is never one: its build
// runs release to the stores. With none, the checkout's own branch,
// unless that is master.
//
// A commit git does not know here (one not fetched) is on the branches whose
// tip it is. When it is none's, which branch holds it is not known, so none is
// chosen, the checkout's own included: a finished build at the commit, or a
// run under way at it, is used, and a run that has to be requested is Blocked
// saying to fetch the commit.
import { Blocked } from './secrets.mjs'

/** A full commit, which a run is pinned to. */
export const FULL_COMMIT = /^[0-9a-f]{40}$/i
/** What may be a commit shortened: git names none by fewer than 4 characters. */
const SHORT_COMMIT = /^[0-9a-f]{4,39}$/i
/** The branch the runner never requests a run on: the Masonfile releases a production build of it to TestFlight and Google Play. */
export const RELEASE_BRANCH = 'master'
/** The branch every other one starts from and lands on; never force-pushed. */
const SHARED_BRANCH = 'develop'
/** A branch kept as a copy of another before its history was rewritten, which is nobody's work in progress. */
const BACKUP = /backup/i
/** What gives a commit a branch to be requested on, when it has none; with --app-at-build-ref, --build-ref names the commit, never a branch. */
export const GIVE_A_BRANCH =
  'push the commit to a branch or check one out (never master), or, without --app-at-build-ref, name one with --build-ref <branch>'
/** Why a run is requested on no branch, when the checkout knows the commit. */
export const NO_BRANCH = `no branch on origin it may be requested on holds the commit, and the checkout is detached or on master; ${GIVE_A_BRANCH}`
/** Why --app-at-build-ref is refused with no commit to build the app at. */
export const NEEDS_BUILD_REF =
  '--app-at-build-ref needs --build-ref <commit>, the commit the app is built at'
/** Origin's branches as the checkout last fetched them. */
const TRACKING = 'refs/remotes/origin/'
/** How long origin is given to list its branches, which takes a second or two, before the listing counts as failed. */
export const LISTING_MS = 60_000

/** Whether a build or run listed at `built` is at exactly `commit`, in either case: a shortened commit is never taken for the full one. */
export const atCommit = (built, commit) =>
  built != null && String(built).toLowerCase() === String(commit).toLowerCase()

/** Whether the refs resolveAppBuild answered are an app's named by its commit, not by a branch. */
export const namedByCommit = refs => FULL_COMMIT.test(String(refs[0]))

/** An app build's refs as they are said, its commit shortened. */
export const refsSaid = ({ commit, refs }) =>
  refs.map(ref => (ref === commit ? ref.slice(0, 7) : ref)).join(', then ')

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Origin's branches, name to tip (one `ls-remote`), or `{ error }` with git's words when it cannot be asked, or does not answer in LISTING_MS. */
async function listBranches(git) {
  const ran = await git(['ls-remote', '--heads', 'origin'], {
    timeoutMs: LISTING_MS
  })
  if (ran.code !== 0)
    return { error: ran.stderr.trim() || `git exited ${ran.code}` }
  const tips = new Map()
  for (const line of ran.stdout.split('\n')) {
    const [tip, ref] = line.split(/\s+/)
    if (ref?.startsWith('refs/heads/'))
      tips.set(ref.slice('refs/heads/'.length), tip)
  }
  return { tips }
}

/** The tracking branches that hold `commit` (one `for-each-ref`), name to tip; undefined when the checkout lacks the commit. origin/HEAD, a symbolic ref, is no branch. */
async function trackingHolders(git, commit) {
  const ran = await git([
    'for-each-ref',
    '--contains',
    commit,
    '--format=%(refname)%09%(objectname)%09%(symref)',
    TRACKING
  ])
  if (ran.code !== 0) return undefined
  const holders = new Map()
  for (const line of ran.stdout.split('\n')) {
    const [ref, tip, symbolic] = line.split('\t')
    if (ref.startsWith(TRACKING) && !symbolic)
      holders.set(ref.slice(TRACKING.length), tip)
  }
  return holders
}

/**
 * The branches on origin that hold `commit`, each with whether it is its tip
 * there: those `listing` has there, and the tracking branches that still are
 * where the listing has them (develop wherever it is, since it only moves on).
 * With no listing, the tracking branches alone. Undefined when the checkout
 * lacks the commit and it is no branch's tip: any may hold it.
 */
async function holdersOf(git, commit, { tips }) {
  const holders = new Map()
  const tracking = await trackingHolders(git, commit)
  for (const [name, tip] of tracking ?? [])
    if (
      tips == null ||
      tips.get(name) === tip ||
      (name === SHARED_BRANCH && tips.has(name))
    )
      holders.set(name, (tips?.get(name) ?? tip) === commit)
  for (const [name, tip] of tips ?? [])
    if (tip === commit) holders.set(name, true)
  holders.delete(RELEASE_BRANCH)
  return tracking == null && holders.size === 0 ? undefined : holders
}

/** The branch among `holders` a build is shown under, `own` the checkout's: see this module's head. */
function shownBranch(holders, own) {
  const place = name => {
    const tip = holders.get(name)
    if (name === SHARED_BRANCH) return tip ? 2 : 4
    if (name === own) return 1
    if (BACKUP.test(name)) return tip ? 6 : 7
    return tip ? 3 : 5
  }
  const [first] = [...holders.keys()].sort(
    (a, b) => place(a) - place(b) || byName(a, b)
  )
  return first ?? (own === RELEASE_BRANCH ? undefined : own)
}

/**
 * What `buildRef` (--build-ref) names, as this module's head reads it, `own`
 * the checkout's branch: `{ branch }`, or `{ commit }` in full, with origin's
 * `listing` when it took one to tell.
 */
export async function readBuildRef({
  buildRef,
  own,
  checkoutCommit,
  serverCommit,
  git
}) {
  if (buildRef == null || buildRef === '')
    return own == null ? { commit: serverCommit } : { branch: own }
  if (buildRef === 'HEAD') return { commit: checkoutCommit }
  if (FULL_COMMIT.test(buildRef)) return { commit: buildRef.toLowerCase() }
  if (!SHORT_COMMIT.test(buildRef)) return { branch: buildRef }
  const listing = await listBranches(git)
  if (listing.error != null)
    throw new Blocked(
      `--build-ref ${buildRef} may be a branch or a shortened commit, and origin's branches could not be listed to tell which (${listing.error}): give the full commit`
    )
  if (listing.tips.has(buildRef)) return { branch: buildRef }
  const short = buildRef.toLowerCase()
  if (serverCommit.toLowerCase().startsWith(short))
    return { commit: serverCommit, listing }
  const ran = await git([
    'rev-parse',
    '--verify',
    '--quiet',
    `${buildRef}^{commit}`
  ])
  const commit = ran.stdout.trim()
  // git names no commit by characters several objects start with.
  if (ran.code !== 0) {
    const like = await git(['rev-parse', `--disambiguate=${short}`])
    const count = like.stdout.split('\n').filter(line => line !== '').length
    if (count > 1)
      throw new Blocked(
        `--build-ref ${buildRef} names no branch on origin, is not the server's commit (${serverCommit.slice(0, 7)}) and names no single commit of this checkout, where ${count} objects start with it: give more characters, or the full commit`
      )
  }
  // A tag or a local branch of that name answers a commit that does not start with it.
  if (ran.code !== 0 || !commit.startsWith(short))
    throw new Blocked(
      `--build-ref ${buildRef} names no branch on origin, is not the server's commit (${serverCommit.slice(0, 7)}) and is no commit of this checkout: fetch it, or give the full commit`
    )
  return { commit, listing }
}

/**
 * The app build of a run whose server is at `serverCommit`, from a checkout
 * at `checkoutCommit` on `branch` (undefined, or HEAD, when detached), for
 * `buildRef` (--build-ref): `{ commit, branches, refs }`. `commit` is the
 * server's, or with `atBuildRef` (--app-at-build-ref) the one `buildRef`
 * names; another commit without it, or it without a commit, is Blocked, and so
 * is another commit whose screens would be pinned (`acceptGoldens`) or whose
 * result would be recorded as this checkout's (`fault`).
 * `branches` are those a run may be requested on, preferred first: one, or the
 * checkout's own and then develop when the commit is develop's tip too, or none. `refs`
 * are those a finished build is looked up on: the branch, or the commit (every
 * branch's builds) and then the branches. For a commit the checkout lacks that
 * is no branch's tip, `branches` is empty, `noBranch` says why, and `refs` has
 * the checkout's own branch and develop after the commit. At most one
 * `ls-remote` and one `for-each-ref`, and neither for an app named by a branch.
 */
export async function resolveAppBuild({
  buildRef,
  atBuildRef = false,
  acceptGoldens = [],
  fault,
  branch,
  checkoutCommit,
  serverCommit,
  checkout,
  exec,
  say = () => {}
}) {
  const git = async (args, options) =>
    await exec('git', ['-C', checkout, ...args], options)
  const own = branch === '' || branch === 'HEAD' ? undefined : branch
  if (atBuildRef && (buildRef == null || buildRef === ''))
    throw new Blocked(NEEDS_BUILD_REF)
  const named = await readBuildRef({
    buildRef,
    own,
    checkoutCommit,
    serverCommit,
    git
  })
  if (atBuildRef && named.branch != null)
    throw new Blocked(
      `${NEEDS_BUILD_REF}, and --build-ref ${buildRef} is a branch`
    )
  const commit = named.commit ?? serverCommit
  if (!atBuildRef && !atCommit(commit, serverCommit))
    throw new Blocked(
      `--build-ref ${buildRef} is at commit ${commit.slice(0, 7)} and the server runs ${serverCommit.slice(0, 7)}: the app is installed at the server's commit, so leave --build-ref out or name a branch; to run the app of ${commit.slice(0, 7)} against this server on purpose, add --app-at-build-ref`
    )
  const ofTheApp =
    acceptGoldens.length > 0
      ? '--accept-goldens pins the screens of the app run'
      : fault != null
        ? '--fault records whether the app run catches it'
        : undefined
  if (ofTheApp != null && !atCommit(commit, serverCommit))
    throw new Blocked(
      `${ofTheApp}, and --app-at-build-ref runs the app of ${commit.slice(0, 7)} where the server runs ${serverCommit.slice(0, 7)}: leave one of them out`
    )
  if (named.branch != null)
    return { commit, branches: [named.branch], refs: [named.branch] }
  const listing = named.listing ?? (await listBranches(git))
  const holders = await holdersOf(git, commit, listing)
  if (listing.error != null)
    say(
      `origin's branches could not be listed (${listing.error})${holders == null ? '' : `: the branch of ${commit.slice(0, 7)} is chosen from those last fetched`}`
    )
  if (holders == null) {
    const unknown = `this checkout lacks commit ${commit.slice(0, 7)}, so which branch on origin holds it is not known`
    say(
      `${unknown}: a build or a run under way at it is used, and no run is requested`
    )
    // Looked up where its build may be listed, at exactly the commit, though no run is requested there.
    const places = [own, SHARED_BRANCH].filter(
      name => name != null && name !== RELEASE_BRANCH
    )
    return {
      commit,
      branches: [],
      refs: [...new Set([commit, ...places])],
      noBranch: `${unknown}: fetch the commit and run again`
    }
  }
  const shown = shownBranch(holders, own)
  const shared = holders.has(SHARED_BRANCH) ? [SHARED_BRANCH] : []
  const second = shown === own && holders.get(SHARED_BRANCH) ? shared : []
  const branches = shown == null ? [] : [...new Set([shown, ...second])]
  return {
    commit,
    branches,
    refs: [...new Set([commit, ...branches, ...shared])]
  }
}
