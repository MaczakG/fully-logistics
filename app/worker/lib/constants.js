// Status labels and fixed lists of the WMS (docs/specifikacio.md, 10. Állapotok). Served to the
// browser by GET /api/meta, so the labels and chip colours are defined once.
// tone: neutral | info | accent | ok | warn | danger

export const STATUSES = {
  receipt: {
    open: { label: 'Megnyitva', tone: 'info' },
    receiving: { label: 'Átvétel alatt', tone: 'accent' },
    closed: { label: 'Lezárva', tone: 'ok' },
    archived: { label: 'Archivált', tone: 'neutral' },
  },
  receipt_line: {
    pending: { label: 'Függőben', tone: 'warn' },
    received: { label: 'Betárolásra vár', tone: 'info' },
    stored: { label: 'Betárolva', tone: 'ok' },
  },
  protocol: {
    none: { label: 'Nincs', tone: 'neutral' },
    signed: { label: 'Aláírva', tone: 'ok' },
    refused: { label: 'Sofőr megtagadta', tone: 'warn' },
  },
  putaway: {
    waiting: { label: 'Betárolásra vár', tone: 'info' },
    stored: { label: 'Betárolva', tone: 'ok' },
  },
  stock: {
    putaway: { label: 'Betárolásra vár', tone: 'info' },
    available: { label: 'Elérhető', tone: 'ok' },
    to_quarantine: { label: 'Karanténba áthelyezendő', tone: 'warn' },
    quarantine: { label: 'Karantén', tone: 'danger' },
  },
  order: {
    received: { label: 'Beérkezett', tone: 'info' },
    shortage: { label: 'Készlethiány', tone: 'danger' },
    pickable: { label: 'Kiszedhető', tone: 'info' },
    picking: { label: 'Kiszedés alatt', tone: 'accent' },
    picked: { label: 'Kiszedve', tone: 'accent' },
    packing: { label: 'Csomagolás alatt', tone: 'accent' },
    packed: { label: 'Csomagolva', tone: 'ok' },
    shipped: { label: 'Feladva', tone: 'neutral' },
    cancelled: { label: 'Törölve', tone: 'neutral' },
  },
  pick_task: {
    open: { label: 'Nyitott', tone: 'info' },
    picking: { label: 'Kiszedés alatt', tone: 'accent' },
    done: { label: 'Kész', tone: 'ok' },
  },
  handover: {
    open: { label: 'Nyitott', tone: 'info' },
    closed: { label: 'Átadva', tone: 'ok' },
  },
  return: {
    investigating: { label: 'Kivizsgálás alatt', tone: 'warn' },
    open: { label: 'Feldolgozás alatt', tone: 'info' },
    done: { label: 'Kész', tone: 'ok' },
    closed: { label: 'Lezárva rendelés nélkül', tone: 'neutral' },
    archived: { label: 'Archivált', tone: 'neutral' },
  },
  transfer: {
    open: { label: 'Nyitott', tone: 'info' },
    in_progress: { label: 'Folyamatban', tone: 'accent' },
    done: { label: 'Kész', tone: 'ok' },
    short: { label: 'Hiánnyal lezárva', tone: 'warn' },
  },
  todo: {
    open: { label: 'Nyitott', tone: 'warn' },
    closed: { label: 'Lezárva', tone: 'ok' },
  },
  request: {
    open: { label: 'Feldolgozás alatt', tone: 'warn' },
    done: { label: 'Teljesítve', tone: 'ok' },
    rejected: { label: 'Elutasítva', tone: 'danger' },
    cancelled: { label: 'Visszavonva', tone: 'neutral' },
  },
  email: {
    queued: { label: 'Küldésre vár', tone: 'info' },
    sent: { label: 'Elküldve', tone: 'ok' },
    failed: { label: 'Hiba', tone: 'danger' },
    skipped: { label: 'Nincs címzett', tone: 'neutral' },
  },
};

export const LOCATION_KINDS = {
  pallet: 'Raklaphely',
  shelf: 'Polc',
  pickface: 'Kispolc',
  quarantine: 'Karantén',
  putaway: 'Betárolásra váró zóna',
  packing: 'Csomagolóhely',
  dispatch: 'Kiadóhely',
  packaging: 'Csomagolóanyag',
  tote: 'Rekesz',
};

