import "server-only";
import { neon } from "@neondatabase/serverless";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "./auth";
import { deployedSso, siteHost, sessionCookie, allowedMember } from "./site-sso";

/** `account` is the customer a member belongs to. It is null for the team that runs the Site. */
export type Member = { email: string; name: string } & ({ role: "team"; account: null } | { role: "client"; account: string });

/** The signed-in, invited person. Everyone else is sent away. Call it in every page and server action. */
export const requireMember = cache(async (): Promise<Member> => {
  const teamEmail = deployedSso(siteHost(await headers()))?.email((await cookies()).get(sessionCookie)?.value);
  let email = teamEmail;
  if (!email) {
    const { data } = await auth.getSession();
    if (!data?.user) redirect("/sign-in");
    if (!data.user.emailVerified) redirect("/sign-in?denied=1");
    email = data.user.email;
  }
  const sql = neon(process.env.DATABASE_URL!);
  const [row] = await sql`SELECT * FROM waka_private.lookup_member(${email})`;
  if (!allowedMember(row?.role, teamEmail)) redirect("/sign-in?denied=1");
  return row as Member;
});

export async function requireTeam() {
  const member = await requireMember();
  if (member.role !== "team") redirect("/");
  return member;
}
