/**
 * The shared CRAFT plan format `craft-plan/0.1` (CRAFT ADR 0002) ⇄ the harness plan (`af-plan.json`, version 1.0).
 *
 * Mapping: `depends_on` ⇄ `dependsOn`, `timeout_seconds` ⇄ `timeout` (ms), `{steps.<id>.stdout}` ⇄ `{{<id>}}`.
 * Canonical fields the harness does not model (`description`, `mode`, `expects`, `remediation`, …) and every
 * `x-*` key travel in `extra` so a plan round-trips unchanged. Steps the harness cannot run yet — `shell`,
 * `delegate`, and agent steps for a CLI agent (`provider` absent or `cli`) — load, and the executor refuses them
 * when they run (A-H-2).
 */
import { z } from 'zod'
import type { Plan, Step } from './schema.js'

export const CANONICAL_FORMAT = 'craft-plan/0.1'

const STEP_TYPES = ['shell', 'agent', 'delegate'] as const
const ROOT_FIELDS = new Set(['version', 'name', 'description', 'mode', 'steps'])
const STEP_FIELDS = new Set([
  'id', 'type', 'description', 'command', 'agent', 'provider', 'model', 'prompt', 'depends_on', 'expects',
  'remediation', 'max_retries', 'timeout_seconds', 'security_clearance', 'evidence_capture',
])
const isExt = (k: string) => k.startsWith('x-')
const nonNegInt = z.number().int().nonnegative()

const CanonicalStepSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]+$/, 'step id must match ^[a-z0-9_-]+$'),
    type: z.enum(STEP_TYPES),
    description: z.string().optional(),
    command: z.string().optional(),
    agent: z.string().optional(),
    provider: z.enum(['cli', 'anthropic', 'openai']).optional(),
    model: z.string().optional(),
    prompt: z.string().optional(),
    depends_on: z.array(z.string()).optional(),
    expects: z.string().optional(),
    remediation: z.enum(['retry', 'escalate', 'skip', 'abort']).optional(),
    max_retries: nonNegInt.optional(),
    timeout_seconds: nonNegInt.optional(),
    security_clearance: z.enum(['approved', 'conditional', 'blocked']).optional(),
    evidence_capture: z.unknown().optional(),
  })
  .passthrough()
  .superRefine((step, ctx) => {
    const unknown = Object.keys(step).filter((k) => !STEP_FIELDS.has(k) && !isExt(k)).sort()
    if (unknown.length > 0)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `step '${step.id}': unknown field(s) ${unknown.join(', ')}` })
    if (step.type === 'shell' && !step.command)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `step '${step.id}': shell step requires 'command'` })
    if (step.type !== 'shell' && !step.prompt)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `step '${step.id}': ${step.type} step requires 'prompt'` })
  })

export type CanonicalStep = z.infer<typeof CanonicalStepSchema>

export const CanonicalPlanSchema = z
  .object({
    version: z.literal(CANONICAL_FORMAT),
    name: z.string().min(1),
    description: z.string().optional(),
    mode: z.string().optional(),
    steps: z.array(CanonicalStepSchema).min(1),
  })
  .passthrough()
  .superRefine((plan, ctx) => {
    const unknown = Object.keys(plan).filter((k) => !ROOT_FIELDS.has(k) && !isExt(k)).sort()
    if (unknown.length > 0)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `unknown root field(s): ${unknown.join(', ')} (extensions must start with 'x-')`,
      })
  })

export type CanonicalPlan = z.infer<typeof CanonicalPlanSchema>

export function isCanonical(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as { version?: unknown }).version === CANONICAL_FORMAT
}

/** `{steps.<id>.stdout}` → `{{<id>}}`; other references (`stderr`, `exit_code`) stay as written. */
export function promptFromCanonical(prompt: string): string {
  return prompt.replace(/\{steps\.([a-z0-9_-]+)\.stdout\}/g, '{{$1}}')
}

export function promptToCanonical(prompt: string): string {
  return prompt.replace(/\{\{([a-z0-9_-]+)\}\}/g, '{steps.$1.stdout}')
}

function pick(obj: Record<string, unknown>, keep: (k: string) => boolean): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => keep(k)))
}

const SDK_PROVIDERS = new Set(['anthropic', 'openai'])

