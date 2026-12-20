import { useRef } from 'react';
import { LogOut } from 'lucide-react';

interface SignOutButton3DProps {
  onClick: () => void;
}

/**
 * Header Sign Out button with subtle 3D tilt, specular cursor spotlight,
 * rotating accent rim lighting, and crisp press depth.
 */
export function SignOutButton3D({ onClick }: SignOutButton3DProps) {
  const btnRef = useRef<HTMLButtonElement>(null);

  const handleMouseMove = (e: React.MouseEvent<HTMLButtonElement>) => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    const rotateY = (px - 0.5) * 14;
    const rotateX = (0.5 - py) * 12;
    el.style.setProperty('--mx', `${Math.round(px * 100)}%`);
    el.style.setProperty('--my', `${Math.round(py * 100)}%`);
    el.style.setProperty('--rx', `${rotateX.toFixed(2)}deg`);
    el.style.setProperty('--ry', `${rotateY.toFixed(2)}deg`);
  };

  const handleMouseLeave = () => {
    const el = btnRef.current;
    if (!el) return;
    el.style.setProperty('--mx', '50%');
    el.style.setProperty('--my', '25%');
    el.style.setProperty('--rx', '0deg');
    el.style.setProperty('--ry', '0deg');
  };

  return (
    <div className="new-btn-3d-stage inline-block">
      <button
        ref={btnRef}
        type="button"
        onClick={onClick}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        className="signout-btn-3d whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D93025]"
      >
        <span aria-hidden="true" className="signout-btn-3d-rim" />
        <span className="signout-btn-3d-face inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-[#1F1F1F] dark:text-[#E8EAED]">
          <span aria-hidden="true" className="signout-btn-3d-spot" />
          <span aria-hidden="true" className="new-btn-3d-sheen" />
          <span className="new-btn-3d-content inline-flex items-center gap-1.5">
            <LogOut className="w-3.5 h-3.5 text-[#D93025] dark:text-[#F28B82]" />
            <span className="hidden sm:inline">Sign Out</span>
          </span>
        </span>
      </button>
    </div>
  );
}
