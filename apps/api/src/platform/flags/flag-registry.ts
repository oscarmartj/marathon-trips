import { Injectable } from '@nestjs/common';
import { AppError } from '../errors/safe-error';
import { moduleFlagKey } from './flags.service';

export interface FlagDef {
  key: string;
  description: string;
  /** Value the demo seed sets in development, test and ci. Elsewhere a missing flag is off (plan 4.8). */
  seedEnabled: boolean;
}

export const FLAGS = {
  customerSignIn: 'auth.customer_sign_in',
  /** Task 10.3: customers may turn on two-step verification. Off never removes it from those who have it (plan D2). */
  customerTwoFactor: 'auth.customer_two_factor',
  maintenance: 'platform.maintenance',
  /** Task 18.1: the public API documentation (/docs/api). On everywhere but production until Oscar decides. */
  publicApiDocs: 'docs.public_api',
} as const;

export const PUBLIC_API_DOCS_DESCRIPTION = 'The public API documentation page (/docs/api) and its OpenAPI document; the full document for staff does not depend on it';

/** The platform's own flags. Business modules add `module.<key>` through the module registry. */
export const PLATFORM_FLAGS: readonly FlagDef[] = [
  { key: FLAGS.customerSignIn, description: 'Customers can ask for a sign-in link and sign in', seedEnabled: true },
  { key: FLAGS.customerTwoFactor, description: 'Customers can turn on two-step verification (an authenticator app); turning this off keeps it for those who have it', seedEnabled: true },
  {
    key: FLAGS.maintenance,
    description: 'Maintenance mode: everything except the health check, staff sign-in and the admin API answers 503',
    seedEnabled: false,
  },
  { key: FLAGS.publicApiDocs, description: PUBLIC_API_DOCS_DESCRIPTION, seedEnabled: true },
];

/**
 * Task 23.7: the switches the site cannot do its job without once it is live. A short, closed list; `reason` is shown to
 * staff while the switch is off. Listing a flag here never turns it on and never changes its default. A switch that only
 * adds something optional does not belong here.
 */
export const LIVE_SITE_FLAGS: ReadonlyArray<{ key: string; reason: string }> = [
  {
    key: FLAGS.customerSignIn,
    reason: 'Without it, customers cannot sign in, so they cannot send a booking request, see their booking, pay a balance from their account or download their documents.',
  },
];

/** Flags declared in code; only these can be changed through the admin API (M12). */
@Injectable()
export class FlagRegistry {
  private readonly defs = new Map<string, FlagDef>();

  constructor() {
    for (const d of PLATFORM_FLAGS) this.declare(d);
  }

  declare(def: FlagDef): void {
    if (this.defs.has(def.key)) throw new AppError('flag_duplicate', `Flag ${def.key} is declared twice`);
    this.defs.set(def.key, def);
  }

  declareModule(module: string, description: string): void {
    this.declare({ key: moduleFlagKey(module), description, seedEnabled: true });
  }

  get(key: string): FlagDef | undefined {
    return this.defs.get(key);
  }

  all(): FlagDef[] {
    return [...this.defs.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
}
