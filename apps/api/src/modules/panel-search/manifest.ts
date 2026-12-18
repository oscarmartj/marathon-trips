import type { PermissionDef } from '../../platform/access/permissions';

export const PANEL_SEARCH_MODULE = 'panel-search';

// No permission of its own: the route only needs a staff session, and each group of results needs the read permission of
// the module that owns the records (PANEL_SEARCH_PERMISSIONS in @mt/shared). A person who can read nothing finds nothing.
export const panelSearchManifest = {
  key: PANEL_SEARCH_MODULE,
  flagKey: null,
  permissions: [] as PermissionDef[],
  publishes: [] as string[],
  subscribes: [] as string[],
} as const;
