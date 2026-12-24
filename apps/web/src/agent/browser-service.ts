/** Der Browser auf dem Server aus Sicht der Werkzeuge: alle Aufrufe gehen an das Gateway. */
import type { BrowserService } from '@bh/agent-core';
import type { BrowserCheck, GatewayClient } from '@bh/model-client';

export function browserService(gateway: GatewayClient): BrowserService {
  return {
    check: (req, signal) => gateway.browserAgent<BrowserCheck>('check', req, signal),
    open: (req, signal) => gateway.browserAgent('open', req, signal),
    read: (req, signal) => gateway.browserAgent('read', req, signal),
    act: (req, signal) => gateway.browserAgent('act', req, signal),
    write: (req, signal) => gateway.browserAgent('write', req, signal),
    fill: (req, signal) => gateway.browserAgent('fill', req, signal),
    collect: (req, signal) => gateway.browserAgent('collect', req, signal),
    download: (req, signal) => gateway.browserAgent('download', req, signal),
    upload: (req, signal) => gateway.browserAgent('upload', req, signal),
  };
}
