// Cloud phones (AWS Device Farm, through the Mason node that holds the
// credentials, with the Mason client's
// `lease({ select: { location: 'cloud' } })`) for a role no free device meets,
// on a run or sweep given `--allow-cloud` (the setting `allowCloud`): `true`
// takes a cloud phone only once no free physical device and no allowed
// simulator meets the role, before the wait; `"only"` takes cloud phones
// only, never a physical device or a simulator: a role no cloud phone can
// take blocks. A cloud phone is real, so it meets the role's class, but it
// lacks what Device Farm's managed Appium refuses or a host-side capture
// needs, and a scenario that needs any of it never goes there:
//
//  - declared features: camera, microphone, push, keyboard-hardware,
//    bench-webcam, webcam, stopwatch and apple-music (the media,
//    notifications, keyboard, place on our bench and signed-in account a
//    phone in a farm does not have), and those Mason serves only on our own
//    devices: network-shaping, appearance, tv-picture and memory-profiling;
//    gpu is a real phone's, so it may go;
//  - a class Device Farm offers no model of here: tablets and TVs;
//  - a step the spec's source, or a rig it imports, calls (a call form,
//    never a word in a comment, a string or a field's name): screen
//    recordings and streams, addMedia, traffic shaping and network
//    conditions, permissions, airplane and dark mode, biometrics, an app
//    uninstall, notifications, the keychain, clearState. TeamStation's
//    needs vocabulary declares none of these, so the source is read: the
//    spec file and every relative import outside e2e/core (the harness's
//    own library, which defines them all), the whole file, not one
//    scenario. A source that cannot be read keeps the role off the cloud.
//
// What a cloud phone may cost is Mason's: its one cloud budget refuses a
// lease past it, and the runner keeps no ledger or minutes gate of its own.
// The lease takes a short idle release, and the run releases it as soon as
// its scenario ends, logging the device minutes the release reports.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

import { needOf, platformOf } from './capabilities.mjs'
import { leasedElsewhere, renewEvery } from './mesh.mjs'

/**
 * The model a cloud lease asks for, by class: an ios-phone is an iPhone, never
 * whatever iOS device the farm has free (an iPad came for one, 2026-12-01).
 */
export const cloudModelOf = deviceClass =>
  deviceClass === 'ios-phone' ? { name: 'iPhone' } : {}

/** A cloud phone is released after this long without a request. */
export const CLOUD_IDLE_RELEASE_SEC = 300

/** Device Farm's session is at most 150 minutes. */
export const CLOUD_MAX_TTL_SEC = 150 * 60

/** The classes a cloud lease can be asked for. */
export const CLOUD_CLASSES = ['android-phone', 'ios-phone']

/** Declared features a cloud phone does not meet. */
export const CLOUD_LACKS_FEATURES = [
  'camera',
  'microphone',
  'push',
  'keyboard-hardware',
  'bench-webcam',
  'webcam',
  'stopwatch',
  'apple-music',
  'network-shaping',
  'appearance',
  'tv-picture',
  'memory-profiling'
]

/**
 * Steps a cloud phone refuses, by the call forms a spec or rig makes them
 * with: a call (`m.clearState(`, `.setPermissions(`, `startRecording(`), or
 * the launch option that makes one (`launchApp({ clearState: true })`, a
 * permission map such as `launchApp({ permissions: { all: 'unset' } })`).
 * A word in a comment, a string or a field's name or type
 * (`permissions: string[]`, `permissions: { type: 'array' }`) is no call. A third entry
 * limits one to that platform.
 */
