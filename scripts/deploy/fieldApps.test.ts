import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Stage } from '@mason/types'
import { afterEach, describe, it } from 'mocha'

import {
  archiveCameraman,
  archiveDirector,
  archiveDistributor,
  CAMERAMAN_APP,
  CAMERAMAN_DEVELOP_APP,
  CAMERAMAN_DEVELOP_NAME,
  compileCameraman,
  DIRECTOR_APP,
  DIRECTOR_DEVELOP_APP,
  DIRECTOR_DEVELOP_NAME,
  DISTRIBUTOR_APP,
  DISTRIBUTOR_DEVELOP_APP,
  DISTRIBUTOR_DEVELOP_NAME,
  FIELD_TEAM,
  fieldAppId,
  fieldLinkSettings,
  fieldOrigin,
  RELEASE_KEYSTORE_SECRET,
  RELEASE_PASSWORD_SECRET,
  SENTRY_ANDROID_SECRET,
  SENTRY_TOKEN_SECRET,
  sentryCliPackage,
  setup,
  signApkScript,
  signCameraman,
  writeFieldClientConfig
} from '../../Masonfile'

const CAMERAMAN_MAPPING =
  'mobile/apps/tsCameramanAndroid/app/build/outputs/mapping/release/mapping.txt'
const CAMERAMAN_DEBUG_META =
  '.mason-tools/sentry-debug-meta/mobile/apps/tsCameramanAndroid/app'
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
// The stage fetches the sentry-cli built for the machine it runs on, so the
// cases expect the one for the machine running them.
const SENTRY_CLI_PACKAGE = sentryCliPackage(process.platform, process.arch)
const SENTRY_CLI_URL = `https://registry.example.test/${SENTRY_CLI_PACKAGE}-3.8.0.tgz`
const SENTRY_CLI = '.mason-tools/sentry-cli/package/bin/sentry-cli'
const integrityOf = (bytes: Buffer): string =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`

describe('field app builds', function () {
  let dir = ''
  // Every stage's workspace, since a case may make more than one.
  const stageDirs: string[] = []
  const realFetch = globalThis.fetch
  afterEach(function () {
    globalThis.fetch = realFetch
    for (const stageDir of stageDirs.splice(0))
      rmSync(stageDir, { recursive: true, force: true })
    if (dir !== '') rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  for (const branch of [
    'master',
    'develop',
    'paul/masonAppBuilds',
    undefined,
    ''
  ]) {
    it(`points ${String(branch)} at the right host`, function () {
      const origin = fieldOrigin(branch)
      if (branch == null || branch === '' || branch === 'master')
        assert.equal(origin, 'https://app.teamstation.app')
      else assert.equal(origin, 'https://develop.teamstation.app')
    })
  }

  it('writes the team and the link host the native projects read', function () {
    dir = mkdtempSync(path.join(tmpdir(), 'field-app-'))
    writeFieldClientConfig(dir, DIRECTOR_APP)
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(dir, 'clientConfig.json'), 'utf8')),
      {
        appleTeamId: FIELD_TEAM,
        appOrigin: 'https://director.teamstation.app'
      }
    )
    writeFieldClientConfig(dir, CAMERAMAN_APP)
    assert.equal(
      JSON.parse(readFileSync(path.join(dir, 'clientConfig.json'), 'utf8'))
        .appOrigin,
      'https://cameraman.teamstation.app'
    )
    // No host's app-site-association lists a develop id or Distributor.
    for (const app of [
      DIRECTOR_DEVELOP_APP,
      CAMERAMAN_DEVELOP_APP,
      DISTRIBUTOR_APP,
      DISTRIBUTOR_DEVELOP_APP
    ]) {
      writeFieldClientConfig(dir, app)
      assert.deepEqual(
        JSON.parse(readFileSync(path.join(dir, 'clientConfig.json'), 'utf8')),
        { appleTeamId: FIELD_TEAM }
      )
    }
    assert.equal(
      statSync(path.join(dir, 'clientConfig.json')).mode & 0o777,
      0o600
    )
  })

  it("archives with the app's xcconfig and its server", function () {
    assert.deepEqual(fieldLinkSettings('mobile/apps/tsDirector', 'develop'), [
      '-xcconfig',
      'mobile/apps/tsDirector/clientConfig.xcconfig',
      'SWIFT_ENABLE_EXPLICIT_MODULES=NO',
      'TS_PRIMARY_HOST=develop.teamstation.app'
    ])
    assert.ok(
      fieldLinkSettings('mobile/apps/tsDistributor', 'master').includes(
        'TS_PRIMARY_HOST=app.teamstation.app'
      )
    )
  })

  for (const branch of ['master', 'develop']) {
    it(`requests ${branch} builds and does not start them on push`, function () {
      const workflows: Record<
        string,
        {
          options: { triggers?: unknown; timeout?: string }
          stages: Array<{
            name: string
            on?: { type?: string }
            xcode?: string
            apple?: { distribution: string; platform?: string; app?: string }
          }>
          parallel: boolean
          android?: Array<{ name: string; type?: string; publishes?: string[] }>
          ios?: {
            on?: { type?: string }
            tools?: { xcode?: string }
            apple?: { app?: string }
          }
        }
      > = {}
      setup({
        branch,
        apiVersion() {},
        buildNumber() {},
        parallel() {
          assert.fail('stages belong to a workflow')
        },
        workflow(name, options, declare) {
          const recorded = {
            options,
            stages: [] as Array<{
              name: string
              on?: { type?: string }
              xcode?: string
              apple?: { distribution: string; platform?: string; app?: string }
            }>,
            parallel: false,
            android: undefined as
              | Array<{
                  name: string
                  on?: { type?: string; labels?: readonly string[] }
                  publishes?: string[]
                  secrets?: string[]
                }>
              | undefined,
            ios: undefined as
              | {
                  on?: { type?: string }
                  tools?: { xcode?: string }
                  apple?: { app?: string }
                }
              | undefined
          }
          declare({
            stage(stageName, stage) {
              recorded.stages.push({
                name: stageName,
                on: stage.on,
                xcode: stage.tools?.xcode,
                apple: stage.apple
              })
            },
            parallel(_group, members, groupOptions) {
              recorded.parallel = groupOptions?.failFast === false
              recorded.ios = members.ios?.[0]
              recorded.android = (members.android ?? []).map(member => ({
                name: member.name,
                on: member.on,
                publishes: member.publishes,
                secrets: member.secrets
              }))
            }
          })
          workflows[name] = recorded
        }
      })
      for (const name of ['director', 'cameraman', 'distributor']) {
        assert.deepEqual(workflows[name]?.options.triggers, [{ request: true }])
        assert.equal(workflows[name]?.options.timeout, '8h')
      }
      const fieldApp = branch === 'master' ? DIRECTOR_APP : DIRECTOR_DEVELOP_APP
      const cameraApp =
        branch === 'master' ? CAMERAMAN_APP : CAMERAMAN_DEVELOP_APP
      assert.equal(workflows.director?.stages[0]?.apple?.app, fieldApp)
      assert.equal(workflows.director?.stages[0]?.apple?.distribution, 'adHoc')
      assert.deepEqual(workflows.director?.stages[0]?.on, [
        { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
        { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
      ])
      assert.equal(workflows.director?.stages[0]?.xcode, '>=27.0 <27.3')
      assert.equal(workflows.cameraman?.parallel, true)
      assert.equal(workflows.cameraman?.ios?.apple?.app, cameraApp)
      assert.deepEqual(workflows.cameraman?.ios?.on, [
        { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
        { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
      ])
      assert.equal(workflows.cameraman?.ios?.tools?.xcode, '>=27.0 <27.3')
      // Only the sign stage gets the release key, and only it publishes.
      assert.deepEqual(workflows.cameraman?.android, [
        {
          name: 'compile',
          on: [
            { type: 'on-prem', os: 'linux', arch: 'x64', labels: ['builder'] },
            {
              type: 'on-prem',
              os: 'linux',
              arch: 'arm64',
              labels: ['builder']
            },
            {
              type: 'on-prem',
              os: 'macos',
              arch: 'arm64',
              labels: ['builder']
            },
            { type: 'cloud', os: 'linux', arch: 'x64', labels: ['builder'] },
            { type: 'cloud', os: 'linux', arch: 'arm64', labels: ['builder'] },
            { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
          ],
          publishes: undefined,
          secrets: [SENTRY_TOKEN_SECRET, SENTRY_ANDROID_SECRET]
        },
        {
          name: 'sign',
          on: {
            type: 'on-prem',
            os: 'macos',
            arch: 'arm64',
            labels: ['android-signing']
          },
          publishes: [cameraApp],
          secrets: [RELEASE_KEYSTORE_SECRET, RELEASE_PASSWORD_SECRET]
        }
      ])
      assert.deepEqual(workflows.distributor?.stages[0]?.on, [
        { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
        { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
      ])
      assert.equal(workflows.distributor?.stages[0]?.xcode, '26.6')
      assert.equal(workflows.distributor?.stages[0]?.apple?.platform, 'macos')
      assert.equal(
        workflows.distributor?.stages[0]?.apple?.distribution,
        'development'
      )
      assert.equal(
        workflows.distributor?.stages[0]?.apple?.app,
        branch === 'master' ? DISTRIBUTOR_APP : DISTRIBUTOR_DEVELOP_APP
      )
    })
  }

  /**
   * How the fake Cameraman compile behaves: the mapping R8 writes (null for
   * none), what the registry serves for sentry-cli and what the lockfile pins,
   * and how the upload ends.
   */
  interface AndroidFake {
    mapping?: string | null
    /** The Sentry token secret's value, `sentry-token` unless a case says otherwise. */
    token?: string
    /** The SENTRY_ANDROID secret's value. */
    sentry?: string
    served?: Buffer
    status?: number
    lock?: unknown
    upload?: { code: number; stdout: string; stderr: string }
  }
  function stage(
    branch: string,
    archive: { ipa?: string; app?: string } | null,
    android: AndroidFake = {}
  ): {
    ctx: Stage
    commands: string[]
    box: {
      published?: unknown
      gradleEnv?: Record<string, string>
      xcargs?: string[]
      stashed?: string
      unstashed?: string
      signingEnv?: Record<string, string>
      uuidAtBuild?: string
      uploadEnv?: Record<string, string>
      fetched: string[]
      warnings: string[]
    }
    saved: string[]
  } {
    dir = mkdtempSync(path.join(tmpdir(), 'field-stage-'))
    stageDirs.push(dir)
    for (const appDir of [
      'mobile/apps/tsDirector/App',
      'mobile/apps/tsCameraman/App',
      'mobile/apps/tsCameramanAndroid/app/src/main/res/values',
      'mobile/apps/tsDistributor'
    ])
      mkdirSync(path.join(dir, appDir), { recursive: true })
    writeFileSync(
      path.join(dir, 'mobile/apps/tsDirector/project.yml'),
      'PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.director\nPRODUCT_NAME: TS Director\nPRODUCT_BUNDLE_IDENTIFIER: app.teamstation.director.unittests\n'
    )
    writeFileSync(
      path.join(dir, 'mobile/apps/tsDirector/App/Info.plist'),
      '<key>CFBundleDisplayName</key>\n  <string>TS Director</string>\n' +
        '<string>app.teamstation.director.control</string>\n<string>tsdirector</string>\n'
    )
    writeFileSync(
      path.join(dir, 'mobile/apps/tsCameraman/project.yml'),
      'PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.cameraman\nPRODUCT_NAME: TS Cameraman\nPRODUCT_BUNDLE_IDENTIFIER: app.teamstation.cameraman.unittests\n'
    )
    writeFileSync(
      path.join(dir, 'mobile/apps/tsCameraman/App/Info.plist'),
      '<key>CFBundleDisplayName</key>\n  <string>TS Cameraman</string>\n' +
        '<string>app.teamstation.cameraman.control</string>\n<string>tscameraman</string>\n'
    )
    writeFileSync(
      path.join(
        dir,
        'mobile/apps/tsCameramanAndroid/app/src/main/AndroidManifest.xml'
      ),
      '<data android:scheme="tscameraman" />\n'
    )
    writeFileSync(
      path.join(dir, 'mobile/apps/tsDistributor/project.yml'),
      'PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.distributor\nPRODUCT_NAME: TS Distributor\nINFOPLIST_KEY_CFBundleDisplayName: TS Distributor\n'
    )
    writeFileSync(
      path.join(dir, 'mobile/apps/tsCameramanAndroid/app/build.gradle.kts'),
      'namespace = "app.teamstation.cameraman"\napplicationId = "app.teamstation.cameraman"\n'
    )
    writeFileSync(
      path.join(
        dir,
        'mobile/apps/tsCameramanAndroid/app/src/main/res/values/strings.xml'
      ),
      '<string name="app_name">TS Cameraman</string>\n'
    )
    // The lockfile pins the tarball the registry serves, unless a case says otherwise.
    const tarball = Buffer.from('fake sentry-cli tarball')
    writeFileSync(
      path.join(dir, 'package-lock.json'),
      JSON.stringify(
        android.lock ?? {
          packages: {
            [SENTRY_CLI_PACKAGE]: {
              version: '3.8.0',
              resolved: SENTRY_CLI_URL,
              integrity: integrityOf(tarball)
            }
          }
        }
      )
    )
    const commands: string[] = []
    const saved: string[] = []
    const box: {
      published?: unknown
      gradleEnv?: Record<string, string>
      xcargs?: string[]
      stashed?: string
      unstashed?: string
      signingEnv?: Record<string, string>
      uuidAtBuild?: string
      uploadEnv?: Record<string, string>
      fetched: string[]
      warnings: string[]
    } = { fetched: [], warnings: [] }
    globalThis.fetch = async (input: string | URL | Request) => {
      box.fetched.push(input instanceof Request ? input.url : input.toString())
      return new Response(new Uint8Array(android.served ?? tarball), {
        status: android.status ?? 200
      })
    }
    const ctx = {
      workspace: dir,
      run: { branch, commit: 'a'.repeat(40) },
      async sh(command: string, options?: { env?: Record<string, string> }) {
        commands.push(command)
        if (options?.env?.MASON_BUILD_NUMBER != null) {
          box.gradleEnv = options.env
          box.uuidAtBuild = readFileSync(
            path.join(
              options.env.TS_SENTRY_DEBUG_META_DIR ?? '',
              'sentry-debug-meta.properties'
            ),
            'utf8'
          )
          if (android.mapping !== null) {
            const mapping = path.join(dir, CAMERAMAN_MAPPING)
            mkdirSync(path.dirname(mapping), { recursive: true })
            writeFileSync(mapping, android.mapping ?? 'a.b -> Example:\n')
          }
        }
        if (options?.env?.TS_KEYSTORE != null) box.signingEnv = options.env
        // What tar unpacks: the binary the next compile can reuse.
        if (command.startsWith('tar ')) {
          const cli = path.join(dir, SENTRY_CLI)
          mkdirSync(path.dirname(cli), { recursive: true })
          writeFileSync(cli, '')
        }
        if (command.includes(' upload-proguard ')) {
          box.uploadEnv = options?.env
          return android.upload ?? { code: 0, stdout: '', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      },
      secret(name: string) {
        if (name === SENTRY_TOKEN_SECRET) return android.token ?? 'sentry-token'
        if (name === SENTRY_ANDROID_SECRET)
          return android.sentry ?? JSON.stringify(SENTRY_ANDROID)
        assert.equal(name, RELEASE_PASSWORD_SECRET)
        return 'store-password'
      },
      log: {
        info() {},
        warn(message: string) {
          box.warnings.push(message)
        }
      },
      secretFile(name: string) {
        assert.equal(name, RELEASE_KEYSTORE_SECRET)
        return '/private/secret-1'
      },
      getBuildNumber(app: string) {
        assert.ok(
          [
            DIRECTOR_APP,
            DIRECTOR_DEVELOP_APP,
            CAMERAMAN_APP,
            CAMERAMAN_DEVELOP_APP,
            DISTRIBUTOR_APP,
            DISTRIBUTOR_DEVELOP_APP
          ].includes(app)
        )
        return '26110801'
      },
      artifacts: {
        async save(name: string) {
          saved.push(name)
        }
      },
      async publish(options: unknown) {
        box.published = options
      },
      async stash(name: string, paths: string | string[]) {
        box.stashed = `${name} ${([] as string[]).concat(paths).join(',')}`
      },
      async unstash(name: string) {
        box.unstashed = name
      },
      apple: {
        async archive(options?: { xcargs?: string[] }) {
          box.xcargs = options?.xcargs
          if (archive == null)
            return { archive: 'none.xcarchive', dsyms: 'none' }
          return { archive: 'app.xcarchive', dsyms: 'app.dSYM', ...archive }
        }
      },
      fs: {
        async glob() {
          return archive?.ipa == null
            ? []
            : [
                'mobile/apps/tsCameramanAndroid/app/build/outputs/apk/release/app.apk'
              ]
        }
      }
    }
    return { ctx: ctx as unknown as Stage, commands, box, saved }
  }

  it('archives Director for production when the run is master', async function () {
    const run = stage('master', { ipa: 'Director.ipa' })
    await archiveDirector(run.ctx)
    assert.ok(
      run.commands.some(command =>
        command.includes('"$PWD/mobile/apps/tsDirector/scripts/bootstrap.sh"')
      )
    )
    assert.equal(
      JSON.parse(
        readFileSync(
          path.join(dir, 'mobile/apps/tsDirector/clientConfig.json'),
          'utf8'
        )
      ).appOrigin,
      'https://director.teamstation.app'
    )
    // Links open the field app from its own host; it still signs in to production.
    assert.ok(
      run.box.xcargs?.includes('TS_PRIMARY_HOST=app.teamstation.app') === true
    )
    assert.deepEqual(run.box.published, {
      app: DIRECTOR_APP,
      platform: 'ios',
      path: 'Director.ipa',
      version: '1.0',
      buildNumber: '26110801'
    })
    assert.deepEqual(run.saved, ['director-ipa', 'director-dsym'])
    const project = readFileSync(
      path.join(dir, 'mobile/apps/tsDirector/project.yml'),
      'utf8'
    )
    assert.ok(
      project.includes('PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.director\n')
    )
    assert.ok(project.includes('PRODUCT_NAME: TS Director\n'))
    assert.ok(
      !run.box.xcargs?.some(arg => arg.startsWith('PRODUCT_BUNDLE_IDENTIFIER='))
    )
    assert.deepEqual(
      run.box.xcargs,
      fieldLinkSettings('mobile/apps/tsDirector', 'master')
    )
    assert.ok(
      run.commands.includes(
        'node scripts/clientConfig.mjs mobile/apps/tsDirector --entitlements App/Director.entitlements'
      )
    )
  })

  it('installs a develop Director beside the master app', async function () {
    const run = stage('develop', { ipa: 'Director.ipa' })
    await archiveDirector(run.ctx)
    await archiveDirector(run.ctx)
    // Ordinary web links: no link host lists the develop id.
    assert.equal(
      JSON.parse(
        readFileSync(
          path.join(dir, 'mobile/apps/tsDirector/clientConfig.json'),
          'utf8'
        )
      ).appOrigin,
      undefined
    )
    assert.ok(
      run.box.xcargs?.includes('TS_PRIMARY_HOST=develop.teamstation.app') ===
        true
    )
    const project = readFileSync(
      path.join(dir, 'mobile/apps/tsDirector/project.yml'),
      'utf8'
    )
    assert.ok(
      project.includes(`PRODUCT_BUNDLE_IDENTIFIER: ${DIRECTOR_DEVELOP_APP}\n`)
    )
    assert.ok(
      project.includes(
        'PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.director.unittests\n'
      )
    )
    assert.ok(project.includes('PRODUCT_NAME: TS Director\n'))
    assert.equal(
      readFileSync(
        path.join(dir, 'mobile/apps/tsDirector/App/Info.plist'),
        'utf8'
      ),
      `<key>CFBundleDisplayName</key>\n  <string>${DIRECTOR_DEVELOP_NAME}</string>\n` +
        `<string>${DIRECTOR_DEVELOP_APP}.control</string>\n<string>tsdirector-develop</string>\n`
    )
    // Command-line settings reach every target, Swift packages included; project.yml names the app.
    assert.ok(
      !run.box.xcargs?.some(arg =>
        /^PRODUCT_(BUNDLE_IDENTIFIER|NAME)=/.test(arg)
      )
    )
    assert.equal(
      (run.box.published as { app: string }).app,
      DIRECTOR_DEVELOP_APP
    )
  })

  it('installs a branch Director beside the master app', async function () {
    assert.equal(
      fieldAppId(DIRECTOR_APP, DIRECTOR_DEVELOP_APP, 'paul/masonAppBuilds'),
      DIRECTOR_DEVELOP_APP
    )
    assert.equal(
      fieldAppId(DIRECTOR_APP, DIRECTOR_DEVELOP_APP, 'master'),
      DIRECTOR_APP
    )
    assert.equal(
      fieldAppId(CAMERAMAN_APP, CAMERAMAN_DEVELOP_APP, undefined),
      CAMERAMAN_APP
    )
    const run = stage('paul/masonAppBuilds', { ipa: 'Director.ipa' })
    await archiveDirector(run.ctx)
    assert.equal(
      (run.box.published as { app: string }).app,
      DIRECTOR_DEVELOP_APP
    )
  })

  it('refuses a Director archive that exported no IPA', async function () {
    const run = stage('develop', null)
    await assert.rejects(archiveDirector(run.ctx), /No IPA was exported/)
  })

  it('archives Cameraman and compiles its Android release against develop', async function () {
    const ios = stage('develop', { ipa: 'Cameraman.ipa' })
    await archiveCameraman(ios.ctx)
    assert.deepEqual(ios.saved, ['cameraman-ipa', 'cameraman-dsym'])
    assert.equal(
      (ios.box.published as { platform: string; app: string }).app,
      CAMERAMAN_DEVELOP_APP
    )
    const plist = readFileSync(
      path.join(dir, 'mobile/apps/tsCameraman/App/Info.plist'),
      'utf8'
    )
    assert.equal(
      plist,
      `<key>CFBundleDisplayName</key>\n  <string>${CAMERAMAN_DEVELOP_NAME}</string>\n` +
        `<string>${CAMERAMAN_DEVELOP_APP}.control</string>\n<string>tscameraman-develop</string>\n`
    )
    const android = stage('develop', { ipa: 'ignored' })
    await compileCameraman(android.ctx)
    assert.equal(
      android.box.gradleEnv?.TS_PRIMARY_HOST,
      'develop.teamstation.app'
    )
    assert.equal(android.box.gradleEnv?.MASON_APP_VERSION, '1.0')
    assert.equal(
      readFileSync(
        path.join(dir, 'mobile/apps/tsCameramanAndroid/app/build.gradle.kts'),
        'utf8'
      ),
      `namespace = "app.teamstation.cameraman"\napplicationId = "${CAMERAMAN_DEVELOP_APP}"\n`
    )
    // Each segment of an Android package name starts with a letter and is letters, digits or _.
    assert.match(
      CAMERAMAN_DEVELOP_APP,
      /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/
    )
    assert.equal(
      readFileSync(
        path.join(
          dir,
          'mobile/apps/tsCameramanAndroid/app/src/main/res/values/strings.xml'
        ),
        'utf8'
      ),
      `<string name="app_name">${CAMERAMAN_DEVELOP_NAME}</string>\n`
    )
    assert.equal(
      readFileSync(
        path.join(
          dir,
          'mobile/apps/tsCameramanAndroid/app/src/main/AndroidManifest.xml'
        ),
        'utf8'
      ),
      '<data android:scheme="tscameraman-develop" />\n'
    )
    // The compile node signs with a keystore of its own; the sign stage publishes.
    assert.equal(android.box.published, undefined)
    assert.equal(
      android.box.stashed,
      `cameraman-release mobile/apps/tsCameramanAndroid/app/build/outputs/apk/release/*.apk,${CAMERAMAN_MAPPING}`
    )
    await signCameraman(android.ctx)
    assert.equal(android.box.unstashed, 'cameraman-release')
    assert.ok(
      android.commands.includes(
        signApkScript(
          'mobile/apps/tsCameramanAndroid/app/build/outputs/apk/release'
        )
      )
    )
    assert.deepEqual(android.box.signingEnv, {
      TS_KEYSTORE: '/private/secret-1',
      TS_STORE_PASSWORD: 'store-password'
    })
    assert.deepEqual(android.box.published, {
      app: CAMERAMAN_DEVELOP_APP,
      platform: 'android',
      path: 'mobile/apps/tsCameramanAndroid/app/build/outputs/apk/release/app.apk',
      version: '1.0',
      buildNumber: '26110801'
    })
    assert.deepEqual(android.saved, ['cameraman-apk', 'cameraman-mapping'])
  })

  it("Cameraman uploads to the secret's project with a checked sentry-cli", async function () {
    const run = stage('develop', { ipa: 'ignored' })
    await compileCameraman(run.ctx)
    const uuid = /^io\.sentry\.ProguardUuids=([0-9a-f-]{36})\n$/.exec(
      run.box.uuidAtBuild ?? ''
    )?.[1]
    assert.match(
      uuid ?? '',
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )
    // The UUID is packed from a directory outside the source tree, which
    // only a build given TS_SENTRY_DEBUG_META_DIR reads.
    assert.equal(
      run.box.gradleEnv?.TS_SENTRY_DEBUG_META_DIR,
      path.join(dir, CAMERAMAN_DEBUG_META)
    )
    assert.equal(
      existsSync(
        path.join(dir, 'mobile/apps/tsCameramanAndroid/app/src/main/assets')
      ),
      false
    )
    // The tarball the lockfile pins, checked, unpacked into the workspace.
    assert.deepEqual(run.box.fetched, [SENTRY_CLI_URL])
    assert.equal(
      readFileSync(
        path.join(dir, '.mason-tools/sentry-cli/sentry-cli.tgz'),
        'utf8'
      ),
      'fake sentry-cli tarball'
    )
    const unpack = run.commands.findIndex(line => line.startsWith('tar '))
    assert.equal(
      run.commands[unpack],
      `tar -xzf .mason-tools/sentry-cli/sentry-cli.tgz -C .mason-tools/sentry-cli package/bin/sentry-cli && chmod +x ${SENTRY_CLI}`
    )
    assert.equal(
      run.commands[unpack + 1],
      `${SENTRY_CLI} upload-proguard --uuid ${uuid} .mason-tools/sentry-mapping/mobile/apps/tsCameramanAndroid/app/mapping.txt`
    )
    assert.deepEqual(run.box.uploadEnv, {
      SENTRY_URL: 'https://sentry.example.test',
      SENTRY_ORG: 'example-org',
      SENTRY_PROJECT: 'example-cameraman',
      SENTRY_AUTH_TOKEN: 'sentry-token'
    })
    assert.deepEqual(run.box.warnings, [])

    // The next compile reuses the binary it checked while the lockfile pins
    // the same integrity, and fetches again once the pin moves.
    await compileCameraman(run.ctx)
    assert.deepEqual(run.box.fetched, [SENTRY_CLI_URL])
    assert.equal(run.commands.filter(line => line.startsWith('tar ')).length, 1)
    assert.equal(
      run.commands.filter(line => line.includes(' upload-proguard ')).length,
      2
    )
    const lockFile = path.join(dir, 'package-lock.json')
    writeFileSync(
      lockFile,
      readFileSync(lockFile, 'utf8').replace(
        /"integrity":"[^"]*"/,
        '"integrity":"sha512-moved"'
      )
    )
    await compileCameraman(run.ctx)
    assert.deepEqual(run.box.fetched, [SENTRY_CLI_URL, SENTRY_CLI_URL])

    // With no token, nothing is fetched and the build goes on.
    const tokenless = stage('develop', { ipa: 'ignored' }, { token: '' })
    await compileCameraman(tokenless.ctx)
    assert.deepEqual(tokenless.box.fetched, [])
    assert.deepEqual(tokenless.box.warnings, [
      `!! ProGuard mapping not uploaded to Sentry: the ${SENTRY_TOKEN_SECRET} secret is empty`
    ])
    assert.match(tokenless.box.stashed ?? '', /mapping\.txt$/)

    // A tarball that does not match the lockfile never runs, and the build goes on.
    const tampered = stage(
      'develop',
      { ipa: 'ignored' },
      {
        served: Buffer.from('another tarball')
      }
    )
    await compileCameraman(tampered.ctx)
    assert.equal(
      tampered.commands.some(line => line.includes('upload-proguard')),
      false
    )
    assert.equal(
      tampered.commands.some(line => line.startsWith('tar ')),
      false
    )
    assert.deepEqual(tampered.box.warnings, [
      `!! ProGuard mapping not uploaded to Sentry: ${SENTRY_CLI_URL} does not match package-lock.json's integrity`
    ])
    assert.match(tampered.box.stashed ?? '', /mapping\.txt$/)

    // A registry that refuses, or a lockfile with no sentry-cli for this machine, warns the same way.
    const refused = stage('develop', { ipa: 'ignored' }, { status: 503 })
    await compileCameraman(refused.ctx)
    assert.deepEqual(refused.box.warnings, [
      `!! ProGuard mapping not uploaded to Sentry: ${SENTRY_CLI_URL} answered HTTP 503`
    ])
    const unpinned = stage(
      'develop',
      { ipa: 'ignored' },
      {
        lock: { packages: {} }
      }
    )
    await compileCameraman(unpinned.ctx)
    assert.deepEqual(unpinned.box.fetched, [])
    assert.deepEqual(unpinned.box.warnings, [
      `!! ProGuard mapping not uploaded to Sentry: package-lock.json pins no checked ${SENTRY_CLI_PACKAGE}`
    ])
  })

  it('checks the Cameraman build made an R8 mapping', async function () {
    for (const mapping of [null, '']) {
      const run = stage('master', { ipa: 'ignored' }, { mapping })
      await assert.rejects(
        compileCameraman(run.ctx),
        /The release build produced no R8 mapping: is minify off\?/
      )
      assert.equal(run.box.stashed, undefined)
    }
  })

  for (const branch of ['master', 'develop']) {
    it(`Cameraman carries the crash DSN and no log DSN on ${branch}`, async function () {
      const run = stage(branch, { ipa: 'ignored' })
      await compileCameraman(run.ctx)
      assert.equal(
        run.box.gradleEnv?.TS_SENTRY_CRASH_DSN,
        SENTRY_ANDROID.apps['app.teamstation.cameraman'].dsn
      )
      assert.equal('TS_SENTRY_DSN' in (run.box.gradleEnv ?? {}), false)
    })
  }

  it('refuses a SENTRY_ANDROID secret that names no Cameraman project, without its value', async function () {
    for (const sentry of [
      'not json',
      JSON.stringify({ ...SENTRY_ANDROID, url: 'http://sentry.example.test' }),
      JSON.stringify({ ...SENTRY_ANDROID, org: 'Bad Org' }),
      JSON.stringify({ ...SENTRY_ANDROID, apps: {} }),
      JSON.stringify({
        ...SENTRY_ANDROID,
        apps: {
          [CAMERAMAN_APP]: {
            dsn: 'https://k@sentry.example.test/6',
            project: ''
          }
        }
      }),
      // The apps start nothing on a DSN without a key and a numeric project
      // path, so Mason refuses one rather than ship a build that reports nothing.
      ...[
        'https://sentry.example.test/6',
        'https://k@sentry.example.test/sentry/6',
        'https://k@sentry.example.test/6/',
        'https://k:secret@sentry.example.test/6',
        'https://k@sentry.example.test/6?x=1'
      ].map(dsn =>
        JSON.stringify({
          ...SENTRY_ANDROID,
          apps: { [CAMERAMAN_APP]: { dsn, project: 'rejected-dsn' } }
        })
      )
    ]) {
      const run = stage('master', { ipa: 'ignored' }, { sentry })
      await assert.rejects(compileCameraman(run.ctx), (error: Error) => {
        assert.match(error.message, /^The SENTRY_ANDROID secret /)
        assert.equal(error.message.includes('sentry.example.test'), false)
        if (sentry.includes('"rejected-dsn"'))
          assert.equal(
            error.message,
            `The SENTRY_ANDROID secret has no dsn for ${CAMERAMAN_APP} with a public key and a numeric project path`
          )
        return true
      })
      assert.equal(run.box.gradleEnv, undefined)
    }
  })

  it('Cameraman saves its mapping', async function () {
    const run = stage('master', { ipa: 'ignored' })
    await compileCameraman(run.ctx)
    await signCameraman(run.ctx)
    assert.deepEqual(run.saved, ['cameraman-apk', 'cameraman-mapping'])
  })

  it('fetches the sentry-cli built for the machine the stage runs on', function () {
    assert.equal(
      sentryCliPackage('darwin', 'arm64'),
      'node_modules/@sentry/cli-darwin'
    )
    assert.equal(
      sentryCliPackage('linux', 'x64'),
      'node_modules/@sentry/cli-linux-x64'
    )
    assert.equal(
      sentryCliPackage('linux', 'arm64'),
      'node_modules/@sentry/cli-linux-arm64'
    )
    assert.throws(() => sentryCliPackage('win32', 'x64'), /win32 x64/)
    assert.throws(() => sentryCliPackage('linux', 'ia32'), /linux ia32/)
  })

  it('refuses to publish a Cameraman APK that was not signed', async function () {
    const run = stage('master', null)
    await assert.rejects(
      signCameraman(run.ctx),
      /No Cameraman release APK was signed/
    )
    assert.equal(run.box.published, undefined)
  })

  it('refuses a Cameraman compile that produced no APK', async function () {
    const run = stage('master', null)
    await assert.rejects(
      compileCameraman(run.ctx),
      /No Cameraman release APK was built/
    )
  })

  it('packs the Distributor app as a disk image and publishes it for macOS', async function () {
    const run = stage('master', { app: 'TS Distributor.app' })
    await archiveDistributor(run.ctx)
    assert.ok(
      run.commands.some(command => command.startsWith('xcodegen generate'))
    )
    assert.ok(
      run.commands.some(command =>
        command.startsWith(
          'hdiutil create -volname "TS Distributor" -srcfolder distributor-image -ov -format UDZO distributor.dmg'
        )
      )
    )
    assert.deepEqual(run.box.published, {
      app: DISTRIBUTOR_APP,
      platform: 'macos',
      path: 'distributor.dmg',
      version: '1.0',
      buildNumber: '26110801'
    })
    assert.deepEqual(run.saved, ['distributor-app', 'distributor-dsym'])
    // The image holds the app, an Applications link and the Read Me, as package.sh's does.
    assert.ok(
      run.commands.includes(
        'rm -rf distributor-image && mkdir distributor-image && ditto "TS Distributor.app" "distributor-image/TS Distributor.app" && ln -s /Applications distributor-image/Applications'
      )
    )
    const readMe = readFileSync(
      path.join(dir, 'distributor-image', 'Read Me.txt'),
      'utf8'
    )
    assert.ok(readMe.startsWith('TS Distributor, build 26110801'))
    assert.ok(readMe.includes('click Open Anyway'))
    assert.ok(readMe.includes('"/Applications/TS Distributor.app"'))
    assert.equal(
      readFileSync(
        path.join(dir, 'mobile/apps/tsDistributor/project.yml'),
        'utf8'
      ),
      'PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.distributor\nPRODUCT_NAME: TS Distributor\nINFOPLIST_KEY_CFBundleDisplayName: TS Distributor\n'
    )
  })

  it('installs a develop Distributor beside the master app', async function () {
    const run = stage('develop', { app: `${DISTRIBUTOR_DEVELOP_NAME}.app` })
    await archiveDistributor(run.ctx)
    await archiveDistributor(run.ctx)
    assert.equal(
      readFileSync(
        path.join(dir, 'mobile/apps/tsDistributor/project.yml'),
        'utf8'
      ),
      `PRODUCT_BUNDLE_IDENTIFIER: ${DISTRIBUTOR_DEVELOP_APP}\nPRODUCT_NAME: ${DISTRIBUTOR_DEVELOP_NAME}\nINFOPLIST_KEY_CFBundleDisplayName: ${DISTRIBUTOR_DEVELOP_NAME}\n`
    )
    assert.ok(
      run.commands.some(command =>
        command.startsWith(
          `hdiutil create -volname "${DISTRIBUTOR_DEVELOP_NAME}" `
        )
      )
    )
    assert.equal(
      (run.box.published as { app: string }).app,
      DISTRIBUTOR_DEVELOP_APP
    )
  })

  it('refuses a Distributor archive that exported no app', async function () {
    const run = stage('develop', null)
    await assert.rejects(archiveDistributor(run.ctx), /No app was exported/)
  })
})
