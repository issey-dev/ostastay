-- Nationality and country now follow MIRA's nationality list (owner, 2026-12-22;
-- src/lib/countries.ts). Seven territories MIRA does not list are no longer offered: a stored
-- value on one of them becomes the country MIRA reports it under (owner, 2026-12-21).
-- Data only. Matches the stored alpha-2 code, case- and space-insensitively; anything else
-- (other codes, names, enterprise-added nationalities) is left as it is.

CREATE TEMP TABLE "_mira_country_remap" (old_code TEXT PRIMARY KEY, new_code TEXT NOT NULL);
INSERT INTO "_mira_country_remap" VALUES
  ('AX', 'FI'), ('JE', 'GB'), ('IM', 'GB'), ('MF', 'FR'), ('CW', 'NL'), ('SX', 'NL'), ('BQ', 'NL');

UPDATE "Profile" t SET "nationality" = m.new_code
  FROM "_mira_country_remap" m WHERE UPPER(TRIM(t."nationality")) = m.old_code;

UPDATE "ProfileAddress" t SET "country" = m.new_code
  FROM "_mira_country_remap" m WHERE UPPER(TRIM(t."country")) = m.old_code;

UPDATE "ProfileDocument" t SET "issuingCountry" = m.new_code
  FROM "_mira_country_remap" m WHERE UPPER(TRIM(t."issuingCountry")) = m.old_code;

UPDATE "ERegistrationGuestSlot" t SET "nationality" = m.new_code
  FROM "_mira_country_remap" m WHERE UPPER(TRIM(t."nationality")) = m.old_code;

UPDATE "ERegistrationGuestSlot" t SET "addressCountry" = m.new_code
  FROM "_mira_country_remap" m WHERE UPPER(TRIM(t."addressCountry")) = m.old_code;

UPDATE "ERegistrationGuestSlot" t SET "issuingCountry" = m.new_code
  FROM "_mira_country_remap" m WHERE UPPER(TRIM(t."issuingCountry")) = m.old_code;

-- An enterprise's rename of one of those entries (Hub > Guest Lists > Nationalities) would
-- otherwise turn into an added nationality with no MIRA code.
DELETE FROM "SystemCode" s USING "_mira_country_remap" m
  WHERE s."category" = 'NATIONALITY' AND UPPER(TRIM(s."code")) = m.old_code;

DROP TABLE "_mira_country_remap";
