# A WMS az AWS-en, használat szerinti díjjal (AWS Lambda)

Ez a telepítés csak akkor kerül pénzbe, amikor használják. Nincs állandóan futó szerver: minden
kérésre az AWS Lambda indítja el az alkalmazást, és csak a futás idejét számolja. A régi, fix havi
díjas változat a [../aws/README.md](../aws/README.md) (Lightsail).

| Elem | Mi ez | Költség |
| --- | --- | --- |
| AWS Lambda (`fully-wms`) | az alkalmazás, egy függvénycímen (function URL), HTTPS-sel | kérésenként; havi 1 millió kérés és 400 000 GB-másodperc ingyenes |
| EFS (`fully-wms`) | az adatbázis (SQLite fájl) hálózati lemezen | a tárolt méret után, kb. 0,36 USD / GB / hó; kis adatbázisnál pár cent |
| S3 (`fully-wms-…`) | a feltöltött fájlok és az óránkénti adatbázis-mentések | pár cent |
| `fully-wms-egress` | kimenő hívások (futárok, webshopok) | kérésenként, a fenti ingyenes kereten belül |
| VPC, IPv6 kijárat, S3 végpont, időzítések | hálózat és ütemezés | ingyenes |

Használat nélkül a havi költség jellemzően 1 USD alatt marad. Az ütemezett feladatok (webshop-
rendelések letöltése tízpercenként, óránként mentés) az ingyenes kereten belül futnak.

**Mire számíts:**
- Hosszabb szünet után az első kérés 3-6 másodperc (a Lambda „felébred”), utána gyors.
- Egy kérés legfeljebb 6 MB lehet, ezért a feltöltött fájl legfeljebb kb. 4,5 MB lehet. Egy válasz
  legfeljebb 20 MB lehet: nagyon nagy exportnál szűkíts a szűrőkkel.
- Az adatbázis hálózati lemezen van: kevés egyidejű felhasználóra jó (egy raktár csapata), nagy
  forgalomra nem.

## Hogyan épül fel

- **Hálózat:** saját VPC (`fully-wms`), két alhálózattal. Az internetet IPv6-on éri el egy ingyenes
  kimenő átjárón; IPv4-es NAT nincs, mert az óradíjas. Az S3-at ingyenes végponton át éri el.
- **Kimenő hívások:** a csak IPv4-en elérhető szolgáltatásokat (pl. Foxpost, GLS) a
  `fully-wms-egress` függvény hívja meg helyette. Az a VPC-n kívül fut, és csak az alkalmazás
  hívhatja.
- **Adatbázis:** `/mnt/data/wms.sqlite` az EFS-en, `SQLITE_JOURNAL_MODE=DELETE` (hálózati lemezen
  nincs WAL). Az adatbázis-frissítések (migrációk) az első kéréskor maguktól lefutnak. A folyamat-
  specifikáció szerinti újraépítés (2026. december) új adatbázissal indult; a korábbi verzió
  adatbázisa érintetlenül megmaradt: `/mnt/data/app.sqlite`.
- **Mentés:** óránként az S3-ba (`backups/db/`): az utolsó 48 óra minden mentése, utána 60 napig
  napi egy.
- **Titkok:** az `ENCRYPTION_KEY` és a `SETUP_TOKEN` csak a függvény beállításai között van
  (titkosítva). Az `ENCRYPTION_KEY` egyszer készül, és minden telepítés megtartja.

## Telepítés és frissítés

Kell hozzá az AWS CLI és egy AWS kulcs a környezetben (`AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, régió: `eu-central-1`).

```bash
cd app
node deploy/aws-lambda/deploy.mjs
```

Létrehozza, ami még hiányzik, és feltölti a mostani verziót. Újra futtatva csak a kódot és a
beállításokat frissíti. Az első futás végén kiírja a címet és a **telepítési kódot**: az első
belépéskor ezzel hozod létre az első adminisztrátort.

A `config.json` a nem titkos azonosítókat őrzi (tárhely, hálózat, cím); ezt commitold.

## Mintaadatok

Új, üres példányra (az első adminisztrátor létrehozása előtt) mintaadatok tölthetők: három ügyfél
cikkekkel, helyek, csomagolóanyagok, felhasználók, és a folyamatok egy-egy lefutása (átvétel,
betárolás, rendelések, kiszedés, csomagolás, átadás, visszáru), néhány lépés szándékosan nyitva
hagyva, hogy legyen mit kipróbálni a kézi eszközön.

```bash
SETUP_TOKEN=… node tools/sample-data.mjs https://….lambda-url.eu-central-1.on.aws
```

A végén kiírja a felhasználókat és a jelszavukat.

## Feladatok

```bash
node deploy/aws-lambda/deploy.mjs task backup        # azonnali mentés
node deploy/aws-lambda/deploy.mjs task net           # eléri-e a külvilágot
node deploy/aws-lambda/deploy.mjs task migrate       # adatbázis-frissítések (az első kérés is lefuttatja)
```

## Saját domain

A függvénycím (`https://….lambda-url.eu-central-1.on.aws`) mögé CloudFront tehető saját névvel
(pl. `wms.fully.hu`). Ez is használat szerint fizetős, és van havi ingyenes kerete. Ehhez egy
tanúsítvány és egy DNS-rekord kell a Cloudflare-en.

## Törlés

A teljes telepítés a `fully-wms` nevű elemekből áll: Lambda függvények, EventBridge szabályok,
EFS, VPC, S3 tárhely, IAM szerepek (`fully-wms-app`, `fully-wms-egress`). Az S3 tárhely és az EFS
törlésével az adatok is elvesznek; előtte ments.
