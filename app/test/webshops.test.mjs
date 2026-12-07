// Webshop integrations.
//   1. Adapters in plain Node with a scripted fetch: mapping of the platforms' documentation
//      examples to createOrder() input, pagination, and the exact requests (auth headers, query
//      parameters, bodies) for listing and fulfilment.
//   2. The sync engine inside the Worker (test/test-worker.js, webshops.runWithMockedHttp): import
//      (MR1) with the reservation or the shortage (MR2-MR4), cursor, unknown SKU and retry,
//      de-duplication, cancellation before and after picking, fulfilment push (CS8) and retry,
//      intermediate statuses (picking started, packed) queued and sent, paused connections, locks, budget.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';
import { createHttp, readSettings, resolveShipping, fromBudapestLocal, toBudapestLocal, orderLines, WebshopError } from '../worker/integrations/webshops/common.js';
import { parseXml, buildXml } from '../worker/integrations/webshops/xml.js';
import { scriptedFetch } from '../worker/integrations/webshops/testing.js';
import * as shopify from '../worker/integrations/webshops/shopify.js';
import * as woocommerce from '../worker/integrations/webshops/woocommerce.js';
import * as shoprenter from '../worker/integrations/webshops/shoprenter.js';
import * as unas from '../worker/integrations/webshops/unas.js';

const noSleep = async () => {};
const SINCE = new Date('2026-10-15T00:00:00Z');
const json = (r) => JSON.parse(r.body);

// An adapter client with a scripted transport and an in-memory token store.
function adapter(platform, { shopUrl = '', credentials = {}, settings = {}, routes = [], token = null } = {}) {
  const { fetch, requests } = scriptedFetch(routes);
  const logs = [];
  const http = createHttp({ fetch, sleep: noSleep, log: async (e) => { logs.push(e); } });
  const store = { value: token };
  const tokens = { get: async () => store.value, set: async (t, expiresAt) => { store.value = t ? { token: t, expiresAt } : null; } };
  const client = platform.connect({ shopUrl, credentials, settings: readSettings(platform.settingFields, settings), http, tokens, sleep: noSleep });
  return { client, requests, logs, store };
}

// ---------------------------------------------------------------- fixtures

const SHOP = 'kutya.myshopify.com';
const GRAPHQL = `https://${SHOP}/admin/api/2026-10/graphql.json`;
const gql = (data) => ({ data, extensions: { cost: { requestedQueryCost: 12, actualQueryCost: 8, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1992, restoreRate: 100 } } } });
const lineNode = (id, sku, qty, extra = {}) => ({ id: `gid://shopify/LineItem/${id}`, sku, name: `Termék ${sku}`, quantity: qty, currentQuantity: qty, requiresShipping: true, ...extra });

function shopifyOrder(n, extra = {}) {
  return {
    id: `gid://shopify/Order/55500${n}`,
    legacyResourceId: `55500${n}`,
    name: `#100${n}`,
    createdAt: `2026-10-15T08:0${n}:00Z`,
    updatedAt: `2026-10-15T09:0${n}:00Z`,
    cancelledAt: null,
    test: false,
    displayFinancialStatus: 'PAID',
    displayFulfillmentStatus: 'UNFULFILLED',
    email: `vevo${n}@example.com`,
    phone: null,
    note: 'Kérem, csengessen.',
    paymentGatewayNames: ['shopify_payments'],
    presentmentCurrencyCode: 'HUF',
    customAttributes: [],
    totalOutstandingSet: { presentmentMoney: { amount: '0.0', currencyCode: 'HUF' } },
    shippingAddress: { name: 'Kiss Anna', firstName: 'Anna', lastName: 'Kiss', company: null, address1: 'Fő utca 1.', address2: '2. emelet', city: 'Budapest', zip: '1111', countryCodeV2: 'HU', phone: '+36301112222' },
    billingAddress: { name: 'Kiss Anna', phone: null },
    shippingLine: { title: 'GLS házhozszállítás', code: 'gls-home' },
    lineItems: { pageInfo: { hasNextPage: false, endCursor: 'l1' }, nodes: [lineNode(`${n}1`, 'KB-1001', 2)] },
    ...extra,
  };
}
const ordersPage = (nodes, next = null) => gql({ orders: { pageInfo: { hasNextPage: !!next, endCursor: next }, nodes } });

// The WooCommerce REST API documentation's "List all orders" example order (727), unchanged.
const WOO_727 = {
  id: 727, parent_id: 0, number: '727', order_key: 'wc_order_58d2d042d1d', created_via: 'rest-api', version: '3.0.0', status: 'processing', currency: 'USD',
  date_created: '2017-03-22T16:28:02', date_created_gmt: '2017-03-22T19:28:02', date_modified: '2017-03-22T16:28:08', date_modified_gmt: '2017-03-22T19:28:08',
  discount_total: '0.00', discount_tax: '0.00', shipping_total: '10.00', shipping_tax: '0.00', cart_tax: '1.35', total: '29.35', total_tax: '1.35', prices_include_tax: false,
  customer_id: 0, customer_ip_address: '', customer_user_agent: '', customer_note: '',
  billing: { first_name: 'John', last_name: 'Doe', company: '', address_1: '969 Market', address_2: '', city: 'San Francisco', state: 'CA', postcode: '94103', country: 'US', email: 'john.doe@example.com', phone: '(555) 555-5555' },
  shipping: { first_name: 'John', last_name: 'Doe', company: '', address_1: '969 Market', address_2: '', city: 'San Francisco', state: 'CA', postcode: '94103', country: 'US' },
  payment_method: 'bacs', payment_method_title: 'Direct Bank Transfer', transaction_id: '', date_paid: '2017-03-22T16:28:08', date_paid_gmt: '2017-03-22T19:28:08', date_completed: null, date_completed_gmt: null, cart_hash: '',
  meta_data: [{ id: 13106, key: '_download_permissions_granted', value: 'yes' }, { id: 13109, key: '_order_stock_reduced', value: 'yes' }],
  line_items: [
    { id: 315, name: 'Woo Single #1', product_id: 93, variation_id: 0, quantity: 2, tax_class: '', subtotal: '6.00', subtotal_tax: '0.45', total: '6.00', total_tax: '0.45', taxes: [{ id: 75, total: '0.45', subtotal: '0.45' }], meta_data: [], sku: '', price: 3 },
    { id: 316, name: 'Ship Your Idea &ndash; Color: Black, Size: M Test', product_id: 22, variation_id: 23, quantity: 1, tax_class: '', subtotal: '12.00', subtotal_tax: '0.90', total: '12.00', total_tax: '0.90', taxes: [{ id: 75, total: '0.9', subtotal: '0.9' }], meta_data: [{ id: 2095, key: 'pa_color', value: 'black' }, { id: 2096, key: 'size', value: 'M Test' }], sku: 'Bar3', price: 12 },
  ],
  tax_lines: [{ id: 318, rate_code: 'US-CA-STATE TAX', rate_id: 75, label: 'State Tax', compound: false, tax_total: '1.35', shipping_tax_total: '0.00', meta_data: [] }],
  shipping_lines: [{ id: 317, method_title: 'Flat Rate', method_id: 'flat_rate', total: '10.00', total_tax: '0.00', taxes: [], meta_data: [] }],
  fee_lines: [], coupon_lines: [], refunds: [],
};

// A Hungarian order in the same shape: COD, pickup point plugin meta, our SKUs.
const WOO_HU = {
  ...WOO_727, id: 812, number: '812', status: 'processing', currency: 'HUF', total: '15990',
  date_created_gmt: '2026-10-15T07:00:00', date_modified_gmt: '2026-10-15T07:30:00', customer_note: 'Délután legyen kint.',
  billing: { first_name: 'Anna', last_name: 'Kiss', company: '', address_1: 'Fő utca 1.', address_2: '', city: 'Budapest', state: '', postcode: '1111', country: 'HU', email: 'anna@example.com', phone: '+36301112222' },
  shipping: { first_name: 'Anna', last_name: 'Kiss', company: 'Kiss Bt.', address_1: 'Fő utca 1.', address_2: '3. ajtó', city: 'Budapest', state: '', postcode: '1111', country: 'HU', phone: '' },
  payment_method: 'cod', payment_method_title: 'Utánvét',
  meta_data: [{ id: 1, key: '_vp_woo_pont_point_id', value: 'HU-CS-1185' }, { id: 2, key: '_vp_woo_pont_provider', value: 'postapont_automata' }],
  line_items: [{ id: 901, name: 'Kutyatáp', quantity: 2, sku: 'KB-1001' }, { id: 902, name: 'Ajándékcsomagolás', quantity: 1, sku: 'GIFT' }],
  shipping_lines: [{ id: 903, method_title: 'Csomagautomata', method_id: 'vp_pont' }],
};

// The Shoprenter orderExtend documentation fixture (fixtures/api/order_extend/response/json/get_id.json),
// without orderTotals, coupon and addons, which the import does not read.
const SR_ORDER = {
  href: 'https://shopname.api.myshoprenter.hu/orderExtend/b3JkZXItb3JkZXJfaWQ9MTcy', id: 'b3JkZXItb3JkZXJfaWQ9MTcy', innerId: '172', invoiceId: '0', invoicePrefix: '',
  firstname: 'Test', lastname: 'Test', phone: '+36201234567', fax: '', email: 'test@test.com',
  shippingFirstname: 'Test', shippingLastname: 'Test', shippingCompany: '', shippingAddress1: 'Test street 11', shippingAddress2: '', shippingCity: 'Test', shippingPostcode: '4033',
  shippingZoneName: '', shippingCountryName: 'Hungary', shippingAddressFormat: '', shippingMethodName: 'Home delivery with courier service', shippingMethodTaxRate: '25.0000',
  shippingMethodTaxName: '25 %', shippingMethodExtension: 'wseship', shippingReceivingPointId: '0',
  paymentFirstname: 'Test', paymentLastname: 'Test', paymentCompany: '', paymentAddress1: 'Test street 11', paymentAddress2: '', paymentCity: 'Test', paymentPostcode: '4033',
  paymentZoneName: '', paymentCountryName: 'Hungary', paymentAddressFormat: '', paymentMethodName: 'Payment method', paymentMethodCode: 'cod', paymentMethodTaxRate: '0.0000',
  paymentMethodTaxName: '', paymentMethodAfter: '1', taxNumber: '', comment: 'Comment', total: '3990.0000', value: '1.00000000', couponTaxRate: '-1.0000',
  dateCreated: '2019-09-06T15:47:59', dateUpdated: '2019-09-06T15:47:59', ip: '11.11.11.11', pickPackPontShopCode: '100010', loyaltyPointsTaxRate: '-1.0000',
  shippingCountry: { href: 'https://shopname.api.myshoprenter.hu/countries/Y291bnRyeS1jb3VudHJ5X2lkPTk3', id: 'Y291bnRyeS1jb3VudHJ5X2lkPTk3', name: 'Hungary', isoCode2: 'HU', isoCode3: 'HUN', status: '1' },
  orderStatus: { href: 'https://shopname.api.myshoprenter.hu/orderStatuses/b3JkZXJTdGF0dXMtb3JkZXJfc3RhdHVzX2lkPTE=' },
  currency: { href: 'https://shopname.api.myshoprenter.hu/currencies/Y3VycmVuY3ktY3VycmVuY3lfaWQ9NA==', id: 'Y3VycmVuY3ktY3VycmVuY3lfaWQ9NA==', name: 'HUF', code: 'HUF', value: '1.00000000' },
  orderProducts: [
    { id: 'b3JkZXJQcm9kdWN0LW9yZGVyX3Byb2R1Y3RfaWQ9MTU3', name: 'Mini Tündér karkötő', sku: '997000004', price: '400.0000', total: '400.0000', stock1: '1', stock2: '0', stock3: '0', stock4: '0' },
    { id: 'b3JkZXJQcm9kdWN0LW9yZGVyX3Byb2R1Y3RfaWQ9MTg1', name: 'Shaver Ken', sku: '99400000', price: '6000.0000', total: '6000.0000', stock1: '1', stock2: '0', stock3: '0', stock4: '0' },
  ],
  externalInfo: { partner_order_id: '12345', partner_prefix: 'EMAG' },
};
const srPage = (items, page = 0, pageCount = 1) => ({
  href: `https://shopname.api.myshoprenter.hu/orderExtend?full=1&page=${page}&limit=50`, page, pageCount, limit: 50,
  next: page + 1 < pageCount ? { href: `https://shopname.api.myshoprenter.hu/orderExtend?full=1&page=${page + 1}&limit=50` } : null, items,
});
const SR_STATUS_1 = 'b3JkZXJTdGF0dXMtb3JkZXJfc3RhdHVzX2lkPTE=';
const SR_STATUS_4 = Buffer.from('orderStatus-order_status_id=4').toString('base64');

