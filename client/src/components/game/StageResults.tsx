import { PlayerAvatar } from "@/components/game/PlayerAvatar";
import { teamSwatch } from "@/lib/teamColors";
import { teamLabel, tr } from "@/lib/uiText";
import { Crown, Medal, Users } from "lucide-react";

type Stage = {
  id: number;
  stageNumber: number;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  imageUrl?: string | null;
};
type Discovery = { stageId: number; title: string; text: string | null };
type Team = { rank: number; id: number; name: string; color: string; score: number };
type Player = { rank: number; id: number; displayName: string; teamId: number | null; score: number; avatarKey?: string | null };

/**
 * The end of a stage room: every stage's picture, now clear, with its title
 * and explanation, in story order.
 */
export function StageGallery({
  stages,
  discoveries,
  teams,
}: {
  stages: Stage[];
  discoveries: Discovery[];
  teams: Array<Team & { assignedStageId?: number | null }>;
}) {
  const ordered = [...stages].sort((a, b) => a.stageNumber - b.stageNumber);
  if (!ordered.length) return null;
  return (
    <section className="stage-gallery" data-testid="stage-gallery" aria-label={tr("صور المراحل")}>
      <header>
        <span className="studio-kicker">{tr("القصة كاملة")}</span>
        <h2>{tr("صور المراحل بالترتيب")}</h2>
      </header>
      <ol>
        {ordered.map(stage => {
          const discovery = discoveries.find(item => item.stageId === stage.id);
          const group = teams.find(team => team.assignedStageId === stage.id);
          const text = discovery?.text || stage.description || stage.subtitle;
          return (
            <li key={stage.id} data-stage={stage.stageNumber}>
              <figure>
                {stage.imageUrl ? (
                  <img src={stage.imageUrl} alt={tr("صورة المرحلة {n}: {title}", { n: stage.stageNumber, title: stage.title })} loading="lazy" />
                ) : (
                  <span className="stage-gallery__blank" aria-hidden="true" />
                )}
                <figcaption>
                  <span className="stage-gallery__number">{tr("المرحلة {n}", { n: stage.stageNumber })}</span>
                  <strong>{stage.title}</strong>
                  {discovery && discovery.title !== stage.title && <em>{discovery.title}</em>}
                  {text && <p>{text}</p>}
                  {group && (
                    <small style={{ color: teamSwatch(group.color) }}>
                      <Users size={13} aria-hidden="true" /> {tr("مجموعة المرحلة: {points} نقطة", { points: group.score })}
                    </small>
                  )}
                </figcaption>
              </figure>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The winning group and the winning player; ties share the title. */
export function StageWinners({ teams, players }: { teams: Team[]; players: Player[] }) {
  const topTeamScore = teams[0]?.score;
  const topPlayerScore = players[0]?.score;
  const winningTeams = teams.filter(team => team.score === topTeamScore);
  const winningPlayers = players.filter(player => player.score === topPlayerScore);
  if (!winningTeams.length && !winningPlayers.length) return null;
  return (
    <section className="stage-winners" data-testid="stage-winners" aria-label={tr("الفائزون")}>
      {winningTeams.length > 0 && (
        <div className="stage-winners__card">
          <span className="studio-kicker"><Crown size={14} aria-hidden="true" /> {tr("المجموعة الفائزة")}</span>
          {winningTeams.map(team => (
            <strong key={team.id} style={{ color: teamSwatch(team.color) }} data-testid="winning-team">
              {teamLabel(team.name)}
            </strong>
          ))}
          <em>{tr("{points} نقطة", { points: topTeamScore ?? 0 })}</em>
        </div>
      )}
      {winningPlayers.length > 0 && (
        <div className="stage-winners__card">
          <span className="studio-kicker"><Medal size={14} aria-hidden="true" /> {tr("اللاعب الفائز")}</span>
          <div className="stage-winners__players">
            {winningPlayers.map(player => (
              <span key={player.id} data-testid="winning-player">
                <PlayerAvatar
                  seed={player.id}
                  avatarKey={player.avatarKey}
                  size={44}
                  ring={teamSwatch(teams.find(team => team.id === player.teamId)?.color)}
                />
                <strong>{player.displayName}</strong>
              </span>
            ))}
          </div>
          <em>{tr("{points} نقطة", { points: topPlayerScore ?? 0 })}</em>
        </div>
      )}
    </section>
  );
}
