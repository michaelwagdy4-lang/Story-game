CREATE TABLE `cardClaims` (
	`id` int AUTO_INCREMENT NOT NULL,
	`sessionId` int NOT NULL,
	`cardId` int NOT NULL,
	`teamId` int NOT NULL,
	`playerId` int NOT NULL,
	`status` enum('claimed','placed','returned') NOT NULL DEFAULT 'claimed',
	`claimedAt` timestamp NOT NULL DEFAULT (now()),
	`resolvedAt` timestamp,
	CONSTRAINT `cardClaims_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `gameSessions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`roomId` int NOT NULL,
	`status` enum('active','completed') NOT NULL DEFAULT 'active',
	`startedAt` timestamp NOT NULL DEFAULT (now()),
	`completedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `gameSessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `game_sessions_room_unique` UNIQUE(`roomId`)
);
--> statement-breakpoint
CREATE TABLE `teamStageProgress` (
	`id` int AUTO_INCREMENT NOT NULL,
	`sessionId` int NOT NULL,
	`teamId` int NOT NULL,
	`stageId` int NOT NULL,
	`revealedPieces` int NOT NULL DEFAULT 0,
	`totalPieces` int NOT NULL DEFAULT 1,
	`correctCards` int NOT NULL DEFAULT 0,
	`wrongCards` int NOT NULL DEFAULT 0,
	`status` enum('waiting','playing','completed') NOT NULL DEFAULT 'waiting',
	`completedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `teamStageProgress_id` PRIMARY KEY(`id`),
	CONSTRAINT `team_stage_progress_unique` UNIQUE(`sessionId`,`teamId`,`stageId`)
);
--> statement-breakpoint
ALTER TABLE `cardClaims` ADD CONSTRAINT `cardClaims_sessionId_gameSessions_id_fk` FOREIGN KEY (`sessionId`) REFERENCES `gameSessions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cardClaims` ADD CONSTRAINT `cardClaims_cardId_cards_id_fk` FOREIGN KEY (`cardId`) REFERENCES `cards`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cardClaims` ADD CONSTRAINT `cardClaims_teamId_roomTeams_id_fk` FOREIGN KEY (`teamId`) REFERENCES `roomTeams`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cardClaims` ADD CONSTRAINT `cardClaims_playerId_roomPlayers_id_fk` FOREIGN KEY (`playerId`) REFERENCES `roomPlayers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gameSessions` ADD CONSTRAINT `gameSessions_roomId_gameRooms_id_fk` FOREIGN KEY (`roomId`) REFERENCES `gameRooms`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamStageProgress` ADD CONSTRAINT `teamStageProgress_sessionId_gameSessions_id_fk` FOREIGN KEY (`sessionId`) REFERENCES `gameSessions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamStageProgress` ADD CONSTRAINT `teamStageProgress_teamId_roomTeams_id_fk` FOREIGN KEY (`teamId`) REFERENCES `roomTeams`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamStageProgress` ADD CONSTRAINT `teamStageProgress_stageId_storyStages_id_fk` FOREIGN KEY (`stageId`) REFERENCES `storyStages`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `card_claims_session_card_idx` ON `cardClaims` (`sessionId`,`cardId`);--> statement-breakpoint
CREATE INDEX `card_claims_team_idx` ON `cardClaims` (`teamId`);--> statement-breakpoint
CREATE INDEX `card_claims_player_idx` ON `cardClaims` (`playerId`);--> statement-breakpoint
CREATE INDEX `game_sessions_room_idx` ON `gameSessions` (`roomId`);--> statement-breakpoint
CREATE INDEX `team_stage_progress_session_idx` ON `teamStageProgress` (`sessionId`);--> statement-breakpoint
CREATE INDEX `team_stage_progress_team_idx` ON `teamStageProgress` (`teamId`);--> statement-breakpoint
CREATE INDEX `team_stage_progress_stage_idx` ON `teamStageProgress` (`stageId`);