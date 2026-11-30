CREATE TABLE `puzzlePieces` (
	`id` int AUTO_INCREMENT NOT NULL,
	`stageId` int NOT NULL,
	`pieceIndex` int NOT NULL,
	`rowIndex` int NOT NULL,
	`columnIndex` int NOT NULL,
	`xPercent` int NOT NULL,
	`yPercent` int NOT NULL,
	`widthPercent` int NOT NULL,
	`heightPercent` int NOT NULL,
	`shapeData` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `puzzlePieces_id` PRIMARY KEY(`id`),
	CONSTRAINT `puzzle_pieces_stage_piece_unique` UNIQUE(`stageId`,`pieceIndex`),
	CONSTRAINT `puzzle_pieces_stage_cell_unique` UNIQUE(`stageId`,`rowIndex`,`columnIndex`)
);
--> statement-breakpoint
CREATE TABLE `stagePuzzleConfigs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`stageId` int NOT NULL,
	`puzzleType` enum('grid') NOT NULL DEFAULT 'grid',
	`rows` int NOT NULL DEFAULT 3,
	`columns` int NOT NULL DEFAULT 3,
	`totalPieces` int NOT NULL DEFAULT 9,
	`revealStrategy` enum('one_per_correct_card') NOT NULL DEFAULT 'one_per_correct_card',
	`difficulty` enum('easy','medium','hard') NOT NULL DEFAULT 'medium',
	`aspectRatio` varchar(24) NOT NULL DEFAULT '16:9',
	`focalPointX` int NOT NULL DEFAULT 50,
	`focalPointY` int NOT NULL DEFAULT 50,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `stagePuzzleConfigs_id` PRIMARY KEY(`id`),
	CONSTRAINT `stage_puzzle_configs_stage_unique` UNIQUE(`stageId`)
);
--> statement-breakpoint
CREATE TABLE `teamPuzzleDiscoveries` (
	`id` int AUTO_INCREMENT NOT NULL,
	`sessionId` int NOT NULL,
	`teamId` int NOT NULL,
	`stageId` int NOT NULL,
	`pieceId` int NOT NULL,
	`sourceClaimId` int,
	`idempotencyKey` varchar(180) NOT NULL,
	`discoveredAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `teamPuzzleDiscoveries_id` PRIMARY KEY(`id`),
	CONSTRAINT `team_puzzle_discoveries_scope_piece_unique` UNIQUE(`sessionId`,`teamId`,`stageId`,`pieceId`),
	CONSTRAINT `team_puzzle_discoveries_idempotency_unique` UNIQUE(`idempotencyKey`)
);
--> statement-breakpoint
ALTER TABLE `cardClaims` ADD `activeCardKey` varchar(180);--> statement-breakpoint
ALTER TABLE `cardClaims` ADD `activeTeamKey` varchar(180);--> statement-breakpoint
ALTER TABLE `cardClaims` ADD CONSTRAINT `card_claims_active_card_unique` UNIQUE(`activeCardKey`);--> statement-breakpoint
ALTER TABLE `cardClaims` ADD CONSTRAINT `card_claims_active_team_unique` UNIQUE(`activeTeamKey`);--> statement-breakpoint
ALTER TABLE `puzzlePieces` ADD CONSTRAINT `puzzlePieces_stageId_storyStages_id_fk` FOREIGN KEY (`stageId`) REFERENCES `storyStages`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stagePuzzleConfigs` ADD CONSTRAINT `stagePuzzleConfigs_stageId_storyStages_id_fk` FOREIGN KEY (`stageId`) REFERENCES `storyStages`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamPuzzleDiscoveries` ADD CONSTRAINT `teamPuzzleDiscoveries_sessionId_gameSessions_id_fk` FOREIGN KEY (`sessionId`) REFERENCES `gameSessions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamPuzzleDiscoveries` ADD CONSTRAINT `teamPuzzleDiscoveries_teamId_roomTeams_id_fk` FOREIGN KEY (`teamId`) REFERENCES `roomTeams`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamPuzzleDiscoveries` ADD CONSTRAINT `teamPuzzleDiscoveries_stageId_storyStages_id_fk` FOREIGN KEY (`stageId`) REFERENCES `storyStages`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamPuzzleDiscoveries` ADD CONSTRAINT `teamPuzzleDiscoveries_pieceId_puzzlePieces_id_fk` FOREIGN KEY (`pieceId`) REFERENCES `puzzlePieces`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `teamPuzzleDiscoveries` ADD CONSTRAINT `teamPuzzleDiscoveries_sourceClaimId_cardClaims_id_fk` FOREIGN KEY (`sourceClaimId`) REFERENCES `cardClaims`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `puzzle_pieces_stage_idx` ON `puzzlePieces` (`stageId`);--> statement-breakpoint
CREATE INDEX `stage_puzzle_configs_stage_idx` ON `stagePuzzleConfigs` (`stageId`);--> statement-breakpoint
CREATE INDEX `team_puzzle_discoveries_session_idx` ON `teamPuzzleDiscoveries` (`sessionId`);--> statement-breakpoint
CREATE INDEX `team_puzzle_discoveries_team_stage_idx` ON `teamPuzzleDiscoveries` (`teamId`,`stageId`);