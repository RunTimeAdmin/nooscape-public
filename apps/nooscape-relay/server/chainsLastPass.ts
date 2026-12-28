import { eq, max } from "drizzle-orm";
import { ingestionSources } from "../drizzle/schema";
import { API_CHAINS, type ApiChain } from "./apiChains";
import { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** When each served chain's sources last finished a pass: the newest of its active sources, or null when none has. */
export async function chainsLastPass(db: Db, served: readonly ApiChain[]): Promise<Record<string, string | null>> {
  const rows = await db
    .select({ protocol: ingestionSources.protocol, last: max(ingestionSources.lastSuccessfulAt) })
    .from(ingestionSources)
    .where(eq(ingestionSources.state, "active"))
    .groupBy(ingestionSources.protocol);
  const out: Record<string, string | null> = {};
  for (const chain of served) {
    const times = rows.filter(row => API_CHAINS[chain].protocols.includes(row.protocol) && row.last).map(row => new Date(row.last as unknown as string).getTime());
    out[chain] = times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
  }
  return out;
}
