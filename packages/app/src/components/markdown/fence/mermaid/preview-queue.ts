import type { DiagramColorScheme, DiagramDimensions } from "./render-model";
import type { MermaidRuntimeRenderMessage, MermaidRuntimeMessage } from "./runtime/messages";

export interface DiagramPreview extends DiagramDimensions {
  uri: string;
}

type Result = DiagramPreview | "invalid" | "unsupported";
interface Job {
  request: MermaidRuntimeRenderMessage;
  listeners: Set<(result: Result) => void>;
  priority: number;
}

// Data URIs stay in memory. Bound compressed bytes as well as entry count across tab switches.
const MAX_CHARS = 12 * 1024 * 1024;
const MAX_COUNT = 96;
export function previewKey(code: string, colorScheme: DiagramColorScheme): string {
  return colorScheme + "\0" + code;
}

export class PreviewQueue {
  private cache = new Map<string, DiagramPreview>();
  private chars = 0;
  private jobs = new Map<string, Job>();
  private revision = 0;
  private current: Job | null = null;
  private notify?: () => void;

  subscribe = (notify: () => void) => {
    this.notify = notify;
    return () => {
      this.notify = undefined;
    };
  };

  getRequest = () => this.current?.request ?? null;

  read(key: string) {
    return this.cache.get(key);
  }

  enqueue(source: string, colorScheme: DiagramColorScheme, callback: (result: Result) => void) {
    const key = previewKey(source, colorScheme);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      callback(cached);
      return;
    }
    let job = this.jobs.get(key);
    if (!job) {
      job = {
        request: {
          type: "render",
          revision: ++this.revision,
          source,
          colorScheme,
          interactive: false,
          snapshot: true,
        },
        listeners: new Set(),
        priority: 0,
      };
      this.jobs.set(key, job);
    }
    job.listeners.add(callback);
    return {
      prioritize: (priority: number) => {
        job.priority = priority;
      },
      cancel: () => {
        job.listeners.delete(callback);
        if (!job.listeners.size && this.current !== job && this.jobs.get(key) === job)
          this.jobs.delete(key);
      },
    };
  }

  // The initial layout pass has measured the fences by the time the host asks for work.
  startNext = () => {
    if (this.current) return;
    let next: Job | undefined;
    for (const job of this.jobs.values()) {
      if (!next || job.priority >= next.priority) next = job;
    }
    if (!next) return;
    this.current = next;
    this.notify?.();
  };

  finish = (message: Exclude<MermaidRuntimeMessage, { type: "bridgeReady" }>) => {
    const job = this.current;
    if (!job || message.revision !== job.request.revision) return;
    const { source, colorScheme } = job.request;
    const key = previewKey(source, colorScheme);
    this.jobs.delete(key);
    this.current = null;
    let result: Result;
    if (message.type === "renderError") {
      result = "invalid";
    } else if (
      !message.preview ||
      message.source !== source ||
      message.colorScheme !== colorScheme
    ) {
      result = "unsupported";
    } else {
      result = { uri: message.preview, width: message.width, height: message.height };
      this.cache.set(key, result);
      this.chars += key.length + result.uri.length;
      while (this.cache.size > MAX_COUNT || this.chars > MAX_CHARS) {
        const first = this.cache.entries().next().value;
        if (!first) break;
        this.chars -= first[0].length + first[1].uri.length;
        this.cache.delete(first[0]);
      }
    }
    for (const listener of job.listeners) listener(result);
    this.startNext();
    if (!this.current) this.notify?.();
  };
}

export const previews = new PreviewQueue();
