import { z } from 'zod'

/**
 * Shared, versioned contracts used at every process boundary. Keep these
 * schemas transport-safe: paths and timestamps are strings and no class
 * instances cross the CLI/service/runtime boundary.
 */

export const LocaleCodeSchema = z.enum(['zh-cn', 'en-us'])
export type LocaleCode = z.infer<typeof LocaleCodeSchema>

// Model-provided session settings are deliberately narrower than the user's
// project config. Accept only simple, non-sensitive language preferences.
const preference = {
  name: z.string().regex(/^[\w.:-]{1,128}$/).refine(name => !/auth|token|secret|password|session|credential|api[-_]?key|^sid$/i.test(name)),
  value: z.string().regex(/^[\p{L}\p{N}_-]{1,32}$/u),
}

export const LocaleSettingsSchema = z.object({
  localeCookie: z.object(preference).strict().optional(),
  localeStorage: z.array(z.object({
    ...preference, area: z.enum(['localStorage', 'sessionStorage']),
  }).strict()).max(20).optional(),
}).strict().refine(settings => {
  const storage = settings.localeStorage ?? []
  return Boolean(settings.localeCookie || storage.length)
    && new Set(storage.map(item => item.area + ':' + item.name)).size === storage.length
})
export type LocaleSettings = z.infer<typeof LocaleSettingsSchema>

export const ProjectConfigSchema = z
  .object({
    version: z.literal(1).default(1),
    projectRoot: z.string().min(1),
    i18n: z.object({
      module: z.string().min(1).default('auto'),
      exportName: z.string().regex(/^[A-Za-z_$][\w$]*$/u).default('i18n'),
    }).default({ module: 'auto', exportName: 'i18n' }),
    stateDirectory: z.string().min(1).default('.collect-i18n'),
    locales: z
      .object({
        source: LocaleCodeSchema.default('zh-cn'),
        target: LocaleCodeSchema.default('en-us'),
        roots: z.array(z.string().min(1)).default(['src']),
      })
      .default({ source: 'zh-cn', target: 'en-us', roots: ['src'] }),
    app: z
      .object({
        baseUrl: z.string().url().default('http://127.0.0.1:5173'),
        // Retained for legacy configs. Vite is launched via its API.
        devCommand: z.string().min(1).optional(),
        workingDirectory: z.string().min(1).optional(),
        healthPath: z.string().default('/'),
        viteMode: z.string().min(1).optional(),
      })
      .default({
        baseUrl: 'http://127.0.0.1:5173',
        healthPath: '/',
      }),
    browser: z
      .object({
        headless: z.boolean().default(true),
        channel: z.enum(['chrome', 'msedge', 'chromium']).optional(),
        viewport: z
          .object({
            width: z.number().int().positive().default(1440),
            height: z.number().int().positive().default(900),
          })
          .default({ width: 1440, height: 900 }),
        locale: z.string().min(1).default('zh-CN'),
        cookies: z
          .array(
            z
              .object({
                name: z.string().min(1).max(200),
                value: z.string().max(4_000),
              })
              .strict(),
          )
          .max(20)
          .default([]),
        localeCookie: z
          .object({
            name: z.string().min(1).max(200),
            value: z.string().max(4_000),
          })
          .strict()
          .optional(),
        localeStorage: z
          .array(
            z
              .object({
                area: z.enum(['localStorage', 'sessionStorage']),
                name: z.string().min(1).max(200),
                value: z.string().min(1).max(4_000),
              })
              .strict(),
          )
          .max(20)
          .optional(),
        timeoutMs: z.number().int().positive().default(15_000),
        loadingSelectors: z
          .array(z.string().min(1).max(200))
          .max(50)
          .optional(),
        loadingCropMarginPx: z.number().int().min(0).max(500).optional(),
        loadingClearWaitMs: z.number().int().positive().optional(),
        /**
         * One-shot deterministic login performed before the first route
         * visit, for login-gated apps. Credentials resolve from
         * COLLECT_I18N_LOGIN_USERNAME / COLLECT_I18N_LOGIN_PASSWORD when
         * absent here, so secrets never have to live in the config file.
         */
        login: z
          .object({
            path: z.string().min(1).default('/login'),
            usernameSelector: z.string().min(1).max(300).default('input[type="text"], input[name*="user" i], input[placeholder*="用户名"], input[placeholder*="账号"]'),
            passwordSelector: z.string().min(1).max(300).default('input[type="password"]'),
            submitSelector: z.string().min(1).max(300).default('button[type="submit"], .el-button--primary'),
            username: z.string().max(200).optional(),
            password: z.string().max(200).optional(),
          })
          .strict()
          .optional(),
        /**
         * Deterministic widget sweep (R7) DOM structure hints. The built-in
         * defaults target Element Plus (collapsed trees, pagination next,
         * cascader/select/date picker panels); any component library can
         * override them, or disable the sweep entirely, without touching the
         * engine. Selectors keep the sweep library-agnostic by configuration.
         */
        sweep: z
          .object({
            enabled: z.boolean().default(true),
            interactionEnabled: z.boolean().default(true),
            maxInteractions: z.number().int().min(1).max(60).optional(),
            canvasPan: z.boolean().optional(),
            panSelector: z.string().min(1).max(300).optional(),
            unsafeButtonPattern: z.string().min(1).max(500).optional(),
            treeExpandSelector: z.string().min(1).max(300).optional(),
            paginationNextSelector: z.string().min(1).max(300).optional(),
            deepWidgetSelector: z.string().min(1).max(300).optional(),
            closePopperSelector: z.string().min(1).max(300).optional(),
          })
          .strict()
          .optional(),
        /**
         * Interaction-layer DOM hints, appended to the built-in selector
         * groups (Element Plus + ARIA + Ant Design/naive-ui/Arco classes).
         * Same append-only contract as loadingSelectors: built-ins never
         * regress, custom libraries are supported by configuration alone.
         */
        controls: z
          .object({
            dropdownOptionSelector: z.string().min(1).max(500).optional(),
            dialogSelector: z.string().min(1).max(500).optional(),
            toastHostSelector: z.string().min(1).max(500).optional(),
          })
          .strict()
          .optional(),
      })
      .default({
        headless: true,
        viewport: { width: 1440, height: 900 },
        locale: 'zh-CN',
        cookies: [],
        timeoutMs: 15_000,
      }),
    instrumentation: z
      .object({
        enabled: z.boolean().default(true),
        devOnly: z.boolean().default(true),
      })
      .default({ enabled: true, devOnly: true }),
  })
  .strict()

