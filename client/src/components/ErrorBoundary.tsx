import { ElioraMark } from "@/components/brand/ElioraLogo";
import { uiLanguage } from "@/lib/uiText";
import { Home, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string;
}

const COPY = {
  ar: {
    title: "حدث خطأ غير متوقع",
    body: "توقّفت هذه الشاشة عن العمل. تقدّمك في اللعبة محفوظ على الخادم — أعد التحميل لتكمل من حيث توقفت.",
    reload: "إعادة التحميل",
    home: "الصفحة الرئيسية",
    details: "تفاصيل تقنية للدعم",
  },
  en: {
    title: "Something went wrong",
    body: "This screen stopped working. Your game progress is saved on the server — reload to continue where you left off.",
    reload: "Reload",
    home: "Home",
    details: "Technical details for support",
  },
} as const;

/**
 * Last line of defence for render errors.
 *
 * Players see a calm, bilingual ELIORA screen instead of a raw stack trace; the
 * error and the React component stack are still logged to the console and kept
 * behind a "technical details" disclosure so a report can name the component
 * (production React errors such as #310 are minified and otherwise anonymous).
 */
class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const componentStack = info.componentStack ?? "";
    this.setState({ componentStack });
    console.error("[ELIORA] render error", error, componentStack);
  }

  render() {
    const { error, componentStack } = this.state;
    if (!error) return this.props.children;
    const copy = COPY[uiLanguage()];
    const firstComponent = /\bat (\w+)/.exec(componentStack)?.[1];
    return (
      <main className="eliora-error" role="alert">
        <div className="eliora-error__card">
          <ElioraMark size={64} />
          <h1>{copy.title}</h1>
          <p>{copy.body}</p>
          <div className="eliora-error__actions">
            <button type="button" className="eliora-btn eliora-btn--primary" onClick={() => window.location.reload()}>
              <RotateCcw size={17} /> {copy.reload}
            </button>
            <button type="button" className="eliora-btn eliora-btn--ghost" onClick={() => window.location.assign("/")}>
              <Home size={17} /> {copy.home}
            </button>
          </div>
          <details className="eliora-error__details">
            <summary>{copy.details}</summary>
            <pre dir="ltr">
              {error.name}: {error.message}
              {firstComponent ? `\nComponent: ${firstComponent}` : ""}
              {componentStack ? `\n${componentStack.trim()}` : ""}
            </pre>
          </details>
        </div>
      </main>
    );
  }
}

export default ErrorBoundary;
