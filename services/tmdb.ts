import axios from "axios";
import { isKnownSort, sortForEndpoint } from "@/constants/sort";
import { getSecurityConfig } from "@/lib/security/config";
import {
  safeHttpUrl,
  safeImagePath,
  safeImdbId,
  safeLanguageCode,
  safeYoutubeKey,
  sanitizeSearchQuery,
  sanitizeText,
} from "@/lib/security/sanitization";
import type {
  CastMember,
  CrewMember,
  DiscoverFilters,
  FeaturedItem,
  GalleryImage,
  MediaType,
  MediaDetails,
  MediaItem,
  Paginated,
  Person,
  ProductionCompany,
  ReviewItem,
} from "@/types/tmdb";

/* ============================================================
   Unified TMDb service — server components and route handlers
   only. The API token never leaves this module.

   - Successful GETs are memoized for a short TTL; failures are
     never cached, so a blocked or flaky network self-heals.
   - Identical concurrent requests are coalesced (single-flight).
   - Outbound concurrency and response sizes are bounded so an
     upstream slowdown cannot exhaust the Node process.
   - Lists degrade to an empty page so pages can render a retry
     state instead of crashing.
   ============================================================ */

function resolveApiBaseUrl(): string {
  const fallback = "https://api.themoviedb.org/3";
  const configured = process.env.TMDB_API_BASE_URL?.trim();
  if (!configured) return fallback;

  try {
    const url = new URL(configured);
    const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    const allowed =
      url.protocol === "https:" ||
      (process.env.NODE_ENV !== "production" && url.protocol === "http:" && localHost);
    if (!allowed || url.username || url.password) {
      console.warn("[tmdb] TMDB_API_BASE_URL rejected; using the public HTTPS API.");
      return fallback;
    }
    return url.href.replace(/\/+$/, "");
  } catch {
    console.warn("[tmdb] TMDB_API_BASE_URL is invalid; using the public HTTPS API.");
    return fallback;
  }
}

const API_BASE_URL = resolveApiBaseUrl();
const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 200;
const MAX_PAGE = 500;

function clampPage(page: number): number {
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(Math.trunc(page), 1), MAX_PAGE);
}

// Server-only by construction. Never prefix this with NEXT_PUBLIC_.
const TOKEN = process.env.TMDB_API_TOKEN;

const client = axios.create({
  baseURL: API_BASE_URL,
  timeout: 8_000,
  // Redirects could escape the configured API origin.
  maxRedirects: 0,
  maxContentLength: 4_000_000,
  maxBodyLength: 1_000_000,
  headers: {
    accept: "application/json",
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
  },
});

/** Carries the HTTP status so callers can tell "missing" from "unreachable". */
export class TmdbError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.name = "TmdbError";
    this.status = status;
  }
}

/* ---------------- Bounded outbound concurrency ---------------- */

interface QueueEntry {
  run: () => void;
  timer: ReturnType<typeof setTimeout>;
}

let activeRequests = 0;
const requestQueue: QueueEntry[] = [];

async function acquireSlot(): Promise<void> {
  const { tmdbMaxConcurrent, tmdbQueueTimeoutMs } = getSecurityConfig();
  if (activeRequests < tmdbMaxConcurrent) {
    activeRequests += 1;
    return;
  }

  // Refuse work instead of growing an unbounded queue during an outage.
  if (requestQueue.length >= tmdbMaxConcurrent * 8) {
    throw new TmdbError("TMDb concurrency queue is full", null);
  }

  return new Promise<void>((resolve, reject) => {
    const entry: QueueEntry = {
      run: () => {
        clearTimeout(entry.timer);
        resolve();
      },
      timer: setTimeout(() => {
        const index = requestQueue.indexOf(entry);
        if (index >= 0) requestQueue.splice(index, 1);
        reject(new TmdbError("TMDb concurrency queue timed out", null));
      }, tmdbQueueTimeoutMs),
    };
    requestQueue.push(entry);
  });
}

function releaseSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = requestQueue.shift();
  if (next) {
    activeRequests += 1;
    next.run();
  }
}

