import elkLayouts from "@mermaid-js/layout-elk";
import type { InternalHelpers, LayoutData, LayoutLoaderDefinition, MermaidConfig } from "mermaid";
import type { DiagramColorScheme } from "../render-model";

type Edge = LayoutData["edges"][number];

const cards = new Set([
  "rect",
  "squareRect",
  "rectangle",
  "rounded",
  "roundedRect",
  "process",
  "proc",
  "event",
]);
const decisions = new Set(["diamond", "diam", "decision", "question"]);
const font = 'system-ui, -apple-system, "Segoe UI", "Noto Sans CJK SC", sans-serif';

// Reserve the label's whole capsule in ELK before routing adjacent edges.
function sizeLabel(group: SVGGElement, edge: Edge & { width?: number; height?: number }): void {
  const text = group.querySelector("text");
  const background = group.querySelector<SVGRectElement>("rect.background");
  if (!text || !background) return;
  const bounds = text.getBBox();
  const width = bounds.width + 24;
  const height = Math.max(26, bounds.height + 8);
  const left = bounds.x - 12;
  const top = bounds.y + (bounds.height - height) / 2;
  background.setAttribute("x", String(left));
  background.setAttribute("y", String(top));
  background.setAttribute("width", String(width));
  background.setAttribute("height", String(height));
  background.style.removeProperty("stroke");
  group.parentElement?.setAttribute(
    "transform",
    `translate(${-left - width / 2},${-top - height / 2})`,
  );
  edge.width = width;
  edge.height = height;
}

// Keep a gap between the arrow and its card without reversing short segments.
function insetArrows(edge: Edge): Edge {
  if (!edge.points || edge.points.length < 2) return edge;
  const points = edge.points.slice();
  function inset(index: number, step: number) {
    const tip = points[index];
    const next = points[index + step];
    if (!tip || !next) return;
    const dx = next.x - tip.x;
    const dy = next.y - tip.y;
    const distance = Math.hypot(dx, dy);
    if (distance <= 8) return;
    const scale = Math.min(8, (distance - 8) / 2) / distance;
    points[index] = { x: tip.x + scale * dx, y: tip.y + scale * dy };
  }
  if (edge.arrowTypeStart === "arrow_point") inset(0, 1);
  if (edge.arrowTypeEnd === "arrow_point") inset(points.length - 1, -1);
  return { ...edge, points };
}

function flowchartHelpers(helpers: InternalHelpers): InternalHelpers {
  return {
    ...helpers,
    insertEdge(container, edge: Edge, ...rest) {
      return helpers.insertEdge(container, insetArrows(edge), ...rest);
    },
    async insertEdgeLabel(container, edge: Edge) {
      const group = await helpers.insertEdgeLabel(container, edge);
      if (edge.label) sizeLabel(group, edge);
      return group;
    },
  };
}

function openArrowheads(svg: SVGSVGElement): void {
  for (const marker of svg.querySelectorAll("marker")) {
    const direction = /-point(Start|End)(?:_|$)/.exec(marker.id)?.[1];
    const path = marker.querySelector("path");
    if (!direction || !path) continue;
    marker.setAttribute("viewBox", "-5 -5 10 10");
    marker.setAttribute("markerWidth", "10");
    marker.setAttribute("markerHeight", "10");
    marker.setAttribute("refX", "0");
    marker.setAttribute("refY", "0");
    path.setAttribute("d", "M0 0H4 M0.8 -3.2L4 0 0.8 3.2");
    if (direction === "Start") path.setAttribute("transform", "rotate(180)");
    path.style.fill = "none";
    path.style.strokeWidth = "1";
    path.style.strokeDasharray = "none";
    path.style.strokeLinecap = "round";
    path.style.strokeLinejoin = "round";
  }
}

