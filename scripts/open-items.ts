// Lists the plan's open work: every unchecked item (`- [ ]`) in PLAN.md and
// docs/plan/, outside the archive, under its file and heading. Open work
// lives in the phase or track file it belongs to, most under Known Gaps
// (docs/README.md, Writing These Docs), so this is the index.
//
//   node scripts/open-items.ts          each item on one line, shortened
//   node scripts/open-items.ts --full   each item in full

import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { proseLines, repositoryTree } from './check-docs.ts'

export interface OpenItem {
  readonly line: number
  // The headings it sits under, outermost first, without the page title.
  readonly headings: readonly string[]
  readonly text: string
}

export function isPlanFile(file: string): boolean {
  return (
    file === 'PLAN.md' ||
    (file.startsWith('docs/plan/') && !file.startsWith('docs/plan/archive/'))
  )
}

export function openItems(markdown: string): OpenItem[] {
  const items: OpenItem[] = []
  const headings: string[] = []
  let current: { line: number; indent: number; parts: string[] } | null = null
  const finish = () => {
    if (current !== null) {
      items.push({
        line: current.line,
        headings: headings.filter((heading) => Boolean(heading)),
        text: current.parts.join(' '),
      })
    }
    current = null
  }

  for (const { text, line } of proseLines(markdown)) {
    const heading = /^(#{2,6})\s+(.*?)\s*#*\s*$/.exec(text)
    if (heading !== null) {
      finish()
      const level = (heading[1] ?? '').length
      headings.length = level - 1
      headings[level - 2] = heading[2] ?? ''
      continue
    }
    const item = /^(\s*)- \[ \] (.*)$/.exec(text)
    if (item !== null) {
      finish()
      current = { line, indent: (item[1] ?? '').length, parts: [(item[2] ?? '').trim()] }
      continue
    }
    const continues =
      current !== null &&
      text.trim() !== '' &&
      text.length - text.trimStart().length > current.indent &&
      !/^\s*- /.test(text)
    if (continues && current !== null) current.parts.push(text.trim())
    else finish()
  }
  finish()
  return items
}

export function shortened(text: string, limit = 110): string {
  if (text.length <= limit) return text
  const cut = text.lastIndexOf(' ', limit - 1)
  return `${text.slice(0, cut > 0 ? cut : limit - 1)}…`
}

function main(): void {
  const rootDir = join(fileURLToPath(new URL('.', import.meta.url)), '..')
  const tree = repositoryTree(rootDir)
  const full = process.argv.includes('--full')
  let count = 0
  let files = 0
  for (const file of tree.files.filter(isPlanFile)) {
    const items = openItems(tree.read(file))
    if (items.length === 0) continue
    files += 1
    let lastPlace = ''
    for (const item of items) {
      const place = [file, ...item.headings].join(' › ')
      if (place !== lastPlace) console.log(`\n${place}`)
      lastPlace = place
      console.log(`  - ${full ? item.text : shortened(item.text)} (line ${item.line})`)
      count += 1
    }
  }
  console.log(`\n${count} open items in ${files} files.`)
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
}
