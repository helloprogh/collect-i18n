import { describe, expect, it } from 'vitest'

import { EvidenceSchema, ProjectConfigSchema, TriggerPlanSchema } from './schema.js'

const evidence = {
  key: 'fixture.dynamic.label',
  text: '文案',
  route: 'http://127.0.0.1:5173/fixture',
  rect: { x: 1, y: 2, width: 100, height: 20 },
  screenshotPath: '/evidence/fixture.png',
  screenshotSha256: 'a'.repeat(64),
  capturedAt: '2026-12-02T12:00:00.000Z',
  source: 'deterministic',
}

describe('Key-centric boundary contracts', () => {
  it.each(['deterministic', 'agent', 'manual'])('accepts %s Key evidence without occurrence or grade metadata', (source) => {
    expect(EvidenceSchema.parse({ ...evidence, source })).toEqual({ ...evidence, source })
  })

  it('retains the attribute that supplied the live marker', () => {
    const title = { ...evidence, binding: 'marker', attribute: 'title' }
    expect(EvidenceSchema.parse(title)).toEqual(title)
  })

  it('still requires exact Key identity and screenshot content identity', () => {
    expect(EvidenceSchema.safeParse({ ...evidence, key: '' }).success).toBe(false)
    expect(EvidenceSchema.safeParse({ ...evidence, screenshotSha256: undefined }).success).toBe(false)
    expect(EvidenceSchema.safeParse({ ...evidence, screenshotSha256: 'not-a-hash' }).success).toBe(false)
    expect(EvidenceSchema.safeParse({ ...evidence, evidenceGrade: 'A' }).success).toBe(false)
  })

  it('allows bounded Agent plans to wait for a Key without source occurrence descriptors', () => {
    const plan = TriggerPlanSchema.parse({
      version: 1,
      targetKey: evidence.key,
      route: '/fixture',
      steps: [{ type: 'waitForKey', key: evidence.key }, { type: 'capture' }],
    })
    expect(plan.mocks).toEqual([])
    expect(plan.targetKey).toBe(evidence.key)
  })

  it('supports viteMode, browser.channel, and interaction sweep controls in ProjectConfigSchema', () => {
    const config = ProjectConfigSchema.parse({
      projectRoot: '/project',
      app: { viteMode: 'mock' },
      browser: {
        channel: 'msedge',
        sweep: {
          enabled: true,
          interactionEnabled: false,
          unsafeButtonPattern: 'delete|logout',
        },
      },
    })
    expect(config.app.viteMode).toBe('mock')
    expect(config.browser.channel).toBe('msedge')
    expect(config.browser.sweep).toMatchObject({
      enabled: true,
      interactionEnabled: false,
      unsafeButtonPattern: 'delete|logout',
    })
  })
})
