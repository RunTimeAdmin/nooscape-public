-- What a listed entry's registration file claims (migration 0063; docs/approvals/2026-12-09-registration-claims.md). The claims step reads the file behind
-- the link of a listed entry on Base, Arc, Ethereum, Monad, Gnosis and Celo and keeps here only what the file claims for this chain: the numeric ids it gives
-- for the registry and the wallets it names, with the wallet the registry held at the same time. One row per entry, replaced at each read.
-- One idempotent CREATE TABLE with its index inside it: no ALTER of a live table, and a re-run after a crash is a no-op. The boot runner applies it (it is
-- not in MANUAL_MIGRATIONS). Production's log read "Schema is current" through 62 at the deploy of 2026-12-08, so 63 is free; check it before relying on
-- that. The table starts empty and nothing reads it yet, so nothing changes on the day it ships.
-- Rolling back is DROP TABLE agent_registration_claims and deleting version 63 from nooscape_schema_migrations; the step then logs that the table is missing
-- and does nothing.
CREATE TABLE IF NOT EXISTS `agent_registration_claims` (
	`sourceId` varchar(36) NOT NULL,
	`externalKey` varchar(512) NOT NULL,
	`uriHash` varchar(64) NOT NULL,
	`status` enum('read','not_registration','gone','failed') NOT NULL,
	`failReason` varchar(200) NULL DEFAULT NULL,
	`attempts` int NOT NULL DEFAULT 0,
	`lastAttemptAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`readAt` timestamp NULL DEFAULT NULL,
	`namesThisRegistry` boolean NULL DEFAULT NULL,
	`claimedIds` varchar(640) NULL DEFAULT NULL,
	`claimedWallets` varchar(180) NULL DEFAULT NULL,
	`chainWalletStatus` enum('held','none','not_read') NULL DEFAULT NULL,
	`chainWallet` varchar(42) NULL DEFAULT NULL,
	`chainReadAt` timestamp NULL DEFAULT NULL,
	CONSTRAINT `agent_registration_claims_pk` PRIMARY KEY(`sourceId`,`externalKey`),
	INDEX `agent_registration_claims_due_idx` (`sourceId`,`status`,`lastAttemptAt`)
);
