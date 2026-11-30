# Fulfillment raktárkezelő rendszer – folyamat-specifikáció

Forrás: „Fulfillment folyamatok” whiteboard, 2026. november 30.
Rendszer: egyedi fejlesztés (nem kész raktárkezelő szoftver). A raktári munka kézi eszközön (vonalkódolvasós mobil terminál) folyik.

A lépéskódok (ÁT, BT, VR, MR, KS, CS, ÁTT, SZ) a whiteboardon és ebben a dokumentumban azonosak. A folyamatábrák Mermaid formátumúak.

---

## 0. Közös szabályok

- **Azonosítás:** a termékeket a gyártói EAN-nal azonosítjuk, saját termékcímke nincs. Az **ügyfél + kód** együtt egyedi (ugyanaz az EAN több ügyfélnél is előfordulhat).
- **EAN nélküli cikk:** a termékre nem kerül címke. A raktáros név vagy cikkszám alapján keresi ki (a találati listában fotóval). Mindig saját (dedikált) polchelyre kerül, ahol más cikk nem lehet; a helycímkén a hely kódja és a cikk neve szerepel.
- **Minden lépés szkenneléssel igazolt** (hely, termék, egységcímke, rekesz). Rossz hely vagy rossz termék szkennelésére hibaüzenet jön.
- **Teendők menüpont (műszakvezető):** a műszakvezetőnek szóló feladatok listája. Minden teendő döntéssel zárul. Tartalma például: kivizsgálandó visszáru (VR3), hiányos hely (KS4, ÁTT6), „Súly hiányzik” lista, készlethiányos rendelés (MR3), csomagolási eltérés (CS4).
- **Ügyfélportál:** az ügyfélnek saját Teendők listája van, ahol döntéseket hoz (pl. nem értékesíthető visszáru); minden döntés után a rendszer megerősítést kér („Biztosan …?”).
- **Naplózás:** minden szkennelés és készletmozgás naplózva: felhasználó, időpont, eszköz, kód, hely (mozgásnál forrás, cél, cikk, mennyiség).

---

## 1. Áruátvétel (ÁT1–ÁT9)

```mermaid
flowchart LR
  AT1[ÁT1 Áru megérkezik] --> AT2{ÁT2 Van szállítólevél / CMR?}
  AT2 -- Nem --> AT3[ÁT3 Nem vesszük át az árut]
  AT2 -- Igen --> AT4[ÁT4 EAN szkennelése vagy keresés;<br/>egység: Raklap / Doboz / Darab;<br/>mennyiség kézzel]
  AT4 -- ismeretlen kód --> AT5[ÁT5 Új EAN hozzárendelése a cikkhez<br/>csak műszakvezető]
  AT5 --> AT4
  AT4 --> AT6{ÁT6 Mennyiség és állapot rendben?}
  AT6 -- Nem --> AT7[ÁT7 Eltérés rögzítése: típus, mennyiség, fotó, leírás;<br/>sérült áru a kiosztott karantén helyre]
  AT7 --> AT8
  AT6 -- Igen --> AT8[ÁT8 Lezárás: jegyzőkönyv ha volt eltérés,<br/>aláírás, szállítólevél / CMR aláírása]
  AT8 --> AT9[ÁT9 Átvételi értesítő az ügyfélnek + jegyzőkönyv PDF]
  AT9 --> BT[2. Betárolás]
```

