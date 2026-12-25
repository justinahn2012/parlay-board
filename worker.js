/* Parlay board backend.
 *
 * Auth notes, because two things here are load-bearing:
 *
 * 1. Credentials never enter the board blob. GET /api/state returns the whole
 *    shared document to every client, so anything stored there is public to the
 *    league. Users, hashes and sessions live under separate Durable Object keys
 *    that no endpoint ever returns.
 *
 * 2. Clients write the entire document, so a session alone would not stop one
 *    member overwriting another's pick. Every write is diffed against the
 *    stored state and rejected unless the change is one that member is allowed
 *    to make. Without that, logging in would only be decoration.
 *
 * Passwords are PBKDF2-SHA256, 150k iterations, per-user salt. Sessions are
 * 256-bit random tokens in an HttpOnly cookie. The first account created
 * becomes moderator.
 */

/* Password stretching happens in the BROWSER, not here. The Workers free plan
   allows 10ms of CPU per request and PBKDF2 at a sane iteration count costs
   ~24ms, so doing it server-side gets the request killed with Error 1102. The
   client derives a key with PBKDF2 (no CPU limit in a browser) and sends that;
   the server stores a single SHA-256 of it, which costs well under a
   millisecond. The stretching still protects the stored data, it just runs
   where there is budget for it. */
/* A season plus playoffs is about five months, and a 60 day session logged
   everyone out somewhere around week 10. */
