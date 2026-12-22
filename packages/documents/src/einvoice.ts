/**
 * E-Rechnungen lesen und prüfen: XRechnung (UBL und CII) und ZUGFeRD/Factur-X (CII, meist im PDF eingebettet).
 *
 * Geprüft werden Summen (Regeln BR-CO-10 bis BR-CO-17 der EN 16931), Pflichtangaben nach § 14 UStG und die IBAN.
 * Das ersetzt keine vollständige Prüfung mit dem KoSIT-Validator.
 */
import type { EInvoice, InvoiceParty } from '@bh/agent-core';
import { decodeText } from '@bh/fs';
import { childEls, type El, parse } from './edit-office.js';
import { isPdfMagic } from './detect.js';
import { pdfInvoiceXml } from './pdf.js';

const TYPES: Record<string, string> = { '326': 'Teilrechnung', '380': 'Rechnung', '381': 'Gutschrift', '384': 'Korrekturrechnung', '389': 'Gutschrift im Abrechnungsverfahren', '875': 'Abschlagsrechnung', '876': 'Teilschlussrechnung', '877': 'Schlussrechnung' };

/** Alle Elemente zu einem Pfad aus lokalen Namen, z. B. "Party/PostalAddress/CityName" */
function all(el: El | undefined, path: string): El[] {
  let cur = el ? [el] : [];
  for (const name of path.split('/')) cur = cur.flatMap((e) => childEls(e).filter((c) => c.localName === name));
  return cur;
}
const one = (el: El | undefined, path: string): El | undefined => all(el, path)[0];
const str = (el: El | undefined, path: string): string | undefined => one(el, path)?.textContent?.trim() || undefined;
const num = (el: El | undefined, path: string): number | undefined => {
  const s = str(el, path);
  return s !== undefined && /^[-+]?\d*\.?\d+$/.test(s) ? Number(s) : undefined;
};
/** CII schreibt 20261224, UBL 2026-12-24 */
const date = (s: string | undefined): string | undefined => {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
};
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(', ');
const span = (a?: string, b?: string) => (a && b && a !== b ? `${a} bis ${b}` : (b ?? a));

function profileName(id: string | undefined): string {
  const s = (id ?? '').toLowerCase();
  if (s.includes('xrechnung') || s.includes('xeinkauf')) return 'XRechnung';
  if (s.includes('peppol')) return 'Peppol BIS Billing';
  if (s.includes('minimum')) return 'ZUGFeRD/Factur-X MINIMUM';
  if (s.includes('basicwl')) return 'ZUGFeRD/Factur-X BASIC WL';
  if (s.includes('extended')) return 'ZUGFeRD/Factur-X EXTENDED';
  if (s.includes('basic')) return 'ZUGFeRD/Factur-X BASIC';
  return 'EN 16931';
}

type Parsed = Omit<EInvoice, 'problems'> & { lineAdjust: number[]; rounding?: number };

