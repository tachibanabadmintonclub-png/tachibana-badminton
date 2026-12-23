/* ============================================================
   新しいコート画面（カード型の試合表）
   - 横にコート1〜N・休憩、縦に第1試合・第2試合…
   - 「次を組む」で予定を追加、「開始」で予定の試合をコートに入れて開始
     （開始・終了は従来の仕組み＝試合数・試合履歴・成績と同じ処理を通す）
   - データ：S.rounds（試合表）、S.roundMeta（途中参加の補正など）→ Firebase で全端末に共有
   - 端末ごとの設定：localStorage 'bm_nv_prefs'
   ※ app.js より先に読み込む。ここでは関数の定義だけを行い、S には触らない。
============================================================ */
var NV={sel:null, drag:null};
var NV_PREFS_KEY='bm_nv_prefs';

/* ---------- 端末ごとの設定 ---------- */
function nvPrefs(){
  var p={}; try{ p=JSON.parse(localStorage.getItem(NV_PREFS_KEY))||{}; }catch(e){}
  return {view:p.view||'new', todayView:p.todayView||'new', autoNext:p.autoNext!==false, auto:p.auto!==false, latePri:p.latePri!==false};
}
function nvSetPref(k,v){
  var p=nvPrefs(); p[k]=v;
  try{ localStorage.setItem(NV_PREFS_KEY,JSON.stringify(p)); }catch(e){}
  if(k==='view'){ NV.sel=null; renderCourts(); }
  if(k==='todayView'){ try{ renderToday(); }catch(e){} }
}
function nvEnabled(){ return nvPrefs().view!=='legacy'; }
function nvFillSettings(){
  var p=nvPrefs();
  var set=function(id,v){ var el=document.getElementById(id); if(el) el.checked=v; };
  set('nv-pref-new',p.view!=='legacy'); set('nv-pref-today',p.todayView!=='legacy'); set('nv-pref-autonext',p.autoNext); set('nv-pref-auto',p.auto); set('nv-pref-late',p.latePri);
}

/* ---------- データの取り出し ---------- */
function nvRounds(){ if(!Array.isArray(S.rounds)) S.rounds=[]; return S.rounds; }
function nvMeta(){
  if(!S.roundMeta||typeof S.roundMeta!=='object') S.roundMeta={};
  var m=S.roundMeta;
  if(!m.offset||typeof m.offset!=='object') m.offset={};
  if(!m.pri||typeof m.pri!=='object') m.pri={};
  if(!Array.isArray(m.seen)) m.seen=[];
  if(!m.seed) m.seed=0;
  return m;
}
// Firebase から来たデータの形をそろえる（空の配列は Firebase に保存されないため）
function nvNormalize(){
  nvRounds().forEach(function(r,i){
    if(!r.no) r.no=i+1;
    var n=S.settings.courtCount||3;
    var cs=Array.isArray(r.courts)?r.courts:(r.courts?Object.values(r.courts):[]);
    r.courts=[]; for(var c=0;c<n;c++){ var ct=cs[c]; ct=Array.isArray(ct)?ct:(ct?Object.values(ct):[]); r.courts.push([0,1,2,3].map(function(s){ return ct[s]||0; })); }
    r.rest=Array.isArray(r.rest)?r.rest:(r.rest?Object.values(r.rest):[]);
    r.forced=Array.isArray(r.forced)?r.forced:(r.forced?Object.values(r.forced):[]);
    if(!r.locks||typeof r.locks!=='object') r.locks={};
  });
}
function nvMem(id){ return S.members.find(function(m){return m.id===id;}); }
function nvN(){ return S.settings.courtCount||3; }
function nvCourtLv(c){ return (S.settings.courtLevels||{})[c+1]||'any'; } // c は0始まり、コートIDは1始まり
function nvOrder(id){ var m=nvMem(id); return m?getLevelById(m.levelId).order:0; }
function nvStatus(id){ var m=nvMem(id); return m?(m.status||'active'):'active'; }
function nvActive(){ return (S.todayParticipants||[]).filter(function(id){ return nvMem(id) && nvStatus(id)==='active'; }); }
function nvRestingIds(){ return (S.todayParticipants||[]).filter(function(id){ return nvMem(id) && nvStatus(id)!=='active'; }); }
function nvFirstPlanned(){ var R=nvRounds(); for(var k=0;k<R.length;k++) if(R[k].state==='planned') return k; return -1; }
function nvAnyStarted(){ return nvRounds().some(function(r){ return r.state!=='planned'; }); }
function nvPlays(r,id){ return r.courts.some(function(ct){ return ct.indexOf(id)>=0; }); }
function nvCanEdit(){ return isDrawOfficer(); }

/* ---------- 試合数（ゲージ・組み合わせの元） ----------
   従来の画面で行った試合も数えるため、member.todayGames から「試合表で数えた分」を引いた残りを土台にする */
