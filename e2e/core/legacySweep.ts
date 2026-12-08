/**
 * Runs legacy scripts one after another over the shared stack:
 *
 *   node -r sucrase/register e2e/core/legacySweep.ts [--stack <id>] <results file> [path…]
 *
 * `--stack` names a stack `e2e stack attach` registered: the sweep then starts
 * no server of its own and runs each script against that stack.
 * With no paths it runs every path in `e2e/legacy.json` `modules`. Each line
 * of the results file is status, exit, path and reason, tab separated.
 */

import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { readStack, STACKS } from './attach'
import { chatFixtureEnv } from './chatFixture'
import { daemonNames } from './daemons'
import { openStack } from './dropletStack'
import { requireMailbox } from './fixtures'
import {
  harnessDisabled,
  harnessRuns,
  manifestScenarios,
  runHarness
} from './harnessSweep'
import { headerNames, legacyCommand } from './legacyCommand'
import {
  BLOCKED,
  chatReset,
  type Invocation,
  needsChatSeed,
  needsPlayerFixture,
  playerFixtureEnv,
  RECIPES,
  tableRecipe
} from './legacyRecipes'
import {
  type LegacyStack,
  STACK_API,
  STACK_DATABASE_URL,
  STACK_MEDIA_ORIGINS,
  STACK_ORIGIN,
  stackArtifacts,
  startLegacyStack
} from './legacyStack'
import { auditListeners, describeListeners } from './listeners'
import { masonChildEnv } from './masonHome'
import { BlockedError, HarnessError } from './result'
import { type LegacyRun, runLegacy } from './runLegacy'
import { loadSettings, requireMasonBin } from './settings'
import { SHORTFALLS_FILE_ENV, SHORTFALLS_SUFFIX } from './shortfalls'
import { disabledFor, type StreamingFixture, streamingKnown } from './streaming'
import {
  attachedLegacyStack,
  requireStreamingHandle,
  seedStreamingFixture
} from './streamingStack'

/**
 * The device variables for a run that needs `needs`, or undefined when this
 * sweep has no such device. A simulator run gets the simulator as its iOS device.
 */
function deviceFor(
  needs: string | undefined,
  stack: { speech: boolean }
): NodeJS.ProcessEnv | undefined {
  const env = process.env
  switch (needs) {
    case undefined:
    case 'web':
    case 'none':
      return {}
    // The stack's API holds a speech key: dictation is offered.
    case 'speech':
      return stack.speech ? {} : undefined
    // A browser here plays HEVC: Chrome on a Mac does, by VideoToolbox; on a
    // machine with no GPU (a server) it does not. E2E_HEVC=1 says it does.
    case 'hevc':
      return process.platform === 'darwin' || env.E2E_HEVC === '1'
        ? {}
        : undefined
    // A browser here draws WebGL on a GPU, as the field's frame timing needs:
    // a Mac does; a server draws in software, about five frames a second.
    // E2E_GPU=1 says it does.
    case 'gpu':
      return process.platform === 'darwin' || env.E2E_GPU === '1'
        ? {}
        : undefined
    case 'ios-phone':
      return env.E2E_IOS_UDID == null
        ? undefined
        : { E2E_DEVICE: env.E2E_IOS_UDID }
    case 'android-phone':
      return env.E2E_ANDROID_SERIAL == null
        ? undefined
        : { E2E_DEVICE: env.E2E_ANDROID_SERIAL }
    case 'ios-sim':
    case 'ipad-sim':
      return env.E2E_SIM_UDID == null
        ? undefined
        : { E2E_IOS_UDID: env.E2E_SIM_UDID, E2E_DEVICE: env.E2E_SIM_UDID }
    default:
      return undefined
  }
}

/**
 * One run per alternative of a header value written `a|b|c`, which the plan
 * reads as each value the script accepts. A platform value picks its device.
 */