async function withConcurrency<T>(operation: () => Promise<T>): Promise<T> {
  await acquireSlot();
  try {
    return await operation();
  } finally {
    releaseSlot();
  }
}

/* ---------------- Cached transport ---------------- */

type Params = Record<string, string | number | boolean>;

interface CacheEntry {
  expires: number;
  data: unknown;
}

const memory = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

function cacheKey(path: string, params?: Params): string {
  if (!params) return path;
  const search = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
  return `${path}?${search.toString()}`;
}

function storeInCache(key: string, data: unknown): void {
  if (memory.size >= CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [entryKey, entry] of memory) {
      if (entry.expires <= now) memory.delete(entryKey);
    }
    if (memory.size >= CACHE_MAX_ENTRIES) memory.clear();
  }
  memory.set(key, { expires: Date.now() + CACHE_TTL_MS, data });
}

function get<T>(path: string, params?: Params): Promise<T> {
  const key = cacheKey(path, params);
  const hit = memory.get(key);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.data as T);

  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  const request = (async () => {
    try {
      const { data } = await withConcurrency(() => client.get<T>(path, { params }));
      storeInCache(key, data);
      return data;
    } catch (error) {
      const status = axios.isAxiosError(error) ? (error.response?.status ?? null) : null;
      const detail = axios.isAxiosError(error)
        ? `${error.code ?? "network-error"}${status === null ? "" : ` (HTTP ${status})`}`
        : error instanceof Error
          ? error.message
          : String(error);
      // Never log query values or the bearer token.
      console.warn(`[tmdb] ${path} failed — ${detail}${TOKEN ? "" : " [TMDB_API_TOKEN is not set]"}`);
      throw new TmdbError(`TMDb request failed: ${path}`, status);
    }
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, request);
  return request;
}

/* ---------------- Raw shapes ---------------- */

interface RawMedia {
  id?: number;
  title?: string | null;
  name?: string | null;
  original_title?: string | null;
  original_name?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string | null;
  genre_ids?: number[] | null;
  vote_average?: number | null;
  vote_count?: number | null;
  release_date?: string | null;
  first_air_date?: string | null;
  popularity?: number | null;
  media_type?: string | null;
}

interface RawList {
  page?: number;
  results?: RawMedia[] | null;
  total_pages?: number;
  total_results?: number;
}

interface RawVideo {
  id?: string;
  key?: string;
  name?: string;
  site?: string;
  type?: string;
  official?: boolean;
}

interface RawReview {
  id?: string;
  author?: string;
  content?: string;
  created_at?: string;
  url?: string;
  author_details?: {
    name?: string;
    username?: string;
    avatar_path?: string | null;
    rating?: number | null;
  } | null;
}

interface RawDetails extends RawMedia {
  tagline?: string | null;
  runtime?: number | null;
  episode_run_time?: number[] | null;
  status?: string | null;
  genres?: { id: number; name: string }[] | null;
  original_language?: string | null;
  budget?: number | null;
  revenue?: number | null;
  homepage?: string | null;
  imdb_id?: string | null;
  number_of_seasons?: number | null;
  number_of_episodes?: number | null;
  created_by?: { id: number; name: string }[] | null;
  production_companies?: { id: number; name: string; logo_path?: string | null }[] | null;
  spoken_languages?: { english_name?: string; name?: string }[] | null;
  videos?: { results?: RawVideo[] | null } | null;
  credits?: {
    cast?: { id: number; name: string; character?: string; profile_path?: string | null; order?: number }[] | null;
    crew?: { id: number; name: string; job: string }[] | null;
  } | null;
  similar?: RawList | null;
  recommendations?: RawList | null;
  images?: { backdrops?: { file_path?: string; aspect_ratio?: number }[] | null } | null;
  reviews?: { results?: RawReview[] | null } | null;
}

interface RawPerson {
  id?: number;
  name?: string;
  biography?: string | null;
  birthday?: string | null;
  place_of_birth?: string | null;
  profile_path?: string | null;
  known_for_department?: string | null;
  combined_credits?: { cast?: RawMedia[] | null } | null;
}