export type ProjectConfig = z.infer<typeof ProjectConfigSchema>

export const SourceLocationSchema = z
  .object({
    file: z.string().min(1),
    line: z.number().int().positive(),
    column: z.number().int().nonnegative(),
    endLine: z.number().int().positive().optional(),
    endColumn: z.number().int().nonnegative().optional(),
  })
  .strict()

export type SourceLocation = z.infer<typeof SourceLocationSchema>

export const LocaleKeySchema = z
  .object({
    id: z.string().min(1),
    keyPath: z.string().min(1),
    namespace: z.string(),
    relativeFile: z.string().min(1),
    jsonPath: z.array(z.string().min(1)).min(1),
    sourceText: z.string(),
    targetText: z.string().optional(),
    sourceLocale: LocaleCodeSchema.default('zh-cn'),
    targetLocale: LocaleCodeSchema.default('en-us'),
  })
  .strict()

export type LocaleKey = z.infer<typeof LocaleKeySchema>

export const RouteHintSchema = z
  .object({
    path: z.string().min(1),
    source: z.enum(['router_config', 'navigation_call', 'filename', 'agent']),
    confidence: z.number().min(0).max(1),
    params: z.record(z.string(), z.string()).optional(),
    location: SourceLocationSchema.optional(),
  })
  .strict()

export type RouteHint = z.infer<typeof RouteHintSchema>

