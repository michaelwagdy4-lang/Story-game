CREATE TABLE `scoreLedger` (
	`id` int AUTO_INCREMENT NOT NULL,
	`sessionId` int NOT NULL,
	`roomId` int NOT NULL,
	`playerId` int,
	`teamId` int,
	`cardId` int,
	`stageId` int,
	`eventType` enum('correct_card','wrong_card','stage_completion','story_completion') NOT NULL,
	`pointsDelta` int NOT NULL,
	`idempotencyKey` varchar(180) NOT NULL,
	`metadata` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `scoreLedger_id` PRIMARY KEY(`id`),
	CONSTRAINT `score_ledger_idempotency_unique` UNIQUE(`idempotencyKey`)
);
--> statement-breakpoint
ALTER TABLE `scoreLedger` ADD CONSTRAINT `scoreLedger_sessionId_gameSessions_id_fk` FOREIGN KEY (`sessionId`) REFERENCES `gameSessions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scoreLedger` ADD CONSTRAINT `scoreLedger_roomId_gameRooms_id_fk` FOREIGN KEY (`roomId`) REFERENCES `gameRooms`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scoreLedger` ADD CONSTRAINT `scoreLedger_playerId_roomPlayers_id_fk` FOREIGN KEY (`playerId`) REFERENCES `roomPlayers`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scoreLedger` ADD CONSTRAINT `scoreLedger_teamId_roomTeams_id_fk` FOREIGN KEY (`teamId`) REFERENCES `roomTeams`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scoreLedger` ADD CONSTRAINT `scoreLedger_cardId_cards_id_fk` FOREIGN KEY (`cardId`) REFERENCES `cards`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scoreLedger` ADD CONSTRAINT `scoreLedger_stageId_storyStages_id_fk` FOREIGN KEY (`stageId`) REFERENCES `storyStages`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `score_ledger_session_idx` ON `scoreLedger` (`sessionId`);--> statement-breakpoint
CREATE INDEX `score_ledger_team_idx` ON `scoreLedger` (`teamId`);--> statement-breakpoint
CREATE INDEX `score_ledger_player_idx` ON `scoreLedger` (`playerId`);