**Kézi eszköz működése**
- Indítás: ügyfél kiválasztása (egy átvétel = egy ügyfél), szállítólevél- vagy CMR-szám (**kötelező**, nélküle az átvétel nem indítható), fuvarozó, rendszám.
- ÁT4: keresés **ügyfél + kód** alapján; EAN nélküli terméknél keresés név vagy cikkszám alapján, fotós találati listával.
- Találat után megjelenik a cikk neve és fotója, és három gomb: **Raklap / Doboz / Darab**. Egyik sincs előre kijelölve, a választás kötelező.
- A mennyiséget a raktáros kézzel írja be. **A rendszer nem számol és nem tölt ki előre semmit.**
- Egy cikkhez több sor rögzíthető eltérő egységgel (pl. 3 doboz + 5 darab).
- Átvételkor **nincs súlymérés** (a sofőrt nem tartjuk fel); a hiányzó súlyt a betárolás elején mérjük.
- ÁT5 – nincs találat: „Ismeretlen kód” képernyő, cikk keresése, kód hozzárendelése típussal. Csak műszakvezetői jogosultsággal. Utána a rögzítés folytatódik.
- A cikk nincs a cikktörzsben: a tétel „Függőben” állapotba kerül fotóval; az ügyféltől bekért adatokkal (súllyal együtt) új cikk jön létre, utána rögzíthető.
- LOT / lejárat / sorozatszám bekérése, ha az **ügyfélnél** be van kapcsolva.
- ÁT7: tételenként „Eltérés” gomb: típus (hiány / többlet / sérült / rossz cikk / egyéb), mennyiség, fotó (sérültnél kötelező), leírás. A sérült mennyiséget a raktáros átárolja a rendszer által kiosztott karantén helyre (lásd Karantén).
- ÁT8: összesítő, eltérés esetén jegyzőkönyv, aláírás.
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
  BT1 -- Raklap / Doboz --> BT2[BT2 Egységcímke nyomtatása,<br/>tartalom összekapcsolása]
  BT2 --> BT3[BT3 Egység szkennelése,<br/>javasolt hely]
  BT3 --> BT4[BT4 Hely szkennelése, átkönyvelés]
  BT4 --> BT9[BT9 Készlet elérhető, kiszedhető]
  BT1 -- Darab --> BT5{BT5 Van EAN a terméken?}
  BT5 -- Nem --> BT6[BT6 Saját dedikált kispolc;<br/>helycímke: hely kódja + cikk neve]
  BT6 --> BT7
  BT5 -- Igen --> BT7[BT7 Termék azonosítása EAN-nel vagy kereséssel,<br/>javasolt kispolc]
  BT7 --> BT8[BT8 Kispolc szkennelése, átkönyvelés]
  BT8 --> BT9
```

- Lista: a lezárt átvételek betárolásra váró tételei.
- **Súlymérés a BT1 előtt:** ha a cikknek nincs súlya a cikktörzsben, a kézi eszköz kiírja: **„Mérd le a terméket”**. A raktáros 1 darabot lemér a betárolásra váró zóna mérlegén, a súly a cikktörzsbe mentődik (cikkenként egyszer), utána folytatódik a betárolás. Ha a mérleg csatlakoztatható, a súly automatikusan beolvasódik.
- BT1: az ágat az **átvételkor választott egység** dönti el: Raklap vagy Doboz → BT2; Darab → BT5.
- BT2: egységcímke nyomtatása egyedi azonosítóval (pl. `E-000123`), tartalom hozzákapcsolása: cikk, db, LOT. Egy egységben több cikk is lehet.
- BT3 helyjavaslat: raklapnál, ha a mennyiség eléri a cikktörzsben megadott teli raklap mennyiséget → raklaphely; különben (fél raklap, doboz) polc vagy raklaphely. Először ahol ugyanez a cikk már van és elfér, különben szabad hely a tárolási módnak megfelelő zónában.
- BT6: EAN nélküli cikkhez csak üres vagy ugyanehhez a cikkhez tartozó kispolcot javasol, és más cikket nem enged arra a helyre betárolni.
- BT7: kispolc javaslat ugyanazzal a szabállyal, mint BT3.
- BT4 / BT8: hely szkennelése; ha eltér a javaslattól, figyelmeztetés, megerősítéssel elfogadható.
- BT9: a készlet a helyre kerül, állapota „Elérhető”.
- Betárolási határidő: **beérkezéstől számított 24 óra**; a lejáró és lejárt tételek kiemelve a betárolási listában.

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
- VR3: nincs egyezés: fotó, és a csomag automatikusan megjelenik a műszakvezető Teendők menüpontjában. A műszakvezető kivizsgálja (pl. rendelésszám a csomagban lévő lapról); ha megtalálja a rendelést → VR4; ha nem, a döntését a teendőnél rögzíti és lezárja.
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
  MR4 --> KS1[KS1 Kiszedési feladat: több rendelés egy körben,<br/>bejárási sorrendben]
  KS1 --> KS2[KS2 Hely szkennelése → termék szkennelése, mennyiség]
  KS2 --> KS3{KS3 Megvan a teljes mennyiség?}
  KS3 -- Nem --> KS4[KS4 Hiány: másik hely javaslata;<br/>a hely a Teendőkbe ellenőrzésre]
  KS4 --> KS5
  KS3 -- Igen --> KS5[KS5 Rendelésenként külön rekesz,<br/>rekesz a csomagolóhoz]
```

