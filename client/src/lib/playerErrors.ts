// Server errors → localized, player-facing text.
//
// Raw backend messages are English, technical, or both, so they are never
// shown as-is. The worker sends a stable machine code with every error
// (`data.appCode`, see worker/router.ts `errorFormatter`); older errors that
// carry no code are recognised by their exact English message. Everything
// else becomes a generic localized message.

import { tr } from "./uiText";

type ErrorLike =
  | {
      message?: string;
      data?: {
        code?: string | null;
        appCode?: string | null;
        httpStatus?: number;
        invalidFields?: string[] | null;
      } | null;
    }
  | null
  | undefined;

export type ErrorContext = {
  /** The room runs one group per stage, so "team" reads as "stage". */
  stageRoom?: boolean;
};

const GENERIC = "حدث خطأ غير متوقع. حاول مرة أخرى.";
const NETWORK = "تعذّر الاتصال بالخادم. تحقق من اتصالك وحاول مرة أخرى.";

/** A field that failed the server's input rules → what to tell the person. */
const BY_FIELD: Record<string, string> = {
  name: "الاسم قصير جدًا أو طويل جدًا (حرفان على الأقل).",
  password: "كلمة مرور الغرفة يجب أن تكون 4 أحرف على الأقل، أو اتركها فارغة.",
  playersPerTeam: "عدد اللاعبين في كل فريق يجب أن يكون بين 1 و20.",
  teamCount: "عدد الفرق يجب أن يكون بين 2 و12.",
  countdownSeconds: "مدة العد التنازلي يجب أن تكون بين 3 و30 ثانية.",
  description: "الوصف طويل جدًا.",
  email: "البريد الإلكتروني غير صالح.",
};
const INVALID_INPUT = "بعض البيانات غير صحيحة. راجعها وحاول مرة أخرى.";

/** Machine code → Arabic source copy (translated by `tr` at call time). */
const BY_CODE: Record<string, string | ((ctx: ErrorContext) => string)> = {
  ROOM_NOT_FOUND: "لم نجد هذه الغرفة. تأكد من الرمز.",
  ROOM_PASSWORD: "كلمة مرور الغرفة غير صحيحة.",
  ROOM_FULL: "الغرفة ممتلئة.",
  ROOM_CLOSED: "هذه الغرفة لم تعد تستقبل لاعبين.",
  ROOM_FORBIDDEN: "هذه الغرفة ليست من غرفك.",
  ROOM_NOT_STARTABLE: "لا يمكن بدء الغرفة من حالتها الحالية.",
  ROOM_CHANGED: "تغيّرت الغرفة للتو. أعد التحميل وحاول مرة أخرى.",
  NO_SEAT: ctx => (ctx.stageRoom ? "لا يوجد مكان متاح في أي مرحلة." : "لا يوجد مكان متاح في أي فريق."),
  TEAM_FULL: ctx =>
    ctx.stageRoom ? "امتلأت هذه المرحلة للتو، اختر مرحلة أخرى." : "امتلأ هذا الفريق للتو، اختر فريقًا آخر.",
  TEAM_LOCKED: ctx => (ctx.stageRoom ? "أغلق قائد اللعبة هذه المرحلة." : "أغلق قائد اللعبة هذا الفريق."),
  TEAM_CHOICE_DISABLED: "قائد اللعبة هو من يوزّع الفرق في هذه الغرفة.",
  TEAM_SWITCH_DISABLED: "لا يمكن تغيير الفريق في هذه الغرفة.",
  TEAMS_LOCKED: "لا يمكن تغيير الفريق بعد بدء اللعبة.",
  TEAM_NOT_FOUND: "لم نجد هذا الفريق في الغرفة.",
  NO_TEAM: "لم يتم توزيعك على فريق بعد.",
  NO_PLAYERS: "لم ينضم لاعبون إلى أي مجموعة بعد.",
  EMPTY_TEAMS: "لم ينضم لاعبون إلى أي فريق بعد.",
  INVALID_PLAYER_SESSION: "انتهت جلسة اللاعب. ادخل الغرفة من جديد.",
  PLAYER_NOT_FOUND: "لم نجد هذا اللاعب في الغرفة.",
  PLAYER_REMOVED: "أخرجك قائد اللعبة من هذه الغرفة",
  HOST_SELF_REMOVE: "لا يمكن لقائد اللعبة إخراج نفسه.",
  GAME_PAUSED: "الجلسة متوقفة مؤقتًا",
  GAME_NOT_ACTIVE: "الجلسة غير نشطة الآن",
  GAME_ROOM_CLOSED: "الغرفة مغلقة. قائد اللعبة وحده يستطيع إعادة فتحها.",
  ROOM_NOT_REOPENABLE: "أُغلقت هذه الغرفة قبل تسجيل حالة الإغلاق، لذلك لا يمكن إعادة فتحها.",
  ROOM_REOPEN_UNAVAILABLE: "إعادة فتح الغرف غير متاحة حتى يتم تحديث قاعدة البيانات.",
  GAME_NOT_STARTED: "لم تبدأ اللعبة بعد.",
  SESSION_ENDED: "انتهت الجلسة.",
  NO_ACTIVE_STAGE: "لا توجد مرحلة نشطة لفريقك الآن.",
  STORY_NOT_PLAYABLE: "هذه القصة لا تحتوي على كروت أو مراحل قابلة للعب.",
  STORY_NOT_FOUND: "لم نجد هذه القصة.",
  STAGE_NOT_FOUND: "لم نجد هذه المرحلة.",
  STAGE_IN_PLAY: "توجد لعبة جارية على هذه القصة. عدّل الصورة بعد انتهائها.",
  DECK_EMPTY: "لا توجد كروت متاحة في المجموعة الآن.",
  CLAIM_ACTIVE: "معك كارت بالفعل. ضعه في مكانه أو أعده أولًا.",
  CLAIM_FORBIDDEN: "هذا الكارت مع لاعب آخر.",
  CLAIM_NOT_FOUND: "لم يعد هذا الكارت متاحًا.",
  CLAIM_RESOLVED: "تم التعامل مع هذا الكارت بالفعل.",
  CARD_ALREADY_ACCEPTED: "تم قبول هذا الكارت مسبقًا في هذه الغرفة.",
  CATEGORY_FULL: "هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.",
  PUZZLE_COMPLETE: "اكتملت صورة هذه المرحلة بالفعل.",
  TEAM_COMPLETED: "أكمل فريقك القصة بالفعل.",
  AVATAR_UNAVAILABLE: "تغيير الشخصية غير متاح حاليًا. حاول لاحقًا.",
  AVATAR_UNKNOWN: "هذه الشخصية غير متاحة.",
  JOIN_RETRY: "تغيّرت بيانات الغرفة، حاول الانضمام مرة أخرى.",
  COUNTDOWN_FAILED: "تعذّر بدء العد التنازلي. حاول مرة أخرى.",
  COUNTDOWN_CANCELLED: "أُلغي العد التنازلي لأن لاعبًا خرج. ابدأ الغرفة من جديد.",
  UNAUTHORIZED: "سجّل الدخول أولًا.",
  FORBIDDEN: "ليست لديك صلاحية لهذا الإجراء.",
  LAST_SUPER_ADMIN: "يجب أن يبقى مشرف عام واحد على الأقل.",
};

