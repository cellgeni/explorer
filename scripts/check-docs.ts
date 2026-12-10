// Checks the repository's Markdown (docs/README.md, Writing These Docs):
//
// - a relative link names a file or folder that exists, and a link to a
//   heading names one the target has, by GitHub's anchors;
// - a repository path in a code span on a current page (outside docs/plan/)
//   exists, from the root or the page's folder, so renaming a module cannot
//   leave the docs naming the old one;
// - a code name in a code span on a current page (`useMorphologyPlaneWorkflow`,
//   `readH5adCacheFromGroup()`, `loader.ts`) is in the source, so renaming a
//   function, type or file cannot either; names from other software are listed
//   in EXTERNAL_NAMES;
// - a current page cites no review issue (`ISS-123`): the review's issue list
//   is not in the repository, so the reason goes in the text, and the ID in
//   the plan's record;
// - no table cell is over 80 characters, since one longer cell re-pads every
//   row of the table; such a table is written as a list.
//
//   node scripts/check-docs.ts    exit 1 and list the problems, if any
//
// It reads every Markdown file git tracks or would add, so a new page is
// checked before its first commit. Tables between `<!-- name:start -->` and
// `<!-- name:end -->` are generated (examples/README.md) and skipped.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const TABLE_CELL_LIMIT = 80

// Paths in code spans on current pages that are checked: these top-level
// folders, without wildcards or placeholders.
const CHECKED_PATH =
  /^(?:src|scripts|tests|public|examples|patches|docs)\/[^\s*<>{}[\]…]*$/

// A code name: a hook (`useFoo`), a camelCase or PascalCase name with a hump
// (`readTiff`, `ImagePyramidLoader`), optionally called (`()`), or a file name
// without a folder (`loader.ts`).
const CODE_NAME = /^(?:use[A-Z]\w*|[a-z][a-z\d]*[A-Z]\w*|[A-Z][a-z\d]+[A-Z]\w*)(?:\(\))?$/
const FILE_NAME = /^[\w-]+(?:\.[\w-]+)*\.(?:ts|tsx|js|mjs|py|css)$/

// Code names the current pages take from file formats, other libraries and
// services, which the source never spells out.
export const EXTERNAL_NAMES: ReadonlySet<string> = new Set([
  'AllowedOrigin', // S3's CORS configuration
  'RangeIndex', // pandas
  'SingleMoleculeDetection', // CZI metadata
  'TimeStampList', // LIF metadata
  'ViewRegistrations', // BigDataViewer XML
  'encoding.js', // hyparquet's module
  'isEllipse', // QuPath GeoJSON
])

// A review issue ID, as the 2026-12 accessibility and UI review numbered them.
const REVIEW_ISSUE = /\bISS-\d+\b/g

// Absolute links into this repository's main branch are checked as local ones.
const REPOSITORY_BLOB =
  /^https:\/\/github\.com\/cellgeni\/explorer\/(?:blob|tree)\/main\//

export interface DocProblem {
  readonly file: string
  readonly line: number
  readonly message: string
}

export interface MarkdownLine {
  readonly text: string
  readonly line: number
}

// The lines outside fenced code blocks, numbered from 1.
export function proseLines(markdown: string): MarkdownLine[] {
  const out: MarkdownLine[] = []
  let fence: string | null = null
  markdown.split('\n').forEach((text, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(text)?.[1]
    if (marker !== undefined) {
      if (fence === null) fence = marker
      else if (marker.startsWith(fence[0] ?? '') && marker.length >= fence.length) {
        fence = null
      }
      return
    }
    if (fence === null) out.push({ text, line: index + 1 })
  })
  return out
}

// GitHub's anchor for a heading's text: lower case, punctuation other than
// hyphens and underscores dropped, spaces to hyphens.
export function headingSlug(heading: string): string {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/`/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-')
}

// Every anchor a file has: its headings', numbered as GitHub numbers repeats,
// and explicit `id` or `name` attributes.
export function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>()
  const seen = new Map<string, number>()
  for (const { text } of proseLines(markdown)) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(text)?.[1]
    if (heading !== undefined) {
      const slug = headingSlug(heading)
      const count = seen.get(slug)
      seen.set(slug, count === undefined ? 0 : count + 1)
      anchors.add(count === undefined ? slug : `${slug}-${count + 1}`)
    }
    for (const match of text.matchAll(/<a\s[^>]*(?:id|name)="([^"]+)"/g)) {
      if (match[1] !== undefined) anchors.add(match[1])
    }
  }
  return anchors
}

function withoutCodeSpans(text: string): string {
  return text.replace(/(`+)(.+?)\1/g, (span) => ' '.repeat(span.length))
}

