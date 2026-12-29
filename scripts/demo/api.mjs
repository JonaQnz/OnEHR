// Small client for the public HTTP API, the same one the browser uses.
import { sleep } from './stack.mjs';

export class ApiError extends Error {
  constructor(status, path, message) { super(`${path}: HTTP ${status}${message ? ` · ${message}` : ''}`); this.status = status; }
}
export class Client {
  constructor(port, headers = {}) { this.base = `http://127.0.0.1:${port}`; this.headers = headers; this.cookie = ''; }
  async raw(method, path, body, headers = {}) {
    return fetch(this.base + path, { method, redirect: 'manual', signal: AbortSignal.timeout(120_000), ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(this.cookie && { Cookie: this.cookie }), ...this.headers, ...headers } });
  }
  async call(method, path, body) {
    const response = await this.raw(method, path, body);
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
    if (!response.ok) throw new ApiError(response.status, `${method} ${path}`, [data?.error || data?.message || text.slice(0, 200), ...(data?.details?.messages || data?.issues || []).map((item) => item.message)].filter(Boolean).join(' '));
    return data;
  }
  get(path) { return this.call('GET', path); }
  post(path, body = {}) { return this.call('POST', path, body); }
  put(path, body) { return this.call('PUT', path, body); }
  patch(path, body) { return this.call('PATCH', path, body); }
  async signIn(path, body) {
    const response = await this.raw('POST', path, body);
    if (!response.ok) throw new ApiError(response.status, `POST ${path}`, (await response.json().catch(() => ({}))).error);
    this.setCookie = response.headers.get('set-cookie') || '';
    this.cookie = this.setCookie.split(';')[0];
    return response.json();
  }
  demoLogin(username) { return this.signIn('/api/auth/demo-login', { username }); }
  login(username, password) { return this.signIn('/api/auth/login', { username, password }); }
  /** Rows as objects. EHRbase answers with column names and arrays. */
  async aql(query) {
    const { columns = [], rows = [] } = await this.post('/api/admin/ehrbase/aql', { query });
    return rows.map((row) => (Array.isArray(row) ? Object.fromEntries(columns.map((column, index) => [column.name, row[index]])) : row));
  }
}
/** Tries until it works. The last reason is passed on when time runs out. */
export async function until(seconds, attempt, pause = 1000) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    try { return await attempt(); } catch (error) { if (Date.now() > end) throw error; }
    await sleep(pause);
  }
}