- MR1: a rendelés a webshopból API-n érkezik, automatikusan: ügyfél, rendelésszám, vásárló neve és címe, tételek (cikk, db), szállítási mód / futár, megjegyzés.
- MR2: elérhető készlet = „Elérhető” állapotú készlet mínusz a már lefoglalt mennyiség; a karantén és a betárolásra váró készlet nem számít.
- MR3: a rendelés „Készlethiány” állapotba kerül, megjelenik a műszakvezető Teendők menüpontjában, az ügyfél értesítést kap; amikor készlet érkezik (BT9), a rendszer újra ellenőrzi.
- MR4: foglalás konkrét helyekre (melyik helyről mennyi). Sorrend: **FEFO** (legkorábban lejáró először), ha az ügyfélnél be van kapcsolva a lejárat kezelés; különben **FIFO** (legrégebben beérkezett először). Ehhez a készlet tételenként tárolja a beérkezés dátumát (és a lejáratot, ha van). A rendelés „Kiszedhető” állapotba kerül.
- KS1: a rendszer kiszedési feladatot képez: egy körben több rendelés, a helyek bejárási sorrendben. A 14:00-ig beérkezett rendelések elsőbbséget kapnak.
- KS2: a raktáros a kijelzett helyre megy, beszkenneli a helyet, majd a terméket (EAN), és beírja a mennyiséget. EAN nélküli cikknél a hely szkennelése azonosítja a terméket (dedikált hely), a kijelző fotót mutat. Raklap / doboz kiszedésnél az egységcímke szkennelése is elfogadott.
- Rossz hely vagy rossz termék szkennelése: hibaüzenet, nem lehet továbblépni.
- KS3 / KS4: ha a helyen kevesebb van: hiány rögzítése, a rendszer másik helyet javasol, ha van; a hely megjelenik a műszakvezető Teendők menüpontjában ellenőrzésre.
- KS5: rendelésenként külön rekesz; a rekesz vonalkódja a rendeléshez kapcsolva; a rekesz a csomagolóhelyre kerül.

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
- CS4: eltérésnél (hiány, rossz termék) a rendelés nem zárható le; Teendők + újrakiszedés, utána CS2-től folytatás.
- CS5: a csomagoló **beszkenneli a doboz / csomagolóanyag raktárhelyét**; ebből a rendszer tudja, melyik csomagolóanyag került felhasználásra, és csökkenti a készletét.
  - **A súlyt a rendszer számolja, csomagoláskor nincs mérés:** `csomag súlya = Σ (cikk súlya × db) + doboz súlya + csomagolóanyag súlya`.
  - Több csomagnál a csomagoló csomagonként jelöli, mi melyik dobozba került, és a súly csomagonként számolódik.
  - Ha mégis van súly nélküli cikk (pl. indulás előtti készlet): a rendelés nem áll meg, a címke a meglevő súlyokkal készül, a csomagoló figyelmeztetést kap, és a cikk a Teendők „Súly hiányzik” listájára kerül.
  - Ha a számolt súly túllépi a futár súlyhatárát: figyelmeztetés, a rendelést több csomagra kell bontani.
