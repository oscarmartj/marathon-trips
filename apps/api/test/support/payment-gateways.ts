// The two gateways the stuck-state tests of task 22.2 run against (plan docs/plans/22.2-stuck-payment-states.md): the
// simulator, and the Stripe adapter against the contract's fake Stripe. Each can do, on the gateway's side, what the
// core then has to live with. Nothing reaches a real gateway.
import { randomBytes, randomUUID } from 'node:crypto';
import { StripeProvider } from '../../src/modules/payments/adapters/stripe/stripe';
import { ProviderAccountsService } from '../../src/modules/payments';
import type { PaymentProvider } from '../../src/modules/payments/core/provider';
import { PaymentAdapterRegistry } from '../../src/modules/payments/core/registry';
import { FakeStripe } from '../contract/subjects/stripe-fake';
import type { TestApp } from './auth';
import { deliver, eventFor, sendWebhook, sim, simulatorAccount } from './payments';
import type { SimAccount } from './payments';

export interface TestGateway {
  name: string;
  acc: SimAccount;
  /** The gateway holds the payment for another amount or currency from now on. */
  reprice(paymentRef: string, to: { amountMinor?: bigint; currency?: string }): void;
  /** The customer paid what the gateway asks. */
  collect(paymentRef: string): void;
  /** The gateway ends the payment without money. */
  end(paymentRef: string): void;
  /** Sends what the gateway holds now as a signed webhook through HTTP and runs its job. */
  notify(paymentId: string): Promise<{ status: number; outcome?: string }>;
  /** Refunds our refund's amount as the gateway does when its answer never reaches us: under our key, with our ids. */
  refundUnheard(refundId: string): Promise<string>;
  /** A refund made on the gateway's own dashboard, the whole payment; returns its reference. */
  dashboardRefund(paymentRef: string): string;
  /** That refund as a signed webhook, processed. */
  notifyRefund(refundRef: string): Promise<string | undefined>;
  close(): void;
}

async function refundByOurKey(t: TestApp, refundId: string, accountId: string): Promise<string> {
  const { ProviderGateway } = await import('../../src/modules/payments/core/gateway');
  const r = await t.prisma.refund.findUniqueOrThrow({ where: { id: refundId }, include: { payment: true } });
  const made = await t.app.get(ProviderGateway).call(accountId, 'refund', (p, ctx) => p.createRefund(ctx, {
    paymentRef: r.payment.providerPaymentRef!, amount: { amountMinor: r.amountMinor, currency: r.currency }, idempotencyKey: r.idempotencyKey,
    metadata: { refundId: r.id, paymentId: r.paymentId, bookingId: r.bookingId }, createdAt: r.createdAt,
  }));
  return made.ref;
}

export async function simulatorGateway(t: TestApp): Promise<TestGateway> {
  const acc = await simulatorAccount(t);
  return {
    name: 'simulator', acc,
    reprice: (ref, to) => sim.alterPayment(acc.id, ref, to),
    collect: (ref) => void sim.settle(acc.id, ref, 'succeeded'),
    end: (ref) => void sim.settle(acc.id, ref, 'cancelled'),
    notify: async (paymentId) => {
      const p = await t.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
      const held = sim.find(acc.id, { ref: p.providerPaymentRef! })!;
      return deliver(t, acc, await eventFor(t, acc, paymentId, { status: held.status, amountMinor: held.amount.amountMinor, currency: held.amount.currency }));
    },
    refundUnheard: (refundId) => refundByOurKey(t, refundId, acc.id),
    dashboardRefund: (ref) => sim.gatewayRefund(acc.id, ref, sim.find(acc.id, { ref })!.amount.amountMinor).ref,
    notifyRefund: async (ref) => (await deliver(t, acc, sim.refundEvent(acc.secret, acc.id, ref))).outcome,
    close: () => undefined,
  };
}

export async function stripeGateway(t: TestApp): Promise<TestGateway> {
  const { PaymentWebhooksService } = await import('../../src/modules/payments/core/webhooks.service');
  const fake = new FakeStripe();
  const adapters = (t.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;
  const registered = adapters.get('stripe')!;
  adapters.set('stripe', new StripeProvider({ transport: fake.transport, now: () => fake.now() }));
  const key = fake.newAccount();
  const secret = `whsec_${randomBytes(24).toString('hex')}`;
  const { id, webhookUrl } = await t.app.get(ProviderAccountsService).createStripeTestAccount({ secretKey: key, webhookSecret: secret, displayName: `Stripe ${randomUUID().slice(0, 8)}` });
  const acc: SimAccount = { id, secret, pathToken: webhookUrl.split('/').pop()! };
  const session = (ref: string) => fake.account(key).sessions.get(ref)!;
  const send = async (objectId: string, type?: string) => {
    const w = fake.event(key, secret, objectId, new Date(), type ? { type } : {});
    const res = await sendWebhook(t, acc, w);
    if (res.status !== 200) return { status: res.status };
    const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: id, providerEventId: w.eventId } } });
    return { status: 200, outcome: await t.app.get(PaymentWebhooksService).process(ev.id) };
  };
  return {
    name: 'stripe', acc,
    reprice: (ref, to) => {
      const s = session(ref);
      if (to.amountMinor !== undefined) s.amount_total = Number(to.amountMinor);
      if (to.currency) s.currency = to.currency.toLowerCase();
    },
    collect: (ref) => fake.pay(key, ref),
    end: (ref) => fake.expire(key, ref),
    notify: async (paymentId) => {
      const p = await t.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
      return send(p.providerPaymentRef!, session(p.providerPaymentRef!).status === 'expired' ? 'checkout.session.expired' : 'checkout.session.completed');
    },
    refundUnheard: (refundId) => refundByOurKey(t, refundId, id),
    dashboardRefund: (ref) => fake.dashboardRefund(key, ref, session(ref).amount_total).id,
    notifyRefund: async (ref) => (await send(ref, 'refund.updated')).outcome,
    close: () => void adapters.set('stripe', registered),
  };
}