const flowchartLayout: LayoutLoaderDefinition = {
  name: "paseo-flowchart",
  algorithm: "elk.layered",
  async loader() {
    const layered = elkLayouts.find((layout) => layout.name === "elk");
    if (!layered) throw new Error("Missing ELK layered layout");
    const elk = await layered.loader();
    return {
      async render(data, svg, helpers, options, positions) {
        for (const node of data.nodes) {
          if (node.isGroup || !node.shape) continue;
          if (decisions.has(node.shape)) {
            node.shape = "rect";
            node.cssClasses = `${node.cssClasses ?? ""} paseo-decision`;
          }
          if (cards.has(node.shape)) {
            node.shape = "rect";
            node.padding = 16;
            node.labelPaddingX = 36;
            node.height = Math.max(60, node.height ?? 0);
          }
        }
        await elk.render(data, svg, flowchartHelpers(helpers), options, positions);
        const element = svg.node();
        if (element) {
          openArrowheads(element);
          if (
            element.querySelector(".node > circle") &&
            !element.querySelector(".node > :is(rect, polygon, path)")
          ) {
            element.querySelector(".edgePaths")?.classList.add("paseo-graph");
          }
        }
      },
    };
  },
};

export const diagramLayouts = [...elkLayouts, flowchartLayout];

function nightFill(fill: string): string {
  const tinted = `color-mix(in oklab, ${fill} 22%, #181818)`;
  if (CSS.supports("color", tinted)) return tinted;

  // WebView before Chromium 111 can blend solid CSS colors with a one-pixel canvas.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "#20252b";
  ctx.fillStyle = "#181818";
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillStyle = fill;
  ctx.globalAlpha = 0.22;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

// A pale author-specified fill can erase light text in the night theme.
export function adaptDarkFills(svg: SVGSVGElement): void {
  const palette = new Map<string, string>();
  for (const shape of svg.querySelectorAll<SVGElement>(".node > .label-container[style]")) {
    const fill = shape.style.fill;
    if (!fill || fill === "transparent" || !CSS.supports("color", fill)) continue;
    const tinted = palette.get(fill) ?? nightFill(fill);
    palette.set(fill, tinted);
    shape.style.setProperty("fill", tinted, "important");
    for (const label of shape.parentElement?.querySelectorAll("text, tspan") ?? []) {
      if (label instanceof SVGElement) label.style.setProperty("fill", "#e8e8e8", "important");
    }
  }
}

export function flowchartConfig(scheme: DiagramColorScheme): MermaidConfig {
  const dark = scheme === "dark";
  const card = dark ? "#00284d" : "#e5f2ff";
  const text = dark ? "#99ceff" : "#339cff";
  const circleText = dark ? "#99ceff" : "#004f99";
  const stroke = dark ? "rgba(255,255,255,.1)" : "rgba(0,0,0,.1)";
  const line = dark ? "#97999c" : "#8e8f90";
  const muted = dark ? "#1a3e5f" : "#cedbe5";
  const surface = dark ? "#000e1a" : "#f5faff";
  return {
    layout: flowchartLayout.name,
    theme: "base",
    fontFamily: font,
    htmlLabels: false,
    flowchart: { useMaxWidth: false },
    themeVariables: {
      darkMode: dark,
      fontFamily: font,
      fontSize: "14px",
      background: dark ? "#181818" : "#ffffff",
      mainBkg: card,
      nodeTextColor: text,
      nodeBorder: stroke,
      lineColor: line,
      clusterBkg: dark ? "#20252b" : "#f5f7fa",
      clusterBorder: muted,
      titleColor: circleText,
      edgeLabelBackground: surface,
    },
    themeCSS: `
      .node text, .edgeLabels text { font-size: 14px; font-weight: 600; fill: ${text}; }
      .node tspan[font-weight="normal"], .edgeLabels tspan[font-weight="normal"] { font-weight: 600; }
      .node > circle ~ .label text { fill: ${circleText}; }
      .node > .label-container { fill: ${card}; stroke: ${stroke}; stroke-width: 1px; }
      .node > rect.label-container { rx: 16px; ry: 16px; }
      .paseo-decision > .label-container { fill: ${surface}; stroke: ${muted}; stroke-dasharray: 2 2; }
      .edgeLabels text { font-size: 13px; letter-spacing: -0.08px; fill: ${circleText}; }
      .edgeLabel .label rect { fill: ${surface}; stroke: ${muted}; stroke-width: 1px; opacity: 1; rx: 13px; ry: 13px; }
      .edgePaths .flowchart-link { stroke: ${line}; stroke-linecap: round; stroke-linejoin: round; }
      .edgePaths.paseo-graph .flowchart-link { stroke: ${muted}; }
      .edgePaths .edge-thickness-normal { stroke-width: 1px; }
      .marker { stroke: ${line}; fill: ${line}; }
    `,
  };
}
