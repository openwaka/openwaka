import type { TranslationKey } from "./i18n";

/** Where someone can say they work in the company (`member.department`). */
export const DEPARTMENTS = ["marketing", "sales", "engineering", "finance", "operations", "other"] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const isDepartment = (value: unknown): value is Department => (DEPARTMENTS as readonly unknown[]).includes(value);

export const DEPARTMENT_NAME: Record<Department, TranslationKey> = {
  marketing: "departmentMarketing",
  sales: "departmentSales",
  engineering: "departmentEngineering",
  finance: "departmentFinance",
  operations: "departmentOperations",
  other: "departmentOther",
};