/* ---------------- Normalizers ---------------- */

function isMediaType(value: string | null | undefined): value is MediaType {
  return value === "movie" || value === "tv";
}

function toMediaItem(raw: RawMedia, fallbackType: MediaType): MediaItem {
  return {
    id: raw.id ?? 0,
    mediaType: isMediaType(raw.media_type) ? raw.media_type : fallbackType,
    title: sanitizeText(raw.title || raw.name || raw.original_title || raw.original_name, 300) || "Untitled",
    posterPath: safeImagePath(raw.poster_path),
    backdropPath: safeImagePath(raw.backdrop_path),
    overview: raw.overview ? sanitizeText(raw.overview, 5_000) || null : null,
    genreIds: (raw.genre_ids ?? []).filter((id): id is number => Number.isInteger(id)),
    voteAverage: typeof raw.vote_average === "number" ? raw.vote_average : 0,
    voteCount: typeof raw.vote_count === "number" ? raw.vote_count : 0,
    releaseDate: raw.release_date || raw.first_air_date || null,
    popularity: typeof raw.popularity === "number" ? raw.popularity : 0,
  };
}

export function emptyPage(page = 1): Paginated<MediaItem> {
  return { page, results: [], totalPages: 0, totalResults: 0 };
}

/** A page that also tells the UI whether the failure was the network or the query. */
export type ListResult = Paginated<MediaItem> & { unavailable: boolean };

function unavailablePage(page = 1): ListResult {
  return { ...emptyPage(page), unavailable: true };
}

function availablePage(data: RawList, page: number, fallbackType: MediaType): ListResult {
  return { ...toPage(data, page, fallbackType), unavailable: false };
}

function toPage(raw: RawList, page: number, fallbackType: MediaType): Paginated<MediaItem> {
  const results = (raw.results ?? [])
    .filter((item): item is RawMedia => Boolean(item) && typeof item.id === "number")
    .filter((item) => !item.media_type || isMediaType(item.media_type))
    .slice(0, 40)
    .map((item) => toMediaItem(item, fallbackType));
  const totalPages = Number.isFinite(raw.total_pages) ? Math.min(Math.max(raw.total_pages ?? 0, 0), MAX_PAGE) : 0;
  const totalResults = Number.isFinite(raw.total_results) ? Math.max(raw.total_results ?? 0, 0) : 0;
  return {
    page: clampPage(raw.page ?? page),
    results,
    totalPages,
    totalResults,
  };
}

function pickTrailer(videos: RawVideo[]): string | null {
  const rank = (video: RawVideo): number => {
    if (video.type === "Trailer") return video.official ? 0 : 1;
    if (video.type === "Teaser") return video.official ? 2 : 3;
    return 4;
  };
  const youTube = videos
    .filter((video) => video.site === "YouTube")
    .map((video) => ({ video, key: safeYoutubeKey(video.key) }))
    .filter((entry): entry is { video: RawVideo; key: string } => Boolean(entry.key));
  youTube.sort((a, b) => rank(a.video) - rank(b.video));
  return youTube[0]?.key ?? null;
}

