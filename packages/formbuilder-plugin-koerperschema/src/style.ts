export const STYLE = `
:root{--ink:#172035;--soft:#65718a;--line:#e4e8ef;--accent:#6155d9;--accent-soft:#efedff;--card:#fff}
body{margin:0;font:14px/1.45 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer;padding:0;border:0;background:none;border-radius:0}
button:focus-visible,input:focus-visible,select:focus-visible,svg.keys:focus{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{opacity:.38;cursor:default}
.app{display:grid;grid-template-columns:minmax(0,1.22fr) minmax(290px,1fr);gap:16px;padding:2px;align-items:start}
.closed{display:flex;align-items:center;gap:12px;padding:10px 12px;margin:2px;border:1px dashed #cfd6e4;border-radius:12px;color:var(--soft)}
.closed button{margin-left:auto}
.stage{position:relative;padding-top:50px;border-radius:18px;background:radial-gradient(120% 90% at 50% 12%,#fff 0,#f3f6fc 55%,#e7edf8 100%);border:1px solid var(--line);overflow:hidden}
.stage svg.body{display:block;width:100%;height:auto;aspect-ratio:460/500;touch-action:pan-y;user-select:none;-webkit-user-select:none;outline:0;border-radius:18px}
.stage svg.keys:focus{outline-offset:-4px}
.cell{fill:transparent;cursor:pointer;transition:fill .16s}
.cell.near{fill:color-mix(in srgb,var(--tool) 24%,transparent);stroke:var(--tool);stroke-width:1.4;vector-effect:non-scaling-stroke}
.captions{transition:opacity .25s}.is-near .captions{opacity:0}
.is-near .cell:not(.near){stroke:#7f93bd;stroke-opacity:.5;stroke-width:1;stroke-dasharray:1 4;stroke-linecap:round;vector-effect:non-scaling-stroke}
.fine path,[data-layer=marks] path{vector-effect:non-scaling-stroke}
.is-read .cell{cursor:default}
.hot{animation:hot 1.7s ease-in-out infinite}
.flow{animation:flow 1.1s linear infinite}
.ripple{fill:none;stroke:var(--tool);vector-effect:non-scaling-stroke;stroke-width:2.4;animation:ripple .55s ease-out forwards;transform-box:fill-box;transform-origin:center;pointer-events:none}
@keyframes hot{50%{opacity:.35}}
@keyframes flow{to{stroke-dashoffset:-16.8}}
@keyframes ripple{from{transform:scale(.25);opacity:1}to{transform:scale(2.2);opacity:0}}
@keyframes rise{from{opacity:0;transform:translateY(6px)}}
.tools{position:absolute;top:10px;left:10px;right:10px;display:flex;gap:6px;align-items:flex-start;pointer-events:none}
.tools>*{pointer-events:auto}
.round{display:grid;place-items:center;width:34px;height:34px;border-radius:11px;background:rgba(255,255,255,.82);backdrop-filter:blur(8px);border:1px solid var(--line);box-shadow:0 1px 3px rgba(31,44,73,.08)}
.round:hover:not(:disabled){background:#fff;border-color:#cbd3e2}
.pill{display:flex;align-items:center;gap:6px;height:34px;padding:0 12px;border-radius:11px;background:var(--ink);color:#fff;font-weight:600;animation:rise .2s}
.find{position:relative;flex:1;max-width:210px;margin-left:auto}
.find input{width:100%;height:34px;padding:0 10px 0 32px;border:1px solid var(--line);border-radius:11px;background:rgba(255,255,255,.82) no-repeat 10px 50%/14px url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2365718a' stroke-width='2.4' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='m20 20-3.6-3.6'/%3E%3C/svg%3E")}
.hits{position:absolute;z-index:3;top:39px;right:0;width:270px;max-width:80vw;margin:0;padding:5px;list-style:none;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 40px rgba(31,44,73,.16)}
.hits li{padding:6px 9px;border-radius:8px;cursor:pointer}
.hits li[aria-selected=true],.hits li:hover{background:var(--accent-soft)}
.tip{position:absolute;z-index:2;pointer-events:none;padding:4px 9px;border-radius:9px;background:rgba(23,32,53,.92);color:#fff;font-size:12px;font-weight:600;white-space:nowrap;transform:translate(-50%,-140%);transition:opacity .12s}
.tip small{display:block;font-weight:450;font-size:11px;opacity:.75}
.banner{display:flex;align-items:center;gap:10px;height:34px;padding:0 5px 0 13px;border-radius:11px;background:var(--tool);color:#fff;font-size:13px;font-weight:600;white-space:nowrap;animation:rise .2s}
.banner button{padding:3px 10px;border-radius:8px;background:#fff;color:var(--ink);font-weight:650}
.panel{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;min-width:0}
.kinds{display:flex;flex-wrap:wrap;gap:6px}
.kind{display:flex;align-items:center;gap:7px;padding:6px 12px 6px 9px;border:1px solid var(--line);border-radius:999px;background:#fff;font-weight:560;font-size:13px;transition:.15s}
.kind i{width:11px;height:11px;border-radius:50%;background:var(--c)}
.kind[aria-pressed=true]{border-color:var(--c);background:color-mix(in srgb,var(--c) 11%,#fff);box-shadow:0 0 0 1px var(--c) inset}
.card{display:grid;gap:12px;padding:14px;border:1px solid var(--line);border-radius:16px;background:var(--card);box-shadow:0 6px 22px rgba(31,44,73,.07);animation:rise .22s}
.card header{display:flex;align-items:center;gap:9px}
.card h4{margin:0;font-size:15px;font-weight:680}
.card header button{margin-left:auto}
.num{display:grid;place-items:center;flex:none;width:23px;height:23px;border-radius:50%;border:2px solid var(--c);font-size:12px;font-weight:750;background:#fff}
.legend{margin:0 0 5px;font-size:11.5px;font-weight:620;color:var(--soft)}
.chips{display:flex;flex-wrap:wrap;gap:5px}
.chip{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border:1px solid var(--line);border-radius:999px;background:#fff;font-size:12.5px;transition:.12s}
button.chip:hover{border-color:#b9c3d6}
.chip[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:#fff}
.chip.place{background:#f3f5fa;padding-right:5px;font-weight:560}
.chip.place button{display:grid;place-items:center;width:18px;height:18px;border-radius:50%;color:var(--soft);font-size:14px;line-height:1}
.chip.place button:hover{background:#dfe4ee;color:var(--ink)}
.chip.add{border-style:dashed;color:var(--accent);font-weight:600}
.chip.add[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:#fff}
.level{display:flex;align-items:center;gap:10px}
.level svg{flex:none;width:44px;height:44px}
.steps{display:grid;grid-template-columns:repeat(11,1fr);gap:3px;flex:1}
.step{height:32px;border-radius:8px;font-size:12px;font-weight:650;color:var(--soft);background:#f0f3f9;transition:.14s}
.step:hover{transform:translateY(-2px)}
.step.lit{background:var(--s);color:#fff}
.step.lit.warm{color:#4a3508}
.step[aria-pressed=true]{transform:translateY(-2px);box-shadow:0 4px 10px color-mix(in srgb,var(--s) 50%,transparent)}
.ends{display:flex;justify-content:space-between;margin-top:3px;font-size:11px;color:var(--soft)}
.sizes{display:flex;gap:8px}
.sizes label{flex:1;font-size:11.5px;color:var(--soft)}
.field{width:100%;margin-top:2px;padding:7px 10px;border:1px solid #d8deea;border-radius:9px;background:#fff;color:var(--ink);font-size:13px}
.list{display:grid;grid-template-columns:minmax(0,1fr);gap:5px}
.row{display:flex;align-items:center;gap:9px;width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:11px;background:#fff;text-align:left;font-size:13px}
button.row:hover{border-color:#b9c3d6}
.row span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.is-read .row span:last-child{white-space:normal}
.empty{padding:16px;border-radius:14px;background:#f6f8fc;color:var(--soft);font-size:13px}
.empty b{display:block;color:var(--ink);margin-bottom:2px}
.out{display:grid;gap:7px;padding:12px 14px;border-radius:14px;background:#f6f8fc}
.out pre{margin:0;font:inherit;font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
.out pre .own{color:var(--soft)}
.status{display:flex;align-items:center;gap:6px;font-size:12px;color:#10774c}
.status.busy{color:var(--soft)}
.status.bad{color:#b91c1c}
.plainbtn{padding:6px 13px;border:1px solid var(--line);border-radius:9px;background:#fff;font-weight:560;font-size:13px}
.plainbtn:hover{border-color:#b9c3d6}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media(max-width:700px){.app{grid-template-columns:minmax(0,1fr)}.find{max-width:none}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;
