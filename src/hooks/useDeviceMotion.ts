'use client';

import { useRef, useEffect, useCallback, useState } from 'react';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Gravity vector in Normalized Device Coordinate (NDC) units.
 *
 * Both axes are in the range [-1, 1] (same space as mouse NDC):
 *   - x: -1 = tilted hard left,  +1 = tilted hard right
 *   - y: -1 = tilted hard forward (top away),  +1 = tilted hard backward (top toward user)
 *
 * Derived from DeviceOrientationEvent beta (front-back) and gamma (left-right)
 * tilt angles. A gamma of ±45° maps to ±1 NDC; same for beta offset from 90°.
 */
export interface GravityNDC {
  x: number;
  y: number;
}

/**
 * iOS 13+ exposes DeviceOrientationEvent.requestPermission as a static method.
 * This interface narrows the type so TypeScript won't complain about the
 * existence of the static method (it's non-standard / not in lib.dom.d.ts).
 */
interface DeviceOrientationEventWithPermission extends EventTarget {
  requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
}

/**
 * Permission state for the DeviceOrientation API.
 *
 * - 'unknown'     : Not yet asked (or non-iOS where no prompt is needed)
 * - 'granted'     : User approved (or Android/desktop — auto-granted)
 * - 'denied'      : User denied the prompt
 * - 'unavailable' : DeviceOrientationEvent not supported at all
 */
export type DeviceMotionPermission = 'unknown' | 'granted' | 'denied' | 'unavailable';

export interface DeviceMotionState {
  /** Current gravity as NDC vector. Safe to read every frame. */
  gravity: GravityNDC;
  /** Whether orientation data is actively being received. */
  isActive: boolean;
}

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Tilt angle (degrees) that maps to full NDC magnitude (1.0).
 *
 * gamma (left-right): ±45° = ±1 NDC. Beyond 45° of roll is an extreme tilt
 * so we clamp — the blob won't "escape" the viewport edge.
 */
const MAX_GAMMA_DEG = 45;

/**
 * Beta deviation (degrees) from the upright-portrait position (90°) that
 * maps to full NDC Y magnitude (1.0).
 *
 * A 45° forward or backward tilt = ±1 NDC.
 */
const MAX_BETA_OFFSET_DEG = 45;

/**
 * Dead zone: ignore tilt below this NDC magnitude (removes sensor jitter when
 * the device is lying flat or held perfectly still).
 */
const DEAD_ZONE = 0.05;

/**
 * Smoothing factor applied to the raw sensor signal each frame.
 * Lower = smoother but more lag. 0.12 feels responsive yet not jittery.
 */
const SMOOTHING = 0.12;

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * useDeviceMotion — reads device tilt orientation and exposes it as an NDC
 * gravity vector, matching the coordinate system used by useMouseNDC.
 *
 * ### Sensor source
 * Uses `DeviceOrientationEvent` beta/gamma angles rather than raw
 * `accelerationIncludingGravity`, because:
 * - Orientation angles are absolute (not affected by linear motion)
 * - beta/gamma map cleanly to intuitive "direction of tilt"
 * - No need to normalise against 9.81 m/s² — angles are already in degrees
 *
 * ### Angle → NDC mapping
 * The device is assumed to be held in portrait orientation:
 *
 * | DeviceOrientation | Physical meaning              | NDC result         |
 * |-------------------|-------------------------------|--------------------|
 * | gamma = 0°        | Phone upright, not rolled     | x = 0              |
 * | gamma = +45°      | Top tilted to the right       | x = +1             |
 * | gamma = -45°      | Top tilted to the left        | x = -1             |
 * | beta  = 90°       | Phone vertical (portrait)     | y = 0              |
 * | beta  = 45°       | Phone tilted forward 45°      | y = -1             |
 * | beta  = 135°      | Phone tilted backward 45°     | y = +1             |
 *
 * This means: tilt right → blobs drift right; tilt toward user → blobs drift up.
 *
 * ### Platform handling
 * | Platform           | Behaviour                                                       |
 * |--------------------|------------------------------------------------------------------|
 * | iOS 13+            | Shows permission prompt on first call to `requestPermission()` |
 * | iOS < 13 / Android | Events fire without a prompt; auto-granted                      |
 * | Desktop            | `DeviceOrientationEvent` absent → state = unavailable           |
 *
 * ### Usage
 * ```tsx
 * const { permission, gravityRef, requestPermission } = useDeviceMotion();
 *
 * // Show "Enable motion" button while permission === 'unknown' on iOS
 * // Read gravityRef.current.gravity inside useFrame for zero-re-render perf
 * ```
 *
 * @returns Object with:
 *   - `permission`         : current permission state (React state — triggers re-render)
 *   - `gravityRef`         : stable ref to latest gravity NDC (read in animation loops)
 *   - `requestPermission`  : call from a user gesture (tap) to trigger iOS prompt
 *   - `isIOS`              : true if running on iOS 13+ (needs explicit prompt)
 */
