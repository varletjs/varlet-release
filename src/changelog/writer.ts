import semver from 'semver'
import { formatDate } from './parser.ts'
import { commitPartial, defaultTemplate, footerPartial, headerPartial, preamblePartial } from './templates.ts'
import type {
  ChangelogContext,
  Commit,
  CommitGroup,
  CommitNote,
  NoteGroup,
  ResolvedWriterOptions,
  SortOption,
  WriterOptions,
} from './types.ts'

const VERSION_TAG_REGEX = /tag:\s*(.*?)[,)]/gi

export function compareStrings(a: string, b: string): number {
  return a.localeCompare(b, 'en')
}

function createComparator<T>(sortOpt: SortOption<T>): (a: T, b: T) => number {
  if (typeof sortOpt === 'function') {
    return sortOpt
  }
  if (typeof sortOpt === 'string') {
    return (a, b) =>
      compareStrings(
        String((a as Record<string, unknown>)[sortOpt] || ''),
        String((b as Record<string, unknown>)[sortOpt] || ''),
      )
  }
  return (a, b) => {
    let strA = ''
    let strB = ''
    for (const key of sortOpt) {
      strA += String((a as Record<string, unknown>)[key] || '')
      strB += String((b as Record<string, unknown>)[key] || '')
    }
    return compareStrings(strA, strB)
  }
}

function isRevertMatch(object: Record<string, unknown>, source: Record<string, string | null>): boolean {
  for (const key of Object.keys(source)) {
    let aValue = object[key]
    let bValue: unknown = source[key]
    if (typeof aValue === 'string') {
      aValue = aValue.trim()
    }
    if (typeof bValue === 'string') {
      bValue = bValue.trim()
    }
    if (aValue !== bValue) {
      return false
    }
  }
  return true
}

function findRevertCommit(commit: Commit, reverts: Set<Commit>): Commit | null {
  if (!reverts.size) {
    return null
  }
  const rawCommit = (commit.raw || commit) as Record<string, unknown>
  for (const revertCommit of reverts) {
    if (revertCommit.revert && isRevertMatch(rawCommit, revertCommit.revert)) {
      return revertCommit
    }
  }
  return null
}

export function filterRevertedCommits(commits: Commit[]): Commit[] {
  const result: Commit[] = []
  const hold = new Set<Commit>()
  let holdRevertsCount = 0

  for (const commit of commits) {
    const revertCommit = findRevertCommit(commit, hold)
    if (revertCommit) {
      hold.delete(revertCommit)
      holdRevertsCount--
      continue
    }
    if (commit.revert) {
      hold.add(commit)
      holdRevertsCount++
      continue
    }
    if (holdRevertsCount > 0) {
      hold.add(commit)
    } else {
      if (hold.size) {
        result.push(...hold)
        hold.clear()
      }
      result.push(commit)
    }
  }

  if (hold.size) {
    result.push(...hold)
    hold.clear()
  }

  return result
}

export function isUnreleasedVersion(semverTags: string[], version?: string): boolean {
  const lastTag = semverTags[0]
  return Boolean(lastTag && version && (lastTag === version || lastTag === `v${version}`))
}

export function guessNextTag(previousTag?: string, version = ''): string {
  if (previousTag) {
    if (previousTag.startsWith('v') && !version.startsWith('v')) {
      return `v${version}`
    }
    if (!previousTag.startsWith('v') && version.startsWith('v')) {
      return version.replace(/^v/, '')
    }
    return version
  }
  if (!version.startsWith('v')) {
    return `v${version}`
  }
  return version
}

function matchSemverTag(gitTags: string | null | undefined, semverTags: string[]): string | null {
  if (typeof gitTags !== 'string') {
    return null
  }
  VERSION_TAG_REGEX.lastIndex = 0
  for (const [, tag] of gitTags.matchAll(VERSION_TAG_REGEX)) {
    if (semverTags.includes(tag)) {
      return tag
    }
  }
  return null
}

