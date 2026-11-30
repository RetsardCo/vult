/**
 * Controlled Feather-style SVG icon registry for Vult V1 Custom Categories.
 *
 * Security invariants:
 * - Only stable, allowlisted icon identifiers are accepted.
 * - Arbitrary SVG markup and external image URLs are never rendered.
 * - Unknown icon identifiers safely resolve to the default "folder" icon.
 */

export const DEFAULT_CATEGORY_ICON = "folder";

const SVG_NS = "http://www.w3.org/2000/svg";

export const CATEGORY_ICONS = Object.freeze([
  {
    id: "folder",
    label: "Folder",
    shapes: [
      ["path", { d: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" }]
    ]
  },
  {
    id: "briefcase",
    label: "Work",
    shapes: [
      ["rect", { x: "2", y: "7", width: "20", height: "14", rx: "2", ry: "2" }],
      ["path", { d: "M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" }]
    ]
  },
  {
    id: "book",
    label: "School",
    shapes: [
      ["path", { d: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20" }],
      ["path", { d: "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" }]
    ]
  },
  {
    id: "user",
    label: "Personal",
    shapes: [
      ["path", { d: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" }],
      ["circle", { cx: "12", cy: "7", r: "4" }]
    ]
  },
  {
    id: "users",
    label: "Social",
    shapes: [
      ["path", { d: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" }],
      ["circle", { cx: "9", cy: "7", r: "4" }],
      ["path", { d: "M23 21v-2a4 4 0 0 0-3-3.87" }],
      ["path", { d: "M16 3.13a4 4 0 0 1 0 7.75" }]
    ]
  },
  {
    id: "globe",
    label: "Web",
    shapes: [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["line", { x1: "2", y1: "12", x2: "22", y2: "12" }],
      ["path", { d: "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" }]
    ]
  },
  {
    id: "code",
    label: "Code",
    shapes: [
      ["polyline", { points: "16 18 22 12 16 6" }],
      ["polyline", { points: "8 6 2 12 8 18" }]
    ]
  },
  {
    id: "terminal",
    label: "Terminal",
    shapes: [
      ["polyline", { points: "4 17 10 11 4 5" }],
      ["line", { x1: "12", y1: "19", x2: "20", y2: "19" }]
    ]
  },
  {
    id: "server",
    label: "Server",
    shapes: [
      ["rect", { x: "2", y: "2", width: "20", height: "8", rx: "2", ry: "2" }],
      ["rect", { x: "2", y: "14", width: "20", height: "8", rx: "2", ry: "2" }],
      ["line", { x1: "6", y1: "6", x2: "6.01", y2: "6" }],
      ["line", { x1: "6", y1: "18", x2: "6.01", y2: "18" }]
    ]
  },
  {
    id: "cloud",
    label: "Cloud",
    shapes: [
      ["path", { d: "M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" }]
    ]
  },
  {
    id: "shield",
    label: "Security",
    shapes: [
      ["path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" }]
    ]
  },
  {
    id: "lock",
    label: "Private",
    shapes: [
      ["rect", { x: "3", y: "11", width: "18", height: "11", rx: "2", ry: "2" }],
      ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }]
    ]
  },
  {
    id: "key",
    label: "Access",
    shapes: [
      ["path", { d: "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" }]
    ]
  },
  {
    id: "credit-card",
    label: "Finance",
    shapes: [
      ["rect", { x: "1", y: "4", width: "22", height: "16", rx: "2", ry: "2" }],
      ["line", { x1: "1", y1: "10", x2: "23", y2: "10" }]
    ]
  },
  {
    id: "home",
    label: "Home",
    shapes: [
      ["path", { d: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }],
      ["polyline", { points: "9 22 9 12 15 12 15 22" }]
    ]
  },
  {
    id: "smartphone",
    label: "Mobile",
    shapes: [
      ["rect", { x: "5", y: "2", width: "14", height: "20", rx: "2", ry: "2" }],
      ["line", { x1: "12", y1: "18", x2: "12.01", y2: "18" }]
    ]
  },
  {
    id: "wifi",
    label: "Network",
    shapes: [
      ["path", { d: "M5 12.55a11 11 0 0 1 14.08 0" }],
      ["path", { d: "M1.42 9a16 16 0 0 1 21.16 0" }],
      ["path", { d: "M8.53 16.11a6 6 0 0 1 6.95 0" }],
      ["line", { x1: "12", y1: "20", x2: "12.01", y2: "20" }]
    ]
  },
  {
    id: "star",
    label: "Important",
    shapes: [
      ["polygon", { points: "12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" }]
    ]
  },
  {
    id: "tag",
    label: "Tag",
    shapes: [
      ["path", { d: "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" }],
      ["line", { x1: "7", y1: "7", x2: "7.01", y2: "7" }]
    ]
  },
  {
    id: "archive",
    label: "Archive",
    shapes: [
      ["polyline", { points: "21 8 21 21 3 21 3 8" }],
      ["rect", { x: "1", y: "3", width: "22", height: "5" }],
      ["line", { x1: "10", y1: "12", x2: "14", y2: "12" }]
    ]
  }
]);

const ICON_MAP = Object.create(null);
for (const icon of CATEGORY_ICONS) {
  ICON_MAP[icon.id] = icon;
}

export function isValidCategoryIcon(iconId) {
  return typeof iconId === "string" && Object.prototype.hasOwnProperty.call(ICON_MAP, iconId);
}

export function resolveCategoryIconId(iconId) {
  return isValidCategoryIcon(iconId) ? iconId : DEFAULT_CATEGORY_ICON;
}

export function getCategoryIconMeta(iconId) {
  return ICON_MAP[resolveCategoryIconId(iconId)];
}

/**
 * Create a controlled SVG DOM element using createElementNS (no raw HTML injection).
 */
export function createCategoryIconElement(iconId, { size = 16, className = "cat-svg-icon" } = {}) {
  const icon = getCategoryIconMeta(iconId);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (className) {
    svg.setAttribute("class", className);
  }

  for (const [tag, attrs] of icon.shapes) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    svg.appendChild(node);
  }

  return svg;
}
