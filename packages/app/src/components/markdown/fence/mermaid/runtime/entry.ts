import mermaid from "mermaid";
import { adaptDarkFills, diagramLayouts, flowchartConfig } from "./flowchart";
import {
  parseMermaidRuntimeRenderMessage,
  type MermaidRuntimeMessage,
  type MermaidRuntimeRenderMessage,
} from "./messages";

declare global {
  interface Window {
    ReactNativeWebView?: {
      postMessage?: (data: string) => void;
    };
    __PASEO_MERMAID_RUNTIME_RECEIVE__?: (message: unknown) => void;
  }
}

function sendToHost(message: MermaidRuntimeMessage): void {
  window.ReactNativeWebView?.postMessage?.(JSON.stringify(message));
  if (window.parent !== window) {
    window.parent.postMessage(message, "*");
  }
}

mermaid.registerLayoutLoaders(diagramLayouts);
// Initialize the built-in type detectors before the first request.
mermaid.initialize({ startOnLoad: false });

function initializeMermaid(colorScheme: "light" | "dark", flowchart: boolean): void {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: colorScheme === "dark" ? "dark" : "default",
    secure: [
      "secure",
      "securityLevel",
      "startOnLoad",
      "maxTextSize",
      "suppressErrorRendering",
      "maxEdges",
      "theme",
      "themeVariables",
      "themeCSS",
    ],
    flowchart: { htmlLabels: false },
    class: { htmlLabels: false },
    // A gantt chart takes the width of the element it renders in, which is the oversized staging
    // container. Keep it as wide as this frame, which on native is the message column.
    gantt: { useWidth: document.body.clientWidth },
    ...(flowchart ? flowchartConfig(colorScheme) : {}),
  });
}

function setViewport(interactive: boolean): void {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      "content",
      interactive
        ? "width=device-width, initial-scale=1, maximum-scale=8"
        : "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no",
    );
}

let latestRevision = 0;
let pendingRender: MermaidRuntimeRenderMessage | null = null;
let isRendering = false;
let isDrainScheduled = false;

interface DiagramSize {
  height: number;
  width: number;
}

/**
 * Mermaid emits `width="100%"` with an inline `max-width` in pixels, so the diagram renders at
 * its natural width and never fills a larger box. The host sizes this frame, so let the diagram
 * follow the frame in both directions instead.
 */
function stretchToFrame(svg: SVGSVGElement): void {
  svg.style.maxWidth = "100%";
  svg.style.maxHeight = "100%";
  svg.style.width = "100%";
  svg.style.height = "100%";
}

/**
 * The reported size is the host's content size, and the host feeds it back as this frame's size.
 * Measuring the rendered box would make that a loop: every re-render lands in a frame the last
 * measurement shrank by the container's padding, so a streaming diagram ratchets down to nothing.
 * The viewBox is the diagram's own size and doesn't move.
 */
function measureDiagram(host: HTMLElement, svg: SVGSVGElement | null): DiagramSize {
  const viewBox = svg?.viewBox.baseVal;
  if (viewBox && viewBox.width > 0 && viewBox.height > 0) {
    return { height: Math.ceil(viewBox.height), width: Math.ceil(viewBox.width) };
  }
  const rect = svg?.getBoundingClientRect();
  return {
    height: Math.ceil(rect?.height ?? host.scrollHeight),
    width: Math.ceil(rect?.width ?? host.scrollWidth),
  };
}

// Mermaid's default tick interval can leave date labels overlapping even at column width.
// Keep the grid and omit only labels that collide with the previous visible label.
function thinGanttLabels(svg: SVGSVGElement): void {
  for (const grid of svg.querySelectorAll(".grid")) {
    let previousRight = -Infinity;
    for (const label of grid.querySelectorAll<SVGTextElement>(".tick text")) {
      const rect = label.getBoundingClientRect();
      if (rect.left < previousRight) {
        label.style.visibility = "hidden";
      } else {
        previousRight = rect.right;
      }
    }
  }
}

// Rasterize only inline native previews. The interactive viewer still owns the vector SVG.
async function snapshot(svg: SVGSVGElement, size: DiagramSize): Promise<string | undefined> {
  const { width, height } = size;
  const scale = Math.min(
    2,
    4096 / Math.max(width, height),
    Math.sqrt(3_000_000 / (width * height)),
  );
  const image = new Image();
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  try {
    const context = canvas.getContext("2d");
    if (!context) return;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.style.width = `${canvas.width}px`;
    clone.style.height = `${canvas.height}px`;
    clone.style.maxWidth = "none";
    clone.style.maxHeight = "none";
    image.src =
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(new XMLSerializer().serializeToString(clone));
    await image.decode();
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const uri = canvas.toDataURL("image/png");
    return uri.length < 4_000_000 ? uri : undefined;
  } catch {
    // An SVG that cannot be drawn to canvas keeps the original WebView presentation.
    return undefined;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function render(message: MermaidRuntimeRenderMessage): Promise<void> {
  try {
    const staging = document.getElementById("staging");
    if (!staging) {
      throw new Error("Missing Mermaid staging container");
    }
    const id = `paseo-mermaid-${message.revision}`;
    const isFlowchart = mermaid
      .detectType(message.source, { flowchart: { defaultRenderer: "dagre-wrapper" } })
      .startsWith("flowchart");
    initializeMermaid(message.colorScheme, isFlowchart);
    const { svg } = await mermaid.render(id, message.source, staging);
    if (message.revision !== latestRevision) {
      return;
    }
    setViewport(message.interactive);
    const host = document.getElementById("diagram");
    if (!host) {
      return;
    }
    host.innerHTML = svg;
    const element = host.querySelector("svg");
    if (element) {
      if (isFlowchart && message.colorScheme === "dark") adaptDarkFills(element);
      stretchToFrame(element);
      if (message.thinGanttLabels && mermaid.detectType(message.source) === "gantt") {
        thinGanttLabels(element);
      }
    }
    const size = measureDiagram(host, element);
    const preview = message.snapshot && element ? await snapshot(element, size) : undefined;
    if (message.revision !== latestRevision) return;
    sendToHost({
      type: "rendered",
      ...(preview ? { preview } : {}),
      revision: message.revision,
      source: message.source,
      colorScheme: message.colorScheme,
      height: size.height,
      width: size.width,
    });
  } catch {
    if (message.revision === latestRevision) {
      sendToHost({ type: "renderError", revision: message.revision });
    }
  }
}

async function drainRenderQueue(): Promise<void> {
  if (isRendering) {
    return;
  }
  isRendering = true;
  try {
    while (pendingRender) {
      const next = pendingRender;
      pendingRender = null;
      await render(next);
    }
  } finally {
    isRendering = false;
  }
}

function receiveRender(value: unknown): void {
  const message = parseMermaidRuntimeRenderMessage(value);
  if (!message) {
    return;
  }
  latestRevision = message.revision;
  pendingRender = message;
  if (isRendering || isDrainScheduled) {
    return;
  }
  isDrainScheduled = true;
  window.setTimeout(() => {
    isDrainScheduled = false;
    void drainRenderQueue();
  }, 0);
}

window.__PASEO_MERMAID_RUNTIME_RECEIVE__ = receiveRender;
window.addEventListener("message", (event) => {
  if (event.source === window.parent) {
    receiveRender(event.data);
  }
});

sendToHost({ type: "bridgeReady" });