function nvCounts(i){
  var R=nvRounds(), played={}, before={};
  R.forEach(function(r,k){ if(r.state==='planned') return; r.courts.forEach(function(ct){ ct.forEach(function(id){ if(id) played[id]=(played[id]||0)+1; }); }); });
  for(var k=0;k<i&&k<R.length;k++) R[k].courts.forEach(function(ct){ ct.forEach(function(id){ if(id) before[id]=(before[id]||0)+1; }); });
  var c={};
  S.members.forEach(function(m){ c[m.id]=Math.max(0,(m.todayGames||0)-(played[m.id]||0))+(before[m.id]||0); });
  return c;
}
function nvPairKey(a,b){ return Math.min(a,b)+'-'+Math.max(a,b); }
function nvPairs(i){
  var p={};
  (S.todayMatches||[]).forEach(function(mt){ var q=mt.players||[]; [[0,1],[2,3]].forEach(function(x){ var a=q[x[0]],b=q[x[1]]; if(a&&b){ var k=nvPairKey(a,b); p[k]=(p[k]||0)+1; } }); });
  // 開始済みの試合は todayMatches に入っているので、ここでは「i より前の予定」だけ足す
  var R=nvRounds();
  for(var k=nvFirstPlanned();k>=0&&k<i;k++) R[k].courts.forEach(function(ct){ [[0,1],[2,3]].forEach(function(x){ var a=ct[x[0]],b=ct[x[1]]; if(a&&b){ var key=nvPairKey(a,b); p[key]=(p[key]||0)+1; } }); });
  return p;
}

/* ---------- 遅れて来た人・休憩明けの人 ---------- */
function nvApplyLate(id){
  if(!nvPrefs().latePri || !nvAnyStarted()) return;
  var meta=nvMeta(), idx=nvFirstPlanned(); if(idx<0) idx=nvRounds().length;
  var c=nvCounts(idx);
  var others=nvActive().filter(function(x){return x!==id;});
  if(!others.length) return;
  var base=Math.min.apply(null,others.map(function(x){ return c[x]+(meta.offset[x]||0); }));
  meta.offset[id]=Math.max(meta.offset[id]||0, base-c[id]);
  meta.pri[id]=idx;
}
// 参加中の人の顔ぶれが変わったか調べ、途中参加の補正と予定の組み直しをする（抽選担当の端末だけ）
function nvSyncActive(){
  var meta=nvMeta(), act=nvActive();
  var seen={}; meta.seen.forEach(function(id){ seen[id]=1; });
  var now={}; act.forEach(function(id){ now[id]=1; });
  var changed = act.length!==meta.seen.length || act.some(function(id){ return !seen[id]; });
  if(!changed) return false;
  act.forEach(function(id){ if(!seen[id]) nvApplyLate(id); });
  meta.seen=act.slice();
  return true;
}

/* ---------- 1試合分を組む（📌 は固定） ---------- */
function nvPlanRound(i){
  var R=nvRounds(), r=R[i], N=nvN(), meta=nvMeta();
  var act=nvActive(), actSet={}; act.forEach(function(id){ actSet[id]=1; });
  var locks={}; Object.keys(r.locks||{}).forEach(function(k){ var id=r.locks[k], c=+k.split('-')[0]; if(actSet[id] && c<N) locks[k]=id; });
  var forced=(r.forced||[]).filter(function(id){ return actSet[id]; });
  r.locks=locks; r.forced=forced;
  var lockedIds={}; Object.keys(locks).forEach(function(k){ lockedIds[locks[k]]=1; });
  var counts=nvCounts(i), seed=r.seed||0;
  var playedPrev=function(id){ return i>0 && R[i-1] && nvPlays(R[i-1],id); };
  var pool=act.filter(function(id){ return !lockedIds[id] && forced.indexOf(id)<0; });
  pool.sort(function(a,b){
    function sc(id){
      var eff=counts[id]+(meta.offset[id]||0);
      var pri=meta.pri[id];
      var late=(pri!==undefined && i>=pri && !R.slice(pri,i).some(function(x){ return nvPlays(x,id); }))?-60:0;
      return eff*100 + late + (playedPrev(id)?50:0) + ((id*7+r.no*13+seed*31)%17)/17;
    }
    return sc(a)-sc(b);
  });
  var free=N*4-Object.keys(locks).length;
  var chosen=pool.slice(0,Math.max(0,free));
  var courts=[]; for(var c=0;c<N;c++) courts.push([0,0,0,0]);
  Object.keys(locks).forEach(function(k){ var p=k.split('-'); courts[+p[0]][+p[1]]=locks[k]; });
  // コートのレベル：指定のあるコートから、そのレベルに近い人を入れる。ALL は最後にレベルの低い人から
  var order=[]; for(c=0;c<N;c++) if(nvCourtLv(c)!=='any') order.push(c);
  for(c=0;c<N;c++) if(nvCourtLv(c)==='any') order.push(c);
  var rest=chosen.slice();
  order.forEach(function(c){
    var L=nvCourtLv(c);
    if(L!=='any'){ var t=getLevelById(parseInt(L)).order; rest.sort(function(a,b){ return Math.abs(nvOrder(a)-t)-Math.abs(nvOrder(b)-t) || counts[a]-counts[b]; }); }
    else rest.sort(function(a,b){ return nvOrder(a)-nvOrder(b); });
    for(var s=0;s<4;s++) if(!courts[c][s] && rest.length) courts[c][s]=rest.shift();
  });
  // ペアの組み方（画面には出さない）：同じペアの重複を避け、チームの強さをそろえる
  var pairs=nvPairs(i);
  for(c=0;c<N;c++){
    var ct=courts[c];
    if(ct.some(function(x){return !x;})) continue;
    if([0,1,2,3].some(function(s){ return locks[c+'-'+s]; })) continue;
    var best=null, bs=1e9;
    [[0,1,2,3],[0,2,1,3],[0,3,1,2]].forEach(function(o){
      var A=[ct[o[0]],ct[o[1]]], B=[ct[o[2]],ct[o[3]]];
      var rep=(pairs[nvPairKey(A[0],A[1])]||0)+(pairs[nvPairKey(B[0],B[1])]||0);
      var bal=Math.abs((nvOrder(A[0])+nvOrder(A[1]))-(nvOrder(B[0])+nvOrder(B[1])));
      var score=rep*10+bal; if(score<bs){ bs=score; best=o; }
    });
    courts[c]=best.map(function(k){ return ct[k]; });
  }
  r.courts=courts;
  nvRecomputeRest(i);
}
function nvRecomputeRest(i){
  var r=nvRounds()[i], on={};
  r.courts.forEach(function(ct){ ct.forEach(function(id){ if(id) on[id]=1; }); });
  r.rest=nvActive().filter(function(id){ return !on[id]; });
}
function nvPlanFrom(i){ var R=nvRounds(); for(var k=Math.max(0,i);k<R.length;k++) if(R[k].state==='planned') nvPlanRound(k); }
function nvAddNext(){
  var R=nvRounds(), meta=nvMeta();
  R.push({no:R.length+1,state:'planned',courts:[],rest:[],locks:{},forced:[],seed:meta.seed});
  nvPlanRound(R.length-1);
  return R.length-1;
}

