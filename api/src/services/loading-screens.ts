import type { Queryable } from "../db";
import { one } from "../db";
import { photoUrls } from "../photos";
import {
  LOADING_SCREEN_PRESETS,
  LOADING_SCREEN_SECONDS_DEFAULT,
  type LaunchLoadingScreen,
  type LoadingScreenAnimation,
  type LoadingScreenArtwork,
  type LoadingScreenBackground,
  type LoadingScreenDesign,
  type LoadingScreenExit,
  type LoadingScreenPreset,
  type LoadingScreenSelection,
  type LoadingScreensDto,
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

type LoadingScreenSettings = Omit<LoadingScreensDto, "screens">;

export async function loadingScreenSettings(
  db: Queryable,
  organizationId: string
): Promise<LoadingScreenSettings> {
  const row = await one<{
    preset: LoadingScreenPreset | null;
    id: string | null;
    seconds: number;
    exit: LoadingScreenExit;
  }>(
    db,
    `select loading_screen_preset as preset, loading_screen_id as id,
            loading_screen_seconds as seconds, loading_screen_exit as exit
       from organizations where id = $1`,
    [organizationId]
  );
  let selection: LoadingScreenSelection = { kind: "DEFAULT" };
  if (row?.preset) selection = { kind: "PRESET", preset: row.preset };
  else if (row?.id) selection = { kind: "CUSTOM", id: row.id };
  return {
    selection,
    seconds: row?.seconds ?? LOADING_SCREEN_SECONDS_DEFAULT,
    exit: row?.exit ?? "FADE",
  };
}

/** What the church's members see while the app opens; null for the plain spinner. */
export async function activeLoadingScreen(
  db: Queryable,
  organizationId: string
): Promise<LaunchLoadingScreen | null> {
  const { selection, ...timing } = await loadingScreenSettings(db, organizationId);
  if (selection.kind === "DEFAULT") return null;
  if (selection.kind === "PRESET")
    return { ...LOADING_SCREEN_PRESETS[selection.preset], ...timing };
  const row = await one<LoadingScreenRow>(
    db,
    `select ${LOADING_SCREEN_COLUMNS} from loading_screens where id = $1 and organization_id = $2`,
    [selection.id, organizationId]
  );
  return row ? { ...toDesign(row), ...timing } : null;
}
