import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { killApp, refuseUnreachable, styleScript } from '../faults/apply'
import { FAULTS } from '../faults/catalogue'
import { openMobileBrowser } from '../rigs/mobileWeb'
import { signInUnlessSignedIn } from './accountSession'
import {
  Checkpoints,
  type CheckpointTarget,
  type JudgeRuntime,
  statusFromCheckpoints
} from './checkpoint'
import { coverageFile, startCoverage, writeCoverage } from './coverage'
import {
  baselineManifestPath,
  findAccount,
  type FixtureManifest,
  readBaselineManifest,
  requireMailbox,
  runSeatFixture,
  signInWithPassword,
  worldIdsOf
} from './fixtures'
import { deviceClassOf } from './goldens'
import type { ServerError } from './invariants'
import { Budget, createMessage, haikuJudge, judgeHasAuthority } from './judge'
import { attachDevice, connectDaemon, type MaestroDevice } from './maestro'
import { gogRunner, readMail, testAddressFor, waitForMail } from './mail'
import { findScenario, ROOT } from './manifest'
import { installedPackage, iosIsPhysical } from './prepare'
import {
  BlockedError,
  exitCodeFor,
  HarnessError,
  isAssertion,
  type RunResult,
  type Status,
  writeResult
} from './result'
import { seatServerErrors } from './seatLog'
import { type HandedSettings, hasSecret, readSecret } from './settings'
import { appendShortfalls, takeShortfalls } from './shortfalls'
import {
  disabledScenario,
  type E2eContext,
  SEAT_ONLY_SERVICES,
  type StackHandle,
  type Surface,
  type WatchedDevice,
  type WebSession
} from './spec'
import { startStack } from './stack'
import { openWebSession } from './web'

export interface RunOptions {
  id: string
  surface: string
  devices?: Record<string, string>
  seat?: string
  stack?: StackHandle
  runDir?: string
  retries?: number
  budgetUsd?: number
  /** Other scenarios share this seat, so a 5xx must name this one's world to count. */
  concurrent?: boolean
  /** The fault this run proves. A proxy fault is set on the stack's fault server. */
  fault?: string
  /** Records what the browser executed into this directory. */
  browserCoverage?: string
  /** Stands in for the configured judge, in tests. */
  judges?: JudgeRuntime
  /** What the devops runner handed over (`loadSettings()`), `{}` outside it. */
  settings: HandedSettings
  /**
   * The goldens to compare against, `<goldensDir>/<goldenKey>.png`; without
   * one, the run's own empty `<runDir>/goldens`, so every golden checkpoint
   * is unbaselined.
   */
  goldensDir?: string
  root?: string
}

export interface RunOutcome {
  result: RunResult
  exitCode: number
  runDir: string
}

function headRef(root: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf8'
    }).trim()
  } catch {
    return 'unknown'
  }
}

/** What a failed scenario's devices showed, for whoever reads the failure. */
async function keepEvidence(
  targets: CheckpointTarget[],
  runDir: string
): Promise<void> {
  for (const [index, target] of targets.entries()) {
    try {
      writeFileSync(
        join(runDir, `failure-${index}.png`),
        await target.device.screenshot()
      )
      writeFileSync(
        join(runDir, `failure-${index}.json`),
        JSON.stringify(await target.device.hierarchy(), null, 2)
      )
    } catch (error) {
      console.error(`No failure evidence: ${String(error)}`)
    }
  }
}

/** A checkpoint the scenario recorded as failed, without throwing. */
class CheckpointFailure extends Error {}

/** Breaks the screen just before a checkpoint looks at it. */
async function applyFault(
  fault: string | undefined,
  target: CheckpointTarget,
  surface: Surface
): Promise<void> {
  if (fault == null) return
  const script = styleScript(fault)
  if (script != null) {
    await target.device.evalBrowserScript({ script })
    return
  }
  // The device the checkpoint looks at, not the first one the run was given.
  if (fault === 'app-crash' && target.appId != null && target.udid != null) {
    killApp(surface, target.udid, target.appId)
  }
}

