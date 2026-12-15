// Static client for the standalone file. No project data is interpolated into
// the script. All user content comes from escaped table cells or verified images.
export const viewerScript = String.raw`
"use strict";
const $ = selector => document.querySelector(selector);
const table = $("#sheet"), grid = $(".grid"), dialog = $("#lightbox");
const rows = Array.from(table.rows);
const last = rows.length - 1;
const headers = Array.from(table.tHead.querySelectorAll(".heading > span"), label => label.textContent);
const images = Array.from(table.querySelectorAll("tbody img"));
const shortcut = /Mac|iPad|iPhone/.test(navigator.platform) ? "⌘" : "Ctrl";
$("#shortcut").textContent = shortcut + " + C";
let messageTimer;

function focusGrid() {
  grid.focus({ preventScroll: true });
}

function notice(text) {
  clearTimeout(messageTimer);
  const message = $("#message");
  message.textContent = text;
  message.hidden = false;
  messageTimer = setTimeout(() => { message.hidden = true; }, 2200);
}

// Row zero is the worksheet header. Column zero is Chinese, excluding
// the visual row numbers on the left. Shift always extends the original anchor.
let anchor, end, selection;
function select(from, to) {
  $("#message").hidden = true;
  anchor = from;
  end = to;
  const top = Math.min(from[0], to[0]), bottom = Math.max(from[0], to[0]);
  const left = Math.min(from[1], to[1]), right = Math.max(from[1], to[1]);
  let count = 0;
  for (const cell of table.querySelectorAll(".picked,.touched")) cell.className = "";
  for (let i = top; i <= bottom; i++) {
    const cells = rows[i].cells;
    if (i > 0) cells[0].className = "touched";
    for (let j = left; j <= right; j++) {
      const cell = cells[j + 1];
      if (j === 2 && cell.querySelector("img")) count++;
      cell.className = "picked" + (i === top ? " t" : "") + (i === bottom ? " b" : "")
        + (j === left ? " l" : "") + (j === right ? " r" : "");
    }
  }
  if (top > 0) {
    for (let j = left; j <= right; j++) rows[0].cells[j + 1].className = "touched";
  }
  const full = top === 0 && bottom === last && left === 0 && right === 3;
  const summary = (bottom - top + 1) + " 行 × " + (right - left + 1) + " 列"
    + (count ? "　·　" + count + " 张原图" : "");
  selection = { top, bottom, left, right, summary };
  $("#statusText").textContent = !last ? "暂无词条" : full ? "整表（含表头）　·　" + summary : "已选 " + summary;
  $("#copy span").textContent = full ? "复制整表" : "复制选区";
}

function selectAll() {
  focusGrid();
  select([0, 0], [last, 3]);
}
function selectColumn(c) {
  focusGrid();
  select([last ? 1 : 0, c], [last, c]);
}

$("#all").onclick = selectAll;
table.tHead.onclick = event => {
  const header = event.target.closest("th");
  if (header?.id === "corner") selectAll();
  else if (header) selectColumn(+header.dataset.c);
};
table.tBodies[0].onclick = event => {
  const label = event.target.closest("[data-row]");
  if (label) {
    focusGrid();
    select([+label.dataset.row, 0], [+label.dataset.row, 3]);
  }
};

if (images.length) {
  const size = () => {
    const rect = images[0].getBoundingClientRect();
    $("#dimensions").textContent = Math.round(rect.width) + " × " + Math.round(rect.height);
  };
  new ResizeObserver(size).observe(images[0]);
  for (const button of document.querySelectorAll("[data-w]")) {
    button.onclick = () => {
      const edge = table.tHead.getBoundingClientRect().bottom;
      const current = rows.find(row => row.getBoundingClientRect().bottom > edge);
      const before = current?.getBoundingClientRect().top;
      for (const other of document.querySelectorAll("[data-w]")) {
        other.setAttribute("aria-pressed", String(button === other));
      }
      const width = +button.dataset.w;
      document.documentElement.style.setProperty("--shot", width + "px");
      document.documentElement.style.setProperty("--ms", ({144:88, 208:120, 320:208})[width] + "px");
      if (current) grid.scrollTop += current.getBoundingClientRect().top - before;
      focusGrid();
    };
  }
}

// Keep extending the rectangle while the pointer is held at the grid edge.
let drag, frame;
function position(cell) {
  return [+cell.dataset.r, +cell.dataset.c];
}
function followPointer() {
  if (!drag) return;
  const bounds = grid.getBoundingClientRect();
  const top = table.tHead.getBoundingClientRect().bottom;
  const left = $("#corner").getBoundingClientRect().right;
  const { x, y } = drag;
  const dx = x > bounds.right - 12 ? 15 : x < left ? -15 : 0;
  const dy = y > bounds.bottom - 12 ? 16 : y < top ? -16 : 0;
  if (dx || dy) grid.scrollBy(dx, dy);
  const cell = document.elementFromPoint(
    Math.min(bounds.right - 17, Math.max(left + 1, x)),
    Math.min(bounds.bottom - 17, Math.max(top + 1, y))
  )?.closest("td");
  if (cell && table.contains(cell)) {
    const next = position(cell);
    if (next[0] !== end[0] || next[1] !== end[1]) select(anchor, next);
  }
  if (dx || dy) frame = requestAnimationFrame(followPointer);
}

table.addEventListener("pointerdown", event => {
  const cell = event.target.closest("td");
  if (!cell || event.button !== 0 || event.pointerType === "touch") return;
  event.preventDefault();
  focusGrid();
  const p = position(cell);
  select(event.shiftKey ? anchor : p, p);
  drag = { x: event.clientX, y: event.clientY };
});
window.addEventListener("pointermove", event => {
  if (!drag) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  cancelAnimationFrame(frame);
  followPointer();
});
function stopDrag() {
  drag = null;
  cancelAnimationFrame(frame);
}
window.addEventListener("pointerup", stopDrag);
window.addEventListener("pointercancel", stopDrag);
window.addEventListener("blur", stopDrag);

// Preview only on a double click. A single click on an image can therefore
// start or end a rectangular selection just like a click on a text cell.
table.addEventListener("dblclick", event => {
  if (dialog.open || event.shiftKey || event.button !== 0 || !event.target.closest(".shot")) return;
  const cell = event.target.closest("td");
  if (selection.top !== selection.bottom || selection.left !== selection.right) return;
  event.preventDefault();
  view(images.indexOf(cell.querySelector("img")));
});
let lastTap;
table.addEventListener("click", event => {
  const cell = event.target.closest("td");
  if (!cell || event.pointerType !== "touch") return;
  focusGrid();
  const p = position(cell);
  select(event.shiftKey ? anchor : p, p);
  const shot = event.target.closest(".shot");
  const time = performance.now();
  if (!shot || event.shiftKey) lastTap = null;
  else if (lastTap?.shot === shot && time - lastTap.time <= 400) {
    lastTap = null;
    view(images.indexOf(shot.querySelector("img")));
  } else lastTap = { shot, time };
});

document.addEventListener("keydown", event => {
  if (dialog.open) {
    if (event.key === "ArrowLeft") view(previewIndex - 1);
    if (event.key === "ArrowRight") view(previewIndex + 1);
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
    event.preventDefault();
    selectAll();
    return;
  }
  if (event.target.matches("th") && ["Enter", " "].includes(event.key)) {
    event.preventDefault();
    event.target.click();
    return;
  }
  if (event.target !== grid || !last) return;
  if (event.key === "Enter" && end[1] === 2) {
    event.preventDefault();
    view(images.indexOf(rows[end[0]].querySelector("img")));
    return;
  }
  const delta = {ArrowLeft:[0,-1], ArrowRight:[0,1], ArrowUp:[-1,0], ArrowDown:[1,0]}[event.key];
  if (!delta) return;
  event.preventDefault();
  const next = [Math.min(last, Math.max(1, end[0] + delta[0])), Math.max(0, Math.min(3, end[1] + delta[1]))];
  select(event.shiftKey ? anchor : next, next);
  rows[next[0]].cells[next[1] + 1].scrollIntoView({ block: "nearest", inline: "nearest" });
});

// Rebuild just the selected rectangle. The clipboard must not include the
// viewer's CSS sizes, buttons or numbers. Keep missing image cells in place.
function clipboardContent() {
  const result = document.createElement("table");
  result.setAttribute("border", "1");
  const plain = [];
  const { top, bottom, left, right } = selection;
  for (let i = top; i <= bottom; i++) {
    const row = result.insertRow();
    const fields = [];
    for (let j = left; j <= right; j++) {
      const source = rows[i].cells[j + 1];
      const cell = row.insertCell();
      const image = source.querySelector("img");
      if (image) {
        const original = document.createElement("img");
        original.src = image.src;
        original.alt = image.alt;
        cell.append(original);
        fields.push("");
      } else {
        const value = i ? source.textContent : headers[j];
        cell.textContent = value;
        if (!i) cell.style.fontWeight = "bold";
        fields.push(value.replace(/[\r\n\t]+/g, " "));
      }
    }
    plain.push(fields.join("\t"));
  }
  return { html: result.outerHTML, plain: plain.join("\n") };
}

document.addEventListener("copy", event => {
  if (dialog.open || !selection || !event.clipboardData) return;
  const { html, plain } = clipboardContent();
  event.preventDefault();
  event.clipboardData.setData("text/plain", plain);
  event.clipboardData.setData("text/html", html);
  notice("已复制 " + selection.summary);
});
async function copyNow() {
  focusGrid();
  // The synchronous copy event also works for offline file:// documents.
  try { if (document.execCommand("copy")) return; } catch {}
  try {
    const { html, plain } = clipboardContent();
    await navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob([html], {type: "text/html"}),
      "text/plain": new Blob([plain], {type: "text/plain"}),
    })]);
    notice("已复制 " + selection.summary);
  } catch {
    notice("请按 " + shortcut + " + C 复制选区");
  }
}
$("#copy").onclick = copyNow;
$("#shotCopy").onclick = () => { selectColumn(2); copyNow(); };

let previewIndex = 0;
function zoom(real) {
  $(".viewer").classList.toggle("real", real);
  $("#scale").textContent = real ? "适应窗口" : "原始尺寸";
}
function view(index) {
  const image = images[index];
  if (!image) return;
  previewIndex = index;
  $("#name").textContent = image.closest("tr").cells[1].textContent + "　·　" + image.alt;
  $("#meta").textContent = (index + 1) + " / " + images.length + "　　"
    + image.dataset.width + " × " + image.dataset.height + " px";
  $("#raw").src = image.src;
  $("#raw").alt = image.alt;
  $("#download").href = image.src;
  $("#download").download = image.alt.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") + "." + image.dataset.ext;
  $("#prev").disabled = index === 0;
  $("#next").disabled = index === images.length - 1;
  if (!dialog.open) {
    zoom(false);
    dialog.showModal();
  }
  $(".viewer").scrollTo(0, 0);
}
$("#close").onclick = () => dialog.close();
$("#prev").onclick = () => view(previewIndex - 1);
$("#next").onclick = () => view(previewIndex + 1);
$("#scale").onclick = $("#raw").onclick = () => zoom(!$(".viewer").classList.contains("real"));
dialog.addEventListener("close", focusGrid);
dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
if (last) select([1, 0], [1, 3]);
else selectAll();
`;