export const ActionKindSchema = z.enum([
  'navigate',
  'click',
  'fill',
  'focus',
  'blur',
  'hover',
  'submit',
  'select',
  'wait',
  'custom',
])

export const ActionHintSchema = z
  .object({
    kind: ActionKindSchema,
    selector: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    value: z.string().optional(),
    event: z.string().min(1).optional(),
    source: z.enum(['template', 'script', 'validation_rule', 'agent']),
    confidence: z.number().min(0).max(1),
    location: SourceLocationSchema.optional(),
  })
  .strict()

export type ActionHint = z.infer<typeof ActionHintSchema>

export const MockRuleSchema = z
  .object({
    id: z.string().min(1).max(100),
    transport: z.enum(['http', 'axios']).optional(),
    url: z.string().min(1).max(1_000),
    method: z.string().max(20).transform((value) => value.toUpperCase()).optional(),
    query: z.record(z.string(), z.string()).optional(),
    requestBody: z.record(z.string(), z.unknown()).optional(),
    optional: z.boolean().optional(),
    status: z.number().int().min(100).max(599).default(200),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
    delayMs: z.number().int().min(0).max(10_000).optional(),
    once: z.boolean().optional(),
  })
  .strict()
  .refine(rule => rule.transport !== 'axios' || Boolean(rule.method), 'Axios adapter mocks require an explicit method')

const maxActiveMocks = 30
const maxPlanMocks = 120
const maxPlanStages = 16
export const MockRulesSchema = z.array(MockRuleSchema).max(maxActiveMocks).refine(
  rules => new Set(rules.map(rule => rule.id)).size === rules.length,
  'Mock rule IDs must be unique',
)

const MockHitSchema = z.object({
  id: MockRuleSchema.shape.id,
  count: z.number().int().nonnegative(),
}).strict()

export type MockHit = z.infer<typeof MockHitSchema>
export type MockRule = z.infer<typeof MockRuleSchema>
export type MockRuleInput = z.input<typeof MockRuleSchema>

export const BoundingBoxSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
  })
  .strict()

export const TriggerActionSchema = z
  .object({
    kind: ActionKindSchema,
    selector: z.string().min(1).optional(),
    value: z.string().optional(),
    url: z.string().min(1).optional(),
    timeoutMs: z.number().int().positive().optional(),
    description: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((action, context) => {
    if (action.kind === 'navigate' && !action.url) {
      context.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'navigate actions require url',
      })
    }
    if (
      ['click', 'fill', 'focus', 'blur', 'hover', 'submit', 'select'].includes(
        action.kind,
      ) &&
      !action.selector
    ) {
      context.addIssue({
        code: 'custom',
        path: ['selector'],
        message: `${action.kind} actions require selector`,
      })
    }
  })

export type TriggerAction = z.infer<typeof TriggerActionSchema>

const PlanLocatorIndexSchema = z.number().int().nonnegative().max(1_000).optional()

const [css, role, text, label, testId] = [
  z.object({ kind: z.literal('css'), value: z.string().min(1).max(500), index: PlanLocatorIndexSchema }).strict(),
  z.object({ kind: z.literal('role'), value: z.string().min(1).max(100), name: z.string().max(200).optional(), index: PlanLocatorIndexSchema }).strict(),
  z.object({ kind: z.literal('text'), value: z.string().min(1).max(300), exact: z.boolean().optional(), index: PlanLocatorIndexSchema }).strict(),
  z.object({ kind: z.literal('label'), value: z.string().min(1).max(300), exact: z.boolean().optional(), index: PlanLocatorIndexSchema }).strict(),
  z.object({ kind: z.literal('testId'), value: z.string().min(1).max(200), index: PlanLocatorIndexSchema }).strict(),
] as const

// A single enclosing row, card or dialog keeps repeated labels deterministic.
// No recursion or selector interpolation is needed.
const scope = { within: z.discriminatedUnion('kind', [css, role, text, label, testId]).optional() }
export const PlanLocatorSchema = z.discriminatedUnion('kind', [
  css.extend(scope), role.extend(scope), text.extend(scope), label.extend(scope), testId.extend(scope),
])

