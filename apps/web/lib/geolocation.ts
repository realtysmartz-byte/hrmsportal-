import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { getNativePunchFix } from "@/lib/native-duty-tracking";

export type GeoPlace = {
  name: string;
  address: string;
  lat: number;
  lng: number;
};

export type StoredFix = {
  lat: number;
  lng: number;
  accuracy: number | null;
  timestamp: number;
};

export type PunchFix = StoredFix & { accuracy: number };

const FIX_MAX_AGE_MS = 60_000; // 60s prewarmed fix resolves in 0ms
const HARD_FIX_MAX_AGE_MS = 3 * 60_000; // Fast paths prefer fresh fixes <= 3 minutes old
const RESCUE_FIX_MAX_AGE_MS = 8 * 60_000; // Rescue fallback accepts up to 8m stationary indoor OS fix (server allows 10m)
const WATCH_BUDGET_MS = 4500; // 4.5s GPS watch budget so indoor hardware GPS locks before coarse fallback
const GOOD_ACCURACY_M = 100; // Resolve immediately on any normal indoor GPS/Wi-Fi fix (<=100m)

let latestFix: StoredFix | null = null;
let watchId: number | null = null;
let prewarmStarted = false;
let prewarmUsers = 0;
let permissionStatus: PermissionStatus | null = null;
let permissionChangeHandler: (() => void) | null = null;
let serverClockOffsetMs = 0;
let hasServerClockReference = false;

const geocodeCache = new Map<string, GeoPlace>();

export function setServerTimeReference(serverTime: Date | string) {
  const serverTimestamp = new Date(serverTime).getTime();
  if (!Number.isFinite(serverTimestamp)) return;
  serverClockOffsetMs = serverTimestamp - Date.now();
  hasServerClockReference = true;
}

export function getServerAdjustedFixTimestamp(fixTimestamp: number): Date {
  return new Date(
    fixTimestamp + (hasServerClockReference ? serverClockOffsetMs : 0)
  );
}

export function isGoogleMapsLink(text: string): boolean {
  return /^https?:\/\/(?:(?:www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(
    text.trim()
  );
}

/** Link results without a place name come back labelled "Pinned location [...]". */
export function isUnnamedPin(name: string): boolean {
  return /^Pinned location \[/.test(name);
}

function cacheKey(lat: number, lng: number) {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`;
}

export async function reverseGeocodePlace(
  lat: number,
  lng: number
): Promise<GeoPlace> {
  const key = cacheKey(lat, lng);
  const hit = geocodeCache.get(key);
  if (hit) return hit;

  const coords = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `/api/geocode?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
      { signal: controller.signal }
    );
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = (await res.json()) as Partial<GeoPlace>;
      const place = {
        name: data.name || coords,
        address: data.address || coords,
        lat,
        lng,
      };
      geocodeCache.set(key, place);
      return place;
    }
  } catch (e) {
    console.warn("[geolocation] Reverse geocode failed:", e);
  }

  return { name: coords, address: coords, lat, lng };
}

function storeFix(pos: GeolocationPosition) {
  latestFix = {
    lat: pos.coords.latitude,
    lng: pos.coords.longitude,
    accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
    timestamp: pos.timestamp || Date.now(),
  };
}

function isUsablePunchFix(
  fix: StoredFix | null,
  maxAgeMs = HARD_FIX_MAX_AGE_MS
): fix is PunchFix {
  if (!fix) return false;
  const ageMs = Date.now() - fix.timestamp;
  return Boolean(
    fix.accuracy != null &&
    Number.isFinite(fix.accuracy) &&
    fix.accuracy > 0 &&
    fix.accuracy < 50_000 &&
    !(fix.lat === 0 && fix.lng === 0) &&
    Math.abs(fix.lat) <= 90 &&
    Math.abs(fix.lng) <= 180 &&
    Number.isFinite(fix.timestamp) &&
    ageMs >= -60_000 &&
    ageMs <= maxAgeMs
  );
}

export function clearStoredPunchFix() {
  latestFix = null;
}

export function getStoredPunchFix(): StoredFix | null {
  if (!latestFix) return null;
  const age = Date.now() - latestFix.timestamp;
  if (age < 0 || age > FIX_MAX_AGE_MS) return null;
  return latestFix;
}

function startPrewarmWatch() {
  if (
    prewarmStarted ||
    prewarmUsers === 0 ||
    permissionStatus?.state === "denied" ||
    typeof navigator === "undefined" ||
    !navigator.geolocation
  ) {
    return;
  }
  prewarmStarted = true;

  navigator.geolocation.getCurrentPosition(
    storeFix,
    () => { },
    { enableHighAccuracy: true, maximumAge: 30_000, timeout: 5_000 }
  );

  watchId = navigator.geolocation.watchPosition(
    storeFix,
    () => { },
    { enableHighAccuracy: true, maximumAge: 15_000, timeout: 5_000 }
  );
}

