import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { LanguageProvider } from "./contexts/LanguageContext";
import { ThemeProvider } from "./contexts/ThemeContext";
import { Suspense } from "react";
import { lazyWithReload } from "./lib/chunkReload";
import { ElioraMark } from "./components/brand/ElioraLogo";
import { IntroSplash } from "./components/IntroSplash";
import { SeatResume } from "./components/game/SeatResume";
import Home from "./pages/Home";
import JoinRoom from "./pages/JoinRoom";
import GameBoard from "./pages/GameBoard";

// Admin-only screens load on demand, so players on phones never download the
// content studio and room tooling. A tab left open across a deploy reloads
// once to fetch the new build instead of failing (see lib/chunkReload).
const ContentStudio = lazyWithReload(() => import("./pages/ContentStudio"));
const RoomStudio = lazyWithReload(() => import("./pages/RoomStudio"));
const Login = lazyWithReload(() => import("./pages/Login"));
const AdminConsole = lazyWithReload(() => import("./pages/AdminConsole"));
const Account = lazyWithReload(() => import("./pages/Account"));

function ScreenLoader() {
  return (
    <div
      className="loading-screen eliora-night"
      role="status"
      aria-live="polite"
    >
      <ElioraMark size={56} className="eliora-pulse" />
    </div>
  );
}

function Router() {
  return (
    <Suspense fallback={<ScreenLoader />}>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/workspace" component={Home} />
        <Route path="/login" component={Login} />
        <Route path="/workspace/content" component={ContentStudio} />
        <Route path="/workspace/rooms" component={RoomStudio} />
        <Route path="/workspace/admin" component={AdminConsole} />
        <Route path="/workspace/account" component={Account} />
        <Route path="/join/:code" component={JoinRoom} />
        <Route path="/play/:code/:playerId" component={GameBoard} />
        <Route path="/404" component={NotFound} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <LanguageProvider>
        <ThemeProvider defaultTheme="dark" switchable>
          <TooltipProvider>
            <Toaster />
            <Router />
            <SeatResume />
            <IntroSplash />
          </TooltipProvider>
        </ThemeProvider>
      </LanguageProvider>
    </ErrorBoundary>
  );
}

export default App;
