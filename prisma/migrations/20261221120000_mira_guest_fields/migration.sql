-- MIRA guest registration (owner, 2026-12-21; DECISIONS "MIRA guest registration").

-- 1. Green Tax category is stored on the profile (4, infant, is never stored).
ALTER TABLE "Profile" ADD COLUMN "greenTaxCategory" INTEGER NOT NULL DEFAULT 1;

-- Maldivians → 2 (nationality is an ISO code, but older rows may hold a name or alpha-3).
UPDATE "Profile" SET "greenTaxCategory" = 2
WHERE upper(trim("nationality")) IN ('MV', 'MDV', 'MALDIVES', 'MALDIVIAN');

-- The manual "Green Tax exempt" tick and the work-permit tick on an ID document both become
-- 3, "not subject to Green Tax (other than Maldivians)".
UPDATE "Profile" p SET "greenTaxCategory" = 3
WHERE p."greenTaxCategory" = 1
  AND (p."greenTaxExempt" = true
       OR EXISTS (SELECT 1 FROM "ProfileDocument" d WHERE d."upid" = p."upid" AND d."isWorkPermit" = true));

ALTER TABLE "Profile" DROP COLUMN "greenTaxExempt";
ALTER TABLE "ProfileDocument" DROP COLUMN "isWorkPermit";

-- 2. Title is MR | MRS | MS only; anything else is cleared (flagged as missing for MIRA).
UPDATE "Profile" SET "title" = CASE regexp_replace(upper(coalesce("title", '')), '[^A-Z]', '', 'g')
    WHEN 'MR' THEN 'MR' WHEN 'MISTER' THEN 'MR'
    WHEN 'MRS' THEN 'MRS'
    WHEN 'MS' THEN 'MS' WHEN 'MISS' THEN 'MS'
    ELSE NULL END
WHERE "title" IS NOT NULL;

-- 3. Gender is M | F only (eRegistration used to store MALE / FEMALE / OTHER).
UPDATE "Profile" SET "gender" = CASE upper(trim("gender"))
    WHEN 'M' THEN 'M' WHEN 'MALE' THEN 'M'
    WHEN 'F' THEN 'F' WHEN 'FEMALE' THEN 'F'
    ELSE NULL END
WHERE "gender" IS NOT NULL;
UPDATE "ERegistrationGuestSlot" SET "gender" = CASE upper(trim("gender"))
    WHEN 'M' THEN 'M' WHEN 'MALE' THEN 'M'
    WHEN 'F' THEN 'F' WHEN 'FEMALE' THEN 'F'
    ELSE NULL END
WHERE "gender" IS NOT NULL;

-- 4. ID types are PASSPORT | NATIONAL_ID | VISA | DRIVERS_LICENSE | OTHER. Each old code is
-- mapped. The type is part of a unique key (upid + type + number), so where several of a
-- profile's documents with the same number map to the same type ("Passport" and "PP"), or one
-- already has it, only one takes the new type; the others keep their old code, which the app
-- still reads as that type (normalizeIdType). The migration never fails on this.
CREATE TEMP TABLE "_id_type_map" AS
SELECT d."id", d."upid", d."documentNumber", d."documentType", d."createdAt", CASE
    WHEN k IN ('PASSPORT', 'PP') THEN 'PASSPORT'
    WHEN k IN ('NATIONALID', 'NID', 'NATIONALIDCARD', 'NATIONALIDENTITYCARD', 'IDCARD') THEN 'NATIONAL_ID'
    WHEN k = 'VISA' THEN 'VISA'
    WHEN k IN ('DRIVERSLICENSE', 'DRIVERSLICENCE', 'DRIVINGLICENSE', 'DRIVINGLICENCE', 'DL') THEN 'DRIVERS_LICENSE'
    ELSE 'OTHER' END AS "newType"
FROM (SELECT *, regexp_replace(upper("documentType"), '[^A-Z]', '', 'g') AS k FROM "ProfileDocument") d;

UPDATE "ProfileDocument" pd SET "documentType" = r."newType"
FROM (
  SELECT m."id", m."newType",
         row_number() OVER (
           PARTITION BY m."upid", m."documentNumber", m."newType"
           ORDER BY (m."documentType" = m."newType") DESC, m."createdAt", m."id"
         ) AS rn
  FROM "_id_type_map" m
) r
WHERE pd."id" = r."id" AND r.rn = 1 AND pd."documentType" <> r."newType";
DROP TABLE "_id_type_map";

-- 5. The three lists are no longer configurable: remove their enterprise rows.
DELETE FROM "SystemCode" WHERE "category" IN ('TITLE', 'GENDER', 'ID_TYPE');