// The UNAS getOrder documentation example ("Rendelések lekérése" > Válasz), unchanged.
const UNAS_ORDERS = `<?xml version="1.0" encoding="UTF-8" ?>
<Orders>
	<Order>
	    <Action>modify</Action>
		<Key>1000-1000000</Key>
		<Date>2012.01.01 10:00:00</Date>
		<DateMod>2012.02.01 10:00:00</DateMod>
		<Lang>hu</Lang>
		<Customer>
			<Id>100000</Id>
			<Email>unas@unas.hu</Email>
			<Username></Username>
			<Contact>
				<Name><![CDATA[Kis János]]></Name>
				<Phone><![CDATA[+3699111111]]></Phone>
				<Mobile><![CDATA[+36301111111]]></Mobile>
			</Contact>
			<Addresses>
				<Invoice>
					<Name><![CDATA[Teszt János]]></Name>
					<ZIP>1111</ZIP>
					<City><![CDATA[Teszt Város]]></City>
					<Street><![CDATA[Tej út 2.]]></Street>
					<StreetName><![CDATA[Tej]]></StreetName>
					<StreetType><![CDATA[út]]></StreetType>
					<StreetNumber><![CDATA[2]]></StreetNumber>
					<County><![CDATA[]]></County>
					<Country>Magyarország</Country>
					<CountryCode>hu</CountryCode>
					<TaxNumber><![CDATA[12345678-9-00]]></TaxNumber>
					<EUTaxNumber><![CDATA[HU0123456789]]></EUTaxNumber>
					<CustomerType><![CDATA[private]]></CustomerType>
				</Invoice>
				<Shipping>
					<Name><![CDATA[Teszt János]]></Name>
					<ZIP>2222</ZIP>
					<City><![CDATA[Teszt Város]]></City>
					<Street><![CDATA[Tej út 10.]]></Street>
					<StreetName><![CDATA[Tej]]></StreetName>
					<StreetType><![CDATA[út]]></StreetType>
					<StreetNumber><![CDATA[10]]></StreetNumber>
					<County><![CDATA[]]></County>
					<Country>Magyarország</Country>
					<CountryCode>hu</CountryCode>
					<DeliveryPointID>157547</DeliveryPointID>
					<DeliveryPointGroup>gls_api_dropoffpoints</DeliveryPointGroup>
					<DeliveryPointSubGroup>csomagautomata</DeliveryPointSubGroup>
					<RecipientName>Teszt János</RecipientName>
				</Shipping>
			</Addresses>
			<Group>
				<Id>1234</Id>
				<Name><![CDATA[Törzsvásárló]]></Name>
				<ForeignID><![CDATA[12345]]></ForeignID>
			</Group>
			<Comment><![CDATA[Megjegyzés]]></Comment>
		</Customer>
		<Currency>HUF</Currency>
		<ExchangeValue>0.00290922</ExchangeValue>
		<Type><![CDATA[Garanciális]]></Type>
		<Status><![CDATA[Beérkezett]]></Status>
		<StatusDetails><![CDATA[---]]></StatusDetails>
		<StatusDateMod>2012.02.01 10:00:00</StatusDateMod>
		<StatusEmail>no</StatusEmail>
		<StatusID>123456</StatusID>
		<Authenticated>yes</Authenticated>
		<Payment>
			<Id>100</Id>
			<Name><![CDATA[Utalás]]></Name>
			<Type>transfer</Type>
			<Status>paid</Status>
			<Paid>1000</Paid>
			<Pending>500</Pending>
		</Payment>
		<Shipping>
			<Id>200</Id>
			<Name><![CDATA[Futárszolgálat]]></Name>
			<PackageNumber><![CDATA[PUDO123456789]]></PackageNumber>
			<ForeignID><![CDATA[654321]]></ForeignID>
		</Shipping>
		<Comments>
			<Comment>
				<Type>customer</Type>
				<Text><![CDATA[A vásárló megjegyzése]]></Text>
			</Comment>
			<Comment>
				<Type>customer_shipping</Type>
				<Text><![CDATA[A vásárló megjegyzése a szállító számára]]></Text>
			</Comment>
			<Comment>
				<Type>admin</Type>
				<Text><![CDATA[Az adminisztrátor megjegyzése, a vásárló nem látja]]></Text>
			</Comment>
		</Comments>
		<SumPriceGross>7620</SumPriceGross>
		<Items>
			<Item>
				<Id>1000</Id>
				<Sku>Cikkszam1</Sku>
				<Name><![CDATA[Termék név 1]]></Name>
				<Unit>db</Unit>
				<Quantity>1</Quantity>
				<PriceNet>1000</PriceNet>
				<PriceGross>1270</PriceGross>
				<Vat>27%</Vat>
			</Item>
			<Item>
				<Id>2000</Id>
				<Sku>Cikkszam2</Sku>
				<Name><![CDATA[Termék név 2]]></Name>
				<Variants>
					<Variant>
						<Id>1</Id>
						<Name><![CDATA[Szín]]></Name>
						<Value><![CDATA[Piros]]></Value>
					</Variant>
				</Variants>
				<Unit>db</Unit>
				<Quantity>1</Quantity>
				<PriceNet>2000</PriceNet>
				<PriceGross>2540</PriceGross>
				<Vat>27%</Vat>
			</Item>
			<Item>
				<Id>discount-percent</Id>
				<Sku>discount-percent</Sku>
				<Name><![CDATA[Kedvezmény (10%)]]></Name>
				<Unit>db</Unit>
				<Quantity>1</Quantity>
				<PriceNet>-1000</PriceNet>
				<PriceGross>-1270</PriceGross>
				<Vat>27%</Vat>
			</Item>
			<Item>
				<Id>shipping-cost</Id>
				<Sku>shipping-cost</Sku>
				<Name><![CDATA[Szállítási költség]]></Name>
				<Unit>db</Unit>
				<Quantity>1</Quantity>
				<PriceNet>1000</PriceNet>
				<PriceGross>1270</PriceGross>
				<Vat>27%</Vat>
			</Item>
		</Items>
	</Order>
</Orders>`;
const unasLogin = (token = 'unas-token-1') => `<?xml version="1.0" encoding="UTF-8" ?>
<Login><Token>${token}</Token><Expire>2099.01.01 10:00:00</Expire><ExpireTime>4070944800</ExpireTime><ShopId>12345</ShopId><Subscription>premium</Subscription>
<Permissions><Permission>getOrder</Permission><Permission>setOrder</Permission></Permissions>
<WebshopInfo><WebshopName>Teszt Webáruház</WebshopName></WebshopInfo><Status>ok</Status></Login>`;
const XML = { 'content-type': 'application/xml' };

// ======================================================================== adapters (plain Node)

