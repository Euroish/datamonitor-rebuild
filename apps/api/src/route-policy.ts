import type { DeclarativeRouteAuth, RouteAccessLevel, Scope } from "../../../src/platform/route-auth";

export type { DeclarativeRouteAuth, RouteAccessLevel, Scope };

export interface ResolvedRoutePolicy {
  publicRoute: boolean;
  publicReadRoute: boolean;
  credentialSubmission: boolean;
  browserOnlyAuthRoute: boolean;
  viewerAllowed: boolean;
  requiresRecentMfa: boolean;
  machineAllowed: boolean;
  machineScope: Scope | null;
  summaryClass: RouteAccessLevel;
}

function isMachineBlockedPrefix(route: string): boolean {
  return (
    route.startsWith("/v1/auth/") ||
    route.startsWith("/v1/access/") ||
    route.startsWith("/v1/admin/") ||
    route.startsWith("/v1/workspace/") ||
    route.startsWith("/v1/sources/credentials") ||
    route.startsWith("/v1/quotas")
  );
}

function defaultDeniedPolicy(): ResolvedRoutePolicy {
  return {
    publicRoute: false,
    publicReadRoute: false,
    credentialSubmission: false,
    browserOnlyAuthRoute: false,
    viewerAllowed: false,
    requiresRecentMfa: false,
    machineAllowed: false,
    machineScope: null,
    summaryClass: "admin",
  };
}

export function resolveRoutePolicy(
  method: string,
  route: string,
  options: {
    publicRead?: boolean;
    declarative?: DeclarativeRouteAuth;
  } = {},
): ResolvedRoutePolicy {
  const decl = options.declarative;
  if (!decl) return defaultDeniedPolicy();

  const isRead = method.toUpperCase() === "GET" || method.toUpperCase() === "HEAD";
  const publicRoute = decl.access === "public";
  const publicReadRoute = Boolean(options.publicRead) && isRead && decl.access === "public_read";
  const viewerAllowed = decl.access !== "admin" && decl.access !== "admin_mfa";
  const machineBlocked = Boolean(decl.browserOnly) || isMachineBlockedPrefix(route);
  const machineScope = machineBlocked ? null : (decl.machineScope ?? null);

  return {
    publicRoute,
    publicReadRoute,
    credentialSubmission: Boolean(decl.credentialSubmission),
    browserOnlyAuthRoute: Boolean(decl.browserOnly),
    viewerAllowed,
    requiresRecentMfa: decl.access === "admin_mfa",
    machineAllowed: !machineBlocked && (Boolean(decl.machineOpen) || machineScope !== null),
    machineScope,
    summaryClass: decl.access,
  };
}