function readCii(root: El): Parsed {
  const doc = one(root, 'ExchangedDocument');
  const t = one(root, 'SupplyChainTradeTransaction');
  const agree = one(t, 'ApplicableHeaderTradeAgreement');
  const settle = one(t, 'ApplicableHeaderTradeSettlement');
  const sum = one(settle, 'SpecifiedTradeSettlementHeaderMonetarySummation');
  const currency = str(settle, 'InvoiceCurrencyCode') ?? 'EUR';
  const party = (el: El | undefined): InvoiceParty => {
    const adr = one(el, 'PostalTradeAddress');
    const tax = (scheme: string) => all(el, 'SpecifiedTaxRegistration/ID').find((i) => i.getAttribute('schemeID') === scheme)?.textContent?.trim() || undefined;
    return { name: str(el, 'Name') ?? '', address: join(str(adr, 'LineOne'), [str(adr, 'PostcodeCode'), str(adr, 'CityName')].filter(Boolean).join(' '), str(adr, 'CountryID')), vatId: tax('VA'), taxNumber: tax('FC') };
  };
  const items = all(t, 'IncludedSupplyChainTradeLineItem');
  const taxTotals = all(sum, 'TaxTotalAmount');
  const tax = taxTotals.find((x) => x.getAttribute('currencyID') === currency) ?? taxTotals[0];
  const means = all(settle, 'SpecifiedTradeSettlementPaymentMeans');
  const adjust = (l: El) =>
    all(l, 'SpecifiedLineTradeSettlement/SpecifiedTradeAllowanceCharge').reduce((n, a) => n + (str(a, 'ChargeIndicator/Indicator') === 'true' ? 1 : -1) * (num(a, 'ActualAmount') ?? 0), 0);
  return {
    format: `${profileName(str(root, 'ExchangedDocumentContext/GuidelineSpecifiedDocumentContextParameter/ID'))} (CII)`,
    kind: TYPES[str(doc, 'TypeCode') ?? ''] ?? `Belegart ${str(doc, 'TypeCode') ?? 'unbekannt'}`,
    number: str(doc, 'ID') ?? '',
    issueDate: date(str(doc, 'IssueDateTime/DateTimeString')),
    dueDate: date(str(settle, 'SpecifiedTradePaymentTerms/DueDateDateTime/DateTimeString')),
    deliveryDate: date(str(t, 'ApplicableHeaderTradeDelivery/ActualDeliverySupplyChainEvent/OccurrenceDateTime/DateTimeString')) ?? span(date(str(settle, 'BillingSpecifiedPeriod/StartDateTime/DateTimeString')), date(str(settle, 'BillingSpecifiedPeriod/EndDateTime/DateTimeString'))),
    currency,
    seller: party(one(agree, 'SellerTradeParty')),
    buyer: party(one(agree, 'BuyerTradeParty')),
    buyerReference: str(agree, 'BuyerReference'),
    orderReference: str(agree, 'BuyerOrderReferencedDocument/IssuerAssignedID'),
    lines: items.map((l) => {
      const price = one(l, 'SpecifiedLineTradeAgreement/NetPriceProductTradePrice');
      const amount = num(price, 'ChargeAmount');
      return {
        id: str(l, 'AssociatedDocumentLineDocument/LineID') ?? '',
        name: str(l, 'SpecifiedTradeProduct/Name') ?? '',
        description: str(l, 'SpecifiedTradeProduct/Description'),
        quantity: num(l, 'SpecifiedLineTradeDelivery/BilledQuantity'),
        unit: one(l, 'SpecifiedLineTradeDelivery/BilledQuantity')?.getAttribute('unitCode') || undefined,
        unitPrice: amount === undefined ? undefined : amount / (num(price, 'BasisQuantity') || 1),
        net: num(l, 'SpecifiedLineTradeSettlement/SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount'),
        taxRate: num(l, 'SpecifiedLineTradeSettlement/ApplicableTradeTax/RateApplicablePercent'),
      };
    }),
    lineAdjust: items.map(adjust),
    taxes: all(settle, 'ApplicableTradeTax').map((x) => ({ category: str(x, 'CategoryCode') ?? '', rate: num(x, 'RateApplicablePercent'), basis: num(x, 'BasisAmount'), amount: num(x, 'CalculatedAmount'), reason: str(x, 'ExemptionReason') })),
    totals: {
      lines: num(sum, 'LineTotalAmount'), allowances: num(sum, 'AllowanceTotalAmount'), charges: num(sum, 'ChargeTotalAmount'), net: num(sum, 'TaxBasisTotalAmount'),
      tax: tax ? Number(tax.textContent) : undefined, gross: num(sum, 'GrandTotalAmount'), prepaid: num(sum, 'TotalPrepaidAmount'), due: num(sum, 'DuePayableAmount'),
    },
    rounding: num(sum, 'RoundingAmount'),
    payment: {
      iban: means.map((m) => str(m, 'PayeePartyCreditorFinancialAccount/IBANID')).find(Boolean),
      bic: means.map((m) => str(m, 'PayeeSpecifiedCreditorFinancialInstitution/BICID')).find(Boolean),
      reference: str(settle, 'PaymentReference'),
      terms: str(settle, 'SpecifiedTradePaymentTerms/Description'),
    },
    notes: all(doc, 'IncludedNote/Content').map((n) => n.textContent?.trim() ?? '').filter(Boolean),
  };
}

