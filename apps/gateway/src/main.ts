/** Startet das Gateway: npx tsx apps/gateway/src/main.ts (Konfiguration über BH_CONFIG). */
import { serve } from '@hono/node-server';
import { createApp, VERSION } from './app.js';
import { loadConfig } from './config.js';
import { purgeOld } from './db.js';

const config = loadConfig();
const { app, ctx } = createApp({ config });

purgeOld(ctx.db, config.stats.retentionDays);
const purgeTimer = setInterval(() => purgeOld(ctx.db, config.stats.retentionDays), 24 * 3600_000);
purgeTimer.unref();

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`Browser-Harness-Gateway ${VERSION} läuft auf http://${info.address}:${info.port}`);
  console.log(`  Anmeldung: ${config.auth.mode === 'dev' ? 'Entwicklungsmodus (automatisch als „Entwickler“, Administrator)' : 'OIDC ' + config.auth.issuer}`);
  console.log(`  Modelle:   ${config.models.map((m) => m.id).join(', ')} (Standard: ${config.defaultModel})`);
  console.log(`  Öffentliche URL: ${config.publicUrl}`);
  if (config.auth.mode === 'dev') console.log('  Achtung: Der Entwicklungsmodus ist nur für lokale Tests gedacht.');
});

function shutdown() {
  console.log('Gateway wird beendet …');
  server.close(() => {
    ctx.db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
