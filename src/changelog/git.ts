import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import semver from 'semver'
import type { ChangelogContext, HostOptions, RawGitCommit, RepositoryInfo } from './types.ts'

const TAG_PREFIX = 'tag: '
const END_OF_OPTIONS = '--end-of-options'
const COMMIT_DELIMITER = '---VARLET_COMMIT_DELIMITER_9f8e7d6c---'
const LOCAL_PATH_RE = /^(\/|\.\.?\/|[A-Za-z]:[\\/])/

const BRANCH_PATHS: Record<string, string[]> = {
  github: ['tree'],
  gitlab: ['-/tree'],
  bitbucket: ['src'],
  sourcehut: ['tree'],
  '': ['-/tree'],
}

const HOST_OPTIONS: Record<string, HostOptions> = {
  github: {
    issue: 'issues',
    commit: 'commit',
    compare: 'compare',
    referenceActions: ['close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved'],
    issuePrefixes: ['#', 'gh-'],
  },
  gitlab: {
    issue: '-/issues',
    commit: '-/commit',
    compare: '-/compare',
    referenceActions: ['close', 'closes', 'closed', 'closing', 'fix', 'fixes', 'fixed', 'fixing'],
    issuePrefixes: ['#'],
  },
  bitbucket: {
    issue: 'issues',
    commit: 'commits',
    compare: 'compare',
    referenceActions: [
      'close',
      'closes',
      'closed',
      'closing',
      'fix',
      'fixes',
      'fixed',
      'fixing',
      'resolve',
      'resolves',
      'resolved',
      'resolving',
    ],
    issuePrefixes: ['#'],
  },
}

export function execGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk)
    })

    child.on('error', (err) => {
      rejectPromise(err)
    })

    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf-8')
      if (code === 0) {
        resolvePromise(stdout)
      } else {
        const stderr = Buffer.concat(stderrChunks).toString('utf-8').trim()
        rejectPromise(new Error(stderr || `git ${args[0]} exited with code ${code}`))
      }
    })
  })
}

function getHostType(domain: string): string {
  if (domain.includes('github')) {
    return 'github'
  }
  if (domain.includes('gitlab')) {
    return 'gitlab'
  }
  if (domain.includes('bitbucket')) {
    return 'bitbucket'
  }
  if (domain.includes('git.sr.ht')) {
    return 'sourcehut'
  }
  return ''
}

function getDefaultHost(type: string): string {
  switch (type) {
    case 'github':
      return 'https://github.com'
    case 'gitlab':
      return 'https://gitlab.com'
    case 'bitbucket':
      return 'https://bitbucket.org'
    case 'sourcehut':
      return 'https://git.sr.ht'
    default:
      return ''
  }
}

function buildRepositoryUrl(type: string, host: string, owner: string, project: string, branch?: string): string {
  if (!host) {
    return ''
  }
  let treepath = ''
  if (branch) {
    treepath = type === 'bitbucket' ? `/src/${encodeURIComponent(branch)}` : `/tree/${encodeURIComponent(branch)}`
  }
  return `${host}/${owner}/${project}${treepath}`
}