/** A simulator's status bar reads the same every run, so a golden can include it. */
function pinStatusBar(udid: string): void {
  execFileSync('xcrun', [
    'simctl',
    'status_bar',
    udid,
    'override',
    '--time',
    '9:41',
    '--batteryState',
    'charged',
    '--batteryLevel',
    '100',
    '--wifiBars',
    '3',
    '--cellularBars',
    '4'
  ])
}

/** The judge this machine has a key for, if any. A spent or absent budget stops it. */
function configuredJudges(options: RunOptions, root: string): JudgeRuntime {
  const budget = new Budget(
    options.budgetUsd ?? options.settings.judgeBudgetUsd ?? 0
  )
  if (!hasSecret(options.settings, 'anthropic')) {
    return { judge: undefined, budget, authoritative: false }
  }
  const client = {
    messages: {
      create: async (body: Record<string, unknown>) =>
        await createMessage(readSecret(options.settings, 'anthropic'), body)
    }
  }
  return {
    judge: haikuJudge(client),
    budget,
    authoritative: judgeHasAuthority(root, 'haiku')
  }
}

function spentOn(checkpoints: Checkpoints | undefined): number {
  let total = 0
  for (const record of checkpoints?.records ?? []) {
    total += record.ask?.costUsd ?? 0
    total += record.annotation?.costUsd ?? 0
  }
  return total
}

