CREATE TABLE `auditEvents` (
	`id` int AUTO_INCREMENT NOT NULL,
	`actorUserId` int,
	`action` varchar(120) NOT NULL,
	`entityType` varchar(80) NOT NULL,
	`entityId` varchar(80),
	`metadata` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `auditEvents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `cards` (
	`id` int AUTO_INCREMENT NOT NULL,
	`storyId` int NOT NULL,
	`stageId` int,
	`title` varchar(220) NOT NULL,
	`body` text NOT NULL,
	`detail` text,
	`cardType` enum('information','character','event','location','verse','question','context','evidence','challenge','distractor') NOT NULL DEFAULT 'information',
	`difficulty` enum('easy','medium','hard') NOT NULL DEFAULT 'medium',
	`isDistractor` boolean NOT NULL DEFAULT false,
	`educationalExplanation` text,
	`biblicalReference` varchar(220),
	`question` text,
	`answer` text,
	`active` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `cards_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `gameRooms` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(16) NOT NULL,
	`name` varchar(180) NOT NULL,
	`description` text,
	`storyId` int NOT NULL,
	`hostUserId` int NOT NULL,
	`passwordHash` varchar(255),
	`status` enum('draft','open','lobby','countdown','active','paused','completed','closed') NOT NULL DEFAULT 'draft',
	`maxPlayers` int NOT NULL DEFAULT 20,
	`teamCount` int NOT NULL DEFAULT 4,
	`playersPerTeam` int NOT NULL DEFAULT 4,
	`countdownSeconds` int NOT NULL DEFAULT 3,
	`correctPoints` int NOT NULL DEFAULT 1,
	`wrongPenalty` int NOT NULL DEFAULT 1,
	`completionBonus` int NOT NULL DEFAULT 10,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `gameRooms_id` PRIMARY KEY(`id`),
	CONSTRAINT `game_rooms_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `roomPlayers` (
	`id` int AUTO_INCREMENT NOT NULL,
	`roomId` int NOT NULL,
	`teamId` int,
	`userId` int,
	`displayName` varchar(120) NOT NULL,
	`guestSessionHash` varchar(128),
	`status` enum('online','offline','waiting','playing','completed','removed') NOT NULL DEFAULT 'waiting',
	`individualScore` int NOT NULL DEFAULT 0,
	`joinedAt` timestamp NOT NULL DEFAULT (now()),
	`lastSeenAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `roomPlayers_id` PRIMARY KEY(`id`),
	CONSTRAINT `room_players_room_session_unique` UNIQUE(`roomId`,`guestSessionHash`)
);
--> statement-breakpoint
CREATE TABLE `roomTeams` (
	`id` int AUTO_INCREMENT NOT NULL,
	`roomId` int NOT NULL,
	`name` varchar(120) NOT NULL,
	`color` varchar(32) NOT NULL,
	`maxPlayers` int NOT NULL,
	`assignedStageId` int,
	`status` enum('waiting','ready','playing','completed') NOT NULL DEFAULT 'waiting',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `roomTeams_id` PRIMARY KEY(`id`),
	CONSTRAINT `room_teams_room_name_unique` UNIQUE(`roomId`,`name`)
);
--> statement-breakpoint
CREATE TABLE `stories` (
	`id` int AUTO_INCREMENT NOT NULL,
	`slug` varchar(120) NOT NULL,
	`title` varchar(220) NOT NULL,
	`subtitle` varchar(320),
	`description` text,
	`category` varchar(80),
	`educationalObjective` text,
	`storyLanguage` varchar(12) NOT NULL DEFAULT 'ar',
	`coverImageUrl` varchar(1024),
	`status` enum('draft','under_review','approved','published','archived') NOT NULL DEFAULT 'draft',
	`version` int NOT NULL DEFAULT 1,
	`createdBy` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `stories_id` PRIMARY KEY(`id`),
	CONSTRAINT `stories_slug_unique` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `storyStages` (
	`id` int AUTO_INCREMENT NOT NULL,
	`storyId` int NOT NULL,
	`stageNumber` int NOT NULL,
	`title` varchar(220) NOT NULL,
	`subtitle` varchar(320),
	`description` text,
	`hint` text,
	`educationalExplanation` text,
	`learningObjective` text,
	`imageUrl` varchar(1024),
	`blurredImageUrl` varchar(1024),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `storyStages_id` PRIMARY KEY(`id`),
	CONSTRAINT `story_stages_story_order_unique` UNIQUE(`storyId`,`stageNumber`)
);
--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `role` enum('user','admin','player','game_host','content_admin','super_admin') NOT NULL DEFAULT 'player';--> statement-breakpoint
ALTER TABLE `auditEvents` ADD CONSTRAINT `auditEvents_actorUserId_users_id_fk` FOREIGN KEY (`actorUserId`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cards` ADD CONSTRAINT `cards_storyId_stories_id_fk` FOREIGN KEY (`storyId`) REFERENCES `stories`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cards` ADD CONSTRAINT `cards_stageId_storyStages_id_fk` FOREIGN KEY (`stageId`) REFERENCES `storyStages`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gameRooms` ADD CONSTRAINT `gameRooms_storyId_stories_id_fk` FOREIGN KEY (`storyId`) REFERENCES `stories`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gameRooms` ADD CONSTRAINT `gameRooms_hostUserId_users_id_fk` FOREIGN KEY (`hostUserId`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `roomPlayers` ADD CONSTRAINT `roomPlayers_roomId_gameRooms_id_fk` FOREIGN KEY (`roomId`) REFERENCES `gameRooms`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `roomPlayers` ADD CONSTRAINT `roomPlayers_teamId_roomTeams_id_fk` FOREIGN KEY (`teamId`) REFERENCES `roomTeams`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `roomPlayers` ADD CONSTRAINT `roomPlayers_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `roomTeams` ADD CONSTRAINT `roomTeams_roomId_gameRooms_id_fk` FOREIGN KEY (`roomId`) REFERENCES `gameRooms`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `roomTeams` ADD CONSTRAINT `roomTeams_assignedStageId_storyStages_id_fk` FOREIGN KEY (`assignedStageId`) REFERENCES `storyStages`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stories` ADD CONSTRAINT `stories_createdBy_users_id_fk` FOREIGN KEY (`createdBy`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `storyStages` ADD CONSTRAINT `storyStages_storyId_stories_id_fk` FOREIGN KEY (`storyId`) REFERENCES `stories`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `audit_events_actor_idx` ON `auditEvents` (`actorUserId`);--> statement-breakpoint
CREATE INDEX `audit_events_entity_idx` ON `auditEvents` (`entityType`,`entityId`);--> statement-breakpoint
CREATE INDEX `cards_story_idx` ON `cards` (`storyId`);--> statement-breakpoint
CREATE INDEX `cards_stage_idx` ON `cards` (`stageId`);--> statement-breakpoint
CREATE INDEX `game_rooms_status_idx` ON `gameRooms` (`status`);--> statement-breakpoint
CREATE INDEX `game_rooms_story_idx` ON `gameRooms` (`storyId`);--> statement-breakpoint
CREATE INDEX `game_rooms_host_idx` ON `gameRooms` (`hostUserId`);--> statement-breakpoint
CREATE INDEX `room_players_room_idx` ON `roomPlayers` (`roomId`);--> statement-breakpoint
CREATE INDEX `room_players_team_idx` ON `roomPlayers` (`teamId`);--> statement-breakpoint
CREATE INDEX `room_teams_room_idx` ON `roomTeams` (`roomId`);--> statement-breakpoint
CREATE INDEX `stories_status_idx` ON `stories` (`status`);--> statement-breakpoint
CREATE INDEX `story_stages_story_idx` ON `storyStages` (`storyId`);--> statement-breakpoint
CREATE INDEX `users_role_idx` ON `users` (`role`);