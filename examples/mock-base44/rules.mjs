// Base44's read rules, evaluated the way the stand-in needs them: the shapes the sample app uses and
// the ones Base44's documentation lists. An operator this file does not know never lets a row through.

const TEMPLATE = /^\{\{\s*user\.([\w.]+)\s*\}\}$/;

function getPath(value, path) {
  let current = value;
  for (const key of path.split('.')) {
    if (current == null) return undefined;
    current = current[key];
  }
  return current;
}

/** Turns `{{user.email}}` into the user's email. Anything else is returned as it is. */
function resolve(value, user) {
  if (typeof value !== 'string') return value;
  const match = TEMPLATE.exec(value);
  return match ? getPath(user, match[1]) : value;
}

/** A field that holds a list matches when the list contains the value, as in Base44's queries. */
function same(actual, wanted) {
  if (wanted === undefined) return false;
  return Array.isArray(actual) ? actual.includes(wanted) : actual === wanted;
}

function compare(actual, expected, user) {
  if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) {
    return same(actual, resolve(expected, user));
  }
  return Object.entries(expected).every(([operator, argument]) => {
    const list = Array.isArray(argument) ? argument.map((item) => resolve(item, user)) : null;
    const wanted = list ? undefined : resolve(argument, user);
    switch (operator) {
      case '$eq':
        return same(actual, wanted);
      case '$ne':
        return wanted !== undefined && !same(actual, wanted);
      case '$in':
        return list !== null && list.some((item) => same(actual, item));
      case '$nin':
        return list !== null && !list.some((item) => same(actual, item));
      case '$all':
        return list !== null && Array.isArray(actual) && list.every((item) => actual.includes(item));
      default:
        return false;
    }
  });
}

function matchesUser(condition, user) {
  if (user == null || condition === null || typeof condition !== 'object') return false;
  return Object.entries(condition).every(([key, expected]) => compare(getPath(user, key), expected, user));
}

function matches(rule, record, user) {
  if (rule === true) return true;
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) return false;
  return Object.entries(rule).every(([key, expected]) => {
    if (key === '$or') return Array.isArray(expected) && expected.some((part) => matches(part, record, user));
    if (key === '$and') return Array.isArray(expected) && expected.every((part) => matches(part, record, user));
    if (key === '$nor') return Array.isArray(expected) && !expected.some((part) => matches(part, record, user));
    if (key === 'user_condition') return matchesUser(expected, user);
    if (key.startsWith('$')) return false;
    const actual = key.startsWith('data.') ? getPath(record, key.slice('data.'.length)) : record[key];
    return compare(actual, expected, user);
  });
}

/**
 * May this user read this record? A missing read rule means yes, as on Base44.
 * The service role never comes here: it bypasses the rules.
 *
 * @param {{read?: boolean|object}|null|undefined} rls  the entity's access rules
 * @param {object} record
 * @param {{id?: string, email?: string, role?: string, data?: object}|null} user
 */
export function evaluateRead(rls, record, user) {
  if (rls == null || rls.read === undefined) return true;
  return matches(rls.read, record, user);
}
