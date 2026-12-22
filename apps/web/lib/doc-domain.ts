export type DomainRecord = { type: "TXT" | "A" | "CNAME"; name: string; value: string };
export type DocDomain = {
  hostname: string;
  status: "pending" | "issuing" | "live";
  records: DomainRecord[];
};
