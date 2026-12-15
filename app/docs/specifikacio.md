# Fulfillment raktárkezelő rendszer – folyamat-specifikáció

Forrás: „Fulfillment folyamatok” whiteboard, 2026. november 30.
Rendszer: egyedi fejlesztés (nem kész raktárkezelő szoftver). A raktári munka kézi eszközön (vonalkódolvasós mobil terminál) folyik.

A lépéskódok (ÁT, BT, VR, MR, KS, CS, ÁTT, SZ) a whiteboardon és ebben a dokumentumban azonosak. A folyamatábrák Mermaid formátumúak.

---

## 0. Közös szabályok

- **Azonosítás:** a termékeket a gyártói EAN-nal azonosítjuk, saját termékcímke nincs. Az **ügyfél + kód** együtt egyedi (ugyanaz az EAN több ügyfélnél is előfordulhat).
- **EAN nélküli cikk:** a termékre nem kerül címke. A raktáros név vagy cikkszám alapján keresi ki (a találati listában fotóval). Mindig saját (dedikált) polchelyre kerül, ahol más cikk nem lehet; a helycímkén a hely kódja és a cikk neve szerepel.
- **Minden lépés szkenneléssel igazolt** (hely, termék, egységcímke, rekesz). Rossz hely vagy rossz termék szkennelésére hibaüzenet jön.
- **Élő adatok:** minden képernyő az adatbázis aktuális állapotát mutatja. Ha bárki (vagy egy ütemezett feladat, pl. webshop-szinkron) módosít valamit, a nyitott oldalak 1–2 mp-en belül maguktól frissülnek: a menü számlálói és a megnyitott lista vagy adatlap (a görgetés, a kiválasztott fül és a fókusz megmarad). Az oldal nem frissül, amíg valaki dolgozik rajta: nyitott ablak, elmentetlen mezőmódosítás (pl. átállított, de el nem küldött szűrő), kijelölt szöveg vagy futó művelet; utána frissül. A kézi eszköz folyamatlépései nem frissülnek menet közben (a raktáros épp szkennel), a kezdőképernyő igen.
- **Szkennelés Enter nélkül:** a beolvasott kód magától továbbmegy, nem kell Entert nyomni (a szkenner gyorsan, egyben írja be a kódot; az utolsó karakter után 0,15 mp-cel indul). Kézzel beírt kódnál az Enter küldi el.
- **Teendők menüpont (műszakvezető):** a műszakvezetőnek szóló feladatok listája. Minden teendő döntéssel zárul. Tartalma például: kivizsgálandó visszáru (VR3), hiányos hely (KS4, ÁTT6), „Súly hiányzik” lista, készlethiányos rendelés (MR3), csomagolási eltérés (CS4).
- **Ügyfélportál:** az ügyfél mindig csak a saját adatait látja. Saját Teendők listája van, ahol döntéseket hoz (pl. nem értékesíthető visszáru); minden döntés után a rendszer megerősítést kér („Biztosan …?”). Ezen felül:
  - **Áttekintés** (a portál nyitóoldala): rendelések ma, az elmúlt 7 napban, ebben a hónapban és idén, mindegyik az előtte lévő azonos időszakkal összevetve; a feladott rendelések és az utánvét (ma, e hónapban); e havi visszáru; a folyamatban lévő rendelések állapotonként; ami figyelmet kér (döntésre váró teendő, feldolgozás alatti kérés, lejáró tétel, készlethiányos rendelés); az elfogyott és a fogyóban lévő cikkek; a futárok e havi megoszlása. Csempék nélkül, panelekben és táblázatokban.
  - **Rendelések:** a saját rendelései minden állapotban, csomagszámmal és utánvéttel; szűrés állapotra, futárra, időszakra, keresés csomagszámra is. A rendelés oldalán a tételek (rendelt, foglalt, kiszedett, csomagolt), a csomagok és az előzmények, raktári helyek nélkül. **Új megrendelés:** a webshopon kívüli rendelést (telefonos, viszonteladói, mintaküldés) maga adja fel, piszkozattal; a webshopos rendelések továbbra is maguktól érkeznek.
  - **Készlet:** cikkenként az összes, a foglalt, a szabad, a karanténban lévő és a betárolás alatti mennyiség, a legközelebbi lejárat, a lejáró mennyiség (a cikknél beállított figyelési napokon belül), az elmúlt időszak kimenő mennyisége és hogy a szabad készlet hány napig elég; vagy tételenként (LOT, lejárat, állapot). Raktári helyet az ügyfél nem lát.
  - **Utánrendelés:** a fogyás alapján (7, 30, 90 vagy 365 nap) cikkenként a napi fogyás, hány nap múlva fogy el, és a javasolt rendelés: napi fogyás × (beszállítói átfutás + utána elég legyen napok), legalább a cikk küszöbéig, levonva a szabad és a betárolás alatti készletet, dobozos cikknél egész dobozra kerekítve. Az átfutás és a fedezet napjait az ügyfél adja meg az oldalon.
  - **Kérések** (utasítások és reklamációk): címmódosítás, utánvét módosítása, rendelés törlése (csak még fel nem adott rendelésnél), csomag visszahívása, újrakézbesítés (feladott rendelésnél), reklamáció sérült vagy hiányzó, rossz áru miatt, egyéb utasítás; leírással és fotóval. A kérés sorszámot kap (KR-), a műszakvezető teendőként kapja („Ügyfélkérés”), és a kérés oldalán válaszol: **Teljesítve** vagy **Elutasítás** (elutasításnál az indoklás kötelező). Teljesítéskor a címmódosítás, az utánvét és a törlés magán a rendelésen is átvezetődik, ha a rendelés még nem ment el (csomagolt rendelésnél a címkét újra kell nyomtatni). Az ügyfél a feldolgozás alatti kérését visszavonhatja. A kérések a rendelés oldalán is látszanak.
- **Naplózás:** minden szkennelés és készletmozgás naplózva: felhasználó, időpont, eszköz, kód, hely (mozgásnál forrás, cél, cikk, mennyiség).
- **Piszkozat:** a gépen kézzel létrehozott bizonylat (Új átvétel, Kézi rendelés, Új visszáru) először piszkozatként menthető, sorszám nélkül. A piszkozat a lista tetején látszik („Piszkozat”), bármikor módosítható vagy véglegesen törölhető. Sorszámot (AT-, R-, VR-) csak a **véglegesítéskor** kap, a szokásos ellenőrzésekkel; így elrontott bizonylat nem foglal sorszámot, nincs mit archiválni. A kézi eszközön az átvétel (ÁT2) és a visszáru (VR1) beolvasása továbbra is azonnal sorszámot kap, mert ott az áru már megérkezett.

---

## 1. Áruátvétel (ÁT1–ÁT9)

