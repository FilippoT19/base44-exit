// A stand-in for a Supabase project: the part of its web API that base44-exit uses, answered from
// a PGlite database. It listens on this computer only and exists for the tests.
import http from 'node:http';

const ident = (name) => `"${String(name).replaceAll('"', '""')}"`;
const json = (res, status, body, headers = {}) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(text);
};

/**
 * @param {object} options
 * @param {import('@electric-sql/pglite').PGlite} options.db the database behind the API
 * @param {string} [options.key] the only key it accepts. A key that starts with `sb_` is a new-style
 *   secret key: it is accepted in `apikey` alone, and refused when it also comes as a bearer token,
 *   as Supabase documents. Any other key must come in both headers, like a service-role key.
 * @returns {Promise<{url: string, requests: object[], objects: Map<string, {bytes: Buffer, contentType: string}>,
 *   buckets: Map<string, {public: boolean}>, failNext(status: number, body?: object): void, close(): Promise<void>}>}
 */
export async function startMockSupabase({ db, key = 'test-secret' }) {
  const requests = [];
  const objects = new Map();
  const buckets = new Map();
  const failures = [];
  // PGlite does one thing at a time.
  let line = Promise.resolve();
  const inTurn = (work) => {
    const next = line.then(work, work);
    line = next.catch(() => {});
    return next;
  };

  const accepts = (headers) => {
    if (headers.apikey !== key) return false;
    const bearer = headers.authorization;
    if (key.startsWith('sb_')) return bearer === undefined;
    return bearer === `Bearer ${key}`;
  };

  async function tableColumns(table) {
    const { rows } = await db.query(
      "select column_name as name from information_schema.columns where table_schema = 'public' and table_name = $1", [table]);
    return rows.map((row) => row.name);
  }

  async function rest(req, res, url, body) {
    const [, , , first, second] = url.pathname.split('/');
    if (first === 'rpc') {
      const name = decodeURIComponent(second ?? '');
      const { rows: found } = await db.query("select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1", [name]);
      if (found.length === 0) return json(res, 404, { code: 'PGRST202', message: `Could not find the function public.${name} in the schema cache` });
      const args = Object.entries(body ?? {});
      const params = [];
      const list = args.map(([arg, value]) => {
        if (Array.isArray(value)) {
          params.push(JSON.stringify(value));
          return `${ident(arg)} => array(select jsonb_array_elements_text($${params.length}::jsonb))`;
        }
        params.push(value);
        return `${ident(arg)} => $${params.length}`;
      });
      try {
        const { rows } = await db.query(`select public.${ident(name)}(${list.join(', ')}) as result`, params);
        return json(res, 200, rows[0].result);
      } catch (err) {
        return json(res, 400, { code: err.code ?? 'XX000', message: err.message });
      }
    }

    const table = decodeURIComponent(first ?? '');
    const columns = await tableColumns(table);
    if (columns.length === 0) return json(res, 404, { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` });

    if (req.method === 'POST') {
      if (!Array.isArray(body) || body.length === 0) return json(res, 400, { code: 'PGRST102', message: 'Empty or invalid json' });
      const keys = Object.keys(body[0]);
      if (body.some((row) => Object.keys(row).length !== keys.length || keys.some((one) => !(one in row)))) {
        return json(res, 400, { code: 'PGRST102', message: 'All object keys must match' });
      }
      const conflict = (url.searchParams.get('on_conflict') ?? '').split(',').filter(Boolean);
      const merge = (req.headers.prefer ?? '').includes('resolution=merge-duplicates');
      const updates = keys.filter((one) => !conflict.includes(one)).map((one) => `${ident(one)} = excluded.${ident(one)}`);
      const onConflict = conflict.length === 0 || !merge ? '' : ` on conflict (${conflict.map(ident).join(', ')}) do ${updates.length ? `update set ${updates.join(', ')}` : 'nothing'}`;
      try {
        await db.query(
          `insert into public.${ident(table)} (${keys.map(ident).join(', ')}) select ${keys.map(ident).join(', ')} from jsonb_populate_recordset(null::public.${ident(table)}, $1::jsonb)${onConflict}`,
          [JSON.stringify(body)]);
        return json(res, 201);
      } catch (err) {
        return json(res, err.code === '23505' ? 409 : 400, { code: err.code ?? 'XX000', message: err.message });
      }
    }

    // GET and HEAD: only what a count needs.
    const where = [];
    const params = [];
    for (const [column, filter] of url.searchParams) {
      if (column === 'select' || column === 'limit') continue;
      const [operator, ...rest_] = filter.split('.');
      const value = rest_.join('.');
      if (!columns.includes(column)) return json(res, 400, { code: '42703', message: `column ${table}.${column} does not exist` });
      if (operator === 'eq') {
        params.push(value);
        where.push(`${ident(column)}::text = $${params.length}`);
      } else if (operator === 'is' && value === 'null') where.push(`${ident(column)} is null`);
      else if (operator === 'not' && value === 'is.null') where.push(`${ident(column)} is not null`);
      else return json(res, 400, { code: 'PGRST100', message: `unsupported filter ${filter}` });
    }
    const { rows } = await db.query(`select count(*)::int as n from public.${ident(table)}${where.length ? ` where ${where.join(' and ')}` : ''}`, params);
    const total = rows[0].n;
    const wantsCount = (req.headers.prefer ?? '').includes('count=exact');
    return json(res, 200, req.method === 'HEAD' ? undefined : [], { 'content-range': `${total === 0 ? '*' : `0-${total - 1}`}/${wantsCount ? total : '*'}` });
  }

  async function auth(req, res, url, body) {
    if (url.pathname !== '/auth/v1/admin/users') return json(res, 404, { msg: 'not found' });
    if (req.method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? 1);
      const perPage = Number(url.searchParams.get('per_page') ?? 50);
      const { rows } = await db.query(
        'select id, email, raw_user_meta_data as user_metadata, email_confirmed_at from auth.users order by created_at, id limit $1 offset $2', [perPage, (page - 1) * perPage]);
      return json(res, 200, { users: rows, aud: 'authenticated' });
    }
    if (typeof body?.email !== 'string' || !body.email.includes('@')) return json(res, 422, { code: 422, error_code: 'validation_failed', msg: 'Unable to validate email address: invalid format' });
    try {
      const { rows } = await db.query(
        'insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ($1, $2::jsonb, case when $3 then now() end) returning id, email, raw_user_meta_data as user_metadata',
        [body.email.toLowerCase(), JSON.stringify(body.user_metadata ?? {}), body.email_confirm === true]);
      return json(res, 200, rows[0]);
    } catch (err) {
      if (err.code === '23505') return json(res, 422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' });
      return json(res, 500, { code: 500, msg: err.message });
    }
  }

  function storage(req, res, url, body, raw) {
    const parts = url.pathname.split('/').slice(3).map(decodeURIComponent);
    if (parts[0] === 'bucket' && req.method === 'POST') {
      if (buckets.has(body?.name)) return json(res, 409, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
      buckets.set(body.name, { public: body.public === true });
      return json(res, 200, { name: body.name });
    }
    if (parts[0] === 'bucket' && req.method === 'GET' && parts.length === 2) {
      if (!buckets.has(parts[1])) return json(res, 400, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
      return json(res, 200, { id: parts[1], name: parts[1], public: buckets.get(parts[1]).public });
    }
    if (parts[0] === 'object' && req.method === 'POST') {
      const [, bucket, ...rest_] = parts;
      const name = `${bucket}/${rest_.join('/')}`;
      if (!buckets.has(bucket)) return json(res, 400, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
      if (objects.has(name) && req.headers['x-upsert'] !== 'true') return json(res, 409, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
      objects.set(name, { bytes: raw, contentType: req.headers['content-type'] ?? 'application/octet-stream' });
      return json(res, 200, { Id: name, Key: name });
    }
    return json(res, 404, { statusCode: '404', error: 'not_found', message: 'Route not found' });
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const url = new URL(req.url, 'http://mock');
      const isJson = (req.headers['content-type'] ?? '').includes('application/json');
      let body;
      try {
        body = isJson && raw.length > 0 ? JSON.parse(raw.toString('utf8')) : undefined;
      } catch {
        return json(res, 400, { message: 'invalid JSON' });
      }
      requests.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body, bytes: raw.length });
      if (!accepts(req.headers)) return json(res, 401, { message: 'Invalid API key', hint: 'Double check your Supabase `anon` or `service_role` API key.' });
      if (failures.length > 0) {
        const { status, body: failBody } = failures.shift();
        return json(res, status, failBody);
      }
      const area = url.pathname.split('/')[1];
      const work = area === 'rest' ? () => rest(req, res, url, body)
        : area === 'auth' ? () => auth(req, res, url, body)
          : area === 'storage' ? async () => storage(req, res, url, body, raw)
            : async () => json(res, 404, { message: 'not found' });
      return inTurn(work).catch((err) => json(res, 500, { message: err.message }));
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    objects,
    buckets,
    /** Make the next accepted request fail with this answer. */
    failNext(status, body = { message: 'made to fail' }) { failures.push({ status, body }); },
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
