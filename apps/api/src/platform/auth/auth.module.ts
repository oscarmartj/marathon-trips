import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { AdminController } from '../access/admin.controller';
import { RolesAdminService } from '../access/roles-admin.service';
import { StaffAdminService } from '../access/staff-admin.service';
import { AuditReadService } from '../audit/audit-read.service';
import { AuditService } from '../audit/audit.service';
import type { AppConfig } from '../config/config';
import { SecretBox } from '../crypto/secret-box';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { MailTemplateRegistry } from '../mail/templates';
import { FlagsAdminService } from '../flags/flags-admin.service';
import { registerAuthAuditSubjects } from './audit-subjects';
import { AuthMaintenanceService } from './auth-maintenance.service';
import { SignInSummaryService } from './sign-in-summary.service';
import { AccountSecurityController } from './account-security.controller';
import { AuthController } from './auth.controller';
import { registerCustomerSecurityTemplates } from './customer-security-mail';
import { CustomerStepUpService } from './customer-step-up.service';
import { CustomerTwoFactorService } from './customer-two-factor.service';
import { SecondFactorVerifier } from './second-factor';
import { SessionListService, setSessionOwnershipDb } from './session-list.service';
import { CustomerAuthService } from './customer-auth.service';
import { SECRET_BOX, StaffAuthService } from './staff-auth.service';

/** Task 0.3: sign-in, sessions, staff and roles administration, audit history, flags and settings administration. */
@Module({
  controllers: [AuthController, AccountSecurityController, AdminController],
  providers: [
    { provide: SECRET_BOX, useFactory: (c: AppConfig) => new SecretBox(c.APP_ENCRYPTION_KEY, c.APP_ENCRYPTION_KEY_VERSION), inject: [APP_CONFIG] },
    SecondFactorVerifier, StaffAuthService, CustomerAuthService, CustomerStepUpService, CustomerTwoFactorService, SessionListService, StaffAdminService, RolesAdminService, AuditReadService, FlagsAdminService, AuthMaintenanceService, SignInSummaryService,
  ],
  exports: [SECRET_BOX, SecondFactorVerifier, StaffAuthService, CustomerAuthService, CustomerStepUpService, CustomerTwoFactorService, SessionListService, StaffAdminService, RolesAdminService, AuthMaintenanceService],
})
export class AuthModule implements OnModuleInit {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MailTemplateRegistry) private readonly templates: MailTemplateRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    registerAuthAuditSubjects(this.audit);
    registerCustomerSecurityTemplates(this.templates, this.config);
    setSessionOwnershipDb(this.prisma);
  }
}
