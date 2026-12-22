import { AFRelationship, PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createDocumentService } from '../src/index.js';
import { ibanValid } from '../src/einvoice.js';

const docs = createDocumentService();
const bytes = (s: string) => new TextEncoder().encode(s);

const ubl = (o: { gross?: string; due?: string; ref?: string; iban?: string; line?: string } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
<cbc:ID>R-2026-17</cbc:ID><cbc:IssueDate>2026-03-02</cbc:IssueDate><cbc:DueDate>2026-03-16</cbc:DueDate><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>${o.ref === '' ? '' : `<cbc:BuyerReference>${o.ref ?? '04011000-12345-34'}</cbc:BuyerReference>`}
<cac:AccountingSupplierParty><cac:Party><cac:PostalAddress><cbc:StreetName>Weg 1</cbc:StreetName><cbc:CityName>Köln</cbc:CityName><cbc:PostalZone>50667</cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
<cac:PartyTaxScheme><cbc:CompanyID>DE123456789</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity><cbc:RegistrationName>Müller &amp; Söhne GmbH</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>
<cac:AccountingCustomerParty><cac:Party><cac:PostalAddress><cbc:CityName>Bonn</cbc:CityName></cac:PostalAddress><cac:PartyLegalEntity><cbc:RegistrationName>Stadt Bonn</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>
<cac:Delivery><cbc:ActualDeliveryDate>2026-02-27</cbc:ActualDeliveryDate></cac:Delivery>
<cac:PaymentMeans><cbc:PaymentMeansCode>58</cbc:PaymentMeansCode><cac:PayeeFinancialAccount><cbc:ID>${o.iban ?? 'DE89370400440532013000'}</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>
<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">197.50</cbc:TaxAmount>
<cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">1000.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">190.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal>
<cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">107.10</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">7.50</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>7</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">1107.10</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">1107.10</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">${o.gross ?? '1304.60'}</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">${o.due ?? '1304.60'}</cbc:PayableAmount></cac:LegalMonetaryTotal>
<cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="HUR">8</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">${o.line ?? '1000.00'}</cbc:LineExtensionAmount><cac:Item><cbc:Name>Beratung</cbc:Name><cac:ClassifiedTaxCategory><cbc:Percent>19</cbc:Percent></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">125</cbc:PriceAmount></cac:Price></cac:InvoiceLine>
<cac:InvoiceLine><cbc:ID>2</cbc:ID><cbc:InvoicedQuantity unitCode="C62">50</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">107.10</cbc:LineExtensionAmount><cac:Item><cbc:Name>Handbuch</cbc:Name></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">214.20</cbc:PriceAmount><cbc:BaseQuantity unitCode="C62">100</cbc:BaseQuantity></cac:Price></cac:InvoiceLine>
</ubl:Invoice>`;

const cii = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
<rsm:ExchangedDocumentContext><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>
<rsm:ExchangedDocument><ram:ID>471102</ram:ID><ram:TypeCode>380</ram:TypeCode><ram:IssueDateTime><udt:DateTimeString format="102">20260305</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
<rsm:SupplyChainTradeTransaction>
<ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>1</ram:LineID></ram:AssociatedDocumentLineDocument><ram:SpecifiedTradeProduct><ram:Name>Trennblätter</ram:Name></ram:SpecifiedTradeProduct>
<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>10.00</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement><ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="H87">21</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
<ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax><ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>10.00</ram:ActualAmount></ram:SpecifiedTradeAllowanceCharge><ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>200.00</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>
<ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Lieferant GmbH</ram:Name><ram:PostalTradeAddress><ram:PostcodeCode>80333</ram:PostcodeCode><ram:LineOne>Lieferantenstraße 20</ram:LineOne><ram:CityName>München</ram:CityName><ram:CountryID>DE</ram:CountryID></ram:PostalTradeAddress><ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">201/113/40209</ram:ID></ram:SpecifiedTaxRegistration></ram:SellerTradeParty>
<ram:BuyerTradeParty><ram:Name>Kunden AG</ram:Name><ram:PostalTradeAddress><ram:CityName>Frankfurt</ram:CityName></ram:PostalTradeAddress></ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement>
<ram:ApplicableHeaderTradeDelivery/><ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
<ram:ApplicableTradeTax><ram:CalculatedAmount>38.00</ram:CalculatedAmount><ram:BasisAmount>200.00</ram:BasisAmount><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax>
<ram:BillingSpecifiedPeriod><ram:StartDateTime><udt:DateTimeString format="102">20260201</udt:DateTimeString></ram:StartDateTime><ram:EndDateTime><udt:DateTimeString format="102">20260228</udt:DateTimeString></ram:EndDateTime></ram:BillingSpecifiedPeriod>
<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>200.00</ram:LineTotalAmount><ram:TaxBasisTotalAmount>200.00</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">38.00</ram:TaxTotalAmount><ram:GrandTotalAmount>238.00</ram:GrandTotalAmount><ram:TotalPrepaidAmount>38.00</ram:TotalPrepaidAmount><ram:DuePayableAmount>200.00</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>
</ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>`;

async function zugferd(visible: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage().drawText(visible, { x: 50, y: 700, size: 11, font: await doc.embedFont(StandardFonts.Helvetica) });
  await doc.attach(bytes(cii), 'factur-x.xml', { mimeType: 'text/xml', afRelationship: AFRelationship.Alternative });
  return doc.save();
}

const read = (xml: string) => docs.readInvoice!(bytes(xml), 'r.xml');
const errors = async (xml: string) => (await read(xml)).problems.filter((p) => p.level === 'fehler').map((p) => p.text);

describe('E-Rechnung', () => {
  it('XRechnung (UBL): Werte exakt, Preis je 100 Stück, keine Auffälligkeiten', async () => {
    const r = await read(ubl());
    expect(r).toMatchObject({ format: 'XRechnung (UBL)', kind: 'Rechnung', number: 'R-2026-17', issueDate: '2026-03-02', dueDate: '2026-03-16', deliveryDate: '2026-02-27', problems: [] });
    expect(r.seller).toEqual({ name: 'Müller & Söhne GmbH', address: 'Weg 1, 50667 Köln, DE', vatId: 'DE123456789', taxNumber: undefined });
    expect(r.totals).toMatchObject({ net: 1107.1, tax: 197.5, gross: 1304.6, due: 1304.6 });
    expect(r.lines[1]).toMatchObject({ quantity: 50, unitPrice: 2.142, net: 107.1 });
    expect(r.taxes.map((t) => [t.rate, t.amount])).toEqual([[19, 190], [7, 7.5]]);
  });

  it('findet falsche Summen, fehlende Leitweg-ID und falsche IBAN', async () => {
    expect(await errors(ubl({ gross: '1340.60', due: '1340.60' }))).toEqual(['Bruttobetrag stimmt nicht: angegeben 1.340,60, berechnet 1.304,60.']);
    expect(await errors(ubl({ line: '1100.00' }))).toEqual([
      'Summe der Positionen stimmt nicht: angegeben 1.107,10, berechnet 1.207,10.',
      'Position 1: Betrag stimmt nicht: angegeben 1.100,00, berechnet 1.000,00.',
    ]);
    expect(await errors(ubl({ ref: '', iban: 'DE89370400440532013001' }))).toEqual(['Leitweg-ID bzw. Käuferreferenz fehlt (bei XRechnung Pflicht).', 'Die IBAN DE89370400440532013001 ist ungültig (Prüfziffer).']);
  });

  it('ZUGFeRD: Daten aus dem PDF, Rabatt je Position und Anzahlung berücksichtigt', async () => {
    const pdf = await zugferd('Rechnung 471102, Gesamtbetrag 238,00 EUR, vielen Dank fuer Ihren Auftrag bei uns');
    const r = await docs.readInvoice!(pdf, 'r.pdf');
    expect(r).toMatchObject({ format: 'EN 16931 (CII)', number: '471102', issueDate: '2026-03-05', deliveryDate: '2026-02-01 bis 2026-02-28', problems: [] });
    expect(r.seller.taxNumber).toBe('201/113/40209');
    expect(r.totals).toMatchObject({ gross: 238, prepaid: 38, due: 200 });
    expect((await docs.extract(pdf, 'r.pdf')).warnings).toEqual([expect.stringContaining('InvoiceRead')]);
  });

  it('meldet, wenn sichtbare Rechnung und Daten abweichen', async () => {
    const r = await docs.readInvoice!(await zugferd('Rechnung 471102, Gesamtbetrag 328,00 EUR, vielen Dank fuer Ihren Auftrag bei uns'), 'r.pdf');
    expect(r.problems.map((p) => p.text)).toEqual(['Sichtbare Rechnung und Rechnungsdaten passen nicht zusammen: Bruttobetrag 238,00 steht nicht im PDF-Text.']);
  });

  it('lehnt andere Dateien mit klarer Begründung ab', async () => {
    await expect(read('<html><body/></html>')).rejects.toThrow('keine E-Rechnung (gefunden: <html>)');
    await expect(read('Hallo')).rejects.toThrow('keine E-Rechnung');
    await expect(read('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>')).rejects.toThrow('DOCTYPE');
    const plain = await PDFDocument.create();
    plain.addPage();
    await expect(docs.readInvoice!(await plain.save(), 'x.pdf')).rejects.toThrow('keine eingebetteten Rechnungsdaten');
  });

  it('IBAN-Prüfziffer', () => {
    expect(ibanValid('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(ibanValid('GB82WEST12345698765432')).toBe(true);
    expect(ibanValid('DE8937040044053201300')).toBe(false);
  });
});
