/**
 * /v1/chat/completions: Proxy zum Modell-Upstream (oder zum Testmodell) mit Streaming-Durchleitung,
 * Prioritäts-Warteschlange, Kontingentprüfung und Verbrauchszählung. Gesprächsinhalte werden
 * weder gespeichert noch protokolliert.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { GatewayUser } from '@bh/model-client';
import type { ModelEntry } from './config.js';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { recordUsage, tokensUsedToday } from './db.js';
import { modelAllowed } from './plugins.js';
import { QueueFullError, QueueTimeoutError, type Lease, type Priority } from './queue.js';
import { renderJson, replyForRequest, streamChunks } from './testmodel.js';

const enc = new TextEncoder();
const sse = (data: unknown, event?: string) => enc.encode(`${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

type Exec =
  | { kind: 'error'; status: number; message: string; type: string; code?: string }
  | { kind: 'json'; json: unknown }
  | { kind: 'stream'; body: ReadableStream<Uint8Array> };

/** Reicht einen SSE-Strom unverändert durch und liest dabei nur das Usage-Feld mit. */
function meterStream(src: ReadableStream<Uint8Array>, onEnd: (usage: Usage | undefined, completionChars: number) => Promise<void>): ReadableStream<Uint8Array> {
  const reader = src.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let usage: Usage | undefined;
  let chars = 0;
  let ended: Promise<void> | undefined;
  // Erst zählen, dann den Strom schließen: Wer das Ende sieht, sieht auch den Verbrauch
  const finish = () => (ended ??= onEnd(usage, chars).catch((e) => console.error('Abschluss einer Anfrage fehlgeschlagen:', (e as Error).message)));
  const scan = (text: string) => {
    buf += text;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const j = JSON.parse(data);
        if (j.usage) usage = j.usage;
        const d = j.choices?.[0]?.delta;
        if (d) {
          chars += (d.content?.length ?? 0) + (d.reasoning_content?.length ?? 0);
          for (const tc of d.tool_calls ?? []) chars += (tc.function?.name?.length ?? 0) + (tc.function?.arguments?.length ?? 0);
        }
      } catch {
        /* unvollständige oder fremde Zeile */
      }
    }
  };
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          await finish();
          ctrl.close();
          return;
        }
        scan(dec.decode(value, { stream: true }));
        ctrl.enqueue(value);
      } catch (e) {
        await finish();
        ctrl.error(e);
      }
    },
    cancel(reason) {
      void finish();
      return reader.cancel(reason);
    },
  });
}

