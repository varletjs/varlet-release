import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { x as exec } from 'tinyexec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { changelog } from '../src/changelog'
import { parseHostedGitUrl } from '../src/changelog/git'
import { formatDate } from '../src/changelog/parser'
import { compareStrings } from '../src/changelog/writer'
import { cleanupSandbox, createSandbox, ensureDirSync } from './helpers/sandbox'

const promptsMock = vi.hoisted(() => {
  const spinner = vi.fn(() => ({
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
  }))
  return { spinner }
})

vi.mock('@clack/prompts', () => promptsMock)

vi.mock('tinyexec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('tinyexec')>()
  return {
    ...actual,
    x: (cmd: string, args: string[], opts?: any) => {
      const injectedOpts = {
        ...opts,
        nodeOptions: {
          cwd: process.cwd(),
          ...opts?.nodeOptions,
        },
      }
      const effectiveCwd = resolve(injectedOpts.nodeOptions.cwd)
      if (!effectiveCwd.startsWith(resolve(tmpdir()))) {
        throw new Error(
          `Safety guard: refusing to run "${cmd} ${args.join(' ')}" outside sandbox. cwd="${effectiveCwd}"`,
        )
      }
      return actual.x(cmd, args, injectedOpts)
    },
  }
})

function sanitizeChangelog(content: string) {
  return content.replace(/\d{4}-\d{2}-\d{2}/g, 'YYYY-MM-DD').replace(/\([a-z0-9]{7}\)/g, '(0000000)')
}