/* ---------- ボタン操作（抽選担当・管理者のみ） ---------- */
function nvReady(){
  if(!requireDrawOfficer()) return false;
  if(!S.todayDate){ toast('先に📋本日タブで参加者を選び「今日の練習をはじめる」を押してください'); return false; }
  return true;
}
function nvPlanNext(){
  if(!nvReady()) return;
  if(nvActive().length<4){ toast('参加中の人が4人以上必要です（📋本日タブ）'); return; }
  pushHistory(); nvNormalize(); nvSyncActive();
  var i=nvAddNext();
  NV.sel=null; save(); renderCourts();
  toast('第'+nvRounds()[i].no+'試合の予定を追加しました');
  setTimeout(function(){ nvScrollTo(i); },60);
}
function nvDelete(i){
  if(!nvReady()) return;
  var r=nvRounds()[i]; if(!r||r.state!=='planned') return;
  confirmDialog('予定の削除','第'+r.no+'試合の予定を削除しますか？',function(){
    pushHistory();
    var R=nvRounds(), meta=nvMeta();
    R.splice(i,1); R.forEach(function(x,k){ x.no=k+1; });
    Object.keys(meta.pri).forEach(function(id){ if(meta.pri[id]>i) meta.pri[id]--; });
    nvPlanFrom(i);
    NV.sel=null; save(); renderCourts(); toast('予定を削除しました');
  },'削除','danger');
}
// 試合中のコートを終了（従来の「全試合終了」と同じ処理）
function nvFinishCourts(now){
  S.courts.forEach(function(c){
    if(!c.players) return;
    if(c.confirmed){
      c.players.forEach(function(pid){ if(pid==null) return; var m=nvMem(pid); if(m){ m.lastGameEndTime=now; m.lastWaitStart=now; } });
      logMatchEnd(c,now);
    }
    c.players=null; c.confirmed=false;
  });
  nvRounds().forEach(function(r){ if(r.state==='playing') r.state='done'; });
}
function nvStart(){
  if(!nvReady()) return;
  nvNormalize();
  var R=nvRounds(), fp=nvFirstPlanned();
  if(fp<0){ nvPlanNext(); toast('次の試合を組みました。確認して「開始」を押してください'); return; }
  pushHistory();
  var now=Date.now();
  nvFinishCourts(now);
  // 予定の中に、もう参加していない人がいれば組み直す（📌 は残す）
  var act={}; nvActive().forEach(function(id){ act[id]=1; });
  if(R[fp].courts.some(function(ct){ return ct.some(function(id){ return id && !act[id]; }); })) nvPlanRound(fp);
  syncCourts();
  var r=R[fp];
  S.courts.forEach(function(c,ci){
    var ct=r.courts[ci]||[0,0,0,0];
    if(ct.every(function(x){return !x;})){ c.players=null; c.confirmed=false; return; }
    c.players=ct.map(function(x){ return x||null; });
    c.players.forEach(function(pid){
      if(pid==null) return; var m=nvMem(pid); if(!m) return;
      m.totalGames=(m.totalGames||0)+1; m.consecutiveGames=(m.consecutiveGames||0)+1; m.todayGames=(m.todayGames||0)+1;
      m.lastWaitStart=null; m.lastDate=todayStr(); m.lastGameStartTime=now;
    });
    c.confirmed=true;
    logMatchStart(c,now);
  });
  S.members.forEach(function(m){ if(m.lastWaitStart===null && !nvPlays(r,m.id)) m.lastWaitStart=now; });
  r.state='playing';
  nvRecomputeRest(fp);
  nvSyncActive();
  var p=nvPrefs();
  if(p.auto) nvPlanFrom(fp+1);
  if(p.autoNext && nvFirstPlanned()<0 && nvActive().length>=4) nvAddNext();
  NV.sel=null; save(); renderCourts(); try{ renderWaiting(); renderTodayRanking(); }catch(e){}
  toast('第'+r.no+'試合を開始しました 🏸');
  setTimeout(function(){ nvScrollTo(fp); },60);
}
function nvFinish(){
  if(!nvReady()) return;
  confirmDialog('試合終了','試合中の試合を終了しますか？（次の試合はまだ始まりません）',function(){
    pushHistory(); nvFinishCourts(Date.now());
    NV.sel=null; save(); renderCourts(); try{ renderWaiting(); renderTodayRanking(); }catch(e){}
    toast('試合を終了しました');
  },'終了');
}
function nvCycleCourtLv(c){
  if(!requireDrawOfficer()) return;
  var lv=S.levels.slice().sort(function(a,b){ return b.order-a.order; }).map(function(l){ return String(l.id); });
  var seq=lv.concat(['any']), cur=nvCourtLv(c);
  var nx=seq[(seq.indexOf(cur)+1)%seq.length];
  S.settings.courtLevels[c+1]=nx;
  var fp=nvFirstPlanned(); if(fp>=0){ nvNormalize(); nvPlanFrom(fp); }
  save(); renderCourts();
  toast('コート'+(c+1)+'：'+(nx==='any'?'ALL（レベル指定なし）':getLevelById(parseInt(nx)).shortName)+(fp>=0?'（予定を組み直しました）':''));
}