/* The whole page, inlined so the repo is two files with no folders. */
const HTML = "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<style>\n@import url('https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap');\n:root{\n  --board:#212734;--board-deep:#181D28;--line:rgba(232,228,217,.13);\n  --chalk:#E8E4D9;--dim:#8D94A4;--ticket:#FBF7EE;--tedge:#EDE6D6;\n  --ink:#1B1814;--inkdim:#7A7266;--gold:#DFA829;--teal:#57A9A4;--red:#C4483C;\n  /* Ember band. The light end is darker than the mockup was: cream captions\n     only reach 2.8:1 against #D2662C, short of the 4.5:1 body-text threshold,\n     and the caption sits over exactly that end of the gradient. */\n  --ember-1:#3B1B4D;--ember-2:#8A2D42;--ember-3:#9C4018;\n  --ember-ink:#FFE9C9;--ember-dim:rgba(255,233,201,.88);\n  --sans:'Archivo','Helvetica Neue',Arial,sans-serif;\n  --mono:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;\n}\n*{box-sizing:border-box}\nbody{margin:0;background:var(--board);color:var(--chalk);font-family:var(--sans);\n  font-size:15px;line-height:1.45;-webkit-font-smoothing:antialiased;padding:0 0 70px}\n.wrap{max-width:680px;margin:0 auto;padding:0 16px}\nbutton{font-family:inherit;color:inherit;cursor:pointer}\n:focus-visible{outline:2px solid var(--gold);outline-offset:2px;border-radius:3px}\n.num{font-family:var(--mono);font-variant-numeric:tabular-nums;letter-spacing:-.02em}\n.hide{display:none!important}\n\n.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 10px;padding:20px 0 14px}\n.wk{display:flex;align-items:center;gap:4px}\n.wk h1{margin:0;font-size:19px;font-weight:600;letter-spacing:-.01em;min-width:88px;text-align:center}\n.arw{background:none;border:1px solid var(--line);border-radius:50%;width:28px;height:28px;\n  font-size:14px;color:var(--dim);line-height:1;padding:0}\n.arw:disabled{opacity:.25;cursor:default}\n.tabs{display:flex;gap:3px;background:var(--board-deep);border-radius:20px;padding:3px}\n.tab{background:none;border:0;border-radius:16px;padding:6px 13px;font-size:12.5px;color:var(--dim);white-space:nowrap}\n@media(max-width:440px){.tab{padding:6px 10px;font-size:12px}.wk h1{min-width:70px;font-size:18px}}\n.tab[aria-selected=\"true\"]{background:var(--chalk);color:var(--board);font-weight:500}\n.status{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dim);padding-bottom:12px}\n.dot{width:6px;height:6px;border-radius:50%;background:var(--dim)}\n.dot.on{background:var(--teal);box-shadow:0 0 0 3px rgba(87,169,164,.18)}\n\n.alert{background:rgba(196,72,60,.14);border:1px solid rgba(196,72,60,.5);border-radius:6px;\n  padding:12px 14px;margin-bottom:14px;font-size:13.5px}\n.alert b{color:var(--red);font-weight:600}\n\n.ticket{position:relative;background:var(--ticket);color:var(--ink);border-radius:4px;\n  padding:20px 20px 0;box-shadow:0 18px 38px -20px rgba(0,0,0,.75)}\n.thead{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;\n  padding-bottom:12px;border-bottom:1px solid var(--tedge)}\n.ttl{font-size:16px;font-weight:700;letter-spacing:-.01em}\n.ttl span{display:block;font-size:12px;font-weight:400;color:var(--inkdim)}\n.stake{display:flex;align-items:center;gap:1px;font-size:13px;color:var(--inkdim)}\n.stake input{width:60px;background:#F2ECDE;border:1px solid var(--tedge);border-radius:3px;\n  padding:5px;font-family:var(--mono);font-size:14px;color:var(--ink);text-align:right}\n.legs{list-style:none;margin:0;padding:4px 0}\n.legs li{display:flex;align-items:center;gap:9px;padding:8px 0;border-bottom:1px dotted #E2DACA}\n.legs li:last-child{border-bottom:0}\n.lg{flex:1;min-width:0}\n.lgp{display:block;font-size:14px;font-weight:600;letter-spacing:-.01em}\n.lgw{display:block;font-size:12px;color:var(--inkdim);margin-top:2px}\n.lgo{font-family:var(--mono);font-size:13.5px;color:var(--ink)}\n.mark{font-family:var(--mono);font-size:12px;width:18px;text-align:center}\n.mark.w{color:#3F7D4E}.mark.l{color:var(--red)}.mark.p{color:var(--inkdim)}\n.empty{padding:14px 0 16px;font-size:13.5px;color:var(--inkdim)}\n.tear{position:relative;margin:0 -20px;border-top:1px dashed #D6CCB6;height:0}\n.tear::before,.tear::after{content:\"\";position:absolute;top:-9px;width:18px;height:18px;\n  border-radius:50%;background:var(--board)}\n.tear::before{left:-9px}.tear::after{right:-9px}\n/* Ember band. The ticket stays paper and the colour sits under the payout\n   alone, so the one number everyone looks at is the only thing shouting.\n   Full-bleed to the ticket edge, rounded to match its bottom corners -- the\n   ticket cannot use overflow:hidden or it would clip the tear notches. */\n.pay{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;\n  margin:0 -20px;padding:16px 20px 20px;border-radius:0 0 4px 4px;\n  background:linear-gradient(100deg,var(--ember-1) 0%,var(--ember-2) 52%,var(--ember-3) 100%)}\n.fig{font-family:var(--mono);font-size:31px;font-weight:500;line-height:1;\n  letter-spacing:-.03em;color:var(--ember-ink)}\n.cap{font-size:11.5px;color:var(--ember-dim);margin-top:5px}\n.pay .r{text-align:right}.pay .r .fig{font-size:21px;color:#fff}\n\n/* Blackout lives in one persistent token rather than a button per leg, so a\n   destructive action isn't repeated four times down the ticket at 24px tall. */\n#boBar{margin-top:14px}\n.tok{display:flex;align-items:center;gap:12px;width:100%;text-align:left;\n  background:var(--board-deep);border:1px solid var(--line);border-radius:8px;padding:13px 14px;\n  min-height:52px;font-size:13.5px;color:var(--chalk)}\n.tok .tk{width:26px;height:26px;border-radius:50%;flex:none;display:grid;place-items:center;\n  font-size:13px;background:rgba(196,72,60,.18);color:var(--red);border:1px solid rgba(196,72,60,.5)}\n.tok .tt{flex:1;min-width:0;line-height:1.35}\n.tok .tt small{display:block;color:var(--dim);font-size:11.5px}\n.tok.live{border-color:rgba(196,72,60,.45)}\n.tok.spent .tk{background:#2E3547;color:var(--dim);border-color:var(--line)}\n.tok .go2{flex:none;background:var(--chalk);color:var(--board);border:0;border-radius:6px;\n  padding:9px 13px;font-size:12.5px;font-weight:600;min-height:38px}\n.tok .lnk{flex:none;background:none;border:1px solid var(--line);border-radius:6px;\n  padding:9px 12px;font-size:12px;color:var(--dim);min-height:38px}\n\n.sheet{position:fixed;inset:0;background:rgba(16,20,28,.72);z-index:30;display:flex;\n  align-items:flex-end;justify-content:center}\n.sheet-in{width:100%;max-width:520px;background:var(--board);border-radius:14px 14px 0 0;\n  padding:6px 16px calc(20px + env(safe-area-inset-bottom));max-height:86vh;overflow-y:auto;\n  border-top:1px solid var(--line)}\n@media(min-width:560px){.sheet{align-items:center}.sheet-in{border-radius:14px;padding-bottom:20px}}\n.sheet-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;\n  padding:12px 0 10px;position:sticky;top:0;background:var(--board)}\n.sheet-hd h2{margin:0;font-size:16px;font-weight:600}\n.x{background:none;border:0;font-size:26px;line-height:1;color:var(--dim);padding:4px 10px;min-height:44px}\n.who{margin-left:auto;display:flex;align-items:center;gap:7px;font-size:11px;color:var(--dim)}\n.badge{background:rgba(223,168,41,.16);color:var(--gold);border-radius:10px;padding:1px 7px;font-size:10px}\n.linkish{background:none;border:0;color:var(--dim);font-size:11.5px;text-decoration:underline;\n  padding:4px 2px;font-family:var(--sans)}\n.linkish:hover{color:var(--chalk)}\n.gi .linkish{display:block;width:100%;text-align:center;margin-top:10px;font-size:13px}\n.fld{display:block;margin-bottom:10px}\n.fld span{display:block;font-size:11.5px;color:var(--dim);margin-bottom:5px}\n.fld input{width:100%;background:var(--board-deep);border:1px solid var(--line);border-radius:8px;\n  padding:13px 14px;font-size:16px;color:var(--chalk);min-height:48px}\n.opt2{display:block;width:100%;text-align:left;background:var(--board-deep);\n  border:1px solid var(--line);border-radius:8px;padding:15px 16px;margin-bottom:9px;min-height:64px;\n  font-family:var(--sans);color:var(--chalk);cursor:pointer}\n.opt2 .o1{display:block;font-size:15.5px;font-weight:600;letter-spacing:-.01em}\n.opt2 .o2{display:block;font-size:12px;color:var(--dim);margin-top:3px;line-height:1.4}\n.opt2.ok:not(:disabled){border-color:rgba(223,168,41,.5)}\n.opt2.ok:not(:disabled) .o1{color:var(--gold)}\n.opt2.ok:not(:disabled):hover{background:rgba(223,168,41,.1)}\n.opt2.bad:not(:disabled){border-color:rgba(196,72,60,.5)}\n.opt2.bad:not(:disabled) .o1{color:#E2857A}\n.opt2.bad:not(:disabled):hover{background:rgba(196,72,60,.1)}\n.opt2:disabled{opacity:.42;cursor:not-allowed}\n.pick.dead{opacity:.55;border-style:dashed;border-color:rgba(196,72,60,.55);background:rgba(196,72,60,.07)}\n.pick.dead .p1{text-decoration:line-through;text-decoration-color:rgba(196,72,60,.85);color:var(--dim)}\n.pick.dead .p2{color:#C4483C;font-size:9px}\n.pick.taken{opacity:.45}\n.pick.noline{opacity:.4;border-style:dashed}\n.pick.noline .p2{color:var(--gold)}\n.game.shutgame{opacity:.6}\n.game.shutgame .tn{text-decoration:line-through;text-decoration-color:rgba(232,228,217,.3)}\n.sheet p.note{font-size:12.5px;color:var(--dim);line-height:1.6;margin:2px 0 14px}\n.big{display:block;width:100%;text-align:center;background:var(--gold);color:#241D08;border:0;\n  border-radius:8px;padding:15px;font-size:15px;font-weight:600;min-height:52px;\n  text-decoration:none;margin-bottom:9px;box-sizing:border-box}\n.ghost{display:block;width:100%;text-align:center;background:none;border:1px solid var(--line);\n  border-radius:8px;padding:14px;font-size:14px;color:var(--dim);min-height:50px}\n.warn{background:rgba(196,72,60,.12);border:1px solid rgba(196,72,60,.4);border-radius:8px;\n  padding:12px 13px;font-size:13px;margin-bottom:12px;line-height:1.5}\n\n.feed{padding:14px 0 0}\n.fitem.shut{border-left-color:rgba(232,228,217,.3)}\n.fitem{font-size:12.5px;color:var(--dim);padding:6px 0 6px 12px;border-left:2px solid rgba(196,72,60,.45);\n  display:flex;align-items:center;justify-content:space-between;gap:10px}\n.fitem b{color:var(--chalk);font-weight:500}\n.undo{background:none;border:1px solid var(--line);border-radius:4px;padding:3px 8px;\n  font-size:11px;color:var(--dim);white-space:nowrap;flex:none}\n.undo:hover{color:var(--chalk);border-color:rgba(232,228,217,.34)}\n.dline{padding:9px 0 2px;font-size:11.5px;color:var(--dim)}\n.dline.shut{color:var(--gold)}\n.roster{display:flex;flex-wrap:wrap;gap:7px;padding:16px 0 2px}\n.chip{display:flex;align-items:center;gap:6px;padding:5px 11px 5px 6px;border-radius:20px;\n  background:var(--board-deep);border:1px solid var(--line);font-size:12.5px;color:var(--dim)}\n.chip.in{color:var(--chalk);border-color:rgba(223,168,41,.4)}\n.chip.hit{border-color:rgba(196,72,60,.5);color:#E2A49D}\n.pip{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;\n  font-size:9.5px;font-weight:700;background:#2E3547;color:var(--dim);flex:none}\n.chip.in .pip{background:var(--gold);color:#241D08}\n.chip.hit .pip{background:var(--red);color:#fff}\n\n.bar{display:flex;align-items:center;justify-content:space-between;gap:10px;\n  padding:26px 0 8px;border-bottom:1px solid var(--line);flex-wrap:wrap}\n.bar h2{margin:0;font-size:13px;font-weight:600}\n.tools{display:flex;gap:5px;flex-wrap:wrap}\n.tbtn{background:none;border:1px solid var(--line);border-radius:20px;padding:5px 10px;\n  font-size:11.5px;color:var(--dim)}\n.tbtn:hover{color:var(--chalk);border-color:rgba(232,228,217,.32)}\n.tbtn[aria-pressed=\"true\"]{background:var(--chalk);color:var(--board);border-color:var(--chalk)}\n.cols{display:grid;grid-template-columns:1fr 72px 72px;gap:8px;padding:10px 0 2px;font-size:11px;color:var(--dim)}\n.cols div:not(:first-child){text-align:center}\n.day{padding:18px 0 4px;font-size:11.5px;color:var(--dim);font-weight:500}\n.game{border-top:1px solid var(--line);padding:9px 0 11px}\n.gm{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--dim);padding-bottom:5px}\n.claim{color:var(--gold)}\n.lsrc{font-size:10px}\n.warnsrc{color:var(--gold)}\n.whyno{display:block;font-size:10px;color:var(--dim);font-weight:400;letter-spacing:0;margin-top:2px;white-space:normal}\n.row{display:grid;grid-template-columns:1fr 72px 72px;gap:8px;align-items:center;padding:3px 0}\n.team{display:flex;align-items:center;gap:7px;min-width:0}\n.cbar{width:3px;height:20px;border-radius:2px;flex:none;margin-left:1px}\n/* The crest sits on a faint light chip: a handful of club marks are largely\n   black and would otherwise dissolve into the board. */\n.crest{width:20px;height:20px;border-radius:50%;flex:none;display:grid;place-items:center}\n.crest img{width:15px;height:15px;object-fit:contain;display:block}\n.ab{font-family:var(--mono);font-size:12px;color:var(--dim);width:29px;flex:none}\n.tn{font-size:14.5px;font-weight:500;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.tw{display:flex;flex-direction:column;min-width:0;line-height:1.15}\n.rec{font-family:var(--mono);font-size:10.5px;color:var(--dim);letter-spacing:0;line-height:1.1;margin-top:1px}\n.pick{position:relative;background:var(--board-deep);border:1px solid var(--line);border-radius:5px;padding:7px 3px 6px;\n  text-align:center;line-height:1.15;transition:border-color .12s,background .12s}\n.p1{font-family:var(--mono);font-size:14px;font-variant-numeric:tabular-nums}\n/* Voting slip: a count in the corner of each selection, and a ring on the one that is ahead. */\n.pick .vc{position:absolute;top:2px;right:4px;font-family:var(--mono);font-size:10px;font-weight:700;color:var(--gold)}\n.pick[aria-pressed=\"true\"] .vc{color:#241D08}\n.pick.lead{box-shadow:inset 0 0 0 1.5px var(--gold)}\n.p2{font-family:var(--mono);font-size:10px;color:var(--dim);margin-top:2px}\n.pick:hover:not(:disabled){border-color:rgba(232,228,217,.34)}\n.pick[aria-pressed=\"true\"]{background:var(--gold);border-color:var(--gold);color:#241D08}\n.pick[aria-pressed=\"true\"] .p2{color:rgba(36,29,8,.62)}\n.pick[aria-pressed=\"true\"].oth{background:transparent;border-color:var(--gold);color:var(--gold)}\n.pick[aria-pressed=\"true\"].oth .p2{color:rgba(223,168,41,.7)}\n.pick:disabled{opacity:.3;cursor:not-allowed}\n@media (prefers-reduced-motion:no-preference){\n  .pick[aria-pressed=\"true\"]{animation:lk .22s ease-out}@keyframes lk{from{transform:scale(.93)}to{transform:scale(1)}}}\n.edit{width:100%;background:#2A3141;border:1px solid var(--line);border-radius:5px;padding:7px 2px;\n  font-family:var(--mono);font-size:13px;color:var(--chalk);text-align:center}\n.sc{display:flex;gap:6px;align-items:center;justify-content:flex-end}\n.sc input{width:100%;background:#2A3141;border:1px solid var(--line);border-radius:5px;padding:6px 2px;\n  font-family:var(--mono);font-size:13px;color:var(--chalk);text-align:center}\n\n.sbcard{background:var(--board-deep);border:1px solid var(--line);border-radius:6px;padding:16px 14px 18px;margin-bottom:20px}\n.sbcard h3{margin:0 0 2px;font-size:14px;font-weight:600}\n.sbcard .sub{margin:0 0 12px;font-size:11.5px;color:var(--dim)}\n.sblead{font-size:13px;margin:0 0 10px}\n.sbchart{width:100%;height:auto;display:block}\n.sbchart text{font-family:var(--mono);fill:var(--dim)}\n.sbgrid{display:grid;grid-template-columns:40px 1fr 1fr;font-size:12.5px;margin-top:14px}\n.sbgrid>div{padding:8px 4px;border-top:1px solid var(--line)}\n.sbgrid .hd{font-size:11.5px;color:var(--chalk);border-top:0;padding-top:0;font-weight:500}\n.sbgrid .wk{font-family:var(--mono);color:var(--dim)}\n.sbgrid .pt{font-family:var(--mono);font-size:15px}\n.sbgrid .cum{font-size:10.5px;color:var(--dim);font-family:var(--mono)}\n.sbgrid .det{font-size:10.5px;color:var(--dim);margin-top:2px}\n.sbtag{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px}\n.sbfoot{display:flex;gap:10px;align-items:center;justify-content:space-between;margin-top:12px;font-size:11px;color:var(--dim)}\n.sbfoot button{background:none;border:1px solid var(--line);border-radius:14px;padding:4px 11px;font-size:11.5px;color:var(--chalk)}\n.sbfoot button:disabled{opacity:.4}\n.sbnote{font-size:11px;color:var(--dim);margin:10px 0 0;line-height:1.5}\n.chartbox{background:var(--board-deep);border:1px solid var(--line);border-radius:6px;padding:16px 14px 22px;margin-bottom:20px}\n.chartbox h3{margin:0 0 2px;font-size:13px;font-weight:600}\n.chartbox p{margin:0 0 14px;font-size:11.5px;color:var(--dim)}\nsvg.chart{width:100%;height:160px;display:block}\n.subtabs{display:flex;gap:3px;background:var(--board-deep);border-radius:20px;padding:3px;margin:4px 0 18px;width:fit-content}\n.stab{background:none;border:0;border-radius:16px;padding:6px 14px;font-size:12.5px;color:var(--dim)}\n.stab[aria-selected=\"true\"],.stab[aria-pressed=\"true\"]{background:var(--chalk);color:var(--board);font-weight:500}\n.rule{font-size:11.5px;color:var(--dim);line-height:1.6;margin:14px 0 0;max-width:64ch}\ntd.up{color:var(--teal)}td.dn{color:var(--red)}\n.tbl{width:100%;border-collapse:collapse;font-size:13.5px}\n.tbl th{text-align:right;font-size:11px;color:var(--dim);font-weight:500;padding:0 0 8px;border-bottom:1px solid var(--line)}\n.tbl th:first-child,.tbl td:first-child{text-align:left}\n.tbl td{padding:11px 0;border-bottom:1px solid var(--line);text-align:right}\n.tbl tr[data-p]{cursor:pointer}\n.tbl tr.sel td{background:rgba(223,168,41,.09)}\n.nm{display:flex;align-items:center;gap:8px}\n.rk{font-family:var(--mono);font-size:11px;color:var(--dim);width:14px}\n.bars{display:inline-flex;gap:2px;vertical-align:middle}\n.seg{width:5px;height:14px;border-radius:1px;background:#2E3547;display:inline-block}\n.seg.w{background:var(--teal)}.seg.l{background:var(--red)}.seg.p{background:#4A5163}\n.drill{margin-top:20px;background:var(--board-deep);border:1px solid var(--line);border-radius:6px;padding:16px}\n.drill h3{margin:0 0 12px;font-size:14px;font-weight:600}\n.dl{display:grid;grid-template-columns:44px 1fr auto;gap:10px;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px;align-items:center}\n.dl:last-child{border-bottom:0}\n.dw{font-family:var(--mono);font-size:11px;color:var(--dim)}\n.dsub{font-size:11.5px;color:var(--dim)}\n.res{font-family:var(--mono);font-size:11.5px}\n.res.w{color:var(--teal)}.res.l{color:var(--red)}.res.p{color:var(--dim)}\n@media(min-width:820px){.season{display:grid;grid-template-columns:1fr 320px;gap:24px;align-items:start}\n  .drill{margin-top:0;position:sticky;top:16px}}\n\n.foot{padding:26px 0 0;margin-top:26px;border-top:1px solid var(--line);font-size:11.5px;color:var(--dim);line-height:1.65}\n.foot b{color:var(--chalk);font-weight:500}\n.build{font-family:var(--mono);font-size:10px;color:#5C6373}\n.paste textarea{width:100%;min-height:110px;background:var(--board-deep);border:1px solid var(--line);\n  border-radius:6px;padding:11px;color:var(--chalk);font-family:var(--mono);font-size:13px;margin:10px 0}\n.go{background:var(--gold);border:0;border-radius:5px;padding:9px 16px;font-size:13px;font-weight:600;color:#241D08}\n\n.gate{position:fixed;inset:0;background:rgba(24,29,40,.97);display:grid;place-items:center;padding:24px;z-index:20}\n.gi{width:100%;max-width:330px}\n.gi h1{font-size:19px;font-weight:600;margin:0 0 4px}\n.gi p{font-size:13.5px;color:var(--dim);margin:0 0 16px}\n.gi input{width:100%;background:var(--board);border:1px solid rgba(232,228,217,.24);border-radius:5px;\n  padding:12px 13px;font-size:16px;color:var(--chalk);margin-bottom:9px}\n.gi button{width:100%;background:var(--gold);border:0;border-radius:5px;padding:12px;font-size:14.5px;font-weight:600;color:#241D08}\n/* Thanksgiving. A week named Thanksgiving gets harvest colours: roasted-brown board,\n   parchment ticket, pumpkin where the gold was, sage where the teal was. Only the\n   variables change, plus the handful of hard-coded greys below, so every screen that\n   works in the normal palette works here. Contrast is checked in the test suite. */\nbody.thx{\n  --board:#2B1D15;--board-deep:#1F1510;--line:rgba(245,222,190,.15);\n  --chalk:#F5E8D2;--dim:#BDA88F;--ticket:#FCF3E0;--tedge:#E9D8B6;\n  --ink:#2A190E;--inkdim:#76624D;--gold:#E8892C;--teal:#9DB36A;--red:#E0694B;\n  --ember-1:#3E1D0E;--ember-2:#8A3512;--ember-3:#8C510B;--ember-ink:#FFEFD2;--ember-dim:rgba(255,239,210,.9);\n  background-image:radial-gradient(circle at 10% 0%,rgba(232,137,44,.17),transparent 40%),\n    radial-gradient(circle at 95% 6%,rgba(157,179,106,.11),transparent 36%)}\nbody.thx .pip,body.thx .seg,body.thx .tok.spent .tk{background:#43322A}\nbody.thx .edit,body.thx .sc input{background:#38281F}\nbody.thx .stake input{background:#F6EAD0}\nbody.thx .tear{border-top-color:#DCC9A0}\nbody.thx .legs li{border-bottom-color:#E6D6B4}\nbody.thx .wk h1{color:var(--gold)}\nbody.thx .wk h1::before{content:\"\\1F342  \"}\nbody.thx .ttl::before{content:\"\\1F983  \"}\n.thxband{display:none;margin:0 0 14px;padding:12px 14px;border-radius:8px;\n  border:1px solid rgba(232,137,44,.5);line-height:1.4;\n  background:linear-gradient(100deg,rgba(232,137,44,.18),rgba(157,179,106,.10))}\nbody.thx .thxband{display:flex;gap:12px;align-items:center}\n.thxband .tgi{font-size:28px;line-height:1;flex:none}\n.thxband b{display:block;font-size:14.5px;font-weight:600;color:var(--gold);letter-spacing:-.01em}\n.thxband span{display:block;font-size:12px;color:var(--dim);margin-top:1px}\n/* Christmas. A week named Christmas gets evergreen and holly: deep-green board, cream ticket,\n   gold where the gold was, holly green where the teal was. Same approach as Thanksgiving above:\n   only the variables and a few hard-coded greys change; contrast is checked in the test suite. */\nbody.xmas{\n  --board:#13261E;--board-deep:#0D1A14;--line:rgba(225,243,230,.15);\n  --chalk:#F3EFE4;--dim:#A8BFB1;--ticket:#FCF7EA;--tedge:#E7DDC4;\n  --ink:#1B2A22;--inkdim:#566A5E;--gold:#E6B54A;--teal:#6FC48F;--red:#EE6F5C;\n  --ember-1:#3A1210;--ember-2:#8E1F1F;--ember-3:#1E6B42;--ember-ink:#FFF4E0;--ember-dim:rgba(255,244,224,.9);\n  background-image:radial-gradient(circle at 10% 0%,rgba(214,69,59,.17),transparent 40%),\n    radial-gradient(circle at 95% 6%,rgba(111,196,143,.12),transparent 36%)}\nbody.xmas .pip,body.xmas .seg,body.xmas .tok.spent .tk{background:#27413A}\nbody.xmas .edit,body.xmas .sc input{background:#1D342A}\nbody.xmas .stake input{background:#F8F1DD}\nbody.xmas .tear{border-top-color:#D6CCAE}\nbody.xmas .legs li{border-bottom-color:#E3D8BC}\nbody.xmas .wk h1{color:var(--gold)}\nbody.xmas .wk h1::before{content:\"\\1F384  \"}\nbody.xmas .ttl::before{content:\"\\1F381  \"}\n.xmasband{display:none;margin:0 0 14px;padding:12px 14px;border-radius:8px;\n  border:1px solid rgba(230,181,74,.5);line-height:1.4;\n  background:linear-gradient(100deg,rgba(214,69,59,.20),rgba(111,196,143,.10))}\nbody.xmas .xmasband{display:flex;gap:12px;align-items:center}\n.xmasband .tgi{font-size:28px;line-height:1;flex:none}\n.xmasband b{display:block;font-size:14.5px;font-weight:600;color:var(--gold);letter-spacing:-.01em}\n.xmasband span{display:block;font-size:12px;color:var(--dim);margin-top:1px}\n</style>\n\n<div class=\"wrap\">\n  <div class=\"top\">\n    <div class=\"wk\">\n      <button class=\"arw\" id=\"prev\" aria-label=\"Previous week\">&lsaquo;</button>\n      <h1 id=\"wkLbl\">Week 1</h1>\n      <button class=\"arw\" id=\"next\" aria-label=\"Next week\">&rsaquo;</button>\n    </div>\n    <div class=\"tabs\" role=\"tablist\">\n      <button class=\"tab\" id=\"tabWeek\" role=\"tab\" aria-selected=\"true\">Slip</button>\n      <button class=\"tab\" id=\"tabSeason\" role=\"tab\" aria-selected=\"false\">Season</button>\n      <button class=\"tab\" id=\"tabSide\" role=\"tab\" aria-selected=\"false\">Side bets</button>\n    </div>\n  </div>\n  <div class=\"status\"><span class=\"dot\" id=\"dot\"></span><span id=\"stxt\">loading</span><span class=\"who\" id=\"whoami\"></span></div>\n\n  <div id=\"viewWeek\">\n    <div class=\"alert hide\" id=\"alert\"></div>\n    <div class=\"thxband\" id=\"thxBand\"><span class=\"tgi\" aria-hidden=\"true\">&#x1F983;</span>\n      <div><b>Happy Thanksgiving</b><span>Its own slip. No blackouts: everybody votes on every game and the most-voted pick goes on the slip.</span></div></div>\n    <div class=\"xmasband\" id=\"xmasBand\"><span class=\"tgi\" aria-hidden=\"true\">&#x1F384;</span>\n      <div><b>Merry Christmas</b><span>Its own slip. No blackouts: everybody votes on every game and the most-voted pick goes on the slip.</span></div></div>\n    <div class=\"ticket\">\n      <div class=\"thead\">\n        <div class=\"ttl\">The Slip<span id=\"legCount\">no legs yet</span></div>\n        <label class=\"stake\">$<input id=\"stake\" class=\"num\" type=\"number\" min=\"0\" step=\"5\" value=\"50\" aria-label=\"Stake\"></label>\n      </div>\n      <ul class=\"legs\" id=\"legs\"></ul>\n      <div class=\"empty hide\" id=\"emptySlip\">Nobody has picked yet. Take a game below and you're leg one.</div>\n      <div class=\"tear\"></div>\n      <div class=\"pay\">\n        <div><div class=\"fig\" id=\"payout\">$0</div><div class=\"cap\" id=\"payCap\">pays out if every leg hits</div></div>\n        <div class=\"r\"><div class=\"fig\" id=\"amer\">&mdash;</div><div class=\"cap\" id=\"prob\">combined price</div></div>\n      </div>\n    </div>\n    <div id=\"boBar\"></div>\n    <div class=\"feed\" id=\"feed\"></div>\n    <div class=\"roster\" id=\"roster\"></div>\n    <div class=\"bar\">\n      <h2>The slate</h2>\n      <div class=\"tools\">\n        <button class=\"tbtn\" id=\"refresh\">Refresh</button>\n        <button class=\"tbtn\" id=\"editBtn\" aria-pressed=\"false\">Edit lines</button>\n        <button class=\"tbtn\" id=\"resBtn\" aria-pressed=\"false\">Fix a score</button>\n        <button class=\"tbtn\" id=\"lockBtn\" aria-pressed=\"false\">Lock week</button>\n        <button class=\"tbtn\" id=\"playersBtn\">Players</button>\n        <button class=\"tbtn\" id=\"nameWkBtn\">Name week</button>\n        <button class=\"tbtn\" id=\"exportBtn\">Back up</button>\n        <button class=\"tbtn\" id=\"diagBtn\">Diagnostics</button>\n      </div>\n    </div>\n    <div class=\"dline\" id=\"dline\"></div>\n    <div class=\"cols\" id=\"cols\"><div>Team</div><div>Spread</div><div>Money line</div></div>\n    <div id=\"board\"></div>\n  </div>\n\n  <div id=\"viewSeason\" class=\"hide\">\n    <div class=\"subtabs\">\n      <button class=\"stab\" id=\"mStraight\" aria-selected=\"true\">Straight up</button>\n      <button class=\"stab\" id=\"mRisk\" aria-selected=\"false\">Risk adjusted</button>\n    </div>\n    <div class=\"chartbox\">\n      <h3 id=\"chartTitle\">Hit rate, running %</h3>\n      <p id=\"chartSub\">Share of picks that came in, across everyone</p>\n      <svg class=\"chart\" id=\"chart\" viewBox=\"0 0 340 160\"></svg>\n    </div>\n    <div class=\"season\">\n      <div>\n        <table class=\"tbl\">\n          <thead id=\"thead\"></thead>\n          <tbody id=\"stand\"></tbody>\n        </table>\n        <p class=\"rule\" id=\"ruleNote\"></p>\n      </div>\n      <div class=\"drill\" id=\"drill\"></div>\n    </div>\n  </div>\n\n  <div id=\"viewSide\" class=\"hide\">\n    <div id=\"sideBody\"></div>\n  </div>\n\n  <div class=\"foot\">\n    <span class=\"build\">build 2026-12-25a</span><br><b>Scores arrive on their own</b> from ESPN whenever anyone opens the board, and only once a game is marked final. Fix a score is there for when the feed is down.<br><br><b>Rules.</b> One game each &mdash; claiming a game locks it for everyone else. Everyone also gets one blackout a week, and it is a move against the board rather than against a person: kill any selection on the slate, whether someone has taken it or not. It stays struck through for the rest of the week &mdash; tap it and you'll see who killed it &mdash; and nobody can take it after that. If it was somebody's leg, theirs is void and they pick again. Only that exact selection dies, so the other side and the other bet type on the same game stay live. Change your mind as often as you like &mdash; picks swap freely and a blackout on a selection nobody has taken can be taken back, but one that kills someone&rsquo;s pick is final &mdash; right up until midnight Pacific at the end of the day before the main slate &mdash; the day carrying the most games, normally Sunday. Anything kicking off earlier in the week closes on its own day instead, so a Thursday game is off the board once Thursday arrives even though the rest stays open. Thanksgiving and Christmas are the exceptions: Thanksgiving Thursday&rsquo;s games and Christmas Day&rsquo;s games are each a slip of their own, with their own stake. Thanksgiving locks at midnight the night before and Christmas Day at 9:45 AM Pacific that morning. There are no blackouts on those slips. Instead everybody votes on each game, one vote per game, and the most-voted selection becomes the slip's leg (a tie goes to the team with the most votes in total across its spread and money line, then to whichever got its first vote earliest). In the win/loss record the slip is one result: a win if more than half of your votes hit (2 of 3), otherwise a loss. In the Edge view every vote counts on its own. Blackouts grade too &mdash; killing a leg that would have lost counts as a win in your column.\n  </div>\n</div>\n\n<div class=\"sheet hide\" id=\"sheet\">\n  <div class=\"sheet-in\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"shTitle\">\n    <div class=\"sheet-hd\"><h2 id=\"shTitle\">Use your blackout</h2>\n      <button class=\"x\" id=\"shClose\" aria-label=\"Close\">&times;</button></div>\n    <div id=\"shBody\"></div>\n  </div>\n</div>\n\n<div class=\"gate\" id=\"gate\">\n  <div class=\"gi\">\n    <h1 id=\"gateTitle\">Sign in</h1>\n    <p id=\"gateSub\">Your account keeps your picks yours. Nobody else can change them.</p>\n    <input id=\"nameIn\" placeholder=\"Name\" autocomplete=\"username\" maxlength=\"14\">\n    <input id=\"pwIn\" placeholder=\"Password\" type=\"password\" autocomplete=\"current-password\">\n    <input id=\"phoneIn\" class=\"hide\" placeholder=\"Mobile number\" type=\"tel\" autocomplete=\"tel\">\n    <div class=\"alert hide\" id=\"nameWarn\"></div>\n    <button id=\"join\">Sign in</button>\n    <button id=\"swapMode\" class=\"linkish\">New here? Create an account</button>\n  </div>\n</div>\n\n</div>\n</div>\n\n<script>\n(function(){\n  var ver=0;\n  window.storage={\n    async get(key,shared){\n      if(!shared)return null;\n      var r=await fetch('/api/state',{cache:'no-store'});\n      if(!r.ok)throw new Error('load '+r.status);\n      var j=await r.json(); ver=j.version;\n      return j.value==null?null:{key:key,value:j.value,shared:true};\n    },\n    async set(key,value,shared){\n      if(!shared)return {key:key,value:value,shared:false};\n      var r=await fetch('/api/state',{method:'PUT',headers:{'content-type':'application/json'},\n        body:JSON.stringify({version:ver,value:value})});\n      if(r.status===409){var c=await r.json();ver=c.version;\n        var e=new Error('conflict');e.conflict=true;throw e}\n      if(r.status===403){var d=await r.json();ver=d.version;\n        var f=new Error(d.error||'Not allowed');f.denied=true;throw f}\n      if(r.status===401){var g=new Error('Session expired, sign in again');g.denied=true;throw g}\n      if(!r.ok)throw new Error('save '+r.status);\n      var j=await r.json(); ver=j.version;\n      return {key:key,value:value,shared:true};\n    }\n  };\n})();\n</script>\n<script>\nconst KEY='parlay-2026-v2';\n/* Club colours and crest paths, pulled once from nflverse teams_colors_logos\n   (8 Sep 2026), which is sourced from nfl.com. Doing this from the live feed\n   was the mistake: a week stored before the field existed never gained it, so\n   crests simply never appeared. This is static, so it works on every week\n   including ones built by hand. */\n/* Club colours, pulled once from nflverse teams_colors_logos (8 Sep 2026).\n   The strip leads with whichever of a club's two signature colours actually\n   reads at 3px on this board rather than with the heraldic primary: Seattle\n   shows action green, Pittsburgh gold, Green Bay gold. Eighteen clubs wear a\n   primary that is within 2:1 of the board and would simply vanish. */\n/* Club colours from nflverse teams_colors_logos (8 Sep 2026). The line is the\n   club's primary, plainly, with no border -- the crest does the identifying\n   now, so the line is reinforcement rather than the thing you read. Seattle is\n   the one exception: action green is what the club is known by. */\nconst C={ARI:'#97233F',ATL:'#A71930',BAL:'#241773',BUF:'#00338D',CAR:'#0085CA',\nCHI:'#0B162A',CIN:'#FB4F14',CLE:'#FF3C00',DAL:'#002244',DEN:'#002244',DET:'#0076B6',\nGB:'#203731',HOU:'#03202F',IND:'#002C5F',JAX:'#006778',KC:'#E31837',LAC:'#007BC7',\nLAR:'#003594',LV:'#000000',MIA:'#008E97',MIN:'#4F2683',NE:'#002244',NO:'#D3BC8D',\nNYG:'#0B2265',NYJ:'#003F2D',PHI:'#004C54',PIT:'#000000',SEA:'#69BE28',SF:'#AA0000',\nTB:'#A71930',TEN:'#4495D2',WAS:'#5A1414'};\n/* The disc behind the crest. Normally the line colour; two clubs take a\n   different backing because the mark would otherwise sit on its own colour:\n   the Jets on silver, the Rams on club gold, the 49ers on goldenrod and the\n   Buccaneers on pewter. */\nconst CHIP={ARI:'#97233F',ATL:'#A71930',BAL:'#241773',BUF:'#00338D',CAR:'#0085CA',\nCHI:'#0B162A',CIN:'#FB4F14',CLE:'#FF3C00',DAL:'#002244',DEN:'#002244',DET:'#0076B6',\nGB:'#203731',HOU:'#03202F',IND:'#002C5F',JAX:'#006778',KC:'#E31837',LAC:'#007BC7',\nLAR:'#FFD100',LV:'#000000',MIA:'#008E97',MIN:'#4F2683',NE:'#002244',NO:'#D3BC8D',\nNYG:'#0B2265',NYJ:'#A5ACAF',PHI:'#004C54',PIT:'#000000',SEA:'#69BE28',SF:'#B3995D',\nTB:'#322F2B',TEN:'#4495D2',WAS:'#5A1414'};\nconst LOGO={ARI:'500/ari',ATL:'500/atl',BAL:'500/bal',BUF:'500/buf',CAR:'500-dark/car',\nCHI:'500/chi',CIN:'500/cin',CLE:'500/cle',DAL:'500/dal',DEN:'500/den',DET:'500/det',\nGB:'500/gb',HOU:'500/hou',IND:'500/ind',JAX:'500/jax',KC:'500/kc',LAC:'500/lac',\nLAR:'500/lar',LV:'500/lv',MIA:'500/mia',MIN:'500/min',NE:'500/ne',NO:'500/no',NYG:'500-dark/nyg',\nNYJ:'500/nyj',PHI:'500/phi',PIT:'500/pit',SEA:'500/sea',SF:'500/sf',TB:'500/tb',\nTEN:'500/ten',WAS:'500/wsh'};\nconst LOGO_BASE='https://a.espncdn.com/i/teamlogos/nfl/';\nconst logoFor=ab=>LOGO[ab]?LOGO_BASE+LOGO[ab]+'.png':'';\n\nconst TEAMS={NE:'Patriots',SEA:'Seahawks',SF:'49ers',LAR:'Rams',CHI:'Bears',CAR:'Panthers',TB:'Buccaneers',\nCIN:'Bengals',BAL:'Ravens',IND:'Colts',BUF:'Bills',HOU:'Texans',NO:'Saints',DET:'Lions',NYJ:'Jets',\nTEN:'Titans',ATL:'Falcons',PIT:'Steelers',CLE:'Browns',JAX:'Jaguars',ARI:'Cardinals',LAC:'Chargers',\nGB:'Packers',MIN:'Vikings',MIA:'Dolphins',LV:'Raiders',WAS:'Commanders',PHI:'Eagles',DAL:'Cowboys',\nNYG:'Giants',DEN:'Broncos',KC:'Chiefs'};\n\n/* Real opening numbers, Covers/Kalshi, 7 Sep 2026. These are a starting point,\n   not gospel -- lines move. `Refresh` pulls live money lines and `Edit lines`\n   overrides anything by hand; the board marks which games have never been\n   confirmed against a live source. */\n/* Live Polymarket prices, 8 Sep 2026, converted to American odds. Cents are\n   implied probability, so p>=0.5 -> -100p/(1-p) and p<0.5 -> +100(1-p)/p, for\n   the money line and the spread juice alike. These are a snapshot, not the\n   opening number -- this game opened at Rams -2.5 and has since moved to -3.5.\n   Refresh re-derives the same way from live prices. */\nlet me=null,edit=false,resMode=false,view='week',mode='straight',sel=null,mem={},joinConfirmed=null,identityBusy=false,role='member';\nconst isMod=()=>role==='mod';\nlet S={week:1,roster:[],weeks:{}};\n\nconst blank=()=>({stake:50,locked:false,games:[],lines:{},picks:{},bo:[],res:{}});\nfunction W(n){n=n||S.week;if(!S.weeks[n])S.weeks[n]=blank();return S.weeks[n]}\nconst games=n=>W(n).games;\n/* A slip split off from a week (the Thanksgiving games) is a week of its own, filed\n   between two whole ones, so its key is fractional: 11.5 sits between 11 and 12 and\n   carries a name. These keep the arrows, the messages and the chart honest about it. */\nfunction wkKeys(){\n  const ks=[];for(let k=1;k<=MAXWK;k++)ks.push(k);\n  Object.keys(S.weeks).map(Number).forEach(function(k){if(isFinite(k)&&!Number.isInteger(k)&&k>1&&k<MAXWK)ks.push(k)});\n  return ks.sort((a,b)=>a-b);\n}\nfunction stepWeek(n,dir){\n  const ks=wkKeys();let i=-1;\n  for(let j=0;j<ks.length;j++){if(ks[j]===n){i=j;break}}\n  if(i<0){const up=ks.filter(k=>dir>0?k>n:k<n);return up.length?(dir>0?up[0]:up[up.length-1]):n}\n  const j=i+(dir>0?1:-1);return j>=0&&j<ks.length?ks[j]:n;\n}\nconst isThx=n=>/thanksgiving/i.test(String(((S.weeks[n]||{}).label)||''));\nconst isXmas=n=>/christmas/i.test(String(((S.weeks[n]||{}).label)||''));\n/* House rules of a slip, set by the server (a one-time repair for Thanksgiving, or a\n   moderator). noBlackout: nobody can kill a selection. voting: instead of one pick each,\n   everybody votes on every game and the most-voted selection goes on the slip.\n   A vote is w.votes[name][gameId] = {s,t,sp,pr,op,at}, priced like a pick. */\nconst noBO=n=>!!(S.weeks[n]||{}).noBlackout;\nconst votingWk=n=>!!(S.weeks[n]||{}).voting;\nfunction ballots(w){\n  const out=[],v=(w&&w.votes)||{};\n  Object.keys(v).forEach(n=>Object.keys(v[n]||{}).forEach(g=>{\n    const x=v[n][g];if(x&&(x.s==='a'||x.s==='h')&&(x.t==='ml'||x.t==='spread'))out.push([n,Object.assign({},x,{g:g})])}));\n  return out;\n}\n/* Per game: every selection that got a vote, and the winner. The winner is the most\n   votes. A tie (a split like 2-2-1, or someone who has not voted yet) goes to the team\n   with the most votes in total across its spread and money line, so a vote on the Bears'\n   spread helps the Bears' money line against the Lions' money line. If that is level too,\n   the selection whose first vote came earliest wins. */\nfunction tally(n){\n  const w=S.weeks[n]||{},by={},out={};\n  ballots(w).forEach(function(e){\n    const g=e[1].g,k=e[1].s+'|'+e[1].t,o=by[g]=by[g]||{};\n    const c=o[k]=o[k]||{s:e[1].s,t:e[1].t,names:[],first:Infinity,p:e[1]};\n    c.names.push(e[0]);c.first=Math.min(c.first,Number(e[1].at)||0);\n  });\n  Object.keys(by).forEach(function(g){\n    const cs=Object.keys(by[g]).map(k=>by[g][k]),row={a:0,h:0};\n    cs.forEach(c=>{row[c.s]+=c.names.length;c.row=0});\n    cs.forEach(c=>{c.row=row[c.s]});\n    cs.sort((a,b)=>b.names.length-a.names.length||b.row-a.row||a.first-b.first||((a.s+a.t)<(b.s+b.t)?-1:1));\n    out[g]={cands:cs,win:cs[0],total:cs.reduce((a,c)=>a+c.names.length,0)};\n  });\n  return out;\n}\nconst wkWord=n=>{const w=S.weeks[n];return (w&&w.label)?String(w.label):('week '+n)};     // \"week 12\" or \"Thanksgiving\"\nconst wkLog=n=>{const w=S.weeks[n];return (w&&w.label)?String(w.label):('Wk '+n)};\nconst wkChart=n=>{const w=S.weeks[n];return Number.isInteger(n)?'W'+n:(((w&&w.label)||'').slice(0,5)||('W'+n))};\nconst G=(id,n)=>games(n).find(g=>g.id===id);\n\nasync function sget(k,sh){try{if(window.storage)return await window.storage.get(k,sh)}catch(e){}\n  return mem[k+sh]!==undefined?{value:mem[k+sh]}:null}\nasync function sset(k,v,sh){mem[k+sh]=v;\n  if(!window.storage)return;\n  return await window.storage.set(k,v,sh);}\nasync function pull(){const r=await sget(KEY,true);\n  /* Which week you are LOOKING at is a per-device view, not shared state.\n     Letting the merge restore it means one person changing week drags\n     everyone else's board along on the next poll. */\n  const viewing=S.week;\n  if(r&&r.value){try{const p=JSON.parse(r.value);S={...S,...p,roster:p.roster||[],weeks:p.weeks||{}}}catch(e){}}\n  S.week=viewing||1;\n  normalizeState();\n  return S}\n/* Retry on a version conflict, report a refusal, report a failure. This used\n   to be injected by the build step, which meant the harness ran a copy without\n   any of it and none of these paths were ever tested. */\nasync function push(fn){\n  for(var i=0;i<5;i++){\n    await pull(); fn(S);\n    var out=Object.assign({},S); delete out.week;   // week is a local view\n    try{ await sset(KEY,JSON.stringify(out),true); render(); return }\n    catch(e){\n      if(e&&e.denied){ await pull(); render(); status(e.message); return }\n      if(!e||!e.conflict){\n        /* The local copy already holds the change, so without re-reading the\n           board the pick sits on screen as though it saved and then vanishes\n           on the next refresh. Put the server's truth back. */\n        await pull(); render();\n        status('could not save, check your connection');\n        return;\n      }\n      await new Promise(function(r){setTimeout(r,120*(i+1))});\n    }\n  }\n  await pull(); render();\n  status('too many people saving at once, try again');\n}\n\nconst dec=a=>a>0?1+a/100:1+100/Math.abs(a);\nconst am=d=>d>=2?Math.round((d-1)*100):Math.round(-100/(d-1));\nconst sgn=n=>(n===null||n===undefined||n==='')?'\\u2014':((n>0?'+':'')+n);\n/* Everything below builds HTML by concatenation, and names, week labels and\n   team names all come from people or from an upstream feed. Escape at the\n   point of insertion: a member who calls themselves \"<img onerror=...>\" must\n   not be able to run script in the moderator's browser. */\n/* A member can create a schedule-only week, so a logo URL is untrusted input.\n   Only ESPN's own CDN over https is allowed to become an <img src>; anything\n   else is dropped and the colour strip stands in. */\nfunction safeLogo(u){\n  const v=String(u||'');\n  return /^https:\\/\\/[a-z0-9.-]*espncdn\\.com\\/[^\"'<>\\s]*$/i.test(v)?v:'';\n}\nconst esc=v=>String(v==null?'':v).replace(/[&<>\"']/g,c=>\n  ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\nconst spr=n=>{if(n===null||n===undefined||n==='')return '\\u2014';\n  const v=Number(n);if(!isFinite(v))return '\\u2014';\n  return (v>0?'+':'')+(Number.isInteger(v)?v:v.toFixed(1))};\n/* Picks lock at local midnight starting the day of the week's earliest kickoff. */\n/* Picks lock at midnight Pacific starting the day of the week's first game \u2014 so\n   everyone gets through the end of the day before, and it's the same instant for\n   all of them regardless of where they open the page. Only the calendar date\n   matters; kickoff times play no part. The Pacific offset is resolved through\n   Intl rather than hardcoded, so the PDT/PST switch in November takes care of\n   itself. Old saves held a full ISO timestamp, so fall back to its date part. */\nconst LOCK_TZ='America/Los_Angeles';\nfunction tzOffsetMin(t,tz){\n  const f=new Intl.DateTimeFormat('en-US',{timeZone:tz,hour12:false,year:'numeric',\n    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});\n  const p={};f.formatToParts(new Date(t)).forEach(x=>{p[x.type]=x.value});\n  const asUTC=Date.UTC(+p.year,+p.month-1,+p.day,p.hour==='24'?0:+p.hour,+p.minute,+p.second);\n  return (asUTC-t)/60000;\n}\nfunction zonedMidnight(s){\n  const p=s.split('-').map(Number),wall=Date.UTC(p[0],p[1]-1,p[2],0,0,0);\n  try{\n    let t=wall;\n    for(let i=0;i<2;i++)t=wall-tzOffsetMin(t,LOCK_TZ)*60000;\n    return new Date(t);\n  }catch(e){return new Date(wall+8*36e5)}  // no Intl timezone support: assume PST\n}\nfunction gameDate(g){return g.d||(g.ko?String(g.ko).slice(0,10):null)}\nfunction allDates(n){\n  return games(n).map(gameDate).filter(d=>/^\\d{4}-\\d{2}-\\d{2}$/.test(d||''));\n}\nfunction firstDate(n){const d=allDates(n);return d.length?d.reduce((a,b)=>a<=b?a:b):null}\n/* The deadline hangs off the main slate day -- the date carrying the most\n   games, normally Sunday -- not the first game of the week. Picks are made for\n   the Sunday card, so an early Thursday kickoff should not close the whole\n   board three days early. Counting games rather than naming Sunday means a\n   Saturday-heavy December week moves the deadline by itself. */\nfunction slateDate(n){\n  const d=allDates(n);if(!d.length)return null;\n  const count={};d.forEach(x=>{count[x]=(count[x]||0)+1});\n  return Object.keys(count).sort(function(a,b){\n    return count[b]-count[a] || (a<b?-1:1);      // most games, then earliest\n  })[0];\n}\n/* A week can carry its own lock time (week.lockAt, epoch ms): the Christmas slip locks at 9am Pacific. */\nfunction lockAtOf(n){const v=(W(n)||{}).lockAt;return(typeof v==='number'&&isFinite(v))?v:null}\nfunction deadline(n){if(lockAtOf(n)!==null)return new Date(lockAtOf(n));const s=slateDate(n);if(!s)return null;\n  const d=zonedMidnight(s);return isNaN(d)?null:d}\nfunction pastDue(n){const d=deadline(n);return !!d&&Date.now()>=d.getTime()}\nfunction isLocked(n){return W(n).locked||pastDue(n)}\n/* A game closes on its own day, whatever the week deadline says, so anything\n   kicking off before the main slate cannot still be picked after it has run.\n   Date-only means this closes at midnight rather than at kickoff -- earlier\n   than strictly needed, but never later. */\nfunction gameOpen(g,n){\n  if(lockAtOf(n)!==null)return Date.now()<lockAtOf(n);\n  const d=gameDate(g);\n  if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(d||''))return true;\n  return Date.now()<zonedMidnight(d).getTime();\n}\nfunction countdown(ms){\n  if(ms<=0)return 'now';\n  const m=Math.floor(ms/60000),d=Math.floor(m/1440),h=Math.floor(m%1440/60),mm=m%60;\n  if(d)return d+'d '+h+'h';\n  if(h)return h+'h '+mm+'m';\n  return mm+'m';\n}\nfunction deadlineNote(n){\n  const d=deadline(n);\n  if(d&&lockAtOf(n)!==null){\n    const pt=d.toLocaleString('en-US',{timeZone:LOCK_TZ,weekday:'long',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});\n    if(pastDue(n))return 'Picks locked at '+pt+' Pacific.';\n    if(W(n).locked)return 'Locked early by hand. Otherwise it would have run to '+pt+' Pacific.';\n    return 'Picks lock at '+pt+' Pacific, '+countdown(d.getTime()-Date.now())+' from now.';\n  }\n  if(!d)return W(n).locked?'Locked by hand. No dates on this slate, so there is no automatic deadline.'\n    :'No dates on this slate yet, so nothing locks automatically. Add dates, or use Lock early.';\n  const fmt={weekday:'long',month:'short',day:'numeric'};\n  const main=zonedMidnight(slateDate(n)).toLocaleDateString(undefined,fmt);\n  const eve=new Date(d.getTime()-864e5).toLocaleDateString(undefined,fmt);\n  const early=games(n).filter(g=>gameDate(g)&&gameDate(g)<slateDate(n));\n  const shut=early.filter(g=>!gameOpen(g,n)).length;\n  const tail=early.length\n    ? ' '+early.length+' game'+(early.length===1?'':'s')+' before then close on their own day'+\n      (shut?', '+shut+' already gone.':'.')\n    : '';\n  const onPT=d.getHours()===0&&d.getMinutes()===0;\n  const local=onPT?'':', which is '+d.toLocaleString(undefined,\n    {weekday:'short',hour:'numeric',minute:'2-digit'})+' where you are';\n  if(pastDue(n))return 'Picks locked at midnight Pacific'+local+'. Main slate was '+main+'.';\n  if(W(n).locked)return 'Locked early by hand. Otherwise it would have run to midnight Pacific after '+eve+'.';\n  return 'Picks lock at midnight Pacific when '+eve+' ends'+local+', '+\n    countdown(d.getTime()-Date.now())+' from now.'+tail;\n}\n/* One place a price can live: week.lines[gameId], written only by a live\n   refresh or by hand. There is deliberately no baseline on the game itself.\n   The old design carried a shipped price under every game, so a fetch failure\n   silently revealed an invented number rather than admitting it had none --\n   which is how one wrong line survived three rounds of fixes. */\nconst FLAT={as:null,ao:null,am:null,hs:null,ho:null,hm:null};\nfunction lineSrc(g,n){\n  const o=(W(n).lines||{})[g.id];\n  return (o&&o.src)||'none';\n}\nfunction ln(g,n){\n  const o=(W(n).lines||{})[g.id];\n  const m=Object.assign({},FLAT,o||{});\n  /* Number(null) is 0 and isFinite(0) is true, so a null must be rejected\n     explicitly or an absent price reads as a legitimate zero.\n     Markets are priced independently: a feed that carries spreads but no money\n     lines should leave the spread usable rather than blanking the game. */\n  const real=v=>v!==null&&v!==undefined&&v!==''&&isFinite(Number(v));\n  m.hasSpread=['as','hs'].every(k=>real(m[k]));\n  m.hasMl=['am','hm'].every(k=>real(m[k]));\n  m.priced=m.hasSpread||m.hasMl;\n  return m;\n}\nconst isPriced=(g,n)=>ln(g,n).priced;\nconst hasMarket=(g,t,n)=>{const l=ln(g,n);return t==='ml'?l.hasMl:l.hasSpread};\nfunction price(g,s,t,n){const l=ln(g,n);return t==='ml'?(s==='a'?l.am:l.hm):(s==='a'?l.ao:l.ho)}\nfunction label(p,n){const g=G(p.g,n);if(!g)return 'a removed game';const t=p.s==='a'?g.a:g.h;\n  return p.t==='ml'?esc(t[1])+' to win':esc(t[1])+' '+spr(p.sp)}\n\nfunction grade(p,wk){\n  const r=(W(wk).res||{})[p.g];if(!r||r.a==null||r.h==null)return null;\n  const mine=p.s==='a'?r.a:r.h,other=p.s==='a'?r.h:r.a;\n  if(p.t==='ml')return mine>other?'w':mine<other?'l':'p';\n  const m=mine+p.sp-other;return m>0?'w':m<0?'l':'p';\n}\nconst flip=g=>g==='w'?'l':g==='l'?'w':g;\n\n/* Risk scoring. A pick is a 1-unit bet at the price taken: a win returns the\n   price, a loss costs the unit, a push returns nothing. Probability comes from\n   the price, not the spread, and is de-vigged against the other side so the two\n   sum to 1 instead of ~1.05. A blackout is the inverse bet on the leg it kills:\n   if that leg had de-vigged probability p, killing it succeeds at (1-p). */\nfunction imp(a){return a>0?100/(a+100):Math.abs(a)/(Math.abs(a)+100)}\nfunction fairP(p){\n  const a=imp(p.pr),b=imp(p.op==null?-110:p.op);\n  return (a+b)>0?a/(a+b):.5;\n}\n/* A ceiling on a single entry, applied to picks and blackouts alike so the two\n   stay symmetric. Real NFL prices top out around +2400; anything past this is\n   a corrupt line, and without the cap one bad number would own the season. */\nconst MAX_UNITS=25;\nfunction payout(price){\n  const a=Number(price);\n  if(!isFinite(a)||a===0)return 0;\n  return Math.min(a>0?a/100:100/Math.abs(a),MAX_UNITS);\n}\nfunction unitsPick(p,g){\n  if(g==='p'||!g)return 0;\n  if(g==='l')return -1;\n  return payout(p.pr);\n}\n/* A blackout is a bet on the other side of the leg it kills, so it is scored\n   exactly as a pick on that side at that side's posted price. It used to pay\n   the de-vigged fair price while picks paid the market price, which left every\n   blackout carrying about 4.5% of free edge -- expected value 0.0000 against\n   -0.0455 for a pick on the same selection. Both now sit on the same basis.\n   `op` is frozen with the record, so an old blackout still prices correctly. */\nfunction unitsBO(b,g){\n  if(g==='p'||!g)return 0;\n  if(g==='w')return -1;                       // the leg it killed would have hit\n  const op=Number(b.op);\n  if(!isFinite(op)||op===0){\n    /* No opposite price stored: fall back to the fair inverse rather than\n       guess a market number. */\n    const q=Math.min(Math.max(fairP(b),.001),.999);\n    return Math.min(1/(1-q)-1,MAX_UNITS);\n  }\n  return unitsPick({pr:op},'w');\n}\nconst u2=n=>(n>0?'+':n<0?'\\u2212':'')+Math.abs(n).toFixed(2);\n\n/* ======================= Side bets =======================\n   A side bet is a tracker that lives next to the slip and the season. The first is fantasy points for\n   two players over a run of weeks. The stat lines come from the Worker (/api/sidebets/players, nflverse's\n   weekly stats, only for the players listed here); the league's scoring is applied here. Points are kept\n   in hundredths as whole numbers, so nothing drifts. */\nconst SIDE_BETS=[{id:'corum-stbrown',title:'Blake Corum vs Amon-Ra St. Brown',from:13,to:17,\n  players:[{id:'4429096',name:'Blake Corum',short:'Corum',team:'LAR',pos:'RB',color:'var(--gold)',hex:'#DFA829'},\n           {id:'4374302',name:'Amon-Ra St. Brown',short:'St. Brown',team:'DET',pos:'WR',color:'var(--teal)',hex:'#57A9A4'}]}];\nconst SIDE={data:null,at:0,err:'',busy:false};\nconst headshot=id=>'https://a.espncdn.com/combiner/i?img=/i/headshots/nfl/players/full/'+id+'.png&w=120&h=88';\n/* One stat line -> fantasy points x 100 (whole numbers, so nothing drifts), in the league's own scoring:\n   rushing: 6 per TD, 0.02 per attempt, 0.1 per yard, 0.25 per run of 40+, 0.25 per rushing TD of 40+, 0.5 per first down.\n   receiving: 6 per TD, 0.1 per catch, 0.1 per yard, 0.25 per catch of 40+, 0.25 per receiving TD of 40+, 0.5 per first down.\n   Fumbles lost are -2 (not in the league settings shown, so an assumption). */\nfunction fpPts(w){\n  return 2*w.rushAtt+10*w.rushYds+600*w.rushTd+25*(w.rush40||0)+25*(w.rushTd40||0)+50*(w.rushFd||0)\n        +10*w.rec+10*w.recYds+600*w.recTd+25*(w.rec40||0)+25*(w.recTd40||0)+50*(w.recFd||0)\n        -200*w.fumLost}\n/* A player's weeks from..to: played (final), live (game under way), bye (no game that week but a\n   later one exists), or pending (not played yet). Cumulative stops at the first pending week. */\nfunction sideSeries(bet,data){\n  return bet.players.map(function(pl){\n    const wk=((((data||{}).players||{})[pl.id])||{}).weeks||{};\n    const later=Object.keys(wk).map(Number);\n    let cum=0,open=true;const weeks=[];\n    for(let n=bet.from;n<=bet.to;n++){\n      const w=wk[n];let state,pts=null;\n      if(w){state=w.final?'played':'live';pts=fpPts(w)}\n      else if(later.some(k=>k>n)){state='bye';pts=0}\n      else state='pending';\n      if(state==='pending')open=false;\n      if(open)cum+=pts;\n      weeks.push({week:n,state:state,pts:pts,cum:open?cum:null,w:w||null});\n    }\n    return {pl:pl,weeks:weeks};\n  });\n}\nconst pt2=v=>v==null?'\\u2014':(v/100).toFixed(2);\nasync function sideLoad(force){\n  if(SIDE.busy)return;\n  if(!force&&SIDE.data&&Date.now()-SIDE.at<60000)return;\n  SIDE.busy=true;SIDE.err='';if(view==='side')renderSide();\n  try{\n    const r=await fetch('/api/sidebets/players',{cache:'no-store'});\n    if(!r.ok)throw new Error('stats '+r.status);\n    const j=await r.json();\n    if(!j||typeof j!=='object'||!j.players)throw new Error('bad stats');\n    SIDE.data=j;SIDE.at=Date.now();\n  }catch(e){SIDE.err='Could not reach the stats feed. Tap Refresh to try again.'}\n  SIDE.busy=false;if(view==='side')renderSide();\n}\n/* Opening the tab fetches fresh stats unless they are under a minute old; Refresh forces it. */\nfunction sideOpen(){sideLoad(false)}\nfunction sideChart(bet,ser){\n  const W=340,H=250,L=36,R=34,T=42,B=48,pw=W-L-R,ph=H-T-B,n=bet.to-bet.from;\n  const X=wk=>L+22+(wk-bet.from)/n*(pw-22);        // the first week sits clear of the axis numbers\n  const top=Math.max.apply(null,[1000].concat(ser.map(s=>Math.max.apply(null,[0].concat(s.weeks.map(w=>w.cum||0))))));\n  const step=top<=3000?500:top<=6000?1000:2000,ymax=Math.ceil(top*1.08/(step))*step;       // hundredths of a point\n  const Y=v=>T+ph-(v/ymax)*ph;\n  let g='';\n  for(let v=0;v<=ymax;v+=step){\n    g+='<line x1=\"'+L+'\" x2=\"'+(W-R+8)+'\" y1=\"'+Y(v)+'\" y2=\"'+Y(v)+'\" stroke=\"rgba(232,228,217,.13)\" stroke-width=\"1\"/>'+\n       '<text x=\"'+(L-6)+'\" y=\"'+(Y(v)+3.5)+'\" font-size=\"9.5\" text-anchor=\"end\">'+(v/100)+'</text>';\n  }\n  for(let wk=bet.from;wk<=bet.to;wk++)\n    g+='<text x=\"'+X(wk)+'\" y=\"'+(H-8)+'\" font-size=\"10\" text-anchor=\"middle\">Wk '+wk+'</text>';\n  let lines='',dots='',bub='',defs='';\n  ser.forEach(function(s,si){\n    const pts=s.weeks.filter(w=>w.cum!=null);\n    const col=s.pl.hex;\n    if(pts.length>1)lines+='<polyline fill=\"none\" stroke=\"'+col+'\" stroke-width=\"2.5\" stroke-linejoin=\"round\" stroke-linecap=\"round\" points=\"'+\n      pts.map(w=>X(w.week).toFixed(1)+','+Y(w.cum).toFixed(1)).join(' ')+'\"/>';\n    pts.forEach(function(w,i){\n      const last=i===pts.length-1,x=X(w.week),y=Y(w.cum);\n      const other=ser[1-si].weeks.filter(o=>o.week===w.week)[0],oc=other&&other.cum!=null?other.cum:null;\n      const above=oc==null||w.cum>=oc;            // the higher of the two labels goes above its point\n      if(!last)dots+='<circle cx=\"'+x.toFixed(1)+'\" cy=\"'+y.toFixed(1)+'\" r=\"3.2\" fill=\"'+col+'\"/>'+\n        '<text x=\"'+x.toFixed(1)+'\" y=\"'+(y+(above?-8:15)).toFixed(1)+'\" font-size=\"9.5\" text-anchor=\"middle\" style=\"fill:'+col+'\">'+pt2(w.cum)+'</text>';\n    });\n    /* the bubble sits on the end of the line; a player with nothing yet starts on the floor of the first week */\n    const end=pts.length?pts[pts.length-1]:null,ex=X(end?end.week:bet.from),ey=Y(end?end.cum:0);\n    const oe=ser[1-si].weeks.filter(w=>w.cum!=null).slice(-1)[0];\n    const above=!end||!oe||(end.cum>oe.cum)||(end.cum===oe.cum&&si===0);\n    const id='sbc'+si,r=17;\n    defs+='<clipPath id=\"'+id+'\"><circle cx=\"0\" cy=\"0\" r=\"'+(r-2)+'\"/></clipPath>';\n    bub+='<g transform=\"translate('+ex.toFixed(1)+','+ey.toFixed(1)+')\">'+\n      '<circle r=\"'+r+'\" fill=\"#181D28\" stroke=\"'+col+'\" stroke-width=\"2.5\"/>'+\n      '<text y=\"4\" font-size=\"11\" text-anchor=\"middle\" style=\"fill:'+col+'\">'+esc(s.pl.short.slice(0,2).toUpperCase())+'</text>'+\n      '<image href=\"'+headshot(s.pl.id)+'\" x=\"'+(-(r-2))+'\" y=\"'+(-(r-2))+'\" width=\"'+(2*(r-2))+'\" height=\"'+(2*(r-2))+\n        '\" preserveAspectRatio=\"xMidYMin slice\" clip-path=\"url(#'+id+')\"/>'+\n      '<rect x=\"-17\" y=\"'+(above?-r-18:r+4)+'\" width=\"34\" height=\"14\" rx=\"7\" fill=\"'+col+'\"/>'+\n      '<text y=\"'+(above?-r-8:r+14)+'\" font-size=\"10\" font-weight=\"700\" text-anchor=\"middle\" style=\"fill:#241D08\">'+pt2(end?end.cum:0)+'</text></g>';\n  });\n  return '<svg class=\"sbchart\" viewBox=\"0 0 '+W+' '+H+'\" role=\"img\" aria-label=\"Cumulative fantasy points, weeks '+bet.from+' to '+bet.to+'\"><defs>'+defs+'</defs>'+g+lines+dots+bub+'</svg>';\n}\nfunction renderSide(){\n  const body=document.getElementById('sideBody');if(!body)return;\n  body.innerHTML=SIDE_BETS.map(function(bet){\n    const ser=sideSeries(bet,SIDE.data);\n    const head='<h3>'+esc(bet.title)+'</h3><p class=\"sub\">Cumulative fantasy points, weeks '+bet.from+'\\u2013'+bet.to+', '+'league scoring</p>';\n    if(!SIDE.data)return '<div class=\"sbcard\">'+head+'<p class=\"sblead\">'+(SIDE.err?esc(SIDE.err):'Loading stats\\u2026')+'</p>'+\n      '<div class=\"sbfoot\"><span></span><button id=\"sideRefresh\"'+(SIDE.busy?' disabled':'')+'>Refresh</button></div></div>';\n    /* who is ahead: only when both have played the same number of weeks, so nobody leads on a game the other has not played yet */\n    const done=ser.map(s=>s.weeks.filter(w=>w.cum!=null).length);\n    let lead;\n    if(!done[0]&&!done[1])lead='No games played yet.';\n    else if(done[0]!==done[1]){const p=done[0]<done[1]?0:1;lead='Waiting on '+esc(ser[p].pl.short)+'\\u2019s week '+(bet.from+done[p])+' game.'}\n    else{const a=ser[0].weeks[done[0]-1].cum,b=ser[1].weeks[done[1]-1].cum;\n      lead=a===b?'Tied at '+pt2(a)+' through week '+(bet.from+done[0]-1)+'.'\n        :'<b style=\"color:'+(a>b?ser[0].pl.hex:ser[1].pl.hex)+'\">'+esc((a>b?ser[0]:ser[1]).pl.short)+'</b> leads by '+pt2(Math.abs(a-b))+' through week '+(bet.from+done[0]-1)+'.'}\n    const cell=function(w){\n      if(w.state==='pending')return '<div><span class=\"pt\" style=\"color:var(--dim)\">\\u2014</span><div class=\"det\">not played yet</div></div>';\n      if(w.state==='bye')return '<div><span class=\"pt\">0.00</span> <span class=\"cum\">no game</span><div class=\"cum\">'+pt2(w.cum)+' total</div></div>';\n      const x=w.w,bits=[];\n      if(x.rushAtt||x.rushYds)bits.push(x.rushAtt+' car, '+x.rushYds+' yds'+(x.rushTd?', '+x.rushTd+' TD':''));\n      if(x.rec||x.recYds)bits.push(x.rec+' rec, '+x.recYds+' yds'+(x.recTd?', '+x.recTd+' TD':''));\n      const fds=(x.rushFd||0)+(x.recFd||0);\n      if(fds)bits.push(fds+' 1st down'+(fds===1?'':'s'));\n      const b40=(x.rush40||0)+(x.rec40||0),t40=(x.rushTd40||0)+(x.recTd40||0);\n      if(b40)bits.push(b40+' play'+(b40===1?'':'s')+' of 40+');\n      if(t40)bits.push(t40+' 40+ yd TD');\n      if(x.td40Pending)bits.push('40+ TD bonus not checked yet');\n      if(x.fumLost)bits.push(x.fumLost+' fumble lost');\n      return '<div><span class=\"pt\">'+pt2(w.pts)+'</span>'+(w.state==='live'?' <span class=\"cum\">live</span>':'')+\n        '<div class=\"cum\">'+pt2(w.cum)+' total</div>'+\n        '<div class=\"det\">'+esc((x.home?'vs ':'at ')+x.opp+(x.final&&x.result?' \\u00b7 '+x.result:''))+(bits.length?' \\u00b7 '+esc(bits.join(' \\u00b7 ')):'')+'</div></div>';\n    };\n    let grid='<div class=\"hd\"></div>'+ser.map(s=>'<div class=\"hd\"><span class=\"sbtag\" style=\"background:'+s.pl.hex+'\"></span>'+esc(s.pl.short)+'</div>').join('');\n    for(let i=0;i<=bet.to-bet.from;i++)grid+='<div class=\"wk\">Wk '+(bet.from+i)+'</div>'+cell(ser[0].weeks[i])+cell(ser[1].weeks[i]);\n    const upd=SIDE.at?'Updated '+new Date(SIDE.at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'';\n    return '<div class=\"sbcard\">'+head+'<p class=\"sblead\">'+lead+'</p>'+sideChart(bet,ser)+\n      '<div class=\"sbgrid\">'+grid+'</div>'+\n      '<div class=\"sbfoot\"><span>'+(SIDE.err?esc(SIDE.err):upd)+'</span><button id=\"sideRefresh\"'+(SIDE.busy?' disabled':'')+'>'+(SIDE.busy?'Refreshing\\u2026':'Refresh')+'</button></div>'+\n      '<p class=\"sbnote\">League scoring. Rushing: 6 per touchdown, 0.02 per carry, 0.1 per yard, 0.25 for a run of 40+ yards, 0.25 more for a rushing touchdown of 40+, 0.5 per first down. Receiving: 6 per touchdown, 0.1 per catch, 0.1 per yard, 0.25 for a catch of 40+, 0.25 more for a receiving touchdown of 40+, 0.5 per first down. Fumbles lost are \\u22122 (assumed). Two-point conversions and return scores are not counted. A week with no game (a bye, or out injured) once a later game has been played counts as 0. Stats are from nflverse, built from the NFL\\u2019s play-by-play: a game shows up once it is over, usually within a few hours. They refresh when you open this tab or tap Refresh.</p></div>';\n  }).join('');\n}\ndocument.getElementById('sideBody').addEventListener('click',function(e){\n  if(e.target.closest('#sideRefresh'))sideLoad(true)});\n\n/* The Thanksgiving slip is one result per person in the win/loss column, not one per vote: a win\n   if more than half of their votes hit (2 of 3, 3 of 3, 2 of 2, 1 of 1), otherwise a loss\n   (1 of 3, 1 of 2, none). A push is not a vote that hit or missed. It is settled once every one of\n   that person's votes is graded; before that it is pending. Units (the Edge view) stay per vote. */\nfunction slipVerdicts(w,n){\n  const by={},out={};\n  ballots(w).forEach(function(e){(by[e[0]]=by[e[0]]||[]).push(grade(e[1],n))});\n  Object.keys(by).forEach(function(k){\n    const gs=by[k];if(gs.some(g=>!g))return;\n    let ww=0,t=0;gs.forEach(function(g){if(g==='w'){ww++;t++}else if(g==='l')t++});\n    if(t)out[k]={r:ww*2>t?'w':'l',w:ww,t:t,n:gs.length};\n  });\n  return out;\n}\nfunction season(){\n  const out={};\n  const add=n=>{if(!out[n])out[n]={n:n,pw:0,pl:0,bw:0,bl:0,u:0,up:0,ub:0,psum:0,pn:0,log:[]};return out[n]};\n  S.roster.forEach(r=>add(r.n));\n  Object.keys(S.weeks).map(Number).sort((a,b)=>a-b).forEach(wk=>{\n    const w=S.weeks[wk];\n    /* A vote on a voting slip is graded like a pick for the units, but it does not add to the win/loss\n       column on its own: the slip as a whole is one result per person (see slipVerdicts). */\n    Object.keys(w.picks||{}).map(n=>[n,w.picks[n],'your leg','pick']).concat(ballots(w).map(e=>[e[0],e[1],'your vote','vote'])).forEach(e=>{\n      const p=e[1],o=add(e[0]),g=grade(p,wk);if(!g)return;\n      if(e[3]==='pick'){if(g==='w')o.pw++;else if(g==='l')o.pl++}\n      const u=unitsPick(p,g);o.up+=u;o.u+=u;\n      if(g!=='p'){o.psum+=fairP(p);o.pn++}\n      o.log.push({wk:wk,kind:e[3],txt:label(p,wk),r:g,u:u,\n        sub:e[2]+' at '+sgn(p.pr)+', '+(fairP(p)*100).toFixed(0)+'% to hit'});\n    });\n    const sv=slipVerdicts(w,wk);\n    Object.keys(sv).forEach(function(k){const o=add(k),v=sv[k];\n      if(v.r==='w')o.pw++;else o.pl++;\n      o.log.push({wk:wk,kind:'slip',txt:wkWord(wk)+' slip: '+v.w+' of '+v.t+' votes hit',r:v.r,u:0,\n        sub:'More than half of your votes hit is a win, otherwise a loss'});\n    });\n    (w.bo||[]).forEach(b=>{\n      const o=add(b.by),g=grade(b,wk);if(!g)return;const f=flip(g);\n      if(f==='w')o.bw++;else if(f==='l')o.bl++;\n      const u=unitsBO(b,g);o.ub+=u;o.u+=u;\n      o.log.push({wk:wk,kind:'bo',txt:'Killed '+label(b,wk),r:f,u:u,\n        sub:b.on+\"'s leg, \"+(fairP(b)*100).toFixed(0)+'% to hit, '+\n          (g==='w'?'and it did':g==='l'?'and it did not':'push')});\n    });\n  });\n  return Object.keys(out).map(k=>{const o=out[k];\n    const tw=o.pw+o.bw,tl=o.pl+o.bl;o.pts=tw;o.pct=(tw+tl)?tw/(tw+tl)*100:null;\n    o.avgP=o.pn?o.psum/o.pn*100:null;o.n=o.n;\n    o.log.sort((a,b)=>b.wk-a.wk);return o});\n}\n\n/* A half-written save, an older schema, or a bug anywhere upstream should cost\n   the corrupt rows and nothing else. Coerce shapes before anything reads them\n   so a bad byte can never leave the whole league staring at a blank board. */\nfunction normalizeState(){\n  if(!S||typeof S!=='object')return;\n  if(!Array.isArray(S.roster))S.roster=[];\n  S.roster=S.roster.filter(r=>r&&typeof r==='object'&&typeof r.n==='string'&&r.n.length);\n  if(!S.weeks||typeof S.weeks!=='object')S.weeks={};\n  Object.keys(S.weeks).forEach(function(k){\n    let w=S.weeks[k];\n    if(!w||typeof w!=='object'){S.weeks[k]=blank();return}\n    if(!Array.isArray(w.games))w.games=[];\n    w.games=w.games.filter(g=>g&&g.id&&Array.isArray(g.a)&&g.a.length>1&&Array.isArray(g.h)&&g.h.length>1);\n    if(!w.lines||typeof w.lines!=='object')w.lines={};\n    Object.keys(w.lines).forEach(id=>{const L=w.lines[id];\n      if(!L||typeof L!=='object'||Array.isArray(L))delete w.lines[id]});\n    if(!w.picks||typeof w.picks!=='object')w.picks={};\n    Object.keys(w.picks).forEach(n=>{const pk=w.picks[n];\n      if(!pk||typeof pk!=='object'||!pk.g||(pk.s!=='a'&&pk.s!=='h')||(pk.t!=='ml'&&pk.t!=='spread'))\n        delete w.picks[n]});\n    if(!Array.isArray(w.bo))w.bo=[];\n    w.bo=w.bo.filter(b=>b&&typeof b==='object'&&b.by&&b.g&&\n      (b.s==='a'||b.s==='h')&&(b.t==='ml'||b.t==='spread'));\n    if(!w.res||typeof w.res!=='object')w.res={};\n    Object.keys(w.res).forEach(id=>{const r=w.res[id];\n      if(!r||typeof r!=='object'||Array.isArray(r))delete w.res[id]});\n    if(w.voided!==undefined&&!Array.isArray(w.voided))delete w.voided;\n    if(w.votes!==undefined){\n      if(!w.votes||typeof w.votes!=='object'||Array.isArray(w.votes))delete w.votes;\n      else Object.keys(w.votes).forEach(n=>{const m=w.votes[n];\n        if(!m||typeof m!=='object'||Array.isArray(m)){delete w.votes[n];return}\n        Object.keys(m).forEach(g=>{const x=m[g];\n          if(!x||typeof x!=='object'||(x.s!=='a'&&x.s!=='h')||(x.t!=='ml'&&x.t!=='spread'))delete m[g]});\n        if(!Object.keys(m).length)delete w.votes[n]});\n    }\n    if(typeof w.stake!=='number'||!isFinite(w.stake))w.stake=50;\n  });\n  if(typeof S.week!=='number'||!isFinite(S.week)||S.week<1)S.week=1;\n}\n\nfunction render(){\n  normalizeState();\n  document.getElementById('wkLbl').textContent=String(W().label||('Week '+S.week));\n  document.body.classList.toggle('thx',view==='week'&&isThx(S.week));   // harvest colours on the Thanksgiving slip\n  document.body.classList.toggle('xmas',view==='week'&&isXmas(S.week)); // evergreen and holly on the Christmas slip\n  document.getElementById('prev').disabled=S.week<=1;\n  document.getElementById('next').disabled=S.week>=MAXWK;\n  view==='week'?renderWeek():view==='side'?renderSide():renderSeason();\n}\n\nfunction renderWeek(){\n  const w=W(),gs=games(),LK=isLocked();\n  const ppl=S.roster.map(r=>r&&r.n).filter(Boolean);\n  const VT=votingWk(S.week),T=VT?tally(S.week):null;\n  /* On a voting slip the legs are the winners, one per game, labelled with their vote count. */\n  const ent=VT?gs.filter(g=>T[g.id]).map(g=>{const c=T[g.id].win;\n      return [c.names.length+' of '+T[g.id].total+' vote'+(T[g.id].total===1?'':'s'),c.p]})\n    :Object.keys(w.picks).map(n=>[n,w.picks[n]]);\n  const usedBO=n=>(w.bo||[]).some(b=>b.by===n);\n  document.getElementById('dline').textContent=deadlineNote();\n  document.getElementById('dline').className='dline'+(LK?' shut':'');\n\n  const hitMe=(w.bo||[]).filter(b=>b.on===me);\n  const al=document.getElementById('alert');\n  if(!noBO(S.week)&&me&&hitMe.length&&!w.picks[me]){\n    const last=hitMe[hitMe.length-1];\n    al.innerHTML='<b>Blacked out.</b> '+esc(last.by)+' killed your '+label(last)+\n      '. That selection stays dead for everyone. Pick again \u2014 anything else still live is fair game.';\n    al.classList.remove('hide');\n  }else al.classList.add('hide');\n\n  document.getElementById('legs').innerHTML=ent.map(function(e){\n    const n=e[0],p=e[1],g=grade(p);\n    return '<li>'+(g?'<span class=\"mark '+g+'\">'+(g==='w'?'\\u2713':g==='l'?'\\u2715':'\\u2014')+'</span>':'')+\n      '<span class=\"lg\"><span class=\"lgp\">'+label(p)+'</span><span class=\"lgw\">'+esc(n)+'</span></span>'+\n      '<span class=\"lgo\">'+sgn(p.pr)+'</span></li>';\n  }).join('');\n  renderBoBar(w,ent,LK);\n  document.getElementById('emptySlip').classList.toggle('hide',ent.length>0);\n  const voted=VT&&me?Object.keys(((w.votes||{})[me])||{}).filter(g=>gs.some(x=>x.id===g)).length:0;\n  document.getElementById('legCount').textContent=ent.length\n    ?(VT?ent.length+' of '+gs.length+' games on the slip'+(me&&!LK?', you have voted on '+voted:'')\n        :ent.length+' leg'+(ent.length>1?'s':'')+', '+Math.max(0,ppl.length-ent.length)+' still to pick')+\n      (LK?' \\u00b7 prices locked in':' \\u00b7 prices move until the deadline')\n    :(VT?'no votes yet':'no legs yet');\n\n  let d=1;ent.forEach(e=>d*=dec(e[1].pr));\n  const st=Number(w.stake)||0,has=ent.length>0;\n  document.getElementById('payout').textContent=has?'$'+Math.round(st*d).toLocaleString():'$0';\n  document.getElementById('payCap').textContent=has?'returned on $'+st+' if all '+ent.length+' hit':'pays out if every leg hits';\n  document.getElementById('amer').textContent=has?sgn(am(d)):'\\u2014';\n  document.getElementById('prob').textContent=has?(100/d).toFixed(1)+'% implied chance':'combined price';\n  if(document.activeElement!==document.getElementById('stake'))document.getElementById('stake').value=st;\n\n  document.getElementById('feed').innerHTML=(w.bo||[]).map(function(b){\n    return '<div class=\"fitem\"><span><b>'+esc(b.by)+'</b> killed '+label(b)+\n      (b.on?' \u2014 <b>'+b.on+\"</b>'s pick\"+(w.picks[b.on]?', since re-picked':', still owes a new one')\n           :' \u2014 nobody had taken it')+'</span></div>'}).join('');\n\n  document.getElementById('roster').innerHTML=ppl.filter(Boolean).map(function(n){\n    const nv=VT?Object.keys(((w.votes||{})[n])||{}).filter(g=>gs.some(x=>x.id===g)).length:0;\n    const done=VT?(gs.length>0&&nv>=gs.length):!!w.picks[n],hit=!VT&&(w.bo||[]).some(b=>b.on===n)&&!done;\n    return '<span class=\"chip '+(done?'in':'')+' '+(hit?'hit':'')+'\"><span class=\"pip\">'+\n      esc(n.slice(0,2).toUpperCase())+'</span>'+esc(n)+(done?'':hit?', blacked out':VT&&nv?', voted '+nv+' of '+gs.length:VT?', not voted':', pending')+'</span>';\n  }).join('');\n\n  const lb=document.getElementById('lockBtn');\n  lb.setAttribute('aria-pressed',LK);\n  lb.disabled=pastDue()||!isMod();\n  lb.textContent=pastDue()?'Locked':w.locked?'Week locked':'Lock early';\n  /* Hidden for members because the server refuses these writes anyway --\n     better to not offer a button that can only fail. */\n  lb.classList.toggle('hide',!isMod());\n  document.getElementById('resBtn').classList.toggle('hide',!isMod());\n  document.getElementById('playersBtn').classList.toggle('hide',!isMod());\n  document.getElementById('nameWkBtn').classList.toggle('hide',!isMod());\n  document.getElementById('exportBtn').classList.toggle('hide',!isMod());\n  document.getElementById('diagBtn').classList.toggle('hide',!isMod());\n  document.getElementById('whoami').innerHTML=me\n    ? me+(isMod()?' <span class=\"badge\">moderator</span>':'')+\n      ' <button class=\"linkish\" id=\"signOut\">Sign out</button>' : '';\n  document.getElementById('cols').innerHTML=resMode\n    ?'<div>Team</div><div></div><div>Final score</div>':'<div>Team</div><div>Spread</div><div>Money line</div>';\n\n  if(!gs.length){document.getElementById('board').innerHTML=slateBuilder();return}\n  let html='',day='';\n  gs.forEach(function(g){\n    if(g.day!==day){day=g.day;html+='<div class=\"day\">'+esc(day)+'</div>'}\n    let own=null;if(!VT)ent.forEach(e=>{if(e[1].g===g.id)own=e});\n    const vt=VT?(T[g.id]||{cands:[],win:null,total:0}):null;\n    const closed=!gameOpen(g);\n    const gl=ln(g),src=lineSrc(g);\n    const msrc=((W().lines||{})[g.id]||{}).msrc;\n    const tag=!gl.priced?' \\u00b7 <span class=\"lsrc warnsrc\">no line yet</span>'+\n        (NOLINE[g.id]?'<span class=\"whyno\">'+esc(NOLINE[g.id])+'</span>':'')\n      :!gl.hasMl?' \\u00b7 <span class=\"lsrc warnsrc\">spread only</span>'\n      :!gl.hasSpread?' \\u00b7 <span class=\"lsrc warnsrc\">money line only</span>'\n      :msrc==='derived'?' \\u00b7 <span class=\"lsrc warnsrc\">money line derived from the spread</span>'\n      :src==='manual'?' \\u00b7 <span class=\"lsrc\">line set by hand</span>':'';\n    html+='<div class=\"game'+(closed?' shutgame':'')+'\"><div class=\"gm\"><span>'+esc(g.time)+\n      (closed?' \\u00b7 closed':'')+tag+'</span><span class=\"'+(own||vt?'claim':'')+'\">'+\n      (own?esc(own[0])+\"'s game\":vt?vt.total+' of '+ppl.length+' voted':'')+\n      '</span></div>'+row(g,'a',own,w,vt)+row(g,'h',own,w,vt)+'</div>';\n  });\n  document.getElementById('board').innerHTML=html;\n}\n\n/* A club's record going into week n: its results in weeks 1..n-1, read from the\n   final scores already stored, so it cannot move while week n is being played.\n   If any earlier week is missing, or a game in it has no final yet, the record\n   would be wrong, so there is none -- it is left blank rather than guessed. */\nfunction recBefore(n,code){\n  const me=ESPN_AB[code]||code;\n  let w=0,l=0,t=0;\n  const last=Math.min(Math.ceil(n)-1,18);     // regular season only\n  /* whole weeks must all be there; a split-off slip (Thanksgiving) is counted too, but is short by design */\n  const ks=[];for(let k=1;k<=last;k++)ks.push(k);\n  Object.keys(S.weeks).map(Number).forEach(function(k){if(isFinite(k)&&!Number.isInteger(k)&&k>1&&k<n&&k<19)ks.push(k)});\n  for(const k of ks){\n    const wk=S.weeks[k];\n    if(!wk||(Number.isInteger(k)&&(wk.games||[]).length<10))return null;\n    for(const g of wk.games){\n      const a=ESPN_AB[g.a[0]]||g.a[0],h=ESPN_AB[g.h[0]]||g.h[0];\n      if(a!==me&&h!==me)continue;\n      const r=(wk.res||{})[g.id];\n      if(!r||r.a==null||r.h==null||!isFinite(Number(r.a))||!isFinite(Number(r.h)))return null;\n      const mine=Number(a===me?r.a:r.h),other=Number(a===me?r.h:r.a);\n      if(mine>other)w++;else if(mine<other)l++;else t++;\n    }\n  }\n  if(last<1)return null;\n  return w+'-'+l+(t?'-'+t:'');\n}\nfunction row(g,s,own,w,vt){\n  const t=s==='a'?g.a:g.h,l=ln(g),sp=s==='a'?l.as:l.hs,so=s==='a'?l.ao:l.ho,ml=s==='a'?l.am:l.hm;\n  /* On a voting slip a selection shows how many votes it has; mine is solid, the leader is ringed. */\n  const cand=ty=>vt?vt.cands.filter(c=>c.s===s&&c.t===ty)[0]||null:null;\n  const on=ty=>vt?!!(cand(ty)&&cand(ty).names.indexOf(me)>=0):!!own&&own[1].s===s&&own[1].t===ty;\n  /* Only a locked week kills the tap. Everything else stays tappable so the\n     blackout is reachable anywhere on the board; the popup says what's allowed. */\n  const dis=isLocked();\n  const shut=!gameOpen(g);\n  const taken=vt?shut:(own&&own[0]!==me)||shut;\n  /* Line, abbreviation, crest, name. Normalise the club code here as well as\n     at parse time: a week stored earlier can hold ESPN's alias -- LA for the\n     Rams, WSH for Washington -- and looking those up raw finds no colour and\n     no crest, which is exactly why the Rams had neither. */\n  const ab=ESPN_AB[t[0]]||t[0];\n  const strip='<span class=\"cbar\" style=\"background:'+(C[ab]||'#555')+'\"></span>';\n  const url=safeLogo(logoFor(ab)||t[2]);\n  const crest=url\n    ? '<span class=\"crest\" style=\"background:'+(CHIP[ab]||C[ab]||'#555')+'\">'+\n      '<img src=\"'+esc(url)+'\" alt=\"\" loading=\"lazy\" decoding=\"async\"></span>' : '';\n  const head='<div class=\"team\">'+strip+'<span class=\"ab\">'+esc(ab)+'</span>'+\n    crest+'<span class=\"tw\"><span class=\"tn\">'+esc(t[1])+'</span>'+\n    (function(){const r=recBefore(S.week,ab);return r?'<span class=\"rec\" title=\"Record after week '+(Math.ceil(S.week)-1)+'\">'+esc(r)+'</span>':''})()+'</span></div>';\n  if(resMode){const r=(w.res||{})[g.id]||{};\n    return '<div class=\"row\">'+head+'<div></div><div class=\"sc\"><input class=\"num\" data-r=\"'+g.id+\n      '\" data-side=\"'+s+'\" value=\"'+(r[s]==null?'':r[s])+'\" placeholder=\"\\u2014\" inputmode=\"numeric\"></div></div>'}\n  if(edit)return '<div class=\"row\">'+head+\n    '<input class=\"edit num\" data-g=\"'+g.id+'\" data-f=\"'+s+'s\" value=\"'+sp+'\">'+\n    '<input class=\"edit num\" data-g=\"'+g.id+'\" data-f=\"'+s+'m\" value=\"'+ml+'\"></div>';\n  const dead=ty=>!!boOn(w,g.id,s,ty);\n  const cls=ty=>'pick'+(vt&&vt.win&&vt.win.s===s&&vt.win.t===ty?' lead':'')+(!vt&&on(ty)&&own[0]!==me?' oth':'')+(dead(ty)?' dead':taken&&!on(ty)?' taken':'');\n  const sub=(ty,txt)=>dead(ty)?'blacked out':shut?'closed':txt;\n  const have=ty=>ty==='ml'?l.hasMl:l.hasSpread;\n  const cell=(ty,big,small)=>'<button class=\"'+cls(ty)+(have(ty)?'':' noline')+'\" aria-pressed=\"'+on(ty)+'\" '+\n    ((dis||!have(ty))?'disabled':'')+' data-g=\"'+g.id+'\" data-s=\"'+s+'\" data-t=\"'+ty+'\">'+\n    (vt&&cand(ty)?'<span class=\"vc\" title=\"votes\">'+cand(ty).names.length+'</span>':'')+\n    '<span class=\"p1\">'+(have(ty)?big:'\\u2014')+'</span>'+\n    '<span class=\"p2\">'+(have(ty)?sub(ty,small):'no line')+'</span></button>';\n  return '<div class=\"row\">'+head+\n    cell('spread',spr(sp),sgn(so))+cell('ml',sgn(ml),'win')+'</div>';\n}\n\nfunction slateBuilder(){\n  if(W().auto!==false&&slateTried[S.week]&&games().length===0)\n    return '<div class=\"paste\"><div class=\"day\">Week '+S.week+'</div>'+\n      '<p style=\"font-size:13px;color:var(--dim);margin:6px 0\">The schedule feed returned nothing for this week. '+\n      'Tap Refresh to try again, or paste the matchups below.</p>'+\n      '<textarea id=\"pasteIn\" placeholder=\"DAL @ PHI | 2026-09-17\"></textarea>'+\n      '<button class=\"go\" id=\"buildBtn\">Build the slate</button></div>';\n  return '<div class=\"paste\"><div class=\"day\">No slate for '+esc(W().label||('week '+S.week))+' yet</div>'+\n  '<p style=\"font-size:13px;color:var(--dim);margin:6px 0\">Paste the matchups, one per line, like <span class=\"num\">CHI @ CAR</span> or <span class=\"num\">Bears at Panthers</span>. Put the date after a pipe &mdash; <span class=\"num\">CHI @ CAR | 2026-09-20</span> &mdash; and the week locks itself the night before the earliest one. Anything after the date is just shown on the board. Without dates you have to lock by hand. Lines start flat, then use Edit lines.</p>'+\n  '<textarea id=\"pasteIn\" placeholder=\"DAL @ PHI | 2026-09-17 8:15 PM ET&#10;NYJ @ BUF | 2026-09-20 1:00 PM ET\"></textarea>'+\n  '<button class=\"go\" id=\"buildBtn\">Build the slate</button></div>'}\n\nfunction renderSeason(){\n  const rows=season(),risk=mode==='risk';\n  rows.sort(risk?function(a,b){return b.u-a.u}\n                :function(a,b){return b.pts-a.pts||((b.pct||0)-(a.pct||0))});\n  const wks=Object.keys(S.weeks).map(Number).sort((a,b)=>a-b).filter(function(n){\n    const p=S.weeks[n].picks||{};return Object.keys(p).some(k=>grade(p[k],n))||ballots(S.weeks[n]).some(e=>grade(e[1],n))});\n  if(sel&&!rows.some(r=>r.n===sel))sel=null;\n  if(!sel&&rows.length)sel=rows[0].n;\n  const cur=rows.filter(r=>r.n===sel)[0];\n\n  document.getElementById('mStraight').setAttribute('aria-selected',!risk);\n  document.getElementById('mRisk').setAttribute('aria-selected',risk);\n  document.getElementById('chartTitle').textContent=risk?'Edge, running total':'Hit rate, running %';\n  document.getElementById('ruleNote').textContent=risk\n    ?'Edge is what you earned above the market price. Every entry is staked evenly: a win pays the price you took, a loss costs the stake, a push returns it. A blackout is scored as a bet on the other side of the leg it kills, at that side\\u2019s posted price \\u2014 so burying a heavy favourite that then loses is worth far more than burying a longshot, and a blackout is never cheaper or dearer than a pick at the same number. Zero means you matched the market; positive means you beat it.'\n    :'One point per correct pick and per correct blackout, nothing else. Longshots and locks count the same here.';\n\n  const pts=wks.map(function(n){\n    let w=0,t=0,u=0,c=0;const p=S.weeks[n].picks||{};\n    Object.keys(p).forEach(function(k){const g=grade(p[k],n);\n      if(g==='w'){w++;t++}else if(g==='l')t++;\n      if(g){u+=unitsPick(p[k],g);c++}});\n    ballots(S.weeks[n]).forEach(function(e){const g=grade(e[1],n);\n      if(g){u+=unitsPick(e[1],g);c++}});\n    const sv=slipVerdicts(S.weeks[n],n);\n    Object.keys(sv).forEach(function(k){if(sv[k].r==='w')w++;t++});\n    (S.weeks[n].bo||[]).forEach(function(b){const g=grade(b,n);if(g){u+=unitsBO(b,g);c++}});\n    return {n:n,v:t?w/t*100:0,w:w,t:t,u:c?u/c:0}});\n  drawChart(pts,cur,risk);\n  document.getElementById('chartSub').textContent=pts.length\n    ?(risk?(cur?'Group average in white, '+cur.n+' in gold. Above the line means beating the market.'\n                :'Running total of the average edge per entry, everyone')\n          :(cur?'Group in white, '+cur.n+' in gold. Share of picks that have come in since week 1.':'Share of picks that have come in since week 1, everyone'))\n    :'Enter final scores on a week and this fills in';\n\n  document.getElementById('thead').innerHTML=risk\n    ?'<tr><th>Player</th><th>Edge</th><th>Picks</th><th>Blackouts</th><th>Avg&nbsp;odds</th></tr>'\n    :'<tr><th>Player</th><th>Picks</th><th>Blackouts</th><th>Form</th><th>Hit&nbsp;%</th></tr>';\n\n  document.getElementById('stand').innerHTML=rows.length?rows.map(function(r,i){\n    const cell='<td><span class=\"nm\"><span class=\"rk\">'+(i+1)+'</span>'+esc(r.n)+'</span></td>';\n    if(risk)return '<tr data-p=\"'+esc(r.n)+'\" class=\"'+(sel===r.n?'sel':'')+'\">'+cell+\n      '<td class=\"num '+(r.u>0?'up':r.u<0?'dn':'')+'\">'+u2(r.u)+'</td>'+\n      '<td class=\"num\">'+u2(r.up)+'</td><td class=\"num\">'+u2(r.ub)+'</td>'+\n      '<td class=\"num\">'+(r.avgP==null?'\\u2014':r.avgP.toFixed(0)+'%')+'</td></tr>';\n    const form=r.log.filter(l=>l.kind!=='vote').slice(0,6).reverse().map(l=>'<span class=\"seg '+l.r+'\"></span>').join('')||'<span class=\"seg\"></span>';\n    return '<tr data-p=\"'+esc(r.n)+'\" class=\"'+(sel===r.n?'sel':'')+'\">'+cell+\n      '<td class=\"num\">'+r.pw+'\\u2013'+r.pl+'</td><td class=\"num\">'+r.bw+'\\u2013'+r.bl+'</td>'+\n      '<td><span class=\"bars\">'+form+'</span></td>'+\n      '<td class=\"num\">'+(r.pct==null?'\\u2014':r.pct.toFixed(0)+'%')+'</td></tr>'}).join('')\n    :'<tr><td colspan=\"5\" style=\"color:var(--dim);font-size:13px\">Nothing graded yet. Enter final scores on a week to start the table.</td></tr>';\n\n  document.getElementById('drill').innerHTML=cur\n    ?'<h3>'+esc(cur.n)+'</h3>'+(cur.log.length?cur.log.filter(l=>risk?l.kind!=='slip':l.kind!=='vote').map(l=>'<div class=\"dl\"><span class=\"dw\">'+esc(wkLog(l.wk))+'</span>'+\n      '<span><div>'+l.txt+'</div><div class=\"dsub\">'+esc(l.sub)+'</div></span>'+\n      '<span class=\"res '+l.r+'\">'+(risk?u2(l.u):l.r==='w'?'won':l.r==='l'?'lost':'push')+'</span></div>').join('')\n      :'<div class=\"dsub\">No graded weeks yet for '+cur.n+'.</div>')\n    :'<h3>Player detail</h3><div class=\"dsub\">Tap a name once the table fills in.</div>';\n}\n\nfunction drawChart(pts,player,risk){\n  const el=document.getElementById('chart'),WD=340,H=128;\n  if(!pts.length){el.innerHTML='<text x=\"4\" y=\"70\" fill=\"#8D94A4\" font-size=\"11\" font-family=\"Archivo\">No graded weeks yet</text>';return}\n  const x=i=>pts.length===1?WD/2:8+i*(WD-16)/(pts.length-1);\n  let group,mine=null,y,base,baseLbl;\n  if(risk){\n    /* Both lines are the same measure: a running total of each week's average edge per entry. */\n    let run=0;group=pts.map(p=>run+=p.u);\n    let m=null;\n    if(player){const by={};player.log.forEach(l=>{if(l.kind==='slip')return;const b=by[l.wk]=by[l.wk]||{u:0,c:0};b.u+=l.u;b.c++});\n      let r2=0;m=pts.map(p=>{const b=by[p.n];return r2+=(b&&b.c?b.u/b.c:0)})}\n    mine=m;\n    const all=group.concat(m||[]).concat([0]);\n    let lo=Math.min.apply(null,all),hi=Math.max.apply(null,all);\n    if(hi-lo<1){hi+=.5;lo-=.5}\n    const pad=(hi-lo)*.12;lo-=pad;hi+=pad;\n    y=v=>H-((v-lo)/(hi-lo))*(H-16)-8;base=0;baseLbl='0';\n  }else{\n    /* Both lines are the same measure: the share of picks that have come in since week 1, as of each week.\n       (A voting slip has several picks per person, so count every one, not just the last.) */\n    let gw=0,gt=0;group=pts.map(p=>{gw+=p.w;gt+=p.t;return gt?gw/gt*100:null});\n    if(player){const by={};player.log.forEach(l=>{if(l.kind!=='pick'&&l.kind!=='slip')return;const b=by[l.wk]=by[l.wk]||{w:0,t:0};\n        if(l.r==='w'){b.w++;b.t++}else if(l.r==='l')b.t++});\n      let w=0,t=0;mine=pts.map(function(p){const b=by[p.n];if(b){w+=b.w;t+=b.t}return t?w/t*100:null})}\n    y=v=>H-(v/100)*(H-16)-8;base=50;baseLbl='50%';\n  }\n  const path=a=>{let d='',on=false;\n    a.forEach(function(v,i){if(v==null)return;d+=(on?'L':'M')+x(i).toFixed(1)+','+y(v).toFixed(1)+' ';on=true});\n    return d};\n  el.innerHTML='<line x1=\"0\" y1=\"'+y(base)+'\" x2=\"'+WD+'\" y2=\"'+y(base)+'\" stroke=\"rgba(232,228,217,.14)\" stroke-dasharray=\"3 4\"/>'+\n    '<text x=\"2\" y=\"'+(y(base)-5)+'\" fill=\"#8D94A4\" font-size=\"9\" font-family=\"Archivo\">'+baseLbl+'</text>'+\n    '<path d=\"'+path(group)+'\" fill=\"none\" stroke=\"#E8E4D9\" stroke-width=\"1.6\" stroke-linejoin=\"round\"/>'+\n    pts.map((p,i)=>group[i]==null?'':'<circle cx=\"'+x(i)+'\" cy=\"'+y(group[i])+'\" r=\"2.8\" fill=\"#E8E4D9\"/>'+\n      '<text x=\"'+x(i)+'\" y=\"'+(H+18)+'\" fill=\"#8D94A4\" font-size=\"9\" text-anchor=\"middle\" font-family=\"Archivo\">'+esc(wkChart(p.n))+'</text>').join('')+\n    (mine&&path(mine)?'<path d=\"'+path(mine)+'\" fill=\"none\" stroke=\"#DFA829\" stroke-width=\"2\" stroke-linejoin=\"round\"/>':'')+\n    /* A path of one point is a bare move-to, which SVG draws as nothing. The\n       group series only looked fine at one week because its markers are drawn\n       separately -- so the player series gets markers too. The dark rim keeps\n       gold readable on the weeks it lands on top of white. */\n    (mine?mine.map((v,i)=>v==null?'':'<circle cx=\"'+x(i)+'\" cy=\"'+y(v)+\n      '\" r=\"3.1\" fill=\"#DFA829\" stroke=\"#212734\" stroke-width=\"1\"/>').join(''):'');\n}\n\ndocument.getElementById('board').addEventListener('click',function(e){\n  const b=e.target.closest('button.pick');\n  if(b&&!b.disabled&&me){(votingWk(S.week)?sheetVote:sheetGame)(b.dataset.g,b.dataset.s,b.dataset.t);return}\n  if(e.target.id==='buildBtn')buildSlate();\n});\ndocument.getElementById('board').addEventListener('change',function(e){\n  const i=e.target.closest('input.edit');\n  if(i){const v=parseFloat(i.value);if(!isNaN(v))\n    push(function(){const w=W();w.lines[i.dataset.g]=Object.assign({},w.lines[i.dataset.g]||{});\n      w.lines[i.dataset.g][i.dataset.f]=v;w.lines[i.dataset.g].src='manual'});return}\n  const r=e.target.closest('input[data-r]');\n  if(r){const raw=r.value.trim(),v=raw===''?null:parseInt(raw,10);\n    push(function(){const w=W();w.res[r.dataset.r]=Object.assign({},w.res[r.dataset.r]||{});\n      w.res[r.dataset.r][r.dataset.side]=(v==null||isNaN(v))?null:v})}\n});\n\n/* One token, one sheet. The SMS link is a real <a> the person taps themselves,\n   because iOS blocks an sms: navigation fired after an await rather than\n   directly from a gesture -- which is what the old inline button did. */\n/* A blackout kills a SELECTION -- a specific game, side and bet type. The\n   record already stored all three; what was missing is that the dead selection\n   has to stay on the board, unavailable to everyone, showing who killed it.\n   The person who lost it is additionally barred from the whole game, so they\n   can't sidestep to the other bet type on the same matchup. */\n/* A blackout that killed another player's pick is final: you cannot reverse a\n   move that cost someone their leg. One on a selection nobody had taken, or on\n   your own leg, hurts no one and can still be taken back until the week locks. */\nfunction boFinal(r){return !!r&&!!r.on&&r.on!==r.by}\nfunction boOn(w,gid,side,type){\n  return (w.bo||[]).filter(b=>b.g===gid&&b.s===side&&b.t===type)[0]||null;\n}\nfunction renderBoBar(w,ent,LK){\n  const el=document.getElementById('boBar');\n  el.classList.toggle('hide',noBO(S.week));\n  if(!me||noBO(S.week)){el.innerHTML='';return}\n  const spent=(w.bo||[]).filter(b=>b.by===me)[0];\n  const lostMine=(w.bo||[]).filter(b=>b.on===me).length;\n  if(spent){\n    const done=!!grade(spent);\n    el.innerHTML='<div class=\"tok spent\"><span class=\"tk\">\\u2715</span><span class=\"tt\">You blacked out '+\n      label(spent)+'<small>'+(spent.on?(spent.on===me?'It was your own leg. ':'Was '+spent.on+\"'s leg. \")+\n        (w.picks[spent.on]?'Re-picked since.':'They still owe a new pick.')+(boFinal(spent)?' It is final.':''):'Nobody had taken it.')+\n      '</small></span>'+(LK||done||boFinal(spent)?'':'<button class=\"lnk\" id=\"boUndo\">Take it back</button>')+'</div>';\n    return;\n  }\n  if(LK){el.innerHTML='<div class=\"tok spent\"><span class=\"tk\">\\u2715</span><span class=\"tt\">Blackout unused'+\n    '<small>Week is locked, so it expires here</small></span></div>';return}\n  el.innerHTML='<div class=\"tok live\"><span class=\"tk\">\\u2715</span><span class=\"tt\">Your blackout for '+wkWord(S.week)+\n    ' is unspent<small>Tap any selection on the slate to kill it, taken or not'+\n    (lostMine?'. Yours has been killed '+lostMine+'x.':'.')+'</small></span></div>';\n}\n/* Identity is the name someone types, so two real Mikes collide on one pick\n   slot. The join gate below guards against that; these let you clean up when\n   it has already happened, or when someone typo'd, or someone leaves. */\nlet memberRoles={};\nasync function loadMembers(){\n  try{\n    const r=await fetch('/api/auth/members',{cache:'no-store'});\n    if(!r.ok)return;\n    const j=await r.json();\n    memberRoles={}; (j.members||[]).forEach(function(m){memberRoles[m.name]=m.role});\n  }catch(e){}\n}\nfunction pickLine(w,n){\n  const p=w.picks[n];\n  if(votingWk(S.week)){const k=Object.keys((w.votes||{})[n]||{}).length;return k?'Has voted on '+k+' game'+(k===1?'':'s'):'No votes yet'}\n  if(p)return 'Has '+label(p)+' at '+sgn(p.pr);\n  return (w.bo||[]).some(b=>b.on===n)?'Blacked out, owes a new pick':'No pick yet';\n}\nasync function sheetPlayers(){\n  await loadMembers();\n  const w=W();\n  /* Union of the roster and the account list, so somebody who signed up but\n     whose roster write failed still shows up and can be managed. */\n  const names=[...new Set(S.roster.map(r=>r&&r.n).filter(Boolean).concat(Object.keys(memberRoles)))];\n  openSheet('<p class=\"note\">Tap someone to rename them, clear their pick, or take them off entirely. Useful when two people end up under the same name.</p>'+\n    (names.length?names.map(function(n){\n      const bo=(w.bo||[]).filter(b=>b.by===n).length;\n      const role=memberRoles[n]==='mod'?' \\u00b7 moderator':'';\n      const ghost=S.roster.some(r=>r&&r.n===n)?'':' \\u00b7 not on the roster yet';\n      return '<button class=\"opt2 ok\" data-player=\"'+n.replace(/\"/g,'&quot;')+'\">'+\n        '<span class=\"o1\">'+n+(n===me?' (you)':'')+'</span>'+\n        '<span class=\"o2\">'+pickLine(w,n)+(bo?' \\u00b7 blackout spent':'')+role+ghost+'</span></button>'}).join('')\n      :'<p class=\"note\">Nobody has joined yet.</p>')+\n    '<button class=\"ghost\" data-cancel=\"1\">Close</button>','Players');\n}\nfunction sheetPlayer(n){\n  const w=W(),weeks=Object.keys(S.weeks).filter(k=>(S.weeks[k].picks&&S.weeks[k].picks[n])||(S.weeks[k].votes&&S.weeks[k].votes[n])).length;\n  const kills=Object.keys(S.weeks).reduce((a,k)=>a+((S.weeks[k].bo||[]).filter(b=>b.by===n).length),0);\n  openSheet('<p class=\"note\">'+pickLine(w,n)+'. '+weeks+' pick'+(weeks===1?'':'s')+\n      ' and '+kills+' blackout'+(kills===1?'':'s')+' on record across the season.</p>'+\n    '<label class=\"fld\"><span>Name</span><input id=\"renameIn\" value=\"'+n.replace(/\"/g,'&quot;')+'\" maxlength=\"14\"></label>'+\n    '<button class=\"opt2 ok\" data-rename=\"'+n.replace(/\"/g,'&quot;')+'\">'+\n      '<span class=\"o1\">Save name</span><span class=\"o2\">Renames them everywhere, all weeks</span></button>'+\n    ((w.picks[n]||(w.votes&&w.votes[n]))?'<button class=\"opt2 bad\" data-clearpick=\"'+n.replace(/\"/g,'&quot;')+'\">'+\n      '<span class=\"o1\">Clear this week\\u2019s '+(w.votes&&w.votes[n]?'votes':'pick')+'</span><span class=\"o2\">Frees the game, they stay in the league</span></button>':'')+\n    '<button class=\"opt2 bad\" data-removeask=\"'+n.replace(/\"/g,'&quot;')+'\">'+\n      '<span class=\"o1\">Remove '+n+'</span><span class=\"o2\">Off the roster, all picks and blackouts undone</span></button>'+\n    (memberRoles[n]?'<button class=\"opt2 ok\" data-promote=\"'+n.replace(/\"/g,'&quot;')+'|'+\n      (memberRoles[n]==='mod'?'member':'mod')+'\"><span class=\"o1\">'+\n      (memberRoles[n]==='mod'?'Demote to member':'Make moderator')+'</span>'+\n      '<span class=\"o2\">'+(memberRoles[n]==='mod'\n        ? 'They keep their picks, they lose the admin tools'\n        : 'Lets them remove players, enter scores and lock weeks')+'</span></button>':'')+\n    '<label class=\"fld\"><span>Set a new password for them</span>'+\n      '<input id=\"newPw\" type=\"text\" placeholder=\"at least 6 characters\"></label>'+\n    '<button class=\"opt2 bad\" data-resetpw=\"'+n.replace(/\"/g,'&quot;')+'\">'+\n      '<span class=\"o1\">Reset password</span><span class=\"o2\">Signs them out everywhere</span></button>'+\n    '<button class=\"ghost\" data-players=\"1\">Back</button>',n);\n}\nfunction sheetRemove(n){\n  openSheet('<div class=\"warn\">Removing <b>'+n+'</b> deletes every pick they have made, in every week, and undoes any selection they blacked out so it goes live again. Their season record disappears. This cannot be undone.</div>'+\n    '<button class=\"big\" data-remove=\"'+n.replace(/\"/g,'&quot;')+'\">Remove '+n+' for good</button>'+\n    '<button class=\"ghost\" data-players=\"1\">Keep them</button>','Remove '+n+'?');\n}\nfunction renamePlayer(from,to){\n  S.roster.forEach(function(r){if(r.n===from)r.n=to});\n  Object.keys(S.weeks).forEach(function(k){\n    const w=S.weeks[k];\n    if(w.picks&&w.picks[from]){w.picks[to]=w.picks[from];delete w.picks[from]}\n    if(w.votes&&w.votes[from]){w.votes[to]=Object.assign({},w.votes[to]||{},w.votes[from]);delete w.votes[from]}\n    (w.bo||[]).forEach(function(b){if(b.by===from)b.by=to;if(b.on===from)b.on=to});\n  });\n}\nfunction removePlayer(n){\n  S.roster=S.roster.filter(r=>r.n!==n);\n  Object.keys(S.weeks).forEach(function(k){\n    const w=S.weeks[k];\n    if(w.picks)delete w.picks[n];\n    if(w.votes)delete w.votes[n];\n    /* Their own blackouts leave with them, so those selections go live again.\n       Blackouts aimed at them stand -- that was somebody else's move -- but the\n       victim reference is dropped so nothing still waits on a ghost. */\n    w.bo=(w.bo||[]).filter(b=>b.by!==n);\n    w.bo.forEach(function(b){if(b.on===n)b.on=null});\n  });\n}\nfunction openSheet(html,title){\n  document.getElementById('shTitle').textContent=title||'Use your blackout';\n  document.getElementById('shBody').innerHTML=html;\n  document.getElementById('sheet').classList.remove('hide');\n}\nfunction closeSheet(){document.getElementById('sheet').classList.add('hide')}\n/* Tapping any selection on the slate opens this: take it, or black it out.\n   Both options always show -- a greyed one states why -- so the rules are\n   learnable from the board rather than hidden behind a disabled button. */\nfunction sheetVote(gid,side,type){\n  const w=W(),g=G(gid);if(!g)return;\n  const t=side==='a'?g.a:g.h,l=ln(g),sp=side==='a'?l.as:l.hs,pr=price(g,side,type);\n  const head=type==='ml'?t[1]+' to win':t[1]+' '+spr(sp);\n  const vt=(tally(S.week)[gid])||{cands:[],total:0};\n  const mine=((w.votes||{})[me]||{})[gid];\n  const same=!!mine&&mine.s===side&&mine.t===type;\n  let P;\n  if(!hasMarket(g,type))P={on:0,l:'Vote for this',s:'No '+(type==='ml'?'money line':'spread')+' for this game yet \\u2014 tap Refresh'};\n  else if(isLocked())P={on:0,l:'Vote for this',s:'Voting is closed for '+wkWord(S.week)};\n  else if(!gameOpen(g))P={on:0,l:'Vote for this',s:'This game has already come around, voting is over'};\n  else if(same)P={on:1,l:'Take back my vote',s:'Leaves you with no vote on this game',a:'data-clearvote=\"'+gid+'\"'};\n  else P={on:1,l:'Vote for this',s:mine?'Moves your vote from '+esc(label(Object.assign({g:gid},mine)))\n      :'One vote per game, you can change it until it closes',a:'data-vote=\"'+gid+'|'+side+'|'+type+'\"'};\n  const lines=vt.cands.map(c=>'<div class=\"dl\"><span class=\"dw\">'+c.names.length+'</span><span><div>'+\n      esc(label(Object.assign({g:gid},c.p)))+'</div><div class=\"dsub\">'+esc(c.names.join(', '))+'</div></span></div>').join('');\n  openSheet('<p class=\"note\">'+esc(g.a[1])+' at '+esc(g.h[1])+' \\u00b7 '+esc(g.time)+'. The most-voted selection goes on the slip.</p>'+\n    (lines||'<p class=\"note\">No votes on this game yet.</p>')+\n    '<button class=\"opt2 ok\" '+(P.on?(P.a||''):'disabled')+'><span class=\"o1\">'+P.l+'</span><span class=\"o2\">'+P.s+'</span></button>'+\n    '<button class=\"ghost\" data-cancel=\"1\">Close</button>',head+'  '+sgn(pr));\n}\nfunction sheetGame(gid,side,type){\n  const w=W(),g=G(gid);if(!g)return;\n  const t=side==='a'?g.a:g.h,l=ln(g),sp=side==='a'?l.as:l.hs,pr=price(g,side,type);\n  const head=type==='ml'?t[1]+' to win':t[1]+' '+spr(sp);\n  /* own  = who holds this GAME (game exclusivity)\n     exact = who holds THIS SELECTION (what a blackout actually kills) */\n  let own=null,exact=null;\n  Object.keys(w.picks).forEach(function(n){\n    const pk=w.picks[n];\n    if(pk.g===gid)own=n;\n    if(pk.g===gid&&pk.s===side&&pk.t===type)exact=n;\n  });\n  const killed=boOn(w,gid,side,type);\n  const spent=(w.bo||[]).some(b=>b.by===me);\n  const rz=(w.res||{})[gid],final=!!(rz&&rz.a!=null&&rz.h!=null);\n  const shut=!gameOpen(g);          // this game's day has arrived, whatever the week deadline says\n\n  const weekShut=isLocked();\n\n  const noline=!hasMarket(g,type);\n\n  let P;\n  if(noline)P={on:0,l:'Take this pick',s:'No '+(type==='ml'?'money line':'spread')+' for this game yet \\u2014 tap Refresh'};\n  else if(weekShut)P={on:0,l:'Take this pick',s:'Picks are locked for '+wkWord(S.week)};\n  else if(killed)P={on:0,l:'Take this pick',s:'Blacked out by '+killed.by+', dead for the week'};\n  else if(shut)P={on:0,l:'Take this pick',s:'This game has already come around, it is off the board'};\n  else if(exact===me)P={on:1,l:'Drop this pick',s:'Frees the game up for everyone',a:'data-clear=\"1\"'};\n  else if(own&&own!==me)P={on:0,l:'Take this pick',s:own+' already has this game'};\n  else P={on:1,l:'Take this pick',s:own===me?'Replaces your current leg':'Becomes your leg on the slip',\n          a:'data-pick=\"'+gid+'|'+side+'|'+type+'\"'};\n\n  /* Blacking out is a move against the board, not against a player: any live\n     selection can be killed whether or not anyone has taken it. Only the exact\n     selection dies, so the wording must key off `exact`, never `own`. */\n  let B;\n  /* A blackout you spent can be taken back from here, the same way a pick is\n     dropped -- until the week locks or the game is graded, exactly as the\n     button above the board allows. It is offered before every other state so a\n     missing line cannot hide it. */\n  if(killed&&killed.by===me&&!weekShut&&!grade(killed)&&!boFinal(killed)){\n    const bk=!!killed.on&&!w.picks[killed.on]&&!Object.keys(w.picks).some(n=>w.picks[n].g===killed.g);\n    B={on:1,ok:1,l:'Take back my blackout',\n      s:(bk?(killed.on===me?'Your':killed.on+\"'s\")+' pick comes back as it was'\n          :killed.on?'Goes live again; '+killed.on+' has moved on, their pick stays'\n                    :'Goes live again, anyone can take it')+'. Your blackout is yours to spend again',\n      a:'data-unbo=\"'+gid+'|'+side+'|'+type+'\"'};\n  }\n  else if(killed&&killed.by===me&&boFinal(killed))B={on:0,l:'Black out',s:'Final: your blackout killed '+killed.on+\"'s pick, and that cannot be taken back\"};\n  else if(noline)B={on:0,l:'Black out',s:'No '+(type==='ml'?'money line':'spread')+' for this game yet'};\n  else if(weekShut)B={on:0,l:'Black out',s:'Picks are locked for '+wkWord(S.week)};\n  else if(killed)B={on:0,l:'Black out',s:killed.by===me?'Your blackout is locked in, it can no longer be taken back':'Already dead, killed by '+killed.by};\n  else if(final)B={on:0,l:'Black out',s:'This game is already final'};\n  else if(shut)B={on:0,l:'Black out',s:'Too late, this game has already come around'};\n  else if(spent)B={on:0,l:'Black out',s:'You have already spent your blackout this week'};\n  else B={on:1,l:'Black out this pick',\n          s:exact?'Kills it and voids '+(exact===me?'your own leg, you pick again':exact+\"'s leg, they pick again\")\n                 :'Kills it so nobody can take it',\n          a:'data-bo2=\"'+gid+'|'+side+'|'+type+'\"'};\n\n  const btn=(o,kind)=>'<button class=\"opt2 '+kind+'\" '+(o.on?(o.a||''):'disabled')+'>'+\n    '<span class=\"o1\">'+o.l+'</span><span class=\"o2\">'+o.s+'</span></button>';\n  const whose=!killed?'':killed.on===me?', it was your pick'\n    :killed.on?', it was '+killed.on+\"'s pick\":', before anyone had taken it';\n  const note=killed\n    ? '<div class=\"warn\">'+killed.by+' blacked this out'+whose+\n      '. Nobody can take it for the rest of '+wkWord(S.week)+'.</div>'\n    : '<p class=\"note\">'+g.a[1]+' at '+g.h[1]+' \\u00b7 '+g.time+'</p>';\n  openSheet(note+btn(P,'ok')+btn(B,B.ok?'ok':'bad')+'<button class=\"ghost\" data-cancel=\"1\">Close</button>',\n    head+'  '+sgn(pr));\n}\nfunction sheetConfirm(gid,side,type){\n  const w=W(),g=G(gid);if(!g)return;\n  const l=ln(g),t=side==='a'?g.a:g.h,sp=side==='a'?l.as:l.hs,pr=price(g,side,type);\n  const what=type==='ml'?t[1]+' to win':t[1]+' '+spr(sp);\n  let own=null;Object.keys(w.picks).forEach(function(n){\n    const pk=w.picks[n];if(pk.g===gid&&pk.s===side&&pk.t===type)own=n});\n  openSheet('<div class=\"warn\">Killing <b>'+what+'</b> at '+sgn(pr)+' for the rest of '+wkWord(S.week)+'. '+\n    (own?'It is '+(own===me?'your own':own+\"'s\")+' leg, so '+(own===me?'you':own)+' will have to pick again.'\n       :'Nobody has taken it, so this just removes it from the board.')+\n    (own&&own!==me?' <b>This is final: once it kills '+own+\"'s pick you cannot take it back.</b>\":'')+\n    '</div><button class=\"big\" data-go=\"'+gid+'|'+side+'|'+type+'\">Black it out</button>'+\n    '<button class=\"ghost\" data-cancel=\"1\">Never mind</button>','Confirm blackout');\n}\nfunction sheetSent(victim,txt){\n  if(!victim)return openSheet('<p class=\"note\">Killed. It stays struck through on the board all week and nobody can take it.</p>'+\n    '<button class=\"ghost\" data-cancel=\"1\">Done</button>','Blacked out');\n  const rec=S.roster.filter(r=>r.n===victim)[0],num=rec&&rec.p;\n  const msg=me+' just blacked out your '+txt+' on the '+wkWord(S.week)+\" slip. You're up again, pick something else.\";\n  openSheet('<p class=\"note\">Killed. The selection stays dead all week.</p>'+\n    (victim===me?'<div class=\"warn\">That was your own leg, so pick again below.</div>'\n     :num?'<a class=\"big\" href=\"sms:'+num.replace(/[^\\d+]/g,'')+'?&body='+encodeURIComponent(msg)+'\">Text '+victim+'</a>'\n       :'<div class=\"warn\">No number saved for '+victim+', so tell them yourself.</div>')+\n    '<button class=\"ghost\" data-cancel=\"1\">Done</button>','Blacked out');\n}\n\ndocument.getElementById('boBar').addEventListener('click',function(e){\n  if(!e.target.closest('#boUndo'))return;\n  const w=W();let i=-1;(w.bo||[]).forEach(function(b,k){if(b.by===me&&i<0)i=k});\n  if(i<0)return;\n  const rec=w.bo[i];\n  if(boFinal(rec))return status('your blackout killed '+rec.on+\"'s pick, so it is final\");\n  const clash=Object.keys(w.picks).some(n=>n!==rec.on&&w.picks[n].g===rec.g);\n  const back=!!rec.on&&!w.picks[rec.on]&&!clash;\n  openSheet('<div class=\"warn\">'+(back?(rec.on===me?'Your':rec.on+\"'s\")+' original pick comes back exactly as it was.'\n    :rec.on?'The selection goes live again, but '+rec.on+' has already moved on, so their current pick stays put.'\n           :'The selection goes live again and anyone can take it.')+\n    ' Your blackout is yours to spend again.</div>'+\n    '<button class=\"big\" data-undo=\"'+i+'\">Take it back</button>'+\n    '<button class=\"ghost\" data-cancel=\"1\">Leave it</button>','Undo blackout');\n});\n\ndocument.getElementById('sheet').addEventListener('click',async function(e){\n  if(e.target.id==='sheet'||e.target.closest('[data-cancel]')||e.target.closest('#shClose'))return closeSheet();\n  const vote=e.target.closest('[data-vote]');\n  if(vote){\n    const q=vote.dataset.vote.split('|'),gid=q[0],sd=q[1],ty=q[2];\n    let refused=null;\n    await push(function(){\n      const w=W(),gm=G(gid);\n      if(!gm){refused='that game is no longer on the board';return}\n      if(!votingWk(S.week)){refused='this slip is not taking votes';return}\n      if(isLocked()){refused='voting closed for '+wkWord(S.week)+' while you were deciding';return}\n      if(!hasMarket(gm,ty)){refused='no '+(ty==='ml'?'money line':'spread')+' for that game, tap Refresh';return}\n      if(!gameOpen(gm)){refused='that game has already come around';return}\n      const l=ln(gm);\n      if(!w.votes||typeof w.votes!=='object')w.votes={};\n      if(!w.votes[me])w.votes[me]={};\n      w.votes[me][gid]={s:sd,t:ty,sp:sd==='a'?l.as:l.hs,\n        pr:ty==='ml'?(sd==='a'?l.am:l.hm):(sd==='a'?l.ao:l.ho),\n        op:ty==='ml'?(sd==='a'?l.hm:l.am):(sd==='a'?l.ho:l.ao),at:Date.now()};\n    });\n    if(refused)status(refused);\n    return closeSheet();\n  }\n  const unvote=e.target.closest('[data-clearvote]');\n  if(unvote){\n    const gid=unvote.dataset.clearvote;let no=null;\n    await push(function(){\n      const w=W(),gm=G(gid);\n      if(isLocked()){no='voting closed for '+wkWord(S.week);return}\n      if(gm&&!gameOpen(gm)){no='that game has already come around';return}\n      if(w.votes&&w.votes[me]){delete w.votes[me][gid];if(!Object.keys(w.votes[me]).length)delete w.votes[me]}\n    });\n    if(no)status(no);\n    return closeSheet();\n  }\n  const take=e.target.closest('[data-pick]');\n  if(take){\n    const q=take.dataset.pick.split('|'),gid=q[0],sd=q[1],ty=q[2];\n    /* These guard the gap between opening the sheet and tapping: the deadline\n       can pass, a line can vanish, somebody can take the game. They used to\n       return silently, so the sheet simply closed and nothing happened with no\n       explanation -- indistinguishable from the app being broken. */\n    let refused=null;\n    await push(function(){\n      const w=W(),gm=G(gid);\n      if(!gm){refused='that game is no longer on the board';return}\n      if(isLocked()){refused='picks locked for '+wkWord(S.week)+' while you were deciding';return}\n      if(!hasMarket(gm,ty)){refused='no '+(ty==='ml'?'money line':'spread')+' for that game, tap Refresh';return}\n      const dead=boOn(w,gid,sd,ty);\n      if(dead){refused=(dead.by||'someone')+' blacked that out just now';return}\n      if(!gameOpen(gm)){refused='that game has already come around';return}\n      const taken=Object.keys(w.picks).filter(n=>n!==me&&w.picks[n].g===gid)[0];\n      if(taken){refused=taken+' took that game just now';return}\n      const l=ln(gm);\n      w.picks[me]={g:gid,s:sd,t:ty,sp:sd==='a'?l.as:l.hs,\n        pr:ty==='ml'?(sd==='a'?l.am:l.hm):(sd==='a'?l.ao:l.ho),\n        op:ty==='ml'?(sd==='a'?l.hm:l.am):(sd==='a'?l.ho:l.ao),at:Date.now()};\n    });\n    if(refused)status(refused);\n    return closeSheet();\n  }\n  if(e.target.closest('[data-clear]')){\n    let no=null;\n    await push(function(){\n      if(isLocked()){no='picks locked for '+wkWord(S.week);return}\n      delete W().picks[me];\n    });\n    if(no)status(no);\n    return closeSheet();\n  }\n  if(e.target.closest('[data-setweekname]')){\n    const box=document.getElementById('wkName');\n    const v=(box&&box.value||'').trim();\n    await push(function(){ if(v)W().label=v; else delete W().label });\n    return closeSheet();\n  }\n  if(e.target.closest('[data-players]'))return sheetPlayers();\n  const pl=e.target.closest('[data-player]');\n  if(pl)return sheetPlayer(pl.dataset.player);\n  const ra=e.target.closest('[data-removeask]');\n  if(ra)return sheetRemove(ra.dataset.removeask);\n  const rn=e.target.closest('[data-rename]');\n  if(rn){\n    const from=rn.dataset.rename;\n    const box=document.getElementById('renameIn');\n    let to=(box&&box.value||'').trim();\n    if(!to)return;\n    to=to.charAt(0).toUpperCase()+to.slice(1);\n    if(to===from)return sheetPlayers();\n    if(S.roster.some(r=>r.n===to))\n      return openSheet('<div class=\"warn\">Somebody is already called <b>'+to+\n        '</b>. Pick a name that is not taken, or remove the duplicate first.</div>'+\n        '<button class=\"ghost\" data-player=\"'+from.replace(/\"/g,'&quot;')+'\">Back</button>','Name taken');\n    identityBusy=true;\n    try{\n      if(me===from){me=to;await sset('me',me,false)}\n      await push(function(){renamePlayer(from,to)});\n    } finally { identityBusy=false; }\n    return sheetPlayers();\n  }\n  const cp=e.target.closest('[data-clearpick]');\n  if(cp){const n=cp.dataset.clearpick;await push(function(){delete W().picks[n];if(W().votes)delete W().votes[n]});return sheetPlayers()}\n  const rm=e.target.closest('[data-remove]');\n  if(rm){\n    const n=rm.dataset.remove;\n    identityBusy=true;\n    try{\n      await push(function(){removePlayer(n)});\n      /* Also delete the account, otherwise they sign back in and reappear. */\n      const res=await authPost('admin',{action:'delete',name:n});\n      if(!res.ok&&res.status!==404)\n        return openSheet('<div class=\"warn\">Their picks were cleared, but the account could not be deleted: '+\n          (res.body.error||res.status)+'</div><button class=\"ghost\" data-players=\"1\">Back</button>','Partly done');\n      if(me===n)await signOut();\n    } finally { identityBusy=false; }\n    return sheetPlayers();\n  }\n  const rs=e.target.closest('[data-resetpw]');\n  if(rs){\n    const n=rs.dataset.resetpw;\n    const box=document.getElementById('newPw');\n    const pw=(box&&box.value||'').trim();\n    if(pw.length<6)return openSheet('<div class=\"warn\">Give them a password of at least 6 characters.</div>'+\n      '<button class=\"ghost\" data-player=\"'+n.replace(/\"/g,'&quot;')+'\">Back</button>','Too short');\n    const salt=newSalt();\n    const res=await authPost('admin',{action:'password',name:n,salt:salt,dk:await deriveKey(pw,salt)});\n    return openSheet('<div class=\"warn\">'+(res.ok\n      ? n+' can now sign in with that password. They have been signed out everywhere.'\n      : (res.body.error||'That did not work'))+'</div>'+\n      '<button class=\"ghost\" data-players=\"1\">Back</button>',res.ok?'Password set':'Not allowed');\n  }\n  const pr=e.target.closest('[data-promote]');\n  if(pr){\n    const q=pr.dataset.promote.split('|');\n    const res=await authPost('admin',{action:'role',name:q[0],role:q[1]});\n    if(!res.ok)return openSheet('<div class=\"warn\">'+(res.body.error||'Could not change that')+\n      '</div><button class=\"ghost\" data-players=\"1\">Back</button>','Not allowed');\n    await loadMembers();\n    return sheetPlayer(q[0]);\n  }\n  const v=e.target.closest('[data-bo2]');\n  if(v){const q=v.dataset.bo2.split('|');return sheetConfirm(q[0],q[1],q[2])}\n  const go=e.target.closest('[data-go]');\n  if(go){\n    const q=go.dataset.go.split('|'),gid=q[0],sd=q[1],ty=q[2];\n    let victim=null,txt='';\n    await push(function(){const w=W(),gm=G(gid);if(!gm)return;\n      if(isLocked())return;                               // deadline passed while you decided\n      if(noBO(S.week))return;                             // this slip has no blackouts\n      if(!hasMarket(gm,ty))return;                        // that market has no price\n      if(boOn(w,gid,sd,ty))return;                        // someone beat us to it\n      if(!gameOpen(gm))return;                            // its day arrived while you decided\n      if((w.bo||[]).some(b=>b.by===me))return;            // already spent this week\n      const l=ln(gm);\n      Object.keys(w.picks).forEach(function(n){\n        const pk=w.picks[n];\n        if(pk.g===gid&&pk.s===sd&&pk.t===ty)victim=n;     // only the exact selection dies\n      });\n      if(victim)txt=label(w.picks[victim]);\n      /* Priced at the moment of the blackout -- it is its own bet, and there may\n         be no pick to inherit a price from. */\n      w.bo.push({by:me,on:victim,g:gid,s:sd,t:ty,sp:sd==='a'?l.as:l.hs,\n        pr:price(gm,sd,ty),op:price(gm,sd==='a'?'h':'a',ty),at:Date.now()});\n      if(victim)delete w.picks[victim];\n    });\n    return sheetSent(victim,txt);\n  }\n  const ub=e.target.closest('[data-unbo]');\n  if(ub){\n    const k=ub.dataset.unbo.split('|');\n    let refused='';\n    await push(function(){\n      const w=W(),i=(w.bo||[]).findIndex(b=>b.by===me&&b.g===k[0]&&b.s===k[1]&&b.t===k[2]);\n      if(i<0){refused='that blackout is already gone';return}\n      const r=w.bo[i];\n      if(isLocked()){refused='the week is locked, a blackout can no longer be taken back';return}\n      if(grade(r)){refused='that game is already final, so the blackout stands';return}\n      if(boFinal(r)){refused='your blackout killed '+r.on+\"'s pick, so it is final\";return}\n      w.bo.splice(i,1);\n      if(r.on&&!w.picks[r.on]&&!Object.keys(w.picks).some(n=>w.picks[n].g===r.g))\n        w.picks[r.on]={g:r.g,s:r.s,t:r.t,sp:r.sp,pr:r.pr,op:r.op,at:r.at}});\n    if(refused)status(refused);\n    return closeSheet();\n  }\n  const un=e.target.closest('[data-undo]');\n  if(un){\n    const i=+un.dataset.undo;\n    await push(function(){const w=W(),r=(w.bo||[])[i];if(!r||r.by!==me)return;\n      if(boFinal(r))return;\n      w.bo.splice(i,1);\n      if(r.on&&!w.picks[r.on]&&!Object.keys(w.picks).some(n=>w.picks[n].g===r.g))\n        w.picks[r.on]={g:r.g,s:r.s,t:r.t,sp:r.sp,pr:r.pr,op:r.op,at:r.at}});\n    return closeSheet();\n  }\n});\n\ndocument.getElementById('stake').addEventListener('change',function(e){\n  push(function(){W().stake=Math.max(0,Number(e.target.value)||0)})});\nfunction on(id,fn){document.getElementById(id).addEventListener('click',fn)}\non('editBtn',function(){edit=!edit;if(edit)resMode=false;sync()});\non('resBtn',function(){resMode=!resMode;if(resMode)edit=false;sync()});\nfunction sync(){\n  const a=document.getElementById('editBtn'),b=document.getElementById('resBtn');\n  a.setAttribute('aria-pressed',edit);a.textContent=edit?'Done editing':'Edit lines';\n  b.setAttribute('aria-pressed',resMode);b.textContent=resMode?'Done scoring':'Fix a score';\n  render();\n}\non('lockBtn',function(){push(function(){W().locked=!W().locked})});\non('playersBtn',function(){sheetPlayers()});\non('diagBtn',function(){\n  const w=W(),gs=games();\n  const row=(k,label)=>{const f=FEED[k];\n    return '<div class=\"dl\"><span class=\"dw\">'+(f?(f.ok?'\\u2713':'\\u2715'):'\\u2014')+'</span>'+\n      '<span><div>'+label+'</div><div class=\"dsub\">'+(f?f.msg:'not called yet')+'</div></span>'+\n      '<span class=\"res '+(f?(f.ok?'w':'l'):'p')+'\">'+\n      (f?new Date(f.at).toLocaleTimeString():'')+'</span></div>'};\n  const priced=gs.filter(g=>isPriced(g)).length;\n  openSheet('<p class=\"note\">Week '+S.week+' \\u00b7 '+gs.length+' games \\u00b7 '+\n      priced+' priced \\u00b7 '+(gs.length-priced)+' waiting on a line.</p>'+\n    row('schedule','Schedule (ESPN)')+row('polymarket','Money lines (Polymarket)')+\n    row('espn','Spreads and fallback money lines (ESPN)')+row('scores','Final scores (ESPN)')+\n    '<p class=\"note\">'+(gs.length?gs.map(g=>g.a[0]+'/'+g.h[0]+' '+\n      (isPriced(g)?lineSrc(g):'no line')).join(' \\u00b7 '):'no games loaded')+'</p>'+\n    '<a class=\"big\" href=\"/api/diag\" target=\"_blank\">Probe the feeds now</a>'+\n    '<button class=\"ghost\" data-cancel=\"1\">Close</button>','Diagnostics');\n});\non('exportBtn',function(){\n  openSheet('<p class=\"note\">Downloads the whole season as a file: every week, pick, blackout and score, plus who has an account. Passwords are never included. Redeploying does not touch your data, so this is belt and braces.</p>'+\n    '<a class=\"big\" href=\"/api/export\" download=\"parlay-backup.json\">Download backup</a>'+\n    '<button class=\"ghost\" data-cancel=\"1\">Close</button>','Back up the season');\n});\non('nameWkBtn',function(){\n  openSheet('<p class=\"note\">Give this week a name instead of a number. A slip split off from a week (like Thanksgiving) keeps its name and locks itself the night before, separately from the Sunday slate.</p>'+\n    '<label class=\"fld\"><span>Name</span><input id=\"wkName\" maxlength=\"24\" placeholder=\"Week '+S.week+'\" value=\"'+\n      esc(W().label||'')+'\"></label>'+\n    '<button class=\"opt2 ok\" data-setweekname=\"1\"><span class=\"o1\">Save</span>'+\n      '<span class=\"o2\">Leave it empty to go back to Week '+S.week+'</span></button>'+\n    '<button class=\"ghost\" data-cancel=\"1\">Close</button>','Name this week');\n});\ndocument.getElementById('whoami').addEventListener('click',function(e){\n  if(e.target.closest('#signOut'))signOut()});\n/* Changing week has to fetch that week's schedule. Without this the slate only\n   ever loaded for whichever week the app happened to boot on, so every other\n   week sat empty forever. Tried at most once a minute per week so flicking\n   back and forth does not hammer the feed. */\nconst slateTried={};\nasync function ensureWeek(n){\n  if(games(n).length)return;\n  if(W(n).auto===false)return;                 // built by hand, leave it alone\n  if(slateTried[n]&&Date.now()-slateTried[n]<6e4)return;\n  slateTried[n]=Date.now();\n  status('loading the week '+n+' schedule');\n  try{\n    const r=await syncSlate(n);\n    render();\n    if(r&&r.built){ await poly() }\n    else if(r&&r.none){ status('no games listed for week '+n+' yet') }\n  }catch(e){\n    slateTried[n]=0;                            // a failure should be retryable\n    status('could not load week '+n+' \\u2014 '+(e.message||'failed'));\n  }\n}\non('prev',function(){const n=stepWeek(S.week,-1);if(n!==S.week){weekChosen=true;S.week=n;render();ensureWeek(S.week)}});\nconst MAXWK=22;\non('next',function(){const n=stepWeek(S.week,1);if(n!==S.week){weekChosen=true;S.week=n;render();ensureWeek(S.week)}});\non('mStraight',function(){mode='straight';render()});\non('mRisk',function(){mode='risk';render()});\non('tabWeek',function(){setView('week')});\non('tabSeason',function(){setView('season')});\non('tabSide',function(){setView('side')});\nfunction setView(v){view=v;\n  document.getElementById('tabWeek').setAttribute('aria-selected',v==='week');\n  document.getElementById('tabSeason').setAttribute('aria-selected',v==='season');\n  document.getElementById('tabSide').setAttribute('aria-selected',v==='side');\n  document.getElementById('viewWeek').classList.toggle('hide',v!=='week');\n  document.getElementById('viewSeason').classList.toggle('hide',v!=='season');\n  document.getElementById('viewSide').classList.toggle('hide',v!=='side');\n  render();\n  if(v==='side')sideOpen()}\ndocument.getElementById('stand').addEventListener('click',function(e){\n  const tr=e.target.closest('tr[data-p]');if(tr){sel=tr.dataset.p;render()}});\n\nfunction buildSlate(){\n  const ta=document.getElementById('pasteIn');if(!ta)return;\n  const raw=ta.value.trim();if(!raw)return;\n  const byName={};Object.keys(TEAMS).forEach(function(ab){\n    byName[TEAMS[ab].toLowerCase()]=ab;byName[ab.toLowerCase()]=ab});\n  const out=[];\n  raw.split('\\n').forEach(function(line){\n    if(!line.trim())return;\n    const bits=line.split('|'),mt=bits[0].trim(),tm=(bits[1]||'').trim();\n    const parts=mt.split(/\\s+(?:@|at|vs\\.?)\\s+/i);if(parts.length<2)return;\n    const a=byName[parts[0].trim().toLowerCase()],h=byName[parts[1].trim().toLowerCase()];\n    if(!a||!h)return;\n    let dt=null,day=tm||'Date to be set',time='';\n    const m=tm.match(/(\\d{4})-(\\d{2})-(\\d{2})/);\n    if(m){\n      dt=m[1]+'-'+m[2]+'-'+m[3];\n      const dd=new Date(+m[1],+m[2]-1,+m[3]);\n      day=dd.toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric'});\n      time=(tm.slice(m[0].length).trim())||'';   // anything after the date is display only\n    }\n    out.push({id:(a+'-'+h).toLowerCase(),day:day,time:time,d:dt,\n      a:[a,TEAMS[a]],h:[h,TEAMS[h]],l:{as:0,ao:-110,am:-110,hs:0,ho:-110,hm:-110}});\n  });\n  if(!out.length){alert(\"Couldn't read any matchups. Use team names or abbreviations, one game per line.\");return}\n  push(function(){W().games=out;W().auto=false});\n}\n\nfunction status(t,c){document.getElementById('stxt').textContent=t;\n  document.getElementById('dot').className='dot '+(c||'')}\n\n/* Scores come from ESPN's public scoreboard feed \u2014 no key, no signup. There is\n   no scheduler in a page like this, so instead of running at a fixed hour it\n   syncs whenever someone opens the board and at most twice an hour after that.\n   Only games ESPN marks completed are written, so a live score never grades a\n   pick early. Manual entry stays as a fallback if the feed is unreachable. */\n/* Club codes ESPN and older saves have used. Normalising these is what makes\n   a slate stored months ago still find its colours and crest. */\nconst ESPN_AB={WSH:'WAS',LA:'LAR',LARM:'LAR',STL:'LAR',SD:'LAC',OAK:'LV',ARZ:'ARI',\nBLT:'BAL',CLV:'CLE',HST:'HOU',JAC:'JAX',TAM:'TB',NWE:'NE',NOR:'NO',SFO:'SF',\nKAN:'KC',GNB:'GB',NYA:'NYJ'};\nlet lastSync=0;\nfunction needScores(){\n  const need=[],now=Date.now();\n  Object.keys(S.weeks).forEach(function(wk){\n    const w=S.weeks[wk];\n    (w.games||[]).forEach(function(g){\n      const d=gameDate(g);if(!d)return;\n      const r=(w.res||{})[g.id];\n      if(r&&r.a!=null&&r.h!=null)return;            // already have it\n      if(zonedMidnight(d).getTime()>now)return;     // hasn't been played yet\n      need.push({wk:wk,g:g,d:d});\n    });\n  });\n  return need;\n}\n/* Every feed call records what happened, so a failure can be read off the\n   screen instead of guessed at from a stale number. */\nconst FEED={};\n/* Why each unpriced game is unpriced, from the last attempt in this session. */\nconst NOLINE={};\nfunction note(k,ok,msg){FEED[k]={ok:ok,msg:msg,at:Date.now()}}\n\n/* Boot and the season load can both ask for scores at once. Two runs write the\n   same rows twice and race each other's save, so only one runs at a time. */\nlet syncing=false;\nasync function syncScores(manual){\n  if(syncing){if(manual)status('already pulling scores');return}\n  const need=needScores();\n  if(!need.length){\n    /* Nothing to do is not an attempt, so do not start the clock -- otherwise\n       a boot that runs before the season has loaded blocks the next try for\n       half an hour. */\n    if(manual)status('every played game is already scored','on');\n    return;\n  }\n  lastSync=Date.now();\n  syncing=true;\n  try{\n  /* One request per game day rather than a single range. Whether ESPN honours\n     a \"20260913-20260921\" range is undocumented and unverified, and if it does\n     not the whole sync silently returns nothing -- which is exactly the shape\n     of \"results never appear\". Distinct dates are at most a handful. */\n  const days=[...new Set(need.map(n=>n.d))].sort().slice(-12);\n  const strip=x=>x.replace(/-/g,'');\n  status('pulling final scores');\n  const found={},failed=[];\n  for(const day of days){\n    try{\n      const r=await fetch('/api/scores?dates='+strip(day));\n      if(!r.ok){failed.push(day+' HTTP '+r.status);continue}\n      const j=await r.json();\n      (j.events||[]).forEach(function(e){\n        const c=(e.competitions||[])[0];if(!c)return;\n        const st=e.status||c.status||{};\n        if(!(st.type&&st.type.completed))return;     // still live or scheduled\n        const cs=c.competitors||[];\n        const home=cs.filter(x=>x.homeAway==='home')[0],away=cs.filter(x=>x.homeAway==='away')[0];\n        if(!home||!away)return;\n        const ab=t=>{const v=((t.team&&t.team.abbreviation)||'').toUpperCase();return ESPN_AB[v]||v};\n        const a=parseInt(away.score,10),h=parseInt(home.score,10);\n        if(isNaN(a)||isNaN(h))return;\n        found[ab(away)+'@'+ab(home)]={a:a,h:h};\n      });\n    }catch(e){failed.push(day+' failed')}\n  }\n  note('scores',failed.length<days.length,\n    (days.length-failed.length)+' of '+days.length+' game days read, '+\n    Object.keys(found).length+' finals'+(failed.length?' \\u2014 '+failed.join('; '):''));\n  if(failed.length===days.length){\n    lastSync=Date.now()-16e5;                        // allow a retry in 2 minutes\n    status('could not reach the score feed \\u2014 '+failed[0]+', or use Fix a score');\n    syncing=false;\n    return;\n  }\n  let n=0;\n  await push(function(){\n    need.forEach(function(x){\n      const ab=k=>ESPN_AB[k]||k;\n      const f=found[ab(x.g.a[0])+'@'+ab(x.g.h[0])];if(!f)return;\n      const w=S.weeks[x.wk];if(!w)return;\n      w.res=w.res||{};\n      if(w.res[x.g.id]&&w.res[x.g.id].a!=null)return;\n      w.res[x.g.id]={a:f.a,h:f.h};n++;\n    });\n  });\n  status(n?n+' final score'+(n>1?'s':'')+' in'\n    :'nothing final yet, '+need.length+' still to play out','on');\n  }finally{ syncing=false }\n}\n\nlet lastLines=0;\nfunction maybeLines(){\n  if(Date.now()-lastLines<9e5)return;      // at most every 15 minutes\n  lastLines=Date.now();\n  poly();\n}\nfunction maybeSync(){\n  if(Date.now()-lastSync<18e5)return;               // at most twice an hour\n  if(!needScores().length)return;\n  syncScores(false);\n}\n/* The slate builds itself from ESPN's schedule. Before this, the shipped Week 1\n   was written into shared storage on first load and never revisited, so\n   correcting the code could not correct a board that already existed -- the\n   stale games simply persisted. Weeks fetched this way carry auto:true and are\n   kept in step with the feed; a week built by hand keeps auto:false and is\n   never touched. */\nconst SEASON=2026;\n/* How far ahead to price. Four covers everything Polymarket lists in practice\n   and bounds the work to a handful of requests. */\nconst AHEAD_WEEKS=4;\nfunction etParts(iso){\n  const d=new Date(iso);\n  if(isNaN(d))return null;\n  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',\n    year:'numeric',month:'2-digit',day:'2-digit'}).format(d);\n  const label=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',\n    weekday:'long',month:'short',day:'numeric'}).format(d);\n  const time=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',\n    hour:'numeric',minute:'2-digit'}).format(d)+' ET';\n  return {d:day,day:label,time:time};\n}\nfunction slateFromEspn(json){\n  const out=[];\n  (json&&json.events||[]).forEach(function(e){\n    const c=(e.competitions||[])[0];if(!c)return;\n    const cs=c.competitors||[];\n    const home=cs.filter(x=>x.homeAway==='home')[0],away=cs.filter(x=>x.homeAway==='away')[0];\n    if(!home||!away)return;\n    const ab=t=>{const v=(((t.team||{}).abbreviation)||'').toUpperCase();return ESPN_AB[v]||v};\n    const nm=t=>TEAMS[ab(t)]||((t.team||{}).shortDisplayName)||ab(t);\n    const lg=t=>safeLogo(((t.team||{}).logo)||'');\n    const A=ab(away),H=ab(home);\n    if(!A||!H)return;\n    const when=etParts(e.date||c.date);\n    if(!when)return;\n    out.push({id:(A+'-'+H).toLowerCase(),day:when.day,time:when.time,d:when.d,\n      a:[A,nm(away),lg(away)],h:[H,nm(home),lg(home)]});\n  });\n  return out;\n}\n/* Merge rather than replace: a game already on the board keeps its stored line\n   so a rebuild never silently discards a hand-set number, and picks keep\n   pointing at the same ids. */\n/* Nothing to carry across: games hold identity only. Prices live in\n   week.lines and survive a rebuild because they are stored separately. */\nfunction mergeSlate(existing,fresh){ return fresh; }\n/* Throttled per week. Loading a week and then refreshing its lines both want\n   the schedule, and without this every visit fetched it twice. */\n/* The whole schedule is published, so load all of it rather than a week at a\n   time. Runs once per session; weeks already built by hand are left alone. */\nlet seasonDone=false;\nasync function loadSeason(){\n  if(seasonDone)return {skipped:true};\n  seasonDone=true;\n  let j=null;\n  try{\n    const r=await fetch('/api/season?year='+SEASON);\n    if(!r.ok)throw new Error('season '+r.status);\n    j=await r.json();\n  }catch(e){ seasonDone=false; note('schedule',false,e.message||'season failed'); throw e }\n  const wk=(j&&j.weeks)||{};\n  const nums=Object.keys(wk).map(Number).filter(n=>n>=1&&n<=MAXWK).sort((a,b)=>a-b);\n  let built=0,games=0;\n  await push(function(S){\n    nums.forEach(function(n){\n      const w=S.weeks[n]||(S.weeks[n]={stake:50,locked:false,games:[],lines:{},picks:{},bo:[],res:{}});\n      if(w.auto===false)return;                       // hand-built, leave it\n      if((w.games||[]).length)return;                 // already loaded\n      const rows=wk[n].map(function(r){\n        const when=etParts(r[2]);\n        if(!when)return null;\n        const A=ESPN_AB[r[0]]||r[0], H=ESPN_AB[r[1]]||r[1];\n        return {id:(A+'-'+H).toLowerCase(),day:when.day,time:when.time,d:when.d,\n          a:[A,TEAMS[A]||A,safeLogo(r[3])],h:[H,TEAMS[H]||H,safeLogo(r[4])]};\n      }).filter(Boolean);\n      if(!rows.length)return;\n      w.games=rows; w.auto=true; built++; games+=rows.length;\n    });\n  });\n  note('schedule',built>0||nums.length>0,nums.length+' weeks in the feed, '+built+' built, '+games+' games');\n  return {weeks:nums.length,built:built,games:games};\n}\n\n/* Which week to open on. A week is \"current\" from its first kickoff until the\n   end of its last game day, so Sunday and Monday still show the week being\n   played; outside that span it is the next week that has not started. Once\n   somebody taps an arrow the board stops second-guessing them. */\nlet weekChosen=false;\nfunction currentWeek(){\n  const n=currentWeekBase();\n  /* A slip split off a week (Thanksgiving) is where the board opens, instead of the week it came out of,\n     until its last game day is over: the day after Thanksgiving it goes back to the week. */\n  const now=Date.now();\n  let slip=null;\n  Object.keys(S.weeks).map(Number).forEach(function(k){\n    const w=S.weeks[k];\n    if(!w||Number.isInteger(k)||k<1||k>MAXWK||Number(w.splitFrom)!==n)return;\n    const ds=allDates(k);if(!ds.length)return;\n    const end=zonedMidnight(ds.reduce((a,b)=>a>=b?a:b)).getTime()+864e5;\n    if(now<end&&(slip===null||k<slip))slip=k;\n  });\n  return slip!==null?slip:n;\n}\nfunction currentWeekBase(){\n  const nums=Object.keys(S.weeks).map(Number)\n    .filter(n=>n>=1&&n<=MAXWK).sort((a,b)=>a-b);\n  if(!nums.length)return S.week||1;\n  const now=Date.now();\n  let upcoming=null,upFirst=0;\n  for(const n of nums){\n    const ds=allDates(n);\n    if(!ds.length)continue;\n    const first=zonedMidnight(ds.reduce((a,b)=>a<=b?a:b)).getTime();\n    const last=zonedMidnight(ds.reduce((a,b)=>a>=b?a:b)).getTime()+864e5;\n    if(now>=first&&now<last)return n;\n    if(now<first&&(upcoming===null||first<upFirst)){upcoming=n;upFirst=first}   // earliest to start, not first in key order\n  }\n  return upcoming!==null?upcoming:nums[nums.length-1];\n}\n\nconst slateAt={};\nconst slateInflight={};\nasync function syncSlate(n,force){\n  const w=W(n);\n  if(w.auto===false)return {skipped:'built by hand'};\n  if(!force&&games(n).length&&slateAt[n]&&Date.now()-slateAt[n]<3e5)\n    return {cached:true,count:games(n).length};\n  /* Boot and a week change can both ask for the same schedule before either\n     finishes, so share one request rather than firing two. */\n  if(slateInflight[n])return slateInflight[n];\n  const job=(async function(){\n    slateAt[n]=Date.now();\n    const r=await fetch('/api/schedule?week='+n+'&year='+SEASON);\n    if(!r.ok){slateAt[n]=0;note('schedule',false,'HTTP '+r.status);throw new Error('schedule '+r.status)}\n    /* Games that were split off into a slip of their own (Thanksgiving) belong there, not back in the week. */\n    const claimed=new Set();\n    Object.keys(S.weeks).forEach(function(k){const x=S.weeks[k];\n      if(x&&Number(x.splitFrom)===n)(x.games||[]).forEach(function(g){claimed.add(g.id)})});\n    const fresh=slateFromEspn(await r.json()).filter(g=>!claimed.has(g.id));\n    note('schedule',fresh.length>0,fresh.length+' games returned for week '+n);\n    if(!fresh.length)return {none:true};\n    const cur=W(n);\n    const before=JSON.stringify((cur.games||[]).map(g=>[g.id,g.d]));\n    const merged=mergeSlate(cur.games,fresh);\n    if(JSON.stringify(merged.map(g=>[g.id,g.d]))===before&&(cur.games||[]).length===merged.length)\n      return {same:true,count:merged.length};\n    await push(function(){const x=W(n);x.games=merged;x.auto=true});\n    return {built:merged.length};\n  })();\n  slateInflight[n]=job;\n  try{ return await job } finally { delete slateInflight[n] }\n}\n\n/* Cents are implied probability, so the conversion is exact arithmetic, not a\n   fit: p >= 0.5 -> -100p/(1-p), p < 0.5 -> +100(1-p)/p. */\nconst toAm=p=>p>=.5?-Math.round(100*p/(1-p)):Math.round(100*(1-p)/p);\n\n/* Polymarket, written against the live feed rather than my assumptions.\n   Captured from the real API and replayed in tests/live.js, the facts are:\n     - A spread market is named for the club that lays the points\n       (\"Spread: Commanders (-3.5)\"), its outcomes are the two CLUB NAMES, and\n       `line` is the signed handicap of the first outcome. It is not Yes/No.\n       Reading it as Yes/No rejected every real spread market.\n     - A game's main event is nfl-<away>-<home>-<YYYY-MM-DD>. The date is the\n       UTC kickoff date, so an 8:20pm ET game carries tomorrow's date, and the\n       codes are the ones /teams reports (the Rams are \"la\").\n     - The tag listing is about 80 MB with the games on its last pages, which a\n       phone and a Worker should never be asked to carry. The Worker serves\n       just the events asked for, cut down to moneyline and spread markets. */\nasync function pmFetch(path,qs){\n  const r=await fetch('/api/polymarket?path='+path+(qs?'&'+qs:''));\n  if(!r.ok)throw new Error(path+' HTTP '+r.status);\n  return r.json();\n}\n\n/* The club codes Polymarket uses, from its own teams endpoint. */\nlet pmTeamMap=null;\nasync function pmTeams(){\n  if(pmTeamMap)return pmTeamMap;\n  const map={};\n  try{\n    const j=await pmFetch('teams','league=nfl&limit=64');\n    const list=Array.isArray(j)?j:(j&&j.teams)||[];\n    list.forEach(function(t){\n      const nm=String(t.name||'').toLowerCase();\n      const ab=pmNorm(t.abbreviation);\n      if(!ab||!nm)return;\n      Object.keys(TEAMS).forEach(function(code){\n        if(nm.indexOf(TEAMS[code].toLowerCase())>-1)map[ab]=code;\n      });\n    });\n  }catch(e){}\n  if(Object.keys(map).length)pmTeamMap=map;      // an empty answer is retried, not cached\n  return map;\n}\nconst pmNorm=v=>String(v||'').toUpperCase().replace(/[^A-Z]/g,'');\n\n/* Our club code -> the code Polymarket puts in a slug. Verified against all 32\n   clubs: they are the lower-cased codes except the Rams, who are \"la\". */\nconst PM_SLUG_ODD={LAR:'la'};\nfunction pmAbbr(code){\n  if(pmTeamMap)for(const k in pmTeamMap)if(pmTeamMap[k]===code)return k.toLowerCase();\n  return (PM_SLUG_ODD[code]||code).toLowerCase();\n}\nfunction addDay(d,n){\n  const t=new Date(d+'T12:00:00Z');t.setUTCDate(t.getUTCDate()+n);\n  return t.toISOString().slice(0,10);\n}\n/* The slug carries the UTC date of kickoff, which is the game's Eastern date or\n   the day after it. Both are asked for; only the one that exists comes back. */\nfunction pmSlugs(g,flip){\n  const d=gameDate(g);\n  if(!d)return [];\n  const a=pmAbbr(flip?g.h[0]:g.a[0]),h=pmAbbr(flip?g.a[0]:g.h[0]);\n  return [d,addDay(d,1)].map(x=>'nfl-'+a+'-'+h+'-'+x);\n}\nasync function pmEventsBySlug(slugs){\n  const out=[];\n  for(let i=0;i<slugs.length;i+=12){\n    const j=await pmFetch('slugs','slug='+encodeURIComponent(slugs.slice(i,i+12).join(',')));\n    (Array.isArray(j)?j:(j&&j.events)||[]).forEach(e=>out.push(e));\n  }\n  return out;\n}\n\nfunction pmSideOf(ev,g){\n  /* Prefer the event's own teams array: abbreviation plus home/away ordering. */\n  const teams=ev.teams||(ev.sports&&ev.sports.teams)||[];\n  if(teams.length===2){\n    const code=function(t){\n      const c=pmNorm(t.abbreviation);\n      if(pmTeamMap&&pmTeamMap[c])return pmTeamMap[c];      // their own mapping\n      if(ESPN_AB[c])return ESPN_AB[c];\n      const nm=String(t.name||'').toLowerCase();\n      if(nm)for(const k in TEAMS)if(nm.indexOf(TEAMS[k].toLowerCase())>-1)return k;\n      return c;\n    };\n    const byOrder=o=>teams.filter(t=>String(t.ordering||'').toLowerCase()===o)[0];\n    const hm=byOrder('home'),aw=byOrder('away');\n    if(hm&&aw&&code(aw)===g.a[0]&&code(hm)===g.h[0])return {away:aw,home:hm};\n    /* Ordering missing or reversed: fall back to matching the pair either way. */\n    const codes=teams.map(code);\n    if(codes.indexOf(g.a[0])>-1&&codes.indexOf(g.h[0])>-1){\n      return {away:teams[codes.indexOf(g.a[0])],home:teams[codes.indexOf(g.h[0])]};\n    }\n    /* Codes did not line up. Do not give up on a title that names both clubs. */\n  }\n  const hay=((ev.title||'')+' '+(ev.slug||'')).toLowerCase();\n  const an=g.a[1].toLowerCase(),hn=g.h[1].toLowerCase();\n  return (hay.indexOf(an)>-1&&hay.indexOf(hn)>-1)?{away:null,home:null}:null;\n}\n/* A division rival is met twice a year, so clubs alone do not identify the\n   game. The event's own date has to sit on the game's date or the day after. */\nfunction pmDateOk(e,g){\n  const ed=String(e.eventDate||'').slice(0,10),gd=gameDate(g);\n  if(!/^\\d{4}-\\d\\d-\\d\\d$/.test(ed)||!gd)return true;\n  return ed===gd||ed===addDay(gd,1);\n}\nconst J1=v=>{try{return typeof v==='string'?JSON.parse(v):v}catch(e){return null}};\nfunction pmType(m){\n  return String((m.sportsMarketType)||(m.sports&&m.sports.sportsMarketType)||'').toLowerCase();\n}\nconst pmLive=m=>!(m.closed===true||m.active===false);\n/* Polymarket lists a ladder of alternate handicaps out to 20+ points, and the\n   rungs nobody has traded sit at a placeholder 49.5 / 50.5 with no bid at all\n   (best ask 0.99, a few cents of liquidity). Read as prices they look like the\n   most even line on the board. Days before a game the whole ladder can be like\n   that: every rung quoted bid 0.22 / ask 0.73, so the \"price\" is only the\n   middle of a gap. A price needs someone bidding behind it and a book narrow\n   enough to mean something. A market that carries no book fields at all is\n   judged on its price alone. */\nconst BOOK_MAX_WIDTH=0.15;\nconst pmBid=m=>{\n  if(m.bestBid===undefined&&m.bestAsk===undefined)return true;\n  const bid=parseFloat(m.bestBid),ask=parseFloat(m.bestAsk);\n  if(!(bid>0))return false;\n  return !(ask>=bid&&ask-bid>BOOK_MAX_WIDTH);\n};\n/* If Polymarket's spread and ESPN's differ by more than this the Polymarket\n   one is not believed; two live sources are never this far apart. */\nconst SPREAD_MAX_GAP=3.5;\n/* Which source supplies a game's spread: Polymarket, unless ESPN is also there\n   and the two are further apart than a real market could be. */\nfunction chooseSpread(p,e){\n  const pOk=!!(p&&p.as!==undefined),eOk=!!(e&&e.as!==undefined);\n  const far=pOk&&eOk&&Math.abs(p.hs-e.hs)>SPREAD_MAX_GAP;\n  if(pOk&&!far)return {from:'polymarket',far:false,s:p};\n  if(eOk)return {from:'espn',far:far,s:e};\n  return {from:null,far:false,s:null};\n}\n/* The money line market prices which club wins, so its two outcomes are the\n   two clubs. Identify it by type where the feed says so, and fall back to the\n   outcome shape only for a market that carries no type at all. */\nfunction pmMoneyline(ev,g){\n  const ms=(ev.markets||[]).filter(pmLive);\n  const an=g.a[1].toLowerCase(),hn=g.h[1].toLowerCase();\n  const pick=m=>{\n    const outs=J1(m.outcomes),pr=J1(m.outcomePrices);\n    if(!Array.isArray(outs)||!Array.isArray(pr)||outs.length!==2)return null;\n    const lo=outs.map(x=>String(x).toLowerCase());\n    let ai=lo.findIndex(x=>x.indexOf(an)>-1),hi=lo.findIndex(x=>x.indexOf(hn)>-1);\n    if(ai<0||hi<0||ai===hi)return null;\n    const pa=parseFloat(pr[ai]),ph=parseFloat(pr[hi]);\n    if(!(pa>0&&pa<1&&ph>0&&ph<1))return null;\n    return {am:toAm(pa),hm:toAm(ph)};\n  };\n  for(const m of ms)if(pmType(m)==='moneyline'){const v=pick(m);if(v)return v}\n  for(const m of ms)if(!pmType(m)){const v=pick(m);if(v)return v}\n  return null;\n}\n/* Polymarket lists a ladder of alternate handicaps, each its own market, for\n   both clubs. Collect every one and keep the one priced nearest an even chance\n   once the hold is removed, which is the primary line by definition.\n   Two shapes are read:\n     - the live one: outcomes are the two clubs and `line` is the signed\n       handicap of the first;\n     - Yes/No on \"X beat Y by more than N\", kept for feeds that still word it so. */\nfunction pmSpreadCandidates(ev,g){\n  const an=g.a[1].toLowerCase(),hn=g.h[1].toLowerCase();\n  const signed=v=>{const n=parseFloat(v);return isFinite(n)?n:null};\n  /* An NFL handicap is a positive multiple of a half point and never large.\n     Anything else is a misread -- a price, a player total, a stray decimal. */\n  const plausible=n=>n!==null&&n>=0.5&&n<=30&&Math.abs(n*2-Math.round(n*2))<1e-9;\n  const out=[];\n  (ev.markets||[]).forEach(function(m){\n    const ty=pmType(m);\n    if(ty&&ty!=='spreads')return;\n    if(!pmLive(m))return;\n    if(!pmBid(m))return;\n    const outs=J1(m.outcomes),pr=J1(m.outcomePrices);\n    if(!Array.isArray(outs)||!Array.isArray(pr)||outs.length!==2)return;\n    const p0=parseFloat(pr[0]),p1=parseFloat(pr[1]);\n    if(!(p0>0&&p0<1&&p1>0&&p1<1))return;\n    const lo=outs.map(x=>String(x).toLowerCase());\n    const txt=String(m.question||m.title||m.slug||'').toLowerCase();\n    const ai=lo.findIndex(x=>x.indexOf(an)>-1),hi=lo.findIndex(x=>x.indexOf(hn)>-1);\n    let c=null;\n    if(ai>-1&&hi>-1&&ai!==hi){\n      let line=signed(m.line);\n      if(line===null)line=signed(m.spread);\n      if(line===null){\n        const hit=String(m.question||m.groupItemTitle||'').match(/\\(([+-]\\d+(?:\\.\\d+)?)\\)|\\s([+-]\\d+(?:\\.\\d+)?)\\s*$/);\n        if(hit)line=signed(hit[1]||hit[2]);\n      }\n      if(line===null||!plausible(Math.abs(line)))return;\n      /* `line` belongs to the first outcome, whose price is p0. */\n      c=ai===0\n        ? {as:line,hs:-line,ao:toAm(p0),ho:toAm(p1)}\n        : {hs:line,as:-line,ho:toAm(p0),ao:toAm(p1)};\n      c.mag=Math.abs(line);c.fair=p0/(p0+p1);\n    }else{\n      const yi=lo.indexOf('yes');\n      if(yi<0)return;\n      const py=parseFloat(pr[yi]),pn=parseFloat(pr[yi===0?1:0]);\n      if(!(py>0&&py<1&&pn>0&&pn<1))return;\n      let line=signed(m.line);if(line===null)line=signed(m.spread);line=line===null?null:Math.abs(line);\n      if(!plausible(line)){\n        line=null;\n        const pats=[/by\\s+(?:more\\s+than\\s+)?(\\d+(?:\\.\\d+)?)/,/[+-](\\d+(?:\\.\\d+)?)\\s*$/,\n          /\\(([+-]?\\d+(?:\\.\\d+)?)\\)/,/\\s([+-]\\d+(?:\\.\\d+)?)\\b/];\n        for(const re of pats){\n          const hit=txt.match(re);\n          if(hit){const v=signed(hit[1]);if(plausible(v===null?null:Math.abs(v))){line=Math.abs(v);break}}\n        }\n      }\n      if(!plausible(line))return;\n      const a2=txt.indexOf(an),h2=txt.indexOf(hn);\n      let favHome=null;\n      const beat=txt.match(/([a-z0-9' .-]+?)\\s+beat\\s+(?:the\\s+)?([a-z0-9' .-]+)/);\n      if(beat){\n        if(beat[1].indexOf(hn)>-1)favHome=true;\n        else if(beat[1].indexOf(an)>-1)favHome=false;\n      }\n      if(favHome===null&&a2>-1&&h2>-1)favHome=h2<a2;\n      else if(favHome===null&&h2>-1)favHome=true;\n      else if(favHome===null&&a2>-1)favHome=false;\n      if(favHome===null)return;\n      c=favHome\n        ? {hs:-line,as:line,ho:toAm(py),ao:toAm(pn)}\n        : {as:-line,hs:line,ao:toAm(py),ho:toAm(pn)};\n      c.mag=line;c.fair=py/(py+pn);\n    }\n    /* Judge how central a line is on the DE-VIGGED probability, using both\n       posted prices. Yes 51 / No 50 and Yes 49 / No 52 are both a hundredth\n       from 0.5 on Yes alone; de-vigged they are 50.5% and 48.5%. */\n    c.off=Math.abs(c.fair-0.5);c.hold=p0+p1-1;\n    out.push(c);\n  });\n  return out;\n}\nfunction pmSpreadOf(ev,g,fav){\n  const c=pmSpreadCandidates(ev,g);\n  if(!c.length)return null;\n  /* Nearest an even de-vigged chance wins. Within half a cent is a tie -- two\n     rungs at 47.5% are the same line -- and a tie goes to the rung where the\n     moneyline favourite is the one laying the points, then to the tighter\n     book, then to the smaller handicap. */\n  const lay=x=>(x.hs<0?'h':'a')===fav?0:1;\n  c.sort((a,b)=>Math.round(a.off*200)-Math.round(b.off*200)||(fav?lay(a)-lay(b):0)\n    ||a.off-b.off||a.hold-b.hold||a.mag-b.mag);\n  const b=c[0];\n  return {hs:b.hs,as:b.as,ho:b.ho,ao:b.ao};\n}\n/* Polymarket splits one game across a main event and companion events --\n   -player-props, -halftime-result, -exact-score, -more-markets and so on --\n   and every one names both clubs. Main events are tried first. */\nconst PM_COMPANION=/-(player-props|halftime-result|second-half-result|exact-score|first-to-score|more-markets|props|totals|highest-scoring-quarter|first-td-scorer)$/;\nfunction pmRank(e){\n  return PM_COMPANION.test(String(e.slug||''))?1:0;\n}\nconst pmGameId=e=>e.gameId||(e.sports&&e.sports.gameId)||null;\n/* `why` is filled with a plain reason for every game that comes back empty, so\n   \"no line yet\" is never left unexplained. */\nfunction pmMatch(ev,gs,why){\n  const got={};\n  const byGame={};\n  ev.forEach(function(e){const id=pmGameId(e);if(id!=null)(byGame[id]=byGame[id]||[]).push(e)});\n  gs.forEach(function(g){\n    let mine=ev.filter(x=>pmSideOf(x,g)&&pmDateOk(x,g));\n    const ids=[...new Set(mine.map(pmGameId).filter(x=>x!=null))];\n    ids.forEach(function(id){\n      (byGame[id]||[]).forEach(function(e){if(mine.indexOf(e)<0&&pmDateOk(e,g))mine.push(e)});\n    });\n    mine=mine.sort((a,b)=>pmRank(a)-pmRank(b)||String(a.slug||'').length-String(b.slug||'').length);\n    if(!mine.length){if(why)why[g.id]='Polymarket has no event for this game';return}\n    let ml=null,sp=null;\n    for(const e of mine){ ml=pmMoneyline(e,g); if(ml)break }\n    const fav=ml?(ml.am<ml.hm?'a':ml.am>ml.hm?'h':null):null;\n    for(const e of mine){ sp=pmSpreadOf(e,g,fav); if(sp)break }\n    if(!ml&&!sp){\n      if(why){\n        const types=[];\n        mine.forEach(e=>(e.markets||[]).forEach(m=>{const t=pmType(m);if(t&&types.indexOf(t)<0)types.push(t)}));\n        const all=[];mine.forEach(e=>(e.markets||[]).forEach(m=>all.push(m)));\n        why[g.id]=all.length&&all.every(m=>!pmLive(m))\n          ? 'Polymarket markets for this game are closed (under way or finished)'\n          : 'Polymarket event '+(mine[0].slug||'')+' found but no readable moneyline or spread'+\n            (types.length?' (it lists: '+types.join(', ')+')':' (no markets)');\n      }\n      return;\n    }\n    got[g.id]={};\n    if(ml)Object.assign(got[g.id],ml);\n    if(sp)Object.assign(got[g.id],sp);\n    if(why)delete why[g.id];\n  });\n  return got;\n}\n/* Asks for the specific game events by slug -- a few hundred kilobytes, not the\n   80 MB tag listing -- then tries the other club order for any game that did\n   not turn up. Every game left empty is explained in `why`. */\nasync function fromPolymarket(gs,why){\n  why=why||{};\n  const tried=[];\n  await pmTeams();                       // authoritative club codes, cached\n  let ev=[],failed=null;\n  const slugsOf=flip=>[...new Set(gs.reduce((a,g)=>a.concat(pmSlugs(g,flip)),[]))];\n  try{\n    const sl=slugsOf(false);\n    ev=await pmEventsBySlug(sl);\n    tried.push(sl.length+' slugs asked, '+ev.length+' events back');\n  }catch(e){ failed=e.message||'failed'; tried.push('fetch failed: '+failed) }\n\n  let got=ev.length?pmMatch(ev,gs,why):{};\n  const miss=gs.filter(g=>!got[g.id]);\n  if(!failed&&miss.length){\n    try{\n      const sl=[...new Set(miss.reduce((a,g)=>a.concat(pmSlugs(g,true)),[]))];\n      const ev2=await pmEventsBySlug(sl);\n      if(ev2.length){\n        tried.push('other club order: '+ev2.length+' more');\n        const g2=pmMatch(ev2,miss,why);\n        Object.keys(g2).forEach(k=>{got[k]=g2[k]});\n      }\n    }catch(e){ tried.push('second pass failed: '+(e.message||'failed')) }\n  }\n  if(failed)gs.forEach(g=>{why[g.id]='Polymarket unreachable ('+failed+')'});\n  gs.forEach(g=>{ if(!got[g.id]&&!why[g.id])why[g.id]='Polymarket has no event for this game (looked for '+pmSlugs(g).join(' and ')+')' });\n  const n=Object.keys(got).length;\n  const gaps=gs.filter(g=>!got[g.id]).slice(0,4)\n    .map(g=>g.a[0]+'@'+g.h[0]+': '+(why[g.id]||'unmatched'));\n  note('polymarket',n>0,n+' of '+gs.length+' matched \u2014 '+tried.join('; ')+\n    (gaps.length?' \u2014 '+gaps.join('; '):''));\n  return got;\n}\n\n/* Last resort only. NFL margins are roughly normal, and a standard deviation\n   near 10.5 fits the market far better than the textbook 13.9: it puts -3.5 at\n   about 63% and -6.5 at about 74%, which is where the board prices them.\n   A derived price is always tagged so it is never taken for a market price. */\nfunction normCdf(z){\n  const t=1/(1+0.2316419*Math.abs(z));\n  const d=0.3989423*Math.exp(-z*z/2);\n  let p=d*t*(0.3193815+t*(-0.3565638+t*(1.781478+t*(-1.821256+t*1.330274))));\n  return z>0?1-p:p;\n}\nconst SPREAD_SD=10.5;\nconst VIG=0.02;\nfunction mlFromSpread(homeSpread){\n  const n=Number(homeSpread);\n  if(!isFinite(n))return null;\n  const pHome=normCdf(-n/SPREAD_SD);\n  const clamp=x=>Math.min(Math.max(x,.02),.98);\n  return {hm:toAm(clamp(pHome+VIG)),am:toAm(clamp(1-pHome+VIG))};\n}\n\n/* ESPN moves money lines between shapes and is not consistent between games,\n   so try every known location and accept \"+160\" strings as well as numbers. */\nfunction pickNum(v){\n  if(v===null||v===undefined)return null;\n  /* Zero is not a money line -- ESPN uses it as a placeholder for \"no price\". */\n  if(typeof v==='number')return (isFinite(v)&&v!==0)?v:null;\n  const m=String(v).replace(/[^0-9+-]/g,'');\n  if(!/^[+-]?\\d+$/.test(m))return null;\n  const n=parseInt(m,10);\n  return isFinite(n)&&n!==0?n:null;\n}\nfunction mlFrom(o,side){\n  if(!o)return null;\n  const t=side==='a'?o.awayTeamOdds:o.homeTeamOdds;\n  const cands=[\n    t&&t.moneyLine,\n    t&&t.current&&t.current.moneyLine&&t.current.moneyLine.american,\n    t&&t.close&&t.close.moneyLine&&t.close.moneyLine.american,\n    t&&t.open&&t.open.moneyLine&&t.open.moneyLine.american,\n    side==='a'?o.moneylineAway:o.moneylineHome,\n    side==='a'?o.awayTeamMoneyLine:o.homeTeamMoneyLine\n  ];\n  for(const c of cands){const n=pickNum(c);if(n!==null)return n}\n  return null;\n}\nfunction parseSpread(details,away,home){\n  if(!details)return null;\n  const t=String(details).trim();\n  if(/^even$/i.test(t))return {a:0,h:0};\n  const m=t.match(/^([A-Z]{2,4})\\s*([+-]?\\d+(?:\\.\\d+)?)$/i);\n  if(!m)return null;\n  /* ESPN writes Washington as WSH in this text, our code is WAS. Comparing the\n     raw letters dropped every Washington spread. */\n  const ab0=m[1].toUpperCase(),ab=ESPN_AB[ab0]||ab0,n=parseFloat(m[2]);\n  if(!isFinite(n))return null;\n  if(ab===home)return {h:n,a:-n};\n  if(ab===away)return {a:n,h:-n};\n  return null;\n}\nasync function fromEspn(gs,why){\n  why=why||{};\n  const ds=[...new Set(gs.map(gameDate).filter(Boolean))].sort();\n  if(!ds.length)return {};\n  const strip=x=>x.replace(/-/g,'');\n  /* One request per game day. This asked for a date RANGE, which is the same\n     unverified query that silently returned nothing for the score sync -- I\n     fixed it there and left it here, which is why spreads never arrived. */\n  const ev=[];const failed=[];\n  for(const day of ds.slice(0,12)){\n    try{\n      const r=await fetch('/api/scores?dates='+strip(day));\n      if(!r.ok){failed.push(day+' HTTP '+r.status);continue}\n      const j=await r.json();\n      (j.events||[]).forEach(x=>ev.push(x));\n    }catch(e){failed.push(day+' failed')}\n  }\n  if(failed.length===ds.length){note('espn',false,failed.join('; '));throw new Error('espn '+failed[0])}\n  const norm=v=>ESPN_AB[v]||v;\n  const got={};\n  gs.forEach(function(g){\n    const e=ev.filter(function(x){\n      const c=(x.competitions||[])[0];if(!c)return false;\n      const cs=c.competitors||[];\n      const ab=t=>norm((((t.team||{}).abbreviation)||'').toUpperCase());\n      return cs.some(t=>ab(t)===g.a[0])&&cs.some(t=>ab(t)===g.h[0]);\n    })[0];\n    const c=e&&(e.competitions||[])[0], o=c&&(c.odds||[])[0];\n    if(!e){why[g.id]='ESPN has no game for this date';return}\n    if(!o){why[g.id]='ESPN lists the game but has no odds yet';return}\n    const out={};\n    const sp=parseSpread(o.details,g.a[0],g.h[0]);\n    if(!sp)why[g.id]='ESPN odds text \"'+String(o.details||'').slice(0,24)+'\" could not be read';\n    if(sp){const jz=v=>isFinite(Number(v))?Math.round(Number(v)):-110;\n      out.as=sp.a;out.hs=sp.h;\n      out.ao=jz(o.awayTeamOdds&&o.awayTeamOdds.spreadOdds);\n      out.ho=jz(o.homeTeamOdds&&o.homeTeamOdds.spreadOdds);}\n    const am=mlFrom(o,'a'),hm=mlFrom(o,'h');\n    if(am!==null&&hm!==null){out.am=am;out.hm=hm}\n    if(Object.keys(out).length)got[g.id]=out;\n  });\n  const withMl=Object.keys(got).filter(k=>got[k].am!==undefined).length;\n  const withSp=Object.keys(got).filter(k=>got[k].as!==undefined).length;\n  note('espn',Object.keys(got).length>0,ds.length+' game days, '+ev.length+' events, '+\n    withSp+' spreads and '+withMl+' money lines of '+gs.length+\n    (failed.length?' \\u2014 '+failed.join('; '):''));\n  return got;\n}\n\n/* Price one week. Everything is keyed off the week number passed in, so\n   nothing here touches S.week -- the look-ahead used to set it, render, and\n   set it back, which visibly flipped the board to another week and back. */\nasync function priceWeek(n,forceSlate){\n  let built=null;\n  try{ built=await syncSlate(n,forceSlate) }catch(e){ built={err:e.message||'schedule failed'} }\n  const gs=games(n);\n  if(!gs.length)return {week:n,none:true,err:built&&built.err};\n  let pm={},es={},notes=[];\n  const pmWhy={},esWhy={};\n  try{ pm=await fromPolymarket(gs,pmWhy) }\n  catch(e){ note('polymarket',false,e.message||'failed'); notes.push('Polymarket: '+(e.message||'failed')) }\n  try{ es=await fromEspn(gs,esWhy) }\n  catch(e){ note('espn',false,e.message||'failed'); notes.push('ESPN: '+(e.message||'failed')) }\n  let ml=0,sp=0,der=0;\n  const upd={};\n  gs.forEach(function(g){\n    const L=Object.assign({},(W(n).lines||{})[g.id]||{});\n    let touched=false;\n    const p=pm[g.id],e=es[g.id];\n    const c=chooseSpread(p,e);\n    if(c.from){L.as=c.s.as;L.hs=c.s.hs;L.ao=c.s.ao;L.ho=c.s.ho;L.ssrc=c.from;sp++;touched=true}\n    if(p&&p.am!==undefined){L.am=p.am;L.hm=p.hm;L.msrc='polymarket';ml++;touched=true}\n    else if(e&&e.am!==undefined){L.am=e.am;L.hm=e.hm;L.msrc='espn';ml++;touched=true}\n    else if(isFinite(Number(L.hs))&&(L.msrc===undefined||L.msrc==='derived')){\n      const d=mlFromSpread(L.hs);\n      if(d&&(L.am!==d.am||L.hm!==d.hm)){L.am=d.am;L.hm=d.hm;L.msrc='derived';der++;touched=true}\n    }\n    const num=v=>v!=null&&v!==''&&isFinite(Number(v));\n    const priced=num(L.hs)||num(L.hm);\n    if(priced)delete NOLINE[g.id];\n    else NOLINE[g.id]=[pmWhy[g.id],esWhy[g.id]].filter(Boolean).join(' \\u00b7 ')||'no feed returned this game';\n    if(!touched)return;\n    L.src='live';L.at=Date.now();\n    upd[g.id]=L;\n  });\n  if(ml||sp||der){\n    /* Applied inside the write: push() re-reads the board first, so anything\n       mutated beforehand would be discarded. */\n    await push(function(){\n      const w=W(n);\n      w.lines=w.lines||{};\n      Object.keys(upd).forEach(function(id){w.lines[id]=upd[id]});\n    });\n  }\n  return {week:n,ml:ml,sp:sp,der:der,games:gs.length,\n    pm:Object.keys(pm).length,notes:notes,built:built&&built.built};\n}\n\nasync function poly(forceSlate){\n  status('refreshing');\n  const here=await priceWeek(S.week,forceSlate);\n  if(here.none){\n    status(here.err?'could not load the schedule ('+here.err+')'\n      :'no games listed for this week yet');\n    render();return;\n  }\n  if(!here.ml&&!here.sp&&!here.der){\n    status('could not refresh'+(here.notes.length?' \\u2014 '+here.notes.join('; '):'')+\n      ', showing saved lines');\n    return;\n  }\n  /* Weeks ahead are priced in the background, without changing what is on\n     screen. Failures there are silent: this week is what matters. */\n  const ahead=[];\n  for(let n=stepWeek(S.week,1),i=0;n>S.week&&i<AHEAD_WEEKS;n=stepWeek(n,1),i++){\n    if(!games(n).length)continue;\n    if(pastDue(n))continue;\n    try{ const r=await priceWeek(n); if(r.ml||r.sp||r.der)ahead.push(n) }catch(e){}\n  }\n  const head=here.built?here.built+' games loaded, ':'';\n  status(head+here.sp+' spreads and '+here.ml+' money lines of '+here.games+\n    (here.pm?', '+here.pm+' from Polymarket':'')+(here.der?', '+here.der+' derived from the spread':'')+\n    (ahead.length?' \\u00b7 also priced week'+(ahead.length>1?'s ':' ')+ahead.join(', '):'')+\n    (here.notes.length?' \\u2014 '+here.notes.join('; '):''),'on');\n}\ndocument.getElementById('refresh').addEventListener('click',function(){poly(true);syncScores(true)});\n\nfunction checkRemoved(){\n  /* Removed mid-session: send them back to the gate rather than let them keep\n     writing picks as somebody no longer on the roster. Never while a join or\n     rename is in flight -- between the roster write and the local identity\n     update you legitimately look absent, and acting on that logs you out\n     mid-join and can push a null name onto the roster. */\n  if(identityBusy)return;\n  if(!me||!S.roster.length)return;\n  if(S.roster.some(r=>r.n===me))return;\n  /* Removed from the roster by a moderator. The session may still be valid, so\n     re-add rather than log out -- the server decides whether that is allowed. */\n  push(function(){if(!S.roster.some(r=>r.n===me))S.roster.push({n:me,p:''})});\n}\n/* Auth. The server is the authority on identity and role -- everything below is\n   presentation. Someone who edits `role` in the console still gets a 403 on the\n   write, because permissions are enforced server-side against the stored state. */\nlet signup=false;\nfunction gateMsg(m,bad){\n  const el=document.getElementById('nameWarn');\n  if(!m)return el.classList.add('hide');\n  el.innerHTML=bad?'<b>'+m+'</b>':m; el.classList.remove('hide');\n}\nfunction setGateMode(su){\n  signup=su;\n  document.getElementById('gateTitle').textContent=su?'Create an account':'Sign in';\n  document.getElementById('gateSub').textContent=su\n    ? 'Pick a name your friends will recognise on the slip.'\n    : 'Your account keeps your picks yours. Nobody else can change them.';\n  document.getElementById('phoneIn').classList.toggle('hide',!su);\n  document.getElementById('pwIn').setAttribute('autocomplete',su?'new-password':'current-password');\n  document.getElementById('join').textContent=su?'Create account':'Sign in';\n  document.getElementById('swapMode').textContent=su\n    ? 'Already have an account? Sign in' : 'New here? Create an account';\n  gateMsg('');\n}\n/* The password never leaves the browser. PBKDF2 runs here, where there is no\n   CPU budget to blow, and only the derived key is sent. */\nconst KDF_ITER=200000;\nconst toB64=b=>btoa(String.fromCharCode.apply(null,new Uint8Array(b)));\nasync function deriveKey(password,saltB64){\n  const salt=new TextEncoder().encode(saltB64);\n  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),\n    'PBKDF2',false,['deriveBits']);\n  return toB64(await crypto.subtle.deriveBits(\n    {name:'PBKDF2',salt:salt,iterations:KDF_ITER,hash:'SHA-256'},key,256));\n}\nconst newSalt=()=>toB64(crypto.getRandomValues(new Uint8Array(18)));\nasync function saltFor(name){\n  const r=await fetch('/api/auth/salt?name='+encodeURIComponent(name),{cache:'no-store'});\n  if(!r.ok)throw new Error('Could not reach the server ('+r.status+')');\n  return (await r.json()).salt;\n}\nasync function authPost(path,body){\n  try{\n    const r=await fetch('/api/auth/'+path,{method:'POST',\n      headers:{'content-type':'application/json'},body:JSON.stringify(body||{})});\n    let j=null,txt='';\n    try{ txt=await r.text(); j=JSON.parse(txt) }catch(e){}\n    /* If the response was not JSON the server failed in a way it could not\n       describe, so surface the status rather than a useless generic line. */\n    if(!j)return {ok:false,status:r.status,\n      body:{error:'Server error '+r.status+(txt?': '+txt.slice(0,120):'')}};\n    return {ok:r.ok,status:r.status,body:j};\n  }catch(e){ return {ok:false,status:0,body:{error:'No connection to the server'}} }\n}\nasync function whoAmI(){\n  try{\n    const r=await fetch('/api/auth/me',{cache:'no-store'});\n    if(!r.ok)return null;\n    const j=await r.json();\n    if(!j.name)return null;\n    me=j.name; role=j.role||'member';\n    return j;\n  }catch(e){ return null }\n}\nasync function signOut(){\n  try{ await fetch('/api/auth/logout',{method:'POST'}) }catch(e){}\n  me=null; role='member';\n  setGateMode(false);\n  document.getElementById('gate').classList.remove('hide');\n  render();\n}\ndocument.getElementById('swapMode').addEventListener('click',function(){setGateMode(!signup)});\ndocument.getElementById('join').addEventListener('click',async function(){\n  const name=document.getElementById('nameIn').value.trim();\n  const pw=document.getElementById('pwIn').value;\n  if(!name||!pw)return gateMsg('Name and password, please',true);\n  const btn=document.getElementById('join');\n  btn.disabled=true; gateMsg(''); identityBusy=true;\n  try{\n    if(signup&&pw.length<6){gateMsg('Password must be at least 6 characters',true);return}\n    gateMsg('Checking\\u2026');\n    let res;\n    if(signup){\n      const salt=newSalt();\n      res=await authPost('register',{name:name,salt:salt,dk:await deriveKey(pw,salt),\n        phone:document.getElementById('phoneIn').value.trim()});\n    }else{\n      const salt=await saltFor(name);\n      res=await authPost('login',{name:name,dk:await deriveKey(pw,salt)});\n    }\n    if(!res.ok){\n      gateMsg(res.body.error||'That did not work',true);\n      if(res.status===409)setGateMode(false);\n      return;\n    }\n    me=res.body.name; role=res.body.role||'member';\n    document.getElementById('pwIn').value='';\n    await push(function(){\n      let i=-1;S.roster.forEach(function(r,k){if(r.n===me)i=k});\n      const ph=document.getElementById('phoneIn').value.trim();\n      if(i<0)S.roster.push({n:me,p:ph});else if(ph)S.roster[i].p=ph;\n    });\n    document.getElementById('gate').classList.add('hide');\n  } finally { identityBusy=false; btn.disabled=false; }\n});\n\nasync function boot(){\n  await pull();\n  const who=await whoAmI();\n  if(who)document.getElementById('gate').classList.add('hide');\n  else {setGateMode(false);document.getElementById('gate').classList.remove('hide')}\n  checkRemoved();render();lastLines=Date.now();\n  loadSeason().then(function(){\n      if(!weekChosen)S.week=currentWeek();\n      render();\n      syncScores(false);            // newly built weeks may already be played\n      return poly();\n    })\n    .catch(function(){ensureWeek(S.week).then(function(){poly()})});\n  syncScores(false);\n  setInterval(async function(){await pull();checkRemoved();render();maybeSync();maybeLines()},10000);\n  setInterval(whoAmI,120000);   // pick up a role change or a revoked session\n}\n['nameIn','pwIn','phoneIn'].forEach(function(id){\n  document.getElementById(id).addEventListener('keydown',function(e){\n    if(e.key==='Enter')document.getElementById('join').click()})});\nboot();\n</script>\n";
const SESSION_DAYS = 220;
const MAX_FAILS = 8;
const LOCKOUT_MS = 15 * 60 * 1000;
const DK_LEN = 44;                      // base64 of 32 bytes