function readUbl(root: El): Parsed {
  const credit = root.localName === 'CreditNote';
  const sum = one(root, 'LegalMonetaryTotal');
  const currency = str(root, 'DocumentCurrencyCode') ?? 'EUR';
  const party = (el: El | undefined): InvoiceParty => {
    const adr = one(el, 'PostalAddress');
    const schemes = all(el, 'PartyTaxScheme');
    const vat = schemes.find((s) => str(s, 'TaxScheme/ID') === 'VAT');
    const other = schemes.find((s) => s !== vat);
    return {
      name: str(el, 'PartyLegalEntity/RegistrationName') ?? str(el, 'PartyName/Name') ?? '',
      address: join(str(adr, 'StreetName'), [str(adr, 'PostalZone'), str(adr, 'CityName')].filter(Boolean).join(' '), str(adr, 'Country/IdentificationCode')),
      vatId: str(vat, 'CompanyID'),
      taxNumber: str(other, 'CompanyID'),
    };
  };
  const items = all(root, credit ? 'CreditNoteLine' : 'InvoiceLine');
  const qty = credit ? 'CreditedQuantity' : 'InvoicedQuantity';
  const totals = all(root, 'TaxTotal');
  const tax = totals.find((x) => one(x, 'TaxAmount')?.getAttribute('currencyID') === currency) ?? totals[0];
  const code = str(root, credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode') ?? '';
  const means = all(root, 'PaymentMeans');
  return {
    format: `${profileName(str(root, 'CustomizationID'))} (UBL)`,
    kind: TYPES[code] ?? (credit ? 'Gutschrift' : `Belegart ${code || 'unbekannt'}`),
    number: str(root, 'ID') ?? '',
    issueDate: date(str(root, 'IssueDate')),
    dueDate: date(str(root, 'DueDate') ?? means.map((m) => str(m, 'PaymentDueDate')).find(Boolean)),
    deliveryDate: date(str(root, 'Delivery/ActualDeliveryDate')) ?? span(date(str(root, 'InvoicePeriod/StartDate')), date(str(root, 'InvoicePeriod/EndDate'))),
    currency,
    seller: party(one(root, 'AccountingSupplierParty/Party')),
    buyer: party(one(root, 'AccountingCustomerParty/Party')),
    buyerReference: str(root, 'BuyerReference'),
    orderReference: str(root, 'OrderReference/ID'),
    lines: items.map((l) => {
      const amount = num(l, 'Price/PriceAmount');
      return {
        id: str(l, 'ID') ?? '',
        name: str(l, 'Item/Name') ?? '',
        description: str(l, 'Item/Description'),
        quantity: num(l, qty),
        unit: one(l, qty)?.getAttribute('unitCode') || undefined,
        unitPrice: amount === undefined ? undefined : amount / (num(l, 'Price/BaseQuantity') || 1),
        net: num(l, 'LineExtensionAmount'),
        taxRate: num(l, 'Item/ClassifiedTaxCategory/Percent'),
      };
    }),
    lineAdjust: items.map((l) => all(l, 'AllowanceCharge').reduce((n, a) => n + (str(a, 'ChargeIndicator') === 'true' ? 1 : -1) * (num(a, 'Amount') ?? 0), 0)),
    taxes: all(tax, 'TaxSubtotal').map((x) => ({ category: str(x, 'TaxCategory/ID') ?? '', rate: num(x, 'TaxCategory/Percent'), basis: num(x, 'TaxableAmount'), amount: num(x, 'TaxAmount'), reason: str(x, 'TaxCategory/TaxExemptionReason') })),
    totals: {
      lines: num(sum, 'LineExtensionAmount'), allowances: num(sum, 'AllowanceTotalAmount'), charges: num(sum, 'ChargeTotalAmount'), net: num(sum, 'TaxExclusiveAmount'),
      tax: num(tax, 'TaxAmount'), gross: num(sum, 'TaxInclusiveAmount'), prepaid: num(sum, 'PrepaidAmount'), due: num(sum, 'PayableAmount'),
    },
    rounding: num(sum, 'PayableRoundingAmount'),
    payment: {
      iban: means.map((m) => str(m, 'PayeeFinancialAccount/ID')).find(Boolean),
      bic: means.map((m) => str(m, 'PayeeFinancialAccount/FinancialInstitutionBranch/ID')).find(Boolean),
      reference: means.map((m) => str(m, 'PaymentID')).find(Boolean),
      terms: str(root, 'PaymentTerms/Note'),
    },
    notes: all(root, 'Note').map((n) => n.textContent?.trim() ?? '').filter(Boolean),
  };
}

export function ibanValid(iban: string): boolean {
  const s = iban.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s) || (s.startsWith('DE') && s.length !== 22)) return false;
  let rest = 0;
  for (const ch of s.slice(4) + s.slice(0, 4)) for (const d of /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55)) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}

