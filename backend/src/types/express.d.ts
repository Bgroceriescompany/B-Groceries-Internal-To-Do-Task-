import type { Role } from "@prisma/client";
import type { LiveSession } from "../services/sessions.js";
declare global {
  namespace Express {
    interface Request {
      functionEntryAt?: number;
      firstInvocation?: boolean;
      user: { id: string; role: Role; departmentId: string | null };
      authSession: LiveSession;
    }
  }
}
export {};