export function alternatives(source: string, file: string): Invocation[] {
  const command = legacyCommand(source, file)
  const choice = Object.entries(command.env).find(([, value]) =>
    /^[\w.-]+(\|[\w.-]+)+$/.test(value)
  )
  if (choice == null) return [{}]
  const [key, value] = choice
  return value.split('|').map(option => ({
    label: option,
    env: { [key]: option },
    needs:
      option === 'android'
        ? 'android-phone'
        : option === 'ios'
          ? 'ios-phone'
          : undefined
  }))
}

/**
 * `files` with each one that continues from another's run (`{legacy:<name>}`
 * in its table) moved to just after that one, so nothing resets the database
 * in between.
 */
export function continuingAfter(
  files: string[],
  table: (file: string) => Invocation[] | undefined
): string[] {
  const after = new Map<string, string[]>()
  const moved = new Set<string>()
  for (const file of files) {
    const from = /\{legacy:([^}]+)\}/.exec(JSON.stringify(table(file) ?? []))
    const earlier =
      from == null
        ? undefined
        : files.find(
            other => legacyArtifacts(other) === legacyArtifacts(`${from[1]}.x`)
          )
    if (earlier == null || earlier === file) continue
    after.set(earlier, [...(after.get(earlier) ?? []), file])
    moved.add(file)
  }
  return files
    .filter(file => !moved.has(file))
    .flatMap(file => [file, ...(after.get(file) ?? [])])
}

/** The directory `runLegacy` gives `file`'s artifacts. */
function legacyArtifacts(file: string): string {
  const name = file
    .split('/')
    .at(-1)!
    .replace(/\.[^.]+$/, '')
  return join(homedir(), '.cursor/artifacts/202611080444-e2eSuite/legacy', name)
}

/** Files whose own run takes longer than the default limit. */
const LONG: Record<string, number> = {
  'src/app/scoring/scoring.e2e.ts': 90 * 60 * 1000,
  // Its dictated scenarios each wait on the real recogniser and model: just
  // under twenty minutes on a droplet.
  'src/app/scoring/dictationPipeline.e2e.ts': 40 * 60 * 1000,
  // Its time-zone, settings and schedule checks run past forty minutes on a
  // busy droplet.
  'src/app/screens/eventInfo2.e2e.ts': 60 * 60 * 1000
}

const DAEMON = daemonNames()
const DAEMONS = [DAEMON.web, DAEMON.ios, DAEMON.android]

/** What `daemonPid` and `restartDaemon` spawn and signal with; tests pass fakes. */
export interface DaemonDeps {
  spawnSync: typeof spawnSync
  kill: (pid: number, signal?: NodeJS.Signals | number) => boolean
}

const realDeps: DaemonDeps = {
  spawnSync,
  kill: (pid, signal) => process.kill(pid, signal)
}

/** The pid `mason daemon status` reports for `name`; none when it is not running. */
export function daemonPid(
  bin: string,
  name: string,
  deps: DaemonDeps = realDeps
): number | undefined {
  // The run's environment, with its Mason homes checked: the daemon is
  // looked for in the run's MASON_DAEMON_HOME, never in ~/.mason.
  const status = deps.spawnSync(bin, ['daemon', 'status', '--daemon', name], {
    encoding: 'utf8',
    timeout: 20_000,
    env: masonChildEnv()
  })
  if (status.status !== 0) return undefined
  const match = /pid (\d+)/.exec(String(status.stdout))
  return match == null ? undefined : Number(match[1])
}

/** Stops `name` however it is stuck, then starts it fresh. */
export function restartDaemon(
  bin: string,
  name: string,
  deps: DaemonDeps = realDeps
): void {
  const pid = daemonPid(bin, name, deps)
  if (pid != null) {
    deps.spawnSync(bin, ['daemon', 'stop', '--daemon', name], {
      timeout: 30_000,
      env: masonChildEnv()
    })
    try {
      deps.kill(pid, 0)
      deps.kill(pid, 'SIGKILL')
    } catch {
      // `daemon stop` ended it already.
    }
  }
  const started = deps.spawnSync(
    bin,
    ['daemon', 'start', '--daemon', name, '--idle-timeout', '0'],
    // The run's environment, which holds the runner's MASON_DAEMON_HOME,
    // checked (masonHome.ts): never a daemon in ~/.mason.
    { encoding: 'utf8', timeout: 60_000, env: masonChildEnv() }
  )
  if (started.status !== 0) {
    throw new Error(
      `mason daemon start ${name} failed: ${String(started.stderr)}`
    )
  }
}

