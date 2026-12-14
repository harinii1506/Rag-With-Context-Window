import { ReactNode } from 'react';
import Sidebar from '../components/layout/Sidebar';
import TopBar from '../components/layout/TopBar';
import RibbonBackground from '../components/three/RibbonBackground';
import { useFoundation } from '../context/FoundationContext';

export default function AppShell({ children }: { children: ReactNode }) {
  const { deviceProfile, prefersReducedMotion, enable3DBackground } = useFoundation();

  return (
    <>
      <a href="#main-workspace" className="skip-link">
        Skip to main workspace
      </a>

      <div className="app-shell">
        <Sidebar />

        <div className="workspace-column">
          <div className="canvas-layer-slot" aria-hidden="true">
            <RibbonBackground
              deviceProfile={deviceProfile}
              prefersReducedMotion={prefersReducedMotion}
              enabled={enable3DBackground}
            />
          </div>

          <TopBar />

          <main id="main-workspace" className="main-content">
            {children}
          </main>
        </div>
      </div>
    </>
  );
}
