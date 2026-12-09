// The sandbox switch. Copy this file into the new project and make every piece of code that
// reaches a real person or moves real money ask it first: email, text messages, payments, webhooks
// to partners, push notifications.
//
// One setting decides: OUTBOUND_MODE. Only the exact value "live" lets things out. A missing
// value, a typo, "LIVE", "true" or anything else means sandbox, so a mistake is always safe.
//
// In sandbox mode an email may go only to an address on the allow-list; every other email is sent
// to one developer address instead, or not at all when there is none.
//
//   OUTBOUND_MODE=live                                  only on production, set on the cutover day
//   OUTBOUND_EMAIL_ALLOWLIST=qa@team.example,@team.example   addresses, or whole domains with @
//   EMAIL_DEV_RECIPIENT=dev@team.example                where everything else goes in sandbox mode

/**
 * Whether the system may reach the outside world.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {boolean} true only when OUTBOUND_MODE is exactly "live"
 */
export function outboundLive(env = process.env) {
  return env.OUTBOUND_MODE === 'live';
}

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

/** Whether the address is on the allow-list: the same address, or an address of a listed @domain. */
function allowed(address, list) {
  const lower = address.toLowerCase();
  const at = lower.lastIndexOf('@');
  return list.some((entry) => (entry.startsWith('@') ? at > 0 && lower.slice(at) === entry : lower === entry));
}

/**
 * Where an email really goes.
 *
 * @param {string} to the address the code wants to write to
 * @param {Record<string, string|undefined>} [env]
 * @returns {{to: string|null, redirected: boolean, blocked: boolean}} `blocked` means: send nothing
 */
export function resolveEmailRecipient(to, env = process.env) {
  const wanted = clean(to);
  if (wanted === '') return { to: null, redirected: false, blocked: true };
  if (outboundLive(env)) return { to: wanted, redirected: false, blocked: false };

  const list = clean(env.OUTBOUND_EMAIL_ALLOWLIST).toLowerCase().split(',').map((entry) => entry.trim()).filter(Boolean);
  if (allowed(wanted, list)) return { to: wanted, redirected: false, blocked: false };

  const developer = clean(env.EMAIL_DEV_RECIPIENT);
  if (developer === '') return { to: null, redirected: false, blocked: true };
  return { to: developer, redirected: true, blocked: false };
}