```mermaid
flowchart LR
  AT1[ÁT1 Áru megérkezik] --> AT2[ÁT2 Új átvétel: ügyfél,<br/>szállítólevél / CMR szám]
  AT2 --> AT4[ÁT4 EAN szkennelése vagy keresés;<br/>egység: Raklap / Doboz / Darab;<br/>egységek száma + szállítólevél szerinti db]
  AT4 -- ismeretlen kód --> AT5[ÁT5 Új EAN hozzárendelése a cikkhez<br/>csak műszakvezető]
  AT5 --> AT4
  AT4 --> AT6{ÁT6 Egyezik a szállítólevéllel,<br/>rendben az állapot?}
  AT6 -- Nem --> AT7[ÁT7 Eltérés rögzítése: típus, mennyiség, fotó, leírás;<br/>sérült áru a kiosztott karantén helyre]
  AT7 --> AT8
  AT6 -- Igen --> AT8[ÁT8 Lezárás: jegyzőkönyv ha volt eltérés,<br/>aláírás, szállítólevél / CMR aláírása]
  AT8 --> AT9[ÁT9 Átvételi értesítő az ügyfélnek + jegyzőkönyv PDF]
  AT9 --> BT[2. Betárolás]
```

**Kézi eszköz működése**
- Indítás: ügyfél kiválasztása (egy átvétel = egy ügyfél), szállítólevél- vagy CMR-szám (**kötelező**: az árut mindig a szállító papírja alapján vesszük át; nincs külön „nincs szállítólevél” ág), fuvarozó, rendszám.
- ÁT4: keresés **ügyfél + kód** alapján; EAN nélküli terméknél keresés név vagy cikkszám alapján, fotós találati listával.
- Találat után megjelenik a cikk neve és fotója, és három gomb: **Raklap / Doboz / Darab**. Egyik sincs előre kijelölve, a választás kötelező.
- Két mező, üresen, a raktáros tölti ki: **egységek száma** (pl. 3 doboz; darabnál a darabszám) és **a szállítólevél szerinti darabszám** (a papírról). A rendszer semmit nem tölt ki előre.
- **ÁT6 mennyiségi ellenőrzés** (cikkenként, a beírt számok után): `teli mennyiség = egységek száma × cikktörzs szerinti mennyiség` (teli raklap / doboz mennyisége).
  - Szállítólevél = teli mennyiség → minden egység teli.
  - Szállítólevél kevesebb, de egy egységnyin belül (`teli mennyiség − egységmennyiség < szállítólevél < teli mennyiség`) → egy bontott egység. A rendszer kiírja a bontott egység darabszámát (`szállítólevél − (egységek száma − 1) × egységmennyiség`), a raktáros kiválasztja, melyik egység az, és megerősíti.
  - Minden más eset (több vagy kevesebb egység jött, mint a szállítólevél szerint kellene, vagy több bontott egység van) → eltérés (ÁT7): a raktáros rögzíti a valós helyzetet, jegyzőkönyv készül.
  - Darab egységnél a beírt darabszámot közvetlenül a szállítólevélhez hasonlítja.
- Egy cikkhez több sor rögzíthető eltérő egységgel (pl. 3 doboz + 5 darab); ilyenkor a sorok összegét veti össze a szállítólevéllel.
- Átvételkor **nincs súlymérés** (a sofőrt nem tartjuk fel); a hiányzó súlyt a betárolás elején mérjük.
- ÁT5 – nincs találat: „Ismeretlen kód” képernyő, cikk keresése, kód hozzárendelése típussal. Csak műszakvezetői jogosultsággal. Utána a rögzítés folytatódik.
- A cikk nincs a cikktörzsben: a raktáros nem veszi fel (a kézi eszközön csak a **Keresés név vagy cikkszám alapján** gomb van). A cikket az asztali felületen veszik fel: az átvétel oldalán, a **Tétel rögzítése** ablak **Új cikk felvétele** gombjával, a Törzsadatok > Cikkek alatt, vagy az ügyfél a portálon (kötelező: cikkszám és megnevezés; lásd 9.); utána a tétel rögzíthető.
- A gombok feliratában nincs folyamatazonosító (pl. „Lezárás”, nem „Lezárás (ÁT8)”); a lépés kódja csak a képernyő tetején, kis betűvel látszik.
- LOT / lejárat / sorozatszám bekérése, ha az **ügyfélnél** be van kapcsolva.
- ÁT7: tételenként „Eltérés” gomb: típus (hiány / többlet / sérült / rossz cikk / egyéb), mennyiség, fotó (sérültnél kötelező), leírás. A sérült mennyiséget a raktáros átárolja a rendszer által kiosztott karantén helyre (lásd Karantén).
- ÁT8: összesítő, eltérés esetén jegyzőkönyv, aláírás. Tétel nélküli átvétel nem zárható le: ha tévedésből indult (nem rakodtak le semmit), a műszakvezető **archiválja** (Archiválás gomb a listán és az átvétel lapján; tétel és eltérés nélkül). Lekerül a nyitott átvételek közül, a sorszáma megmarad: a Lezártak (Rendeléstörténet) között „Archivált” állapottal látszik. Értesítő, betárolás, díjtétel nem keletkezik, az ügyfélportálon nem jelenik meg.
- ÁT9: automatikus e-mail az ügyfélnek: tételek, mennyiségek, eltérések, fotók, jegyzőkönyv PDF.

**Jegyzőkönyv**
- Akkor készül, ha az átvételben van legalább egy eltérés; a rendszer a lezáráskor automatikusan generálja.
- Sorszám: a rendszer adja (pl. `JK-2026-0001`).
- Fejléc: ügyfél, fuvarozó, rendszám, szállítólevél / CMR szám, dátum, időpont, átvevő neve.
- Tartalom: eltérések táblázata (cikk, típus, mennyiség, leírás) + fotók.
- Aláírás a kézi eszköz képernyőjén: raktáros és sofőr. Ha a sofőr nem ír alá: „A sofőr az aláírást megtagadta” bejegyzés; az átvétel így is lezárható.
- A papír szállítólevélre / CMR-re a raktáros kézzel ráírja: „Átvétel fenntartással, lásd jegyzőkönyv sz. …”.
- A PDF az ügyfélnek megy az átvételi értesítővel (ÁT9), és az átvételhez csatolva visszakereshető.

---

## 2. Betárolás (BT1–BT9)

```mermaid
flowchart LR
  START[Átvétel lezárva] --> W{Van súlya a cikknek?}
  W -- Nem --> M["„Mérd le a terméket”: 1 db mérése,<br/>súly a cikktörzsbe"] --> BT1
  W -- Igen --> BT1{BT1 Átvételkor választott egység?}
  BT1 -- Raklap / Doboz --> BT2[BT2 Címke minden raklaphoz / dobozhoz:<br/>darabszám automatikusan, bontottnál a tényleges;<br/>nyomtatás, felragasztás]
  BT2 --> BT3[BT3 Felragasztott címke szkennelése,<br/>javasolt hely]
  BT3 --> BT4[BT4 Hely szkennelése, átkönyvelés]
  BT4 --> BT9[BT9 Készlet elérhető, kiszedhető]
  BT1 -- Darab --> BT5{BT5 Van EAN a terméken?}
  BT5 -- Nem --> BT6[BT6 Saját dedikált kispolc;<br/>helycímke: hely kódja + cikk neve]
  BT6 --> BT7
  BT5 -- Igen --> BT7[BT7 Termék azonosítása EAN-nel vagy kereséssel,<br/>javasolt kispolc]
  BT7 --> BT8[BT8 Kispolc szkennelése, átkönyvelés]
  BT8 --> BT9
```