const euro = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function check(inv: Parsed): EInvoice['problems'] {
  const out: EInvoice['problems'] = [];
  const error = (text: string) => out.push({ level: 'fehler', text });
  const hint = (text: string) => out.push({ level: 'hinweis', text });
  const cents = (n: number) => Math.round(n * 100);
  const same = (what: string, is: number | undefined, should: number, tolerance = 0) => {
    if (is === undefined) error(`${what} fehlt.`);
    else if (Math.abs(cents(is) - cents(should)) > tolerance) error(`${what} stimmt nicht: angegeben ${euro(is)}, berechnet ${euro(should)}.`);
  };
  const t = inv.totals;
  const noLines = /MINIMUM|BASIC WL/.test(inv.format);

  if (!inv.number) error('Rechnungsnummer fehlt.');
  if (!inv.issueDate) error('Rechnungsdatum fehlt.');
  if (!inv.seller.name || !inv.seller.address) error('Name oder Anschrift des Verkäufers fehlt.');
  if (!inv.buyer.name || !inv.buyer.address) error('Name oder Anschrift des Käufers fehlt.');
  if (!inv.seller.vatId && !inv.seller.taxNumber) error('Steuernummer und USt-IdNr. des Verkäufers fehlen.');
  if (!inv.deliveryDate) hint('Kein eigenes Feld für Leistungsdatum oder -zeitraum. Prüfe, ob es im Text der Rechnung steht.');
  if (noLines) hint('Dieses Profil enthält keine Positionen und gilt in Deutschland nicht als vollwertige E-Rechnung.');
  else if (!inv.lines.length) error('Die Rechnung enthält keine Positionen.');
  if (inv.format.startsWith('XRechnung') && !inv.buyerReference) error('Leitweg-ID bzw. Käuferreferenz fehlt (bei XRechnung Pflicht).');

  if (inv.lines.length) {
    same('Summe der Positionen', t.lines, inv.lines.reduce((n, l) => n + (l.net ?? 0), 0));
    inv.lines.forEach((l, i) => {
      if (l.net === undefined || l.quantity === undefined || l.unitPrice === undefined) error(`Position ${l.id || i + 1}: Menge, Preis oder Betrag fehlt.`);
      else same(`Position ${l.id || i + 1}: Betrag`, l.net, l.quantity * l.unitPrice + inv.lineAdjust[i]!, 1);
    });
  }
  if (t.lines !== undefined) same('Nettobetrag', t.net, t.lines - (t.allowances ?? 0) + (t.charges ?? 0));
  if (inv.taxes.length) same('Steuerbetrag', t.tax ?? 0, inv.taxes.reduce((n, x) => n + (x.amount ?? 0), 0));
  else if (!noLines) error('Aufschlüsselung der Umsatzsteuer fehlt.');
  for (const x of inv.taxes) {
    if (x.basis !== undefined && x.rate !== undefined) same(`Umsatzsteuer ${x.rate} %`, x.amount, (x.basis * x.rate) / 100, 1);
    if (x.category !== 'S' && x.category !== 'Z' && !x.rate && !x.reason) hint('Steuerfreier Betrag ohne Angabe des Grundes (z. B. Reverse Charge, Kleinunternehmer).');
  }
  if (t.net !== undefined) same('Bruttobetrag', t.gross, t.net + (t.tax ?? 0));
  if (t.gross !== undefined) same('Zahlbetrag', t.due, t.gross - (t.prepaid ?? 0) + (inv.rounding ?? 0));
  if (inv.payment.iban && !ibanValid(inv.payment.iban)) error(`Die IBAN ${inv.payment.iban} ist ungültig (Prüfziffer).`);
  if (inv.dueDate && inv.issueDate && inv.dueDate < inv.issueDate) hint('Das Fälligkeitsdatum liegt vor dem Rechnungsdatum.');
  return out;
}

