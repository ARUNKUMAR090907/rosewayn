"use client";
import { useEffect, useRef, useState } from "react";
import { IconPause, IconPlay } from "./Icons";

/**
 * Muted looping hero video, played inline (playsInline), with:
 *  - a poster that is always rendered underneath, so a failed/blocked autoplay or slow network never shows an empty box;
 *  - no autoplay at all when the visitor prefers reduced motion or has Save-Data on;
 *  - a visible pause/play control (WCAG 2.2.2);
 *  - a fixed-aspect container (set in CSS) so nothing shifts when the video loads.
 */
export default function HeroVideo({ src, mime, poster, alt, fx = 0.5, fy = 0.5 }: { src: string | null; mime?: string; poster: string | null; alt: string; fx?: number; fy?: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const pos = `${Math.round(fx * 100)}% ${Math.round(fy * 100)}%`;

  useEffect(() => {
    const v = ref.current; if (!v || !src) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const saver = (navigator as any).connection?.saveData;
    if (reduce || saver) return; // stay on the poster; the visitor can still press play
    v.muted = true;
    v.play().then(() => { setPlaying(true); setShowVideo(true); }).catch(() => { setPlaying(false); });
  }, [src]);

  const toggle = () => {
    const v = ref.current; if (!v) return;
    if (v.paused) v.play().then(() => { setPlaying(true); setShowVideo(true); }).catch(() => setPlaying(false));
    else { v.pause(); setPlaying(false); }
  };
  return (
    <>
      {poster && /* eslint-disable-next-line @next/next/no-img-element */ <img className="poster" src={poster} alt={alt} style={{ objectPosition: pos }} fetchPriority="high" />}
      {src && (
        <video ref={ref} muted loop playsInline preload="metadata" poster={poster ?? undefined} aria-hidden="true" tabIndex={-1} style={{ objectPosition: pos, opacity: showVideo ? 1 : 0, transition: "opacity .4s" }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={() => setShowVideo(false)}>
          <source src={src} type={mime ?? "video/mp4"} />
        </video>
      )}
      {src && <button type="button" className="hero-ctl" onClick={toggle} aria-label={playing ? "Pause background video" : "Play background video"}>{playing ? <IconPause /> : <IconPlay />}</button>}
    </>
  );
}
