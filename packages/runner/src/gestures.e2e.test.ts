import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BrowserCollector } from "./collector.js";
import { performGesture } from "./gestures.js";
import type { PlanLocator } from "./plan.js";

describe("headless canvas and pointer gestures", () => {
  let root: string;
  let collector: BrowserCollector;
  let page: Page;
  const locator = { kind: "css", value: "#board" } as const;
  const locate = (spec: PlanLocator) => page.locator(spec.value);
  const gesture = (step: Parameters<typeof performGesture>[1]) => performGesture(page, step, locate, 3_000);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "collect-gestures-"));
    collector = new BrowserCollector({
      baseUrl: "http://127.0.0.1", artifactDir: root, userDataDir: join(root, "profile"),
      viewport: { width: 800, height: 600 }, channel: "chrome",
    });
    await collector.start();
    page = collector.activePage;
  });

  afterAll(async () => {
    await collector?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("scrolls to a canvas and triggers its real multi-step drag, hover, click, menu and wheel handlers", async () => {
    await page.setContent(`
      <canvas id="board" width="800" height="400"
        style="margin:1200px 0 0 80px; width:400px; height:200px; border:4px solid navy"></canvas>
      <output hidden></output>
      <script>
        const board = document.querySelector('canvas')
        const out = document.querySelector('output')
        let moves = 0
        let startX = 0
        const report = e => {
          if (!e.isTrusted) return
          const box = board.getBoundingClientRect()
          out.value = [e.type, e.clientX-box.x, e.clientY-box.y].join(',')
        }
        board.onpointerdown = e => { startX = e.clientX; moves = 0 }
        board.onpointermove = e => { if (e.buttons) moves++; else report(e) }
        board.onpointerup = e => {
          if (e.isTrusted && e.clientX-startX === 200 && moves >= 5) out.value = '已拖动画布'
        }
        board.onclick = e => { if (moves < 5) report(e) }
        board.ondblclick = report
        board.oncontextmenu = e => { e.preventDefault(); report(e) }
        board.onwheel = e => { e.preventDefault(); if (e.isTrusted) out.value = [e.type, e.deltaX, e.deltaY].join(',') }
      </script>`);
    const output = page.locator("output");
    await gesture({ type: "drag", locator, from: { x: 40, y: 70 }, to: { x: 240, y: 70 }, steps: 12 });
    expect(await output.textContent()).toBe("已拖动画布");
    await gesture({ type: "hoverAt", locator, position: { x: 20, y: 90 } });
    expect(await output.textContent()).toBe("pointermove,20,90");
    await gesture({ type: "clickAt", locator, position: { x: 40, y: 85 } });
    expect(await output.textContent()).toBe("click,40,85");
    await gesture({ type: "doubleClick", locator });
    expect(await output.textContent()).toBe("dblclick,204,104");
    await gesture({ type: "rightClick", locator, position: { x: 180, y: 100 } });
    expect(await output.textContent()).toBe("contextmenu,180,100");
    await gesture({ type: "wheel", locator, deltaX: 30, deltaY: -120 });
    await expect.poll(() => output.textContent()).toBe("wheel,30,-120");
  });

  it("allows a child hit inside the source and drops onto a separate target", async () => {
    await page.setContent(`
      <div id="board" draggable="true" style="width:80px"><span style="display:block">拖动</span></div>
      <div id="drop" style="margin:40px 160px;width:80px;height:40px"></div>
      <script>
        document.querySelector('#board').ondragstart = e => e.dataTransfer.setData('text/plain','已移动')
        const drop = document.querySelector('#drop')
        drop.ondragover = e => e.preventDefault()
        drop.ondrop = e => { e.preventDefault(); drop.textContent = e.dataTransfer.getData('text/plain') }
      </script>`);
    await gesture({ type: "drag", locator, target: { kind: "css", value: "#drop" } });
    expect(await page.locator("#drop").textContent()).toBe("已移动");
  });

  it("hits a shadow canvas but refuses clicks intercepted by an overlay opened on hover", async () => {
    await page.setContent(`
      <div id="host"></div><output></output>
      <div id="overlay" hidden style="position:fixed;inset:0"></div>
      <script>
        const shadow = document.querySelector('#host').attachShadow({mode: 'open'})
        shadow.innerHTML = '<canvas id="board"></canvas>'
        document.onpointerdown = e => document.querySelector('output').value = e.composedPath()[0].id
        shadow.querySelector('canvas').onpointermove = e => {
          if (e.offsetX > 90) document.querySelector('#overlay').hidden = false
        }
      </script>`);
    await gesture({ type: "clickAt", locator, position: { x: 30, y: 40 } });
    expect(await page.locator("output").textContent()).toBe("board");
    await expect(gesture({ type: "clickAt", locator, position: { x: 110, y: 60 } })).rejects.toThrow("遮挡");
    expect(await page.locator("output").textContent()).toBe("board");
  });

  it("rejects clipped, covered and out-of-box points before sending any button presses", async () => {
    await page.setContent(`
      <canvas id="board" style="position:fixed;left:0;top:0;width:900px;height:300px"></canvas>
      <button style="position:fixed;left:80px;top:0;width:100px;height:100px">覆盖</button>
      <output></output>
      <script>document.onpointerdown = () => document.querySelector('output').value = '按下'</script>`);
    await expect(gesture({ type: "clickAt", locator, position: { x: 100, y: 50 } })).rejects.toThrow("遮挡");
    await expect(gesture({ type: "drag", locator, to: { x: 100, y: 50 } })).rejects.toThrow("遮挡");
    await expect(gesture({ type: "drag", locator, to: { x: 805, y: 50 } })).rejects.toThrow("视口");
    await expect(gesture({ type: "clickAt", locator, position: { x: 901, y: 50 } })).rejects.toThrow("元素范围");
    await expect(gesture({ type: "drag", locator, to: { x: 450, y: 150 } })).rejects.toThrow("不能相同");
    expect(await page.locator("output").textContent()).toBe("");
  });

  it("releases the pressed mouse if a move fails", async () => {
    await page.setContent('<canvas id="board"></canvas><output></output><script>document.onpointermove=e=>document.querySelector("output").value=e.buttons</script>');
    const move = page.mouse.move.bind(page.mouse);
    const spy = vi.spyOn(page.mouse, "move").mockImplementationOnce(move).mockRejectedValueOnce(new Error("lost drag"));
    try {
      await expect(gesture({ type: "drag", locator, to: { x: 10, y: 10 } })).rejects.toThrow("lost drag");
    } finally {
      spy.mockRestore();
    }
    await page.mouse.move(12, 12);
    expect(await page.locator("output").textContent()).toBe("0");
  });
});
