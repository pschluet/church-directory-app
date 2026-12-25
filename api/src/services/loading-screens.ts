import type { Queryable } from "../db";
import { one } from "../db";
import { photoUrls } from "../photos";
import {
  LOADING_SCREEN_PRESETS,
  type LoadingScreenAnimation,
  type LoadingScreenArtwork,
  type LoadingScreenBackground,
  type LoadingScreenDesign,
  type LoadingScreenPreset,
  type LoadingScreenSelection,
  type SavedLoadingScreenDto,
} from "../types";

/** A church's loading screens. See V49__loading_screens.sql. */

export interface LoadingScreenRow {
  id: string;
  name: string;
  artwork: LoadingScreenArtwork;
  photo_key: string | null;
  greeting: string;
  animation: LoadingScreenAnimation;
  background: LoadingScreenBackground;
}

export const LOADING_SCREEN_COLUMNS =
  "id, name, artwork, photo_key, greeting, animation, background";

function toDesign(row: Omit<LoadingScreenRow, "id" | "name">): LoadingScreenDesign {
  return {
    artwork: row.artwork,
    imageUrl: photoUrls(row.photo_key).fullUrl,
    greeting: row.greeting,
    animation: row.animation,
    background: row.background,
  };
}

export function toSavedLoadingScreen(row: LoadingScreenRow): SavedLoadingScreenDto {
  return { id: row.id, name: row.name, photoKey: row.photo_key, ...toDesign(row) };
}

export async function loadingScreenSelection(
  db: Queryable,
  organizationId: string
): Promise<LoadingScreenSelection> {
  const row = await one<{ preset: LoadingScreenPreset | null; id: string | null }>(
    db,
    `select loading_screen_preset as preset, loading_screen_id as id
       from organizations where id = $1`,
    [organizationId]
  );
  if (row?.preset) return { kind: "PRESET", preset: row.preset };
  if (row?.id) return { kind: "CUSTOM", id: row.id };
  return { kind: "DEFAULT" };
}

/** What the church's members see while the app opens; null for the plain spinner. */
export async function activeLoadingScreen(
  db: Queryable,
  organizationId: string
): Promise<LoadingScreenDesign | null> {
  const selection = await loadingScreenSelection(db, organizationId);
  if (selection.kind === "DEFAULT") return null;
  if (selection.kind === "PRESET") return LOADING_SCREEN_PRESETS[selection.preset];
  const row = await one<LoadingScreenRow>(
    db,
    `select ${LOADING_SCREEN_COLUMNS} from loading_screens where id = $1 and organization_id = $2`,
    [selection.id, organizationId]
  );
  return row ? toDesign(row) : null;
}