export const UNIT_TYPES = { pallet: 'Raklap', box: 'Doboz', piece: 'Darab' };

// Díjtételek (docs/specifikacio.md 12.): what a client pays for, the unit, the step that makes the
// ledger row. listPrice: priced at the item's own list price (packaging), not in the price table;
// manual: recorded by hand (who: the roles that may); minimum: the minimum monthly fee.
export const FEE_ITEMS = [
  { key: 'storage_pallet', label: 'Tárolás, raklaphely', unit: 'hely/nap', step: 'Éjjeli pillanatkép', note: 'A karantén hely is díjköteles.' },
  { key: 'storage_shelf', label: 'Tárolás, polchely (doboz)', unit: 'hely/nap', step: 'Éjjeli pillanatkép' },
  { key: 'storage_pickface', label: 'Tárolás, kispolc', unit: 'hely/nap', step: 'Éjjeli pillanatkép' },
  { key: 'inbound_pallet', label: 'Áruátvétel, raklap', unit: 'raklap', step: 'ÁT4', note: 'Eltéréskezelés, jegyzőkönyv, új cikk felvétele, súlymérés: díjmentes.' },
  { key: 'inbound_box', label: 'Áruátvétel, doboz', unit: 'doboz', step: 'ÁT4' },
  { key: 'inbound_piece', label: 'Áruátvétel, darab', unit: 'darab', step: 'ÁT4' },
  { key: 'order_base', label: 'Rendelés alapdíj', unit: 'rendelés', step: 'CS8', note: 'Tartalmazza az első tételt és a futárdíjat.' },
  { key: 'extra_piece', label: 'További darab', unit: 'darab', step: 'CS2', note: 'Az első tétel felett.' },
  { key: 'packaging', label: 'Csomagolóanyag', unit: 'darab', step: 'CS5', listPrice: true, note: 'Listaár (Csomagolóanyagok) + felár: az ügyfél saját felára, ha meg van adva, különben az általános (Számlázás beállításai).' },
  { key: 'return_package', label: 'Visszáru', unit: 'csomag', step: 'VR1' },
  { key: 'return_line', label: 'Visszáru tétel', unit: 'tétel', step: 'VR4' },
  { key: 'return_decision', label: 'Ügyféldöntés végrehajtása', unit: 'eset', step: 'VR7', note: 'Selejt, visszaküldés, B-áru.' },
  { key: 'inventory', label: 'Rendkívüli leltár', unit: 'tárhely', step: 'Ügyfél kérésére', manual: ['admin', 'shift_lead'], note: 'Évente egy leltár díjmentes; az ügyfél kérésére végzett mindig díjas.' },
  { key: 'custom_work', label: 'Egyedi munka', unit: 'óra', step: 'Műszakvezető rögzíti', manual: ['admin', 'shift_lead'] },
  { key: 'minimum_monthly', label: 'Minimum havi díj', unit: 'hó', step: 'Havi zárás', minimum: true, note: 'Ha a havi díjak összege kevesebb, a különbözet külön tétel.' },
];
// A correction is a ledger row with an amount, by the administrator, with a reason.
export const CORRECTION = { key: 'correction', label: 'Korrekció', unit: 'tétel', step: 'Kézi', manual: ['admin'] };
// The currencies a client can be priced and invoiced in (each has an MNB official rate).
export const CURRENCIES = ['HUF', 'EUR', 'USD', 'GBP', 'CHF', 'CZK', 'PLN', 'RON'];
// The rate a client in another currency is billed at: the MNB official (middle) rate, or the
// buying or selling rate (the middle rate less or plus the spread set in Beállítások > Számlázás).
export const FX_RATE_TYPES = { mid: 'MNB középárfolyam', buy: 'Vételi árfolyam (MNB közép − eltérés)', sell: 'Eladási árfolyam (MNB közép + eltérés)' };
// A foreign-currency invoice is made from this hour (Budapest), with the MNB rate of that day.
export const FX_INVOICE_HOUR = 15;

