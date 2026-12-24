import { business } from '@mt/shared/brand';

/** How to reach us, from the brand's file: for the messages that end with "contact us". */
export const contactLine = (): string => [business.contactEmail, business.contactPhone].filter(Boolean).join(' · ');
