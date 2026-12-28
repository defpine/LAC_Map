import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { buildingColors, markerColors, roadStyles, terrainColors, tunnelStyle, zoneColors } from "../domain/theme";
import type { Building, MapMarker, MapProject, Road, Terrain, Tunnel, TunnelEnd, Zone } from "../domain/types";
import { polygonLabelPoint } from "../domain/polygonLabelPoint";
import { supportsBuildingUnits } from "../domain/buildingUnits";
import { tunnelGroup, tunnelGroupId } from "../domain/tunnelGroups";
import { isSystemCrimePlace } from "../domain/buildingVisibility";

export type SelectedFeature =
  | { kind: "terrain"; feature: Terrain }
  | { kind: "zone"; feature: Zone }
  | { kind: "road"; feature: Road }
  | { kind: "tunnel"; feature: Tunnel; entrance?: TunnelEnd }
  | { kind: "building"; feature: Building }
  | { kind: "marker"; feature: MapMarker };

export type Visibility = {
  terrain: Record<Terrain["type"], boolean>;
  zone: boolean;
  road: boolean;
  tunnel: boolean;
  name: boolean;
  postalCode: boolean;
  systemCrime: boolean;
  building: Record<Building["type"], boolean>;
  marker: Record<MapMarker["type"], boolean>;
};
export type DrawKind = "marker" | "building" | "terrain" | "zone" | "road" | "tunnel" | "entrance" | "unitArea";
export type DrawnGeometry =
  | { type: "Point"; coordinates: readonly [number, number] }
  | { type: "LineString"; coordinates: readonly (readonly [number, number])[] }
  | { type: "Polygon"; coordinates: readonly (readonly (readonly [number, number])[])[] };

type EditableLayer = L.Layer & { pm: { enable(options?: L.PM.EditModeOptions): void; disable(): void } };

const tunnelSnapOptions = { snappable: true, snapDistance: 18, snapVertex: true, snapSegment: false };

type Props = {
  project: MapProject;
  visible: Visibility;
  selection: SelectedFeature | null;
  focusTarget: SelectedFeature | null;
  onSelect: (selection: SelectedFeature | null) => void;
  drawKind: DrawKind | null;
  onDrawn: (kind: DrawKind, geometry: DrawnGeometry) => void;
  editorMode: boolean;
  onGeometryEdited: (kind: SelectedFeature["kind"], id: string, geometry: DrawnGeometry) => void;
  onEntranceMoved: (buildingId: string, unitId: string, entranceIndex: number, geometry: Extract<DrawnGeometry, { type: "Point" }>) => void;
  visibleEntranceUnit: { buildingId: string; unitId: string } | null;
};

const polygonPositions = (coordinates: readonly (readonly (readonly [number, number])[])[], width: number, height: number): L.LatLngExpression[][] =>
  coordinates.map((ring) => ring.map(([x, y]) => [y * height, x * width]));

const linePositions = (coordinates: readonly (readonly [number, number])[], width: number, height: number): L.LatLngExpression[] =>
  coordinates.map(([x, y]) => [y * height, x * width]);

const maxMapZoom = Math.log2(1.5 * 1.2 ** 5);