export type PlanLocator = z.infer<typeof PlanLocatorSchema>

const PlanTargetStepSchema = z.object({
  locator: PlanLocatorSchema,
  timeoutMs: z.number().int().min(100).max(30_000).optional(),
})

const PointSchema = z.object({
  x: z.number().min(0).max(100_000),
  y: z.number().min(0).max(100_000),
}).strict()

const ClipboardText = z.string().max(10_000)
const ClipboardHtml = z.string().min(1).max(10_000).optional()
const ClipboardTimeout = PlanTargetStepSchema.shape.timeoutMs

const StageIdSchema = z.string().regex(/^[\p{L}\p{N}_.-]{1,64}$/u)
const HeldKeySchema = z.enum(['Shift', 'Control', 'Alt', 'Meta', 'Space'])

export const PlanStepSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stage'), id: StageIdSchema,
    mocks: MockRulesSchema.default([]),
  }).strict(),
  z.object({ type: z.literal('goto'), path: z.string().min(1).max(1_000) }).strict(),
  z.object({ type: z.literal('click'), ...PlanTargetStepSchema.shape }).strict(),
  z.object({ type: z.literal('fill'), ...PlanTargetStepSchema.shape, value: z.string().max(10_000) }).strict(),
  z.object({
    type: z.literal('setClipboard'), text: ClipboardText, html: ClipboardHtml, timeoutMs: ClipboardTimeout,
  }).strict(),
  z.object({
    type: z.literal('copy'), locator: PlanLocatorSchema.optional(), selectAll: z.boolean().optional(), timeoutMs: ClipboardTimeout,
  }).strict().refine(step => step.locator || step.selectAll === undefined, 'copy.selectAll requires a locator'),
  z.object({
    type: z.literal('paste'), locator: PlanLocatorSchema.optional(), text: ClipboardText.optional(),
    html: ClipboardHtml, timeoutMs: ClipboardTimeout,
  }).strict().refine(step => step.html === undefined || step.text !== undefined, 'paste.html requires a text fallback'),
  z.object({
    type: z.literal('waitForClipboard'), text: ClipboardText.optional(), timeoutMs: ClipboardTimeout,
  }).strict(),
  z.object({ type: z.literal('press'), ...PlanTargetStepSchema.shape, key: z.string().min(1).max(50) }).strict(),
  z.object({ type: z.literal('select'), ...PlanTargetStepSchema.shape, value: z.string().max(1_000) }).strict(),
  z.object({ type: z.literal('hover'), ...PlanTargetStepSchema.shape }).strict(),
  z.object({ type: z.literal('focus'), ...PlanTargetStepSchema.shape }).strict(),
  z.object({ type: z.literal('blur'), ...PlanTargetStepSchema.shape }).strict(),
  z.object({
    type: z.literal('keyDown'), key: HeldKeySchema, locator: PlanLocatorSchema.optional(),
    timeoutMs: PlanTargetStepSchema.shape.timeoutMs,
  }).strict(),
  z.object({ type: z.literal('keyUp'), key: HeldKeySchema }).strict(),
  z.object({ type: z.literal('hoverAt'), ...PlanTargetStepSchema.shape, position: PointSchema }).strict(),
  z.object({ type: z.literal('clickAt'), ...PlanTargetStepSchema.shape, position: PointSchema }).strict(),
  z.object({ type: z.literal('doubleClick'), ...PlanTargetStepSchema.shape, position: PointSchema.optional() }).strict(),
  z.object({ type: z.literal('rightClick'), ...PlanTargetStepSchema.shape, position: PointSchema.optional() }).strict(),
  z.object({ type: z.literal('mouseDown'), ...PlanTargetStepSchema.shape, position: PointSchema.optional() }).strict(),
  z.object({
    type: z.literal('mouseMove'), locator: PlanLocatorSchema.optional(), position: PointSchema.optional(),
    deltaX: z.number().min(-100_000).max(100_000).optional(),
    deltaY: z.number().min(-100_000).max(100_000).optional(),
    steps: z.number().int().min(1).max(100).optional(), timeoutMs: PlanTargetStepSchema.shape.timeoutMs,
  }).strict().refine(step => step.locator
    ? step.deltaX === undefined && step.deltaY === undefined
    : !step.position && Boolean(step.deltaX || step.deltaY),
  'mouseMove requires a locator with optional position or a nonzero relative delta'),
  z.object({ type: z.literal('mouseUp') }).strict(),
  z.object({
    type: z.literal('drag'), ...PlanTargetStepSchema.shape, from: PointSchema.optional(),
    target: PlanLocatorSchema.optional(), to: PointSchema.optional(),
    steps: z.number().int().min(1).max(100).optional(),
  }).strict().refine(step => step.to || step.target, 'drag requires to or target'),
  z.object({
    type: z.literal('wheel'), ...PlanTargetStepSchema.shape, position: PointSchema.optional(),
    deltaX: z.number().min(-5_000).max(5_000).optional(), deltaY: z.number().min(-5_000).max(5_000),
  }).strict().refine(step => step.deltaX || step.deltaY, 'wheel requires a nonzero delta'),
  z.object({
    type: z.literal('waitForLocator'), ...PlanTargetStepSchema.shape,
    state: z.enum(['visible', 'hidden', 'attached', 'detached', 'enabled', 'disabled']).optional(),
  }).strict(),
  z.object({
    type: z.literal('waitForMock'), id: MockRuleSchema.shape.id,
    count: z.number().int().min(1).max(100).optional(), timeoutMs: PlanTargetStepSchema.shape.timeoutMs,
  }).strict(),
  z.object({
    type: z.literal('waitForMockPending'), id: MockRuleSchema.shape.id, timeoutMs: PlanTargetStepSchema.shape.timeoutMs,
  }).strict(),
  z.object({ type: z.literal('explore'), maxSteps: z.number().int().min(1).max(60).optional() }).strict(),
  z.object({
    type: z.literal('extendTimer'), fromMs: z.number().int().min(50).max(5_000),
    toMs: z.number().int().min(51).max(10_000),
  }).strict().refine(step => step.toMs > step.fromMs, 'extendTimer must increase the original delay'),
  z.object({ type: z.literal('wait'), milliseconds: z.number().int().min(0).max(5_000) }).strict(),
  z.object({ type: z.literal('waitForKey'), key: z.string().min(1).max(500), timeoutMs: z.number().int().min(100).max(60_000).optional() }).strict(),
  z.object({ type: z.literal('waitForText'), text: z.string().min(1).max(500), timeoutMs: z.number().int().min(100).max(30_000).optional() }).strict(),
  z.object({ type: z.literal('capture') }).strict(),
  z.object({ type: z.literal('reload') }).strict(),
])

