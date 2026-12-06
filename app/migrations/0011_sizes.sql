-- Befér-e (betárolás, BT3-BT4 és BT7-BT8): the size of one piece of an article, and the inside of a
-- location type, in centimetres. Without them the fit is not checked.
ALTER TABLE products ADD COLUMN length_cm REAL;
ALTER TABLE products ADD COLUMN width_cm REAL;
ALTER TABLE products ADD COLUMN height_cm REAL;

ALTER TABLE location_types ADD COLUMN width_cm REAL;
ALTER TABLE location_types ADD COLUMN depth_cm REAL;
ALTER TABLE location_types ADD COLUMN height_cm REAL;

-- The size typed in as text so far ("120x80x180", "60 x 40 x 40 cm") becomes the numbers.
UPDATE location_types SET
  width_cm = NULLIF(CAST(substr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), 1, instr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), 'x') - 1) AS REAL), 0),
  depth_cm = NULLIF(CAST(substr(substr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), instr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), 'x') + 1), 1, instr(substr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), instr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), 'x') + 1), 'x') - 1) AS REAL), 0),
  height_cm = NULLIF(CAST(substr(substr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), instr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), 'x') + 1), instr(substr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), instr(lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')), 'x') + 1), 'x') + 1) AS REAL), 0)
WHERE lower(replace(replace(replace(size, '×', 'x'), ' ', ''), 'cm', '')) GLOB '*x*x*';
