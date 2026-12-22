// Liest E-Rechnungen (ZUGFeRD / Factur-X / XRechnung) und wandelt sie in ein einheitliches Objekt um.
// Unterstützt beide XML-Sprachen: UN/CEFACT CII (auch ZUGFeRD 1.0) und UBL (Invoice + CreditNote).

/* ---------- XML-Helfer: Pfade ohne Namespaces, "|" trennt Alternativen ---------- */
const kids = (el, name) => el ? [...el.children].filter(c => name.split('|').includes(c.localName)) : [];
const all = (el, path) => path.split('/').reduce((els, step) => els.flatMap(e => kids(e, step)), el ? [el] : []);
const one = (el, path) => all(el, path)[0] || null;
const clean = s => (s || '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
const txt = (el, path) => { for (const e of path ? all(el, path) : [el]) { const t = clean(e?.textContent); if (t) return t; } return ''; };
const num = (el, path) => { const t = txt(el, path); const n = Number(t); return t && Number.isFinite(n) ? n : null; };
const uniq = list => [...new Set(list.filter(Boolean))];

/* ---------- Codelisten ---------- */
const DOC_TYPES = {
  326: 'Teilrechnung', 380: 'Rechnung', 381: 'Gutschrift', 383: 'Belastungsanzeige', 384: 'Rechnungskorrektur',
  386: 'Vorauszahlungsrechnung', 389: 'Gutschrift (Selbstfakturierung)', 393: 'Factoring-Rechnung', 751: 'Rechnung (Buchungshilfe)',
  875: 'Abschlagsrechnung', 876: 'Teilschlussrechnung', 877: 'Schlussrechnung',
};
const UNITS = {
  C62: 'Stk.', H87: 'Stk.', EA: 'Stk.', PCE: 'Stk.', NAR: 'Stk.', XPP: 'Stk.', HUR: 'Std.', MIN: 'Min.', DAY: 'Tage', WEE: 'Wochen', MON: 'Monate', ANN: 'Jahre',
  KGM: 'kg', GRM: 'g', TNE: 't', MTR: 'm', CMT: 'cm', MMT: 'mm', KMT: 'km', MTK: 'm²', MTQ: 'm³', LTR: 'l', MLT: 'ml', KWH: 'kWh', MWH: 'MWh',
  KWT: 'kW', LS: 'pauschal', P1: '%', SET: 'Set', PR: 'Paar', NPR: 'Paar', XPK: 'Pck.', XCT: 'Karton', XBX: 'Kiste', XPX: 'Palette', XBG: 'Beutel', XRO: 'Rolle', E48: 'Einsatz',
};
const PAY = {
  10: 'Barzahlung', 20: 'Scheck', 30: 'Überweisung', 31: 'Überweisung', 42: 'Überweisung', 48: 'Kartenzahlung', 49: 'Lastschrift', 54: 'Kreditkarte',
  55: 'Debitkarte', 57: 'Dauerauftrag', 58: 'SEPA-Überweisung', 59: 'SEPA-Lastschrift', 68: 'Online-Zahlung', 97: 'Verrechnung',
};
const VAT = {
  AE: 'Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)', K: 'Innergemeinschaftliche Lieferung, steuerfrei',
  G: 'Ausfuhrlieferung, steuerfrei', E: 'Steuerbefreit', O: 'Nicht steuerbar', Z: 'Nullsatz',
};

/* ---------- Formatierung ---------- */
const nf = (min, max) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: min, maximumFractionDigits: max });
const NF2 = nf(2, 2), NFX = nf(0, 6), NFP = nf(2, 6);
export const amount = n => n == null ? '' : NF2.format(n);
export const money = (n, cur) => n == null ? '' : `${NF2.format(n)}\u00a0${!cur || cur === 'EUR' ? '€' : cur}`;
const pct = n => n == null ? '' : `${NFX.format(n)}\u00a0%`;
const unitName = c => UNITS[c] || c || '';
let regions; try { regions = new Intl.DisplayNames(['de'], { type: 'region' }); } catch {}
const country = c => { try { return c && c !== 'DE' ? regions.of(c) : ''; } catch { return c; } };
const iban = s => s.replace(/\s/g, '').replace(/(.{4})(?=.)/g, '$1 ');