export const TriggerPlanSchema = z.object({
  version: z.literal(1),
  targetKey: z.string().min(1).max(500),
  route: z.string().min(1).max(1_000).optional(),
  mocks: MockRulesSchema.default([]),
  steps: z.array(PlanStepSchema).min(1).max(160).optional(),
  timeoutMs: z.number().int().min(1_000).max(240_000).optional(),
  blockUnmockedWrites: z.literal(true).optional(),
  rationale: z.string().max(1_000).optional(),
}).strict().transform((plan, ctx) => {
  if (!plan.steps && !plan.mocks.length) {
    ctx.addIssue({ code: 'custom', path: ['steps'], message: 'Specify steps or a nonempty mock scenario' })
    return z.NEVER
  }
  return { ...plan, steps: plan.steps ?? [{ type: 'explore' as const }] }
}).superRefine((plan, ctx) => {
  const stageIds = new Set<string>()
  const mockIds = new Set(plan.mocks.map(rule => rule.id))
  const finalStage = plan.steps.findLastIndex(step => step.type === 'stage')
  let stageStart = 0
  let activeMocks = plan.mocks
  let pressedAt: number | undefined
  let heldKey: { key: string; index: number } | undefined
  plan.steps.forEach((step, index) => {
    const checkpoint = step.type === 'capture' || step.type.startsWith('wait')
    const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['steps', index], message })
    if (step.type === 'stage') {
      if (plan.steps[0]?.type !== 'stage') issue('A staged plan must start with a stage')
      if (stageIds.has(step.id)) issue('Stage IDs must be unique')
      stageIds.add(step.id)
      if (stageIds.size > maxPlanStages) issue(`A plan supports at most ${maxPlanStages} stages`)
      if (!plan.steps[index + 1] || plan.steps[index + 1]?.type === 'stage') issue('A stage requires an action')
      for (const rule of step.mocks) {
        if (mockIds.has(rule.id)) issue(`Mock rule IDs must be unique across stages: ${rule.id}`)
        mockIds.add(rule.id)
      }
      if (mockIds.size > maxPlanMocks) issue(`A plan supports at most ${maxPlanMocks} mocks`)
      activeMocks = [...step.mocks, ...plan.mocks]
      if (activeMocks.length > maxActiveMocks) issue(`A stage including shared mocks supports at most ${maxActiveMocks} mocks`)
      stageStart = index + 1
    }
    if (step.type === 'extendTimer') {
      if (plan.steps.slice(stageStart, index).some(s => s.type === 'extendTimer' || s.type === 'capture')) {
        issue('Use extendTimer only once per stage, before its first capture')
      }
      const capture = plan.steps.findIndex((s, i) => i > index && s.type === 'capture')
      const actions = plan.steps.slice(index + 1, capture)
      if (capture < 0 || !actions.some(s => !s.type.startsWith('wait')) ||
          actions.some(s => ['stage', 'goto', 'reload', 'explore'].includes(s.type))) {
        issue('extendTimer requires a same-page interaction followed by capture')
      }
    }
    if (pressedAt !== undefined) {
      if (step.type === 'mouseUp') pressedAt = undefined
      else if (!checkpoint && step.type !== 'mouseMove') issue(`${step.type} is not allowed while the mouse is held`)
    } else if (step.type === 'mouseDown') {
      pressedAt = index
    } else if (step.type === 'mouseMove' || step.type === 'mouseUp') {
      issue(`${step.type} requires a preceding mouseDown`)
    } else if (step.type === 'keyUp') {
      if (heldKey?.key !== step.key) issue('keyUp requires a matching keyDown')
      heldKey = undefined
    } else if (heldKey && !checkpoint && step.type !== 'hover' && step.type !== 'hoverAt') {
      issue(`${step.type} is not allowed while a key is held`)
    } else if (step.type === 'keyDown') {
      heldKey = { key: step.key, index }
    }
    if (step.type !== 'waitForMock' && step.type !== 'waitForMockPending') return
    const rule = activeMocks.find(mock => mock.id === step.id)
    if (step.type === 'waitForMockPending') {
      if (index < finalStage) issue('waitForMockPending must capture the primary key in the final stage')
      if (!rule?.delayMs || rule.optional) issue('waitForMockPending requires a non-optional mock with delayMs')
    } else if (!rule || (rule.once && (step.count ?? 1) > 1)) {
      issue('waitForMock requires a known rule and reachable count')
    }
  })
  if (pressedAt !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['steps', pressedAt], message: 'mouseDown requires a matching mouseUp in the same plan' })
  }
  if (heldKey) {
    ctx.addIssue({ code: 'custom', path: ['steps', heldKey.index], message: 'keyDown requires a matching keyUp in the same plan' })
  }
})

