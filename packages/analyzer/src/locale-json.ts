import { parseExpression } from '@babel/parser'
import type { Node } from '@babel/types'

type LocaleContainer = Record<string, unknown> | unknown[]
interface Member {
  key: string
  start: number
  end: number
  previous: unknown
}
interface Layout {
  value: LocaleContainer
  members: Member[]
  start: number
  end: number
  first?: number
  colon?: string
  depth: number
}

function own(container: LocaleContainer, key: string) {
  if (!Object.hasOwn(container, key)) throw new Error(`语言包原有节点不可删除：${key}`)
  return (container as Record<string, unknown>)[key]
}

/** JSON.parse enforces strict JSON, while the project's existing parser
 * supplies literal source offsets. Never evaluate the file as JavaScript.
 * Track an append-only edit model so updating one translation will not
 * reformat the file, round a large numeric ID, or normalize unrelated escapes. */
export function parseLocaleDocument(text: string) {
  const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
  const layout: Layout[] = []
  const inspect = (node: Node, item: unknown, depth: number) => {
    if (node.type !== 'ObjectExpression' && node.type !== 'ArrayExpression') return
    const parent = item as LocaleContainer
    const record: Layout = { value: parent, members: [], start: node.start! + 1, end: node.end! - 1, depth }
    const add = (key: string, child: Node) => {
      const previous = own(parent, key)
      record.members.push({ key, start: child.start!, end: child.end!, previous })
      inspect(child, previous, depth + 1)
    }
    if (node.type === 'ArrayExpression') {
      record.first = node.elements[0]?.start ?? undefined
      node.elements.forEach((child, index) => add(String(index), child!))
    } else {
      const keys = new Set<string>()
      for (const property of node.properties) {
        if (property.type !== 'ObjectProperty' || property.key.type !== 'StringLiteral') throw new Error('JSON 属性名无效')
        const key = property.key.value
        if (keys.has(key)) throw new Error(`JSON 对象中存在重复键：${key}`)
        keys.add(key)
        record.first ??= property.key.start!
        record.colon ??= text.slice(property.key.end!, property.value.start!)
      }
      // Detect duplicate parents before walking a child that JSON.parse may have shadowed.
      for (const property of node.properties) {
        if (property.type === 'ObjectProperty' && property.key.type === 'StringLiteral') add(property.key.value, property.value)
      }
    }
    layout.push(record)
  }
  inspect(parseExpression(text, { attachComment: false }), value, 0)
  return {
    value,
    render() {
      const newline = text.includes('\r\n') ? '\r\n' : '\n'
      const unit = text.match(/^[\t ]+(?=\S)/m)?.[0] ?? '  '
      const edits: Array<{ start: number; end: number; replacement: string }> = []
      for (const { value: parent, members, start, end, first, colon, depth } of layout) {
        const prefix = text.slice(start, first ?? end)
        const multiline = prefix.includes('\n')
        const indent = multiline ? (first ? prefix.slice(prefix.lastIndexOf('\n') + 1) : unit.repeat(depth + 1)) : ''
        const format = (data: unknown) => JSON.stringify(data, null, multiline ? unit : 0).replaceAll('\n', newline + indent)
        const known = new Set<string>()
        for (const member of members) {
          known.add(member.key)
          const current = own(parent, member.key)
          if (current !== member.previous) edits.push({ start: member.start, end: member.end, replacement: format(current) })
        }
        const additions: string[] = []
        if (Array.isArray(parent)) {
          for (let i = members.length; i < parent.length; i++) additions.push(format(parent[i] ?? null))
        } else {
          for (const key of Object.keys(parent)) {
            if (known.has(key)) continue
            additions.push(JSON.stringify(key) + (colon ?? (multiline ? ': ' : ':')) + format(parent[key]))
          }
        }
        if (!additions.length) continue
        const gap = multiline ? newline + indent : (prefix || (colon?.endsWith(' ') ? ' ' : ''))
        const insertion = members.at(-1)?.end ?? start
        edits.push({ start: insertion, end: insertion, replacement: (members.length ? ',' : '') + gap + additions.join(',' + gap) })
      }
      let offset = 0
      const chunks: string[] = []
      for (const edit of edits.sort((a, b) => a.start - b.start)) {
        chunks.push(text.slice(offset, edit.start), edit.replacement)
        offset = edit.end
      }
      chunks.push(text.slice(offset))
      const output = chunks.join('')
      // A malformed edit must never reach disk.
      JSON.parse(output.replace(/^\uFEFF/, ''))
      return output
    },
  }
}
