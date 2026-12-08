-- Csomagolóanyag felára ügyfelenként (az ügyfél Tarifák füle): a listaárra tett százalék, amelyet
-- az ügyfél a csomagolóanyagért fizet. Üresen (NULL) az általános felár érvényes (Számlázás
-- beállításai, packaging_markup_pct).
ALTER TABLE clients ADD COLUMN packaging_markup_pct REAL;
