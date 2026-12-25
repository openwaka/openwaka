import type { Database } from "@waka/db";

import type { ConsentFields } from "./scheduled-consent";

/** One action a person approved for every run of a task. `actionId` is the catalog's own ID, never an alias. */
export type TaskConsent = ConsentFields & {
  connectionId: string;
  /** The grant at approval. A reconnect replaces it, and the consent then no longer counts. */
  connectedAccountId: string;
  actionId: string;
  approvedByUserId: string;
};

export type TaskConsentStore = {
  read(reminderId: string, tx?: Database): Promise<TaskConsent[]>;
  /** The consents of several tasks in one query, by task. */
  list(reminderIds: string[]): Promise<Map<string, TaskConsent[]>>;
  /** Replace all consents of a task, inside the transaction that saves the task. */
  replace(reminderId: string, consents: TaskConsent[], tx: Database): Promise<void>;
  clear(reminderId: string, tx: Database): Promise<void>;
};

/**
 * TODO(schema): there is no table yet, so nothing is stored. Reads find no consent, which keeps every run as it was,
 * and saving one fails before the task is written. Back this with `reminder_tool_consent` once that table is approved.
 */
export const taskConsents: TaskConsentStore = {
  async read() { return []; },
  async list() { return new Map(); },
  async replace(_reminderId, consents) {
    if (consents.length) throw new Error("Approving actions for a scheduled task is not available yet. Nothing was saved. Save the task without actions.");
  },
  async clear() {},
};
