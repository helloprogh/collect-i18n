import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import fg from 'fast-glob'

import { literal, parseScript, walk } from './router-ast.js'
import { extensions, sourceIgnores } from './source-files.js'

export interface ScenarioLocation {
  file: string
  line: number
  match: 'literal' | 'dynamic'
}

type Locations = Map<string, ScenarioLocation[]>

function inspect(file: string, source: string, hints: Locations, relevant: (text: string) => boolean) {
  function record(key: string, line: number, match: ScenarioLocation['match']) {
    const hits = hints.get(key)
    if (!hits) return
    const previous = hits.find(hit => hit.file === file && hit.line === line)
    if (previous) {
      if (match === 'literal') previous.match = match
    } else {
      hits.push({ file, line, match })
    }
    hits.sort((a, b) => Number(a.match === 'dynamic') - Number(b.match === 'dynamic'))
    if (hits.length > 3) hits.pop()
  }

  function script(text: string, firstLine: number) {
    const tree = parseScript(file, text)
    if (!tree) return
    walk(tree.program, (node, parent) => {
      if (!node.loc || parent?.type === 'ImportDeclaration') return
      const line = firstLine + node.loc.start.line - 1
      const value = literal(node)
      if (value) return record(value, line, 'literal')
      const prefix = node.type === 'TemplateLiteral' ? node.quasis[0].value.cooked
        : node.type === 'BinaryExpression' && node.operator === '+' ? literal(node.left) : undefined
      if (!prefix?.endsWith('.')) return
      const suffix = node.type === 'TemplateLiteral' ? node.quasis.at(-1)?.value.cooked : ''
      for (const key of hints.keys()) {
        if (key.startsWith(prefix) && key.endsWith(suffix ?? '')) record(key, line, 'dynamic')
      }
    })
  }

  if (!file.endsWith('.vue')) return script(source, 1)

  // Keep original line offsets through SFC blocks, including multiline bindings.
  let cursor = 0
  let lineNumber = 1
  function lineAt(index: number) {
    if (index < cursor) { cursor = 0; lineNumber = 1 }
    for (; cursor < index; cursor++) if (source[cursor] === '\n') lineNumber++
    return lineNumber
  }
  const template = source.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi,
    (block: string, type: string | undefined, body: string, index: number) => {
      if (type?.toLowerCase() === 'script' && relevant(body)) script(body, lineAt(index + block.indexOf('>') + 1))
      return ' '.repeat(block.length)
    })
  for (const match of template.matchAll(/\{\{([\s\S]*?)\}\}|\s([:@#\w.-]+)\s*=\s*(["'])([\s\S]*?)\3/g)) {
    const text = match[1] ?? match[4]
    if (!relevant(text)) continue
    const line = lineAt(match.index! + (match[1] != null ? 2 : match[0].indexOf(match[3]) + 1))
    if (match[1] != null || /^(?:[:@#]|v-)/.test(match[2])) script('(' + text + ')', line)
    else record(text, line, 'literal')
  }
}

/** Best-effort source pointers for reasoning about UI conditions, never rendering evidence. */
export async function discoverScenarioSources(projectRoot: string, keys: string[]): Promise<Locations> {
  const hints: Locations = new Map(keys.slice(0, 12).map(key => [key, []]))
  if (!hints.size) return hints
  const prefixes = [...new Set([...hints.keys()].map(key => key.match(/^[^.]+\./)?.[0] ?? key))]
  const relevant = (text: string) => prefixes.some(prefix => text.includes(prefix))

  // A static glob base can itself be a symlink. Select only real top-level directories.
  const dirs = (await readdir(projectRoot, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory() && /^(src|app|views|pages|components)$/.test(entry.name))
  const pattern = '*.{' + extensions.join(',') + '}'
  const files = await fg([pattern, ...dirs.map(dir => dir.name + '/**/' + pattern)], {
    cwd: projectRoot, followSymbolicLinks: false, stats: true, suppressErrors: true,
    ignore: [...sourceIgnores, '**/{locales,lang,translations,config,secrets}/**', '**/*.min.*'],
  })
  // Put likely views before utilities when the application exceeds the scan budget.
  const priority = (file: string) => /(?:^|\/)(?:pages|views)\//.test(file) ? 0 : /\.(?:vue|[jt]sx)$/.test(file) ? 1 : 2
  files.sort((a, b) => priority(a.path) - priority(b.path) || a.path.localeCompare(b.path))
  let budget = 4_000_000
  for (const { path: file, stats } of files.slice(0, 512)) {
    if (!stats?.isFile() || stats.size > budget || stats.size > 256_000) continue
    if (/(?:config|secret|credential|password|token|private)|(?:^|[\/._-])env(?:[\/._-]|$)/i.test(file)) continue
    budget -= stats.size
    const source = await readFile(path.join(projectRoot, file), 'utf8').catch(() => '')
    if (!source || !relevant(source)) continue
    try {
      inspect(file, source, hints, relevant)
    } catch (error) {
      // Very deeply nested expressions can exceed the AST walker's stack.
      if (!(error instanceof RangeError)) throw error
    }
  }
  return hints
}