export function MapCanvas({ project, visible, selection, focusTarget, onSelect, drawKind, onDrawn, editorMode, onGeometryEdited, onEntranceMoved, visibleEntranceUnit }: Props) {
  const node = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const activeEditLayerRef = useRef<EditableLayer | null>(null);
  const drawKindRef = useRef<DrawKind | null>(drawKind);
  const tunnelsRef = useRef(project.tunnels);
  tunnelsRef.current = project.tunnels;
  const [zoom, setZoom] = useState(-8);
  // Postal labels are useful only after the map has enough room to avoid
  // overlapping every building. This is roughly four times past a full-map view.
  const postalCodeMinZoom = -1.5;
  const buildingNameMinZoom = -2.24;
  const regionNameMinZoom = -4;

  useEffect(() => {
    drawKindRef.current = drawKind;
  }, [drawKind]);

  useEffect(() => {
    if (selection) return;
    activeEditLayerRef.current?.pm.disable();
    activeEditLayerRef.current = null;
  }, [selection]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget) return;
    const { width, height } = project.image;
    const geometry = focusTarget.feature.geometry;
    if (geometry.type === "Point") {
      const [x, y] = geometry.coordinates;
      map.setView([y * height, x * width], Math.max(map.getZoom(), -0.5));
      return;
    }
    const positions = focusTarget.kind === "tunnel"
      ? tunnelGroup(tunnelsRef.current, focusTarget.feature).members.flatMap(item => linePositions(item.geometry.coordinates, width, height))
      : geometry.type === "LineString"
      ? linePositions(geometry.coordinates, width, height)
      : polygonPositions(geometry.coordinates, width, height).flat();
    map.fitBounds(L.latLngBounds(positions), { padding: [70, 70], maxZoom: -0.5 });
  }, [focusTarget, project.image.height, project.image.width]);

  useEffect(() => {
    if (!node.current || mapRef.current) return;
    const { width, height } = project.image;
    const bounds: L.LatLngBoundsExpression = [[0, 0], [height, width]];
    const map = L.map(node.current, {
      crs: L.CRS.Simple,
      // The floor is replaced with a map-size-specific value after fitBounds.
      // Keeping it low here lets a tall source image fit into any viewport first.
      minZoom: -8,
      // Five 1.2× steps beyond the original 1.5× maximum.
      maxZoom: maxMapZoom,
      zoomSnap: 0,
      zoomDelta: Math.log2(1.2),
      maxBounds: bounds,
      maxBoundsViscosity: 1,
      zoomControl: false,
      attributionControl: false,
      doubleClickZoom: false,
    });
    L.control.zoom({ position: "bottomright" }).addTo(map);
    let swapImageForZoom: (() => void) | undefined;
    if (project.image.tileUrlTemplate || project.image.tileProvider) {
      createTileLayer(project).addTo(map);
    } else {
      const overviewUrl = project.image.previewUrl ?? project.image.url;
      const overlay = L.imageOverlay(overviewUrl, bounds).addTo(map);
      swapImageForZoom = () => {
        // The 2K preview is sharp at overview scale. The 8K source is decoded
        // only for close inspection, avoiding a large texture during normal pan.
        overlay.setUrl(project.image.previewUrl && map.getZoom() < -1.7 ? project.image.previewUrl : project.image.url);
      };
      map.on("zoomend", swapImageForZoom);
    }
    map.fitBounds(bounds, { padding: [22, 22] });
    // Users can zoom one full step out from the whole-map view. This keeps the
    // full map available on tall images while still allowing visual breathing room.
    map.setMinZoom(map.getZoom() - 1);
    setZoom(map.getZoom());
    map.on("zoomend", () => setZoom(map.getZoom()));
    map.on("click", () => {
      // A map click is also the action that places a new entrance. It must not
      // be treated as a blank-space click until the active drawing is finished.
      if (!drawKindRef.current) onSelect(null);
    });
    mapRef.current = map;
    layersRef.current = L.layerGroup().addTo(map);

    return () => {
      if (swapImageForZoom) map.off("zoomend", swapImageForZoom);
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  // Recreate the Leaflet map only when the underlying map image changes.
  // Feature edits replace the project object, but must preserve the user's
  // current pan and zoom position.
  }, [onSelect, project.image.height, project.image.previewUrl, project.image.tileProvider, project.image.tileUrlTemplate, project.image.url, project.image.width]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !editorMode) return;
    map.pm.disableDraw();
    if (!drawKind) return;
    const shape = ({ marker: "Marker", entrance: "Marker", unitArea: "Polygon", building: "Polygon", terrain: "Polygon", zone: "Polygon", road: "Line", tunnel: "Line" } as const)[drawKind];
    const create = (event: { layer: L.Layer }) => {
      const geometry = normalizedGeometry(event.layer, project.image.width, project.image.height, drawKind === "tunnel");
      event.layer.remove();
      if (geometry) onDrawn(drawKind, geometry);
    };
    map.once("pm:create", create);
    map.pm.enableDraw(shape, {
      finishOn: "dblclick", continueDrawing: false, allowSelfIntersection: false,
      ...(drawKind === "tunnel" ? tunnelSnapOptions : { snappable: false }),
    });
    return () => {
      map.off("pm:create", create);
      map.pm.disableDraw();
    };
  }, [drawKind, editorMode, onDrawn, project.image.height, project.image.width]);

  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!map || !layers) return;
    layers.clearLayers();
    activeEditLayerRef.current?.pm.disable();
    activeEditLayerRef.current = null;
    const { width, height } = project.image;
    const snappingTunnel = editorMode && (drawKind === "tunnel" || (!drawKind && selection?.kind === "tunnel"));
    map.eachLayer(layer => {
      if (layer instanceof L.ImageOverlay) layer.options.snapIgnore = snappingTunnel || undefined;
    });
    const nameLabels: { position: L.LatLng; name: string; kind: "zone" | "terrain" | "building"; terrainType?: "mountain" | "beach" | "lake"; withPostalCode: boolean; priority: number }[] = [];
    const labelPosition = (feature: Zone | Terrain | Building) => {
      const [x, y] = polygonLabelPoint(feature.geometry);
      return L.latLng(y * height, x * width);
    };
    const collectName = (kind: "zone" | "terrain" | "building", feature: Zone | Terrain | Building) => {
      const name = feature.name?.trim();
      if (!visible.name || !name || zoom < (kind === "building" ? buildingNameMinZoom : regionNameMinZoom)) return;
      const withPostalCode = kind === "building" && "postalCode" in feature && Boolean(feature.postalCode) && visible.postalCode && zoom >= postalCodeMinZoom;
      const priority = isSelected(kind, feature.id) ? 0 : kind === "building" && feature.type === "landmark" ? 1 : kind === "zone" ? 2 : kind === "terrain" ? 3 : 4;
      const terrainType = kind === "terrain" && (feature.type === "mountain" || feature.type === "beach" || feature.type === "lake") ? feature.type : undefined;
      nameLabels.push({ position: labelPosition(feature), name, kind, terrainType, withPostalCode, priority });
    };
    const isSelected = (kind: SelectedFeature["kind"], id: string) => selection?.kind === kind && selection.feature.id === id;
    const enableGeometryEdit = (layer: EditableLayer, kind: SelectedFeature["kind"]) => {
      if (!editorMode || drawKind) return;
      if (activeEditLayerRef.current && activeEditLayerRef.current !== layer) activeEditLayerRef.current.pm.disable();
      activeEditLayerRef.current = layer;
      layer.pm.enable({
        allowSelfIntersection: false, removeLayerBelowMinVertexCount: false, draggable: true,
        ...(kind === "tunnel" ? tunnelSnapOptions : {}),
      });
    };
    const persistGeometry = (kind: SelectedFeature["kind"], id: string, layer: L.Layer) => {
      const geometry = normalizedGeometry(layer, width, height, kind === "tunnel");
      if (geometry) onGeometryEdited(kind, id, geometry);
    };
    const bindFeatureLayer = <T extends Terrain | Zone | Road | Tunnel | Building | MapMarker>(layer: EditableLayer, kind: SelectedFeature["kind"], feature: T) => {
      if (snappingTunnel && kind !== "tunnel") layer.options.snapIgnore = true;
      layer.on("click", (event) => {
        if (drawKind) return;
        L.DomEvent.stopPropagation(event);
        onSelect({ kind, feature } as SelectedFeature);
      });
      layer.on("pm:edit", () => persistGeometry(kind, feature.id, layer));
      if (kind === "marker") layer.on("pm:dragend", () => persistGeometry(kind, feature.id, layer));
      if (selection?.kind === kind && selection.feature.id === feature.id) enableGeometryEdit(layer, kind);
      return layer;
    };

    if (visible.zone) {
      project.zones.forEach((feature) => {
        const selected = isSelected("zone", feature.id);
        const zoneLayer = L.polygon(polygonPositions(feature.geometry.coordinates, width, height), {
          color: selected ? "#FFFFFF" : darken(zoneColors[feature.type]), weight: selected ? 3 : 1, fillColor: zoneColors[feature.type], fillOpacity: selected ? 0.32 : 0.2,
        }).addTo(layers);
        bindFeatureLayer(zoneLayer as EditableLayer, "zone", feature);
        collectName("zone", feature);
      });
    }
    if (visible.terrain) {
      project.terrain.forEach((feature) => {
        if (!visible.terrain[feature.type]) return;
        const selected = isSelected("terrain", feature.id);
        const terrainLayer = L.polygon(polygonPositions(feature.geometry.coordinates, width, height), {
          color: selected ? "#FFFFFF" : darken(terrainColors[feature.type]), weight: selected ? 3 : 1, fillColor: terrainColors[feature.type], fillOpacity: selected ? 0.4 : feature.type === "city" ? 0.25 : 0.3,
        }).addTo(layers);
        bindFeatureLayer(terrainLayer as EditableLayer, "terrain", feature);
        collectName("terrain", feature);
      });
    }
    if (visible.road) {
      project.roads.forEach((feature) => {
        const style = roadStyles[feature.type];
        const selected = isSelected("road", feature.id);
        L.polyline(linePositions(feature.geometry.coordinates, width, height), {
          color: feature.color ?? style.color, weight: Math.max(4, feature.width / 4), opacity: 0.9,
        }).addTo(layers);
        bindFeatureLayer(layers.getLayers().at(-1)! as EditableLayer, "road", feature);
        if (selected) L.polyline(linePositions(feature.geometry.coordinates, width, height), { color: "#FFFFFF", weight: 5, dashArray: "0 10", lineCap: "round", interactive: false, pmIgnore: true }).addTo(layers);
      });
    }
    if (visible.building) {
      project.buildings.forEach((feature) => {
        if (!(isSystemCrimePlace(feature) ? visible.systemCrime : visible.building[feature.type])) return;
        const color = feature.color ?? buildingColors[feature.type];
        const selected = isSelected("building", feature.id);
        const buildingLayer = L.polygon(polygonPositions(feature.geometry.coordinates, width, height), {
          color: selected ? "#FFFFFF" : feature.isBurglaryTarget ? "#DC2626" : darken(color), dashArray: selected ? undefined : feature.isBurglaryTarget ? "5 4" : undefined,
          weight: selected ? 3 : feature.isBurglaryTarget ? 2 : 1, fillColor: color, fillOpacity: selected ? 0.38 : feature.type === "burglary" ? 0.18 : 0.22,
        }).addTo(layers);
        bindFeatureLayer(buildingLayer as EditableLayer, "building", feature);
        collectName("building", feature);
        if (visible.postalCode && zoom >= postalCodeMinZoom && feature.postalCode) {
          L.marker(labelPosition(feature), { icon: postalCodeIcon(feature.postalCode), interactive: false, keyboard: false, snapIgnore: snappingTunnel || undefined }).addTo(layers);
        }
      });
    }
    if (visible.tunnel) {
      for (const feature of project.tunnels) {
        const positions = linePositions(feature.geometry.coordinates, width, height);
        const selected = isSelected("tunnel", feature.id);
        const groupSelected = selection?.kind === "tunnel" && tunnelGroupId(selection.feature) === tunnelGroupId(feature);
        const color = feature.color ?? tunnelStyle.color;
        const layer = L.polyline(positions, {
          color: groupSelected ? "#FFFFFF" : color, weight: Math.max(4, feature.width / 4), dashArray: "8 6",
        }).addTo(layers);
        bindFeatureLayer(layer as EditableLayer, "tunnel", feature);
        for (const [end, point] of [["start", positions[0]], ["end", positions.at(-1)]] as const) {
          if (!point || !feature.entrances?.[end]) continue;
          const dot = L.circleMarker(point, {
            radius: 6, color: "#FFFFFF", weight: 2, fillColor: color, fillOpacity: 1,
            interactive: !drawKind && !(editorMode && selected), pmIgnore: true,
          }).addTo(layers);
          dot.on("click", event => {
            L.DomEvent.stopPropagation(event);
            onSelect({ kind: "tunnel", feature, entrance: end });
          });
        }
      }
    }
    const occupiedLabels: { left: number; right: number; top: number; bottom: number }[] = [];
    nameLabels.sort((a, b) => a.priority - b.priority).forEach((label) => {
      const point = map.latLngToLayerPoint(label.position);
      const offset = 0;
      const halfWidth = Math.min(180, Math.max(42, Array.from(label.name).length * 12 + 16)) / 2;
      const labelHeight = label.kind === "zone" ? 29 : 23;
      const bottom = point.y + (label.withPostalCode ? -12 : labelHeight / 2) - offset;
      const box = { left: point.x - halfWidth - 4, right: point.x + halfWidth + 4, top: bottom - labelHeight - 4, bottom: bottom + 4 };
      if (occupiedLabels.some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) return;
      occupiedLabels.push(box);
      L.marker(label.position, { icon: areaNameIcon(label.name, label.kind, label.terrainType, label.withPostalCode, offset), interactive: false, keyboard: false, pmIgnore: true }).addTo(layers);
    });
    if (visible.building) {
      project.buildings.forEach((building) => {
        if (!supportsBuildingUnits(building) || !(isSystemCrimePlace(building) ? visible.systemCrime : visible.building[building.type])) return;
        building.units?.filter((unit) => visibleEntranceUnit?.buildingId === building.id && visibleEntranceUnit.unitId === unit.id).forEach((unit) => {
          if (unit.geometry) L.polygon(polygonPositions(unit.geometry.coordinates, width, height), { color: "#FFFFFF", weight: 3, fillColor: "#FFFFFF", fillOpacity: 0.2, dashArray: "6 4", interactive: false, pmIgnore: true }).addTo(layers);
          unit.entrances.forEach((entrance, entranceIndex) => {
          const [x, y] = entrance.coordinates;
          const entranceMarker = L.marker([y * height, x * width], { icon: entranceIcon(unit.houseNumber), draggable: editorMode, keyboard: true, snapIgnore: snappingTunnel || undefined });
          entranceMarker.on("dragend", () => {
            const geometry = normalizedGeometry(entranceMarker, width, height);
            if (geometry?.type === "Point") onEntranceMoved(building.id, unit.id, entranceIndex, geometry);
          });
          entranceMarker.addTo(layers);
          });
        });
      });
    }
  }, [focusTarget, selection, drawKind, editorMode, onEntranceMoved, onGeometryEdited, onSelect, postalCodeMinZoom, project, visible, visibleEntranceUnit, zoom]);

  return <div className="map-canvas" ref={node} aria-label="커스텀 지도" />;
}