const J = (o, s, extra) => new Response(JSON.stringify(o), {
  status: s || 200,
  headers: Object.assign(
    { 'content-type': 'application/json', 'cache-control': 'no-store' }, extra || {})
});

const enc = new TextEncoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function sha(str) {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(str)));
}

/* Constant time, so a wrong key can't be narrowed down by timing. */
function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const token = () => b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, '');
const norm = n => String(n || '').trim();
const keyOf = n => norm(n).toLowerCase();

/* ------------------------- delta authorisation ------------------------- */

const S = v => JSON.stringify(v === undefined ? null : v);

/* The time deadline is enforced here too, not just in the page. It mirrors the
   client: midnight Pacific starting the main slate day -- the date carrying the
   most games. Without this, "locked" would be advisory and a stale tab or a
   crafted request could still write after the cutoff. */
const LOCK_TZ = 'America/Los_Angeles';
function tzOffsetMin(t) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: LOCK_TZ, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = {}; f.formatToParts(new Date(t)).forEach(x => { p[x.type] = x.value; });
  return (Date.UTC(+p.year, +p.month - 1, +p.day,
    p.hour === '24' ? 0 : +p.hour, +p.minute, +p.second) - t) / 60000;
}
function zonedMidnight(dateStr) {
  const p = dateStr.split('-').map(Number);
  const wall = Date.UTC(p[0], p[1] - 1, p[2], 0, 0, 0);
  try { let t = wall; for (let i = 0; i < 2; i++) t = wall - tzOffsetMin(t) * 60000; return t; }
  catch (e) { return wall + 8 * 36e5; }
}
/* A week may carry its own lock time, `lockAt` (epoch ms), in place of midnight before its
   main day. The Christmas slip uses it: picks lock at 9am Pacific on Christmas morning. */