- **BT bizonylat:** minden átvétel (és minden visszáru) egy betárolási bizonylat, saját BT számmal (pl. `BT-2026-00019`). A tételeit a **cikkszám és a LOT** különbözteti meg: ugyanannak a cikknek ugyanazzal a LOT-tal érkezett sorai (például egy raklap és néhány darab) egy tétel. A BT akkor lezárt, amikor minden tétele a helyére került.
- Lista: a nyitott BT bizonylatok, a határidő szerint; bizonylatonként egy sor (forrás, cikkek, hány tétel van betárolva, mennyi egység vár címkére vagy a helyére). A BT adatlapja a tényeket és fülekre bontva a táblázatokat mutatja: Tételek (cikkszám, LOT, lejárat, mennyiség, felcímkézve, betárolva, hely), Raklapok és dobozok (egységenként), Mozgások.
- **Súlymérés a BT1 előtt:** ha a cikknek nincs súlya a cikktörzsben, a kézi eszköz kiírja: **„Mérd le a terméket”**. A raktáros 1 darabot lemér a betárolásra váró zóna mérlegén, a súly a cikktörzsbe mentődik (cikkenként egyszer), utána folytatódik a betárolás. Ha a mérleg csatlakoztatható, a súly automatikusan beolvasódik.
- BT1: az ágat az **átvételkor választott egység** dönti el: Raklap vagy Doboz → BT2; Darab → BT5.
- **BT2 – egységcímkék:** a rendszer az átvételi sor alapján **minden raklaphoz és minden dobozhoz** automatikusan legenerálja az egységcímkét (egyedi azonosító, pl. `E-000123`; tartalom: cikk, db, LOT; egy egységben több cikk is lehet). A darabszámot automatikusan tölti ki: teli egységnél a cikktörzsből (teli raklap / doboz mennyisége), az átvételkor (ÁT6) azonosított bontott egységnél a tényleges darabszámmal. Ha a cikktörzsben nincs megadva, a raktáros írja be, és az érték a cikktörzsbe mentődik.
- **Bontott (nem egész) doboz / raklap:** a címkén jól láthatóan: „BONTOTT – x db”. Ha betároláskor derül ki további bontott egység, a raktáros a „Bontott” gombbal jelöli és beírja a tényleges darabszámot. Ha egy egység darabszáma később (pl. kiszedéskor) a cikktörzs szerinti mennyiség alá csökken, a rendszer automatikusan bontottnak jelöli.
- A címkéket egyben nyomtatja; a raktáros mindegyiket felragasztja a saját egységére. Képernyőszöveg a darabszámhoz: „Hány darab van ezen a raklapon?”, illetve „Hány darab van ebben a dobozban?”.
- BT3: a raktáros a felragasztott címkét beszkenneli, a rendszer helyet javasol (lásd lent). BT4: a tárhely szkennelése, a készlet az egységgel együtt a helyre kerül.
- BT3 helyjavaslat: raklapnál, ha a mennyiség eléri a cikktörzsben megadott teli raklap mennyiséget → raklaphely; különben (fél raklap, doboz) polc vagy raklaphely. Először ahol ugyanez a cikk már van és elfér, különben szabad hely a tárolási módnak megfelelő zónában. Egy helyen csak egy ügyfél áruja lehet (a tárolási díj helyalapú).
- BT6: EAN nélküli cikkhez csak üres vagy ugyanehhez a cikkhez tartozó kispolcot javasol, és más cikket nem enged arra a helyre betárolni.
- BT7: kispolc javaslat ugyanazzal a szabállyal, mint BT3.
- BT4 / BT8: hely szkennelése; ha eltér a javaslattól, figyelmeztetés, megerősítéssel elfogadható.
- BT9: a készlet a helyre kerül, állapota „Elérhető”.
- Betárolási határidő: **beérkezéstől számított 24 óra**; a lejáró és lejárt tételek kiemelve a betárolási listában.
- **Csomagolóanyag betárolása**: a beszerzett csomagolóanyag is BT-vel kerül a helyére. A beszállító olyan partner, akinek a típusa **Csomagolóanyag-beszállító** (Ügyfelek; rendelésnél és számlázásnál nem választható).
  - Az Átvételek **Új átvétel** ablakában a Partner listában a beszállítók is ott vannak („(beszállító)” jelöléssel, ha a felhasználó betárolhat). Beszállítónál a szállítólevél és a cikktételek helyett a csomagolóanyag-sorok jelennek meg (mint az Új betárolásnál), a gomb **Betárolás**: a csomagolóanyag egyből a helyére kerül, a BT adatlapja nyílik. Beszállítóval nincs piszkozat.
  - Asztali gépen a Betárolás oldal alsó sávjának **Új betárolás** gombjával: a Partner listában minden partner benne van, a beszállítók „(beszállító)” jelöléssel. Beszállítónál soronként a csomagolóanyag, a mennyiség és a csomagolóanyag-hely (alapból a csomagolóanyag mostani helye; másik, üres csomagolóanyag-hely is választható, más csomagolóanyag helye nem). Ügyfélnél a dialógus csak jelzi, hogy az ügyfél áruja átvétellel érkezik (Átvételek > Új átvétel), a BT az átvétel lezárásával jön létre.
  - Kézi eszközön a Betárolás listájának **Új betárolás (csomagolóanyag)** gombjával: beszállító kiválasztása, majd hely szkennelése (ANYAG-...); a helyen lévő csomagolóanyag adott, üres helynél ki kell választani; darabszám, Hozzáadás (Enter is). Több hely is felvehető, a végén Betárolás.
  - A BT azonnal „Betárolva”, a mennyiség a hely készletéhez adódik; a BT adatlapján a sorok, a Rendeléstörténetben a többi BT között.

---

## 3. Visszáru (VR1–VR8)

```mermaid
flowchart LR
  VR1[VR1 Visszáru megérkezik:<br/>futárcímke szkennelése] --> VR2{VR2 Egyezik egy rendeléshez<br/>mentett futárcímke-azonosítóval?}
  VR2 -- Nem --> VR3[VR3 Fotó; megjelenik a műszakvezető<br/>Teendők menüpontjában, ő kivizsgálja]
  VR3 -- megvan a rendelés --> VR4
  VR2 -- Igen --> VR4[VR4 Kibontás, termékek szkennelése,<br/>összevetés a rendeléssel]
  VR4 --> VR5{VR5 Újra értékesíthető?}
  VR5 -- Igen --> VR6[VR6 Betárolásra vár → BT1, egység: Darab]
  VR5 -- Nem --> VR7[VR7 Átárolás kiosztott karantén helyre, fotó;<br/>ügyfél dönt az ügyfélportálon]
  VR6 --> VR8[VR8 Visszáru értesítő az ügyfélnek]
  VR7 --> VR8
```