- CS6: futárcímke generálása a futár API-ján a számolt súllyal, és nyomtatása. **A futárcímke azonosítóját (csomagszám) a rendeléshez menteni kell** – erre épül a visszáru azonosítása (VR2). Több csomag esetén csomagonként külön címke és azonosító.
- CS7: a csomag a futár szerinti kiadóhelyre kerül; átadáskor a csomagok szkennelése, futáronkénti átadási lista (PDF), aláírás.
- CS8: a rendelés „Feladva”; a státusz és a csomagszám automatikusan visszamegy a webshopnak.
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
- SZ3 célhely-szabályok: EAN nélküli cikk csak a saját (dedikált) vagy üres kispolcra kerülhet; karantén helyre csak karantén készlet, karantén készlet csak karantén helyre; kiszedés alatt álló készlet nem mozgatható.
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

| Hol | Mező / beállítás | Mire hat |
|---|---|---|
| Cikk | ügyfél, cikkszám, megnevezés, fotó, tárolási mód (raklap / doboz / darabos) | azonosítás, helyjavaslat |
| Cikk | súly (g/db) – új cikknél az ügyféltől bekért adatok között | csomag súlya (CS5); ha hiányzik: mérés a BT1 előtt |
| Cikk | teli raklap mennyisége (db/raklap) | helyjavaslat: teli vagy fél raklap (BT3) |
| Cikk | kispolc minimum (db), kispolc feltöltési mennyiség (db) | automatikus utántöltés (ÁTT1) |
| Vonalkód | kód, típus (EAN-13, EAN-8, ITF-14 gyűjtőkarton), cikk; egy cikkhez több is | azonosítás ügyfél + kód alapján |
| Csomagolóanyag-törzs | doboz / boríték / töltőanyag, megnevezés, méret, súly (g), raktárhely; készlet helyenként | csomag súlya, anyagfelhasználás (CS5) |
| Ügyfél | LOT / lejárat / sorozatszám kezelése (be/ki) | bekérés átvételkor, FEFO foglalás |
| Felhasználó | „Szabad áttárolás” jog (igen/nem) | SZ1 |
| Felhasználó | műszakvezetői jogkör | ismeretlen kód hozzárendelése (ÁT5), Teendők |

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

Készletmozgás: a foglalás csökkenti az elérhető mennyiséget; kiszedéskor a készlet a helyről a rekeszre kerül; feladáskor kikerül a készletből.

---

## 11. Döntések (kérdések és válaszok)

| Kérdés | Döntés |
|---|---|
| Milyen formában érkezik az áru? | Teli raklap, fél raklap, doboz és darabos (kispolcra) |
| Mi a teendő, ha a cikk nincs a cikktörzsben? | Az ügyféltől bekérjük az adatokat, felvesszük |
| Milyen raktárkezelő rendszer? | Egyedi fejlesztés |
| Kell LOT / lejárat / sorozatszám kezelés? | Csak a beállított ügyfeleknél |
| Betárolási határidő? | Beérkezéstől 24 órán belül |
| Egy átvétel mindig egy ügyfélhez tartozik? | Igen, az átvétel indításakor ügyfelet választunk |
| Ki rendelhet új EAN-t egy cikkhez? | Csak műszakvezető jogosultsággal |
| Helyjavaslat szabálya? | Ahol a cikk már van, különben szabad hely a zónában |
| Mi alapján azonosítjuk a visszárut? | Futárcímke (csomagszám) alapján automatikusan, mert a rendszerünk küldi API-n a futárnak |
| Ki dönt a nem értékesíthető visszáruról? | Az ügyfél, az ügyfélportál Teendők listájában, két gomb közül, megerősítéssel |
| Hogyan érkeznek a rendelések? | Webshopból API-n, automatikusan |
| Egy kiszedő körben több rendelés? | Igen, rendelésenként külön rekeszbe |
| Foglalási sorrend? | FEFO és FIFO |
| Lehet egy rendelés több csomag? | Igen, csomagonként külön futárcímke |
| Van súlymérés csomagoláskor? | Nincs: a rendszer számolja a cikktörzs és a doboz súlya alapján |
| Napi zárási idő? | 14:00-ig beérkezett rendelés aznap megy |

## 12. Nyitott kérdés

- A visszárunál (VR7) az ügyfélportálon megjelenő **két döntési gomb neve**.
