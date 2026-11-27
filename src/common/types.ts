import { Role } from '../generated/prisma/client';

export interface AuthUser {
  id: string;
  organizationId: string;
  role: Role;
}

export interface AuthDevice {
  id: string;
  deviceCode: string;
  organizationId: string;
  facilityId: string;
}

export const ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}
