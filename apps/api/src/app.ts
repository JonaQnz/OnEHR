import { msg } from 'core';
import { requestDiagnostics } from './middleware/diagnostics';
import { requestLanguage } from './middleware/language';
import languageRoutes from './routes/languageRoutes';
import express, { type Express } from 'express';
import cors from 'cors';
import path from 'path';
import hubRoutes from './routes/hubRoutes';
import pluginHubRoutes from './routes/pluginHubRoutes';
import formRoutes, { requireFormPermission } from './routes/formRoutes';
import templateRoutes from './routes/templateRoutes';
import configRoutes from './routes/configRoutes';
import { errorHandler } from './middleware/errorHandler';
import { jsonBody, refuseNullInAddress } from './middleware/requestBody';
import guestRoutes from './routes/guestRoutes';
import mappingRoutes from './routes/mappingRoutes';
import { securityHeaders } from './middleware/securityHeaders';
import pluginRoutes from './routes/pluginRoutes';
import authRoutes from './routes/authRoutes';
import { attachAuth, requirePermission } from './middleware/auth';
import formSessionRoutes from './routes/formSessionRoutes';
import dataProviderRoutes from './routes/dataProviderRoutes';
import patientRoutes from './routes/patientRoutes';
import scriptConnectorRoutes from './routes/scriptConnectorRoutes';
import formLaunchRoutes from './routes/formLaunchRoutes';
import functionRoutes from './routes/functionRoutes';
import userAdminRoutes from './routes/userAdminRoutes';
import auditRoutes from './routes/auditRoutes';
import ehrbaseAdminRoutes from './routes/ehrbaseAdminRoutes';
import technicalDetailsRoutes from './routes/technicalDetailsRoutes';
import compositionSessionRoutes from './routes/compositionSessionRoutes';
import dataWidgetRoutes from './routes/dataWidgetRoutes';
import terminologyRoutes from './routes/terminologyRoutes';
import prisma from './db/prisma';

/**
 * Pure Express app construction - every route, in the exact same order
 * index.ts always wired them in, with no side effects (no dotenv, no
 * initConfig, no plugin loading, no bootstrap admin, no .listen()). Split
 * out of index.ts so HTTP-layer tests (tests/http/*.test.js) can exercise
 * the real Express request/response cycle - routing, express.json() body
 * parsing, attachAuth/requirePermission, errorHandler - against an
 * in-process server, instead of only ever calling service functions
 * directly like every other existing test does. index.ts remains the only
 * place that actually starts a listening server / touches the real DB and
 * plugin registry at process startup.
 */
export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  // How many reverse proxies stand in front, so req.ip (login brake) is the visitor and not the proxy.
  const proxies = Number(process.env.TRUST_PROXY);
  if (Number.isInteger(proxies) && proxies > 0) app.set('trust proxy', proxies);
  app.use(securityHeaders);
  app.use(requestDiagnostics);
  app.use('/api', requestLanguage, refuseNullInAddress, attachAuth);

  app.use(cors({ origin: process.env.WEB_ORIGIN || 'http://localhost:3000', credentials: true, exposedHeaders: ['ETag', 'X-Request-Id'] }));
  // Rights come first everywhere: nobody makes the server read a large body who may not use it anyway.
  // Form bundles carry WebTemplates and OPTs, a terminology all its codes.
  const largeBody = jsonBody('50mb', msg('Die Datei ist größer als 50 MB.'));
  app.use(['/api/forms/import', '/api/templates/import'], requirePermission('form.design'), largeBody);
  app.use('/api/terminology/import', requirePermission('terminology.manage'), requirePermission('terminology.publish'), largeBody);
  app.use('/api/hub', hubRoutes);
  app.use('/api/plugin-hub', pluginHubRoutes);
  // A form from a large template has several hundred kB, its mapping and long answers can have as much.
  app.use('/api/forms', requireFormPermission, jsonBody('5mb', msg('Das Formular ist größer als 5 MB und lässt sich so nicht speichern. Bitte in mehrere Formulare aufteilen.')));
  app.use('/api/mappings', requirePermission('form.design'), jsonBody('5mb', msg('Die Zuordnung ist größer als 5 MB und lässt sich so nicht speichern.')));
  app.use(['/api/form-sessions', '/api/composition-sessions', '/api/form-launches', '/api/plugins/actions'], requirePermission('form.execute'),
    jsonBody('5mb', msg('Die Angaben sind zusammen größer als 5 MB und lassen sich so nicht speichern. Bitte kürzen.')));
  // Everybody else, above all visitors without an account, gets by with the default.
  app.use('/api/guest', jsonBody('100kb', msg('Die Angaben sind zu lang. Bitte kürzen.')));
  app.use(jsonBody());

  // Texts of the interface, needed before anybody has signed in.
  app.use('/api/language', languageRoutes);
  app.use('/api/auth', authRoutes);
  // Without an account: a code from a guest access plugin opens one form (see guestRoutes).
  app.use('/api/guest', guestRoutes);
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString(), version: process.env.APP_VERSION || 'dev' });
  });
  app.get('/api/health/ready', async (req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ready', version: process.env.APP_VERSION || 'dev' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.use('/api/form-sessions', formSessionRoutes);
  app.use('/api/composition-sessions', compositionSessionRoutes);
  app.use('/api/form-launches', formLaunchRoutes);
  app.use('/api/data-providers', dataProviderRoutes);
  app.use('/api/patients', patientRoutes);
  app.use('/api/script-connectors', scriptConnectorRoutes);
  app.use('/api/functions', functionRoutes);
  app.use('/api/widgets', dataWidgetRoutes);
  app.use('/api/terminology', terminologyRoutes);
  app.use('/api/admin', userAdminRoutes);
  app.use('/api/admin/audit', auditRoutes);
  app.use('/api/admin/ehrbase', ehrbaseAdminRoutes);
  app.use('/api/admin/technical', technicalDetailsRoutes);

  app.use('/api/forms', formRoutes);
  app.use('/api/templates', templateRoutes);
  app.use('/api/config', configRoutes);
  app.use('/api/plugins', pluginRoutes);
  app.use('/api/mappings', mappingRoutes);

  // Optional serving of the built web app (SPA) from the same process. Read
  // inside createApp() so tests can set WEB_DIST_DIR before booting a server.
  const webDistDir = process.env.WEB_DIST_DIR;
  if (webDistDir) {
    app.use(express.static(webDistDir, { index: false }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
