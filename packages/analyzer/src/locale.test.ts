import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  analyzeProject,
  buildLocaleCatalog,
  discoverLocaleFiles,
  flattenLocaleObject,
  unflattenLocaleObject,
} from './index.js'

const workspaces: string[] = []

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'collect-i18n-analyzer-'))
  workspaces.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(
    workspaces.splice(0).map((workspace) =>
      rm(workspace, { recursive: true, force: true }),
    ),
  )
})

describe('locale discovery and catalog construction', () => {
  it('discovers nested locale folders and pairs files by relative path', async () => {
    const root = await createWorkspace()
    const zh = path.join(root, 'src', 'i18n', 'zh-cn', 'account')
    const en = path.join(root, 'src', 'i18n', 'en-us', 'account')
    await mkdir(zh, { recursive: true })
    await mkdir(en, { recursive: true })
    await writeFile(
      path.join(zh, 'form.json'),
      JSON.stringify({ title: '新增用户', validation: { required: '请输入姓名' } }),
    )
    await writeFile(
      path.join(en, 'form.json'),
      JSON.stringify({ title: 'Add user' }),
    )

    const files = await discoverLocaleFiles({ projectRoot: root })
    expect(files).toHaveLength(2)
    expect(files.map((file) => `${file.locale}:${file.relativeFile}`)).toEqual([
      'en-us:account/form.json',
      'zh-cn:account/form.json',
    ])

    const catalog = await buildLocaleCatalog({ projectRoot: root })
    expect(catalog.keys.map((key) => key.keyPath)).toEqual([
      'account.form.title',
      'account.form.validation.required',
    ])
    expect(catalog.keys[0]).toMatchObject({
      relativeFile: 'account/form.json',
      jsonPath: ['title'],
      sourceText: '新增用户',
      targetText: 'Add user',
    })
  })

  it('preserves a same-named root object inside the file namespace', async () => {
    const root = await createWorkspace()
    const zh = path.join(root, 'src', 'locales', 'zh-cn')
    const en = path.join(root, 'src', 'locales', 'en-us')
    await mkdir(zh, { recursive: true })
    await mkdir(en, { recursive: true })
    await writeFile(
      path.join(zh, 'notifications.json'),
      JSON.stringify({
        title: '消息通知',
        notifications: { success: { title: '同步完成' } },
      }),
    )
    await writeFile(
      path.join(en, 'notifications.json'),
      JSON.stringify({
        title: 'Notifications',
        notifications: { success: { title: 'Sync complete' } },
      }),
    )

    const catalog = await buildLocaleCatalog({ projectRoot: root })

    expect(catalog.keys.map((key) => key.keyPath)).toEqual([
      'notifications.notifications.success.title',
      'notifications.title',
    ])
    expect(catalog.keys[0]).toMatchObject({
      jsonPath: ['notifications', 'success', 'title'],
      sourceText: '同步完成',
      targetText: 'Sync complete',
    })
  })

  it('retains every locale Key without scanning source or classifying unused/dynamic calls', async () => {
    const root = await createWorkspace()
    const zh = path.join(root, 'src', 'locales', 'zh-cn')
    await mkdir(zh, { recursive: true })
    await writeFile(path.join(zh, 'fixture.json'), JSON.stringify({ unused: '保留', dynamic: '动态', aria: '标签' }))
    await writeFile(path.join(root, 'src', 'invalid.ts'), 'this is not valid typescript t(dynamicKey)')
    const result = await analyzeProject({ projectRoot: root, roots: ['src'] })
    expect(result.catalog.keys.map((key) => key.keyPath)).toEqual(['fixture.aria', 'fixture.dynamic', 'fixture.unused'])
    expect(result).toMatchObject({
      source: { routeHints: [], actionHints: [], diagnostics: [], scannedFiles: [] },
      unusedKeys: [], unknownKeys: [],
    })
    expect(result.source).not.toHaveProperty('occurrences')
  })

  it('treats prototype-shaped locale keys as data and does not inherit missing target translations', async () => {
    const root = await createWorkspace()
    const zh = path.join(root, 'src', 'locales', 'zh-cn')
    const en = path.join(root, 'src', 'locales', 'en-us')
    await mkdir(zh, { recursive: true })
    await mkdir(en, { recursive: true })
    const source = JSON.parse('{"__proto__":"原型","constructor":"构造","toString":"文本"}')
    await writeFile(path.join(zh, 'fixture.json'), JSON.stringify(source))
    await writeFile(path.join(en, 'fixture.json'), '{}')
    const catalog = await buildLocaleCatalog({ projectRoot: root })
    expect(catalog.keys).toHaveLength(3)
    expect(catalog.keys.every((key) => key.targetText === undefined)).toBe(true)
    expect(unflattenLocaleObject(flattenLocaleObject(source))).toEqual(source)
  })

  it('does not pollute object prototypes when rebuilding locale data', () => {
    const result = unflattenLocaleObject({
      '__proto__.collectI18nPolluted': 'not global',
      'constructor.prototype.collectI18nOther': 'not global either',
    })
    expect(Object.hasOwn(result, '__proto__')).toBe(true)
    expect(Object.hasOwn(result, 'constructor')).toBe(true)
    expect(Object.prototype).not.toHaveProperty('collectI18nPolluted')
    expect(Object.prototype).not.toHaveProperty('collectI18nOther')
    expect(flattenLocaleObject(result)).toEqual({
      '__proto__.collectI18nPolluted': 'not global',
      'constructor.prototype.collectI18nOther': 'not global either',
    })
  })

  it('round-trips nested objects and arrays', () => {
    const input = {
      common: { actions: ['保存', '取消'], prompt: '继续吗？' },
    }
    const flat = flattenLocaleObject(input)
    expect(flat).toEqual({
      'common.actions.0': '保存',
      'common.actions.1': '取消',
      'common.prompt': '继续吗？',
    })
    expect(unflattenLocaleObject(flat)).toEqual(input)
  })

  it('discovers single-file locale JSONs and preserves literal dots in jsonPath', async () => {
    const root = await createWorkspace()
    const locales = path.join(root, 'src', 'locales')
    await mkdir(locales, { recursive: true })
    await writeFile(
      path.join(locales, 'zh-cn.json'),
      JSON.stringify({ common: { save: '保存', 'Request failed.': '请求失败' } }),
    )
    await writeFile(
      path.join(locales, 'en-us.json'),
      JSON.stringify({ common: { save: 'Save', 'Request failed.': 'Request failed.' } }),
    )

    const catalog = await buildLocaleCatalog({ projectRoot: root })
    expect(catalog.keys).toHaveLength(2)
    expect(catalog.keys.find((item) => item.keyPath === 'common.Request failed.')).toMatchObject({
      namespace: '',
      relativeFile: 'zh-cn.json',
      jsonPath: ['common', 'Request failed.'],
      sourceText: '请求失败',
      targetText: 'Request failed.',
    })
  })

  it('discovers Vue Router history mode and static concrete routes without scanning calls', async () => {
    const root = await createWorkspace()
    await mkdir(path.join(root, 'src', 'router'), { recursive: true })
    await mkdir(path.join(root, 'src', 'locales', 'zh-cn'), { recursive: true })
    await writeFile(path.join(root, 'src', 'locales', 'zh-cn', 'common.json'), JSON.stringify({ title: '首页' }))
    await writeFile(
      path.join(root, 'src', 'router', 'index.ts'),
      `import { createRouter, createWebHashHistory } from 'vue-router'
      // path: '/ignored-comment'
      export default createRouter({
        history: createWebHashHistory(),
        routes: [
          { path: '/', redirect: '/dashboard' },
          { path: '/dashboard' },
          { path: '/users/:id' },
          { path: '/orders' },
          { path: '/:pathMatch(.*)*' },
        ],
      })`,
    )

    const analysis = await analyzeProject({ projectRoot: root, roots: ['src'] })
    expect(analysis.routerMode).toBe('hash')
    expect(analysis.source.routerMode).toBe('hash')
    expect(analysis.discoveredRoutes).toEqual(['/', '/dashboard', '/orders'])
  })
})
