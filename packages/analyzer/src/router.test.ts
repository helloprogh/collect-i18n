import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { analyzeProject, extractRouterInfoFromSource } from './index.js'

it('only follows static route records and calls to history factories', () => {
  const result = extractRouterInfoFromSource(`
    import { createRouter, createWebHistory, createWebHashHistory } from 'vue-router'
    const examples = [{ path: '/ignored' }]
    const apiRequest = { path: '/api/request' }
    const note = "path: '/example'"
    const routes = [
      { path: '/', redirect: '/orders' },
      { path: '/orders', children: [
        { path: '' },
        { path: 'active' },
        { path: 'active', children: [{ path: 'summary' }] },
        { path: '/archived' },
      ] },
      { path: '/users/:id', children: [{ path: 'profile' }] },
      { path: '/:catchAll(.*)' },
      { path: '//example.com' },
      { path: '/../../escape' },
      { path: \`/computed/\${name}\` },
      { path: '/computed/' + name },
      // { path: '/comment' },
    ] as const
    export default createRouter({history: createWebHistory(import.meta.env.BASE_URL), routes})
  `)
  expect(result).toEqual({
    routerMode: 'history',
    routes: ['/', '/orders', '/orders/active', '/orders/active/summary', '/archived'],
  })
})

it('discovers split hash routes independently of locale roots and assigns exact page key hints', async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), 'collect-i18n-hash-'))
  async function put(file: string, source: string) {
    const dest = path.join(projectRoot, file)
    await mkdir(path.dirname(dest), { recursive: true })
    await writeFile(dest, source)
  }
  try {
    await put('translations/zh-cn.json', JSON.stringify({
      form: { save: '保存', apply: '保存', title: '标题', other: '其他', dynamic: '动态', ignored: '忽略' },
    }))
    await put('src/router/index.js', `
      import { createRouter, createWebHashHistory as hash } from 'vue-router'
      import routes from './routes'
      export default createRouter({ history: hash('/admin/'), routes })
    `)
    await put('src/router/routes.ts', `
      import { children as nested } from './children'
      import extra from './extra'
      export default [
        { path: '/', redirect: '/admin/orders' },
        { path: '/admin', children: nested },
        ...extra,
      ] satisfies RouteRecordRaw[]
    `)
    await put('src/router/children.ts', `
      export const children = [{ path: 'orders', component: () => import('@/views/Orders.vue') }]
    `)
    await put('src/router/extra.js', `
      import Home from '../views/Home.vue'
      export default [{ 'path': \`/home\`, component: Home }]
    `)
    await put('src/views/Orders.vue', `
      <script setup lang="ts">
        import Dialog from './Dialog.vue'
        const title = t('form.title') // t('form.ignored')
        // t('form.ignored')
      </script>
      <template><Dialog /><div :title="$t('form.apply')" /></template>
    `)
    await put('src/views/Dialog.vue', `
      <script setup>import Orders from './Orders.vue'</script>
      <template><button>{{ t('form.save') }}</button><div>{{ t('form.' + key) }}</div></template>
    `)
    await put('src/views/Home.vue', `
      <template>
        <button>{{ t('form.other') }}</button>
        <!-- {{ t('form.ignored') }} -->
        <router-link to="/linked">Link</router-link>
        <a href="/admin/#/hash">Link</a>
        <RouterLink to="https://example.org/#/external">External</RouterLink>
        <a href="https://example.org/#/external">External</a>
        <router-link :to="getUrl()">Dynamic</router-link>
      </template>
    `)
    await put('src/api/routes.js', `export default [{ path: '/api-endpoint' }]`)
    await put('src/routes.spec.js', `export default [{ path: '/from-test' }]`)
    await put('src/router/invalid.js', `export default [{ path: '/broken' `)
    await put('src/unrouted.vue', `<template>{{ t('form.ignored') }}</template>`)
    const result = await analyzeProject({ projectRoot, roots: ['translations'] })
    expect(result.routerMode).toBe('hash')
    expect(result.discoveredRoutes).toEqual(['/', '/admin', '/admin/orders', '/home', '/linked', '/hash'])
    expect(result.source.routeHints.map(hint => hint.path)).toEqual(result.discoveredRoutes)
    const forPage = (path: string) => [{ path, confidence: 0.9, source: 'router_config' }]
    expect(result.keyRouteHints).toEqual({
      'form.title': forPage('/admin/orders'),
      'form.save': forPage('/admin/orders'),
      'form.apply': forPage('/admin/orders'),
      'form.other': forPage('/home'),
    })
    expect(result.catalog.keys).toHaveLength(6)
    expect(result.source.routeHints.at(-1)?.source).toBe('navigation_call')
    expect(result.keyRouteHints?.['constructor']).toBeUndefined()
  } finally {
    await rm(projectRoot, { recursive: true, force: true })
  }
})
