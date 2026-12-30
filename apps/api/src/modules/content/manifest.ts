import type { PermissionDef } from '../../platform/access/permissions';

// Permissions follow <module>.<resource>.<action>. Editing a draft and putting it on the public site are separate, so a
// helper can write guides without being able to publish them, or to change or delete one that is already published. Legal review has its own permission on purpose.
export const CONTENT_PERMISSIONS = {
  contentRead: 'content.content.read',
  contentManage: 'content.content.manage',
  contentPublish: 'content.content.publish',
  redirectManage: 'content.redirect.manage',
  legalReview: 'content.legal.review',
  /** Task 12.1: switch the public site's languages. Step-up, never an API key scope, owner only until an owner grants it. */
  localeManage: 'content.locale.manage',
} as const;

const def = (key: string, description: string): PermissionDef => ({ key, module: 'content', description, requiresStepUp: false });

export const contentManifest = {
  key: 'content',
  /** content is a core module with no feature flag: the public site depends on it for its menu and legal pages. */
  flagKey: null,
  permissions: [
    def(CONTENT_PERMISSIONS.contentRead, 'See every page, guide, FAQ, banner, menu item, redirect and image, drafts included'),
    def(CONTENT_PERMISSIONS.contentManage, 'Create, edit and delete drafts of pages, guides, FAQs, banners and menu items, and images that nothing published shows. Suggest changes to what is published'),
    { ...def(CONTENT_PERMISSIONS.contentPublish, 'Publish and unpublish pages, guides, FAQs, banners and menu items. Together with content.content.manage, also change and delete what is published'), stepUpWhen: 'a legal page is published, unpublished, changed or deleted, or its image is' },
    { ...def(CONTENT_PERMISSIONS.redirectManage, 'Create, edit, switch off and delete redirects'), stepUpWhen: 'the redirect leads, or led before the change, to an address outside the site' },
    def(CONTENT_PERMISSIONS.legalReview, 'Mark a legal page as reviewed, or as pending legal review again'),
    { key: CONTENT_PERMISSIONS.localeManage, module: 'content', description: "Switch the public site's languages on and off (es-ES needs a native-speaker review first)", requiresStepUp: true, apiKeyScopable: false },
  ] satisfies PermissionDef[],
  publishes: [] as string[],
  subscribes: [] as string[],
} as const;