function defaultFinalizeContext(
  context: ChangelogContext,
  _writerOpts: ResolvedWriterOptions,
  _filteredCommits: Commit[],
  keyCommit: Commit | null,
  originalCommits: Commit[],
): ChangelogContext {
  const semverTags = context.gitSemverTags || []
  const firstCommitHash = originalCommits[0]?.hash || null
  const lastCommitHash = originalCommits[originalCommits.length - 1]?.hash || null

  if ((!context.currentTag || !context.previousTag) && keyCommit) {
    const { currentTag } = context
    context.currentTag = currentTag || matchSemverTag(keyCommit.gitTags, semverTags)
    const index = context.currentTag ? semverTags.indexOf(context.currentTag) : -1
    if (index === -1) {
      context.currentTag = currentTag || null
    } else {
      const previousTag = semverTags[index + 1]
      context.previousTag = previousTag || lastCommitHash
    }
  } else {
    context.previousTag ||= semverTags[0]
    if (context.version === 'Unreleased') {
      context.currentTag ||= firstCommitHash
    } else if (!context.currentTag) {
      context.currentTag = guessNextTag(semverTags[0], context.version)
    }
  }

  if (typeof context.linkCompare !== 'boolean' && context.previousTag && context.currentTag) {
    context.linkCompare = true
  }

  return context
}

function getCommitGroups(commits: Commit[], options: ResolvedWriterOptions): CommitGroup[] {
  const { groupBy, commitGroupsSort, commitsSort } = options
  const groupsObj: Record<string, Commit[]> = Object.create(null)

  for (const commit of commits) {
    const key = String(commit[groupBy] || '')
    if (groupsObj[key]) {
      groupsObj[key].push(commit)
    } else {
      groupsObj[key] = [commit]
    }
  }

  const groups: CommitGroup[] = Object.entries(groupsObj).map(([title, groupCommits]) => {
    groupCommits.sort(commitsSort)
    return { title, commits: groupCommits }
  })

  groups.sort(commitGroupsSort)
  return groups
}

function getNoteGroups(notes: CommitNote[], options: ResolvedWriterOptions): NoteGroup[] {
  const { noteGroupsSort, notesSort } = options
  const groups: NoteGroup[] = []

  for (const note of notes) {
    const existing = groups.find((g) => g.title === note.title)
    if (existing) {
      existing.notes.push(note)
    } else {
      groups.push({ title: note.title, notes: [note] })
    }
  }

  groups.sort(noteGroupsSort)
  for (const group of groups) {
    group.notes.sort(notesSort)
  }

  return groups
}

function resolveWriterOptions(writerOpts: WriterOptions): ResolvedWriterOptions {
  const defaultNotesSort = (a: CommitNote, b: CommitNote) =>
    compareStrings(a.title || '', b.title || '') || compareStrings(a.text || '', b.text || '')

  return {
    template: writerOpts.template ?? defaultTemplate,
    headerPartial: writerOpts.headerPartial ?? headerPartial,
    preamblePartial: writerOpts.preamblePartial ?? preamblePartial,
    commitPartial: writerOpts.commitPartial ?? commitPartial,
    footerPartial: writerOpts.footerPartial ?? footerPartial,
    transform: writerOpts.transform ?? ((commit) => commit),
    groupBy: writerOpts.groupBy ?? 'type',
    commitGroupsSort: createComparator<CommitGroup>(writerOpts.commitGroupsSort ?? 'title'),
    commitsSort: createComparator<Commit>(writerOpts.commitsSort ?? ['scope', 'subject']),
    noteGroupsSort: createComparator<NoteGroup>(writerOpts.noteGroupsSort ?? 'title'),
    notesSort: createComparator<CommitNote>(writerOpts.notesSort ?? defaultNotesSort),
    ignoreReverted: writerOpts.ignoreReverted ?? true,
    finalizeContext: writerOpts.finalizeContext ?? defaultFinalizeContext,
  }
}

