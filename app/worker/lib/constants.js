// Status labels and fixed lists of the WMS (docs/specifikacio.md, 10. Állapotok). Served to the
// browser by GET /api/meta, so the labels and chip colours are defined once.
// tone: neutral | info | accent | ok | warn | danger

export const STATUSES = {
  receipt: {
    open: { label: 'Megnyitva', tone: 'info' },
    receiving: { label: 'Átvétel alatt', tone: 'accent' },
    closed: { label: 'Lezárva', tone: 'ok' },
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

// The client's prices (Tarifák): the keys with label, unit and group, in the order the tab shows
// them; pct: a percentage (0-100). Anything else agreed is a client_tariff_items row.
export const TARIFFS = [
  { key: 'order_base', label: 'Alap rendeléskezelés', unit: 'Ft / rendelés', group: 'Rendeléskezelés' },
  { key: 'item_2', label: '2. termék', unit: 'Ft', group: 'Rendeléskezelés' },
  { key: 'item_3', label: '3. termék', unit: 'Ft', group: 'Rendeléskezelés' },
  { key: 'item_extra', label: '4. és további termék', unit: 'Ft / db', group: 'Rendeléskezelés' },
  { key: 'packaging', label: 'Csomagolóanyag', unit: 'Ft / rendelés', group: 'Rendeléskezelés' },
  { key: 'inbound_pallet', label: 'Átvétel és betárolás, raklap', unit: 'Ft / raklap', group: 'Beérkezés' },
  { key: 'inbound_box', label: 'Átvétel és betárolás, doboz', unit: 'Ft / doboz', group: 'Beérkezés' },
  { key: 'inbound_piece', label: 'Átvétel és betárolás, darab', unit: 'Ft / db', group: 'Beérkezés' },
  { key: 'return_unit', label: 'Visszáru kezelése', unit: 'Ft / csomag', group: 'Beérkezés' },
  { key: 'storage_pallet', label: 'Raklaphely', unit: 'Ft / hely / hó', group: 'Tárolás' },
  { key: 'storage_shelf', label: 'Polc', unit: 'Ft / hely / hó', group: 'Tárolás' },
  { key: 'storage_pickface', label: 'Kispolc', unit: 'Ft / hely / hó', group: 'Tárolás' },
  { key: 'hourly_work', label: 'Óradíjas munka (szettképzés, átcímkézés)', unit: 'Ft / óra', group: 'Egyéb' },
  { key: 'cod_fixed', label: 'Utánvétkezelés, fix', unit: 'Ft / utánvétes rendelés', group: 'Egyéb' },
  { key: 'cod_pct', label: 'Utánvétkezelés, arányos', unit: '% az utánvét összegéből', group: 'Egyéb', pct: true },
  { key: 'discount_handling_pct', label: 'Kedvezmény a rendeléskezelésből', unit: '%', group: 'Kedvezmény és ÁFA', pct: true },
  { key: 'discount_storage_pct', label: 'Kedvezmény a tárolásból', unit: '%', group: 'Kedvezmény és ÁFA', pct: true },
  { key: 'vat_pct', label: 'ÁFA', unit: '%', group: 'Kedvezmény és ÁFA', pct: true },
];
export const TARIFF_ITEM_KINDS = { per_unit: 'Egységár', monthly: 'Havi díj' };
export const STORAGE_MODES = { pallet: 'Raklap', box: 'Doboz', piece: 'Darabos' };
export const BARCODE_TYPES = ['EAN-13', 'EAN-8', 'ITF-14', 'egyéb'];
export const ISSUE_TYPES = { shortage: 'Hiány', surplus: 'Többlet', damaged: 'Sérült', wrong_item: 'Rossz cikk', other: 'Egyéb' };
export const PACKAGING_KINDS = { box: 'Doboz', envelope: 'Boríték', filler: 'Töltőanyag' };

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
};
export const RETURN_REASONS = { damaged: 'Sérült', incomplete: 'Hiányos', opened: 'Bontott' };
