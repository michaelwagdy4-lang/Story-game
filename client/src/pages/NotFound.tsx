import { ElioraMark } from "@/components/brand/ElioraLogo";
import { useLanguage } from "@/contexts/LanguageContext";
import { tr } from "@/lib/uiText";
import { Home } from "lucide-react";
import { useEffect } from "react";
import { useLocation } from "wouter";

// Hosting answers this path with HTTP 404 while still serving the app.
const NOT_FOUND_PATH = "/404";

// Render for unknown routes and for items the server confirmed missing (e.g. `/page/:id`).
// The redirect is irreversible: never render while loading, on other errors, or before auth resolves.
export default function NotFound() {
  useLanguage();
  const [, setLocation] = useLocation();

  useEffect(() => {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex";
    document.head.appendChild(robots);

    // Full-page navigation: a client-side route change sends no request, so no 404 status.
    if (window.location.pathname.replace(/\/$/, "") !== NOT_FOUND_PATH) {
      window.location.replace(NOT_FOUND_PATH);
    }

    return () => robots.remove();
  }, []);

  return (
    <main className="eliora-error eliora-night">
      <div className="eliora-error__card">
        <ElioraMark size={64} />
        <span className="eliora-error__code" dir="ltr">404</span>
        <h1>{tr("هذا الطريق لا يقود إلى أي رحلة")}</h1>
        <p>{tr("ربما تغيّر الرابط أو انتهت الغرفة. ارجع للبداية أو ادخل برمز غرفة جديد.")}</p>
        <div className="eliora-error__actions">
          <button type="button" className="eliora-btn eliora-btn--primary" onClick={() => setLocation("/")}>
            <Home size={17} /> {tr("الصفحة الرئيسية")}
          </button>
        </div>
      </div>
    </main>
  );
}
