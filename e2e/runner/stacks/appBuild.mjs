// A commit's server and web build, made once and taken by every later stack
// of the commit.
//
// A stack that finds no kept build makes one and, once it has deployed, keeps
// it in the testing Space as `stack-app-builds/<recipe>/<commit>.tgz`; the
// next stack of the commit unpacks that instead of running `npm run build`
// and `npm run build.web`. What two stacks of a commit do not share is left
// out of a kept build: the media origins, which TeamStation's src/build.mjs
// writes into dist/index.html's Content-Security-Policy alone, are built as a
// stand-in (MEDIA_STAND_IN) that each stack replaces with its own; the build
// info names the commit, not the stack. A stack's own version is in its
// build.json, which no archive holds.
//
// The machine moves the archive itself, straight to and from the Space, by
// two URLs signed for that one object (`links`): it never holds the Space's
// key. A stack whose build takes variables of its own (pool.mjs webEnvOf:
// log-collector's DSN) makes its own build and neither takes nor keeps one.
import { STREAMTEST_IMAGE, variantName } from '../images/image.mjs'

/** Where in the testing Space the kept builds are. */
export const APP_BUILDS_PREFIX = 'stack-app-builds/'
/**
 * How a kept build is made and what it holds, with the image it is made on,
 * whose Node and system libraries its native addon is linked to: raise the
 * number when either of the first two changes, and none made before is taken.
 */
export const appBuildRecipe = (image = variantName(STREAMTEST_IMAGE)) =>
  `v1-${image}`
/** How long after it was written a kept build is removed: nearly every reuse comes within a day of the build. */
export const APP_BUILD_KEPT_MS = 2 * 24 * 60 * 60 * 1000
/** The most old builds one stack removes: each is a request its bring-up waits for. A stack keeps one at most, so a backlog still shrinks. */
export const APP_BUILDS_PRUNED = 20
/** How long a stack waits on the Space for its links, and again for its old builds to go: seconds in all, and a run may hold a phone meanwhile. */
export const APP_BUILDS_ASK_MS = 30_000
/** How long the signed URLs are good for: a deploy takes the first at its start and the second at its end. */
export const APP_BUILD_LINK_SECONDS = 2 * 60 * 60
/** How long the machine gives a kept build to arrive, in seconds: far less than making one takes. */
export const APP_BUILD_TAKE_SECONDS = 120
/** How long it gives one it made to be taken by the Space, once the stack runs. */
export const APP_BUILD_KEEP_SECONDS = 180
/** The media origin a kept build's page names, which each stack replaces with its own. `.invalid` never resolves (RFC 2606). */
export const MEDIA_STAND_IN = 'https://stack-media.invalid'
/** The archive on the machine, root's alone, gone when the deploy ends. */
export const APP_BUILD_ARCHIVE = '/root/app-build.tgz'

const COMMIT = /^[0-9a-f]{40}$/

/** The testing Space object that holds the commit's build. */
export function appBuildKey(sha, recipe = appBuildRecipe()) {
  if (!COMMIT.test(String(sha)))
    throw new Error(`not a full commit for a kept build: ${sha}`)
  return `${APP_BUILDS_PREFIX}${recipe}/${sha}.tgz`
}

/**
 * The kept builds in the testing Space. `space()` answers the Space's client
 * (goldens.mjs spaceClient), and is asked when the store is first used.
 * - `links(sha)`: `{ get, put }`, URLs signed for the commit's object;
 * - `prune(now)`: removes builds written more than APP_BUILD_KEPT_MS before
 *   `now` (milliseconds), whatever their recipe, APP_BUILDS_PRUNED at most,
 *   and answers how many.
 * Each throws once the Space has kept it `askMs`; a prune then removes no
 * more, and the next stack that keeps a build goes on with the rest.
 */
export function appBuildStore(space, { askMs = APP_BUILDS_ASK_MS } = {}) {
  let client
  const clientOf = async () => (client ??= await space())
  const inTime = async ask => {
    const late = new AbortController()
    let timer
    const limit = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        late.abort()
        reject(
          new Error(`the testing Space did not answer in ${askMs / 1000} s`)
        )
      }, askMs)
    })
    try {
      return await Promise.race([ask(late.signal), limit])
    } finally {
      clearTimeout(timer)
    }
  }
  const linksOf = async sha => {
    const key = appBuildKey(sha)
    const { presign } = await clientOf()
    return {
      get: await presign('GET', key, APP_BUILD_LINK_SECONDS),
      put: await presign('PUT', key, APP_BUILD_LINK_SECONDS)
    }
  }
  const pruneAt = async (now, late) => {
    const { list, remove } = await clientOf()
    const old = (await list(APP_BUILDS_PREFIX))
      .filter(row => now - row.lastModified > APP_BUILD_KEPT_MS)
      .slice(0, APP_BUILDS_PRUNED)
    for (const row of old) {
      if (late.aborted) break
      await remove(row.key)
    }
    return old.length
  }
  return {
    links: async sha => await inTime(async () => await linksOf(sha)),
    prune: async now => await inTime(async late => await pruneAt(now, late))
  }
}

