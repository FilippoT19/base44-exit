// A small client for the parts of Supabase's web API that base44-exit uses: the data API, the
// admin side of Auth, and Storage. Plain fetch, no SDK.
//
// Checked against Supabase's documentation on 2026-12-09:
// - Keys: an older service-role key (a JWT) goes in both `apikey` and `Authorization: Bearer`. A new
//   secret key (`sb_secret_…`) is not a JWT and goes in `apikey` only.
//   supabase.com/docs/guides/getting-started/api-keys and …/migrating-to-new-api-keys
// - Storage: `POST /storage/v1/object/<bucket>/<path>` with the bytes as the body and their type in
//   Content-Type; `x-upsert: true` replaces a file that is there. `POST /storage/v1/bucket` makes a
//   bucket and answers 409 when it exists. Public files are served from
//   `/storage/v1/object/public/<bucket>/<path>`.
//   supabase.com/docs/guides/storage/serving/downloads; github.com/supabase/storage (routes/object, routes/bucket)
// - Auth: `POST /auth/v1/admin/users` with `email`, `email_confirm` and `user_metadata`; a password
//   may be left out; an email that is taken answers 422 `email_exists`. `GET` lists by `page` and
//   `per_page`. github.com/supabase/auth (internal/api/admin.go, pagination.go)
// - Time limits: a role's statement timeout applies to the data API (8 seconds unless changed); a
//   function's own `set statement_timeout` takes its place, which is why the loaders carry one.
//   supabase.com/docs/guides/database/postgres/timeouts; docs.postgrest.org (transactions)
import { Failure } from '../core/errors.mjs';
import { remoteText, request } from '../core/http.mjs';

/** Accounts asked for at a time when listing. */
const USERS_PER_PAGE = 1000;

const encodePath = (name) => String(name).split('/').map(encodeURIComponent).join('/');

/**
 * @param {object} options
 * @param {string} options.url the address of the project, `https://<ref>.supabase.co`
 * @param {string} options.key its secret key. It is sent in headers and appears nowhere else.
 * @param {typeof fetch} [options.fetch]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 */
