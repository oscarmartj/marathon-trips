import { Inject, Injectable } from '@nestjs/common';
import {
  AUTOMATION_EMAIL_TEMPLATES, AUTOMATION_EVENT_TRIGGERS, MAX_ENABLED_RULES, automationRuleDefinitionSchema, automationTemplateKey, isCustomerTemplate, triggerOf,
} from '@mt/shared';
import type { AutomationRuleDefinition, AutomationEntityType } from '@mt/shared';
import { Prisma } from '../../generated/prisma/client';
import { AccessService } from '../../platform/access/access.service';
import type { AuthContext } from '../../platform/access/auth-context';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../../platform/http/api-error';
import { existingCatalogueIds } from '../catalogue';
import { AutomationActions, audienceIn } from './actions';
import type { Audiences } from './actions';
import { checkConditions, referencedIds } from './conditions';
import { AUTOMATIONS_PERMISSIONS as P, ENTITY_READ_PERMISSION } from './manifest';

type Tx = Prisma.TransactionClient;
const CUSTOMER_CODES: ReadonlySet<string> = new Set(['recipient_unavailable', 'recipient_suppressed', 'customer_rate_limited', 'marketing_consent_missing']);
type Scope = AutomationEntityType | 'schedule';
export interface Caller {
  auth: AuthContext;
  actor: AuditActor & { id: string };
}

type RuleRow = Prisma.AutomationRuleGetPayload<object>;

/** The definition fields of a stored rule, as one object (what the panel edits and the audit compares). */
const definitionOf = (r: RuleRow) => ({
  name: r.name, triggerType: r.triggerType, eventType: r.eventType ?? undefined, schedule: (r.schedule ?? undefined) as AutomationRuleDefinition['schedule'],
  conditions: r.conditions as AutomationRuleDefinition['conditions'], actions: r.actions as AutomationRuleDefinition['actions'],
});
const audited = (r: RuleRow) => ({
  name: r.name, triggerType: r.triggerType, eventType: r.eventType, schedule: r.schedule, conditions: r.conditions, actions: r.actions,
  enabled: r.enabled, testMode: r.testMode, ownerUserId: r.ownerUserId, deletedAt: r.deletedAt, serviceNoticeAckAt: r.serviceNoticeAckAt,
});

export const scopeOf = (d: Pick<AutomationRuleDefinition, 'triggerType' | 'eventType'>): Scope =>
  d.triggerType === 'schedule' || !d.eventType ? 'schedule' : (triggerOf(d.eventType)?.entityType ?? 'schedule');