export function chatRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const cfg = ctx.config;
  const byId = new Map(cfg.models.map((m) => [m.id, m]));

  r.get('/models', (c) =>
    c.json({
      object: 'list',
      data: cfg.models.filter((m) => modelAllowed(m, c.get('user'))).map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'gateway', label: m.label })),
    }),
  );

  async function countUsage(model: ModelEntry, user: GatewayUser, body: any, usage: Usage | undefined, completionChars: number, outcome: string) {
    const promptChars = JSON.stringify(body.messages ?? '').length;
    const prompt = usage?.prompt_tokens ?? Math.ceil(promptChars / (model.profile.charsPerToken ?? 3.5));
    const completion = usage?.completion_tokens ?? Math.ceil(completionChars / (model.profile.charsPerToken ?? 3.5));
    try {
      await recordUsage(ctx.db, { userId: user.id, department: user.department ?? '', model: model.id, promptTokens: prompt, completionTokens: completion });
    } catch (e) {
      console.error('Verbrauch konnte nicht gespeichert werden:', (e as Error).message);
    }
    ctx.metrics.inc('bh_chat_requests_total', 'Chat-Anfragen nach Modell und Ausgang', { model: model.id, outcome });
    ctx.metrics.inc('bh_chat_tokens_total', 'Verbrauchte Token', { model: model.id, type: 'prompt' }, prompt);
    ctx.metrics.inc('bh_chat_tokens_total', 'Verbrauchte Token', { model: model.id, type: 'completion' }, completion);
  }

  const overQuota = async (user: GatewayUser): Promise<boolean> => {
    const limit = cfg.quotas.tokensPerDayPerUser;
    if (limit <= 0 || user.roles.includes('service') || (await tokensUsedToday(ctx.db, user.id)) < limit) return false;
    ctx.metrics.inc('bh_quota_rejections_total', 'Wegen Tageskontingent abgelehnte Anfragen');
    return true;
  };
  const QUOTA_MESSAGE = 'Das Tageskontingent ist aufgebraucht. Morgen steht wieder neues Kontingent zur Verfügung.';

  /** Führt die Anfrage aus. Gibt den Platz in der Warteschlange spätestens am Ende des Stroms wieder frei. */
  async function execute(model: ModelEntry, body: any, user: GatewayUser, lease: Lease, signal: AbortSignal, wantStream: boolean): Promise<Exec> {
    ctx.metrics.observe('bh_chat_queue_wait_seconds', 'Wartezeit in der Warteschlange', lease.waitedMs / 1000);
    const fail = (status: number, message: string, type = 'upstream_error', code?: string): Exec => {
      lease.release();
      ctx.metrics.inc('bh_chat_requests_total', 'Chat-Anfragen nach Modell und Ausgang', { model: model.id, outcome: `error_${status}` });
      return { kind: 'error', status, message, type, code };
    };

    // Während des Wartens kann das Kontingent durch frühere Anfragen aufgebraucht worden sein
    let erschoepft: boolean;
    try {
      erschoepft = await overQuota(user);
    } catch (e) {
      lease.release();
      throw e;
    }
    if (erschoepft) {
      lease.release();
      return { kind: 'error', status: 403, message: QUOTA_MESSAGE, type: 'quota_exceeded', code: 'quota_exceeded' };
    }

    // --- Testmodell
    if (model.isTest) {
      const reply = replyForRequest(body);
      const o = {
        model: model.id,
        promptChars: JSON.stringify(body.messages ?? '').length + JSON.stringify(body.tools ?? '').length,
        chunkDelayMs: cfg.testModel.chunkDelayMs,
        signal,
      };
      if (!wantStream) {
        const json = renderJson(reply, o) as { usage: Usage };
        await countUsage(model, user, body, json.usage, 0, 'ok');
        lease.release();
        return { kind: 'json', json };
      }
      const gen = streamChunks(reply, o);
      const src = new ReadableStream<Uint8Array>({
        async pull(ctrl) {
          const n = await gen.next();
          if (n.done) {
            ctrl.enqueue(sse('[DONE]'));
            ctrl.close();
          } else ctrl.enqueue(sse(n.value));
        },
        async cancel() {
          await gen.return(undefined);
        },
      });
      return {
        kind: 'stream',
        body: meterStream(src, async (usage, chars) => {
          await countUsage(model, user, body, usage, chars, signal.aborted ? 'aborted' : 'ok');
          lease.release();
        }),
      };
    }

    // --- Echter Upstream
    const upstreamBody: Record<string, unknown> = { ...body, model: model.upstreamModel };
    if (wantStream) upstreamBody.stream_options = { ...(body.stream_options ?? {}), include_usage: true };
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), cfg.upstreamTimeoutMs);
    const up = AbortSignal.any([signal, timeout.signal]);
    let res: Response;
    try {
      // Modelle aus Plugins führen die Anfrage selbst aus
      res = model.send ? await model.send({ body: upstreamBody, user, signal: up }) : await ctx.fetch(`${model.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: wantStream ? 'text/event-stream' : 'application/json',
          ...(model.apiKey ? { Authorization: `Bearer ${model.apiKey}` } : {}),
          ...model.headers,
        },
        body: JSON.stringify(upstreamBody),
        signal: up,
      });
    } catch (e) {
      clearTimeout(timer);
      if (signal.aborted) return fail(499, 'Abgebrochen', 'aborted');
      return fail(502, timeout.signal.aborted ? 'Der Modellserver antwortet nicht rechtzeitig.' : 'Der Modellserver ist nicht erreichbar.', 'upstream_unreachable');
    }
    clearTimeout(timer);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = text.slice(0, 500);
      try {
        msg = JSON.parse(text)?.error?.message ?? msg;
      } catch {
        /* Klartext */
      }
      return fail(res.status, `Modellserver: ${msg || res.statusText}`);
    }
    if (!wantStream || !res.body) {
      const json: any = await res.json().catch(() => null);
      if (!json) return fail(502, 'Ungültige Antwort des Modellservers.');
      await countUsage(model, user, body, json.usage, JSON.stringify(json.choices ?? '').length, 'ok');
      lease.release();
      return { kind: 'json', json };
    }
    return {
      kind: 'stream',
      body: meterStream(res.body, async (usage, chars) => {
        await countUsage(model, user, body, usage, chars, signal.aborted ? 'aborted' : 'ok');
        lease.release();
      }),
    };
  }

  r.post('/chat/completions', bodyLimit({ maxSize: cfg.limits.chatBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.', 'invalid_request_error'), 413) }), async (c) => {
    const user = c.get('user');
    if (!user) return c.json(errorBody('Nicht angemeldet.', 'authentication_error'), 401);
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody('Der Anfragetext ist kein gültiges JSON.', 'invalid_request_error'), 400);
    }
    if (!body || !Array.isArray(body.messages)) return c.json(errorBody('"messages" fehlt.', 'invalid_request_error'), 400);

    const requested = typeof body.model === 'string' && body.model ? body.model : cfg.defaultModel;
    const model = byId.get(requested);
    if (!model || !modelAllowed(model, user)) return c.json(errorBody(`Das Modell „${requested}“ ist nicht konfiguriert.`, 'invalid_request_error', 'model_not_found'), 404);

    const priority: Priority = c.req.header('x-bh-priority') === 'background' ? 'background' : 'interactive';
    const wantStream = body.stream === true;

    if (await overQuota(user)) return c.json(errorBody(QUOTA_MESSAGE, 'quota_exceeded', 'quota_exceeded'), 403);

    const toResponse = (e: Exec): Response => {
      if (e.kind === 'error') return c.json(errorBody(e.message, e.type, e.code), e.status as 400);
      if (e.kind === 'json') return c.json(e.json as object);
      return new Response(e.body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' } });
    };

    // Sofort dran?
    const now = ctx.limiter.tryAcquire(user.id, priority);
    if (now) return toResponse(await execute(model, body, user, now, c.req.raw.signal, wantStream));

    // Warten: bei Streaming sofort den SSE-Kopf senden und die Position melden.
    if (!wantStream) {
      try {
        const lease = await ctx.limiter.acquire(user.id, priority, { signal: c.req.raw.signal });
        return toResponse(await execute(model, body, user, lease, c.req.raw.signal, false));
      } catch (e) {
        return queueError(c, e);
      }
    }
    const own = new AbortController();
    const signal = AbortSignal.any([c.req.raw.signal, own.signal]);
    const stream = new ReadableStream<Uint8Array>({
      async start(ctrl) {
        const safe = (chunk: Uint8Array) => {
          try {
            ctrl.enqueue(chunk);
          } catch {
            /* Client weg */
          }
        };
        try {
          let lease: Lease;
          try {
            lease = await ctx.limiter.acquire(user.id, priority, { signal, onPosition: (n) => safe(sse({ queue_position: n }, 'queue')) });
          } catch (e) {
            if (!signal.aborted) safe(sse({ error: { message: (e as Error).message, type: 'queue_error' } }));
            safe(sse('[DONE]'));
            ctrl.close();
            return;
          }
          const out = await execute(model, body, user, lease, signal, true);
          if (out.kind === 'error') {
            safe(sse({ error: { message: out.message, type: out.type } }));
            safe(sse('[DONE]'));
            ctrl.close();
            return;
          }
          if (out.kind === 'json') {
            safe(sse(out.json));
            safe(sse('[DONE]'));
            ctrl.close();
            return;
          }
          const reader = out.body.getReader();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            safe(value);
          }
          ctrl.close();
        } catch {
          try {
            ctrl.close();
          } catch {
            /* schon zu */
          }
        }
      },
      cancel() {
        own.abort();
      },
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' } });
  });

  return r;
}

function queueError(c: any, e: unknown) {
  if (e instanceof QueueFullError) return c.json(errorBody(e.message, 'queue_full'), 429, { 'Retry-After': '5' });
  if (e instanceof QueueTimeoutError) return c.json(errorBody(e.message, 'queue_timeout'), 503);
  return c.json(errorBody('Abgebrochen', 'aborted'), 499);
}
