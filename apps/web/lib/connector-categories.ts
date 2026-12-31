import type { TranslationKey } from "./i18n";

/** The categories of the Integrations page that have a translated name. */
export const CATEGORY_LABEL_KEYS = {
  cross_border_ecommerce: "connectorCatEcommerce",
  marketing: "connectorCatMarketing",
  social: "connectorCatSocial",
  finance: "connectorCatFinance",
  data: "connectorCatData",
  productivity: "connectorCatProductivity",
  communication: "connectorCatCommunication",
  documents: "connectorCatDocuments",
  ai: "connectorCatAi",
  storage: "connectorCatStorage",
  design_media: "connectorCatDesignMedia",
  location: "connectorCatLocation",
  developer_tools: "connectorCatDeveloperTools",
  security: "connectorCatSecurity",
} satisfies Record<string, TranslationKey>;
