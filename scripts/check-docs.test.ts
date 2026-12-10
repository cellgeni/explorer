import { describe, expect, it } from 'vitest'
import {
  checkDocs,
  codeSpanNames,
  EXTERNAL_NAMES,
  headingAnchors,
  headingSlug,
  longTableCells,
  markdownLinks,
  type DocsTree,
} from './check-docs.ts'

function tree(
  files: Record<string, string>,
  others: readonly string[] = [],
  names: readonly string[] = [],
): DocsTree {
  const paths = new Set([...Object.keys(files), ...others])
  return {
    files: Object.keys(files),
    read: (path) => files[path] ?? '',
    exists: (path) =>
      paths.has(path) || [...paths].some((known) => known.startsWith(`${path}/`)),
    hasName: (name) =>
      names.includes(name) || [...paths].some((path) => path.endsWith(`/${name}`)),
  }
}

describe('headingSlug', () => {
  it('follows GitHub: punctuation dropped, spaces to hyphens', () => {
    expect(headingSlug('Cells, Spots or Bins')).toBe('cells-spots-or-bins')
    expect(headingSlug('Worker Moves (2026-11-13)')).toBe('worker-moves-2026-11-13')
    expect(
      headingSlug(
        '4.4 Image Layer — DECISION: Custom JPEG-2000 Path; GPU Windowing Under A 2D Canvas',
      ),
    ).toBe(
      '44-image-layer--decision-custom-jpeg-2000-path-gpu-windowing-under-a-2d-canvas',
    )
    expect(headingSlug('Expression (`/X`)')).toBe('expression-x')
    expect(headingSlug('Memory Held, Counted')).toBe('memory-held-counted')
    expect(headingSlug('Run `snake_case` × µm')).toBe('run-snake_case--µm')
  })
})

describe('headingAnchors', () => {
  it('numbers repeated headings and skips code blocks', () => {
    const anchors = headingAnchors(
      '# Page\n\n## Notes\n\n```sh\n# not a heading\n```\n\n## Notes\n\n<a id="kept"></a>\n',
    )
    expect([...anchors]).toEqual(['page', 'notes', 'notes-1', 'kept'])
  })
})

describe('markdownLinks', () => {
  it('finds links, images and definitions outside code', () => {
    const links = markdownLinks(
      'See [a](./a.md#x) and ![b](b.png "B").\n`[c](c.md)`\n\n```\n[d](d.md)\n```\n[e]: ./e.md\n',
    )
    expect(links.map((link) => [link.target, link.line])).toEqual([
      ['./a.md#x', 1],
      ['b.png', 1],
      ['./e.md', 7],
    ])
  })
})

describe('codeSpanNames', () => {
  it('finds hooks, camelCase and PascalCase names, calls and bare file names', () => {
    const names = codeSpanNames(
      [
        'Run by `useMorphologyPlaneWorkflow` and `readTiff()`, typed `ImagePyramidLoader`,',
        'in `loader.ts` or `h5File.worker.ts`; not `src/tiff/loader.ts`, `Load Dataset`,',
        '`MAX_3D_TEXTURE_SIZE`, `zarr.get`, `obsm`, `Xenium` or `cellColor=distinct`.',
        '```ts',
        'const `useInsideFence` = 1',
        '```',
      ].join('\n'),
    )
    expect(names.map((name) => [name.target, name.line])).toEqual([
      ['useMorphologyPlaneWorkflow', 1],
      ['readTiff', 1],
      ['ImagePyramidLoader', 1],
      ['loader.ts', 2],
      ['h5File.worker.ts', 2],
    ])
  })
})

describe('longTableCells', () => {
  const long = 'x'.repeat(81)

  it('flags body cells over the limit', () => {
    const markdown = `| A | B |\n| - | - |\n| short | ${long} |\n| ok | ok |\n`
    expect(longTableCells(markdown)).toEqual([{ line: 3, length: 81 }])
  })

  it('skips generated tables', () => {
    const markdown = `<!-- examples:start -->\n| A |\n| - |\n| ${long} |\n<!-- examples:end -->\n`
    expect(longTableCells(markdown)).toEqual([])
  })

  it('keeps an escaped pipe inside its cell', () => {
    const markdown = `| A |\n| - |\n| \`a \\| b\` |\n`
    expect(longTableCells(markdown, 8)).toEqual([])
    expect(longTableCells(markdown, 7)).toEqual([{ line: 3, length: 8 }])
  })
})

describe('checkDocs', () => {
  it('passes links to files, folders and headings that exist', () => {
    const problems = checkDocs(
      tree(
        {
          'docs/README.md':
            '# Docs\n\n[ui](./ui.md#layer-panel) [plan](./plan/) [top](#docs) [web](https://example.org/x)\n',
          'docs/ui.md': '# UI\n\n## Layer Panel\n\n`src/App.tsx`\n',
        },
        ['docs/plan/phases/01.md', 'src/App.tsx'],
      ),
    )
    expect(problems).toEqual([])
  })

  it('reports missing files, missing headings and links out of the repository', () => {
    const problems = checkDocs(
      tree({
        'docs/README.md':
          '# Docs\n\n[a](./gone.md)\n[b](#nowhere)\n[c](../../outside.md)\n',
      }),
    )
    expect(problems).toEqual([
      { file: 'docs/README.md', line: 3, message: './gone.md: no such file' },
      { file: 'docs/README.md', line: 4, message: '#nowhere: no heading #nowhere' },
      {
        file: 'docs/README.md',
        line: 5,
        message: '../../outside.md leaves the repository',
      },
    ])
  })

  it('checks links into the repository on GitHub as local ones', () => {
    const problems = checkDocs(
      tree({
        'README.md':
          '[ok](https://github.com/cellgeni/explorer/blob/main/README.md)\n[bad](https://github.com/cellgeni/explorer/blob/main/docs/gone.md)\n',
      }),
    )
    expect(problems.map((problem) => problem.line)).toEqual([2])
  })

  it('checks code names on current pages against the source', () => {
    const page =
      'Read by `useMorphologyZPlaneWorkflow`, `readTiff()` in `loader.ts`, and `isEllipse`.\n'
    const problems = checkDocs(
      tree(
        { 'docs/modalities/image.md': page, 'docs/plan/phases/09.md': page },
        ['src/tiff/loader.ts'],
        ['readTiff'],
      ),
    )
    expect(EXTERNAL_NAMES.has('isEllipse')).toBe(true)
    expect(problems).toEqual([
      {
        file: 'docs/modalities/image.md',
        line: 1,
        message: '`useMorphologyZPlaneWorkflow`: not in the source (renamed or removed?)',
      },
    ])
  })

  it('reports review issue IDs on current pages only', () => {
    const page = 'Two lines at most (a11y-ui review ISS-053).\n\n```\nISS-001\n```\n'
    const problems = checkDocs(
      tree({
        'docs/ui-reference/layer-panel.md': page,
        'docs/plan/archive/review.md': page,
      }),
    )
    expect(problems).toEqual([
      {
        file: 'docs/ui-reference/layer-panel.md',
        line: 1,
        message: 'ISS-053: a review issue on a current page; give the reason instead',
      },
    ])
  })

  it('checks repository paths in code spans on current pages only', () => {
    const page = 'Read by `src/data/gone.ts:12` and `src/<module>.ts`.\n'
    const problems = checkDocs(
      tree({ 'docs/architecture.md': page, 'docs/plan/phases/01.md': page }),
    )
    expect(problems).toEqual([
      {
        file: 'docs/architecture.md',
        line: 1,
        message: '`src/data/gone.ts`: no such path',
      },
    ])
  })
})
