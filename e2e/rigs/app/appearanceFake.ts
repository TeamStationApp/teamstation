import type { AppearancePhone, Scheme } from './appearance'

export interface FakePhone extends AppearancePhone {
  scheme: Scheme
  calls: string[]
}

/** A phone that keeps its own appearance as Mason sets it, for unit tests. */
export function phoneAppearance(options: {
  scheme?: Scheme
  /** Mason answers UNSUPPORTED to every command. */
  unsupported?: boolean
  /** Mason's set answers, and changes nothing. */
  ignores?: boolean
  /** Mason's reset answers, and puts nothing back. */
  staysSet?: boolean
  /** How many of the commands sent first time out. */
  timeouts?: number
}): FakePhone {
  const start = { scheme: options.scheme ?? 'light' }
  let timeouts = options.timeouts ?? 0
  const call = (name: string): void => {
    phone.calls.push(name)
    if (timeouts-- > 0)
      throw new Error(
        `${name}: devicectl device info appearance --device 00000000-0000000000000001 timed out after 20s`
      )
    if (options.unsupported === true)
      throw Object.assign(new Error(`${name} is not supported`), {
        code: 'UNSUPPORTED'
      })
  }
  const phone: FakePhone = {
    ...start,
    calls: [],
    assertDarkMode: async () => {
      call('assertDarkMode')
      if (phone.scheme !== 'dark') throw new Error('the device is light')
    },
    assertLightMode: async () => {
      call('assertLightMode')
      if (phone.scheme !== 'light') throw new Error('the device is dark')
    },
    setDeviceEmulation: async ({ mediaFeatures }) => {
      call('setDeviceEmulation ' + JSON.stringify(mediaFeatures))
      if (options.ignores === true) return
      const scheme = mediaFeatures['prefers-color-scheme']
      if (scheme != null) phone.scheme = scheme as Scheme
    },
    resetDeviceEmulation: async () => {
      call('resetDeviceEmulation')
      if (options.staysSet !== true) Object.assign(phone, start)
    }
  }
  return phone
}

/** The readings `run` prints, in order. */
export async function withReadings(
  run: () => Promise<void>
): Promise<string[]> {
  const real = console.error
  const lines: string[] = []
  console.error = (...args: unknown[]) => {
    lines.push(args.join(' '))
  }
  try {
    await run()
  } finally {
    console.error = real
  }
  return lines
}