/** Rules: create, change, switch on and off, delete; and the checks that keep a rule within its owner's permissions. */
@Injectable()
export class AutomationRulesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AutomationActions) private readonly actions: AutomationActions,
  ) {}

  /** The panel's form data: triggers with their facts, and actions with where they may be used and what they need. */
  catalogue() {
    return {
      triggers: Object.entries(AUTOMATION_EVENT_TRIGGERS).map(([eventType, t]) => ({ eventType, entityType: t.entityType, facts: Object.entries(t.facts).map(([key, kind]) => ({ key, ...kind })) })),
      actions: this.actions.registry.all().map((a) => ({ type: a.type, allowedOn: a.allowedOn, permissions: a.declaredPermissions })),
    };
  }

  /**
   * Every permission the rule needs from its owner: what its actions ask for, and reading the records its trigger is
   * about (a rule must never see, through its conditions and run log, records its owner cannot read).
   */
  permissionsFor(def: AutomationRuleDefinition, audiences: Audiences): string[] {
    const scope = scopeOf(def);
    const read = scope === 'schedule' ? [] : [ENTITY_READ_PERMISSION[scope]];
    return [...new Set([...read, ...def.actions.flatMap((a) => this.actions.registry.permissionsOf(a, scope, audiences))])].sort();
  }

  /**
   * Checks a definition against the database and the caller: facts and values, referenced records, where each action
   * may be used, one customer email at most, no webhook twice, and that the caller holds every permission the actions
   * need (with a recent TOTP check where a permission asks for one).
   */
  /**
   * Returns the audit actor to record the change with: the caller's, marked session_mfa when an owner's sign-in check
   * stood in for a fresh code on a step-up permission the rule needs (fix-owner-step-up).
   */
  async validate(tx: Tx, caller: Caller, def: AutomationRuleDefinition, enabling: boolean): Promise<Caller['actor']> {
    checkConditions(def.triggerType === 'event' ? def.eventType ?? null : null, def.conditions);
    const refs = referencedIds(def.eventType ?? null, def.conditions);
    for (const ref of ['package', 'edition', 'race'] as const) {
      const wanted = [...new Set(refs[ref])];
      if (wanted.length && (await existingCatalogueIds(tx, ref, wanted)).size !== wanted.length) throw unprocessable('automation_condition_invalid', 'A condition names a record that does not exist');
    }
    if (refs.tag.length) {
      const wanted = [...new Set(refs.tag)];
      const tags = await tx.tag.findMany({ where: { id: { in: wanted } }, select: { entityTypes: true } });
      if (tags.length !== wanted.length || tags.some((t) => t.entityTypes.length > 0 && !t.entityTypes.includes('Booking'))) throw unprocessable('automation_tag_invalid', 'A condition names a tag that does not exist or cannot be used on bookings');
    }
    const scope = scopeOf(def);
    const audiences = await this.actions.audiences(tx, def.actions);
    if (def.actions.filter((a) => a.type === 'send_email' && audienceIn(audiences, a.template) === 'customer').length > 1) throw unprocessable('automation_too_many_customer_emails', 'An automation sends at most one email to the customer');
    const hooks = def.actions.flatMap((a) => (a.type === 'call_webhook' ? [a.subscriptionId] : []));
    if (new Set(hooks).size !== hooks.length) throw unprocessable('duplicate_webhook_action', 'Each webhook can be called once per automation');
    for (const a of def.actions) {
      const d = this.actions.registry.get(a.type);
      if (!d.allowedOn.includes(scope)) throw unprocessable('automation_action_not_allowed', 'One of the actions cannot be used with this trigger');
      await d.validate(a as never, { tx, scope, enabling });
    }
    let actor = caller.actor;
    for (const key of this.permissionsFor(def, audiences)) {
      try {
        actor = (await this.access.authorise(tx, caller.auth, key, actor)).actor;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'forbidden') throw forbidden('automation_cannot_exceed_author_permissions', 'This automation would do something you are not allowed to do');
        throw e;
      }
    }
    return actor;
  }

  private emailsCustomers(def: AutomationRuleDefinition, audiences: Audiences): boolean {
    return def.actions.some((a) => a.type === 'send_email' && audienceIn(audiences, a.template) === 'customer');
  }

  private async lockRule(tx: Tx, id: string): Promise<RuleRow> {
    await tx.$queryRaw`SELECT id FROM automation_rules WHERE id = ${id}::uuid FOR UPDATE`;
    const rule = await tx.automationRule.findUnique({ where: { id } });
    if (!rule || rule.deletedAt) throw notFound('automation_not_found', 'Automation not found');
    return rule;
  }

  private checkVersion(rule: RuleRow, version: number): void {
    if (rule.version !== version) throw conflict('version_conflict', 'Someone else changed this automation. Reload and try again.');
  }

  async create(caller: Caller, def: AutomationRuleDefinition) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await this.validate(tx, caller, def, false);
      const rule = await tx.automationRule.create({
        data: {
          name: def.name, triggerType: def.triggerType, eventType: def.eventType ?? null, schedule: (def.schedule ?? undefined) as Prisma.InputJsonValue | undefined,
          conditions: def.conditions as Prisma.InputJsonValue, actions: def.actions as Prisma.InputJsonValue, ownerUserId: caller.actor.id,
        },
      });
      await this.audit.record(tx, { actor, action: 'automations.rule.created', entityType: 'AutomationRule', entityId: rule.id, model: 'AutomationRule', after: audited(rule) });
      return this.viewIn(tx, rule);
    });
  }

  /** Replaces the definition. A rule that is on needs the enable permission (step-up) and must pass every check. */
  async update(caller: Caller, id: string, input: AutomationRuleDefinition & { version: number }) {
    const { version, ...def } = input;
    return this.prisma.$transaction(async (tx) => {
      const rule = await this.lockRule(tx, id);
      this.checkVersion(rule, version);
      const checked = rule.enabled ? (await this.access.authorise(tx, caller.auth, P.enable, caller.actor)).actor : caller.actor;
      const actor = await this.validate(tx, { ...caller, actor: checked }, def, rule.enabled);
      const after = await tx.automationRule.update({
        where: { id },
        data: {
          name: def.name, triggerType: def.triggerType, eventType: def.eventType ?? null, schedule: def.schedule ? (def.schedule as Prisma.InputJsonValue) : Prisma.DbNull,
          conditions: def.conditions as Prisma.InputJsonValue, actions: def.actions as Prisma.InputJsonValue, ownerUserId: caller.actor.id, version: { increment: 1 },
          // A changed rule needs a new service-message acknowledgement (task 7.fix-2): until then its notices honour unsubscribes.
          serviceNoticeAckAt: null,
        },
      });
      await this.audit.record(tx, { actor, action: 'automations.rule.updated', entityType: 'AutomationRule', entityId: id, model: 'AutomationRule', before: audited(rule), after: audited(after) });
      return this.viewIn(tx, after);
    });
  }

  /** Switches a rule on (or changes its test mode while on). The caller becomes its owner. */
  async enable(caller: Caller, id: string, input: { version: number; testMode: boolean; serviceMessageAck?: boolean }, now: Date = new Date()) {
    return this.prisma.$transaction(async (tx) => {
      // Serialises switching rules on, so two requests cannot both pass the count.
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('automation_rules:enable'))`;
      const rule = await this.lockRule(tx, id);
      this.checkVersion(rule, input.version);
      const def = automationRuleDefinitionSchema.safeParse(definitionOf(rule));
      if (!def.success) throw unprocessable('rule_invalid', 'This automation uses something that is no longer available. Edit it first.');
      const actor = await this.validate(tx, caller, def.data, true);
      if (!rule.enabled && (await tx.automationRule.count({ where: { enabled: true } })) >= MAX_ENABLED_RULES) {
        throw unprocessable('too_many_enabled_rules', `At most ${MAX_ENABLED_RULES} automations can be on at once`);
      }
      const after = await tx.automationRule.update({
        where: { id },
        data: {
          enabled: true, testMode: input.testMode, enabledAt: rule.enabled ? rule.enabledAt : now, ownerUserId: caller.actor.id, version: { increment: 1 },
          // Task 7.fix-2: recorded (and audited) only for a rule that emails customers. `false` removes it. Left out, a
          // rule that was off gets none (switching on needs it again), while one already on keeps it unchanged, so
          // changing only its test mode from the panel never drops it silently (review round 1).
          serviceNoticeAckAt: !this.emailsCustomers(def.data, await this.actions.audiences(tx, def.data.actions)) || input.serviceMessageAck === false ? null
            : input.serviceMessageAck === true ? now : rule.enabled ? rule.serviceNoticeAckAt : null,
        },
      });
      await this.audit.record(tx, { actor, action: 'automations.rule.enabled', entityType: 'AutomationRule', entityId: id, model: 'AutomationRule', before: audited(rule), after: audited(after) });
      return this.viewIn(tx, after);
    });
  }

  async disable(caller: Caller, id: string, input: { version: number }) {
    return this.prisma.$transaction(async (tx) => {
      const rule = await this.lockRule(tx, id);
      this.checkVersion(rule, input.version);
      if (!rule.enabled) throw conflict('automation_already_off', 'This automation is already off');
      const after = await tx.automationRule.update({ where: { id }, data: { enabled: false, version: { increment: 1 } } });
      await this.audit.record(tx, { actor: caller.actor, action: 'automations.rule.disabled', entityType: 'AutomationRule', entityId: id, model: 'AutomationRule', before: audited(rule), after: audited(after) });
      return this.viewIn(tx, after);
    });
  }

  async remove(caller: Caller, id: string, version: number, now: Date = new Date()): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rule = await this.lockRule(tx, id);
      this.checkVersion(rule, version);
      if (rule.enabled) throw conflict('automation_is_on', 'Switch this automation off before deleting it');
      const after = await tx.automationRule.update({ where: { id }, data: { deletedAt: now, deletedById: caller.actor.id, version: { increment: 1 } } });
      await this.audit.record(tx, { actor: caller.actor, action: 'automations.rule.deleted', entityType: 'AutomationRule', entityId: id, model: 'AutomationRule', before: audited(rule), after: audited(after) });
    });
  }

  async list() {
    const rules = await this.prisma.automationRule.findMany({ where: { deletedAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    const last = rules.length
      ? await this.prisma.$queryRaw<Array<{ ruleId: string; status: string; startedAt: Date; testMode: boolean }>>`
          SELECT DISTINCT ON ("ruleId") "ruleId"::text AS "ruleId", status::text AS status, "startedAt", "testMode"
          FROM automation_runs WHERE "ruleId" = ANY(${rules.map((r) => r.id)}::uuid[]) ORDER BY "ruleId", "startedAt" DESC`
      : [];
    const byRule = new Map(last.map((l) => [l.ruleId, l]));
    const audiences = await this.actions.audiences(this.prisma, rules.flatMap((r) => (Array.isArray(r.actions) ? (r.actions as AutomationRuleDefinition['actions']) : [])));
    return { items: rules.map((r) => ({ ...this.view(r, audiences), lastRun: byRule.get(r.id) ?? null })) };
  }

  async get(id: string) {
    const rule = await this.prisma.automationRule.findUnique({ where: { id } });
    if (!rule || rule.deletedAt) throw notFound('automation_not_found', 'Automation not found');
    return this.viewIn(this.prisma, rule);
  }

  /**
   * Whether a customer could be reached is customer data: without bookings.customer.read, the step codes that say a
   * customer was unreachable or unsubscribed are left out (the step still shows as skipped).
   */
  async redactSteps<T extends { steps: unknown }>(auth: AuthContext, rows: T[]): Promise<T[]> {
    const eff = await this.access.effectiveFor(this.prisma, auth);
    if (eff.keys.has('bookings.customer.read')) return rows;
    return rows.map((r) => ({
      ...r,
      steps: (Array.isArray(r.steps) ? r.steps : []).map((s: { code?: string }) => (s.code && CUSTOMER_CODES.has(s.code) ? (({ code: _c, ...rest }) => rest)(s) : s)),
    }));
  }

  async runs(id: string, q: { limit: number; before?: string }, auth?: AuthContext) {
    await this.get(id);
    const items = await this.prisma.automationRun.findMany({
      where: { ruleId: id, ...(q.before ? { startedAt: { lt: new Date(q.before) } } : {}) },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], take: q.limit,
      select: {
        id: true, ruleVersion: true, source: true, triggerEventType: true, scheduledFor: true, entityType: true, entityId: true, testMode: true, status: true,
        reasonCode: true, steps: true, attempts: true, startedAt: true, finishedAt: true,
      },
    });
    return { items: auth ? await this.redactSteps(auth, items) : items };
  }

  private async viewIn(db: Tx | PrismaService, r: RuleRow) {
    return this.view(r, await this.actions.audiences(db, Array.isArray(r.actions) ? (r.actions as AutomationRuleDefinition['actions']) : []));
  }

  /** `emailsCustomers` (task 12.2): whether the rule emails customers, so the panel asks for the service acknowledgement. */
  view(r: RuleRow, audiences: Audiences) {
    const d = automationRuleDefinitionSchema.safeParse(definitionOf(r));
    return {
      id: r.id, ...definitionOf(r), enabled: r.enabled, testMode: r.testMode, enabledAt: r.enabledAt, serviceNoticeAckAt: r.serviceNoticeAckAt, ownerUserId: r.ownerUserId, version: r.version,
      createdAt: r.createdAt, updatedAt: r.updatedAt, permissions: (() => {
        try {
          return d.success ? this.permissionsFor(d.data, audiences) : [];
        } catch {
          return [];
        }
      })(),
      emailsCustomers: d.success ? this.emailsCustomers(d.data, audiences) : false,
    };
  }

  /**
   * The email templates a rule may send (task 12.2): the four built-in notices and every custom template in use, with
   * who receives each and whether wording is in use. Built-in labels live in the panel's messages.
   */
  async emailTemplates() {
    const custom = await this.prisma.customTemplateDefinition.findMany({ where: { status: 'active' }, orderBy: [{ label: 'asc' }, { id: 'asc' }], select: { key: true, label: true, audience: true } });
    const keys = [...AUTOMATION_EMAIL_TEMPLATES.map(automationTemplateKey), ...custom.map((c) => c.key)];
    const live = new Set((await this.prisma.messageTemplate.findMany({ where: { channel: 'email', key: { in: keys }, locale: 'en-AU', status: 'active' }, select: { key: true } })).map((m) => m.key));
    return {
      items: [
        ...AUTOMATION_EMAIL_TEMPLATES.map((t) => ({ value: t, builtIn: true, label: null, audience: isCustomerTemplate(t) ? 'customer' : 'staff', inUse: live.has(automationTemplateKey(t)) })),
        ...custom.map((c) => ({ value: c.key, builtIn: false, label: c.label, audience: c.audience, inUse: live.has(c.key) })),
      ],
    };
  }
}
