import { parse } from '@babel/parser'
import type { Node, Program } from '@babel/types'

type Mode = 'hash' | 'history'
type ResolveImport = (from: string, specifier: string) => string | undefined

interface Module {
  file: string
  imports: Map<string, { path: string; name: string }>
  bindings: Map<string, Node>
  exports: Map<string, Node>
  roots: Node[]
  fallback: Node[]
  mode?: Mode
}

export function walk(node: Node, visit: (node: Node, parent?: Node) => void, parent?: Node): void {
  visit(node, parent)
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) if (item?.type) walk(item, visit, node)
    } else if (child?.type) walk(child, visit, node)
  }
}

export function literal(node?: Node): string | undefined {
  if (node?.type === 'StringLiteral') return node.value
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0]?.value.cooked ?? undefined
}

function nameOf(node: Node): string | undefined {
  return node.type === 'Identifier' ? node.name : literal(node)
}

function property(node: Node, key: string): Node | undefined {
  if (node.type !== 'ObjectExpression') return
  for (const prop of node.properties) {
    if (prop.type === 'ObjectProperty' && !prop.computed && nameOf(prop.key) === key) return prop.value
  }
}

export function isRouterFile(file: string): boolean {
  return /(?:^|[/\\])(?:routers?|routes?)(?:[/\\.]|$)/i.test(file)
}

// An SFC's top-level <i18n> holds locale data. Inside a template the same
// name can be a legacy translation component, including nested slot content.
export function vueTemplate(source: string, onScript: (body: string, offset: number) => void): string {
  let depth = 0
  const blank = (block: string) => ' '.repeat(block.length)
  return source.replace(/<!--[\s\S]*?-->|<\/?template(?=[\s/>])[^>]*>|<(script|style|i18n)(?=[\s/>])[^>]*?(?:\/\s*>|>([\s\S]*?)<\/\1\s*>)/gi,
    (block: string, type: string | undefined, body: string | undefined, offset: number) => {
      if (block.startsWith('<!--')) return blank(block)
      if (!type) {
        if (block.startsWith('</')) depth = Math.max(0, depth - 1)
        else if (!block.endsWith('/>')) depth++
        return block
      }
      if (type.toLowerCase() === 'i18n' && depth) return block.replace(/<!--[\s\S]*?-->/g, blank)
      if (type.toLowerCase() === 'script' && body) onScript(body, offset + block.indexOf('>') + 1)
      return blank(block)
    })
}