export function useDeviceMotion() {
  // ── Permission state (React state — UI needs to re-render on change) ──────
  const [permission, setPermission] = useState<DeviceMotionPermission>('unknown');

  // ── Gravity ref (animation loop reads this — zero re-renders) ─────────────
  const gravityRef = useRef<DeviceMotionState>({
    gravity: { x: 0, y: 0 },
    isActive: false,
  });

  // ── Smoothed internal state (avoids jitter without lag) ───────────────────
  const smoothed = useRef<GravityNDC>({ x: 0, y: 0 });

  // ─── Detect iOS 13+ (needs explicit permission request) ──────────────────
  const isIOS = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Check for DeviceOrientationEvent support
    const DeviceOrientationEventCtor = (
      window as unknown as { DeviceOrientationEvent?: DeviceOrientationEventWithPermission }
    ).DeviceOrientationEvent;

    if (!DeviceOrientationEventCtor) {
      // DeviceOrientationEvent not supported (old desktop browser, etc.)
      setPermission('unavailable');
      return;
    }

    // iOS 13+ requires explicit requestPermission() call from a user gesture
    const needsPrompt =
      typeof (DeviceOrientationEventCtor as unknown as { requestPermission?: unknown })
        .requestPermission === 'function';

    isIOS.current = needsPrompt;

    if (!needsPrompt) {
      // Android / older iOS / desktop: events available without a prompt
      setPermission('granted');
    }
    // iOS 13+: stay 'unknown' until requestPermission() is called from a tap
  }, []);

  // ─── Attach / detach event listener ──────────────────────────────────────

  const startListening = useCallback(() => {
    if (typeof window === 'undefined') return;

    const handleOrientation = (event: DeviceOrientationEvent) => {
      // beta:  front-back tilt in degrees [-180, 180]
      //        ~90° when phone held upright in portrait
      //        decreases toward 0 when top tilts away from user (forward)
      //        increases toward 180 when top tilts toward user (backward)
      //
      // gamma: left-right tilt in degrees [-90, 90]
      //        0 = upright, positive = top tilted to the right
      const beta  = event.beta  ?? 90;  // Default to upright (90°) when null
      const gamma = event.gamma ?? 0;   // Default to centered when null

      // ── Map gamma → NDC X ────────────────────────────────────────────────
      // gamma / MAX_GAMMA_DEG stretches ±45° to ±1.
      // Positive gamma (tilt right) → positive NDC X (blobs drift right).
      const ndcX = Math.max(-1, Math.min(1, gamma / MAX_GAMMA_DEG));

      // ── Map beta → NDC Y ─────────────────────────────────────────────────
      // Subtract 90° to get deviation from upright-portrait position.
      // A positive offset means the phone is tilting backward (toward user),
      // which we treat as "gravity pulls blobs upward" (+Y NDC).
      // Negate so forward tilt (beta < 90) = negative Y (blobs drift down).
      const betaOffset = beta - 90;
      const ndcY = Math.max(-1, Math.min(1, -betaOffset / MAX_BETA_OFFSET_DEG));

      // ── Dead zone ────────────────────────────────────────────────────────
      // Ignore tiny values to filter flat-on-table jitter and small tremors.
      const applyDeadZone = (v: number) =>
        Math.abs(v) < DEAD_ZONE ? 0 : v;

      const targetX = applyDeadZone(ndcX);
      const targetY = applyDeadZone(ndcY);

      // ── Exponential moving average ────────────────────────────────────────
      // Blends toward the target each event tick, giving smooth motion
      // without the lag of a fixed-window average.
      smoothed.current.x += (targetX - smoothed.current.x) * SMOOTHING;
      smoothed.current.y += (targetY - smoothed.current.y) * SMOOTHING;

      gravityRef.current.gravity = { ...smoothed.current };
      gravityRef.current.isActive = true;
    };

    window.addEventListener('deviceorientation', handleOrientation, { passive: true });

    // Return cleanup so callers can store it
    return () => {
      window.removeEventListener('deviceorientation', handleOrientation);
      gravityRef.current.isActive = false;
    };
  }, []);

  // Auto-start for non-iOS (already granted after useEffect above sets 'granted')
  useEffect(() => {
    if (permission !== 'granted') return;
    const cleanup = startListening();
    return cleanup;
  }, [permission, startListening]);

  // ─── Public requestPermission (call from a user gesture) ─────────────────

  /**
   * Triggers the iOS 13+ system permission prompt, or immediately confirms
   * permission on platforms that don't require a prompt.
   *
   * **Must be called from a user gesture** (tap/click handler) — browsers
   * block DeviceOrientationEvent.requestPermission() outside of user activation.
   *
   * On non-iOS, this is a no-op that resolves immediately with 'granted'.
   */
  const requestPermission = useCallback(async (): Promise<DeviceMotionPermission> => {
    if (typeof window === 'undefined') return 'unavailable';

    const DeviceOrientationEventCtor = (
      window as unknown as { DeviceOrientationEvent?: DeviceOrientationEventWithPermission }
    ).DeviceOrientationEvent;

    if (!DeviceOrientationEventCtor) {
      setPermission('unavailable');
      return 'unavailable';
    }

    const requestFn = (
      DeviceOrientationEventCtor as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
      }
    ).requestPermission;

    if (typeof requestFn !== 'function') {
      // Not iOS 13+: events already fire without a prompt
      setPermission('granted');
      return 'granted';
    }

    try {
      const result = await requestFn();
      const mapped: DeviceMotionPermission =
        result === 'granted' ? 'granted' : 'denied';
      setPermission(mapped);
      return mapped;
    } catch {
      // requestPermission() called outside a user gesture or other error
      setPermission('denied');
      return 'denied';
    }
  }, []);

  return {
    /** Current permission state. 'unknown' = not yet requested on iOS 13+. */
    permission,
    /** Stable ref to latest gravity NDC — read inside animation loops. */
    gravityRef,
    /**
     * Call from a tap/click handler to request iOS 13+ permission.
     * On Android/desktop this resolves immediately with 'granted'.
     */
    requestPermission,
    /** True on iOS 13+ where an explicit prompt is required. */
    isIOS: isIOS.current,
  };
}
