// Runs in every page of the OpenCode test browser (Playwright MCP --init-script).
// The onEHR instance may be connected to a clinical repository other people use, and page snapshots
// go to an external model. So this browser is read-only, and it never receives patient data:
//  - patient list: always empty; other patient, session, launch and live-data routes: refused
//  - every write except sign-in/out and the script check: refused
// It is a guardrail for the agent, not a server-side permission.
(() => {
  const PATIENT_DATA = /^\/api\/(patients|form-sessions|composition-sessions|form-launches|data-providers|script-connectors|admin)(\/|$)/;
  const WRITES_ALLOWED = [/^\/api\/auth\/(login|logout)$/, /^\/api\/forms\/[^/]+\/(composition-)?script\/check$/];
  const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const { pathname } = new URL(request ? request.url : String(input), window.location.href);
    const method = String(init?.method || request?.method || 'GET').toUpperCase();
    if (pathname.startsWith('/api/')) {
      if (method === 'GET' && /^\/api\/patients\/?$/.test(pathname)) return answer(200, []);
      const readOnly = method === 'GET' || method === 'HEAD';
      if (PATIENT_DATA.test(pathname) || (!readOnly && !WRITES_ALLOWED.some((route) => route.test(pathname)))) {
        console.warn(`[onEHR test browser] blocked ${method} ${pathname}`);
        return answer(403, { error: 'Blocked in the OpenCode test browser (read-only, no patient data).' });
      }
    }
    return realFetch(input, init);
  };
  // The app only uses fetch; closing the other two ways out keeps it that way.
  window.XMLHttpRequest = class { constructor() { throw new Error('XMLHttpRequest is disabled in the OpenCode test browser'); } };
  navigator.sendBeacon = () => false;
})();