export interface MarkdownLink {
  readonly target: string
  readonly line: number
}

// Inline links and images, and reference definitions, outside code.
export function markdownLinks(markdown: string): MarkdownLink[] {
  const links: MarkdownLink[] = []
  for (const { text, line } of proseLines(markdown)) {
    const prose = withoutCodeSpans(text)
    for (const match of prose.matchAll(/\]\((<[^>]*>|[^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1] ?? ''
      links.push({ target: target.replace(/^<|>$/g, ''), line })
    }
    const definition = /^\s{0,3}\[[^\]]+\]:\s+(\S+)/.exec(prose)
    if (definition?.[1] !== undefined) links.push({ target: definition[1], line })
  }
  return links
}

export function codeSpanPaths(markdown: string): MarkdownLink[] {
  const paths: MarkdownLink[] = []
  for (const { text, line } of proseLines(markdown)) {
    for (const match of text.matchAll(/(`+)(.+?)\1/g)) {
      const span = (match[2] ?? '').trim().replace(/:\d+(?:-\d+)?$/, '')
      if (CHECKED_PATH.test(span)) paths.push({ target: span, line })
    }
  }
  return paths
}

// Code names and bare file names in code spans, outside code blocks.
export function codeSpanNames(markdown: string): MarkdownLink[] {
  const names: MarkdownLink[] = []
  for (const { text, line } of proseLines(markdown)) {
    for (const match of text.matchAll(/(`+)(.+?)\1/g)) {
      const span = (match[2] ?? '').trim()
      if (CODE_NAME.test(span) || FILE_NAME.test(span)) {
        names.push({ target: span.replace(/\(\)$/, ''), line })
      }
    }
  }
  return names
}

function tableCells(row: string): string[] {
  let body = row.trim().slice(1)
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1)
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim())
}

// Table cells over the limit, by line, outside generated regions.
export function longTableCells(
  markdown: string,
  limit = TABLE_CELL_LIMIT,
): { line: number; length: number }[] {
  const found: { line: number; length: number }[] = []
  const lines = proseLines(markdown)
  let generated = false
  for (const [index, { text, line }] of lines.entries()) {
    if (/^\s*<!--\s*[\w-]+:start\s*-->/.test(text)) generated = true
    if (/^\s*<!--\s*[\w-]+:end\s*-->/.test(text)) generated = false
    const previous = lines[index - 1]?.text ?? ''
    const isBodyRow =
      /^\s*\|/.test(text) &&
      !/^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$/.test(text) &&
      /^\s*\|/.test(previous)
    if (generated || !isBodyRow) continue
    const length = Math.max(...tableCells(text).map((cell) => cell.length))
    if (length > limit) found.push({ line, length })
  }
  return found
}

