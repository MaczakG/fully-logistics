// MNB árfolyam: the official exchange rates of the Magyar Nemzeti Bank, from its SOAP service
// (www.mnb.hu/arfolyamok.asmx, GetExchangeRates). The MNB publishes one rate a business day
// around noon: its official middle rate, forints for `unit` units (JPY and a few others: 100).
// It does not publish buying or selling rates.
//
// Request:  GetExchangeRates(startDate, endDate, currencyNames "EUR,USD")
// Answer:   <GetExchangeRatesResult> holding the escaped XML
//           <MNBExchangeRates><Day date="2026-12-01"><Rate unit="1" curr="EUR">368,44</Rate>...</Day>...

import { ProviderError, defaultFetch } from '../invoicing/common.js';

export const URL_OFFICIAL = 'http://www.mnb.hu/arfolyamok.asmx';
const ACTION = 'http://www.mnb.hu/webservices/MNBArfolyamServiceSoap/GetExchangeRates';
const TIMEOUT_MS = 15000;

// A test may point it at a stand-in on a loopback address; anything else is the MNB.
export const urlOf = (url) => (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(String(url || '')) ? url : URL_OFFICIAL);

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export function requestBody(from, to, currencies) {
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:web="http://www.mnb.hu/webservices/"><soap:Body>'
    + `<web:GetExchangeRates><web:startDate>${from}</web:startDate><web:endDate>${to}</web:endDate>`
    + `<web:currencyNames>${currencies.join(',')}</web:currencyNames></web:GetExchangeRates></soap:Body></soap:Envelope>`;
}

// The answer -> [{ day, currency, unit, rate }] (rate: forints for `unit` units).
export function parseRates(xml) {
  const m = /<GetExchangeRatesResult>([\s\S]*?)<\/GetExchangeRatesResult>/.exec(String(xml));
  if (!m) {
    const fault = /<faultstring[^>]*>([\s\S]*?)<\/faultstring>/.exec(String(xml));
    throw new ProviderError(`Az MNB válasza nem értelmezhető${fault ? `: ${unescape(fault[1])}` : '.'}`);
  }
  const inner = unescape(m[1]);
  const out = [];
  for (const day of inner.matchAll(/<Day date="(\d{4}-\d{2}-\d{2})">([\s\S]*?)<\/Day>/g)) {
    for (const r of day[2].matchAll(/<Rate unit="(\d+)" curr="([A-Z]{3})">([\d\s.,]+)<\/Rate>/g)) {
      const rate = Number(r[3].replace(/\s/g, '').replace(',', '.'));
      if (Number.isFinite(rate) && rate > 0) out.push({ day: day[1], currency: r[2], unit: Number(r[1]) || 1, rate });
    }
  }
  return out;
}

// The rates of the days from..to (the MNB leaves out weekends and holidays).
export async function fetchRates({ from, to, currencies, url, fetch: f = defaultFetch }) {
  if (!currencies.length) return [];
  let res;
  try {
    res = await f(urlOf(url), {
      method: 'POST',
      headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: `"${ACTION}"` },
      body: requestBody(from, to, currencies),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ProviderError(`Az MNB árfolyam szolgáltatása nem érhető el: ${err.message}`);
  }
  const text = await res.text();
  if (!res.ok) throw new ProviderError(`Az MNB árfolyam szolgáltatása hibát adott (HTTP ${res.status}).`);
  return parseRates(text);
}
