// Types for the Masonfile, which takes the icon fixture's paths from here.

export const ICON_FIXTURE_APP: string
export const ICON_FIXTURE_NAME: string
export const ANDROID_ABIS: string[]
export const USAGE: string

export function parseArgs(argv: string[]): {
  platform: 'ios' | 'android'
  kind: 'gallery' | 'principal'
  target: 'simulator' | 'device'
}

/** What one fixture build runs, and the file it leaves (`output`). */
export interface BuildPlan {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string | undefined>
  abi?: string
  plist: string | undefined
  relabel: string[]
  after: Array<{ command: string; args: string[] }>
  output: string
}

export function buildPlan(options: {
  platform: 'ios' | 'android'
  kind?: 'gallery' | 'principal'
  target?: 'simulator' | 'device'
  env?: Record<string, string | undefined>
  arch?: 'arm64' | 'x86_64'
}): BuildPlan
