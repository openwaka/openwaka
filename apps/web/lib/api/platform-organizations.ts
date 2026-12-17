import { eq } from "drizzle-orm";
import { db, readCreditBalance, readCreditUsd, tables, type Where } from "@waka/db";

import { trialSummary } from "../billing/team-trial";
import { findCurrentSubscription } from "../billing/stripe";
import { parseStrictQuery } from "../contracts/http";
import {
  ListPlatformOrganizationsQuerySchema,
  type GetPlatformOrganizationResponse, type ListPlatformOrganizationsQuery, type ListPlatformOrganizationsResponse,
  type PlatformMemberOrganizationSummary, type PlatformOrganizationSummary,
} from "../contracts/platform";
import { wholeCredits } from "../credits";
import { platformJson } from "./platform-auth";
import { serializeGrant } from "./platform-credit-grants";

const organizationSelect = {
  id: true, name: true, slug: true, createdAt: true,
} as const;
const organizationOrder = { createdAt: "desc", id: "desc" } as const;
type Organization = Pick<typeof tables.organization.$inferSelect, keyof typeof organizationSelect>;

async function summarizeOrganization(org: Organization, creditUsd: string): Promise<PlatformOrganizationSummary> {
  const [balance, subscription, memberCount] = await Promise.all([readCreditBalance(org.id), findCurrentSubscription(org.id), db.$count(tables.member, eq(tables.member.organizationId, org.id))]);
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    createdAt: org.createdAt.toISOString(),
    memberCount,
    plan: subscription?.plan ?? "free",
    subscriptionStatus: subscription?.status ?? null,
    balanceCredits: wholeCredits(balance, creditUsd),
    balanceMicros: balance.toString(),
  };
}

export async function listPlatformOrganizations(request: Request): Promise<Response> {
  const parsed = parseStrictQuery<ListPlatformOrganizationsQuery>(request, ListPlatformOrganizationsQuerySchema);
  if (!parsed.success) return platformJson({ error: "invalid_request" }, 400);

  const creditUsd = readCreditUsd();
  if ("email" in parsed.data) {
    const { email } = parsed.data;
    const memberships = await db.query.member.findMany({
      where: { user: { email: { ilike: email.replace(/[\\%_]/g, "\\$&") } } },
      columns: { role: true },
      with: { organization: { columns: organizationSelect } },
      orderBy: { organization: { createdAt: "desc", id: "desc" } },
    });
    const organizations: PlatformMemberOrganizationSummary[] = await Promise.all(memberships.map(async ({ organization, role }) => ({
      ...await summarizeOrganization(organization, creditUsd),
      memberRole: role,
    })));
    return platformJson<ListPlatformOrganizationsResponse>({ organizations, nextCursor: null });
  }

  const { q: query, limit, cursor } = parsed.data;
  const where: Where<"organization"> = {};
  if (query !== undefined) {
    const contains = { ilike: "%" + query.replace(/[\\%_]/g, "\\$&") + "%" } as const;
    where.OR = [{ name: contains }, { slug: contains }, { id: query }];
  }
  if (cursor) {
    where.AND = [{ OR: [
      { createdAt: { lt: cursor.createdAt } },
      { createdAt: { eq: cursor.createdAt }, id: { lt: cursor.id } },
    ] }];
  }
  const rows = await db.query.organization.findMany({ where, columns: organizationSelect, orderBy: organizationOrder, limit: limit + 1 });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last
    ? Buffer.from(last.createdAt.toISOString() + "\n" + last.id).toString("base64url")
    : null;
  const organizations = await Promise.all(page.map((org) => summarizeOrganization(org, creditUsd)));
  return platformJson<ListPlatformOrganizationsResponse>({ organizations, nextCursor });
}

export async function getPlatformOrganization(organizationId: string, includeTrial = false): Promise<Response> {
  const org = await db.query.organization
    .findFirst({
      where: { id: organizationId },
      columns: { ...organizationSelect },
      with: {
        members: {
          columns: { userId: true, role: true, createdAt: true },
          with: { user: { columns: { email: true, name: true } } },
          orderBy: { createdAt: "asc", id: "asc" },
        },
        creditGrants: { orderBy: { createdAt: "desc", id: "desc" }, limit: 50 },
      },
    })
    .then((row) => row ?? null);
  if (!org) return platformJson({ error: "organization_not_found" }, 404);
  const creditUsd = readCreditUsd();
  const organization = await summarizeOrganization(org, creditUsd);
  const now = Date.now();
  return platformJson<GetPlatformOrganizationResponse>({
    organization,
    ...(includeTrial && { teamTrial: await trialSummary(organizationId, creditUsd, organization.subscriptionStatus !== null) }),
    members: serializeMembers(org.members),
    recentGrants: org.creditGrants.map((grant) => serializeGrant(grant, creditUsd, now)),
  });
}

type MemberRow = {
  userId: string;
  role: string;
  createdAt: Date;
  user: {
    email: string;
    name: string;
  };
};

function serializeMembers(rows: MemberRow[]) {
  return rows.map(({ userId, user, role, createdAt }) => ({
    userId,
    email: user.email,
    name: user.name,
    role,
    joinedAt: createdAt.toISOString(),
  }));
}
