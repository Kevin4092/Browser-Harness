/// <reference types="office-js" />
import { textToHtml } from '../tools/common.js';
import type { MailApi, MailInfo } from './host.js';

function asPromise<T>(fn: (cb: (r: Office.AsyncResult<T>) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    fn((r) => (r.status === Office.AsyncResultStatus.Succeeded ? resolve(r.value) : reject(new Error(r.error?.message ?? 'Office-Fehler'))));
  });
}

const addr = (a?: { displayName?: string; emailAddress?: string } | null) => (a ? (a.displayName && a.emailAddress ? `${a.displayName} <${a.emailAddress}>` : (a.emailAddress ?? a.displayName ?? '')) : '');

/**
 * Outlook-Anbindung. Absichtlich ohne Senden: es gibt nur Lesen, Entwurfsfenster öffnen
 * (displayReplyForm) und Text in den Entwurf schreiben.
 */
export class OfficeOutlook implements MailApi {
  private get item(): any {
    const item = Office.context.mailbox?.item;
    if (!item) throw new Error('In Outlook ist keine E-Mail geöffnet.');
    return item;
  }

  mode(): 'read' | 'compose' {
    return typeof this.item.subject === 'string' ? 'read' : 'compose';
  }

  async read(): Promise<MailInfo> {
    const item = this.item;
    const body = await asPromise<string>((cb) => item.body.getAsync(Office.CoercionType.Text, cb));
    if (this.mode() === 'read') {
      return {
        subject: item.subject,
        from: addr(item.from),
        to: (item.to ?? []).map(addr),
        cc: (item.cc ?? []).map(addr),
        date: (item.dateTimeCreated as Date | undefined)?.toISOString?.() ?? '',
        body,
        attachments: (item.attachments ?? []).map((a: any) => ({ name: a.name, size: a.size, contentType: a.contentType })),
      };
    }
    const [subject, to, cc] = await Promise.all([
      asPromise<string>((cb) => item.subject.getAsync(cb)),
      asPromise<any[]>((cb) => item.to.getAsync(cb)),
      asPromise<any[]>((cb) => item.cc.getAsync(cb)),
    ]);
    return {
      subject,
      from: addr(Office.context.mailbox.userProfile as any) ,
      to: to.map(addr),
      cc: cc.map(addr),
      date: '',
      body,
      attachments: [],
    };
  }

  async displayReply(body: string, all: boolean): Promise<void> {
    const item = this.item;
    const html = textToHtml(body);
    if (all) item.displayReplyAllForm(html);
    else item.displayReplyForm(html);
  }

  async insertText(text: string, mode: 'cursor' | 'replace'): Promise<void> {
    const item = this.item;
    if (mode === 'replace') await asPromise<void>((cb) => item.body.setAsync(text, { coercionType: Office.CoercionType.Text }, cb));
    else await asPromise<void>((cb) => item.body.setSelectedDataAsync(text, { coercionType: Office.CoercionType.Text }, cb));
  }

  async setSubject(subject: string): Promise<void> {
    if (this.mode() !== 'compose') throw new Error('Der Betreff lässt sich nur beim Verfassen ändern.');
    await asPromise<void>((cb) => this.item.subject.setAsync(subject, cb));
  }
}