- **Előfeltétel a rendelésnél:** a kiszállításkor generált futárcímke azonosítóját (csomagszám) a megrendeléshez **menteni kell** (CS6); ha visszáru címkét is mi generálunk, annak az azonosítóját is. Enélkül a visszáru nem azonosítható automatikusan.
- Várható visszáruk: a kiszállításokat és a visszáru címkéket a rendszerünk adja át API-n a futárcégnek; a mentett csomagszámok alapján követi a visszáru és a „visszaküldve a feladónak” állapotú csomagokat, és ezekből „Várható visszáru” listát mutat.
- VR1: a visszáru folyamat **mindig a futárcímke vonalkódjának szkennelésével** indul.
- VR2: a beolvasott azonosítót a rendszer a rendelésekhez mentett futárcímke-azonosítókkal veti össze → egyezés esetén automatikusan megvan a rendelés és az ügyfél.
- VR3: nincs egyezés: fotó, és a csomag automatikusan megjelenik a műszakvezető Teendők menüpontjában. A műszakvezető kivizsgálja (pl. rendelésszám a csomagban lévő lapról); ha megtalálja a rendelést → VR4; ha nem, a döntését a teendőnél rögzíti és lezárja. A tévedésből indított, tétel nélküli visszárut (nyitott vagy kivizsgálás alatti) a műszakvezető **archiválja**: lekerül a nyitottak közül, a teendője lezárul, a Lezártak között „Archivált” állapottal megmarad; az ügyfél nem látja.
- VR4: termék azonosítása EAN-nel vagy kereséssel; a rendszer jelez, ha a termék nem szerepelt a rendelésben, vagy több jött vissza, mint amennyit kiszállítottunk.
- VR5: tételenként: Újra értékesíthető | Nem értékesíthető (sérült, hiányos, bontott); nem értékesíthetőnél fotó kötelező.
- VR6: az újra értékesíthető tétel a betárolási listára kerül (BT1, egység: Darab).
- VR7: a rendszer karantén helyet oszt ki, a raktáros átárolja és a hely szkennelésével igazolja. A tétel megjelenik az **ügyfélportál Teendők listájában** fotókkal; az ügyfél **két gomb** közül választ, és a rendszer a gombnyomás után megerősítést kér („Biztosan …?”). A döntés után a raktár feladatot kap a végrehajtásra. **NYITOTT: a két gomb neve még egyeztetendő.**
- VR8: automatikus e-mail az ügyfélnek: rendelésszám, tételek, állapot, fotók; döntést igénylő tételnél link az ügyfélportál Teendők listájára. Ez alapján intézi a vásárló felé a visszatérítést.

---

## 4. Megrendelés és kiszedés (MR1–MR4, KS1–KS5)

```mermaid
flowchart LR
  MR1[MR1 Rendelés a webshopból API-n, automatikusan] --> MR2{MR2 Van elég elérhető készlet?}
  MR2 -- Nem --> MR3[MR3 Készlethiány: rendelés vár,<br/>Teendők, ügyfél értesítése]
  MR2 -- Igen --> MR4[MR4 Készlet lefoglalása konkrét helyekre<br/>FEFO / FIFO]
  MR4 --> KS1[KS1 A raktáros kiválaszt egy rendelést:<br/>vásárló, csomagszám, cím]
  KS1 --> KS1b[Rekesz a rendeléshez]
  KS1b --> KS2[KS2 Hely szkennelése → termék szkennelése, mennyiség]
  KS2 --> KS3{KS3 Megvan a teljes mennyiség?}
  KS3 -- Nem --> KS4[KS4 Hiány: másik hely javaslata;<br/>a hely a Teendőkbe ellenőrzésre]
  KS4 --> KS5
  KS3 -- Igen --> KS5[KS5 Minden termék a rekeszben,<br/>rekesz a csomagolóhoz]
```

- MR1: a rendelés a webshopból API-n érkezik, automatikusan: ügyfél, rendelésszám, vásárló neve és címe, tételek (cikk, db), szállítási mód / futár, megjegyzés.
- MR2: elérhető készlet = „Elérhető” állapotú készlet mínusz a már lefoglalt mennyiség; a karantén és a betárolásra váró készlet nem számít.
- MR3: a rendelés „Készlethiány” állapotba kerül, megjelenik a műszakvezető Teendők menüpontjában, az ügyfél értesítést kap; amikor készlet érkezik (BT9), a rendszer újra ellenőrzi.
- MR4: foglalás konkrét helyekre (melyik helyről mennyi). Sorrend: **FEFO** (legkorábban lejáró először), ha az ügyfélnél be van kapcsolva a lejárat kezelés; különben **FIFO** (legrégebben beérkezett először). Ehhez a készlet tételenként tárolja a beérkezés dátumát (és a lejáratot, ha van). A rendelés „Kiszedhető” állapotba kerül.
- KS1: a raktáros a kézi eszközön a Kiszedésbe lép, és **csak a kiszedhető rendelések listáját** látja: a vásárló neve, a csomagszám (rendelésszám és webshop szám) és a cím. A 14:00-ig beérkezett rendelések vannak elöl. Rábök az egyikre; azt a rendelést más már nem veheti el. Egyszerre egy rendelést szed; a megkezdettet folytatja.
- Rekesz: a kiszedés megkezdése előtt a rendeléshez egy üres rekeszt rendel (szkenneléssel, **egyszer**); a rendelés **összes terméke ebbe** kerül. A rekesz szkennelésekor a kijelző felsorolja, mi kerül bele (termék, cikkszám, db, összesen), hogy a raktáros ehhez illő méretű rekeszt vegyen. A tételek a helyek bejárási sorrendjében jönnek.
- KS2: a raktáros a kijelzett helyre megy, beszkenneli a helyet, majd a terméket (EAN), és beírja a mennyiséget; a termék ezzel a rendelés rekeszébe kerül (**A rekeszbe** gomb), a rekeszt tételenként nem kell újra szkennelni. EAN nélküli cikknél a hely szkennelése azonosítja a terméket (dedikált hely), a kijelző fotót mutat. Raklap / doboz kiszedésnél az egységcímke szkennelése is elfogadott.
- Rossz hely vagy rossz termék szkennelése: hibaüzenet, nem lehet továbblépni.
- KS3 / KS4: ha a helyen kevesebb van: hiány rögzítése, a rendszer másik helyet javasol, ha van; a hely megjelenik a műszakvezető Teendők menüpontjában ellenőrzésre.
- KS5: minden termék a rekeszben: a raktáros **lezárja a rekeszt** (Rekesz lezárása gomb), a rendelés ezzel a csomagolásra kerül; csomagolóhelyet nem kell szkennelni. Utána a raktáros a listából a következő rendelést választja.
- Webshop visszajelzés: amikor a raktáros kiválasztja a rendelést (KS1), a webshopban a rendelés a beállított állapotot kapja (például „Kiszedés alatt”); Shopify-nál „folyamatban” jelzést. Ügyfelenként, webshop kapcsolatonként állítható (az ügyfél adatlapján, a Webshop kártyán); üresen nem küldjük. A raktáros nem vár a webshopra: ha az nem elérhető, a szinkron később újrapróbálja.
- A kiszedés képernyőin **Kilépés** gomb: a rendelés visszakerül a kiszedhetők közé (állapota Kiszedhető, nem Kiszedés alatt), a raktáros a kiszedési listát látja, és másik rendelést választhat. Ha még rekeszt sem szkennelt, olyan, mintha el sem kezdte volna. Ha a rekeszt már beszkennelte, az a rendeléshez rendelve marad (a benne lévő áruval együtt, ha már van benne), más rendeléshez nem vehető el; aki legközelebb kiválasztja a rendelést, csak a maradékot szedi, ugyanabba a rekeszbe (rekeszszkennelés nélkül). A kiszedési listán az ilyen rendelésnél a rekesz kódja is látszik. Ha a raktáros nem a Kilépés gombbal ment ki, a kiszedési lista tetején a megkezdett rendelés áll: folytathatja, vagy onnan is kiléphet.
- **Rekeszek** (asztali menü, Folyamatok > Rekeszek): minden rekesz az állapotával (Szabad · Kiszedés alatt · Kiszedésre vár, ha a raktáros a rekesz beszkennelése után kilépett: a rekesz a rendelésé marad · Csomagolásra vár · Csomagolás alatt, amint a csomagoló beszkennelte (CS1) · Áru van benne, rendelés nélkül), azzal, aki éppen dolgozik rajta (**Dolgozik rajta**: kiszedés alatt a kiszedő, csomagolás alatt a csomagoló, aki a CS1-ben beszkennelte; máskor üres), a benne lévő rendeléssel, kiszedéssel, a kiszedő nevével (Kiszedte), kiszedett / rendelt és kiszedésre váró darabszámmal. Egy rekeszt megnyitva a rendelés tételei **egy táblázatban**: cikk, rendelt, kiszedve, kiszedésre vár, honnan kell még kiszedni, állapot (Kiszedésre vár · Kiszedve · Hiány, nincs készlet); elöl a még kiszedésre várók. Új rekeszek tartományként vehetők fel (pl. R-001 … R-020).