/* ---------- 入れ替え（予定の試合だけ） ---------- */
function nvEditable(i){ var r=nvRounds()[i]; return !!(r && r.state==='planned' && nvCanEdit()); }
function nvSwap(a,b){
  if(a.r!==b.r || !nvEditable(a.r)) return false;
  if(a.kind==='r' && b.kind==='r') return false;
  if(a.kind==='c' && b.kind==='c' && a.c===b.c && a.s===b.s) return false;
  pushHistory();
  var R=nvRounds()[a.r];
  function setSlot(p,id){ R.courts[p.c][p.s]=id||0; if(id) R.locks[p.c+'-'+p.s]=id; else delete R.locks[p.c+'-'+p.s]; }
  if(a.kind==='c' && b.kind==='c'){
    var ia=R.courts[a.c][a.s], ib=R.courts[b.c][b.s]; setSlot(a,ib); setSlot(b,ia);
  } else {
    var cp=a.kind==='c'?a:b, rp=a.kind==='c'?b:a;
    var out=R.courts[cp.c][cp.s];
    setSlot(cp,rp.id);
    R.forced=R.forced.filter(function(x){ return x!==rp.id; });
    if(out) R.forced.push(out);
  }
  nvRecomputeRest(a.r);
  nvPlanFrom(a.r+1);
  save(); return true;
}

