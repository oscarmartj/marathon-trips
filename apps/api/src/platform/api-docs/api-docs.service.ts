import { Inject, Injectable } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { brand } from '@mt/shared';
import { PermissionRegistry } from '../access/permissions';
import { cookieName } from '../auth/cookies';
import { SessionService } from '../auth/session.service';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../database/prisma.service';
import { buildDocuments, type Json } from './openapi';
import { collectRoutes } from './routes';

/**
 * Task 18.1: the two OpenAPI documents, generated from the running application the first time they are asked for and
 * kept for the life of the process (routes, permissions and cookie names cannot change while it runs; flags are not part
 * of the document). Nothing here reads the database.
 */
@Injectable()
export class ApiDocsService {
  private docs: { full: Json; public: Json } | null = null;

  constructor(
    @Inject(ModulesContainer) private readonly container: ModulesContainer,
    @Inject(PermissionRegistry) private readonly permissions: PermissionRegistry,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  documents(): { full: Json; public: Json } {
    this.docs ??= buildDocuments({
      routes: collectRoutes(this.container),
      permissions: this.permissions,
      staffCookie: cookieName('staff', this.sessions.secureCookies),
      customerCookie: cookieName('customer', this.sessions.secureCookies),
      production: this.config.APP_ENV === 'production',
      brandName: brand.name,
    });
    return this.docs;
  }
}
