import { useEffect, useState } from 'react';

export type PerformanceTier = 'high' | 'balanced' | 'low';

export interface DevicePerformanceProfile {
  tier: PerformanceTier;
  webglSupported: boolean;
  isMobileViewport: boolean;
  maxDpr: number;
  ribbonTubularSegments: number;
  allow3DAnimation: boolean;
}

function checkWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl') || canvas.getContext('experimental-webgl'))
    );
  } catch {
    return false;
  }
}

export function useReducedMotionPreference(manualOverride: boolean | null = null) {
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setSystemReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const prefersReducedMotion =
    manualOverride !== null ? manualOverride : systemReducedMotion;

  return { prefersReducedMotion, systemReducedMotion };
}

export function useDevicePerformanceProfile(
  prefersReducedMotion: boolean
): DevicePerformanceProfile {
  const [profile, setProfile] = useState<DevicePerformanceProfile>(() =>
    computeProfile(prefersReducedMotion)
  );

  useEffect(() => {
    const update = () => setProfile(computeProfile(prefersReducedMotion));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [prefersReducedMotion]);

  return profile;
}

function computeProfile(prefersReducedMotion: boolean): DevicePerformanceProfile {
  if (typeof window === 'undefined') {
    return {
      tier: 'balanced',
      webglSupported: true,
      isMobileViewport: false,
      maxDpr: 1.5,
      ribbonTubularSegments: 72,
      allow3DAnimation: !prefersReducedMotion,
    };
  }

  const webglSupported = checkWebGL();
  const isMobileViewport = window.innerWidth < 768;
  const cores = navigator.hardwareConcurrency || 4;
  const memoryGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory || 4;

  let tier: PerformanceTier = 'high';
  if (!webglSupported || cores <= 2 || memoryGb <= 2) {
    tier = 'low';
  } else if (isMobileViewport || cores <= 4 || memoryGb <= 4) {
    tier = 'balanced';
  }

  return {
    tier,
    webglSupported,
    isMobileViewport,
    maxDpr: tier === 'high' ? 1.5 : 1,
    ribbonTubularSegments: tier === 'high' ? 96 : tier === 'balanced' ? 56 : 32,
    allow3DAnimation: !prefersReducedMotion && webglSupported && tier !== 'low',
  };
}
