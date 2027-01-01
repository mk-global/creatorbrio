"use client";

/**
 * A design as it will be exported (#614): the painter's own markup, in a
 * shadow root so that nothing of the page reaches it, laid out at 1280 by 720
 * and only scaled. When it is changed, only the parts that differ are renewed,
 * so a picture does not flicker while it is moved.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { CANVAS, facesIn, hasItalic, type Design } from "@/lib/video/thumbnails/make/design";
import { drawDesign, drawGround, drawParts } from "@/lib/video/thumbnails/make/draw";
import { assetAddress } from "@/lib/video/thumbnails/make/project";

/** Loads faces as the painter has them, from the app itself, once for the page. Answers whether they are there. */
export function useFaces(design: Design): boolean {
  const key = `${facesIn(design).sort().join("|")}${hasItalic(design) ? "|italic" : ""}`;
  const [ready, setReady] = useState("");
  useEffect(() => {
    let current = true;
    const [names, italic] = [key.replace(/\|italic$/, "").split("|").filter(Boolean), key.endsWith("|italic")];
    const loaded = names.map((name) => {
      const href = `/api/fonts/css?family=${encodeURIComponent(name)}${italic ? "&italic=1" : ""}`;
      const there = document.head.querySelector<HTMLLinkElement>(`link[data-face="${CSS.escape(href)}"]`);
      if (there?.sheet) return Promise.resolve();
      const link = there ?? document.head.appendChild(Object.assign(document.createElement("link"), { rel: "stylesheet", href }));
      link.dataset.face = href;
      return new Promise<void>((resolve) => ["load", "error"].forEach((e) => link.addEventListener(e, () => resolve(), { once: true })));
    });
    void Promise.all(loaded)
      .then(() => Promise.all(names.flatMap((name) => [400, 700, 800].map((w) => document.fonts.load(`${w} 40px "${name}"`).catch(() => undefined)))))
      .then(() => current && setReady(key));
    return () => {
      current = false;
    };
  }, [key]);
  return ready === key;
}

export function DesignView({ design, small, wanting, className, label, onRoot }: { design: Design; small?: boolean; wanting?: boolean; className?: string; label?: string; onRoot?: (root: ShadowRoot) => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const prefix = `d${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  useFaces(design);
  useLayoutEffect(() => {
    const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: "open" });
    const options = { prefix, address: (id: string) => assetAddress(id, small), ...(wanting ? { wanting } : {}) };
    const canvas = root.firstElementChild as HTMLElement | null;
    const parts = drawParts(design, options);
    const shown = canvas ? ([...canvas.children] as HTMLElement[]) : [];
    if (canvas && shown.length === parts.length && shown.every((el, i) => el.dataset.part === parts[i].id)) {
      canvas.style.background = drawGround(design);
      parts.forEach(({ html }, i) => renew(shown[i], html));
    } else root.innerHTML = drawDesign(design, options);
    onRoot?.(root);
  }, [design, small, wanting, prefix, onRoot]);
  useLayoutEffect(() => {
    const box = frame.current!;
    const fit = () => void (host.current!.style.transform = `scale(${box.clientWidth / CANVAS.width})`);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={frame} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })} className={cn("pointer-events-none relative aspect-video w-full overflow-hidden", className)}>
      <div ref={host} className="absolute top-0 left-0 origin-top-left" style={{ width: CANVAS.width, height: CANVAS.height }} />
    </div>
  );
}

const drawn = new WeakMap<Element, string>();
/** Renews one part; where only its place or its look around it changed, what is in it stays. */
function renew(part: HTMLElement, html: string): void {
  if (drawn.get(part) === html) return;
  const next = document.createElement("template");
  next.innerHTML = html;
  const [now, then] = [part.lastElementChild, next.content.lastElementChild];
  drawn.set(part, html);
  if (now && then && part.children.length === 1 && next.content.children.length === 1 && now.innerHTML === then.innerHTML) now.setAttribute("style", then.getAttribute("style") ?? "");
  else part.replaceChildren(next.content);
}
