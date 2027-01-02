import { formNotSentResponse } from '@/lib/form-not-sent';

// Task 23.10: as `../route.ts`, for the addresses a payment gateway sends the customer back to. It does not read the request.
export const dynamic = 'force-dynamic';

export async function POST(_req: Request, { params }: { params: Promise<{ locale: string }> }): Promise<Response> {
  return formNotSentResponse((await params).locale, 'payment');
}
