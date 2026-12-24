import { app } from '../state/app';

/** Anfragen an /api/admin/… mit den Fehlermeldungen des Gateways */
export async function adminApi<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'include',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...app.gateway.authHeaders() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 403) throw new Error('Dafür sind Administratorrechte nötig.');
    if (res.status === 404) throw new Error('Diese Verwaltungsfunktion gibt es auf dem Server noch nicht.');
    throw new Error(data?.error?.message ?? data?.error ?? `Fehler ${res.status}`);
  }
  return data as T;
}
