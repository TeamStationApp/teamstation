// Ambient types for the pipeline Masonfile. @mason/types is not published;
// Mason erases the import when it runs the file.
declare module '@mason/types' {
  export interface CommandResult {
    code: number
    stdout: string
    stderr: string
  }
  export interface CommandOptions {
    cwd?: string
    env?: Record<string, string>
    /** Resolve instead of rejecting on a nonzero exit. */
    allowFailure?: boolean
  }
  export interface ArchiveOptions {
    workspace?: string
    project?: string
    scheme: string
    configuration?: string
    destination?: string
    sdk?: string
    /** Sets MARKETING_VERSION. One to three numeric components. */
    version?: string
    buildNumber?: string
    /** Extra arguments passed to xcodebuild, including build settings. */
    xcargs?: string[]
    /** Added to xcodebuild's environment, which the project's build scripts see. */
    env?: Record<string, string>
  }
  export interface ArchiveResult {
    archive: string
    ipa?: string
    app?: string
    pkg?: string
    dsyms: string
  }
  export interface ResignResult {
    ipa: string
  }
  export interface TestflightResult {
    buildId: string
    version: string
    buildNumber: string
    state: string
  }
  export interface Stage {
    workspace?: string
    run: {
      branch: string
      /** The immutable source revision selected for this run. */
      commit: string
      /** The run's workflow parameters, as the master checked them. */
      params?: Readonly<Record<string, string | number | boolean>>
    }
    sh: (command: string, options?: CommandOptions) => Promise<CommandResult>
    /** A value secret the stage declared in `secrets`; anything else throws. */
    secret: (name: string) => string
    /**
     * The path of a file secret the stage declared in `secrets`, written
     * owner-only into the stage's private directory and deleted afterwards.
     */
    secretFile: (name: string) => string
    getBuildNumber: (key: string) => string
    stash: (name: string, paths: string | string[]) => Promise<void>
    unstash: (name: string) => Promise<void>
    artifacts: {
      save: (name: string, paths: string | string[]) => Promise<void>
      fetch: (
        query: {
          workflow: string
          branch?: string
          status?: 'success'
          name: string
        },
        into: string
      ) => Promise<string[]>
    }
    fs: {
      glob: (patterns: string | string[]) => Promise<string[]>
    }
    log: {
      info: (message: string) => void
      warn: (message: string) => void
    }
    /** Sets the run's one-line description. */
    describe: (text: string) => void
    publish: (options: {
      app: string
      platform: string
      path: string
      /** A named variant of the run's build; omitted, the default variant. */
      variant?: string
      version?: string
      buildNumber?: string
      /**
       * Names one file of the build (an iPhone Simulator app's zip, a split
       * APK); the file published without one is the default variant.
       */
      variant?: string
    }) => Promise<void>
    apple: {
      archive: (options: ArchiveOptions) => Promise<ArchiveResult>
      resign: (options: {
        path: string
        /** Sets CFBundleShortVersionString. */
        version?: string
        /** Sets CFBundleVersion. */
        buildNumber?: string
      }) => Promise<ResignResult>
      testflight: (options: {
        path: string
        whatToTest?: string
        groups?: string[]
        usesNonExemptEncryption?: boolean
      }) => Promise<TestflightResult>
    }
  }
  export interface NodeSelector {
    type: string
    os?: string
    arch?: string
    labels?: readonly string[]
  }
  export interface StageOptions {
    name?: string
    /** One selector, or a list tried in order when no connected node matches. */
    on: NodeSelector | readonly NodeSelector[]
    tools?: Record<string, unknown>
    timeout?: string
    publishes?: string[]
    buildNumbers?: string[]
    cache?: Array<{ key: string; paths: string[] }>
    /**
     * Project secrets the stage may read: values come from `ctx.secret` and
     * are its commands' environment (never the stage function's own
     * `process.env`), and files come from `ctx.secretFile`.
     */
    secrets?: string[]
    apple?: {
      distribution: string
      app: string
      platform?: 'ios' | 'macos' | 'tvos'
      /** Every bundle the stage signs, each the app or one of its extensions. */
      bundleIds?: string[]
    }
    checkout?: boolean | { depth?: number }
    /**
     * Skip the stage unless every listed field matches. `branch` entries are
     * globs; `params` must equal the run's parameters.
     */
    when?: {
      branch?: string[]
      params?: Record<string, string | number | boolean>
    }
    run: (ctx: Stage) => Promise<void>
  }
  export interface ParallelOptions {
    failFast?: boolean
  }
  export interface WorkflowBuilder {
    stage: (name: string, options: StageOptions) => void
    parallel: (
      name: string,
      members: Record<string, StageOptions | StageOptions[]>,
      options?: ParallelOptions
    ) => unknown
  }
  export interface ChoiceParam {
    type: 'choice'
    choices: string[]
    default?: string
  }
  export interface StringParam {
    type: 'string'
    /** A regular expression the value must match. */
    pattern?: string
    default?: string
  }
  export interface BooleanParam {
    type: 'boolean'
    default?: boolean
  }
  export interface WorkflowOptions {
    triggers?: Array<{ request: true }>
    params?: Record<string, ChoiceParam | StringParam | BooleanParam>
    timeout?: string
  }
  export interface Setup {
    /** The branch this run builds. A caller that omits it stands in for master. */
    branch?: string
    /** The run's parameters. A caller that omits them stands in for the defaults. */
    params?: Readonly<Record<string, string | number | boolean>>
    apiVersion: (version: 1) => void
    buildNumber: (
      key: string,
      options?: { format?: string; timeZone?: string }
    ) => void
    parallel: (
      name: string,
      members: Record<string, StageOptions | StageOptions[]>,
      options?: ParallelOptions
    ) => unknown
    workflow: (
      name: string,
      options: WorkflowOptions,
      declare: (workflow: WorkflowBuilder) => void
    ) => void
  }
}
