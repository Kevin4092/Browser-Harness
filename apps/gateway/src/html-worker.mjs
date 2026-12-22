/** Wandelt eine Seite abseits des Hauptthreads um (siehe html-pool.ts). */
import { parentPort, workerData } from 'node:worker_threads';
import { htmlToMarkdown } from './html-markdown.mjs';

parentPort.postMessage(htmlToMarkdown(workerData.html, workerData.url));
