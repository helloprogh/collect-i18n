import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { discoverRouterInfo, discoverScenarioSources } from './index.js'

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

it('links Vue translation component literals to their view, ignoring SFC locale blocks and runtime expressions', async () => {
  const file = 'src/views/Message.vue'
  await put('src/router.js', "export default [{ path: '/messages', component: () => import('./views/Message.vue') }]")
  await put(file, [
    '<i18n lang="yaml">',
    'zh-CN:',
    '  a: "panel.locale"',
    '  b: <i18n-t keypath="panel.example"/>',
    '  c: <router-link to="/dictionary" />',
    '</i18n>',
    '<template>',
    '  <i18n-t keypath="panel.notice"><template #name>Vue</template></i18n-t>',
    '  <I18nT :keypath="',
    "    'panel.title'\" />",
    '  <i18n-t v-bind:keypath="`panel.agreement`" />',
    '  <i18n path="panel.legacy"><span>Vue</span></i18n>',
    '  <i18n-t :keypath="panel.computed" />',
    '  <i18n-t :keypath="`panel.state.${row.state}`" />',
    '</template>',
    '<i18n>{"zh-CN":{"panel.hidden":"{{ t(\'panel.ignored\') }}"}}</i18n>',
    '<script setup>const label = t("panel.script")</script>',
  ].join('\r\n'))
  const lines = { 'panel.notice': 8, 'panel.title': 10, 'panel.agreement': 11, 'panel.legacy': 12, 'panel.script': 17 }
  const ignored = ['panel.locale', 'panel.example', 'panel.computed', 'panel.hidden', 'panel.ignored']
  const keys = [...Object.keys(lines), ...ignored, 'panel.state.ready']
  const locations = await discoverScenarioSources(root, keys)
  for (const [key, line] of Object.entries(lines)) {
    expect(locations.get(key)).toEqual([{ file, line, match: 'literal' }])
  }
  for (const key of ignored) expect(locations.get(key)).toEqual([])
  expect(locations.get('panel.state.ready')).toEqual([{ file, line: 14, match: 'dynamic' }])
  const router = await discoverRouterInfo({ projectRoot: root, keys })
  expect(router.routes).toEqual(['/messages'])
  expect(router.keyRouteHints).toEqual(Object.fromEntries(Object.keys(lines).map(key =>
    [key, [{ path: '/messages', source: 'router_config', confidence: 0.9 }]])))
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
