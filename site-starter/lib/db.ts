import "server-only";
import { neon } from "@neondatabase/serverless";
import type { Member } from "./member";

export function query(member: Member) {
  const sql = neon(process.env.DATABASE_URL!);
  return async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const [, rows] = await sql.transaction([
      sql`SELECT set_config('waka.role', ${member.role}, true), set_config('waka.account', ${member.account ?? ""}, true)`,
      sql(parts, ...values),
    ]);
    return rows;
  };
}
