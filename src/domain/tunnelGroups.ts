import type { LineGeometry, Position, Tunnel } from "./types";

export const tunnelGroupId = (tunnel: Tunnel) => tunnel.groupId ?? tunnel.id;

export function tunnelGroup(tunnels: readonly Tunnel[], tunnel: Tunnel) {
  const id = tunnelGroupId(tunnel);
  const members = tunnels.filter(item => tunnelGroupId(item) === id);
  return { members, main: members.find(item => item.id === id) ?? members[0] ?? tunnel };
}

export function removeTunnel(tunnels: Tunnel[], id: string): Tunnel[] {
  const removed = tunnels.find(item => item.id === id);
  const remaining = tunnels.filter(item => item.id !== id);
  if (!removed || tunnelGroupId(removed) !== id) return remaining;

  const successor = remaining.find(item => tunnelGroupId(item) === id);
  if (!successor) return remaining;
  return remaining.map(item => {
    if (tunnelGroupId(item) !== id) return item;
    if (item.id === successor.id) return { ...item, groupId: undefined, name: removed.name };
    return { ...item, groupId: successor.id };
  });
}

const samePoint = (first: Position, second: Position) =>
  Math.abs(first[0] - second[0]) <= 1e-9 && Math.abs(first[1] - second[1]) <= 1e-9;

export function editTunnelGeometry(tunnels: Tunnel[], id: string, geometry: LineGeometry): Tunnel[] {
  const edited = tunnels.find(item => item.id === id);
  if (!edited) return tunnels;

  // Inserting and deleting vertices changes their indexes. Only link a single moved vertex.
  const previous = edited.geometry.coordinates;
  const changed = previous.length === geometry.coordinates.length
    ? previous.flatMap((point, index) => samePoint(point, geometry.coordinates[index]) ? [] : [index])
    : [];
  const movedIndex = changed.length === 1 ? changed[0] : undefined;
  return tunnels.map(item => {
    if (item.id === id) return { ...item, geometry };
    if (movedIndex === undefined || tunnelGroupId(item) !== tunnelGroupId(edited)) return item;
    if (!item.geometry.coordinates.some(point => samePoint(point, previous[movedIndex]))) return item;
    return {
      ...item,
      geometry: {
        type: "LineString",
        coordinates: item.geometry.coordinates.map(point =>
          samePoint(point, previous[movedIndex]) ? geometry.coordinates[movedIndex] : point),
      },
    };
  });
}
