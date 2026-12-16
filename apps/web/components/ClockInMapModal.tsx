"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  X,
  MapPin,
  Loader2,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Minus,
  Crosshair,
  Navigation,
} from "lucide-react";
import { haversineDistanceM } from "@realty-smartz/shared";
import {
  acquirePunchFix,
  clearStoredPunchFix,
  geolocationErrorMessage,
  getServerAdjustedFixTimestamp,
  type PunchFix,
} from "@/lib/geolocation";
import { getNativeMockLocationFlag } from "@/lib/native-duty-tracking";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { cn } from "@/lib/utils";

export interface GeofenceSite {
  source: string;
  name: string;
  lat: number;
  lng: number;
  radiusM: number;
}

export interface ClockInPayload {
  lat: number;
  lng: number;
  address: string;
  accuracyM: number;
  fixTimestamp: Date;
  isMockLocation: boolean;
}

interface ClockInMapModalProps {
  open: boolean;
  sites: GeofenceSite[];
  submitting: boolean;
  onClose: () => void;
  onConfirmClockIn: (payload: ClockInPayload) => Promise<void>;
  onLocationDenied?: () => void;
}

const TILE_SIZE = 256;

function latToWorldY(lat: number, zoom: number): number {
  const sin = Math.sin((lat * Math.PI) / 180);
  const clamped = Math.min(Math.max(sin, -0.9999), 0.9999);
  const scale = TILE_SIZE * Math.pow(2, zoom);
  return (0.5 - Math.log((1 + clamped) / (1 - clamped)) / (4 * Math.PI)) * scale;
}

function lngToWorldX(lng: number, zoom: number): number {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  return ((lng + 180) / 360) * scale;
}

