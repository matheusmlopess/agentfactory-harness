import { z } from 'zod'
import { CanonicalPlanSchema, fromCanonical, isCanonical } from './canonical.js'
import { detectCycles } from './graph.js'

const stepIdPattern = /^[a-z0-9_-]+$/

export const StepSchema = z
  .object({
    id: z.string().regex(stepIdPattern, 'Step id must match /^[a-z0-9_-]+$/'),
    agent: z.string().min(1),
    prompt: z.string(),
    dependsOn: z.array(z.string()).default([]),
    timeout: z.number().int().positive().optional(),
    provider: z.enum(['anthropic', 'openai']).optional(),
    model: z.string().optional(),
    // From a canonical plan (craft-plan/0.1); absent in af-plan.json 1.0 files. See canonical.ts.
    /** Step kind; absent = an agent step run through the SDK. `shell` / `delegate` are refused at run time. */
    type: z.enum(['agent', 'shell', 'delegate']).optional(),
    command: z.string().optional(),
    /** An agent step for a CLI agent (claude, codex, agy): refused at run time until A-H-2. */
    cli: z.boolean().optional(),
    /** Canonical fields and x-* keys the harness does not model, kept for a lossless round trip. */
    extra: z.record(z.unknown()).optional(),
  })
  .superRefine((step, ctx) => {
    if (step.type === 'shell' ? !step.command : step.prompt.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: step.type === 'shell' ? 'shell step requires a command' : 'prompt must not be empty',
        path: [step.type === 'shell' ? 'command' : 'prompt'],
      })
    }
  })

export type Step = z.infer<typeof StepSchema>

function validatePlan(
  data: { steps?: unknown },
  ctx: z.RefinementCtx,
): void {
  const steps = data.steps
  if (!Array.isArray(steps)) return

  const ids = new Set<string>()
  for (const step of steps) {
    if (typeof step?.id !== 'string') continue
    if (ids.has(step.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate step id: "${step.id}"`,
      })
      return
    }
    ids.add(step.id)
  }

  let unknownRef = false
  for (const step of steps) {
    if (!Array.isArray(step?.dependsOn)) continue
    for (const dep of step.dependsOn as unknown[]) {
      if (typeof dep === 'string' && !ids.has(dep)) {
        unknownRef = true
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Step "${step.id}" has unknown dependsOn ref: "${dep}"`,
        })
      }
    }
  }
  if (unknownRef || !steps.every((s) => typeof s?.id === 'string' && Array.isArray(s?.dependsOn))) return
  const cycle = detectCycles(steps as Step[])[0]
  if (cycle !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `dependsOn has a cycle: ${cycle.join(' → ')}` })
  }
}

/**
 * Optional, additive studio extension (ui-consolidation P6): carries canvas
 * layout and typed edge metadata for lossless round-trips. The executor and
 * CLI ignore it entirely — old plan files parse unchanged.
 */
export const StudioExtSchema = z.object({
  layout: z.record(z.object({ row: z.number().int(), col: z.number().int() })).default({}),
  edges: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        kind: z.enum(['dependency', 'handoff']),
        payload: z.string().optional(),
      }),
    )
    .default([]),
  /** nodeId → bound chat session id (rollout id). Additive; old files parse. */
  sessions: z.record(z.string()).default({}),
})

export type StudioExt = z.infer<typeof StudioExtSchema>

/** The harness plan (`af-plan.json`, version 1.0). */
export const HarnessPlanSchema = z
  .object({
    version: z.literal('1.0'),
    name: z.string().min(1),
    steps: z.array(StepSchema).min(1),
    'x-studio': StudioExtSchema.optional(),
    /** `craft-plan/0.1` when the plan was read from the canonical format (write it back the same way). */
    format: z.literal('craft-plan/0.1').optional(),
    /** Canonical root fields and x-* keys the harness does not model (canonical.ts). */
    extra: z.record(z.unknown()).optional(),
  })
  .superRefine(validatePlan)

/** A canonical plan whose `x-studio` block is the harness's own canvas data feeds the canvas; others stay in extra. */
function liftStudio(plan: Record<string, unknown>): Record<string, unknown> {
  const extra = plan.extra as Record<string, unknown> | undefined
  const studio = StudioExtSchema.strict().safeParse(extra?.['x-studio'])
  if (!extra || !studio.success) return plan
  const { 'x-studio': _, ...rest } = extra
  return { ...plan, 'x-studio': extra['x-studio'], extra: Object.keys(rest).length > 0 ? rest : undefined }
}

const CanonicalToHarness = CanonicalPlanSchema.transform((p) => liftStudio(fromCanonical(p))).pipe(HarnessPlanSchema)

/** Reads both dialects: af-plan.json 1.0 and the shared CRAFT plan `craft-plan/0.1` (A-H-1). */
export const PlanSchema = z.unknown().transform((data, ctx) => {
  const version = (data as { version?: unknown } | null)?.version
  if (typeof version === 'string' && version.startsWith('craft-plan/') && !isCanonical(data)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `unsupported version '${version}' (expected craft-plan/0.1)` })
    return z.NEVER
  }
  const result = (isCanonical(data) ? CanonicalToHarness : HarnessPlanSchema).safeParse(data)
  if (!result.success) {
    for (const issue of result.error.issues) ctx.addIssue({ ...issue, code: z.ZodIssueCode.custom })
    return z.NEVER
  }
  return result.data
})

export type Plan = z.output<typeof HarnessPlanSchema>