export async function renderChangelog(
  commits: Commit[],
  baseContext: ChangelogContext,
  options: {
    writerOpts: WriterOptions
    semverTags: string[]
    outputUnreleased?: boolean
  },
): Promise<string> {
  const finalWriterOpts = resolveWriterOptions(options.writerOpts)

  const originalVersion = baseContext.version
  const isUnreleased = isUnreleasedVersion(options.semverTags, originalVersion)
  let doFlush: boolean
  if (isUnreleased && !options.outputUnreleased) {
    doFlush = false
  } else if (typeof options.outputUnreleased === 'boolean') {
    doFlush = options.outputUnreleased
  } else {
    doFlush = true
  }

  const finalContext: ChangelogContext = {
    commit: 'commits',
    issue: 'issues',
    compare: 'compare',
    date: formatDate(new Date()),
    headerPartial: finalWriterOpts.headerPartial,
    preamblePartial: finalWriterOpts.preamblePartial,
    commitPartial: finalWriterOpts.commitPartial,
    footerPartial: finalWriterOpts.footerPartial,
    ...baseContext,
  }

  if (isUnreleased && options.outputUnreleased) {
    finalContext.version = 'Unreleased'
  }

  if (
    typeof finalContext.linkReferences !== 'boolean' &&
    (finalContext.repository || finalContext.repoUrl) &&
    finalContext.commit &&
    finalContext.issue
  ) {
    finalContext.linkReferences = true
  }

  const renderRelease = async (groupCommits: Commit[], keyCommit: Commit | null): Promise<string> => {
    const notes: CommitNote[] = []
    const baseCommits = finalWriterOpts.ignoreReverted ? filterRevertedCommits(groupCommits) : groupCommits
    const filteredCommits = baseCommits.map((commit) => ({
      ...commit,
      notes: commit.notes.map((note) => {
        const commitNote: CommitNote = { ...note, commit }
        notes.push(commitNote)
        return commitNote
      }),
    }))

    let templateContext: ChangelogContext = {
      ...finalContext,
      ...keyCommit,
      version: keyCommit?.version ?? finalContext.version,
      commitGroups: getCommitGroups(filteredCommits, finalWriterOpts),
      noteGroups: getNoteGroups(notes, finalWriterOpts),
    }

    if (keyCommit?.committerDate) {
      templateContext.date = keyCommit.committerDate
    }

    if (typeof templateContext.version === 'string' && semver.valid(templateContext.version)) {
      const parsed = semver.parse(templateContext.version)
      templateContext.isPatch ||= parsed !== null && parsed.patch !== 0
    }

    templateContext = await finalWriterOpts.finalizeContext(
      templateContext,
      finalWriterOpts,
      filteredCommits,
      keyCommit,
      groupCommits,
    )

    return (await finalWriterOpts.template(templateContext)).trim()
  }

  const emittedBlocks: string[] = []
  let commitsGroup: Commit[] = []
  let savedKeyCommit: Commit | null = null
  let firstRelease = true
  let neverGenerated = true

  for (const commit of commits) {
    const transformed = await finalWriterOpts.transform(commit, finalContext)
    const enriched = transformed ? { ...commit, ...transformed, raw: commit } : null
    const keyCommit = enriched || commit

    if (typeof keyCommit.version === 'string' && semver.valid(keyCommit.version)) {
      neverGenerated = false
      if (!firstRelease || doFlush) {
        const rendered = await renderRelease(commitsGroup, savedKeyCommit)
        if (rendered) {
          emittedBlocks.push(rendered)
        }
      }
      commitsGroup = []
      firstRelease = false
      savedKeyCommit = keyCommit
    }

    if (enriched) {
      commitsGroup.push(enriched)
    }
  }

  if (doFlush || !neverGenerated) {
    const rendered = await renderRelease(commitsGroup, savedKeyCommit)
    if (rendered) {
      emittedBlocks.push(rendered)
    }
  }

  return emittedBlocks.length > 0 ? `${emittedBlocks.join('\n\n')}\n` : ''
}
