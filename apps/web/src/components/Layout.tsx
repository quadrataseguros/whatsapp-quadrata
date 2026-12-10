import { NavLink, Outlet, useLocation } from "react-router";
import { ROLE_LABELS } from "@wq/shared";
import { useAuth } from "../lib/auth";
import { useNotifications } from "../lib/notifications";

export function Layout() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const notify = useNotifications();
  const fullBleed = ["/", "/conversas", "/funil", "/contatos"].some((p) => (p === "/" ? pathname === "/" : pathname.startsWith(p)));
  const link = ({ isActive }: { isActive: boolean }) =>
    `block rounded-md px-3 py-2 text-sm ${isActive ? "bg-emerald-700 text-white" : "text-emerald-50 hover:bg-emerald-700/60"}`;

  return (
    <div className="flex h-screen">
      <aside className="flex w-56 flex-col bg-emerald-800 p-4">
        <div className="mb-6 text-lg font-semibold text-white">Quadrata Atendimento</div>
        <nav className="space-y-1">
          <NavLink to="/" className={({ isActive }) => link({ isActive: isActive && (pathname === "/" || pathname.startsWith("/conversas")) })}>
            Conversas
          </NavLink>
          <NavLink to="/funil" className={link}>
            Funil
          </NavLink>
          <NavLink to="/contatos" className={link}>
            Contatos
          </NavLink>
          {user?.role === "ADMIN" && (
            <>
              <NavLink to="/estatisticas" className={(a) => `${link(a)} flex items-center justify-between`}>
                Estatísticas
                {notify.agedTickets > 0 && (
                  <span
                    title={`${notify.agedTickets} chamado(s) parado(s)`}
                    className="rounded-full bg-red-600 px-1.5 text-xs font-semibold leading-5 text-white"
                  >
                    {notify.agedTickets}
                  </span>
                )}
              </NavLink>
              <NavLink to="/conexoes" className={link}>
                Conexões
              </NavLink>
              <NavLink to="/atendentes" className={link}>
                Atendentes
              </NavLink>
              <NavLink to="/robo" className={link}>
                Robô e horários
              </NavLink>
            </>
          )}
          <NavLink to="/respostas-rapidas" className={link}>
            Respostas rápidas
          </NavLink>
          <NavLink to="/minha-conta" className={link}>
            Minha conta
          </NavLink>
        </nav>
        <div className="mt-auto space-y-1 pb-3 text-xs text-emerald-100">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={notify.sound} onChange={(e) => notify.setSound(e.target.checked)} />
            Som de nova mensagem
          </label>
          {notify.permission === "default" && (
            <button onClick={() => void notify.enableBrowserNotifications()} className="underline hover:text-white">
              Ativar avisos do navegador
            </button>
          )}
          {notify.permission === "denied" && <div className="text-emerald-200/80">Avisos bloqueados no navegador</div>}
        </div>
        <div className="border-t border-emerald-700 pt-4 text-sm text-emerald-100">
          <div className="font-medium text-white">{user?.name}</div>
          <div className="text-xs">{user && ROLE_LABELS[user.role]}</div>
          <button onClick={() => void logout()} className="mt-2 text-xs underline hover:text-white">
            Sair
          </button>
        </div>
      </aside>
      <main className={`flex-1 ${fullBleed ? "overflow-hidden" : "overflow-y-auto p-8"}`}>
        <Outlet />
      </main>
    </div>
  );
}
