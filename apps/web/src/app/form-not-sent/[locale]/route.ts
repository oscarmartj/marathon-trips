import { formNotSentResponse } from '@/lib/form-not-sent';

// Task 23.10: reached only through the proxy, for a form the browser submitted by itself. It does not read the request.
export const dynamic = 'force-dynamic';

export async function POST(_req: Request, { params }: { params: Promise<{ locale: string }> }): Promise<Response> {
  return formNotSentResponse((await params).locale);
}
