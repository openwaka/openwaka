/** UTF-8 bytes. */
export const PERSONAL_CONTEXT_LIMIT = 16 * 1024;
export type PersonalContext = { instructions: string; revision: string | null; refinedAt?: string };