describe('adapters (plain Node, scripted HTTP)', () => {
  test('common: carrier and courier service mapping, Budapest time, order lines', () => {
    const s = readSettings(shopify.settingFields, { carrier_map: 'GLS 12 óráig=gls:T12; MPL postán maradó=mpl:PM; Foxpost automata=foxpost', default_carrier: 'dpd' });
    assert.deepEqual(resolveShipping(s, ['GLS 12 óráig']), { carrier_code: 'gls', carrier_service: 'T12' });
    assert.deepEqual(resolveShipping(s, ['GLS 24H házhozszállítás']), { carrier_code: 'gls', carrier_service: '' }, 'a method title never becomes a paid service');
    assert.deepEqual(resolveShipping(s, ['mpl postán maradó']), { carrier_code: 'mpl', carrier_service: 'PM' });
    assert.deepEqual(resolveShipping(s, ['Magyar Posta házhoz']), { carrier_code: 'mpl', carrier_service: 'HA' });
    assert.deepEqual(resolveShipping(s, ['Átvételi pont'], { hint: 'mpl', mplMode: 'PP', pickupPointId: 'X' }), { carrier_code: 'mpl', carrier_service: 'PP' });
    assert.deepEqual(resolveShipping(s, ['Személyes átvétel']), { carrier_code: 'dpd', carrier_service: '' }, 'default carrier');
    assert.equal(fromBudapestLocal('2026-07-01T12:00:00'), '2026-07-01T10:00:00.000Z', 'summer time');
    assert.equal(fromBudapestLocal('2026.12.01 12:00:00'), '2026-12-01T11:00:00.000Z', 'winter time');
    assert.equal(toBudapestLocal(new Date('2026-10-15T00:00:00Z')), '2026-10-15T02:00:00');
    const { lines, problems } = orderLines(readSettings(shopify.settingFields, { ignore_skus: 'GIFT' }), [
      { sku: 'A', qty: 2 }, { sku: 'GIFT', qty: 1 }, { sku: '', qty: 1, name: 'Névtelen póló' }, { sku: 'B', qty: 1.5 }, { sku: 'C', qty: 0 },
    ]);
    assert.deepEqual(lines, [{ sku: 'A', qty: 2, external_line_id: '' }]);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /Névtelen póló.*nincs cikkszáma/);
    assert.match(problems[1], /B mennyisége nem egész/);
  });

  test('xml: parser and builder', () => {
    const doc = parseXml('<?xml version="1.0"?>\n<!-- c --><A x="1"><B>1 &amp; 2</B><B><![CDATA[<b>&nbsp;</b>]]></B><C/><D><E>é&#233;&#xE9;</E></D></A>');
    assert.equal(doc.name, 'A');
    assert.equal(doc.attrs.x, '1');
    assert.deepEqual(doc.all('B').map((b) => b.text()), ['1 & 2', '<b>&nbsp;</b>']);
    assert.equal(doc.text('C'), '');
    assert.equal(doc.text('D/E'), 'ééé');
    assert.equal(doc.get('X/Y'), null);
    assert.throws(() => parseXml('<A><B></A>'));
    assert.equal(buildXml('Params', { Key: 'a<b&c', List: { Item: [{ Sku: 1 }, { Sku: 2 }] }, Skip: undefined }),
      '<?xml version="1.0" encoding="UTF-8" ?>\n<Params><Key>a&lt;b&amp;c</Key><List><Item><Sku>1</Sku></Item><Item><Sku>2</Sku></Item></List></Params>');
  });

  test('shopify: orders query, mapping, filters and pagination', async () => {
    const cod = shopifyOrder(2, {
      displayFinancialStatus: 'PENDING', paymentGatewayNames: ['Cash on Delivery (COD)'],
      totalOutstandingSet: { presentmentMoney: { amount: '12990.0', currencyCode: 'HUF' } },
      customAttributes: [{ key: 'csomagpont', value: 'HU-CS-1185' }],
      shippingLine: { title: 'MPL csomagautomata', code: 'mpl-cs' },
      lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(21, 'KB-1002', 3), lineNode(22, 'GIFTCARD', 1, { requiresShipping: false }), lineNode(23, 'KB-1003', 2, { currentQuantity: 0 })] },
    });
    const { client, requests, logs } = adapter(shopify.platform, {
      shopUrl: 'https://kutya.myshopify.com/admin', credentials: { access_token: 'shpat_secret' },
      settings: { pickup_point_attribute: 'csomagpont', carrier_map: 'GLS házhozszállítás=gls' },
      routes: [
        { url: GRAPHQL, bodyIncludes: '"after":null', body: ordersPage([
          shopifyOrder(1), cod,
          shopifyOrder(3, { displayFinancialStatus: 'PENDING', paymentGatewayNames: ['Banki átutalás'] }),
          shopifyOrder(4, { cancelledAt: '2026-10-15T09:30:00Z' }),
          shopifyOrder(5, { test: true }),
          shopifyOrder(6, { lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(61, null, 1)] } }),
        ], 'c1') },
        { url: GRAPHQL, bodyIncludes: '"after":"c1"', body: ordersPage([]) },
      ],
    });
    const page1 = await client.listOrders({ since: SINCE, page: null });
    assert.equal(page1.nextPage, 'c1');
    const req = requests[0];
    assert.equal(req.method, 'POST');
    assert.equal(req.url, GRAPHQL);
    assert.equal(req.headers['x-shopify-access-token'], 'shpat_secret');
    assert.equal(req.headers['content-type'], 'application/json');
    const body = json(req);
    assert.match(body.query, /orders\(first: \$first, after: \$after, query: \$query, sortKey: UPDATED_AT\)/);
    assert.deepEqual(body.variables, { first: 10, after: null, query: "updated_at:>='2026-10-15T00:00:00Z'" });

    const [o1, o2, o3, o4, o5, o6] = page1.orders;
    assert.equal(o1.state, 'import');
    assert.equal(o1.remoteId, 'gid://shopify/Order/555001');
    assert.equal(o1.externalId, '555001');
    assert.equal(o1.number, '#1001');
    assert.equal(o1.updatedAt, '2026-10-15T09:01:00.000Z');
    assert.deepEqual(o1.input, {
      customer_name: 'Kiss Anna', company: '', email: 'vevo1@example.com', phone: '+36301112222', country: 'HU', zip: '1111', city: 'Budapest',
      address: 'Fő utca 1., 2. emelet', pickup_point_id: '', carrier_code: 'gls', carrier_service: '', cod_amount: 0, currency: 'HUF',
      note: 'Kérem, csengessen.', ordered_at: '2026-10-15T08:01:00.000Z',
    });
    assert.deepEqual(o1.lines, [{ sku: 'KB-1001', qty: 2, external_line_id: '11' }]);
    assert.equal(o2.state, 'import', 'COD orders come in while pending');
    assert.equal(o2.input.cod_amount, 12990);
    assert.equal(o2.input.pickup_point_id, 'HU-CS-1185');
    assert.equal(o2.input.carrier_code, 'mpl');
    assert.equal(o2.input.carrier_service, 'CS', 'MPL delivery mode from the method name');
    assert.deepEqual(o2.lines, [{ sku: 'KB-1002', qty: 3, external_line_id: '21' }], 'no gift card, no removed line');
    assert.deepEqual([o3.state, o3.reason], ['skip', 'Fizetési állapot: pending.']);
    assert.equal(o4.state, 'cancelled');
    assert.deepEqual([o5.state, o5.reason], ['skip', 'Teszt rendelés.']);
    assert.equal(o6.state, 'import');
    assert.match(o6.problems[0], /nincs cikkszáma/);

    const page2 = await client.listOrders({ since: SINCE, page: 'c1' });
    assert.deepEqual(page2, { orders: [], nextPage: null });
    assert.equal(json(requests[1]).variables.after, 'c1');
    assert.ok(logs.every((l) => !JSON.stringify(l).includes('shpat_secret')), 'the token is never logged');
  });

  test('shopify: more than 50 line items are read with a follow-up query', async () => {
    const big = shopifyOrder(1, { lineItems: { pageInfo: { hasNextPage: true, endCursor: 'li50' }, nodes: [lineNode(1, 'KB-1001', 1)] } });
    const { client, requests } = adapter(shopify.platform, {
      shopUrl: SHOP, credentials: { access_token: 't' },
      routes: [
        { url: GRAPHQL, bodyIncludes: 'FlOrderLines', body: gql({ order: { lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(2, 'KB-1002', 4)] } } }) },
        { url: GRAPHQL, bodyIncludes: 'FlOrders', body: ordersPage([big]) },
      ],
    });
    const { orders } = await client.listOrders({ since: SINCE });
    assert.deepEqual(orders[0].lines.map((l) => `${l.sku}x${l.qty}`), ['KB-1001x1', 'KB-1002x4']);
    assert.deepEqual(json(requests[1]).variables, { id: 'gid://shopify/Order/555001', after: 'li50' });
  });

  test('shopify: client credentials grant, token cache, refresh on 401, throttling', async () => {
    const { client, requests, store } = adapter(shopify.platform, {
      shopUrl: 'kutya', credentials: { client_id: 'cid', client_secret: 'csec' },
      routes: [
        { url: `https://${SHOP}/admin/oauth/access_token`, method: 'POST', times: 1, body: { access_token: 'shpat_new1', scope: 'read_orders', expires_in: 86399 } },
        { url: GRAPHQL, times: 1, body: { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: { requestedQueryCost: 100, throttleStatus: { currentlyAvailable: 50, restoreRate: 50 } } } } },
        { url: GRAPHQL, times: 1, body: gql({ shop: { name: 'Kutya Bolt', myshopifyDomain: SHOP } }) },
        { url: GRAPHQL, times: 1, status: 401, body: { errors: '[API] Invalid API key or access token (unrecognized login or wrong password)' } },
        { url: `https://${SHOP}/admin/oauth/access_token`, method: 'POST', times: 1, body: { access_token: 'shpat_new2', scope: 'read_orders', expires_in: 86399 } },
        { url: GRAPHQL, body: gql({ shop: { name: 'Kutya Bolt', myshopifyDomain: SHOP } }) },
      ],
    });
    assert.equal(await client.test(), `Kapcsolat rendben: Kutya Bolt (${SHOP}).`);
    const tokenReq = requests[0];
    assert.equal(tokenReq.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.equal(tokenReq.body, 'grant_type=client_credentials&client_id=cid&client_secret=csec');
    assert.equal(requests[1].headers['x-shopify-access-token'], 'shpat_new1');
    assert.equal(requests.length, 3, 'throttled once, then answered');
    assert.equal(store.value.token, 'shpat_new1');
    await client.test();
    assert.deepEqual(requests.slice(3).map((r) => [r.url.split('/').pop(), r.headers['x-shopify-access-token']]),
      [['graphql.json', 'shpat_new1'], ['access_token', undefined], ['graphql.json', 'shpat_new2']]);
    assert.ok(requests.every((r) => !r.unmatched));
  });

  test('shopify: refused token and invalid shop address', async () => {
    const { client } = adapter(shopify.platform, {
      shopUrl: SHOP, credentials: { access_token: 'bad' },
      routes: [{ url: GRAPHQL, status: 401, body: { errors: '[API] Invalid API key or access token' } }],
    });
    await assert.rejects(client.test(), (e) => e instanceof WebshopError && e.kind === 'auth' && /401/.test(e.message));
    assert.throws(() => adapter(shopify.platform, { shopUrl: 'https://kutyabolt.hu', credentials: { access_token: 't' } }), (e) => e.kind === 'config');
    const none = adapter(shopify.platform, { shopUrl: SHOP, credentials: {} });
    await assert.rejects(none.client.test(), (e) => e.kind === 'config');
  });

  test('shopify: fulfilment per location with tracking info', async () => {
    const fo = (id, loc, actions = ['CREATE_FULFILLMENT', 'HOLD']) => ({ id: `gid://shopify/FulfillmentOrder/${id}`, status: 'OPEN', assignedLocation: { location: { id: `gid://shopify/Location/${loc}` } }, supportedActions: actions.map((action) => ({ action })) });
    const { client, requests } = adapter(shopify.platform, {
      shopUrl: SHOP, credentials: { access_token: 't' },
      routes: [
        { url: GRAPHQL, bodyIncludes: 'FlFulfillmentOrders', body: gql({ order: { id: 'gid://shopify/Order/555001', displayFulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: { nodes: [fo(1, 10), fo(2, 10), fo(3, 20), { ...fo(4, 10, []), status: 'CLOSED' }] } } }) },
        { url: GRAPHQL, bodyIncludes: 'FlFulfillmentCreate', body: gql({ fulfillmentCreate: { fulfillment: { id: 'gid://shopify/Fulfillment/1', status: 'SUCCESS' }, userErrors: [] } }) },
      ],
    });
    const out = await client.fulfill({ remoteId: 'gid://shopify/Order/555001', trackingNumbers: ['00123456789'], trackingUrls: ['https://gls-group.com/HU/hu/csomagkovetes?match=00123456789'], carrierCode: 'gls', carrierName: 'GLS' });
    assert.equal(out.message, 'Teljesítve a Shopifyban.');
    assert.deepEqual(json(requests[0]).variables, { id: 'gid://shopify/Order/555001' });
    const creates = requests.filter((r) => r.body.includes('FlFulfillmentCreate')).map((r) => json(r).variables.fulfillment);
    assert.deepEqual(creates, [
      { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/1' }, { fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/2' }], notifyCustomer: true,
        trackingInfo: { company: 'GLS', number: '00123456789', url: 'https://gls-group.com/HU/hu/csomagkovetes?match=00123456789' } },
      { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/3' }], notifyCustomer: true,
        trackingInfo: { company: 'GLS', number: '00123456789', url: 'https://gls-group.com/HU/hu/csomagkovetes?match=00123456789' } },
    ]);

    const done = adapter(shopify.platform, {
      shopUrl: SHOP, credentials: { access_token: 't' }, settings: { notify_customer: false },
      routes: [{ url: GRAPHQL, bodyIncludes: 'FlFulfillmentOrders', body: gql({ order: { id: 'x', displayFulfillmentStatus: 'FULFILLED', fulfillmentOrders: { nodes: [{ ...fo(1, 10, []), status: 'CLOSED' }] } } }) }],
    });
    assert.equal((await done.client.fulfill({ remoteId: 'x', trackingNumbers: [], trackingUrls: [], carrierCode: '', carrierName: '' })).already, true);
    assert.equal(done.requests.length, 1, 'no mutation for a fulfilled order');

    const refused = adapter(shopify.platform, {
      shopUrl: SHOP, credentials: { access_token: 't' },
      routes: [
        { url: GRAPHQL, bodyIncludes: 'FlFulfillmentOrders', body: gql({ order: { id: 'x', displayFulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: { nodes: [fo(1, 10)] } } }) },
        { url: GRAPHQL, bodyIncludes: 'FlFulfillmentCreate', body: gql({ fulfillmentCreate: { fulfillment: null, userErrors: [{ field: ['fulfillment'], message: 'Fulfillment order is on hold.' }] } }) },
      ],
    });
    await assert.rejects(refused.client.fulfill({ remoteId: 'x', trackingNumbers: [], trackingUrls: [], carrierCode: '', carrierName: '' }), /on hold/);
  });

  test('woocommerce: orders request, documentation example, Hungarian COD pickup order, pagination', async () => {
    const BASE = 'https://bolt.example.hu/wp-json/wc/v3/orders';
    const { client, requests, logs } = adapter(woocommerce.platform, {
      shopUrl: 'bolt.example.hu/', credentials: { consumer_key: 'ck_abc', consumer_secret: 'cs_secret' }, settings: { ignore_skus: 'GIFT' },
      routes: [{ url: BASE, headers: { 'content-type': 'application/json', 'x-wp-total': '4', 'x-wp-totalpages': '2' },
        body: [WOO_727, WOO_HU, { ...WOO_727, id: 728, status: 'cancelled' }, { ...WOO_727, id: 729, status: 'completed' }] }],
    });
    const { orders, nextPage } = await client.listOrders({ since: SINCE, page: null });
    assert.equal(nextPage, 2);
    const u = new URL(requests[0].url);
    assert.equal(u.origin + u.pathname, BASE);
    assert.deepEqual(Object.fromEntries(u.searchParams), { modified_after: '2026-10-14T23:59:59', dates_are_gmt: 'true', orderby: 'modified', order: 'asc', per_page: '50', page: '1' });
    assert.equal(requests[0].headers.authorization, `Basic ${Buffer.from('ck_abc:cs_secret').toString('base64')}`);

    const [doc, hu, cancelled, completed] = orders;
    assert.equal(doc.state, 'import');
    assert.equal(doc.remoteId, '727');
    assert.equal(doc.updatedAt, '2017-03-22T19:28:08.000Z');
    assert.equal(doc.input.customer_name, 'John Doe');
    assert.equal(doc.input.country, 'US');
    assert.equal(doc.input.cod_amount, 0, 'bank transfer');
    assert.deepEqual(doc.lines, [{ sku: 'Bar3', qty: 1, external_line_id: '316' }]);
    assert.match(doc.problems[0], /Woo Single #1.*nincs cikkszáma/, 'the documented line without SKU is a problem');

    assert.deepEqual(hu.input, {
      customer_name: 'Kiss Anna', company: 'Kiss Bt.', email: 'anna@example.com', phone: '+36301112222', country: 'HU', zip: '1111', city: 'Budapest',
      address: 'Fő utca 1., 3. ajtó', pickup_point_id: 'HU-CS-1185', carrier_code: 'mpl', carrier_service: 'CS', cod_amount: 15990, currency: 'HUF',
      note: 'Délután legyen kint.', ordered_at: '2026-10-15T07:00:00.000Z',
    });
    assert.deepEqual(hu.lines, [{ sku: 'KB-1001', qty: 2, external_line_id: '901' }], 'ignored SKU dropped');
    assert.equal(cancelled.state, 'cancelled');
    assert.deepEqual([completed.state, completed.reason], ['skip', 'Állapot: completed.']);
    assert.ok(logs.every((l) => !JSON.stringify(l).includes('cs_secret')));
  });

  test('woocommerce: query string authentication and refused keys', async () => {
    const { client, requests, logs } = adapter(woocommerce.platform, {
      shopUrl: 'https://bolt.example.hu', credentials: { consumer_key: 'ck_abc', consumer_secret: 'cs_secret' }, settings: { query_auth: true },
      routes: [{ urlIncludes: '/wc/v3/orders', status: 401, body: { code: 'woocommerce_rest_cannot_view', message: 'Sorry, you cannot list resources.', data: { status: 401 } } }],
    });
    await assert.rejects(client.test(), (e) => e.kind === 'auth' && /woocommerce_rest_cannot_view/.test(e.message));
    const u = new URL(requests[0].url);
    assert.equal(u.searchParams.get('consumer_key'), 'ck_abc');
    assert.equal(u.searchParams.get('consumer_secret'), 'cs_secret');
    assert.equal(requests[0].headers.authorization, undefined);
    assert.ok(logs.every((l) => !l.message.includes('cs_secret')), 'query strings are not logged');
    assert.throws(() => adapter(woocommerce.platform, { shopUrl: 'http://bolt.example.hu', credentials: { consumer_key: 'a', consumer_secret: 'b' } }), /HTTPS/);
  });

  test('woocommerce: fulfilment with shipment tracking, customer note and completion, idempotent', async () => {
    const O = 'https://bolt.example.hu/wp-json/wc/v3/orders/812';
    const T = 'https://bolt.example.hu/wp-json/wc-shipment-tracking/v3/orders/812/shipment-trackings';
    const f = { remoteId: '812', trackingNumbers: ['00123456789'], trackingUrls: ['https://gls-group.com/HU/hu/csomagkovetes?match=00123456789'], carrierCode: 'gls', carrierName: 'GLS' };
    const { client, requests } = adapter(woocommerce.platform, {
      shopUrl: 'https://bolt.example.hu', credentials: { consumer_key: 'ck', consumer_secret: 'cs' }, settings: { shipment_tracking: true },
      routes: [
        { method: 'GET', url: O, body: { ...WOO_HU } },
        { method: 'GET', url: T, body: [] },
        { method: 'POST', url: T, status: 201, body: { tracking_id: 'abc' } },
        { method: 'GET', url: `${O}/notes`, body: [] },
        { method: 'POST', url: `${O}/notes`, status: 201, body: { id: 1 } },
        { method: 'PUT', url: O, body: { ...WOO_HU, status: 'completed' } },
      ],
    });
    await client.fulfill(f);
    assert.deepEqual(requests.map((r) => `${r.method} ${r.url.replace('https://bolt.example.hu/wp-json/', '')}`), [
      'GET wc/v3/orders/812', 'GET wc-shipment-tracking/v3/orders/812/shipment-trackings', 'POST wc-shipment-tracking/v3/orders/812/shipment-trackings',
      'GET wc/v3/orders/812/notes?type=customer', 'POST wc/v3/orders/812/notes', 'PUT wc/v3/orders/812',
    ]);
    const tracking = json(requests[2]);
    assert.deepEqual(Object.keys(tracking).sort(), ['custom_tracking_link', 'custom_tracking_provider', 'date_shipped', 'tracking_number']);
    assert.equal(tracking.tracking_number, '00123456789');
    assert.equal(tracking.custom_tracking_provider, 'GLS');
    assert.equal(tracking.custom_tracking_link, 'https://gls-group.com/HU/hu/csomagkovetes?match=00123456789');
    assert.match(tracking.date_shipped, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(json(requests[4]), { note: 'A csomagodat feladtuk, futár: GLS. Csomagszám: 00123456789 (https://gls-group.com/HU/hu/csomagkovetes?match=00123456789)', customer_note: true });
    assert.deepEqual(json(requests[5]), { status: 'completed' });

    // Run again after a partial failure: nothing is written twice.
    const again = adapter(woocommerce.platform, {
      shopUrl: 'https://bolt.example.hu', credentials: { consumer_key: 'ck', consumer_secret: 'cs' }, settings: { shipment_tracking: true },
      routes: [
        { method: 'GET', url: O, body: { ...WOO_HU, status: 'completed' } },
        { method: 'GET', url: T, body: [{ tracking_id: 'abc', tracking_number: '00123456789' }] },
        { method: 'GET', url: `${O}/notes`, body: [{ id: 1, note: 'A csomagodat feladtuk, futár: GLS. Csomagszám: 00123456789 (...)', customer_note: true }] },
      ],
    });
    await again.client.fulfill(f);
    assert.deepEqual(again.requests.map((r) => r.method), ['GET', 'GET', 'GET']);

    const gone = adapter(woocommerce.platform, {
      shopUrl: 'https://bolt.example.hu', credentials: { consumer_key: 'ck', consumer_secret: 'cs' },
      routes: [{ method: 'GET', url: O, body: { ...WOO_HU, status: 'refunded' } }],
    });
    await assert.rejects(gone.client.fulfill(f), /refunded/);
  });

  test('shoprenter: token, status names, orderExtend request and documentation fixture', async () => {
    const API = 'https://kutyabolt.api2.myshoprenter.hu/api';
    const mplOrder = { ...SR_ORDER, id: 'b3JkZXItb3JkZXJfaWQ9MTcz', innerId: '173', shippingMethodExtension: 'MPLPARCELMACHINE', shippingMethodName: 'MPL csomagautomata (Budapest, Fő utca 1.)', shippingMethodLocalizedName: 'MPL csomagautomata', shippingReceivingPointId: 'HU-CS-1185', paymentMethodCode: 'BANK_TRANSFER', paymentMethodName: 'Átutalás' };
    const otherStatus = { ...SR_ORDER, id: 'b3JkZXItb3JkZXJfaWQ9MTc0', innerId: '174', orderStatus: { href: `https://shopname.api.myshoprenter.hu/orderStatuses/${SR_STATUS_4}` } };
    const { client, requests, store } = adapter(shoprenter.platform, {
      shopUrl: 'https://kutyabolt.shoprenter.hu', credentials: { client_id: 'srid', client_secret: 'srsecret' },
      settings: { import_statuses: 'Függőben', default_carrier: 'gls' },
      routes: [
        { method: 'POST', url: 'https://oauth.app.shoprenter.net/kutyabolt/app/token', body: { token_type: 'Bearer', expires_in: 3600, access_token: 'eyJ.sr.token' } },
        { url: `${API}/orderStatusDescriptions`, body: { items: [
          { name: 'Függőben', orderStatus: { href: `https://shopname.api.myshoprenter.hu/orderStatuses/${SR_STATUS_1}` } },
          { name: 'Teljesítve', orderStatus: { href: `https://shopname.api.myshoprenter.hu/orderStatuses/${SR_STATUS_4}` } },
        ] } },
        { url: `${API}/orderExtend`, body: srPage([SR_ORDER, mplOrder, otherStatus], 0, 2) },
      ],
    });
    const { orders, nextPage } = await client.listOrders({ since: SINCE, page: null });
    assert.equal(nextPage, 1);
    assert.equal(requests[0].body, JSON.stringify({ grant_type: 'client_credentials', client_id: 'srid', client_secret: 'srsecret' }));
    assert.equal(store.value.token, 'eyJ.sr.token');
    const list = new URL(requests[2].url);
    assert.equal(list.origin + list.pathname, `${API}/orderExtend`);
    assert.deepEqual(Object.fromEntries(list.searchParams), { full: '1', limit: '50', page: '0', updatedAtMin: '2026-10-15T01:59:59', excludeAbandonedCart: '1', excludeStorno: '1' });
    for (const r of requests.slice(1)) {
      assert.equal(r.headers.authorization, 'Bearer eyJ.sr.token');
      assert.equal(r.headers['content-type'], 'application/json');
      assert.equal(r.headers.accept, 'application/json');
    }
    const [doc, mpl, other] = orders;
    assert.equal(doc.remoteId, 'b3JkZXItb3JkZXJfaWQ9MTcy');
    assert.equal(doc.externalId, '172');
    assert.equal(doc.updatedAt, '2019-09-06T13:47:59.000Z');
    assert.deepEqual(doc.input, {
      customer_name: 'Test Test', company: '', email: 'test@test.com', phone: '+36201234567', country: 'HU', zip: '4033', city: 'Test', address: 'Test street 11',
      pickup_point_id: '', carrier_code: 'gls', carrier_service: '', cod_amount: 3990, currency: 'HUF', note: 'Comment', ordered_at: '2019-09-06T13:47:59.000Z',
    });
    assert.deepEqual(doc.lines, [{ sku: '997000004', qty: 1, external_line_id: 'b3JkZXJQcm9kdWN0LW9yZGVyX3Byb2R1Y3RfaWQ9MTU3' }, { sku: '99400000', qty: 1, external_line_id: 'b3JkZXJQcm9kdWN0LW9yZGVyX3Byb2R1Y3RfaWQ9MTg1' }]);
    assert.deepEqual([mpl.input.carrier_code, mpl.input.carrier_service, mpl.input.pickup_point_id, mpl.input.cod_amount], ['mpl', 'CS', 'HU-CS-1185', 0]);
    assert.deepEqual([other.state, other.reason], ['skip', 'Állapot: 4.']);
  });

  test('shoprenter: empty result, unknown status, fulfilment by status change', async () => {
    const API = 'https://kutyabolt.api2.myshoprenter.hu/api';
    const empty = adapter(shoprenter.platform, {
      shopUrl: 'kutyabolt', credentials: { client_id: 'a', client_secret: 'b' }, token: { token: 'tok', expiresAt: Date.now() + 3600000 },
      routes: [{ url: `${API}/orderExtend`, status: 400, body: { error: 40008, message: 'Page not found! This Resource minimum page is 0 and maximum page is 0' } }],
    });
    assert.deepEqual(await empty.client.listOrders({ since: SINCE }), { orders: [], nextPage: null });
    assert.equal(empty.requests.length, 1, 'cached token used');

    const unknown = adapter(shoprenter.platform, {
      shopUrl: 'kutyabolt', credentials: { client_id: 'a', client_secret: 'b' }, settings: { import_statuses: 'Nincs ilyen' }, token: { token: 'tok', expiresAt: Date.now() + 3600000 },
      routes: [{ url: `${API}/orderStatusDescriptions`, body: { items: [] } }],
    });
    await assert.rejects(unknown.client.listOrders({ since: SINCE }), (e) => e.kind === 'config' && /Nincs ilyen/.test(e.message));

    const ORDER = `${API}/orders/${encodeURIComponent(SR_ORDER.id)}`;
    const f = { remoteId: SR_ORDER.id, trackingNumbers: ['CS0012345678'], trackingUrls: ['https://www.posta.hu/nyomkovetes/nyitooldal?searchvalue=CS0012345678'], carrierCode: 'mpl', carrierName: 'MPL (Magyar Posta)' };
    const ful = adapter(shoprenter.platform, {
      shopUrl: 'kutyabolt', credentials: { client_id: 'a', client_secret: 'b' }, settings: { shipped_status: '4', tracking_in_comment: true }, token: { token: 'tok', expiresAt: Date.now() + 3600000 },
      routes: [{ method: 'GET', url: ORDER, body: SR_ORDER }, { method: 'PUT', url: ORDER, body: SR_ORDER }],
    });
    await ful.client.fulfill(f);
    assert.deepEqual(json(ful.requests[1]), {
      orderStatus: { id: SR_STATUS_4 },
      comment: 'Comment\nCsomagszám (MPL (Magyar Posta)): CS0012345678 https://www.posta.hu/nyomkovetes/nyitooldal?searchvalue=CS0012345678',
    });
    const noStatus = adapter(shoprenter.platform, { shopUrl: 'kutyabolt', credentials: { client_id: 'a', client_secret: 'b' } });
    await assert.rejects(noStatus.client.fulfill(f), (e) => e.kind === 'config');
    assert.throws(() => adapter(shoprenter.platform, { shopUrl: 'https://www.kutyabolt.hu', credentials: { client_id: 'a', client_secret: 'b' } }), /rövid nevét/);
  });

  test('unas: login, getOrder request and documentation example', async () => {
    const { client, requests } = adapter(unas.platform, {
      credentials: { api_key: 'unas-secret-key' }, settings: { import_statuses: 'Beérkezett', ignore_skus: '' },
      routes: [
        { method: 'POST', url: 'https://api.unas.eu/shop/login', headers: XML, body: unasLogin() },
        { method: 'POST', url: 'https://api.unas.eu/shop/getOrder', headers: XML, body: UNAS_ORDERS },
      ],
    });
    const { orders, nextPage } = await client.listOrders({ since: SINCE, page: null });
    assert.equal(nextPage, null);
    assert.equal(requests[0].body, '<?xml version="1.0" encoding="UTF-8" ?>\n<Params><ApiKey>unas-secret-key</ApiKey><WebshopInfo>true</WebshopInfo></Params>');
    assert.equal(requests[1].headers.authorization, 'Bearer unas-token-1');
    assert.equal(requests[1].body, `<?xml version="1.0" encoding="UTF-8" ?>\n<Params><TimeModStart>${SINCE.getTime() / 1000 - 1}</TimeModStart><Order>modify_time_asc</Order><LimitNum>100</LimitNum><LimitStart>0</LimitStart></Params>`);
    const [o] = orders;
    assert.equal(o.state, 'import');
    assert.equal(o.remoteId, '1000-1000000');
    assert.equal(o.number, '1000-1000000');
    assert.equal(o.updatedAt, '2012-02-01T09:00:00.000Z');
    assert.deepEqual(o.input, {
      customer_name: 'Teszt János', company: '', email: 'unas@unas.hu', phone: '+36301111111', country: 'HU', zip: '2222', city: 'Teszt Város', address: 'Tej út 10.',
      pickup_point_id: '157547', carrier_code: 'gls', carrier_service: '', cod_amount: 0, currency: 'HUF',
      note: 'Megjegyzés\nA vásárló megjegyzése\nA vásárló megjegyzése a szállító számára', ordered_at: '2012-01-01T09:00:00.000Z',
    });
    assert.deepEqual(o.lines, [{ sku: 'Cikkszam1', qty: 1, external_line_id: '' }, { sku: 'Cikkszam2', qty: 1, external_line_id: '' }], 'discount and shipping cost lines are not goods');

    const unwanted = adapter(unas.platform, {
      credentials: { api_key: 'k' }, token: { token: 't', expiresAt: Date.now() + 3600000 },
      routes: [{ url: 'https://api.unas.eu/shop/getOrder', headers: XML, body: UNAS_ORDERS }],
    });
    const skipped = (await unwanted.client.listOrders({ since: SINCE })).orders[0];
    assert.equal(skipped.state, 'skip', 'without import statuses only open_normal orders come in');
    const cancelled = adapter(unas.platform, {
      credentials: { api_key: 'k' }, settings: { cancel_statuses: '123456' }, token: { token: 't', expiresAt: Date.now() + 3600000 },
      routes: [{ url: 'https://api.unas.eu/shop/getOrder', headers: XML, body: UNAS_ORDERS }],
    });
    assert.equal((await cancelled.client.listOrders({ since: SINCE })).orders[0].state, 'cancelled');
  });

  test('unas: a refused login is never retried, bans are recognised', async () => {
    const bad = adapter(unas.platform, {
      credentials: { api_key: 'wrong' },
      routes: [{ url: 'https://api.unas.eu/shop/login', headers: XML, body: '<?xml version="1.0" encoding="UTF-8" ?>\n<Error>Hibás API kulcs</Error>' }],
    });
    await assert.rejects(bad.client.listOrders({ since: SINCE }), (e) => e.kind === 'auth' && /Hibás API kulcs/.test(e.message));
    assert.equal(bad.requests.length, 1);
    const banned = adapter(unas.platform, {
      credentials: { api_key: 'k' }, token: { token: 't', expiresAt: Date.now() + 3600000 },
      routes: [{ url: 'https://api.unas.eu/shop/getOrder', headers: XML, body: '<?xml version="1.0" encoding="UTF-8" ?>\n<Error>Too much getOrder query, IP is banned till 02.28.2099 10:00:00</Error>' }],
    });
    await assert.rejects(banned.client.listOrders({ since: SINCE }), (e) => e.kind === 'banned' && e.retryAfter > 3600 * 1000);
  });

  test('unas: setOrder fulfilment request', async () => {
    const { client, requests } = adapter(unas.platform, {
      credentials: { api_key: 'k' }, settings: { shipped_status: 'Feladva' }, token: { token: 't', expiresAt: Date.now() + 3600000 },
      routes: [
        { url: 'https://api.unas.eu/shop/setOrder', headers: XML, body: '<?xml version="1.0" encoding="UTF-8" ?>\n<Orders><Order><Action>modify</Action><Key>1000-1000000</Key><Status>ok</Status></Order></Orders>' },
      ],
    });
    await client.fulfill({ remoteId: '1000-1000000', trackingNumbers: ['00123456789'], trackingUrls: ['https://gls-group.com/HU/hu/csomagkovetes?match=00123456789'], carrierCode: 'gls', carrierName: 'GLS' });
    assert.equal(requests[0].body, '<?xml version="1.0" encoding="UTF-8" ?>\n<Orders><Order><Action>modify</Action><Key>1000-1000000</Key><Status>Feladva</Status><StatusEmail>yes</StatusEmail>'
      + '<Shipping><PackageNumber>00123456789</PackageNumber><TrackingUrl>https://gls-group.com/HU/hu/csomagkovetes?match=00123456789</TrackingUrl></Shipping></Order></Orders>');
    const failed = adapter(unas.platform, {
      credentials: { api_key: 'k' }, token: { token: 't', expiresAt: Date.now() + 3600000 },
      routes: [{ url: 'https://api.unas.eu/shop/setOrder', headers: XML, body: '<?xml version="1.0" encoding="UTF-8" ?>\n<Orders><Order><Key>1</Key><Status>error</Status><Error>Nem létező rendelés</Error></Order></Orders>' }],
    });
    await assert.rejects(failed.client.fulfill({ remoteId: '1', trackingNumbers: ['X'], trackingUrls: [''], carrierCode: '', carrierName: '' }), /Nem létező rendelés/);
  });

  test('intermediate statuses: woocommerce reads the order first, never over a cancelled or completed one', async () => {
    const O = 'https://bolt.example.hu/wp-json/wc/v3/orders/812';
    const woo = (status, routes = []) => adapter(woocommerce.platform, {
      shopUrl: 'https://bolt.example.hu', credentials: { consumer_key: 'ck', consumer_secret: 'cs' }, settings: { picking_status: 'wc-On-Hold', packed_status: 'ready-to-ship' },
      routes: [{ method: 'GET', url: O, body: { ...WOO_HU, status } }, ...routes],
    });
    const set = woo('processing', [{ method: 'PUT', url: O, body: { ...WOO_HU, status: 'on-hold' } }]);
    assert.deepEqual(await set.client.setStage({ remoteId: '812', stage: 'picking' }), { status: 'on-hold' });
    assert.deepEqual(set.requests.map((r) => r.method), ['GET', 'PUT']);
    assert.deepEqual(json(set.requests[1]), { status: 'on-hold' }, 'without the wc- prefix, lower case');
    const already = woo('ready-to-ship');
    assert.deepEqual(await already.client.setStage({ remoteId: '812', stage: 'packed' }), { status: 'ready-to-ship', already: true });
    assert.equal(already.requests.length, 1);
    for (const status of ['cancelled', 'refunded', 'completed']) {
      const gone = woo(status);
      assert.match((await gone.client.setStage({ remoteId: '812', stage: 'packed' })).skipped, new RegExp(status));
      assert.equal(gone.requests.length, 1, `nothing written over ${status}`);
    }
    // the settings: one status, never a cancelled one
    assert.deepEqual(woocommerce.platform.checkSettings({ picking_status: 'on-hold' }), {});
    assert.deepEqual(Object.keys(woocommerce.platform.checkSettings({ picking_status: 'wc-cancelled', packed_status: 'on-hold, processing' })).sort(), ['set_packed_status', 'set_picking_status']);
  });

  test('intermediate statuses: shoprenter, unas and shopify', async () => {
    const API = 'https://kutyabolt.api2.myshoprenter.hu/api';
    const ORDER = `${API}/orders/${encodeURIComponent(SR_ORDER.id)}`;
    const SR_STATUS_2 = Buffer.from('orderStatus-order_status_id=2').toString('base64');
    const sr = (order, routes = []) => adapter(shoprenter.platform, {
      shopUrl: 'kutyabolt', credentials: { client_id: 'a', client_secret: 'b' }, settings: { picking_status: '2', shipped_status: '4', cancel_statuses: '7' },
      token: { token: 'tok', expiresAt: Date.now() + 3600000 }, routes: [{ method: 'GET', url: ORDER, body: order }, ...routes],
    });
    const set = sr(SR_ORDER, [{ method: 'PUT', url: ORDER, body: SR_ORDER }]);
    assert.deepEqual(await set.client.setStage({ remoteId: SR_ORDER.id, stage: 'picking' }), { status: '2' });
    assert.deepEqual(json(set.requests[1]), { orderStatus: { id: SR_STATUS_2 } });
    const shipped = sr({ ...SR_ORDER, orderStatus: { href: `https://shopname.api.myshoprenter.hu/orderStatuses/${SR_STATUS_4}` } });
    assert.ok((await shipped.client.setStage({ remoteId: SR_ORDER.id, stage: 'picking' })).skipped);
    assert.equal(shipped.requests.length, 1, 'a shipped order keeps its status');
    assert.ok((await sr({ ...SR_ORDER, orderStatus: { id: SR_STATUS_2 } }).client.setStage({ remoteId: SR_ORDER.id, stage: 'picking' })).already);
    assert.deepEqual(Object.keys(shoprenter.platform.checkSettings({ cancel_statuses: 'Törölt, 7', packed_status: 'törölt' })), ['set_packed_status']);

    const un = (orders, routes = [], settings = {}) => adapter(unas.platform, {
      credentials: { api_key: 'k' }, settings: { picking_status: 'Kiszedés alatt', shipped_status: 'Feladva', status_email: false, ...settings }, token: { token: 't', expiresAt: Date.now() + 3600000 },
      routes: [{ url: 'https://api.unas.eu/shop/getOrder', headers: XML, body: orders }, ...routes],
    });
    const u = un(UNAS_ORDERS, [{ url: 'https://api.unas.eu/shop/setOrder', headers: XML, body: '<?xml version="1.0" encoding="UTF-8" ?>\n<Orders><Order><Action>modify</Action><Key>1000-1000000</Key><Status>ok</Status></Order></Orders>' }]);
    assert.deepEqual(await u.client.setStage({ remoteId: '1000-1000000', stage: 'picking' }), { status: 'Kiszedés alatt' });
    assert.equal(u.requests[0].body, '<?xml version="1.0" encoding="UTF-8" ?>\n<Params><Key>1000-1000000</Key></Params>');
    assert.equal(u.requests[1].body, '<?xml version="1.0" encoding="UTF-8" ?>\n<Orders><Order><Action>modify</Action><Key>1000-1000000</Key><Status>Kiszedés alatt</Status><StatusEmail>no</StatusEmail></Order></Orders>');
    const closed = un(UNAS_ORDERS.replace('<StatusID>123456</StatusID>', '<StatusID>123456</StatusID><StatusType>close_ok</StatusType>'));
    assert.ok((await closed.client.setStage({ remoteId: '1000-1000000', stage: 'picking' })).skipped);
    assert.equal(closed.requests.length, 1);
    const cancelled = un(UNAS_ORDERS, [], { cancel_statuses: '123456' });
    assert.ok((await cancelled.client.setStage({ remoteId: '1000-1000000', stage: 'picking' })).skipped);
    assert.ok((await un(UNAS_ORDERS, [], { picking_status: 'beérkezett' }).client.setStage({ remoteId: '1000-1000000', stage: 'picking' })).already);
    await assert.rejects(un('<?xml version="1.0" encoding="UTF-8" ?>\n<Orders></Orders>').client.setStage({ remoteId: '9', stage: 'picking' }), /nem található/);

    // Shopify: a progress report on each open fulfilment order, only when switched on
    assert.equal(shopify.platform.wantsStage({ report_progress: true }), true);
    assert.equal(shopify.platform.wantsStage({ report_progress: false }), false);
    const fo = (id, actions) => ({ id: `gid://shopify/FulfillmentOrder/${id}`, status: 'OPEN', assignedLocation: { location: { id: 'gid://shopify/Location/1' } }, supportedActions: actions.map((action) => ({ action })) });
    const sh = (nodes, progress = { fulfillmentOrder: { id: 'x', status: 'IN_PROGRESS' }, userErrors: [] }) => adapter(shopify.platform, {
      shopUrl: SHOP, credentials: { access_token: 't' }, settings: { report_progress: true },
      routes: [
        { url: GRAPHQL, bodyIncludes: 'FlFulfillmentOrders', body: gql({ order: { id: 'gid://shopify/Order/555001', displayFulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: { nodes } } }) },
        { url: GRAPHQL, bodyIncludes: 'FlReportProgress', body: gql({ fulfillmentOrderReportProgress: progress }) },
      ],
    });
    const s = sh([fo(1, ['CREATE_FULFILLMENT', 'REPORT_PROGRESS']), fo(2, ['CREATE_FULFILLMENT'])]);
    assert.deepEqual(await s.client.setStage({ remoteId: 'gid://shopify/Order/555001', stage: 'packed' }), { status: 'folyamatban' });
    const reports = s.requests.filter((r) => r.body.includes('FlReportProgress')).map((r) => json(r).variables);
    assert.deepEqual(reports, [{ id: 'gid://shopify/FulfillmentOrder/1', progressReport: { reasonNotes: 'A rendelés becsomagolva, a futárra vár.' } }]);
    const none = sh([fo(1, [])]);
    assert.ok((await none.client.setStage({ remoteId: 'gid://shopify/Order/555001', stage: 'picking' })).skipped);
    assert.equal(none.requests.length, 1);
    const refused = sh([fo(1, ['REPORT_PROGRESS'])], { fulfillmentOrder: null, userErrors: [{ field: ['id'], message: 'Fulfillment order is on hold.' }] });
    await assert.rejects(refused.client.setStage({ remoteId: 'gid://shopify/Order/555001', stage: 'picking' }), /on hold/);
  });
});

