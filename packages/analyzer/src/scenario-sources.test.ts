import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { discoverScenarioSources } from './index.js'

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'collect-i18n-sources-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(file: string, source: string) {
  const dest = path.join(root, file)
  await mkdir(path.dirname(dest), { recursive: true })
  await writeFile(dest, source)
}

it('locates Vue expressions, literal keypaths, scripts and JS/TS strings without returning source', async () => {
  const file = 'src/views/Panel.vue'
  await put(file, [
    '<!-- {{ t("panel.ignored") }} -->',
    '<template>',
    ' <button :title="',
    "   $t('panel.title')\">",
    '   {{ $t("panel.button") }}',
    ' </button>',
    ' <i18n-t keypath="panel.notice"/>',
    '</template>',
    '<style>.demo {content: "panel.ignored"}</style>',
    '<script setup lang="ts">',
    'const text = t("panel.script" as const)',
    '</script>',
  ].join('\r\n'))
  await put('src/panel.js', '// t("panel.ignored")\nthrow Error("must never run")\nconst key = "panel.button"')
  await put('src/state.ts', 'export const key = `panel.script` as const')
  const locations = await discoverScenarioSources(root,
    ['panel.title', 'panel.button', 'panel.notice', 'panel.script', 'panel.ignored'])
  expect(locations.get('panel.title')).toEqual([{ file, line: 4, match: 'literal' }])
  expect(locations.get('panel.button')).toEqual(expect.arrayContaining([
    { file, line: 5, match: 'literal' },
    { file: 'src/panel.js', line: 3, match: 'literal' },
  ]))
  expect(locations.get('panel.notice')).toEqual([{ file, line: 7, match: 'literal' }])
  expect(locations.get('panel.script')).toEqual(expect.arrayContaining([
    { file, line: 11, match: 'literal' },
    { file: 'src/state.ts', line: 1, match: 'literal' },
  ]))
  expect(locations.get('panel.ignored')).toEqual([])
})

it('labels dynamic prefixes, favors exact literals, and limits locations per key and keys per batch', async () => {
  await put('src/Panel.vue', '<template>{{ t(`items.state.${row.state}`) }}</template>')
  await put('src/state.ts', [
    "t('items.state.' + value)",
    't(`items.state.${value}.label`)',
    't(`items.state.${value}`)',
    "t('items.state.empty'); t('items.state.empty')",
  ].join('\n'))
  const keys = ['items.state.empty', 'items.other', ...Array.from({ length: 11 }, (_, i) => 'key' + i)]
  const locations = await discoverScenarioSources(root, keys)
  expect(locations.size).toBe(12)
  expect(locations.get('items.state.empty')).toEqual([
    { file: 'src/state.ts', line: 4, match: 'literal' },
    { file: 'src/Panel.vue', line: 1, match: 'dynamic' },
    { file: 'src/state.ts', line: 1, match: 'dynamic' },
  ])
  expect(locations.get('items.other')).toEqual([])
})

it('skips config, tests, large files, locales, dependencies and symlinks', async () => {
  const source = "t('items.empty')"
  for (const file of ['vite.config.ts', 'src/config/env.js', 'src/secrets.ts', 'src/.env.js',
    'src/locales/zh.ts', 'src/node_modules/widget/index.js', 'src/panel.test.ts', 'outside/view.js']) {
    await put(file, source)
  }
  await put('src/large.js', source + ' '.repeat(256_000))
  await symlink(path.join(root, 'outside'), path.join(root, 'app'), 'junction')
  await symlink(path.join(root, 'outside'), path.join(root, 'src/pages'), 'junction')
  // File symlinks require elevated privileges on Windows without developer mode.
  if (process.platform !== 'win32') await symlink(path.join(root, 'outside/view.js'), path.join(root, 'src/linked.js'))
  expect((await discoverScenarioSources(root, ['items.empty'])).get('items.empty')).toEqual([])
})