---

## 5. Csomagolás és kiadás (CS1–CS8)

```mermaid
flowchart LR
  CS1[CS1 Rekesz szkennelése, megnyílik a rendelés] --> CS2[CS2 Termékek ellenőrző szkennelése]
  CS2 --> CS3{CS3 Egyezik a rendeléssel?}
  CS3 -- Nem --> CS4[CS4 Eltérés: Teendők, újrakiszedés]
  CS4 -- javítás után --> CS2
  CS3 -- Igen --> CS5[CS5 Csomagolóanyag raktárhelyének szkennelése,<br/>súly automatikusan számolva]
  CS5 --> CS6[CS6 Futárcímke a futár API-ján,<br/>azonosító mentése a rendeléshez]
  CS6 --> CS7[CS7 Kiadóhely, átadás a futárnak szkenneléssel]
  CS7 --> CS8[CS8 Feladva: csomagszám és státusz a webshopnak]
```

- CS1: a csomagoló beszkenneli a rekeszt, megnyílik a rendelés.
- CS2: minden terméket beszkennel (EAN; EAN nélküli cikknél kiválasztás a listából fotóval); a rendszer ellenőrzi, hogy minden tétel és mennyiség stimmel.
- CS4: eltérésnél (hiány, rossz termék) a rendelés nem zárható le; Teendők + újrakiszedés, utána CS2-től folytatás. **Egy rendelés = egy rekesz = egy csomag:** az újrakiszedésnél a raktáros nem választ rekeszt, a rendszer automatikusan azt a rekeszt adja, amelyikben a rendelés többi tétele van (kivéve, ha közben másik rendelés foglalja), és a hiányzó tételek ugyanabba a csomagba kerülnek, amelybe a már beszkenneltek.
- CS5: a csomagoló **beszkenneli a doboz / csomagolóanyag raktárhelyét**; ebből a rendszer tudja, melyik csomagolóanyag került felhasználásra, és csökkenti a készletét.
  - **A súlyt a rendszer számolja, csomagoláskor nincs mérés:** `csomag súlya = Σ (cikk súlya × db) + doboz súlya + csomagolóanyag súlya`.
  - Egy rendelés egy csomag: a csomag csak akkor zárható le, ha minden tétel benne van (ami hiányzik, az eltérés, CS4).
  - Ha mégis van súly nélküli cikk (pl. indulás előtti készlet): a rendelés nem áll meg, a címke a meglevő súlyokkal készül, a csomagoló figyelmeztetést kap, és a cikk a Teendők „Súly hiányzik” listájára kerül.
  - Ha a számolt súly túllépi a futár súlyhatárát: a csomag lezárul, de **jóváhagyásra vár**. Teendő nyílik („Túlsúlyos csomag: jóváhagyás”) azoknak, akiknek a szerepkörében be van kapcsolva a **Csomagolás: Túlsúlyos csomag jóváhagyása** jog (Beállítások > Jogosultságok; alapból az adminisztrátor és a műszakvezető). Amíg nincs jóváhagyás, futárcímke nem készül, csomagszám kézzel sem adható meg, így a csomag nem mehet a futárnak; a kézi eszköz „Jóváhagyásra vár” lapot mutat, a csomagoló félreteszi a csomagot. A jóváhagyás a Teendőknél a **Jóváhagyás** gombbal történik (kézzel, döntéssel nem zárható le), vagy a kézi eszközön, ha a felhasználónak megvan a joga; a csomagon megmarad, ki és mikor hagyta jóvá. Jóváhagyás után a kézi eszköz magától a címke lépésre vált. Ha a rendelést közben törlik, a teendő lezárul.