const lockAtOf = w => (w && typeof w.lockAt === 'number' && isFinite(w.lockAt)) ? w.lockAt : null;
function weekPastDue(w) {
  if (lockAtOf(w) !== null) return Date.now() >= lockAtOf(w);
  const dates = (w && w.games || []).map(g => g.d || (g.ko ? String(g.ko).slice(0, 10) : null))
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d || ''));
  if (!dates.length) return false;
  const count = {};
  dates.forEach(d => { count[d] = (count[d] || 0) + 1; });
  const main = Object.keys(count).sort((a, b) => count[b] - count[a] || (a < b ? -1 : 1))[0];
  return Date.now() >= zonedMidnight(main);
}
function gameShut(g, w) {
  if (lockAtOf(w) !== null) return Date.now() >= lockAtOf(w);
  const d = g.d || (g.ko ? String(g.ko).slice(0, 10) : null);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return false;
  return Date.now() >= zonedMidnight(d);
}

/* Price a leg at the line it sits on. Returns 1 if the leg changed. A leg with
   no usable line is left exactly as it is. */
const numOrNull = v => (v !== null && v !== undefined && v !== '' && isFinite(Number(v))) ? Number(v) : null;
function priceLeg(leg, L) {
  if (!L) return 0;
  const sp = numOrNull(leg.s === 'a' ? L.as : L.hs);
  const pr = leg.t === 'ml' ? numOrNull(leg.s === 'a' ? L.am : L.hm) : numOrNull(leg.s === 'a' ? L.ao : L.ho);
  const op = leg.t === 'ml' ? numOrNull(leg.s === 'a' ? L.hm : L.am) : numOrNull(leg.s === 'a' ? L.ho : L.ao);
  if (sp === null || pr === null || op === null) return 0;
  if (leg.sp === sp && leg.pr === pr && leg.op === op) return 0;
  leg.sp = sp; leg.pr = pr; leg.op = op;
  return 1;
}

