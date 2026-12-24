// Task 20.4: the one definition of a secret a payment gateway gives to its customer's browser (Stripe's Checkout Session
// `client_secret`), for the API, the contract between them and the web. No imports, so the payment page can use it without
// bringing the validation library in (its own entry point, `@mt/shared/browser-secret`).
//
// The value is OPAQUE. Stripe does not document its shape; what it sends today is the session's id, `_secret_` and base64
// with percent-encoded characters (docs/research/payment-providers.md, section 4e). It is never taken apart, decoded or
// encoded again: Stripe.js gets it byte for byte. This only refuses what could not be a token or would be unsafe to carry:
// spaces, control and non-ASCII characters, quotes, `<`, `>` and `\`.

/** Too short to be a secret at all. */
export const BROWSER_SECRET_MIN = 16;
/**
 * Room for several times what is seen (about 300 to 500 characters), since the length is not documented either, and still a
 * limit: a page or an error text in its place is longer. Raise it rather than parse the value.
 */
export const BROWSER_SECRET_MAX = 2048;

/** Visible ASCII but the quotes (", ', `), `<`, `>` and `\`. */
export const BROWSER_SECRET_PATTERN = /^[!#-&(-;=?-[\]-_a-~]{16,2048}$/;

export const isBrowserSecret = (v: unknown): v is string => typeof v === 'string' && BROWSER_SECRET_PATTERN.test(v);
