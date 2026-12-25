import type { Page } from "playwright-core";

export interface SweepOptions {
  unsafeButtonPattern?: string;
  panSelector?: string;
  canvasPan?: boolean;
  maxInteractions?: number;
  enabled?: boolean;
  interactionEnabled?: boolean;
}

/** Inspect just the foreground layer. Returning to the parent is itself one
 * bounded step, so each state can be photographed before it is dismissed. */
export function nextInteraction(page: Page, id: string, options: SweepOptions) {
  return page.evaluate(({ id, options }) => {
    const unsafe = /删除|移除|销毁|清空|清除|付款|转账|下单|退款|开通|充值|扣款|结算|结账|拒绝|解绑|绑定|安装|卸载|重启|恢复|同步|导入|批量操作|归档|作废|注销|退出|登出|确定|确认|保存|提交|支付|重置|发送|购买|发布|撤销|授权|审批|同意|执行|运行|上传|导出|下载|启用|停用|关闭|取消|\b(?:delete|remove|destroy|confirm|ok|submit|save|send|pay|purchase|checkout|refund|transfer|clear|approve|reject|sync|import|install|uninstall|restart|restore|archive|publish|reset|grant|run|execute|upload|download|export|enable|disable|close|cancel|log\s*out|sign\s*out)\b/i;
    const customUnsafe = options.unsafeButtonPattern ? new RegExp(options.unsafeButtonPattern, "i") : undefined;
    const ignored = '[data-collect-i18n-ignore], [inert], [hidden], [disabled], [aria-disabled="true"], [aria-hidden="true"]';
    const visible = (el: Element) => !!el.getClientRects().length && !el.closest(ignored) &&
      getComputedStyle(el).visibility === "visible" && getComputedStyle(el).opacity !== "0";
    const dialog = '[aria-haspopup="dialog"], [popovertarget], [command="show-modal"], [data-bs-toggle="modal"]';
    const hover = '[aria-haspopup="menu"], [aria-haspopup="true"], [data-trigger~="hover"], [data-bs-trigger~="hover"], [data-bs-toggle="tooltip"], .el-tooltip__trigger, .ant-dropdown-trigger';
    const layerSelector = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"], .el-dialog, .el-drawer, .ant-modal, .ant-drawer-content, .n-modal, .arco-modal';
    const layers = [...document.querySelectorAll(layerSelector)].filter(el => {
      if (!visible(el)) return false;
      // Persistent application menus are navigation, not modal popups.
      if (!el.matches('[role="menu"]')) return true;
      return ["fixed", "absolute"].includes(getComputedStyle(el).position) ||
        el.closest('[popover], .el-popper, .ant-dropdown, [data-popper-placement]') !== null;
    });
    // Native dialogs are in the browser's top layer. Among stacked dialogs
    // exclude covered parents even if they come later in document order.
    const layer = layers.reverse().find(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit && el.contains(hit);
    }) ?? layers[0];
    const root = layer ?? document;
    const buttons = 'button, [role="button"]';
    const tabs = '[role="tab"], details:not([open]) > summary, [aria-expanded="false"][aria-controls]';
    const all = [dialog, hover, tabs, buttons, "[aria-describedby]", "[aria-controls]", '[role="menuitem"]'].join(", ");
    let chosen: { element: Element; action: "click" | "hover"; rank: number } | undefined;
    for (const el of root.querySelectorAll<HTMLElement>(all)) {
      if (!(el instanceof HTMLElement) || el.hasAttribute("data-ci18n-ix-swept") || !visible(el)) continue;
      // A decorated icon/span inherits its enclosing control's click. Never
      // let its harmless tooltip bypass checks on a submit or danger button.
      if (el.parentElement?.closest('button, a[href], label, [role="button"], [role="menuitem"], [role="tab"], summary')) continue;
      if (el.matches('label, input, select, textarea, [contenteditable="true"], [role="switch"], [role="checkbox"], [role="radio"]')) continue;
      if (el.matches('[aria-expanded="true"], [aria-selected="true"], [type="submit"], [type="reset"], [formaction], a[href]')) continue;
      if (el instanceof HTMLButtonElement && el.form && el.type !== "button") continue;
      const references = (attribute: string) => (el.getAttribute(attribute) || "").split(/\s+/)
        .filter(Boolean).map(ref => document.getElementById(ref));
      const labels = [el.getAttribute("aria-label"), el.title, el.textContent,
        ...references("aria-labelledby").map(node => node?.textContent)]
        .map(text => text?.replace(/[\u2060-\u2064]/g, "").trim()).filter(Boolean);
      if (labels.some(label => label && (unsafe.test(label) || customUnsafe?.test(label)))) continue;
      const opener = el.matches(dialog) || references("aria-controls").some(node => node?.matches('dialog, [role="dialog"]'));
      const tooltip = el.matches(hover) || references("aria-describedby").some(node => node?.matches('[role="tooltip"]'));
      const navigation = el.matches(buttons + ', [role="menuitem"]') && labels.some(label => label &&
        /详情|查看|更多|展开|高级|预览|明细|帮助|下一步|\b(?:view|details|more|expand|advanced|preview|help|next)\b/i.test(label));
      const rank = opener ? 0 : tooltip ? 1 : navigation ? 2 : el.matches(tabs) ? 3 : 4;
      // Inside a dialog/menu never try arbitrary or unlabeled action buttons.
      if (rank === 4 && (layer || !el.matches(buttons) || !labels.length)) continue;
      if (layer?.matches('[role="alertdialog"]') && rank !== 1) continue;
      if (chosen && chosen.rank <= rank) continue;
      chosen = { element: el, action: rank === 1 ? "hover" : "click", rank };
      if (rank === 0) break;
    }

    // Pan only a declared background or a canvas advertising a grab cursor.
    // Never drag a node, drawing tool, arbitrary SVG or a control on top.
    if (options.canvasPan !== false && (!chosen || chosen.rank >= 4)) {
      const base = 'canvas, .vue-flow__pane, .react-flow__pane, .leaflet-container';
      const selector = options.panSelector ? base + ", " + options.panSelector : base;
      for (const el of root.querySelectorAll(selector)) {
        if (!visible(el) || el.closest('[draggable="true"], button, a, input, textarea, [role="button"], [contenteditable="true"]')) continue;
        if (getComputedStyle(el).cursor !== "grab" && !(options.panSelector && el.matches(options.panSelector))) continue;
        const index = Number(el.getAttribute("data-ci18n-pan") || 0);
        // From the initial view visit left, right, center, up, down, center.
        const direction = [[-1, 0], [2, 0], [-1, 0], [0, -1], [0, 2], [0, -1]][index];
        if (!direction) continue;
        const r = el.getBoundingClientRect();
        const left = Math.max(r.left, 0), top = Math.max(r.top, 0);
        const w = Math.min(innerWidth, r.right) - left, h = Math.min(innerHeight, r.bottom) - top;
        if (w < 100 || h < 70) continue;
        const x = left + w / 2, y = top + h / 2;
        const dx = direction[0] * w * 0.19, dy = direction[1] * h * 0.19;
        if (document.elementFromPoint(x - dx, y - dy) !== el || document.elementFromPoint(x + dx, y + dy) !== el) continue;
        el.setAttribute("data-ci18n-pan", String(index + 1));
        el.setAttribute("data-ci18n-ix-swept", id);
        return { action: "pan" as const, from: { x: x - dx - r.x, y: y - dy - r.y }, to: { x: x + dx - r.x, y: y + dy - r.y } };
      }
    }
    if (chosen) {
      chosen.element.setAttribute("data-ci18n-ix-swept", id);
      return { action: chosen.action };
    }
    if (layer && !layer.hasAttribute("data-ci18n-escape") && !layer.matches('[role="alertdialog"]')) {
      layer.setAttribute("data-ci18n-escape", id);
      return { action: "back" as const };
    }
    return null;
  }, { id, options });
}
