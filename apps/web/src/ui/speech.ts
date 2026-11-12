/**
 * Vorlesen und Spracheingabe.
 * Vorlesen: über das Gateway (features.tts), sonst nur mit lokalen deutschen Browserstimmen
 * (localService === true). Cloud-Stimmen des Browsers schicken Text nach außen und sind daher tabu.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { app } from '../state/app';
import { useStore } from '../state/store';

/** Markdown, Code und Zitate für das Vorlesen entfernen */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' (Codeblock ausgelassen) ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\$\$[\s\S]*?\$\$/g, ' (Formel) ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function localGermanVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  return voices.find((v) => v.localService && /^de\b/i.test(v.lang)) ?? null;
}

function useBrowserVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => (typeof speechSynthesis !== 'undefined' ? speechSynthesis.getVoices() : []));
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const update = () => setVoices(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', update);
    update();
    return () => speechSynthesis.removeEventListener('voiceschanged', update);
  }, []);
  return voices;
}

/** 'server' (Gateway), 'local' (lokale Browserstimme) oder null (Vorlesen ausblenden) */
export function useSpeechMode(): 'server' | 'local' | null {
  const voices = useBrowserVoices();
  const tts = useStore(app.store, (s) => !!(s.config?.features as { tts?: boolean } | undefined)?.tts);
  if (tts) return 'server';
  return localGermanVoice(voices) ? 'local' : null;
}

// ───────────── Wiedergabe (eine zur Zeit) ─────────────

let speakingId: string | null = null;
const listeners = new Set<() => void>();
let stopCurrent: (() => void) | null = null;

function setSpeaking(id: string | null) {
  speakingId = id;
  for (const l of listeners) l();
}

export function useSpeakingId(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => speakingId,
  );
}

export function stopSpeaking(): void {
  stopCurrent?.();
  stopCurrent = null;
  setSpeaking(null);
}

export async function speak(id: string, text: string, mode: 'server' | 'local'): Promise<void> {
  stopSpeaking();
  const clean = cleanForSpeech(text).slice(0, 4000);
  if (!clean) return;
  setSpeaking(id);
  if (mode === 'local') {
    const voice = localGermanVoice(speechSynthesis.getVoices());
    if (!voice) {
      setSpeaking(null);
      return;
    }
    const u = new SpeechSynthesisUtterance(clean);
    u.voice = voice;
    u.lang = voice.lang;
    u.onend = () => speakingId === id && setSpeaking(null);
    u.onerror = () => speakingId === id && setSpeaking(null);
    stopCurrent = () => speechSynthesis.cancel();
    speechSynthesis.speak(u);
    return;
  }
  const ctl = new AbortController();
  let ctx: AudioContext | null = null;
  stopCurrent = () => {
    ctl.abort();
    void ctx?.close();
  };
  try {
    const r = await app.gateway.speech(clean, { signal: ctl.signal });
    const bin = atob(r.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    // Web Audio statt <audio>: data:/blob:-Medien wären durch die CSP gesperrt
    ctx = new AudioContext();
    const buf = await ctx.decodeAudioData(bytes.buffer);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.onended = () => {
      if (speakingId === id) setSpeaking(null);
      void ctx?.close();
    };
    src.start();
  } catch (e) {
    if (!ctl.signal.aborted) app.toast(`Vorlesen ist nicht möglich: ${(e as Error).message}`, 'warning');
    if (speakingId === id) setSpeaking(null);
  }
}

// ───────────── Aufnahme ─────────────

export interface Recording {
  stop(): Promise<{ data: string; mimeType: string } | null>;
  cancel(): void;
  /** Pegel 0…1 */
  level(): number;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Startet eine Mikrofonaufnahme. Wirft bei fehlender Erlaubnis einen verständlichen Fehler. */
export async function startRecording(): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('Dieser Browser kann keine Sprache aufnehmen.');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new Error('Der Zugriff auf das Mikrofon ist nicht erlaubt. Du kannst ihn in den Website-Einstellungen des Browsers freigeben.');
    if (name === 'NotFoundError') throw new Error('Es wurde kein Mikrofon gefunden.');
    throw new Error(`Das Mikrofon lässt sich nicht öffnen: ${(e as Error).message}`);
  }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const ac = new AudioContext();
  const analyser = ac.createAnalyser();
  analyser.fftSize = 512;
  ac.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  rec.start(250);
  const cleanup = () => {
    for (const t of stream.getTracks()) t.stop();
    void ac.close();
  };
  return {
    level() {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += ((v - 128) / 128) ** 2;
      return Math.min(1, Math.sqrt(sum / samples.length) * 4);
    },
    cancel() {
      rec.onstop = null;
      if (rec.state !== 'inactive') rec.stop();
      cleanup();
    },
    stop() {
      return new Promise((resolve) => {
        rec.onstop = async () => {
          cleanup();
          if (!chunks.length) return resolve(null);
          const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
          resolve({ data: toBase64(await blob.arrayBuffer()), mimeType: blob.type.split(';')[0] || 'audio/webm' });
        };
        if (rec.state !== 'inactive') rec.stop();
        else rec.onstop?.(new Event('stop'));
      });
    },
  };
}
