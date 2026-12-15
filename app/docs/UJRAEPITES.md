# A WMS újraépítése a folyamat-specifikáció szerint

Forrás: [specifikacio.md](specifikacio.md) (2026. november 30.). A tulajdonos kérése: a teljes WMS
előröl, **csak a specifikációban leírt folyamatokkal** (minden más később, külön kérésre), a
raktáros a kézi eszköz nézetet látja a weben bejelentkezve (később alkalmazás lesz belőle), és
**minden táblázatban egysoros sorok**.

Ez a fájl a munka nyilvántartása: döntések, adatmodell, szakaszok. Minden szakasz végén frissül.

## Döntések (alapértelmezés, amíg a tulajdonos mást nem kér)

| Kérdés | Döntés |
| --- | --- |
| Technika | Marad: Node.js + SQLite (Cloudflare Worker-kompatibilis API), sima JS felület, ugyanaz a build és telepítés (Docker: VPS, irodai szerver). |
| Régi adatok | Nem költöznek át. Az új verzió új adatbázissal indul (új migrációk 0001-től); éles üzembe állításkor a régi adatbázist félre kell tenni. |
| Ami megszűnik | Számlázás, ajánlatok, fuvarszervezés és fuvartervező, leltár, rendeléstörténet, partner API (v1), számlázó integráció, beszállítók, a régi demóadatok és a Lightsail telepítés. |
| Ami marad és átalakul | Bejelentkezés, felhasználók, beállítások, fájltárolás, napló; webshop integrációk (MR1); futár integrációk (CS6, VR). |
| Szerepkörök | Nincs beépített szerepkör: mind a Jogosultságok oldalon kezelhető. Induláskor ott van az Adminisztrátor, a Műszakvezető, a Raktáros és az Ügyfél (ügyfélportál) a mostani jogaikkal (0018-as migráció); átnevezhetők, a jogaik állíthatók, és törölhetők, ha senki sem használja őket. Felhasználónként: „Szabad áttárolás” jog. |
| Jogosultságok | Beállítások > Jogosultságok, csak az adminisztrátornak. Két fül: **Jogosultság mátrix** (sorok: a jogok területenként csoportosítva, pl. Átvétel: Megtekintés, Rögzítés, Lezárás, Ismeretlen kód hozzárendelése; oszlopok: a szerepkörök; a pipa azonnal ment) és **Szerepkörök** (név, alap, leírás, jogok száma, felhasználók). Szerepkör: név, **felület** (Asztali, teljes körű: minden jog; Asztali: iroda és raktárvezetés; Kézi eszköz: a raktári lépések; Ügyfélportál: egy ügyfél saját adatai; a felület adja, mit lát a felhasználó, és legfeljebb mit kaphat meg, a többi mező csíkozott), új szerepkörnél kezdő jogok (egy meglévő szerepkör jogai, vagy egyik sem), leírás. A teljes körű szerepkör oszlopa nem módosítható; a saját szerepkörét senki sem módosíthatja. Egy terület műveletei csak a Megtekintéssel működnek. A változás a szerepkör felhasználóinál a következő lépéstől érvényes; a menü és a kézi eszköz csak azt mutatja, amihez van jog, a szerver minden kérésnél ellenőriz. Szerepkör csak akkor törölhető, ha senki sem használja; teljes körű szerepkört csak adminisztrátor adhat, és mindig marad legalább egy aktív teljes körű felhasználó. Exportálható CSV-be. |
| Jelszó | 30 naponta új jelszót kell beállítani. Előre nem jelez, a lejárt jelszóval belépve egy külön „Új jelszó” űrlap kéri a cserét (a régi nem adható meg újra); csere után a felhasználó többi bejelentkezése kilép. |
| Kézi eszköz nézet | A Raktáros mindig ezt látja, bármilyen eszközön. A Műszakvezető és az Adminisztrátor az asztali nézetet látja, és átválthat a kézi eszközre. |
| Ügyfélportál | Az Ügyfél szerepkörű felhasználó a saját ügyfele adatait látja: Áttekintés (nyitóoldal), Teendők (döntések), Kérések, Átvételek, Rendelések (új megrendelés piszkozattal), Visszáruk, Készlet (cikkenként vagy tételenként), Utánrendelés, Rendeléstörténet, Költségek, Cikkek. A szerver minden kérést az ügyfél saját adataira szűkít (GET /api/portal/overview, /api/portal/stock, /api/requests, /api/orders). |
| Betárolás (BT) | Átvételenként és visszárunként egy BT bizonylat, a tételeit a cikkszám és a LOT különbözteti meg. A Betárolás lista bizonylatonként egy sort mutat; az adatlap (#/betarolas/:id) fülei: Tételek, Raklapok és dobozok, Mozgások. A korábbi BT számok megmaradtak, a régi hivatkozások is működnek. |
| Bizonylatlapok | A Rendeléstörténetből nyíló lapokon (Kiszedés, Futárátadás, Áttárolás), a BT adatlapon, az átvételen (Tételek, Eltérések), a rendelésen (Tételek, Csomagok, Kérések, Előzmények), a visszárun (Tételek, A rendelésből), a számlázás havi lapján (Elszámolás, Díjtétel-napló) és a portál Költségek oldalán (Összesítő, Tételesen) minden lista külön fül. |
| Kérések | Az ügyfél utasításai és reklamációi (KR- sorszám, fotóval). A műszakvezető teendőt kap, a kérés oldalán Teljesítve / Elutasítás gombbal válaszol; a cím, az utánvét és a törlés teljesítéskor a rendelésen is átvezetődik. Az Új kérés ablak Rendelés mezője a 4. karaktertől legördülő listát ad a találó rendelésszámokkal és webshop számokkal (az ügyfélnek csak a sajátjai, a kéréstípusnak megfelelő állapotúak); a raktár oldalán a választás az ügyfelet is kitölti. Alsó tálca: Új kérés. |
| Táblázatok | Minden táblázatban függőleges oszlopszegély is van (a külső széleken is). |
| Cikk oldal: vonalkód | Új vonalkód felvétele felugró ablakban; a Felvétel gomb a Vonalkódok panel fejlécének jobb oldalán. |
| E-mail (ÁT9, VR8) | Kimenő levelek listája az adatbázisban (Beállítások > Kimenő e-mailek). Küldés a Mailgun HTTP API-jával, 10 percenként, mellékletekkel: Beállítások > Általános > E-mail küldés (küldő domain, régió EU/US, feladó címe és neve, válaszcím, API kulcs). A kulcs az ENCRYPTION_KEY-jel titkosítva kerül az adatbázisba, a böngésző csak a maszkolt alakját látja. A domain, a feladó és a kulcs együtt kapcsolja be a küldést; a bekapcsolás előtt sorba került levelek kimaradnak. Elutasított cím: Sikertelen; átmeneti hiba (Mailgun nem elérhető, rossz kulcs, túl sok kérés): a levél vár, a következő kör újra próbálja. "Mentés és próbalevél nekem": próbalevél a belépett felhasználó címére. |
| VR7 két gombja | Nyitott kérdés; addig „Selejtezés” és „Visszakérem”, a Beállításokban átnevezhető. |
| Aláírás | A kézi eszköz képernyőjén, ujjal; képként tárolva. |
| Élő adatok | `server/live.mjs`: `GET /api/live` (server-sent events, csak a Node szerveren) a munkamenetet `/api/me`-vel ellenőrzi (5 percenként újra); csak azt küldi, hogy változott az adatbázis (`event: change`, `{ v, own }`), adatot soha. Változás: sikeres (< 400) nem-GET `/api/` kérés, ha a SQLite `total_changes()` nőtt (kivéve `/api/auth`, `/api/me`), és a cron futás, ha változtatott; 250 ms-on belüli változások egy eseményben. `own`: a böngészőfül (`x-fl-tab` fejléc, `FL.tab`) saját változása. `Cache-Control: no-cache, no-transform` (a Caddy `encode` nem tömöríti, nem puffereli). Kliens (`core/app.js`): `EventSource`, a menü számlálói mindig, a nyitott nézet legfeljebb 2 mp-enként: láthatatlan színpadon újrarajzolva, majd kicserélve (görgetés, fül, `details`, fókusz megtartva); vár, ha nyitott `dialog`, `aria-busy`, kijelölt szöveg, rejtett fül, vagy a felhasználó által módosított, el nem mentett mező van (`ui.bindInline` mezőnél a mentett érték számít). A `#/kezi/...` lépések kimaradnak, egy nézet `[data-live="off"]`-fal kimaradhat. |
| Szkennelés Enter nélkül | `ui.bindScan`: ha a kód gyorsan érkezik (karakterenként legfeljebb 50 ms, vagy egyszerre az egész), legalább 3 karakter, az utolsó után 150 ms-mal magától elküldi; a szkenner által küldött Enter is működik (nincs dupla küldés). Lassú gépelés vagy törlés után csak az Enter küld. |
| Címkék (hely, egység, rekesz) | Böngészőből nyomtatható címkelap (címkenyomtatóra méretezve). |
| Táblázatok | Minden sor egysoros: nincs második sor a cellában, a hosszú szöveg levágva (…), a teljes szöveg a cella súgójában. |
| Kézi rendelés | A műszakvezető kézzel is rögzíthet rendelést (ha a webshop nem tudja elküldeni); ugyanúgy foglal, mint a webshopos. |
| Cikktörzs az ügyféltől | Az ügyfél a portálon (Törzsadatok > Cikkek) a saját cikkeit látja, felveszi, szerkeszti és CSV fájlból importálja (sablon letölthető); a műszakvezető is importálhatja az ügyféltől kapott fájlt, ügyfél választásával. Kötelező: Cikkszám és Megnevezés, a többi oszlop üres maradhat. Meglévő cikkszámnál a megnevezés és a kitöltött oszlopok frissülnek; importálás előtt ellenőrzés soronkénti hibákkal. Kódot az ügyfél is felvehet, törölni csak a műszakvezető tud. |
| Ügyfélválasztó | Mindenhol, ahol ügyfelet kell választani (szűrők, új átvétel, rendelés, cikk, felhasználó, webshop kapcsolat, kézi eszköz): kereshető lista, mint a managementben. Gépelésre szűr név, kód, adószám, irányítószám, város vagy utca szerint; oszlopok: Név, Adószám, Irsz. Helység, Utca. Ugyanez a lista más oszlopokkal (`ui.field` `picker: { cols, empty }`, opciónként `data-c0`, `data-c1`): a csomagolóanyag-hely választó (Hely és készlet, csomagolóanyag BT sorai) két oszlopa Tárhely és Csomagolóanyag (szabad helynél „üres”, erre is lehet keresni). |
| Kiszedés (asztali nézet) | Nézet választó: Komissiók (alapértelmezett) és Folyamatban lévő kiszedések. A Komissiók listában a kiszedés alatt álló rendelések (kiszedés, raktáros, rekesz, kiszedett / rendelt db, hiány) és a kiszedhetők abban a sorrendben, ahogy a kézi eszköz listázza őket, kereséssel és ügyfélszűrővel; a sorra kattintva a rendelés nyílik. Tájékoztató sáv nincs fölötte. |
| Rekeszek (asztali nézet) | Folyamatok > Rekeszek: a rekeszek állapota (Szabad, Kiszedés alatt, Kiszedésre vár, Csomagolásra vár, Csomagolás alatt a CS1 szkennelés után, Áru van benne), ki dolgozik rajta most (kiszedés alatt a kiszedő, csomagolás alatt az utolsó CS1 szkennelő), rendelése, köre, kiszedője, kiszedett / rendelt és hiányzó db. A rekesz oldalán a rendelés tételei egy táblázatban (kiszedésre vár / kiszedve, honnan); Új rekeszek tartományként. |
| Piszkozat | A gépen kézzel indított bizonylat (Új átvétel, Kézi rendelés, Új visszáru) ablakában: Mentés piszkozatként (sorszám nélkül, a lista tetején „Piszkozat”), Piszkozat törlése (végleg, megerősítéssel), Véglegesítés (ekkor kap sorszámot, a szokásos ellenőrzésekkel). A piszkozat a listában rákattintva ugyanabban az ablakban nyílik. Csak műszakvezető és adminisztrátor. |
| Archiválás | A tétel nélküli átvétel és visszáru (tévedésből indult, nem zárható le) a listán és a lapján Archiválás gombbal lezárható (POST /api/receipts/:id/archive, /api/returns/:id/archive; jog: Átvétel / Visszáru: Tétel nélküli … archiválása). Állapota lezárt, `archived_at` jelzi (migráció 0020): lekerül a nyitott listákról és számlálókból, a Rendeléstörténetben „Archivált”, az ügyfél nem látja, a havi riportba nem kerül. |
| Csomagolóanyag betárolása | Partner típusa (`clients.kind`: `client` / `packaging`, migráció 0021) az Ügyfelek között; a beszállító nem jelenik meg az ügyfélválasztókban (`/api/lookup/clients` alapból csak ügyfél, `kind=packaging` / `all`), a számlázásban sem; adatlapján csak az alapadatok és a BT-i. Betárolás > Új betárolás (alsó sáv, `FL.actions.newPutaway`): partner (`/api/lookup/clients?kind=all`); beszállítónál sorok (csomagolóanyag, db, csomagolóanyag-hely), ügyfélnél csak utalás az átvételre; kézi eszközön `#/kezi/betarolas/uj` (beszállító, hely szkennelése, db); mindkettő `POST /api/putaways/packaging` (jog: Betárolás végzése); a BT forrása `packaging`, azonnal betárolva, sorai a `putaway_packaging` táblában, a mennyiség a `packaging_stock`-hoz adódik. |
| Alsó tálca (asztali nézet) | Minden oldal alján, az oldal összes funkciógombja (a keresés kivételével) itt van, oldalanként a megfelelők: bal oldalt az oldal saját új bizonylata (Átvételeknél Új átvétel, Rendeléseknél Új megrendelés, Visszáruknál Új visszáru, Kéréseknél Új kérés; műszakvezető és adminisztrátor, az ügyfélportálon az Új megrendelés és az Új kérés), mellette az oldal műveletei (pl. Lezárás, Készlet újraellenőrzése, Új cikk, Importálás); jobb oldalt a Lezártak és az Exportálás. Más oldal bizonylata innen nem indítható (a betárolásnál nincs megrendelés felvétel). Telefonon a gombok a fejlécben maradnak. Az Új átvétel ablakban a szállítólevél tételei táblázatban vehetők fel (cikk kereséssel vagy vonalkóddal, egység, egységek, szállítólevél szerinti db, db / egység, LOT, lejárat, sorozatszám, ha az ügyfélnél kötelező); az átvétel és a visszáru tételei az oldalukon is beírhatók, a **Tétel rögzítése** gombbal nyíló ablakban (a következő tételhez nyitva marad, az ÁT6 ellenőrzés ablaka fölötte nyílik; tétel nélküli nyitott bizonylatnál magától megnyílik) (ÁT6 ellenőrzés, eltérés fotóval, karantén hely kódja, lezárás aláírással). |
| Futárok súlyhatára (CS5) | Alapértékek: GLS 40 kg, DPD 31,5 kg, Foxpost 25 kg, MPL 40 kg, DHL 70 kg (worker/lib/constants.js); a szerződések szerint egyeztetendő. |
| Kézbesítés követése | A régi „Kézbesítve” állapot megszűnt (nincs a folyamatban); a futár követési API-k a várható visszáruhoz (VR) kellhetnek. |
| Készlet visszaküldése a webshopba | Nincs a folyamatban, ezért kikerült (a webshop kapcsolat rendelést hoz, és a rendelés állapotát küldi vissza). |
| Webshop visszajelzés | Kapcsolatonként (az ügyfél adatlapján, a Webshop kártyán, és a kapcsolat ablakában „Visszajelzés a webshopba”): állapot a kiszedés indulásakor és csomagoláskor (WooCommerce, Shoprenter, UNAS: az állapot neve; Shopify: „folyamatban” jelzés, a meglévő jogosultsággal), és a feladás visszaküldése (teljesítés, csomagszám, vásárló értesítése). Háttérben megy, hibánál a szinkron újrapróbálja; törölt vagy feladott rendelés állapotát nem írja felül. |

## Adatmodell (új)

- **Ügyfél** (`clients`): kód, név, értesítési e-mail, LOT / lejárat / sorozatszám kezelés (be/ki).
- **Cikk** (`products`): ügyfél, cikkszám, megnevezés, fotó, tárolási mód (raklap / doboz / darabos),
  súly (g/db), teli raklap mennyisége, kispolc minimum, kispolc feltöltési mennyiség.
- **Vonalkód** (`barcodes`): kód, típus (EAN-13, EAN-8, ITF-14), cikk; ügyfél + kód egyedi.
- **Hely** (`locations`): kód, zóna, típus (raklaphely, polc, kispolc, karantén, betárolásra váró
  zóna, csomagoló, kiadóhely, csomagolóanyag), dedikált cikk (EAN nélküli cikkhez), bejárási sorrend.
- **Egység** (`units`): `E-000123`, raklap vagy doboz, hely; tartalma a készletsorokban.
- **Készlet** (`stock`): cikk, hely, egység, LOT, lejárat, sorozatszám, beérkezés napja (FIFO),
  állapot (betárolásra vár, elérhető, karanténba áthelyezendő, karantén), mennyiség.
- **Foglalás** (`reservations`): rendeléssor → konkrét készletsor (hely), mennyiség.
- **Átvétel** (`receipts`, `receipt_lines`, `receipt_issues`): fejléc (ügyfél, szállítólevél / CMR,
  fuvarozó, rendszám), tételek egységgel (raklap / doboz / darab), eltérések fotóval,
  jegyzőkönyv (`JK-2026-0001`), aláírások.
- **Rendelés** (`orders`, `order_lines`): webshopból; állapotok a specifikáció 10. pontja szerint.
- **Kiszedés** (`pick_tasks`, `pick_task_orders`, `pick_items`): egy rendelés, egy rekesz (a táblák
  több rendelést is elbírnának, de a raktáros egyszerre egyet választ).
- **Csomag** (`packages`, `package_items`): csomagolóanyag, számolt súly, futárcímke-azonosító.
- **Átadás a futárnak** (`handovers`): futáronkénti lista, a futár neve és rendszáma (`driver_name`, `plate`, migráció 0024, kötelező a lezáráskor, a PDF-en is), aláírás.
- **Visszáru** (`returns`, `return_lines`): futárcímke, rendelés, tételenként értékesíthető-e, fotók,
  ügyfél döntése.
- **Áttár feladat** (`transfer_tasks`): utántöltés (sürgős jelöléssel).
- **Csomagolóanyag** (`packaging`, `packaging_stock`): típus, méret, súly, listaár (ügyfélár: + `clients.packaging_markup_pct`, migráció 0022, ha üres, a `billing` beállítás `packaging_markup_pct`-je; raklapos ár: − `packaging_pallet_discount_pct`), raktárhely, készlet, minimum (`alert_qty`, migráció 0023: alatta `packaging_low` teendő, csak a `packaging.order` jogúaknak, `TODO_KIND_RIGHTS` / `todoRightsSql` a `lib/perm.js`-ben; `packagingAlerts` a `lib/wms.js`-ben minden készletváltozás után);
  CSV import (`POST /api/packaging/import`, előbb ellenőrzés): megnevezés szerint frissít, a hiányzó helyet létrehozza, készletet nem ír (a megadott hely 0 db-bal kerül hozzá, régi fájl Készlet oszlopa figyelmeztetéssel kimarad);
  helyei a Hely és készlet ablakban (`PUT /api/packaging/:id/locations` `{ from_location_id, location_id }`: hely hozzáadása
  üresen, áthelyezés a készlettel, üres hely megszüntetése; a darabszám itt nem írható, csak BT és CS5 változtatja);
  beszerzés a csomagolóanyag BT-vel (`putaway_packaging`).
- **Teendő** (`todos`): műszakvezetőnek vagy ügyfélnek; döntéssel zárul.
- **Napló**: szkennelések (`scans`: felhasználó, időpont, eszköz, kód, hely) és készletmozgások
  (`movements`: forrás, cél, cikk, mennyiség).

## Szakaszok

- [x] **0. Alapok:** a régi modulok eltávolítása, új adatbázis-séma, szerepkörök, három felület
  (asztali, kézi eszköz, ügyfélportál), egysoros táblázatok, törzsadatok (ügyfelek, cikkek és
  vonalkódok, helyek, csomagolóanyagok, felhasználók), Teendők, napló.
  A webshop és futár integrációk kódja még a régi modellhez szól: a 3. és 5. szakaszban kötöm be.
- [x] **1. Átvétel (ÁT1–ÁT9):** kézi eszközön (Kézi eszköz > Átvétel): ügyfél, kötelező
  szállítólevél / CMR szám (az árut mindig e szerint vesszük át), szkennelés ügyfél + kód alapján, keresés
  név / cikkszám alapján fotós listával, Raklap / Doboz / Darab gomb (nincs előre kijelölve), kézzel
  beírt mennyiség, LOT / lejárat / sorozatszám az ügyfél beállítása szerint, ismeretlen kód (ÁT5, csak
  műszakvezető; a cikktörzsben nem szereplő cikket az asztali felületen veszik fel), tételenkénti eltérés fotóval,
  sérült áru a legkevésbé telt karantén helyre (a hely szkennelésével igazolva), lezárás: jegyzőkönyv
  PDF (`JK-2026-0001`) fotókkal és két aláírással vagy „A sofőr az aláírást megtagadta”, betárolási
  tételek 24 órás határidővel, átvételi értesítő e-mail a kimenő levelek közé. Asztali nézet és
  ügyfélportál: Folyamatok > Átvételek (lista, részletek, fotók, jegyzőkönyv); a műszakvezető itt
  rendeli a függő tételhez az új cikket, és itt gépről is indíthat és rögzíthet átvételt (Új átvétel az alsó tálcán;
  csomagolóanyag-beszállítónál a csomagolóanyag-sorok jönnek, `FL.packagingEntry`, közös az Új betárolással).
- [x] **2. Betárolás (BT1–BT9):** kézi eszközön (Kézi eszköz > Betárolás), a legsürgősebb elöl,
  a 24 órás határidő kiemelve. Súly nélküli cikknél előbb „Mérd le a terméket” (a súly a
  cikktörzsbe kerül, a „Súly hiányzik” teendő lezárul). Raklap / doboz: egységcímke `E-000123`
  (a darabszámot a raktáros írja be; egy egységbe több cikk is kerülhet), a címke szkennelése,
  helyjavaslat, a hely szkennelése. Darabos: EAN szkennelése (vagy fotó és név alapján), kispolc
  javaslat, mennyiség, a kispolc szkennelése; EAN nélküli cikk csak a saját kispolcára (üres kispolc
  a sajátja lesz), helycímke a hely kódjával és a cikk nevével. A javaslattól eltérő hely
  megerősítéssel fogadható el. Asztali nézet: Folyamatok > Betárolás.

  Helyjavaslat (egyszerűsítés, mert a helyeknek nincs kapacitás adata): egy raklaphelyen egy egység
  fér el; polcon „elfér” = ott már van ugyanebből a cikkből. Teli raklap (a cikk teli raklap
  mennyisége) → üres raklaphely; fél raklap vagy doboz → polc vagy raklaphely, a cikk tárolási
  módja dönti el, melyik az első.
- [x] **3. Rendelések (MR1–MR4):** a rendelések a webshopokból érkeznek (Shopify, WooCommerce,
  Shoprenter, UNAS; 10 percenként, Beállítások > Webshop kapcsolatok). Ismeretlen cikkszámú
  rendelés vár, és a cikk felvétele után magától bekerül. Beérkezéskor a rendszer a teljes rendelést
  konkrét helyekre foglalja (FEFO, ha az ügyfélnél be van kapcsolva a lejárat kezelés, különben
  FIFO; egyezésnél a kispolc elöl) → „Kiszedhető”; ha bármelyik tételből nincs elég elérhető
  készlet → „Készlethiány”, teendő a műszakvezetőnek, értesítő e-mail az ügyfélnek, és minden
  betárolás után (BT9) újra ellenőrzi. Feladás napja: 14:00-ig beérkezett rendelés aznap
  (munkanapon), később érkezett a következő munkanapon. Webshopban törölt rendelés: kiszedés előtt
  a foglalás felszabadul, utána teendő a visszatárolásra. Asztali nézet: Folyamatok > Rendelések.
- [x] **4. Kiszedés (KS1–KS5):** kézi eszközön (Kézi eszköz > Kiszedés). A raktáros a kiszedhető
  rendelések listájából (csak vásárló, csomagszám, cím; a legkorábbi feladási nap elöl, 14:00-as
  zárás) kiválaszt egyet; a rendelés üres rekeszt kap (szkenneléssel; a lap felsorolja a rendelés termékeit db-bal, a rekesz méretéhez), a tételek a helyek bejárási
  sorrendjében jönnek. Tételenként:
  hely szkennelése, termék EAN vagy egységcímke (EAN nélküli cikknél a dedikált hely azonosít),
  mennyiség beírása, és az áru a rendelés rekeszébe kerül (a rekeszt csak a kiszedés elején kell
  szkennelni, tételenként nem; a `pick` `tote` mezője elhagyható); rossz szkennelésnél hibaüzenet, nem lehet
  továbblépni. Ha kevesebb van a helyen: hiány, a maradék másik helyről (ha van), a hely a
  műszakvezető Teendői közé kerül, és amíg ellenőrzi, onnan a rendszer nem foglal. A végén a
  rekeszt a raktáros lezárja (Rekesz lezárása gomb, csomagolóhely-szkennelés nélkül), a rendelés a csomagolásra kerül, és jöhet a következő rendelés.
  Kilépés gomb (`POST /api/picking/:id/leave`): a rendelés újra Kiszedhető, a raktáros a listát látja;
  ha még nincs beszkennelt rekesz, a kiszedés törlődik; különben a rekesz a rendelésé marad (a benne
  lévő áruval), a kiszedés lezárul, a maradék foglalása megmarad, és a következő kiszedés ugyanabba a
  rekeszbe megy (a rekesz állapota addig „Kiszedésre vár”). Egy rendelés a legutóbbi rekeszét a
  rekeszszkenneléstől a csomagolásig tartja (`HOLDS`), akkor is, ha újra kiszedésre vár; a KS1 lista
  mutatja a rekeszét. A lista tetején a megkezdett, el nem hagyott kiszedés
  (folytatás vagy kilépés). A rendelés kiválasztásakor a webshop a beállított
  állapotot kapja (ha van). Asztali nézet: Folyamatok > Kiszedés (Komissiók: a
  kiszedés alatt álló és a kiszedhető rendelések sorrendben; Folyamatban lévő kiszedések) és
  Folyamatok > Rekeszek.
- [x] **5. Csomagolás és kiadás (CS1–CS8):** kézi eszközön (Csomagolás, Átadás futárnak). A
  rekesz szkennelése megnyitja a rendelést; minden darabot be kell szkennelni (EAN nélkülit a
  listából, fotóval); többet vagy idegen cikket nem fogad el. Eltérésnél (CS4) teendő a
  műszakvezetőnek, a rekeszből hiányzó mennyiség kikerül a készletből, a hiányzó tételek újra
  kiszedésre kerülnek ugyanabba a rekeszbe (KS1 a rendelés előző rekeszét adja, ha más rendelés nem
  foglalja; nincs rekeszszkennelés), és utána a csomagolás ugyanabban a csomagban folytatódik. A csomagolóanyag
  (doboz / boríték, töltőanyag) helyének szkennelése csökkenti a készletét; a csomag súlyát a rendszer
  számolja (cikkek + doboz + töltőanyag); súly nélküli cikknél figyelmeztet és a „Súly hiányzik”
  listára teszi; egy rendelés egy csomag: csak minden tétellel zárható le; a futár súlyhatára fölött
  lezárja, de jóváhagyásra vár: `overweight` teendő a `packing.overweight` jogúaknak (migráció 0025,
  `packages.weight_approved_by/_at`), címke és kézi csomagszám csak `POST /api/packing/:id/approve-weight`
  után (a teendő ott zárul, kézzel nem); a kézi eszköz várakozó lapja a `fl:live` eseményre (élő adatok)
  magától továbblép.
  Futárcímke a futár API-ján (GLS, DPD, Foxpost, MPL, DHL; Beállítások > Futárszolgálatok),
  a csomagszám a csomaghoz mentve; ha a futár rendszere nem elérhető, kézzel
  megadható. A kiadóhely szkennelésekor az áru a rekeszből a kiadóhelyre kerül („Csomagolva”, a
  webshop a beállított csomagolás állapotot kapja).
  Átadáskor a futár csomagjainak szkennelése, a futár neve és rendszáma, aláírás, átadási lista PDF; a rendelések „Feladva”,
  az áru kikerül a készletből, a csomagszám visszamegy a webshopba, MPL-nél napi zárás.
  Asztali nézet: Folyamatok > Átadások, csak megtekintés (átadni a kézi eszközön lehet): két fül, az
  „Átadásra vár” a csomagolt, még átadáshoz nem rendelt csomagok (futár, rendelés, vásárló, település,
  csomagszám, súly, utánvét, kiadóhely; `GET /api/handovers` `parcels`), a „Folyamatban” a nyitott
  átadások; a lezártak a Rendeléstörténetben (Lezártak), az Exportálás az aktív fül listáját adja.
- [x] **6. Visszáru (VR1–VR8) és karantén:** kézi eszközön (Kézi eszköz > Visszáru). A futárcímke
  szkennelése a csomagszám alapján megtalálja a rendelést és az ügyfelet. Ha nincs egyezés: fotó,
  és a műszakvezető Teendői közé kerül; ő a visszáru oldalán rendelést rendel hozzá, vagy lezárja
  rendelés nélkül a döntésével. Tételenként: szkennelés vagy keresés, figyelmeztetés, ha a cikk nem
  volt a rendelésben, vagy több jött vissza, mint amennyit kiszállítottunk. Újra értékesíthető:
  a betárolási listára kerül darabosként (a kiszállított LOT-tal és lejárattal). Nem értékesíthető:
  ok és fotó kötelező, a rendszer karantén helyet oszt ki, a raktáros a hely szkennelésével
  igazolja („Karanténba áthelyezendő” → „Karantén”). Lezáráskor visszáru értesítő e-mail az
  ügyfélnek, a döntést igénylő tételek az ügyfélportál Teendői közé kerülnek fotóval, két gombbal,
  „Biztosan …?” megerősítéssel; a döntésből a műszakvezető végrehajtási teendőt kap, a
  „Végrehajtva” jelölés kiveszi az árut a karanténból. Asztali nézet és ügyfélportál:
  Folyamatok > Visszáruk; a műszakvezető gépről is indíthat és feldolgozhat visszárut (Új visszáru az alsó tálcán).

  Nincs még: „Várható visszáru” lista. Ehhez a futárok követési API-jából kellene a „visszaküldve a
  feladónak” állapot, és visszáru címkét sem generálunk még; külön egyeztetendő.
- [x] **7. Áttár (ÁTT1–ÁTT7) és szabad áttárolás (SZ1–SZ5):** kézi eszközön (Kézi eszköz > Áttár).
  Kiszedés és áttárolás után a rendszer megnézi a cikk kispolc készletét; ha a cikktörzsben
  megadott minimum alá esett, áttár feladatot készít: raklaphelyről vagy polcról (FEFO / FIFO) a
  cikk kispolcára, a feltöltési mennyiséget, de legfeljebb amennyi a forráson van; cikkenként egy
  nyitott feladat. Ha egy rendelés foglalásához a kispolcon nincs elég, de raklaphelyen van, a
  feladat sürgős (a lista tetején). A raktáros megnyitja (Folyamatban, az övé): forráshely, termék
  vagy egységcímke, mennyiség, kispolc szkennelése; más kispolcnál megerősítés kell (EAN nélküli
  cikknél csak a sajátja). Ha a forráson kevesebb van: a hely a Teendőkbe kerül, a maradék másik
  forrásról jön, vagy a feladat hiánnyal zárul. A műszakvezető a félbehagyott feladatot
  visszaállíthatja nyitottra. Szabad áttárolás csak „Szabad áttárolás” joggal: forrás, termék
  (vagy egységcímke: a teljes egység), mennyiség, cél; a rendszer ellenőrzi a szabályokat (EAN
  nélküli cikk csak saját vagy üres kispolcra, karantén csak karanténba, kiszedés alatt álló
  készlet nem mozdul). Mozgatáskor a még nem kiszedés alatt álló rendelések foglalása követi az
  árut. Asztali nézet: Folyamatok > Áttárolás.
- [x] **8. Mintaadatok, telepítés a teszt környezetbe (AWS):** `tools/sample-data.mjs` egy új,
  üres példányt tölt fel az API-n át (három ügyfél, cikkek, helyek, csomagolóanyagok, felhasználók,
  minden folyamat egy lefutása, néhány lépés nyitva hagyva a kipróbáláshoz). Az AWS teszt környezet
  (2026. december 1.) új adatbázissal (`/mnt/data/wms.sqlite`) és mintaadatokkal fut; a régi
  verzió adatbázisa érintetlenül megmaradt. Az irodai szerverre (app.fully.hu) még nem került ki.
