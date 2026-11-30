ALTER TABLE `cardClaims`
  ADD COLUMN `activeCardKey` varchar(180) NULL,
  ADD COLUMN `activeTeamKey` varchar(180) NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `card_claims_active_card_unique` ON `cardClaims` (`activeCardKey`);
--> statement-breakpoint
CREATE UNIQUE INDEX `card_claims_active_team_unique` ON `cardClaims` (`activeTeamKey`);
