import type { Locator, Page } from "playwright-core";
import type { ParsedTriggerPlan, PlanLocator } from "./plan.js";

type Gesture = Extract<ParsedTriggerPlan["steps"][number], {
  type: "drag" | "mouseDown" | "wheel" | "clickAt" | "hoverAt" | "doubleClick" | "rightClick";
}>;
type MouseMove = Extract<ParsedTriggerPlan["steps"][number], { type: "mouseMove" }>;
type Point = { x: number; y: number };

function gestureBudget(type: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  return () => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error(`${type} 操作超时 (${timeoutMs}ms)`);
    return timeout;
  };
}

// Mouse coordinates use viewport CSS pixels. Resolve against the rendered
// border box, independently of the canvas backing resolution and page scroll.
async function pointFor(locator: Locator, offset: Point | undefined, timeout: number, held = false): Promise<Point> {
  const point = await locator.evaluate((element, { position, held }) => {
    const rect = element.getBoundingClientRect();
    const { x, y } = position ?? { x: rect.width / 2, y: rect.height / 2 };
    if (x < 0 || x >= rect.width || y < 0 || y >= rect.height) {
      return `坐标 (${x}, ${y}) 超出元素范围 ${rect.width} × ${rect.height}`;
    }
    const clientX = rect.left + x;
    const clientY = rect.top + y;
    if (clientX < 0 || clientX >= innerWidth || clientY < 0 || clientY >= innerHeight) {
      return `坐标 (${clientX}, ${clientY}) 超出视口，需要先滚动界面`;
    }
    if (window !== window.top || element.matches("iframe,frame,embed,object")) return "无法跨框架执行鼠标操作";
    // During a held move this element is a coordinate reference. Pointer
    // capture and drag previews can legitimately cover the drop target.
    if (held) return { x: clientX, y: clientY };
    // A locator can refer to an element inside an open shadow root. Start
    // hit testing at the document so overlays outside that root also count.
    let hit = document.elementFromPoint(clientX, clientY);
    while (hit?.shadowRoot && !element.contains(hit)) {
      const inner = hit.shadowRoot.elementFromPoint(clientX, clientY);
      if (inner === hit) break;
      hit = inner;
    }
    if (!hit || !element.contains(hit) || hit.matches("iframe,frame,embed,object")) {
      return `坐标 (${x}, ${y}) 未命中目标，可能被遮挡或裁剪`;
    }
    return { x: clientX, y: clientY };
  }, { position: offset, held }, { timeout });
  if (typeof point === "string") throw new Error(point);
  return point;
}

async function movementPath(page: Page, start: Point, end: Point, steps = 16): Promise<Point[]> {
  if (start.x === end.x && start.y === end.y) throw new Error("拖拽起点和终点不能相同");
  const path = Array.from({ length: steps }, (_, i) => ({
    x: start.x + (end.x - start.x) * (i + 1) / steps,
    y: start.y + (end.y - start.y) * (i + 1) / steps,
  }));
  const error = await page.evaluate(points => {
    for (const { x, y } of points) {
      if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return "鼠标移动超出视口";
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (inner === hit) break;
        hit = inner;
      }
      if (hit?.matches("iframe,frame,embed,object")) return "无法跨框架移动鼠标";
    }
  }, path);
  if (error) throw new Error(error);
  return path;
}

async function followPath(page: Page, path: Point[], remaining: () => number) {
  for (const point of path) {
    remaining();
    await page.mouse.move(point.x, point.y);
  }
}

async function pressMouse(mouse: Page["mouse"]) {
  try {
    await mouse.down();
  } catch (error) {
    // Chromium may already have received the press before Playwright failed.
    await mouse.up().catch(() => {});
    throw error;
  }
}

// A single plan owns the pressed button. Keep movement in viewport space,
// without changing scroll positions or touching the mouse button state.
export async function moveHeldMouse(
  page: Page,
  step: MouseMove,
  locate: (spec: PlanLocator) => Locator,
  timeoutMs: number,
  start: Point,
): Promise<Point> {
  const remaining = gestureBudget(step.type, timeoutMs);
  let end: Point;
  if (step.locator) {
    const target = locate(step.locator);
    await target.waitFor({ state: "visible", timeout: remaining() });
    end = await pointFor(target, step.position, remaining(), true);
  } else {
    end = { x: start.x + (step.deltaX ?? 0), y: start.y + (step.deltaY ?? 0) };
  }
  const path = await movementPath(page, start, end, step.steps);
  await followPath(page, path, remaining);
  return end;
}

export async function performGesture(
  page: Page,
  step: Gesture,
  locate: (spec: PlanLocator) => Locator,
  timeoutMs: number,
  beforeRelease?: () => Promise<void>,
): Promise<Point | void> {
  const remaining = gestureBudget(step.type, timeoutMs);
  const source = locate(step.locator);
  const target = step.type === "drag" && step.target ? locate(step.target) : source;
  for (const locator of new Set([source, target])) {
    await locator.waitFor({ state: "visible", timeout: remaining() });
    await locator.scrollIntoViewIfNeeded({ timeout: remaining() });
  }

  const offset = step.type === "drag" ? step.from : step.position;
  const start = await pointFor(source, offset, remaining());
  const mouse = page.mouse;
  await mouse.move(start.x, start.y);
  if (step.type === "hoverAt") return;

  // Moving over a control may open a menu, move the board, or add an
  // overlay. Do not send a click or press to stale coordinates.
  const current = await pointFor(source, offset, remaining());
  if (current.x !== start.x || current.y !== start.y) {
    throw new Error(`${step.type} 操作前目标位置发生变化，请等待界面稳定`);
  }
  switch (step.type) {
    case "clickAt": return mouse.click(start.x, start.y);
    case "doubleClick": return mouse.dblclick(start.x, start.y);
    case "rightClick": return mouse.click(start.x, start.y, { button: "right" });
    case "wheel": return mouse.wheel(step.deltaX ?? 0, step.deltaY);
    case "mouseDown":
      await pressMouse(mouse);
      return start;
    case "drag": {
      const end = await pointFor(target, step.to, remaining());
      const path = await movementPath(page, start, end, step.steps);
      remaining();
      await pressMouse(mouse);
      try {
        await followPath(page, path, remaining);
        // Native HTML drag-and-drop can require a second move over the drop zone.
        if (target !== source) await mouse.move(end.x, end.y);
        await beforeRelease?.();
      } finally {
        await mouse.up();
      }
    }
  }
}