/* Server-side housekeeping that a member's browser may not do for another.
   A pick is NEVER removed because of anybody else: not because another member
   has not picked yet, and not because a game has kicked off. (Until 2026-11-08 a
   game that started before every member had a pick voided every pick on that
   game, and a new account with no pick yet wiped the whole Sunday slate.)
   `placed` records the moment every member first had a pick; it is for display. */
function reconcile(state) {
  let changed = 0;
  const names = (state.roster || []).map(r => r && r.n).filter(Boolean);
  Object.keys(state.weeks || {}).forEach(wk => {
    const w = state.weeks[wk];
    if (!w) return;
    w.picks = w.picks || {}; w.bo = w.bo || [];
    if (!w.placed && names.length && names.every(n => w.picks[n])) {
      w.placed = Date.now(); changed++;
    }
    /* A parlay is placed at the deadline, not when someone taps, so every leg
       tracks the current line until the week locks and then freezes. Done here
       because a member's browser may not rewrite another member's pick. */
    if (!weekPastDue(w) && !w.locked) {
      Object.keys(w.picks).forEach(n => { changed += priceLeg(w.picks[n], (w.lines || {})[w.picks[n].g]); });
      w.bo.forEach(b => { changed += priceLeg(b, (w.lines || {})[b.g]); });
      Object.keys(w.votes || {}).forEach(n => {
        const m = w.votes[n] || {};
        Object.keys(m).forEach(g => { if (m[g]) changed += priceLeg(m[g], (w.lines || {})[g]); });
      });
    }
  });
  /* A slip split off from a week owns its games. A browser still running an older
     page can write the whole published schedule back into the source week; take the
     claimed games out again unless somebody already holds one. */
  Object.keys(state.weeks || {}).forEach(k => {
    const x = state.weeks[k];
    if (!x || x.splitFrom === undefined || x.splitFrom === null) return;
    const src = state.weeks[x.splitFrom];
    if (!src || src === x) return;
    const claimed = new Set((x.games || []).map(g => g && g.id));
    const held = id => Object.keys(src.picks || {}).some(n => (src.picks[n] || {}).g === id)
      || (src.bo || []).some(b => b.g === id);
    const keep = (src.games || []).filter(g => !claimed.has(g.id) || held(g.id));
    if (keep.length !== (src.games || []).length) { src.games = keep; changed++; }
  });
  return changed;
}

