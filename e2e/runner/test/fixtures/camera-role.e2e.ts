/**
 * A runner fixture, not in any manifest: one iPhone role that needs a
 * camera, so it never falls back to a simulator. Run it against a
 * TeamStation checkout's harness with `--checkout <ts>`:
 *
 *   npm run e2e -- run src/e2e/test/fixtures/camera-role.e2e.ts --checkout <ts> --surface ios-app ...
 *
 * With every free iPhone held it waits config.deviceWaitMinutes and blocks
 * naming the capability and the hubs asked, making no simulator.
 */
export default {
  id: 'runner/fixtures/camera-role',
  title: 'A camera role never falls back to a simulator',
  kind: 'e2e',
  covers: [],
  stack: 'none',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'camera'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 1,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'sees-camera': async (ctx: { attached: (role: string) => unknown }) => {
      ctx.attached('phone')
    }
  }
}
