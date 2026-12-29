import type { NextFunction, Request, Response } from 'express';

// The app loads scripts only from its own address and never from markup, so text that ends up
// in a page as HTML (a field label from an imported form, say) cannot run anything.
const PAGE = "script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
// On a script file this only takes effect when it runs as a worker, i.e. for form scripts: they
// are loaded as blobs, may not build code from text and have no way out to the network.
const WORKER = "default-src 'none'; script-src 'self' blob:";
// The empty shell a plugin's own page is drawn in. `sandbox` takes its origin away even if
// someone opens or frames it directly.
const PLUGIN_FRAME = "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

/**
 * Headers every response gets. Framing: the app may frame itself, forms under
 * /embed/ are meant to be framed by other sites (that is their purpose), and a
 * patient's page (/p/) is never framed, so nobody can overlay it.
 */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  const guest = req.path.startsWith('/p/') || req.path.startsWith('/api/guest/');
  const pluginFrame = req.path === '/plugin-frame.html';
  res.set('Referrer-Policy', guest ? 'no-referrer' : 'strict-origin-when-cross-origin');
  if (guest) res.set('X-Frame-Options', 'DENY');
  else if (!req.path.startsWith('/embed/') && !pluginFrame) res.set('X-Frame-Options', 'SAMEORIGIN');
  if (pluginFrame) res.set('Content-Security-Policy', PLUGIN_FRAME);
  else if (guest) res.set('Content-Security-Policy', `${PAGE}; frame-ancestors 'none'`);
  else if (!req.path.startsWith('/api/')) res.set('Content-Security-Policy', req.path.endsWith('.js') ? WORKER : PAGE);
  // Patient data must not linger in shared browser caches; routes may still set their own value.
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
}
