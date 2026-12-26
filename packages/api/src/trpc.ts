import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { Role } from "@realty-smartz/shared";
import { canManageEmployees, canManageOrg } from "@realty-smartz/shared";
import type { Context } from "./context";
import { initServerLogger, writeLogEntry } from "./lib/logger";
import { hasModulePermission } from "./lib/permissions";

initServerLogger();

const t = initTRPC.context<Context>().create({
  transformer: superjson,
    errorFormatter({ shape, error, path, ctx }) {
      if (error.code === "INTERNAL_SERVER_ERROR" || error.code === "BAD_REQUEST" || error.code === "FORBIDDEN") {
        writeLogEntry("ERROR", [
          `[tRPC:${error.code}]`,
          path || "unknown",
          ctx?.session?.user?.id ? `user=${ctx.session.user.id}` : "anon",
          error.message,
          error.cause instanceof Error ? error.cause.stack : "",
        ]);
      }
      return {
        ...shape,
        data: {
          ...shape.data,
          // Suppress stack traces in production to prevent information leakage
          stack: process.env.NODE_ENV === "production" ? undefined : error.stack,
        },
      };
    },
  });

export const router = t.router;
export const publicProcedure = t.procedure;

/**
 * Status is enforced on login + JWT (every 5 min). Skip DB here so every
 * tRPC call stays fast — inactive users are still kicked by JWT/session.
 */
const isAuthed = t.middleware(({ ctx, next }) => {
  if (!ctx.session?.user?.id) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }

  return next({
    ctx: {
      session: { ...ctx.session, user: ctx.session.user },
    },
  });
});

export const protectedProcedure = t.procedure.use(isAuthed);

export const hrAdminProcedure = protectedProcedure.use(({ ctx, next }) => {
  const role = ctx.session.user.role as Role;
  if (!canManageEmployees(role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Admin or HR role required",
    });
  }
  return next({ ctx });
});

export const orgManageProcedure = protectedProcedure.use(({ ctx, next }) => {
  const role = ctx.session.user.role as Role;
  if (!canManageOrg(role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Admin or HR role required",
    });
  }
  return next({ ctx });
});

export function createModuleProcedure(moduleKey: string) {
  return protectedProcedure.use(async ({ ctx, next }) => {
    const allowed = await hasModulePermission(
      ctx.prisma,
      ctx.session.user.id,
      ctx.session.user.role,
      moduleKey
    );
    if (!allowed) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `Access requires Admin, HR, or '${moduleKey}' module permission`,
      });
    }
    return next({ ctx });
  });
}

export const performanceManageProcedure = createModuleProcedure("performance");
