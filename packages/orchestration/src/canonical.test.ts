import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { carryCanonical, notRunnableReason, promptFromCanonical, promptToCanonical, toCanonical } from './canonical.js'
import { Executor, type StepEvent } from './executor.js'
import { PlanSchema, type Plan } from './schema.js'

const dir = join(import.meta.dirname, 'fixtures', 'craft')
const read = (path: string): unknown => JSON.parse(readFileSync(join(dir, path), 'utf8'))
const plans = (group: string) =>
  readdirSync(join(dir, group))
    .filter((f) => f.endsWith('.plan.json'))
    .map((f) => `${group}/${f}`)
const SAMPLE = 'release-notes.sample.plan.json'

describe('craft-plan/0.1 (A-H-1)', () => {
  it('loads the CRAFT sample plan (ADR 0002 acceptance check)', () => {
    const plan = PlanSchema.parse(read(SAMPLE))
    expect(plan.format).toBe('craft-plan/0.1')
    const [collect, summarize, review] = plan.steps
    expect(collect).toMatchObject({ id: 'collect', type: 'shell', command: 'echo changelog' })
    expect(summarize).toMatchObject({ agent: 'agy', cli: true, dependsOn: ['collect'], prompt: 'Summarize: {{collect}}' })
    expect(review).toMatchObject({ provider: 'anthropic', prompt: 'Review the summary' })
    expect(plan.extra?.['x-af']).toEqual({ version: '2.1.0' })
  })

  it('writes it back unchanged (x-* keys and unmapped fields survive)', () => {
    const sample = read(SAMPLE)
    expect(toCanonical(PlanSchema.parse(sample))).toEqual(sample)
  })

  it.each(plans('valid'))('accepts %s and round-trips it', (path) => {
    const data = read(path)
    expect(toCanonical(PlanSchema.parse(data))).toEqual(data)
  })

  it.each(plans('invalid'))('rejects %s', (path) => {
    expect(PlanSchema.safeParse(read(path)).success).toBe(false)
  })

  it.each(plans('undecided'))('handles %s without throwing', (path) => {
    expect(() => PlanSchema.safeParse(read(path))).not.toThrow()
  })

  it('names the version it cannot read', () => {
    expect(JSON.stringify(PlanSchema.safeParse(read('invalid/wrong-version.plan.json')))).toContain(
      "unsupported version 'craft-plan/9.9'",
    )
  })

  it('maps step outputs between the two template syntaxes', () => {
    expect(promptFromCanonical('a {steps.x.stdout} b {steps.x.stderr}')).toBe('a {{x}} b {steps.x.stderr}')
    expect(promptToCanonical('a {{x}}')).toBe('a {steps.x.stdout}')
  })

  it('maps timeout_seconds to timeout in ms and back', () => {
    const plan = PlanSchema.parse({
      version: 'craft-plan/0.1',
      name: 't',
      steps: [{ id: 'a', type: 'agent', provider: 'openai', prompt: 'p', timeout_seconds: 30 }],
    })
    expect(plan.steps[0]!.timeout).toBe(30_000)
    expect(toCanonical(plan).steps[0]!.timeout_seconds).toBe(30)
  })

  it('keeps af-plan.json 1.0 files as they are', () => {
    const af = { version: '1.0', name: 'x', steps: [{ id: 'a', agent: 'g', prompt: 'p', dependsOn: [] }] }
    expect(PlanSchema.parse(af)).toEqual(af)
  })

  it('carries what the canvas does not edit into a plan rebuilt from it', () => {
    const loaded = PlanSchema.parse(read(SAMPLE))
    const edited: Plan = {
      version: '1.0',
      name: 'release-notes',
      steps: loaded.steps.map((s) => ({ id: s.id, agent: s.agent, prompt: s.prompt || 'x', dependsOn: s.dependsOn })),
    }
    const carried = carryCanonical(edited, loaded)
    expect(carried.format).toBe('craft-plan/0.1')
    expect(carried.steps[0]).toMatchObject({ type: 'shell', command: 'echo changelog' })
    expect(carried.steps[1]!.cli).toBe(true)
  })
})

describe('executor and canonical steps', () => {
  it('refuses shell, delegate and CLI-agent steps and runs the SDK step', async () => {
    const plan = PlanSchema.parse(read(SAMPLE))
    expect(notRunnableReason(plan.steps[0]!)).toMatch(/shell steps are not run by the harness/)
    expect(notRunnableReason(plan.steps[1]!)).toMatch(/CLI agent 'agy'/)
    expect(notRunnableReason(plan.steps[2]!)).toBeUndefined()
    const ran: string[] = []
    const events: StepEvent[] = []
    const exec = new Executor(plan, { agentRunner: async (step) => (ran.push(step.id), 'ok') })
    for await (const e of exec.run()) events.push(e)
    expect(ran).toEqual(['sdk-review'])
    const status = Object.fromEntries(events.filter((e) => e.type !== 'plan:done').map((e) => [e.stepId, e.status]))
    expect(status).toMatchObject({ collect: 'error', summarize: 'skipped', 'sdk-review': 'done' })
  })
})
