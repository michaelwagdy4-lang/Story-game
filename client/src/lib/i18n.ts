// Arabic/English UI dictionary and direction helpers.
//
// The app is Arabic-first, so `ar` is the source dictionary and every other
// language must provide the same keys (TypeScript enforces that). Direction is
// derived from the language, never stored separately, so `dir` and the strings
// can never disagree — that mismatch was the cause of the mirrored/misplaced
// navigation after a language switch.

import { setUiLanguage } from "./uiText";

export type Language = "ar" | "en";
export type Direction = "rtl" | "ltr";

export const LANGUAGE_STORAGE_KEY = "storyquest-language";
/** Legacy key from when only the layout direction was stored. */
const LEGACY_DIRECTION_KEY = "storyquest-direction";

const ar = {
  "brand.tag": "مساحة الإدارة والتجهيز",
  "nav.aria": "التنقل الرئيسي",
  "nav.yourSpace": "مساحتك",
  "nav.overview": "نظرة عامة",
  "nav.journey": "إدارة الرحلة",
  "nav.stories": "القصص والمراحل",
  "nav.cards": "مكتبة الكروت",
  "nav.rooms": "غرف اللعب",
  "nav.system": "النظام",
  "nav.roles": "الأدوار والصلاحيات",
  "nav.users": "المستخدمون",
  "nav.audit": "سجل النشاط",
  "nav.superAdminOnly": "للمشرف العام",
  "nav.adminsOnly": "للمسؤولين",
  "nav.open": "مفتوحة",
  "menu.open": "فتح القائمة",
  "menu.close": "إغلاق القائمة",
  "action.logout": "تسجيل الخروج",
  "action.retry": "إعادة المحاولة",
  "action.backHome": "العودة للرئيسية",
  "workspace.breadcrumb": "إليورا / لوحة الإدارة",
  "workspace.welcome": "أهلًا بك في مركز إليورا",
  "workspace.loading": "نجهّز مساحة الرحلة…",
  "workspace.error": "تعذر تحميل مساحة العمل. جرّب تحديث الصفحة.",
  "system.ready": "النظام جاهز",
  "user.fallback": "مستخدم إليورا",
  "lang.switchToEnglish": "التبديل إلى الإنجليزية",
  "lang.switchToArabic": "التبديل إلى العربية",
  "theme.toDark": "استخدم الوضع الداكن",
  "theme.toLight": "استخدم الوضع الفاتح",
  "login.title": "الدخول إلى إليورا",
  "login.subtitle": "سجّل الدخول أو أنشئ حسابًا لتبدأ الرحلة.",
  "login.kickerSignIn": "لوحة الإدارة",
  "login.kickerSignUp": "حساب جديد",
  "login.headingSignIn": "دخول المشرفين والقادة",
  "login.headingSignUp": "إنشاء حساب جديد",
  "login.emailExists":
    "هذا البريد مسجّل بالفعل. سجّل الدخول بالحساب نفسه أو أعد تعيين كلمة المرور.",
  "login.emailInvalid": "عنوان البريد الإلكتروني غير صالح. تحقّق منه وأعد المحاولة.",
  "login.name": "الاسم المعروض",
  "login.namePlaceholder": "اسمك",
  "login.email": "البريد الإلكتروني",
  "login.password": "كلمة المرور",
  "login.signIn": "تسجيل الدخول",
  "login.signUp": "إنشاء حساب",
  "login.requestSupervisor": "أريد أن أصبح مشرفًا (قائد لعبة)",
  "login.requestSupervisorHint": "يصل طلبك إلى المسؤول ليوافق عليه ويحدد دورك، أو يرفضه.",
  "login.supervisorPending":
    "وصل طلبك لتصبح مشرفًا إلى المسؤول. إذا لم تصلك رسالة التأكيد، فستتمكن من الدخول بعد أن يوافق على طلبك.",
  "login.toSignUp": "ليس لديك حساب؟ أنشئ حسابًا",
  "login.toSignIn": "لديك حساب؟ سجّل الدخول",
  "login.signingIn": "جارٍ الدخول…",
  "login.creating": "جارٍ إنشاء الحساب…",
  "login.resend": "إعادة إرسال رسالة التأكيد",
  "login.resending": "جارٍ الإرسال…",
  "login.confirmRequired":
    "تم إنشاء الحساب. أكّد بريدك الإلكتروني من الرسالة، ثم سجّل الدخول.",
  "login.resendSent":
    "تم إرسال رسالة تأكيد جديدة. افحص صندوق الوارد والبريد غير الهام.",
  "login.emailNotConfirmed":
    "بريدك الإلكتروني لم يُؤكَّد بعد. افتح رسالة التأكيد ثم أعد المحاولة.",
  "login.invalidCredentials": "البريد الإلكتروني أو كلمة المرور غير صحيحة.",
  "login.rateLimited": "محاولات كثيرة. انتظر قليلًا ثم أعد المحاولة.",
  "login.network": "تعذّر الاتصال بالخادم. تحقّق من الشبكة وأعد المحاولة.",
  "login.notConfigured": "لم يتم إعداد المصادقة على هذا النشر.",
  "login.genericError": "تعذّر إكمال الدخول.",
  "login.enterEmail": "أدخل بريدك الإلكتروني أولًا.",
} as const;

