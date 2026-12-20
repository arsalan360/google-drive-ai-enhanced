import { useRef } from 'react';
import { Plus } from 'lucide-react';

interface NewButton3DProps {
  open: boolean;
  onClick: () => void;
}

/**
 * Google Drive "+ New" button with interactive 3D tilt, specular cursor spotlight,
 * rotating Google-accent rim lighting, and top-bevel sheen sweep.
 */
export function NewButton3D({ open, onClick }: NewButton3DProps) {
  const btnRef = useRef<HTMLButtonElement>(null);

  const handleMouseMove = (e: React.MouseEvent<HTMLButtonElement>) => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    const rotateY = (px - 0.5) * 16;
    const rotateX = (0.5 - py) * 14;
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
        data-open={open ? 'true' : 'false'}
        onClick={onClick}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        aria-expanded={open}
        aria-haspopup="menu"
        className="new-btn-3d whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B57D0]"
      >
        <span aria-hidden="true" className="new-btn-3d-rim" />
        <span className="new-btn-3d-face inline-flex items-center gap-3 px-5 py-3.5 text-sm font-semibold text-[#1F1F1F] dark:text-[#E8EAED]">
          <span aria-hidden="true" className="new-btn-3d-spot" />
          <span aria-hidden="true" className="new-btn-3d-sheen" />
          <span className="new-btn-3d-content inline-flex items-center gap-3">
            <Plus
              className={`w-5 h-5 text-[#0B57D0] dark:text-[#A8C7FA] transition-transform duration-200 ${
                open ? 'rotate-45' : ''
              }`}
              strokeWidth={2.5}
            />
            <span>New</span>
          </span>
        </span>
      </button>
    </div>
  );
}