function metersToPixels(meters: number, lat: number, zoom: number): number {
  const metersPerPx =
    (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
  return metersPerPx > 0 ? meters / metersPerPx : 0;
}

function computeAccuracyAllowanceM(accuracyM?: number | null): number {
  if (typeof accuracyM !== "number" || !Number.isFinite(accuracyM) || accuracyM <= 0) {
    return 20;
  }
  return accuracyM <= 60 ? Math.min(accuracyM, 45) : Math.min(accuracyM, 160);
}

function chooseInitialZoom(distanceM: number, radiusM: number): number {
  const spanM = Math.max(radiusM * 2.5, distanceM * 2.4, 400);
  if (spanM <= 650) return 16;
  if (spanM <= 1300) return 15;
  if (spanM <= 2600) return 14;
  if (spanM <= 5500) return 13;
  if (spanM <= 11000) return 12;
  return 11;
}

export function ClockInMapModal({
  open,
  sites,
  submitting,
  onClose,
  onConfirmClockIn,
  onLocationDenied,
}: ClockInMapModalProps) {
  useBodyScrollLock(open);

  const [mounted, setMounted] = useState(false);
  const [fix, setFix] = useState<PunchFix | null>(null);
  const [isMockLocation, setIsMockLocation] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(16);
  const [tileFallback, setTileFallback] = useState(false);
  const [viewport, setViewport] = useState({ width: 420, height: 300 });
  const mapBoxRef = useRef<HTMLDivElement | null>(null);
  const zoomInitializedRef = useRef(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const fetchLiveFix = useCallback(
    async (forceFresh = true) => {
      setLocating(true);
      setError("");
      try {
        if (forceFresh) clearStoredPunchFix();
        const nextFix = await acquirePunchFix({ forceFresh });
        const mock = await getNativeMockLocationFlag(nextFix);
        setFix(nextFix);
        setIsMockLocation(mock);
        if (mock) {
          setError("Mock location detected. Please turn off fake GPS to clock in.");
        }
      } catch (err: unknown) {
        if ((err as { code?: number })?.code === 1) {
          onLocationDenied?.();
          setError("Location permission denied. Please enable GPS.");
        } else {
          setError(geolocationErrorMessage(err));
        }
      } finally {
        setLocating(false);
      }
    },
    [onLocationDenied]
  );

  useEffect(() => {
    if (!open) {
      zoomInitializedRef.current = false;
      setFix(null);
      setError("");
      return;
    }
    void fetchLiveFix(true);
  }, [open, fetchLiveFix]);

  useEffect(() => {
    if (!open || !mapBoxRef.current) return;
    const el = mapBoxRef.current;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    updateSize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateSize) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [open]);

  const geofenceEval = useMemo(() => {
    if (sites.length === 0) {
      return {
        withinGeofence: true,
        matched: null as GeofenceSite | null,
        nearest: null as GeofenceSite | null,
        distanceM: 0,
        siteStates: [] as Array<{ site: GeofenceSite; distanceM: number; within: boolean }>,
      };
    }

    if (!fix) {
      return {
        withinGeofence: false,
        matched: null as GeofenceSite | null,
        nearest: sites[0],
        distanceM: 0,
        siteStates: sites.map((site) => ({ site, distanceM: 0, within: false })),
      };
    }

    const allowanceM = computeAccuracyAllowanceM(fix.accuracy);
    let nearest = sites[0];
    let nearestDist = haversineDistanceM(fix.lat, fix.lng, nearest.lat, nearest.lng);
    let matched: GeofenceSite | null = null;
    let matchedDist = Number.POSITIVE_INFINITY;

    const siteStates = sites.map((site) => {
      const d = haversineDistanceM(fix.lat, fix.lng, site.lat, site.lng);
      const effectiveR = site.radiusM + allowanceM;
      const within = d <= effectiveR;
      if (d < nearestDist) {
        nearest = site;
        nearestDist = d;
      }
      if (within) {
        if (!matched || (site.source === "OFFICE" && matched.source !== "OFFICE") || d < matchedDist) {
          matched = site;
          matchedDist = d;
        }
      }
      return { site, distanceM: d, within };
    });

    return {
      withinGeofence: matched != null,
      matched,
      nearest,
      distanceM: matched ? matchedDist : nearestDist,
      siteStates,
    };
  }, [fix, sites]);

  useEffect(() => {
    if (!open || zoomInitializedRef.current) return;
    if (fix && geofenceEval.nearest) {
      zoomInitializedRef.current = true;
      setZoom(chooseInitialZoom(geofenceEval.distanceM, geofenceEval.nearest.radiusM));
    } else if (sites[0]) {
      setZoom(16);
    }
  }, [open, fix, geofenceEval.distanceM, geofenceEval.nearest, sites]);

  const mapCenter = useMemo(() => {
    const primarySite = geofenceEval.matched ?? geofenceEval.nearest ?? sites[0] ?? null;
    if (fix && primarySite) {
      return {
        lat: (fix.lat + primarySite.lat) / 2,
        lng: (fix.lng + primarySite.lng) / 2,
      };
    }
    if (fix) return { lat: fix.lat, lng: fix.lng };
    if (primarySite) return { lat: primarySite.lat, lng: primarySite.lng };
    return { lat: 28.4595, lng: 77.0266 };
  }, [fix, geofenceEval.matched, geofenceEval.nearest, sites]);

  const mapProjection = useMemo(() => {
    const centerWorldX = lngToWorldX(mapCenter.lng, zoom);
    const centerWorldY = latToWorldY(mapCenter.lat, zoom);
    const halfW = viewport.width / 2;
    const halfH = viewport.height / 2;

    const project = (lat: number, lng: number) => ({
      x: halfW + (lngToWorldX(lng, zoom) - centerWorldX),
      y: halfH + (latToWorldY(lat, zoom) - centerWorldY),
    });

    const minTileX = Math.floor((centerWorldX - halfW) / TILE_SIZE);
    const maxTileX = Math.floor((centerWorldX + halfW) / TILE_SIZE);
    const minTileY = Math.floor((centerWorldY - halfH) / TILE_SIZE);
    const maxTileY = Math.floor((centerWorldY + halfH) / TILE_SIZE);
    const tileCount = Math.pow(2, zoom);

    const tiles: Array<{ key: string; left: number; top: number; url: string }> = [];
    for (let tx = minTileX; tx <= maxTileX; tx++) {
      for (let ty = minTileY; ty <= maxTileY; ty++) {
        if (ty < 0 || ty >= tileCount) continue;
        const wrappedX = ((tx % tileCount) + tileCount) % tileCount;
        const left = halfW + (tx * TILE_SIZE - centerWorldX);
        const top = halfH + (ty * TILE_SIZE - centerWorldY);
        const url = tileFallback
          ? `https://tile.openstreetmap.org/${zoom}/${wrappedX}/${ty}.png`
          : `https://basemaps.cartocdn.com/rastertiles/voyager/${zoom}/${wrappedX}/${ty}.png`;
        tiles.push({ key: `${zoom}-${tx}-${ty}-${tileFallback ? "osm" : "carto"}`, left, top, url });
      }
    }

    return { project, tiles };
  }, [mapCenter.lat, mapCenter.lng, zoom, viewport.width, viewport.height, tileFallback]);

    const roundedDistance = Math.round(geofenceEval.distanceM);
    const isInside = Boolean(fix && !isMockLocation && geofenceEval.withinGeofence);

    const handleClockInClick = async () => {
      if (submitting || locating) return;
      if (!fix) {
        void fetchLiveFix(true);
        return;
      }
      if (isMockLocation) {
        setError("Mock location detected. Please turn off fake GPS to clock in.");
        return;
      }
      if (!geofenceEval.withinGeofence) {
        setError(`You are outside the boundary (~${roundedDistance}m away).`);
        return;
      }

      setError("");
      let activeFix = fix;
      if (Date.now() - activeFix.timestamp > 120_000) {
        clearStoredPunchFix();
        try {
          activeFix = await acquirePunchFix({ forceFresh: true });
          setFix(activeFix);
        } catch (err: unknown) {
          setError(geolocationErrorMessage(err));
          return;
        }
      }

      try {
        await onConfirmClockIn({
          lat: activeFix.lat,
          lng: activeFix.lng,
          address: `${activeFix.lat.toFixed(5)}, ${activeFix.lng.toFixed(5)}`,
          accuracyM: activeFix.accuracy,
          fixTimestamp: getServerAdjustedFixTimestamp(activeFix.timestamp),
          isMockLocation,
        });
      } catch (err: unknown) {
        setError(geolocationErrorMessage(err));
      }
    };

    if (!open || !mounted) return null;

    const userPoint = fix ? mapProjection.project(fix.lat, fix.lng) : null;
    const boundaryRadiusM = Math.round(geofenceEval.nearest?.radiusM ?? 200);

  const modalContent = (
        <div
          className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Clock In Map"
        >
          <div className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl border border-[var(--line)] bg-[var(--bg)] text-[var(--ink)] shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
            {/* Header */}
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[var(--line)] bg-[var(--card)]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={cn(
                      "w-8 h-8 rounded-full flex items-center justify-center shrink-0",
                      !fix
                        ? "bg-[var(--soft)] text-[var(--accent)]"
                        : isInside
                          ? "bg-emerald-500/15 text-emerald-600"
                          : "bg-rose-500/15 text-rose-600"
                    )}
                  >
                    <MapPin className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-bold text-[var(--ink)] truncate">Clock In</h3>
                    <p className="text-[11px] text-[var(--muted)] truncate">
                      {geofenceEval.nearest
                      ? `${geofenceEval.nearest.name} · ${boundaryRadiusM}m`
                  : "Office location"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={submitting}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--soft)] transition-colors cursor-pointer disabled:opacity-40"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Status Bar */}
              <div
                className={cn(
                  "px-4 py-2 border-b border-[var(--line)] flex items-center gap-2 text-[12px] font-semibold",
                  locating && !fix
                    ? "bg-[var(--soft)] text-[var(--muted)]"
                    : isInside
                      ? "bg-emerald-500/10 text-emerald-700"
                      : "bg-rose-500/10 text-rose-700"
                )}
              >
          {locating && !fix ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span>Getting your location…</span>
                  </>
                ) : isInside ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                    <span className="truncate">Inside boundary · {roundedDistance}m</span>
                  </>
                ) : fix ? (
                  <>
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                    <span className="truncate">Outside boundary · {roundedDistance}m away</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                    <span>Location unavailable</span>
                  </>
                )}
              </div>

              {/* Interactive Geofence Map */}
              <div
                ref={mapBoxRef}
                className="relative w-full h-[300px] sm:h-[330px] overflow-hidden bg-[#eef2f5] select-none"
                style={{
                  backgroundImage:
                    "linear-gradient(to right, rgba(0,0,0,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(0,0,0,0.04) 1px, transparent 1px)",
                  backgroundSize: "32px 32px",
                }}
              >
                {/* Street Map Tiles */}
                {mapProjection.tiles.map((t) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={t.key}
                    src={t.url}
                    alt=""
                    draggable={false}
                    referrerPolicy="no-referrer"
                    onError={() => {
                      if (!tileFallback) setTileFallback(true);
                    }}
                    className="absolute pointer-events-none max-w-none"
                    style={{
                      width: TILE_SIZE,
                      height: TILE_SIZE,
                      left: t.left,
                      top: t.top,
                    }}
                  />
                ))}

                {/* Geofence Circles & Line SVG */}
                <svg
                  className="absolute inset-0 w-full h-full pointer-events-none"
                  viewBox={`0 0 ${viewport.width} ${viewport.height}`}
                >
                  {geofenceEval.siteStates.map(({ site, within }, idx) => {
                    const pt = mapProjection.project(site.lat, site.lng);
                    const radiusPx = Math.max(18, metersToPixels(site.radiusM, site.lat, zoom));
                    // Boundary green if inside, red if outside
                    const strokeColor = within ? "#16A34A" : "#DC2626";
                    const fillColor = within ? "rgba(22, 163, 74, 0.16)" : "rgba(220, 38, 38, 0.15)";
                    return (
                <circle
                  key={`${site.name}-${idx}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={radiusPx}
                  fill={fillColor}
                  stroke={strokeColor}
                  strokeWidth={2.5}
                  strokeDasharray={within ? undefined : "6 4"}
                />
                    );
                  })}

                    { userPoint &&
                    geofenceEval.nearest &&
                    (() => {
                      const sitePt = mapProjection.project(
                        geofenceEval.nearest.lat,
                        geofenceEval.nearest.lng
                      );
                      return (
                        <line
                          x1={userPoint.x}
                          y1={userPoint.y}
                          x2={sitePt.x}
                          y2={sitePt.y}
                          stroke={isInside ? "#16A34A" : "#DC2626"}
                          strokeWidth={1.75}
                          strokeDasharray="4 4"
                          opacity={0.75}
                        />
                      );
              })()}
                </svg>

                {/* Site Center Pins */}
                {geofenceEval.siteStates.map(({ site, within }, idx) => {
                  const pt = mapProjection.project(site.lat, site.lng);
                  return (
                    <div
                      key={`pin-${site.name}-${idx}`}
                      className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none flex flex-col items-center"
                      style={{ left: pt.x, top: pt.y }}
                    >
                      <div
                        className={cn(
                          "w-7 h-7 rounded-full border-2 border-white shadow-md flex items-center justify-center text-white",
                          within ? "bg-emerald-600" : "bg-rose-600"
                        )}
                      >
                        <MapPin className="w-3.5 h-3.5" />
                      </div>
                      <span className="mt-1 px-1.5 py-0.5 rounded bg-white/95 text-[10px] font-bold text-neutral-800 shadow-sm border border-neutral-200 whitespace-nowrap">
                        {site.name}
                      </span>
                    </div>
                  );
                })}

                {/* User Live Blue Pin */}
                {userPoint && (
                  <div
                    className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none flex flex-col items-center"
                    style={{ left: userPoint.x, top: userPoint.y }}
                  >
                    <span className="relative flex h-5 w-5 items-center justify-center">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-500 opacity-50" />
                      <span className="relative inline-flex rounded-full h-4 w-4 bg-blue-600 border-2 border-white shadow-md" />
                    </span>
                    <span className="mt-1 px-1.5 py-0.5 rounded bg-blue-600 text-[10px] font-bold text-white shadow-sm whitespace-nowrap flex items-center gap-1">
                      <Navigation className="w-2.5 h-2.5" />
                      You
                    </span>
                  </div>
                )}

                    {/* Legend */}
                    <div className="absolute top-2.5 left-2.5 z-10 flex items-center gap-2.5 rounded-lg bg-white/92 backdrop-blur-xs px-2.5 py-1 text-[10px] font-semibold text-neutral-700 border border-neutral-200 shadow-xs">
                      <span className="flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
                      Inside
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-600 inline-block" />
                  Outside
                </span>
              </div>

              {/* Zoom Controls */}
              <div className="absolute top-2.5 right-2.5 z-10 flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(18, z + 1))}
                  className="w-8 h-8 rounded-lg bg-white/95 border border-neutral-200 shadow-xs flex items-center justify-center text-neutral-700 hover:bg-neutral-50 cursor-pointer"
                  title="Zoom in"
                  aria-label="Zoom in"
                >
                  <Plus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(10, z - 1))}
                  className="w-8 h-8 rounded-lg bg-white/95 border border-neutral-200 shadow-xs flex items-center justify-center text-neutral-700 hover:bg-neutral-50 cursor-pointer"
                  title="Zoom out"
                  aria-label="Zoom out"
                >
                  <Minus className="w-4 h-4" />
                </button>
                {geofenceEval.nearest && (
                  <button
                    type="button"
                    onClick={() =>
                      setZoom(
                        chooseInitialZoom(
                          geofenceEval.distanceM,
                          geofenceEval.nearest?.radiusM ?? 200
                        )
                      )
                    }
                    className="w-8 h-8 rounded-lg bg-white/95 border border-neutral-200 shadow-xs flex items-center justify-center text-neutral-700 hover:bg-neutral-50 cursor-pointer"
                    title="Center map"
                    aria-label="Center map"
                  >
                    <Crosshair className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

              {/* Footer Actions */}
              <div className="p-4 space-y-2.5 bg-[var(--card)] border-t border-[var(--line)]">
                {error && (
                    <div className="rounded-[4px] bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-[12px] font-medium text-rose-700 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                      <span>{error}</span>
                    </div>
          )}

                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => void fetchLiveFix(true)}
                        disabled={locating || submitting}
                        className="h-11 px-3.5 rounded-[4px] border border-[var(--line)] bg-[var(--bg)] hover:bg-[var(--soft)] text-[13px] font-semibold text-[var(--ink)] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        <RefreshCw className={cn("w-4 h-4", locating && "animate-spin text-[var(--accent)]")} />
                        <span>Refresh</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleClockInClick()}
                        disabled={submitting || locating}
                        className={cn(
                "flex-1 h-11 rounded-[4px] text-white text-[14px] font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed",
                          isInside
                            ? "bg-emerald-600 hover:bg-emerald-700"
                  : fix
                      ? "bg-rose-600 hover:bg-rose-700"
                      : "bg-[var(--accent)]"
              )}
            >
                      {submitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Clocking In…</span>
                        </>
                      ) : locating && !fix ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Locating…</span>
                        </>
                      ) : (
                <span>Clock In</span>
                      )}
                    </button>
                  </div>
        </div>
            </div>
          </div>
          );

          return createPortal(modalContent, document.body);
}
