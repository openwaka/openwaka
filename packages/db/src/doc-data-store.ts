import type { DocDataStore } from "./doc-data";

/** Live data has no storage yet: no Doc has sources, and publication refuses them. */
export const docDataStore: DocDataStore = {
  live: async () => new Set(),
  list: async () => [],
  claim: async () => false,
  settle: async () => false,
  erase: async () => {},
  async save(_tx, _versionId, sources) { if (sources.length) throw new Error("Live data storage is not available."); },
};
