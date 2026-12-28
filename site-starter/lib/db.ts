import "server-only";
import { neon } from "@neondatabase/serverless";
import { requireMember } from "./member";

/** Runs one tagged SQL template as the signed-in person. It never takes an identity, so a request cannot supply one. */
export async function query(parts: TemplateStringsArray, ...values: unknown[]) {
  const member = await requireMember();
  const sql = neon(process.env.DATABASE_URL!);
  const [, rows] = await sql.transaction([
    sql`SELECT set_config('waka.role', ${member.role}, true), set_config('waka.account', ${member.account ?? ""}, true)`,
    sql(parts, ...values),
  ]);
  return rows!;
}
