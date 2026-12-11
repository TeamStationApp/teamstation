import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'

import coverage from './changed-line-coverage.cjs'

export function tabBarNativeCounts(
  paths,
  archiveFiles,
  read,
  root = process.cwd()
) {
  const available = new Set(
    archiveFiles
      .trim()
      .split('\n')
      .map(path => normalize(path))
  )
  const counts = {}
  for (const path of paths) {
    const absolute = resolve(root, path)
    if (!available.has(absolute))
      throw new Error('No native coverage record for ' + path)
    const lines = coverage.xccovCounts(read(absolute))[absolute]
    if (!lines || Object.keys(lines).length === 0)
      throw new Error('No executable coverage counters for ' + path)
    counts[path] = lines
  }
  return counts
}

export function measureNative(
  base,
  report,
  tests = ['TeamStationTests/TabBarViewTests']
) {
  const simulator = process.env.TS_TAB_IOS
  if (!simulator) throw new Error('Set TS_TAB_IOS to the task simulator UDID')
  const result = join(mkdtempSync(join(report, 'xctest-')), 'result.xcresult')
  execFileSync(
    'xcodebuild',
    [
      'test',
      '-workspace',
      'ios/TeamStation.xcworkspace',
      '-scheme',
      'TeamStation',
      '-configuration',
      'Release',
      '-destination',
      'id=' + simulator,
      '-derivedDataPath',
      process.env.TS_TAB_DERIVED_DATA ?? join(report, 'DerivedData'),
      '-parallel-testing-enabled',
      'NO',
      '-enableCodeCoverage',
      'YES',
      ...tests.map(test => '-only-testing:' + test),
      '-resultBundlePath',
      result,
      '-jobs',
      '4',
      'CODE_SIGNING_ALLOWED=NO',
      'SWIFT_ENABLE_EXPLICIT_MODULES=NO',
      '-quiet'
    ],
    { stdio: 'inherit' }
  )
  const xccov = (...args) =>
    execFileSync('xcrun', ['xccov', 'view', '--archive', ...args, result], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    })
  return tabBarNativeCounts(nativeFiles(base), xccov('--file-list'), path =>
    JSON.parse(xccov('--json', '--file', path))
  )
}

export function nativeFiles(base) {
  const files = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      '--diff-filter=ACMR',
      base,
      '--',
      'ios/TeamStation/*.mm'
    ],
    { encoding: 'utf8' }
  )
    .trim()
    .split('\n')
    .filter(Boolean)
  if (!files.length)
    throw new Error('No changed Objective-C++ files to measure')
  return files
}
