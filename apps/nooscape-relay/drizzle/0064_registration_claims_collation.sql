-- Migration 0064: give agent_registration_claims the collation of the entries it joins.
--
-- 0063 created the table without naming a collation, so it took the database's default. On production that default
-- (utf8mb4_general_ci) differs from the collation every older table carries (utf8mb4_unicode_ci, from the import), and the
-- claims step's join on sourceId and externalKey failed with a mix of collations. A fresh MySQL 8 database (CI) gives every
-- table utf8mb4_0900_ai_ci, so a fixed collation here would break the same join there. The table therefore takes the
-- collation of agent_directory_entries.externalKey, wherever it runs.
--
-- The table is empty on production (every run of the step failed before it wrote), so the conversion is instant. Running the
-- file again converts the table to the collation it already has, which changes nothing.
SET @claims_collation = (SELECT `COLLATION_NAME` FROM information_schema.`COLUMNS` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = 'agent_directory_entries' AND `COLUMN_NAME` = 'externalKey');
--> statement-breakpoint
SET @claims_alter = CONCAT('ALTER TABLE `agent_registration_claims` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @claims_collation);
--> statement-breakpoint
PREPARE claims_alter FROM @claims_alter;
--> statement-breakpoint
EXECUTE claims_alter;
--> statement-breakpoint
DEALLOCATE PREPARE claims_alter;