function toDetails(data: RawDetails, mediaType: MediaType): MediaDetails {
  const cast: CastMember[] = (data.credits?.cast ?? [])
    .filter((person) => Number.isSafeInteger(person.id) && Boolean(person.name))
    .slice(0, 24)
    .map((person) => ({
      id: person.id,
      name: sanitizeText(person.name, 200),
      character: sanitizeText(person.character, 300),
      profilePath: safeImagePath(person.profile_path),
    }));

  const creditedJobs = new Set(["Director", "Screenplay", "Writer", "Story", "Creator"]);
  const seenCrew = new Set<string>();
  const crew: CrewMember[] = [];
  for (const person of data.credits?.crew ?? []) {
    if (!creditedJobs.has(person.job)) continue;
    if (!Number.isSafeInteger(person.id) || !person.name) continue;
    const key = `${person.id}-${person.job}`;
    if (seenCrew.has(key)) continue;
    seenCrew.add(key);
    crew.push({ id: person.id, name: sanitizeText(person.name, 200), job: sanitizeText(person.job, 48) });
    if (crew.length >= 40) break;
  }

  const productionCompanies: ProductionCompany[] = (data.production_companies ?? [])
    .filter((company) => Number.isSafeInteger(company.id) && Boolean(company.name))
    .slice(0, 8)
    .map((company) => ({
      id: company.id,
      name: sanitizeText(company.name, 200),
      logoPath: safeImagePath(company.logo_path),
    }));

  const backdrops: GalleryImage[] = (data.images?.backdrops ?? [])
    .map((image) => ({ path: safeImagePath(image.file_path), aspectRatio: image.aspect_ratio }))
    .filter((image): image is { path: string; aspectRatio: number | undefined } => Boolean(image.path))
    .slice(0, 18)
    .map((image) => ({
      filePath: image.path,
      aspectRatio: typeof image.aspectRatio === "number" ? image.aspectRatio : 1.78,
    }));

  const reviews: ReviewItem[] = (data.reviews?.results ?? [])
    .filter((review) => Boolean(review.id) && Boolean(review.content))
    .slice(0, 20)
    .map((review) => ({
      id: sanitizeText(review.id, 64),
      author:
        sanitizeText(
          review.author_details?.name || review.author || review.author_details?.username,
          200,
        ) || "Anonymous",
      avatarPath: safeImagePath(review.author_details?.avatar_path),
      rating:
        typeof review.author_details?.rating === "number"
          ? Math.min(Math.max(review.author_details.rating, 0), 10)
          : null,
      content: sanitizeText(review.content, 20_000),
      createdAt: sanitizeText(review.created_at, 40),
      url:
        safeHttpUrl(review.url, { allowedHosts: ["themoviedb.org"], requireHttps: true }) ?? "",
    }));

  return {
    id: data.id ?? 0,
    mediaType,
    title: sanitizeText(data.title || data.name || data.original_title || data.original_name, 300) || "Untitled",
    tagline: data.tagline ? sanitizeText(data.tagline, 500) || null : null,
    overview: data.overview ? sanitizeText(data.overview, 5_000) || null : null,
    posterPath: safeImagePath(data.poster_path),
    backdropPath: safeImagePath(data.backdrop_path),
    voteAverage: typeof data.vote_average === "number" ? data.vote_average : 0,
    voteCount: typeof data.vote_count === "number" ? data.vote_count : 0,
    releaseDate: sanitizeText(data.release_date || data.first_air_date, 20) || null,
    runtime: typeof data.runtime === "number" ? data.runtime : data.episode_run_time?.[0] ?? null,
    status: data.status ? sanitizeText(data.status, 80) || null : null,
    genres: (data.genres ?? [])
      .filter((genre) => Number.isSafeInteger(genre.id) && Boolean(genre.name))
      .slice(0, 20)
      .map((genre) => ({ id: genre.id, name: sanitizeText(genre.name, 100) })),
    originalLanguage: safeLanguageCode(data.original_language),
    budget: typeof data.budget === "number" ? data.budget : null,
    revenue: typeof data.revenue === "number" ? data.revenue : null,
    homepage: safeHttpUrl(data.homepage, { requireHttps: true }),
    imdbId: safeImdbId(data.imdb_id),
    productionCompanies,
    spokenLanguages: (data.spoken_languages ?? [])
      .map((language) => ({
        englishName: sanitizeText(language.english_name || language.name, 100),
        name: sanitizeText(language.name, 100),
      }))
      .filter((language) => Boolean(language.englishName)),
    numberOfSeasons: typeof data.number_of_seasons === "number" ? data.number_of_seasons : null,
    numberOfEpisodes: typeof data.number_of_episodes === "number" ? data.number_of_episodes : null,
    createdBy: (data.created_by ?? [])
      .filter((person) => Number.isSafeInteger(person.id) && Boolean(person.name))
      .slice(0, 8)
      .map((person) => ({ id: person.id, name: sanitizeText(person.name, 200) })),
    trailerKey: pickTrailer(data.videos?.results ?? []),
    cast,
    crew,
    similar: toPage(data.similar ?? {}, 1, mediaType).results.slice(0, 12),
    recommendations: toPage(data.recommendations ?? {}, 1, mediaType).results.slice(0, 12),
    backdrops,
    reviews,
  };
}

