/** Which connector actions wait for a person when nobody set the action individually. `standard` is the behaviour of a team that never chose. */
export const APPROVAL_MODES = ["standard", "autonomous", "strict", "manual"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return (APPROVAL_MODES as readonly unknown[]).includes(value);
}
