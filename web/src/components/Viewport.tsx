import { useEffect, useRef } from 'react';
import { PlateScene } from '../viewport/scene';

/** Mounts a PlateScene and hands it to the parent once ready. */
export function Viewport({ onReady }: { onReady: (scene: PlateScene | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scene = new PlateScene(ref.current!);
    onReady(scene);
    return () => {
      onReady(null);
      scene.dispose();
    };
  }, [onReady]);
  return <div className="viewport" ref={ref} />;
}
