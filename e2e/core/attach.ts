import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { HarnessError } from './result'

/**
 * A stack something else created, such as a throwaway droplet, described by a
 * versioned JSON handle. Later versions add fields; this reader keeps every
 * field it does not know, so their readers find them in `handle`.
 */
export interface AttachedHandle {
  version: number
  id: string
  /** Where a browser opens the app. */
  origin: string
  /** The API's base, when it is not under the origin. */
  api?: string
  [field: string]: unknown
}

/** A stack as the harness holds it: the handle it was read from. */
export interface StackEntry {
  id: string
  origin: string
  handle?: AttachedHandle
  handleFile?: string
  /** Where its `baseline` manifest is, mode 0600, once seeded. */
  baselineManifest?: string
}

/** The private directory `machine.ts` keeps its `mason ssh-config` files under. */
export const STACKS = join(tmpdir(), 'teamstation-e2e-stacks')

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/

/** Reads a handle, or says what is wrong with it as a harness error. */
export function parseHandle(text: string, file: string): AttachedHandle {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new HarnessError(`${file} is not JSON`)
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HarnessError(`${file} is not a stack handle object`)
  }
  const handle = value as Record<string, unknown>
  if (typeof handle.version !== 'number' || handle.version < 1) {
    throw new HarnessError(`${file} has no handle version`)
  }
  if (typeof handle.id !== 'string' || !ID.test(handle.id)) {
    throw new HarnessError(`${file} has no stack id of a-z, 0-9 and -`)
  }
  for (const name of ['origin', 'api']) {
    const url = handle[name]
    if (url == null && name === 'api') continue
    if (typeof url !== 'string' || !/^https?:\/\/[^/]/.test(url)) {
      throw new HarnessError(`${file} has no ${name} URL`)
    }
  }
  return handle as AttachedHandle
}

/**
 * The first handle version the end-to-end runner writes with its stack's Mason
 * machine, which the harness reaches the stack through.
 */
export const MIN_HANDLE_VERSION = 4

/**
 * The stack a handle file describes, as the end-to-end runner hands it over
 * (`stack.handle`): read, never registered under `STACKS`.
 */
export function readHandleFile(file: string): StackEntry {
  const handleFile = resolve(file)
  if (!existsSync(handleFile)) throw new HarnessError(`No handle ${file}`)
  const handle = parseHandle(readFileSync(handleFile, 'utf8'), file)
  if (handle.version < MIN_HANDLE_VERSION) {
    throw new HarnessError(
      `${file} is a version ${handle.version} stack handle; the runner writes ${MIN_HANDLE_VERSION} or later`
    )
  }
  return {
    id: handle.id,
    origin: handle.origin.replace(/\/$/, ''),
    handle,
    handleFile
  }
}
