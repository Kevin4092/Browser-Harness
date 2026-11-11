/// <reference types="office-js" />
import { GatewayClient, GatewayError, type GatewayConfig } from '@bh/model-client';
import { createDemoHost, createOfficeHost, detectKind, hasOffice } from './office/detect.js';
import type { OfficeHost } from './office/host.js';

export type BootState =
  | { status: 'loading' }
  | { status: 'login' }
  | { status: 'offline'; message: string }
  | { status: 'ready'; config: GatewayConfig | null };

/** Wartet auf Office.js; im normalen Browser (oder ohne Netz) läuft es nach kurzer Zeit ohne weiter. */
export async function waitForOffice(timeoutMs = 3000): Promise<void> {
  if (typeof Office === 'undefined') return;
  await Promise.race([Office.onReady(), new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

export function createHost(): OfficeHost {
  const kind = detectKind();
  return kind ? createOfficeHost(kind) : createDemoHost();
}

export const gateway = new GatewayClient();

export async function checkGateway(): Promise<BootState> {
  try {
    const user = await gateway.me();
    if (!user) return { status: 'login' };
    return { status: 'ready', config: await gateway.config() };
  } catch (e) {
    if (e instanceof GatewayError && e.status === 401) return { status: 'login' };
    return { status: 'offline', message: (e as Error)?.message ?? 'Das Gateway ist nicht erreichbar.' };
  }
}

/**
 * Anmeldung über das Gateway (gleicher Ursprung, Cookie). In Office in einem Dialog,
 * sonst per Seitenwechsel. Löst auf, wenn der Dialog meldet, dass die Anmeldung fertig ist.
 */
export function startLogin(): Promise<boolean> {
  const url = new URL(gateway.loginUrl('/office/login-done.html'), location.origin).href;
  if (hasOffice() && Office.context.ui?.displayDialogAsync) {
    return new Promise((resolve) => {
      Office.context.ui.displayDialogAsync(url, { height: 60, width: 30, displayInIframe: false }, (res) => {
        if (res.status !== Office.AsyncResultStatus.Succeeded) {
          location.assign(gateway.loginUrl('/office/'));
          resolve(false);
          return;
        }
        const dialog = res.value;
        dialog.addEventHandler(Office.EventType.DialogMessageReceived, () => {
          dialog.close();
          resolve(true);
        });
        dialog.addEventHandler(Office.EventType.DialogEventReceived, () => resolve(false));
      });
    });
  }
  location.assign(gateway.loginUrl('/office/'));
  return Promise.resolve(false);
}
