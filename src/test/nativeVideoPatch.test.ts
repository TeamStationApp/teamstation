import { readFileSync } from 'node:fs'
import path from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

const root = path.join(__dirname, '../..')
const LIBRARY = path.join(root, 'node_modules/react-native-video')

/** The library's files by name, in one state of a checkout. */
type Files = ReadonlyMap<string, string>
type Side = 'was' | 'is'

interface Patch {
  name: string
  /** Each file it changes, and what each of its hunks turns into what. */
  files: Array<{ name: string; hunks: Array<Record<Side, string>> }>
}

function readPatch(name: string): Patch {
  const side = (hunk: string, mark: '-' | '+'): string =>
    hunk
      .replace(/\n$/, '')
      .split('\n')
      // An empty line is a line of context whose space was trimmed.
      .filter(
        line => line === '' || line.startsWith(' ') || line.startsWith(mark)
      )
      .map(line => `${line.slice(1)}\n`)
      .join('')
  const files = readFileSync(path.join(root, 'ios', name), 'utf8')
    .split(/^--- a\//m)
    .slice(1)
    .map(section => {
      const [head, ...hunks] = section.split(/^@@ .*\n/m)
      return {
        name: head.split('\n')[0],
        hunks: hunks.map(hunk => ({
          was: side(hunk, '-'),
          is: side(hunk, '+')
        }))
      }
    })
  return { name, files }
}

/** The patches the Podfile applies, in its order. */
const PATCHES = Array.from(
  readFileSync(path.join(root, 'ios/Podfile'), 'utf8').matchAll(
    /'(patches\/react-native-video-[^']+\.patch)'/g
  ),
  ([, name]) => readPatch(name)
)
const [GRID, RETURN] = PATCHES

/** The files with every hunk turned from one side to the other, or null. */
function turned(files: Files, patch: Patch, from: Side): Files | null {
  const to = from === 'was' ? 'is' : 'was'
  const next = new Map(files)
  for (const { name, hunks } of patch.files) {
    let done = ''
    let rest = next.get(name) ?? ''
    for (const hunk of hunks) {
      const at = rest.indexOf(hunk[from])
      if (at < 0) return null
      done += rest.slice(0, at) + hunk[to]
      rest = rest.slice(at + hunk[from].length)
    }
    next.set(name, done + rest)
  }
  return next
}

/** With the patch, which has to have a place for every hunk. */
function withPatch(files: Files, patch: Patch): Files {
  const next = turned(files, patch, 'was')
  if (next == null) throw new Error(`${patch.name} does not apply`)
  return next
}

/** What the Podfile does: a patch that can be taken back is there already. */
function podInstall(files: Files): Files {
  return PATCHES.reduce(
    (now, patch) =>
      turned(now, patch, 'is') == null ? withPatch(now, patch) : now,
    files
  )
}

/** The pinned version, without what a pod install has patched here already. */
function cleanPackage(): Files {
  const names = PATCHES.flatMap(({ files }) => files.map(({ name }) => name))
  const installed: Files = new Map(
    names.map(name => [name, readFileSync(path.join(LIBRARY, name), 'utf8')])
  )
  return PATCHES.reduce(
    (now, patch) => turned(now, patch, 'is') ?? now,
    installed
  )
}

const entries = (files: Files | null): Array<[string, string]> =>
  Array.from(files ?? [])

describe('the patches of react-native-video', () => {
  it('are applied by the Podfile, the grid’s first', () => {
    expect(PATCHES.map(({ name }) => name)).deep.equals([
      'patches/react-native-video-grid-transport.patch',
      'patches/react-native-video-app-return.patch'
    ])
  })

  it('end the same from a clean package, one with the first patch only and one with both', () => {
    const clean = cleanPackage()
    const first = withPatch(clean, GRID)
    const both = withPatch(first, RETURN)
    expect(entries(first)).not.deep.equals(entries(clean))
    expect(entries(both)).not.deep.equals(entries(first))
    for (const state of [clean, first, both])
      expect(entries(podInstall(state))).deep.equals(entries(both))
  })

  it('come off and go on by themselves, whichever else is there', () => {
    const clean = cleanPackage()
    const first = withPatch(clean, GRID)
    const second = withPatch(clean, RETURN)
    const both = withPatch(first, RETURN)
    expect(entries(turned(both, RETURN, 'is'))).deep.equals(entries(first))
    expect(entries(turned(both, GRID, 'is'))).deep.equals(entries(second))
    expect(entries(withPatch(second, GRID))).deep.equals(entries(both))
  })

  it('reads why the audio route changed as the number iOS sends, and says a lost route on the main thread', () => {
    const swift = podInstall(cleanPackage()).get('ios/Video/RCTVideo.swift')
    const [, handler] =
      /\n {4}func audioRouteChanged\(([\s\S]*?)\n {4}\}\n/.exec(swift ?? '') ??
      []
    expect(handler).matches(
      /DispatchQueue\.main\.async \{\n *onVideoAudioBecomingNoisy\(\[/
    )
    expect(handler).matches(
      /userInfo\[AVAudioSessionRouteChangeReasonKey\] as\? UInt\b/
    )
    expect(handler).includes('AVAudioSession.RouteChangeReason(rawValue:')
    // This cast compiles and gives nil every time.
    expect(handler).not.matches(/as[?!] AVAudioSession\.RouteChangeReason/)
  })
})