// What a client can get from us (Értesítések tab of the client's page). Reports go out on their
// schedule (frequencies, hour) as an attachment (formats); events when they happen. threshold: the
// one number a report needs. Defaults: the events on, the reports off until switched on.
export const NOTIFICATIONS = [
  { kind: 'stock_list', label: 'Készletlista', text: 'A teljes készlet cikkenként és helyenként, LOT-tal, lejárattal, foglalt és szabad mennyiséggel.',
    frequencies: ['daily', 'weekly', 'monthly'], formats: ['xlsx', 'csv'], defaults: { frequency: 'weekly', format: 'xlsx', hour: 6 } },
  { kind: 'daily_report', label: 'Napi záró jelentés', text: 'A nap összesítése: beérkezett és feladott rendelések csomagszámmal, nyitott és készlethiányos rendelések, átvételek, visszáruk.',
    frequencies: ['daily'], formats: ['pdf'], defaults: { frequency: 'daily', format: 'pdf', hour: 18 } },
  { kind: 'shipped_list', label: 'Feladási lista csomagszámokkal', text: 'A nap feladott rendelései futárral és csomagszámmal: az ügyfélszolgálatnak, vagy betöltéshez a webshopba.',
    frequencies: ['daily'], formats: ['xlsx', 'csv'], defaults: { frequency: 'daily', format: 'xlsx', hour: 18 } },
  { kind: 'low_stock', label: 'Fogyó készlet', text: 'Ha egy cikk szabad készlete a cikk adatlapján beállított mennyiség alá esik, hogy időben rendelhessen. Azonnal cikkenként, vagy naponta, hetente listában.',
    frequencies: ['immediate', 'daily', 'weekly'], formats: ['xlsx', 'csv'], defaults: { frequency: 'daily', format: 'xlsx', hour: 7 } },
  { kind: 'expiry', label: 'Lejáró készlet', text: 'A tételek, amelyek lejárata közelebb van, mint a cikk adatlapján beállított napszám, hogy akciózhasson vagy visszakérhesse. Csak ha van ilyen.',
    frequencies: ['daily', 'weekly', 'monthly'], formats: ['xlsx', 'csv'], defaults: { frequency: 'weekly', format: 'xlsx', hour: 7 } },
  { kind: 'monthly_summary', label: 'Havi forgalmi kimutatás', text: 'Az előző hónap számai napi bontásban: rendelések, darabok, csomagok, átvételek, visszáruk. A számla ellenőrzéséhez.',
    frequencies: ['monthly'], formats: ['pdf'], defaults: { frequency: 'monthly', format: 'pdf', hour: 7 } },
  { kind: 'receipt_notice', label: 'Átvételi értesítő', text: 'Az átvétel lezárásakor: a tételek, az eltérések, a jegyzőkönyv PDF-ben és a fotók (ÁT9).', event: true },
  { kind: 'return_notice', label: 'Visszáru értesítő', text: 'A visszáru feldolgozásakor: a tételek, a fotók és a nem értékesíthető áru döntésének kérése (VR8).', event: true },
  { kind: 'shortage_notice', label: 'Készlethiány egy rendelésnél', text: 'Ha egy rendelés készlethiány miatt nem szedhető ki; amikor készlet érkezik, magától folytatódik.', event: true },
];
export const FREQUENCIES = { daily: 'Naponta', weekly: 'Hetente (hétfő)', monthly: 'Havonta (1-jén)', immediate: 'Azonnal' };
export const REPORT_FORMATS = { xlsx: 'Excel', csv: 'CSV', pdf: 'PDF' };
export const STORAGE_MODES = { pallet: 'Raklap', box: 'Doboz', piece: 'Darabos' };
export const BARCODE_TYPES = ['EAN-13', 'EAN-8', 'ITF-14', 'egyéb'];
// The article master import (cikktörzs, CSV): [field, column, other accepted column names]. Only
// Cikkszám and Megnevezés are required.
export const PRODUCT_IMPORT_COLUMNS = [
  ['sku', 'Cikkszám', ['sku', 'cikk']],
  ['name', 'Megnevezés', ['termek_megnevezes', 'termeknev', 'nev', 'name']],
  ['barcode', 'Vonalkód', ['ean', 'vonalkod_ean']],
  ['barcode_type', 'Kódtípus', ['vonalkod_tipusa', 'vonalkod_tipus']],
  ['storage_mode', 'Tárolási mód', []],
  ['weight_g', 'Súly (g)', ['suly_g_db', 'suly']],
  ['pallet_qty', 'Teli raklap (db)', ['teli_raklap_db_raklap', 'teli_raklap', 'raklap_db']],
  ['box_qty', 'Teli doboz (db)', ['teli_doboz_db_doboz', 'teli_doboz', 'doboz_db']],
  ['length_cm', 'Hossz (cm)', ['hossz']],
  ['width_cm', 'Szélesség (cm)', ['szelesseg']],
  ['height_cm', 'Magasság (cm)', ['magassag']],
];
export const ISSUE_TYPES = { shortage: 'Hiány', surplus: 'Többlet', damaged: 'Sérült', wrong_item: 'Rossz cikk', other: 'Egyéb' };
// A partner: a client whose goods are stored, or a supplier of packaging (its BT brings packaging).
export const CLIENT_KINDS = { client: 'Ügyfél', packaging: 'Csomagolóanyag-beszállító' };
export const PACKAGING_KINDS = { box: 'Doboz', envelope: 'Boríték, tasak', filler: 'Töltőanyag' };
// The packaging import (Csomagolóanyagok > Importálás): [field, template label, other accepted headers].
export const PACKAGING_IMPORT_COLUMNS = [
  ['name', 'Megnevezés', ['nev', 'name', 'termek_megnevezes']],
  ['kind', 'Típus', ['tipus', 'kind']],
  ['size', 'Méret', ['meret_cm', 'meret_mm', 'size']],
  ['weight_g', 'Súly (g)', ['suly', 'suly_g_db', 'weight_g']],
  ['list_price', 'Listaár (nettó Ft/db)', ['listaar', 'listaar_netto', 'netto_ar_ft_db', 'netto_ar', 'ar', 'list_price']],
  ['location', 'Raktárhely', ['hely', 'helykod', 'csomagoloanyag_hely', 'location']],
  ['qty', 'Készlet (db)', ['keszlet', 'qty']],
  ['active', 'Aktív', ['aktiv', 'active']],
];