/* ------------------------- one-time repairs -------------------------
   Each runs once, on the first request after it ships, against the stored
   board; the id is then written down so it never runs again. They are pure
   functions of the board so they can be tested against a copy of the real one. */

/* Split some games off a week into a slip of their own (Thanksgiving Thursday).
   The new week sits between two whole ones, so its key is fractional (11.5); it has
   its own picks, blackout and stake, and locks the night before its own day. Games,
   their lines and results move with it, and so does any pick or blackout already on
   them. Refuses, changing nothing, if the key is taken or a game is missing. */
/* Turn on the house rules of a slip: `noBlackout` (nobody can kill a selection)
   and `voting` (everybody votes on every game instead of making one pick, and the
   most-voted selection is the slip's leg; votes live in w.votes[name][game]). Changes nothing if
   the week is missing, already set, or already holds a blackout, since turning
   the rule on under an existing blackout would leave it orphaned. */
function setSlipRules(state, key, rules) {
  const w = (state.weeks || {})[key];
  if (!w) return { changed: 0, skipped: 'no week ' + key };
  if ((w.bo || []).length) return { changed: 0, skipped: 'week ' + key + ' already has a blackout' };
  let changed = 0;
  Object.keys(rules).forEach(k => { if (w[k] !== rules[k]) { w[k] = rules[k]; changed++; } });
  return { changed: changed ? 1 : 0, set: Object.keys(rules) };
}

function splitWeek(state, o) {
  const src = (state.weeks || {})[o.from];
  if (!src) return { changed: 0, skipped: 'week ' + o.from + ' not found' };
  if ((state.weeks || {})[o.key]) return { changed: 0, skipped: 'week ' + o.key + ' already exists' };
  const have = new Set((src.games || []).map(g => g.id));
  const missing = o.ids.filter(id => !have.has(id));
  if (missing.length) return { changed: 0, skipped: 'not in week ' + o.from + ': ' + missing.join(',') };
  const ids = new Set(o.ids);
  const nw = { stake: src.stake, locked: false, games: [], lines: {}, picks: {}, bo: [], res: {}, auto: false,
    label: o.label, splitFrom: Number(o.from) };
  nw.games = src.games.filter(g => ids.has(g.id));
  src.games = src.games.filter(g => !ids.has(g.id));
  o.ids.forEach(id => {
    if (src.lines && src.lines[id] !== undefined) { nw.lines[id] = src.lines[id]; delete src.lines[id]; }
    if (src.res && src.res[id] !== undefined) { nw.res[id] = src.res[id]; delete src.res[id]; }
  });
  const movedPicks = [], movedBo = [];
  Object.keys(src.picks || {}).forEach(n => {
    if (ids.has((src.picks[n] || {}).g)) { nw.picks[n] = src.picks[n]; delete src.picks[n]; movedPicks.push(n); }
  });
  src.bo = (src.bo || []).filter(b => { if (ids.has(b.g)) { nw.bo.push(b); movedBo.push(b.by); return false; } return true; });
  state.weeks[o.key] = nw;
  return { changed: 1, moved: nw.games.length, picks: movedPicks, blackouts: movedBo };
}

/* Give back every pick the old rule voided. The newest record per player wins
   (older ones are superseded and dropped). Anything that cannot be given back
   cleanly stays in `voided` untouched: the player has picked something since,
   someone else holds the game, the selection was blacked out, the game is gone,
   or there is no recorded price for it.

   A voided record keeps only who/what/when, not the price, and by the time of
   repair the week's lines have moved on (games under way carry live in-play
   prices), so the price cannot be read off the board. `prices` supplies it, keyed
   'week|game|side|type' -> {sp,pr,op}: the price Polymarket showed at the
   deadline (Sunday 00:00 PT), the same moment the board froze everyone's legs. */
function restoreVoidedPicks(state, prices) {
  prices = prices || {};
  const out = { restored: [], kept: [] };
  const names = new Set((state.roster || []).map(r => r && r.n));
  Object.keys(state.weeks || {}).forEach(wk => {
    const w = state.weeks[wk];
    if (!w || !Array.isArray(w.voided) || !w.voided.length) return;
    w.picks = w.picks || {}; w.bo = w.bo || [];
    const newest = {};
    w.voided.forEach(v => { if (v && v.n) newest[v.n] = v; });
    const left = [];
    Object.keys(newest).forEach(n => {
      const v = newest[n];
      const why = !names.has(n) ? 'not on the roster'
        : w.picks[n] ? 'has picked since'
        : !(w.games || []).some(g => g.id === v.g) ? 'game is gone'
        : Object.keys(w.picks).some(m => w.picks[m].g === v.g) ? 'someone else holds the game'
        : w.bo.some(b => b.g === v.g && b.s === v.s && b.t === v.t) ? 'selection was blacked out'
        : null;
      const leg = { g: v.g, s: v.s, t: v.t };
      const pr = prices[wk + '|' + v.g + '|' + v.s + '|' + v.t];
      const priced = !!pr && ['sp', 'pr', 'op'].every(k => typeof pr[k] === 'number' && isFinite(pr[k]));
      if (priced) { leg.sp = pr.sp; leg.pr = pr.pr; leg.op = pr.op; }
      if (why || !priced) { left.push(v); out.kept.push({ week: wk, n: n, g: v.g, why: why || 'no recorded price' }); return; }
      leg.at = v.at;
      w.picks[n] = leg;
      out.restored.push({ week: wk, n: n, g: v.g });
    });
    if (left.length) w.voided = left; else delete w.voided;
  });
  out.changed = out.restored.length;
  return out;
}

/* Fold one player into another: every pick, blackout (as the one who played it
   and as the one it hit) and voided record moves to `to`, and `from` leaves the
   roster. `to` keeps its place in the roster order of whichever came first and
   its phone number (or takes `from`'s if it has none). Refuses, changing nothing,
   if both hold a pick or a blackout in the same week. */
function mergePlayer(state, from, to) {
  const roster = state.roster || [];
  const iF = roster.findIndex(r => r && r.n === from), iT = roster.findIndex(r => r && r.n === to);
  if (from === to) return { changed: 0, skipped: 'same player' };
  if (iF < 0) return { changed: 0, skipped: from + ' is not on the roster' };
  if (iT < 0) return { changed: 0, skipped: to + ' is not on the roster' };
  const weeks = state.weeks || {};
  for (const wk of Object.keys(weeks)) {
    const w = weeks[wk]; if (!w) continue;
    if (w.picks && w.picks[from] && w.picks[to]) return { changed: 0, skipped: 'both have a pick in week ' + wk };
    if (w.votes && w.votes[from] && w.votes[to]) return { changed: 0, skipped: 'both have votes in week ' + wk };
    const by = n => (w.bo || []).some(b => b && b.by === n);
    if (by(from) && by(to)) return { changed: 0, skipped: 'both played a blackout in week ' + wk };
  }
  let moved = 0;
  Object.keys(weeks).forEach(wk => {
    const w = weeks[wk]; if (!w) return;
    if (w.picks && w.picks[from]) { w.picks[to] = w.picks[from]; delete w.picks[from]; moved++; }
    if (w.votes && w.votes[from]) { w.votes[to] = w.votes[from]; delete w.votes[from]; moved++; }
    (w.bo || []).forEach(b => {
      if (!b) return;
      if (b.by === from) { b.by = to; moved++; }
      if (b.on === from) { b.on = to; moved++; }
    });
    (w.voided || []).forEach(v => { if (v && v.n === from) { v.n = to; moved++; } });
  });
  const keep = Object.assign({}, roster[iT]);
  if (!keep.p && roster[iF].p) keep.p = roster[iF].p;
  const at = Math.min(iF, iT);
  state.roster = roster.filter((r, i) => i !== iF && i !== iT);
  state.roster.splice(at, 0, keep);
  return { changed: moved + 1, moved: moved };
}