- CS6: futárcímke generálása a futár API-ján a számolt súllyal, és nyomtatása. **A futárcímke azonosítóját (csomagszám) a rendeléshez menteni kell** – erre épül a visszáru azonosítása (VR2). Rendelésenként egy csomag, egy címke.
- CS7: a csomag a futár szerinti kiadóhelyre kerül; átadáskor a csomagok szkennelése, futáronkénti átadási lista (PDF), a **futár neve és a jármű rendszáma** (kötelező), aláírás. A név és a rendszám az átadási listán és a Futárátadás (FA) adatlapján is szerepel. Asztali felületen (Folyamatok > Átadások) az átadás csak megtekinthető, senki sem szerkesztheti: az „Átadásra vár” fülön a futárnak még át nem adott csomagok (futár, rendelés, vásárló, település, csomagszám, súly, utánvét, kiadóhely, csomagolás ideje), a „Folyamatban” fülön a nyitott átadások; a lezártak a Rendeléstörténetben.
- CS8: a rendelés „Feladva”; a státusz és a csomagszám automatikusan visszamegy a webshopnak.
- Webshop visszajelzés csomagoláskor: a kiadóhely szkennelésekor (CS7) a rendelés a webshopban a „csomagolva” állapotot kapja, ha a kapcsolatnál be van állítva. Mit írunk vissza (a köztes állapotok, a feladás, a vásárló értesítése), az ügyfél adatlapján, a Webshop kártyán módosítható. Törölt vagy már feladott rendelés állapotát nem írjuk felül, és olyan állapot nem adható meg, amely a webshopban törölt rendelést jelent.
- Napi zárás: a 14:00-ig beérkezett rendelés aznap feladásra kerül; a később beérkezettek a következő munkanapra.
- Rendelés törlése a webshopból: kiszedés előtt a foglalás felszabadul; kiszedés után Teendők + visszatárolás.

---

## 6. Utántöltés – automatikus (ÁTT1–ÁTT7)

```mermaid
flowchart LR
  ATT1[ÁTT1 Kispolc készlete a cikktörzsben<br/>megadott minimum alá esik] --> ATT2[ÁTT2 A rendszer létrehozza az áttár feladatot:<br/>honnan, hova, mennyit]
  ATT2 --> ATT3[ÁTT3 Áttár menüpont: feladat megnyitása]
  ATT3 --> ATT4[ÁTT4 Forráshely szkennelése,<br/>termék / egység, mennyiség]
  ATT4 --> ATT5{ÁTT5 Megvan a mennyiség?}
  ATT5 -- Nem --> ATT6[ÁTT6 Másik forráshely;<br/>a hiányos hely a Teendőkbe]
  ATT6 --> ATT7
  ATT5 -- Igen --> ATT7[ÁTT7 Kispolc szkennelése, átkönyvelés]
```

- Cikktörzs (cikkenként): kispolc minimum (db) és kispolc feltöltési mennyiség (db). Ha nincs megadva, a cikkre nincs automatikus utántöltés.
- ÁTT1: minden készletmozgás után (kiszedés, áttárolás, korrekció) a rendszer ellenőrzi a kispolc készletét; ha a minimum alá esik → ÁTT2.
- Sürgős utántöltés: ha egy rendelés foglalásához (MR4) a kispolcon nincs elég, de raklaphelyen van, sürgős áttár feladat készül, a lista tetején.
- ÁTT2: az áttár feladat tartalma: cikk, forráshely (raklaphely / polc, FEFO vagy FIFO szerint), célhely (a cikk kispolca), mennyiség (a feltöltési mennyiségig, de legfeljebb amennyi a forráson van). Egy cikkre egyszerre csak egy nyitott feladat lehet.
- ÁTT3: az „Áttár” menüpontban a nyitott feladatok listája (sürgős elöl); a raktáros megnyit egyet, a feladat „Folyamatban” lesz és hozzá rendelődik.
- ÁTT4: forráshely szkennelése, majd termék (EAN) vagy egységcímke szkennelése, mennyiség beírása.
- ÁTT5 / ÁTT6: ha a forráson kevesebb van, a rendszer másik forráshelyet javasol; a hiányos hely a műszakvezető Teendői közé kerül ellenőrzésre.
- ÁTT7: célhely (kispolc) szkennelése, a készlet átkönyvelődik; ha eltér a javasolt helytől: figyelmeztetés, megerősítéssel elfogadható (EAN nélküli cikknél csak a dedikált hely).

---

## 7. Szabad áttárolás (SZ1–SZ5)

```mermaid
flowchart LR
  SZ1[SZ1 Áttár menü → Szabad áttárolás<br/>csak jogosult felhasználó] --> SZ2[SZ2 Forráshely szkennelése,<br/>termék / egység, mennyiség]
  SZ2 --> SZ3{SZ3 Célhely szkennelése:<br/>megfelel a szabályoknak?}
  SZ3 -- Nem --> SZ4[SZ4 Hibaüzenet, új célhely]
  SZ4 --> SZ3
  SZ3 -- Igen --> SZ5[SZ5 Készlet átkönyvelve, naplózva]
```

- Csak az a felhasználó látja és indíthatja, akinél a felhasználói beállításokban be van kapcsolva a „Szabad áttárolás” jog (a műszakvezető vagy az adminisztrátor állítja).
- SZ2: egységcímkével a teljes egység (raklap / doboz) egyben mozgatható.
- SZ3 célhely-szabályok: EAN nélküli cikk csak a saját (dedikált) vagy üres kispolcra kerülhet; karantén helyre csak karantén készlet, karantén készlet csak karantén helyre; kiszedés alatt álló készlet nem mozgatható; egy helyen csak egy ügyfél áruja lehet.
- Foglalt készlet: ha a rendelés még nincs kiszedés alatt, a foglalás átkerül az új helyre.
- SZ5: minden mozgás naplózva: felhasználó, időpont, forrás, cél, cikk, mennyiség.
- Áttárolás után a foglalások (MR4) és a kiszedési javaslatok már az új helyet használják.

---

## 8. Karantén

- Karantén készlet csak kijelölt karantén helyen lehet. A rendszer kiosztja a helyet a karantén zónában, a raktáros átárolja, és a hely szkennelésével igazolja.
- Amíg ez nem történt meg, a készlet állapota „Karanténba áthelyezendő”.
- Karantén készlet nem foglalható és nem kiszedhető.
- Forrásai: sérült áru átvételkor (ÁT7), nem értékesíthető visszáru (VR7).

---

## 9. Törzsadatok és beállítások

**Cikktörzs:** a cikktörzset az ügyfél adja meg: az ügyfélportál Cikkek oldalán egyenként, vagy egyszerre CSV fájlból (az ügyféltől kapott fájlt a műszakvezető is importálhatja). **Kötelező a cikkszám és a megnevezés**; minden más adat (vonalkód, tárolási mód, súly, teli raklap és doboz mennyisége, méret) megadható, de nem kötelező. Ha a fájlban szereplő cikkszám már megvan, a cikk megnevezése és a kitöltött adatai frissülnek. Ami hiányzik, azt a raktár pótolja: a súlyt a BT1 előtt mérjük, a teli raklap és doboz mennyiségét a raktáros írja be (BT2), az EAN nélküli cikk saját kispolcra kerül.

