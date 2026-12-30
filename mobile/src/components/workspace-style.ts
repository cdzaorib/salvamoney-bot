export const css = `
.sm {--card:#111715;--edge:#29342f;--ink:#f2faf6;--sub:#a3b5ad;--green:#42edaa;--soft:#17392c;color:var(--ink);font:15px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.sm.light{--card:white;--edge:#d9e6df;--ink:#10241d;--sub:#465f55;--green:#006b48;--soft:#d8f6e8}
.sm *{box-sizing:border-box}
.sm article{border:1px solid var(--edge);background:var(--card);padding:clamp(16px,2vw,28px);border-radius:22px;min-width:0}
.sm h2,.sm h3{font-size:19px;letter-spacing:-.4px;margin:0 0 6px}
.sm h3{margin-top:22px}
.sm p,.sm small,.sm .stats span{color:var(--sub)}
.sm p{margin:6px 0 16px}
.sm small{display:block;font-size:12px}
.sm button,.sm input,.sm select{font:inherit;color:var(--ink);border:1px solid var(--edge);background:var(--card);padding:10px 14px;border-radius:13px;min-height:44px;max-width:100%}
.sm label{display:block;margin:16px 0 0}
.sm input,.sm select{display:block;width:100%;margin-top:6px;accent-color:var(--green)}
.sm button{cursor:pointer;font-size:14px;font-weight:600;transition:background .18s,transform .18s}
.sm button:hover:not(:disabled){background:var(--soft);transform:translateY(-2px)}
.sm button:disabled{opacity:.55;cursor:default}
.sm :focus-visible{outline:3px solid var(--green);outline-offset:2px}
.sm-nav{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:16px}
.sm-nav .privacy{margin-left:auto;color:var(--green)}
.sm button[aria-pressed=true]{background:var(--soft);color:var(--green);border-color:var(--green)}
.sm-body,.sm-grid,.sm .full{display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}
.sm-body{animation:sm-rise .32s ease-out}
.sm-grid{grid-template-columns:minmax(0,1.35fr) minmax(0,1fr)}
.sm .hero{isolation:isolate;position:relative;overflow:hidden;background:linear-gradient(115deg,#0d291f,#063524 65%,#096944);border-color:#215840;color:white}
.sm .hero small,.sm .hero p{color:#b9ead3;letter-spacing:.3px}
.sm .hero strong{display:block;font-size:clamp(32px,4vw,54px);letter-spacing:-1.8px;margin:8px 0}
.sm .hero button,.sm .hero button:hover:not(:disabled){background:#47f1aa;border:0;color:#062618}
.sm-land{position:absolute;inset:0;width:100%;height:100%;z-index:-1;mask-image:linear-gradient(100deg,transparent 15%,black 95%);animation:sm-drift 9s ease-in-out infinite alternate}
.sm .stats{display:grid;align-content:space-evenly;gap:12px}
.sm .stats div,.sm .entry,.sm .legend button{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between}
.sm .stats b{font-size:19px}
.sm .stats div:last-child b{color:var(--green)}
.sm .entry{padding:12px 0;border-top:1px solid var(--edge)}
.sm .entry span{flex:1;min-width:110px}
.sm .breakdown{display:flex;align-items:center;flex-wrap:wrap;gap:18px}
.sm .legend{flex:1;min-width:min(100%,230px)}
.sm .legend button{width:100%;border-color:transparent;text-align:left;padding:8px;justify-content:flex-start}
.sm .legend b{margin-left:auto}
.sm .legend i{height:10px;width:10px;border-radius:50%}
.sm .ring{border-radius:50%;padding:16px;width:180px;aspect-ratio:1;margin:12px auto;animation:sm-rise .55s}
.sm .ring div{border-radius:50%;height:100%;background:var(--card);display:grid;align-content:center;text-align:center}
.sm .full{max-width:760px;width:100%;margin:auto}
@keyframes sm-rise{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
@keyframes sm-drift{to{transform:scale(1.12) translateY(3%)}}
@media(max-width:820px){.sm-grid{grid-template-columns:minmax(0,1fr)}.sm-nav .privacy{margin-left:0}.sm-nav button{flex:auto;padding:8px 10px}}
@media(prefers-reduced-motion:reduce){.sm *{animation:none!important;transition:none!important;transform:none!important}}
`;
