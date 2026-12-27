import { masonCommand } from '../../core/masonGap'

/** The phone as `withoutAnimations` asks it: a Mason command by its name. */
export interface AnimatedDevice {
  command: (name: string, args: object) => Promise<unknown>
}

/**
 * Runs `action` with Android's Remove animations on, as Mason sets it on the
 * phone this session has leased (`setDeviceEmulation`), and puts it back
 * after, whatever came of it. Mason puts it back as the lease ends too. No
 * phone lists `appearance` for it, so a Mason that cannot blocks the row here.
 */
export async function withoutAnimations(
  m: AnimatedDevice,
  action: () => Promise<void>
): Promise<void> {
  const commands = ['setDeviceEmulation', 'resetDeviceEmulation']
  const send = async (name: string, args: object): Promise<void> => {
    await masonCommand(
      'appearance',
      { commands },
      async () => await m.command(name, args)
    )
  }
  try {
    await send(commands[0], {
      mediaFeatures: { 'prefers-reduced-motion': 'reduce' }
    })
    await action()
  } finally {
    await send(commands[1], {})
  }
}