/* The order matters: merge first, so the restored pick lands on the right name
   and the roster is the real one when the slip is checked. */
/* Week 9 prices at the Sunday 00:00 PT deadline, read from Polymarket's price
   history (the method reproduced all 15 stored picks of weeks 6-8 exactly). */
const WEEK9_DEADLINE_PRICES = {
  '9|nyj-kc|h|spread': { sp: -8.5, pr: -102, op: 102 },
  '9|cle-no|a|spread': { sp: 3.5, pr: -106, op: 106 },
  '9|lar-was|a|ml': { sp: -4.5, pr: -199, op: 199 },
  '9|den-car|a|spread': { sp: -2.5, pr: -111, op: 111 },
  '9|gb-ne|a|spread': { sp: 3.5, pr: -111, op: 111 }
};
/* Added back after the wipe. The week 9 blackouts were removed without a record, so
   they were read from the database's own history (point-in-time recovery, Saturday
   23:30 PT, before the wipe) and are restored exactly as they were. Moataz's
   Bills-Vikings blackout was never removed (a Monday game). */
const WEEK9_BLACKOUTS = [{"by": "Roby", "on": null, "g": "ari-sea", "s": "h", "t": "spread", "sp": -8.5, "pr": 102, "op": -102, "at": 1794093009561}, {"by": "Justin", "on": null, "g": "dal-ind", "s": "h", "t": "spread", "sp": 4.5, "pr": -102, "op": 102, "at": 1794103512926}, {"by": "Sherif", "on": null, "g": "tb-chi", "s": "a", "t": "spread", "sp": 5.5, "pr": 111, "op": -111, "at": 1794104235773}];
/* The picks restored earlier carry the time of the wipe; these are the times they were really made. */
const WEEK9_PICK_TIMES = {"David C|den-car|a|spread": 1794089007419, "Roby|gb-ne|a|spread": 1794093003823, "Moataz|nyj-kc|h|spread": 1794103215806, "Justin|cle-no|a|spread": 1794103502891, "Sherif|lar-was|a|ml": 1794104110507};

function restoreBlackouts(state, list, week) {
  const out = { restored: [], kept: [], changed: 0 };
  const w = (state.weeks || {})[week];
  if (!w) return Object.assign(out, { skipped: 'week ' + week + ' not found' });
  w.bo = w.bo || [];
  const names = (state.roster || []).map(r => r && r.n);
  (list || []).forEach(b => {
    let why = null;
    if (names.indexOf(b.by) < 0) why = 'not on the roster';
    else if (w.bo.some(x => x.by === b.by && x.g === b.g && x.s === b.s && x.t === b.t)) why = 'already there';
    else if (w.bo.some(x => x.by === b.by)) why = 'already has a blackout this week';
    else if (!(w.games || []).some(g => g.id === b.g)) why = 'game is gone';
    if (why) { out.kept.push({ week: week, by: b.by, g: b.g, why: why }); return; }
    w.bo.push(Object.assign({}, b)); out.restored.push({ week: week, by: b.by, g: b.g }); out.changed++;
  });
  return out;
}

function restorePickTimes(state, times, week) {
  const out = { fixed: [], changed: 0 };
  const w = (state.weeks || {})[week];
  if (!w) return out;
  Object.keys(times || {}).forEach(k => {
    const f = k.split('|'), p = (w.picks || {})[f[0]];
    if (p && p.g === f[1] && p.s === f[2] && p.t === f[3] && p.at !== times[k]) { p.at = times[k]; out.fixed.push(f[0]); out.changed++; }
  });
  return out;
}

const REPAIRS = [
  { id: '2026-11-08-merge-david', run: st => mergePlayer(st, 'David', 'David C') },
  { id: '2026-11-08-restore-voided-picks', run: st => restoreVoidedPicks(st, WEEK9_DEADLINE_PRICES) },
  { id: '2026-11-08-restore-blackouts', run: st => restoreBlackouts(st, WEEK9_BLACKOUTS, 9) },
  { id: '2026-11-08-restore-pick-times', run: st => restorePickTimes(st, WEEK9_PICK_TIMES, 9) },
  { id: '2026-11-24-thanksgiving-slip', run: st => splitWeek(st, { from: 12, key: '11.5', label: 'Thanksgiving', ids: ['chi-det', 'phi-dal', 'kc-buf'] }) },
  { id: '2026-11-24-thanksgiving-rules', run: st => setSlipRules(st, '11.5', { noBlackout: true, voting: true }) },
  { id: '2026-12-24-christmas-slip', run: st => splitWeek(st, { from: 16, key: '15.5', label: 'Christmas', ids: ['gb-chi', 'buf-den', 'lar-sea'] }) },
  { id: '2026-12-24-christmas-rules', run: st => setSlipRules(st, '15.5', { noBlackout: true, voting: true }) },
  /* Christmas Day picks lock at 9:00 AM Pacific on Dec 25 (17:00 UTC) rather than at midnight. */
  { id: '2026-12-24-christmas-lock', run: st => setSlipRules(st, '15.5', { lockAt: Date.UTC(2026, 11, 25, 17, 0, 0) }) },
  /* Moved on Christmas morning: lock at 9:45 AM Pacific (17:45 UTC) instead. */
  { id: '2026-12-25-christmas-lock-945', run: st => setSlipRules(st, '15.5', { lockAt: Date.UTC(2026, 11, 25, 17, 45, 0) }) }
];

/* Returns null if the change is allowed, otherwise the reason to show. */
/* A blackout that killed another player's pick is final. True if one of
   `before` is gone, or altered in who/what/whom, in `after`. */
function finalDropped(before, after) {
  return (before || []).some(b => b.on && b.on !== b.by
    && !(after || []).some(x => x.by === b.by && x.g === b.g && x.s === b.s && x.t === b.t && x.on === b.on));
}
/* Blackouts present in B that were not in A: what a write adds. On a slip that
   carries `noBlackout` any addition is refused, by anyone. */
function newBlackouts(A, B) {
  const had = new Set((A.bo || []).map(b => S(b)));
  return (B.bo || []).filter(b => !had.has(S(b)));
}

function authorize(prev, next, user) {
  if (!prev) return null;                       // first write bootstraps the board
  const who = user.name;

  /* Moderators keep their admin powers after a lock -- fixing scores, removing
     someone, correcting a leg. What they do not get is a later deadline than
     everyone else for their OWN pick, since the moderator is also a player. */
  if (user.role === 'mod') {
    for (const wk of Object.keys(next.weeks || {})) {
      const A = (prev.weeks || {})[wk], B = (next.weeks || {})[wk];
      if (!A || !B) continue;
      if (B.noBlackout && newBlackouts(A, B).length) return 'No blackouts on this slip';
      if (finalDropped((A.bo || []).filter(b => b.by === who), (B.bo || []).filter(b => b.by === who)))
        return 'A blackout that killed someone\'s pick cannot be taken back';
      if (!weekPastDue(B) && !(A.locked && B.locked)) continue;
      if (S((A.picks || {})[who]) !== S((B.picks || {})[who]))
        return 'That week is locked, even for you';
      if (S((A.votes || {})[who]) !== S((B.votes || {})[who]))
        return 'That week is locked, even for you';
      if (S((A.bo || []).filter(b => b.by === who)) !== S((B.bo || []).filter(b => b.by === who)))
        return 'That week is locked, even for you';
    }
    return null;
  }

  /* A member may add themselves on sign-up and edit their own phone number,
     and nothing else. Blocking the roster wholesale meant everyone but the
     moderator signed up successfully and then never appeared on the board. */
  if (S(prev.roster) !== S(next.roster)) {
    const before = (prev.roster || []), after = (next.roster || []);
    const others = r => S((r || []).filter(x => x && x.n !== who));
    if (others(before) !== others(after))
      return 'Only a moderator can change other players';
    const mineAfter = after.filter(x => x && x.n === who);
    if (mineAfter.length > 1) return 'Duplicate roster entry';
    if (!mineAfter.length) return 'Only a moderator can remove someone';
    const keys = Object.keys(mineAfter[0]);
    if (keys.some(k => k !== 'n' && k !== 'p'))
      return 'A roster entry holds a name and a number';
  }

  const weeks = new Set([...Object.keys(prev.weeks || {}), ...Object.keys(next.weeks || {})]);
  for (const wk of weeks) {
    const A = (prev.weeks || {})[wk], B = (next.weeks || {})[wk];
    /* Loading the published schedule creates week entries, and any member's
       browser does that. What they may add is a bare slate: games only, no
       picks, no lines, no results. Anything else is still moderator work. */
    if (!A && B) {
      const bare = !Object.keys(B.picks || {}).length
        && !Object.keys(B.votes || {}).length
        && !(B.bo || []).length
        && !Object.keys(B.res || {}).length
        && !Object.keys(B.lines || {}).length
        && !B.locked;
      const wellFormed = (B.games || []).length
        && (B.games || []).every(g => g && g.id && Array.isArray(g.a) && Array.isArray(g.h));
      if (!bare || !wellFormed) return 'Only a moderator can add a week';
      continue;
    }
    if (A && !B) return 'Only a moderator can delete a week';
    if (S(A) === S(B)) continue;

    /* Filling in a week that had no games is just loading the schedule, and
       any member's browser may do it. Editing a slate that already exists
       stays with moderators. */
    if (S(A.games) !== S(B.games)) {
      const had = (A.games || []).length;
      if (had) {
        /* The published schedule shifts -- kickoff times are finalised, a game
           is added -- and every member's browser refreshes it. Refusing that
           also refused the pick riding along in the same write, which is what
           stopped a member picking at all. The schedule is public data, not a
           competitive lever, so a member may apply it provided the result is
           well formed and orphans nobody's pick. */
        const bad = (B.games || []).some(g => !g || !g.id || !Array.isArray(g.a) || !Array.isArray(g.h));
        if (bad) return 'That slate is malformed';
        if (!(B.games || []).length) return 'Only a moderator can clear the slate';
        const ids = new Set((B.games || []).map(g => g.id));
        const orphan = Object.keys(B.picks || {}).some(n => !ids.has((B.picks[n] || {}).g))
          || Object.keys(B.votes || {}).some(n => Object.keys(B.votes[n] || {}).some(g => !ids.has(g)))
          || (B.bo || []).some(b => !ids.has(b.g));
        if (orphan) return 'Only a moderator can remove a game someone is on';
        continue;
      }
      if (!(B.games || []).length) return 'Only a moderator can clear the slate';
      const bad = (B.games || []).some(g => !g || !g.id || !Array.isArray(g.a) || !Array.isArray(g.h));
      if (bad) return 'That slate is malformed';
      if (B.lines && S(B.lines) !== S(A.lines || {})) return 'Only a moderator can set lines with a slate';
    }
    if (A.label !== B.label) return 'Only a moderator can name a week';
    if (lockAtOf(A) !== lockAtOf(B)) return 'Only a moderator can change the lock time';
    if (!!A.noBlackout !== !!B.noBlackout || !!A.voting !== !!B.voting)
      return 'Only a moderator can change the rules of a slip';
    if (S(A.res) !== S(B.res)) return 'Only a moderator can change scores';
    if (A.locked !== B.locked) return 'Only a moderator can lock or unlock a week';
    if (A.stake !== B.stake) return 'Only a moderator can change the stake';
    if (A.locked && B.locked) return 'That week is locked';
    if (weekPastDue(B)) return 'Picks for that week are locked';

    if (JSON.stringify(A.voided || []) !== JSON.stringify(B.voided || []))
      return 'The board manages voided picks itself';
    if (A.placed !== B.placed) return 'The board manages the slip itself';

    const myBefore = (A.bo || []).filter(b => b.by === who);
    const myAfter = (B.bo || []).filter(b => b.by === who);
    if (S((A.bo || []).filter(b => b.by !== who)) !== S((B.bo || []).filter(b => b.by !== who)))
      return 'You can only change your own blackout';
    if (myAfter.length > 1) return 'One blackout each per week';
    if (B.noBlackout && newBlackouts(A, B).length) return 'No blackouts on this slip';

    const added = myAfter.filter(b => !myBefore.some(x => S(x) === S(b)));
    const dropped = myBefore.filter(b => !myAfter.some(x => S(x) === S(b)));
    if (finalDropped(myBefore, myAfter))
      return 'A blackout that killed someone\'s pick cannot be taken back';
    const hits = sel => added.concat(dropped)
      .some(b => b.g === sel.g && b.s === sel.s && b.t === sel.t);

    const names = new Set([...Object.keys(A.picks || {}), ...Object.keys(B.picks || {})]);
    for (const n of names) {
      const a = (A.picks || {})[n], b = (B.picks || {})[n];
      if (S(a) === S(b)) continue;
      if (n === who) continue;                             // your own leg, always fine
      /* A blackout voids the holder's leg, and undoing one restores it. Both
         touch somebody else's pick, but only for the exact selection involved. */
      if (!b && a && hits(a)) continue;
      if (b && !a && hits(b)) continue;
      return 'You can only change your own pick';
    }
    /* Votes: a member changes their own, on a slip that takes votes, on games still to come. */
    if (S(A.votes) !== S(B.votes)) {
      if (!B.voting) return 'That slip does not take votes';
      const vn = new Set([...Object.keys(A.votes || {}), ...Object.keys(B.votes || {})]);
      for (const n of vn) {
        if (n === who) continue;
        if (S((A.votes || {})[n]) !== S((B.votes || {})[n])) return 'You can only change your own vote';
      }
      const av = (A.votes || {})[who] || {}, bv = (B.votes || {})[who] || {};
      const gids = new Set([...Object.keys(av), ...Object.keys(bv)]);
      const have = new Set((B.games || []).map(g => g.id));
      for (const gid of gids) {
        if (S(av[gid]) === S(bv[gid])) continue;
        if (bv[gid] && !have.has(gid)) return 'That game is not on this slip';
        const g = (B.games || []).filter(x => x.id === gid)[0] || (A.games || []).filter(x => x.id === gid)[0];
        if (g && gameShut(g, B)) return 'That game has already come around';
      }
    }
    const mine = (B.picks || {})[who];
    if (mine && JSON.stringify(mine) !== JSON.stringify((A.picks || {})[who])) {
      const g = (B.games || []).filter(x => x.id === mine.g)[0];
      if (g && gameShut(g, B)) return 'That game has already come around';
    }
    for (const b of added) {
      const g = (B.games || []).filter(x => x.id === b.g)[0];
      if (g && gameShut(g, B)) return 'That game has already come around';
    }
  }
  return null;
}

/* ------------------------------ the object ----------------------------- */

export class Board {
  constructor(state) { this.state = state; }
  s(k) { return this.state.storage.get(k); }
  p(k, v) { return this.state.storage.put(k, v); }

  /* Run any one-time repairs that have not run yet. The board before the
     repair is kept under `backup:<id>` so a repair can always be undone by hand. */
  async repair() {
    if (this.repaired) return;
    const done = (await this.s('repairs')) || [];
    const todo = REPAIRS.filter(r => done.indexOf(r.id) < 0);
    if (!todo.length) { this.repaired = true; return; }
    const cur = await this.board();
    if (!cur.value) return;                       // nothing stored yet: try again later
    let obj = null; try { obj = JSON.parse(cur.value); } catch (e) { return; }
    const log = (await this.s('repairLog')) || [];
    let changed = 0;
    for (const r of todo) {
      const before = JSON.stringify(obj);
      let res; try { res = r.run(obj) || {}; } catch (e) { res = { changed: 0, error: String(e && e.message || e) }; if (before !== JSON.stringify(obj)) obj = JSON.parse(before); }
      if (res.changed) { await this.p('backup:' + r.id, cur); changed++; }
      log.push({ id: r.id, at: Date.now(), result: res });
    }
    if (changed) {
      reconcile(obj);
      await this.p('board', { version: cur.version + 1, value: JSON.stringify(obj), at: Date.now() });
    }
    await this.p('repairLog', log.slice(-40));
    await this.p('repairs', done.concat(todo.map(r => r.id)));
    this.repaired = true;
  }

  async users() { return (await this.s('users')) || {}; }
  async board() { return (await this.s('board')) || { version: 0, value: null }; }

  async session(req) {
    const raw = (req.headers.get('cookie') || '').match(/(?:^|;\s*)sid=([^;]+)/);
    if (!raw) return null;
    const sess = (await this.s('sessions')) || {};
    const s = sess[raw[1]];
    if (!s || s.exp < Date.now()) return null;
    const u = (await this.users())[s.k];
    return u ? { name: u.name, role: u.role, k: s.k } : null;
  }

  async fetch(req) {
    await this.repair();
    const url = new URL(req.url);
    const path = url.pathname;
    const body = req.method === 'POST' || req.method === 'PUT'
      ? await req.json().catch(() => ({})) : {};

    /* ---- accounts ---- */
    /* The client needs the salt before it can derive a key. For an unknown
       name we return a stable fake derived from a server secret, so this
       cannot be used to discover who has an account. */
    if (path === '/auth/salt') {
      const k = keyOf(url.searchParams.get('name'));
      const users = await this.users();
      if (users[k]) return J({ salt: users[k].salt });
      let secret = await this.s('secret');
      if (!secret) { secret = b64(crypto.getRandomValues(new Uint8Array(32))); await this.p('secret', secret); }
      return J({ salt: (await sha(secret + '|' + k)).slice(0, 24) });
    }

    if (path === '/auth/register') {
      const name = norm(body.name), k = keyOf(name);
      const salt = String(body.salt || ''), dk = String(body.dk || '');
      if (name.length < 2 || name.length > 14) return J({ error: 'Name must be 2 to 14 characters' }, 400);
      if (dk.length !== DK_LEN || salt.length < 16) return J({ error: 'Bad sign-up request' }, 400);
      const users = await this.users();
      if (users[k]) return J({ error: 'That name is taken. Sign in instead, or pick another.' }, 409);
      const first = Object.keys(users).length === 0;
      users[k] = { name, salt, hash: await sha(dk), role: first ? 'mod' : 'member',
        phone: norm(body.phone), at: Date.now() };
      await this.p('users', users);
      return this.grant(k, users[k]);
    }

    if (path === '/auth/login') {
      const k = keyOf(body.name), dk = String(body.dk || '');
      const users = await this.users();
      const u = users[k];
      const fails = (await this.s('fails')) || {};
      const f = fails[k];
      if (f && f.n >= MAX_FAILS && Date.now() - f.at < LOCKOUT_MS)
        return J({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
      if (!u) return J({ error: 'No account with that name' }, 401);
      const hash = await sha(dk);
      if (!sameHash(hash, u.hash)) {
        fails[k] = { n: (f && Date.now() - f.at < LOCKOUT_MS ? f.n : 0) + 1, at: Date.now() };
        await this.p('fails', fails);
        return J({ error: 'Wrong password' }, 401);
      }
      delete fails[k]; await this.p('fails', fails);
      return this.grant(k, u);
    }

    if (path === '/auth/me') {
      const u = await this.session(req);
      return J(u ? { name: u.name, role: u.role } : { name: null });
    }

    if (path === '/auth/logout') {
      const raw = (req.headers.get('cookie') || '').match(/(?:^|;\s*)sid=([^;]+)/);
      if (raw) { const s = (await this.s('sessions')) || {}; delete s[raw[1]]; await this.p('sessions', s); }
      return J({ ok: true }, 200, { 'set-cookie': 'sid=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0' });
    }

    /* ---- moderator tools ---- */
    if (path === '/export') {
      const me = await this.session(req);
      if (!me || me.role !== 'mod') return J({ error: 'Moderators only' }, 403);
      const users = await this.users();
      const board = await this.board();
      /* Accounts are listed by name and role only. Password material is never
         exported -- if it were ever restored elsewhere it would be a second
         copy of everyone's credentials sitting in a downloads folder. */
      return J({ exported: new Date().toISOString(), board: board,
        accounts: Object.keys(users).map(k => ({ name: users[k].name, role: users[k].role })) });
    }

    if (path === '/auth/members') {
      const me = await this.session(req);
      if (!me || me.role !== 'mod') return J({ error: 'Moderators only' }, 403);
      const users = await this.users();
      return J({
        members: Object.keys(users).map(k => ({ key: k, name: users[k].name, role: users[k].role }))
      });
    }

    if (path === '/auth/admin') {
      const me = await this.session(req);
      if (!me || me.role !== 'mod') return J({ error: 'Moderators only' }, 403);
      const users = await this.users();
      const k = keyOf(body.name);
      const target = users[k];
      if (!target) return J({ error: 'No such member' }, 404);

      if (body.action === 'role') {
        if (k === me.k) return J({ error: 'You cannot change your own role' }, 400);
        target.role = body.role === 'mod' ? 'mod' : 'member';
        await this.p('users', users);
        return J({ ok: true });
      }
      if (body.action === 'delete') {
        if (k === me.k) return J({ error: 'You cannot delete your own account' }, 400);
        delete users[k];
        await this.p('users', users);
        const sess = (await this.s('sessions')) || {};
        Object.keys(sess).forEach(t => { if (sess[t].k === k) delete sess[t]; });
        await this.p('sessions', sess);      // log them out everywhere at once
        return J({ ok: true });
      }
      if (body.action === 'password') {
        const salt = String(body.salt || ''), dk = String(body.dk || '');
        if (dk.length !== DK_LEN || salt.length < 16) return J({ error: 'Bad reset request' }, 400);
        target.salt = salt; target.hash = await sha(dk);
        await this.p('users', users);
        const sess = (await this.s('sessions')) || {};
        Object.keys(sess).forEach(t => { if (sess[t].k === k) delete sess[t]; });
        await this.p('sessions', sess);          // old sessions die with the old password
        return J({ ok: true });
      }
      return J({ error: 'Unknown action' }, 400);
    }

    /* ---- board state ---- */
    if (path === '/state' && req.method === 'GET') {
      /* Closures are applied on read too, so a board nobody has written to
         still voids a leg the moment that game comes around. */
      const cur = await this.board();
      if (!cur.value) return J(cur);
      let obj; try { obj = JSON.parse(cur.value); } catch (e) { return J(cur); }
      if (reconcile(obj)) {
        const next = { version: cur.version + 1, value: JSON.stringify(obj), at: Date.now() };
        await this.p('board', next);
        return J(next);
      }
      return J(cur);
    }

    if (path === '/state' && req.method === 'PUT') {
      const me = await this.session(req);
      if (!me) return J({ error: 'Log in first' }, 401);
      if (typeof body.value !== 'string') return J({ error: 'value must be a string' }, 400);
      if (body.value.length > 2000000) return J({ error: 'too large' }, 413);

      const cur = await this.board();
      if (typeof body.version === 'number' && body.version !== cur.version)
        return J({ error: 'conflict', version: cur.version, value: cur.value }, 409);

      let prev = null, next = null;
      try { prev = cur.value ? JSON.parse(cur.value) : null; } catch (e) { prev = null; }
      try { next = JSON.parse(body.value); } catch (e) { return J({ error: 'value is not JSON' }, 400); }

      const denied = authorize(prev, next, me);
      if (denied) return J({ error: denied, version: cur.version, value: cur.value }, 403);

      reconcile(next);          // apply closures before storing, not after
      const rec = { version: cur.version + 1, value: JSON.stringify(next), at: Date.now() };
      await this.p('board', rec);
      return J({ version: rec.version });
    }

    /* Scores are fetched outside the object and applied here, so a slow network
       call never holds the lock. */
    /* Lines are fetched outside the object and applied here, as scores are, so
       the network call never holds the lock. A line only lands on a week that
       is still to be played, so a cron run can never rewrite a settled price. */
    if (path === '/apply-lines' && req.method === 'POST') {
      const lines = body.lines || {};
      const cur = await this.board();
      if (!cur.value) return J({ ok: false, reason: 'no state yet' });
      let obj; try { obj = JSON.parse(cur.value); } catch (e) { return J({ ok: false, reason: 'unparseable' }); }
      let n = 0;
      Object.keys(lines).forEach(wk => {
        const w = (obj.weeks || {})[wk];
        if (!w) return;
        if (weekPastDue(w) || w.locked) return;          // played or locked: leave it
        w.lines = w.lines || {};
        Object.keys(lines[wk]).forEach(id => {
          if (!(w.games || []).some(g => g.id === id)) return;   // unknown game
          const prev = w.lines[id] || {};
          if (prev.src === 'manual') return;              // never overwrite a hand-set line
          const next = lines[wk][id];
          /* Only write when a number actually moved. The timestamp always
             differs, so comparing whole objects would rewrite the board on
             every run and force every open client to re-pull for nothing. */
          const same = ['as','hs','ao','ho','am','hm','ssrc','msrc']
            .every(k => next[k] === undefined || prev[k] === next[k]);
          if (same) return;
          w.lines[id] = Object.assign({}, prev, next);
          n++;
        });
      });
      if (n) await this.p('board', { version: cur.version + 1, value: JSON.stringify(obj), at: Date.now() });
      return J({ ok: true, changed: n });
    }
    if (path === '/apply-scores' && req.method === 'POST') {
      const found = body.found || {};
      const cur = await this.board();
      if (!cur.value) return J({ ok: false, reason: 'no state yet' });
      let obj; try { obj = JSON.parse(cur.value); } catch (e) { return J({ ok: false, reason: 'unparseable' }); }
      let n = 0;
      Object.keys(obj.weeks || {}).forEach(wk => {
        const w = obj.weeks[wk];
        (w.games || []).forEach(g => {
          const f = found[g.a[0] + '@' + g.h[0]];
          if (!f) return;
          w.res = w.res || {};
          if (w.res[g.id] && w.res[g.id].a != null) return;   // never overwrite a hand-entered score
          w.res[g.id] = { a: f.a, h: f.h };
          n++;
        });
      });
      if (n) await this.p('board', { version: cur.version + 1, value: JSON.stringify(obj), at: Date.now() });
      return J({ ok: true, changed: n });
    }

    return J({ error: 'not found' }, 404);
  }

  async grant(k, u) {
    const t = token();
    const sess = (await this.s('sessions')) || {};
    const now = Date.now();
    Object.keys(sess).forEach(x => { if (sess[x].exp < now) delete sess[x]; });
    sess[t] = { k, exp: now + SESSION_DAYS * 864e5 };
    await this.p('sessions', sess);
    return J({ name: u.name, role: u.role }, 200, {
      'set-cookie': 'sid=' + t + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=' + (SESSION_DAYS * 86400)
    });
  }
}

/* ------------------------------- scores -------------------------------- */

const ESPN_AB = { WSH: 'WAS', LA: 'LAR' };
const gameDate = g => g.d || (g.ko ? String(g.ko).slice(0, 10) : null);

function pending(state) {
  const out = [], now = Date.now();
  Object.keys(state.weeks || {}).forEach(wk => {
    const w = state.weeks[wk];
    (w.games || []).forEach(g => {
      const d = gameDate(g);
      if (!d) return;
      const r = (w.res || {})[g.id];
      if (r && r.a != null && r.h != null) return;
      if (Date.parse(d + 'T00:00:00Z') > now) return;
      out.push({ wk, g, d });
    });
  });
  return out;
}

async function fetchFinals(dates) {
  const strip = s => s.replace(/-/g, '');
  const range = strip(dates[0]) + '-' + strip(dates[dates.length - 1]);
  const r = await proxy(
    'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?limit=1000&dates=' + range);
  if (!r.ok) throw new Error('espn ' + r.status);
  const j = await r.json();
  const found = {};
  (j.events || []).forEach(e => {
    const c = (e.competitions || [])[0];
    if (!c) return;
    const st = e.status || c.status || {};
    if (!(st.type && st.type.completed)) return;
    const cs = c.competitors || [];
    const home = cs.filter(x => x.homeAway === 'home')[0];
    const away = cs.filter(x => x.homeAway === 'away')[0];
    if (!home || !away) return;
    const ab = t => {
      const v = ((t.team && t.team.abbreviation) || '').toUpperCase();
      return ESPN_AB[v] || v;
    };
    const a = parseInt(away.score, 10), h = parseInt(home.score, 10);
    if (isNaN(a) || isNaN(h)) return;
    found[ab(away) + '@' + ab(home)] = { a, h };
  });
  return found;
}

const stub = env => env.BOARD.get(env.BOARD.idFromName('the-board'));

async function syncScores(env) {
  const s = stub(env);
  const cur = await (await s.fetch('https://do/state')).json();
  if (!cur.value) return { ok: false, reason: 'no state yet' };
  let state; try { state = JSON.parse(cur.value); } catch (e) { return { ok: false, reason: 'unparseable' }; }
  const need = pending(state);
  if (!need.length) return { ok: true, changed: 0, reason: 'nothing pending' };
  const found = await fetchFinals(need.map(n => n.d).sort());
  const r = await s.fetch('https://do/apply-scores', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ found })
  });
  return r.json();
}

/* ESPN's site.api rejects a bare custom User-Agent with 403, and rejects
   browser strings too -- sending Chrome's UA is the one change guaranteed to
   stay blocked. What it accepts is an agent that identifies the client and
   links to it, or a plain library default. We try in that order and remember
   which worked, so a future change on their side shows up in diagnostics
   rather than as an empty board. */
const AGENTS = [
  'parlay-board/1.0 (+https://github.com/parlay-board)',
  'curl/8.7.1',
  'python-requests/2.32.3'
];
let goodAgent = 0;
/* Workers cap the outbound requests one invocation may make, so the cron counts
   them and stops starting new weeks before it hits the cap. */
let subreq = 0;

/* ---- Side bets: fantasy points ------------------------------------------
   Only these players can be asked for, so the endpoint is not an open proxy. */
const SIDE_PLAYERS = { '4429096': 'Blake Corum', '4374302': 'Amon-Ra St. Brown' };

/* The weekly stat lines for the side-bet players come from nflverse's published player stats
   (one CSV a season, built from the NFL's own play-by-play). ESPN's stat hosts refuse requests from
   Cloudflare, and nflverse agrees with ESPN on every figure checked, first downs included.
   A game appears once it is over (the file is rebuilt after games finish). */
const SIDE_GSIS = { '4429096': '00-0039738', '4374302': '00-0036963' };   // ESPN id (headshots) -> nflverse player_id
const SIDE_URL = s => 'https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_' + s + '.csv';
const SIDE_COLS = ['player_id', 'season', 'week', 'season_type', 'game_id', 'team', 'opponent_team', 'carries', 'rushing_yards', 'rushing_tds',
  'rushing_first_downs', 'rushing_40', 'rushing_fumbles_lost', 'receptions', 'receiving_yards', 'receiving_tds', 'receiving_first_downs', 'receiving_40', 'receiving_fumbles_lost'];