export type TriggerPlan = z.input<typeof TriggerPlanSchema>
export type ParsedTriggerPlan = z.output<typeof TriggerPlanSchema>

/**
 * Session lifecycle as the store actually persists it (closeSession /
 * resumeSession / interruptProjectSessions). The previous enum listed
 * aspirational phases (initialized / waiting_agent / ...) that no writer ever
 * produced — task stage carries that information instead.
 */
export const SessionStatusSchema = z.enum([
  'running',
  'stopped',
  'interrupted',
  'failed',
])

/** Exact per-status task counts as returned by StateStore.status(). */
export const SessionCountsSchema = z
  .object({
    total: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    captured: z.number().int().nonnegative(),
    needs_agent: z.number().int().nonnegative(),
    needs_manual: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  })
  .strict()

/**
 * The session-level subset of StateStore.status() output. Kept strict so a
 * store-side rename fails the drift-guard test in cli instead of silently
 * diverging from the JSON protocol.
 */
export const SessionSummarySchema = z
  .object({
    id: z.string().min(1),
    project_root: z.string().min(1),
    status: SessionStatusSchema,
    counts: SessionCountsSchema,
  })
  .strict()

/**
 * Evidence row as persisted in the evidence table's data_json (a
 * CollectedEvidence from the runner). The previous shape described an
 * aspirational record that no writer ever produced.
 */