describe('changelog', () => {
  let testSandbox: string
  let testRepo: string

  beforeAll(async () => {
    testSandbox = createSandbox('varlet-changelog-test')
    testRepo = join(testSandbox, 'repo')
    ensureDirSync(testRepo)
    vi.spyOn(process, 'cwd').mockReturnValue(testRepo)

    await exec('git', ['init'])
    await exec('git', ['config', 'user.name', 'Tester'])
    await exec('git', ['config', 'user.email', 'test@example.com'])
    await exec('git', ['config', 'commit.gpgsign', 'false'])

    writeFileSync(
      join(testRepo, 'package.json'),
      JSON.stringify(
        {
          name: 'varlet-changelog-dummy',
          version: '1.0.0',
          repository: { url: 'https://github.com/varletjs/release' },
        },
        null,
        2,
      ),
    )

    await exec('git', ['add', '.'])
    await exec('git', ['commit', '-m', 'chore: initial commit', '--date=2024-01-01T00:00:00Z'], {
      nodeOptions: {
        env: {
          ...process.env,
          GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
          GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
          TZ: 'UTC',
        },
      },
    })

    const commits = [
      { msg: 'feat: add test feature\n\n#1', date: '2024-01-02T00:00:00Z' },
      { msg: 'fix: handle error', date: '2024-01-03T00:00:00Z' },
      { msg: 'perf: improve speed', date: '2024-01-04T00:00:00Z' },
      { msg: 'revert: revert feat', date: '2024-01-05T00:00:00Z' },
      { msg: 'refactor: clean codebase', date: '2024-01-06T00:00:00Z' },
      { msg: 'docs: update readme', date: '2024-01-07T00:00:00Z' },
      { msg: 'style: format code', date: '2024-01-08T00:00:00Z' },
      { msg: 'test: add unit test', date: '2024-01-09T00:00:00Z' },
      { msg: 'build: update vite', date: '2024-01-10T00:00:00Z' },
      { msg: 'ci: update github actions', date: '2024-01-11T00:00:00Z' },
      { msg: 'feat!: breaking change new API', date: '2024-01-12T00:00:00Z' },
      {
        msg: 'fix(sub)!: breaking bug',
        date: '2024-01-13T00:00:00Z',
      },
      {
        msg: 'refactor: breaking text for body\n\nBREAKING CHANGES:\nhello',
        date: '2024-01-13T00:00:00Z',
      },
    ]

    for (const { msg, date } of commits) {
      writeFileSync(join(testRepo, 'test.txt'), msg)
      await exec('git', ['add', '.'])
      await exec('git', ['commit', '-m', msg, `--date=${date}`], {
        nodeOptions: {
          env: {
            ...process.env,
            GIT_COMMITTER_DATE: date,
            GIT_AUTHOR_DATE: date,
            TZ: 'UTC',
          },
        },
      })
    }
  })

  afterAll(() => {
    cleanupSandbox(testSandbox)
  })

  it('should generate changelog and match snapshot', async () => {
    await changelog({ cwd: testRepo })
    const filePath = join(testRepo, 'CHANGELOG.md')
    expect(existsSync(filePath)).toBe(true)

    const content = readFileSync(filePath, 'utf-8')
    const sanitizedContent = sanitizeChangelog(content)
    expect(sanitizedContent).toMatchSnapshot()

    expect(sanitizedContent).toContain('### Features')
    expect(sanitizedContent).toContain('### Bug Fixes')
    expect(sanitizedContent).toContain('### Performance Improvements')
    expect(sanitizedContent).toContain('### Reverts')
    expect(sanitizedContent).toContain('### Refactoring')
    expect(sanitizedContent).toContain('BREAKING CHANGES')

    expect(sanitizedContent).not.toContain('### Documentation')
    expect(sanitizedContent).not.toContain('### Styles')
    expect(sanitizedContent).not.toContain('### Tests')
    expect(sanitizedContent).not.toContain('### Build System')
    expect(sanitizedContent).not.toContain('### Continuous Integration')
  })

  it('should generate changelog with custom file name', async () => {
    const customFileName = 'CUSTOM_CHANGELOG.md'
    await changelog({ cwd: testRepo, file: customFileName })
    const filePath = join(testRepo, customFileName)
    expect(existsSync(filePath)).toBe(true)
  })

  it.each([
    {
      name: 'includes only feat and fix when showTypes is narrowed',
      options: { showTypes: ['feat', 'fix'] as const, file: 'custom-types.md' },
      present: ['### Features', '### Bug Fixes'],
      absent: ['### Performance Improvements', '### Reverts', '### Refactoring'],
    },
    {
      name: 'includes all groups when showTypes contains every supported type',
      options: {
        showTypes: ['feat', 'fix', 'perf', 'revert', 'refactor', 'docs', 'style', 'test', 'build', 'ci'] as const,
        file: 'all-types.md',
      },
      present: [
        '### Features',
        '### Bug Fixes',
        '### Performance Improvements',
        '### Reverts',
        '### Refactoring',
        '### Documentation',
        '### Styles',
        '### Tests',
        '### Build System',
        '### Continuous Integration',
      ],
      absent: [],
    },
  ])('should $name', async ({ options, present, absent }) => {
    await changelog({ cwd: testRepo, ...options })
    const content = readFileSync(join(testRepo, options.file), 'utf-8')
    const sanitizedContent = sanitizeChangelog(content)

    for (const heading of present) {
      expect(sanitizedContent).toContain(heading)
    }
    for (const heading of absent) {
      expect(sanitizedContent).not.toContain(heading)
    }
  })

  it('should include breaking changes even when type is not in showTypes', async () => {
    await changelog({ cwd: testRepo, showTypes: ['feat'], file: 'breaking-test.md' })
    const filePath = join(testRepo, 'breaking-test.md')
    const content = readFileSync(filePath, 'utf-8')
    const sanitizedContent = sanitizeChangelog(content)

    // feat should be included
    expect(sanitizedContent).toContain('### Features')
    // fix with breaking change should be included even though fix is not in showTypes
    // Note: scope is shown as **sub:** in bold, and type prefix is removed
    expect(sanitizedContent).toContain('**sub:**')
    expect(sanitizedContent).toContain('breaking bug')
    // feat! breaking change should be included
    expect(sanitizedContent).toContain('breaking change new API')
    // perf should not be included
    expect(sanitizedContent).not.toContain('### Performance Improvements')
  })

  it('should link issue references in commit subject', async () => {
    await changelog({ cwd: testRepo, showTypes: ['feat'], file: 'issue-link-test.md' })
    const filePath = join(testRepo, 'issue-link-test.md')
    const content = readFileSync(filePath, 'utf-8')

    // Check that #1 is linked
    expect(content).toMatch(/\[#1\]\(.*?\/issues\/1\)/)
  })

  it('should handle commits with scope', async () => {
    await changelog({ cwd: testRepo, showTypes: ['fix'], file: 'scope-test.md' })
    const filePath = join(testRepo, 'scope-test.md')
    const content = readFileSync(filePath, 'utf-8')
    const sanitizedContent = sanitizeChangelog(content)

    // fix(sub) should show scope in bold format: **sub:**
    expect(sanitizedContent).toContain('**sub:**')
    expect(sanitizedContent).toContain('breaking bug')
  })

  it('should handle empty scope asterisk', async () => {
    // The transform function should convert scope="*" to empty string
    // This is implicitly tested by ensuring no "*:" appears in output
    await changelog({ cwd: testRepo, file: 'asterisk-test.md' })
    const filePath = join(testRepo, 'asterisk-test.md')
    const content = readFileSync(filePath, 'utf-8')

    // Should not have "*:" as scope
    expect(content).not.toContain('(*):')
  })

  it('should generate short hash from full hash', async () => {
    await changelog({ cwd: testRepo, file: 'hash-test.md' })
    const filePath = join(testRepo, 'hash-test.md')
    const content = readFileSync(filePath, 'utf-8')

    // Commits should have 7-character short hash in the commit links
    expect(content).toMatch(/\[.*?\]\(.*?\/commit\/[a-f0-9]+\)/)
    // Should not have full 40-character hash visible in the main text (only in URLs)
    const sanitizedContent = content.replace(/\[.*?\]\(.*?\/commit\/[a-f0-9]+\)/g, '')
    expect(sanitizedContent).not.toMatch(/[a-f0-9]{40}/)
  })

  it('should handle revert commits', async () => {
    await changelog({ cwd: testRepo, showTypes: ['revert'], file: 'revert-test.md' })
    const filePath = join(testRepo, 'revert-test.md')
    const content = readFileSync(filePath, 'utf-8')
    const sanitizedContent = sanitizeChangelog(content)

    expect(sanitizedContent).toContain('### Reverts')
    // Note: type prefix is removed, so we only see the subject
    expect(sanitizedContent).toContain('revert feat')
  })

  it('should reject when the output stream fails', async () => {
    await expect(changelog({ cwd: testRepo, file: 'nonexistent-dir/CHANGELOG.md' })).rejects.toThrow()
  })
})

describe('changelog breaking changes extraction', () => {
  let breakingSandbox: string
  let breakingRepo: string

  beforeAll(async () => {
    breakingSandbox = createSandbox('varlet-changelog-breaking-test')
    breakingRepo = join(breakingSandbox, 'repo')
    ensureDirSync(breakingRepo)

    const gitOpts = { nodeOptions: { cwd: breakingRepo } }
    await exec('git', ['init'], gitOpts)
    await exec('git', ['config', 'user.name', 'Tester'], gitOpts)
    await exec('git', ['config', 'user.email', 'test@example.com'], gitOpts)
    await exec('git', ['config', 'commit.gpgsign', 'false'], gitOpts)

    writeFileSync(
      join(breakingRepo, 'package.json'),
      JSON.stringify(
        {
          name: 'varlet-changelog-breaking-dummy',
          version: '1.0.0',
          repository: { url: 'https://github.com/varletjs/release' },
        },
        null,
        2,
      ),
    )

    await exec('git', ['add', '.'], gitOpts)
    await exec(
      'git',
      [
        'commit',
        '-m',
        'refactor!: drop legacy API\n\nCloses #123\n\nBREAKING CHANGES: the legacy API has been removed\nSigned-off-by: Jane <jane@example.com>',
      ],
      gitOpts,
    )

    writeFileSync(join(breakingRepo, 'test.txt'), 'change config format')
    await exec('git', ['add', '.'], gitOpts)
    await exec(
      'git',
      [
        'commit',
        '-m',
        'feat!: change config format\n\nBREAKING CHANGES:\nconfig file format changed.\nRead the migration guide before upgrading.',
      ],
      gitOpts,
    )
  })

  afterAll(() => {
    cleanupSandbox(breakingSandbox)
  })

  it('should not swallow subsequent footers into breaking change text', async () => {
    await changelog({ cwd: breakingRepo, file: 'breaking-footer.md' })
    const content = readFileSync(join(breakingRepo, 'breaking-footer.md'), 'utf-8')

    expect(content).toContain('the legacy API has been removed')
    // BREAKING CHANGES 之后的其他 footer(如 Signed-off-by)不应并入 breaking 描述
    expect(content).not.toContain('Signed-off-by')
  })

  it('should keep multi-line breaking change descriptions', async () => {
    await changelog({ cwd: breakingRepo, file: 'breaking-multiline.md' })
    const content = readFileSync(join(breakingRepo, 'breaking-multiline.md'), 'utf-8')

    // 多行 breaking 描述中不含 footer token,应完整保留
    expect(content).toContain('config file format changed.')
    expect(content).toContain('Read the migration guide before upgrading.')
  })
})

describe('changelog multi-release, reverts, and options', () => {
  let multiSandbox: string
  let multiRepo: string

  async function commitWithDate(repo: string, content: string, msg: string, date: string) {
    writeFileSync(join(repo, 'file.txt'), content)
    const gitOpts = {
      nodeOptions: {
        cwd: repo,
        env: {
          ...process.env,
          GIT_COMMITTER_DATE: date,
          GIT_AUTHOR_DATE: date,
          TZ: 'UTC',
        },
      },
    }
    await exec('git', ['add', '.'], gitOpts)
    await exec('git', ['commit', '-m', msg, `--date=${date}`], gitOpts)
    return (await exec('git', ['rev-parse', 'HEAD'], gitOpts)).stdout.trim()
  }

  beforeAll(async () => {
    multiSandbox = createSandbox('varlet-changelog-multi-test')
    multiRepo = join(multiSandbox, 'repo')
    ensureDirSync(multiRepo)

    const gitOpts = { nodeOptions: { cwd: multiRepo } }
    await exec('git', ['init'], gitOpts)
    await exec('git', ['config', 'user.name', 'Tester'], gitOpts)
    await exec('git', ['config', 'user.email', 'test@example.com'], gitOpts)
    await exec('git', ['config', 'commit.gpgsign', 'false'], gitOpts)

    // Use remote.origin.url fallback (no repository field in package.json)
    await exec('git', ['remote', 'add', 'origin', 'https://github.com/varletjs/release.git'], gitOpts)
    writeFileSync(join(multiRepo, 'package.json'), JSON.stringify({ name: 'multi-dummy', version: '1.0.0' }, null, 2))

    // Initial release v0.1.0 (compare URL should use initial commit hash)
    await commitWithDate(multiRepo, 'init', 'feat: init project', '2024-01-01T10:00:00Z')
    await exec('git', ['tag', 'v0.1.0'], gitOpts)

    // Patch release v0.1.1 with an old feature we will revert in v1.0.0, plus a same-release revert pair
    await commitWithDate(multiRepo, 'old-feat', 'feat: old feature', '2024-01-02T10:00:00Z')
    const sameReleaseFeatHash = await commitWithDate(
      multiRepo,
      'temp-feat',
      'feat: temporary feature',
      '2024-01-02T11:00:00Z',
    )
    await commitWithDate(
      multiRepo,
      'revert-temp',
      `revert: "feat: temporary feature"\n\nThis reverts commit ${sameReleaseFeatHash}.`,
      '2024-01-02T12:00:00Z',
    )
    // Commit at 02:00+08:00 -> previous day in UTC
    await commitWithDate(multiRepo, 'tz', 'fix: timezone date fix', '2024-01-04T02:00:00+08:00')
    await exec('git', ['tag', 'v0.1.1'], gitOpts)

    // Empty release v0.1.2 (only chore commit)
    await commitWithDate(multiRepo, 'chore-only', 'chore: bump', '2024-01-05T10:00:00Z')
    await exec('git', ['tag', 'v0.1.2'], gitOpts)

    // Major release v1.0.0 reverting old feature from v0.1.1 + sorting test + non-action issue ref
    const oldFeatHash = (
      await exec('git', ['log', '--grep=feat: old feature', '--format=%H', '-n', '1'], gitOpts)
    ).stdout.trim()
    await commitWithDate(
      multiRepo,
      'revert-old',
      `revert: "feat: old feature"\n\nThis reverts commit ${oldFeatHash}.`,
      '2024-01-06T10:00:00Z',
    )
    await commitWithDate(multiRepo, 'c1', 'feat: cli update', '2024-01-06T11:00:00Z')
    await commitWithDate(multiRepo, 'c2', 'feat: DateInput support', '2024-01-06T12:00:00Z')
    await commitWithDate(multiRepo, 'c3', 'feat: 中文特性', '2024-01-06T13:00:00Z')
    await commitWithDate(multiRepo, 'c4', 'feat: with footer ref\n\n#99', '2024-01-06T14:00:00Z')
    await exec('git', ['tag', 'v1.0.0'], gitOpts)

    // Unreleased commit after v1.0.0 tag
    await commitWithDate(multiRepo, 'unreleased', 'feat: unreleased feature', '2024-01-07T10:00:00Z')
  })

  afterAll(() => {
    cleanupSandbox(multiSandbox)
  })

  it('handles multi-release tags, compare URLs, heading levels, and no leading blank line', async () => {
    await changelog({ cwd: multiRepo, file: 'multi.md' })
    const content = readFileSync(join(multiRepo, 'multi.md'), 'utf-8')

    // No leading blank line when HEAD has commits after the latest tag matching package.json version
    expect(content.startsWith('# [1.0.0]')).toBe(true)
    // Heading levels: major/minor = #, patch = ##
    expect(content).toContain('# [1.0.0](https://github.com/varletjs/release/compare/v0.1.2...v1.0.0) (2024-01-06)')
    expect(content).toContain('## [0.1.2](https://github.com/varletjs/release/compare/v0.1.1...v0.1.2) (2024-01-05)')
    expect(content).toContain('## [0.1.1](https://github.com/varletjs/release/compare/v0.1.0...v0.1.1) (2024-01-03)')
    expect(content).toMatch(
      /# \[0\.1\.0\]\(https:\/\/github\.com\/varletjs\/release\/compare\/[a-f0-9]{40}\.\.\.v0\.1\.0\) \(2024-01-01\)/,
    )
    // Non-action reference formatted with ", closes"
    expect(content).toContain(', closes [#99](https://github.com/varletjs/release/issues/99)')
  })

  it('filters same-release reverted pairs and keeps cross-release reverts', async () => {
    await changelog({ cwd: multiRepo, file: 'reverts.md' })
    const content = readFileSync(join(multiRepo, 'reverts.md'), 'utf-8')

    expect(content).not.toContain('temporary feature')
    expect(content).toContain('### Reverts')
    expect(content).toContain('feat: old feature')
  })

  it('respects releaseCount and outputUnreleased options', async () => {
    await changelog({ cwd: multiRepo, releaseCount: 1, outputUnreleased: true, file: 'unreleased.md' })
    const unreleased = readFileSync(join(multiRepo, 'unreleased.md'), 'utf-8')
    expect(unreleased).toContain('Unreleased')
    expect(unreleased).toContain('unreleased feature')
    expect(unreleased).not.toContain('init project')

    await changelog({ cwd: multiRepo, releaseCount: 1, outputUnreleased: false, file: 'no-unreleased.md' })
    const noUnreleased = readFileSync(join(multiRepo, 'no-unreleased.md'), 'utf-8')
    expect(noUnreleased).toBe('')

    await changelog({ cwd: multiRepo, releaseCount: 2, outputUnreleased: false, file: 'latest-release.md' })
    const latestRelease = readFileSync(join(multiRepo, 'latest-release.md'), 'utf-8')
    expect(latestRelease.startsWith('# [1.0.0]')).toBe(true)
    expect(latestRelease).not.toContain('Unreleased')
    expect(latestRelease).not.toContain('init project')
  })

  it('sorts commits deterministically with en collation', async () => {
    await changelog({ cwd: multiRepo, releaseCount: 2, file: 'sort.md' })
    const content = readFileSync(join(multiRepo, 'sort.md'), 'utf-8')
    const cliIdx = content.indexOf('cli update')
    const dateInputIdx = content.indexOf('DateInput support')
    const cjkIdx = content.indexOf('中文特性')

    expect(cliIdx).toBeGreaterThan(-1)
    expect(dateInputIdx).toBeGreaterThan(cliIdx)
    expect(cjkIdx).toBeGreaterThan(dateInputIdx)
    expect(compareStrings('cli', 'DateInput')).toBeLessThan(0)
  })

  it('supports writerOpt overrides for headerPartial, transform, and template', async () => {
    await changelog({
      cwd: multiRepo,
      releaseCount: 2,
      file: 'custom-writer.md',
      writerOpt: {
        headerPartial: (ctx) => `## Custom ${ctx.version}`,
        transform: (commit) => ({
          ...commit,
          type: commit.type === 'feat' ? 'Custom Features' : null,
          shortHash: commit.hash?.slice(0, 7),
        }),
      },
    })
    const customHeader = readFileSync(join(multiRepo, 'custom-writer.md'), 'utf-8')
    expect(customHeader).toContain('## Custom 1.0.0')
    expect(customHeader).toContain('### Custom Features')

    await changelog({
      cwd: multiRepo,
      releaseCount: 2,
      file: 'custom-template.md',
      writerOpt: {
        template: (ctx) => `RELEASE:${ctx.version}`,
      },
    })
    expect(readFileSync(join(multiRepo, 'custom-template.md'), 'utf-8').trim()).toBe('RELEASE:1.0.0')
  })

  it('parses hosted git urls and ignores local paths', () => {
    expect(parseHostedGitUrl('https://github.com/varletjs/release')).toEqual({
      url: 'https://github.com/varletjs/release',
      type: 'github',
      host: 'https://github.com',
      owner: 'varletjs',
      project: 'release',
    })
    expect(parseHostedGitUrl('git+https://github.com/varletjs/release.git')).toEqual({
      url: 'https://github.com/varletjs/release',
      type: 'github',
      host: 'https://github.com',
      owner: 'varletjs',
      project: 'release',
    })
    expect(parseHostedGitUrl('git@github.com:varletjs/release.git')).toEqual({
      url: 'https://github.com/varletjs/release',
      type: 'github',
      host: 'https://github.com',
      owner: 'varletjs',
      project: 'release',
    })
    expect(parseHostedGitUrl('https://gitlab.com/group/subgroup/repo.git')).toEqual({
      url: 'https://gitlab.com/group/subgroup/repo',
      type: 'gitlab',
      host: 'https://gitlab.com',
      owner: 'group/subgroup',
      project: 'repo',
    })
    expect(parseHostedGitUrl('https://bitbucket.org/team/repo.git')).toEqual({
      url: 'https://bitbucket.org/team/repo',
      type: 'bitbucket',
      host: 'https://bitbucket.org',
      owner: 'team',
      project: 'repo',
    })
    expect(parseHostedGitUrl('/tmp/local/remote.git')).toBeNull()
    expect(parseHostedGitUrl('C:\\temp\\remote.git')).toBeNull()
    expect(parseHostedGitUrl('./remote.git')).toBeNull()
    expect(formatDate('2024-01-04T02:00:00+08:00')).toBe('2024-01-03')
  })
})
