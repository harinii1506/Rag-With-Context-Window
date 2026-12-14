import { Component, ReactNode, useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { DevicePerformanceProfile } from '../../hooks/useMotionAndDevice';

interface RibbonBackgroundProps {
  deviceProfile: DevicePerformanceProfile;
  prefersReducedMotion: boolean;
  enabled: boolean;
}

class CanvasErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

/**
 * Build a smooth flat architectural ribbon geometry along a 3D Catmull-Rom curve
 * with controlled twist and width taper so lighting creates realistic silk/paper folds.
 */
function createRibbonGeometry(
  points: THREE.Vector3[],
  segments: number,
  width: number,
  twistRadians: number
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.5);
  const frames = curve.computeFrenetFrames(segments, false);
  const radialSegments = 4;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const pt = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    const angle = (t - 0.5) * twistRadians;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    // Rotated ribbon width vector and surface normal
    const widthDir = new THREE.Vector3()
      .addScaledVector(N, cosA)
      .addScaledVector(B, sinA)
      .normalize();
    const surfNormal = new THREE.Vector3()
      .addScaledVector(N, -sinA)
      .addScaledVector(B, cosA)
      .normalize();

    const taper = 0.72 + 0.28 * Math.sin(t * Math.PI);
    const halfW = width * 0.5 * taper;

    for (let j = 0; j <= radialSegments; j++) {
      const s = j / radialSegments;
      const offset = (s - 0.5) * 2 * halfW;
      // Slight gentle cross-arch for realistic paper/silk curl
      const arch = Math.cos((s - 0.5) * Math.PI) * 0.08 * halfW;

      const vx = pt.x + widthDir.x * offset + surfNormal.x * arch;
      const vy = pt.y + widthDir.y * offset + surfNormal.y * arch;
      const vz = pt.z + widthDir.z * offset + surfNormal.z * arch;

      positions.push(vx, vy, vz);
      normals.push(surfNormal.x, surfNormal.y, surfNormal.z);
      uvs.push(t, s);
    }
  }

  const rowStride = radialSegments + 1;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * rowStride + j;
      const b = (i + 1) * rowStride + j;
      const c = (i + 1) * rowStride + (j + 1);
      const d = i * rowStride + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function RibbonScene({
  segments,
  animate,
}: {
  segments: number;
  animate: boolean;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const primaryRef = useRef<THREE.Mesh>(null);
  const secondaryRef = useRef<THREE.Mesh>(null);
  const accentRef = useRef<THREE.Mesh>(null);

  const { primaryGeo, secondaryGeo, accentGeo } = useMemo(() => {
    const pGeo = createRibbonGeometry(
      [
        new THREE.Vector3(-5.8, 3.1, -1.8),
        new THREE.Vector3(-1.8, 1.9, -0.4),
        new THREE.Vector3(1.9, 0.2, 0.6),
        new THREE.Vector3(4.2, -1.5, -0.3),
        new THREE.Vector3(6.6, -2.7, -1.5),
      ],
      segments,
      1.35,
      1.85
    );

    const sGeo = createRibbonGeometry(
      [
        new THREE.Vector3(-4.6, -2.9, -2.2),
        new THREE.Vector3(-1.2, -1.2, -0.8),
        new THREE.Vector3(1.6, 0.7, 0.15),
        new THREE.Vector3(4.4, 2.1, -0.5),
        new THREE.Vector3(6.8, 3.0, -1.9),
      ],
      segments,
      1.05,
      -1.65
    );

    const aGeo = createRibbonGeometry(
      [
        new THREE.Vector3(0.4, 4.1, -2.6),
        new THREE.Vector3(2.2, 1.7, -1.1),
        new THREE.Vector3(3.6, -0.5, -0.6),
        new THREE.Vector3(5.2, -2.8, -1.4),
      ],
      Math.max(24, Math.floor(segments * 0.75)),
      0.62,
      1.2
    );

    return { primaryGeo: pGeo, secondaryGeo: sGeo, accentGeo: aGeo };
  }, [segments]);

  useFrame(({ clock, pointer }) => {
    if (!animate || !groupRef.current) return;
    const t = clock.getElapsedTime();

    groupRef.current.rotation.y = THREE.MathUtils.lerp(
      groupRef.current.rotation.y,
      pointer.x * 0.055,
      0.03
    );
    groupRef.current.rotation.x = THREE.MathUtils.lerp(
      groupRef.current.rotation.x,
      -pointer.y * 0.04,
      0.03
    );

    if (primaryRef.current) {
      primaryRef.current.position.y = Math.sin(t * 0.28) * 0.14;
      primaryRef.current.rotation.z = Math.sin(t * 0.18) * 0.025;
    }
    if (secondaryRef.current) {
      secondaryRef.current.position.y = Math.cos(t * 0.24) * 0.12;
      secondaryRef.current.rotation.z = Math.cos(t * 0.16) * 0.02;
    }
    if (accentRef.current) {
      accentRef.current.position.x = Math.sin(t * 0.2) * 0.1;
    }
  });

  return (
    <>
      <ambientLight intensity={0.95} color="#CCFBFA" />
      <hemisphereLight args={['#CCFBFA', '#B1E5E6', 0.85]} />
      <directionalLight position={[5, 6, 4]} intensity={1.45} color="#CCFBFA" />
      <directionalLight position={[-5, -3, 2]} intensity={0.65} color="#B1E5E6" />
      <pointLight position={[2, 1, 3]} intensity={0.55} color="#F7ADAD" />

      <group ref={groupRef} position={[0.45, 0, -0.4]}>
        <mesh ref={primaryRef} geometry={primaryGeo}>
          <meshPhysicalMaterial
            color="#F29191"
            roughness={0.44}
            metalness={0.08}
            clearcoat={0.22}
            clearcoatRoughness={0.4}
            side={THREE.DoubleSide}
            transparent
            opacity={0.26}
          />
        </mesh>

        <mesh ref={secondaryRef} geometry={secondaryGeo}>
          <meshPhysicalMaterial
            color="#B1E5E6"
            roughness={0.52}
            metalness={0.04}
            clearcoat={0.14}
            clearcoatRoughness={0.48}
            side={THREE.DoubleSide}
            transparent
            opacity={0.58}
          />
        </mesh>

        <mesh ref={accentRef} geometry={accentGeo}>
          <meshStandardMaterial
            color="#F7ADAD"
            roughness={0.5}
            metalness={0.08}
            side={THREE.DoubleSide}
            transparent
            opacity={0.2}
          />
        </mesh>
      </group>
    </>
  );
}

function StaticRibbonFallback() {
  return (
    <svg
      viewBox="0 0 1200 800"
      preserveAspectRatio="xMidYMid slice"
      style={{ width: '100%', height: '100%', opacity: 0.38 }}
      aria-hidden="true"
    >
      <path
        d="M-60,120 C240,180 420,420 760,460 C980,485 1120,620 1280,720"
        fill="none"
        stroke="#F29191"
        strokeOpacity="0.32"
        strokeWidth="88"
        strokeLinecap="round"
      />
      <path
        d="M-40,680 C260,540 520,380 860,260 C1040,195 1140,110 1260,40"
        fill="none"
        stroke="#B1E5E6"
        strokeOpacity="0.65"
        strokeWidth="74"
        strokeLinecap="round"
      />
      <path
        d="M540,-40 C660,180 760,340 940,540 C1040,650 1130,740 1240,830"
        fill="none"
        stroke="#F7ADAD"
        strokeOpacity="0.16"
        strokeWidth="42"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function RibbonBackground({
  deviceProfile,
  prefersReducedMotion,
  enabled,
}: RibbonBackgroundProps) {
  if (!enabled) return null;

  if (!deviceProfile.webglSupported || deviceProfile.tier === 'low') {
    return <StaticRibbonFallback />;
  }

  return (
    <CanvasErrorBoundary fallback={<StaticRibbonFallback />}>
      <Canvas
        dpr={[1, deviceProfile.maxDpr]}
        camera={{ position: [0, 0, 6.2], fov: 44 }}
        gl={{ antialias: true, alpha: true, powerPreference: 'low-power' }}
        frameloop={deviceProfile.allow3DAnimation && !prefersReducedMotion ? 'always' : 'demand'}
        style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
      >
        <RibbonScene
          segments={deviceProfile.ribbonTubularSegments}
          animate={deviceProfile.allow3DAnimation && !prefersReducedMotion}
        />
      </Canvas>
    </CanvasErrorBoundary>
  );
}