export const CLOUD_LACKS_STEPS = [
  [
    'screen recording',
    /\b(startRecording|stopRecording|recordScreen|recordMeasured)\s*\(/
  ],
  [
    'screen stream',
    /\b(startStream|openStream|streamScreen)\s*\(|\.stream\s*\(/
  ],
  ['addMedia', /\baddMedia\s*\(/],
  [
    'traffic shaping',
    /\b(setTrafficShape|resetTrafficShape|setNetworkConditions)\s*\(/
  ],
  [
    'setPermissions',
    /\bsetPermissions\s*\(|\bpermissions\s*:\s*\{\s*(all|location|camera|contacts|phone|microphone|bluetooth|storage|notifications|medialibrary|calendar|sms)\s*:/,
    'ios'
  ],
  ['airplane mode', /\b(setAirplaneMode|toggleAirplaneMode)\s*\(/],
  ['dark mode', /\b(setDarkMode|setDeviceEmulation)\s*\(/],
  ['biometrics', /\b\w*[Bb]iometric\w*\s*\(/],
  ['an app uninstall', /\buninstallApp\s*\(/],
  ['notifications', /\bopenNotifications\s*\(/],
  ['the keychain', /\bclearKeychain\s*\(/],
  ['clearState', /\bclearState\s*\(|\bclearState\s*:\s*true\b/]
]

/** The characters after which a `/` starts a regular expression, not a division. */
const BEFORE_REGEX = /[(,=:[!&|?{};+\-*%<>~^]/

/**
 * The source's code alone: comments removed, and the text of strings,
 * template literals (not their `${…}` expressions) and regular expressions
 * blanked, line breaks kept. What is left is what the file calls.
 */
export function codeOf(text) {
  let out = ''
  let i = 0
  // Each open template literal's `${` depth: a `}` at depth 0 goes back into the template.
  const templates = []
  let last = ''
  const blank = char => (char === '\n' ? '\n' : ' ')
  const quoted = quote => {
    out += quote
    i++
    while (i < text.length && text[i] !== quote && text[i] !== '\n') {
      if (text[i] === '\\') {
        out += ' '
        i++
      }
      if (i < text.length) out += blank(text[i++])
    }
    if (i < text.length && text[i] === quote) out += text[i++]
    last = quote
  }
  // Inside a template literal, up to its end or a `${`.
  const template = () => {
    while (i < text.length) {
      const char = text[i]
      if (char === '\\') {
        out += '  '
        i += 2
      } else if (char === '`') {
        out += '`'
        i++
        last = '`'
        return
      } else if (char === '$' && text[i + 1] === '{') {
        out += '${'
        i += 2
        templates.push(0)
        last = '{'
        return
      } else {
        out += blank(char)
        i++
      }
    }
  }
  while (i < text.length) {
    const char = text[i]
    const next = text[i + 1]
    if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end === -1 ? text.length : end + 2
      out += text.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop
    } else if (char === "'" || char === '"') {
      quoted(char)
    } else if (char === '`') {
      out += '`'
      i++
      template()
    } else if (
      char === '/' &&
      (last === '' ||
        BEFORE_REGEX.test(last) ||
        /\b(return|typeof|case|in|of|await|yield)\s*$/.test(out))
    ) {
      // A regular expression literal: its text is no call.
      out += '/'
      i++
      let inClass = false
      while (
        i < text.length &&
        text[i] !== '\n' &&
        (inClass || text[i] !== '/')
      ) {
        if (text[i] === '\\') {
          out += ' '
          i++
        } else if (text[i] === '[') inClass = true
        else if (text[i] === ']') inClass = false
        if (i < text.length) out += blank(text[i++])
      }
      if (i < text.length && text[i] === '/') out += text[i++]
      last = '/'
    } else if (char === '{' && templates.length > 0) {
      templates[templates.length - 1]++
      out += char
      i++
      last = char
    } else if (char === '}' && templates.length > 0 && templates.at(-1) === 0) {
      templates.pop()
      out += char
      i++
      template()
    } else {
      if (char === '}' && templates.length > 0)
        templates[templates.length - 1]--
      out += char
      i++
      if (!/\s/.test(char)) last = char
    }
  }
  return out
}

const IMPORT =
  /\b(?:import|export)\b[^'"`]*?\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]|\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|\bimport\s*['"](\.{1,2}\/[^'"]+)['"]/g

/** The file an import names, as TypeScript resolves it, or undefined. */
function resolveImport(from, spec, exists) {
  const base = resolve(dirname(from), spec)
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    `${base}.js`,
    join(base, 'index.ts')
  ]) {
    if (exists(candidate) && /\.(ts|tsx|mjs|js)$/.test(candidate))
      return candidate
  }
  return undefined
}

/**
 * Whether the code makes a call the pattern matches. A name followed by its
 * parameters and then a type or a body (`addMedia(args: Args): Promise<…>`,
 * `function recordScreen(device) {`) is a definition, never a call; a
 * member call (`.addMedia(`) is always one.
 */
export function callsIn(code, pattern) {
  for (const match of code.matchAll(
    new RegExp(
      pattern.source,
      pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    )
  )) {
    const text = match[0]
    if (!text.endsWith('(')) return true
    const before = code.slice(0, match.index).trimEnd()
    if (text.startsWith('.') || before.endsWith('.') || before.endsWith('?.'))
      return true
    if (/\bfunction\s*\*?$/.test(before)) continue
    let depth = 1
    let at = match.index + text.length
    while (at < code.length && depth > 0) {
      if (code[at] === '(') depth++
      else if (code[at] === ')') depth--
      at++
    }
    const after = code.slice(at).trimStart()
    if (
      (after.startsWith(':') && !before.endsWith('?')) ||
      after.startsWith('{')
    )
      continue
    return true
  }
  return false
}

/**
 * The steps a cloud phone lacks that the spec file or a rig it imports
 * calls: `[{ step, file }]`, none when it calls none. Files under the
 * checkout's e2e/core are not read. With `platform`, a step another
 * platform's cloud phone alone lacks is not counted. Throws when the spec
 * file cannot be read.
 */
export function scanSource(
  file,
  {
    checkout,
    platform,
    read = path => readFileSync(path, 'utf8'),
    exists = existsSync
  } = {}
) {
  const core =
    checkout == null ? undefined : join(resolve(checkout), 'e2e', 'core') + sep
  const seen = new Set()
  const found = []
  const queue = [resolve(file)]
  while (queue.length > 0) {
    const path = queue.shift()
    if (seen.has(path)) continue
    seen.add(path)
    const text = read(path)
    const code = codeOf(text)
    const shown = checkout == null ? path : relative(checkout, path)
    for (const [step, pattern, only] of CLOUD_LACKS_STEPS) {
      if (only != null && platform != null && only !== platform) continue
      if (callsIn(code, pattern) && !found.some(row => row.step === step))
        found.push({ step, file: shown })
    }
    for (const match of text.matchAll(IMPORT)) {
      const target = resolveImport(
        path,
        match[1] ?? match[2] ?? match[3],
        exists
      )
      if (target != null && (core == null || !target.startsWith(core)))
        queue.push(target)
    }
  }
  return found
}

/**
 * Why the role may not go on a cloud phone, or undefined when it may.
 * `steps` is scanSource's answer for the spec, or an Error when it failed.
 */
export function cloudRefusal(needs, steps) {
  const need = needOf(needs)
  if (!CLOUD_CLASSES.includes(need.class))
    return `a cloud phone is an ${CLOUD_CLASSES.join(' or ')}, not an ${need.class}`
  const lacking = need.features.filter(feature =>
    CLOUD_LACKS_FEATURES.includes(feature)
  )
  if (lacking.length > 0)
    return `the role needs ${lacking.join(', ')}, which a cloud phone lacks`
  if (steps instanceof Error)
    return `the spec's source could not be read for the steps a cloud phone lacks: ${steps.message}`
  if (steps.length > 0)
    return `the spec calls ${steps.map(row => `${row.step} (${row.file})`).join(', ')}, which a cloud phone lacks`
  return undefined
}

/** The device minutes a release reports (`{ metered, total, estimated }`), as words. */
export function describeMinutes(minutes) {
  if (
    minutes == null ||
    typeof minutes !== 'object' ||
    !Number.isFinite(Number(minutes.total))
  )
    return 'unknown device minutes'
  return `${minutes.estimated === true ? 'about ' : ''}${minutes.total} device minutes (${minutes.metered ?? 0} metered)`
}

/**
 * Leases a cloud phone for the role through Mason, and answers it like a
 * mesh lease (`{ handle, device, release, cloud }`), its release resolving
 * the device minutes Mason reports. Mason's cloud budget refuses a lease
 * past it (the error goes up as Mason gave it). Answers undefined when Mason
 * has no cloud phone for it now (BUSY, DEVICE_IN_USE, DEVICE_NOT_FOUND).
 */
export async function leaseCloud(
  maestro,
  needs,
  { ttlSec, holder, say = () => {}, role = 'device', timers = globalThis }
) {
  const need = needOf(needs)
  const { platform } = platformOf(need.class)
  const window = Math.min(ttlSec, CLOUD_MAX_TTL_SEC)
  say(
    `${role}: leasing a cloud ${need.class} (window ${window} s, idle release ${CLOUD_IDLE_RELEASE_SEC} s)`
  )
  let handle
  try {
    handle = await maestro.lease({
      select: { location: 'cloud', platform, ...cloudModelOf(need.class) },
      ttlSec: window,
      holder,
      cloud: { idleReleaseSec: CLOUD_IDLE_RELEASE_SEC },
      attach: false
    })
  } catch (error) {
    if (
      leasedElsewhere(error) ||
      ['BUSY', 'DEVICE_NOT_FOUND'].includes(error?.code)
    ) {
      say(
        `${role}: no cloud ${need.class} now (${error.code}: ${error.message})`
      )
      return undefined
    }
    throw error
  }
  const renewal = renewEvery(handle, window, timers)
  const device = {
    id: handle.id,
    platform,
    kind: 'cloud',
    location: 'cloud',
    ...(handle.info ?? {})
  }
  let released
  return {
    handle,
    device,
    cloud: true,
    release: async () => {
      if (released != null) return released
      renewal.stop()
      const answer = await handle.release()
      released = { deviceMinutes: answer?.deviceMinutes }
      say(
        `cloud: released ${device.id}: ${describeMinutes(answer?.deviceMinutes)} (Device Farm bills its cleanup on top, settled once the session completes)`
      )
      return released
    }
  }
}
