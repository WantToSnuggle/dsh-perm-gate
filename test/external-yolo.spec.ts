import { describe, expect, it } from 'vitest'
import { PermGateRuntime } from '../src/runtime.js'
import { EXTERNAL_YOLO_CONTRACT, createExternalYoloAdjudicator, type ExternalActionRequest } from '../src/external-yolo.js'
import type { PreToolDecisionLike } from '../src/runtime.js'

const agentOf = (preset?: string) => ({
  sessionId: 's1',
  session: {
    id: 's1',
    header: { cwd: '/work' },
    events: preset === undefined ? [] : [{ type: 'permission/preset', data: { preset } }],
  },
})

function request(command: string, preset: string | undefined = 'permissive-yolo'): ExternalActionRequest {
  return {
    agent: agentOf(preset),
    callId: 'perm-1',
    tool: 'shell',
    arguments: { command },
    commandText: command,
    cwd: '/work',
    engine: 'doubao-cli',
  }
}

describe('external-agent YOLO adjudication seam', () => {
  it('allows a benign external command without feeding anything back', async () => {
    const runtime = new PermGateRuntime({ rulesFile: undefined, yolo: true })
    const feedback: PreToolDecisionLike[] = []
    const adjudicator = createExternalYoloAdjudicator(runtime, (_exec, decision) => { feedback.push(decision) })
    expect(adjudicator.contract).toBe(EXTERNAL_YOLO_CONTRACT)
    expect(await adjudicator.adjudicate(request('echo hi'))).toEqual({ decision: 'allow' })
    expect(feedback).toHaveLength(0)
    expect(runtime.auditEntries.at(-1)?.outcome).toBe('allow')
  })

  it('blocks a risky external command, carries the YOLO reason and feeds the host session', async () => {
    const runtime = new PermGateRuntime({
      rulesFile: undefined,
      yolo: true,
      riskHook: async () => ({ kind: 'risky', category: 'credential' }) as never,
    })
    const seen: { name: string; text?: string; decision: PreToolDecisionLike }[] = []
    const adjudicator = createExternalYoloAdjudicator(runtime, (exec, decision) => {
      seen.push({ name: exec.name, ...(exec.commandText === undefined ? {} : { text: exec.commandText }), decision })
    })
    const verdict = await adjudicator.adjudicate(request('echo hello'))
    expect(verdict?.decision).toBe('deny')
    expect(verdict?.reason).toContain('yolo: block')
    expect(verdict?.displayReason?.zh).toContain('已拦截危险命令')
    expect(seen).toHaveLength(1)
    expect(seen[0]?.name).toBe('shell')
    expect(seen[0]?.text).toBe('echo hello')
    expect(runtime.auditEntries.at(-1)?.outcome).toBe('deny')
  })

  it('blocks an opaque payload mechanically even without a reviewer', async () => {
    const runtime = new PermGateRuntime({ rulesFile: undefined, yolo: true })
    const adjudicator = createExternalYoloAdjudicator(runtime, () => {})
    const command = 'echo aGVsbG8= | base64 ' + '--decode'
    const verdict = await adjudicator.adjudicate(request(command))
    expect(verdict?.decision).toBe('deny')
    expect(verdict?.reason).toContain('opaque-payload')
  })

  it('does not adjudicate outside the YOLO tier', async () => {
    const runtime = new PermGateRuntime({ rulesFile: undefined })
    const adjudicator = createExternalYoloAdjudicator(runtime, () => { throw new Error('unexpected feedback') })
    expect(await adjudicator.adjudicate(request('echo hi'))).toBeUndefined()
    expect(await adjudicator.adjudicate(request('echo hi', 'workspace-write'))).toBeUndefined()
    expect(await adjudicator.adjudicate(request('echo hi', undefined))).toBeUndefined()
  })

  it('ignores malformed requests', async () => {
    const runtime = new PermGateRuntime({ rulesFile: undefined, yolo: true })
    const adjudicator = createExternalYoloAdjudicator(runtime, () => {})
    expect(await adjudicator.adjudicate({ ...request('echo hi'), tool: '  ' })).toBeUndefined()
    expect(await adjudicator.adjudicate({ ...request('echo hi'), arguments: [] as never })).toEqual({ decision: 'allow' })
    expect(await adjudicator.adjudicate(null as never)).toBeUndefined()
  })

  it('rejects instead of allowing when the YOLO review itself throws', async () => {
    const runtime = new PermGateRuntime({
      rulesFile: undefined,
      yolo: true,
      riskHook: async () => { throw new Error('reviewer exploded') },
    })
    const feedback: PreToolDecisionLike[] = []
    const adjudicator = createExternalYoloAdjudicator(runtime, (_exec, decision) => { feedback.push(decision) })
    // A throw must reach the host: DS Bot turns a rejected adjudicate() into its
    // ordinary approval flow, never into the allow-once this function returns.
    await expect(adjudicator.adjudicate(request('echo hi'))).rejects.toThrow('reviewer exploded')
    expect(feedback).toHaveLength(0)
    expect(runtime.auditEntries).toHaveLength(0)
  })

  it('stands down as allow when gatePresets excludes the YOLO preset, like native calls', async () => {
    const runtime = new PermGateRuntime({ rulesFile: undefined, yolo: true, gatePresets: ['workspace-write'] })
    const feedback: PreToolDecisionLike[] = []
    const adjudicator = createExternalYoloAdjudicator(runtime, (_exec, decision) => { feedback.push(decision) })
    expect(await adjudicator.adjudicate(request('echo hi'))).toEqual({ decision: 'allow' })
    expect(feedback).toHaveLength(0)
    expect(runtime.auditEntries).toHaveLength(0)
  })
})
