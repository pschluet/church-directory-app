import { fetchAuthSession } from "aws-amplify/auth";
import { PHOTO_RENDITIONS, type GroupAttachmentUploadDto, type PhotoUploadDto } from "@shared";
import type { Renditions } from "./images";

/**
 * The one place that talks to the API.
 *
 * In production the SPA and API share an origin through CloudFront, so every
 * path is relative and there is no CORS. Locally, Vite proxies /api to the Hono
 * node server.
 */

export const DEV_AUTH = import.meta.env.VITE_DEV_AUTH === "true";

/**
 * Fired on `window` when the API answers 401: this browser's sign-in is no
 * longer any good -- most often because the member chose "Sign out everywhere"
 * on another device, or an administrator did it for them. AuthContext listens
 * and signs this browser out, rather than leaving every page showing an error
 * until the token would have expired anyway. The API only ever answers 401 for
 * that; a route someone may not use is a 403.
 */
export const SIGNED_OUT_EVENT = "directory:signed-out";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues?: { path: string; message: string }[]
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * A super admin acts inside a chosen organization; everyone else is pinned to
 * their own and this is ignored by the server. Kept in localStorage so the
 * choice survives a reload.
 */
const ORG_STORAGE_KEY = "directory.orgId";

export function getActiveOrganizationId(): string | null {
  try {
    return localStorage.getItem(ORG_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setActiveOrganizationId(orgId: string | null): void {
  try {
    if (orgId) localStorage.setItem(ORG_STORAGE_KEY, orgId);
    else localStorage.removeItem(ORG_STORAGE_KEY);
  } catch {
    // Private browsing; the server falls back to the caller's own organization.
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  // With DEV_AUTH the local server synthesises the claims, so there is no token
  // to send and no Cognito to ask for one.
  if (DEV_AUTH) return {};
  const session = await fetchAuthSession();
  const token = session.tokens?.idToken?.toString();
  return token ? { authorization: `Bearer ${token}` } : {};
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Extra query parameters; the active organization is added automatically. */
  query?: Record<string, string | number | undefined | null>;
  /**
   * Parameters that may appear more than once -- `?action=a&action=b`, which is
   * how the audit log's multi-select filters travel. Separate from `query`
   * because that maps one key to one value, and flattening a list into a
   * comma-joined string would put the API in the business of splitting it back
   * apart and guessing what a comma inside a value meant.
   *
   * Empty arrays contribute nothing, so an unset filter is an absent parameter.
   */
  repeated?: Record<string, string[] | undefined>;
  /** Set false for the organization list itself, which is not org-scoped. */
  withOrg?: boolean;
  /** React Query hands one to every query function, which cancels superseded reads. */
  signal?: AbortSignal;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, query, repeated, withOrg = true, signal } = options;

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  for (const [key, values] of Object.entries(repeated ?? {})) {
    for (const value of values ?? []) params.append(key, value);
  }
  const orgId = getActiveOrganizationId();
  if (withOrg && orgId && !params.has("orgId")) params.set("orgId", orgId);

  const queryString = params.toString();
  const response = await fetch(`/api${path}${queryString ? `?${queryString}` : ""}`, {
    method,
    signal,
    headers: {
      ...(await authHeaders()),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;

  if (response.status === 401 && !DEV_AUTH) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));

  if (!response.ok) {
    const { error, issues } = (payload ?? {}) as {
      error?: string;
      issues?: { path: string; message: string }[];
    };
    throw new ApiError(response.status, error ?? "Something went wrong", issues);
  }

  return payload as T;
}

/**
 * Uploads a cropped photo: ask the API to presign one URL per rendition, PUT the
 * bytes straight to S3, then hand the key back so the caller can attach it. The
 * bytes never pass through the Lambda.
 */
/**
 * Uploads one prayer request attachment.
 *
 * The same two-step dance as `uploadPhoto` -- presign, then PUT the bytes
 * straight to S3 -- against the endpoint that scopes the key to the caller's
 * own person record. Separate from `uploadPhoto` only because there is no owner
 * to pass: an attachment always belongs to whoever is signed in, so there is
 * nothing here to point at the wrong record.
 */
export async function uploadPrayerRequestImage(renditions: Renditions): Promise<string> {
  const { photoKey, uploadUrls } = await api<PhotoUploadDto>("/uploads/prayer-request-image", {
    method: "POST",
    body: {
      contentType: renditions.contentType,
      renditions: {
        thumb: { contentLength: renditions.blobs.thumb.size },
        full: { contentLength: renditions.blobs.full.size },
        ...emailRendition(renditions),
      },
    },
  });

  await putRenditions(uploadUrls, renditions);
  return photoKey;
}

/** Uploads a loading screen's picture, ahead of saving the screen that shows it. */
export async function uploadLoadingScreenImage(renditions: Renditions): Promise<string> {
  const { photoKey, uploadUrls } = await api<PhotoUploadDto>("/uploads/loading-screen-image", {
    method: "POST",
    body: {
      contentType: renditions.contentType,
      renditions: {
        thumb: { contentLength: renditions.blobs.thumb.size },
        full: { contentLength: renditions.blobs.full.size },
      },
    },
  });

  await putRenditions(uploadUrls, renditions);
  return photoKey;
}

/** The JPEG copy's length, for the presign request, when there is one. */
function emailRendition(renditions: Renditions): { email?: { contentLength: number } } {
  const email = renditions.blobs.email;
  return email ? { email: { contentLength: email.size } } : {};
}

/**
 * The PUTs themselves, shared by both upload paths.
 *
 * The cache-control header is signed into the presigned URL, so it has to be
 * sent verbatim or S3 rejects the PUT. It is safe to make these immutable
 * because every upload gets a fresh ULID prefix -- nothing is ever overwritten.
 */
async function putRenditions(
  uploadUrls: Record<string, string>,
  renditions: Renditions
): Promise<void> {
  // The card rendition only exists for a family crop with a second framing, so
  // it is PUT alongside thumb/full only when both a blob and a URL turned up.
  const names = [...PHOTO_RENDITIONS, "card", "email"] as const;
  await Promise.all(
    names.map(async (rendition) => {
      const blob = renditions.blobs[rendition];
      const url = uploadUrls[rendition];
      if (!blob || !url) return;
      const put = await fetch(url, {
        method: "PUT",
        headers: {
          // The email copy is JPEG whatever the others are; its URL is signed so.
          "content-type": rendition === "email" ? "image/jpeg" : renditions.contentType,
          "cache-control": "public, max-age=31536000, immutable",
        },
        body: blob,
      });
      if (!put.ok) throw new ApiError(put.status, "The photo could not be uploaded");
    })
  );
}

export async function uploadPhoto(
  owner: { personId: string } | { familyId: string } | { groupId: string },
  renditions: Renditions
): Promise<string> {
  const { photoKey, uploadUrls } = await api<PhotoUploadDto>("/uploads/photo", {
    method: "POST",
    body: {
      contentType: renditions.contentType,
      renditions: {
        thumb: { contentLength: renditions.blobs.thumb.size },
        full: { contentLength: renditions.blobs.full.size },
        ...(renditions.blobs.card ? { card: { contentLength: renditions.blobs.card.size } } : {}),
      },
      ...owner,
    },
  });

  await putRenditions(uploadUrls, renditions);
  return photoKey;
}

/**
 * Uploads one group post IMAGE attachment -- the same presign-then-PUT dance
 * as `uploadPrayerRequestImage`, against the endpoint scoped to the caller's
 * own person record so the upload can precede the post it will attach to.
 */
export async function uploadGroupImageAttachment(
  filename: string,
  renditions: Renditions
): Promise<{ photoKey: string; width: number; height: number }> {
  const { photoKey, uploadUrls } = await api<GroupAttachmentUploadDto>(
    "/uploads/group-attachment",
    {
      method: "POST",
      body: {
        kind: "IMAGE",
        contentType: renditions.contentType,
        filename,
        renditions: {
          thumb: { contentLength: renditions.blobs.thumb.size },
          full: { contentLength: renditions.blobs.full.size },
          ...emailRendition(renditions),
        },
      },
    }
  );

  await putRenditions(uploadUrls as Record<string, string>, renditions);
  return { photoKey, width: renditions.size.width, height: renditions.size.height };
}

/**
 * Uploads one group post FILE attachment -- a document passed through whole,
 * with no crop and no rendition, under the same ownership scoping as the
 * image path above.
 */
export async function uploadGroupFileAttachment(file: File): Promise<string> {
  const { photoKey, uploadUrls } = await api<GroupAttachmentUploadDto>(
    "/uploads/group-attachment",
    {
      method: "POST",
      body: {
        kind: "FILE",
        contentType: file.type,
        filename: file.name,
        contentLength: file.size,
      },
    }
  );

  const url = (uploadUrls as { file: string }).file;
  const put = await fetch(url, {
    method: "PUT",
    headers: {
      "content-type": file.type,
      "cache-control": "public, max-age=31536000, immutable",
    },
    body: file,
  });
  if (!put.ok) throw new ApiError(put.status, "That file could not be uploaded");
  return photoKey;
}