/** Is this canonical field carried by a harness step field (else it travels in `extra`)? */
function mapped(s: CanonicalStep, key: string): boolean {
  if (key === 'provider') return SDK_PROVIDERS.has(String(s.provider))
  if (key === 'timeout_seconds') return (s.timeout_seconds ?? 0) > 0
  return ['id', 'type', 'command', 'agent', 'model', 'prompt', 'depends_on'].includes(key)
}

/** A validated canonical plan → the harness plan shape (PlanSchema validates the result). */
export function fromCanonical(plan: CanonicalPlan): Record<string, unknown> {
  const steps = plan.steps.map((s) => {
    const step: Record<string, unknown> = {
      id: s.id,
      agent: s.agent ?? 'generic',
      prompt: s.prompt !== undefined ? promptFromCanonical(s.prompt) : '',
      dependsOn: s.depends_on ?? [],
    }
    if (s.type !== 'agent') step.type = s.type
    if (s.command !== undefined) step.command = s.command
    if (mapped(s, 'provider')) step.provider = s.provider
    else if (s.type === 'agent') step.cli = true // provider absent or `cli`: a CLI agent such as claude or agy
    if (s.model !== undefined) step.model = s.model
    if (mapped(s, 'timeout_seconds')) step.timeout = s.timeout_seconds! * 1000
    const extra = pick(s, (k) => !mapped(s, k))
    if (Object.keys(extra).length > 0) step.extra = extra
    return step
  })
  const out: Record<string, unknown> = { version: '1.0', name: plan.name, format: CANONICAL_FORMAT, steps }
  const extra = pick(plan, (k) => !['version', 'name', 'steps'].includes(k))
  if (Object.keys(extra).length > 0) out.extra = extra
  return out
}

function stepToCanonical(s: Step): Record<string, unknown> {
  const out: Record<string, unknown> = { id: s.id, type: s.type ?? 'agent' }
  if (s.command !== undefined) out.command = s.command
  if (s.agent !== 'generic') out.agent = s.agent // 'generic' = the harness placeholder; canonical: contract default
  if (s.provider !== undefined) out.provider = s.provider
  if (s.model !== undefined) out.model = s.model
  if (s.prompt) out.prompt = promptToCanonical(s.prompt)
  if (s.dependsOn.length > 0) out.depends_on = s.dependsOn
  if (s.timeout !== undefined) out.timeout_seconds = Math.ceil(s.timeout / 1000)
  return { ...out, ...(s.extra ?? {}) }
}

/** The harness plan → a canonical plan (what the other CRAFT members read). */
export function toCanonical(plan: Plan): CanonicalPlan {
  const out: Record<string, unknown> = { version: CANONICAL_FORMAT, name: plan.name, ...(plan.extra ?? {}) }
  if (plan['x-studio'] !== undefined && !('x-studio' in out)) out['x-studio'] = plan['x-studio']
  out.steps = plan.steps.map(stepToCanonical)
  return CanonicalPlanSchema.parse(out)
}

/**
 * Carry what the canvas does not edit (step kinds, shell commands, CLI agents, canonical fields, x-* keys) from the
 * plan that was loaded into a plan rebuilt from the canvas, matching steps by id.
 */
export function carryCanonical(edited: Plan, original: Plan): Plan {
  const byId = new Map(original.steps.map((s) => [s.id, s]))
  const steps = edited.steps.map((s) => {
    const o = byId.get(s.id)
    if (o === undefined) return s
    const carried = { ...s }
    if (o.type !== undefined) carried.type = o.type
    if (o.command !== undefined) carried.command = o.command
    if (o.cli !== undefined && s.provider === undefined) carried.cli = o.cli
    if (o.extra !== undefined) carried.extra = o.extra
    return carried
  })
  const out: Plan = { ...edited, steps }
  if (original.format !== undefined) out.format = original.format
  if (original.extra !== undefined) out.extra = original.extra
  return out
}

/** Why the harness executor cannot run this step, or undefined when it can (A-H-2 adds a CLI-agent runner). */
export function notRunnableReason(step: Step): string | undefined {
  if (step.type === 'shell') return `step '${step.id}': shell steps are not run by the harness yet (A-H-2); run the plan with agentfactory-gen orchestrate`
  if (step.type === 'delegate') return `step '${step.id}': delegate steps are not run by the harness yet (A-H-2); run the plan with agentfactory-gen orchestrate`
  if (step.cli) return `step '${step.id}': CLI agent '${step.agent}' is not run by the harness yet (A-H-2); set provider anthropic|openai or run the plan with agentfactory-gen orchestrate`
  return undefined
}