export function createSupabase({ url, key, fetch, sleep }) {
  const base = String(url).replace(/\/+$/, '');
  const auth = { apikey: key, ...(key.startsWith('sb_') ? {} : { authorization: `Bearer ${key}` }) };

  /** What the other side said went wrong, fit for a message, and never with the key in it. */
  const said = (answer) => {
    let found = '';
    try {
      const body = JSON.parse(answer.text);
      found = body?.message ?? body?.msg ?? body?.error_description ?? body?.error ?? '';
    } catch {
      // Not JSON: the status alone is shown.
    }
    return remoteText(typeof found === 'string' ? found.replaceAll(key, '[key]') : '');
  };

  /**
   * One call. An answer whose status is in `expect` is handed back; any other becomes a Failure
   * that says what was being done.
   */
  async function call(method, path, { doing, body, headers = {}, expect = [200, 201, 204, 206], timeoutMs = 120_000 } = {}) {
    const answer = await request(`${base}${path}`, { method, headers: { ...auth, ...headers }, body, fetch, sleep, timeoutMs });
    if (expect.includes(answer.status)) return answer;
    if (answer.status === 401 || answer.status === 403) {
      throw Object.assign(new Failure('Supabase did not accept the key.', {
        hint: 'SUPABASE_SECRET_KEY must hold the secret key of this project (or its service_role key), not the publishable or anon one. '
          + 'It is under Project Settings, API keys.',
      }), { status: answer.status, code: 'key' });
    }
    const detail = said(answer);
    throw Object.assign(new Failure(`Supabase answered ${answer.status} while ${doing}${detail ? `: ${detail}` : '.'}`), { status: answer.status, code: 'http', answer });
  }

  return {
    /** Whether the data API knows a table of this name in the public schema. */
    async tableExists(name) {
      const answer = await call('HEAD', `/rest/v1/${encodeURIComponent(name)}?select=*&limit=0`, { doing: `looking for the table ${name}`, expect: [200, 206, 404] });
      return answer.status !== 404;
    },

    /**
     * Insert rows, or update the ones whose `onConflict` columns match a row that is there.
     * Every row must have the same keys.
     */
    async upsert(table, rows, onConflict, doing = `writing to ${table}`) {
      await call('POST', `/rest/v1/${encodeURIComponent(table)}?on_conflict=${onConflict}`, {
        doing,
        body: JSON.stringify(rows),
        headers: { 'content-type': 'application/json', prefer: 'resolution=merge-duplicates,return=minimal' },
      });
    },

    /** Call a function of the public schema and hand back what it returns. */
    async rpc(fn, args = {}) {
      const answer = await call('POST', `/rest/v1/rpc/${encodeURIComponent(fn)}`, { doing: `running ${fn}`, body: JSON.stringify(args), headers: { 'content-type': 'application/json' }, expect: [200, 204, 404] });
      if (answer.status === 404) throw Object.assign(new Failure(`The database has no function ${fn}.`), { status: 404, code: 'no_function' });
      return answer.text === '' ? null : answer.json();
    },

    /** How many rows a table holds. `filters` are data-API filters, such as `{entity: 'eq.Bike'}`. */
    async count(table, filters = {}) {
      const query = new URLSearchParams({ select: '*', limit: '0', ...filters });
      const answer = await call('HEAD', `/rest/v1/${encodeURIComponent(table)}?${query}`, { doing: `counting the rows of ${table}`, headers: { prefer: 'count=exact' } });
      const total = /\/(\d+)$/.exec(answer.headers.get('content-range') ?? '');
      if (!total) throw new Failure(`Supabase did not say how many rows ${table} holds.`);
      return Number(total[1]);
    },

    /** Every account of the project: `{id, email, user_metadata}`. */
    async listAuthUsers() {
      const users = [];
      for (let page = 1; ; page += 1) {
        const answer = await call('GET', `/auth/v1/admin/users?page=${page}&per_page=${USERS_PER_PAGE}`, { doing: 'listing the accounts' });
        const found = answer.json()?.users;
        if (!Array.isArray(found)) throw new Failure('Supabase answered the list of accounts in a form this tool does not know.');
        users.push(...found);
        if (found.length < USERS_PER_PAGE) return users;
      }
    },

    /**
     * Create an account with a confirmed email and no password. No email is sent: this is the admin
     * call, not an invitation. The person signs in later by a reset link or a one-time code.
     *
     * @returns {Promise<{created: true, id: string}|{created: false}>} not created when the email is taken
     */
    async createAuthUser({ email, metadata }) {
      const answer = await call('POST', '/auth/v1/admin/users', {
        doing: 'creating an account',
        body: JSON.stringify({ email, email_confirm: true, user_metadata: metadata }),
        headers: { 'content-type': 'application/json' },
        expect: [200, 201, 422],
      });
      if (answer.status !== 422) return { created: true, id: answer.json()?.id };
      const body = answer.json();
      if (body?.error_code === 'email_exists' || /already (been )?registered/i.test(body?.msg ?? '')) return { created: false };
      throw Object.assign(new Failure(`Supabase answered 422 while creating an account${said(answer) ? `: ${said(answer)}` : '.'}`), { status: 422, code: 'http' });
    },

    /**
     * Make the bucket unless it is there. A bucket that is there is never changed, and it has to be
     * of the kind this run needs: files meant to stay private do not go into a public bucket, and
     * public addresses into a private bucket would not open.
     */
    async ensureBucket(name, { public: open }) {
      const answer = await call('POST', '/storage/v1/bucket', {
        doing: `creating the bucket ${name}`,
        body: JSON.stringify({ id: name, name, public: open }),
        headers: { 'content-type': 'application/json' },
        expect: [200, 201, 400, 409],
      });
      if (answer.status === 200 || answer.status === 201) return;
      if (answer.status === 400) {
        // Some versions answer 400 and put the 409 in the body.
        let code = '';
        try {
          code = String(JSON.parse(answer.text)?.statusCode ?? '');
        } catch {
          // Not JSON: it is not the answer for "already there".
        }
        if (code !== '409') throw Object.assign(new Failure(`Supabase answered 400 while creating the bucket ${name}${said(answer) ? `: ${said(answer)}` : '.'}`), { status: 400, code: 'http' });
      }
      const there = await call('GET', `/storage/v1/bucket/${encodeURIComponent(name)}`, { doing: `looking at the bucket ${name}`, expect: [200] });
      const isOpen = there.json()?.public === true;
      if (isOpen === open) return;
      const kind = (yes) => (yes ? 'public' : 'private');
      throw new Failure(`The bucket ${name} is there already and is ${kind(isOpen)}, and this run asked for a ${kind(open)} one.`, {
        hint: open
          ? 'Nothing was uploaded. Name another bucket with --bucket, or keep this one private with --private-bucket.'
          : 'Nothing was uploaded. Name another bucket with --bucket, or make this one private in the Supabase dashboard first.',
      });
    },

    /** Put a file into a bucket, replacing one of the same name. */
    async uploadObject(bucket, path, bytes, contentType) {
      await call('POST', `/storage/v1/object/${encodeURIComponent(bucket)}/${encodePath(path)}`, {
        doing: 'uploading a file',
        body: bytes,
        headers: { 'content-type': contentType || 'application/octet-stream', 'x-upsert': 'true' },
        timeoutMs: 300_000,
      });
    },

    /** Where a file of a public bucket is served from. */
    publicUrl(bucket, path) {
      return `${base}/storage/v1/object/public/${encodeURIComponent(bucket)}/${encodePath(path)}`;
    },
  };
}