function csvSplit(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
/* One player's regular-season rows, by week. Only his own lines are parsed: the file is 5 MB and the
   Worker needs a few dozen of them. A missing column is an error (the format changed), never a zero. */
function nflverseRows(text, gsis) {
  text = String(text || '');
  const nl = text.indexOf('\n');
  if (nl < 0) throw new Error('feed format changed');
  const ix = {};
  csvSplit(text.slice(0, nl).replace(/\r$/, '')).forEach((h, i) => { ix[h] = i; });
  SIDE_COLS.forEach(c => { if (!(c in ix)) throw new Error('feed format changed'); });
  if (ix.player_id !== 0) throw new Error('feed format changed');          // rows are found by their first column
  const num = (f, k) => { const n = Number(f[ix[k]]); return isFinite(n) && f[ix[k]] !== '' ? n : 0; };
  const rows = {}, key = '\n' + gsis + ',';
  let pos = text.indexOf(key);
  while (pos >= 0) {
    let end = text.indexOf('\n', pos + 1);
    const line = text.slice(pos + 1, end < 0 ? text.length : end).replace(/\r$/, '');
    const f = csvSplit(line), wk = Number(f[ix.week]);
    if (f[ix.player_id] === gsis && f[ix.season_type] === 'REG' && isFinite(wk) && wk > 0 && !rows[wk]) {
      const tail = String(f[ix.game_id] || '').split('_').pop();
      rows[wk] = {
        week: wk, date: '', opp: String(f[ix.opponent_team] || ''), home: !!tail && String(f[ix.team]) === tail,
        result: '', final: true, score: '',
        rec: num(f, 'receptions'), recYds: num(f, 'receiving_yards'), recTd: num(f, 'receiving_tds'), recFd: num(f, 'receiving_first_downs'),
        rushAtt: num(f, 'carries'), rushYds: num(f, 'rushing_yards'), rushTd: num(f, 'rushing_tds'), rushFd: num(f, 'rushing_first_downs'),
        rush40: num(f, 'rushing_40'), rec40: num(f, 'receiving_40'), rushTd40: 0, recTd40: 0, td40Pending: false,
        team: String(f[ix.team] || ''),
        fumLost: num(f, 'rushing_fumbles_lost') + num(f, 'receiving_fumbles_lost') + ('sack_fumbles_lost' in ix ? num(f, 'sack_fumbles_lost') : 0)
      };
    }
    if (end < 0) break;
    pos = text.indexOf(key, end);
  }
  return rows;
}
/* The league pays a bonus for a touchdown of 40 or more yards, and the weekly file only counts plays of 40+
   yards, not which of them were touchdowns. So for a game where he scored AND had a 40+ yard play, ESPN's
   scoring plays ("Amon-Ra St. Brown 56 Yd pass from ...") say how long each touchdown was. Finished games
   never change, so an answer is kept; a failed lookup is flagged and tried again on the next refresh. */
const td40Memo = new Map();
const espnAbbr = a => ({ LA: 'LAR', WAS: 'WSH' }[a] || a);
async function td40Of(name, team, opp, season, wk) {
  const g = async url => { const r = await proxy(url); if (!r.ok) throw new Error(r.status + ' espn'); return r.json(); };
  const sb = await g('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?week=' + wk + '&seasontype=2&dates=' + season);
  const want = [espnAbbr(team), espnAbbr(opp)].sort().join('/');
  const ev = ((sb && sb.events) || []).find(e => (((e && e.competitions) || [])[0] || { competitors: [] }).competitors
    .map(c => espnAbbr(c && c.team && c.team.abbreviation)).sort().join('/') === want);
  if (!ev) throw new Error('game not on the scoreboard');
  const sm = await g('https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=' + ev.id);
  let rush = 0, rec = 0;
  ((sm && sm.scoringPlays) || []).forEach(p => {
    const text = String(p && p.text || '');
    if (text.indexOf(name + ' ') !== 0) return;
    const m = /^(\d+) Yd/.exec(text.slice(name.length + 1));
    if (!m || Number(m[1]) < 40) return;
    const kind = String((p.type && p.type.text) || '') + ' ' + text.slice(name.length + 1);
    if (/rush|run/i.test(kind)) rush++; else if (/pass|receiv/i.test(kind)) rec++;
  });
  return { rush, rec };
}
async function td40Fill(id, rows, season) {
  await Promise.all(Object.keys(rows).map(async k => {
    const r = rows[k];
    if (!((r.rushTd > 0 && r.rush40 > 0) || (r.recTd > 0 && r.rec40 > 0))) return;
    const key = id + ':' + season + ':' + r.week;
    try {
      let v = td40Memo.get(key);
      if (!v) { v = await td40Of(SIDE_PLAYERS[id], r.team, r.opp, season, r.week); td40Memo.set(key, v); }
      r.rushTd40 = Math.min(v.rush, r.rushTd); r.recTd40 = Math.min(v.rec, r.recTd);
    } catch (e) { r.td40Pending = true; }
  }));
}
/* The file is 5 MB and only changes when games finish, so a fetch is shared for five minutes. */
let sideMemo = { season: 0, at: 0, rows: null };
async function sideFeed(season) {
  if (sideMemo.rows && sideMemo.season === season && Date.now() - sideMemo.at < 300000) return sideMemo.rows;
  const r = await proxy(SIDE_URL(season));
  if (!r.ok) throw new Error(r.status + ' stats_player_week_' + season);
  const text = await r.text();
  const rows = {};
  Object.keys(SIDE_GSIS).forEach(id => { rows[id] = nflverseRows(text, SIDE_GSIS[id]); });
  await Promise.all(Object.keys(rows).map(id => td40Fill(id, rows[id], season)));
  const pending = Object.keys(rows).some(id => Object.keys(rows[id]).some(w => rows[id][w].td40Pending));
  sideMemo = pending ? { season: 0, at: 0, rows: null } : { season, at: Date.now(), rows };
  return rows;
}

async function proxy(target) {
  let last = null;
  for (let i = 0; i < AGENTS.length; i++) {
    subreq++;
    const ua = AGENTS[(goodAgent + i) % AGENTS.length];
    const r = await fetch(target, {
      headers: { 'user-agent': ua, 'accept': 'application/json' }
    });
    if (r.status !== 403) {
      goodAgent = (goodAgent + i) % AGENTS.length;
      const body = await r.text();
      return new Response(body, {
        status: r.status,
        headers: {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'x-upstream-agent': ua,
          'x-upstream-status': String(r.status)
        }
      });
    }
    last = r;
  }
  return new Response(JSON.stringify({
    error: 'upstream refused every user agent', status: 403, tried: AGENTS
  }), { status: 502, headers: { 'content-type': 'application/json' } });
}

/* Cookies must ride both ways through the Worker to the object. */
function forward(req, path, extraBody) {
  return {
    method: req.method,
    headers: { 'content-type': 'application/json', cookie: req.headers.get('cookie') || '' },
    body: extraBody
  };
}


/* ---------------------------------------------------------------------------
   Lines, refreshed on a schedule.

   The board used to price weeks only when somebody opened it, which meant the
   numbers were as stale as the last visit. This runs on the cron with nobody
   on the page. It is a deliberate second implementation of the matching the
   page does -- the page is inlined here as a string and cannot be called -- so
   both are covered by their own tests and the shapes are kept in step.
   --------------------------------------------------------------------------- */
const PM_BASE = 'https://gamma-api.polymarket.com/';
const AB_ALIAS = { WSH: 'WAS', LA: 'LAR', LARM: 'LAR', STL: 'LAR', SD: 'LAC', OAK: 'LV',
  ARZ: 'ARI', BLT: 'BAL', CLV: 'CLE', HST: 'HOU', JAC: 'JAX', TAM: 'TB', NWE: 'NE',
  NOR: 'NO', SFO: 'SF', KAN: 'KC', GNB: 'GB', NYA: 'NYJ' };
const CLUBS = { NE:'Patriots', SEA:'Seahawks', SF:'49ers', LAR:'Rams', CHI:'Bears',
  CAR:'Panthers', TB:'Buccaneers', CIN:'Bengals', BAL:'Ravens', IND:'Colts', BUF:'Bills',
  HOU:'Texans', NO:'Saints', DET:'Lions', NYJ:'Jets', TEN:'Titans', ATL:'Falcons',
  PIT:'Steelers', CLE:'Browns', JAX:'Jaguars', ARI:'Cardinals', LAC:'Chargers',
  GB:'Packers', MIN:'Vikings', MIA:'Dolphins', LV:'Raiders', WAS:'Commanders',
  PHI:'Eagles', DAL:'Cowboys', NYG:'Giants', DEN:'Broncos', KC:'Chiefs' };
const COMPANION = /-(player-props|halftime-result|second-half-result|exact-score|first-to-score|more-markets|props|totals)$/;

const toAmerican = p => p >= 0.5 ? -Math.round(100 * p / (1 - p)) : Math.round(100 * (1 - p) / p);
const normAb = v => String(v || '').toUpperCase().replace(/[^A-Z]/g, '');
const jparse = v => { try { return typeof v === 'string' ? JSON.parse(v) : v } catch (e) { return null } };
const mktType = m => String((m.sportsMarketType) || (m.sports && m.sports.sportsMarketType) || '').toLowerCase();

async function pmJson(path, qs) {
  const r = await proxy(PM_BASE + path + (qs ? '?' + qs : ''));
  if (!r.ok) throw new Error(path + ' ' + r.status);
  return r.json();
}
async function pmClubMap() {
  const map = {};
  try {
    const j = await pmJson('teams', 'league=nfl&limit=64');
    const list = Array.isArray(j) ? j : (j && j.teams) || [];
    list.forEach(t => {
      const nm = String(t.name || '').toLowerCase(), ab = normAb(t.abbreviation);
      if (!ab || !nm) return;
      Object.keys(CLUBS).forEach(code => { if (nm.indexOf(CLUBS[code].toLowerCase()) > -1) map[ab] = code });
    });
  } catch (e) {}
  return map;
}
/* The tag listing is about 80 MB with the games on its last pages (one page is
   39 MB), and this Worker buffers a response in memory. So nothing here lists.
   A game's main event is nfl-<away>-<home>-<YYYY-MM-DD> -- the date is the UTC
   kickoff date, so a night game carries the next day's -- and those are asked
   for by name, then cut down to the two markets the board uses. */
const PM_SLUG_ODD = { LAR: 'la' };
function pmAbbr(code, map) {
  for (const k in (map || {})) if (map[k] === code) return k.toLowerCase();
  return (PM_SLUG_ODD[code] || code).toLowerCase();
}
function addDay(d, n) {
  const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
function pmSlugs(g, map, flip) {
  const d = gameDate(g);
  if (!d) return [];
  const a = pmAbbr(flip ? g.h[0] : g.a[0], map), h = pmAbbr(flip ? g.a[0] : g.h[0], map);
  return [d, addDay(d, 1)].map(x => 'nfl-' + a + '-' + h + '-' + x);
}
function slimEvent(e) {
  const keep = { moneyline: 1, spreads: 1 };
  return {
    slug: e.slug, title: e.title, gameId: e.gameId, eventDate: e.eventDate,
    startTime: e.startTime, endDate: e.endDate, eventWeek: e.eventWeek,
    teams: (e.teams || []).map(t => ({ name: t.name, abbreviation: t.abbreviation,
      alias: t.alias, ordering: t.ordering })),
    markets: (e.markets || []).filter(m => { const t = mktType(m); return keep[t] || t === '' }).slice(0, 160).map(m => ({
      question: m.question, sportsMarketType: m.sportsMarketType, line: m.line,
      outcomes: m.outcomes, outcomePrices: m.outcomePrices, groupItemTitle: m.groupItemTitle,
      active: m.active, closed: m.closed, acceptingOrders: m.acceptingOrders,
      bestBid: m.bestBid, bestAsk: m.bestAsk, liquidityNum: m.liquidityNum }))
  };
}
/* Eight slugs at a time keeps one response to a few megabytes, and each chunk
   is parsed, cut down and released before the next is fetched. */
const SLUG_CHUNK = 8;
async function pmSlugEvents(slugs) {
  const out = [];
  for (let i = 0; i < slugs.length; i += SLUG_CHUNK) {
    const q = slugs.slice(i, i + SLUG_CHUNK).map(s => 'slug=' + encodeURIComponent(s)).join('&');
    const r = await proxy(PM_BASE + 'events?' + q);
    if (!r.ok) throw new Error('events ' + r.status);
    const list = await r.json();
    if (Array.isArray(list)) list.forEach(e => out.push(slimEvent(e)));
  }
  return out;
}
function sideOf(ev, g, map) {
  const teams = ev.teams || (ev.sports && ev.sports.teams) || [];
  if (teams.length === 2) {
    const code = t => {
      const c = normAb(t.abbreviation);
      if (map && map[c]) return map[c];
      if (AB_ALIAS[c]) return AB_ALIAS[c];
      const nm = String(t.name || '').toLowerCase();
      if (nm) for (const k in CLUBS) if (nm.indexOf(CLUBS[k].toLowerCase()) > -1) return k;
      return c;
    };
    const codes = teams.map(code);
    if (codes.indexOf(g.a[0]) > -1 && codes.indexOf(g.h[0]) > -1) return true;
    /* Codes did not line up; a title naming both clubs still counts. */
  }
  const hay = ((ev.title || '') + ' ' + (ev.slug || '')).toLowerCase();
  const an = String((g.a[1] || '')).toLowerCase(), hn = String((g.h[1] || '')).toLowerCase();
  return !!an && !!hn && hay.indexOf(an) > -1 && hay.indexOf(hn) > -1;
}
/* A division rival is met twice a year, so clubs alone do not identify a game. */
function dateOk(e, g) {
  const ed = String(e.eventDate || '').slice(0, 10), gd = gameDate(g);
  if (!/^\d{4}-\d\d-\d\d$/.test(ed) || !gd) return true;
  return ed === gd || ed === addDay(gd, 1);
}
const mktLive = m => !(m.closed === true || m.active === false);
/* Polymarket lists a ladder of alternate handicaps out to 20+ points, and the
   rungs nobody has traded sit at a placeholder 49.5 / 50.5 with no bid at all
   (best ask 0.99, a few cents of liquidity). Read as prices they look like the
   most even line on the board. Days before a game the whole ladder can be like
   that: every rung quoted bid 0.22 / ask 0.73, so the "price" is only the
   middle of a gap. A price needs someone bidding behind it and a book narrow
   enough to mean something. A market that carries no book fields at all is
   judged on its price alone. */
const BOOK_MAX_WIDTH = 0.15;
const mktBid = m => {
  if (m.bestBid === undefined && m.bestAsk === undefined) return true;
  const bid = parseFloat(m.bestBid), ask = parseFloat(m.bestAsk);
  if (!(bid > 0)) return false;
  return !(ask >= bid && ask - bid > BOOK_MAX_WIDTH);
};
/* If Polymarket's spread and ESPN's differ by more than this the Polymarket
   one is not believed; two live sources are never this far apart. */
const SPREAD_MAX_GAP = 3.5;
/* Which source supplies a game's spread: Polymarket, unless ESPN is also there
   and the two are further apart than a real market could be. */
function chooseSpread(p, e) {
  const pOk = !!(p && p.as !== undefined), eOk = !!(e && e.as !== undefined);
  const far = pOk && eOk && Math.abs(p.hs - e.hs) > SPREAD_MAX_GAP;
  if (pOk && !far) return { from: 'polymarket', far: false, s: p };
  if (eOk) return { from: 'espn', far: far, s: e };
  return { from: null, far: false, s: null };
}
function moneylineOf(ev, g) {
  const an = String(g.a[1] || '').toLowerCase(), hn = String(g.h[1] || '').toLowerCase();
  const ms = (ev.markets || []).filter(mktLive);
  const pick = m => {
    const outs = jparse(m.outcomes), pr = jparse(m.outcomePrices);
    if (!Array.isArray(outs) || !Array.isArray(pr) || outs.length !== 2) return null;
    const lo = outs.map(x => String(x).toLowerCase());
    const ai = lo.findIndex(x => x.indexOf(an) > -1), hi = lo.findIndex(x => x.indexOf(hn) > -1);
    if (ai < 0 || hi < 0 || ai === hi) return null;
    const pa = parseFloat(pr[ai]), ph = parseFloat(pr[hi]);
    if (!(pa > 0 && pa < 1 && ph > 0 && ph < 1)) return null;
    return { am: toAmerican(pa), hm: toAmerican(ph) };
  };
  for (const m of ms) if (mktType(m) === 'moneyline') { const v = pick(m); if (v) return v }
  for (const m of ms) if (!mktType(m)) { const v = pick(m); if (v) return v }
  return null;
}
/* A ladder of alternate handicaps for both clubs; keep the one priced nearest
   an even chance once the hold is removed, and reject anything that is not a
   plausible NFL handicap. Two shapes: the live one, where the outcomes are the
   two clubs and `line` is the signed handicap of the first; and Yes/No on
   "X beat Y by more than N". */
function spreadOf(ev, g, fav) {
  const an = String(g.a[1] || '').toLowerCase(), hn = String(g.h[1] || '').toLowerCase();
  const signed = v => { const n = parseFloat(v); return isFinite(n) ? n : null };
  const plausible = n => n !== null && n >= 0.5 && n <= 30 && Math.abs(n * 2 - Math.round(n * 2)) < 1e-9;
  const cands = [];
  (ev.markets || []).forEach(m => {
    const ty = mktType(m);
    if (ty && ty !== 'spreads') return;
    if (!mktLive(m)) return;
    if (!mktBid(m)) return;
    const outs = jparse(m.outcomes), pr = jparse(m.outcomePrices);
    if (!Array.isArray(outs) || !Array.isArray(pr) || outs.length !== 2) return;
    const p0 = parseFloat(pr[0]), p1 = parseFloat(pr[1]);
    if (!(p0 > 0 && p0 < 1 && p1 > 0 && p1 < 1)) return;
    const lo = outs.map(x => String(x).toLowerCase());
    const txt = String(m.question || m.title || m.slug || '').toLowerCase();
    const ai = lo.findIndex(x => x.indexOf(an) > -1), hi = lo.findIndex(x => x.indexOf(hn) > -1);
    let c = null;
    if (ai > -1 && hi > -1 && ai !== hi) {
      let line = signed(m.line);
      if (line === null) line = signed(m.spread);
      if (line === null) {
        const hit = String(m.question || m.groupItemTitle || '').match(/\(([+-]\d+(?:\.\d+)?)\)|\s([+-]\d+(?:\.\d+)?)\s*$/);
        if (hit) line = signed(hit[1] || hit[2]);
      }
      if (line === null || !plausible(Math.abs(line))) return;
      c = ai === 0
        ? { as: line, hs: -line, ao: toAmerican(p0), ho: toAmerican(p1) }
        : { hs: line, as: -line, ho: toAmerican(p0), ao: toAmerican(p1) };
      c.mag = Math.abs(line); c.fair = p0 / (p0 + p1);
    } else {
      const yi = lo.indexOf('yes');
      if (yi < 0) return;
      const py = parseFloat(pr[yi]), pn = parseFloat(pr[yi === 0 ? 1 : 0]);
      if (!(py > 0 && py < 1 && pn > 0 && pn < 1)) return;
      let line = signed(m.line); if (line === null) line = signed(m.spread); line = line === null ? null : Math.abs(line);
      if (!plausible(line)) {
        line = null;
        const pats = [/by\s+(?:more\s+than\s+)?(\d+(?:\.\d+)?)/, /[+-](\d+(?:\.\d+)?)\s*$/,
          /\(([+-]?\d+(?:\.\d+)?)\)/, /\s([+-]\d+(?:\.\d+)?)\b/];
        for (const re of pats) {
          const hit = txt.match(re);
          if (hit) { const v = signed(hit[1]); if (plausible(v === null ? null : Math.abs(v))) { line = Math.abs(v); break } }
        }
      }
      if (!plausible(line)) return;
      const a2 = txt.indexOf(an), h2 = txt.indexOf(hn);
      let favHome = null;
      const beat = txt.match(/([a-z0-9' .-]+?)\s+beat\s+(?:the\s+)?([a-z0-9' .-]+)/);
      if (beat) { if (beat[1].indexOf(hn) > -1) favHome = true; else if (beat[1].indexOf(an) > -1) favHome = false }
      if (favHome === null && a2 > -1 && h2 > -1) favHome = h2 < a2;
      else if (favHome === null && h2 > -1) favHome = true;
      else if (favHome === null && a2 > -1) favHome = false;
      if (favHome === null) return;
      c = favHome
        ? { hs: -line, as: line, ho: toAmerican(py), ao: toAmerican(pn) }
        : { as: -line, hs: line, ao: toAmerican(py), ho: toAmerican(pn) };
      c.mag = line; c.fair = py / (py + pn);
    }
    c.off = Math.abs(c.fair - 0.5); c.hold = p0 + p1 - 1;
    cands.push(c);
  });
  if (!cands.length) return null;
  /* Nearest an even de-vigged chance wins. Within half a cent is a tie -- two
     rungs at 47.5% are the same line -- and a tie goes to the rung where the
     moneyline favourite is the one laying the points, then to the tighter
     book, then to the smaller handicap. */
  const lay = c => (c.hs < 0 ? 'h' : 'a') === fav ? 0 : 1;
  cands.sort((a, b) => Math.round(a.off * 200) - Math.round(b.off * 200) || (fav ? lay(a) - lay(b) : 0)
    || a.off - b.off || a.hold - b.hold || a.mag - b.mag);
  const b = cands[0];
  return { hs: b.hs, as: b.as, ho: b.ho, ao: b.ao };
}
function matchGames(ev, gs, map, why) {
  const got = {};
  const gid = e => e.gameId || (e.sports && e.sports.gameId) || null;
  const byGame = {};
  ev.forEach(e => { const id = gid(e); if (id != null) (byGame[id] = byGame[id] || []).push(e) });
  gs.forEach(g => {
    let mine = ev.filter(x => sideOf(x, g, map) && dateOk(x, g));
    [...new Set(mine.map(gid).filter(x => x != null))].forEach(id => {
      (byGame[id] || []).forEach(e => { if (mine.indexOf(e) < 0 && dateOk(e, g)) mine.push(e) });
    });
    mine.sort((a, b) => (COMPANION.test(String(a.slug || '')) ? 1 : 0) - (COMPANION.test(String(b.slug || '')) ? 1 : 0));
    if (!mine.length) { if (why) why[g.id] = 'Polymarket has no event for this game'; return }
    let ml = null, sp = null;
    for (const e of mine) { ml = moneylineOf(e, g); if (ml) break }
    const fav = ml ? (ml.am < ml.hm ? 'a' : ml.am > ml.hm ? 'h' : null) : null;
    for (const e of mine) { sp = spreadOf(e, g, fav); if (sp) break }
    if (!ml && !sp) {
      if (why) {
        const types = [];
        mine.forEach(e => (e.markets || []).forEach(m => { const t = mktType(m); if (t && types.indexOf(t) < 0) types.push(t) }));
        const all = [];
        mine.forEach(e => (e.markets || []).forEach(m => all.push(m)));
        why[g.id] = all.length && all.every(m => !mktLive(m))
          ? 'Polymarket markets for this game are closed (under way or finished)'
          : 'Polymarket event ' + (mine[0].slug || '') + ' found but no readable moneyline or spread'
            + (types.length ? ' (it lists: ' + types.join(', ') + ')' : ' (no markets)');
      }
      return;
    }
    got[g.id] = Object.assign({}, ml || {}, sp || {});
    if (why) delete why[g.id];
  });
  return got;
}
/* The whole Polymarket step for a set of games, shared by the cron and by
   diagnostics so the thing that is checked is the thing that runs. */
async function pmPriceGames(gs, map) {
  const why = {};
  let ev = [], failed = null;
  try { ev = await pmSlugEvents([...new Set(gs.reduce((a, g) => a.concat(pmSlugs(g, map, false)), []))]) }
  catch (e) { failed = String(e.message || e) }
  const got = ev.length ? matchGames(ev, gs, map, why) : {};
  const miss = gs.filter(g => !got[g.id]);
  if (!failed && miss.length) {
    try {
      const ev2 = await pmSlugEvents([...new Set(miss.reduce((a, g) => a.concat(pmSlugs(g, map, true)), []))]);
      if (ev2.length) Object.assign(got, matchGames(ev2, miss, map, why));
    } catch (e) {}
  }
  if (failed) gs.forEach(g => { why[g.id] = 'Polymarket unreachable (' + failed + ')' });
  gs.forEach(g => { if (!got[g.id] && !why[g.id]) why[g.id] = 'Polymarket has no event for this game (looked for ' + pmSlugs(g, map, false).join(' and ') + ')' });
  return { got, why, events: ev.length, failed };
}
/* ESPN supplies the spread where Polymarket has none. One request per game
   day; a range query returns nothing and is never used. */
async function espnOdds(gs) {
  const days = [...new Set(gs.map(g => g.d || (g.ko ? String(g.ko).slice(0, 10) : null)).filter(Boolean))].sort();
  const ev = [];
  for (const d of days.slice(0, 12)) {
    try {
      const r = await proxy('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?limit=100&dates=' + d.replace(/-/g, ''));
      if (!r.ok) continue;
      const j = await r.json();
      (j.events || []).forEach(x => ev.push(x));
    } catch (e) {}
  }
  const got = {};
  gs.forEach(g => {
    const e = ev.filter(x => {
      const c = (x.competitions || [])[0]; if (!c) return false;
      const ab = t => { const v = normAb((t.team || {}).abbreviation); return AB_ALIAS[v] || v };
      return (c.competitors || []).some(t => ab(t) === g.a[0]) && (c.competitors || []).some(t => ab(t) === g.h[0]);
    })[0];
    const c = e && (e.competitions || [])[0], o = c && (c.odds || [])[0];
    if (!o || !o.details) return;
    const t = String(o.details).trim();
    const m = t.match(/^([A-Z]{2,4})\s*([+-]?\d+(?:\.\d+)?)$/i);
    if (!m) return;
    /* ESPN writes Washington as WSH in this text; our code is WAS. */
    const ab0 = m[1].toUpperCase(), ab = AB_ALIAS[ab0] || ab0, n = parseFloat(m[2]);
    if (!isFinite(n)) return;
    const jz = v => isFinite(Number(v)) ? Math.round(Number(v)) : -110;
    const out = ab === g.h[0] ? { hs: n, as: -n } : ab === g.a[0] ? { as: n, hs: -n } : null;
    if (!out) return;
    out.ao = jz(o.awayTeamOdds && o.awayTeamOdds.spreadOdds);
    out.ho = jz(o.homeTeamOdds && o.homeTeamOdds.spreadOdds);
    got[g.id] = out;
  });
  return got;
}
/* The whole job: price the weeks that are still to be played. The network work
   happens here; the object is only touched for the write. */
async function refreshLines(env) {
  const s = stub(env);
  const cur = await (await s.fetch('https://do/state')).json();
  if (!cur.value) return { ok: false, reason: 'no board' };
  let state; try { state = JSON.parse(cur.value); } catch (e) { return { ok: false, reason: 'unparseable' }; }

  const weeks = Object.keys(state.weeks || {}).map(Number).filter(n => {
    const w = state.weeks[n];
    if (!w || !(w.games || []).length) return false;
    return !weekPastDue(w) && !w.locked;
  }).sort((a, b) => a - b).slice(0, 5);
  if (!weeks.length) return { ok: true, changed: 0, reason: 'nothing upcoming' };

  subreq = 0;
  const map = await pmClubMap();
  const lines = {}, priced = {}, skipped = [], why = {}, disagree = {};
  for (const n of weeks) {
    /* Nearest weeks first; later ones wait for the next run if the budget is spent. */
    if (subreq > 34) { skipped.push(n); continue }
    const gs = state.weeks[n].games || [];
    const r = await pmPriceGames(gs, map);
    const pm = r.got;
    let es = {};
    try { es = await espnOdds(gs) } catch (e) {}
    const out = {};
    gs.forEach(g => {
      const L = {}, p = pm[g.id], e = es[g.id];
      let touched = false;
      const c = chooseSpread(p, e);
      if (c.far) disagree[g.id] = { polymarket: p.hs, espn: e.hs };
      if (c.from) { L.as = c.s.as; L.hs = c.s.hs; L.ao = c.s.ao; L.ho = c.s.ho; L.ssrc = c.from; touched = true }
      if (p && p.am !== undefined) { L.am = p.am; L.hm = p.hm; L.msrc = 'polymarket'; touched = true }
      if (!touched) { why[g.id] = r.why[g.id] || 'no feed returned this game'; return }
      L.src = 'live'; L.at = Date.now();
      out[g.id] = L;
    });
    if (Object.keys(out).length) { lines[n] = out; priced[n] = Object.keys(out).length }
  }
  if (!Object.keys(lines).length) return { ok: true, changed: 0, weeks: weeks, skipped: skipped, why: why, disagree: disagree, reason: 'no prices found' };

  const r = await s.fetch('https://do/apply-lines', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ lines })
  });
  const j = await r.json();
  return Object.assign({ weeks: weeks, priced: priced, skipped: skipped, why: why, disagree: disagree, requests: subreq }, j);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    const s = stub(env);

    if (p === '/api/export') {
      return stub(env).fetch('https://do/export', forward(req, p));
    }
    if (p.startsWith('/api/auth/')) {
      const body = req.method === 'POST' ? await req.text() : undefined;
      /* url.search must ride along -- /auth/salt reads ?name= from it, and
         dropping it silently returns the decoy salt for every account. */
      return s.fetch('https://do/auth/' + p.slice('/api/auth/'.length) + url.search,
        forward(req, p, body));
    }
    if (p === '/api/state') {
      const body = req.method === 'PUT' ? await req.text() : undefined;
      return s.fetch('https://do/state', forward(req, p, body));
    }
    /* Gamma is a read-only public API. `path` selects which documented endpoint
       to hit, from a fixed allowlist -- the board needs /tags/slug/nfl to
       resolve the numeric tag id and /events to list by it, and pinning the
       set keeps this from becoming an open proxy. */
    if (p === '/api/polymarket') {
      const PM_PATHS = {
        events: 'events',                 // legacy offset listing, kept as a fallback
        keyset: 'events/keyset',          // the documented cursor listing
        tag: 'tags/slug/nfl',
        teams: 'teams',                   // authoritative club abbreviations
        series: 'series',
        sports: 'sports',
        types: 'sports/market-types'
      };
      const want = url.searchParams.get('path') || 'events';
      /* Named game events, cut down. The board never lists the whole tag. */
      if (want === 'slugs') {
        const raw = (url.searchParams.get('slug') || '').split(',').map(x => x.trim()).filter(Boolean);
        if (!raw.length || raw.length > 24 || raw.some(x => !/^[a-z0-9-]{3,90}$/.test(x)))
          return J({ error: 'bad slug' }, 400);
        try { return J(await pmSlugEvents(raw)); }
        catch (e) { return J({ error: String(e.message || e) }, 502); }
      }
      const target = PM_PATHS[want];
      if (!target) return J({ error: 'bad path' }, 400);
      const qs = new URLSearchParams(url.searchParams);
      qs.delete('path');
      const q = qs.toString();
      try {
        return await proxy('https://gamma-api.polymarket.com/' + target + (q ? '?' + q : ''));
      } catch (e) { return J({ error: String(e) }, 502); }
    }
    /* Week schedule. ESPN keys the regular season as seasontype=2 with a week
       number, which is exactly how the board is organised. */
    if (p === '/api/schedule') {
      const wk = url.searchParams.get('week') || '';
      const yr = url.searchParams.get('year') || '2026';
      if (!/^\d{1,2}$/.test(wk) || !/^\d{4}$/.test(yr)) return J({ error: 'bad week' }, 400);
      try {
        return await proxy('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard'
          + '?limit=100&dates=' + yr + '&seasontype=2&week=' + wk);
      } catch (e) { return J({ error: String(e) }, 502); }
    }
    /* The full regular season in one request. ESPN keys weeks separately, so
       this fans out server-side and returns a slim shape: eighteen small
       arrays instead of eighteen round trips from every phone. */
    if (p === '/api/season') {
      const yr = url.searchParams.get('year') || '2026';
      if (!/^\d{4}$/.test(yr)) return J({ error: 'bad year' }, 400);
      const weeks = {};
      const errs = [];
      for (let wk = 1; wk <= 18; wk++) {
        try {
          const r = await proxy('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard'
            + '?limit=100&dates=' + yr + '&seasontype=2&week=' + wk);
          if (!r.ok) { errs.push(wk + ':' + r.status); continue; }
          const j = await r.json();
          const rows = [];
          (j.events || []).forEach(e => {
            const c = (e.competitions || [])[0];
            if (!c) return;
            const cs = c.competitors || [];
            const h = cs.filter(x => x.homeAway === 'home')[0];
            const a = cs.filter(x => x.homeAway === 'away')[0];
            if (!h || !a) return;
            const ab = t => (((t.team || {}).abbreviation) || '').toUpperCase();
            /* The feed carries each club's own logo URL, so pass it through
               rather than guessing a CDN path that could quietly 404. */
            const logo = t => {
              const u = ((t.team || {}).logo) || '';
              return /^https:\/\/[a-z0-9.-]*espncdn\.com\//i.test(u) ? u : '';
            };
            if (!ab(a) || !ab(h)) return;
            rows.push([ab(a), ab(h), e.date || c.date, logo(a), logo(h)]);
          });
          if (rows.length) weeks[wk] = rows;
        } catch (e) { errs.push(wk + ':' + String(e).slice(0, 40)); }
      }
      return J({ year: yr, weeks, errors: errs });
    }
    if (p === '/api/scores') {
      const d = url.searchParams.get('dates') || '';
      if (!/^[\d-]+$/.test(d)) return J({ error: 'bad dates' }, 400);
      try { return await proxy('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?limit=1000&dates=' + d); }
      catch (e) { return J({ error: String(e) }, 502); }
    }
    /* Side bets: the weekly stat lines of the players in a fantasy tracker. */
    if (p === '/api/sidebets/players') {
      const season = (() => { const d = new Date(Date.now()); return d.getUTCMonth() >= 2 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; })();
      const players = {}, errors = [];
      try {
        const rows = await sideFeed(season);
        Object.keys(SIDE_PLAYERS).forEach(id => { players[id] = { id, name: SIDE_PLAYERS[id], weeks: rows[id] || {} }; });
      } catch (e) { errors.push(String(e && e.message || e).slice(0, 80)); }
      return J({ season, at: new Date().toISOString(), players, errors }, Object.keys(players).length ? 200 : 502);
    }
    /* One call that actually exercises the upstreams and reports what came
       back, so a live failure can be read rather than guessed at. */
    if (p === '/api/version') return J({
      build: '2026-12-25a', weeks: 22, slate: 'auto', lines: 'polymarket+espn', pm: 'by-slug',
      seeded: false, agents: AGENTS.length
    });
    if (p === '/api/diag') {
      const out = { at: new Date().toISOString(), agents: AGENTS, checks: {} };
      const probe = async (name, url) => {
        const t0 = Date.now();
        try {
          const r = await proxy(url);
          const txt = await r.text();
          let n = null;
          try { const j = JSON.parse(txt); n = Array.isArray(j) ? j.length : (j.events || []).length; }
          catch (e) { n = null; }
          out.checks[name] = { status: r.status, agent: r.headers.get('x-upstream-agent'),
            upstream: r.headers.get('x-upstream-status'), items: n, ms: Date.now() - t0,
            sample: txt.slice(0, 160) };
        } catch (e) { out.checks[name] = { error: String(e), ms: Date.now() - t0 }; }
      };
      await probe('schedule', 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?limit=100&dates=2026&seasontype=2&week=1');
      await probe('scores', 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?limit=100&dates=20260913');
      /* Resolve the NFL tag, then list events by it, and report how many of
         those actually carry a moneyline market. This is the check that would
         have shown the integration matching nothing. */
      out.polymarket = {};
      try {
        /* Runs the same step the cron runs, on the board's next upcoming week,
           and shows for every game what was asked for and what came back. */
        const map = await pmClubMap();
        out.polymarket.clubs = Object.keys(map).length;
        const cur = await (await s.fetch('https://do/state')).json();
        const st = cur.value ? JSON.parse(cur.value) : null;
        const wk = st && Object.keys(st.weeks || {}).map(Number).sort((a, b) => a - b)
          .find(n => { const w = st.weeks[n]; return w && (w.games || []).length && !weekPastDue(w) });
        const gs = wk ? st.weeks[wk].games : [];
        subreq = 0;
        const r = await pmPriceGames(gs, map);
        out.polymarket.week = wk || null;
        out.polymarket.games = gs.length;
        out.polymarket.events = r.events;
        out.polymarket.failed = r.failed;
        out.polymarket.priced = Object.keys(r.got).length;
        out.polymarket.requests = subreq;
        out.polymarket.sample = gs.slice(0, 16).map(g => ({
          game: g.a[0] + '@' + g.h[0], date: gameDate(g), slugs: pmSlugs(g, map, false),
          got: r.got[g.id] || null, why: r.why[g.id] || null }));
      } catch (e) { out.polymarket.error = String(e); }

      /* Actually fetch crests rather than assume the paths are right. The three
         checked are the ones whose slug is not simply the abbreviation. */
      out.logos = {};
      for (const [name, path] of [['washington', '500/wsh'], ['rams', '500/lar'], ['panthers', '500-dark/car'], ['giants', '500-dark/nyg']]) {
        const url = 'https://a.espncdn.com/i/teamlogos/nfl/' + path + '.png';
        const t0 = Date.now();
        try {
          const r = await fetch(url, { method: 'GET', headers: { 'user-agent': AGENTS[goodAgent] } });
          const buf = r.ok ? await r.arrayBuffer() : null;
          out.logos[name] = { status: r.status, type: r.headers.get('content-type'),
            bytes: buf ? buf.byteLength : 0, ms: Date.now() - t0, url };
        } catch (e) { out.logos[name] = { error: String(e), url }; }
      }
      out.logosOk = Object.values(out.logos).every(x => x.status === 200 && x.bytes > 1000);
      return J(out);
    }
    if (p === '/api/scores/sync') {
      try { return J(await syncScores(env)); } catch (e) { return J({ ok: false, error: String(e) }, 502); }
    }
    return new Response(HTML, { headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }});
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(syncScores(env).catch(e => console.log('score sync failed', e)));
    ctx.waitUntil(refreshLines(env).catch(e => console.log('line refresh failed', e)));
  }
};

export const _test = { nflverseRows, td40Of, td40Memo, csvSplit, SIDE_GSIS, sideReset: () => { sideMemo = { season: 0, at: 0, rows: null }; td40Memo.clear(); }, SIDE_PLAYERS, reconcile, restoreVoidedPicks, mergePlayer, REPAIRS, splitWeek, setSlipRules, newBlackouts, WEEK9_DEADLINE_PRICES, WEEK9_BLACKOUTS, WEEK9_PICK_TIMES, restoreBlackouts, restorePickTimes, zonedMidnight, priceLeg, chooseSpread, authorize, pending, sha, sameHash, syncScores, refreshLines,
  matchGames, spreadOf, moneylineOf, sideOf, toAmerican, pmSlugs, pmPriceGames, slimEvent };