/** Runs one scenario on one surface, and always writes a truthful `result.json`. */
export async function runScenario(options: RunOptions): Promise<RunOutcome> {
  const root = options.root ?? ROOT
  const runDir =
    options.runDir ?? mkdtempSync(join(tmpdir(), 'teamstation-e2e-run-'))
  mkdirSync(runDir, { recursive: true })
  const started = Date.now()
  // When the attempt now running began: its server errors and mail are its own.
  let attemptStarted = started
  let attempts = 0
  const degradations: string[] = []
  let checkpoints: Checkpoints | undefined
  // What the judge cost on attempts a retry has since cleared.
  let spentBefore = 0
  let targetKind: RunResult['target']
  let deviceClass: string | undefined
  let failureKind: RunResult['failureKind']
  let serverErrors: ServerError[] = []
  const finish = (status: Status, reason?: string): RunOutcome => {
    // What the scenario noted (mail's gog, a seat's command, swift), in the run scope the CLI opened: in
    // result.json, and in the file a legacy sweep names for them (TS_E2E_SHORTFALLS).
    const noted = takeShortfalls()
    appendShortfalls(noted)
    const result: RunResult = {
      scenario: options.id,
      surface: options.surface,
      ref: headRef(root),
      deviceClass: deviceClass ?? options.surface,
      status,
      ...(reason == null ? {} : { reason }),
      durationMs: Date.now() - started,
      costUsd: spentBefore + spentOn(checkpoints),
      degradations,
      ...(targetKind == null ? {} : { target: targetKind }),
      ...(options.fault == null ? {} : { fault: options.fault }),
      ...(failureKind == null ? {} : { failureKind }),
      ...(serverErrors.length === 0 ? {} : { serverErrors }),
      checkpoints: checkpoints?.records ?? [],
      ...(checkpoints == null || checkpoints.unattributed.length === 0
        ? {}
        : { unattributedServerErrors: checkpoints.unattributed }),
      ...(attempts > 1 ? { attempts } : {}),
      ...(noted.length === 0 ? {} : { shortfalls: noted })
    }
    writeResult(runDir, result)
    return { result, exitCode: exitCodeFor(status), runDir }
  }

  // Every browser and daemon an attempt opened, closed before the next one
  // starts and whatever ends the run, so none holds a device afterwards.
  const sessions: WebSession[] = []
  const attached: Array<() => Promise<void>> = []
  const release = async (): Promise<void> => {
    for (const session of sessions.splice(0)) {
      await session.close().catch(() => undefined)
    }
    for (const close of attached.splice(0)) await close().catch(() => undefined)
  }
  // The proxy fault set on the stack, cleared when the run ends.
  let faultSet: StackHandle | undefined
  // A stack this run started for itself, stopped when it ends.
  let stopLocal: (() => Promise<void>) | undefined
  try {
    const { entry, spec } = findScenario(options.id, root)
    const surface = options.surface as Surface
    if (options.fault != null) refuseUnreachable(options.fault, surface)
    const needs = spec.surfaces[surface]
    if (needs == null) {
      throw new BlockedError(`${spec.id} does not run on ${options.surface}`)
    }
    if (spec.manual) throw new BlockedError('manual: a person must act')
    const off = disabledScenario(
      spec,
      entry.id.slice(entry.id.indexOf('#') + 1)
    )
    if (off != null) throw new BlockedError(off)
    for (const secret of spec.secrets) readSecret(options.settings, secret)
    const devices = options.devices ?? {}
    for (const need of needs.devices) {
      if (devices[need.role] == null) {
        throw new BlockedError(
          `no device passed for "${need.role}": use --device ${need.role}=<id>`
        )
      }
    }

    const scenarioName = entry.id.slice(entry.id.indexOf('#') + 1)
    const scenario = spec.scenarios[scenarioName]

    let handle: StackHandle
    if (options.stack != null) {
      handle = options.stack
    } else if (spec.stack === 'none') {
      handle = {
        kind: 'none',
        origin: '',
        webDir: undefined,
        adopt: async origin => origin,
        serverErrors: async () => undefined
      }
    } else if (
      spec.stack === 'seat' &&
      options.seat != null &&
      options.fault == null
    ) {
      const seat = options.settings.seats?.[options.seat]
      if (seat == null) {
        throw new BlockedError(
          `no seat "${options.seat}" in the handed settings`
        )
      }
      handle = {
        kind: 'seat',
        origin: seat.origin,
        webDir: undefined,
        adopt: async origin => origin,
        baselineManifest: baselineManifestPath(options.settings, {
          kind: 'seat',
          seat: options.seat
        }),
        seedWorld: async name =>
          runSeatFixture(options.settings, options.seat ?? '', name),
        serverErrors: async since => seatServerErrors(options.settings, since)
      }
    } else {
      for (const service of spec.services) {
        if (SEAT_ONLY_SERVICES.includes(service)) {
          throw new BlockedError(`${service} needs a seat: use --seat <name>`)
        }
      }
      // Every stack is a droplet of its own, brought up beforehand, except on
      // a machine that is one: the droplet sweep, which serves its own stack
      // and says so with E2E_LOCAL_STACK=1, starts one for a browser run.
      if (process.env.E2E_LOCAL_STACK !== '1') {
        throw new BlockedError(
          'needs a stack: npm run -s e2e -- stack up --ref <ref>, then --stack <id>'
        )
      }
      if (surface !== 'web-chromium') {
        throw new BlockedError(
          `${surface} needs a stack its device can reach: --stack <id>`
        )
      }
      const local = await startStack({
        services: spec.services,
        root,
        fault: options.fault,
        mailbox: options.settings.mailbox
      })
      stopLocal = local.stop
      handle = local
    }

    if (options.fault != null && FAULTS[options.fault]?.how === 'proxy') {
      if (handle.setFault == null) {
        throw new BlockedError(
          `${options.fault} needs a stack with a fault server: --stack <id> of a stack up stack`
        )
      }
      await handle.setFault(options.fault)
      faultSet = handle
    }

    targetKind =
      handle.kind === 'seat'
        ? { kind: 'seat', seat: options.seat }
        : { kind: handle.kind }
    checkpoints = new Checkpoints({
      scenarioId: options.id,
      surface,
      runDir,
      root,
      settings: options.settings,
      serverErrors: async () => await handle.serverErrors(attemptStarted),
      alone: options.concurrent !== true,
      worldIds: () => worldIdsOf(worlds),
      judges: options.judges ?? configuredJudges(options, root),
      ...(options.goldensDir == null ? {} : { goldensDir: options.goldensDir })
    })
    const running = checkpoints

    const worlds: FixtureManifest[] = []
    const targets: CheckpointTarget[] = []
    const watch = (device: any, info: WatchedDevice): CheckpointTarget => {
      const target = { device, consoleSeen: 0, ...info }
      targets.push(target)
      deviceClass ??= info.deviceClass
      return target
    }
    const ctx: E2eContext = {
      scenarioId: options.id,
      surface,
      runDir,
      stack: handle,
      device: role => {
        const id = devices[role]
        if (id == null) throw new BlockedError(`no device for "${role}"`)
        return id
      },
      secret: name => readSecret(options.settings, name),
      artifact: name => join(runDir, name),
      degrade: reason => {
        degradations.push(reason)
      },
      fault: options.fault,
      browser: async (size, emulation) => {
        const session = await openWebSession(runDir, size, emulation)
        sessions.push(session)
        if (options.browserCoverage != null) await startCoverage(session.page)
        watch(session.m, { deviceClass: session.deviceClass })
        return session
      },
      lastDevice: () => {
        const target = targets[targets.length - 1]
        if (target == null) throw new HarnessError('No device is attached yet')
        return target.device
      },
      fixture: async name => {
        if (handle.seedWorld == null) {
          throw new BlockedError('this target has no database to seed')
        }
        const manifest = await handle.seedWorld(name)
        worlds.push(manifest)
        return manifest
      },
      signIn: async (role, on) => {
        const account = findAccount(
          role,
          worlds,
          readBaselineManifest(handle.baselineManifest)
        )
        const target =
          on == null
            ? targets[targets.length - 1]
            : targets.find(row => row.device === on)
        if (target == null) {
          throw new HarnessError(`Signing in "${role}" has no device to use`)
        }
        // Safari keeps an earlier run's session: out of it first.
        await signInUnlessSignedIn(
          surface,
          target.device,
          account,
          signInWithPassword
        )
        return account
      },
      address: label => testAddressFor(requireMailbox(options.settings), label),
      mail: async (address, from, mailOptions = {}) => {
        const mailbox = requireMailbox(options.settings)
        const run = gogRunner(options.settings)
        const message = await waitForMail({
          run,
          mailbox,
          to: address,
          from,
          since: mailOptions.since ?? attemptStarted
        })
        return {
          subject: message.subject,
          at: message.date.getTime(),
          body: () => readMail(run, mailbox, message.id)
        }
      },
      attach: async (role, attachOptions) => {
        const id = ctx.device(role)
        const daemon = await connectDaemon(`e2e-${role}-${process.pid}`)
        // Registered the moment the daemon connects, so a failed attach
        // still shuts it down.
        const held: { device?: MaestroDevice } = {}
        attached.push(async () => {
          await held.device?.detach().catch(() => undefined)
          await daemon.shutdown()
        })
        // A phone keeps the build `prepare` installed and `setServer` pointed:
        // attaching never installs one, and names that build for clearState.
        const physicalIos =
          attachOptions.platform === 'ios' && iosIsPhysical(id)
        const installed = physicalIos ? installedPackage(id) : undefined
        const device = await attachDevice(daemon, runDir, {
          device: id,
          ...attachOptions,
          ...(physicalIos ? { noAppInstall: true } : {}),
          ...(installed == null ? {} : { appFile: installed })
        })
        held.device = device
        const info = await device.platformInfo()
        if (info.platform === 'ios' && info.isSimulator === true) {
          pinStatusBar(id)
        }
        watch(device, {
          deviceClass: deviceClassOf(info),
          udid: id,
          ...(typeof attachOptions.appId === 'string'
            ? { appId: attachOptions.appId }
            : {})
        })
        return device
      },
      mobileBrowser: async (role, url) =>
        await openMobileBrowser(
          surface,
          async attachOptions => await ctx.attach(role, attachOptions),
          url
        ),
      watch: (device, info) => {
        watch(device, info)
      },
      checkpoint: async (id, checkpoint, on) => {
        const target =
          on == null
            ? targets[targets.length - 1]
            : targets.find(row => row.device === on)
        if (target == null) {
          throw new HarnessError(`Checkpoint "${id}" has no device to look at`)
        }
        await applyFault(options.fault, target, surface)
        await running.check(id, checkpoint, target)
      }
    }

    const retries = options.retries ?? 0
    if (!Number.isInteger(retries) || retries < 0) {
      throw new HarnessError(
        `retries must be a whole number, 0 or more: ${retries}`
      )
    }
    let coverageIndex = 0
    const recordCoverage = async (): Promise<void> => {
      const webDir =
        process.env.TS_ASSESSMENT_COVERAGE_WEB_DIR ??
        process.env.TS_TAB_COVERAGE_WEB_DIR ??
        handle.webDir
      if (options.browserCoverage == null || webDir == null) return
      for (const session of sessions) {
        await writeCoverage(
          [session.page],
          webDir,
          handle.origin,
          coverageFile(options.browserCoverage, options.id, coverageIndex++)
        )
      }
    }
    let failure: Error | undefined
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        // A retry starts as the first attempt did: its own browsers, daemons,
        // worlds, devices and server-error cursor.
        await recordCoverage()
        await release()
        worlds.length = 0
        targets.length = 0
        degradations.length = 0
        deviceClass = undefined
        attemptStarted = Date.now()
      }
      attempts = attempt + 1
      failure = undefined
      spentBefore += spentOn(running)
      running.reset()
      try {
        await scenario(ctx)
        // A golden or judge checkpoint records its failure without throwing;
        // it fails the attempt all the same, so it is retried and keeps its
        // evidence like any other.
        const recorded = statusFromCheckpoints(running.records)
        if (recorded.status === 'failed') {
          failure = new CheckpointFailure(recorded.reason)
          continue
        }
        break
      } catch (error) {
        // Blocked or broken is no attempt's failure: another would be the
        // same, and it keeps no evidence and is no crash.
        if (error instanceof BlockedError || error instanceof HarnessError) {
          throw error
        }
        failure = error instanceof Error ? error : new Error(error as string)
      }
    }
    if (failure != null) {
      await keepEvidence(targets, runDir)
      failureKind =
        failure instanceof CheckpointFailure || isAssertion(failure)
          ? 'assertion'
          : 'crash'
      serverErrors = (await handle.serverErrors(attemptStarted)) ?? []
    }
    await recordCoverage()
    if (failure != null) throw failure
    const verdict = statusFromCheckpoints(running.records)
    if (verdict.status !== 'passed')
      return finish(verdict.status, verdict.reason)
    return finish(degradations.length > 0 ? 'passed-degraded' : 'passed')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof BlockedError) return finish('blocked', message)
    if (error instanceof HarnessError) return finish('harness-error', message)
    let quarantined = false
    try {
      const { quarantine } = findScenario(options.id, root).spec
      const name = options.id.slice(options.id.indexOf('#') + 1)
      quarantined =
        quarantine != null &&
        (quarantine.scenarios == null || quarantine.scenarios.includes(name))
    } catch {
      return finish('harness-error', message)
    }
    return finish(quarantined ? 'quarantined' : 'failed', message)
  } finally {
    await release()
    // Cleared whatever happened, so the stack's next run finds no fault set.
    await faultSet?.setFault?.(null).catch((error: unknown) => {
      console.error(`could not clear the stack's fault: ${String(error)}`)
    })
    await stopLocal?.().catch(() => undefined)
  }
}
