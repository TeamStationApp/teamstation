import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { StageOptions } from '@mason/types'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  appIdOf,
  applyDevelopIdentity,
  applyHoldInputStrip,
  assertLinkHost,
  buildIconFixtureIos,
  buildIos,
  buildTv,
  bundleIdsOf,
  CAMERAMAN_APP,
  CAMERAMAN_DEVELOP_APP,
  CHAT_BENCH_PARAM,
  compileAndroid,
  compileIconFixtureAndroid,
  copyGoogleServices,
  DEVELOP_APP,
  DIRECTOR_APP,
  DIRECTOR_DEVELOP_APP,
  DISTRIBUTOR_APP,
  DISTRIBUTOR_DEVELOP_APP,
  EXTRA_SEAT_DOMAINS,
  extraSeatDomains,
  GOOGLE_SERVICES,
  GOOGLE_SERVICES_SECRET,
  HOLD_INPUT_STRIP_PARAM,
  HOLD_VARIANT,
  ICON_FIXTURE_ABI,
  ICON_FIXTURE_APP,
  ICON_FIXTURE_DIR,
  LINK_HOST_PARAM,
  MAPS_KEY_CHECK,
  phoneLinkEnvironment,
  PLAY_PUBLISHER_SECRET,
  PLAY_TRACK,
  playAccessToken,
  playAssertion,
  PRODUCTION_WEB_HOST,
  provenanceEnvironment,
  RELEASE_CERTIFICATE,
  RELEASE_KEYSTORE_SECRET,
  RELEASE_PASSWORD_SECRET,
  releaseIos,
  releasePlayTesting,
  releaseToPlayTrack,
  releaseTv,
  rustEnvironment,
  SEAT_HOST,
  SEAT_PARAM,
  SEAT_SECRETS,
  seatEnvironment,
  seatHostAllowed,
  SENTRY_ANDROID_SECRET,
  SENTRY_TOKEN_SECRET,
  serverLogDsn,
  setup,
  signAabScript,
  signAndroid,
  signApkScript,
  signIconFixtureAndroid,
  SIMULATOR_VARIANT,
  STABLE_APP,
  TV_APP,
  webCredentialsHost
} from '../../Masonfile'
import { WEB_HOST } from '../../src/common/primaryUrl'
import { app, fixtureSettings, testRoot } from './config.test'
import { masonDeploy } from './mason'
import { buildEnvironment } from './prepare'
import { type Builder, nativeNumber } from './runner'
import { gitFixture } from './source.test'
import { type Endpoint, endpoint } from './upload.test'

let root: string, source: string, config: string, service: Endpoint

/**
 * A fake `ctx.secret` that holds TS_EXTRA_SEAT_DOMAINS as `value`. Without a
 * value it throws for every name, as Mason does for an undeclared secret, so
 * a check that reads the secret when it need not fails the test.
 */
function seatSecret(value?: string): (name: string) => string {
  return name => {
    if (value == null || name !== EXTRA_SEAT_DOMAINS)
      throw new Error(`The stage did not declare the secret ${name}`)
    return value
  }
}

/**
 * Runs `body` with `process.env.TS_EXTRA_SEAT_DOMAINS` set to `value`, then
 * puts back what was there: the seat check must not read it.
 */
function withProcessSeatDomains<T>(value: string, body: () => T): T {
  const before = process.env.TS_EXTRA_SEAT_DOMAINS
  process.env.TS_EXTRA_SEAT_DOMAINS = value
  try {
    return body()
  } finally {
    if (before == null) delete process.env.TS_EXTRA_SEAT_DOMAINS
    else process.env.TS_EXTRA_SEAT_DOMAINS = before
  }
}

function regexEscape(value: string): string {
  return String(value).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
}
const builder: Builder = async context => {
  const file = path.join(context.source, context.target.platform + '.ipa')
  writeFileSync(file, 'fake-compiler-package')
  return {
    file,
    buildNumber: nativeNumber(context.target.platform, context.buildNumber)
  }
}
const ANDROID_MAPPING = 'android/app/build/outputs/mapping/release/mapping.txt'
/** The copy of the mapping that sentry-cli uploads. */
const ANDROID_MAPPING_UPLOAD =
  '.mason-tools/sentry-mapping/android/app/mapping.txt'
/** Where the ProGuard UUID is written, outside the source tree. */
const ANDROID_DEBUG_META = '.mason-tools/sentry-debug-meta/android/app'
/** A stand-in for the Mason secret that names the Sentry server and projects. */
const SENTRY_ANDROID = {
  url: 'https://sentry.example.test',
  org: 'example-org',
  apps: {
    'app.teamstation.app': {
      dsn: 'https://0123456789abcdef0123456789abcdef@sentry.example.test/2',
      project: 'example-app'
    },
    'app.teamstation.cameraman': {
      dsn: 'https://fedcba9876543210fedcba9876543210@sentry.example.test/6',
      project: 'example-cameraman'
    }
  }
}
/** The Android compile's secrets: the Sentry token, and the Sentry config. */
function sentrySecret(name: string): string | undefined {
  if (name === SENTRY_TOKEN_SECRET) return 'sentry-token'
  if (name === SENTRY_ANDROID_SECRET) return JSON.stringify(SENTRY_ANDROID)
  return undefined
}
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
/** What R8 writes when Gradle builds the release: a mapping in the workspace. */
function writeMapping(workspace: string, text: string): void {
  const file = path.join(workspace, ANDROID_MAPPING)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}