export const CARRIERS = { gls: 'GLS', dpd: 'DPD', foxpost: 'Foxpost', mpl: 'MPL (Magyar Posta)', dhl: 'DHL' };
// The heaviest package a courier takes (kg), for the warning at packing (CS5). Default values:
// change them here if the contracts say otherwise.
export const CARRIER_MAX_KG = { gls: 40, dpd: 31.5, foxpost: 25, mpl: 40, dhl: 70 };
export const WEBSHOP_PLATFORMS = { shopify: 'Shopify', woocommerce: 'WooCommerce', shoprenter: 'Shoprenter', unas: 'UNAS' };

export const MOVEMENT_REASONS = {
  receipt: 'Átvétel', putaway: 'Betárolás', pick: 'Kiszedés', ship: 'Feladás', transfer: 'Áttárolás',
  replenish: 'Utántöltés', return: 'Visszáru', quarantine: 'Karantén', adjust: 'Korrekció',
};

export const TODO_KINDS = {
  return_unmatched: 'Kivizsgálandó visszáru',
  location_short: 'Hiányos hely',
  weight_missing: 'Súly hiányzik',
  order_shortage: 'Készlethiányos rendelés',
  packing_mismatch: 'Csomagolási eltérés',
  pending_item: 'Függőben lévő átvételi tétel',
  order_cancelled: 'Kiszedés után törölt rendelés',
  return_decision: 'Döntés nem értékesíthető visszáruról',
  return_action: 'Visszáru döntés végrehajtása',
  client_request: 'Ügyfélkérés',
  packaging_low: 'Csomagolóanyag: rendelni kell',
  overweight: 'Túlsúlyos csomag: jóváhagyás',
};
// Kérések from the client portal (routes/requests.js). order: 'required' (an order not sent yet),
// 'shipped' (a parcel on its way or delivered), 'optional'.
export const REQUEST_KINDS = {
  address: { label: 'Címmódosítás', order: 'required' },
  cod: { label: 'Utánvét módosítása', order: 'required' },
  cancel: { label: 'Rendelés törlése', order: 'required' },
  return_to_sender: { label: 'Csomag visszahívása', order: 'shipped' },
  redeliver: { label: 'Újrakézbesítés', order: 'shipped' },
  damaged: { label: 'Reklamáció: sérült áru', order: 'optional' },
  missing: { label: 'Reklamáció: hiányzó vagy rossz áru', order: 'optional' },
  other: { label: 'Egyéb utasítás', order: 'optional' },
};
export const RETURN_REASONS = { damaged: 'Sérült', incomplete: 'Hiányos', opened: 'Bontott' };