// ======================================================================== sync engine (Worker)


describe('sync engine (Worker, D1)', () => {
  let srv;
  const ok = (r) => {
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.result;
  };
  const q = (sql, ...args) => srv.query(sql, ...args);
  const sqlText = (v) => `'${String(v).replace(/'/g, "''")}'`;

  async function connection({ id, client, platform, shopUrl, credentials, settings = {}, cursor = '{"since":"2026-10-15T00:00:00.000Z"}' }) {
    const enc = ok(await srv.call('crypto.encryptJson', [credentials]));
    await srv.sql(`INSERT INTO webshop_connections (id, client_id, platform, shop_url, credentials, settings, active, last_sync_cursor)
      VALUES (${id}, ${client}, '${platform}', ${sqlText(shopUrl)}, '${enc}', ${sqlText(JSON.stringify(settings))}, 1, ${sqlText(cursor)})`);
  }
  async function setCredentials(id, credentials) {
    const enc = ok(await srv.call('crypto.encryptJson', [credentials]));
    await srv.sql(`UPDATE webshop_connections SET credentials = '${enc}' WHERE id = ${id}`);
  }
  async function mocked(call, args, routes, budget) {
    const r = ok(await srv.call('webshops.runWithMockedHttp', [{ call, args, routes, budget }]));
    assert.deepEqual(r.requests.filter((x) => x.unmatched).map((x) => `${x.method} ${x.url}`), [], 'every request was expected');
    return r;
  }
  const orderOf = async (remoteId, connectionId = null) => (await q(`SELECT o.* FROM orders o JOIN webshop_orders w ON w.order_id = o.id
    WHERE w.remote_id = ? ${connectionId ? 'AND w.connection_id = ?' : ''}`, remoteId, ...(connectionId ? [connectionId] : [])))[0];
  const events = async (orderId) => (await q('SELECT text FROM order_events WHERE order_id = ? ORDER BY id', orderId)).map((e) => e.text);
  const ship = (orderId, carrier, tracking) => srv.sql(`UPDATE orders SET status = 'shipped', shipped_at = '2026-10-16T12:00:00.000Z', carrier = '${carrier}' WHERE id = ${orderId};
    INSERT INTO packages (order_id, seq, carrier, tracking_number) VALUES (${orderId}, 1, '${carrier}', '${tracking}')`);

  // Shopify connection 1 (Kutyabarát): four orders over two pages, one with an unknown SKU.
  const S1 = shopifyOrder(1, { lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(11, 'KB-1001', 2), lineNode(12, 'KB-1003', 1)] } });
  const S2 = shopifyOrder(2, {
    displayFinancialStatus: 'PENDING', paymentGatewayNames: ['Cash on Delivery (COD)'], totalOutstandingSet: { presentmentMoney: { amount: '12990.0', currencyCode: 'HUF' } },
    customAttributes: [{ key: 'foxpost_apm', value: 'HU1234' }], shippingLine: { title: 'Foxpost automata', code: 'fox' },
    lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(21, 'KB-1002', 1)] },
  });
  const S3 = shopifyOrder(3, { lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(31, 'KB-1001', 1), lineNode(32, 'KB-9999', 1)] } });
  const S4 = shopifyOrder(4, { cancelledAt: '2026-10-15T09:04:00Z' });
  const shopifyPages = (p1, p2) => [
    { url: GRAPHQL, bodyIncludes: '"after":"c1"', body: ordersPage(p2) },
    { url: GRAPHQL, bodyIncludes: 'FlOrders', body: ordersPage(p1, p2 ? 'c1' : null) },
  ];
  const gid = (n) => `gid://shopify/Order/55500${n}`;

  before(async () => {
    srv = await startServer();
    await srv.admin();
    await srv.seedBasics();
    await connection({ id: 1, client: 101, platform: 'shopify', shopUrl: SHOP, credentials: { access_token: 'shpat_good' },
      settings: { carrier_map: 'GLS házhozszállítás=gls', pickup_point_attribute: 'foxpost_apm', initial_days: 1 } });
  });
  after(async () => { await srv.stop(); });

  test('the platforms for the connection form (no stock push: not part of the process)', async () => {
    const r = ok(await srv.call('webshops.listPlatforms'));
    assert.deepEqual(r.map((p) => p.code), ['shopify', 'woocommerce', 'shoprenter', 'unas']);
    for (const p of r) {
      assert.ok(!p.settingFields.some((f) => f.key === 'stock_sync'));
      assert.ok(p.settingFields.some((f) => f.key === 'carrier_map') && p.settingFields.some((f) => f.key === 'cancel_sync'));
    }
  });

  test('MR1-MR4: imported orders are reserved FEFO or wait with a shortage; an unknown SKU waits with a clear error', async () => {
    const { result, requests } = await mocked('syncConnection', [1], shopifyPages([S1, S2], [S3, S4]));
    assert.deepEqual({ imported: result.imported, skipped: result.skipped, errors: result.errors }, { imported: 2, skipped: 1, errors: ['#1003: Ismeretlen cikkszám: KB-9999.'] });
    assert.equal(requests.length, 2);

    const o1 = await orderOf(gid(1));
    assert.deepEqual([o1.client_id, o1.status, o1.external_number, o1.carrier, o1.address, o1.source], [101, 'pickable', '#1001', 'gls', 'Fő utca 1., 2. emelet', 'shopify']);
    assert.match(o1.number, /^R-\d{4}-\d{6}$/);
    assert.match(o1.ship_date, /^\d{4}-\d{2}-\d{2}$/);
    const res1 = await q(`SELECT p.sku, r.qty, l.code, s.expiry FROM reservations r JOIN order_lines ol ON ol.id = r.order_line_id JOIN products p ON p.id = ol.product_id
      JOIN stock s ON s.id = r.stock_id JOIN locations l ON l.id = s.location_id WHERE ol.order_id = ? ORDER BY p.sku`, o1.id);
    assert.deepEqual(res1.map((x) => [x.sku, x.qty, x.code]), [['KB-1001', 2, 'A-01-01'], ['KB-1003', 1, 'A-01-02']], 'FEFO: the earlier expiry (2027-01-31) first');
    assert.match((await events(o1.id))[0], /Beérkezett a webshopból \(shopify, #1001\)/);
    assert.match((await events(o1.id))[1], /Készlet lefoglalva \(FEFO\): KB-1001 2 db: A-01-01/);

    const o2 = await orderOf(gid(2));
    assert.deepEqual([o2.status, o2.carrier, o2.pickup_point, o2.cod_amount], ['shortage', 'foxpost', 'HU1234', 12990]);
    const todo = await q("SELECT kind, status, title FROM todos WHERE ref_type = 'order' AND ref_id = ?", o2.id);
    assert.deepEqual(todo.map((t) => [t.kind, t.status]), [['order_shortage', 'open']]);
    const mail = await q("SELECT subject, status FROM emails WHERE ref_type = 'order' AND ref_id = ?", o2.id);
    assert.deepEqual(mail, [{ subject: 'Készlethiány: #1002', status: 'queued' }], 'the client is told');

    const pending = await q('SELECT remote_id, external_number, error, attempts FROM webshop_pending_orders');
    assert.deepEqual(pending, [{ remote_id: gid(3), external_number: '#1003', error: 'Ismeretlen cikkszám: KB-9999.', attempts: 1 }]);
    const [conn] = await q('SELECT last_sync_cursor, last_error FROM webshop_connections WHERE id = 1');
    assert.deepEqual(JSON.parse(conn.last_sync_cursor), { since: '2026-10-15T09:04:00.000Z' });
    assert.match(conn.last_error, /1 rendelés nem importálható.*#1003: Ismeretlen cikkszám: KB-9999/);
    const logs = await q("SELECT client_id, action, ok, message FROM integration_log WHERE system = 'shopify'");
    assert.ok(logs.length === 2 && logs.every((l) => l.client_id === 101 && l.ok === 1 && !l.message.includes('shpat_good')));
  });

  test('re-reading is safe; the waiting order is imported once its SKU exists', async () => {
    const before = (await q("SELECT COUNT(*) AS n FROM orders WHERE source = 'shopify'"))[0].n;
    const first = await mocked('syncConnection', [1], shopifyPages([S1, S2], [S4]));
    assert.deepEqual([first.result.imported, first.result.skipped], [0, 3]);
    assert.equal((await q("SELECT COUNT(*) AS n FROM orders WHERE source = 'shopify'"))[0].n, before, 'no duplicates');

    await srv.sql("INSERT INTO products (id, client_id, sku, name, storage_mode, weight_g) VALUES (1009, 101, 'KB-9999', 'Új cikk', 'piece', 100); UPDATE webshop_pending_orders SET next_attempt_at = '2000-01-01T00:00:00.000Z'");
    const second = await mocked('syncConnection', [1], shopifyPages([S1, S2], [S3, S4]));
    assert.deepEqual({ imported: second.result.imported, errors: second.result.errors }, { imported: 1, errors: [] });
    assert.equal((await orderOf(gid(3))).status, 'shortage', 'KB-9999 has no stock');
    assert.equal((await q('SELECT COUNT(*) AS n FROM webshop_pending_orders'))[0].n, 0);
    assert.equal((await q('SELECT last_error FROM webshop_connections WHERE id = 1'))[0].last_error, '');
  });

  test('BT9: stock arriving reserves the waiting orders', async () => {
    const o2 = await orderOf(gid(2));
    await srv.sql("INSERT INTO stock (client_id, product_id, location_id, lot, expiry, received_on, status, qty) VALUES (101, 1002, 20, 'M5', '2028-05-31', '2026-11-01', 'available', 10)");
    const op = await srv.userWithRole('shift_lead', 'lead@example.com');
    const r = await op.post(`/api/orders/${o2.id}/allocate`);
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'pickable');
    assert.deepEqual(r.data.lines[0].reservations.map((x) => [x.location, x.qty]), [['B-01-01', 1]]);
    assert.equal((await q("SELECT status FROM todos WHERE kind = 'order_shortage' AND ref_id = ?", o2.id))[0].status, 'closed');
  });

  test('cancelled in the shop: before picking the reservation is released, after it a to-do to put back', async () => {
    const o1 = await orderOf(gid(1));
    const o2 = await orderOf(gid(2));
    await srv.sql(`UPDATE orders SET status = 'picking' WHERE id = ${o2.id}`);
    const { result } = await mocked('syncConnection', [1], shopifyPages([
      { ...S1, cancelledAt: '2026-10-15T10:00:00Z', updatedAt: '2026-10-15T10:00:00Z' },
      { ...S2, cancelledAt: '2026-10-15T10:01:00Z', updatedAt: '2026-10-15T10:01:00Z' },
    ]));
    assert.equal(result.cancelled, 2);
    assert.equal((await orderOf(gid(1))).status, 'cancelled');
    assert.equal((await q('SELECT COUNT(*) AS n FROM reservations r JOIN order_lines l ON l.id = r.order_line_id WHERE l.order_id = ?', o1.id))[0].n, 0);
    assert.match((await events(o1.id)).slice(-1)[0], /Törölve: A rendelést törölték a webshopban \(Shopify\)\. A foglalás felszabadult\./);
    assert.deepEqual((await q("SELECT kind, status FROM todos WHERE kind = 'order_cancelled' AND ref_id = ?", o2.id)), [{ kind: 'order_cancelled', status: 'open' }]);
    await mocked('syncConnection', [1], shopifyPages([{ ...S2, cancelledAt: '2026-10-15T10:01:00Z', updatedAt: '2026-10-15T10:01:00Z' }]));
    assert.equal((await events(o2.id)).filter((e) => /törölték a webshopban/.test(e)).length, 1, 'once');
  });

  const FO_ROUTE = { url: GRAPHQL, bodyIncludes: 'FlFulfillmentOrders', body: gql({ order: { id: 'x', displayFulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: { nodes: [
    { id: 'gid://shopify/FulfillmentOrder/31', status: 'OPEN', assignedLocation: { location: { id: 'gid://shopify/Location/1' } }, supportedActions: [{ action: 'CREATE_FULFILLMENT' }] },
  ] } } }) };
  const CREATE_OK = { url: GRAPHQL, bodyIncludes: 'FlFulfillmentCreate', body: gql({ fulfillmentCreate: { fulfillment: { id: 'gid://shopify/Fulfillment/1', status: 'SUCCESS' }, userErrors: [] } }) };

  test('CS8: shipped orders go back with the parcel number, carrier and tracking URL', async () => {
    const o3 = await orderOf(gid(3));
    await ship(o3.id, 'gls', '00123456789');
    await srv.sql("INSERT INTO orders (id, number, client_id, source, customer_name, status, ship_date) VALUES (9001, 'R-2026-900001', 101, 'manual', 'Kézi Rendelés', 'shipped', '2026-10-16')");
    const { result, requests } = await mocked('pushFulfillments', [[o3.id, 9001]], [FO_ROUTE, CREATE_OK]);
    assert.equal(result.fulfilled, 1);
    assert.equal(requests.length, 2, 'the manual order is not a webshop order');
    assert.deepEqual(json(requests[1]).variables.fulfillment.trackingInfo, { company: 'GLS', number: '00123456789', url: 'https://gls-group.com/HU/hu/csomagkovetes?match=00123456789' });
    assert.ok((await orderOf(gid(3))).fulfillment_synced_at);
    assert.equal((await events(o3.id)).slice(-1)[0], 'Feladás visszaküldve a webshopba (Shopify), csomagszám: 00123456789.');
    assert.equal((await mocked('pushFulfillments', [[o3.id]], [])).requests.length, 0, 'already sent');
  });

  test('CS8: a refused push is recorded and retried by the next sync', async () => {
    await mocked('syncConnection', [1], shopifyPages([shopifyOrder(5, { lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(51, 'KB-1003', 1)] } })]));
    const o5 = await orderOf(gid(5));
    await ship(o5.id, 'foxpost', 'FOX123');
    const refused = { url: GRAPHQL, bodyIncludes: 'FlFulfillmentCreate', body: gql({ fulfillmentCreate: { fulfillment: null, userErrors: [{ field: ['fulfillment'], message: 'Fulfillment order is on hold.' }] } }) };
    const first = await mocked('pushFulfillments', [[o5.id]], [FO_ROUTE, refused]);
    assert.equal(first.result.fulfilled, 0);
    const [w] = await q('SELECT fulfillment_attempts, fulfillment_error FROM webshop_orders WHERE order_id = ?', o5.id);
    assert.equal(w.fulfillment_attempts, 1);
    assert.match(w.fulfillment_error, /on hold/);
    await srv.sql(`UPDATE webshop_orders SET fulfillment_next_at = '2000-01-01T00:00:00.000Z' WHERE order_id = ${o5.id}`);
    const later = await mocked('syncConnection', [1], [...shopifyPages([]), FO_ROUTE, CREATE_OK]);
    assert.equal(later.result.fulfilled, 1);
    const create = later.requests.find((r) => r.body.includes('FlFulfillmentCreate'));
    assert.deepEqual(json(create).variables.fulfillment.trackingInfo, { company: 'Foxpost', number: 'FOX123', url: 'https://foxpost.hu/csomagkovetes/?code=FOX123' });
  });

  test('budget: a run stops gracefully and the next one continues', async () => {
    await connection({ id: 2, client: 102, platform: 'shopify', shopUrl: 'konyha.myshopify.com', credentials: { access_token: 'shpat_konyha' } });
    const K = 'https://konyha.myshopify.com/admin/api/2026-10/graphql.json';
    const nodes = [1, 2, 3, 4, 5].map((n) => shopifyOrder(n, { id: `gid://shopify/Order/77700${n}`, legacyResourceId: `77700${n}`, lineItems: { pageInfo: { hasNextPage: false }, nodes: [lineNode(n, 'KG-2002', 1)] } }));
    const small = await mocked('syncConnection', [2], [{ url: K, body: ordersPage(nodes) }], 120);
    assert.equal(small.result.partial, true);
    assert.ok(small.result.imported >= 1 && small.result.imported < 5, `imported ${small.result.imported}`);
    const rest = await mocked('syncConnection', [2], [{ url: K, body: ordersPage(nodes) }]);
    assert.equal(rest.result.imported, 5 - small.result.imported);
    assert.equal((await q("SELECT COUNT(*) AS n FROM orders WHERE client_id = 102 AND source = 'shopify'"))[0].n, 5);
  });

  test('paused connections and locks; testConnection', async () => {
    await setCredentials(2, { access_token: 'shpat_revoked' });
    const K = 'https://konyha.myshopify.com/admin/api/2026-10/graphql.json';
    const refused = await mocked('syncConnection', [2], [{ url: K, status: 401, body: { errors: '[API] Invalid API key or access token' } }]);
    assert.match(refused.result.errors[0], /401/);
    const cron = await mocked('syncAll', [], shopifyPages([]));
    assert.ok(cron.requests.every((r) => r.url.startsWith(`https://${SHOP}/`)));
    assert.match(cron.result.find((r) => r.id === 2).errors[0], /szünetel/);
    await setCredentials(2, { access_token: 'shpat_new' });
    const fixed = await mocked('syncAll', [], [...shopifyPages([]), { url: K, body: ordersPage([]) }]);
    assert.deepEqual(fixed.result.find((r) => r.id === 2).errors, []);

    await srv.sql("UPDATE webshop_connection_state SET lock_until = '2099-01-01T00:00:00.000Z' WHERE connection_id = 2");
    const locked = await mocked('syncConnection', [2], []);
    assert.match(locked.result.errors[0], /már fut egy szinkron/);
    await srv.sql('UPDATE webshop_connection_state SET lock_until = NULL WHERE connection_id = 2');

    const good = await mocked('testConnection', [1], [{ url: GRAPHQL, body: gql({ shop: { name: 'Kutyabarát', myshopifyDomain: SHOP } }) }]);
    assert.deepEqual(good.result, { ok: true, message: `Kapcsolat rendben: Kutyabarát (${SHOP}).` });
    assert.deepEqual(ok(await srv.call('webshops.testConnection', [999])), { ok: false, message: 'A webshop kapcsolat nem található.' });
  });

  test('woocommerce: two shops with the same order ids are two orders; completion with a customer note', async () => {
    const order = { ...WOO_HU, id: 727, number: '727', meta_data: [], shipping_lines: [{ id: 1, method_title: 'GLS futár', method_id: 'flat_rate' }], line_items: [{ id: 1, name: 'Csont', quantity: 1, sku: 'KB-1003' }] };
    const list = (host) => ({ url: `https://${host}/wp-json/wc/v3/orders`, headers: { 'content-type': 'application/json', 'x-wp-totalpages': '1' }, body: [order] });
    await connection({ id: 5, client: 101, platform: 'woocommerce', shopUrl: 'https://bolt.example.hu', credentials: { consumer_key: 'ck_1', consumer_secret: 'cs_1' } });
    await connection({ id: 6, client: 101, platform: 'woocommerce', shopUrl: 'https://bolt.example.sk', credentials: { consumer_key: 'ck_2', consumer_secret: 'cs_2' } });
    assert.equal((await mocked('syncConnection', [5], [list('bolt.example.hu')])).result.imported, 1);
    assert.equal((await mocked('syncConnection', [6], [list('bolt.example.sk')])).result.imported, 1);
    assert.equal((await mocked('syncConnection', [6], [list('bolt.example.sk')])).result.imported, 0);
    const o = await orderOf('727', 5);
    assert.equal(o.carrier, 'gls', 'carrier recognised from the method name');
    await ship(o.id, 'gls', '00123456789');
    const O = 'https://bolt.example.hu/wp-json/wc/v3/orders/727';
    const push = await mocked('pushFulfillments', [[o.id]], [
      { method: 'GET', url: O, body: order },
      { method: 'GET', url: `${O}/notes`, body: [] },
      { method: 'POST', url: `${O}/notes`, status: 201, body: { id: 5 } },
      { method: 'PUT', url: O, body: { ...order, status: 'completed' } },
    ]);
    assert.equal(push.result.fulfilled, 1);
    assert.deepEqual(json(push.requests[2]), { note: 'A csomagodat feladtuk, futár: GLS. Csomagszám: 00123456789 (https://gls-group.com/HU/hu/csomagkovetes?match=00123456789)', customer_note: true });
  });

  test('shoprenter and unas: import and status change on shipping', async () => {
    await srv.sql("INSERT INTO products (id, client_id, sku, name, storage_mode) VALUES (1010, 101, '997000004', 'Karkötő', 'piece'), (1011, 101, '99400000', 'Borotva', 'piece')");
    await connection({ id: 7, client: 101, platform: 'shoprenter', shopUrl: 'kutyabolt', credentials: { client_id: 'srid', client_secret: 'srsecret' },
      settings: { import_statuses: '1', shipped_status: '4', default_carrier: 'gls' } });
    const API = 'https://kutyabolt.api2.myshoprenter.hu/api';
    const TOKEN = { method: 'POST', url: 'https://oauth.app.shoprenter.net/kutyabolt/app/token', body: { token_type: 'Bearer', expires_in: 3600, access_token: 'sr-token' } };
    const r = await mocked('syncConnection', [7], [TOKEN, { url: `${API}/orderExtend`, body: srPage([SR_ORDER]) }]);
    assert.deepEqual([r.result.imported, r.result.errors], [1, []]);
    const so = await orderOf(SR_ORDER.id, 7);
    assert.deepEqual([so.cod_amount, so.carrier, so.status], [3990, 'gls', 'shortage']);
    await ship(so.id, 'gls', 'GLS77');
    const ORDER = `${API}/orders/${encodeURIComponent(SR_ORDER.id)}`;
    const push = await mocked('pushFulfillments', [[so.id]], [{ method: 'GET', url: ORDER, body: SR_ORDER }, { method: 'PUT', url: ORDER, body: SR_ORDER }]);
    assert.equal(push.result.fulfilled, 1);
    assert.deepEqual(json(push.requests[1]), { orderStatus: { id: SR_STATUS_4 } });

    await connection({ id: 3, client: 101, platform: 'unas', shopUrl: 'https://teszt.unas.hu', credentials: { api_key: 'unas-good' },
      settings: { import_statuses: 'Beérkezett', shipped_status: 'Feladva', status_email: false } });
    const LOGIN = { url: 'https://api.unas.eu/shop/login', headers: XML, body: unasLogin() };
    const ORDERS = { url: 'https://api.unas.eu/shop/getOrder', headers: XML, body: UNAS_ORDERS.replace('Cikkszam1', 'KB-1001').replace('Cikkszam2', 'KB-1003') };
    const u = await mocked('syncConnection', [3], [LOGIN, ORDERS]);
    assert.deepEqual([u.result.imported, u.result.errors], [1, []]);
    const uo = await orderOf('1000-1000000', 3);
    assert.deepEqual([uo.pickup_point, uo.carrier, uo.customer_name], ['157547', 'gls', 'Teszt János']);
    await ship(uo.id, 'gls', '00123456789');
    const up = await mocked('pushFulfillments', [[uo.id]], [{ url: 'https://api.unas.eu/shop/setOrder', headers: XML, body: '<?xml version="1.0" encoding="UTF-8" ?>\n<Orders><Order><Action>modify</Action><Key>1000-1000000</Key><Status>ok</Status></Order></Orders>' }]);
    assert.equal(up.result.fulfilled, 1);
    assert.match(up.requests[0].body, /<Key>1000-1000000<\/Key><Status>Feladva<\/Status><StatusEmail>no<\/StatusEmail><Shipping><PackageNumber>00123456789<\/PackageNumber>/);
  });

  test('intermediate statuses: set on the client page, queued when picking starts, sent and retried by the sync, never after shipping', async () => {
    const admin = await srv.admin();
    // the client page Webshop card: one status, never a cancel status
    const bad = await admin.patch('/api/webshops/6', { settings: { picking_status: 'cancelled' } });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error.fields.set_picking_status, /törölt rendelést/);
    const good = await admin.patch('/api/webshops/6', { settings: { picking_status: 'on-hold', packed_status: 'wc-ready-to-ship' } });
    assert.equal(good.status, 200, JSON.stringify(good.data));
    const page = (await admin.get('/api/clients/101')).data;
    const card = page.webshops.find((w) => w.id === 6);
    assert.deepEqual(card.feedback.filter((f) => f.type === 'text').map((f) => [f.key, f.value]), [['picking_status', 'on-hold'], ['packed_status', 'wc-ready-to-ship']]);
    assert.ok(card.feedback.some((f) => f.key === 'push_fulfillment' && f.value === true));
    assert.equal(card.settings, undefined, 'only the write-back settings go to the page');
    assert.equal((await admin.patch('/api/webshops/6', { settings: { ignore_skus: 'AJANDEK' } })).status, 200);
    assert.equal(JSON.parse((await q('SELECT settings FROM webshop_connections WHERE id = 6'))[0].settings).picking_status, 'on-hold', 'one field changed, the rest kept');

    // picking starts while the connection is off: the status waits, the operator does not
    await srv.sql('UPDATE webshop_connections SET active = 0 WHERE id = 6');
    const o = await orderOf('727', 6);
    await srv.sql(`UPDATE orders SET status = 'pickable' WHERE id = ${o.id}`);
    const op = await srv.userWithRole('operator', 'stage-op@example.com');
    const started = await op.post('/api/picking', { order_id: o.id });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    const stageOf = async () => (await q('SELECT stage, stage_sent, stage_attempts, stage_error FROM webshop_orders WHERE order_id = ?', o.id))[0];
    assert.deepEqual(await stageOf(), { stage: 'picking', stage_sent: '', stage_attempts: 0, stage_error: '' });

    // back on: the shop gets it (after reading the order)
    await srv.sql('UPDATE webshop_connections SET active = 1 WHERE id = 6');
    const O = 'https://bolt.example.sk/wp-json/wc/v3/orders/727';
    const sent = await mocked('pushStages', [[o.id]], [{ method: 'GET', url: O, body: { ...WOO_HU, id: 727, status: 'processing' } }, { method: 'PUT', url: O, body: { ...WOO_HU, id: 727, status: 'on-hold' } }]);
    assert.equal(sent.result.staged, 1);
    assert.deepEqual(json(sent.requests[1]), { status: 'on-hold' });
    assert.deepEqual(await stageOf(), { stage: '', stage_sent: 'picking', stage_attempts: 0, stage_error: '' });
    assert.equal((await events(o.id)).slice(-1)[0], 'A kiszedés indulása visszajelezve a webshopba (WooCommerce): on-hold.');
    assert.equal((await mocked('pushStages', [[o.id]], [])).requests.length, 0, 'sent once');

    // packed: refused once, retried by the next sync of the connection
    await srv.sql(`UPDATE webshop_orders SET stage = 'packed' WHERE order_id = ${o.id}`);
    const refused = await mocked('pushStages', [[o.id]], [
      { method: 'GET', url: O, body: { ...WOO_HU, id: 727, status: 'on-hold' } },
      { method: 'PUT', url: O, status: 400, body: { code: 'woocommerce_rest_invalid_status', message: 'Érvénytelen állapot.' } },
    ]);
    assert.equal(refused.result.staged, 0);
    const w = await stageOf();
    assert.deepEqual([w.stage, w.stage_attempts], ['packed', 1]);
    assert.match(w.stage_error, /Érvénytelen állapot/);
    assert.match((await events(o.id)).slice(-1)[0], /^A csomagolás nem ment vissza a webshopba: .*Később újrapróbáljuk\.$/);
    await srv.sql(`UPDATE webshop_orders SET stage_next_at = '2000-01-01T00:00:00.000Z' WHERE order_id = ${o.id}`);
    const later = await mocked('syncConnection', [6], [
      { url: 'https://bolt.example.sk/wp-json/wc/v3/orders', headers: { 'content-type': 'application/json', 'x-wp-totalpages': '1' }, body: [] },
      { method: 'GET', url: O, body: { ...WOO_HU, id: 727, status: 'on-hold' } },
      { method: 'PUT', url: O, body: { ...WOO_HU, id: 727, status: 'ready-to-ship' } },
    ]);
    assert.equal(later.result.staged, 1);
    assert.deepEqual(json(later.requests.find((r) => r.method === 'PUT')), { status: 'ready-to-ship' });
    assert.equal((await stageOf()).stage_sent, 'packed');

    // shipped meanwhile: a waiting stage is dropped without a request
    await srv.sql(`UPDATE webshop_orders SET stage = 'packed', stage_sent = 'picking' WHERE order_id = ${o.id}`);
    await ship(o.id, 'gls', 'GLS-STAGE');
    assert.equal((await mocked('pushStages', [[o.id]], [])).requests.length, 0);
    assert.equal((await stageOf()).stage, '');
  });
  // ------------------------------------------------------------ articles from the webshop
  const variant = (sku, { title = 'Default Title', product = 'Termék', only = true, barcode = null, weight = null, ship = true, status = 'ACTIVE' } = {}) => ({
    sku, title, barcode,
    product: { title: product, status, hasOnlyDefaultVariant: only, isGiftCard: false },
    inventoryItem: { requiresShipping: ship, measurement: { weight: weight ? { unit: weight[1], value: weight[0] } : null } },
  });
  const variantsPage = (nodes, next = null) => gql({ productVariants: { pageInfo: { hasNextPage: !!next, endCursor: next }, nodes } });

  test('articles from the webshop: new ones added, known ones named, weight and size only where empty, codes, skips, duplicates', async () => {
    const page1 = [
      variant('KB-1001', { product: 'Prémium kutyatáp 12 kg', weight: [12, 'KILOGRAMS'] }), // unchanged: its own weight stays
      variant('KB-1003', { product: 'Rágócsont, 3 db', weight: [450, 'GRAMS'] }), // its empty weight filled
      variant('NEW-1', { product: 'Póló', title: 'Piros / XL', only: false, barcode: '036000291452', weight: [0.5, 'POUNDS'] }),
      variant('', { product: 'Névtelen' }),
      variant('GIFT-1', { product: 'Ajándékkártya', ship: false }),
    ];
    const page2 = [variant('NEW-2', { product: 'Póló', title: 'Kék', only: false, barcode: 'ABC 123' }), variant('NEW-1', { product: 'Másik' })];
    const routes = [
      { url: GRAPHQL, bodyIncludes: '"after":"v1"', body: variantsPage(page2) },
      { url: GRAPHQL, bodyIncludes: 'FlVariants', body: variantsPage(page1, 'v1') },
    ];
    const { result } = await mocked('importProducts', [1], routes);
    assert.deepEqual({ ...result, errors: result.errors.length }, { created: 2, updated: 1, skipped: 2, codes: 2, errors: 1, done: true });
    assert.match(result.errors[0], /NEW-1: ez a cikkszám több terméknél is szerepel/);
    const rows = await q("SELECT sku, name, weight_g FROM products WHERE client_id = 101 AND sku IN ('KB-1001', 'KB-1003', 'NEW-1', 'NEW-2') ORDER BY sku");
    assert.deepEqual(rows.map((r) => [r.sku, r.name, r.weight_g]), [
      ['KB-1001', 'Prémium kutyatáp 12 kg', 12100], ['KB-1003', 'Rágócsont, 3 db', 450], ['NEW-1', 'Póló - Piros / XL', 227], ['NEW-2', 'Póló - Kék', null]]);
    const codes = await q("SELECT p.sku, b.code, b.type FROM barcodes b JOIN products p ON p.id = b.product_id WHERE p.sku IN ('NEW-1', 'NEW-2') ORDER BY p.sku");
    assert.deepEqual(codes.map((c) => [c.sku, c.code, c.type]), [['NEW-1', '0036000291452', 'EAN-13'], ['NEW-2', 'ABC123', 'egyéb']], 'a UPC-A as EAN-13, an odd code as "egyéb"');
    const conn = (await q('SELECT products_synced_at, products_cursor, products_error FROM webshop_connections WHERE id = 1'))[0];
    assert.ok(conn.products_synced_at);
    assert.equal(conn.products_cursor, '');
    assert.match(conn.products_error, /^1 cikk nem jött át: NEW-1/);

    // again: nothing new, nothing counted as updated
    const again = await mocked('importProducts', [1], routes);
    assert.deepEqual([again.result.created, again.result.updated, again.result.codes], [0, 0, 0]);
  });

  test('articles from the webshop: a failing page is taken again on the next run; off in the settings: no hourly run', async () => {
    await srv.sql("UPDATE webshop_connections SET products_synced_at = NULL, products_cursor = '' WHERE id = 1");
    // the other shops of the earlier tests were read a moment ago: only this one is due
    await srv.sql(`UPDATE webshop_connections SET products_synced_at = '${new Date().toISOString()}' WHERE id <> 1`);
    const failing = [
      { url: GRAPHQL, bodyIncludes: '"after":"v1"', status: 500, body: { errors: 'boom' } },
      { url: GRAPHQL, bodyIncludes: 'FlVariants', body: variantsPage([variant('NEW-3', { product: 'Sapka' })], 'v1') },
    ];
    const r1 = await mocked('importProducts', [1], failing);
    assert.equal(r1.result.done, false);
    assert.equal(r1.result.created, 1, 'the first page is kept');
    const conn = (await q('SELECT products_synced_at, products_cursor FROM webshop_connections WHERE id = 1'))[0];
    assert.deepEqual([conn.products_synced_at, JSON.parse(conn.products_cursor)], [null, { page: 'v1' }]);
    // the hourly job goes on from page 2 only
    const r2 = await mocked('importAllProducts', [], [{ url: GRAPHQL, bodyIncludes: '"after":"v1"', body: variantsPage([variant('NEW-4', { product: 'Sál' })]) }]);
    assert.equal(r2.requests.length, 1);
    assert.deepEqual(r2.result.map((x) => [x.id, x.created, x.done]), [[1, 1, true]]);
    // read a moment ago: not due yet; off in the settings: never
    assert.equal((await mocked('importAllProducts', [], [])).requests.length, 0);
    await srv.sql("UPDATE webshop_connections SET products_synced_at = '2020-01-01T00:00:00.000Z' WHERE id = 1");
    await srv.sql(`INSERT INTO settings (key, value) VALUES ('rules', '{"cutoff":"14:00","putaway_hours":24,"product_import_hours":0}')
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
    assert.equal((await mocked('importAllProducts', [], [])).requests.length, 0);
  });
});

// ======================================================================== articles: adapters

describe('webshop articles (adapters)', () => {
  test('woocommerce: products and variants, units from the settings, EAN, skips', async () => {
    const API = 'https://bolt.example.hu/wp-json/wc/v3';
    const { client, requests } = adapter(woocommerce.platform, {
      shopUrl: 'bolt.example.hu', credentials: { consumer_key: 'ck_abc', consumer_secret: 'cs_secret' },
      routes: [
        { url: `${API}/settings/products`, body: [{ id: 'woocommerce_weight_unit', value: 'g' }, { id: 'woocommerce_dimension_unit', value: 'mm' }] },
        { url: `${API}/products/50/variations`, headers: { 'content-type': 'application/json', 'x-wp-totalpages': '1' }, body: [
          { id: 51, sku: 'POLO-S', global_unique_id: '5990000099999', weight: '180', dimensions: { length: '', width: '', height: '' }, attributes: [{ name: 'Szín', option: 'Piros' }, { name: 'Méret', option: 'S' }] },
          { id: 52, sku: 'POLO', weight: '180', dimensions: {}, attributes: [{ option: 'Kék' }] }] },
        { url: `${API}/products`, headers: { 'content-type': 'application/json', 'x-wp-totalpages': '3' }, body: [
          { id: 40, type: 'simple', sku: 'TAL-1', name: 'Tál', global_unique_id: '', weight: '1250', dimensions: { length: '200', width: '150', height: '75' } },
          { id: 50, type: 'variable', sku: 'POLO', name: 'Póló', variations: [51, 52] },
          { id: 60, type: 'simple', sku: 'EBOOK', name: 'E-könyv', virtual: true, downloadable: true },
          { id: 70, type: 'grouped', sku: 'CSOMAG', name: 'Csomag' }] },
      ],
    });
    const { products, nextPage } = await client.listProducts({ page: null });
    assert.equal(nextPage, 2);
    assert.deepEqual(products, [
      { sku: 'TAL-1', name: 'Tál', barcode: '', weight_g: 1250, length_cm: 20, width_cm: 15, height_cm: 7.5, skip: false },
      { sku: 'POLO-S', name: 'Póló - Piros / S', barcode: '5990000099999', weight_g: 180, length_cm: null, width_cm: null, height_cm: null, skip: false },
      { sku: '', name: 'Póló - Kék', barcode: '', weight_g: 180, length_cm: null, width_cm: null, height_cm: null, skip: false },
      { sku: 'EBOOK', name: 'E-könyv', barcode: '', weight_g: null, length_cm: null, width_cm: null, height_cm: null, skip: true },
      { sku: 'CSOMAG', name: 'Csomag', barcode: '', weight_g: null, length_cm: null, width_cm: null, height_cm: null, skip: true },
    ]);
    const u = new URL(requests.find((r) => r.url.includes('/products?')).url);
    assert.deepEqual(Object.fromEntries(u.searchParams), { per_page: '50', page: '1', orderby: 'id', order: 'asc' });
    // a key that may not read the settings: kg and cm
    const plain = adapter(woocommerce.platform, {
      shopUrl: 'bolt.example.hu', credentials: { consumer_key: 'ck_abc', consumer_secret: 'cs_secret' },
      routes: [{ url: `${API}/settings/products`, status: 403, body: { code: 'woocommerce_rest_cannot_view', message: 'no' } },
        { url: `${API}/products`, headers: { 'content-type': 'application/json', 'x-wp-totalpages': '1' }, body: [{ id: 1, type: 'simple', sku: 'A', name: 'A', weight: '1,5', dimensions: { length: '10' } }] }],
    });
    const r = await plain.client.listProducts({ page: 1 });
    assert.deepEqual([r.products[0].weight_g, r.products[0].length_cm, r.nextPage], [1500, 10, null]);
  });

  test('shopify: variants query and mapping', async () => {
    const { client, requests } = adapter(shopify.platform, {
      shopUrl: SHOP, credentials: { access_token: 'shpat_secret' },
      routes: [{ url: GRAPHQL, body: gql({ productVariants: { pageInfo: { hasNextPage: true, endCursor: 'c9' }, nodes: [
        { sku: 'KB-1', title: 'Default Title', barcode: '5990000010015', product: { title: 'Kutyatáp', status: 'ACTIVE', hasOnlyDefaultVariant: true, isGiftCard: false },
          inventoryItem: { requiresShipping: true, measurement: { weight: { unit: 'KILOGRAMS', value: 2 } } } },
        { sku: 'OLD', title: 'Kék', barcode: null, product: { title: 'Régi', status: 'ARCHIVED', hasOnlyDefaultVariant: false, isGiftCard: false },
          inventoryItem: { requiresShipping: true, measurement: { weight: null } } }] } }) }],
    });
    const { products, nextPage } = await client.listProducts({ page: null });
    assert.equal(nextPage, 'c9');
    assert.deepEqual(products, [{ sku: 'KB-1', name: 'Kutyatáp', barcode: '5990000010015', weight_g: 2000, skip: false }, { sku: 'OLD', name: 'Régi - Kék', barcode: '', weight_g: null, skip: true }]);
    assert.deepEqual(json(requests[0]).variables, { first: 100, after: null });
    assert.match(json(requests[0]).query, /productVariants\(first: \$first, after: \$after\)/);
  });

  test('shoprenter: Hungarian name, units by class, gtin, not shipped left out, empty page', async () => {
    const API = 'https://kutyabolt.api2.myshoprenter.hu/api';
    const link = (path) => ({ href: `${API}/${path}` });
    const { client, requests } = adapter(shoprenter.platform, {
      shopUrl: 'kutyabolt', credentials: { client_id: 'srid', client_secret: 'srsecret' },
      routes: [
        { method: 'POST', url: 'https://oauth.app.shoprenter.net/kutyabolt/app/token', body: { token_type: 'Bearer', expires_in: 3600, access_token: 'sr-token' } },
        { url: `${API}/weightClassDescriptions`, body: { items: [{ weightClass: link('weightClasses/wg'), unit: 'g' }, { weightClass: link('weightClasses/wkg'), unit: 'kg' }] } },
        { url: `${API}/lengthClassDescriptions`, body: { items: [{ lengthClass: link('lengthClasses/lmm'), unit: 'mm' }] } },
        { url: `${API}/languages`, body: { items: [{ id: 'bGFuZ3VhZ2UtbGFuZ3VhZ2VfaWQ9Mg==', code: 'en' }, { id: 'bGFuZ3VhZ2UtbGFuZ3VhZ2VfaWQ9MQ==', code: 'hu' }] } },
        { url: `${API}/productExtend`, bodyIncludes: undefined, times: 1, body: { page: 0, pageCount: 2, next: link('productExtend?page=1'), items: [
          { sku: 'SR-1', gtin: '5990000010022', weight: '0.75', width: '100', height: '50', length: '200', weightUnit: link('weightClasses/wkg'), volumeUnit: link('lengthClasses/lmm'), shipped: '1',
            productDescriptions: [{ name: 'Dog food', language: link('languages/bGFuZ3VhZ2UtbGFuZ3VhZ2VfaWQ9Mg==') }, { name: 'Kutyatáp', language: link('languages/bGFuZ3VhZ2UtbGFuZ3VhZ2VfaWQ9MQ==') }] },
          { sku: 'SR-2', weight: '300', weightUnit: link('weightClasses/wg'), shipped: '0', productDescriptions: [{ name: 'Utalvány' }] }] } },
        { url: `${API}/productExtend`, status: 400, body: { error: 40008, message: 'Page not found' } },
      ],
    });
    const first = await client.listProducts({ page: null });
    assert.equal(first.nextPage, 1);
    assert.deepEqual(first.products, [
      { sku: 'SR-1', name: 'Kutyatáp', barcode: '5990000010022', weight_g: 750, length_cm: 20, width_cm: 10, height_cm: 5, skip: false },
      { sku: 'SR-2', name: 'Utalvány', barcode: '', weight_g: 300, length_cm: null, width_cm: null, height_cm: null, skip: true }]);
    const u = new URL(requests.find((r) => r.url.includes('/productExtend')).url);
    assert.deepEqual(Object.fromEntries(u.searchParams), { full: '1', limit: '200', page: '0' });
    assert.deepEqual(await client.listProducts({ page: 1 }), { products: [], nextPage: null });
  });

  test('unas: getProduct paging, weight in kg', async () => {
    const product = (sku, name, weight) => `<Product><Id>${sku}1</Id><Sku>${sku}</Sku><Name>${name}</Name>${weight ? `<Weight>${weight}</Weight>` : ''}</Product>`;
    const { client, requests } = adapter(unas.platform, {
      credentials: { api_key: 'unas-good' },
      routes: [{ url: 'https://api.unas.eu/shop/login', headers: XML, body: unasLogin() },
        { url: 'https://api.unas.eu/shop/getProduct', headers: XML, body: `<?xml version="1.0" encoding="UTF-8" ?>\n<Products>${product('U-1', 'Póráz', '0.35')}${product('U-2', 'Nyakörv', '')}</Products>` }],
    });
    const { products, nextPage } = await client.listProducts({ page: null });
    assert.deepEqual(products, [{ sku: 'U-1', name: 'Póráz', weight_g: 350 }, { sku: 'U-2', name: 'Nyakörv', weight_g: null }]);
    assert.equal(nextPage, null, 'fewer than a page: the end');
    assert.match(requests[1].body, /<Params><State>live<\/State><ContentType>normal<\/ContentType><LimitNum>500<\/LimitNum><LimitStart>0<\/LimitStart><\/Params>/);
  });
});
