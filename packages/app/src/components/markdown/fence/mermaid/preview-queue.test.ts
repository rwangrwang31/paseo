import { describe, expect, it, vi } from "vitest";
import { PreviewQueue, previewKey } from "./preview-queue";

function complete(queue: PreviewQueue) {
  const current = queue.getRequest()!;
  queue.finish({
    ...current,
    type: "rendered",
    width: 100,
    height: 60,
    preview: "data:image/png;base64,AA==",
  });
}

describe("native diagram previews", () => {
  it("prioritizes visible diagrams, shares requests and drops work on a tab switch", () => {
    const queue = new PreviewQueue();
    const visible = vi.fn();
    const duplicate = vi.fn();
    const abandoned = vi.fn();
    const hidden = Array.from(
      { length: 28 },
      (_, i) => queue.enqueue("graph LR\nA" + i, "light", abandoned)!,
    );
    queue.enqueue("graph LR\nB", "light", visible)!.prioritize(1);
    queue.enqueue("graph LR\nB", "light", duplicate);
    queue.startNext();
    const first = queue.getRequest()!;
    expect(first.source).toBe("graph LR\nB");
    for (const item of hidden) item.cancel();
    queue.startNext();
    expect(queue.getRequest()).toBe(first);
    complete(queue);
    expect(visible).toHaveBeenCalledOnce();
    expect(duplicate).toHaveBeenCalledOnce();
    expect(abandoned).not.toHaveBeenCalled();
    expect(queue.getRequest()).toBeNull();
    const warm = vi.fn();
    expect(queue.enqueue(first.source, "light", warm)).toBeUndefined();
    expect(warm).toHaveBeenCalledWith({
      uri: "data:image/png;base64,AA==",
      width: 100,
      height: 60,
    });
    expect(queue.read(previewKey(first.source, "dark"))).toBeUndefined();
  });

  it("ignores a stale completion, skips cancelled work and moves past a failed job", () => {
    const queue = new PreviewQueue();
    const gone = vi.fn();
    const task = queue.enqueue("before", "light", gone)!;
    queue.startNext();
    const abandoned = queue.getRequest()!;
    task.cancel();
    const live = vi.fn();
    queue.enqueue("new", "dark", live);
    complete(queue);
    expect(gone).not.toHaveBeenCalled();
    queue.finish({ type: "renderError", revision: abandoned.revision });
    expect(queue.getRequest()?.source).toBe("new");
    queue.finish({ type: "renderError", revision: queue.getRequest()!.revision });
    expect(live).toHaveBeenCalledWith("invalid");
    expect(queue.getRequest()).toBeNull();
  });

  it("renders a 29-diagram reply once and bounds retained snapshots", () => {
    const queue = new PreviewQueue();
    const show = vi.fn();
    for (let i = 0; i < 29; i++) queue.enqueue(String(i), "dark", show);
    queue.startNext();
    for (let i = 0; i < 29; i++) complete(queue);
    for (let i = 0; i < 29; i++) queue.enqueue(String(i), "dark", show);
    queue.startNext();
    expect(queue.getRequest()).toBeNull();
    expect(show).toHaveBeenCalledTimes(58);
    for (let i = 29; i < 140; i++) {
      queue.enqueue(String(i), "dark", show);
      queue.startNext();
      complete(queue);
    }
    expect(queue.read(previewKey("0", "dark"))).toBeUndefined();
    expect(queue.read(previewKey("139", "dark"))).toBeDefined();
  });
});
