import { Navigate, Route, Routes, useLocation } from "react-router";
import { useAuth } from "./lib/auth";
import { Layout } from "./components/Layout";
import { LoginPage } from "./pages/LoginPage";
import { InboxPage } from "./pages/InboxPage";
import { UsersPage } from "./pages/UsersPage";
import { AccountPage } from "./pages/AccountPage";
import { ConnectionsPage } from "./pages/ConnectionsPage";
import { QuickRepliesPage } from "./pages/QuickRepliesPage";
import { ContactsPage } from "./pages/ContactsPage";
import { DashboardPage } from "./pages/DashboardPage";
import { BotPage } from "./pages/BotPage";
import { StatsPage } from "./pages/StatsPage";
import { DigisacImportPage } from "./pages/DigisacImportPage";
import { OpenContactPage } from "./pages/OpenContactPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";

/** O funil virou o Dashboard: links e favoritos antigos (/funil?negocio=...) continuam funcionando. */
function FunnelRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/dashboard${search}`} replace />;
}

export function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return <div className="flex h-screen items-center justify-center text-slate-500">Carregando…</div>;
  }
  if (!user) {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<InboxPage />} />
        <Route path="conversas/:id" element={<InboxPage />} />
        <Route path="abrir/:contactId" element={<OpenContactPage />} />
        <Route path="atendentes" element={user.role === "ADMIN" ? <UsersPage /> : <Navigate to="/" replace />} />
        <Route path="conexoes" element={user.role === "ADMIN" ? <ConnectionsPage /> : <Navigate to="/" replace />} />
        <Route path="robo" element={user.role === "ADMIN" ? <BotPage /> : <Navigate to="/" replace />} />
        <Route path="estatisticas" element={user.role === "ADMIN" ? <StatsPage /> : <Navigate to="/" replace />} />
        <Route path="importar-digisac" element={user.role === "ADMIN" ? <DigisacImportPage /> : <Navigate to="/" replace />} />
        <Route path="integracoes" element={user.role === "ADMIN" ? <IntegrationsPage /> : <Navigate to="/" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="funil" element={<FunnelRedirect />} />
        <Route path="contatos" element={<ContactsPage />} />
        <Route path="respostas-rapidas" element={<QuickRepliesPage />} />
        <Route path="minha-conta" element={<AccountPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
