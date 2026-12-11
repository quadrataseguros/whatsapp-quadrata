import { useState } from "react";
import { ArenaEmbed } from "../components/ArenaEmbed";
import { ProposalBox } from "../components/ProposalBox";
import { PipelinePage } from "./PipelinePage";

/** Dashboard: Arena no alto, caixa de PDF para lançar vendas e o funil embaixo. */
export function DashboardPage() {
  const [reloadKey, setReloadKey] = useState(0);
  return (
    <div className="h-full overflow-y-auto bg-slate-100">
      <div className="space-y-4 p-3 md:p-4">
        <ArenaEmbed />
        <ProposalBox onLaunched={() => setReloadKey((k) => k + 1)} />
      </div>
      <div className="h-[80vh] min-h-[540px] border-t border-slate-200">
        <PipelinePage reloadKey={reloadKey} />
      </div>
    </div>
  );
}
