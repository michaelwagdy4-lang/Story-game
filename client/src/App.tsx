import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { LanguageProvider } from "./contexts/LanguageContext";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";
import ContentStudio from "./pages/ContentStudio";
import RoomStudio from "./pages/RoomStudio";
import JoinRoom from "./pages/JoinRoom";
import GameBoard from "./pages/GameBoard";
import Login from "./pages/Login";

function Router() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/workspace" component={Home} />
      <Route path="/login" component={Login} />
      <Route path="/workspace/content" component={ContentStudio} />
      <Route path="/workspace/rooms" component={RoomStudio} />
      <Route path="/join/:code" component={JoinRoom} />
      <Route path="/play/:code/:playerId" component={GameBoard} />
      <Route path="/404" component={NotFound} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <LanguageProvider>
        <ThemeProvider defaultTheme="light" switchable>
          <TooltipProvider>
            <Toaster />
            <Router />
          </TooltipProvider>
        </ThemeProvider>
      </LanguageProvider>
    </ErrorBoundary>
  );
}

export default App;
