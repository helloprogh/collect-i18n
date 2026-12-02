import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'browser',
  target: 'es2022',
  noExternal: ['@collect-i18n/marker'],
  sourcemap: true,
  dts: true,
  clean: true,
})
