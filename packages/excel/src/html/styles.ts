export const styles = `
:root { color-scheme: light; --ink: #152e32; --sub: #596d72; --a: #08735f; --line: #dce5e5; --tone: #e7f6f0; --shot: 208px; --pad: 10px }
* { box-sizing: border-box }
body { margin: 0; background: #f5f8f8; color: var(--ink); font: 14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif; -webkit-font-smoothing: antialiased }
button,a { font: inherit; color: inherit; cursor: pointer }
button,a.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; white-space: nowrap; text-decoration: none; border: 1px solid #cddad9; background: #fff; font-size: 14px; font-weight: 530; border-radius: 8px; height: 37px; padding: 0 14px; transition: background .12s }
svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; flex: none }
button:hover,a.btn:hover { background: #edf5f3 }
button:focus-visible,a:focus-visible,.grid:focus-visible,th:focus-visible { outline: 2px solid #08836d; outline-offset: 2px }
button.primary { color: white; background: var(--a); border-color: var(--a) }
button.primary:hover { background: #075743 }
button:disabled { opacity: .45; cursor: default }
main { max-width: 1352px; padding: 0 38px; margin: auto; display: flex; flex-direction: column; height: 100vh; height: 100dvh }
header,.brand,.tools,.controls,.size,footer,.heading,.legend,dialog nav,dialog header { display: flex; align-items: center }
header { justify-content: space-between; gap: 15px; flex-wrap: wrap; padding: 27px 0 18px }
h1 { font-size: 23px; line-height: 1.25; letter-spacing: .2px; margin: 0; font-weight: 680 }
.brand { gap: 11px }
.logo { background: #067461; display: grid; place-items: center; color: #fff; width: 40px; height: 40px; border-radius: 11px }
.logo svg { width: 26px; height: 26px }
.brand small { font-size: 11px; letter-spacing: 1.2px; font-weight: 650; color: #617678; display: block; margin-bottom: 1px }
.stats { font-size: 13px; color: #51666c; font-variant-numeric: tabular-nums; display: flex; align-items: center; gap: 12px }
.stats i { height: 13px; width: 1px; background: #ccdad8 }
strong { font-weight: 650; color: #193839 }
.tools { justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 14px }
.legend,.controls { gap: 9px }
.legend { color: var(--sub); font-size: 13px }
.size { background: #e6ecec; padding: 3px; gap: 2px; border-radius: 9px }
.size button { height: 29px; border: 0; background: transparent; font-size: 13px; padding: 0 13px; border-radius: 6px }
.size button[aria-pressed=true] { background: white; box-shadow: 0 1px 3px #152e321a; font-weight: 650; color: #096653 }
.size button:hover { color: var(--a) }
#shotCopy { color: #126754 }
.grid { flex: 1; min-height: 180px; border: 1px solid #d6e0df; border-radius: 12px; overflow: auto; scroll-padding: 46px 0 0 55px; background: white; box-shadow: 0 1px 3px #12332c06; overscroll-behavior: contain; scrollbar-color: #bccbc9 transparent; scrollbar-width: thin }
table { table-layout: fixed; width: 100%; min-width: calc(592px + var(--shot)); border-spacing: 0; user-select: none; -webkit-user-select: none }
th,td { text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; background: #fff; border: 0; border-bottom: 1px solid var(--line); border-right: 1px solid var(--line); padding: var(--pad) 20px; vertical-align: middle; position: relative }
th:last-child,td:last-child { border-right: 0 }
tbody tr:last-child>* { border-bottom: 0 }
thead th { position: sticky; top: 0; background: #edf3f2; z-index: 3; height: 45px; cursor: pointer; font-weight: 600; font-size: 14px; color: #304c50; white-space: nowrap; padding: 0 20px }
th:first-child { width: 55px; padding: 0; text-align: center; position: sticky; left: 0; cursor: pointer }
thead th:first-child { z-index: 5 }
th:first-child svg { vertical-align: middle }
tbody th { background: #f7fafa; color: #6d8083; font: 12px ui-monospace,monospace; z-index: 1 }
.heading { gap: 9px }
.heading i { font: 11px ui-monospace,monospace; font-style: normal; color: #6c8385 }
.heading svg { margin-left: auto; width: 16px; color: #487772 }
td { font-size: 15px; cursor: cell }
td[data-c="1"] { color: #465c60 }
td[data-c="2"] { color: var(--sub); padding: var(--pad) 0; text-align: center }
code { font: 13px ui-monospace,SFMono-Regular,Consolas,monospace; color: #23645d; word-break: break-all }
tbody tr:hover td { background: #fafcfc }
th:hover,th.touched { background: #d8eee7; color: #0b705b }
#sheet .picked { background: var(--tone); border-color: transparent; box-shadow: inset var(--lx,0px) 0 #07856c,inset var(--rx,0px) 0 #07856c,inset 0 var(--ty,0px) #07856c,inset 0 var(--by,0px) #07856c,inset -1px -1px #cde9df }
.l { --lx: 2px }
.r { --rx: -2px }
.t { --ty: 2px }
.b { --by: -2px }
.shot { display: block; position: relative; padding: 0; margin: auto; width: var(--shot); height: auto; border-radius: 5px; border: 0; cursor: cell; touch-action: manipulation; overflow: hidden; outline: 1px solid #152e321a; outline-offset: 0 }
.shot img { display: block; width: 100%; height: auto; aspect-ratio: 8/5; object-fit: contain; pointer-events: none }
.shot span { position: absolute; bottom: 6px; right: 6px; padding: 5px; color: white; background: #122f32d9; display: grid; place-items: center; border-radius: 5px; opacity: 0; transition: opacity .12s; pointer-events: none }
.shot:hover span { opacity: 1 }
footer { min-height: 49px; gap: 15px; justify-content: space-between; font-size: 12px; color: #5c6e74; flex-wrap: wrap; padding: 10px 1px }
output { font-variant-numeric: tabular-nums; color: #087161; font-weight: 580 }
kbd { font: 12px system-ui; border: 1px solid #cedad8; border-radius: 4px; padding: 0 4px; background: white }
dialog { width: min(1540px,96vw); padding: 0; border: 0; color: var(--ink); border-radius: 14px; max-height: 95vh; box-shadow: 0 15px 80px #10272e26 }
dialog::backdrop { background: #0b222acc }
dialog header { padding: 15px 19px; gap: 12px }
dialog header>div { min-width: 0; overflow-wrap: anywhere; max-height: 12vh; overflow: auto }
dialog nav { gap: 8px }
dialog h2 { margin: 0; font-size: 17px }
dialog button,dialog a.btn { height: 34px; padding: 0 10px; font-size: 13px }
dialog small { display: block; color: #607573; font-size: 12px; margin-top: 2px }
.viewer { overflow: auto; display: flex; height: min(75vh,940px); background: #eaf0ef; border-top: 1px solid var(--line) }
#raw { display: block; margin: auto; max-width: 100%; max-height: 100%; object-fit: contain; cursor: zoom-in }
.real #raw { flex: none; max-width: none; max-height: none; cursor: zoom-out }
.thin { font-size: 12px; color: #62797a }
#message { position: fixed; left: 50%; bottom: 60px; transform: translateX(-50%); z-index: 9; color: white; background: #123e36; padding: 10px 20px; border-radius: 9px; box-shadow: 0 2px 8px #122e3321; pointer-events: none; white-space: nowrap; font-size: 14px }
@media (max-width: 920px) {
  main { padding: 0 16px }
  .legend .thin,footer .help { display: none }
  header { padding: 18px 0 14px }
  h1 { font-size: 20px }
  .tools { gap: 8px }
  .controls { gap: 6px }
  .controls button { padding: 0 10px }
  footer { min-height: 40px }
  .stats { font-size: 12px; gap: 9px }
}
@media (max-width: 690px) {
  main { padding: 0 10px }
  header { gap: 9px; padding: 14px 0 }
  .stats { gap: 6px; font-size: 11px }
  .stats .resolution,.stats i { display: none }
  .tools { gap: 9px; margin-bottom: 10px }
  .controls { width: 100% }
  .controls button { font-size: 13px; padding: 0 8px; flex: 1; gap: 4px }
  .legend .thin { display: inline }
  dialog nav { flex-wrap: wrap; gap: 6px }
  dialog header { padding: 10px }
  dialog .viewer { height: 57vh }
  button svg { width: 15px; height: 15px }
  .brand small { font-size: 10px }
  .logo { width: 34px; height: 34px }
  #sheet { min-width: calc(220px + var(--ms,120px)) }
  #sheet col:first-child { width: 30px !important }
  #sheet col:nth-child(4) { width: calc(var(--ms,120px) + 12px) !important }
  #sheet col:last-child { width: 21% !important }
  #sheet th,#sheet td { font-size: 13px; padding: 6px }
  #sheet th { height: 39px }
  #sheet th:first-child { padding: 0; font-size: 11px }
  #sheet code { font-size: 11px }
  .heading { gap: 3px }
  .heading i,.heading svg { display: none }
  .shot { width: var(--ms,120px) }
  footer { font-size: 11px }
  #message { font-size: 12px }
}
@media (max-width: 365px) {
  .stats,.controls svg { display: none }
  .controls button { padding: 0 4px }
}
@media (max-height: 530px) {
  header { padding: 7px 0 }
  .brand small { display: none }
  .logo { width: 32px; height: 32px }
  footer { min-height: 31px; padding: 4px }
  .tools { margin-bottom: 7px }
}
`;
