import { describe, expect, it } from 'vitest'

import { EvidenceSchema, TriggerPlanSchema } from './schema.js'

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
})