/** Starts a daemon that is not running; leaves a running one alone. */
function ensureDaemon(bin: string, name: string): void {
  if (daemonPid(bin, name) == null) restartDaemon(bin, name)
}

/**
 * What stops a sweep on an attached stack after a file that did not pass,
 * once the stack's forward has ended for good (`ended` names why): every
 * later file would be refused the same way. Undefined after a pass or a
 * disabled file, and while the forward holds.
 */
export function endedSweep(
  line: string,
  ended: () => string | undefined
): HarnessError | undefined {
  if (/^(passed|disabled)\t/.test(line)) return undefined
  const why = ended()
  return why == null ? undefined : new HarnessError(why)
}

/** `--stack <id>` and the rest of the arguments, in order. */
export function sweepArgs(argv: string[]): {
  stackId: string | undefined
  rest: string[]
} {
  const at = argv.indexOf('--stack')
  if (at < 0) return { stackId: undefined, rest: argv }
  const stackId = argv[at + 1]
  if (stackId == null || stackId.startsWith('-')) {
    throw new Error('--stack wants the id of an attached stack')
  }
  return { stackId, rest: [...argv.slice(0, at), ...argv.slice(at + 2)] }
}

/**
 * Why a script cannot run against an attached stack, or undefined when it can.
 * Its recipe, player games and chat seed serve from or reach this Mac's own
 * stack, which an attached sweep does not start; the droplet sweep runs those.
 */
export function attachedBlocker(
  file: string,
  source: string
): string | undefined {
  const local =
    RECIPES[file] != null
      ? 'its recipe'
      : needsPlayerFixture(source)
        ? 'its player games'
        : needsChatSeed(source)
          ? 'its chat seed'
          : undefined
  return local == null
    ? undefined
    : `attached stack: ${local} needs the sweep's own stack; the droplet sweep runs it`
}