/** Pre-warm GPS silently on mount so punch tap is instant. */
export function startPunchLocationPrewarm() {
  if (typeof window === "undefined" || !navigator.geolocation) return;
  prewarmUsers += 1;
  if (prewarmUsers > 1) return;

  // Background quick attempt + native APK fix prewarm (up to 3m old native OS fix)
  void getNativePunchFix(3 * 60_000).then((nativeFix) => {
    if (nativeFix && isUsablePunchFix(nativeFix, 3 * 60_000) && !latestFix) {
      latestFix = nativeFix;
    }
  });
  try {
    navigator.geolocation.getCurrentPosition(
      storeFix,
      () => { },
      { enableHighAccuracy: false, maximumAge: 30_000, timeout: 2_000 }
    );
  } catch { }

  if (!navigator.permissions?.query) {
    permissionStatus = { state: "granted" } as PermissionStatus;
    startPrewarmWatch();
    return;
  }
  void navigator.permissions
    .query({ name: "geolocation" })
    .then((status) => {
      if (prewarmUsers === 0) return;
      permissionStatus = status;
      permissionChangeHandler = () => {
        if (permissionStatus?.state !== "denied") {
          startPrewarmWatch();
        } else {
          stopPrewarmWatch();
        }
      };
      status.addEventListener("change", permissionChangeHandler);
      if (status.state !== "denied") {
        startPrewarmWatch();
      }
    })
    .catch(() => {
      permissionStatus = { state: "granted" } as PermissionStatus;
      startPrewarmWatch();
    });
}

function stopPrewarmWatch() {
  prewarmStarted = false;
  if (watchId != null && typeof navigator !== "undefined" && navigator.geolocation) {
    navigator.geolocation.clearWatch(watchId);
  }
  watchId = null;
}

export function stopPunchLocationPrewarm() {
  prewarmUsers = Math.max(0, prewarmUsers - 1);
  if (prewarmUsers > 0) return;
  stopPrewarmWatch();
  if (permissionStatus && permissionChangeHandler) {
    permissionStatus.removeEventListener("change", permissionChangeHandler);
  }
  permissionStatus = null;
  permissionChangeHandler = null;
}

/**
 * Punch tap: instantaneous if cached within 60s, else live high-accuracy GPS fix.
 * Pass forceFresh: true to refresh live hardware/fused fix.
 */
