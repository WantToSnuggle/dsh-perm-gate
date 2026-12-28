/**
 * External-agent adjudication seam.
 *
 * ACP local agents (hosted by another plugin — DS Bot) ask their host for
 * permission with a human label and a JSON payload describing the real tool
 * call. That host bridges the prompt through a wrapper tool the gate sees only
 * as an opaque `approve_agent_action` call (its arguments are the prompt text
 * and a serialized payload). On the YOLO tier the wrapper can clear the gate
 * while the command or file the agent actually wants to touch is never judged
 * as a tool execution of its own.
 *
 * This module provides the seam that closes that gap: `ctx.provide(...)` a
 * small service (`ExternalYoloAdjudicator`) the host plugin can reach through
 * `ctx.get(EXTERNAL_YOLO_SERVICE)`. The host lifts the real action out of its
 * ACP payload and hands it over; this service replays the same decision chain
 * the gate's own `tools/pre-execute` listener runs for a native call on the
 * YOLO tier (`decideExecution` → `resolveYolo`), records the same audit/event
 * rows, feeds a block back into the session, and answers allow / deny.
 *
 * Anything that is not the YOLO tier (another preset, the YOLO switch off, an
 * unusable request) returns `undefined`; the caller must then keep its ordinary
 * approval flow. On the YOLO tier the gate's `gatePresets` stand-down applies
 * exactly as it does to native calls: a preset the gate is not scoped to makes
 * `decideExecution` return nothing, which this seam reports as `allow`. A
 * review that THROWS is never converted into an allow: the rejection reaches
 * the caller, which falls back to its ordinary approval flow. This seam never
 * widens what the gate allows.
 */
import type { PermGateRuntime, PreToolDecisionLike, ToolExecutionLike } from './runtime.js'

/** Service name both plugins share (declared on the gate's own cordis context). */
export const EXTERNAL_YOLO_SERVICE = 'permGateExternalYolo'

/** Bumped only when the request or answer shape changes incompatibly. */
export const EXTERNAL_YOLO_CONTRACT = 1

export interface ExternalActionRequest {
  /** The host agent the external CLI runs under; its Session carries the permission preset. */
  readonly agent: ToolExecutionLike['agent']
  /** Correlation id for this permission request (the ACP request id). */
  readonly callId?: string
  /** The real tool the external agent wants to run, in the gate's vocabulary (`shell`, `edit`, …). */
  readonly tool: string
  /** The real arguments of that tool call. */
  readonly arguments: Record<string, unknown>
  /** The command string when the call executes one (`arguments.command` is kept too). */
  readonly commandText?: string
  /** Working directory the action runs in (the external agent's session cwd). */
  readonly cwd?: string
  /** Local-agent engine id (`doubao-cli`, `trae-cli`, …) — context for logs only. */
  readonly engine?: string
}

export interface ExternalYoloVerdict {
  /** `allow`: the YOLO decision chain let the real action through. `deny`: it blocked it. */
  readonly decision: 'allow' | 'deny'
  /** Machine-readable reason; present on `deny`. */
  readonly reason?: string
  /** User-facing explanation; present on `deny`. */
  readonly displayReason?: PreToolDecisionLike['displayReason']
}

export interface ExternalYoloAdjudicator {
  readonly contract: typeof EXTERNAL_YOLO_CONTRACT
  /**
   * Judge one external action. Resolves `undefined` when this gate is not the
   * one that decides it (not the YOLO tier, or a request that cannot be turned
   * into a gate execution); the caller must not treat that as an allow.
   */
  adjudicate(request: ExternalActionRequest): Promise<ExternalYoloVerdict | undefined>
}

type GateRuntime = Pick<PermGateRuntime, 'unattendedModeOf' | 'decideExecution' | 'resolveYolo'>

export type BlockFeedback = (exec: ToolExecutionLike, decision: PreToolDecisionLike) => void

export function createExternalYoloAdjudicator(runtime: GateRuntime, feedback: BlockFeedback): ExternalYoloAdjudicator {
  return {
    contract: EXTERNAL_YOLO_CONTRACT,
    async adjudicate(request) {
      const exec = externalExecutionOf(request)
      if (exec === undefined) return undefined
      // Only the YOLO tier delegates its decisions here. Every other preset keeps
      // the host's own approval flow — including that tier's human-facing popup.
      if (runtime.unattendedModeOf(exec) !== 'yolo') return undefined
      const decision = runtime.decideExecution(exec)
      if (decision === undefined) return { decision: 'allow' }
      if (decision.kind === 'deny') {
        feedback(exec, decision)
        return { decision: 'deny', reason: decision.reason, displayReason: decision.displayReason }
      }
      // A throwing review (riskHook, audit/event writes, ask-context build, …)
      // is NOT an allow: float the failure to the host, whose contract turns a
      // rejected adjudication into its ordinary approval flow. Only a completed
      // chain that returned nothing to deny means the tier let the action pass.
      const resolved = await runtime.resolveYolo(exec, decision)
      if (resolved === undefined) return { decision: 'allow' }
      feedback(exec, resolved)
      return { decision: 'deny', reason: resolved.reason, displayReason: resolved.displayReason }
    },
  }
}

function externalExecutionOf(request: ExternalActionRequest): ToolExecutionLike | undefined {
  if (request === null || typeof request !== 'object') return undefined
  const tool = typeof request.tool === 'string' ? request.tool.trim() : ''
  if (tool === '') return undefined
  const args = request.arguments !== null && typeof request.arguments === 'object' && !Array.isArray(request.arguments)
    ? request.arguments
    : {}
  const commandText = typeof request.commandText === 'string' && request.commandText !== ''
    ? request.commandText
    : (typeof args.command === 'string' && args.command !== '' ? args.command : undefined)
  return {
    name: tool,
    arguments: args,
    ...(commandText !== undefined ? { commandText } : {}),
    ...(typeof request.cwd === 'string' && request.cwd !== '' ? { cwd: request.cwd } : {}),
    ...(request.callId !== undefined ? { callId: request.callId } : {}),
    ...(request.agent !== undefined ? { agent: request.agent } : {}),
  }
}