/* ---------- 描画 ---------- */
var NV_PALETTE=['#ff7eb6','#b18cff','#8be3b0']; // 強=ピンク、普=むらさき、緩=うすみどり
function nvLevelColor(levelId){
  var lv=S.levels.slice().sort(function(a,b){ return b.order-a.order; });
  var k=lv.findIndex(function(l){ return l.id===levelId; });
  if(k<0) return '#9aa4b8';
  if(k===0) return NV_PALETTE[0];
  if(k===lv.length-1) return NV_PALETTE[2];
  return NV_PALETTE[1];
}
function nvRgba(hex,a){ var h=hex.replace('#',''); if(h.length===3) h=h.split('').map(function(x){return x+x;}).join(''); var n=parseInt(h,16); return 'rgba('+((n>>16)&255)+','+((n>>8)&255)+','+(n&255)+','+a+')'; }
function nvLvIcon(L){
  if(L==='any') return '<span class="nv-lv all">ALL</span>';
  var l=getLevelById(parseInt(L)); return '<span class="nv-lv" style="background:'+nvLevelColor(l.id)+'">'+escH(l.shortName)+'</span>';
}
function nvGauge(n){
  var h='<span class="nv-gauge">';
  for(var b=0;b<2;b++){ h+='<span class="bar">'; for(var k=0;k<5;k++) h+='<i'+((b*5+k)<n?' class="on"':'')+'></i>'; h+='</span>'; }
  if(n>10) h+='<span class="over">+</span>';
  return h+'</span>';
}
function nvPosAttr(p){ return 'data-r="'+p.r+'" data-kind="'+p.kind+'"'+(p.kind==='c'?' data-c="'+p.c+'" data-s="'+p.s+'"':''); }
function nvCard(id,count,pos,extra){
  if(!id) return '<div class="nv-card empty" '+nvPosAttr(pos)+'>空き</div>';
  var m=nvMem(id); if(!m) return '';
  var col=nvLevelColor(m.levelId);
  var style='--nv-c-bg:'+nvRgba(col,.26)+';--nv-c-bd:'+nvRgba(col,.45)+';--nv-c-solid:'+col;
  var cls='nv-card'+(m.name.length>=3?' long':'')+(extra||'')+(NV.sel&&NV.sel.id===id?' sel':'');
  return '<div class="'+cls+'" style="'+style+'" '+nvPosAttr(pos)+' data-id="'+id+'" title="今日'+count+'試合"><span class="nm">'+escH(m.name)+'</span>'+nvGauge(count)+'</div>';
}
function nvRoundHtml(r,i,edit){
  var counts=nvCounts(i), meta=nvMeta();
  var prevOn={}; var R=nvRounds(); if(i>0) R[i-1].courts.forEach(function(ct){ ct.forEach(function(id){ if(id) prevOn[id]=1; }); });
  var tag= r.state==='done'?'✓ 終了': r.state==='playing'?'▶ 試合中':'予定';
  var h='<div class="nv-round '+r.state+'" id="nv-round-'+i+'"><div class="nv-rhd"><b>第'+r.no+'試合</b><span class="nv-tag">'+tag+'</span>';
  if(edit && r.state==='planned') h+='<button class="nv-sbtn del" onclick="nvDelete('+i+')">🗑 削除</button>';
  if(edit && r.state==='playing') h+='<button class="nv-sbtn" onclick="nvFinish()">🏁 終了</button>';
  if(r.state!=='done') h+='<button class="nv-sbtn right" onclick="nvOpenReader('+i+')">📣 読み上げ</button>';
  h+='</div><div class="nv-grid">';
  var N=nvN();
  for(var c=0;c<N;c++){
    var ct=r.courts[c]||[0,0,0,0];
    h+='<div class="nv-col">';
    for(var s=0;s<4;s++){
      var id=ct[s];
      var extra=(r.state==='planned'&&id&&r.locks&&r.locks[c+'-'+s]===id)?' pin':'';
      if(id && i>0 && !prevOn[id]) extra+=' back';
      h+=nvCard(id,(counts[id]||0)+1,{r:i,kind:'c',c:c,s:s},extra);
    }
    h+='</div>';
  }
  h+='<div class="nv-col rest">';
  (r.rest||[]).filter(function(id){ return nvMem(id); }).slice().sort(function(a,b){ return (counts[a]||0)-(counts[b]||0) || nvOrder(b)-nvOrder(a) || a-b; }).forEach(function(id){
    var pin=(r.state==='planned'&&(r.forced||[]).indexOf(id)>=0)?' pin':'';
    h+=nvCard(id,counts[id]||0,{r:i,kind:'r'},pin);
  });
  if(r.state!=='done'){
    var onCourt={}; r.courts.forEach(function(ct){ ct.forEach(function(id){ if(id) onCourt[id]=1; }); });
    nvRestingIds().forEach(function(id){ if(!onCourt[id]) h+=nvCard(id,counts[id]||0,{r:i,kind:'x'},' resting'); });
  }
  h+='</div></div></div>';
  return h;
}
function nvRender(){
  var root=document.getElementById('nv-root'), legacy=document.getElementById('legacy-court');
  if(!root||!legacy) return;
  var on=nvEnabled();
  legacy.style.display=on?'none':'';
  root.style.display=on?'':'none';
  document.body.classList.toggle('nv-on', on && currentTab==='court');
  var bottom=document.getElementById('nv-bottom');
  if(!on){ if(bottom) bottom.classList.remove('on'); return; }
  nvNormalize();
  var edit=nvCanEdit();
  // 参加者が変わっていたら、途中参加の補正と予定の組み直し（抽選担当の端末だけ）
  if(edit && canSyncWrite() && nvSyncActive()){
    var fp0=nvFirstPlanned(); if(fp0>=0 && nvPrefs().auto) nvPlanFrom(fp0);
    save();
  }
  var N=nvN(), cols='repeat('+N+',minmax(0,1fr)) minmax(0,.95fr)';
  root.style.setProperty('--nv-cols',cols);
  var hd=document.querySelector('.header');
  if(hd) root.style.setProperty('--nv-top',hd.offsetHeight+'px');
  var head=''; for(var c=0;c<N;c++) head+='<div class="nv-ch court'+(edit?' editable':'')+'"'+(edit?' onclick="nvCycleCourtLv('+c+')"':'')+'>コート'+(c+1)+nvLvIcon(nvCourtLv(c))+'</div>';
  head+='<div class="nv-ch rest">休憩</div>';
  var R=nvRounds(), body='';
  if(!S.todayDate && !R.length){
    body='<div class="nv-empty">まだ今日の練習がはじまっていません。<br>📋本日タブで参加者を選んで「▶ 今日の練習をはじめる」を押してください。<br><button class="btn primary sm" onclick="switchTab(\'today\')">📋 本日タブへ</button></div>';
  } else if(!R.length){
    body='<div class="nv-empty">まだ試合がありません。<br>'+(edit?'下の「🎲 次を組む」で予定を作り、「▶ 開始」で試合開始。':'抽選担当が組み合わせを作るまでお待ちください。')+'</div>';
  } else {
    body=R.map(function(r,i){ return nvRoundHtml(r,i,edit); }).join('');
  }
  root.innerHTML='<div class="nv-colhead">'+head+'</div><div class="nv-board'+(NV.sel?' has-sel':'')+'" id="nv-board"><svg class="nv-lines" id="nv-lines"></svg>'+body+'</div>';
  // 下部ボタン
  if(!bottom){
    bottom=document.createElement('div'); bottom.id='nv-bottom'; bottom.className='nv-bottom';
    bottom.innerHTML='<div class="nv-bottom-in"><div class="nv-hint" id="nv-hint"></div><div class="nv-btns">'
      +'<button class="nv-bbtn small" onclick="undoLast()" aria-label="元に戻す">↩</button>'
      +'<button class="nv-bbtn" onclick="nvPlanNext()">🎲 次を組む</button>'
      +'<button class="nv-bbtn primary" id="nv-start-btn" onclick="nvStart()">▶ 開始</button></div></div>';
    document.body.appendChild(bottom);
    var rd=document.createElement('div'); rd.id='nv-reader'; rd.className='nv-reader'; rd.onclick=nvCloseReader; document.body.appendChild(rd);
  }
  var showBottom= edit && currentTab==='court';
  bottom.classList.toggle('on',showBottom);
  document.body.classList.toggle('nv-on', currentTab==='court' && showBottom);
  var fp=nvFirstPlanned();
  var sb=document.getElementById('nv-start-btn'); if(sb) sb.textContent= fp>=0 ? '▶ 第'+R[fp].no+'試合を開始' : '▶ 開始';
  var hint=document.getElementById('nv-hint');
  if(hint){
    if(NV.sel){ var m=nvMem(NV.sel.id); hint.innerHTML='<b>'+escH(m?m.name:'')+'</b> さんの動きを表示中'+(nvEditable(NV.sel.r)?'｜同じ試合の別カードをタップで入れ替え':'')+'｜もう一度タップで解除'; }
    else hint.innerHTML='カードをタップ＝その人の動き／予定の試合は長押しドラッグで入れ替え';
  }
  requestAnimationFrame(nvDrawLines);
}
function nvOnTab(tab){
  var mb=document.querySelector('.nvh-menu'); if(mb) mb.classList.toggle('on', tab!=='court' && tab!=='today');
  var on=nvEnabled() && tab==='court' && nvCanEdit();
  var b=document.getElementById('nv-bottom'); if(b) b.classList.toggle('on',on);
  document.body.classList.toggle('nv-on',on);
  if(tab==='court') requestAnimationFrame(nvDrawLines);
}
function nvDrawLines(){
  var svg=document.getElementById('nv-lines'), board=document.getElementById('nv-board');
  if(!svg||!board) return;
  svg.setAttribute('width',board.scrollWidth); svg.setAttribute('height',board.scrollHeight);
  svg.style.width=board.scrollWidth+'px'; svg.style.height=board.scrollHeight+'px';
  if(!NV.sel){ svg.innerHTML=''; return; }
  var b=board.getBoundingClientRect();
  var pts=[].slice.call(board.querySelectorAll('.nv-card.sel')).map(function(el){ var r=el.getBoundingClientRect(); return [r.left+r.width/2-b.left, r.top+r.height/2-b.top]; });
  if(pts.length<2){ svg.innerHTML=''; return; }
  var d='M'+pts.map(function(p){ return p[0].toFixed(1)+' '+p[1].toFixed(1); }).join(' L');
  svg.innerHTML='<path d="'+d+'" fill="none" stroke="#ffe08a" stroke-width="3" stroke-dasharray="2 7" stroke-linecap="round" stroke-linejoin="round"/>'
    +pts.map(function(p){ return '<circle cx="'+p[0]+'" cy="'+p[1]+'" r="4.5" fill="#ffe08a"/>'; }).join('');
}
function nvScrollTo(i){
  var el=document.getElementById('nv-round-'+i); if(!el) return;
  var top=el.getBoundingClientRect().top+window.scrollY-130;
  window.scrollTo({top:top,behavior:'smooth'});
}