async function main(): Promise<void> {
  const { stackId, rest } = sweepArgs(process.argv.slice(2))
  const [results, ...given] = rest
  if (results == null) {
    throw new Error('usage: legacySweep [--stack <id>] <results> [path…]')
  }
  // The Mason shortfalls of the sweep and of every process it starts (`e2e run`, a legacy script), one JSON row a
  // line beside the results, which the runner brings back with them.
  process.env[SHORTFALLS_FILE_ENV] = `${results}${SHORTFALLS_SUFFIX}`
  const cwd = process.cwd()
  const listed =
    given.length > 0
      ? given
      : Object.keys(
          (
            JSON.parse(readFileSync(join(cwd, 'e2e/legacy.json'), 'utf8')) as {
              modules: Record<string, string>
            }
          ).modules
        )
  const files = continuingAfter(listed, file => tableRecipe(cwd, file))
  const defaultTimeout = Number(process.env.LEGACY_TIMEOUT_MS ?? 20 * 60 * 1000)
  // The handed binary, and the run's Mason homes, before any daemon or
  // stack starts: a sweep run by hand without them refuses here.
  const bin = requireMasonBin()
  let stack: LegacyStack
  let fixture: StreamingFixture | undefined
  // The attached stack's database, forwarded for the sweep and closed after it.
  let closeStack = async (): Promise<void> => undefined
  // Why that forward ended for good, once it has.
  let forwardEnded = (): string | undefined => undefined
  if (stackId == null) {
    // The loopback harnesses serve `dist` and put their media on a port of
    // their own, so this build's policy lets in any loopback port.
    const built = spawnSync(process.execPath, ['src/build.mjs'], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        TS_API_BASE_URL: '/api/v1',
        TS_MEDIA_ORIGINS: STACK_MEDIA_ORIGINS
      }
    })
    if (built.status !== 0) throw new Error(`web build failed: ${built.stderr}`)
    stack = await startLegacyStack(cwd, stackArtifacts())
  } else {
    const attached = readStack(STACKS, stackId)
    if (attached.handle == null) {
      throw new Error(
        `stack "${stackId}" was not attached: e2e stack attach it`
      )
    }
    requireStreamingHandle(attached.handle)
    const opened = await openStack(attached)
    closeStack = opened.close
    forwardEnded = opened.ended
    try {
      const handle = requireStreamingHandle(
        opened.entry.handle ?? attached.handle
      )
      const mailbox = requireMailbox(loadSettings())
      const artifacts = join(stackArtifacts(), 'attached', stackId)
      fixture = await seedStreamingFixture(
        cwd,
        handle,
        mailbox,
        join(artifacts, 'fixture')
      )
      stack = attachedLegacyStack(handle, join(artifacts, 'mirror'))
    } catch (error) {
      await closeStack()
      throw opened.explain(error)
    }
  }
  // After a file's line: once the forward has ended, the sweep stops with
  // one line saying so, in the results and (thrown) on stderr.
  const stopIfEnded = (line: string): void => {
    const stop = endedSweep(line, forwardEnded)
    if (stop == null) return
    appendFileSync(results, `error\t-\t-\t${stop.message}\n`)
    throw stop
  }
  try {
    // Once, so the phones' daemons carry this sweep's environment.
    for (const name of DAEMONS.slice(1)) restartDaemon(bin, name)
    for (const file of files) {
      const off = disabledFor(file) ?? harnessDisabled(file)
      if (off != null) {
        const line = `disabled\t-\t${file}\t${off}\t0s`
        appendFileSync(results, `${line}\n`)
        process.stdout.write(`${line}\n`)
        continue
      }
      // A harness file (`e2e/tests/…`): each scenario on each surface,
      // through `e2e run`, against this sweep's database and services.
      if (file.startsWith('e2e/tests/')) {
        const started = Date.now()
        const outcomes: Array<{
          label: string
          status: 'passed' | 'failed' | 'blocked' | 'pending'
          reason?: string
        }> = []
        for (const run of harnessRuns(file, manifestScenarios(cwd))) {
          const label = `${run.id.split('#')[1] ?? run.id} ${run.surface}`
          if (run.skip != null) {
            outcomes.push({ label, status: 'pending', reason: run.skip })
            continue
          }
          outcomes.push({
            label,
            ...(await runHarness(
              cwd,
              run,
              legacyArtifacts(file),
              // A sweep that serves its own stack lets each run start one;
              // each run's Mason clients get the sweep's homes, checked.
              masonChildEnv({
                ...process.env,
                ...stack.env,
                ...(stackId == null ? { E2E_LOCAL_STACK: '1' } : {})
              }),
              Math.max(10, run.minutes * 4) * 60 * 1000
            ))
          })
        }
        const of = (status: string): string =>
          outcomes
            .filter(outcome => outcome.status === status)
            .map(o => `${o.label}: ${(o.reason ?? '').replace(/\s+/g, ' ')}`)
            .join('; ')
        const worst = (['failed', 'pending', 'blocked'] as const).find(status =>
          outcomes.some(outcome => outcome.status === status)
        )
        const ran = outcomes.filter(outcome => outcome.status !== 'pending')
        const line =
          outcomes.length === 0
            ? `error\t-\t${file}\tthe manifest lists no scenario of it`
            : worst == null
              ? `passed\t0\t${file}\t${outcomes.length} runs`
              : `${worst}\t${worst === 'failed' ? 1 : worst === 'pending' ? 3 : 2}\t${file}\t${of(worst)}${worst === 'failed' ? '' : `; ${ran.filter(o => o.status === 'passed').length} of ${outcomes.length} passed`}`
        const seconds = Math.round((Date.now() - started) / 1000)
        appendFileSync(results, `${line}\t${seconds}s\n`)
        process.stdout.write(`${line}\t${seconds}s\n`)
        stopIfEnded(line)
        continue
      }
      // A script may shut the shared web daemon down when it finishes.
      restartDaemon(bin, DAEMON.web)
      for (const name of DAEMONS.slice(1)) ensureDaemon(bin, name)
      const timeoutMs = LONG[file] ?? defaultTimeout
      const started = Date.now()
      let line: string
      try {
        // What every run of the file shares: the player games, once made.
        let shared: Record<string, string> = {}
        const run = async (
          path: string,
          invocation: Invocation
        ): Promise<LegacyRun> => {
          const device = deviceFor(invocation.needs, stack)
          if (device == null) {
            return {
              file: path,
              status: 'pending',
              exit: 3,
              reason: `needs ${invocation.needs ?? ''}, which is not attached to this sweep`
            }
          }
          if (invocation.blocked != null) {
            return {
              file: path,
              status: 'blocked',
              exit: 2,
              reason: invocation.blocked
            }
          }
          const attachedOff =
            stackId == null
              ? undefined
              : invocation.fixture != null
                ? "attached stack: its chat fixture needs the sweep's own stack; the droplet sweep runs it"
                : attachedBlocker(path, readFileSync(join(cwd, path), 'utf8'))
          if (attachedOff != null) {
            return {
              file: path,
              status: 'blocked',
              exit: 2,
              reason: attachedOff
            }
          }
          await invocation.prepare?.()
          let made: Record<string, string> = {}
          if (invocation.fixture != null) {
            try {
              made = await chatFixtureEnv(
                cwd,
                path
                  .split('/')
                  .at(-1)!
                  .replace(/\.(ts|mjs)$/, ''),
                invocation.fixture,
                {
                  databaseUrl: STACK_DATABASE_URL,
                  apiUrl: STACK_API,
                  webUrl: `${STACK_ORIGIN}/`,
                  env: stack.env
                }
              )
              // The producer reset the database under the running API, and
              // with it the scoring accounts later scripts sign in as.
              stack.reseed()
              await stack.restartApi({ speech: stack.speech })
            } catch (error) {
              return {
                file: path,
                status: 'failed',
                exit: 1,
                reason: error instanceof Error ? error.message : String(error)
              }
            }
          }
          // `{legacy:<name>}` in a value is that script's artifact directory, for
          // a script that reads what an earlier one left (chat.e2e's profiles);
          // `{stack:apiLog}` is the stack API's log, for a sign-in code.
          const env = Object.fromEntries(
            Object.entries(invocation.env ?? {}).map(([key, value]) => [
              key,
              value
                .replace(/\{legacy:([^}]+)\}/g, (_, name: string) =>
                  legacyArtifacts(`${name}.x`)
                )
                .replaceAll('{stack:apiLog}', stack.apiLog)
            ])
          )
          try {
            return await runLegacy(
              path,
              cwd,
              { ...process.env, ...device },
              timeoutMs,
              {
                stack: stack.env,
                args: invocation.args,
                env: {
                  TS_CHAT_API_LOG: stack.apiLog,
                  ...(fixture == null
                    ? {}
                    : streamingKnown(
                        path,
                        headerNames(readFileSync(join(cwd, path), 'utf8')),
                        fixture
                      )),
                  ...shared,
                  ...made,
                  ...env
                },
                label: invocation.label
              }
            )
          } finally {
            await invocation.done?.()
          }
        }
        const source = readFileSync(join(cwd, file), 'utf8')
        // A script that continues from another's run (`{legacy:…}`) keeps that
        // run's database; every other chat script starts from a fresh seed.
        const continues = JSON.stringify(tableRecipe(cwd, file) ?? []).includes(
          '{legacy:'
        )
        if (
          stackId == null &&
          needsChatSeed(source) &&
          !continues &&
          BLOCKED[file] == null
        ) {
          chatReset(cwd, legacyArtifacts(file))
          stack.reseed()
          // The database was dropped under the running API: its pools, feeds
          // and listeners start again on the new one.
          await stack.restartApi({ speech: stack.speech })
        }
        const recipe = stackId == null ? RECIPES[file] : undefined
        const listed: Invocation[] =
          BLOCKED[file] != null
            ? [{ blocked: BLOCKED[file] }]
            : recipe == null
              ? (tableRecipe(cwd, file) ?? alternatives(source, file))
              : await recipe({
                  cwd,
                  speech: stack.speech,
                  restartApi: stack.restartApi,
                  run: async (path, invocation) =>
                    (await run(path, invocation)).exit
                })
        // E2E_ONLY_LABELS=a,b runs only those labelled runs of each file: a
        // rerun of the scenarios that failed, without the hour of the rest.
        const only = process.env.E2E_ONLY_LABELS?.split(',').filter(Boolean)
        const invocations =
          only == null || only.length === 0
            ? listed
            : listed.filter(
                invocation =>
                  invocation.label == null || only.includes(invocation.label)
              )
        // The player games take minutes to make: only for a run that can go.
        const runnable = invocations.some(
          invocation =>
            invocation.blocked == null &&
            deviceFor(invocation.needs, stack) != null
        )
        if (runnable && stackId == null && needsPlayerFixture(source))
          shared = await playerFixtureEnv(cwd)
        const runs: LegacyRun[] = []
        for (const invocation of invocations) {
          runs.push(await run(file, invocation))
        }
        await stack.ensureApi()
        const failed = runs.filter(r => r.status === 'failed')
        const pending = runs.filter(r => r.status === 'pending')
        const blocked = runs.filter(r => r.status === 'blocked')
        const labels = (list: LegacyRun[], from: Invocation[]): string =>
          list
            .map(r => {
              const at = runs.indexOf(r)
              const label = from[at]?.label ?? ''
              // One line each: a reason can carry a script's stderr.
              const what = (r.reason ?? `exit ${r.exit}`).replace(/\s+/g, ' ')
              return label === '' ? what : `${label}: ${what}`
            })
            .join('; ')
        if (failed.length > 0) {
          line = `failed\t${failed[0].exit}\t${file}\t${labels(failed, invocations)}`
        } else if (pending.length > 0) {
          line = `pending\t3\t${file}\t${labels(pending, invocations)}`
        } else if (blocked.length > 0) {
          line = `blocked\t2\t${file}\t${labels(blocked, invocations)}`
        } else {
          line = `passed\t0\t${file}\t${runs.length > 1 ? `${runs.length} runs` : ''}`
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const what = error instanceof BlockedError ? 'blocked\t2' : 'error\t-'
        line = `${what}\t${file}\t${message.replace(/\s+/g, ' ').slice(0, 400)}`
      }
      // Against an attached stack nothing this run starts may listen, apart
      // from what the shared-Mac rule allows; the sweep's own stack listens by design.
      const listening = stackId == null ? [] : auditListeners()
      if (listening.length > 0) {
        line = `failed\t1\t${file}\tlistens on this Mac: ${describeListeners(listening)}`
      }
      const seconds = Math.round((Date.now() - started) / 1000)
      appendFileSync(results, `${line}\t${seconds}s\n`)
      process.stdout.write(`${line}\t${seconds}s\n`)
      stopIfEnded(line)
    }
  } finally {
    // Every script has its line by now: a stop that waits on a connection
    // nobody closes (droplets' sweeps sat for hours) is given a minute.
    try {
      await Promise.race([
        stack.stop(),
        new Promise<void>(resolve => {
          setTimeout(() => {
            console.error('the stack did not stop within a minute')
            resolve()
          }, 60_000)
        })
      ])
    } finally {
      await closeStack()
    }
  }
}

if (require.main === module) {
  // Every script has its line once main returns: whatever a script or the
  // stack left open (a socket, a daemon's connection) no longer holds the
  // sweep, which once sat for hours after its last script.
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(error)
      process.exit(1)
    }
  )
}