function createTileLayer(project: MapProject): L.GridLayer {
  return new ProjectTileLayer(project);
}

class ProjectTileLayer extends L.GridLayer {
  constructor(private readonly project: MapProject) {
    super({
      tileSize: 512,
      noWrap: true,
      minZoom: -6,
      maxZoom: maxMapZoom,
      minNativeZoom: -5,
      maxNativeZoom: 0,
      bounds: [[0, 0], [project.image.height, project.image.width]],
    });
  }

  protected createTile(coordinates: L.Coords, done: L.DoneCallback): HTMLElement {
    const image = document.createElement("img");
    image.width = 512;
    image.height = 512;
    image.alt = "";
    image.decoding = "async";
    image.onload = () => done(undefined, image);
    image.onerror = () => done(undefined, image);
    const level = Math.min(5, Math.max(0, -coordinates.z));
    const sourceTileSize = 512 * 2 ** level;
    const columns = Math.ceil(this.project.image.width / sourceTileSize);
    const rows = Math.ceil(this.project.image.height / sourceTileSize);
    // CRS.Simple indexes vertical tiles from the map's bottom edge. Tile files
    // are stored in conventional top-to-bottom order.
    const tileY = rows + coordinates.y;
    if (coordinates.x < 0 || coordinates.x >= columns || tileY < 0 || tileY >= rows) {
      queueMicrotask(() => done(undefined, image));
      return image;
    }
    if (this.project.image.tileUrlTemplate) {
      image.src = this.project.image.tileUrlTemplate.replace("{level}", String(level)).replace("{x}", String(coordinates.x)).replace("{y}", String(tileY));
    } else if (this.project.image.tileProvider) {
      void this.project.image.tileProvider(level, coordinates.x, tileY).then((url) => {
        if (url) image.src = url;
        else done(undefined, image);
      });
    }
    return image;
  }
}