/* ---------- 読み上げ表示 ---------- */
function nvOpenReader(i){
  var r=nvRounds()[i]; if(!r) return;
  var h='<h3>第'+r.no+'試合</h3>';
  r.courts.forEach(function(ct,c){
    h+='<div class="nv-rd-court"><div class="ttl">コート'+(c+1)+nvLvIcon(nvCourtLv(c))+'</div><div class="nv-rd-names">'
      +ct.filter(function(x){return x;}).map(function(id){ var m=nvMem(id); return '<span>'+escH(m?m.name:'?')+'</span>'; }).join('')+'</div></div>';
  });
  h+='<button class="close">閉じる</button>';
  var el=document.getElementById('nv-reader'); if(!el) return;
  el.innerHTML=h; el.classList.add('on');
}
function nvCloseReader(){ var el=document.getElementById('nv-reader'); if(el) el.classList.remove('on'); }

/* ---------- タップ・長押しドラッグ ---------- */
function nvPosOf(el){
  var p={r:+el.dataset.r,kind:el.dataset.kind,id:el.dataset.id?+el.dataset.id:null};
  if(p.kind==='c'){ p.c=+el.dataset.c; p.s=+el.dataset.s; }
  return p;
}
function nvTap(el){
  var p=nvPosOf(el);
  if(p.kind==='x'){ toast('休憩中の人です'); return; }
  var s=NV.sel;
  if(s && s.pos && p.r===s.r && nvEditable(p.r) && !(p.id && p.id===s.id)){
    if(nvSwap(s.pos,p)){ NV.sel=null; renderCourts(); toast('入れ替えました 📌'); return; }
  }
  if(!p.id){ NV.sel=null; renderCourts(); return; }
  if(s && s.id===p.id && s.r===p.r) NV.sel=null; else NV.sel={id:p.id,r:p.r,pos:p};
  renderCourts();
}
function nvCardFrom(t){ while(t && t!==document.body){ if(t.classList && t.classList.contains('nv-card')) return t; t=t.parentNode; } return null; }
function nvPressStart(el,x,y){
  var p=nvPosOf(el);
  NV.drag={el:el,pos:p,x:x,y:y,active:false,ghost:null,target:null,timer:null,moved:false};
  if(nvEditable(p.r) && p.kind!=='x' && p.id) NV.drag.timer=setTimeout(nvBeginDrag,380);
}
function nvBeginDrag(){
  var d=NV.drag; if(!d) return;
  d.active=true;
  var g=d.el.cloneNode(true); g.classList.add('nv-ghost'); g.classList.remove('sel');
  var r=d.el.getBoundingClientRect(); g.style.width=r.width+'px'; g.style.left=d.x+'px'; g.style.top=d.y+'px';
  document.body.appendChild(g); d.ghost=g; d.el.style.opacity='.3';
  if(navigator.vibrate) navigator.vibrate(15);
}
function nvPressMove(x,y,ev){
  var d=NV.drag; if(!d) return;
  if(!d.active){ if(Math.abs(x-d.x)>10||Math.abs(y-d.y)>10){ clearTimeout(d.timer); d.moved=true; } return; }
  if(ev) ev.preventDefault();
  d.ghost.style.left=x+'px'; d.ghost.style.top=y+'px';
  var t=nvCardFrom(document.elementFromPoint(x,y));
  if(d.target && d.target!==t) d.target.classList.remove('drop');
  d.target=null;
  if(t && t!==d.el){ var p=nvPosOf(t); if(p.r===d.pos.r && p.kind!=='x' && !(p.kind==='r'&&d.pos.kind==='r')){ t.classList.add('drop'); d.target=t; } }
  var H=window.innerHeight; if(y<140) window.scrollBy(0,-8); else if(y>H-160) window.scrollBy(0,8);
}
function nvPressEnd(){
  var d=NV.drag; if(!d) return false; NV.drag=null; clearTimeout(d.timer);
  if(d.active){
    if(d.ghost) d.ghost.remove(); d.el.style.opacity='';
    if(d.target){ d.target.classList.remove('drop'); if(nvSwap(d.pos,nvPosOf(d.target))){ NV.sel=null; renderCourts(); toast('入れ替えました 📌'); } }
    return true;
  }
  if(!d.moved){ nvTap(d.el); return true; }
  return false;
}
function nvPressCancel(){ var d=NV.drag; if(!d) return; clearTimeout(d.timer); if(d.ghost) d.ghost.remove(); d.el.style.opacity=''; if(d.target) d.target.classList.remove('drop'); NV.drag=null; }
// 画面の部品は描き直されるので、イベントは document でまとめて受ける
document.addEventListener('touchstart',function(e){ var el=nvCardFrom(e.target); if(!el) return; var t=e.touches[0]; nvPressStart(el,t.clientX,t.clientY); },{passive:true});
document.addEventListener('touchmove',function(e){ if(!NV.drag) return; var t=e.touches[0]; nvPressMove(t.clientX,t.clientY,e); },{passive:false});
document.addEventListener('touchend',function(e){ if(NV.drag){ if(nvPressEnd()) e.preventDefault(); } },{passive:false});
document.addEventListener('touchcancel',nvPressCancel);
document.addEventListener('mousedown',function(e){ var el=nvCardFrom(e.target); if(!el) return; nvPressStart(el,e.clientX,e.clientY); });
document.addEventListener('mousemove',function(e){ if(NV.drag) nvPressMove(e.clientX,e.clientY,null); });
document.addEventListener('mouseup',function(){ nvPressEnd(); });
document.addEventListener('click',function(e){
  if(!NV.sel) return;
  if(e.target.closest && e.target.closest('#nv-board') && !nvCardFrom(e.target) && !e.target.closest('button')){ NV.sel=null; renderCourts(); }
});
window.addEventListener('resize',function(){ requestAnimationFrame(nvDrawLines); });