/** A signed URL as a line of a curl config file; one that could end the quoted value is refused. */
const curlUrl = url => {
  if (!/^https?:\/\/[^\s"\\]+$/.test(String(url)))
    throw new Error('not a URL for a kept build')
  return `url = "${url}"`
}

/**
 * The program that gives the page its stack's media origins: each stand-in
 * goes with the space before it, so a stack with none leaves a policy with no
 * gap.
 */
const PAGE_PROGRAM = `const fs=require("fs"),page="dist/index.html",own=process.argv[1].split(/\\s+/).filter(Boolean).map(origin=>" "+origin).join("");fs.writeFileSync(page,fs.readFileSync(page,"utf8").split(" ${MEDIA_STAND_IN}").join(own))`

/**
 * The deploy's build step for a stack that may take a kept build, run in the
 * checkout once its packages are installed, with `step` defined, `VERSION`
 * and `MEDIA_ORIGINS` set: the kept build, or one made here and packed
 * (`toolchain` first installs the commit's own Rust); then the page's own
 * media origins. A kept build that is not there, does not come
 * within `seconds`, does not read whole, or lacks the server or the page is passed over. Sets APP_BUILD to `reused` or
 * `made`. The URLs reach curl on its stdin, never as an argument, and are
 * never printed.
 */
export const appBuildStep = ({
  sha,
  get,
  toolchain,
  seconds = APP_BUILD_TAKE_SECONDS
}) => `APP_BUILD=made
kept_build() {
  curl -fsS --connect-timeout 10 --max-time ${seconds} -o "$APP_BUILD_ARCHIVE" --config - <<'KEPT'
${curlUrl(get)}
KEPT
}
step "the commit's kept build"
APP_BUILD_ARCHIVE=${APP_BUILD_ARCHIVE}
if kept_build && gzip -t "$APP_BUILD_ARCHIVE" && tar -xzf "$APP_BUILD_ARCHIVE" && [ -f lib/server/index.js ] && [ -f dist/index.html ]; then
  APP_BUILD=reused
  rm -f "$APP_BUILD_ARCHIVE"
else
  echo "no kept build of ${sha.slice(0, 7)} to take; making one"
  rm -rf lib dist "$APP_BUILD_ARCHIVE"
  ${toolchain}
  step "npm run build"
  # The same for every stack of the commit: a kept build names no stack.
  TS_BUILD_INFO=$(node -e 'const [sha] = process.argv.slice(1), { version } = require("./package.json"); process.stdout.write(JSON.stringify({ app: "TeamStation", version, buildNumber: version + "-e2e-" + sha.slice(0, 7), branch: sha, commit: sha, builtAt: new Date().toISOString() }))' ${sha})
  export TS_BUILD_INFO
  npm run build
  step "npm run build.web"
  TS_MEDIA_ORIGINS=${MEDIA_STAND_IN} npm run build.web
  # What the build made and git does not hold, from these three alone: never serverConfig.json, which has the stack's secrets.
  pack_build() {
    git ls-files -z -o -m -- lib dist src | sort -zu | while IFS= read -r -d '' file; do
      if [ -e "$file" ]; then printf '%s\\0' "$file"; fi
    done | tar -czf "$APP_BUILD_ARCHIVE" --null --no-recursion -T -
  }
  if ! pack_build; then
    echo "the build did not pack, so it is not kept" >&2
    rm -f "$APP_BUILD_ARCHIVE"
  fi
fi
node -e '${PAGE_PROGRAM}' "$MEDIA_ORIGINS"
if grep -rqF ${MEDIA_STAND_IN.replace('https://', '')} dist; then
  echo "the web build names the stand-in for the media origins outside its page's policy" >&2
  exit 1
fi
`

/**
 * The deploy's last step for such a stack: a build made here is kept, now
 * that it runs. One the Space does not take within `seconds` is said, and
 * fails nothing.
 * Prints `app build: reused`, `kept` or `made` (made and not kept).
 */
export const keepAppBuildStep = ({
  put,
  seconds = APP_BUILD_KEEP_SECONDS
}) => `keep_build() {
  curl -fsS --connect-timeout 10 --max-time ${seconds} -o /dev/null --upload-file "$APP_BUILD_ARCHIVE" --config - <<'KEEP'
${curlUrl(put)}
KEEP
}
if [ -f "$APP_BUILD_ARCHIVE" ]; then
  if keep_build; then APP_BUILD=kept; else echo "the testing Space did not take the build" >&2; fi
  rm -f "$APP_BUILD_ARCHIVE"
fi
echo "app build: $APP_BUILD"
`

/** What a deploy's output says of its build: `reused`, `kept` or `made`; undefined when it says nothing. */
export const appBuildIn = output =>
  /^app build: (reused|kept|made)$/m.exec(output)?.[1]
