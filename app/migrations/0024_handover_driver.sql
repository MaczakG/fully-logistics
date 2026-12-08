-- Futárátadás (CS7): the driver who takes the parcels, by name and vehicle plate, on the list too.
ALTER TABLE handovers ADD COLUMN driver_name TEXT NOT NULL DEFAULT '';
ALTER TABLE handovers ADD COLUMN plate TEXT NOT NULL DEFAULT '';
