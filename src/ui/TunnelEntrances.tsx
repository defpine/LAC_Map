import type { ProjectIcon, Tunnel, TunnelEnd } from "../domain/types";
import { PopupBanner } from "./PopupBanner";

export const tunnelEnds = ["start", "end"] as const;
export const tunnelEndLabels = { start: "시작점 출입구", end: "끝점 출입구" };

export function TunnelEntranceDetails({ tunnels, icons, selectedEnd }: {
  tunnels: readonly Tunnel[];
  icons: readonly ProjectIcon[];
  selectedEnd?: { tunnelId: string; end: TunnelEnd };
}) {
  return <div className="tunnel-entrances">{tunnels.flatMap(tunnel =>
    tunnelEnds.map(end => {
      const entrance = tunnel.entrances?.[end];
      if (!entrance || (selectedEnd && (selectedEnd.tunnelId !== tunnel.id || selectedEnd.end !== end))) return null;
      return <section key={`${tunnel.id}-${end}`}>
        <h3>출입구</h3>
        {entrance.description && <p style={{ whiteSpace: "pre-wrap" }}>{entrance.description}</p>}
        <PopupBanner url={icons.find(icon => icon.id === entrance.photoRef)?.url} />
      </section>;
    }),
  )}</div>;
}