/** A workspace holding this checkout's package.json, for a compile to read. */
function androidWorkspace(): string {
  const workspace = mkdtempSync(path.join(tmpdir(), 'android-app-'))
  writeFileSync(
    path.join(workspace, 'package.json'),
    readFileSync('package.json', 'utf8')
  )
  return workspace
}
function environment(): NodeJS.ProcessEnv {
  return {
    MASON_APP: app,
    MASON_BRANCH: 'master',
    MASON_PLATFORMS: 'ios,android',
    DEPLOY_CONFIG_FILE: config,
    BUILD_NUMBER_FILE: path.join(root, 'buildNum.json'),
    MASON_RESULT_FILE: path.join(root, 'result.json')
  }
}
function saveConfig(iosOnly = false, credentialEnv?: string): void {
  const settings = fixtureSettings(root) as {
    apps: Record<
      string,
      { ios: { upload: object }; android?: { upload: object } }
    >
  }
  const upload = {
    kind: 'mason',
    origin: service.origin,
    channelKey: 'fixture',
    ...(credentialEnv == null
      ? { tokenFile: path.join(root, 'token.json') }
      : { credentialEnv })
  }
  settings.apps[app].ios.upload = upload
  if (iosOnly) delete settings.apps[app].android
  else settings.apps[app].android!.upload = upload
  writeFileSync(
    config,
    JSON.stringify({ schemaVersion: 1, branches: { master: { settings } } }),
    { mode: 0o600 }
  )
}
describe('TeamStation Mason entrypoint', () => {
  beforeEach(async () => {
    root = testRoot('mason-entry-')
    source = gitFixture(root)
    service = await endpoint(root)
    config = path.join(root, 'deployConfig.json')
    saveConfig()
    writeFileSync(
      path.join(root, 'token.json'),
      JSON.stringify({
        schemaVersion: 1,
        origin: service.origin,
        token: 'synthetic-token'
      }),
      { mode: 0o600 }
    )
  })
  afterEach(async () => {
    delete process.env.FIXTURE_UPLOAD_CREDENTIAL
    await service.close()
    rmSync(root, { recursive: true, force: true })
  })
  it('builds and publishes both platforms using only the Mason environment secret', async () => {
    process.env.FIXTURE_UPLOAD_CREDENTIAL = readFileSync(
      path.join(root, 'token.json'),
      'utf8'
    )
    rmSync(path.join(root, 'token.json'))
    saveConfig(false, 'FIXTURE_UPLOAD_CREDENTIAL')
    assert.equal(
      await masonDeploy(
        environment(),
        source,
        { ios: builder, android: builder },
        false
      ),
      0
    )
    const result = JSON.parse(
      readFileSync(environment().MASON_RESULT_FILE!, 'utf8')
    )
    assert.equal(result.status, 'succeeded')
    assert.equal(service.requests.length, 2)
    assert(
      service.requests.every(request =>
        request.body.includes('synthetic-token')
      )
    )
  })
  it('builds the supplied checkout with one counter allocation and reports success', async () => {
    assert.equal(
      await masonDeploy(
        environment(),
        source,
        { ios: builder, android: builder },
        false
      ),
      0
    )
    const result = JSON.parse(
      readFileSync(environment().MASON_RESULT_FILE!, 'utf8')
    ) as { status: string }
    assert.equal(result.status, 'succeeded')
    assert.equal(
      (
        JSON.parse(
          readFileSync(environment().BUILD_NUMBER_FILE!, 'utf8')
        ) as unknown[]
      ).length,
      1
    )
  })
  it('passes APP_SERVER_URL from the job environment into deployment', async () => {
    const verify: Builder = async context => {
      assert.equal(
        buildEnvironment(context).TS_API_BASE_URL,
        'https://preview.example.test/api/v1'
      )
      return await builder(context)
    }
    assert.equal(
      await masonDeploy(
        { ...environment(), APP_SERVER_URL: 'preview.example.test' },
        source,
        { ios: verify, android: verify },
        false
      ),
      0
    )
    assert.equal(
      await masonDeploy(
        { ...environment(), APP_SERVER_URL: 'http://preview.example.test' },
        source,
        { ios: verify },
        false
      ),
      1
    )
  })
  it('reports missing settings as partial while uploading configured platforms', async () => {
    saveConfig(true)
    assert.equal(
      await masonDeploy(environment(), source, { ios: builder }, false),
      1
    )
    assert.equal(
      (
        JSON.parse(readFileSync(environment().MASON_RESULT_FILE!, 'utf8')) as {
          status: string
        }
      ).status,
      'partial'
    )
  })
  it('reports missing and failed platforms and rejects invalid environment', async () => {
    saveConfig(true)
    assert.equal(
      await masonDeploy(
        { ...environment(), MASON_PLATFORMS: 'android' },
        source,
        {},
        false
      ),
      1
    )
    assert.equal(
      await masonDeploy(
        environment(),
        source,
        {
          ios: async () => {
            throw new Error('fixture failure')
          }
        },
        false
      ),
      1
    )
    await assert.rejects(masonDeploy({}), /Missing/)
    await assert.rejects(
      masonDeploy({ ...environment(), MASON_PLATFORMS: 'ios,ios' }),
      /Duplicate/
    )
    assert.equal(
      await masonDeploy(
        { ...environment(), MASON_PLATFORMS: 'ios' },
        source,
        {},
        true
      ),
      1
    )
  })
  it('still publishes Android when Ruby dependency setup fails', async () => {
    const settings = JSON.parse(readFileSync(config, 'utf8'))
    settings.branches.master.settings.tools = {
      bundle: path.join(root, 'missing-bundle')
    }
    writeFileSync(config, JSON.stringify(settings), { mode: 0o600 })
    let appleCalled = false
    const code = await masonDeploy(
      environment(),
      source,
      {
        ios: async c => {
          appleCalled = true
          return await builder(c)
        },
        android: builder
      },
      true
    )
    assert.equal(code, 1)
    assert.equal(appleCalled, false)
    const result = JSON.parse(
      readFileSync(environment().MASON_RESULT_FILE!, 'utf8')
    )
    assert.equal(result.messages.includes('android uploaded'), true)
    assert.equal(
      result.messages.includes(
        'ios build failed (missing-bundle could not start); no package was published'
      ),
      true
    )
  })
  it('prepares Ruby before publishing Apple packages', async () => {
    const bundle = path.join(root, 'fixture-bundle')
    writeFileSync(bundle, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const settings = JSON.parse(readFileSync(config, 'utf8'))
    settings.branches.master.settings.tools = { bundle }
    writeFileSync(config, JSON.stringify(settings), { mode: 0o600 })
    assert.equal(
      await masonDeploy(
        environment(),
        source,
        { ios: builder, android: builder },
        true
      ),
      0
    )
  })
  it('rejects invalid environment through the executable deploy entry', async () => {
    const child = spawn(
      process.execPath,
      ['-r', 'sucrase/register', 'scripts/deploy/mason.ts'],
      {
        cwd: path.resolve('.'),
        env: {
          PATH: process.env.PATH,
          NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE
        },
        stdio: 'ignore'
      }
    )
    assert.equal(await new Promise(resolve => child.once('exit', resolve)), 1)
  })
})

describe('TeamStation pipeline Masonfile', () => {
  const workspaces: string[] = []
  afterEach(() => {
    for (const workspace of workspaces.splice(0))
      rmSync(workspace, { recursive: true, force: true })
  })
  it('builds on an on-prem builder and signs the Android release on the signing node', async () => {
    const stages: Record<string, unknown> = {}
    const workflows: Record<string, Record<string, unknown>> = {}
    setup({
      apiVersion(version) {
        assert.equal(version, 1)
      },
      buildNumber(key, options) {
        assert.ok(
          [
            STABLE_APP,
            TV_APP,
            DIRECTOR_APP,
            DIRECTOR_DEVELOP_APP,
            CAMERAMAN_APP,
            CAMERAMAN_DEVELOP_APP,
            DISTRIBUTOR_APP,
            DISTRIBUTOR_DEVELOP_APP,
            ICON_FIXTURE_APP
          ].includes(key)
        )
        assert.equal(options?.format, 'YYMMDDCC')
        assert.equal(options?.timeZone, 'America/Los_Angeles')
      },
      parallel() {
        assert.fail('the build stages belong to the build workflow')
      },
      workflow(name, options, declare) {
        const recorded: Record<string, unknown> = { options }
        if (name === 'build') {
          declare({
            stage(stageName, stageOptions) {
              recorded[stageName] = stageOptions
            },
            parallel(groupName, members, groupOptions) {
              assert.equal(groupName, 'build')
              assert.equal(groupOptions?.failFast, false)
              Object.assign(stages, members)
            }
          })
        }
        workflows[name] = recorded
      }
    })
    const ios = stages.ios as Array<{
      name: string
      on: { type: string }
      secrets?: string[]
      tools?: { node: string; xcode: string; rust: string }
      apple: { distribution: string; app: string; bundleIds?: string[] }
      checkout?: boolean | { depth: number }
      when?: { branch?: string[]; params?: Record<string, string> }
    }>
    const android = stages.android as Array<{
      name: string
      on: { type: string; labels?: readonly string[] }
      tools: {
        node?: string
        android?: string[]
        rust?: string
        apt?: string[]
        androidLicenses?: string
      }
      publishes?: string[]
      secrets?: string[]
    }>
    assert.equal(ios[0]?.name, 'archive')
    assert.deepEqual(ios[0]?.on, [
      { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
      { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
    ])
    assert.equal(ios[0]?.apple.distribution, 'adHoc')
    assert.equal(ios[0]?.apple.app, 'app.teamstation.app')
    // The archive signs the app and its notification extension.
    assert.deepEqual(ios[0]?.apple.bundleIds, [
      'app.teamstation.app',
      'app.teamstation.app.notifications'
    ])
    assert.equal(ios[0]?.tools?.node, '24')
    assert.equal(ios[0]?.tools?.xcode, '>=27.0 <27.3')
    assert.equal(ios[0]?.tools?.rust, '1.98.0')
    assert.equal(ios[1]?.name, 'release')
    assert.deepEqual(ios[1]?.on, [
      { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
      { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
    ])
    assert.equal(ios[1]?.apple.distribution, 'appStore')
    assert.deepEqual(ios[1]?.apple.bundleIds, bundleIdsOf(STABLE_APP))
    assert.deepEqual(ios[1]?.checkout, { depth: 1 })
    assert.deepEqual(ios[1]?.when, {
      branch: ['master'],
      params: { seat: 'production' }
    })
    assert.deepEqual(Object.keys(workflows), [
      'build',
      'tvos',
      'director',
      'cameraman',
      'distributor',
      'icon-fixture'
    ])
    assert.deepEqual(workflows.build?.options, {
      params: {
        seat: SEAT_PARAM,
        chatBench: CHAT_BENCH_PARAM,
        holdInputStrip: HOLD_INPUT_STRIP_PARAM,
        linkHost: LINK_HOST_PARAM
      }
    })
    assert.deepEqual(CHAT_BENCH_PARAM, {
      type: 'choice',
      choices: ['false', 'true'],
      default: 'false'
    })
    // The hold build is asked for, never made by default.
    assert.deepEqual(HOLD_INPUT_STRIP_PARAM, {
      type: 'boolean',
      default: false
    })
    assert.deepEqual(workflows.tvos?.options.params, { seat: SEAT_PARAM })
    const linkHost = new RegExp(LINK_HOST_PARAM.pattern)
    for (const value of ['develop', 'seat']) assert.match(value, linkHost)
    for (const value of ['production', '']) {
      assert.doesNotMatch(value, linkHost)
    }
    // A seat, production, or a host name: the master checks only the shape,
    // any valid DNS name of two or more lower-case labels. The build stages
    // then refuse a host outside seatHostAllowed.
    const pattern = new RegExp(SEAT_PARAM.pattern)
    for (const seat of [
      'production',
      '1',
      '8',
      'stack.example.test',
      'stack-07.example.test',
      'a.b'
    ]) {
      assert.match(seat, pattern)
    }
    for (const seat of [
      'develop3.teamstation.app',
      'app.teamstation.app',
      'a.b.teamstation.app'
    ]) {
      assert.match(seat, pattern)
      assert.match(seat, SEAT_HOST)
    }
    assert.doesNotMatch('stack.example.test', SEAT_HOST)
    assert.doesNotMatch('teamstation.app', SEAT_HOST)
    assert.doesNotMatch('stack.teamstation.app.example.test', SEAT_HOST)
    // Never a scheme, port, path, upper case, one label, an empty or
    // dash-edged label, a trailing dot or a numeric top label.
    for (const seat of [
      '9',
      '',
      'localhost',
      'Stack.example.test',
      'https://stack.example.test',
      'stack.example.test:443',
      'stack.example.test/api',
      'stack..example.test',
      '-stack.example.test',
      'stack-.example.test',
      'stack.example.test.',
      '192.0.2.7',
      ' stack.example.test'
    ]) {
      assert.doesNotMatch(seat, pattern)
      assert.doesNotMatch(seat, SEAT_HOST)
    }
    assert.equal(android[0]?.name, 'compile')
    assert.deepEqual(android[0]?.on, [
      { type: 'on-prem', os: 'linux', arch: 'x64', labels: ['builder'] },
      { type: 'on-prem', os: 'linux', arch: 'arm64', labels: ['builder'] },
      { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
      { type: 'cloud', os: 'linux', arch: 'x64', labels: ['builder'] },
      { type: 'cloud', os: 'linux', arch: 'arm64', labels: ['builder'] },
      { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
    ])
    assert.equal(android[0]?.tools.rust, '1.98.0')
    assert.deepEqual(android[0]?.tools.apt, ['build-essential'])
    assert.deepEqual(android[0]?.tools.android, [
      'platforms;android-37.0',
      'build-tools;37.0.0',
      'ndk;27.1.12297006',
      'cmake;3.22.1'
    ])
    assert.deepEqual(android[0]?.secrets, [
      'GOOGLE_MAPS_ANDROID_API_KEY',
      GOOGLE_SERVICES_SECRET,
      EXTRA_SEAT_DOMAINS,
      SENTRY_TOKEN_SECRET,
      SENTRY_ANDROID_SECRET
    ])
    // The stages that check the seat declare its secret; the rest do not.
    assert.deepEqual(SEAT_SECRETS, ['TS_EXTRA_SEAT_DOMAINS'])
    assert.deepEqual(ios[0]?.secrets, [EXTRA_SEAT_DOMAINS])
    assert.equal(ios[1]?.secrets, undefined)
    assert.deepEqual(android[1]?.secrets, [
      RELEASE_KEYSTORE_SECRET,
      RELEASE_PASSWORD_SECRET
    ])
    assert.equal(android[1]?.name, 'sign')
    assert.deepEqual(android[1]?.on, {
      type: 'on-prem',
      os: 'macos',
      arch: 'arm64',
      labels: ['android-signing']
    })
    assert.equal(android[1]?.tools.androidLicenses, 'accept')
    assert.deepEqual(android[1]?.publishes, ['app.teamstation.app'])
    const play = android[2] as (typeof android)[number] & {
      checkout?: { depth: number }
      when?: { branch?: string[]; params?: Record<string, string> }
    }
    assert.equal(play?.name, 'play')
    assert.deepEqual(play?.on, {
      type: 'on-prem',
      os: 'macos',
      arch: 'arm64',
      labels: ['android-signing']
    })
    assert.deepEqual(play?.secrets, [PLAY_PUBLISHER_SECRET])
    assert.deepEqual(play?.checkout, { depth: 1 })
    assert.deepEqual(play?.when, {
      branch: ['master'],
      params: { seat: 'production' }
    })
    assert.equal(android.length, 3)
    const commands: string[] = []
    const workspace = androidWorkspace()
    workspaces.push(workspace)
    const ctx = {
      workspace,
      run: {
        branch: 'master',
        commit: '0123456789abcdef0123456789abcdef01234567',
        params: { seat: 'production' }
      },
      async sh(
        command: string,
        options?: {
          env?: {
            MASON_BUILD_NUMBER?: string
            MASON_APP_VERSION?: string
            TS_API_BASE_URL?: string
            TS_BUILD_INFO?: string
            TS_KEYSTORE?: string
            TS_STORE_PASSWORD?: string
          }
        }
      ) {
        commands.push(command)
        // R8 writes the same mapping for the APK and the bundle.
        if (command.includes('--init-script mason-version.gradle'))
          writeMapping(workspace, 'a.b -> Example:\n')
        if (options?.env?.TS_KEYSTORE != null)
          commands.push(
            `signing:${options.env.TS_KEYSTORE}:${options.env.TS_STORE_PASSWORD ?? ''}`
          )
        if (options?.env?.MASON_BUILD_NUMBER != null)
          commands.push(`build-number:${options.env.MASON_BUILD_NUMBER}`)
        if (options?.env?.MASON_APP_VERSION != null)
          commands.push(`app-version:${options.env.MASON_APP_VERSION}`)
        if (options?.env?.TS_API_BASE_URL != null)
          commands.push(`api:${options.env.TS_API_BASE_URL}`)
        if (options?.env?.TS_BUILD_INFO != null)
          commands.push(`info:${options.env.TS_BUILD_INFO}`)
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber(key: string) {
        assert.equal(key, STABLE_APP)
        return '26103101'
      },
      secret(name: string) {
        const sentry = sentrySecret(name)
        if (sentry != null) return sentry
        assert.equal(name, RELEASE_PASSWORD_SECRET)
        return 'store-password'
      },
      log: {
        info() {},
        warn(message: string) {
          commands.push(`warn:${message}`)
        }
      },
      secretFile(name: string) {
        // A stage outside Mason with no Firebase file: nothing is copied.
        if (name === GOOGLE_SERVICES_SECRET) return ''
        assert.equal(name, RELEASE_KEYSTORE_SECRET)
        return '/private/secret-1'
      },
      async stash(name: string, paths?: string | string[]) {
        const listed = Array.isArray(paths) ? paths.join(',') : (paths ?? '')
        commands.push(`stash:${name}:${listed}`)
      },
      async unstash(name: string) {
        commands.push(`unstash:${name}`)
      },
      artifacts: {
        async save(name: string) {
          commands.push(`save:${name}`)
        }
      },
      fs: {
        async glob(pattern: string) {
          commands.push(`glob:${pattern}`)
          if (pattern.endsWith('.aab'))
            return ['android/app/build/outputs/bundle/release/app-release.aab']
          return ['android/app/build/outputs/apk/release/app-release.apk']
        }
      },
      async publish(options: {
        platform: string
        path: string
        variant?: string
      }) {
        commands.push(
          `publish:${options.platform}:${options.path}${options.variant == null ? '' : `:${options.variant}`}`
        )
      },
      apple: {
        async archive(options: {
          scheme: string
          version?: string
          buildNumber?: string
          xcargs?: string[]
          env?: {
            CARGO_HOME?: string
            TS_API_BASE_URL?: string
            TS_BUILD_INFO?: string
          }
        }) {
          commands.push(
            `archive:${options.scheme}:${options.version ?? ''}:${options.buildNumber ?? ''}`
          )
          commands.push(`xcargs:${(options.xcargs ?? []).join(' ')}`)
          commands.push(`cargo:${options.env?.CARGO_HOME ?? ''}`)
          if (options.env?.TS_API_BASE_URL != null)
            commands.push(`api:${options.env.TS_API_BASE_URL}`)
          if (options.env?.TS_BUILD_INFO != null)
            commands.push(`info:${options.env.TS_BUILD_INFO}`)
          return {
            archive: 'build/TeamStation.xcarchive',
            ipa: 'build/TeamStation.ipa',
            dsyms: 'build/TeamStation.dSYM'
          }
        }
      }
    }
    await buildIos(ctx)
    await compileAndroid(ctx)
    await signAndroid(ctx)
    const log = commands.join('\n')
    assert.match(log, /\.mason-tools\/node_modules\/\.bin\/aikido-npm ci/)
    assert.match(log, /node scripts\/deploy\/patchExpoModulesJsi\.mjs/)
    assert.match(log, /pod install/)
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    assert.match(
      log,
      new RegExp(`archive:TeamStation:${regexEscape(version)}:26103101`)
    )
    assert.match(log, new RegExp(`app-version:${regexEscape(version)}`))
    assert.match(
      log,
      /android\.defaultConfig\.versionName = System\.getenv\('MASON_APP_VERSION'\)/
    )
    assert.match(log, /xcargs:SWIFT_ENABLE_EXPLICIT_MODULES=NO/)
    assert.match(log, /TS_APP_LINK_HOST=app.teamstation.app/)
    // Production's web sign-in is on the public site's own host.
    assert.match(log, /TS_WEB_CREDENTIALS_HOST=web\.teamstation\.app/)
    assert.match(
      log,
      /TS_APP_ENTITLEMENTS=TeamStation\/TeamStation.entitlements/
    )
    // The archive's tokens are production APNs's, and the extension is signed
    // without the filtering entitlement Apple has not granted.
    assert.match(log, /TS_APS_ENVIRONMENT=production/)
    assert.match(
      log,
      /TS_NSE_ENTITLEMENTS=TeamStationNotifications\.entitlements/
    )
    assert.match(log, /cargo:.*\.mason\/tools\/rust\/1\.98\.0\/cargo/)
    // A run without holdInputStrip publishes the default variant.
    assert.match(log, /^publish:ios:build\/TeamStation\.ipa$/m)
    assert.match(
      log,
      /^publish:android:android\/app\/build\/outputs\/apk\/release\/app-release\.apk$/m
    )
    assert.equal(log.includes('CODE_SIGNING_ALLOWED'), false)
    assert.match(log, /cargo install cargo-ndk/)
    assert.match(
      log,
      /stash:play-bundle:android\/app\/build\/outputs\/bundle\/release\/app-release\.aab/
    )
    assert.match(log, /MASON_BUILD_NUMBER/)
    assert.match(log, /build-number:26103101/)
    assert.match(
      log,
      /--init-script mason-version\.gradle :app:assembleRelease\n/
    )
    assert.match(
      log,
      /--init-script mason-version\.gradle :app:bundleRelease -PreactNativeArchitectures=arm64-v8a,armeabi-v7a/
    )
    assert.equal(log.includes('-PversionCode'), false)
    const assemble = commands.findIndex(line =>
      line.endsWith(':app:assembleRelease')
    )
    const mapsCheck = commands.findIndex(line =>
      line.includes('com.google.android.geo.API_KEY')
    )
    const bundle = commands.findIndex(line =>
      line.includes(':app:bundleRelease')
    )
    assert.ok(assemble >= 0 && assemble < mapsCheck && mapsCheck < bundle)
    assert.equal(commands[mapsCheck], MAPS_KEY_CHECK)
    assert.match(log, /stash:ios-adhoc:build\/TeamStation\.ipa/)
    assert.match(
      log,
      /stash:android-release:.*apk\/release\/\*\.apk,.*bundle\/release\/\*\.aab,android\/app\/build\/outputs\/mapping\/release\/mapping\.txt/
    )
    assert.match(log, /node_modules\/\.bin\/sentry-cli upload-proguard --uuid /)
    assert.equal(log.includes('warn:'), false)
    assert.match(log, /unstash:android-release/)
    assert.equal(log.includes('.local/bin'), false)
    const apkSign = commands.indexOf(
      signApkScript('android/app/build/outputs/apk/release')
    )
    const aabSign = commands.indexOf(
      signAabScript('android/app/build/outputs/bundle/release')
    )
    assert.ok(apkSign >= 0 && aabSign > apkSign)
    for (const at of [apkSign, aabSign])
      assert.equal(commands[at + 1], 'signing:/private/secret-1:store-password')
    assert.match(log, /save:ios-ipa/)
    assert.match(log, /save:android-apk/)
    assert.match(log, /save:android-mapping/)
    assert.match(log, /save:android-aab/)
    // Production is explicit, even without injected client configuration.
    assert.match(log, /api:https:\/\/app.teamstation.app\/api\/v1/)
    const recorded = commands
      .filter(line => line.startsWith('info:'))
      .map(
        line =>
          JSON.parse(line.slice('info:'.length)) as {
            app: string
            version: string
            buildNumber: string
            branch: string
            commit: string
            builtAt: string
          }
      )
    // The iOS archive, the Android APK and the Play bundle.
    assert.equal(recorded.length, 3)
    for (const info of recorded) {
      assert.equal(info.app, 'TeamStation')
      assert.equal(info.version, version)
      assert.equal(info.buildNumber, '26103101')
      assert.equal(info.branch, 'master')
      assert.equal(info.commit, '0123456789abcdef0123456789abcdef01234567')
      assert.equal(Number.isNaN(Date.parse(info.builtAt)), false)
    }
  })

  it('points both platforms at a development seat', async () => {
    const apis: string[] = []
    const published: string[] = []
    const workspace = mkdtempSync(path.join(tmpdir(), 'seat-app-'))
    const files: Record<string, string> = {
      'android/app/build.gradle': 'applicationId "app.teamstation.app"\n',
      'android/app/src/main/res/values/strings.xml':
        '<string name="app_name">TeamStation</string>\n',
      'ios/TeamStation.xcodeproj/project.pbxproj':
        'TS_APP_BUNDLE_ID = app.teamstation.app;\nPRODUCT_NAME = TeamStation;\n',
      'ios/TeamStation/Info.plist':
        '<key>CFBundleDisplayName</key>\n\t<string>TeamStation</string>\n<key>CFBundleURLName</key>\n\t\t\t<string>app.teamstation.app</string>\n\t\t\t<array>\n\t\t\t\t<string>teamstation</string>\n\t\t\t</array>\n',
      'android/app/src/main/AndroidManifest.xml':
        '            <data android:scheme="teamstation" />\n',
      'package.json': JSON.stringify({ version: '1.2.3' })
    }
    for (const [file, text] of Object.entries(files)) {
      const full = path.join(workspace, file)
      mkdirSync(path.dirname(full), { recursive: true })
      writeFileSync(full, text)
    }
    const ctx = {
      workspace,
      run: {
        branch: 'paul/example',
        commit: '89abcdef0123456789abcdef0123456789abcdef',
        params: { seat: '3', holdInputStrip: true }
      },
      async sh(
        command: string,
        options?: { env?: { TS_API_BASE_URL?: string } }
      ) {
        if (command.includes('holdRelease/install.mjs')) apis.push('hold-strip')
        if (options?.env?.TS_API_BASE_URL != null) {
          apis.push(`gradle:${options.env.TS_API_BASE_URL}`)
          writeMapping(workspace, 'a.b -> Example:\n')
        }
        if (command.includes('com.google.android.geo.API_KEY'))
          apis.push('maps-key-check')
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber(key: string) {
        published.push(key)
        return '26110301'
      },
      secret: (name: string) => sentrySecret(name) ?? '',
      log: {
        info() {},
        warn(message: string) {
          apis.push(`warn:${message}`)
        }
      },
      async stash(name: string) {
        apis.push(`stash:${name}`)
      },
      artifacts: {
        async save() {}
      },
      async publish(options: { app: string; variant?: string }) {
        published.push(`${options.app}:${options.variant ?? ''}`)
      },
      apple: {
        async archive(options: { env?: Record<string, string> }) {
          apis.push(`xcode:${options.env?.TS_API_BASE_URL ?? ''}`)
          // Only Android builds carry a crash DSN.
          assert.equal(options.env?.TS_SENTRY_CRASH_DSN, undefined)
          return {
            archive: 'build/TeamStation.xcarchive',
            ipa: 'build/TeamStation.ipa',
            dsyms: 'build/TeamStation.dSYM'
          }
        }
      }
    }
    // Firebase's configuration, as Mason writes the declared secret file.
    const secret = path.join(workspace, 'secret-1')
    writeFileSync(secret, '{"project_info":{"project_id":"example"}}')
    const secretFiles: string[] = []
    const stage = {
      ...ctx,
      secretFile(name: string) {
        secretFiles.push(name)
        return secret
      }
    }
    try {
      await buildIos(stage)
      await compileAndroid(stage)
      assert.deepEqual(secretFiles, [GOOGLE_SERVICES_SECRET])
      // The hold build's strip goes in before each native build.
      assert.deepEqual(apis, [
        'hold-strip',
        'xcode:https://develop3.teamstation.app/api/v1',
        'stash:ios-adhoc',
        'hold-strip',
        'gradle:https://develop3.teamstation.app/api/v1',
        'maps-key-check',
        'stash:android-release'
      ])
      // A hold run publishes no default-variant build: only HOLD_VARIANT.
      assert.deepEqual(published, [
        DEVELOP_APP,
        `${DEVELOP_APP}:${HOLD_VARIANT}`,
        DEVELOP_APP
      ])
      assert.match(
        readFileSync(path.join(workspace, 'android/app/build.gradle'), 'utf8'),
        /applicationId "app\.teamstation\.develop"/
      )
      assert.equal(
        readFileSync(path.join(workspace, GOOGLE_SERVICES), 'utf8'),
        '{"project_info":{"project_id":"example"}}'
      )
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('builds Android without push when a stage outside Mason has no Firebase configuration', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'google-services-'))
    try {
      mkdirSync(path.join(root, 'android/app'), { recursive: true })
      assert.equal(copyGoogleServices(root, undefined), false)
      assert.equal(copyGoogleServices(root, ''), false)
      assert.equal(existsSync(path.join(root, GOOGLE_SERVICES)), false)
      // Named but not there is a builder set up wrong, not a build without push.
      assert.throws(
        () => copyGoogleServices(root, path.join(root, 'gone.json')),
        /ENOENT/
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('checks the release APK manifest for exactly the Maps key, naming each failure', () => {
    const key = 'AIzaTestOnlyMapsKey0123456789abcdefghij'
    const root = mkdtempSync(path.join(tmpdir(), 'maps-key-check-'))
    const tools = path.join(root, 'sdk', 'build-tools')
    const apks = path.join(root, 'android', 'app/build/outputs/apk/release')
    const manifest = (value: string): string =>
      [
        '      E: meta-data (line=73)',
        '        A: http://schemas.android.com/apk/res/android:name(0x01010003)="com.google.android.geo.API_KEY" (Raw: "com.google.android.geo.API_KEY")',
        `        A: http://schemas.android.com/apk/res/android:value(0x01010024)="${value}" (Raw: "${value}")`,
        '      E: activity (line=76)'
      ].join('\n')
    const aapt2 = (version: string, body: string): void => {
      mkdirSync(path.join(tools, version), { recursive: true })
      const file = path.join(tools, version, 'aapt2')
      writeFileSync(file, `#!/bin/sh\n${body}\n`)
      chmodSync(file, 0o755)
    }
    const check = (
      env: Record<string, string | undefined>
    ): { status: number | null; out: string } => {
      const result = spawnSync('sh', ['-c', MAPS_KEY_CHECK], {
        cwd: path.join(root, 'android'),
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          ANDROID_HOME: path.join(root, 'sdk'),
          ...env
        }
      })
      return { status: result.status, out: result.stdout + result.stderr }
    }
    try {
      mkdirSync(apks, { recursive: true })
      writeFileSync(path.join(apks, 'app-release.apk'), '')
      writeFileSync(path.join(root, 'manifest.txt'), manifest(key))
      // The newest build-tools wins: 9.0.0 sorts below 37.0.0 only by version.
      aapt2('9.0.0', 'exit 9')
      aapt2('37.0.0', `cat '${path.join(root, 'manifest.txt')}'`)
      const pass = check({ GOOGLE_MAPS_ANDROID_API_KEY: key })
      assert.deepEqual(pass, {
        status: 0,
        out: 'The release APK carries the Google Maps key.\n'
      })
      for (const [env, message] of [
        [{ GOOGLE_MAPS_ANDROID_API_KEY: `${key}x` }, 'has no Google Maps key'],
        [
          { GOOGLE_MAPS_ANDROID_API_KEY: key.slice(0, 20) },
          'has no Google Maps key'
        ],
        [{ GOOGLE_MAPS_ANDROID_API_KEY: '' }, 'secret is empty'],
        [{}, 'secret is empty'],
        [
          { GOOGLE_MAPS_ANDROID_API_KEY: key, ANDROID_HOME: '' },
          'No build-tools aapt2'
        ],
        [
          {
            GOOGLE_MAPS_ANDROID_API_KEY: key,
            ANDROID_HOME: path.join(root, 'none')
          },
          'No build-tools aapt2'
        ]
      ] as const) {
        const failed = check(env)
        assert.equal(failed.status, 1)
        assert.match(failed.out, new RegExp(message))
        assert.equal(failed.out.includes(key.slice(4)), false)
      }
      writeFileSync(path.join(root, 'manifest.txt'), manifest(''))
      assert.match(
        check({ GOOGLE_MAPS_ANDROID_API_KEY: key }).out,
        /has no Google Maps key/
      )
      aapt2('38.0.0', 'exit 3')
      assert.match(
        check({ GOOGLE_MAPS_ANDROID_API_KEY: key }).out,
        /aapt2 could not read the release APK manifest/
      )
      writeFileSync(path.join(apks, 'other.apk'), '')
      assert.match(
        check({ GOOGLE_MAPS_ANDROID_API_KEY: key }).out,
        /Expected one release APK/
      )
      rmSync(apks, { recursive: true })
      mkdirSync(apks, { recursive: true })
      assert.match(
        check({ GOOGLE_MAPS_ANDROID_API_KEY: key }).out,
        /Expected one release APK/
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('registers the release certificate for the stable and develop apps', () => {
    const { apps } = JSON.parse(
      readFileSync('e2e/runner/appLinks.json', 'utf8')
    ) as {
      apps: Array<{
        id: string
        android?: { sha256CertFingerprints: string[] }
      }>
    }
    for (const id of ['app', 'develop']) {
      const registered =
        apps.find(entry => entry.id === id)?.android?.sha256CertFingerprints ??
        []
      assert.ok(
        registered.some(fingerprint =>
          fingerprint
            .replace(/:/g, '')
            .toLowerCase()
            .startsWith(RELEASE_CERTIFICATE)
        ),
        `${id} registers no release certificate`
      )
    }
  })

  it('signs release APKs and bundles with the release key from Mason secrets', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'release-sign-'))
    const bin = path.join(root, 'bin')
    const tools = path.join(root, 'sdk', 'build-tools')
    const keystore = path.join(root, 'secret-1')
    const password = 'store-password-1234'
    const release = 'B6:10:7F:04:17:CD:7B:CB:B1:DB:9E:69:C6:C8:70:BA'
    const tool = (file: string, body: string): void => {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, `#!/bin/sh\n${body}\n`)
      chmodSync(file, 0o755)
    }
    const run = (
      script: string,
      env: Record<string, string | undefined>
    ): { status: number | null; out: string } => {
      const result = spawnSync('sh', ['-c', script], {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          ANDROID_HOME: path.join(root, 'sdk'),
          TS_KEYSTORE: keystore,
          TS_STORE_PASSWORD: password,
          ...env
        }
      })
      return { status: result.status, out: result.stdout + result.stderr }
    }
    const signed = (digest: string): void => {
      writeFileSync(path.join(root, 'digest.txt'), `${digest}\n`)
    }
    try {
      writeFileSync(keystore, 'keystore')
      // apksigner 37 names each scheme's signer ("V2", "V3.0"), so one key
      // prints its certificate more than once; a public key is not a
      // certificate and does not count.
      tool(
        path.join(tools, '37.0.0', 'apksigner'),
        [
          `[ "$1" = sign ] && { echo "sign $*" >> '${root}/signed.log'; exit 0; }`,
          "echo 'V2 Signer: certificate DN: CN=TeamStation, O=TeamStation, C=US'",
          `while read -r d; do echo "V2 Signer: certificate SHA-256 digest: $d"; echo "V3.0 Signer: certificate SHA-256 digest: $d"; done < '${root}/digest.txt'`,
          "echo 'V3.0 Signer: public key SHA-256 digest: 0123'"
        ].join('\n')
      )
      tool(path.join(tools, '9.0.0', 'apksigner'), 'exit 9')
      tool(
        path.join(bin, 'jarsigner'),
        `echo "jarsigner $*" >> '${root}/signed.log'`
      )
      tool(
        path.join(bin, 'keytool'),
        `while read -r d; do printf '\\tSHA256: %s\\n' "$d"; done < '${root}/digest.txt'`
      )
      const apks = path.join(root, 'apk')
      mkdirSync(apks)
      writeFileSync(path.join(apks, 'app-release.apk'), '')
      signed(release.replace(/:/g, '').toLowerCase())
      const apk = signApkScript('apk')
      assert.deepEqual(run(apk, {}), {
        status: 0,
        out: 'The release APK is signed with the release certificate.\n'
      })
      const log = readFileSync(path.join(root, 'signed.log'), 'utf8')
      assert.match(
        log,
        /sign --ks .*secret-1 --ks-key-alias teamstation --ks-pass env:TS_STORE_PASSWORD --key-pass env:TS_STORE_PASSWORD apk\/app-release\.apk/
      )
      assert.equal(log.includes(password), false)

      // Gradle's debug signature comes out of the bundle before jarsigner.
      const bundles = path.join(root, 'aab')
      const contents = path.join(root, 'contents')
      mkdirSync(path.join(contents, 'META-INF'), { recursive: true })
      mkdirSync(path.join(contents, 'base'))
      writeFileSync(path.join(contents, 'base', 'x.txt'), 'x')
      writeFileSync(path.join(contents, 'META-INF', 'ANDROIDD.SF'), 'x')
      writeFileSync(path.join(contents, 'META-INF', 'ANDROIDD.RSA'), 'x')
      mkdirSync(bundles)
      spawnSync('zip', ['-qr', path.join(bundles, 'app-release.aab'), '.'], {
        cwd: contents
      })
      signed(release)
      const aab = signAabScript('aab')
      assert.deepEqual(run(aab, {}), {
        status: 0,
        out: 'The release bundle is signed with the release certificate.\n'
      })
      const entries = spawnSync(
        'unzip',
        ['-Z1', path.join(bundles, 'app-release.aab')],
        { encoding: 'utf8' }
      ).stdout
      assert.equal(/ANDROIDD\.(SF|RSA)/.test(entries), false)
      assert.match(
        readFileSync(path.join(root, 'signed.log'), 'utf8'),
        /jarsigner -keystore .*secret-1 -storepass:env TS_STORE_PASSWORD -keypass:env TS_STORE_PASSWORD -sigalg SHA256withRSA -digestalg SHA-256 aab\/app-release\.aab teamstation/
      )

      signed('51:0F:28:16')
      for (const [script, env, message] of [
        [apk, {}, 'APK is not signed with the release certificate'],
        [aab, {}, 'bundle is not signed with the release certificate'],
        [
          apk,
          { TS_STORE_PASSWORD: '' },
          'ANDROID_RELEASE_KEYSTORE_PASSWORD secret is empty'
        ],
        [
          aab,
          { TS_STORE_PASSWORD: undefined },
          'ANDROID_RELEASE_KEYSTORE_PASSWORD secret is empty'
        ],
        [
          apk,
          { TS_KEYSTORE: path.join(root, 'none') },
          'teamstation-release.keystore secret file is missing'
        ],
        [apk, { ANDROID_HOME: '' }, 'No build-tools apksigner']
      ] as const) {
        const failed = run(script, env)
        assert.equal(failed.status, 1)
        assert.match(failed.out, new RegExp(message))
        assert.equal(failed.out.includes(password), false)
      }
      signed(`${release}\n51:0F:28:16`)
      assert.match(run(aab, {}).out, /does not have exactly one signer/)
      signed(`${release.replace(/:/g, '').toLowerCase()}\n510f2816`)
      assert.match(run(apk, {}).out, /does not have exactly one signer/)
      writeFileSync(path.join(apks, 'other.apk'), '')
      assert.match(run(apk, {}).out, /Expected one release APK to sign/)
      rmSync(bundles, { recursive: true })
      mkdirSync(bundles)
      assert.match(run(aab, {}).out, /Expected one release bundle to sign/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails the Android compile when the APK has no Google Maps key', async () => {
    const commands: string[] = []
    const workspace = androidWorkspace()
    workspaces.push(workspace)
    const ctx = {
      workspace,
      run: {
        branch: 'master',
        commit: '0123456789abcdef0123456789abcdef01234567',
        params: { seat: 'production' }
      },
      async sh(command: string) {
        commands.push(command)
        if (command.includes('com.google.android.geo.API_KEY'))
          throw new Error('The release APK has no Google Maps key')
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber() {
        return '26103101'
      },
      secret: (name: string) => sentrySecret(name) ?? '',
      secretFile() {
        return ''
      },
      async stash(name: string) {
        commands.push(`stash:${name}`)
      }
    }
    await assert.rejects(
      compileAndroid(ctx as unknown as Parameters<typeof compileAndroid>[0]),
      /The release APK has no Google Maps key/
    )
    assert.equal(
      commands.some(line => line.startsWith('stash:')),
      false
    )
    assert.equal(
      commands.some(line => line.includes(':app:bundleRelease')),
      false
    )
  })

  it('signs a Play bundle only for the stable app, after the APK is out', async () => {
    const androidRun = (
      branch: string,
      bundles: string[],
      holdInputStrip = false
    ): { ctx: Parameters<typeof signAndroid>[0]; commands: string[] } => {
      const commands: string[] = []
      const ctx = {
        run: { branch, params: { seat: 'production', holdInputStrip } },
        async sh(command: string) {
          commands.push(command)
          return { code: 0, stdout: '', stderr: '' }
        },
        secret: () => 'store-password',
        secretFile: () => '/private/secret-1',
        async unstash() {},
        artifacts: {
          async save(name: string) {
            commands.push(`save:${name}`)
          }
        },
        fs: {
          async glob(pattern: string) {
            if (pattern.endsWith('.aab')) return bundles
            return ['android/app/build/outputs/apk/release/app-release.apk']
          }
        },
        async publish(options: { app: string; variant?: string }) {
          commands.push(
            `publish:${options.app}${options.variant == null ? '' : `:${options.variant}`}`
          )
        }
      }
      return { ctx, commands }
    }

    const develop = androidRun('develop', [])
    await signAndroid(develop.ctx)
    assert.deepEqual(develop.commands.slice(1), [
      'save:android-apk',
      'save:android-mapping',
      `publish:${DEVELOP_APP}`
    ])

    // A hold run's APK is the HOLD_VARIANT build, never the default variant.
    const hold = androidRun('develop', [], true)
    await signAndroid(hold.ctx)
    assert.deepEqual(hold.commands.slice(1), [
      'save:android-apk',
      'save:android-mapping',
      `publish:${DEVELOP_APP}:${HOLD_VARIANT}`
    ])

    const missing = androidRun('master', [])
    await assert.rejects(
      signAndroid(missing.ctx),
      /No release bundle was signed/
    )
    assert.deepEqual(missing.commands.slice(1, 4), [
      'save:android-apk',
      'save:android-mapping',
      'publish:app.teamstation.app'
    ])
    assert.equal(
      missing.commands[4],
      signAabScript('android/app/build/outputs/bundle/release')
    )
  })

  it('refuses a bundle that has no branch or commit to show', () => {
    const run = { branch: 'master', commit: 'abc' }
    assert.throws(
      () =>
        provenanceEnvironment({ run: { ...run, branch: '' } }, '1.0.0', '2'),
      /no branch or commit/
    )
    assert.throws(
      () =>
        provenanceEnvironment({ run: { ...run, commit: '' } }, '1.0.0', '2'),
      /no branch or commit/
    )
  })

  it('explicitly selects API, app-link and log origins and refuses unknown seats', () => {
    const seated = (
      params?: Record<string, string | number | boolean>
    ): Record<string, string> =>
      seatEnvironment({
        run: { branch: 'master', params },
        secret: seatSecret()
      })
    const production = {
      TS_API_BASE_URL: 'https://app.teamstation.app/api/v1',
      TS_APP_ORIGIN: 'https://app.teamstation.app'
    }
    assert.deepEqual(seated({ seat: 'production' }), production)
    assert.deepEqual(seated(), production)
    // Production reports nowhere new; every other build to its own server.
    assert.equal(seated().TS_SENTRY_DSN, undefined)
    assert.equal(
      serverLogDsn('https://seat.example.test:8443'),
      'https://develop@seat.example.test:8443/101'
    )
    assert.deepEqual(seated({ seat: '8' }), {
      TS_API_BASE_URL: 'https://develop8.teamstation.app/api/v1',
      TS_APP_ORIGIN: 'https://develop.teamstation.app',
      TS_SENTRY_DSN: 'https://develop@develop8.teamstation.app/101'
    })
    const developServer = {
      TS_API_BASE_URL: 'https://develop.teamstation.app/api/v1',
      TS_APP_ORIGIN: 'https://develop.teamstation.app',
      TS_SENTRY_DSN: 'https://develop@develop.teamstation.app/101'
    }
    assert.deepEqual(
      seatEnvironment({
        run: { branch: 'develop', params: { seat: 'production' } },
        secret: seatSecret()
      }),
      developServer
    )
    assert.deepEqual(
      seatEnvironment({
        run: { branch: 'paul/example', params: { seat: 'production' } },
        secret: seatSecret()
      }),
      developServer
    )
    assert.deepEqual(
      seatEnvironment({
        run: { branch: 'paul/example', params: { seat: '3' } },
        secret: seatSecret()
      }),
      {
        TS_API_BASE_URL: 'https://develop3.teamstation.app/api/v1',
        TS_APP_ORIGIN: 'https://develop.teamstation.app',
        TS_SENTRY_DSN: 'https://develop@develop3.teamstation.app/101'
      }
    )
    // Production, a seat 1–8 (above) and a teamstation.app host never read
    // the secret: seatSecret() throws for any read.
    assert.deepEqual(
      seatEnvironment({
        run: {
          branch: 'paul/example',
          params: { seat: 'stack-03.teamstation.app' }
        },
        secret: seatSecret()
      }),
      {
        TS_API_BASE_URL: 'https://stack-03.teamstation.app/api/v1',
        TS_APP_ORIGIN: 'https://develop.teamstation.app',
        TS_SENTRY_DSN: 'https://develop@stack-03.teamstation.app/101'
      }
    )
    // A stack's host under a domain the project's TS_EXTRA_SEAT_DOMAINS
    // secret names, read with ctx.secret.
    const stack = (value?: string): Parameters<typeof seatEnvironment>[0] => ({
      run: {
        branch: 'paul/example',
        commit: 'abc',
        params: { seat: 'stack-07.example.test' }
      },
      secret: seatSecret(value)
    })
    assert.deepEqual(seatEnvironment(stack('other.test, example.test')), {
      TS_API_BASE_URL: 'https://stack-07.example.test/api/v1',
      TS_APP_ORIGIN: 'https://develop.teamstation.app',
      TS_SENTRY_DSN: 'https://develop@stack-07.example.test/101'
    })
    // The same host is refused when the secret is empty, and the stage
    // function's process.env (which Mason leaves without secrets) is not read.
    for (const value of ['', ' , ']) {
      assert.throws(
        () =>
          withProcessSeatDomains('example.test', () =>
            seatEnvironment(stack(value))
          ),
        /Unknown seat stack-07\.example\.test/
      )
    }
    // An undeclared secret throws, as ctx.secret does under Mason.
    assert.throws(
      () => seatEnvironment(stack()),
      /did not declare the secret TS_EXTRA_SEAT_DOMAINS/
    )
    // Any other seat is refused, with the secret declared as under Mason.
    const declared = (
      seat: string | number
    ): Parameters<typeof seatEnvironment>[0] => ({
      run: { branch: 'master', commit: 'abc', params: { seat } },
      secret: seatSecret('example.test')
    })
    for (const seat of [
      'localhost',
      'https://stack.example.test',
      'stack.example.test:443',
      'Stack.example.test'
    ]) {
      assert.throws(() => seatEnvironment(declared(seat)), /Unknown seat/)
    }
    assert.throws(() => seatEnvironment(declared('9')), /Unknown seat 9/)
    assert.throws(() => seatEnvironment(declared(3)), /Unknown seat 3/)
  })

  it('accepts a seat host only on teamstation.app or one label under a named domain', () => {
    const env = (): string => 'example.test,pool.example.org'
    for (const host of [
      'develop3.teamstation.app',
      'a.b.teamstation.app',
      'stack-07.example.test',
      's1.pool.example.org'
    ])
      assert.equal(seatHostAllowed(host, env), true, host)
    for (const host of [
      'teamstation.app',
      'evil.test',
      'example.test',
      'a.b.example.test',
      '-stack.example.test',
      'stack-.example.test',
      'Stack.example.test',
      'stack_1.example.test',
      'stackexample.test',
      'stack.example.test.evil.test',
      'stack.other.example.org'
    ])
      assert.equal(seatHostAllowed(host, env), false, host)
    assert.equal(
      seatHostAllowed('stack-07.example.test', () => ''),
      false
    )
    // A teamstation.app host does not read the secret.
    assert.equal(
      seatHostAllowed('develop3.teamstation.app', () =>
        assert.fail('read the secret for a teamstation.app host')
      ),
      true
    )
    assert.deepEqual(extraSeatDomains(undefined), [])
    assert.deepEqual(extraSeatDomains(''), [])
    assert.deepEqual(extraSeatDomains(' example.test ,, b.example.org '), [
      'example.test',
      'b.example.org'
    ])
    // A malformed setting fails the run rather than widening or narrowing it.
    for (const value of [
      '*.example.test',
      '.example.test',
      'example',
      'https://example.test',
      'example.test:443',
      'example.test/x',
      'Example.test',
      'example.test,bad domain'
    ]) {
      assert.throws(
        () => seatHostAllowed('stack.example.test', () => value),
        /TS_EXTRA_SEAT_DOMAINS names .* which is not a domain/,
        value
      )
    }
    assert.throws(
      () =>
        seatEnvironment({
          run: { branch: 'paul/example', params: { seat: 'a.example.test' } },
          secret: seatSecret('*.example.test')
        }),
      /not a domain/
    )
  })

  it('numbers the develop app on each branch and every other app across branches', () => {
    const scopesOf = (branch: string): Map<string, string | undefined> => {
      const scopes = new Map<string, string | undefined>()
      setup({
        branch,
        params: { seat: 'production' },
        apiVersion() {},
        buildNumber(key, options) {
          scopes.set(key, options?.scope)
        },
        parallel() {},
        workflow() {}
      })
      return scopes
    }
    const branch = scopesOf('paul/example')
    assert.equal(branch.get(DEVELOP_APP), 'branch')
    assert.equal(scopesOf('develop').get(DEVELOP_APP), 'branch')
    const master = scopesOf('master')
    assert.equal(master.has(DEVELOP_APP), false)
    assert.equal(master.has(STABLE_APP), true)
    for (const scopes of [branch, master])
      for (const [app, scope] of scopes)
        if (app !== DEVELOP_APP) assert.equal(scope, undefined, app)
  })

  it("points a seat's phone build at the seat's own link host only when asked", () => {
    const runs = [
      { branch: 'master', params: { seat: 'production' } },
      { branch: 'paul/example', params: { seat: 'production' } },
      { branch: 'paul/example', params: { seat: '3' } },
      { branch: 'paul/example', params: { seat: 'e2e-03.teamstation.app' } }
    ]
    for (const run of runs) {
      for (const linkHost of [undefined, 'develop']) {
        const params =
          linkHost == null ? run.params : { ...run.params, linkHost }
        assert.deepEqual(
          phoneLinkEnvironment({
            run: { ...run, params },
            secret: seatSecret()
          }),
          seatEnvironment({ run, secret: seatSecret() })
        )
      }
    }
    const seated = (seat: string): Record<string, string> =>
      phoneLinkEnvironment({
        run: { branch: 'paul/example', params: { seat, linkHost: 'seat' } },
        secret: seatSecret()
      })
    const three = seatEnvironment({
      run: { branch: 'paul/example', params: { seat: '3' } },
      secret: seatSecret()
    })
    assert.deepEqual(seated('3'), {
      ...three,
      TS_APP_ORIGIN: 'https://develop3.teamstation.app'
    })
    assert.equal(seated('3').TS_API_BASE_URL, three.TS_API_BASE_URL)
    assert.equal(seated('3').TS_SENTRY_DSN, three.TS_SENTRY_DSN)
    // A stack at a host name registers no app origin of its own.
    for (const seat of ['production', 'e2e-03.teamstation.app']) {
      assert.throws(
        () => seated(seat),
        /linkHost seat needs a development seat, 1 to 8/
      )
    }
    assert.throws(
      () =>
        phoneLinkEnvironment({
          run: { branch: 'paul/example', params: { linkHost: 'seat' } },
          secret: seatSecret()
        }),
      /linkHost seat needs a development seat/
    )
  })

  it('shares saved passwords with the host each web sign-in is on', () => {
    assert.equal(PRODUCTION_WEB_HOST, WEB_HOST)
    const host = (
      branch: string,
      params: Readonly<Record<string, string>>
    ): string =>
      webCredentialsHost(
        phoneLinkEnvironment({ run: { branch, params }, secret: seatSecret() })
      )
    assert.equal(host('master', { seat: 'production' }), 'web.teamstation.app')
    assert.equal(
      host('develop', { seat: 'production' }),
      'develop.teamstation.app'
    )
    assert.equal(
      host('paul/example', { seat: '3', linkHost: 'seat' }),
      'develop3.teamstation.app'
    )
  })

  it('refuses linkHost seat for production once, as the build workflow starts', () => {
    const declared = (
      params: Readonly<Record<string, string>> | undefined
    ): string[] => {
      const stages: string[] = []
      setup({
        branch: 'paul/example',
        params,
        apiVersion() {},
        buildNumber() {},
        parallel() {},
        workflow(name, _options, declare) {
          declare({
            stage(stageName) {
              stages.push(`${name}.${stageName}`)
            },
            parallel(group) {
              stages.push(`${name}.${group}`)
            }
          })
        }
      })
      return stages
    }
    for (const params of [
      { seat: 'production', linkHost: 'seat' },
      { linkHost: 'seat' },
      { seat: 'e2e-03.teamstation.app', linkHost: 'seat' }
    ]) {
      assert.throws(
        () => declared(params),
        /linkHost seat needs a development seat/
      )
    }
    for (const params of [
      undefined,
      { seat: 'production' },
      { seat: 'production', linkHost: 'develop' },
      { seat: '3', linkHost: 'seat' },
      { seat: 'e2e-03.teamstation.app', linkHost: 'develop' }
    ]) {
      assert.ok(declared(params).includes('build.build'))
    }
    assert.doesNotThrow(() => {
      assertLinkHost(undefined)
    })
    assert.throws(() => {
      assertLinkHost({ seat: 'production', linkHost: 'seat' })
    }, /linkHost seat needs a development seat/)
  })

  it('publishes the develop app for the develop branch and for a seat', () => {
    assert.equal(appIdOf({ branch: 'master', seat: 'production' }), STABLE_APP)
    assert.equal(appIdOf(), STABLE_APP)
    assert.equal(appIdOf({ branch: 'develop' }), DEVELOP_APP)
    assert.equal(
      appIdOf({ branch: 'develop', seat: 'production' }),
      DEVELOP_APP
    )
    assert.equal(appIdOf({ branch: 'paul/example' }), DEVELOP_APP)
    assert.equal(
      appIdOf({ branch: 'paul/example', seat: 'production' }),
      DEVELOP_APP
    )
    assert.equal(appIdOf({ branch: 'paul/example', seat: '2' }), DEVELOP_APP)
    assert.equal(appIdOf({ branch: 'master', seat: '1' }), DEVELOP_APP)
    assert.equal(appIdOf({ branch: '', seat: '' }), STABLE_APP)
    const recorded: string[] = []
    setup({
      branch: 'develop',
      params: { seat: 'production' },
      apiVersion() {},
      buildNumber(key) {
        recorded.push(key)
      },
      parallel() {
        assert.fail('the build stages belong to the build workflow')
      },
      workflow(name, _options, declare) {
        if (name !== 'build') {
          declare({
            stage() {},
            parallel() {}
          })
          return
        }
        declare({
          stage() {},
          parallel(_group, members) {
            const ios = (
              members as {
                ios: Array<{
                  apple: { app: string; bundleIds?: string[] }
                  publishes?: string[]
                }>
              }
            ).ios
            const android = (
              members as {
                android: Array<{ publishes?: string[]; secrets?: string[] }>
              }
            ).android
            recorded.push(ios[0]?.apple.app ?? '')
            recorded.push((ios[0]?.apple.bundleIds ?? []).join(','))
            recorded.push((ios[0]?.publishes ?? []).join(','))
            recorded.push((android[1]?.publishes ?? []).join(','))
            recorded.push((android[0]?.secrets ?? []).join(','))
            recorded.push(ios[1]?.apple.app ?? '')
          }
        })
      }
    })
    assert.deepEqual(recorded, [
      DEVELOP_APP,
      DEVELOP_APP,
      // A develop archive signs the develop app's own extension.
      'app.teamstation.develop,app.teamstation.develop.notifications',
      DEVELOP_APP,
      DEVELOP_APP,
      `GOOGLE_MAPS_ANDROID_API_KEY,${GOOGLE_SERVICES_SECRET},${EXTRA_SEAT_DOMAINS},${SENTRY_TOKEN_SECRET},${SENTRY_ANDROID_SECRET}`,
      STABLE_APP,
      TV_APP,
      DIRECTOR_DEVELOP_APP,
      CAMERAMAN_DEVELOP_APP,
      DISTRIBUTOR_DEVELOP_APP,
      ICON_FIXTURE_APP
    ])
  })

  it('refuses a develop build whose workspace is missing', async () => {
    const ctx = {
      run: { branch: 'develop', params: { seat: 'production' } },
      async sh() {
        return { code: 0, stdout: '', stderr: '' }
      }
    }
    await assert.rejects(async () => {
      await buildIos(ctx)
    }, /needs its workspace/)
  })

  it('rewrites the stable app id to the develop app, and only once', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'develop-app-'))
    try {
      const files: Record<string, string> = {
        'android/app/build.gradle': 'applicationId "app.teamstation.app"\n',
        'android/app/src/main/res/values/strings.xml':
          '<string name="app_name">TeamStation</string>\n',
        'ios/TeamStation.xcodeproj/project.pbxproj':
          'TS_APP_BUNDLE_ID = app.teamstation.app;\nTS_APP_BUNDLE_ID = app.teamstation.app;\nPRODUCT_BUNDLE_IDENTIFIER = "$(TS_APP_BUNDLE_ID).tests";\nPRODUCT_BUNDLE_IDENTIFIER = "$(TS_APP_BUNDLE_ID)";\nPRODUCT_NAME = TeamStation;\nPRODUCT_BUNDLE_IDENTIFIER = "$(TS_APP_BUNDLE_ID).notifications";\nPRODUCT_NAME = "$(TARGET_NAME)";\nPRODUCT_NAME = TeamStation;\n',
        'ios/TeamStation/Info.plist':
          '<key>CFBundleDisplayName</key>\n\t<string>TeamStation</string>\n<key>CFBundleURLName</key>\n\t\t\t<string>app.teamstation.app</string>\n\t\t\t<array>\n\t\t\t\t<string>teamstation</string>\n\t\t\t</array>\n',
        'android/app/src/main/AndroidManifest.xml':
          '            <data android:scheme="teamstation" />\n        </intent-filter>\n'
      }
      for (const [file, text] of Object.entries(files)) {
        const full = path.join(root, file)
        mkdirSync(path.dirname(full), { recursive: true })
        writeFileSync(full, text)
      }
      applyDevelopIdentity(root)
      applyDevelopIdentity(root)
      // The develop app claims its test-control scheme beside its own, once.
      const plistText = readFileSync(
        path.join(root, 'ios/TeamStation/Info.plist'),
        'utf8'
      )
      assert.equal(
        plistText.match(/<string>teamstation-develop<\/string>/g)?.length,
        1
      )
      assert.match(plistText, /<string>teamstation<\/string>/)
      const manifest = readFileSync(
        path.join(root, 'android/app/src/main/AndroidManifest.xml'),
        'utf8'
      )
      assert.equal(
        manifest.match(/android:scheme="teamstation-develop"/g)?.length,
        1
      )
      const gradle = readFileSync(
        path.join(root, 'android/app/build.gradle'),
        'utf8'
      )
      const project = readFileSync(
        path.join(root, 'ios/TeamStation.xcodeproj/project.pbxproj'),
        'utf8'
      )
      assert.match(gradle, /applicationId "app\.teamstation\.develop"/)
      // Both configurations' one id; the app, its extension and its tests
      // follow it, and the extension keeps its own name.
      assert.equal(
        project.match(/TS_APP_BUNDLE_ID = app\.teamstation\.develop;/g)?.length,
        2
      )
      assert.equal(project.includes('app.teamstation.app'), false)
      assert.match(
        project,
        /PRODUCT_BUNDLE_IDENTIFIER = "\$\(TS_APP_BUNDLE_ID\)\.notifications";/
      )
      assert.equal(
        project.match(/PRODUCT_NAME = "TeamStation Develop";/g)?.length,
        2
      )
      assert.match(project, /PRODUCT_NAME = "\$\(TARGET_NAME\)";/)
      assert.throws(() => {
        applyDevelopIdentity(path.join(root, 'missing'))
      }, /is missing/)
      writeFileSync(
        path.join(root, 'android/app/build.gradle'),
        'applicationId "app.example.other"\n'
      )
      assert.throws(() => {
        applyDevelopIdentity(root)
      }, /is missing/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('draws the hold input strip only into a develop build that asks for it', async () => {
    const commands: string[] = []
    const ctx = (
      params?: Record<string, string | boolean>
    ): Parameters<typeof applyHoldInputStrip>[0] => ({
      run: params == null ? {} : { params },
      async sh(command: string) {
        commands.push(command)
        return { code: 0, stdout: '', stderr: '' }
      }
    })
    await applyHoldInputStrip(ctx(), DEVELOP_APP)
    await applyHoldInputStrip(ctx({ holdInputStrip: false }), DEVELOP_APP)
    await applyHoldInputStrip(ctx({ holdInputStrip: false }), STABLE_APP)
    assert.deepEqual(commands, [])
    await applyHoldInputStrip(
      ctx({ seat: '3', holdInputStrip: true }),
      DEVELOP_APP
    )
    assert.deepEqual(commands, ['node scripts/e2e/holdRelease/install.mjs .'])
    await assert.rejects(
      applyHoldInputStrip(ctx({ holdInputStrip: true }), STABLE_APP),
      /holdInputStrip makes a test build of app\.teamstation\.develop, never app\.teamstation\.app/
    )
    assert.equal(commands.length, 1)
  })

  it('installs dependencies through a pinned Aikido Safe Chain, never plain npm', async () => {
    const commands: string[] = []
    const ctx = {
      async sh(command: string) {
        commands.push(command)
        return { code: 0, stdout: '', stderr: '' }
      },
      run: {
        branch: 'master',
        commit: '0123456789abcdef0123456789abcdef01234567'
      },
      getBuildNumber() {
        return '26103101'
      },
      artifacts: {
        async save(name: string) {
          commands.push(`save:${name}`)
        }
      },
      apple: {
        async archive() {
          return {
            archive: 'build/TeamStation.xcarchive',
            ipa: 'build/TeamStation.ipa',
            dsyms: 'build/TeamStation.dSYM'
          }
        }
      },
      async stash() {},
      async publish() {}
    }
    await buildIos(ctx)
    const tools = commands.indexOf(
      'npm install --prefix .mason-tools @aikidosec/safe-chain@1.5.31'
    )
    const install = commands.indexOf(
      '.mason-tools/node_modules/.bin/aikido-npm ci'
    )
    assert.ok(tools >= 0, commands.join('\n'))
    assert.ok(install > tools, commands.join('\n'))
    assert.equal(commands.includes('npm ci'), false)
  })

  it('stops the build when Safe Chain refuses the install', async () => {
    const commands: string[] = []
    const ctx = {
      async sh(command: string) {
        commands.push(command)
        if (command.includes('aikido-npm ci')) {
          throw new Error(
            'Command failed with exit code 1: .mason-tools/node_modules/.bin/aikido-npm ci'
          )
        }
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber() {
        return '26103101'
      },
      artifacts: {
        async save() {}
      }
    }
    await assert.rejects(async () => {
      await buildIos(ctx)
    }, /aikido-npm ci/)
    assert.equal(commands.includes('npm ci'), false)
  })

  it('stashes the ad hoc IPA as a path inside the workspace', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'mason-stash-'))
    try {
      writeFileSync(
        path.join(workspace, 'package.json'),
        JSON.stringify({ version: '9.8.7' })
      )
      let stashed = ''
      let archivedVersion = ''
      await buildIos({
        workspace,
        run: {
          branch: 'master',
          commit: '0123456789abcdef0123456789abcdef01234567'
        },
        async sh() {
          return { code: 0, stdout: '', stderr: '' }
        },
        getBuildNumber() {
          return '26103101'
        },
        async stash(_name: string, paths: string) {
          stashed = paths
        },
        artifacts: {
          async save() {}
        },
        async publish() {},
        apple: {
          async archive(options: { version?: string }) {
            archivedVersion = options.version ?? ''
            return {
              archive: path.join(workspace, 'build/TeamStation.xcarchive'),
              ipa: path.join(workspace, 'build/mason-archive/TeamStation.ipa'),
              dsyms: path.join(workspace, 'build/TeamStation.dSYM')
            }
          }
        }
      })
      assert.equal(archivedVersion, '9.8.7')
      assert.equal(stashed, 'build/mason-archive/TeamStation.ipa')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('refuses a package.json version Mason cannot write', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'mason-version-'))
    try {
      writeFileSync(
        path.join(workspace, 'package.json'),
        JSON.stringify({ version: '1.0.0-beta' })
      )
      await assert.rejects(async () => {
        await buildIos({
          workspace,
          async sh() {
            return { code: 0, stdout: '', stderr: '' }
          },
          getBuildNumber() {
            return '26103101'
          }
        })
      }, /package.json version must be one to three numeric components/)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('re-signs the stashed IPA for the App Store and uploads it', async () => {
    const commands: string[] = []
    await releaseIos({
      run: { branch: 'master', params: { seat: 'production' } },
      async unstash(name: string) {
        commands.push(`unstash:${name}`)
      },
      fs: {
        async glob() {
          return ['build/mason-archive/TeamStation.ipa']
        }
      },
      artifacts: {
        async save(name: string, paths: string) {
          commands.push(`save:${name}:${paths}`)
        }
      },
      describe(text: string) {
        commands.push(`describe:${text}`)
      },
      log: {
        info(message: string) {
          commands.push(`info:${message}`)
        },
        warn(message: string) {
          commands.push(`warn:${message}`)
        }
      },
      apple: {
        async resign(options: {
          path: string
          version?: string
          buildNumber?: string
        }) {
          commands.push(
            `resign:${options.path}:${options.version ?? ''}:${options.buildNumber ?? ''}`
          )
          return { ipa: 'build/mason-archive/TeamStation-appStore.ipa' }
        },
        async testflight(options: {
          path: string
          groups?: string[]
          usesNonExemptEncryption?: boolean
          whatToTest?: string
        }) {
          commands.push(
            `testflight:${options.path}:${JSON.stringify(options.groups)}:${String(options.usesNonExemptEncryption)}:${options.whatToTest ?? ''}`
          )
          return {
            buildId: '1',
            version: '1.0',
            buildNumber: '26103101',
            state: 'VALID'
          }
        }
      }
    })
    const log = commands.join('\n')
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    assert.match(log, /unstash:ios-adhoc/)
    assert.match(
      log,
      new RegExp(
        `resign:build/mason-archive/TeamStation\\.ipa:${regexEscape(version)}:\\n`
      )
    )
    assert.match(
      log,
      /save:ios-appstore:build\/mason-archive\/TeamStation-appStore\.ipa/
    )
    assert.match(
      log,
      /testflight:build\/mason-archive\/TeamStation-appStore\.ipa:undefined:false:TeamStation production build\./
    )
    assert.match(
      log,
      /info:TestFlight has 1\.0 \(26103101\)\. Add it to the TeamStation testers group and submit it for beta review in App Store Connect\./
    )
    assert.match(
      log,
      /describe:TestFlight 1\.0 \(26103101\) needs beta review in App Store Connect/
    )
  })

  it('stops when the stashed iOS build has no IPA', async () => {
    await assert.rejects(async () => {
      await releaseIos({
        run: { branch: 'master', params: { seat: 'production' } },
        async unstash() {},
        fs: {
          async glob() {
            return []
          }
        }
      })
    }, /No ad hoc IPA was stashed/)
  })
})

describe('the chat bench parameter', () => {
  const run = (
    params?: Record<string, string>
  ): {
    run: { branch: string; commit: string; params?: Record<string, string> }
    secret: (name: string) => string
  } => ({
    run: { branch: 'paul/example', commit: 'abc', params },
    secret: seatSecret('example.test')
  })

  it('leaves the environment unchanged by default, and adds TS_CHAT_BENCH for true', () => {
    const plain = seatEnvironment(run({ seat: 'stack-03.example.test' }))
    assert.equal('TS_CHAT_BENCH' in plain, false)
    assert.deepEqual(
      seatEnvironment(
        run({ seat: 'stack-03.example.test', chatBench: 'false' })
      ),
      plain
    )
    assert.deepEqual(seatEnvironment(run()), seatEnvironment(run({})))
    assert.equal('TS_CHAT_BENCH' in seatEnvironment(run()), false)
    assert.deepEqual(
      seatEnvironment(
        run({ seat: 'stack-03.example.test', chatBench: 'true' })
      ),
      { ...plain, TS_CHAT_BENCH: '1' }
    )
    assert.equal(seatEnvironment(run({ chatBench: 'true' })).TS_CHAT_BENCH, '1')
  })

  it('refuses a bench build on master, before its build or release stages publish', async () => {
    const onMaster = (
      branch: string | undefined,
      params: Record<string, string>
    ): {
      run: { branch: string | undefined; params: Record<string, string> }
      secret: (name: string) => string
    } => ({
      run: { branch, params },
      secret: seatSecret()
    })
    for (const branch of ['master', '', undefined]) {
      for (const seat of ['production', '3', 'stack-07.example.test']) {
        assert.throws(
          () => seatEnvironment(onMaster(branch, { seat, chatBench: 'true' })),
          /never made on master/
        )
      }
      assert.equal(
        'TS_CHAT_BENCH' in
          seatEnvironment(onMaster(branch, { seat: 'production' })),
        false
      )
    }
    const unstashed: string[] = []
    const release = {
      run: {
        branch: 'master',
        commit: 'abc',
        params: { seat: 'production', chatBench: 'true' }
      },
      async unstash(name: string) {
        unstashed.push(name)
      }
    }
    await assert.rejects(releaseIos(release as never), /never made on master/)
    await assert.rejects(
      releasePlayTesting(release as never),
      /never made on master/
    )
    assert.deepEqual(unstashed, [])
  })

  it('reaches the iOS archive and the Android compile', async () => {
    const seen: string[] = []
    const workspace = mkdtempSync(path.join(tmpdir(), 'bench-app-'))
    const ctx = {
      run: {
        branch: 'paul/example',
        commit: '0123456789abcdef0123456789abcdef01234567',
        params: { seat: 'production', chatBench: 'true' }
      },
      workspace,
      async sh(command: string, options?: { env?: Record<string, string> }) {
        if (options?.env?.TS_CHAT_BENCH != null)
          seen.push(`sh:${options.env.TS_CHAT_BENCH}`)
        // R8 writes the mapping the compile uploads to Sentry.
        if (command.includes(':app:assembleRelease'))
          writeMapping(workspace, 'a.b -> Example:\n')
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber: () => '26120801',
      secret: (name: string) => sentrySecret(name) ?? '',
      secretFile: () => '',
      async stash() {},
      async unstash() {},
      artifacts: { async save() {} },
      fs: { glob: async () => [] },
      async publish() {},
      apple: {
        async archive(options: { env?: Record<string, string> }) {
          seen.push(`archive:${options.env?.TS_CHAT_BENCH ?? ''}`)
          return { archive: 'a', ipa: 'b.ipa', dsyms: 'c' }
        }
      }
    }
    try {
      for (const [file, text] of Object.entries({
        'android/app/build.gradle': 'applicationId "app.teamstation.app"\n',
        'android/app/src/main/res/values/strings.xml':
          '<string name="app_name">TeamStation</string>\n',
        'ios/TeamStation.xcodeproj/project.pbxproj':
          'TS_APP_BUNDLE_ID = app.teamstation.app;\nPRODUCT_NAME = TeamStation;\n',
        'ios/TeamStation/Info.plist':
          '<key>CFBundleDisplayName</key>\n\t<string>TeamStation</string>\n<key>CFBundleURLName</key>\n\t\t\t<string>app.teamstation.app</string>\n\t\t\t<array>\n\t\t\t\t<string>teamstation</string>\n\t\t\t</array>\n',
        'android/app/src/main/AndroidManifest.xml':
          '            <data android:scheme="teamstation" />\n',
        'package.json': readFileSync('package.json', 'utf8')
      })) {
        mkdirSync(path.dirname(path.join(ctx.workspace, file)), {
          recursive: true
        })
        writeFileSync(path.join(ctx.workspace, file), text)
      }
      await buildIos(ctx as never)
      await compileAndroid(ctx as never)
    } finally {
      rmSync(ctx.workspace, { recursive: true, force: true })
    }
    assert.ok(seen.includes('archive:1'))
    assert.ok(seen.includes('sh:1'))
  })
})

describe('request-only icon fixture workflow', () => {
  it('builds iOS on an Apple builder (on-prem first) with the ad hoc profile, and Android compiled then signed', () => {
    const workflows: Record<string, unknown> = {}
    const numbered: string[] = []
    setup({
      branch: 'paul/example',
      apiVersion() {},
      buildNumber(key) {
        numbered.push(key)
      },
      parallel() {
        assert.fail('the fixture stages belong to its workflow')
      },
      workflow(name, options, declare) {
        if (name !== 'icon-fixture') return
        const stages: Record<string, unknown> = { options }
        declare({
          stage() {
            assert.fail('the fixture stages are one parallel group')
          },
          parallel(groupName, members, groupOptions) {
            assert.equal(groupName, 'build')
            assert.equal(groupOptions?.failFast, false)
            Object.assign(stages, members)
          }
        })
        workflows[name] = stages
      }
    })
    assert.ok(numbered.includes(ICON_FIXTURE_APP))
    const fixture = workflows['icon-fixture'] as {
      options: unknown
      ios: Array<{
        name: string
        on: { type: string }
        apple: { distribution: string; app: string; bundleIds?: string[] }
        publishes?: string[]
        buildNumbers?: string[]
      }>
      android: Array<{
        name: string
        on: { type: string; labels?: readonly string[] }
        publishes?: string[]
        buildNumbers?: string[]
        secrets?: string[]
      }>
    }
    assert.deepEqual(fixture.options, { triggers: [{ request: true }] })
    assert.deepEqual(
      fixture.ios.map(stage => stage.name),
      ['fixture']
    )
    assert.deepEqual(fixture.ios[0].on, [
      { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
      { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
    ])
    assert.deepEqual(fixture.ios[0].apple, {
      distribution: 'adHoc',
      app: ICON_FIXTURE_APP,
      bundleIds: bundleIdsOf(ICON_FIXTURE_APP)
    })
    assert.deepEqual(fixture.ios[0].publishes, [ICON_FIXTURE_APP])
    assert.deepEqual(fixture.ios[0].buildNumbers, [ICON_FIXTURE_APP])
    assert.deepEqual(
      fixture.android.map(stage => stage.name),
      ['compile', 'sign']
    )
    assert.deepEqual(fixture.android[0].on, [
      { type: 'on-prem', os: 'linux', arch: 'x64', labels: ['builder'] },
      { type: 'on-prem', os: 'linux', arch: 'arm64', labels: ['builder'] },
      { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
      { type: 'cloud', os: 'linux', arch: 'x64', labels: ['builder'] },
      { type: 'cloud', os: 'linux', arch: 'arm64', labels: ['builder'] },
      { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
    ])
    assert.equal(fixture.android[0].publishes, undefined)
    assert.deepEqual(fixture.android[0].buildNumbers, [ICON_FIXTURE_APP])
    assert.deepEqual(fixture.android[1].on.labels, ['android-signing'])
    assert.deepEqual(fixture.android[1].publishes, [ICON_FIXTURE_APP])
    assert.deepEqual(fixture.android[1].secrets, [
      RELEASE_KEYSTORE_SECRET,
      RELEASE_PASSWORD_SECRET
    ])
  })

  /** A stage context recording each command, its environment and each publish. */
  function fixtureStage(platform: 'ios' | 'android'): {
    ctx: unknown
    log: string[]
    published: Array<{ path: string; platform: string; variant?: string }>
  } {
    const log: string[] = []
    const published: Array<{
      path: string
      platform: string
      variant?: string
    }> = []
    const ctx = {
      run: { branch: 'paul/example', commit: 'abc', params: {} },
      async sh(command: string, options?: { env?: Record<string, string> }) {
        log.push(command)
        const env = options?.env ?? {}
        for (const name of [
          'TS_ICON_FIXTURE_DIR',
          'TS_ICON_ANDROID_ABI',
          'TS_ICON_VERSION',
          'TS_ICON_BUILD_NUMBER',
          'TS_KEYSTORE'
        ])
          if (env[name] != null) log.push(`  ${name}=${env[name]}`)
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber(key: string) {
        assert.equal(key, ICON_FIXTURE_APP)
        return '26120801'
      },
      secret: () => 'store-password',
      secretFile: () => '/private/secret-1',
      async stash(name: string, paths: string[]) {
        log.push(`stash:${name}:${paths.join(',')}`)
      },
      async unstash(name: string) {
        log.push(`unstash:${name}`)
      },
      artifacts: {
        async save(name: string) {
          log.push(`save:${name}`)
        }
      },
      async publish(options: {
        app: string
        platform: string
        path: string
        variant?: string
      }) {
        assert.equal(options.app, ICON_FIXTURE_APP)
        assert.equal(options.platform, platform)
        published.push({
          path: options.path,
          platform: options.platform,
          ...(options.variant == null ? {} : { variant: options.variant })
        })
      },
      apple: {
        async resign(options: {
          path: string
          version?: string
          buildNumber?: string
        }) {
          log.push(
            `resign:${options.path}:${options.version ?? ''}:${options.buildNumber ?? ''}`
          )
          return { ipa: 'signed/IconFixture.ipa' }
        }
      }
    }
    return { ctx, log, published }
  }

  it('publishes the signed .ipa as the default variant and the simulator zip as variant simulator, under one number', async () => {
    const { ctx, log, published } = fixtureStage('ios')
    await buildIconFixtureIos(ctx as never)
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    const text = log.join('\n')
    assert.match(text, /node scripts\/deploy\/patchExpoModulesJsi\.mjs/)
    assert.match(text, /pod install/)
    const simulator = log.indexOf(
      'node scripts/build-button-icons-native.mjs ios principal'
    )
    const device = log.indexOf(
      'node scripts/build-button-icons-native.mjs ios principal device'
    )
    assert.ok(simulator >= 0 && device > simulator)
    assert.deepEqual(log.slice(simulator + 1, simulator + 4), [
      `  TS_ICON_FIXTURE_DIR=${ICON_FIXTURE_DIR}/simulator`,
      `  TS_ICON_VERSION=${version}`,
      '  TS_ICON_BUILD_NUMBER=26120801'
    ])
    assert.equal(
      log[device + 1],
      `  TS_ICON_FIXTURE_DIR=${ICON_FIXTURE_DIR}/device`
    )
    assert.ok(
      log.includes(
        `resign:${ICON_FIXTURE_DIR}/device/IconFixture.ipa:${version}:26120801`
      )
    )
    assert.ok(
      log.includes(
        // The app where buttonIconsBuild's plan says the build left it.
        `ditto -c -k --keepParent ${path.resolve(ICON_FIXTURE_DIR, 'simulator/Build/Products/Release-iphonesimulator/TeamStation.app')} ${ICON_FIXTURE_DIR}/simulator/IconFixture.app.zip`
      )
    )
    assert.ok(log.includes('save:icon-fixture-ipa'))
    assert.deepEqual(published, [
      { path: 'signed/IconFixture.ipa', platform: 'ios' },
      {
        path: `${ICON_FIXTURE_DIR}/simulator/IconFixture.app.zip`,
        platform: 'ios',
        variant: SIMULATOR_VARIANT
      }
    ])
    assert.equal(SIMULATOR_VARIANT, 'simulator')
  })

  it('compiles the arm64 fixture APK, numbered, then signs it with the release key and publishes it', async () => {
    const { ctx, log, published } = fixtureStage('android')
    await compileIconFixtureAndroid(ctx as never)
    await signIconFixtureAndroid(ctx as never)
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    const apk = `${ICON_FIXTURE_DIR}/android/app-iconFixture.apk`
    const build = log.indexOf(
      'node scripts/build-button-icons-native.mjs android principal'
    )
    assert.ok(build >= 0)
    assert.ok(log.indexOf('cargo install cargo-ndk') < build)
    assert.ok(log.some(line => line.startsWith('test -f app/debug.keystore')))
    assert.deepEqual(log.slice(build + 1, build + 5), [
      `  TS_ICON_FIXTURE_DIR=${ICON_FIXTURE_DIR}/android`,
      `  TS_ICON_ANDROID_ABI=${ICON_FIXTURE_ABI}`,
      `  TS_ICON_VERSION=${version}`,
      '  TS_ICON_BUILD_NUMBER=26120801'
    ])
    assert.equal(ICON_FIXTURE_ABI, 'arm64-v8a')
    assert.ok(log.includes(`stash:icon-fixture-android:${apk}`))
    const sign = log.indexOf(signApkScript(`${ICON_FIXTURE_DIR}/android`))
    assert.ok(log.indexOf('unstash:icon-fixture-android') < sign)
    assert.equal(log[sign + 1], '  TS_KEYSTORE=/private/secret-1')
    assert.ok(log.includes('save:icon-fixture-apk'))
    assert.deepEqual(published, [{ path: apk, platform: 'android' }])
  })
})

describe('Android R8 mappings and crash DSNs', () => {
  const workspaces: string[] = []
  afterEach(() => {
    for (const workspace of workspaces.splice(0))
      rmSync(workspace, { recursive: true, force: true })
  })
  /**
   * A TeamStation Android compile and sign against a fake shell. R8 writes
   * `apk` for the APK and `bundle` for the bundle (null: no mapping), and the
   * upload ends as `upload` says.
   */
  function androidStage(
    options: {
      branch?: string
      seat?: string
      apk?: string | null
      bundle?: string
      upload?: { code: number; stdout: string; stderr: string } | Error
    } = {}
  ): {
    ctx: Parameters<typeof compileAndroid>[0]
    commands: string[]
    gradleEnvs: Array<Record<string, string>>
    uploads: Array<{ command: string; env?: Record<string, string> }>
    /** What each upload's copy of the mapping held when sentry-cli ran. */
    uploaded: string[]
    uuidAtBuild: string[]
    saved: string[]
    stashed: string[]
    warnings: string[]
    published: string[]
    workspace: string
  } {
    const workspace = androidWorkspace()
    workspaces.push(workspace)
    const run = {
      commands: [] as string[],
      gradleEnvs: [] as Array<Record<string, string>>,
      uploads: [] as Array<{ command: string; env?: Record<string, string> }>,
      uploaded: [] as string[],
      uuidAtBuild: [] as string[],
      saved: [] as string[],
      stashed: [] as string[],
      warnings: [] as string[],
      published: [] as string[],
      workspace
    }
    const ctx = {
      workspace,
      run: {
        branch: options.branch ?? 'master',
        commit: '0123456789abcdef0123456789abcdef01234567',
        params: { seat: options.seat ?? 'production' }
      },
      async sh(command: string, shOptions?: { env?: Record<string, string> }) {
        run.commands.push(command)
        if (command.includes(':app:assembleRelease')) {
          run.gradleEnvs.push(shOptions?.env ?? {})
          run.uuidAtBuild.push(
            readFileSync(
              path.join(
                shOptions?.env?.TS_SENTRY_DEBUG_META_DIR ?? '',
                'sentry-debug-meta.properties'
              ),
              'utf8'
            )
          )
          if (options.apk !== null)
            writeMapping(workspace, options.apk ?? 'a.b -> Example:\n')
        }
        if (command.includes(':app:bundleRelease'))
          writeMapping(workspace, options.bundle ?? 'a.b -> Example:\n')
        if (command.includes(' upload-proguard ')) {
          run.uploads.push({ command, env: shOptions?.env })
          run.uploaded.push(
            readFileSync(path.join(workspace, ANDROID_MAPPING_UPLOAD), 'utf8')
          )
          if (options.upload instanceof Error) throw options.upload
          return options.upload ?? { code: 0, stdout: '', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber: () => '26113001',
      secret(name: string) {
        const sentry = sentrySecret(name)
        if (sentry != null) return sentry
        assert.equal(name, RELEASE_PASSWORD_SECRET)
        return 'store-password'
      },
      secretFile: (name: string) =>
        name === GOOGLE_SERVICES_SECRET ? '' : '/private/secret-1',
      log: {
        info() {},
        warn(message: string) {
          run.warnings.push(message)
        }
      },
      async stash(name: string, paths: string | string[]) {
        run.stashed.push(`${name}:${([] as string[]).concat(paths).join(',')}`)
      },
      async unstash() {},
      artifacts: {
        async save(name: string) {
          run.saved.push(name)
        }
      },
      fs: {
        async glob(pattern: string) {
          if (pattern.endsWith('.aab'))
            return ['android/app/build/outputs/bundle/release/app-release.aab']
          return ['android/app/build/outputs/apk/release/app-release.apk']
        }
      },
      async publish(publish: { app: string }) {
        run.published.push(publish.app)
      }
    }
    // A develop build rewrites the app id in these files.
    for (const [file, text] of Object.entries({
      'android/app/build.gradle': 'applicationId "app.teamstation.app"\n',
      'android/app/src/main/res/values/strings.xml':
        '<string name="app_name">TeamStation</string>\n',
      'ios/TeamStation.xcodeproj/project.pbxproj':
        'TS_APP_BUNDLE_ID = app.teamstation.app;\nPRODUCT_NAME = TeamStation;\n',
      'ios/TeamStation/Info.plist':
        '<key>CFBundleDisplayName</key>\n\t<string>TeamStation</string>\n<key>CFBundleURLName</key>\n\t\t\t<string>app.teamstation.app</string>\n\t\t\t<array>\n\t\t\t\t<string>teamstation</string>\n\t\t\t</array>\n',
      'android/app/src/main/AndroidManifest.xml':
        '            <data android:scheme="teamstation" />\n'
    })) {
      const full = path.join(workspace, file)
      mkdirSync(path.dirname(full), { recursive: true })
      writeFileSync(full, text)
    }
    return {
      ctx: ctx as unknown as Parameters<typeof compileAndroid>[0],
      ...run
    }
  }
  const uuidOf = (properties: string | undefined): string =>
    /^io\.sentry\.ProguardUuids=(.*)\n$/.exec(properties ?? '')?.[1] ?? ''

  it('writes a ProGuard UUID before the TeamStation compile', async () => {
    const run = androidStage()
    await compileAndroid(run.ctx)
    assert.equal(run.uuidAtBuild.length, 1)
    assert.match(uuidOf(run.uuidAtBuild[0]), UUID_V4)
    // Outside the source tree: only a build given the directory packs it, so
    // a later build from the same checkout carries no stale UUID.
    for (const env of run.gradleEnvs)
      assert.equal(
        env.TS_SENTRY_DEBUG_META_DIR,
        path.join(run.workspace, ANDROID_DEBUG_META)
      )
    assert.equal(
      existsSync(path.join(run.workspace, 'android/app/src/main/assets')),
      false
    )
    // Each build gets its own.
    const again = androidStage()
    await compileAndroid(again.ctx)
    assert.notEqual(uuidOf(again.uuidAtBuild[0]), uuidOf(run.uuidAtBuild[0]))
  })

  it("uploads the mapping to the secret's project under that UUID", async () => {
    const run = androidStage({ branch: 'develop' })
    await compileAndroid(run.ctx)
    const uuid = uuidOf(run.uuidAtBuild[0])
    assert.deepEqual(run.uploads, [
      {
        command: `node_modules/.bin/sentry-cli upload-proguard --uuid ${uuid} ${ANDROID_MAPPING_UPLOAD}`,
        env: {
          SENTRY_URL: 'https://sentry.example.test',
          SENTRY_ORG: 'example-org',
          SENTRY_PROJECT: 'example-app',
          SENTRY_AUTH_TOKEN: 'sentry-token'
        }
      }
    ])
    assert.equal(
      run.commands.some(line => line.includes('sentry-token')),
      false
    )
    // After the APK is built and checked for its Maps key.
    const mapsCheck = run.commands.indexOf(MAPS_KEY_CHECK)
    const upload = run.commands.findIndex(line =>
      line.includes('upload-proguard')
    )
    assert.ok(mapsCheck >= 0 && upload > mapsCheck)
    assert.deepEqual(run.warnings, [])
  })

  it('keeps building when the Sentry upload fails', async () => {
    for (const [upload, reason] of [
      [
        { code: 1, stdout: '', stderr: 'error: API request failed\n  401\n' },
        'error: API request failed'
      ],
      [{ code: 2, stdout: '', stderr: '' }, 'sentry-cli exited with code 2'],
      [new Error('spawn sentry-cli ENOENT'), 'spawn sentry-cli ENOENT']
    ] as const) {
      const run = androidStage({ upload })
      await compileAndroid(run.ctx)
      assert.deepEqual(run.warnings, [
        `!! ProGuard mapping not uploaded to Sentry: ${reason}`
      ])
      assert.equal(run.stashed.length, 1)
      await signAndroid(run.ctx)
      assert.deepEqual(run.published, [STABLE_APP])
    }
  })

  it('fails the compile when the release build has no R8 mapping', async () => {
    const run = androidStage({ apk: null })
    await assert.rejects(
      compileAndroid(run.ctx),
      /^Error: The release build produced no R8 mapping: is minify off\?$/
    )
    assert.deepEqual(run.stashed, [])
    assert.deepEqual(run.uploads, [])
  })

  it('fails the compile when the R8 mapping is empty', async () => {
    const run = androidStage({ apk: '' })
    await assert.rejects(
      compileAndroid(run.ctx),
      /The release build produced no R8 mapping: is minify off\?/
    )
    assert.deepEqual(run.stashed, [])
  })

  it("uploads the APK's mapping while the bundle builds", async () => {
    const run = androidStage({ apk: 'a.b -> Apk:\n', bundle: 'a.b -> Apk:\n' })
    await compileAndroid(run.ctx)
    const bundle = run.commands.findIndex(line =>
      line.includes(':app:bundleRelease')
    )
    const upload = run.commands.findIndex(line =>
      line.includes('upload-proguard')
    )
    // The upload starts after the bundle, from a copy R8 cannot rewrite.
    assert.ok(bundle >= 0 && upload > bundle)
    assert.deepEqual(run.uploaded, ['a.b -> Apk:\n'])
    assert.equal(run.stashed.length, 1)
  })

  it("fails when the bundle's mapping differs from the APK's", async () => {
    const run = androidStage({ bundle: 'c.d -> Other:\n' })
    await assert.rejects(
      compileAndroid(run.ctx),
      /The bundle's R8 mapping differs from the APK's/
    )
    assert.deepEqual(run.stashed, [])
  })

  it('saves the mapping of every Android build', async () => {
    const develop = androidStage({ branch: 'develop' })
    await compileAndroid(develop.ctx)
    await signAndroid(develop.ctx)
    assert.deepEqual(develop.stashed, [
      `android-release:android/app/build/outputs/apk/release/*.apk,${ANDROID_MAPPING}`
    ])
    assert.deepEqual(develop.saved, ['android-apk', 'android-mapping'])
    const stable = androidStage()
    await compileAndroid(stable.ctx)
    await signAndroid(stable.ctx)
    assert.deepEqual(stable.stashed.slice(0, 1), [
      `android-release:android/app/build/outputs/apk/release/*.apk,android/app/build/outputs/bundle/release/*.aab,${ANDROID_MAPPING}`
    ])
    assert.deepEqual(stable.saved, [
      'android-apk',
      'android-mapping',
      'android-aab'
    ])
  })

  it('sets the crash DSN on every TeamStation Android build but a stack or production host seat', async () => {
    for (const [branch, seat] of [
      ['master', 'production'],
      ['develop', 'production'],
      ['paul/example', '3'],
      ['paul/example', 'develop3.teamstation.app'],
      ['paul/example', 'web.teamstation.app'],
      ['paul/example', 'app.teamstation.app'],
      ['paul/example', 'develop.teamstation.app'],
      ['paul/example', 'e2e-03.teamstation.app'],
      // Not a development server: SEAT_HOST accepts it, but only develop and
      // develop1–develop8 get the crash DSN.
      ['paul/example', 'develop9.teamstation.app']
    ]) {
      const run = androidStage({ branch, seat })
      await compileAndroid(run.ctx)
      const env = run.gradleEnvs[0] ?? {}
      // A stack's specs read its crashes at the stack's own log collector, so
      // its build carries no crash DSN and falls back to the log DSN.
      // A branch seated at production's host (app or web) gets none either,
      // so its crashes never land among production's issues.
      const silent = [
        'e2e-03.teamstation.app',
        'develop9.teamstation.app',
        'web.teamstation.app',
        'app.teamstation.app'
      ].includes(seat)
      assert.equal(
        env.TS_SENTRY_CRASH_DSN,
        silent ? undefined : SENTRY_ANDROID.apps['app.teamstation.app'].dsn,
        `${branch}/${seat}`
      )
      if (silent)
        assert.equal(env.TS_SENTRY_DSN, serverLogDsn(`https://${seat}`))
      // A build with no crash DSN reports nothing to Sentry, so its mapping is
      // not uploaded there, but it is still checked and stashed with the build.
      assert.equal(
        run.uploads.length,
        silent ? 0 : 1,
        `${branch}/${seat} uploads`
      )
      assert.ok(
        run.stashed.some(entry => entry.includes(ANDROID_MAPPING)),
        `${branch}/${seat} stashes its mapping`
      )
      const seated = seatEnvironment({ run: { branch, params: { seat } } })
      for (const [key, value] of Object.entries(seated))
        assert.equal(env[key], value, `${branch}/${seat} ${key}`)
      // seatEnvironment itself carries no crash DSN.
      assert.equal('TS_SENTRY_CRASH_DSN' in seated, false)
    }
  })

  it('leaves the iOS and tvOS environments without a crash DSN', async () => {
    const workspace = androidWorkspace()
    workspaces.push(workspace)
    const environments: Array<Record<string, string> | undefined> = []
    const xcargs: string[] = []
    const ctx = {
      workspace,
      run: {
        branch: 'master',
        commit: '0123456789abcdef0123456789abcdef01234567',
        params: { seat: 'production' }
      },
      async sh() {
        return { code: 0, stdout: '', stderr: '' }
      },
      getBuildNumber: () => '26113001',
      async stash() {},
      artifacts: { async save() {} },
      async publish() {},
      apple: {
        async archive(options: {
          env?: Record<string, string>
          xcargs?: string[]
        }) {
          environments.push(options.env)
          xcargs.push(...(options.xcargs ?? []))
          return { archive: 'a.xcarchive', ipa: 'a.ipa', dsyms: 'a.dSYM' }
        }
      }
    } as unknown as Parameters<typeof buildIos>[0]
    await buildIos(ctx)
    await buildTv(ctx)
    assert.equal(environments.length, 2)
    for (const env of environments) {
      assert.equal(env?.TS_SENTRY_CRASH_DSN, undefined)
      assert.equal(env?.TS_BUILD_INFO == null, false)
    }
    assert.equal(
      xcargs.some(arg => arg.includes('SENTRY')),
      false
    )
  })

  it('declares the Sentry token and config only on the compile stages', () => {
    for (const branch of ['master', 'develop']) {
      const holders: string[] = []
      const record = (where: string, stage: { secrets?: string[] }): void => {
        if (stage.secrets?.includes(SENTRY_TOKEN_SECRET) === true)
          holders.push(where)
        if (stage.secrets?.includes(SENTRY_ANDROID_SECRET) === true)
          holders.push(`${where} config`)
      }
      setup({
        branch,
        apiVersion() {},
        buildNumber() {},
        parallel() {
          assert.fail('stages belong to a workflow')
        },
        workflow(workflow, _options, declare) {
          declare({
            stage(name, stage) {
              record(`${workflow}/${name}`, stage)
            },
            parallel(_group, members) {
              for (const [platform, stages] of Object.entries(members))
                for (const stage of ([] as StageOptions[]).concat(stages))
                  record(`${workflow}/${platform}/${stage.name ?? ''}`, stage)
            }
          })
        }
      })
      assert.deepEqual(holders, [
        'build/android/compile',
        'build/android/compile config',
        'cameraman/android/compile',
        'cameraman/android/compile config'
      ])
    }
  })
})

describe('request-only Apple TV workflow', () => {
  for (const branch of ['master', 'develop']) {
    it(`only accepts requests on ${branch}`, () => {
      setup({
        branch,
        apiVersion() {},
        buildNumber() {},
        parallel() {
          assert.fail('unexpected parallel workflow')
        },
        workflow(name, options, declare) {
          if (name === 'build') {
            assert.equal(options.triggers, undefined)
            return
          }
          if (
            name === 'director' ||
            name === 'cameraman' ||
            name === 'distributor' ||
            name === 'icon-fixture'
          ) {
            assert.deepEqual(options.triggers, [{ request: true }])
            return
          }
          assert.equal(name, 'tvos')
          assert.deepEqual(options.triggers, [{ request: true }])
          assert.equal(options.params?.seat.default, 'production')
          const stages: string[] = []
          declare({
            parallel() {
              assert.fail('unexpected parallel stage')
            },
            stage(name, stage) {
              stages.push(name)
              if (name === 'release') {
                assert.deepEqual(stage.apple, {
                  distribution: 'appStore',
                  app: TV_APP,
                  platform: 'tvos'
                })
                assert.deepEqual(stage.on, [
                  {
                    type: 'on-prem',
                    os: 'macos',
                    arch: 'arm64',
                    labels: ['builder']
                  },
                  {
                    type: 'cloud',
                    os: 'macos',
                    arch: 'arm64',
                    labels: ['builder']
                  }
                ])
                assert.deepEqual(stage.checkout, { depth: 1 })
                assert.deepEqual(stage.when, {
                  branch: ['master'],
                  params: { seat: 'production' }
                })
                assert.equal(stage.publishes, undefined)
                assert.equal(stage.secrets, undefined)
                assert.equal(stage.run, releaseTv)
                return
              }
              assert.equal(name, 'archive')
              assert.deepEqual(stage.apple, {
                distribution: 'adHoc',
                app: TV_APP,
                platform: 'tvos'
              })
              assert.deepEqual(stage.publishes, [TV_APP])
              assert.deepEqual(stage.buildNumbers, [TV_APP])
              assert.deepEqual(stage.secrets, [EXTRA_SEAT_DOMAINS])
              assert.equal(stage.run, buildTv)
            }
          })
          // The release follows the archive whose IPA it stashes.
          assert.deepEqual(stages, ['archive', 'release'])
        }
      })
    })
  }

  for (const [branch, seat, host] of [
    ['master', 'production', 'app'],
    ['develop', 'production', 'develop'],
    ['feature', '5', 'develop5'],
    ['master', '2', 'develop2'],
    ['feature', 'e2e-03.teamstation.app', 'e2e-03']
  ]) {
    it(`archives a standalone TV app for ${branch}/${seat}`, async () => {
      const commands: Array<[string, string | undefined]> = []
      const saved: string[] = []
      const stashed: Array<[string, string]> = []
      let published = false
      const workspace = mkdtempSync(path.join(tmpdir(), 'tv-app-'))
      const plist = path.join(workspace, 'appletv/ios/TeamStationTV/Info.plist')
      mkdirSync(path.dirname(plist), { recursive: true })
      writeFileSync(
        plist,
        '<dict>\n\t<key>TVAppOrigin</key>\n\t<string>$(TV_APP_ORIGIN)</string>\n</dict>\n'
      )
      writeFileSync(
        path.join(workspace, 'package.json'),
        readFileSync('package.json', 'utf8')
      )
      await buildTv({
        workspace,
        run: { branch, commit: '0'.repeat(40), params: { seat } },
        async sh(command, options) {
          commands.push([command, options?.cwd])
          return { code: 0, stdout: '', stderr: '' }
        },
        getBuildNumber(app) {
          assert.equal(app, TV_APP)
          return '26110601'
        },
        async stash(name, paths) {
          stashed.push([name, String(paths)])
        },
        async unstash() {},
        fs: {
          async glob() {
            return []
          }
        },
        artifacts: {
          async save(name) {
            saved.push(name)
          },
          async fetch() {
            return []
          }
        },
        apple: {
          async archive(options) {
            assert.equal(
              options.workspace,
              'appletv/ios/TeamStationTV.xcworkspace'
            )
            assert.equal(options.scheme, 'TeamStationTV')
            assert.equal(options.configuration, 'Release')
            assert.equal(options.buildNumber, '26110601')
            const info = JSON.parse(options.env!.TS_BUILD_INFO)
            assert.equal(info.branch, branch)
            assert.equal(info.commit, '0'.repeat(40))
            assert.equal(info.version, options.version)
            assert.equal(info.buildNumber, options.buildNumber)
            assert.match(options.version ?? '', /^\d+(\.\d+){0,2}$/)
            assert.deepEqual(options.xcargs, [
              'SWIFT_ENABLE_EXPLICIT_MODULES=NO',
              `TV_API_BASE_URL=https://${host}.teamstation.app/api/v1`,
              `TV_APP_ORIGIN=https://${host === 'app' ? 'app' : 'develop'}.teamstation.app`
            ])
            return {
              archive: 'tv.xcarchive',
              ipa: path.join(
                workspace,
                'build/mason-archive/TeamStationTV.ipa'
              ),
              dsyms: 'tv.dSYM'
            }
          },
          async resign() {
            assert.fail('no re-signing')
          },
          async testflight() {
            assert.fail('no TestFlight submission')
          }
        },
        async publish(options) {
          assert.deepEqual(options, {
            app: TV_APP,
            platform: 'tvos',
            path: path.join(workspace, 'build/mason-archive/TeamStationTV.ipa')
          })
          published = true
        }
      })
      assert.deepEqual(
        commands.filter(([cmd]) => cmd.includes('aikido-npm ci')),
        [
          ['.mason-tools/node_modules/.bin/aikido-npm ci', undefined],
          ['.mason-tools/node_modules/.bin/aikido-npm ci', 'appletv']
        ]
      )
      assert.deepEqual(commands.at(-1), ['pod install', 'appletv/ios'])
      assert.deepEqual(saved, ['tvos-ipa', 'tvos-dsym'])
      // Relative to the workspace, as the release stage unstashes it.
      assert.deepEqual(stashed, [
        ['tvos-adhoc', 'build/mason-archive/TeamStationTV.ipa']
      ])
      assert.ok(published)
      // A develop TV build alone claims the scheme its server link uses.
      const claimed = readFileSync(plist, 'utf8').includes(
        '<string>teamstationtv-develop</string>'
      )
      assert.equal(claimed, host !== 'app')
    })
  }

  it('re-signs the stashed tvOS IPA for the App Store and uploads it', async () => {
    const commands: string[] = []
    await releaseTv({
      async unstash(name: string) {
        commands.push(`unstash:${name}`)
      },
      fs: {
        async glob() {
          return ['build/mason-archive/TeamStationTV.ipa']
        }
      },
      artifacts: {
        async save(name: string, paths: string) {
          commands.push(`save:${name}:${paths}`)
        }
      },
      describe(text: string) {
        commands.push(`describe:${text}`)
      },
      log: {
        info(message: string) {
          commands.push(`info:${message}`)
        },
        warn(message: string) {
          commands.push(`warn:${message}`)
        }
      },
      apple: {
        async resign(options: {
          path: string
          version?: string
          buildNumber?: string
        }) {
          commands.push(
            `resign:${options.path}:${options.version ?? ''}:${options.buildNumber ?? ''}`
          )
          return { ipa: 'build/mason-archive/TeamStationTV-appStore.ipa' }
        },
        async testflight(options: {
          path: string
          groups?: string[]
          usesNonExemptEncryption?: boolean
          whatToTest?: string
        }) {
          commands.push(
            `testflight:${options.path}:${JSON.stringify(options.groups)}:${String(options.usesNonExemptEncryption)}:${options.whatToTest ?? ''}`
          )
          return {
            buildId: '2',
            version: '1.4.0',
            buildNumber: '26112201',
            state: 'VALID'
          }
        }
      }
    })
    const log = commands.join('\n')
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    assert.match(log, /unstash:tvos-adhoc/)
    assert.match(
      log,
      new RegExp(
        `resign:build/mason-archive/TeamStationTV\\.ipa:${regexEscape(version)}:\\n`
      )
    )
    assert.match(
      log,
      /save:tvos-appstore:build\/mason-archive\/TeamStationTV-appStore\.ipa/
    )
    assert.match(
      log,
      /testflight:build\/mason-archive\/TeamStationTV-appStore\.ipa:undefined:false:TeamStation TV production build\./
    )
    assert.match(
      log,
      /describe:TestFlight 1\.4\.0 \(26112201\) needs beta review in App Store Connect/
    )
  })

  it('stops when the stashed tvOS build has no IPA', async () => {
    await assert.rejects(async () => {
      await releaseTv({
        async unstash() {},
        fs: {
          async glob() {
            return []
          }
        }
      })
    }, /No ad hoc tvOS IPA was stashed/)
  })

  it('rejects missing TV provenance before installing dependencies', async () => {
    for (const run of [
      { branch: '', commit: '0'.repeat(40) },
      { branch: 'master', commit: '' }
    ]) {
      const context = {
        run,
        getBuildNumber: () => '1',
        sh: async () => assert.fail('must validate before installing')
      }
      await assert.rejects(
        buildTv(context as Parameters<typeof buildTv>[0]),
        /branch|commit/
      )
    }
  })

  it('does not publish when tvOS export fails', async () => {
    await assert.rejects(
      buildTv({
        run: { branch: 'master', commit: '0'.repeat(40) },
        async sh() {
          return { code: 0, stdout: '', stderr: '' }
        },
        getBuildNumber() {
          return '26110601'
        },
        async stash() {},
        async unstash() {},
        fs: {
          async glob() {
            return []
          }
        },
        artifacts: {
          async save() {
            assert.fail('cannot save a failed export')
          },
          async fetch() {
            return []
          }
        },
        apple: {
          async archive() {
            return { archive: 'tv.xcarchive', dsyms: 'tv.dSYM' }
          },
          async resign() {
            assert.fail('no re-signing')
          },
          async testflight() {
            assert.fail('no TestFlight')
          }
        },
        async publish() {
          assert.fail('cannot publish a failed export')
        }
      }),
      /No tvOS IPA was exported/
    )
  })
})

describe('Google Play closed-testing release', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048
  })
  const key = {
    client_email: 'publisher@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    token_uri: 'https://oauth2.example.test/token'
  }
  interface Call {
    url: string
    method: string
    headers: Record<string, string>
    body: unknown
  }
  const reply = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status })
  const recorder = (
    answer: (call: Call) => Response
  ): {
    calls: Call[]
    fetcher: (url: string, init?: RequestInit) => Promise<Response>
  } => {
    const calls: Call[] = []
    return {
      calls,
      async fetcher(url, init) {
        const call = {
          url,
          method: init?.method ?? 'GET',
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: init?.body
        }
        calls.push(call)
        return answer(call)
      }
    }
  }

  it('signs a service-account assertion for the Android publisher scope', () => {
    const jwt = playAssertion(key, 1_800_000_000_500)
    const [head, claims, signature] = jwt.split('.')
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), {
      alg: 'RS256',
      typ: 'JWT'
    })
    assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), {
      iss: key.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: key.token_uri,
      iat: 1_800_000_000,
      exp: 1_800_003_600
    })
    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${head}.${claims}`)
    assert.ok(verifier.verify(publicKey, Buffer.from(signature, 'base64url')))
  })

  it('trades the assertion for a token and reports a refusal without credentials', async () => {
    const ok = recorder(() => reply(200, { access_token: 'token-1' }))
    assert.equal(
      await playAccessToken(key, ok.fetcher, 1_800_000_000_000),
      'token-1'
    )
    assert.equal(ok.calls[0]?.url, key.token_uri)
    const form = new URLSearchParams(String(ok.calls[0]?.body))
    assert.equal(
      form.get('grant_type'),
      'urn:ietf:params:oauth:grant-type:jwt-bearer'
    )
    assert.equal(form.get('assertion'), playAssertion(key, 1_800_000_000_000))

    const refused = recorder(() => reply(400, { error: 'invalid_grant' }))
    await assert.rejects(
      playAccessToken(key, refused.fetcher),
      (error: Error) =>
        error.message ===
        'Google Play sign-in failed with HTTP 400: invalid_grant'
    )
    const empty = recorder(() => reply(200, {}))
    await assert.rejects(playAccessToken(key, empty.fetcher), /no access token/)
  })

  it('uploads the bundle, completes it on the track and commits one edit', async () => {
    const api = recorder(call => {
      if (call.url.endsWith('/edits')) return reply(200, { id: 'edit-7' })
      if (call.url.includes('/bundles?uploadType=media'))
        return reply(200, { versionCode: 26111501 })
      return reply(200, {})
    })
    const bundle = new Uint8Array([1, 2, 3])
    const result = await releaseToPlayTrack({
      token: 'token-1',
      bundle,
      track: 'alpha',
      fetcher: api.fetcher
    })
    assert.deepEqual(result, {
      editId: 'edit-7',
      versionCode: 26111501,
      status: 'completed'
    })
    const base =
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/app.teamstation.app'
    assert.deepEqual(
      api.calls.map(call => `${call.method} ${call.url}`),
      [
        `POST ${base}/edits`,
        'POST https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/app.teamstation.app/edits/edit-7/bundles?uploadType=media',
        `PUT ${base}/edits/edit-7/tracks/alpha`,
        `POST ${base}/edits/edit-7:commit`
      ]
    )
    for (const call of api.calls)
      assert.equal(call.headers.Authorization, 'Bearer token-1')
    assert.equal(api.calls[1]?.body, bundle)
    assert.equal(
      api.calls[1]?.headers['Content-Type'],
      'application/octet-stream'
    )
    assert.deepEqual(JSON.parse(String(api.calls[2]?.body)), {
      track: 'alpha',
      releases: [
        {
          versionCodes: ['26111501'],
          status: 'completed'
        }
      ]
    })
  })

  it('deletes the edit when a step after opening it fails', async () => {
    const api = recorder(call => {
      if (call.url.endsWith('/edits')) return reply(200, { id: 'edit-8' })
      if (call.url.includes('/bundles'))
        return reply(200, { versionCode: 26111502 })
      if (call.url.endsWith('/tracks/alpha'))
        return reply(403, {
          error: { message: 'The caller does not have permission' }
        })
      return reply(200, {})
    })
    await assert.rejects(
      releaseToPlayTrack({
        token: 'token-1',
        bundle: new Uint8Array([1]),
        track: 'alpha',
        fetcher: api.fetcher
      }),
      (error: Error) =>
        error.message ===
          'Google Play alpha release failed with HTTP 403: The caller does not have permission' &&
        !error.message.includes('token-1')
    )
    assert.deepEqual(api.calls.at(-1)?.method, 'DELETE')
    assert.match(api.calls.at(-1)?.url ?? '', /\/edits\/edit-8$/)
    assert.equal(
      api.calls.some(call => call.url.endsWith(':commit')),
      false
    )

    const noId = recorder(() => reply(200, {}))
    await assert.rejects(
      releaseToPlayTrack({
        token: 't',
        bundle: new Uint8Array([1]),
        track: 'alpha',
        fetcher: noId.fetcher
      }),
      /without an id/
    )
    const noCode = recorder(call =>
      call.url.endsWith('/edits')
        ? reply(200, { id: 'edit-9' })
        : reply(200, {})
    )
    await assert.rejects(
      releaseToPlayTrack({
        token: 't',
        bundle: new Uint8Array([1]),
        track: 'alpha',
        fetcher: noCode.fetcher
      }),
      /no versionCode/
    )
    assert.equal(noCode.calls.at(-1)?.method, 'DELETE')
  })

  it('releases a draft in a new edit while the app has never been published', async () => {
    let edits = 0
    const api = recorder(call => {
      if (call.url.endsWith('/edits'))
        return reply(200, { id: `edit-${(edits += 1)}` })
      if (call.url.includes('/bundles'))
        return reply(200, { versionCode: 26111604 })
      if (call.url.endsWith('edit-1:commit'))
        return reply(400, {
          error: {
            message:
              'Only releases with status draft may be created on draft app.'
          }
        })
      return reply(200, {})
    })
    const result = await releaseToPlayTrack({
      token: 'token-1',
      bundle: new Uint8Array([1]),
      track: 'alpha',
      fetcher: api.fetcher
    })
    assert.deepEqual(result, {
      editId: 'edit-2',
      versionCode: 26111604,
      status: 'draft'
    })
    const base =
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/app.teamstation.app'
    const upload =
      'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/app.teamstation.app'
    assert.deepEqual(
      api.calls.map(call => `${call.method} ${call.url}`),
      [
        `POST ${base}/edits`,
        `POST ${upload}/edits/edit-1/bundles?uploadType=media`,
        `PUT ${base}/edits/edit-1/tracks/alpha`,
        `POST ${base}/edits/edit-1:commit`,
        `DELETE ${base}/edits/edit-1`,
        `POST ${base}/edits`,
        `POST ${upload}/edits/edit-2/bundles?uploadType=media`,
        `PUT ${base}/edits/edit-2/tracks/alpha`,
        `POST ${base}/edits/edit-2:commit`
      ]
    )
    const statuses = api.calls
      .filter(call => call.url.endsWith('/tracks/alpha'))
      .map(call => JSON.parse(String(call.body)).releases[0].status)
    assert.deepEqual(statuses, ['completed', 'draft'])

    const other = recorder(call => {
      if (call.url.endsWith('/edits')) return reply(200, { id: 'edit-3' })
      if (call.url.includes('/bundles'))
        return reply(200, { versionCode: 26111605 })
      if (call.url.endsWith(':commit'))
        return reply(400, { error: { message: 'Version code already used.' } })
      return reply(200, {})
    })
    await assert.rejects(
      releaseToPlayTrack({
        token: 'token-1',
        bundle: new Uint8Array([1]),
        track: 'alpha',
        fetcher: other.fetcher
      }),
      /Version code already used/
    )
    assert.equal(
      other.calls.filter(call => call.url.endsWith('/edits')).length,
      1
    )
  })

  it('releases the stashed bundle from the play stage and logs the versionCode', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'play-stage-'))
    const realFetch = globalThis.fetch
    try {
      const keyFile = path.join(dir, 'key.json')
      writeFileSync(keyFile, JSON.stringify(key))
      const aab = 'android/app/build/outputs/bundle/release/app-release.aab'
      mkdirSync(path.join(dir, path.dirname(aab)), { recursive: true })
      writeFileSync(path.join(dir, aab), 'bundle-bytes')
      const events: string[] = []
      const api = recorder(call => {
        if (call.url === key.token_uri)
          return reply(200, { access_token: 'token-2' })
        if (call.url.endsWith('/edits')) return reply(200, { id: 'edit-10' })
        if (call.url.includes('/bundles'))
          return reply(200, { versionCode: 26111503 })
        return reply(200, {})
      })
      globalThis.fetch = (async (input: string, init?: RequestInit) =>
        await api.fetcher(input, init)) as typeof fetch
      const ctx = {
        workspace: dir,
        run: { branch: 'master', commit: 'abc' },
        async unstash(name: string) {
          events.push(`unstash:${name}`)
        },
        fs: {
          async glob(pattern: string) {
            events.push(`glob:${pattern}`)
            return [aab]
          }
        },
        secretFile(name: string) {
          assert.equal(name, PLAY_PUBLISHER_SECRET)
          return keyFile
        },
        log: {
          info(message: string) {
            events.push(`info:${message}`)
          },
          warn() {}
        },
        describe(text: string) {
          events.push(`describe:${text}`)
        }
      } as unknown as Parameters<typeof releasePlayTesting>[0]
      await releasePlayTesting(ctx)
      assert.deepEqual(events, [
        'unstash:play-bundle',
        'glob:android/app/build/outputs/bundle/release/*.aab',
        'info:Google Play alpha has versionCode 26111503 (edit edit-10).',
        'describe:Google Play closed testing has versionCode 26111503'
      ])
      const upload = api.calls.find(call => call.url.includes('/bundles'))
      assert.equal(
        Buffer.from(upload?.body as Uint8Array).toString(),
        'bundle-bytes'
      )
      const track = api.calls.find(call => call.url.endsWith('/tracks/alpha'))
      const release = JSON.parse(String(track?.body)).releases[0]
      assert.equal(release.status, 'completed')
      assert.equal(Object.hasOwn(release, 'releaseNotes'), false)
      assert.equal(PLAY_TRACK, 'alpha')

      const empty = {
        ...ctx,
        fs: {
          async glob() {
            return []
          }
        }
      } as unknown as Parameters<typeof releasePlayTesting>[0]
      await assert.rejects(
        releasePlayTesting(empty),
        /No signed Play bundle was stashed/
      )
    } finally {
      globalThis.fetch = realFetch
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("the stage's Rust toolchain", () => {
  it('roots CARGO_HOME, RUSTUP_HOME and PATH at the toolchain Mason set for the stage', () => {
    assert.deepEqual(
      rustEnvironment({
        HOME: '/home/builder',
        PATH: '/usr/bin',
        RUSTUP_HOME: '/data/worker/tools/rust/1.98.0/rustup'
      }),
      {
        CARGO_HOME: '/data/worker/tools/rust/1.98.0/cargo',
        RUSTUP_HOME: '/data/worker/tools/rust/1.98.0/rustup',
        PATH: '/data/worker/tools/rust/1.98.0/cargo/bin:/usr/bin'
      }
    )
  })

  it("falls back to the default worker's toolchain when Mason sets none", () => {
    assert.deepEqual(rustEnvironment({ HOME: '/home/builder' }), {
      CARGO_HOME: '/home/builder/.mason/tools/rust/1.98.0/cargo',
      RUSTUP_HOME: '/home/builder/.mason/tools/rust/1.98.0/rustup',
      PATH: '/home/builder/.mason/tools/rust/1.98.0/cargo/bin:'
    })
  })
})