export type TranslationKey = keyof typeof ar;

const en: Record<TranslationKey, string> = {
  "brand.tag": "Admin & setup workspace",
  "nav.aria": "Main navigation",
  "nav.yourSpace": "Your space",
  "nav.overview": "Overview",
  "nav.journey": "Journey management",
  "nav.stories": "Stories & stages",
  "nav.cards": "Card library",
  "nav.rooms": "Game rooms",
  "nav.system": "System",
  "nav.roles": "Roles & permissions",
  "nav.users": "Users",
  "nav.audit": "Activity log",
  "nav.superAdminOnly": "Super admin",
  "nav.adminsOnly": "Admins only",
  "nav.open": "Open",
  "menu.open": "Open menu",
  "menu.close": "Close menu",
  "action.logout": "Sign out",
  "action.retry": "Try again",
  "action.backHome": "Back to home",
  "workspace.breadcrumb": "ELIORA / Admin panel",
  "workspace.welcome": "Welcome to the ELIORA control center",
  "workspace.loading": "Preparing your journey workspace…",
  "workspace.error": "The workspace could not be loaded. Try refreshing the page.",
  "system.ready": "System ready",
  "user.fallback": "ELIORA user",
  "lang.switchToEnglish": "Switch to English",
  "lang.switchToArabic": "Switch to Arabic",
  "theme.toDark": "Use dark theme",
  "theme.toLight": "Use light theme",
  "login.title": "Sign in to ELIORA",
  "login.subtitle": "Sign in or create an account to start the journey.",
  "login.kickerSignIn": "Admin panel",
  "login.kickerSignUp": "New account",
  "login.headingSignIn": "Admin & leader sign-in",
  "login.headingSignUp": "Create a new account",
  "login.emailExists":
    "This email is already registered. Sign in with that account or reset the password.",
  "login.emailInvalid":
    "That email address is not valid. Check it and try again.",
  "login.name": "Display name",
  "login.namePlaceholder": "Your name",
  "login.email": "Email",
  "login.password": "Password",
  "login.signIn": "Sign in",
  "login.signUp": "Create account",
  "login.requestSupervisor": "I want to become a supervisor (game host)",
  "login.requestSupervisorHint": "Your request goes to the administrator, who approves it and sets your role, or declines it.",
  "login.supervisorPending":
    "Your request to become a supervisor has reached the administrator. If the confirmation mail does not arrive, you can sign in once they approve it.",
  "login.toSignUp": "No account yet? Create one",
  "login.toSignIn": "Already have an account? Sign in",
  "login.signingIn": "Signing in…",
  "login.creating": "Creating the account…",
  "login.resend": "Resend confirmation email",
  "login.resending": "Sending…",
  "login.confirmRequired":
    "Account created. Confirm your email address from the message, then sign in.",
  "login.resendSent":
    "A new confirmation email was sent. Check your inbox and spam folder.",
  "login.emailNotConfirmed":
    "Your email is not confirmed yet. Open the confirmation message and try again.",
  "login.invalidCredentials": "The email address or password is incorrect.",
  "login.rateLimited": "Too many attempts. Wait a moment and try again.",
  "login.network": "The server could not be reached. Check your network and retry.",
  "login.notConfigured": "Authentication is not configured on this deployment.",
  "login.genericError": "Sign-in could not be completed.",
  "login.enterEmail": "Enter your email address first.",
};

const dictionaries: Record<Language, Record<TranslationKey, string>> = { ar, en };

export function directionFor(language: Language): Direction {
  return language === "ar" ? "rtl" : "ltr";
}

export function translate(language: Language, key: TranslationKey): string {
  return dictionaries[language][key] ?? dictionaries.ar[key] ?? key;
}

/** Stored language, falling back to the legacy direction-only preference. */
export function readStoredLanguage(): Language {
  if (typeof window === "undefined") return "ar";
  const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
  if (stored === "ar" || stored === "en") return stored;
  const legacy = window.localStorage.getItem(LEGACY_DIRECTION_KEY);
  if (legacy === "ltr") return "en";
  return "ar";
}

export function applyLanguage(language: Language): void {
  setUiLanguage(language);
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  html.lang = language;
  html.dir = directionFor(language);
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    window.localStorage.setItem(LEGACY_DIRECTION_KEY, html.dir);
  } catch {
    // Private mode / storage disabled: the language still applies for this page.
  }
}
