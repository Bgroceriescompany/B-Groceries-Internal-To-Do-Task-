import type { RequestHandler } from "express";
import type { Audit } from "@prisma/client";
import { database } from "../../config/index.js";
import { table } from "../../config/tables.js";
import { pageInput } from "../../validators/index.js";
export const audit: RequestHandler = async (req, res) => {
  const { page, limit } = pageInput.parse(req.query);
  const rows = await database.read(
    req,
    (reader) => reader.$queryRaw<
      (Audit & { actor: { name: string }; total: number })[]
    >`
    WITH page AS (SELECT id,"actorId",action,"entityId","createdAt" FROM ${table("Audit")}
      ORDER BY "createdAt" DESC,id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit})
    SELECT p.*,json_build_object('name',u.name) AS actor,n.total
    FROM (SELECT count(*)::int AS total FROM ${table("Audit")}) n LEFT JOIN page p ON true
    LEFT JOIN ${table("User")} u ON u.id=p."actorId" ORDER BY p."createdAt" DESC,p.id DESC`,
  );
  res.json({
    items: rows.filter((r) => r.id).map(({ total, ...item }) => item),
    total: rows[0].total,
    page,
    limit,
  });
};
