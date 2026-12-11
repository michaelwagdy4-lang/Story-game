import { useAuth } from "@/_core/hooks/useAuth";
import { useTheme } from "@/contexts/ThemeContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";
import {
  ArrowRight,
  BookOpenCheck,
  Check,
  ChevronLeft,
  CircleAlert,
  CirclePlus,
  Copy,
  FileText,
  Layers3,
  ListChecks,
  Loader2,
  LogOut,
  Moon,
  Pencil,
  Play,
  Plus,
  Save,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { categoryIcon, categoryLabel, categoryStyle, type CardCategory } from "@/lib/categories";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { tr, uiLanguage } from "@/lib/uiText";
import { ElioraMark } from "@/components/brand/ElioraLogo";
import { bytesToBase64, ImageReadError, readImageFile, type ReadImage } from "@/lib/imageFile";
import { isNonJsonServerError, makeBlurredImage, prepareImageForUpload } from "@/lib/imagePrepare";
import { playerErrorMessage } from "@/lib/playerErrors";
import { HeldCard, PlayerCardFace } from "@/components/game/CardDeck";
import { sound } from "@/lib/sound";

const statusLabels: Record<string, string> = {
  draft: "مسودة",
  under_review: "قيد المراجعة",
  approved: "معتمدة",
  published: "منشورة",
  archived: "مؤرشفة",
};

const cardTypeLabels: Record<string, string> = {
  information: "معلومة",
  character: "شخصية",
  event: "حدث",
  location: "مكان",
  verse: "آية",
  question: "سؤال",
  context: "سياق تاريخي",
  evidence: "دليل",
  challenge: "تحدي",
  distractor: "مشتت",
};

const difficultyLabels: Record<string, string> = {
  easy: "سهل",
  medium: "متوسط",
  hard: "متقدم",
};

const cardTypes = [
  "information",
  "character",
  "event",
  "location",
  "verse",
  "question",
  "context",
  "evidence",
  "challenge",
  "distractor",
] as const;
const difficulties = ["easy", "medium", "hard"] as const;
type CardType = (typeof cardTypes)[number];
type Difficulty = (typeof difficulties)[number];
const isCardType = (value: string): value is CardType =>
  cardTypes.includes(value as CardType);
const isDifficulty = (value: string): value is Difficulty =>
  difficulties.includes(value as Difficulty);

type Tab = "overview" | "stages" | "cards";
type Modal = "story" | "stage" | "card" | null;

type StoryDraft = {
  title: string;
  subtitle: string;
  description: string;
  category: string;
  educationalObjective: string;
  missionBrief: string;
  finalObjective: string;
  conclusionText: string;
  learningSummary: string;
  storyLanguage: string;
  coverImageUrl: string;
  autoStart: boolean;
};

type StageDraft = {
  stageNumber: string;
  title: string;
  subtitle: string;
  description: string;
  hint: string;
  educationalExplanation: string;
  learningObjective: string;
  chapterIntro: string;
  objective: string;
  discoveryTitle: string;
  discoveryText: string;
  imageUrl: string;
  blurredImageUrl: string;
};

type CardDraft = {
  title: string;
  body: string;
  detail: string;
  cardType: string;
  difficulty: string;
  stageId: string;
  isDistractor: boolean;
  educationalExplanation: string;
  biblicalReference: string;
  question: string;
  answer: string;
  active: boolean;
  categoryId: string;
  puzzlePieceId: string;
};

type CompletionMode = "exact" | "maximum";
type LimitDraft = Record<string, { required: string; max: string }>;

const emptyStory: StoryDraft = {
  title: "",
  subtitle: "",
  description: "",
  category: "",
  educationalObjective: "",
  missionBrief: "",
  finalObjective: "",
  conclusionText: "",
  learningSummary: "",
  storyLanguage: "ar",
  coverImageUrl: "",
  autoStart: false,
};
const emptyStage: StageDraft = {
  stageNumber: "",
  title: "",
  subtitle: "",
  description: "",
  hint: "",
  educationalExplanation: "",
  learningObjective: "",
  chapterIntro: "",
  objective: "",
  discoveryTitle: "",
  discoveryText: "",
  imageUrl: "",
  blurredImageUrl: "",
};
const emptyCard: CardDraft = {
  title: "",
  body: "",
  detail: "",
  cardType: "information",
  difficulty: "medium",
  stageId: "",
  isDistractor: false,
  educationalExplanation: "",
  biblicalReference: "",
  question: "",
  answer: "",
  active: true,
  categoryId: "",
  puzzlePieceId: "",
};

function ThemeControls() {
  const { theme, toggleTheme } = useTheme();
  const { language, toggleLanguage } = useLanguage();
  return (
    <div className="studio-controls">
      <button
        className="studio-control"
        type="button"
        onClick={toggleLanguage}
        aria-label={
          language === "ar" ? "Switch to English layout" : tr("التبديل إلى العربية")
        }
        lang={language === "ar" ? "en" : "ar"}
      >
        {language === "ar" ? "EN" : tr("ع")}
      </button>
      <button
        className="studio-control"
        type="button"
        onClick={toggleTheme}
        aria-label={tr("تبديل المظهر")}
      >
        {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
      </button>
      <Link href="/workspace" className="studio-back" aria-label={tr("المساحة الرئيسية")}>
        <ArrowRight size={15} aria-hidden="true" />
        <span className="studio-back__label">{tr("المساحة الرئيسية")}</span>
      </Link>
    </div>
  );
}

function StudioBrand() {
  return (
    <div className="studio-brand">
      <ElioraMark size={34} />
      <span>
        <strong>ELIORA</strong>
        <small>{tr("استوديو المحتوى")}</small>
      </span>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "published" || status === "approved"
      ? "studio-status--teal"
      : status === "under_review"
        ? "studio-status--gold"
        : status === "archived"
          ? "studio-status--muted"
          : "studio-status--blue";
  return (
    <span className={`studio-status ${tone}`}>
      <span />
      {tr(statusLabels[status] || status)}
    </span>
  );
}

function Field({
  label,
  hint,
  children,
  wide = false,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <label className={`studio-field ${wide ? "studio-field--wide" : ""}`}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input {...props} className={`studio-input ${props.className || ""}`} />
  );
}

function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`studio-input studio-textarea ${props.className || ""}`}
    />
  );
}

function imageReadMessage(error: unknown) {
  if (error instanceof ImageReadError) {
    if (error.kind === "unsupported") return tr("اختر صورة بصيغة JPG أو PNG أو WebP أو GIF.");
    if (error.kind === "too-large") return tr("حجم الصورة أكبر من 10 ميجابايت. اختر صورة أصغر.");
  }
  return tr("تعذر قراءة الصورة من الجهاز. إذا كانت محفوظة في السحابة (مثل صور Google)، نزّلها إلى الجهاز أولًا أو اختر صورة أخرى ثم حاول مرة أخرى.");
}

