import type { Building } from "./types";

export function isSystemCrimePlace(building: Building): boolean {
  return building.type === "burglary" || (building.type === "shop" && building.isBurglaryTarget === true);
}
