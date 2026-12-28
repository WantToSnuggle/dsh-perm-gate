/** Service name both plugins share (declared on the gate's own cordis context). */
export const EXTERNAL_YOLO_SERVICE = 'permGateExternalYolo';
/** Bumped only when the request or answer shape changes incompatibly. */
export const EXTERNAL_YOLO_CONTRACT = 1;
export function createExternalYoloAdjudicator(runtime, feedback) {
    return {
        contract: EXTERNAL_YOLO_CONTRACT,
        async adjudicate(request) {
            const exec = externalExecutionOf(request);
            if (exec === undefined)
                return undefined;
            // Only the YOLO tier delegates its decisions here. Every other preset keeps
            // the host's own approval flow — including that tier's human-facing popup.
            if (runtime.unattendedModeOf(exec) !== 'yolo')
                return undefined;
            const decision = runtime.decideExecution(exec);
            if (decision === undefined)
                return { decision: 'allow' };
            if (decision.kind === 'deny') {
                feedback(exec, decision);
                return { decision: 'deny', reason: decision.reason, displayReason: decision.displayReason };
            }
            // A throwing review (riskHook, audit/event writes, ask-context build, …)
            // is NOT an allow: float the failure to the host, whose contract turns a
            // rejected adjudication into its ordinary approval flow. Only a completed
            // chain that returned nothing to deny means the tier let the action pass.
            const resolved = await runtime.resolveYolo(exec, decision);
            if (resolved === undefined)
                return { decision: 'allow' };
            feedback(exec, resolved);
            return { decision: 'deny', reason: resolved.reason, displayReason: resolved.displayReason };
        },
    };
}
function externalExecutionOf(request) {
    if (request === null || typeof request !== 'object')
        return undefined;
    const tool = typeof request.tool === 'string' ? request.tool.trim() : '';
    if (tool === '')
        return undefined;
    const args = request.arguments !== null && typeof request.arguments === 'object' && !Array.isArray(request.arguments)
        ? request.arguments
        : {};
    const commandText = typeof request.commandText === 'string' && request.commandText !== ''
        ? request.commandText
        : (typeof args.command === 'string' && args.command !== '' ? args.command : undefined);
    return {
        name: tool,
        arguments: args,
        ...(commandText !== undefined ? { commandText } : {}),
        ...(typeof request.cwd === 'string' && request.cwd !== '' ? { cwd: request.cwd } : {}),
        ...(request.callId !== undefined ? { callId: request.callId } : {}),
        ...(request.agent !== undefined ? { agent: request.agent } : {}),
    };
}