**Csomagolóanyag-törzs:** egyenként a Csomagolóanyagok oldalon, vagy egyszerre CSV fájlból (Importálás, pl. a beszállító árlistájából). **Kötelező a megnevezés**, új csomagolóanyagnál a típus is (Doboz; Boríték, tasak; Töltőanyag). Ha a megnevezés már megvan (kis- és nagybetű mindegy), csak a kitöltött oszlopok frissülnek (méret, súly, nettó listaár, raktárhely, aktív). Készletet az import nem ad meg: a készlet csak betárolással (BT) kerül be, a megadott hely 0 db-bal rendelődik a csomagolóanyaghoz, a meglévő darabszám marad (régi fájl Készlet oszlopát az import figyelmeztetéssel kihagyja). A raktárhely csomagolóanyag-hely kódja: ha nincs ilyen hely, létrejön; polc vagy más csomagolóanyag helye nem adható meg. Az import előbb ellenőriz (hibás sorok, figyelmeztetések), rögzíteni csak utána lehet. A csomagolóanyag helye a listában a **Hely és készlet** gombbal szerkeszthető: itt csak a hely rendelhető hozzá, a darabszám nem írható át (csak látszik). A helyválasztó lista két oszlopos: Tárhely és a rajta lévő csomagolóanyag megnevezése (szabad helynél „üres”); gépelésre szűr bármelyikre (ugyanígy a csomagolóanyag betárolásának soraiban). A készlet kizárólag a **betárolással (BT)** nő és a **csomagolásnál a felhasználással (CS5)** csökken. Egy anyag több helyen is lehet; új hely üresen kerül hozzá; áthelyezéshez a hely átírható, a készlete vele megy; csak üres hely törölhető (a készletes sor kuka gombja nem aktív). A beszerzett anyag a Csomagolóanyag betárolásával (BT) kerül a helyére.

**Csomagolóanyag fogyó készlete:** a csomagolóanyag szerkesztőjében megadható a minimum („Fogyó készlet: teendő, ha a készlet ez alá esik”). Ha a teljes készlete (minden helyén együtt) ez alá esik (a csomagolásnál a felhasználás után, vagy ha a minimumot a készlet fölé írják), **Rendelni kell** teendő nyílik. A teendőt csak azok látják (és zárhatják le), akiknek a szerepkörében be van kapcsolva a **Csomagolóanyagok: Fogyó készlet teendő (rendelni kell)** jog (Beállítások > Jogosultságok; a teljes körű szerepkör mindig látja; bevezetéskor megkapta minden szerepkör, amely a csomagolóanyagot módosíthatja). Ha a készlet a beszállító BT-jével újra eléri a minimumot, a teendő magától lezárul; a minimum törlése is lezárja. A listában a Minimum oszlop és a minimum alatti készlet jelölése látszik.

| Hol | Mező / beállítás | Mire hat |
|---|---|---|
| Cikk | ügyfél, **cikkszám, megnevezés (kötelező)**, fotó, tárolási mód (raklap / doboz / darabos) | azonosítás, helyjavaslat |
| Cikk | súly (g/db), nem kötelező | csomag súlya (CS5); ha hiányzik: mérés a BT1 előtt |
| Cikk | teli raklap mennyisége (db/raklap), doboz mennyisége (db/doboz) | átvételi ellenőrzés és bontott egység felismerése (ÁT6), címke darabszáma (BT2), helyjavaslat (BT3) |
| Cikk | kispolc minimum (db), kispolc feltöltési mennyiség (db) | automatikus utántöltés (ÁTT1) |
| Vonalkód | kód, típus (EAN-13, EAN-8, ITF-14 gyűjtőkarton), cikk; egy cikkhez több is | azonosítás ügyfél + kód alapján |
| Csomagolóanyag-törzs | doboz / boríték, tasak / töltőanyag, megnevezés, méret, súly (g), nettó listaár (mellette a raklapos ár és az ügyfélár), raktárhely; készlet helyenként; CSV import | csomag súlya, anyagfelhasználás (CS5) |
| Ügyfél | partner típusa: Ügyfél vagy Csomagolóanyag-beszállító (cikkel, bizonylattal rendelkező ügyfél nem lehet beszállító) | a beszállító csak a csomagolóanyag betárolásánál választható |
| Ügyfél | LOT / lejárat / sorozatszám kezelése (be/ki) | bekérés átvételkor, FEFO foglalás |
| Felhasználó | „Szabad áttárolás” jog (igen/nem) | SZ1 |
| Felhasználó | műszakvezetői jogkör | ismeretlen kód hozzárendelése (ÁT5), Teendők |
| Felhasználó | szerepkör | mit lát és mit tehet (Jogosultságok) |

**Jogosultságok (Beállítások > Jogosultságok, adminisztrátor):** jogosultság mátrix: a sorokban a jogok területenként (Teendők, Átvétel, Betárolás, Rendelések, Kiszedés és rekeszek, Csomagolás, Átadás, Visszáru, Áttárolás, Kérések, Készlet, Törzsadatok, Számlázás, Beállítások), mindegyiknél Megtekintés és a műveletei (pl. Rögzítés, Lezárás, Sztornó, Számla kiállítása); az oszlopokban a szerepkörök. Nincs beépített szerepkör: a mostani négy (Adminisztrátor, Műszakvezető, Raktáros, Ügyfél) is átnevezhető, szűkíthető, és törölhető, ha senki sem használja. A szerepkör felülete (asztali teljes körű, asztali, kézi eszköz, ügyfélportál) adja, mit lát a felhasználó és legfeljebb mit kaphat meg; a jogait a mátrixban pipával lehet be- és kikapcsolni, azonnal érvényes. A teljes körű mindenhez hozzáfér. Egy terület műveletei csak a Megtekintéssel működnek.

**Jelszó:** 30 naponta újat kell beállítani; a lejárt jelszóval belépve külön űrlap kéri a cserét.

---

## 10. Állapotok

| Objektum | Állapotok |
|---|---|
| Átvétel | Megnyitva → Átvétel alatt → Lezárva (eltéréssel / eltérés nélkül) |
| Átvételi tétel | Függőben (ismeretlen cikk) · Betárolásra vár → Betárolva |
| Készlet | Betárolásra vár · Elérhető · Karanténba áthelyezendő · Karantén |
| Jegyzőkönyv | Nincs · Aláírva · Sofőr megtagadta |
| Rendelés | Beérkezett → Készlethiány vagy Kiszedhető → Kiszedés alatt → Kiszedve → Csomagolás alatt → Csomagolva → Feladva |
| Áttár feladat | Nyitott → Folyamatban → Kész · Hiánnyal lezárva (sürgős jelöléssel). Félbehagyott feladatot a műszakvezető visszaállíthat „Nyitott”-ra és másra oszthat. |
| Teendő (műszakvezető / ügyfélportál) | nyitott → döntéssel lezárva |
| Ügyfélkérés (KR) | Feldolgozás alatt → Teljesítve · Elutasítva · Visszavonva (az ügyfél) |

Készletmozgás: a foglalás csökkenti az elérhető mennyiséget; kiszedéskor a készlet a helyről a rekeszre kerül; feladáskor kikerül a készletből.

---

## 11. Döntések (kérdések és válaszok)

