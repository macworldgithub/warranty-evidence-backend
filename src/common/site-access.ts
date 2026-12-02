import { ForbiddenException } from '@nestjs/common';

type SiteUser = { role: string; authorizedSiteIds?: string[]; defaultSiteId?: string };

// An explicit assignment list is authoritative. The default is a compatibility
// fallback for legacy accounts, never an additional permission after revocation.
export function assignedSiteIds(user: SiteUser): string[] {
  const assigned = Array.isArray(user.authorizedSiteIds) ? user.authorizedSiteIds.filter(id => typeof id === 'string' && !!id) : [];
  return [...new Set(Array.isArray(user.authorizedSiteIds) ? assigned : user.defaultSiteId ? [user.defaultSiteId] : [])];
}

export function assertSiteAccess(user: SiteUser, siteId: string): void {
  if (typeof siteId !== 'string' || !siteId || (user.role !== 'ADMIN' && !assignedSiteIds(user).includes(siteId))) {
    throw new ForbiddenException('This record is outside your assigned sites.');
  }
}

/** For records shared by several sites (e.g. a shared workshop's hoists): any one assigned site is enough. */
export function assertAnySiteAccess(user: SiteUser, siteIds: (string | undefined)[]): void {
  const sites = siteIds.filter((id): id is string => typeof id === 'string' && !!id);
  if (!sites.length || (user.role !== 'ADMIN' && !sites.some(id => assignedSiteIds(user).includes(id)))) {
    throw new ForbiddenException('This record is outside your assigned sites.');
  }
}

export function siteScope(user: SiteUser, requestedSiteId?: string): string[] | undefined {
  if (requestedSiteId && !['all', 'ALL', 'all_sites'].includes(requestedSiteId)) {
    assertSiteAccess(user, requestedSiteId);
    return [requestedSiteId];
  }
  return user.role === 'ADMIN' ? undefined : assignedSiteIds(user);
}