export interface DocsTree {
  readonly files: readonly string[]
  readonly read: (path: string) => string
  readonly exists: (path: string) => boolean
  // Whether the source (every tracked file but Markdown) holds a code name,
  // or has a file of that name.
  readonly hasName: (name: string) => boolean
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function isCurrentPage(file: string): boolean {
  return !file.startsWith('docs/plan/') && file !== 'PLAN.md'
}

export function checkDocs(tree: DocsTree): DocProblem[] {
  const problems: DocProblem[] = []
  const anchors = new Map<string, Set<string>>()
  const anchorsOf = (path: string): Set<string> => {
    let found = anchors.get(path)
    if (found === undefined) {
      found = headingAnchors(tree.read(path))
      anchors.set(path, found)
    }
    return found
  }

  for (const file of tree.files) {
    const markdown = tree.read(file)
    for (const { target, line } of markdownLinks(markdown)) {
      const local = target.replace(REPOSITORY_BLOB, '')
      const isRepositoryLink = local !== target
      if (!isRepositoryLink && /^[a-z][a-z\d+.-]*:|^\/\//i.test(target)) continue
      const hash = local.indexOf('#')
      const pathPart = decoded(hash === -1 ? local : local.slice(0, hash))
      const anchor = hash === -1 ? '' : decoded(local.slice(hash + 1))
      const path =
        pathPart === ''
          ? file
          : normalize(isRepositoryLink ? pathPart : join(dirname(file), pathPart))
      if (path.startsWith('..')) {
        problems.push({ file, line, message: `${target} leaves the repository` })
        continue
      }
      if (!tree.exists(path.replace(/\/$/, ''))) {
        problems.push({ file, line, message: `${target}: no such file` })
        continue
      }
      if (anchor !== '' && path.endsWith('.md') && !anchorsOf(path).has(anchor)) {
        problems.push({ file, line, message: `${target}: no heading #${anchor}` })
      }
    }

    if (isCurrentPage(file)) {
      for (const { target, line } of codeSpanPaths(markdown)) {
        const bare = target.replace(/\/$/, '')
        // From the repository root, or from the page's own folder
        // (src/python/README.md names its `tests/`).
        if (!tree.exists(bare) && !tree.exists(join(dirname(file), bare))) {
          problems.push({ file, line, message: `\`${target}\`: no such path` })
        }
      }
      for (const { target, line } of codeSpanNames(markdown)) {
        if (!EXTERNAL_NAMES.has(target) && !tree.hasName(target)) {
          problems.push({
            file,
            line,
            message: `\`${target}\`: not in the source (renamed or removed?)`,
          })
        }
      }
      for (const { text, line } of proseLines(markdown)) {
        for (const match of text.matchAll(REVIEW_ISSUE)) {
          problems.push({
            file,
            line,
            message: `${match[0]}: a review issue on a current page; give the reason instead`,
          })
        }
      }
    }

    for (const { line, length } of longTableCells(markdown)) {
      problems.push({
        file,
        line,
        message: `a table cell of ${length} characters (over ${TABLE_CELL_LIMIT}); write the table as a list`,
      })
    }
  }
  return problems
}

export function repositoryTree(rootDir: string): DocsTree {
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.md'],
    { cwd: rootDir, encoding: 'utf8' },
  )
    .split('\0')
    .filter((file) => file !== '' && existsSync(join(rootDir, file)))
    .sort()
  let source: { text: string; fileNames: Set<string> } | null = null
  const sourceOf = () => {
    if (source === null) {
      const paths = execFileSync('git', ['ls-files', '-z'], {
        cwd: rootDir,
        encoding: 'utf8',
      })
        .split('\0')
        .filter((path) => path !== '' && existsSync(join(rootDir, path)))
      const fileNames = new Set(
        paths.map((path) => path.slice(path.lastIndexOf('/') + 1)),
      )
      const text = paths
        .filter(
          (path) => SOURCE_FILE.test(path) && !path.startsWith('src/test/fixtures/'),
        )
        .map((path) => readFileSync(join(rootDir, path), 'utf8'))
        .join('\n')
      source = { text, fileNames }
    }
    return source
  }
  return {
    files,
    read: (path) => readFileSync(join(rootDir, path), 'utf8'),
    exists: (path) => {
      try {
        statSync(join(rootDir, path))
        return true
      } catch {
        return false
      }
    },
    hasName: (name) => {
      const { text, fileNames } = sourceOf()
      return FILE_NAME.test(name) ? fileNames.has(name) : text.includes(name)
    },
  }
}

// The files searched for code names: code, styles, workflows and schemas.
const SOURCE_FILE =
  /\.(?:ts|tsx|js|mjs|cjs|py|css|html|ya?ml)$|^public\/schemas\/.*\.json$/

function main(): void {
  const rootDir = join(fileURLToPath(new URL('.', import.meta.url)), '..')
  const tree = repositoryTree(rootDir)
  const problems = checkDocs(tree)
  for (const { file, line, message } of problems) {
    console.error(`${file}:${line}: ${message}`)
  }
  if (problems.length === 0) {
    console.log(`Checked ${tree.files.length} Markdown files.`)
  }
  process.exitCode = problems.length === 0 ? 0 : 1
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
}
