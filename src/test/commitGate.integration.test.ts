import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

interface Commit {
  root: string
  tree: string
  status: number | null
  stderr: string
  committed: boolean
  /** The commit's message, as the hooks left it. */
  message: string
  ranChecks: boolean
}

/**
 * Commits a fixture through Husky and the real .husky/pre-commit and
 * .husky/commit-msg in a fresh repository. `npm` on the PATH is a stub that
 * records any call, so a hook that ran a check would leave checks.log.
 * `prepare` runs before the commit, with the repository, the staged tree and
 * the hook's environment; `args` are the commit's.
 */
function commitThroughHook(
  prepare: (root: string, tree: string, env: NodeJS.ProcessEnv) => void,
  args: string[] = ['-m', 'Exercise the gate']
): Commit {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ts-commit-gate-')))
  const source = resolve('.')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  )
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    HUSKY: '1',
    XDG_CONFIG_HOME: root,
    PATH: `${root}:${process.env.PATH ?? ''}`,
    LOOP_KIT: join(root, 'no-loop-kit.mjs'),
    COMMIT_GATE_STATE: join(root, 'gate-state')
  })
  delete env.LOOP_KIT_GATE_PASSES
  delete env.TS_NO_COMMIT_GATE
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim()
  try {
    git('init', '--quiet')
    git('config', 'user.name', 'Demo Developer')
    git('config', 'user.email', 'developer@example.com')
    writeFileSync(
      join(root, 'package.json'),
      readFileSync(join(source, 'package.json'))
    )
    execFileSync(
      process.execPath,
      [join(source, 'node_modules/husky/bin.js')],
      {
        cwd: root,
        env
      }
    )
    for (const hook of ['pre-commit', 'commit-msg'])
      writeFileSync(
        join(root, '.husky', hook),
        readFileSync(join(source, '.husky', hook))
      )
    writeFileSync(
      join(root, 'npm'),
      `#!${process.execPath}
require('node:fs').appendFileSync('checks.log', process.argv.slice(2).join(' ') + '\\n')
process.exit(0)
`,
      { mode: 0o755 }
    )
    writeFileSync(join(root, 'fixture.txt'), 'synthetic fixture\n')
    git('add', 'fixture.txt')
    const tree = git('write-tree')
    prepare(root, tree, env)
    env.GIT_DIR = join(root, '.git')
    env.GIT_WORK_TREE = root
    const result = spawnSync('git', ['commit', ...args], {
      cwd: root,
      env,
      encoding: 'utf8'
    })
    const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: root,
      env
    })
    return {
      root,
      tree,
      status: result.status,
      stderr: result.stderr,
      committed: head.status === 0,
      message: head.status === 0 ? git('log', '-1', '--format=%B') : '',
      ranChecks: existsSync(join(root, 'checks.log'))
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

/**
 * The tree of `paths` as they stand in the working tree, alone: what a
 * `git commit -a` or `git commit -- <paths>` of them writes.
 */
function treeOf(root: string, env: NodeJS.ProcessEnv, paths: string[]): string {
  const index = join(root, '.git', 'scratch-index')
  const scratch = { ...env, GIT_INDEX_FILE: index }
  execFileSync('git', ['add', '--', ...paths], { cwd: root, env: scratch })
  const tree = execFileSync('git', ['write-tree'], {
    cwd: root,
    env: scratch,
    encoding: 'utf8'
  }).trim()
  rmSync(index, { force: true })
  return tree
}

function recordPass(root: string, tree: string): void {
  mkdirSync(join(root, 'gate-state/passed'), { recursive: true })
  writeFileSync(join(root, 'gate-state/passed', tree), 'pass\n')
}

describe('the installed commit gate', function () {
  this.timeout(30000)

  it('runs no check and refuses a tree the gate has not passed', () => {
    const commit = commitThroughHook(() => {})
    try {
      expect(commit.ranChecks).equals(false)
      expect(commit.status).equals(1)
      expect(commit.stderr).includes(`tree ${commit.tree} has no gate pass`)
      // A contributor without the gate is told the way out, and CI's check.
      expect(commit.stderr).includes('TS_NO_COMMIT_GATE=1 git commit')
      expect(commit.stderr).not.includes('--no-verify')
      expect(commit.stderr).includes('CI runs npm run precommit')
      expect(commit.committed).equals(false)
    } finally {
      rmSync(commit.root, { recursive: true, force: true })
    }
  })

  it('commits a tree the gate has passed, still running no check', () => {
    const commit = commitThroughHook((root, tree) => {
      recordPass(root, tree)
    })
    try {
      expect(commit.ranChecks).equals(false)
      expect(commit.status, commit.stderr).equals(0)
      expect(commit.committed).equals(true)
    } finally {
      rmSync(commit.root, { recursive: true, force: true })
    }
  })

  for (const kitExit of [0, 1]) {
    it(`leaves the decision to loop-kit's gate commit when it is installed (exit ${kitExit})`, () => {
      const commit = commitThroughHook((root, tree, env) => {
        const kit = join(root, 'kit.mjs')
        writeFileSync(
          kit,
          `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(join(root, 'kit-args.json'))}, JSON.stringify(process.argv.slice(2)))
writeFileSync(${JSON.stringify(join(root, 'kit-passes.txt'))}, process.env.LOOP_KIT_GATE_PASSES ?? '')
writeFileSync(${JSON.stringify(join(root, 'kit-git-env.json'))}, JSON.stringify(Object.keys(process.env).filter(k => ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE'].includes(k))))
process.exit(${kitExit})
`
        )
        env.LOOP_KIT = kit
        // A pass on record must not override loop-kit's answer.
        mkdirSync(join(root, 'gate-state/passed'), { recursive: true })
        writeFileSync(join(root, 'gate-state/passed', tree), 'pass\n')
      })
      try {
        expect(commit.ranChecks).equals(false)
        expect(
          JSON.parse(readFileSync(join(commit.root, 'kit-args.json'), 'utf8'))
        ).deep.equals([
          'gate',
          'commit',
          '--tree',
          commit.tree,
          '--cwd',
          commit.root
        ])
        // Kit reads the same record the hook would, whatever the remote is named.
        expect(
          readFileSync(join(commit.root, 'kit-passes.txt'), 'utf8')
        ).equals(join(commit.root, 'gate-state/passed'))
        // Git's hook-local variables are gone: kit's own git calls read its index.
        expect(
          JSON.parse(
            readFileSync(join(commit.root, 'kit-git-env.json'), 'utf8')
          )
        ).deep.equals([])
        expect(commit.status, commit.stderr).equals(kitExit)
        expect(commit.committed).equals(kitExit === 0)
      } finally {
        rmSync(commit.root, { recursive: true, force: true })
      }
    })
  }
  it('commits without a pass under TS_NO_COMMIT_GATE=1, still dropping a Co-authored-by trailer', () => {
    const commit = commitThroughHook(
      (_root, _tree, env) => {
        env.TS_NO_COMMIT_GATE = '1'
      },
      ['-m', 'Exercise the gate\n\nCo-authored-by: A Tool <tool@example.com>']
    )
    try {
      expect(commit.ranChecks).equals(false)
      expect(commit.status, commit.stderr).equals(0)
      expect(commit.committed).equals(true)
      expect(commit.stderr).includes('TS_NO_COMMIT_GATE=1')
      expect(commit.message).equals('Exercise the gate')
    } finally {
      rmSync(commit.root, { recursive: true, force: true })
    }
  })

  /**
   * Commits the fixture first, past the hooks, as a rebase writes a commit
   * (no pass on record), and leaves a loop-kit that refuses everything, so a
   * commit that reaches either check is refused.
   */
  const commitFirst = (
    root: string,
    env: NodeJS.ProcessEnv,
    change: boolean
  ): void => {
    execFileSync('git', ['commit', '--no-verify', '-q', '-m', 'First'], {
      cwd: root,
      env
    })
    const kit = join(root, 'kit.mjs')
    writeFileSync(kit, 'process.exit(1)\n')
    env.LOOP_KIT = kit
    if (change) {
      writeFileSync(join(root, 'fixture.txt'), 'changed in the amend\n')
      execFileSync('git', ['add', 'fixture.txt'], { cwd: root, env })
    }
  }

  it("commits a message-only amend of a commit with no pass: HEAD's tree adds nothing", () => {
    const commit = commitThroughHook(
      (root, _tree, env) => {
        commitFirst(root, env, false)
      },
      ['--amend', '-m', 'Reworded']
    )
    try {
      expect(commit.ranChecks).equals(false)
      expect(commit.status, commit.stderr).equals(0)
      expect(commit.message).equals('Reworded')
    } finally {
      rmSync(commit.root, { recursive: true, force: true })
    }
  })

  it('refuses an amend that changes content without a pass', () => {
    const commit = commitThroughHook(
      (root, _tree, env) => {
        commitFirst(root, env, true)
      },
      ['--amend', '-m', 'Reworded']
    )
    try {
      expect(commit.ranChecks).equals(false)
      expect(commit.status).equals(1)
      expect(commit.message).equals('First')
    } finally {
      rmSync(commit.root, { recursive: true, force: true })
    }
  })

  for (const passed of ['committed', 'staged'] as const) {
    it(`checks the tree a git commit -a writes, not the staged one (pass for the ${passed} tree)`, () => {
      const commit = commitThroughHook(
        (root, tree, env) => {
          writeFileSync(join(root, 'fixture.txt'), 'changed, not staged\n')
          recordPass(
            root,
            passed === 'committed' ? treeOf(root, env, ['fixture.txt']) : tree
          )
        },
        ['-a', '-m', 'Exercise the gate']
      )
      try {
        expect(commit.ranChecks).equals(false)
        expect(commit.status, commit.stderr).equals(
          passed === 'committed' ? 0 : 1
        )
        expect(commit.committed).equals(passed === 'committed')
        if (passed === 'staged')
          // The way out stages what the commit holds, for the gate checks the index.
          expect(commit.stderr).includes(
            'checks the index: stage exactly what the commit holds (git add), run the gate, then commit again without -a or paths'
          )
      } finally {
        rmSync(commit.root, { recursive: true, force: true })
      }
    })

    it(`checks the tree a partial commit writes, not the staged one (pass for the ${passed} tree)`, () => {
      const commit = commitThroughHook(
        (root, _tree, env) => {
          writeFileSync(join(root, 'other.txt'), 'staged, not committed\n')
          execFileSync('git', ['add', 'other.txt'], { cwd: root, env })
          const staged = execFileSync('git', ['write-tree'], {
            cwd: root,
            env,
            encoding: 'utf8'
          }).trim()
          recordPass(
            root,
            passed === 'committed' ? treeOf(root, env, ['fixture.txt']) : staged
          )
        },
        ['-m', 'Exercise the gate', '--', 'fixture.txt']
      )
      try {
        expect(commit.ranChecks).equals(false)
        expect(commit.status, commit.stderr).equals(
          passed === 'committed' ? 0 : 1
        )
        expect(commit.committed).equals(passed === 'committed')
      } finally {
        rmSync(commit.root, { recursive: true, force: true })
      }
    })
  }
})
