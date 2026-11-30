import { AuthenticatedUser } from '@gebeyaos/shared-types';
import type { NavTabId } from '../components/NavigationRail';

export type PermissionCheck = (...perms: string[]) => boolean;
export type RoleCheck = (...roles: any[]) => boolean;

export function defaultTabForRole(role: string | undefined): NavTabId {
  switch (role?.toUpperCase()) {
    case 'CASHIER':
      return 'sales';
    case 'STOREKEEPER':
    case 'INVENTORY_CLERK':
      return 'stock';
    case 'ACCOUNTANT':
      return 'reports';
    default:
      return 'dashboard';
  }
}

export function isTabAllowedForUser(
  tab: NavTabId,
  user: AuthenticatedUser | null,
  hasRole: RoleCheck,
  hasAnyPermission: PermissionCheck,
): boolean {
  if (!user) return false;
  if (user.role === 'OWNER') return true;

  switch (tab) {
    case 'dashboard':
      return hasRole('OWNER', 'BRANCH_MANAGER', 'HQ_ADMIN');
    case 'sales':
      return (
        hasAnyPermission('pos:sale:create', 'pos:shift:open', 'pos:sale:hold') ||
        hasRole('CASHIER', 'BRANCH_MANAGER', 'OWNER')
      );
    case 'items':
      return (
        hasAnyPermission(
          'catalog:product:view',
          'catalog:product:create',
          'catalog:product:edit',
          'catalog:cost:view',
        ) || hasRole('STOREKEEPER', 'INVENTORY_CLERK', 'BRANCH_MANAGER', 'OWNER')
      );
    case 'stock':
      return (
        hasAnyPermission(
          'inventory:stock:view',
          'inventory:adjust:create',
          'inventory:stocktake:execute',
          'inventory:import:execute',
        ) || hasRole('STOREKEEPER', 'INVENTORY_CLERK', 'BRANCH_MANAGER', 'OWNER')
      );
    case 'suppliers':
      return (
        hasAnyPermission('purchasing:grn:receive', 'purchasing:po:create') ||
        hasRole('STOREKEEPER', 'INVENTORY_CLERK', 'BRANCH_MANAGER', 'OWNER')
      );
    case 'reports':
      return (
        hasAnyPermission('reports:branch:view', 'reports:sales:view', 'reports:audit:view') ||
        hasRole('ACCOUNTANT', 'BRANCH_MANAGER', 'OWNER')
      );
    case 'staff':
      return (
        hasAnyPermission('admin:users:manage') ||
        hasRole('BRANCH_MANAGER', 'OWNER')
      );
    case 'settings':
      return (
        hasAnyPermission('admin:settings:manage') ||
        hasRole('BRANCH_MANAGER', 'OWNER')
      );
    default:
      return false;
  }
}