export function parseHostedGitUrl(input: string): RepositoryInfo | null {
  if (!input || LOCAL_PATH_RE.test(input) || input.includes('\\')) {
    return null
  }

  // GitHub edge case without .git (optional /tree/<branch>)
  let matches = input.match(/^(?:https:\/\/)?github\.com\/([^/]+)\/([^/#]+)(?:\/tree\/[^/]+)?$/)
  if (matches && !matches[2].endsWith('.git')) {
    return {
      url: input,
      type: 'github',
      host: 'https://github.com',
      owner: matches[1],
      project: matches[2],
    }
  }

  // git+ssh and ssh urls
  matches = input.match(
    /^(?:(?:git\+)?ssh:\/\/(?:[^@]+@)?|[^@]+@)(?:www\.)?([^@:]+):([^/#]+(?:\/[^/#]+)?)\/([^/#]+)(?:#(.+))?/,
  )
  if (matches) {
    const type = getHostType(matches[1])
    const host = `https://${matches[1]}`
    const owner = matches[2]
    const project = matches[3].replace(/\.git$/, '')
    return {
      url: buildRepositoryUrl(type, host, owner, project, matches[4]),
      type,
      host,
      owner,
      project,
    }
  }

  // git+https and https urls to a branch page
  matches = input.match(
    /^(?:(?:git\+)?https|git):\/\/(?:[^@]+@)?(?:www\.)?([^@/]+)\/([^/#]+(?:\/[^/#]+)*?)\/([^/#]+)\/((?:-\/)?tree|src)\/([^/#]+)/,
  )
  if (matches) {
    const type = getHostType(matches[1])
    if (BRANCH_PATHS[type]?.includes(matches[4])) {
      const host = `http${type || input.includes('https://') ? 's' : ''}://${matches[1]}`
      const owner = matches[2]
      const project = matches[3].replace(/\.git$/, '')
      return {
        url: buildRepositoryUrl(type, host, owner, project, matches[5]),
        type,
        host,
        owner,
        project,
      }
    }
  }

  // git+https, https, and git urls
  matches = input.match(
    /^(?:(?:git\+)?https|git):\/\/(?:[^@]+@)?(?:www\.)?([^@/]+)\/([^/#]+(?:\/[^/#]+)*)\/([^/#]+)(?:#(.+))?$/,
  )
  if (matches) {
    const type = getHostType(matches[1])
    const host = `http${type || input.includes('https://') ? 's' : ''}://${matches[1]}`
    const owner = matches[2]
    const project = matches[3].replace(/\.git$/, '')
    return {
      url: buildRepositoryUrl(type, host, owner, project, matches[4]),
      type,
      host,
      owner,
      project,
    }
  }

  // shortcuts (e.g. github:owner/repo, owner/repo)
  matches = input.match(/^(?:([^@:]+):)?(?:[^@:]+@|[^@:]*:[^@:]+@)?([^/#]+(?:\/[^/#]+)?)\/([^/#]+)(?:#(.+))?/)
  if (matches) {
    const type = matches[1] || 'github'
    const host = getDefaultHost(type)
    const owner = matches[2]
    const project = matches[3].replace(/\.git$/, '')
    return {
      url: buildRepositoryUrl(type, host, owner, project, matches[4]),
      type,
      host,
      owner,
      project,
    }
  }

  // generic protocol url
  matches = input.match(/^\w+:\/\/([^/]+)(\/[^#]+)?/)
  if (matches) {
    const type = getHostType(matches[1])
    const host = `http${type || input.includes('https://') ? 's' : ''}://${matches[1]}`
    return {
      url: `${host}${matches[2]?.replace(/\/?\.git(?:[/?].*)?$/, '') || ''}`,
      type,
      host,
    }
  }

  return null
}

export function getHostOptions(repository?: RepositoryInfo | null, context?: ChangelogContext): HostOptions | null {
  const host = context?.host
  let type: string | undefined

  if (!host || host === repository?.host) {
    type = repository?.type
  } else {
    const match = host.match(/github|bitbucket|gitlab/i)
    type = match?.[0]?.toLowerCase()
  }

  if (type && type in HOST_OPTIONS) {
    return HOST_OPTIONS[type]
  }

  return null
}

function findPackageJson(startDir: string): Record<string, unknown> | null {
  let current = resolve(startDir)
  while (true) {
    const pkgPath = join(current, 'package.json')
    if (existsSync(pkgPath)) {
      const raw = readFileSync(pkgPath, 'utf-8').replace(/^\uFEFF/, '')
      return JSON.parse(raw) as Record<string, unknown>
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

export async function readPackageInfo(
  cwd: string,
): Promise<{ packageData: Record<string, unknown>; repository: RepositoryInfo | null }> {
  const pkg = findPackageJson(cwd) ?? {}

  let repositoryUrl: string | undefined
  if (typeof pkg.repository === 'string') {
    repositoryUrl = pkg.repository
  } else if (pkg.repository && typeof pkg.repository === 'object') {
    const repoObj = pkg.repository as { url?: unknown }
    if (typeof repoObj.url === 'string') {
      repositoryUrl = repoObj.url
    }
  }

  if (!repositoryUrl) {
    try {
      const remoteUrl = (await execGit(['config', '--get', '--', 'remote.origin.url'], cwd)).trim()
      if (remoteUrl) {
        repositoryUrl = remoteUrl
        const repoObj =
          pkg.repository && typeof pkg.repository === 'object' ? (pkg.repository as Record<string, unknown>) : {}
        pkg.repository = {
          ...repoObj,
          url: remoteUrl,
        }
      }
    } catch {
      // ignore missing remote
    }
  }

  const repository = repositoryUrl ? parseHostedGitUrl(repositoryUrl) : null

  return {
    packageData: pkg,
    repository,
  }
}

export async function getSemverTags(cwd: string): Promise<string[]> {
  let stdout: string
  try {
    stdout = await execGit(
      ['log', '--decorate', '--format=%D', '--no-color', '--date-order', END_OF_OPTIONS, 'HEAD'],
      cwd,
    )
  } catch {
    return []
  }

  const tags: string[] = []
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) {
      continue
    }
    for (const ref of line.split(', ')) {
      if (ref.startsWith(TAG_PREFIX)) {
        const tag = ref.slice(TAG_PREFIX.length)
        if (semver.valid(tag)) {
          tags.push(tag)
        }
      }
    }
  }

  return tags
}

function parseTagNames(gitTags: string): string[] {
  if (!gitTags) {
    return []
  }
  const inner = gitTags.trim().replace(/^\(/, '').replace(/\)$/, '')
  const tags: string[] = []
  for (const ref of inner.split(', ')) {
    const trimmed = ref.trim()
    if (trimmed.startsWith(TAG_PREFIX)) {
      tags.push(trimmed.slice(TAG_PREFIX.length))
    }
  }
  return tags
}

function parseGitLogRecords(stdout: string): RawGitCommit[] {
  const records: RawGitCommit[] = []
  const delimiterRe = new RegExp(`\\r?\\n${COMMIT_DELIMITER}(?:\\r?\\n|$)`)
  const chunks = stdout.split(delimiterRe)

  let index = 0
  for (const chunk of chunks) {
    if (!chunk) {
      continue
    }
    const firstNl = chunk.indexOf('\n')
    if (firstNl === -1) {
      continue
    }
    const secondNl = chunk.indexOf('\n', firstNl + 1)
    if (secondNl === -1) {
      continue
    }
    const thirdNl = chunk.indexOf('\n', secondNl + 1)
    if (thirdNl === -1) {
      continue
    }
    const fourthNl = chunk.indexOf('\n', thirdNl + 1)
    if (fourthNl === -1) {
      continue
    }

    const hash = chunk.slice(0, firstNl).replace(/\r$/, '')
    const parentsStr = chunk.slice(firstNl + 1, secondNl).replace(/\r$/, '')
    const gitTags = chunk.slice(secondNl + 1, thirdNl).replace(/\r$/, '')
    const committerDate = chunk.slice(thirdNl + 1, fourthNl).replace(/\r$/, '')
    const rawMessage = chunk.slice(fourthNl + 1)

    records.push({
      hash,
      parents: parentsStr ? parentsStr.split(' ').filter(Boolean) : [],
      gitTags,
      committerDate,
      rawMessage,
      index: index++,
    })
  }

  return records
}

function collectAncestors(
  startHash: string,
  commitByHash: Map<string, RawGitCommit>,
  stopAt?: Set<string>,
): { visited: Set<string>; hitStopNode: Set<string> } {
  const visited = new Set<string>()
  const hitStopNode = new Set<string>()
  const stack: string[] = [startHash]

  while (stack.length > 0) {
    const hash = stack.pop()!
    if (visited.has(hash)) {
      continue
    }
    if (stopAt?.has(hash)) {
      hitStopNode.add(hash)
      continue
    }
    const commit = commitByHash.get(hash)
    if (!commit) {
      continue
    }
    visited.add(hash)
    for (const parent of commit.parents) {
      if (!visited.has(parent)) {
        stack.push(parent)
      }
    }
  }

  return { visited, hitStopNode }
}

export async function getRawCommits(cwd: string, semverTags: string[], releaseCount: number): Promise<RawGitCommit[]> {
  try {
    await execGit(['rev-parse', '--verify', END_OF_OPTIONS, 'HEAD'], cwd)
  } catch {
    return []
  }

  const from = releaseCount > 0 ? semverTags[releaseCount - 1] : undefined
  let reverseTags = semverTags.slice().reverse()
  reverseTags.push('HEAD')

  if (from) {
    const fromIndex = reverseTags.indexOf(from)
    reverseTags = fromIndex !== -1 ? reverseTags.slice(fromIndex) : [from, 'HEAD']
  } else {
    reverseTags.unshift('')
  }

  const range = from ? `${from}..HEAD` : 'HEAD'
  const format = `%H%n%P%n%d%n%ci%n%B%n${COMMIT_DELIMITER}`
  const stdout = await execGit(['log', `--format=${format}`, END_OF_OPTIONS, range], cwd)
  const allCommits = parseGitLogRecords(stdout)

  if (allCommits.length === 0) {
    return []
  }

  const commitByHash = new Map<string, RawGitCommit>()
  const tagToHash = new Map<string, string>()

  for (const commit of allCommits) {
    commitByHash.set(commit.hash, commit)
    for (const tag of parseTagNames(commit.gitTags)) {
      if (!tagToHash.has(tag)) {
        tagToHash.set(tag, commit.hash)
      }
    }
  }

  const intervals: RawGitCommit[][] = []
  let prevAncestors = new Set<string>()

  for (let i = 1; i < reverseTags.length; i++) {
    const fromRef = reverseTags[i - 1]
    const toRef = reverseTags[i]

    const toHash = toRef === 'HEAD' ? allCommits[0]?.hash : tagToHash.get(toRef)
    const fromHash = fromRef ? tagToHash.get(fromRef) : undefined

    if (!toHash) {
      intervals.push([])
      continue
    }

    if (fromHash && fromHash === toHash) {
      intervals.push([])
      continue
    }

    let delta: Set<string>
    const { visited, hitStopNode } = collectAncestors(toHash, commitByHash, prevAncestors)

    if (!fromHash || prevAncestors.size === 0 || hitStopNode.has(fromHash)) {
      delta = visited
      for (const hash of visited) {
        prevAncestors.add(hash)
      }
    } else {
      // Side-branch tag fallback where fromHash is not an ancestor of toHash
      const fromAnc = collectAncestors(fromHash, commitByHash).visited
      const toAnc = collectAncestors(toHash, commitByHash).visited
      delta = new Set<string>()
      for (const hash of toAnc) {
        if (!fromAnc.has(hash)) {
          delta.add(hash)
        }
      }
      prevAncestors = toAnc
    }

    const intervalCommits: RawGitCommit[] = []
    for (const hash of delta) {
      const commit = commitByHash.get(hash)
      if (commit && commit.parents.length <= 1) {
        intervalCommits.push(commit)
      }
    }
    intervalCommits.sort((a, b) => a.index - b.index)
    intervals.push(intervalCommits)
  }

  intervals.reverse()
  return intervals.flat()
}
