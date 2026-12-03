"use client";
import { useStore } from "@/lib/store";
import { addDays } from "@/lib/replay";

export default function Swipe() {
  const compare = useStore((s) => s.compare);
  const mode = useStore((s) => s.mode);
  const split = useStore((s) => s.split);
  const day = useStore((s) => s.day);
  const ev = useStore((s) => s.events.find((e) => e.id === s.selectedId));
  const set = useStore((s) => s.set);
  if (!compare || mode !== "event") return null;
  const date = ev && ev.year >= 2000 ? addDays(ev.start, day) : "recent day";
  return (
    <div className="swipe" style={{ left: `${split * 100}%` }}>
      <div className="line" />
      <span className="tag l">Basemap + 3D water</span>
      <span className="tag r">MODIS 7-2-1 · {date}</span>
      <div
        className="knob"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => { if (e.buttons) set({ split: Math.max(0.05, Math.min(0.95, e.clientX / window.innerWidth)) }); }}
      >⇆</div>
    </div>
  );
}
