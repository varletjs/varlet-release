import type { ChangelogContext, Commit, CommitReference } from './types.ts'

export function joinUrl(...parts: Array<string | undefined | null>): string {
  return parts.reduce<string>((acc, part) => {
    if (!part) {
      return acc
    }
    const segment = part.replace(/^\/+|\/+$/g, '')
    return acc ? `${acc}/${segment}` : segment
  }, '')
}

export function repositoryUrl(context: ChangelogContext): string {
  if (context.repository) {
    return joinUrl(context.host, context.owner, context.repository)
  }
  return context.repoUrl || ''
}

export function referenceRepositoryUrl(context: ChangelogContext, ref: CommitReference): string {
  if (!context.repository) {
    return context.repoUrl || ''
  }
  if (ref.repository) {
    return joinUrl(context.host, ref.owner, ref.repository)
  }
  return joinUrl(context.host, context.owner, context.repository)
}

export function compareUrl(context: ChangelogContext): string {
  const previousTag = encodeURIComponent(context.previousTag || '')
  const currentTag = encodeURIComponent(context.currentTag || '')
  return joinUrl(repositoryUrl(context), context.compare || 'compare', `${previousTag}...${currentTag}`)
}

export function formatReferenceLabel(ref: CommitReference): string {
  return `${ref.owner ? `${ref.owner}/` : ''}${ref.repository || ''}${ref.issue ? `${ref.prefix || '#'}${ref.issue}` : ''}`
}

function joinWords(...values: Array<string | undefined | null | false>): string {
  return values
    .map((v) => (v ? v.trim() : ''))
    .filter(Boolean)
    .join(' ')
}

function formatListItem(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) {
    return ''
  }
  const formatted = trimmed
    .split(/\r?\n/)
    .map((line, index) => (index > 0 && line ? `  ${line}` : line))
    .join('\n')
  return `* ${formatted}`
}

export function headerPartial(context: ChangelogContext): string {
  const { isPatch, linkCompare, version, title, date } = context
  const versionText = linkCompare ? `[${version}](${compareUrl(context)})` : version
  const level = isPatch ? 2 : 1
  const text = joinWords(versionText, title ? `"${title}"` : '', date ? `(${date})` : '')
  return `${'#'.repeat(level)} ${text}`
}

export function preamblePartial(context: ChangelogContext): string {
  return context.preamble || ''
}

export function commitPartial(context: ChangelogContext, commit: Commit): string {
  const { linkReferences, issue = 'issues', commit: commitUrlPath = 'commits' } = context
  const { scope, subject, header, shortHash, hash, references } = commit

  const commitLink = hash
    ? linkReferences
      ? `([${shortHash}](${joinUrl(repositoryUrl(context), commitUrlPath, hash)}))`
      : shortHash || ''
    : ''

  const renderedReferences = (references || [])
    .map((ref) => {
      const label = formatReferenceLabel(ref)
      if (!label) {
        return ''
      }
      if (linkReferences) {
        return `[${label}](${joinUrl(referenceRepositoryUrl(context, ref), issue, ref.issue)})`
      }
      return label
    })
    .filter(Boolean)
    .join(' ')

  const mainLine = joinWords(scope ? `**${scope}:**` : '', subject || header || '', commitLink)
  return renderedReferences ? `${mainLine}, closes ${renderedReferences}` : mainLine
}

export function footerPartial(context: ChangelogContext): string {
  const { noteGroups } = context
  if (!noteGroups?.length) {
    return ''
  }
  return noteGroups
    .map((group) => {
      const items = group.notes
        .map((note) => formatListItem(joinWords(note.commit?.scope ? `**${note.commit.scope}:**` : '', note.text)))
        .filter(Boolean)
      if (!items.length) {
        return ''
      }
      return `### ${group.title}\n\n${items.join('\n')}`
    })
    .filter(Boolean)
    .join('\n\n')
}

export function defaultTemplate(context: ChangelogContext): string {
  const {
    headerPartial: renderHeader = headerPartial,
    preamblePartial: renderPreamble = preamblePartial,
    commitPartial: renderCommit = commitPartial,
    footerPartial: renderFooter = footerPartial,
    commitGroups,
  } = context

  const blocks: string[] = []

  const header = renderHeader(context)
  if (header) {
    blocks.push(header)
  }

  const preamble = renderPreamble(context)
  if (preamble) {
    blocks.push(preamble)
  }

  const footer = renderFooter(context)
  if (footer) {
    blocks.push(footer)
  }

  if (commitGroups) {
    for (const group of commitGroups) {
      if (!group.commits?.length) {
        continue
      }
      const items: string[] = [`### ${group.title}`, '']
      for (const commit of group.commits) {
        const rendered = renderCommit(context, commit)
        if (rendered) {
          items.push(`* ${rendered}`)
        }
      }
      blocks.push(items.join('\n'))
    }
  }

  return blocks.join('\n\n')
}