function normalizedGeometry(layer: L.Layer, width: number, height: number, fullPrecision = false): DrawnGeometry | null {
  const feature = (layer as L.Layer & { toGeoJSON(precision?: number | false): { geometry?: { type: string; coordinates: unknown } } }).toGeoJSON(fullPrecision ? false : undefined);
  const geometry = feature.geometry;
  if (!geometry) return null;
  const normalize = ([x, y]: [number, number]): readonly [number, number] => [x / width, y / height] as const;
  if (geometry.type === "Point") return { type: "Point", coordinates: normalize(geometry.coordinates as [number, number]) };
  if (geometry.type === "LineString") return { type: "LineString", coordinates: (geometry.coordinates as [number, number][]).map(normalize) };
  if (geometry.type === "Polygon") return { type: "Polygon", coordinates: (geometry.coordinates as [number, number][][]).map((ring) => ring.map(normalize)) };
  return null;
}

function pinIcon(color: string, name: string | undefined, size: number, selected = false, iconUrl?: string): L.DivIcon {
  return L.divIcon({
    className: "custom-pin-shell",
    iconSize: [44, 44],
    iconAnchor: [22, 41],
    html: `<div class="custom-pin${selected ? " selected" : ""}" style="--pin-color:${color};--pin-size:${size}px" title="${escapeHtml(name ?? "마커")}"><span>${iconUrl ? `<img src="${escapeHtml(iconUrl)}" alt="" />` : ""}</span></div>`,
  });
}