/* ---------------- Lists ---------------- */

export type MovieList = "popular" | "top_rated" | "now_playing" | "upcoming";
export type TvList = "popular" | "top_rated" | "airing_today" | "on_the_air";
export type TrendingType = "all" | MediaType;
export type TrendingWindow = "day" | "week";

async function list(path: string, page: number, fallbackType: MediaType): Promise<ListResult> {
  const safePage = clampPage(page);
  try {
    const data = await get<RawList>(path, { language: "en-US", page: safePage });
    return availablePage(data, safePage, fallbackType);
  } catch {
    return unavailablePage(safePage);
  }
}

export function getMovieList(listName: MovieList, page = 1): Promise<ListResult> {
  return list(`/movie/${listName}`, page, "movie");
}

export function getTvList(listName: TvList, page = 1): Promise<ListResult> {
  return list(`/tv/${listName}`, page, "tv");
}

export function getTrending(type: TrendingType = "all", window: TrendingWindow = "week", page = 1): Promise<ListResult> {
  return list(`/trending/${type}/${window}`, page, "movie");
}

/* ---------------- Discover & search ---------------- */

function discoverParams(type: MediaType, filters: Partial<DiscoverFilters>, page: number): Params {
  const sort = isKnownSort(filters.sort ?? "") ? (filters.sort as string) : "popularity.desc";
  const byRating = sort.startsWith("vote_average") || Boolean(filters.ratingGte) || Boolean(filters.ratingLte);

  const params: Params = {
    language: "en-US",
    page,
    sort_by: sortForEndpoint(sort, type),
    include_adult: false,
  };
  // A vote floor keeps obscure titles with a perfect 10/10 from three votes out of rating views.
  if (byRating) params["vote_count.gte"] = 100;
  if (filters.genres) params.with_genres = filters.genres;
  if (filters.ratingGte) params["vote_average.gte"] = filters.ratingGte;
  if (filters.ratingLte) params["vote_average.lte"] = filters.ratingLte;
  if (filters.language) params.with_original_language = filters.language;
  if (filters.keywords) params.with_keywords = filters.keywords;
  if (filters.year) params[type === "movie" ? "primary_release_year" : "first_air_date_year"] = filters.year;
  if (type === "movie") {
    if (filters.runtimeGte) params["with_runtime.gte"] = filters.runtimeGte;
    if (filters.runtimeLte) params["with_runtime.lte"] = filters.runtimeLte;
  }
  return params;
}

export async function discover(
  type: MediaType,
  filters: Partial<DiscoverFilters> = {},
  page = 1,
): Promise<ListResult> {
  const safePage = clampPage(page);
  try {
    const data = await get<RawList>(`/discover/${type}`, discoverParams(type, filters, safePage));
    return availablePage(data, safePage, type);
  } catch {
    return unavailablePage(safePage);
  }
}

export async function search(
  query: string,
  type: TrendingType = "all",
  page = 1,
  year?: string,
): Promise<ListResult> {
  const safePage = clampPage(page);
  const trimmed = sanitizeSearchQuery(query);
  if (!trimmed) return { ...emptyPage(safePage), unavailable: false };

  const safeYear = year && /^\d{4}$/.test(year) ? year : undefined;
  const params: Params = { query: trimmed, include_adult: false, language: "en-US", page: safePage };
  if (safeYear && type !== "all") params.year = safeYear;
  try {
    const data = await get<RawList>(`/search/${type === "all" ? "multi" : type}`, params);
    return availablePage(data, safePage, type === "tv" ? "tv" : "movie");
  } catch {
    return unavailablePage(safePage);
  }
}