/** Errors thrown by the worker without a code, recognised by their message. */
const BY_MESSAGE: Array<[RegExp, string]> = [
  [/^Room not found$/i, "ROOM_NOT_FOUND"],
  [/^Incorrect room password$/i, "ROOM_PASSWORD"],
  [/^You do not own this room$/i, "ROOM_FORBIDDEN"],
  [/^Player session is invalid$/i, "INVALID_PLAYER_SESSION"],
  [/^Player not found( in this room)?$/i, "PLAYER_NOT_FOUND"],
  [/^The host removed (this player|you) from (the|this) room$/i, "PLAYER_REMOVED"],
  [/^The host cannot remove themselves$/i, "HOST_SELF_REMOVE"],
  [/^The game has not started yet$/i, "GAME_NOT_STARTED"],
  [/^The session has ended$/i, "SESSION_ENDED"],
  [/^This card (cannot be returned by your team|belongs to another player|does not belong to your team)$/i, "CLAIM_FORBIDDEN"],
  [/^Room credentials changed/i, "JOIN_RETRY"],
  [/^Avatar choice is not available yet$/i, "AVATAR_UNAVAILABLE"],
  [/avatar_key/i, "AVATAR_UNAVAILABLE"],
  [/^Unknown avatar$/i, "AVATAR_UNKNOWN"],
  [/^Team not found( in this room)?$/i, "TEAM_NOT_FOUND"],
  [/^Every team is empty$/i, "EMPTY_TEAMS"],
  [/^At least one player must join before starting$/i, "EMPTY_TEAMS"],
  [/^Room cannot be started from its current state$/i, "ROOM_NOT_STARTABLE"],
  [/^A host cannot move a room from/i, "ROOM_NOT_STARTABLE"],
  [/^Could not start the countdown$/i, "COUNTDOWN_FAILED"],
  [/^The room changed meanwhile/i, "ROOM_CHANGED"],
  [/^Story not found$/i, "STORY_NOT_FOUND"],
  [/^Stage not found( in this story)?$/i, "STAGE_NOT_FOUND"],
  [/^The story has no (playable )?(stages|cards)$/i, "STORY_NOT_PLAYABLE"],
  [/^Only published stories can be used for a room$/i, "STORY_NOT_PLAYABLE"],
  [/^Please login/i, "UNAUTHORIZED"],
  [/^You do not have required permission/i, "FORBIDDEN"],
  [/paused/i, "GAME_PAUSED"],
  [/not active/i, "GAME_NOT_ACTIVE"],
];