/** Steht der Wert so auf der sichtbaren Rechnung? Schreibweisen 1.234,50 / 1234,50 / 1,234.50 */
function visible(text: string, value: number): boolean {
  const [whole, dec] = Math.abs(value).toFixed(2).split('.') as [string, string];
  const group = (sep: string) => whole.replace(/\B(?=(\d{3})+$)/g, sep);
  const flat = text.replace(/\s/g, '');
  return [`${whole},${dec}`, `${group('.')},${dec}`, `${whole}.${dec}`, `${group(',')}.${dec}`].some((s) => flat.includes(s));
}

export async function readInvoice(bytes: Uint8Array, path: string, pdfText: () => Promise<string>): Promise<EInvoice> {
  const pdf = isPdfMagic(bytes);
  const data = pdf ? await pdfInvoiceXml(bytes) : bytes;
  if (!data) throw new Error('Das PDF enthält keine E-Rechnung (keine eingebetteten Rechnungsdaten). Lies es mit Read.');
  const xml = decodeText(data);
  if (/<!DOCTYPE/i.test(xml)) throw new Error('Die XML-Datei enthält eine DOCTYPE-Angabe und wird aus Sicherheitsgründen nicht gelesen.');
  if (!pdf && !/^\s*</.test(xml)) throw new Error(`„${path}“ ist keine E-Rechnung (erwartet: XML oder PDF mit eingebetteten Rechnungsdaten).`);
  const root = parse(xml).documentElement as unknown as El;
  let inv: Parsed;
  if (root.localName === 'CrossIndustryInvoice') inv = readCii(root);
  else if ((root.localName === 'Invoice' || root.localName === 'CreditNote') && /oasis:names:specification:ubl/.test(root.namespaceURI ?? '')) inv = readUbl(root);
  else if (root.localName === 'CrossIndustryDocument') throw new Error('Das ist eine Rechnung im veralteten Format ZUGFeRD 1.0. Unterstützt werden ZUGFeRD ab 2.0, Factur-X und XRechnung.');
  else throw new Error(`„${path}“ ist keine E-Rechnung (gefunden: <${root.localName}>).`);

  const problems = check(inv);
  if (pdf) {
    const text = await pdfText().catch(() => '');
    if (text.replace(/---[^\n]*---/g, '').trim().length > 50) {
      const differs = [
        inv.number && !text.replace(/\s/g, '').includes(inv.number.replace(/\s/g, '')) && `Rechnungsnummer ${inv.number}`,
        inv.totals.gross !== undefined && !visible(text, inv.totals.gross) && `Bruttobetrag ${euro(inv.totals.gross)}`,
      ].filter(Boolean);
      if (differs.length) problems.push({ level: 'fehler', text: `Sichtbare Rechnung und Rechnungsdaten passen nicht zusammen: ${differs.join(' und ')} steht nicht im PDF-Text.` });
    }
  }
  const { lineAdjust: _a, rounding: _r, ...rest } = inv;
  return { ...rest, problems };
}
