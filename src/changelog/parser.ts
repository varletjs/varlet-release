import type { Commit, CommitNote, CommitReference, HostOptions, RawGitCommit } from './types.ts'

const HEADER_PATTERN = /^([^\s:()!]*)(?:\((.*)\))?: (.*)$/
const REVERT_PATTERN = /^(?:Revert|revert:)\s"?([\s\S]+?)"?\s*This reverts commit (\w{7,40})\b/i
const DEFAULT_VERSION_REGEX = /tag:\s*[v=]?(.*?)[,)]/gi
// Keep singular 'BREAKING CHANGE' to match conventional-changelog-angular behavior
const NOTE_KEYWORDS = ['BREAKING CHANGE']
const DEFAULT_ISSUE_PREFIXES = ['#']
const DEFAULT_REFERENCE_ACTIONS = [
  'close',
  'closes',
  'closed',
  'fix',
  'fixes',
  'fixed',
  'resolve',
  'resolves',
  'resolved',
]
const URL_REGEX = /\b(?:https?):\/\/(?:www\.)?([-a-zA-Z0-9@:%_+.~#?&//=])+\b/
const MENTIONS_REGEX = /@([\w-]+)/g
const GPG_LINE_RE = /^\s*gpg:/
const NON_NEWLINE_RE = /[^\r\n]/

export function formatDate(date: string | Date): string {
  return new Date(date).toISOString().slice(0, 10)
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function joinOr(parts: string[]): string {
  return parts
    .map((val) => escapeRegExp(val.trim()))
    .filter(Boolean)
    .join('|')
}

function trimNewLines(input: string): string {
  const match = input.match(NON_NEWLINE_RE)
  if (typeof match?.index !== 'number') {
    return ''
  }
  const firstIndex = match.index
  let lastIndex = input.length - 1
  while (input[lastIndex] === '\r' || input[lastIndex] === '\n') {
    lastIndex--
  }
  return input.substring(firstIndex, lastIndex + 1)
}

function appendLine(src: string | null, line: string | undefined): string {
  return src ? `${src}\n${line || ''}` : line || ''
}

function matchVersionTag(gitTags: string): string | null {
  DEFAULT_VERSION_REGEX.lastIndex = 0
  for (const [, tag] of gitTags.matchAll(DEFAULT_VERSION_REGEX)) {
    if (tag) {
      return tag
    }
  }
  return null
}

function createParserRegexes(hostOptions?: HostOptions | null) {
  const issuePrefixes = hostOptions?.issuePrefixes?.length ? hostOptions.issuePrefixes : DEFAULT_ISSUE_PREFIXES
  const referenceActions = hostOptions?.referenceActions?.length
    ? hostOptions.referenceActions
    : DEFAULT_REFERENCE_ACTIONS

  const noteKeywordsSelection = joinOr(NOTE_KEYWORDS)
  const notes = new RegExp(`^(?:\\*\\s+)?(${noteKeywordsSelection}):\\s*(.*)`, 'i')

  const repositoryChar = '[\\w-\\.\\/]'
  const prefixesSelection = joinOr(issuePrefixes)
  const referenceParts = new RegExp(
    `.*?(?<!${repositoryChar})(?:(${repositoryChar}+)(?!${repositoryChar}))?(${prefixesSelection})((?=[\\w-]*\\d)[\\w-]+)(?=\\s|$|[,;.)\\]])`,
    'giy',
  )

  const joinedActions = joinOr(referenceActions)
  const nextKeyword = `(?<!\\w)(?:${joinedActions})(?!\\w)`
  const references = new RegExp(`(?<!\\w)(${joinedActions})(?:\\s+(.*?))(?=${nextKeyword}|$)`, 'gi')
  const footerReferences = new RegExp(`(?<!\\w)(${joinedActions}):?(?:\\s+(.*?))(?=${nextKeyword}|$)`, 'gi')

  const issuePrefixSeparator = `|\\s+(?:${prefixesSelection})`
  const footerToken = new RegExp(`^(?:BREAKING CHANGE|[\\w-]+)(?::\\s+${issuePrefixSeparator}).+`, 'i')

  return {
    notes,
    referenceParts,
    references,
    footerReferences,
    footerToken,
  }
}

export function createCommitParser(hostOptions?: HostOptions | null): (raw: RawGitCommit) => Commit {
  const regexes = createParserRegexes(hostOptions)

  function parseReference(input: string, action: string | null): CommitReference | null {
    if (URL_REGEX.test(input)) {
      return null
    }
    const matches = regexes.referenceParts.exec(input)
    if (!matches) {
      return null
    }
    const raw = matches[0]
    let repository: string | null = matches[1] || null
    const prefix = matches[2]
    const issue = matches[3]
    let owner: string | null = null

    if (repository) {
      const slashIndex = repository.indexOf('/')
      if (slashIndex !== -1) {
        owner = repository.slice(0, slashIndex)
        repository = repository.slice(slashIndex + 1)
      }
    }

    return {
      raw,
      action,
      owner,
      repository,
      prefix,
      issue,
    }
  }

  function parseReferences(input: string, isFooterToken = false): CommitReference[] {
    const regex = isFooterToken ? regexes.footerReferences : regexes.references
    regex.lastIndex = 0

    const sentences: Array<[string | null, string]> = []
    let lastIndex = 0

    while (true) {
      const matches = regex.exec(input)
      if (!matches) {
        break
      }
      sentences.push([null, input.slice(lastIndex, matches.index)], [matches[1] || null, matches[2] || ''])
      lastIndex = regex.lastIndex
    }
    sentences.push([null, input.slice(lastIndex)])

    const result: CommitReference[] = []
    for (const [action, sentence] of sentences) {
      regexes.referenceParts.lastIndex = 0
      while (true) {
        const ref = parseReference(sentence, action)
        if (!ref) {
          break
        }
        result.push(ref)
      }
    }

    return result
  }

  return function parseCommit(raw: RawGitCommit): Commit {
    const commit: Commit = {
      merge: null,
      revert: null,
      header: null,
      body: null,
      footer: null,
      notes: [],
      mentions: [],
      references: [],
      type: null,
      scope: null,
      subject: null,
      hash: raw.hash,
      gitTags: raw.gitTags,
      committerDate: raw.committerDate ? formatDate(raw.committerDate) : null,
    }

    const version = matchVersionTag(raw.gitTags)
    if (version) {
      commit.version = version
    }

    const input = raw.rawMessage
    if (!input.trim()) {
      return commit
    }

    const lines = trimNewLines(input)
      .split(/\r?\n/)
      .filter((line) => !GPG_LINE_RE.test(line))

    let lineIndex = 0

    // Header
    const header = lines[lineIndex++]
    if (header) {
      commit.header = header
      const headerMatch = header.match(HEADER_PATTERN)
      if (headerMatch) {
        commit.type = headerMatch[1] || null
        commit.scope = headerMatch[2] || null
        commit.subject = headerMatch[3] || null
      }
      commit.references = parseReferences(header)
    }

    // Body, notes, and footer
    let isBody = true

    const parseNotes = (): boolean => {
      if (lineIndex >= lines.length) {
        return false
      }
      const matches = lines[lineIndex].match(regexes.notes)
      if (!matches) {
        return false
      }
      const note: CommitNote = {
        title: matches[1],
        text: matches[2],
      }
      commit.notes.push(note)
      commit.footer = appendLine(commit.footer, lines[lineIndex])
      lineIndex++

      while (lineIndex < lines.length) {
        if (parseNotes()) {
          return true
        }
        const currentLine = lines[lineIndex]
        const isFooterToken = regexes.footerToken.test(currentLine)
        commit.references.push(...parseReferences(currentLine, isFooterToken))
        if (!isFooterToken) {
          note.text = appendLine(note.text, currentLine)
        }
        commit.footer = appendLine(commit.footer, currentLine)
        lineIndex++
        if (isFooterToken) {
          break
        }
      }
      return true
    }

    while (lineIndex < lines.length) {
      if (parseNotes()) {
        isBody = false
        continue
      }
      const currentLine = lines[lineIndex]
      const isFooterToken = regexes.footerToken.test(currentLine)
      const isStillBody = !isFooterToken && isBody
      commit.references.push(...parseReferences(currentLine, isFooterToken))
      if (isStillBody) {
        commit.body = appendLine(commit.body, currentLine)
      } else {
        commit.footer = appendLine(commit.footer, currentLine)
      }
      lineIndex++
      if (!isStillBody) {
        isBody = false
      }
    }

    // Mentions
    MENTIONS_REGEX.lastIndex = 0
    while (true) {
      const mentionMatch = MENTIONS_REGEX.exec(input)
      if (!mentionMatch) {
        break
      }
      commit.mentions.push(mentionMatch[1])
    }

    // Revert
    const revertMatch = input.match(REVERT_PATTERN)
    if (revertMatch) {
      commit.revert = {
        header: revertMatch[1] || null,
        hash: revertMatch[2] || null,
      }
    }

    // Cleanup
    if (commit.body) {
      commit.body = trimNewLines(commit.body)
    }
    if (commit.footer) {
      commit.footer = trimNewLines(commit.footer)
    }
    for (const note of commit.notes) {
      note.text = trimNewLines(note.text)
    }

    // Deduplicate references
    const seen = new Set<string>()
    commit.references = commit.references.filter(({ action, owner, repository, prefix, issue }) => {
      const uid = `${action || ''} ${owner || ''}/${repository || ''}${prefix}${issue}`.toLowerCase()
      if (seen.has(uid)) {
        return false
      }
      seen.add(uid)
      return true
    })

    return commit
  }
}