function ImageUploadField({
  label,
  value,
  onChange,
  onUpload,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onUpload: (image: ReadImage) => Promise<string>;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const inputId = `image-upload-${label}`;
  return (
    <Field label={label} hint={tr("اختر صورة من جهازك. الحد الأقصى 10 ميجابايت: JPG أو PNG أو WebP أو GIF.")}>
      <div className="studio-upload-field">
        <input
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className="studio-upload-field__input"
          onChange={async event => {
            const input = event.target;
            const file = input.files?.[0];
            if (!file) return;
            setError("");
            let image: ReadImage;
            try {
              // Read the bytes before any state update: Android can revoke access to a picked file.
              image = await readImageFile(file);
            } catch (readError) {
              setError(imageReadMessage(readError));
              input.value = "";
              return;
            }
            setUploading(true);
            try {
              onChange(await onUpload(image));
            } catch (uploadError) {
              setError(uploadError instanceof Error && uploadError.message ? uploadError.message : tr("تعذر رفع الصورة."));
            } finally {
              setUploading(false);
              input.value = "";
            }
          }}
        />
        <label htmlFor={inputId} className="studio-upload-field__button">
          {uploading ? <Loader2 className="animate-spin" size={16} /> : <Upload size={16} />}
          {uploading ? tr("جارٍ الرفع…") : tr("اختيار صورة من الجهاز")}
        </label>
        {value && <img className="studio-upload-field__preview" src={value} alt={tr("معاينة الصورة")} />}
      </div>
      {value && <small className="studio-upload-field__success">{tr("تم رفع الصورة وحفظ رابطها الآمن.")}</small>}
      {error && <small className="studio-upload-field__error">{error}</small>}
    </Field>
  );
}

function StoryForm({
  initial,
  onSubmit,
  submitting,
  onCancel,
  isNew,
  onUpload,
}: {
  initial: StoryDraft;
  onSubmit: (draft: StoryDraft) => void;
  submitting: boolean;
  onCancel?: () => void;
  isNew: boolean;
  onUpload: (image: ReadImage) => Promise<string>;
}) {
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);
  const update = <K extends keyof StoryDraft>(key: K, value: StoryDraft[K]) =>
    setDraft(current => ({ ...current, [key]: value }));
  return (
    <form
      className="studio-form"
      onSubmit={event => {
        event.preventDefault();
        onSubmit(draft);
      }}
    >
      <div className="studio-form-grid">
        <Field label={tr("عنوان القصة *")}>
          <TextInput
            required
            value={draft.title}
            onChange={event => update("title", event.target.value)}
            placeholder={tr("مثال: نحميا وإعادة بناء الأسوار")}
          />
        </Field>
        <Field label={tr("التصنيف")}>
          <TextInput
            value={draft.category}
            onChange={event => update("category", event.target.value)}
            placeholder={tr("دراسة كتاب / شخصيات / عقيدة")}
          />
        </Field>
        <Field label={tr("العنوان الفرعي")} wide>
          <TextInput
            value={draft.subtitle}
            onChange={event => update("subtitle", event.target.value)}
            placeholder={tr("جملة قصيرة تلخص الرحلة")}
          />
        </Field>
        <Field label={tr("وصف القصة")} wide>
          <TextArea
            rows={4}
            value={draft.description}
            onChange={event => update("description", event.target.value)}
            placeholder={tr("ما الذي سيكتشفه اللاعبون خلال الرحلة؟")}
          />
        </Field>
        <Field
          label={tr("الهدف التعليمي")}
          wide
          hint={tr("سيظهر لاحقًا في الملخص النهائي للقصة.")}
        >
          <TextArea
            rows={3}
            value={draft.educationalObjective}
            onChange={event =>
              update("educationalObjective", event.target.value)
            }
            placeholder={tr("بنهاية الرحلة، يتوقع أن يفهم اللاعب…")}
          />
        </Field>
        <fieldset className="studio-narrative" aria-label={tr("مهمة القصة")}>
          <legend>{tr("مهمة القصة")}</legend>
          <p className="studio-narrative__hint">{tr("اختياري. يحوّل القصة إلى مغامرة: يرى اللاعبون المهمة في البداية، والخاتمة فقط بعد أن يُنهي فريقهم كل الفصول.")}</p>
          <Field label={tr("الافتتاحية والمهمة")} wide>
            <TextArea
              rows={4}
              value={draft.missionBrief}
              onChange={event => update("missionBrief", event.target.value)}
              placeholder={tr("مثال: تمزّقت خريطة قديمة وتبعثرت أسرارها في ستة أماكن… مهمتكم أن تجمعوا الأدلة وتعيدوا بناءها.")}
            />
          </Field>
          <Field label={tr("الهدف النهائي")} wide>
            <TextInput
              value={draft.finalObjective}
              onChange={event => update("finalObjective", event.target.value)}
              placeholder={tr("مثال: كشف السر الأخير للخريطة")}
            />
          </Field>
          <Field label={tr("الخاتمة")} wide hint={tr("تظهر للفريق بعد إكمال كل الفصول.")}>
            <TextArea
              rows={3}
              value={draft.conclusionText}
              onChange={event => update("conclusionText", event.target.value)}
              placeholder={tr("ماذا حدث بعد أن أكمل الفريق المهمة؟")}
            />
          </Field>
          <Field label={tr("ملخص التعلّم")} wide>
            <TextArea
              rows={3}
              value={draft.learningSummary}
              onChange={event => update("learningSummary", event.target.value)}
              placeholder={tr("الأفكار التي خرج بها اللاعبون من الرحلة")}
            />
          </Field>
        </fieldset>
        <Field label={tr("لغة المحتوى")}>
          <select
            className="studio-input"
            value={draft.storyLanguage}
            onChange={event => update("storyLanguage", event.target.value)}
          >
            <option value="ar">{tr("العربية")}</option>
            <option value="en">English</option>
          </select>
        </Field>
        <ImageUploadField
          label={tr("صورة غلاف القصة (اختياري)")}
          value={draft.coverImageUrl}
          onChange={value => update("coverImageUrl", value)}
          onUpload={onUpload}
        />
        <Field label={tr("بدء الجولة في غرف المراحل")} wide>
          <label className="studio-check" data-testid="story-auto-start">
            <input
              type="checkbox"
              checked={draft.autoStart}
              onChange={event => update("autoStart", event.target.checked)}
            />
            {tr("تبدأ تلقائيًا عندما تكتمل كل المراحل أو يغلقها قائد اللعبة (وإلا تبدأ بإذنه)")}
          </label>
        </Field>
      </div>
      <div className="studio-form-actions">
        <Button type="submit" className="button-gold" disabled={submitting}>
          {submitting ? (
            <Loader2 className="animate-spin" size={16} />
          ) : (
            <Save size={16} />
          )}
          {isNew ? tr("إنشاء القصة") : tr("حفظ التعديلات")}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            {tr("إلغاء")}</Button>
        )}
      </div>
    </form>
  );
}