| Kérdés | Döntés |
|---|---|
| Milyen formában érkezik az áru? | Teli raklap, fél raklap, doboz és darabos (kispolcra) |
| Mi a teendő, ha a cikk nincs a cikktörzsben? | Az ügyfél felveszi a cikktörzsébe (vagy mi, az adatai alapján) |
| Ki adja a cikktörzset, mi kötelező benne? | Az ügyfél (portálon egyenként vagy CSV fájlból); kötelező a cikkszám és a megnevezés, a többi nem |
| Milyen raktárkezelő rendszer? | Egyedi fejlesztés |
| Kell LOT / lejárat / sorozatszám kezelés? | Csak a beállított ügyfeleknél |
| Betárolási határidő? | Beérkezéstől 24 órán belül |
| Egy átvétel mindig egy ügyfélhez tartozik? | Igen, az átvétel indításakor ügyfelet választunk |
| Ki rendelhet új EAN-t egy cikkhez? | Csak műszakvezető jogosultsággal |
| Helyjavaslat szabálya? | Ahol a cikk már van, különben szabad hely a zónában |
| Mi alapján azonosítjuk a visszárut? | Futárcímke (csomagszám) alapján automatikusan, mert a rendszerünk küldi API-n a futárnak |
| Ki dönt a nem értékesíthető visszáruról? | Az ügyfél, az ügyfélportál Teendők listájában, két gomb közül, megerősítéssel |
| Hogyan érkeznek a rendelések? | Webshopból API-n, automatikusan |
| Egy kiszedésben több rendelés? | Nem: a raktáros egyszerre egy rendelést szed, egy rekeszbe |
| Foglalási sorrend? | FEFO és FIFO |
| Lehet egy rendelés több csomag? | Nem: egy rendelés egy rekesz és egy csomag, egy futárcímkével (újrakiszedésnél is ugyanaz a rekesz és csomag) |
| Van súlymérés csomagoláskor? | Nincs: a rendszer számolja a cikktörzs és a doboz súlya alapján |
| Napi zárási idő? | 14:00-ig beérkezett rendelés aznap megy |
| Tárolási díj alapja? | Helyalapú (raklaphely, polchely, kispolc / nap) |
| Futárdíj? | A szerződés szerinti rendelés alapdíjba kalkulálva, nincs külön tétel |
| Számlázó program? | Billingo (API) |
| Rendkívüli leltár díja? | Tárhelyenként |
| Minimum havi díj? | Igen |
| A darabszám forrása az egységcímkén? | A cikktörzsből; bontott egységnél a tényleges darabszám, „BONTOTT – x db” jelöléssel |
| Mennyiségi ellenőrzés átvételkor? | A szállítólevél szerinti darabszám alapján (ÁT6) |

## 12. Számlázás

Elv: minden díjtétel automatikusan keletkezik a már meglévő szkennelésekből; a raktárosnak nem kell külön rögzítenie semmit.

| Díjtétel | Egység | Forrás (lépés) | Megjegyzés |
|---|---|---|---|
| Tárolás – raklaphely | hely / nap | éjjeli pillanatkép | a karantén hely is díjköteles |
| Tárolás – polchely (doboz) | hely / nap | éjjeli pillanatkép | |
| Tárolás – kispolc | hely / nap | éjjeli pillanatkép | |
| Áruátvétel | raklap / doboz / darab | ÁT4 (választott egység) | eltéréskezelés, jegyzőkönyv, új cikk felvétele, súlymérés: díjmentes |
| Rendelés alapdíj | rendelés | CS8 (feladva) | tartalmazza az első tételt és a futárdíjat (a szerződés szerint) |
| További darab | darab | CS2 | az első tétel felett |
| Csomagolóanyag | darab, listaár + felár | CS5 | felár: az ügyfél saját felára (Tarifák), ha nincs, az általános (Számlázás beállításai, alapból 0) |
| Visszáru | csomag | VR1 | |
| Visszáru tétel | tétel | VR4 | |
| Ügyféldöntés végrehajtása | eset | VR7 | selejt / visszaküldés / B-áru |
| Rendkívüli leltár | tárhely | ügyfél kérésére | az ügyfél leltározott tárhelyei alapján; évente egy leltár díjmentes, az ügyfél kérésére végzett leltár mindig díjas |
| Egyedi munka | óra | műszakvezető rögzíti | |
| Minimum havi díj | hó | havi zárás | ha a havi díjak összege kevesebb, a különbözetet számlázzuk; összege ügyfelenként állítható |
| Díjmentes | – | – | ügyfélportál; utántöltés és szabad áttárolás (ha nem az ügyfél kéri) |

**Működés**
- Ügyfelenkénti díjtábla: díjtétel, nettó egységár, pénznem, érvényesség kezdete.
- Díjtétel-napló: minden számlázható esemény automatikusan keletkezik: ügyfél, díjtétel, mennyiség, forrás lépés, dátum, hivatkozás (átvétel-, rendelés-, visszáruszám). Kézzel csak egyedi munka és korrekció rögzíthető (adminisztrátor, indoklással).
- Tárolás: **helyalapú**. Éjjeli pillanatkép (00:00) a foglalt helyekről helytípusonként; a havi díj a napi díjak összege. **Egy hely egy ügyfélé, vegyes hely nem engedett** (BT3 helyjavaslat és SZ3 célhely-szabály is ezt érvényesíti).
- Csomagolóanyag: az ár a beszállító nettó listaára (Csomagolóanyagok). Az ügyfél a listaár + **felár** összegét fizeti. A felár %-a ügyfelenként az ügyfél **Tarifák** fülén (Csomagolóanyag sor, Felár gomb, adminisztrátor) adható meg; ahol nincs megadva, az általános felár érvényes (Számlázás beállításai). A már elszámolt darabok megtartják az árukat. Ugyanott állítható a **raklapkedvezmény** (alapból 10 %, Frogpack): teli raklap vásárlásakor ennyivel olcsóbb a listaárnál. A Csomagolóanyagok listája mindkettőt mutatja (Raklapos ár, Ügyfélár).
- Futárdíj: nincs külön díjtétel, a szerződés szerinti rendelés alapdíjba van kalkulálva. A futár valós költsége belső kimutatásként rögzül (CS6), hogy a fedezet látszódjon.
- Havi zárás: ügyfelenkénti összesítő → adminisztrátori ellenőrzés és korrekció → számla a **Billingóba, API-n**.
- Ügyfélportál (díjmentes): az aktuális havi költség menet közben, tételes bontásban.
- Leltár: évente egy díjmentes; az ügyfél kérésére végzett rendkívüli leltár mindig díjas, tárhelyenként.
- Minimum havi díj: ha az ügyfél havi díjainak összege a minimum alatt marad, a különbözet külön tételként kerül a számlára; az összeg ügyfelenként állítható a díjtáblában.

## 13. Nyitott kérdések

- A visszárunál (VR7) az ügyfélportálon megjelenő **két döntési gomb neve**.
