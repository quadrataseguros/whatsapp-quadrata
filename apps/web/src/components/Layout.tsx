import { NavLink, Outlet, useLocation } from "react-router";
import { ROLE_LABELS } from "@wq/shared";
import { useAuth } from "../lib/auth";

export function Layout() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const fullBleed = pathname === "/" || pathname.startsWith("/conversas");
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
          {user?.role === "ADMIN" && (
            <>
              <NavLink to="/conexoes" className={link}>
                Conexões
              </NavLink>
              <NavLink to="/atendentes" className={link}>
                Atendentes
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
        <div className="mt-auto border-t border-emerald-700 pt-4 text-sm text-emerald-100">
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