export const EvidenceSchema = z
  .object({
    key: z.string().min(1),
    binding: z.literal('marker').optional(),
    attribute: z.string().min(1).optional(),
    text: z.string(),
    route: z.string().min(1),
    rect: BoundingBoxSchema,
    screenshotPath: z.string().min(1),
    screenshotSha256: z.string().regex(/^[a-f0-9]{64}$/i),
    capturedAt: z.string().datetime({ offset: true }),
    source: z.enum(['deterministic', 'agent', 'manual']),
    plan: z.unknown().optional(),
    stageId: StageIdSchema.optional(),
    mockHits: z.array(MockHitSchema).max(maxPlanMocks).optional(),
  })
  .strict()

export const TaskStatusSchema = z.enum([
  'pending',
  'running',
  'captured',
  'needs_agent',
  'needs_manual',
  'failed',
  'skipped',
])

export type TaskStatus = z.infer<typeof TaskStatusSchema>

export type SessionStatus = z.infer<typeof SessionStatusSchema>
export type SessionCounts = z.infer<typeof SessionCountsSchema>
export type SessionSummary = z.infer<typeof SessionSummarySchema>

export const AgentTaskSchema = z
  .object({
    id: z.string().min(1),
    sessionId: z.string().min(1),
    key: LocaleKeySchema,
    status: TaskStatusSchema,
    routeHints: z.array(RouteHintSchema).default([]),
    actionHints: z.array(ActionHintSchema).default([]),
    attempts: z.number().int().nonnegative().default(0),
    lastError: z.string().optional(),
  })
  .strict()

export type AgentTask = z.infer<typeof AgentTaskSchema>

export const JsonCommandErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
    retryable: z.boolean().default(false),
  })
  .strict()

export const JsonCommandResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      command: z.string().min(1),
      timestamp: z.string().datetime({ offset: true }),
      data: z.unknown(),
      warnings: z.array(z.string()).default([]),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      command: z.string().min(1),
      timestamp: z.string().datetime({ offset: true }),
      error: JsonCommandErrorSchema,
      warnings: z.array(z.string()).default([]),
    })
    .strict(),
])

export type JsonCommandResult = z.infer<typeof JsonCommandResultSchema>

export function commandSuccess<T>(
  command: string,
  data: T,
  warnings: string[] = [],
): JsonCommandResult & { ok: true; data: T } {
  return {
    ok: true,
    command,
    timestamp: new Date().toISOString(),
    data,
    warnings,
  }
}

export function commandFailure(
  command: string,
  error: z.input<typeof JsonCommandErrorSchema>,
  warnings: string[] = [],
): JsonCommandResult & { ok: false } {
  return {
    ok: false,
    command,
    timestamp: new Date().toISOString(),
    error: JsonCommandErrorSchema.parse(error),
    warnings,
  }
}