function entranceIcon(houseNumber: string | undefined): L.DivIcon {
  return L.divIcon({ className: "entrance-pin-shell", iconSize: [12, 12], iconAnchor: [6, 6], html: `<span class="entrance-pin" title="${escapeHtml(houseNumber ?? "출입구")}"></span>` });
}

function postalCodeIcon(postalCode: string): L.DivIcon {
  return L.divIcon({ className: "postal-code-label-shell", iconSize: [1, 1], iconAnchor: [0, 0], html: `<span class="postal-code-label">${escapeHtml(postalCode)}</span>` });
}

function areaNameIcon(name: string, kind: "zone" | "terrain" | "building", terrainType: "mountain" | "beach" | "lake" | undefined, withPostalCode: boolean, offset: number): L.DivIcon {
  return L.divIcon({ className: "area-name-label-shell", iconSize: [1, 1], iconAnchor: [0, 0], html: `<span class="area-name-label${kind === "zone" ? " is-zone" : ""}${terrainType ? ` terrain-${terrainType}` : ""}${withPostalCode ? " has-postal-code" : ""}" style="top: -${offset}px">${escapeHtml(name)}</span>` });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]!);
}

function darken(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) => Math.round(((value >> shift) & 0xff) * 0.75).toString(16).padStart(2, "0");
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}