/* ============================================================
   ☰ メニュー
============================================================ */
function nvmOpen(){
  if(typeof enforceClubCodeGuard==='function' && !enforceClubCodeGuard(nvmOpen)) return;
  try{ updateHeaderProjectNav(); renderDrawOfficerBadge(); updateIdentityPill(); }catch(e){}
  document.getElementById('nvm').classList.add('on'); document.getElementById('nvm-bd').classList.add('on');
}
function nvmClose(){
  var m=document.getElementById('nvm'), b=document.getElementById('nvm-bd');
  if(m) m.classList.remove('on'); if(b) b.classList.remove('on');
}
function nvmGo(fn){ nvmClose(); if(typeof fn==='function') fn(); }
function nvmManual(){
  if(typeof enforceClubCodeGuard==='function' && !enforceClubCodeGuard(nvmManual)) return;
  window.location.href='manual.html?v='+(typeof APP_VERSION!=='undefined'?APP_VERSION:'');
}


/* ---------- 本日タブ（試作と同じ：1人ずつ 参加｜休憩｜帰宅） ---------- */
function nvTodayState(m){
  var inP=(S.todayParticipants||[]).indexOf(m.id)>=0;
  if(m.status==='gone' && !inP) return 'out';
  if(!inP) return 'off';
  return m.status==='active' ? 'in' : 'rest';
}
function nvRenderToday(){
  var box=document.getElementById('nv-today'), legacy=document.getElementById('legacy-today');
  if(!box||!legacy) return;
  var on=nvPrefs().todayView!=='legacy';
  box.style.display=on?'':'none'; legacy.style.display=on?'none':'';
  [].forEach.call(document.querySelectorAll('.legacy-today-btn'),function(b){ b.style.display=on?'none':''; });
  if(!on) return;
  var R=nvRounds(), fp=nvFirstPlanned(), counts=nvCounts(fp<0?R.length:fp), meta=nvMeta();
  var members=S.members.filter(function(m){ return (m.year||CURRENT_YEAR)===CURRENT_YEAR; });
  var lvOrd={}; S.levels.forEach(function(l){ lvOrd[l.id]=l.order; });
  members.sort(function(a,b){ return ((a.type==='visitor')-(b.type==='visitor')) || ((lvOrd[b.levelId]||0)-(lvOrd[a.levelId]||0)) || String(a.name).localeCompare(String(b.name),'ja'); });
  var n=0,r=0,g=0; members.forEach(function(m){ var s=nvTodayState(m); if(s==='in')n++; else if(s==='rest')r++; else if(s==='out')g++; });
  var d=new Date(), wd='日月火水木金土'.charAt(d.getDay()), N=nvN();
  var h='<div class="nvt-sum">'+(d.getMonth()+1)+'/'+d.getDate()+'('+wd+')　参加 <b>'+n+'</b>人　休憩 '+r+'人　帰宅 '+g+'人'
    +'<br><small>（'+N+'コート＝'+(N*4)+'人が試合、残りは休憩）'+(S.todayDate?'':'　<span class="nvt-warn">まだ練習をはじめていません</span>')+'</small></div>';
  if(!S.todayDate) h+='<button class="nvt-start" onclick="confirmStartSession()">▶ 今日の練習をはじめる</button>';
  h+='<div class="nvt-all"><button onclick="nvTodayAll(\'in\')">✅ 全選択</button><button onclick="nvTodayAll(\'off\')">⬜ 全解除</button></div>';
  var lastVis=null;
  members.forEach(function(m){
    var vis=m.type==='visitor';
    if(vis!==lastVis){ h+='<div class="nvt-grp'+(vis?' vis':'')+'">'+(vis?'ビジター':'正規メンバー')+'</div>'; lastVis=vis; }
    var s=nvTodayState(m), l=getLevelById(m.levelId);
    function b(v,lb){ var to=(v==='in'&&s==='in')?'off':v; return '<button class="'+v+(s===v?' on':'')+'" onclick="nvTodaySet('+m.id+',\''+to+'\')">'+lb+'</button>'; }
    var late=(s==='in'&&meta.offset&&meta.offset[m.id])?'<span class="nvt-late">⏰途中参加</span>':'';
    h+='<div class="nvt-row'+(s==='off'||s==='out'?' off':'')+'"><span class="dot" style="background:'+nvLevelColor(m.levelId)+'"></span>'
      +'<span class="nm">'+escH(m.name)+late+'</span><span class="cnt">'+escH(l.shortName||l.name)+'・'+(counts[m.id]||0)+'試合</span>'
      +'<div class="nvt-seg">'+b('in','参加')+b('rest','休憩')+b('out','帰宅')+'</div></div>';
  });
  box.innerHTML=h;
}
function nvTodayApply(m,v){
  var P=S.todayParticipants, i=P.indexOf(m.id);
  if(v==='in'||v==='rest'){ if(i<0) P.push(m.id); m.status=(v==='in')?'active':'resting'; }
  else { if(i>=0) P.splice(i,1); m.status=(v==='out')?'gone':'active'; }
}
function nvTodayAfter(){ save(); renderToday(); try{ renderTodayRanking(); renderWaiting(); }catch(e){} renderCourts(); }
function nvTodaySet(id,v){
  if(!requireDrawOfficer()) return;
  var m=nvMem(id); if(!m) return;
  pushHistory(); nvTodayApply(m,v); nvTodayAfter();
  toast(m.name+'：'+({in:'参加',off:'不参加',rest:'休憩',out:'帰宅'}[v]));
}
function nvTodayAll(v){
  if(!requireDrawOfficer()) return;
  function go(){
    pushHistory();
    S.members.filter(function(m){ return (m.year||CURRENT_YEAR)===CURRENT_YEAR; }).forEach(function(m){
      if(v==='in'){ if(nvTodayState(m)==='out') return; nvTodayApply(m,'in'); } else nvTodayApply(m,'off');
    });
    nvTodayAfter(); toast(v==='in'?'全員を参加にしました（帰宅の人をのぞく）':'全員を不参加にしました');
  }
  if(v==='off' && nvAnyStarted()) confirmDialog('全解除','全員を「不参加」にしますか？（試合の記録は残ります）',go,'全解除','danger');
  else go();
}

/* ---------- 画面（モーダル）の右上に ✕ ---------- */
function nvAddModalX(){
  [].forEach.call(document.querySelectorAll('.modal-bd'),function(bd){
    var m=bd.querySelector('.modal'); if(!m || m.querySelector('.modal-x-wrap')) return;
    var w=document.createElement('div'); w.className='modal-x-wrap';
    w.innerHTML='<button class="modal-x" aria-label="閉じる">✕</button>';
    w.firstChild.onclick=function(){ closeModal(bd.id); };
    m.insertBefore(w,m.firstChild);
  });
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',nvAddModalX); else nvAddModalX();
