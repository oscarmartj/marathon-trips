import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { PermissionRegistry } from '../../platform/access/permissions';
import { MailTemplateRegistry } from '../../platform/mail/templates';
import { CustomTemplatesService } from './custom-templates.service';
import { TemplateTestSendService } from './test-send';
import { templatesManifest } from './manifest';
import { TemplatesAdminController } from './templates.controller';
import { TemplatesService } from './templates.service';

@Module({
  controllers: [TemplatesAdminController],
  providers: [TemplatesService, CustomTemplatesService, TemplateTestSendService],
  exports: [TemplatesService, CustomTemplatesService],
})
export class TemplatesModule implements OnModuleInit {
  constructor(
    @Inject(PermissionRegistry) private readonly permissions: PermissionRegistry,
    @Inject(MailTemplateRegistry) private readonly mailTemplates: MailTemplateRegistry,
    @Inject(TemplateTestSendService) private readonly testSend: TemplateTestSendService,
  ) {}

  /** Runs before AccessService syncs the permission table (onApplicationBootstrap). */
  onModuleInit(): void {
    this.permissions.register(templatesManifest.permissions);
    this.mailTemplates.register(this.testSend.mailTemplate());
  }
}
