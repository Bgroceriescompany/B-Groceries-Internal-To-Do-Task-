import { Role, Session, User } from "@prisma/client";
declare global {
  namespace Express {
    interface Request {
      user: { id: string; role: Role; departmentId: string | null };
      authSession: Session & { user: User };
    }
  }
}
export {};