/** Resolves free-text keywords to TMDb keyword ids for `with_keywords`. */
export async function resolveKeywords(text: string): Promise<string> {
  const trimmed = sanitizeSearchQuery(text);
  if (!trimmed) return "";
  if (/^[\d,\s]{1,40}$/.test(trimmed)) {
    return trimmed
      .split(",")
      .map((part) => part.trim())
      .filter((part) => /^\d{1,9}$/.test(part))
      .slice(0, 10)
      .join(",");
  }
  try {
    const data = await get<RawList>("/search/keyword", { query: trimmed, page: 1 });
    return (data.results ?? [])
      .slice(0, 3)
      .map((keyword) => keyword.id)
      .filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0)
      .join(",");
  } catch {
    return "";
  }
}

/* ---------------- Details & people ---------------- */

export type DetailsResult =
  | { status: "ok"; details: MediaDetails }
  | { status: "not-found" }
  | { status: "unavailable" };

export async function getDetails(mediaType: MediaType, id: string): Promise<DetailsResult> {
  const numericId = /^\d{1,10}$/.test(id) ? Number(id) : Number.NaN;
  if (!Number.isSafeInteger(numericId) || numericId <= 0 || numericId > 2_147_483_647) {
    return { status: "not-found" };
  }

  try {
    const data = await get<RawDetails>(`/${mediaType}/${numericId}`, {
      language: "en-US",
      append_to_response: "videos,credits,similar,recommendations,images,reviews",
      include_image_language: "en,null",
    });
    return { status: "ok", details: toDetails(data, mediaType) };
  } catch (error) {
    const status = error instanceof TmdbError ? error.status : null;
    const isMissing = status === 404 || status === 422;
    return { status: isMissing ? "not-found" : "unavailable" };
  }
}

/** Runtime, full genre names and trailer for a hero slide — one request. */
export async function getFeatured(item: MediaItem): Promise<FeaturedItem | null> {
  if (!Number.isSafeInteger(item.id) || item.id <= 0) return null;
  try {
    const data = await get<RawDetails>(`/${item.mediaType}/${item.id}`, {
      language: "en-US",
      append_to_response: "videos",
    });
    return {
      item,
      genres: (data.genres ?? [])
        .map((genre) => sanitizeText(genre.name, 100))
        .filter(Boolean)
        .slice(0, 10),
      runtime: typeof data.runtime === "number" ? data.runtime : data.episode_run_time?.[0] ?? null,
      trailerKey: pickTrailer(data.videos?.results ?? []),
    };
  } catch {
    return null;
  }
}

export async function getRecommendations(mediaType: MediaType, id: number): Promise<MediaItem[]> {
  if (!Number.isSafeInteger(id) || id <= 0) return [];
  try {
    const data = await get<RawList>(`/${mediaType}/${id}/recommendations`, { language: "en-US", page: 1 });
    return toPage(data, 1, mediaType).results.slice(0, 20);
  } catch {
    return [];
  }
}

export async function getPerson(id: number): Promise<Person | null> {
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) return null;
  try {
    const data = await get<RawPerson>(`/person/${id}`, {
      language: "en-US",
      append_to_response: "combined_credits",
    });
    const knownFor = (data.combined_credits?.cast ?? [])
      .slice(0, 500)
      .filter(
        (credit) =>
          isMediaType(credit.media_type) &&
          Number.isSafeInteger(credit.id) &&
          (credit.id as number) > 0,
      )
      .filter((credit) => Boolean(safeImagePath(credit.poster_path) || safeImagePath(credit.backdrop_path)))
      .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))
      .slice(0, 12)
      .map((credit) => toMediaItem(credit, "movie"));
    return {
      id: data.id ?? id,
      name: sanitizeText(data.name, 200) || "Unknown",
      biography: data.biography ? sanitizeText(data.biography, 20_000) || null : null,
      birthday: data.birthday ? sanitizeText(data.birthday, 20) || null : null,
      placeOfBirth: data.place_of_birth ? sanitizeText(data.place_of_birth, 200) || null : null,
      profilePath: safeImagePath(data.profile_path),
      knownForDepartment: data.known_for_department
        ? sanitizeText(data.known_for_department, 100) || null
        : null,
      knownFor,
    };
  } catch {
    return null;
  }
}
