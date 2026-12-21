import path from 'node:path'

export const extensions = ['ts', 'mts', 'js', 'mjs', 'cjs', 'cts', 'jsx', 'tsx', 'vue']
export const sourceIgnores = [
  '**/{node_modules,dist,coverage,.git,.collect-i18n,__tests__,__mocks__,tests,test,e2e}/**',
  '**/*.{spec,test,stories,d}.*',
  '**/{en-us,en-US,en_US,zh-cn,zh-CN,zh_CN}/**',
]

export function resolveFile(root: string, files: ReadonlySet<string>, from: string, specifier: string): string | undefined {
  let target: string
  if (specifier.startsWith('.')) target = path.resolve(path.dirname(from), specifier)
  else if (specifier.startsWith('@/') || specifier.startsWith('~/')) target = path.resolve(root, 'src', specifier.slice(2))
  else if (specifier.startsWith('/src/')) target = path.resolve(root, specifier.slice(1))
  else return
  if (files.has(target)) return target
  for (const ext of extensions) {
    const candidate = target + '.' + ext
    if (files.has(candidate)) return candidate
    const index = path.join(target, 'index.' + ext)
    if (files.has(index)) return index
  }
}
