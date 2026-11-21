import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

export function createDatabase(connectionString: string) {
  const url = new URL(connectionString);
  const schema = url.searchParams.get("schema") ?? "public";
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }, { schema }),
  });
}
