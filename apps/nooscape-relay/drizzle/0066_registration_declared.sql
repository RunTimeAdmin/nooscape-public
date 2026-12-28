-- What a registration file says about its own agent (migration 0066; docs/approvals/2026-12-09-registration-claims.md, "The agent's own words").
-- The claims step already reads the whole file. This adds one nullable column for a short JSON text taken from it: the description, the services and
-- whether it says it takes x402. A null reads as "not kept yet", so a row that has none changes nothing. The step fills it the next time it reads a file.
-- The boot runner applies it before traffic, so the code that reads the column never ships ahead of it. The table holds under ten thousand rows and the
-- ALTER adds a nullable column, so it is quick.
-- Rolling back is ALTER TABLE agent_registration_claims DROP COLUMN declared and deleting version 66 from nooscape_schema_migrations.
ALTER TABLE `agent_registration_claims` ADD `declared` text;
