import type { Locator, Page } from "playwright-core";
import type { ParsedTriggerPlan, PlanLocator } from "./plan.js";

type Gesture = Extract<ParsedTriggerPlan["steps"][number], {
  type: "drag" | "wheel" | "clickAt" | "hoverAt" | "doubleClick" | "rightClick";
}>;
type Point = { x: number; y: number };

// Mouse coordinates use viewport CSS pixels. Resolve against the rendered
// border box, independently of the canvas backing resolution and page scroll.
async function pointFor(locator: Locator, offset: Point | undefined, timeout: number): Promise<Point> {
  const point = await locator.evaluate((element, position) => {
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
    // A locator can refer to an element inside an open shadow root. Start
    // hit testing at the document so overlays outside that root also count.
    let hit = document.elementFromPoint(clientX, clientY);
    while (hit?.shadowRoot && !element.contains(hit)) {
      const inner = hit.shadowRoot.elementFromPoint(clientX, clientY);
      if (inner === hit) break;
      hit = inner;
    }
    if (!hit || !element.contains(hit) || hit.matches("iframe,frame,embed,object") || window !== window.top) {
      return `坐标 (${x}, ${y}) 未命中目标，可能被遮挡或裁剪`;
    }
    return { x: clientX, y: clientY };
  }, offset, { timeout });
  if (typeof point === "string") throw new Error(point);
  return point;
}

export async function performGesture(
  page: Page,
  step: Gesture,
  locate: (spec: PlanLocator) => Locator,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error(`${step.type} 操作超时 (${timeoutMs}ms)`);
    return timeout;
  };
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
    case "drag": {
      const end = await pointFor(target, step.to, remaining());
      if (start.x === end.x && start.y === end.y) throw new Error("拖拽起点和终点不能相同");
      const steps = step.steps ?? 16;
      await mouse.down();
      try {
        for (let i = 1; i <= steps; i++) {
          remaining();
          await mouse.move(start.x + (end.x - start.x) * i / steps, start.y + (end.y - start.y) * i / steps);
        }
        // Native HTML drag-and-drop can require a second move over the drop zone.
        if (target !== source) await mouse.move(end.x, end.y);
      } finally {
        await mouse.up();
      }
    }
  }
}