// A static keypath/path is already a string. Bound props are expressions,
// so only embedded literals qualify as exact route hints.
export function* templateValues(template: string) {
  for (const match of template.matchAll(/\{\{([\s\S]*?)\}\}|\s([:@#\w.-]+)\s*=\s*(["'])([\s\S]*?)\3/g)) {
    const text = match[1] ?? match[4]
    const offset = match.index! + (match[1] != null ? 2 : match[0].indexOf(match[3]) + 1)
    const expression = match[1] != null || /^(?:[:@#]|v-)/.test(match[2])
    yield { text, offset, expression }
  }
}

export function splitSource(file: string, source: string) {
  if (!file.endsWith('.vue')) return { script: source, template: '' }
  const scripts: string[] = []
  const template = vueTemplate(source, body => scripts.push(body))
  return { script: scripts.join('\n'), template }
}

export function parseScript(file: string, source: string) {
  try {
    return parse(source, {
      sourceType: 'unambiguous', errorRecovery: true, attachComment: false,
      plugins: /\.[cm]?ts$/.test(file) ? ['typescript', 'decorators-legacy'] : ['typescript', 'decorators-legacy', 'jsx'],
    })
  } catch {
    // A malformed or unsupported source file must not block the locale catalog.
    return
  }
}

export function componentScriptInfo(file: string, source: string, keys: Set<string>) {
  const literals = new Set<string>()
  const imports = new Set<string>()
  const tree = parseScript(file, source)
  if (tree) walk(tree.program, node => {
    if (node.type === 'ImportDeclaration' && node.importKind !== 'type') imports.add(node.source.value)
    if (node.type === 'CallExpression' && node.callee.type === 'Import') {
      const target = literal(node.arguments[0])
      if (target) imports.add(target)
    }
    const value = literal(node)
    if (value && keys.has(value)) literals.add(value)
  })
  return { literals, imports }
}

/** Static imports and bindings shared by route and locale discovery. */
export function moduleBindings(program: Program) {
  const mod: Pick<Module, 'imports' | 'bindings' | 'exports'> = {
    imports: new Map(), bindings: new Map(), exports: new Map(),
  }
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration' && statement.importKind !== 'type') {
      for (const spec of statement.specifiers) {
        if (spec.type === 'ImportNamespaceSpecifier') continue
        const name = spec.type === 'ImportDefaultSpecifier' ? 'default' : nameOf(spec.imported)!
        mod.imports.set(spec.local.name, { path: statement.source.value, name })
      }
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      mod.exports.set('default', statement.declaration)
    }
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type === 'VariableDeclaration') {
      for (const item of declaration.declarations) {
        if (item.id.type !== 'Identifier' || !item.init) continue
        mod.bindings.set(item.id.name, item.init)
        if (statement.type === 'ExportNamedDeclaration') mod.exports.set(item.id.name, item.init)
      }
    }
    if (statement.type === 'ExportNamedDeclaration' && !statement.source) {
      for (const spec of statement.specifiers) {
        if (spec.type === 'ExportSpecifier') mod.exports.set(nameOf(spec.exported)!, spec.local)
      }
    }
  }

  return mod
}

function parseModule(file: string, source: string): Module | undefined {
  const tree = parseScript(file, source)
  if (!tree) return
  const mod: Module = {
    file, ...moduleBindings(tree.program), roots: [], fallback: [],
  }
  const routerFile = isRouterFile(file) && !/(?:^|[/\\])api[/\\]/i.test(file)
  if (routerFile && mod.exports.has('default')) mod.fallback.push(mod.exports.get('default')!)
  if (routerFile || /\b(?:vue-router|createRouter|component|redirect)\b/.test(source)) {
    for (const [name, node] of mod.bindings) if (/routes$/i.test(name)) mod.fallback.push(node)
  }

  walk(tree.program, node => {
    if (node.type !== 'CallExpression' && node.type !== 'NewExpression') return
    const callee = node.callee.type === 'MemberExpression' ? node.callee.property : node.callee
    const local = nameOf(callee)
    if (!local) return
    const ref = mod.imports.get(local)
    const name = ref?.path === 'vue-router' && ref.name !== 'default' ? ref.name : local
    if (name === 'createWebHashHistory') mod.mode = 'hash'
    if (name === 'createWebHistory' || name === 'createMemoryHistory') mod.mode = 'history'
    const first = node.arguments[0]
    if (!first) return
    if (name === 'createRouter' || (node.type === 'NewExpression' && (name === 'VueRouter' || ref?.path === 'vue-router'))) {
      const config = first.type === 'Identifier' ? mod.bindings.get(first.name) : first
      if (!config) return
      const routes = property(config, 'routes')
      if (routes) mod.roots.push(routes)
      if (node.type === 'NewExpression') mod.mode = literal(property(config, 'mode')) === 'history' ? 'history' : 'hash'
    } else if (node.callee.type === 'MemberExpression' && (name === 'addRoute' || name === 'addRoutes')) {
      mod.roots.push(node.arguments.at(-1)!)
    }
  })
  return mod
}

export interface StaticRoutes {
  routerMode?: Mode
  // Logical Vue Router paths only. The browser layer adds the Vite base and hash once.
  pages: Map<string, Set<string>>
}

export function concreteRoute(value: string): boolean {
  return /^\/(?!\/)/.test(value) && !/[\s\\:*?#(){}\u0000-\u001f]/.test(value)
    && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(value)
}

export function collectRouteRecords(sources: Map<string, string>, resolve: ResolveImport): StaticRoutes {
  const modules = new Map<string, Module>()
  for (const [file, source] of sources) {
    const mod = parseModule(file, source)
    if (mod) modules.set(file, mod)
  }
  const pages = new Map<string, Set<string>>()
  const active = new Set<Node>()
  const visited = new Set<Node>()
  // Follow only literal identifiers, imports, arrays and records. Never run project code.
  function visit(mod: Module, node: Node, parent = '', component?: Set<string>): void {
    if (active.has(node) || active.size >= 100) return
    active.add(node)
    visited.add(node)
    try {
      if (node.type === 'Identifier') {
        const local = mod.bindings.get(node.name)
        if (local) return visit(mod, local, parent, component)
        const imp = mod.imports.get(node.name)
        if (!imp) return
        const file = resolve(mod.file, imp.path)
        if (!file) return
        if (component) {
          component.add(file)
          return
        }
        const target = modules.get(file)
        const exported = target?.exports.get(imp.name)
        if (target && exported) visit(target, exported, parent)
      } else if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression' || node.type === 'TSTypeAssertion') {
        visit(mod, node.expression, parent, component)
      } else if (component) {
        walk(node, item => {
          if (item.type !== 'CallExpression' || item.callee.type !== 'Import') return
          const specifier = literal(item.arguments[0])
          const file = specifier && resolve(mod.file, specifier)
          if (file) component.add(file)
        })
      } else if (node.type === 'ArrayExpression') {
        for (const element of node.elements) if (element) visit(mod, element, parent)
      } else if (node.type === 'SpreadElement') {
        visit(mod, node.argument, parent)
      } else if (node.type === 'ObjectExpression') {
        const segment = literal(property(node, 'path'))
        if (segment == null) {
          const routes = property(node, 'routes')
          if (routes) visit(mod, routes, parent)
          return
        }
        if (!parent && !segment.startsWith('/')) return
        const route = segment.startsWith('/') ? segment : segment ? parent.replace(/\/$/, '') + '/' + segment : parent
        if (!concreteRoute(route)) return
        const views = pages.get(route) ?? new Set<string>()
        pages.set(route, views)
        const single = property(node, 'component')
        if (single) visit(mod, single, route, views)
        const named = property(node, 'components')
        if (named?.type === 'ObjectExpression') {
          for (const prop of named.properties) if (prop.type === 'ObjectProperty') visit(mod, prop.value, route, views)
        }
        const children = property(node, 'children')
        if (children) visit(mod, children, route)
      }
    } finally {
      active.delete(node)
    }
  }
  let routerMode: Mode | undefined
  for (const mod of modules.values()) {
    routerMode ??= mod.mode
    for (const root of mod.roots) visit(mod, root)
  }
  for (const mod of modules.values()) {
    for (const node of mod.fallback) if (!visited.has(node)) visit(mod, node)
  }
  return { routerMode, pages }
}