function StageForm({
  initial,
  onSubmit,
  submitting,
  onCancel,
  isNew,
  onUpload,
  categories,
  initialLimits,
  initialMode,
}: {
  initial: StageDraft;
  onSubmit: (draft: StageDraft, limits: LimitDraft, mode: CompletionMode) => void;
  submitting: boolean;
  onCancel: () => void;
  isNew: boolean;
  onUpload: (image: ReadImage) => Promise<string>;
  categories: readonly CardCategory[];
  initialLimits: LimitDraft;
  initialMode: CompletionMode;
}) {
  const [draft, setDraft] = useState(initial);
  const [limits, setLimits] = useState(initialLimits);
  const [mode, setMode] = useState<CompletionMode>(initialMode);
  useEffect(() => setDraft(initial), [initial]);
  useEffect(() => setLimits(initialLimits), [initialLimits]);
  useEffect(() => setMode(initialMode), [initialMode]);
  const update = (key: keyof StageDraft, value: string) =>
    setDraft(current => ({ ...current, [key]: value }));
  // The lobby shows only the blurred picture, so one is made automatically from
  // the original. A blurred picture the admin uploaded themselves is kept; one
  // made here is remade when the original changes.
  const [autoBlurUrl, setAutoBlurUrl] = useState("");
  const [blurring, setBlurring] = useState(false);
  const generateBlur = async (original: ReadImage) => {
    setBlurring(true);
    try {
      const blurred = await makeBlurredImage(original);
      if (!blurred) throw new Error("unsupported");
      const url = await onUpload(blurred);
      setAutoBlurUrl(url);
      update("blurredImageUrl", url);
    } catch {
      toast.warning(tr("تعذّر إنشاء الصورة المشوشة تلقائيًا. سيعرض اللوبي خلفية بديلة حتى ترفع واحدة."));
    } finally {
      setBlurring(false);
    }
  };
  const uploadOriginal = async (image: ReadImage) => {
    const url = await onUpload(image);
    if (!draft.blurredImageUrl || draft.blurredImageUrl === autoBlurUrl) void generateBlur(image);
    return url;
  };
  const blurFromCurrentOriginal = async () => {
    if (!draft.imageUrl) return;
    try {
      const response = await fetch(draft.imageUrl);
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      const contentType = (["image/jpeg", "image/png", "image/webp", "image/gif"] as const).find(type => type === blob.type);
      if (!contentType) throw new Error("type");
      await generateBlur({ bytes: new Uint8Array(await blob.arrayBuffer()), contentType, fileName: "stage" });
    } catch {
      toast.warning(tr("تعذّر إنشاء الصورة المشوشة تلقائيًا. سيعرض اللوبي خلفية بديلة حتى ترفع واحدة."));
    }
  };
  const updateLimit = (categoryId: number, key: "required" | "max", value: string) =>
    setLimits(current => ({
      ...current,
      [String(categoryId)]: {
        required: current[String(categoryId)]?.required ?? "0",
        max: current[String(categoryId)]?.max ?? "0",
        [key]: value,
      },
    }));
  const totalRequired = categories.reduce(
    (sum, category) => sum + Math.max(0, Number(limits[String(category.id)]?.required ?? 0)),
    0
  );
  return (
    <form
      className="studio-form"
      onSubmit={event => {
        event.preventDefault();
        onSubmit(draft, limits, mode);
      }}
    >
      <div className="studio-modal__title">
        <span className="studio-icon studio-icon--teal">
          <Layers3 size={18} />
        </span>
        <div>
          <h3>{isNew ? tr("إضافة مرحلة جديدة") : tr("تعديل المرحلة")}</h3>
          <p>{tr("كل مرحلة هي محطة في الرحلة التعليمية.")}</p>
        </div>
      </div>
      <div className="stage-form-columns">
      <div className="studio-form-grid stage-form-columns__text">
        <Field label={tr("رقم المرحلة *")}>
          <TextInput
            type="number"
            min="1"
            required
            value={draft.stageNumber}
            onChange={event => update("stageNumber", event.target.value)}
          />
        </Field>
        <Field label={tr("عنوان المرحلة *")}>
          <TextInput
            required
            value={draft.title}
            onChange={event => update("title", event.target.value)}
            placeholder={tr("مثال: الصلاة والطلب")}
          />
        </Field>
        <Field label={tr("العنوان الفرعي")} wide>
          <TextInput
            value={draft.subtitle}
            onChange={event => update("subtitle", event.target.value)}
            placeholder={tr("وصف قصير يظهر قبل بدء اللعب")}
          />
        </Field>
        <Field label={tr("وصف المرحلة")} wide>
          <TextArea
            rows={3}
            value={draft.description}
            onChange={event => update("description", event.target.value)}
            placeholder={tr("ماذا يحدث في هذه المحطة؟")}
          />
        </Field>
        <Field label={tr("التلميح")} wide>
          <TextArea
            rows={2}
            value={draft.hint}
            onChange={event => update("hint", event.target.value)}
            placeholder={tr("تلميح يساعد اللاعب دون كشف الإجابة")}
          />
        </Field>
        <Field label={tr("الشرح التعليمي")} wide>
          <TextArea
            rows={3}
            value={draft.educationalExplanation}
            onChange={event =>
              update("educationalExplanation", event.target.value)
            }
            placeholder={tr("الشرح الذي سيظهر بعد اكتمال المرحلة")}
          />
        </Field>
        <Field label={tr("الهدف من المرحلة")} wide>
          <TextArea
            rows={2}
            value={draft.learningObjective}
            onChange={event => update("learningObjective", event.target.value)}
            placeholder={tr("ما الفكرة التي نريد تثبيتها؟")}
          />
        </Field>
        <fieldset className="studio-narrative" aria-label={tr("الفصل والاكتشاف")}>
          <legend>{tr("الفصل والاكتشاف")}</legend>
          <Field label={tr("مقدمة الفصل")} wide hint={tr("تظهر مرة واحدة عند دخول الفريق هذا الفصل.")}>
            <TextArea
              rows={3}
              value={draft.chapterIntro}
              onChange={event => update("chapterIntro", event.target.value)}
              placeholder={tr("أين وصل الفريق الآن؟ وما الذي ينتظره؟")}
            />
          </Field>
          <Field label={tr("مهمة الفصل")} wide hint={tr("تبقى ظاهرة أثناء اللعب.")}>
            <TextInput
              value={draft.objective}
              onChange={event => update("objective", event.target.value)}
              placeholder={tr("مثال: اكتشفوا المكان المخفي في الصورة")}
            />
          </Field>
          <Field label={tr("عنوان الاكتشاف")} wide hint={tr("يُكشف للفريق فقط عندما تكتمل الصورة.")}>
            <TextInput
              value={draft.discoveryTitle}
              onChange={event => update("discoveryTitle", event.target.value)}
              placeholder={tr("مثال: الرمز السري على البوابة")}
            />
          </Field>
          <Field label={tr("نص الاكتشاف")} wide>
            <TextArea
              rows={3}
              value={draft.discoveryText}
              onChange={event => update("discoveryText", event.target.value)}
              placeholder={tr("ما الذي تكشفه الصورة المكتملة عن القصة؟")}
            />
          </Field>
        </fieldset>
      </div>

      <div className="stage-form-columns__media">
      <div className="studio-form-grid">
        <ImageUploadField
          label={tr("الصورة الأصلية")}
          value={draft.imageUrl}
          onChange={value => update("imageUrl", value)}
          onUpload={uploadOriginal}
        />
        <ImageUploadField
          label={tr("الصورة المشوشة (تُنشأ تلقائيًا)")}
          value={draft.blurredImageUrl}
          onChange={value => update("blurredImageUrl", value)}
          onUpload={onUpload}
        />
      </div>
      <p className="category-limit-editor__hint" data-testid="stage-blur-status">
        {blurring
          ? tr("جارٍ إنشاء الصورة المشوشة…")
          : tr("يرى اللاعبون في اللوبي الصورة المشوشة فقط، ولا تظهر الصورة الأصلية قبل بدء اللعب.")}
      </p>
      {draft.imageUrl && !draft.blurredImageUrl && !blurring && (
        <button type="button" className="studio-upload-field__button" data-testid="stage-generate-blur" onClick={() => void blurFromCurrentOriginal()}>
          {tr("إنشاء الصورة المشوشة من الصورة الأصلية")}
        </button>
      )}

      <section className="category-limit-editor" aria-label="Category Card Limits">
        <div className="studio-panel-heading">
          <div>
            <span className="studio-kicker">{tr("قواعد المرحلة")}</span>
            <h4>{tr("حدود كروت الفئات")}</h4>
            <p className="category-limit-editor__hint">
              {tr("كل مرحلة لها حدودها المستقلة. «المطلوب» هو عدد الكروت لإكمال الفئة، و«الأقصى» هو سقف القبول.")}</p>
          </div>
          <label className="category-limit-editor__mode">
            {tr("وضع الإكمال")}<select value={mode} onChange={event => setMode(event.target.value as CompletionMode)}>
              <option value="exact">{tr("إكمال دقيق (حتى العدد المطلوب)")}</option>
              <option value="maximum">{tr("سعة قصوى (حتى الحد الأقصى)")}</option>
            </select>
          </label>
        </div>
        <div className="category-limit-grid">
          <span>{tr("الفئة")}</span>
          <span>{tr("المطلوب")}</span>
          <span>{tr("الأقصى")}</span>
          {categories.map(category => {
            const Icon = categoryIcon(category);
            const value = limits[String(category.id)] ?? { required: "0", max: "0" };
            return (
              <div className="category-limit-row" key={category.id} style={categoryStyle(category.color)}>
                <span className="category-limit-row__name">
                  <span className="category-dot" aria-hidden="true" />
                  <Icon size={16} aria-hidden="true" />
                  <strong>{categoryLabel(category)}</strong>
                  <small>{category.nameEn}</small>
                </span>
                <input
                  type="number"
                  min="0"
                  max="500"
                  step="1"
                  aria-label={`${categoryLabel(category)} ${tr("المطلوب")}`}
                  value={value.required}
                  onChange={event => updateLimit(category.id, "required", event.target.value)}
                />
                <input
                  type="number"
                  min="0"
                  max="500"
                  step="1"
                  aria-label={`${categoryLabel(category)} ${tr("الأقصى")}`}
                  value={value.max}
                  onChange={event => updateLimit(category.id, "max", event.target.value)}
                />
              </div>
            );
          })}
        </div>
        <div className="category-limit-summary">
          <span>{tr("إجمالي السعة المطلوبة:")}<strong>{totalRequired}</strong> {tr("كارت")}</span>
          {totalRequired === 0 && <span className="category-limit-summary__warn">{tr("أضف عددًا مطلوبًا أكبر من صفر.")}</span>}
        </div>
      </section>
      </div>
      </div>

      <div className="studio-form-actions">
        <Button type="submit" className="button-gold" disabled={submitting || blurring}>
          {submitting ? (
            <Loader2 className="animate-spin" size={16} />
          ) : (
            <Save size={16} />
          )}
          {isNew ? tr("إضافة المرحلة") : tr("حفظ المرحلة")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {tr("إلغاء")}</Button>
      </div>
    </form>
  );
}

/**
 * The stage's picture is cut into one piece per correct card. A game cuts it
 * when it starts; the editor can cut it now to preview the pieces.
 */
function PuzzleForm({
  pieceCount,
  targetPieces,
  rows,
  onCut,
  submitting,
}: {
  pieceCount: number;
  targetPieces: number | null;
  rows: number | null;
  onCut: () => void;
  submitting: boolean;
}) {
  const inSync = targetPieces !== null && pieceCount === targetPieces;
  return (
    <section className="studio-form" data-testid="puzzle-cut">
      <div className="studio-modal__title">
        <span className="studio-icon studio-icon--blue">
          <ListChecks size={18} />
        </span>
        <div>
          <h3>{tr("قطع الصورة")}</h3>
          <p>{tr("تُقسَّم صورة المرحلة إلى قطعة لكل كارت صحيح، فتكتمل الصورة مع آخر كارت صحيح.")}</p>
        </div>
      </div>
      <div className="studio-form-grid">
        <Field label={tr("الكروت الصحيحة في المرحلة")} hint={tr("مجموع المطلوب من كل فئة إن وُجدت حدود للفئات.")}>
          <TextInput value={targetPieces === null ? "" : String(targetPieces)} readOnly aria-readonly="true" data-testid="puzzle-target" />
        </Field>
        <Field label={tr("القطع الحالية")} hint={rows ? tr("في {rows} صفوف.", { rows }) : undefined}>
          <TextInput value={String(pieceCount)} readOnly aria-readonly="true" data-testid="puzzle-count" />
        </Field>
      </div>
      <div className="studio-empty studio-empty--inline" style={{ marginTop: 16, padding: 14, alignItems: "start", textAlign: "start" }}>
        <strong>{inSync ? tr("الصورة مقسّمة بعدد الكروت الصحيحة.") : tr("ستُقسَّم الصورة من جديد عند بدء اللعبة التالية.")}</strong>
        <span>{tr("لا تتغير صورة لعبة جارية، ولا تُحذف قطع اكتشفها لاعبون في ألعاب سابقة.")}</span>
      </div>
      <div className="studio-form-actions">
        <Button type="button" className="button-gold" onClick={onCut} disabled={submitting || inSync || targetPieces === null}>
          {submitting ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
          {tr("قسّم الصورة الآن")}</Button>
      </div>
    </section>
  );
}

/**
 * The card exactly as a player will hold it: the same component, the same
 * deal (face down, then turned over) and the same sounds as the game board.
 */
function CardPlayerPreview({
  title,
  body,
  reference,
  category,
}: {
  title: string;
  body: string;
  reference: string;
  category: CardCategory | undefined;
}) {
  const [deal, setDeal] = useState(0);
  return (
    <div className="card-player-preview" data-testid="card-player-preview">
      <div className="card-player-preview__head">
        <span>{tr("كما يراه اللاعب")}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            sound.preload();
            sound.play("draw");
            setDeal(value => value + 1);
          }}
          data-testid="card-preview-deal"
        >
          <Play size={14} aria-hidden="true" /> {tr("شاهد السحب")}
        </Button>
      </div>
      <HeldCard
        cardKey={deal}
        teamColor="var(--eliora-violet, #7c5cff)"
        teamName="ELIORA"
        style={categoryStyle(category?.color)}
        dealing={deal > 0}
        onFaceUp={() => sound.play("flip")}
      >
        <PlayerCardFace
          title={title || tr("عنوان الكارت")}
          body={body || tr("محتوى الكارت سيظهر هنا.")}
          reference={reference || null}
          category={category ?? null}
        >
          <div className="claimed-card__actions">
            <Button type="button" className="button-gold" disabled>
              <Check size={16} /> {tr("وضع على الصورة")}
            </Button>
            <Button type="button" variant="outline" disabled>
              {tr("إرجاع إلى المجموعة")}
            </Button>
          </div>
          <small className="card-player-preview__note">{tr("الأزرار تعمل داخل اللعبة فقط.")}</small>
        </PlayerCardFace>
      </HeldCard>
    </div>
  );
}