export function acquirePunchFix(options?: { forceFresh?: boolean }): Promise<PunchFix> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !navigator.geolocation) {
      reject(new Error("Geolocation is not supported by this browser"));
      return;
    }

    if (!options?.forceFresh) {
      const cached = getStoredPunchFix();
      if (isUsablePunchFix(cached) && cached.accuracy <= GOOD_ACCURACY_M) {
        resolve(cached);
        return;
      }
    }

    const cachedInitial = getStoredPunchFix();
    let best: PunchFix | null = !options?.forceFresh && isUsablePunchFix(cachedInitial) ? cachedInitial : null;
    let settled = false;
    let watchTimer: ReturnType<typeof setTimeout> | null = null;
    let id: number | null = null;

    const cleanup = () => {
      if (id != null) navigator.geolocation.clearWatch(id);
      if (watchTimer != null) clearTimeout(watchTimer);
    };

    // Fast-path 0: Native Android Fused/LocationManager fix in parallel (instant in APK)
    void getNativePunchFix(options?.forceFresh ? 15_000 : 120_000).then((nativeFix) => {
      if (settled || !nativeFix || !isUsablePunchFix(nativeFix, options?.forceFresh ? 120_000 : HARD_FIX_MAX_AGE_MS)) return;
      if (!best || (nativeFix.accuracy != null && best.accuracy != null && nativeFix.accuracy < best.accuracy)) {
        best = nativeFix;
        latestFix = nativeFix;
      }
      if (nativeFix.accuracy != null && nativeFix.accuracy <= GOOD_ACCURACY_M) {
        settled = true;
        cleanup();
        resolve(nativeFix);
      }
    });

    // Fast-path 1: Quick current position (high-accuracy)
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const fix: StoredFix = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
            timestamp: pos.timestamp || Date.now(),
          };
          if (!isUsablePunchFix(fix)) return;
          storeFix(pos);
          if (!best || (fix.accuracy != null && best.accuracy != null && fix.accuracy < best.accuracy)) {
            best = fix;
          }
          if (fix.accuracy != null && fix.accuracy <= GOOD_ACCURACY_M) {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(fix);
          }
        },
        () => { },
        { enableHighAccuracy: true, maximumAge: options?.forceFresh ? 0 : 15_000, timeout: 2500 }
      );
    } catch { }

    // Fast-path 1b: Instant Wi-Fi/network fallback for indoor APK WebView if GPS is slow
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const fix: StoredFix = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
            timestamp: pos.timestamp || Date.now(),
          };
          if (!isUsablePunchFix(fix)) return;
          if (!best || (fix.accuracy != null && best.accuracy != null && fix.accuracy < best.accuracy)) {
            best = fix;
            storeFix(pos);
          }
        },
        () => { },
        { enableHighAccuracy: false, maximumAge: options?.forceFresh ? 0 : 30_000, timeout: 2000 }
      );
    } catch { }

    // Fast-path 2: High-accuracy hardware GPS watch
    id = navigator.geolocation.watchPosition(
      (pos) => {
        const fix: StoredFix = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
          timestamp: pos.timestamp || Date.now(),
        };
        if (!isUsablePunchFix(fix)) return;
        storeFix(pos);
        if (!best || (fix.accuracy != null && best.accuracy != null && fix.accuracy < best.accuracy)) {
          best = fix;
        }
        if (fix.accuracy != null && fix.accuracy <= GOOD_ACCURACY_M) {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(fix);
        }
      },
      (err) => {
        if (settled) return;
        if (err.code === 1) {
          settled = true;
          cleanup();
          reject(err);
        }
      },
      { enableHighAccuracy: true, maximumAge: options?.forceFresh ? 0 : 10_000, timeout: 3500 }
    );

    watchTimer = setTimeout(() => {
      if (settled) return;
      if (best) {
        settled = true;
        cleanup();
        resolve(best);
        return;
      }

      // Rescue fallback: race native LocationManager fix + relaxed browser cache (strictly < 8 min old!)
      let rescueDone = false;
      const finishRescue = (fix: PunchFix | null) => {
        if (rescueDone || settled) return;
        if (fix && isUsablePunchFix(fix, RESCUE_FIX_MAX_AGE_MS)) {
          rescueDone = true;
          settled = true;
          cleanup();
          latestFix = fix;
          resolve(fix);
        }
      };

      void getNativePunchFix(RESCUE_FIX_MAX_AGE_MS).then((nativeFix) => {
        if (nativeFix && isUsablePunchFix(nativeFix, RESCUE_FIX_MAX_AGE_MS)) finishRescue(nativeFix);
      });

      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const fix: StoredFix = {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 100,
              timestamp: pos.timestamp || Date.now(),
            };
            if (isUsablePunchFix(fix, RESCUE_FIX_MAX_AGE_MS)) finishRescue(fix);
          },
          () => { },
          { enableHighAccuracy: false, maximumAge: RESCUE_FIX_MAX_AGE_MS, timeout: 2500 }
        );
      } catch { }

      setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        if (best) resolve(best);
        else {
          reject(
            Object.assign(new Error("Location unavailable. Please make sure device GPS is on and try again."), { code: 2 })
          );
        }
      }, 2000);
    }, WATCH_BUDGET_MS);
  });
}

/** @deprecated Prefer acquirePunchFix — kept for non-punch soft GPS reads */
export function getPunchPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !navigator.geolocation) {
      reject(new Error("Geolocation is not supported by this browser"));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      timeout: 5000,
      maximumAge: 120_000,
    });
  });
}

/** Soft GPS for badges/pings — reliable fallback for indoor Android WebView */
export function getCurrentPosition(fresh = false): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !navigator.geolocation) {
      reject(new Error("Geolocation is not supported by this browser"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      resolve,
      () => {
        // Fallback: relax maximumAge so indoor Wi-Fi/network position resolves
        navigator.geolocation.getCurrentPosition(
          resolve,
          reject,
          {
            enableHighAccuracy: false,
            timeout: 5_000,
            maximumAge: 60_000,
          }
        );
      },
      {
        enableHighAccuracy: true,
        timeout: 6_000,
        maximumAge: fresh ? 10_000 : 60_000,
      }
    );
  });
}

export function geolocationErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as GeolocationPositionError).code;
    if (code === 1) {
      return "Location permission denied. Please allow location access in your device or browser settings to check in/out.";
    }
    if (code === 2) {
      return "Location unavailable. Please try again.";
    }
    if (code === 3) {
      return "Location request timed out. Please try again.";
    }
  }
  if (err instanceof Error) return userFacingErrorMessage(err);
  return "Unable to get your location";
}
