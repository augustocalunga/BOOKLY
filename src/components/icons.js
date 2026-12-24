// Ícones de linha de 24 px (os mesmos do Design System no Figma).
// Cada item: string = path; objeto = círculo.
const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  home: ['M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  library: ['M4 4v16', 'M9 4v16', 'M14 6l5 14'],
  headphones: [
    'M3 15v-3a9 9 0 0 1 18 0v3',
    'M21 16a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2zM3 16a2 2 0 0 0 2 2h1v-6H5a2 2 0 0 0-2 2z'
  ],
  star: ['m12 3 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8l-5.8 3.1 1.1-6.5L2.6 9.8l6.5-.9z'],
  'bar-chart': ['M5 20V10', 'M12 20V4', 'M19 20v-7'],
  sliders: [
    'M4 6h8M16 6h4M4 12h2M10 12h10M4 18h10M18 18h2',
    { cx: 14, cy: 6, r: 2 },
    { cx: 8, cy: 12, r: 2 },
    { cx: 16, cy: 18, r: 2 }
  ],
  // Engrenagem de 8 dentes com centro circular, inspirada na linguagem
  // arredondada da One UI: traço contínuo de 2 px, simétrica e centrada.
  settings: [
    'M18.14 10.18L21.19 10.55L21.19 13.45L18.14 13.82L17.62 15.05L19.52 17.47L17.47 19.52L15.05 17.62L13.82 18.14L13.45 21.19L10.55 21.19L10.18 18.14L8.95 17.62L6.53 19.52L4.48 17.47L6.38 15.05L5.86 13.82L2.81 13.45L2.81 10.55L5.86 10.18L6.38 8.95L4.48 6.53L6.53 4.48L8.95 6.38L10.18 5.86L10.55 2.81L13.45 2.81L13.82 5.86L15.05 6.38L17.47 4.48L19.52 6.53L17.62 8.95Z',
    { cx: 12, cy: 12, r: 3 }
  ]
};

export function icon(name, size = 24) {
  const parts = ICONS[name];
  if (!parts) throw new Error(`Ícone desconhecido: ${name}`);

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  for (const part of parts) {
    if (typeof part === 'string') {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', part);
      svg.append(path);
    } else {
      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', String(part.cx));
      circle.setAttribute('cy', String(part.cy));
      circle.setAttribute('r', String(part.r));
      svg.append(circle);
    }
  }
  return svg;
}
