import type { TranslationKey } from "./i18n";

/** Connector services whose account is a mailbox. Whoever can use one can also read its sign-in codes and password resets. */
const MAILBOX_SERVICES = new Set(["gmail", "outlook", "zoho_mail", "generic_imap", "qq_mail", "netease_mail", "netease_enterprise_mail", "agent_mail", "porteden"]);

/** What teammates can see in an account once it is shared. Every place that shares one, page or chat, shows this text. */
export const accountContentNotice = (service: string): TranslationKey =>
  MAILBOX_SERVICES.has(service) ? "connectorAccessSeesAllMail" : "connectorAccessSeesAll";
