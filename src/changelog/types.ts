export type CommitType = 'feat' | 'fix' | 'perf' | 'revert' | 'refactor' | 'docs' | 'style' | 'test' | 'build' | 'ci'

export interface CommitNote {
  title: string
  text: string
  commit?: Commit
}

export interface CommitReference {
  raw: string
  action: string | null
  owner: string | null
  repository: string | null
  prefix: string
  issue: string
}

export interface Commit {
  merge: string | null
  revert: Record<string, string | null> | null
  header: string | null
  body: string | null
  footer: string | null
  notes: CommitNote[]
  mentions: string[]
  references: CommitReference[]
  type?: string | null
  scope?: string | null
  subject?: string | null
  hash?: string | null
  shortHash?: string | null
  gitTags?: string | null
  committerDate?: string | null
  version?: string | null
  raw?: Commit
  [key: string]: unknown
}

export interface CommitGroup {
  title: string
  commits: Commit[]
}

export interface NoteGroup {
  title: string
  notes: CommitNote[]
}

export interface HostOptions {
  issue: string
  commit: string
  compare: string
  referenceActions: string[]
  issuePrefixes: string[]
}

export interface RepositoryInfo {
  url: string
  type: string
  host: string
  owner?: string
  project?: string
}

export interface ChangelogContext {
  version?: string
  title?: string
  date?: string
  isPatch?: boolean
  linkCompare?: boolean
  linkReferences?: boolean
  previousTag?: string | null
  currentTag?: string | null
  host?: string
  owner?: string
  repository?: string
  repoUrl?: string
  issue?: string
  commit?: string
  compare?: string
  preamble?: string
  packageData?: Record<string, unknown>
  gitSemverTags?: string[]
  commitGroups?: CommitGroup[]
  noteGroups?: NoteGroup[]
  headerPartial?: (context: ChangelogContext) => string
  preamblePartial?: (context: ChangelogContext) => string
  commitPartial?: (context: ChangelogContext, commit: Commit) => string
  footerPartial?: (context: ChangelogContext) => string
  [key: string]: unknown
}

export type SortOption<T> = string | string[] | ((a: T, b: T) => number)

export interface WriterOptions {
  template?: (context: ChangelogContext) => string | Promise<string>
  headerPartial?: (context: ChangelogContext) => string
  preamblePartial?: (context: ChangelogContext) => string
  commitPartial?: (context: ChangelogContext, commit: Commit) => string
  footerPartial?: (context: ChangelogContext) => string
  transform?: (
    commit: Commit,
    context: ChangelogContext,
  ) => Commit | null | undefined | Promise<Commit | null | undefined>
  groupBy?: string
  commitGroupsSort?: SortOption<CommitGroup>
  commitsSort?: SortOption<Commit>
  noteGroupsSort?: SortOption<NoteGroup>
  notesSort?: SortOption<CommitNote>
  ignoreReverted?: boolean
  finalizeContext?: (
    context: ChangelogContext,
    writerOpts: ResolvedWriterOptions,
    filteredCommits: Commit[],
    keyCommit: Commit | null,
    originalCommits: Commit[],
  ) => ChangelogContext | Promise<ChangelogContext>
}

export interface ResolvedWriterOptions {
  template: (context: ChangelogContext) => string | Promise<string>
  headerPartial: (context: ChangelogContext) => string
  preamblePartial: (context: ChangelogContext) => string
  commitPartial: (context: ChangelogContext, commit: Commit) => string
  footerPartial: (context: ChangelogContext) => string
  transform: (
    commit: Commit,
    context: ChangelogContext,
  ) => Commit | null | undefined | Promise<Commit | null | undefined>
  groupBy: string
  commitGroupsSort: (a: CommitGroup, b: CommitGroup) => number
  commitsSort: (a: Commit, b: Commit) => number
  noteGroupsSort: (a: NoteGroup, b: NoteGroup) => number
  notesSort: (a: CommitNote, b: CommitNote) => number
  ignoreReverted: boolean
  finalizeContext: (
    context: ChangelogContext,
    writerOpts: ResolvedWriterOptions,
    filteredCommits: Commit[],
    keyCommit: Commit | null,
    originalCommits: Commit[],
  ) => ChangelogContext | Promise<ChangelogContext>
}

export interface ChangelogOptions {
  cwd?: string
  releaseCount?: number
  file?: string
  showTypes?: readonly CommitType[]
  outputUnreleased?: boolean
  writerOpt?: WriterOptions
}

export interface RawGitCommit {
  hash: string
  parents: string[]
  gitTags: string
  committerDate: string
  rawMessage: string
  index: number
}