function CardForm({
  initial,
  stages,
  categories,
  onSubmit,
  submitting,
  onCancel,
  isNew,
}: {
  initial: CardDraft;
  stages: Array<{ id: number; stageNumber: number; title: string }>;
  categories: readonly CardCategory[];
  onSubmit: (draft: CardDraft) => void;
  submitting: boolean;
  onCancel: () => void;
  isNew: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  // The preview follows the category being chosen, not the one the card was
  // opened with.
  const selectedCategory = categories.find(category => String(category.id) === draft.categoryId);
  useEffect(() => setDraft(initial), [initial]);
  const update = (key: keyof CardDraft, value: string | boolean) =>
    setDraft(current => ({ ...current, [key]: value }));
  return (
    <form
      className="studio-form"
      onSubmit={event => {
        event.preventDefault();
        onSubmit(draft);
      }}
    >
      <div className="studio-modal__title">
        <span className="studio-icon studio-icon--gold">
          <FileText size={18} />
        </span>
        <div>
          <h3>{isNew ? tr("إضافة كارت تعليمي") : tr("تعديل الكارت")}</h3>
          <p>{tr("الكارت الجيد يضيف معلومة، لا مجرد إجابة صحيحة.")}</p>
        </div>
      </div>
      <div className="studio-form-grid">
        <Field label={tr("عنوان الكارت *")} wide>
          <TextInput
            required
            value={draft.title}
            onChange={event => update("title", event.target.value)}
            placeholder={tr("مثال: نحميا يسمع الخبر")}
          />
        </Field>
        <Field label={tr("نوع الكارت")}>
          <select
            className="studio-input"
            value={draft.cardType}
            onChange={event => update("cardType", event.target.value)}
          >
            {Object.entries(cardTypeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {tr(label)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr("الصعوبة")}>
          <select
            className="studio-input"
            value={draft.difficulty}
            onChange={event => update("difficulty", event.target.value)}
          >
            {Object.entries(difficultyLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {tr(label)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr("الفئة *")} hint={tr("كل كارت ينتمي لفئة واحدة فقط.")}>
          <select
            className="studio-input"
            required
            value={draft.categoryId}
            onChange={event => update("categoryId", event.target.value)}
          >
            <option value="">{tr("اختر الفئة")}</option>
            {categories.map(category => (
              <option key={category.id} value={category.id}>
                {categoryLabel(category)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr("المرحلة المرتبطة")}>
          <select
            className="studio-input"
            value={draft.stageId}
            onChange={event => update("stageId", event.target.value)}
          >
            <option value="">{tr("كارت عام للقصة")}</option>
            {stages.map(stage => (
              <option key={stage.id} value={stage.id}>
                {tr("المرحلة {n}", { n: stage.stageNumber })} — {stage.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr("قطعة الصورة (اختياري)")} hint={tr("اتركها فارغة لكشف القطعة التالية تلقائيًا.")}>
          <TextInput
            type="number"
            min="1"
            value={draft.puzzlePieceId}
            onChange={event => update("puzzlePieceId", event.target.value)}
            placeholder={tr("رقم القطعة")}
          />
        </Field>
        <CardPlayerPreview
          title={draft.title}
          body={draft.body}
          reference={draft.biblicalReference}
          category={selectedCategory}
        />
        <Field label={tr("محتوى الكارت *")} wide>
          <TextArea
            required
            rows={5}
            value={draft.body}
            onChange={event => update("body", event.target.value)}
            placeholder={tr("المعلومة التي سيقرأها اللاعب ويحاول ربطها بالمرحلة…")}
          />
        </Field>
        <Field label={tr("شرح إضافي")} wide>
          <TextArea
            rows={3}
            value={draft.detail}
            onChange={event => update("detail", event.target.value)}
            placeholder={tr("تفصيل يظهر عند المراجعة أو في القصة النهائية")}
          />
        </Field>
        <Field label={tr("الشرح التعليمي")} wide>
          <TextArea
            rows={3}
            value={draft.educationalExplanation}
            onChange={event =>
              update("educationalExplanation", event.target.value)
            }
            placeholder={tr("لماذا هذه المعلومة مهمة؟")}
          />
        </Field>
        <Field label={tr("مرجع كتابي")}>
          <TextInput
            value={draft.biblicalReference}
            onChange={event => update("biblicalReference", event.target.value)}
            placeholder={tr("نحميا 1: 3")}
          />
        </Field>
        <Field label={tr("السؤال المرتبط")}>
          <TextInput
            value={draft.question}
            onChange={event => update("question", event.target.value)}
            placeholder={tr("سؤال للمراجعة النهائية")}
          />
        </Field>
        <Field label={tr("الإجابة")}>
          <TextInput
            value={draft.answer}
            onChange={event => update("answer", event.target.value)}
            placeholder={tr("الإجابة النموذجية")}
          />
        </Field>
        <label className="studio-check">
          <input
            type="checkbox"
            checked={draft.isDistractor}
            onChange={event => update("isDistractor", event.target.checked)}
          />
          <span>
            <Check size={13} /> {tr("كارت مشتت")}</span>
        </label>
        <label className="studio-check">
          <input
            type="checkbox"
            checked={draft.active}
            onChange={event => update("active", event.target.checked)}
          />
          <span>
            <Check size={13} /> {tr("متاح للاستخدام")}</span>
        </label>
      </div>
      <div className="studio-form-actions">
        <Button type="submit" className="button-gold" disabled={submitting}>
          {submitting ? (
            <Loader2 className="animate-spin" size={16} />
          ) : (
            <Save size={16} />
          )}
          {isNew ? tr("إضافة الكارت") : tr("حفظ الكارت")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {tr("إلغاء")}</Button>
      </div>
    </form>
  );
}

function Modal({
  children,
  onClose,
  wide = false,
}: {
  children: React.ReactNode;
  onClose: () => void;
  /** Two-column editors use the extra width on desktop. */
  wide?: boolean;
}) {
  return (
    <div
      className="studio-modal-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`studio-modal${wide ? " studio-modal--wide" : ""}`}>
        <button
          className="studio-modal__close"
          type="button"
          onClick={onClose}
          aria-label={tr("إغلاق")}
        >
          <X size={18} />
        </button>
        {children}
      </div>
    </div>
  );
}

export default function ContentStudio() {
  // Subscribes the page to language changes so every `tr()` below re-renders.
  useLanguage();
  const auth = useAuth();
  const [, navigate] = useLocation();
  const foundation = trpc.foundation.bootstrap.useQuery(undefined, {
    enabled: Boolean(auth.user),
  });
  const canManageContent =
    foundation.data?.permissions.canManageContent === true;
  const storiesQuery = trpc.content.listStories.useQuery(undefined, {
    enabled: canManageContent,
  });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [modal, setModal] = useState<Modal>(null);
  const [editingStageId, setEditingStageId] = useState<number | null>(null);
  const [editingCardId, setEditingCardId] = useState<number | null>(null);
  const [cardFilter, setCardFilter] = useState<string>("all");
  const utils = trpc.useUtils();
  const categoriesQuery = trpc.content.listCategories.useQuery(undefined, {
    enabled: canManageContent,
  });
  const categories = useMemo(() => categoriesQuery.data ?? [], [categoriesQuery.data]);

  useEffect(() => {
    if (!selectedId && storiesQuery.data?.[0])
      setSelectedId(storiesQuery.data[0].id);
    if (
      selectedId &&
      storiesQuery.data &&
      !storiesQuery.data.some(story => story.id === selectedId)
    )
      setSelectedId(storiesQuery.data[0]?.id ?? null);
  }, [selectedId, storiesQuery.data]);

  const storyQuery = trpc.content.getStory.useQuery(
    { id: selectedId! },
    { enabled: canManageContent && Boolean(selectedId) }
  );
  const publishValidation = trpc.content.validateStory.useQuery(
    { id: selectedId!, target: "published" },
    { enabled: canManageContent && Boolean(selectedId), staleTime: 10_000 }
  );
  // Switching story (from the list, or to a fresh copy) drops the stage and
  // card being edited: they belong to the previous story.
  useEffect(() => {
    setEditingStageId(null);
    setEditingCardId(null);
  }, [selectedId]);
  const editingStageInStory = Boolean(
    editingStageId && storyQuery.data?.stages.some(stage => stage.id === editingStageId)
  );
  const puzzleQuery = trpc.content.getPuzzleConfig.useQuery(
    { storyId: selectedId!, stageId: editingStageId! },
    {
      enabled: canManageContent && Boolean(selectedId) && editingStageInStory,
    }
  );
  const selected = storyQuery.data;
  const story = selected?.story;
  const categoryById = useMemo(
    () => new Map(categories.map(category => [category.id, category])),
    [categories]
  );
  const categoryCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const card of selected?.cards ?? []) {
      if (card.categoryId) counts.set(card.categoryId, (counts.get(card.categoryId) ?? 0) + 1);
    }
    return counts;
  }, [selected?.cards]);
  const visibleCards = useMemo(() => {
    const cards = selected?.cards ?? [];
    if (cardFilter === "all") return cards;
    return cards.filter(card => String(card.categoryId) === cardFilter);
  }, [cardFilter, selected?.cards]);

  const refresh = async () => {
    await utils.content.listStories.invalidate();
    if (selectedId) {
      await utils.content.getStory.invalidate({ id: selectedId });
      await utils.content.validateStory.invalidate({ id: selectedId, target: "published" });
    }
  };

  const createStoryMutation = trpc.content.createStory.useMutation({
    onSuccess: async ({ id }) => {
      toast.success(tr("تم إنشاء القصة"));
      setModal(null);
      setSelectedId(id);
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const duplicateStoryMutation = trpc.content.duplicateStory.useMutation({
    onSuccess: async ({ id }) => {
      toast.success(tr("تم نسخ القصة كمسودة جديدة"));
      setModal(null);
      setTab("overview");
      setSelectedId(id);
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const updateStoryMutation = trpc.content.updateStory.useMutation({
    onSuccess: async () => {
      toast.success(tr("تم حفظ بيانات القصة"));
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const archiveStoryMutation = trpc.content.archiveStory.useMutation({
    onSuccess: async () => {
      toast.success(tr("تمت أرشفة القصة"));
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const createStageMutation = trpc.content.createStage.useMutation({
    onSuccess: async () => {
      toast.success(tr("تمت إضافة المرحلة"));
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const uploadImageMutation = trpc.content.uploadImage.useMutation();
  const uploadImage = async (picked: ReadImage) => {
    // Large phone photos are scaled (never cropped) before upload; see imagePrepare.ts.
    const image = await prepareImageForUpload(picked);
    try {
      const result = await uploadImageMutation.mutateAsync({
        fileName: image.fileName,
        contentType: image.contentType,
        dataBase64: bytesToBase64(image.bytes),
      });
      return result.url;
    } catch (error) {
      if (isNonJsonServerError(error))
        throw new Error(tr("لم يتمكن الخادم من معالجة الصورة (قد تكون كبيرة جدًا). جرّب صورة أصغر أو أعد المحاولة."));
      throw error;
    }
  };
  const updateStageMutation = trpc.content.updateStage.useMutation({
    onSuccess: async () => {
      toast.success(tr("تم حفظ المرحلة"));
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const cutPuzzleMutation = trpc.content.cutPuzzle.useMutation({
    onSuccess: async result => {
      if (result.deferred) {
        toast.info(tr("القصة تُلعب الآن؛ ستُقسَّم الصورة عند بدء اللعبة التالية."));
      } else {
        toast.success(tr("قُسِّمت الصورة إلى {count} قطعة", { count: result.pieceCount }));
      }
      if (selectedId && editingStageId) {
        await utils.content.getPuzzleConfig.invalidate({
          storyId: selectedId,
          stageId: editingStageId,
        });
        await utils.content.getStory.invalidate({ id: selectedId });
        await utils.content.validateStory.invalidate({ id: selectedId, target: "published" });
      }
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const deleteStageMutation = trpc.content.deleteStage.useMutation({
    onSuccess: refresh,
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const createCardMutation = trpc.content.createCard.useMutation({
    onSuccess: async () => {
      toast.success(tr("تمت إضافة الكارت"));
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const updateCardMutation = trpc.content.updateCard.useMutation({
    onSuccess: async () => {
      toast.success(tr("تم حفظ الكارت"));
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(playerErrorMessage(error)),
  });
  const deleteCardMutation = trpc.content.deleteCard.useMutation({
    onSuccess: refresh,
    onError: error => toast.error(playerErrorMessage(error)),
  });

  const stageForEdit = selected?.stages.find(
    stage => stage.id === editingStageId
  );
  const cardForEdit = selected?.cards.find(card => card.id === editingCardId);
  const storyInitial = useMemo<StoryDraft>(
    () =>
      story
        ? {
            title: story.title,
            subtitle: story.subtitle || "",
            description: story.description || "",
            category: story.category || "",
            educationalObjective: story.educationalObjective || "",
            missionBrief: story.missionBrief || "",
            finalObjective: story.finalObjective || "",
            conclusionText: story.conclusionText || "",
            learningSummary: story.learningSummary || "",
            storyLanguage: story.storyLanguage,
            coverImageUrl: story.coverImageUrl || "",
            autoStart: story.autoStart === true,
          }
        : emptyStory,
    [story]
  );
  const stageInitial = useMemo<StageDraft>(
    () =>
      stageForEdit
        ? {
            stageNumber: String(stageForEdit.stageNumber),
            title: stageForEdit.title,
            subtitle: stageForEdit.subtitle || "",
            description: stageForEdit.description || "",
            hint: stageForEdit.hint || "",
            educationalExplanation: stageForEdit.educationalExplanation || "",
            learningObjective: stageForEdit.learningObjective || "",
            chapterIntro: stageForEdit.chapterIntro || "",
            objective: stageForEdit.objective || "",
            discoveryTitle: stageForEdit.discoveryTitle || "",
            discoveryText: stageForEdit.discoveryText || "",
            imageUrl: stageForEdit.imageUrl || "",
            blurredImageUrl: stageForEdit.blurredImageUrl || "",
          }
        : emptyStage,
    [stageForEdit]
  );
  const cardInitial = useMemo<CardDraft>(
    () =>
      cardForEdit
        ? {
            title: cardForEdit.title,
            body: cardForEdit.body,
            detail: cardForEdit.detail || "",
            cardType: cardForEdit.cardType,
            difficulty: cardForEdit.difficulty,
            stageId: cardForEdit.stageId ? String(cardForEdit.stageId) : "",
            isDistractor: cardForEdit.isDistractor,
            educationalExplanation: cardForEdit.educationalExplanation || "",
            biblicalReference: cardForEdit.biblicalReference || "",
            question: cardForEdit.question || "",
            answer: cardForEdit.answer || "",
            active: cardForEdit.active,
            categoryId: cardForEdit.categoryId ? String(cardForEdit.categoryId) : "",
            puzzlePieceId: cardForEdit.puzzlePieceId ? String(cardForEdit.puzzlePieceId) : "",
          }
        : emptyCard,
    [cardForEdit]
  );
  const stageLimitsInitial = useMemo<LimitDraft>(() => {
    const draft: LimitDraft = {};
    for (const limit of selected?.categoryLimits ?? []) {
      if (limit.stageId !== editingStageId) continue;
      draft[String(limit.categoryId)] = {
        required: String(limit.requiredCount),
        max: String(limit.maxCount),
      };
    }
    return draft;
  }, [editingStageId, selected?.categoryLimits]);
  const stageCompletionMode: CompletionMode =
    stageForEdit?.completionMode === "maximum" ? "maximum" : "exact";
  // Every hook must run before the loading/permission early returns below.
  // Declaring this mutation after them made the hook count change when
  // `canManageContent` flipped to true, which crashed the studio with React
  // error #310 ("Rendered more hooks than during the previous render").
  const saveLimitsMutation = trpc.content.saveStageCategoryLimits.useMutation({
    onError: error => toast.error(playerErrorMessage(error)),
  });

  if (auth.loading || foundation.isLoading)
    return (
      <div className="loading-screen">
        <div className="loading-spinner" />
        <span>{tr("نفتح استوديو المحتوى…")}</span>
      </div>
    );
  if (!auth.isAuthenticated) {
    navigate("/");
    return null;
  }
  if (!canManageContent)
    return (
      <div className="loading-screen">
        <CircleAlert size={28} />
        <span>{tr("هذه المساحة متاحة لمسؤولي المحتوى فقط.")}</span>
        <Link href="/workspace">
          <Button variant="outline">{tr("العودة للمساحة الرئيسية")}</Button>
        </Link>
      </div>
    );

  const submitStory = (draft: StoryDraft) => {
    const payload = {
      ...draft,
      subtitle: draft.subtitle || null,
      description: draft.description || null,
      category: draft.category || null,
      educationalObjective: draft.educationalObjective || null,
      missionBrief: draft.missionBrief || null,
      finalObjective: draft.finalObjective || null,
      conclusionText: draft.conclusionText || null,
      learningSummary: draft.learningSummary || null,
      coverImageUrl: draft.coverImageUrl || null,
    };
    if (modal === "story" && !story) createStoryMutation.mutate(payload);
    else if (story) updateStoryMutation.mutate({ id: story.id, ...payload });
  };
  const submitStage = async (draft: StageDraft, limits: LimitDraft, mode: CompletionMode) => {
    if (!selectedId) return;
    const payload = {
      storyId: selectedId,
      stageNumber: Number(draft.stageNumber),
      title: draft.title,
      subtitle: draft.subtitle || null,
      description: draft.description || null,
      hint: draft.hint || null,
      educationalExplanation: draft.educationalExplanation || null,
      learningObjective: draft.learningObjective || null,
      chapterIntro: draft.chapterIntro || null,
      objective: draft.objective || null,
      discoveryTitle: draft.discoveryTitle || null,
      discoveryText: draft.discoveryText || null,
      imageUrl: draft.imageUrl || null,
      blurredImageUrl: draft.blurredImageUrl || null,
    };
    const configured = categories
      .map(category => {
        const value = limits[String(category.id)];
        const requiredCount = Math.max(0, Math.trunc(Number(value?.required ?? 0)));
        const maxCount = Math.max(requiredCount, Math.trunc(Number(value?.max ?? 0)));
        return { categoryId: category.id, requiredCount, maxCount };
      })
      .filter(limit => limit.requiredCount > 0 || limit.maxCount > 0);
    if (configured.some(limit => limit.maxCount < limit.requiredCount)) {
      toast.error(tr("الحد الأقصى يجب أن يكون أكبر من أو يساوي العدد المطلوب."));
      return;
    }
    try {
      const stageId = stageForEdit
        ? (await updateStageMutation.mutateAsync({ id: stageForEdit.id, ...payload }), stageForEdit.id)
        : (await createStageMutation.mutateAsync(payload)).id;
      if (stageId) {
        await saveLimitsMutation.mutateAsync({
          storyId: selectedId,
          stageId,
          completionMode: mode,
          limits: configured,
        });
        toast.success(tr("تم حفظ حدود الفئات للمرحلة"));
      }
      setModal(null);
      await refresh();
    } catch {
      // The mutations already surfaced their own error toast.
    }
  };
  const cutPuzzle = () => {
    if (!selectedId || !editingStageId) return;
    cutPuzzleMutation.mutate({ storyId: selectedId, stageId: editingStageId });
  };
  const submitCard = (draft: CardDraft) => {
    if (!selectedId) return;
    const payload = {
      storyId: selectedId,
      stageId: draft.stageId ? Number(draft.stageId) : null,
      title: draft.title,
      body: draft.body,
      detail: draft.detail || null,
      cardType: isCardType(draft.cardType) ? draft.cardType : "information",
      difficulty: isDifficulty(draft.difficulty) ? draft.difficulty : "medium",
      isDistractor: draft.isDistractor,
      educationalExplanation: draft.educationalExplanation || null,
      biblicalReference: draft.biblicalReference || null,
      question: draft.question || null,
      answer: draft.answer || null,
      active: draft.active,
      categoryId: Number(draft.categoryId),
      puzzlePieceId: draft.puzzlePieceId ? Number(draft.puzzlePieceId) : null,
    };
    if (!Number.isInteger(payload.categoryId) || payload.categoryId <= 0) {
      toast.error(tr("اختر فئة للكارت قبل الحفظ."));
      return;
    }
    if (cardForEdit)
      updateCardMutation.mutate({ id: cardForEdit.id, ...payload });
    else createCardMutation.mutate(payload);
  };

  return (
    <div className="studio-shell">
      <header className="studio-topbar">
        <StudioBrand />
        <div className="studio-topbar__middle">
          <span className="studio-breadcrumb">{tr("لوحة التحكم /")}</span>
          <strong>{tr("استوديو المحتوى")}</strong>
        </div>
        <div className="studio-topbar__actions">
          <ThemeControls />
          <div className="studio-user">
            <span>{(auth.user?.name || "A").slice(0, 1).toUpperCase()}</span>
            <small>{auth.user?.name || tr("مسؤول المحتوى")}</small>
          </div>
          <button
            className="studio-logout"
            onClick={() => void auth.logout()}
            aria-label={tr("تسجيل الخروج")}
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>
      <div className="studio-layout">
        <aside className="studio-sidebar">
          <div className="studio-sidebar__intro">
            <span className="studio-kicker">{tr("ورشة المحتوى")}</span>
            <h1>
              {tr("ابنِ القصة")}<br />
              <em>{tr("قطعةً قطعة.")}</em>
            </h1>
            <p>{tr("كل قرار هنا سيظهر لاحقًا في رحلة اللاعب.")}</p>
          </div>
          <div className="studio-sidebar__section">
            <div className="studio-sidebar__label">{tr("المحتوى")}</div>
            <button className="studio-side-item studio-side-item--active">
              <BookOpenCheck size={17} />
              <span>{tr("القصص والمراحل")}</span>
              <ChevronLeft size={14} />
            </button>
            <button
              className="studio-side-item"
              onClick={() => {
                setTab("cards");
                if (selectedId) setSelectedId(selectedId);
              }}
            >
              <FileText size={17} />
              <span>{tr("مكتبة الكروت")}</span>
              <small>
                {storiesQuery.data?.reduce(
                  (sum, item) => sum + item.cardCount,
                  0
                ) ?? 0}
              </small>
            </button>
          </div>
          <div className="studio-sidebar__section">
            <div className="studio-sidebar__label">{tr("سير الاعتماد")}</div>
            <div className="studio-workflow">
              <span className="studio-workflow__active">{tr("مسودة")}</span>
              <i />
              <span>{tr("مراجعة")}</span>
              <i />
              <span>{tr("اعتماد")}</span>
              <i />
              <span>{tr("نشر")}</span>
            </div>
          </div>
          <div className="studio-sidebar__footer">
            <span>
              <Sparkles size={13} /> {tr("استوديو المحتوى")}</span>
            <Link href="/workspace">
              <ArrowRight size={14} /> {tr("المساحة الرئيسية")}</Link>
          </div>
        </aside>
        <main className="studio-main">
          <div className="studio-page-heading">
            <div>
              <span className="studio-kicker">{tr("بناء القصة")}</span>
              <h2>{tr("القصص والمراحل")}</h2>
              <p>{tr("أنشئ المحتوى الذي سيحوّل المعلومة إلى رحلة لا تُنسى.")}</p>
            </div>
            <Button
              className="button-gold"
              onClick={() => {
                setSelectedId(null);
                setModal("story");
              }}
            >
              <Plus size={17} /> {tr("قصة جديدة")}</Button>
          </div>
          <div className="studio-content-grid">
            <section className="studio-library">
              <div className="studio-library__header">
                <div>
                  <span className="studio-kicker">{tr("المكتبة")}</span>
                  <h3>{tr("قصصك")}</h3>
                </div>
                <span className="studio-count">
                  {storiesQuery.data?.length ?? 0} {tr("قصة")}</span>
              </div>
              {storiesQuery.isLoading ? (
                <div className="studio-empty">
                  <Loader2 className="animate-spin" size={20} />
                </div>
              ) : storiesQuery.data?.length ? (
                <div className="studio-story-list">
                  {storiesQuery.data.map(item => (
                    <button
                      key={item.id}
                      className={`studio-story-item ${selectedId === item.id ? "studio-story-item--active" : ""}`}
                      onClick={() => {
                        setSelectedId(item.id);
                        setTab("overview");
                      }}
                    >
                      <span className="studio-story-item__index">
                        {String(item.id).padStart(2, "0")}
                      </span>
                      <span className="studio-story-item__body">
                        <strong>{item.title}</strong>
                        <small>
                          {item.category || tr("بدون تصنيف")} · {tr("{stages} مراحل · {cards} كروت", { stages: item.stageCount, cards: item.cardCount })}</small>
                      </span>
                      <StatusBadge status={item.status} />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="studio-empty">
                  <BookOpenCheck size={28} />
                  <strong>{tr("لم تُنشئ قصة بعد")}</strong>
                  <span>{tr("ابدأ برحلة صغيرة، ثم أضف مراحلها وكروتها.")}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setModal("story")}
                  >
                    <CirclePlus size={15} /> {tr("إنشاء أول قصة")}</Button>
                </div>
              )}
            </section>
            <section className="studio-editor">
              {storyQuery.isLoading ? (
                <div className="studio-empty studio-empty--large">
                  <Loader2 className="animate-spin" size={24} />
                  <span>{tr("نحمّل تفاصيل الرحلة…")}</span>
                </div>
              ) : !story ? (
                <div className="studio-empty studio-empty--large">
                  <BookOpenCheck size={38} />
                  <strong>{tr("اختر قصة من المكتبة")}</strong>
                  <span>{tr("أو ابدأ قصة جديدة لتفتح مساحة البناء.")}</span>
                  <Button
                    className="button-gold"
                    onClick={() => setModal("story")}
                  >
                    <Plus size={16} /> {tr("قصة جديدة")}</Button>
                </div>
              ) : (
                <>
                  <div className="studio-editor__header">
                    <div>
                      <span className="studio-editor__eyebrow">
                        STORY / {String(story.id).padStart(2, "0")}
                      </span>
                      <h3>{story.title}</h3>
                      <div className="studio-editor__meta">
                        <StatusBadge status={story.status} />
                        <span>{tr("الإصدار {n}", { n: story.version })}</span>
                        <span>
                          {tr("آخر تعديل")}{" "}
                          {new Date(story.updatedAt).toLocaleDateString(
                            uiLanguage() === "ar" ? "ar-EG" : "en-GB"
                          )}
                        </span>
                      </div>
                    </div>
                    <div className="studio-editor__header-actions">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setModal("story");
                          setEditingStageId(null);
                          setEditingCardId(null);
                        }}
                      >
                        <Pencil size={14} /> {tr("تعديل القصة")}</Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid="duplicate-story"
                        disabled={duplicateStoryMutation.isPending}
                        onClick={() => {
                          if (window.confirm(tr("نسخ القصة بكل مراحلها وكروتها كمسودة جديدة؟")))
                            duplicateStoryMutation.mutate({ id: story.id });
                        }}
                      >
                        {duplicateStoryMutation.isPending ? (
                          <Loader2 className="animate-spin" size={14} />
                        ) : (
                          <Copy size={14} />
                        )}{" "}
                        {tr("نسخ القصة")}
                      </Button>
                      {story.status !== "published" &&
                        story.status !== "archived" &&
                        story.status !== "approved" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              updateStoryMutation.mutate({
                                id: story.id,
                                status:
                                  story.status === "draft"
                                    ? "under_review"
                                    : "approved",
                              })
                            }
                          >
                            <ListChecks size={14} />{" "}
                            {story.status === "draft"
                              ? tr("إرسال للمراجعة")
                              : tr("اعتماد")}
                          </Button>
                        )}
                      {story.status === "approved" &&
                        foundation.data?.permissions.canManageUsers && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            updateStoryMutation.mutate({ id: story.id, status: "published" })
                          }
                          disabled={publishValidation.isLoading || publishValidation.data?.valid === false}
                        >
                          <Check size={14} /> {tr("نشر الرحلة")}</Button>
                      )}
                      {story.status !== "archived" &&
                        foundation.data?.permissions.canManageUsers && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="studio-danger-button"
                            onClick={() => {
                              if (window.confirm(tr("هل تريد أرشفة هذه القصة؟")))
                                archiveStoryMutation.mutate({ id: story.id });
                            }}
                          >
                            <Trash2 size={14} /> {tr("أرشفة")}</Button>
                        )}
                    </div>
                  </div>
                  <div className="studio-tabs">
                    <button
                      className={
                        tab === "overview"
                          ? "studio-tab studio-tab--active"
                          : "studio-tab"
                      }
                      onClick={() => setTab("overview")}
                    >
                      {tr("بيانات القصة")}</button>
                    <button
                      className={
                        tab === "stages"
                          ? "studio-tab studio-tab--active"
                          : "studio-tab"
                      }
                      onClick={() => setTab("stages")}
                    >
                      {tr("المراحل")}<b>{selected.stages.length}</b>
                    </button>
                    <button
                      className={
                        tab === "cards"
                          ? "studio-tab studio-tab--active"
                          : "studio-tab"
                      }
                      onClick={() => setTab("cards")}
                    >
                      {tr("الكروت")}<b>{selected.cards.length}</b>
                    </button>
                  </div>
                  {tab === "overview" && (
                    <div className="studio-overview">
                      <div className="studio-story-hero">
                        {story.coverImageUrl ? (
                          <div className="studio-story-hero__visual studio-story-hero__visual--cover">
                            <img src={story.coverImageUrl} alt={tr("صورة غلاف القصة")} />
                          </div>
                        ) : (
                          <div className="studio-story-hero__visual">
                            <BookOpenCheck size={36} />
                            <span>{tr("صورة الغلاف لم تُضف بعد")}</span>
                          </div>
                        )}
                        <div>
                          <span className="studio-kicker">
                            ABOUT THIS JOURNEY
                          </span>
                          <h4>
                            {story.subtitle ||
                              tr("أضف عنوانًا فرعيًا يمنح الرحلة نغمتها الخاصة.")}
                          </h4>
                          <p>
                            {story.description ||
                              tr("لم تُكتب نبذة القصة بعد. استخدم تعديل القصة لإضافة السياق والهدف التعليمي.")}
                          </p>
                        </div>
                      </div>
                      <div className="studio-overview-grid">
                        <div>
                          <span>{tr("الهدف التعليمي")}</span>
                          <strong>
                            {story.educationalObjective || tr("لم يُحدد بعد")}
                          </strong>
                        </div>
                        <div>
                          <span>{tr("اللغة")}</span>
                          <strong>
                            {story.storyLanguage === "ar"
                              ? tr("العربية")
                              : "English"}
                          </strong>
                        </div>
                        <div>
                          <span>{tr("الجاهزية")}</span>
                          <strong>
                            {publishValidation.isLoading
                              ? tr("جارٍ التحقق…")
                              : publishValidation.data?.valid
                                ? tr("جاهزة للنشر")
                                : tr("{count} ملاحظات قبل النشر", { count: publishValidation.data?.issues.length ?? 0 })}
                          </strong>
                        </div>
                      </div>
                      {publishValidation.data && !publishValidation.data.valid && (
                        <div className="studio-empty studio-empty--inline" style={{ marginTop: 16, padding: 18, alignItems: "start", justifyItems: "start", textAlign: "start" }}>
                          <strong>{tr("متطلبات النشر")}</strong>
                          {publishValidation.data.issues.slice(0, 6).map(issue => (
                            <span key={`${issue.code}-${issue.stageId ?? "story"}`}>{issue.message}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {tab === "stages" && (
                    <div className="studio-tab-panel">
                      <div className="studio-panel-heading">
                        <div>
                          <span className="studio-kicker">{tr("مراحل القصة")}</span>
                          <h4>{tr("محطات الرحلة")}</h4>
                        </div>
                        <Button
                          size="sm"
                          className="button-gold"
                          onClick={() => {
                            setEditingStageId(null);
                            setModal("stage");
                          }}
                        >
                          <Plus size={15} /> {tr("إضافة مرحلة")}</Button>
                      </div>
                      {selected.stages.length ? (
                        <div className="studio-stage-list">
                          {selected.stages.map(stage => (
                            <div className="studio-stage-row" key={stage.id}>
                              <span className="studio-stage-number">
                                {String(stage.stageNumber).padStart(2, "0")}
                              </span>
                              <div className="studio-stage-body">
                                <strong>{stage.title}</strong>
                                <p>
                                  {stage.subtitle ||
                                    stage.description ||
                                    tr("أضف وصفًا أو تلميحًا لهذه المرحلة.")}
                                </p>
                                <div>
                                  <span>
                                    {stage.imageUrl
                                      ? tr("صورة أصلية")
                                      : tr("بدون صورة")}
                                  </span>
                                  <span>
                                    {
                                      (selected.categoryLimits ?? []).filter(
                                        limit => limit.stageId === stage.id
                                      ).length
                                    }{" "}
                                    {tr("فئات مهيّأة")}</span>
                                  <span>
                                    {
                                      selected.cards.filter(
                                        card => card.stageId === stage.id
                                      ).length
                                    }{" "}
                                    {tr("كروت مرتبطة")}</span>
                                  {(selected.categoryLimits ?? [])
                                    .filter(limit => limit.stageId === stage.id)
                                    .map(limit => {
                                      const category = categoryById.get(limit.categoryId);
                                      const Icon = categoryIcon(category);
                                      return (
                                        <span
                                          key={limit.categoryId}
                                          style={categoryStyle(category?.color)}
                                        >
                                          <Icon size={12} aria-hidden="true" />{" "}
                                          {category ? categoryLabel(category) : limit.categoryId}{" "}
                                          {limit.requiredCount}/{limit.maxCount}
                                        </span>
                                      );
                                    })}
                                </div>
                              </div>
                              <div className="studio-row-actions">
                                <button
                                  onClick={() => {
                                    setEditingStageId(stage.id);
                                    setModal("stage");
                                  }}
                                  aria-label={tr("تعديل")}
                                >
                                  <Pencil size={15} />
                                </button>
                                <button
                                  className="studio-danger-button"
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        tr("حذف هذه المرحلة؟ الكروت المرتبطة ستصبح عامة.")
                                      )
                                    )
                                      deleteStageMutation.mutate({
                                        storyId: story.id,
                                        id: stage.id,
                                      });
                                  }}
                                  aria-label={tr("حذف")}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="studio-empty studio-empty--inline">
                          <Layers3 size={28} />
                          <strong>{tr("هذه القصة بلا مراحل")}</strong>
                          <span>{tr("أضف أول محطة لتبدأ رحلة اللاعب.")}</span>
                          <Button
                            size="sm"
                            className="button-gold"
                            onClick={() => setModal("stage")}
                          >
                            <Plus size={15} /> {tr("إضافة المرحلة الأولى")}</Button>
                        </div>
                      )}
                    </div>
                  )}
                  {tab === "cards" && (
                    <div className="studio-tab-panel">
                      <div className="studio-panel-heading">
                        <div>
                          <span className="studio-kicker">{tr("الكروت التعليمية")}</span>
                          <h4>{tr("الكروت التعليمية")}</h4>
                        </div>
                        <Button
                          size="sm"
                          className="button-gold"
                          onClick={() => {
                            setEditingCardId(null);
                            setModal("card");
                          }}
                        >
                          <Plus size={15} /> {tr("إضافة كارت")}</Button>
                      </div>
                      <div className="category-filter-bar" role="group" aria-label={tr("تصفية الكروت حسب الفئة")}>
                        <button
                          type="button"
                          className={cardFilter === "all" ? "category-filter category-filter--active" : "category-filter"}
                          onClick={() => setCardFilter("all")}
                        >
                          {tr("كل الكروت")}<span>{selected?.cards.length ?? 0}</span>
                        </button>
                        {categories.map(category => {
                          const Icon = categoryIcon(category);
                          return (
                            <button
                              type="button"
                              key={category.id}
                              className={cardFilter === String(category.id) ? "category-filter category-filter--active" : "category-filter"}
                              style={categoryStyle(category.color)}
                              onClick={() => setCardFilter(String(category.id))}
                            >
                              <Icon size={14} aria-hidden="true" />
                              {categoryLabel(category)} <span>{categoryCounts.get(category.id) ?? 0}</span>
                            </button>
                          );
                        })}
                      </div>
                      {visibleCards.length ? (
                        <div className="studio-card-list">
                          {visibleCards.map(card => {
                            const cardCategory = card.categoryId ? categoryById.get(card.categoryId) : undefined;
                            const CardIcon = categoryIcon(cardCategory);
                            return (
                            <div
                              className={`studio-card-row ${card.isDistractor ? "studio-card-row--distractor" : ""}`}
                              key={card.id}
                              style={categoryStyle(cardCategory?.color)}
                            >
                              <span className="studio-card-row__icon">
                                <CardIcon size={17} />
                              </span>
                              <div className="studio-card-row__body">
                                <div>
                                  <strong>{card.title}</strong>
                                  <span className="card-category-badge">
                                    <CardIcon size={12} aria-hidden="true" />
                                    {cardCategory ? categoryLabel(cardCategory) : tr("بدون فئة")}
                                  </span>
                                  {card.isDistractor && (
                                    <Badge variant="destructive">{tr("مشتت")}</Badge>
                                  )}
                                </div>
                                {card.body !== card.title && <p>{card.body}</p>}
                                <small>
                                  {tr(cardTypeLabels[card.cardType])} ·{" "}
                                  {tr(difficultyLabels[card.difficulty])} ·{" "}
                                  {card.stageId
                                    ? selected.stages.find(
                                        stage => stage.id === card.stageId
                                      )?.title || tr("مرحلة")
                                    : tr("كارت عام")}
                                </small>
                              </div>
                              <div className="studio-row-actions">
                                <button
                                  onClick={() => {
                                    setEditingCardId(card.id);
                                    setModal("card");
                                  }}
                                  aria-label={tr("تعديل")}
                                >
                                  <Pencil size={15} />
                                </button>
                                <button
                                  className="studio-danger-button"
                                  onClick={() => {
                                    if (window.confirm(tr("حذف هذا الكارت؟")))
                                      deleteCardMutation.mutate({
                                        storyId: story.id,
                                        id: card.id,
                                      });
                                  }}
                                  aria-label={tr("حذف")}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </div>
                            </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="studio-empty studio-empty--inline">
                          <FileText size={28} />
                          <strong>{tr("لا توجد كروت في هذه الفئة")}</strong>
                          <span>
                            {tr("الكروت هي أدوات الاكتشاف الأساسية في اللعبة.")}</span>
                          <Button
                            size="sm"
                            className="button-gold"
                            onClick={() => setModal("card")}
                          >
                            <Plus size={15} /> {tr("إضافة أول كارت")}</Button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        </main>
      </div>
      {modal === "story" && (
        <Modal onClose={() => setModal(null)}>
          <div className="studio-modal__title">
            <span className="studio-icon studio-icon--blue">
              <BookOpenCheck size={18} />
            </span>
            <div>
              <h3>{story ? tr("تعديل بيانات القصة") : tr("إنشاء قصة جديدة")}</h3>
              <p>
                {story
                  ? tr("حدّث هوية الرحلة وهدفها التعليمي.")
                  : tr("ابدأ بالعنوان، ثم أضف المراحل والكروت لاحقًا.")}
              </p>
            </div>
          </div>
          <StoryForm
            initial={story ? storyInitial : emptyStory}
            onSubmit={submitStory}
            submitting={
              createStoryMutation.isPending || updateStoryMutation.isPending
            }
            onCancel={() => setModal(null)}
            isNew={!story}
            onUpload={uploadImage}
          />
        </Modal>
      )}
      {modal === "stage" && selectedId && (
        <Modal wide onClose={() => setModal(null)}>
          <StageForm
            initial={stageInitial}
            onSubmit={submitStage}
            submitting={
              createStageMutation.isPending ||
              updateStageMutation.isPending ||
              saveLimitsMutation.isPending
            }
            onCancel={() => setModal(null)}
            isNew={!stageForEdit}
            onUpload={uploadImage}
            categories={categories}
            initialLimits={stageLimitsInitial}
            initialMode={stageCompletionMode}
          />
          {stageForEdit && (
            <PuzzleForm
              pieceCount={puzzleQuery.data?.pieces.length ?? 0}
              targetPieces={puzzleQuery.data?.targetPieces ?? null}
              rows={puzzleQuery.data?.config?.rows ?? null}
              onCut={cutPuzzle}
              submitting={cutPuzzleMutation.isPending || puzzleQuery.isLoading}
            />
          )}
        </Modal>
      )}
      {modal === "card" && selectedId && (
        <Modal onClose={() => setModal(null)}>
          <CardForm
            initial={cardInitial}
            stages={selected?.stages ?? []}
            categories={categories}
            onSubmit={submitCard}
            submitting={
              createCardMutation.isPending || updateCardMutation.isPending
            }
            onCancel={() => setModal(null)}
            isNew={!cardForEdit}
          />
        </Modal>
      )}
    </div>
  );
}
