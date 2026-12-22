/** Names of the services whose connected accounts can start event handlers. */
const TRIGGER_SERVICES: Record<string, string> = {
  gmail: "Gmail", googledrive: "Google Drive", linear: "Linear", github: "GitHub",
};
export const triggerServiceName = (service: string | null) => (service && TRIGGER_SERVICES[service]) ?? service ?? "";
