// Browser measurements travel between machines. Only paths relative to this
// checkout, and originals from the build Chromium actually ran, travel with them.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import istanbul from 'istanbul-lib-coverage'

import { coverageSource } from './coverage-source.mjs'

const format = 'assessment-browser-coverage-v1'
const manifest = 'assessment-coverage-build.json'
export const assessmentSource = (root = process.cwd()) =>
  coverageSource(
    ['src', 'scripts', 'e2e', 'package.json', 'package-lock.json'],
    root
  )
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

/** Called immediately after a fresh release build. Dist may contain older assets. */
export function writeBrowserBuild(webDir, before) {
  if (assessmentSource() !== before)
    throw new Error('Source changed during the browser build')
  const html = readFileSync(join(webDir, 'index.html'), 'utf8')
  const assets = {}
  for (const match of html.matchAll(
    /<script\b[^>]*\bsrc="\/(app-[\w-]+\.js)"/g
  )) {
    const name = match[1]
    assets[name] = {
      script: hash(readFileSync(join(webDir, name))),
      map: hash(readFileSync(join(webDir, name + '.map')))
    }
  }
  if (!Object.keys(assets).some(name => /^app-[A-Z0-9]+\.js$/.test(name)))
    throw new Error('Missing application script in the built page')
  writeFileSync(
    join(webDir, manifest),
    JSON.stringify({ source: before, assets })
  )
}

export function readBrowserBuild(webDir, source) {
  const build = JSON.parse(readFileSync(join(webDir, manifest), 'utf8'))
  if (build.source !== source)
    throw new Error('Browser build belongs to another source revision')
  return build
}

export function verifyBrowserScript(build, name, executed, sourceMap) {
  const asset = build.assets[name]
  if (
    !asset ||
    asset.script !== hash(executed) ||
    asset.map !== hash(sourceMap)
  )
    throw new Error(
      'Executed browser script or source map differs from the measured build: ' +
        name
    )
  return asset
}

export function mappedSourceHashes(generated, map, root = process.cwd()) {
  const sources = {}
  for (const [i, name] of map.sources.entries()) {
    const path = resolve(dirname(generated), map.sourceRoot ?? '', name)
    const local = relative(root, path)
    if (!local.startsWith('src/')) continue
    const text = map.sourcesContent?.[i]
    if (typeof text !== 'string' || text !== readFileSync(path, 'utf8'))
      throw new Error('Browser source map differs from checkout: ' + local)
    sources[local] = hash(text)
  }
  return sources
}

/** Canonicalize each file before adding it. Two spellings can occur even within one tier. */
export function normalizedCoverage(raw, root = process.cwd()) {
  const result = istanbul.createCoverageMap({})
  for (const [key, data] of Object.entries(raw)) {
    const path = relative(root, resolve(root, key))
    if (
      !path.startsWith('src/') ||
      resolve(root, key) !== resolve(root, data.path)
    )
      throw new Error('Coverage contains an unexpected source path: ' + key)
    result.addFileCoverage({
      ...(typeof data.toJSON === 'function' ? data.toJSON() : data),
      path
    })
  }
  return result
}

export function browserEvidence(
  source,
  assets,
  sources,
  raw,
  root = process.cwd()
) {
  const application = Object.fromEntries(
    Object.entries(raw).filter(([key]) =>
      relative(root, resolve(root, key)).startsWith('src/')
    )
  )
  const normalized = normalizedCoverage(application, root)
  const maps = Object.fromEntries(
    normalized
      .files()
      .map(path => [path, normalized.fileCoverageFor(path).toJSON()])
  )
  const sourceHashes = {}
  for (const path of Object.keys(maps)) {
    if (!sources[path])
      throw new Error('Browser counter has no mapped original: ' + path)
    sourceHashes[path] = sources[path]
  }
  if (!Object.keys(maps).length || !Object.keys(assets).length)
    throw new Error('No measured application scripts or originals')
  const measurement = { source, assets, sourceHashes, maps }
  return { format, measurement, digest: hash(JSON.stringify(measurement)) }
}

export function readBrowserEvidence(receipt, source, root = process.cwd()) {
  const data = receipt.measurement
  if (
    receipt.format !== format ||
    data?.source !== source ||
    receipt.digest !== hash(JSON.stringify(data))
  )
    throw new Error(
      'Missing, stale or altered browser measurement for this source revision'
    )
  if (
    !Object.keys(data.assets).length ||
    !Object.values(data.assets).every(
      asset =>
        /^[a-f0-9]{64}$/.test(asset.script) && /^[a-f0-9]{64}$/.test(asset.map)
    )
  )
    throw new Error('Missing browser script or source-map identity')
  for (const path of Object.keys(data.maps)) {
    if (
      !path.startsWith('src/') ||
      relative(root, resolve(root, path)) !== path ||
      data.maps[path].path !== path ||
      hash(readFileSync(resolve(root, path))) !== data.sourceHashes[path]
    )
      throw new Error('Browser original differs from checkout: ' + path)
  }
  return normalizedCoverage(data.maps, root)
}