/** Admin-facing English messages that are already clear, mapped one to one. */
const ADMIN_MESSAGES: Record<string, string> = {
  "Stage number already exists in this story": "رقم المرحلة مستخدم بالفعل في هذه القصة.",
  "Card not found in this story": "لم نجد هذا الكارت في القصة.",
  "Card stage must belong to the selected story": "يجب أن تكون مرحلة الكارت من القصة المختارة.",
  "A category is configured twice for this stage": "هذه الفئة مضافة مرتين في المرحلة.",
  "Unknown card category": "فئة الكارت غير معروفة.",
  "Only super administrators can approve or publish stories": "اعتماد القصص ونشرها للمشرف العام فقط.",
  "Only super administrators can archive stories": "أرشفة القصص للمشرف العام فقط.",
  "User not found": "لم نجد هذا المستخدم.",
  "You cannot change your own role": "لا يمكنك تغيير دورك بنفسك.",
  "At least one super administrator must remain": "يجب أن يبقى مشرف عام واحد على الأقل.",
  "This user's role changed meanwhile. Reload and try again.": "تغيّر دور هذا المستخدم للتو. أعد التحميل وحاول مرة أخرى.",
  "Could not allocate a unique room code; please try again": "تعذّر إنشاء رمز فريد للغرفة. حاول مرة أخرى.",
};

const ARABIC = /[؀-ۿ]/;

function codeFromMessage(message: string): string | null {
  const prefixed = /^([A-Z][A-Z0-9_]{2,40}):/.exec(message);
  if (prefixed && BY_CODE[prefixed[1]]) return prefixed[1];
  for (const [pattern, code] of BY_MESSAGE) if (pattern.test(message)) return code;
  return null;
}

function fromCode(code: string, ctx: ErrorContext): string | null {
  const entry = BY_CODE[code];
  if (!entry) return null;
  return tr(typeof entry === "function" ? entry(ctx) : entry);
}

/** The machine code of an error, when there is one. */
export function errorCode(error: unknown): string | null {
  const err = error as ErrorLike;
  const message = err?.message ?? "";
  const appCode = err?.data?.appCode;
  if (appCode && BY_CODE[appCode]) return appCode;
  return codeFromMessage(message) ?? (appCode || null);
}

/**
 * The localized message to show a player (or host) for a failed request.
 * Never returns the raw English server text.
 */
export function playerErrorMessage(error: unknown, ctx: ErrorContext = {}): string {
  const err = error as ErrorLike;
  const message = (err?.message ?? "").trim();

  if (err?.data?.appCode === "INVALID_INPUT") {
    const field = (err.data.invalidFields ?? []).map(path => path.split(".")[0]).find(name => BY_FIELD[name]);
    return tr(field ? BY_FIELD[field] : INVALID_INPUT);
  }

  const code = errorCode(error);
  const localized = code ? fromCode(code, ctx) : null;
  if (localized) return localized;

  const retry = /retry in (\d+)\s*s/i.exec(message);
  if (retry || err?.data?.code === "TOO_MANY_REQUESTS") {
    return tr("محاولات كثيرة. حاول مرة أخرى بعد {seconds} ثانية.", { seconds: retry?.[1] ?? 30 });
  }
  const stageLimit = /supports up to (\d+) stages/i.exec(message);
  if (stageLimit) return tr("غرفة المراحل تدعم حتى {count} مرحلة.", { count: stageLimit[1] });

  if (ADMIN_MESSAGES[message]) return tr(ADMIN_MESSAGES[message]);
  // Our own server writes some validation messages in Arabic; the catalog
  // translates those it knows.
  if (ARABIC.test(message)) return tr(message);

  if (/Failed to fetch|NetworkError|Load failed|network/i.test(message)) return tr(NETWORK);
  if (err?.data?.code === "UNAUTHORIZED") return tr(BY_CODE.UNAUTHORIZED as string);
  if (err?.data?.code === "FORBIDDEN") return tr(BY_CODE.FORBIDDEN as string);
  return tr(GENERIC);
}

/** Every Arabic source string used here, for the translation-completeness test. */
export const PLAYER_ERROR_SOURCES: string[] = [
  GENERIC,
  NETWORK,
  INVALID_INPUT,
  ...Object.values(BY_FIELD),
  "محاولات كثيرة. حاول مرة أخرى بعد {seconds} ثانية.",
  "غرفة المراحل تدعم حتى {count} مرحلة.",
  ...Object.values(ADMIN_MESSAGES),
  ...Object.values(BY_CODE).flatMap(entry =>
    typeof entry === "function" ? [entry({ stageRoom: true }), entry({ stageRoom: false })] : [entry]
  ),
];
