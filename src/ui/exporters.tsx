import sansUrl from '@fontsource-variable/spline-sans/files/spline-sans-latin-wght-normal.woff2?url';
import monoUrl from '@fontsource-variable/spline-sans-mono/files/spline-sans-mono-latin-wght-normal.woff2?url';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { serializeDoc } from '../model/graph';
import type { AtlasDoc } from '../model/types';
import type { Snapshot } from '../sim/engine';
import { ExportSvg } from './Diagram';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'diagram';

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function dataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Font request failed: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `data:font/woff2;base64,${btoa(bin)}`;
}

/** Fonts are embedded so the file looks the same on a machine without them. */
async function fontCss() {
  try {
    const [sans, mono] = await Promise.all([dataUrl(sansUrl), dataUrl(monoUrl)]);
    const face = (family: string, src: string) => `@font-face{font-family:'${family}';font-weight:300 700;src:url(${src}) format('woff2')}`;
    return face('Spline Sans Variable', sans) + face('Spline Sans Mono Variable', mono);
  } catch {
    return ''; // offline: the drawing falls back to system fonts
  }
}

type Drawing = { doc: AtlasDoc; snap: Snapshot | null; faults: Record<string, string[]> };

async function drawSvg(d: Drawing) {
  const css = await fontCss();
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(<ExportSvg {...d} fontCss={css} />));
  const el = host.querySelector('svg')!;
  const out = { text: new XMLSerializer().serializeToString(el), width: el.width.baseVal.value, height: el.height.baseVal.value };
  root.unmount();
  return out;
}

export const exportJson = (doc: AtlasDoc) =>
  save(new Blob([serializeDoc(doc)], { type: 'application/json' }), `${slug(doc.name)}.json`);

export async function exportSvg(d: Drawing) {
  const { text } = await drawSvg(d);
  save(new Blob([text], { type: 'image/svg+xml' }), `${slug(d.doc.name)}.svg`);
}

export async function exportPng(d: Drawing) {
  const { text, width, height } = await drawSvg(d);
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // 2x for sharp slides, less when a huge diagram would exceed browser canvas limits.
    const scale = Math.min(2, 8000 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    if (!blob) throw new Error('The browser could not encode the image.');
    save(blob, `${slug(d.doc.name)}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
