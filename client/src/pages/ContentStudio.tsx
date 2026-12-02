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
  FileText,
  Layers3,
  ListChecks,
  Loader2,
  LogOut,
  Moon,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { categoryIcon, categoryStyle, type CardCategory } from "@/lib/categories";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";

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
  storyLanguage: string;
  coverImageUrl: string;
};

type StageDraft = {
  stageNumber: string;
  title: string;
  subtitle: string;
  description: string;
  hint: string;
  educationalExplanation: string;
  learningObjective: string;
  imageUrl: string;
  blurredImageUrl: string;
};

type PuzzleDraft = {
  rows: string;
  columns: string;
  totalPieces: string;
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
  storyLanguage: "ar",
  coverImageUrl: "",
};
const emptyStage: StageDraft = {
  stageNumber: "",
  title: "",
  subtitle: "",
  description: "",
  hint: "",
  educationalExplanation: "",
  learningObjective: "",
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
  const { language, toggleLanguage, t } = useLanguage();
  return (
    <div className="studio-controls">
      <button
        className="studio-control"
        type="button"
        onClick={toggleLanguage}
        aria-label={
          language === "ar"
            ? t("lang.switchToEnglish")
            : t("lang.switchToArabic")
        }
        lang={language === "ar" ? "en" : "ar"}
      >
        {language === "ar" ? "EN" : "ع"}
      </button>
      <button
        className="studio-control"
        type="button"
        onClick={toggleTheme}
        aria-label="تبديل المظهر"
      >
        {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
      </button>
      <Link href="/workspace" className="studio-back">
        <ArrowRight size={15} /> المساحة الرئيسية
      </Link>
    </div>
  );
}

function StudioBrand() {
  return (
    <div className="studio-brand">
      <span className="studio-brand__mark">
        <Sparkles size={17} />
      </span>
      <span>
        <strong>Story</strong>
        <em>Quest</em>
        <small>CONTENT STUDIO</small>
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
      {statusLabels[status] || status}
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

function ImageUploadField({
  label,
  value,
  onChange,
  onUpload,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onUpload: (file: File) => Promise<string>;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const inputId = `image-upload-${label}`;
  return (
    <Field label={label} hint="اختر صورة من جهازك. الحد الأقصى 10 ميجابايت: JPG أو PNG أو WebP أو GIF.">
      <div className="studio-upload-field">
        <input
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className="studio-upload-field__input"
          onChange={async event => {
            const file = event.target.files?.[0];
            if (!file) return;
            setError("");
            const supportedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
            if (!supportedTypes.includes(file.type) || file.size > 10 * 1024 * 1024) {
              setError("اختر ملف صورة صالحًا لا يتجاوز 10 ميجابايت.");
              event.target.value = "";
              return;
            }
            setUploading(true);
            try {
              onChange(await onUpload(file));
            } catch (uploadError) {
              setError(uploadError instanceof Error ? uploadError.message : "تعذر رفع الصورة.");
            } finally {
              setUploading(false);
              event.target.value = "";
            }
          }}
        />
        <label htmlFor={inputId} className="studio-upload-field__button">
          {uploading ? <Loader2 className="animate-spin" size={16} /> : <Upload size={16} />}
          {uploading ? "جارٍ الرفع…" : "اختيار صورة من الجهاز"}
        </label>
        {value && <img className="studio-upload-field__preview" src={value} alt="معاينة الصورة" />}
      </div>
      {value && <small className="studio-upload-field__success">تم رفع الصورة وحفظ رابطها الآمن.</small>}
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
  onUpload: (file: File) => Promise<string>;
}) {
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);
  const update = (key: keyof StoryDraft, value: string) =>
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
        <Field label="عنوان القصة *">
          <TextInput
            required
            value={draft.title}
            onChange={event => update("title", event.target.value)}
            placeholder="مثال: نحميا وإعادة بناء الأسوار"
          />
        </Field>
        <Field label="التصنيف">
          <TextInput
            value={draft.category}
            onChange={event => update("category", event.target.value)}
            placeholder="دراسة كتاب / شخصيات / عقيدة"
          />
        </Field>
        <Field label="العنوان الفرعي" wide>
          <TextInput
            value={draft.subtitle}
            onChange={event => update("subtitle", event.target.value)}
            placeholder="جملة قصيرة تلخص الرحلة"
          />
        </Field>
        <Field label="وصف القصة" wide>
          <TextArea
            rows={4}
            value={draft.description}
            onChange={event => update("description", event.target.value)}
            placeholder="ما الذي سيكتشفه اللاعبون خلال الرحلة؟"
          />
        </Field>
        <Field
          label="الهدف التعليمي"
          wide
          hint="سيظهر لاحقًا في الملخص النهائي للقصة."
        >
          <TextArea
            rows={3}
            value={draft.educationalObjective}
            onChange={event =>
              update("educationalObjective", event.target.value)
            }
            placeholder="بنهاية الرحلة، يتوقع أن يفهم اللاعب…"
          />
        </Field>
        <Field label="لغة المحتوى">
          <select
            className="studio-input"
            value={draft.storyLanguage}
            onChange={event => update("storyLanguage", event.target.value)}
          >
            <option value="ar">العربية</option>
            <option value="en">English</option>
          </select>
        </Field>
        <ImageUploadField
          label="صورة غلاف القصة (اختياري)"
          value={draft.coverImageUrl}
          onChange={value => update("coverImageUrl", value)}
          onUpload={onUpload}
        />
      </div>
      <div className="studio-form-actions">
        <Button type="submit" className="button-gold" disabled={submitting}>
          {submitting ? (
            <Loader2 className="animate-spin" size={16} />
          ) : (
            <Save size={16} />
          )}
          {isNew ? "إنشاء القصة" : "حفظ التعديلات"}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            إلغاء
          </Button>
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
  onUpload: (file: File) => Promise<string>;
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
          <h3>{isNew ? "إضافة مرحلة جديدة" : "تعديل المرحلة"}</h3>
          <p>كل مرحلة هي محطة في الرحلة التعليمية.</p>
        </div>
      </div>
      <div className="studio-form-grid">
        <Field label="رقم المرحلة *">
          <TextInput
            type="number"
            min="1"
            required
            value={draft.stageNumber}
            onChange={event => update("stageNumber", event.target.value)}
          />
        </Field>
        <Field label="عنوان المرحلة *">
          <TextInput
            required
            value={draft.title}
            onChange={event => update("title", event.target.value)}
            placeholder="مثال: الصلاة والطلب"
          />
        </Field>
        <Field label="العنوان الفرعي" wide>
          <TextInput
            value={draft.subtitle}
            onChange={event => update("subtitle", event.target.value)}
            placeholder="وصف قصير يظهر قبل بدء اللعب"
          />
        </Field>
        <Field label="وصف المرحلة" wide>
          <TextArea
            rows={3}
            value={draft.description}
            onChange={event => update("description", event.target.value)}
            placeholder="ماذا يحدث في هذه المحطة؟"
          />
        </Field>
        <Field label="التلميح" wide>
          <TextArea
            rows={2}
            value={draft.hint}
            onChange={event => update("hint", event.target.value)}
            placeholder="تلميح يساعد اللاعب دون كشف الإجابة"
          />
        </Field>
        <Field label="الشرح التعليمي" wide>
          <TextArea
            rows={3}
            value={draft.educationalExplanation}
            onChange={event =>
              update("educationalExplanation", event.target.value)
            }
            placeholder="الشرح الذي سيظهر بعد اكتمال المرحلة"
          />
        </Field>
        <Field label="الهدف من المرحلة" wide>
          <TextArea
            rows={2}
            value={draft.learningObjective}
            onChange={event => update("learningObjective", event.target.value)}
            placeholder="ما الفكرة التي نريد تثبيتها؟"
          />
        </Field>
        <ImageUploadField
          label="الصورة الأصلية"
          value={draft.imageUrl}
          onChange={value => update("imageUrl", value)}
          onUpload={onUpload}
        />
        <ImageUploadField
          label="الصورة المشوشة (اختياري)"
          value={draft.blurredImageUrl}
          onChange={value => update("blurredImageUrl", value)}
          onUpload={onUpload}
        />
      </div>

      <section className="category-limit-editor" aria-label="Category Card Limits">
        <div className="studio-panel-heading">
          <div>
            <span className="studio-kicker">CATEGORY CARD LIMITS</span>
            <h4>حدود كروت الفئات</h4>
            <p className="category-limit-editor__hint">
              كل مرحلة لها حدودها المستقلة. «المطلوب» هو عدد الكروت لإكمال الفئة، و«الأقصى» هو سقف القبول.
            </p>
          </div>
          <label className="category-limit-editor__mode">
            وضع الإكمال
            <select value={mode} onChange={event => setMode(event.target.value as CompletionMode)}>
              <option value="exact">إكمال دقيق (حتى العدد المطلوب)</option>
              <option value="maximum">سعة قصوى (حتى الحد الأقصى)</option>
            </select>
          </label>
        </div>
        <div className="category-limit-grid">
          <span>الفئة</span>
          <span>المطلوب</span>
          <span>الأقصى</span>
          {categories.map(category => {
            const Icon = categoryIcon(category);
            const value = limits[String(category.id)] ?? { required: "0", max: "0" };
            return (
              <div className="category-limit-row" key={category.id} style={categoryStyle(category.color)}>
                <span className="category-limit-row__name">
                  <span className="category-dot" aria-hidden="true" />
                  <Icon size={16} aria-hidden="true" />
                  <strong>{category.nameAr}</strong>
                  <small>{category.nameEn}</small>
                </span>
                <input
                  type="number"
                  min="0"
                  max="500"
                  step="1"
                  aria-label={`${category.nameAr} المطلوب`}
                  value={value.required}
                  onChange={event => updateLimit(category.id, "required", event.target.value)}
                />
                <input
                  type="number"
                  min="0"
                  max="500"
                  step="1"
                  aria-label={`${category.nameAr} الأقصى`}
                  value={value.max}
                  onChange={event => updateLimit(category.id, "max", event.target.value)}
                />
              </div>
            );
          })}
        </div>
        <div className="category-limit-summary">
          <span>إجمالي السعة المطلوبة: <strong>{totalRequired}</strong> كارت</span>
          {totalRequired === 0 && <span className="category-limit-summary__warn">أضف عددًا مطلوبًا أكبر من صفر.</span>}
        </div>
      </section>

      <div className="studio-form-actions">
        <Button type="submit" className="button-gold" disabled={submitting}>
          {submitting ? (
            <Loader2 className="animate-spin" size={16} />
          ) : (
            <Save size={16} />
          )}
          {isNew ? "إضافة المرحلة" : "حفظ المرحلة"}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          إلغاء
        </Button>
      </div>
    </form>
  );
}

function PuzzleForm({
  initial,
  pieceCount,
  onSubmit,
  submitting,
}: {
  initial: PuzzleDraft;
  pieceCount: number;
  onSubmit: (draft: PuzzleDraft) => void;
  submitting: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);
  const updateGrid = (key: "rows" | "columns", value: string) => {
    const next = { ...draft, [key]: value };
    const rows = Number(next.rows);
    const columns = Number(next.columns);
    setDraft({
      ...next,
      totalPieces:
        Number.isInteger(rows) && Number.isInteger(columns) && rows > 0 && columns > 0
          ? String(rows * columns)
          : "",
    });
  };
  return (
    <form
      className="studio-form"
      onSubmit={event => {
        event.preventDefault();
        onSubmit(draft);
      }}
    >
      <div className="studio-modal__title">
        <span className="studio-icon studio-icon--blue">
          <ListChecks size={18} />
        </span>
        <div>
          <h3>إعداد Puzzle</h3>
          <p>يتم توليد شبكة القطع وحفظها تلقائيًا مع إعداد المرحلة.</p>
        </div>
      </div>
      <div className="studio-form-grid">
        <Field label="عدد الصفوف *" hint="من 1 إلى 20 صفًا.">
          <TextInput
            type="number"
            min="1"
            max="20"
            required
            value={draft.rows}
            onChange={event => updateGrid("rows", event.target.value)}
          />
        </Field>
        <Field label="عدد الأعمدة *" hint="من 1 إلى 20 عمودًا.">
          <TextInput
            type="number"
            min="1"
            max="20"
            required
            value={draft.columns}
            onChange={event => updateGrid("columns", event.target.value)}
          />
        </Field>
        <Field label="إجمالي القطع" hint="يُحسب تلقائيًا: الصفوف × الأعمدة.">
          <TextInput value={draft.totalPieces} readOnly aria-readonly="true" />
        </Field>
      </div>
      <div className="studio-empty studio-empty--inline" style={{ marginTop: 16, padding: 14, alignItems: "start", textAlign: "start" }}>
        <strong>{pieceCount ? `تم توليد ${pieceCount} قطعة` : "لم يتم توليد قطع بعد"}</strong>
        <span>عند الحفظ، تُستبدل القطع القديمة بالشبكة الجديدة داخل عملية واحدة.</span>
      </div>
      <div className="studio-form-actions">
        <Button type="submit" className="button-gold" disabled={submitting || !draft.totalPieces}>
          {submitting ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
          حفظ وتوليد القطع
        </Button>
      </div>
    </form>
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
  const selectedCategory = categories.find(category => String(category.id) === initial.categoryId);
  const PreviewIcon = categoryIcon(selectedCategory);
  const [draft, setDraft] = useState(initial);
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
          <h3>{isNew ? "إضافة كارت تعليمي" : "تعديل الكارت"}</h3>
          <p>الكارت الجيد يضيف معلومة، لا مجرد إجابة صحيحة.</p>
        </div>
      </div>
      <div className="studio-form-grid">
        <Field label="عنوان الكارت *" wide>
          <TextInput
            required
            value={draft.title}
            onChange={event => update("title", event.target.value)}
            placeholder="مثال: نحميا يسمع الخبر"
          />
        </Field>
        <Field label="نوع الكارت">
          <select
            className="studio-input"
            value={draft.cardType}
            onChange={event => update("cardType", event.target.value)}
          >
            {Object.entries(cardTypeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="الصعوبة">
          <select
            className="studio-input"
            value={draft.difficulty}
            onChange={event => update("difficulty", event.target.value)}
          >
            {Object.entries(difficultyLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="الفئة *" hint="كل كارت ينتمي لفئة واحدة فقط.">
          <select
            className="studio-input"
            required
            value={draft.categoryId}
            onChange={event => update("categoryId", event.target.value)}
          >
            <option value="">اختر الفئة</option>
            {categories.map(category => (
              <option key={category.id} value={category.id}>
                {category.nameAr} — {category.nameEn}
              </option>
            ))}
          </select>
        </Field>
        <Field label="المرحلة المرتبطة">
          <select
            className="studio-input"
            value={draft.stageId}
            onChange={event => update("stageId", event.target.value)}
          >
            <option value="">كارت عام للقصة</option>
            {stages.map(stage => (
              <option key={stage.id} value={stage.id}>
                المرحلة {stage.stageNumber} — {stage.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="قطعة الصورة (اختياري)" hint="اتركها فارغة لكشف القطعة التالية تلقائيًا.">
          <TextInput
            type="number"
            min="1"
            value={draft.puzzlePieceId}
            onChange={event => update("puzzlePieceId", event.target.value)}
            placeholder="رقم القطعة"
          />
        </Field>
        {selectedCategory && (
          <div className="card-preview" style={categoryStyle(selectedCategory.color)}>
            <span className="card-category-badge">
              <PreviewIcon size={14} aria-hidden="true" />
              {selectedCategory.nameAr}
            </span>
            <strong>{draft.title || "عنوان الكارت"}</strong>
            <p>{draft.body || "محتوى الكارت سيظهر هنا."}</p>
          </div>
        )}
        <Field label="محتوى الكارت *" wide>
          <TextArea
            required
            rows={5}
            value={draft.body}
            onChange={event => update("body", event.target.value)}
            placeholder="المعلومة التي سيقرأها اللاعب ويحاول ربطها بالمرحلة…"
          />
        </Field>
        <Field label="شرح إضافي" wide>
          <TextArea
            rows={3}
            value={draft.detail}
            onChange={event => update("detail", event.target.value)}
            placeholder="تفصيل يظهر عند المراجعة أو في القصة النهائية"
          />
        </Field>
        <Field label="الشرح التعليمي" wide>
          <TextArea
            rows={3}
            value={draft.educationalExplanation}
            onChange={event =>
              update("educationalExplanation", event.target.value)
            }
            placeholder="لماذا هذه المعلومة مهمة؟"
          />
        </Field>
        <Field label="مرجع كتابي">
          <TextInput
            value={draft.biblicalReference}
            onChange={event => update("biblicalReference", event.target.value)}
            placeholder="نحميا 1: 3"
          />
        </Field>
        <Field label="السؤال المرتبط">
          <TextInput
            value={draft.question}
            onChange={event => update("question", event.target.value)}
            placeholder="سؤال للمراجعة النهائية"
          />
        </Field>
        <Field label="الإجابة">
          <TextInput
            value={draft.answer}
            onChange={event => update("answer", event.target.value)}
            placeholder="الإجابة النموذجية"
          />
        </Field>
        <label className="studio-check">
          <input
            type="checkbox"
            checked={draft.isDistractor}
            onChange={event => update("isDistractor", event.target.checked)}
          />
          <span>
            <Check size={13} /> كارت مشتت
          </span>
        </label>
        <label className="studio-check">
          <input
            type="checkbox"
            checked={draft.active}
            onChange={event => update("active", event.target.checked)}
          />
          <span>
            <Check size={13} /> متاح للاستخدام
          </span>
        </label>
      </div>
      <div className="studio-form-actions">
        <Button type="submit" className="button-gold" disabled={submitting}>
          {submitting ? (
            <Loader2 className="animate-spin" size={16} />
          ) : (
            <Save size={16} />
          )}
          {isNew ? "إضافة الكارت" : "حفظ الكارت"}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          إلغاء
        </Button>
      </div>
    </form>
  );
}

function Modal({
  children,
  onClose,
}: {
  children: React.ReactNode;
  onClose: () => void;
}) {
  return (
    <div
      className="studio-modal-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="studio-modal">
        <button
          className="studio-modal__close"
          type="button"
          onClick={onClose}
          aria-label="إغلاق"
        >
          <X size={18} />
        </button>
        {children}
      </div>
    </div>
  );
}

export default function ContentStudio() {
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
  const puzzleQuery = trpc.content.getPuzzleConfig.useQuery(
    { storyId: selectedId!, stageId: editingStageId! },
    {
      enabled: canManageContent && Boolean(selectedId) && Boolean(editingStageId),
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
      toast.success("تم إنشاء القصة");
      setModal(null);
      setSelectedId(id);
      await refresh();
    },
    onError: error => toast.error(error.message),
  });
  const updateStoryMutation = trpc.content.updateStory.useMutation({
    onSuccess: async () => {
      toast.success("تم حفظ بيانات القصة");
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(error.message),
  });
  const archiveStoryMutation = trpc.content.archiveStory.useMutation({
    onSuccess: async () => {
      toast.success("تمت أرشفة القصة");
      await refresh();
    },
    onError: error => toast.error(error.message),
  });
  const createStageMutation = trpc.content.createStage.useMutation({
    onSuccess: async () => {
      toast.success("تمت إضافة المرحلة");
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(error.message),
  });
  const uploadImageMutation = trpc.content.uploadImage.useMutation();
  const uploadImage = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    const chunkSize = 0x8000;
    for (let index = 0; index < bytes.length; index += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    const result = await uploadImageMutation.mutateAsync({
      fileName: file.name,
      contentType: file.type as "image/jpeg" | "image/png" | "image/webp" | "image/gif",
      dataBase64: btoa(binary),
    });
    return result.url;
  };
  const updateStageMutation = trpc.content.updateStage.useMutation({
    onSuccess: async () => {
      toast.success("تم حفظ المرحلة");
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(error.message),
  });
  const savePuzzleMutation = trpc.content.savePuzzleConfig.useMutation({
    onSuccess: async result => {
      toast.success(`تم حفظ إعداد Puzzle وتوليد ${result.pieceCount} قطعة`);
      if (selectedId && editingStageId) {
        await utils.content.getPuzzleConfig.invalidate({
          storyId: selectedId,
          stageId: editingStageId,
        });
        await utils.content.getStory.invalidate({ id: selectedId });
        await utils.content.validateStory.invalidate({ id: selectedId, target: "published" });
      }
    },
    onError: error => toast.error(error.message),
  });
  const deleteStageMutation = trpc.content.deleteStage.useMutation({
    onSuccess: refresh,
    onError: error => toast.error(error.message),
  });
  const createCardMutation = trpc.content.createCard.useMutation({
    onSuccess: async () => {
      toast.success("تمت إضافة الكارت");
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(error.message),
  });
  const updateCardMutation = trpc.content.updateCard.useMutation({
    onSuccess: async () => {
      toast.success("تم حفظ الكارت");
      setModal(null);
      await refresh();
    },
    onError: error => toast.error(error.message),
  });
  const deleteCardMutation = trpc.content.deleteCard.useMutation({
    onSuccess: refresh,
    onError: error => toast.error(error.message),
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
            storyLanguage: story.storyLanguage,
            coverImageUrl: story.coverImageUrl || "",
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
            imageUrl: stageForEdit.imageUrl || "",
            blurredImageUrl: stageForEdit.blurredImageUrl || "",
          }
        : emptyStage,
    [stageForEdit]
  );
  const puzzleInitial = useMemo<PuzzleDraft>(
    () => ({
      rows: String(puzzleQuery.data?.config?.rows ?? 3),
      columns: String(puzzleQuery.data?.config?.columns ?? 3),
      totalPieces: String(puzzleQuery.data?.config?.totalPieces ?? 9),
    }),
    [puzzleQuery.data]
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
    onError: error => toast.error(error.message),
  });

  if (auth.loading || foundation.isLoading)
    return (
      <div className="loading-screen">
        <div className="loading-spinner" />
        <span>نفتح استوديو المحتوى…</span>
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
        <span>هذه المساحة متاحة لمسؤولي المحتوى فقط.</span>
        <Link href="/workspace">
          <Button variant="outline">العودة للمساحة الرئيسية</Button>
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
      toast.error("الحد الأقصى يجب أن يكون أكبر من أو يساوي العدد المطلوب.");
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
        toast.success("تم حفظ حدود الفئات للمرحلة");
      }
      setModal(null);
      await refresh();
    } catch {
      // The mutations already surfaced their own error toast.
    }
  };
  const submitPuzzle = (draft: PuzzleDraft) => {
    if (!selectedId || !editingStageId) return;
    savePuzzleMutation.mutate({
      storyId: selectedId,
      stageId: editingStageId,
      rows: Number(draft.rows),
      columns: Number(draft.columns),
      totalPieces: Number(draft.totalPieces),
    });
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
      toast.error("اختر فئة للكارت قبل الحفظ.");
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
          <span className="studio-breadcrumb">لوحة التحكم /</span>
          <strong>استوديو المحتوى</strong>
        </div>
        <div className="studio-topbar__actions">
          <ThemeControls />
          <div className="studio-user">
            <span>{(auth.user?.name || "A").slice(0, 1).toUpperCase()}</span>
            <small>{auth.user?.name || "مسؤول المحتوى"}</small>
          </div>
          <button
            className="studio-logout"
            onClick={() => void auth.logout()}
            aria-label="تسجيل الخروج"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>
      <div className="studio-layout">
        <aside className="studio-sidebar">
          <div className="studio-sidebar__intro">
            <span className="studio-kicker">CONTENT WORKSHOP</span>
            <h1>
              ابنِ القصة
              <br />
              <em>قطعةً قطعة.</em>
            </h1>
            <p>كل قرار هنا سيظهر لاحقًا في رحلة اللاعب.</p>
          </div>
          <div className="studio-sidebar__section">
            <div className="studio-sidebar__label">المحتوى</div>
            <button className="studio-side-item studio-side-item--active">
              <BookOpenCheck size={17} />
              <span>القصص والمراحل</span>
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
              <span>مكتبة الكروت</span>
              <small>
                {storiesQuery.data?.reduce(
                  (sum, item) => sum + item.cardCount,
                  0
                ) ?? 0}
              </small>
            </button>
          </div>
          <div className="studio-sidebar__section">
            <div className="studio-sidebar__label">سير الاعتماد</div>
            <div className="studio-workflow">
              <span className="studio-workflow__active">مسودة</span>
              <i />
              <span>مراجعة</span>
              <i />
              <span>اعتماد</span>
              <i />
              <span>نشر</span>
            </div>
          </div>
          <div className="studio-sidebar__footer">
            <span>
              <Sparkles size={13} /> المرحلة الثانية
            </span>
            <Link href="/workspace">
              <ArrowRight size={14} /> العودة للأساس
            </Link>
          </div>
        </aside>
        <main className="studio-main">
          <div className="studio-page-heading">
            <div>
              <span className="studio-kicker">STORY BUILDER / 02</span>
              <h2>القصص والمراحل</h2>
              <p>أنشئ المحتوى الذي سيحوّل المعلومة إلى رحلة لا تُنسى.</p>
            </div>
            <Button
              className="button-gold"
              onClick={() => {
                setSelectedId(null);
                setModal("story");
              }}
            >
              <Plus size={17} /> قصة جديدة
            </Button>
          </div>
          <div className="studio-content-grid">
            <section className="studio-library">
              <div className="studio-library__header">
                <div>
                  <span className="studio-kicker">LIBRARY</span>
                  <h3>قصصك</h3>
                </div>
                <span className="studio-count">
                  {storiesQuery.data?.length ?? 0} قصة
                </span>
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
                          {item.category || "بدون تصنيف"} · {item.stageCount}{" "}
                          مراحل · {item.cardCount} كروت
                        </small>
                      </span>
                      <StatusBadge status={item.status} />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="studio-empty">
                  <BookOpenCheck size={28} />
                  <strong>لم تُنشئ قصة بعد</strong>
                  <span>ابدأ برحلة صغيرة، ثم أضف مراحلها وكروتها.</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setModal("story")}
                  >
                    <CirclePlus size={15} /> إنشاء أول قصة
                  </Button>
                </div>
              )}
            </section>
            <section className="studio-editor">
              {storyQuery.isLoading ? (
                <div className="studio-empty studio-empty--large">
                  <Loader2 className="animate-spin" size={24} />
                  <span>نحمّل تفاصيل الرحلة…</span>
                </div>
              ) : !story ? (
                <div className="studio-empty studio-empty--large">
                  <BookOpenCheck size={38} />
                  <strong>اختر قصة من المكتبة</strong>
                  <span>أو ابدأ قصة جديدة لتفتح مساحة البناء.</span>
                  <Button
                    className="button-gold"
                    onClick={() => setModal("story")}
                  >
                    <Plus size={16} /> قصة جديدة
                  </Button>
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
                        <span>الإصدار {story.version}</span>
                        <span>
                          آخر تعديل{" "}
                          {new Date(story.updatedAt).toLocaleDateString(
                            "ar-EG"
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
                        <Pencil size={14} /> تعديل القصة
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
                              ? "إرسال للمراجعة"
                              : "اعتماد"}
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
                          <Check size={14} /> نشر الرحلة
                        </Button>
                      )}
                      {story.status !== "archived" &&
                        foundation.data?.permissions.canManageUsers && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="studio-danger-button"
                            onClick={() => {
                              if (window.confirm("هل تريد أرشفة هذه القصة؟"))
                                archiveStoryMutation.mutate({ id: story.id });
                            }}
                          >
                            <Trash2 size={14} /> أرشفة
                          </Button>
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
                      بيانات القصة
                    </button>
                    <button
                      className={
                        tab === "stages"
                          ? "studio-tab studio-tab--active"
                          : "studio-tab"
                      }
                      onClick={() => setTab("stages")}
                    >
                      المراحل <b>{selected.stages.length}</b>
                    </button>
                    <button
                      className={
                        tab === "cards"
                          ? "studio-tab studio-tab--active"
                          : "studio-tab"
                      }
                      onClick={() => setTab("cards")}
                    >
                      الكروت <b>{selected.cards.length}</b>
                    </button>
                  </div>
                  {tab === "overview" && (
                    <div className="studio-overview">
                      <div className="studio-story-hero">
                        <div className="studio-story-hero__visual">
                          <BookOpenCheck size={36} />
                          <span>
                            {story.coverImageUrl
                              ? "صورة الغلاف مضافة"
                              : "صورة الغلاف لم تُضف بعد"}
                          </span>
                        </div>
                        <div>
                          <span className="studio-kicker">
                            ABOUT THIS JOURNEY
                          </span>
                          <h4>
                            {story.subtitle ||
                              "أضف عنوانًا فرعيًا يمنح الرحلة نغمتها الخاصة."}
                          </h4>
                          <p>
                            {story.description ||
                              "لم تُكتب نبذة القصة بعد. استخدم تعديل القصة لإضافة السياق والهدف التعليمي."}
                          </p>
                        </div>
                      </div>
                      <div className="studio-overview-grid">
                        <div>
                          <span>الهدف التعليمي</span>
                          <strong>
                            {story.educationalObjective || "لم يُحدد بعد"}
                          </strong>
                        </div>
                        <div>
                          <span>اللغة</span>
                          <strong>
                            {story.storyLanguage === "ar"
                              ? "العربية"
                              : "English"}
                          </strong>
                        </div>
                        <div>
                          <span>الجاهزية</span>
                          <strong>
                            {publishValidation.isLoading
                              ? "جارٍ التحقق…"
                              : publishValidation.data?.valid
                                ? "جاهزة للنشر"
                                : `${publishValidation.data?.issues.length ?? 0} ملاحظات قبل النشر`}
                          </strong>
                        </div>
                      </div>
                      {publishValidation.data && !publishValidation.data.valid && (
                        <div className="studio-empty studio-empty--inline" style={{ marginTop: 16, padding: 18, alignItems: "start", justifyItems: "start", textAlign: "start" }}>
                          <strong>متطلبات النشر</strong>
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
                          <span className="studio-kicker">STORY STAGES</span>
                          <h4>محطات الرحلة</h4>
                        </div>
                        <Button
                          size="sm"
                          className="button-gold"
                          onClick={() => {
                            setEditingStageId(null);
                            setModal("stage");
                          }}
                        >
                          <Plus size={15} /> إضافة مرحلة
                        </Button>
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
                                    "أضف وصفًا أو تلميحًا لهذه المرحلة."}
                                </p>
                                <div>
                                  <span>
                                    {stage.imageUrl
                                      ? "صورة أصلية"
                                      : "بدون صورة"}
                                  </span>
                                  <span>
                                    {
                                      (selected.categoryLimits ?? []).filter(
                                        limit => limit.stageId === stage.id
                                      ).length
                                    }{" "}
                                    فئات مهيّأة
                                  </span>
                                  <span>
                                    {
                                      selected.cards.filter(
                                        card => card.stageId === stage.id
                                      ).length
                                    }{" "}
                                    كروت مرتبطة
                                  </span>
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
                                          {category?.nameAr ?? limit.categoryId}{" "}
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
                                  aria-label="تعديل"
                                >
                                  <Pencil size={15} />
                                </button>
                                <button
                                  className="studio-danger-button"
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        "حذف هذه المرحلة؟ الكروت المرتبطة ستصبح عامة."
                                      )
                                    )
                                      deleteStageMutation.mutate({
                                        storyId: story.id,
                                        id: stage.id,
                                      });
                                  }}
                                  aria-label="حذف"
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
                          <strong>هذه القصة بلا مراحل</strong>
                          <span>أضف أول محطة لتبدأ رحلة اللاعب.</span>
                          <Button
                            size="sm"
                            className="button-gold"
                            onClick={() => setModal("stage")}
                          >
                            <Plus size={15} /> إضافة المرحلة الأولى
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                  {tab === "cards" && (
                    <div className="studio-tab-panel">
                      <div className="studio-panel-heading">
                        <div>
                          <span className="studio-kicker">LEARNING CARDS</span>
                          <h4>الكروت التعليمية</h4>
                        </div>
                        <Button
                          size="sm"
                          className="button-gold"
                          onClick={() => {
                            setEditingCardId(null);
                            setModal("card");
                          }}
                        >
                          <Plus size={15} /> إضافة كارت
                        </Button>
                      </div>
                      <div className="category-filter-bar" role="group" aria-label="تصفية الكروت حسب الفئة">
                        <button
                          type="button"
                          className={cardFilter === "all" ? "category-filter category-filter--active" : "category-filter"}
                          onClick={() => setCardFilter("all")}
                        >
                          كل الكروت <span>{selected?.cards.length ?? 0}</span>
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
                              {category.nameAr} <span>{categoryCounts.get(category.id) ?? 0}</span>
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
                                    {cardCategory?.nameAr ?? "بدون فئة"}
                                  </span>
                                  {card.isDistractor && (
                                    <Badge variant="destructive">مشتت</Badge>
                                  )}
                                </div>
                                {card.body !== card.title && <p>{card.body}</p>}
                                <small>
                                  {cardTypeLabels[card.cardType]} ·{" "}
                                  {difficultyLabels[card.difficulty]} ·{" "}
                                  {card.stageId
                                    ? selected.stages.find(
                                        stage => stage.id === card.stageId
                                      )?.title || "مرحلة"
                                    : "كارت عام"}
                                </small>
                              </div>
                              <div className="studio-row-actions">
                                <button
                                  onClick={() => {
                                    setEditingCardId(card.id);
                                    setModal("card");
                                  }}
                                  aria-label="تعديل"
                                >
                                  <Pencil size={15} />
                                </button>
                                <button
                                  className="studio-danger-button"
                                  onClick={() => {
                                    if (window.confirm("حذف هذا الكارت؟"))
                                      deleteCardMutation.mutate({
                                        storyId: story.id,
                                        id: card.id,
                                      });
                                  }}
                                  aria-label="حذف"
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
                          <strong>لا توجد كروت في هذه الفئة</strong>
                          <span>
                            الكروت هي أدوات الاكتشاف الأساسية في اللعبة.
                          </span>
                          <Button
                            size="sm"
                            className="button-gold"
                            onClick={() => setModal("card")}
                          >
                            <Plus size={15} /> إضافة أول كارت
                          </Button>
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
              <h3>{story ? "تعديل بيانات القصة" : "إنشاء قصة جديدة"}</h3>
              <p>
                {story
                  ? "حدّث هوية الرحلة وهدفها التعليمي."
                  : "ابدأ بالعنوان، ثم أضف المراحل والكروت لاحقًا."}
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
        <Modal onClose={() => setModal(null)}>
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
              initial={puzzleInitial}
              pieceCount={puzzleQuery.data?.pieces.length ?? 0}
              onSubmit={submitPuzzle}
              submitting={savePuzzleMutation.isPending || puzzleQuery.isLoading}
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