function isoDate(s) {
  if (!s) return '';
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return s;
}
const de = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? `${m[3]}.${m[2]}.${m[1]}` : s || ''; };
export const formatDate = de;
const span = (a, b) => a && b ? (a === b ? de(a) : `${de(a)} – ${de(b)}`) : a ? `ab ${de(a)}` : b ? `bis ${de(b)}` : '';

// XRechnung verpackt Skonto in Codes wie "#SKONTO#TAGE=14#PROZENT=2.00#" – hier wieder lesbar machen.
const terms = s => clean(s.replace(/#(SKONTO|VERZUG)#TAGE=(\d+)#PROZENT=([\d.]+)#(?:BASISBETRAG=(-?[\d.]+)#)?/g, (_, kind, days, p, base) =>
  (kind === 'SKONTO' ? `${pct(+p)} Skonto bei Zahlung innerhalb von ${days} Tagen` : `${pct(+p)} Verzugszinsen ab ${days} Tagen`)
  + (base ? ` (auf ${NF2.format(+base)})` : '') + '\n'));
const note = s => clean(s.replace(/^#[A-Z]{3}#/, ''));

/* ---------- Text aus Bytes (Zeichensatz beachten) ---------- */
export function decodeXml(bytes) {
  let enc = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) enc = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) enc = 'utf-16be';
  else if (bytes[0] === 0x3c && bytes[1] === 0) enc = 'utf-16le';
  else {
    const head = String.fromCharCode(...bytes.subarray(0, 200));
    enc = /^[^<]*<\?xml[^>]*encoding=["']([\w.-]+)["']/i.exec(head)?.[1] || enc;
    if (/^utf-?16/i.test(enc)) enc = 'utf-8';
  }
  let dec; try { dec = new TextDecoder(enc); } catch { dec = new TextDecoder(); }
  return dec.decode(bytes);
}

const ROOTS = { CrossIndustryInvoice: cii, CrossIndustryDocument: cii, Invoice: ubl, CreditNote: ubl };

export function parseInvoice(bytes) {
  // DOMParser meldet Fehler, wenn die Deklaration UTF-16 nennt, der Text aber schon dekodiert ist – daher weg damit.
  const source = decodeXml(bytes).replace(/^\s*<\?xml[^>]*\?>/, '').trim();
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Die XML-Datei ist beschädigt und kann nicht gelesen werden.');
  const root = doc.documentElement;
  const read = ROOTS[root.localName];
  if (!read) throw new Error('Diese XML-Datei ist keine XRechnung oder ZUGFeRD-Rechnung.');
  const inv = read(root);
  if (!inv.number && !inv.seller.name && inv.totals.gross == null) throw new Error('Diese XML-Datei enthält keine Rechnungsdaten.');
  inv.typeName = DOC_TYPES[inv.typeCode] || (root.localName === 'CreditNote' ? 'Gutschrift' : 'Rechnung');
  return inv;
}

function profileName(id, root) {
  const v1 = root === 'CrossIndustryDocument';
  if (/xrechnung/i.test(id)) return 'XRechnung' + (/xrechnung_(\d\.\d)/i.exec(id)?.[1] ? ' ' + /xrechnung_(\d\.\d)/i.exec(id)[1] : '');
  if (/peppol/i.test(id)) return 'Peppol';
  const m = /(minimum|basicwl|basic|comfort|en16931|extended)$/i.exec(id.replace(/:$/, '')) || (/en16931/i.test(id) ? [0, 'en16931'] : null);
  const isCii = root.startsWith('Cross');
  const names = { minimum: 'Minimum', basicwl: 'Basic WL', basic: 'Basic', comfort: 'Comfort', en16931: 'EN 16931', extended: 'Extended' };
  return (isCii ? `ZUGFeRD${v1 ? ' 1.0' : ''}` : 'UBL') + (m ? ` ${names[m[1].toLowerCase()]}` : '');
}

/* ---------- CII: ZUGFeRD, Factur-X, XRechnung-CII ---------- */
function cii(root) {
  const head = one(root, 'ExchangedDocument|HeaderExchangedDocument');
  const trade = one(root, 'SupplyChainTradeTransaction|SpecifiedSupplyChainTradeTransaction');
  const agr = one(trade, 'ApplicableHeaderTradeAgreement|ApplicableSupplyChainTradeAgreement');
  const del = one(trade, 'ApplicableHeaderTradeDelivery|ApplicableSupplyChainTradeDelivery');
  const set = one(trade, 'ApplicableHeaderTradeSettlement|ApplicableSupplyChainTradeSettlement');
  const sum = one(set, 'SpecifiedTradeSettlementHeaderMonetarySummation|SpecifiedTradeSettlementMonetarySummation');
  const date = (el, p) => isoDate(txt(el, `${p}/DateTimeString|DateString`) || txt(el, p));
  const profile = txt(root, 'ExchangedDocumentContext|SpecifiedExchangedDocumentContext/GuidelineSpecifiedDocumentContextParameter/ID');
  const currency = txt(set, 'InvoiceCurrencyCode') || 'EUR';

  const party = el => {
    if (!el) return null;
    const a = one(el, 'PostalTradeAddress'), c = one(el, 'DefinedTradeContact');
    const tax = scheme => all(el, 'SpecifiedTaxRegistration/ID').filter(i => i.getAttribute('schemeID') === scheme).map(i => txt(i))[0] || '';
    return {
      name: txt(el, 'Name') || txt(el, 'SpecifiedLegalOrganization/TradingBusinessName'),
      lines: uniq([txt(a, 'LineOne'), txt(a, 'LineTwo'), txt(a, 'LineThree'), [txt(a, 'PostcodeCode'), txt(a, 'CityName')].filter(Boolean).join(' '), country(txt(a, 'CountryID'))]),
      vat: tax('VA'), taxNo: tax('FC'), register: txt(el, 'SpecifiedLegalOrganization/ID'),
      id: txt(el, 'ID') || txt(el, 'GlobalID'), info: txt(el, 'Description'),
      contact: uniq([txt(c, 'PersonName'), txt(c, 'DepartmentName')]).join(', '),
      phone: txt(c, 'TelephoneUniversalCommunication/CompleteNumber'), email: txt(c, 'EmailURIUniversalCommunication/URIID'),
    };
  };
  const allowance = el => ({
    charge: /^(true|1)$/.test(txt(el, 'ChargeIndicator')), amount: num(el, 'ActualAmount'), percent: num(el, 'CalculationPercent'),
    reason: txt(el, 'Reason'), rate: num(el, 'CategoryTradeTax/RateApplicablePercent|ApplicablePercent'),
  });
  const period = el => span(date(el, 'StartDateTime'), date(el, 'EndDateTime'));

  const lines = all(trade, 'IncludedSupplyChainTradeLineItem').map(l => {
    const p = one(l, 'SpecifiedTradeProduct');
    const a = one(l, 'SpecifiedLineTradeAgreement|SpecifiedSupplyChainTradeAgreement');
    const s = one(l, 'SpecifiedLineTradeSettlement|SpecifiedSupplyChainTradeSettlement');
    const q = one(l, 'SpecifiedLineTradeDelivery|SpecifiedSupplyChainTradeDelivery/BilledQuantity');
    const price = one(a, 'NetPriceProductTradePrice') || one(a, 'GrossPriceProductTradePrice');
    const parent = txt(l, 'AssociatedDocumentLineDocument/ParentLineID'), status = txt(l, 'AssociatedDocumentLineDocument/LineStatusReasonCode');
    return {
      id: txt(l, 'AssociatedDocumentLineDocument/LineID'), depth: parent ? 1 : 0,
      group: [parent && `Gehört zu Position ${parent}`, status === 'INFORMATION' && 'Nur zur Information, nicht in der Summe enthalten', status === 'GROUP' && 'Zwischensumme der Unterpositionen'].filter(Boolean).join('. '),
      name: txt(p, 'Name'), description: txt(p, 'Description'), itemNo: txt(p, 'SellerAssignedID') || txt(p, 'GlobalID'), buyerItemNo: txt(p, 'BuyerAssignedID'),
      notes: all(l, 'AssociatedDocumentLineDocument/IncludedNote').map(n => note(txt(n, 'Content'))).filter(Boolean),
      attrs: all(p, 'ApplicableProductCharacteristic').map(c => [txt(c, 'Description'), txt(c, 'Value')]).filter(c => c[1]),
      qty: num(q), unit: unitName(q?.getAttribute('unitCode')), price: num(price, 'ChargeAmount'), baseQty: num(price, 'BasisQuantity'),
      rate: num(s, 'ApplicableTradeTax/RateApplicablePercent|ApplicablePercent'), category: txt(s, 'ApplicableTradeTax/CategoryCode'),
      period: period(one(s, 'BillingSpecifiedPeriod')), allowances: all(s, 'SpecifiedTradeAllowanceCharge').map(allowance),
      total: num(s, 'SpecifiedTradeSettlementLineMonetarySummation|SpecifiedTradeSettlementMonetarySummation/LineTotalAmount'),
    };
  });

  const taxTotals = all(sum, 'TaxTotalAmount');
  const means = all(set, 'SpecifiedTradeSettlementPaymentMeans');
  const pt = all(set, 'SpecifiedTradePaymentTerms');
  return {
    syntax: 'CII', profile: profileName(profile, root.localName),
    number: txt(head, 'ID'), typeCode: txt(head, 'TypeCode'), issueDate: date(head, 'IssueDateTime'), currency,
    dueDate: pt.map(t => date(t, 'DueDateDateTime')).find(Boolean) || '',
    deliveryDate: date(del, 'ActualDeliverySupplyChainEvent/OccurrenceDateTime'), period: period(one(set, 'BillingSpecifiedPeriod')),
    buyerRef: txt(agr, 'BuyerReference'), orderRef: txt(agr, 'BuyerOrderReferencedDocument/IssuerAssignedID|ID'),
    contractRef: txt(agr, 'ContractReferencedDocument/IssuerAssignedID|ID'), projectRef: txt(agr, 'SpecifiedProcuringProject/ID'),
    deliveryNote: txt(del, 'DeliveryNoteReferencedDocument/IssuerAssignedID|ID') || txt(del, 'DespatchAdviceReferencedDocument/IssuerAssignedID'),
    preceding: all(set, 'InvoiceReferencedDocument').map(d => txt(d, 'IssuerAssignedID')).filter(Boolean),
    notes: all(head, 'IncludedNote').map(n => note(all(n, 'Content').map(c => txt(c)).join('\n'))).filter(Boolean),
    seller: party(one(agr, 'SellerTradeParty')) || { name: '', lines: [] }, buyer: party(one(agr, 'BuyerTradeParty')) || { name: '', lines: [] },
    payee: party(one(set, 'PayeeTradeParty')), shipTo: party(one(del, 'ShipToTradeParty')), taxRep: party(one(agr, 'SellerTaxRepresentativeTradeParty')),
    lines,
    allowances: [...all(set, 'SpecifiedTradeAllowanceCharge').map(allowance),
      ...all(set, 'SpecifiedLogisticsServiceCharge').map(c => ({ charge: true, amount: num(c, 'AppliedAmount'), reason: txt(c, 'Description'), rate: num(c, 'AppliedTradeTax/RateApplicablePercent|ApplicablePercent') }))],
    taxes: all(set, 'ApplicableTradeTax').map(t => ({
      category: txt(t, 'CategoryCode'), rate: num(t, 'RateApplicablePercent|ApplicablePercent'), base: num(t, 'BasisAmount'), amount: num(t, 'CalculatedAmount'), reason: txt(t, 'ExemptionReason'),
    })),
    totals: {
      lines: num(sum, 'LineTotalAmount'), charge: num(sum, 'ChargeTotalAmount'), allowance: num(sum, 'AllowanceTotalAmount'), net: num(sum, 'TaxBasisTotalAmount'),
      tax: num(taxTotals.find(t => t.getAttribute('currencyID') === currency) || taxTotals[0]), gross: num(sum, 'GrandTotalAmount'),
      prepaid: num(sum, 'TotalPrepaidAmount'), rounding: num(sum, 'RoundingAmount'), due: num(sum, 'DuePayableAmount'),
    },
    payment: {
      means: uniq(means.map(m => PAY[txt(m, 'TypeCode')] || txt(m, 'Information'))),
      info: uniq(means.map(m => txt(m, 'Information'))),
      terms: uniq(pt.map(t => terms(txt(t, 'Description')))).join('\n'), reference: txt(set, 'PaymentReference'),
      accounts: means.map(m => ({
        iban: iban(txt(m, 'PayeePartyCreditorFinancialAccount/IBANID') || txt(m, 'PayeePartyCreditorFinancialAccount/ProprietaryID')),
        name: txt(m, 'PayeePartyCreditorFinancialAccount/AccountName'), bic: txt(m, 'PayeeSpecifiedCreditorFinancialInstitution/BICID'),
      })).filter(a => a.iban),
      mandate: pt.map(t => txt(t, 'DirectDebitMandateID')).find(Boolean) || '', creditor: txt(set, 'CreditorReferenceID'),
      debit: iban(means.map(m => txt(m, 'PayerPartyDebtorFinancialAccount/IBANID')).find(Boolean) || ''),
    },
    attachments: all(agr, 'AdditionalReferencedDocument').map(d => file(one(d, 'AttachmentBinaryObject'), txt(d, 'IssuerAssignedID'), txt(d, 'Name'), txt(d, 'URIID'))).filter(Boolean),
  };
}

/* ---------- UBL: XRechnung, Peppol ---------- */
function ubl(root) {
  const currency = txt(root, 'DocumentCurrencyCode') || 'EUR';
  const date = (el, p) => isoDate(txt(el, p));
  const period = el => span(date(el, 'StartDate'), date(el, 'EndDate'));
  const address = a => uniq([txt(a, 'StreetName'), txt(a, 'AdditionalStreetName'), ...all(a, 'AddressLine/Line').map(l => txt(l)),
    [txt(a, 'PostalZone'), txt(a, 'CityName')].filter(Boolean).join(' '), country(txt(a, 'Country/IdentificationCode'))]);
  const party = el => {
    if (!el) return null;
    const c = one(el, 'Contact'), legal = txt(el, 'PartyLegalEntity/RegistrationName'), trade = txt(el, 'PartyName/Name');
    const tax = isVat => all(el, 'PartyTaxScheme').filter(t => /^(VAT|)$/.test(txt(t, 'TaxScheme/ID')) === isVat).map(t => txt(t, 'CompanyID'))[0] || '';
    return {
      name: legal || trade, lines: uniq([legal && trade !== legal ? trade : '', ...address(one(el, 'PostalAddress'))]),
      vat: tax(true), taxNo: tax(false), register: txt(el, 'PartyLegalEntity/CompanyID'), id: all(el, 'PartyIdentification/ID').filter(i => i.getAttribute('schemeID') !== 'SEPA').map(i => txt(i))[0] || '',
      info: txt(el, 'PartyLegalEntity/CompanyLegalForm'), contact: txt(c, 'Name'), phone: txt(c, 'Telephone'), email: txt(c, 'ElectronicMail'),
    };
  };
  const allowance = el => ({
    charge: /^(true|1)$/.test(txt(el, 'ChargeIndicator')), amount: num(el, 'Amount'), percent: num(el, 'MultiplierFactorNumeric'),
    reason: txt(el, 'AllowanceChargeReason'), rate: num(el, 'TaxCategory/Percent'),
  });
  const readLines = (els, depth) => els.flatMap(l => {
    const i = one(l, 'Item'), q = one(l, 'InvoicedQuantity|CreditedQuantity');
    return [{
      id: txt(l, 'ID'), depth, name: txt(i, 'Name'), description: txt(i, 'Description'),
      itemNo: txt(i, 'SellersItemIdentification/ID') || txt(i, 'StandardItemIdentification/ID'), buyerItemNo: txt(i, 'BuyersItemIdentification/ID'),
      notes: all(l, 'Note').map(n => note(txt(n))).filter(Boolean),
      attrs: all(i, 'AdditionalItemProperty').map(p => [txt(p, 'Name'), txt(p, 'Value')]).filter(p => p[1]),
      qty: num(q), unit: unitName(q?.getAttribute('unitCode')), price: num(l, 'Price/PriceAmount'), baseQty: num(l, 'Price/BaseQuantity'),
      rate: num(i, 'ClassifiedTaxCategory/Percent'), category: txt(i, 'ClassifiedTaxCategory/ID'), period: period(one(l, 'InvoicePeriod')),
      allowances: all(l, 'AllowanceCharge').map(allowance), total: num(l, 'LineExtensionAmount'),
    }, ...readLines(all(l, 'SubInvoiceLine|SubCreditNoteLine'), depth + 1)];
  });

  const sum = one(root, 'LegalMonetaryTotal');
  const taxTotals = all(root, 'TaxTotal');
  const taxTotal = taxTotals.find(t => one(t, 'TaxAmount')?.getAttribute('currencyID') === currency) || taxTotals[0];
  const means = all(root, 'PaymentMeans');
  const deliv = one(root, 'Delivery');
  const sellerParty = one(root, 'AccountingSupplierParty/Party');
  const shipAddr = one(deliv, 'DeliveryLocation/Address');
  const docs = all(root, 'AdditionalDocumentReference');
  return {
    syntax: 'UBL', profile: profileName(txt(root, 'CustomizationID'), root.localName),
    number: txt(root, 'ID'), typeCode: txt(root, 'InvoiceTypeCode|CreditNoteTypeCode'), issueDate: date(root, 'IssueDate'), currency,
    dueDate: date(root, 'DueDate') || date(root, 'PaymentMeans/PaymentDueDate'),
    deliveryDate: date(deliv, 'ActualDeliveryDate'), period: period(one(root, 'InvoicePeriod')),
    buyerRef: txt(root, 'BuyerReference'), orderRef: txt(root, 'OrderReference/ID'), contractRef: txt(root, 'ContractDocumentReference/ID'), projectRef: txt(root, 'ProjectReference/ID'),
    deliveryNote: txt(root, 'DespatchDocumentReference/ID'), preceding: all(root, 'BillingReference/InvoiceDocumentReference/ID').map(e => txt(e)).filter(Boolean),
    notes: all(root, 'Note').map(n => note(txt(n))).filter(Boolean),
    seller: party(sellerParty) || { name: '', lines: [] }, buyer: party(one(root, 'AccountingCustomerParty/Party')) || { name: '', lines: [] },
    payee: party(one(root, 'PayeeParty')), taxRep: party(one(root, 'TaxRepresentativeParty')),
    shipTo: deliv && (shipAddr || one(deliv, 'DeliveryParty')) ? { name: txt(deliv, 'DeliveryParty/PartyName/Name'), lines: address(shipAddr) } : null,
    lines: readLines(all(root, 'InvoiceLine|CreditNoteLine'), 0),
    allowances: all(root, 'AllowanceCharge').map(allowance),
    taxes: all(taxTotal, 'TaxSubtotal').map(t => ({
      category: txt(t, 'TaxCategory/ID'), rate: num(t, 'TaxCategory/Percent'), base: num(t, 'TaxableAmount'), amount: num(t, 'TaxAmount'), reason: txt(t, 'TaxCategory/TaxExemptionReason'),
    })),
    totals: {
      lines: num(sum, 'LineExtensionAmount'), charge: num(sum, 'ChargeTotalAmount'), allowance: num(sum, 'AllowanceTotalAmount'), net: num(sum, 'TaxExclusiveAmount'),
      tax: num(taxTotal, 'TaxAmount'), gross: num(sum, 'TaxInclusiveAmount'), prepaid: num(sum, 'PrepaidAmount'), rounding: num(sum, 'PayableRoundingAmount'), due: num(sum, 'PayableAmount'),
    },
    payment: {
      means: uniq(means.map(m => PAY[txt(m, 'PaymentMeansCode')] || one(m, 'PaymentMeansCode')?.getAttribute('name'))), info: uniq(all(root, 'PaymentMeans/InstructionNote').map(e => txt(e))),
      terms: uniq(all(root, 'PaymentTerms/Note').map(n => terms(txt(n)))).join('\n'), reference: txt(root, 'PaymentMeans/PaymentID'),
      accounts: means.map(m => ({
        iban: iban(txt(m, 'PayeeFinancialAccount/ID')), name: txt(m, 'PayeeFinancialAccount/Name'), bic: txt(m, 'PayeeFinancialAccount/FinancialInstitutionBranch/ID'),
      })).filter(a => a.iban),
      mandate: txt(root, 'PaymentMeans/PaymentMandate/ID'), debit: iban(txt(root, 'PaymentMeans/PaymentMandate/PayerFinancialAccount/ID')),
      creditor: [...all(sellerParty, 'PartyIdentification/ID'), ...all(root, 'PayeeParty/PartyIdentification/ID')].filter(i => i.getAttribute('schemeID') === 'SEPA').map(i => txt(i))[0] || '',
    },
    attachments: docs.map(d => file(one(d, 'Attachment/EmbeddedDocumentBinaryObject'), txt(d, 'ID'), txt(d, 'DocumentDescription'), txt(d, 'Attachment/ExternalReference/URI'))).filter(Boolean),
  };
}

function file(bin, id, description, url) {
  if (bin?.textContent.trim()) return { name: bin.getAttribute('filename') || id || 'Anlage', mime: bin.getAttribute('mimeCode') || 'application/octet-stream', description, base64: bin.textContent.replace(/\s/g, '') };
  return url ? { name: id || 'Anlage', description, url } : null;
}

/* ---------- Einheitliche Ansicht: Bildschirm, PDF und Text zeigen exakt dieselben Angaben ---------- */
export function present(inv) {
  const m = n => money(n, inv.currency), t = inv.totals, p = inv.payment;
  const rows = list => list.filter(r => r[1]);
  const isCredit = /Gutschrift/.test(inv.typeName);
  const taxText = x => `${VAT[x.category] || 'USt.'}${x.rate ? ` ${pct(x.rate)}` : ''}`;
  const allowanceText = a => `${a.reason || (a.charge ? 'Zuschlag' : 'Rabatt')}${a.percent ? ` (${pct(a.percent)})` : ''}`;
  const signed = a => m(a.amount == null ? null : a.charge ? a.amount : -a.amount);
  const party = (label, x) => x && (x.name || x.lines.length) ? {
    label, name: x.name, lines: x.lines,
    details: rows([['USt-IdNr.', x.vat], ['Steuernummer', x.taxNo], ['Kennung', x.id], ['Register-Nr.', x.register], ['Kontakt', x.contact], ['Telefon', x.phone], ['E-Mail', x.email], ['Info', x.info]]),
  } : null;
  return {
    title: inv.typeName, number: inv.number, format: inv.profile, due: m(t.due ?? t.gross), dueLabel: isCredit ? 'Gutschriftbetrag' : 'Zu zahlen',
    dueDate: de(inv.dueDate), seller: party('Rechnungssteller', inv.seller), buyer: party('Rechnungsempfänger', inv.buyer),
    others: [party('Lieferadresse', inv.shipTo), party('Zahlungsempfänger', inv.payee), party('Steuervertreter', inv.taxRep)].filter(Boolean),
    facts: rows([
      ['Rechnungsdatum', de(inv.issueDate)], ['Fällig am', de(inv.dueDate)], ['Lieferdatum', de(inv.deliveryDate)], ['Zeitraum', inv.period],
      ['Leitweg-ID / Referenz', inv.buyerRef], ['Bestellnummer', inv.orderRef], ['Vertragsnummer', inv.contractRef], ['Projekt', inv.projectRef],
      ['Lieferschein', inv.deliveryNote], ['Bezug auf Rechnung', inv.preceding.join(', ')],
    ]),
    notes: inv.notes,
    lines: inv.lines.map(l => ({
      id: l.id, depth: l.depth, name: l.name || l.notes[0] || '',
      details: uniq([
        l.group, l.description !== l.name && l.description, l.itemNo && `Art.-Nr. ${l.itemNo}`, l.buyerItemNo && `Ihre Art.-Nr. ${l.buyerItemNo}`, l.period && `Zeitraum ${l.period}`,
        ...l.attrs.map(a => a[0] ? `${a[0]}: ${a[1]}` : a[1]), ...(l.name ? l.notes : l.notes.slice(1)), ...l.allowances.filter(a => a.amount).map(a => `${allowanceText(a)}: ${signed(a)}`),
      ]),
      qty: l.qty == null ? '' : `${NFX.format(l.qty)} ${l.unit}`.trim(),
      price: l.price == null ? '' : NFP.format(l.price) + (l.baseQty && l.baseQty !== 1 ? ` / ${NFX.format(l.baseQty)}` : ''),
      rate: l.rate == null ? '' : pct(l.rate), total: amount(l.total),
    })),
    sums: rows([
      inv.allowances.length ? ['Summe Positionen', m(t.lines)] : ['', ''],
      ...inv.allowances.map(a => [allowanceText(a), signed(a)]),
      ['Nettobetrag', m(t.net)],
      ...inv.taxes.map(x => [`${taxText(x)}${x.base != null ? ` auf ${m(x.base)}` : ''}`, m(x.amount)]),
      !inv.taxes.length ? ['Umsatzsteuer', m(t.tax)] : ['', ''],
      ['Gesamtbetrag', m(t.gross)], ['Bereits gezahlt', t.prepaid ? m(-t.prepaid) : ''], ['Rundung', t.rounding ? m(t.rounding) : ''],
    ]),
    taxNotes: uniq(inv.taxes.map(x => x.reason)),
    payment: rows([
      ['Zahlungsart', p.means.join(', ')],
      ...p.accounts.flatMap(a => [['Kontoinhaber', a.name], ['IBAN', a.iban], ['BIC', a.bic]]),
      ['Verwendungszweck', p.reference], ['Mandatsreferenz', p.mandate], ['Gläubiger-ID', p.creditor], ['Abbuchung von', p.debit],
      ['Bedingungen', p.terms], ['Hinweis', p.info.filter(i => !p.means.includes(i)).join('\n')],
    ]),
    attachments: inv.attachments,
  };
}
