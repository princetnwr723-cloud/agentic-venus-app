// Pure billing-state mapping (server + postman shapes). No imports: node-testable.
import type { AccessInfo } from "./billing-client.ts";

/** Pure mapping: server /api/billing/state AND postman /billing/state shapes
 *  (postman has no canRun/limits; paid or owner can run, pc/trial pass through). */
export function mapAccessInfo(d: Record<string, any>): AccessInfo {
  const paid = d.access === "paid";
  return {
    access: paid ? "paid" : "free", owner: Boolean(d.owner),
    canRun: typeof d.canRun === "boolean" ? d.canRun : paid,
    upgradeRequired: typeof d.upgradeRequired === "boolean" ? d.upgradeRequired : !paid,
    plan: d.plan, renewsAt: d.renewsAt ?? d.accessUntil ?? null, cancelled: Boolean(d.cancelled),
    pastDue: Boolean(d.pastDue), provider: d.provider ?? null,
    pc: d.pc, windowEndsAt: d.windowEndsAt ?? null, cloudHours: d.cloudHours ?? null,
    managed: Boolean(d.managed), machine: d.machine, machineConfigured: d.machineConfigured,
    trial: d.trial ?? null, trialEligible: Boolean(d.trialEligible), limits: d.limits, tokens: d.tokens,
  };
}
