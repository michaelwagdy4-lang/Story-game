import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { downloadCsv, type CsvCell } from "@/lib/csv";
import { trpc } from "@/lib/trpc";
import { teamLabel, tr } from "@/lib/uiText";
import { Download, Loader2 } from "lucide-react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../worker/router";

type RoomReport = NonNullable<inferRouterOutputs<AppRouter>["rooms"]["report"]>;

const playerStatusLabels: Record<string, string> = {
  online: "متصل",
  ready: "مستعد",
  offline: "غير متصل",
  removed: "أُخرج من الغرفة",
};

function formatDate(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function formatDuration(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return "";
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Rows for the CSV file: one section per table, separated by a blank row. */
export function reportCsvRows(report: RoomReport): CsvCell[][] {
  const rows: CsvCell[][] = [
    [tr("الغرفة"), report.room.name],
    [tr("الرمز"), report.room.code],
    [tr("القصة"), report.room.storyTitle ?? ""],
    [tr("بدأت"), formatDate(report.session?.startedAt)],
    [tr("انتهت"), formatDate(report.session?.completedAt)],
    [tr("وقت التقرير"), formatDate(report.generatedAt)],
    [],
    [tr("الترتيب"), tr("الفريق"), tr("النقاط"), tr("المراحل المكتملة"), tr("مدة الإنجاز"), tr("اللاعبون")],
    ...report.teams.map(team => [
      team.rank,
      teamLabel(team.name),
      team.score,
      `${team.completedStages}/${team.totalStages}`,
      formatDuration(team.completionSeconds),
      team.players,
    ]),
    [],
    [tr("اللاعب"), tr("الفريق"), tr("ترتيب الفريق"), tr("النقاط"), tr("بطاقات صحيحة"), tr("بطاقات خاطئة"), tr("الحالة")],
    ...report.players.map(player => [
      player.displayName,
      teamLabel(player.teamName) ?? "",
      player.teamRank ?? "",
      player.score,
      player.correctCards,
      player.wrongCards,
      tr(playerStatusLabels[player.status] ?? player.status),
    ]),
  ];
  if (report.stages.length) {
    rows.push(
      [],
      [tr("المرحلة"), tr("العنوان"), tr("صحيحة"), tr("خاطئة"), tr("النقاط")],
      ...report.stages.map(stage => [stage.stageNumber, stage.title, stage.correct, stage.wrong, stage.points])
    );
  }
  return rows;
}

export function RoomReportDialog({
  roomId,
  open,
  onOpenChange,
}: {
  roomId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const report = trpc.rooms.report.useQuery({ roomId }, { enabled: open });
  const data = report.data;

  const download = () => {
    if (!data) return;
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`eliora-${data.room.code}-${stamp}.csv`, reportCsvRows(data));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="eliora-night room-report">
        <DialogHeader>
          <DialogTitle>{tr("تقرير النتائج")}</DialogTitle>
          <DialogDescription>
            {data
              ? `${data.room.name} · ${data.room.code}${data.room.storyTitle ? ` · ${data.room.storyTitle}` : ""}`
              : tr("جارٍ تجهيز التقرير…")}
          </DialogDescription>
        </DialogHeader>
        {report.isLoading ? (
          <div className="room-report__state">
            <Loader2 className="animate-spin" />
          </div>
        ) : report.error ? (
          <div className="room-report__state" role="alert">
            {report.error.message}
          </div>
        ) : data ? (
          <div className="room-report__body">
            <section>
              <h4>{tr("ترتيب الفرق")}</h4>
              <div className="room-report__table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>{tr("الفريق")}</th>
                      <th>{tr("النقاط")}</th>
                      <th>{tr("المراحل")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.teams.map(team => (
                      <tr key={team.id}>
                        <td>{team.rank}</td>
                        <td>{teamLabel(team.name)}</td>
                        <td>{team.score}</td>
                        <td>
                          {team.completedStages}/{team.totalStages}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section>
              <h4>{tr("اللاعبون")}</h4>
              {data.players.length ? (
                <div className="room-report__table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{tr("اللاعب")}</th>
                        <th>{tr("الفريق")}</th>
                        <th>{tr("النقاط")}</th>
                        <th>{tr("صحيحة")}</th>
                        <th>{tr("خاطئة")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.players.map(player => (
                        <tr key={player.id} className={player.removed ? "is-removed" : undefined}>
                          <td>
                            {player.displayName}
                            {player.removed && <small> · {tr("أُخرج من الغرفة")}</small>}
                          </td>
                          <td>{teamLabel(player.teamName) ?? "—"}</td>
                          <td>{player.score}</td>
                          <td>{player.correctCards}</td>
                          <td>{player.wrongCards}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="room-report__empty">{tr("لم ينضم أي لاعب بعد.")}</p>
              )}
            </section>
            {data.stages.length > 0 && (
              <section>
                <h4>{tr("المراحل")}</h4>
                <div className="room-report__table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>{tr("العنوان")}</th>
                        <th>{tr("صحيحة")}</th>
                        <th>{tr("خاطئة")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.stages.map(stage => (
                        <tr key={stage.stageId}>
                          <td>{stage.stageNumber}</td>
                          <td>{stage.title}</td>
                          <td>{stage.correct}</td>
                          <td>{stage.wrong}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        ) : null}
        <DialogFooter>
          <Button className="button-gold" disabled={!data} onClick={download} data-testid="room-report-download">
            <Download size={16} /> {tr("تنزيل CSV")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
