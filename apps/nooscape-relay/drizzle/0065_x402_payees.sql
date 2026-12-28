-- Where the x402 sellers among the listed agents ask to be paid (migration 0065; docs/approvals/2026-12-16-x402-seller-payees.md). The payee step asks one
-- resource of each host once a day, without paying, and keeps the network and payee of each payment option with the first and last day it was seen.
-- `x402_hosts` has one row a host (what was found there, and the pinned resource); `x402_host_payees` one row a payee on a resource and network.
-- `host` takes the collation of agent_directory_entries, which it is joined to: the runner aligns the database's default before the pending files. The
-- resource, the network and the payee are compared byte for byte (utf8mb4_bin), because two Solana addresses can differ by case alone.
-- Two idempotent CREATE TABLEs with their indexes inside them: no ALTER of a live table, and a re-run after a crash is a no-op. The boot runner applies it
-- (it is not in MANUAL_MIGRATIONS). Production's log was read on 2026-12-16 and ends at 64. The tables start empty and nothing public reads them.
-- Rolling back is DROP TABLE x402_host_payees, x402_hosts and deleting version 65 from nooscape_schema_migrations; the step then does nothing.
CREATE TABLE IF NOT EXISTS `x402_hosts` (
	`host` varchar(255) NOT NULL,
	`status` enum('found','none_found','failed') NOT NULL,
	`resource` varchar(1024) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL,
	`changesOften` boolean NOT NULL DEFAULT false,
	`attempts` int NOT NULL DEFAULT 0,
	`lastAttemptAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`lastReadAt` timestamp NULL DEFAULT NULL,
	CONSTRAINT `x402_hosts_host` PRIMARY KEY(`host`),
	INDEX `x402_hosts_due_idx` (`status`,`lastAttemptAt`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `x402_host_payees` (
	`host` varchar(255) NOT NULL,
	`resourceHash` varchar(64) NOT NULL,
	`network` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`payTo` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`firstSeenAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`lastSeenAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `x402_host_payees_pk` PRIMARY KEY(`host`,`resourceHash`,`network`,`payTo`)
);
