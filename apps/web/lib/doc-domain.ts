export type DomainRecord = { type: "TXT" | "A" | "CNAME"; name: string; value: string };
export type DocDomain = {
  hostname: string;
  /** `paused`: the Doc is not public. `failed`: the provider could not be asked about this name. */
  status: "pending" | "issuing" | "live" | "paused" | "failed";
  records: DomainRecord[];
};
