/** Startet das Gateway: npx tsx apps/gateway/src/main.ts (Konfiguration über BH_CONFIG). */
import { serve } from '@hono/node-server';
import { createApp, VERSION } from './app.js';
import { loadConfig } from './config.js';
import { purgeOld } from './db.js';
import { purgeFeedbackCases } from './feedback.js';
import { loadPlugins } from './plugins.js';
import { installProcessGuards } from './process-guards.js';

const config = loadConfig();
const { app, ctx, close } = createApp({ config, plugins: await loadPlugins(config) });

function purge() {
  purgeOld(ctx.db, config.stats.retentionDays);
  // eingereichte Rückmeldungsfälle verfallen eigenständig (Vorgabe 180 Tage)
  purgeFeedbackCases(ctx.db, config.feedback.caseRetentionDays);
}
purge();
const purgeTimer = setInterval(purge, 24 * 3600_000);
purgeTimer.unref();

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`Browser-Harness-Gateway ${VERSION} läuft auf http://${info.address}:${info.port}`);
  console.log(`  Anmeldung: ${config.auth.mode === 'dev' ? 'Entwicklungsmodus (automatisch als „Entwickler“, Administrator)' : config.auth.providers.map((p) => `${p.label} (${p.type}${p.issuer ? ', ' + p.issuer : ''})`).join(', ')}`);
  console.log(`  Modelle:   ${ctx.config.models.map((m) => m.id).join(', ')} (Standard: ${config.defaultModel})`);
  console.log(`  Öffentliche URL: ${config.publicUrl}`);
  if (config.auth.mode === 'dev') console.log('  Achtung: Der Entwicklungsmodus ist nur für lokale Tests gedacht.');
});

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log('Gateway wird beendet …');
  server.close(() => {
    ctx.db.close();
    void closed.finally(() => process.exit(code));
  });
  // Browser-Sitzungen beenden; deren Streams halten den Server sonst offen
  const closed = close();
  setTimeout(() => process.exit(code), 5000).unref();
}
process.on('SIGTERM', () => shutdown());
process.on('SIGINT', () => shutdown());
installProcessGuards(process, () => shutdown(1));
