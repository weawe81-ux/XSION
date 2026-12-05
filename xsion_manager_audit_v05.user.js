// ==UserScript==
// @name         Xsion 管理者 申請者のみ15分丸めチェック 試作 v0.5
// @namespace    https://github.com/weawe81-ux/XSION
// @version      0.5.0
// @description  管理者画面に表示された従業員を巡回し、申請済み報告だけを読み取り専用で照合。承認・取消・保存は行いません。
// @match        *://*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  // Ver.0.3も安全な試作です。従業員名一覧・勤怠表DOMの実測による調整が必要です。
  const ROOT_ID = 'xsion-manager-audit-v05';
  // X’sionは画面遷移後に勤怠表が描画される場合があるため、一定時間再検出する。
  // 表題「タイムカード」「決裁」「未決裁のみ」なども判定に含める。
  function isTargetPage() {
    const url = location.href;
    const text = (document.body?.innerText || '').slice(0, 30000);
    return /xsion|x-sion|nagashimaresort/i.test(url) ||
      /タイムカードの決裁|未決裁のみ|未決裁者一覧|申請出勤|申請退勤|打刻データ/.test(text);
  }
  function initPanel() {
    if (!document.body || document.getElementById(ROOT_ID) || !isTargetPage()) return false;
  const state = {people:[], results:[], index:0, running:false, stopped:false, checked:0};
  const css = (el,s) => {el.style.cssText=s;return el;};
  const make = (tag, text, parent) => {const e=document.createElement(tag);if(text!=null)e.textContent=text;if(parent)parent.appendChild(e);return e;};
  const root=css(make('section',null,document.body),'position:fixed;right:12px;bottom:12px;z-index:2147483646;width:390px;max-width:94vw;max-height:76vh;overflow:auto;color:#19313a;background:#fff;border:2px solid #087f8c;border-radius:9px;box-shadow:0 4px 18px #0004;font:13px system-ui,sans-serif;padding:12px;');
  root.id=ROOT_ID;
  const header=make('div','X’sion 管理者・申請チェック v0.5（試作）',root);
  css(header,'font-weight:700;background:#087f8c;color:#fff;padding:9px;border-radius:5px;margin:-4px -4px 9px;cursor:move;touch-action:none;user-select:none;');
  // ヘッダーをドラッグすると移動。デスクトップ・スマートフォン双方に対応。
  const POSITION_KEY = 'xsion-manager-audit-position';
  function clampPosition(left, top) {
    root.style.left = Math.max(0, Math.min(left, Math.max(0, window.innerWidth - root.offsetWidth))) + 'px';
    root.style.top = Math.max(0, Math.min(top, Math.max(0, window.innerHeight - 45))) + 'px';
    root.style.right = 'auto';
    root.style.bottom = 'auto';
  }
  try {
    const saved = JSON.parse(localStorage.getItem(POSITION_KEY) || 'null');
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top))
      clampPosition(saved.left, saved.top);
  } catch (_) {}
  let dragging = null;
  header.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const box = root.getBoundingClientRect();
    dragging = {pointerId:e.pointerId, x:e.clientX, y:e.clientY, left:box.left, top:box.top};
    header.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  header.addEventListener('pointermove', e => {
    if (!dragging || dragging.pointerId !== e.pointerId) return;
    clampPosition(dragging.left + e.clientX - dragging.x, dragging.top + e.clientY - dragging.y);
  });
  function finishDrag(e) {
    if (!dragging || dragging.pointerId !== e.pointerId) return;
    dragging = null;
    try {
      localStorage.setItem(POSITION_KEY, JSON.stringify({
        left:parseFloat(root.style.left), top:parseFloat(root.style.top)
      }));
    } catch (_) {}
  }
  header.addEventListener('pointerup', finishDrag);
  header.addEventListener('pointercancel', finishDrag);
  const disclaimer=make('div','読み取り・点検専用。承認／取消／保存は実行しません。初回は結果の正確性を必ず照合してください。',root);
  css(disclaimer,'font-size:12px;color:#9a4c05;margin-bottom:8px;');
  const toolbar=make('div',null,root);css(toolbar,'display:flex;gap:6px;flex-wrap:wrap;');
  const btn=(name,fn)=>{const b=make('button',name,toolbar);b.type='button';css(b,'cursor:pointer;border:1px solid #aaa;background:#f7fafb;border-radius:5px;padding:8px;');b.onclick=fn;return b;};
  const info=make('div','未実行',root);css(info,'margin:10px 0;font-weight:600;white-space:pre-wrap;');
  const summary=make('div','',root);
  const report=make('div','',root);css(report,'max-height:38vh;overflow:auto;border-top:1px solid #ddd;');
  const normalize=s=>String(s||'').replace(/[０-９]/g,x=>String(x.charCodeAt(0)-0xff10)).replace(/[：﹕]/g,':').replace(/\s+/g,' ').trim();
  const present=el=>!!el && !!el.getClientRects().length && getComputedStyle(el).visibility!=='hidden' && !el.closest('#'+ROOT_ID);
  const parseHM=s=>{const x=normalize(s).match(/(?:^|\D)(\d{1,2}):([0-5]\d)(?!\d)/);return x? +x[1]*60 + +x[2]:null;};
  const fmt=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  const ceil15=m=>Math.ceil(m/15)*15;
  const floor15=m=>Math.floor(m/15)*15;
  // (1)などは申請数とは確定していないので、名前検出の補助にしか使わない。
  function employees(){
    const all=[...document.querySelectorAll('a,button,[role="button"],td,span,div')].filter(present);
    const items=[];
    for(const el of all){
      const t=normalize(el.textContent);
      if(t.length<2||t.length>38||!/[（(]\d+[）)]/.test(t))continue;
      if(!/^[^：:，,\n]{2,26}[（(]\d+[）)]$/.test(t))continue;
      if(el.querySelectorAll('a,button,[role="button"]').length)continue;
      const clickable=el.closest('a,button,[role="button"]') || (typeof el.onclick==='function'?el:null);
      if(!clickable || clickable.closest('#'+ROOT_ID))continue;
      const name=t.replace(/\s*[（(]\d+[）)]$/,'').trim();
      if(!name||items.some(x=>x.name===name))continue;
      items.push({name,el:clickable});
    }
    return items;
  }
  // 申請時刻が明示されている「申請中」の行だけを読み取る。
  // 画面切替中や別社員の表では決して「正常」と判定しない。
  const labelOf=s=>normalize(s).replace(/\s/g,'');
  const employeeKey=s=>normalize(s).replace(/[\s　]/g,'').replace(/\([^)]*\)/g,'');
  function selectedEmployeeName() {
    const text=document.body?.innerText||'';
    // 黄色の氏名帯に「氏名：従業員名　決裁者：」がある画面専用
    const match=text.match(/氏名\s*[:：]\s*(.{1,55}?)\s*(?:決裁者|確定者)\s*[:：]/);
    return match?normalize(match[1]):'';
  }
  function readRows(){
    const tables=[...document.querySelectorAll('table')].filter(present);
    for(const table of tables){
      const trs=[...table.querySelectorAll('tr')];
      const hIndex=trs.findIndex(tr=>/出勤/.test(tr.innerText||'') && /退勤/.test(tr.innerText||'') && /申請/.test(tr.innerText||''));
      if(hIndex<0)continue;
      const headers=[...trs[hIndex].querySelectorAll('th,td')].map(x=>labelOf(x.textContent));
      const findCol=(patterns,except)=>headers.findIndex(h=>patterns.some(p=>p.test(h)) && !(except&&except.test(h)));
      const rawIn=findCol([/^出勤$/, /^(実)?出勤(打刻)?$/],/申請|承認/);
      const rawOut=findCol([/^退勤$/, /^(実)?退勤(打刻)?$/],/申請|承認/);
      const appIn=findCol([/申請出勤/,/出勤申請/]);
      const appOut=findCol([/申請退勤/,/退勤申請/]);
      const status=findCol([/状態/,/状況/]);
      const date=findCol([/日付/,/年月日/,/勤務日/]);
      if([rawIn,rawOut,appIn,appOut,status,date].some(x=>x<0))continue;
      const data=[];
      let ambiguous=0;
      for(const tr of trs.slice(hIndex+1)){
        // colspanなどで列がずれる行は判定に使用しない。
        const cells=[...tr.children].filter(x=>x.matches('td,th'));
        if(cells.length<headers.length){ if(/申請中/.test(tr.innerText||''))ambiguous++;continue; }
        const get=i=>normalize(cells[i]?.innerText||cells[i]?.textContent);
        const st=get(status), day=get(date);
        // 休み・打刻漏れ・空欄の行は、未申請なら必ず除外する。
        if(!/申請中|承認待|未決裁/.test(st))continue;
        if(!/^\d{1,2}月\d{1,2}日/.test(day) && !/^\d{1,2}\/\d{1,2}/.test(day)) {
          ambiguous++;continue;
        }
        const a=get(appIn),b=get(appOut),rawA=get(rawIn),rawB=get(rawOut);
        const appliedIn=parseHM(a),appliedOut=parseHM(b);
        const issues=[];
        if(appliedIn===null && appliedOut===null){
          // 申請中と表示されているのに申請時刻がない場合は判定不能
          data.push({date:day,issues:[],unknown:'申請中の表示がありますが、申請時刻が取得できません',status:st});
          continue;
        }
        const check=(kind,raw,applied,rule)=>{
          const r=parseHM(raw),p=parseHM(applied);
          if(r===null||p===null)return kind+'の打刻・申請時刻が不足しています';
          const expected=rule(r);
          if(expected!==p)issues.push(kind+' '+fmt(r)+' → 申請 '+fmt(p)+'（正 '+fmt(expected)+'）');
          return '';
        };
        const missing=[
          check('出勤',rawA,a,ceil15),
          check('退勤',rawB,b,floor15)
        ].filter(Boolean);
        data.push({date:day,issues,unknown:missing.join(' / '),status:st});
      }
      return {rows:data,matched:true,ambiguous};
    }
    return {rows:[],matched:false,ambiguous:0};
  }
  // 勤怠表が対象社員のデータに実際に更新されたかを内容で検証する。
  // 氏名帯だけ先に変わり、表の内容が前社員のままになるケースを防止。
  function tableFingerprint() {
    const tables=[...document.querySelectorAll('table')].filter(present);
    for(const table of tables) {
      const headers=(table.querySelector('tr')?.innerText||'')+' '+(table.innerText||'').slice(0,500);
      if(!/出勤/.test(headers)||!/退勤/.test(headers)||!/申請/.test(headers))continue;
      const rows=[...table.querySelectorAll('tr')].map(row=>normalize(row.innerText||row.textContent)).join('\n');
      return rows;
    }
    return '';
  }
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function waitForEmployee(person, beforeName, beforeTable, maxMs=8500) {
    const start=Date.now();
    let stable=0, previous='';
    const target=employeeKey(person.name);
    const changedPerson=employeeKey(beforeName)!==target;
    while(Date.now()-start<maxMs && !state.stopped) {
      await pause(300);
      const name=selectedEmployeeName(), table=tableFingerprint();
      const samePerson=!!name&&employeeKey(name)===target;
      // 前の従業員の表と同じ内容なら「正常」「要確認」を出さない。
      const tableUpdated=!!table && (!beforeTable || table!==beforeTable);
      const evidence=tableUpdated && samePerson;
      const snapshot=name+'|'+table;
      if(evidence && snapshot===previous && Date.now()-start>900)stable++;
      else stable=0;
      previous=snapshot;
      if(stable>=3)return {ok:true};
    }
    return {ok:false,reason:changedPerson
      ? '氏名切替後の勤怠表更新を確認できません（旧社員データの混入防止）'
      : '対象者の勤怠表が更新されたことを確認できません（誤判定防止）'};
  }

  function render(){
    const checked=state.results.length;
    const bad=state.results.filter(x=>x.kind==='error');
    const unknown=state.results.filter(x=>x.kind==='unknown');
    const good=state.results.filter(x=>x.kind==='ok');
    const noApplication=state.results.filter(x=>x.kind==='none');
    summary.textContent='検査済 '+checked+'/'+state.people.length+'人｜正常 '+good.length+'｜要確認 '+bad.length+'｜判定不能 '+unknown.length+'｜申請なし '+noApplication.length;
    report.replaceChildren();
    for(const item of [...bad,...unknown,...good,...noApplication]){
      const line=make('div',null,report);
      css(line,'padding:8px 3px;border-bottom:1px solid #e7e7e7;');
      const title=make('strong',(item.kind==='error'?'⚠ ':item.kind==='ok'?'✓ ':item.kind==='none'?'— ':'? ')+item.name+'：'+({error:'要確認',unknown:'判定不能',ok:'丸め正常',none:'申請なし'}[item.kind]),line);
      title.style.color=item.kind==='error'?'#b4212f':item.kind==='ok'?'#067042':'#675c42';
      for(const note of item.notes)make('div',note,line).style.fontSize='12px';
    }
  }
  function assess(person){
    const displayed=selectedEmployeeName();
    if(!displayed || employeeKey(displayed)!==employeeKey(person.name))
      return {name:person.name,kind:'unknown',notes:['氏名照合失敗。現在表示中：'+(displayed||'不明')]};
    const d=readRows();
    if(!d.matched)return {name:person.name,kind:'unknown',notes:['勤怠表の列構成を確認できません']};
    if(d.ambiguous)return {name:person.name,kind:'unknown',notes:['申請中の行に列ずれ・不明な日付があります：'+d.ambiguous+'件']};
    if(!d.rows.length)return {name:person.name,kind:'none',notes:['対象期間に申請中の勤務日なし']};
    const errors=d.rows.filter(x=>x.issues.length);
    const unknowns=d.rows.filter(x=>x.unknown);
    if(unknowns.length)return {name:person.name,kind:'unknown',notes:unknowns.map(x=>x.date+'：'+x.unknown)};
    if(errors.length)return {name:person.name,kind:'error',notes:errors.flatMap(x=>x.issues.map(i=>x.date+'：'+i))};
    return {name:person.name,kind:'ok',notes:['申請中 '+d.rows.length+'日分：出退勤15分丸め一致（申請内容全体の正確性は未確認）']};
  }
  async function start(){
    if(state.running)return;
    state.people=employees();state.results=[];state.index=0;state.stopped=false;render();
    if(!state.people.length){
      info.textContent='従業員名を自動検出できませんでした。画面構造の調整が必要です。';return;
    }
    state.running=true;
    info.textContent='検出 '+state.people.length+'人。一括点検中（承認操作なし）';
    try{
      for(const person of state.people){
        if(state.stopped)break;
        info.textContent='点検中 '+(state.results.length+1)+'/'+state.people.length+'：'+person.name;
        if(!person.el.isConnected){
          state.results.push({name:person.name,kind:'unknown',notes:['社員一覧が再描画されました。クリック先を特定できません']});
          render();continue;
        }
        const beforeName=selectedEmployeeName();
        const beforeTable=tableFingerprint();
        try{person.el.click();}catch(e){state.results.push({name:person.name,kind:'unknown',notes:['社員の画面を開けません：'+e.message]});render();continue;}
        const settled=await waitForEmployee(person,beforeName,beforeTable);
        if(!settled.ok){state.results.push({name:person.name,kind:'unknown',notes:[settled.reason]});render();continue;}
        // 非同期画面更新が残っていないか最終確認。
        const expectedTable=tableFingerprint();
        const result=assess(person);
        if(expectedTable!==tableFingerprint() || employeeKey(selectedEmployeeName())!==employeeKey(person.name)) {
          state.results.push({name:person.name,kind:'unknown',notes:['判定中に画面が更新されました。再点検してください']});
        } else {
          state.results.push(result);
        }
        render();
      }
    } finally {
      state.running=false;
      info.textContent=state.stopped?'中断しました。未検査の社員は正常判定しません。':'点検終了。実画面で照合してください。';
    }
  }
  const startBtn=btn('申請者を一括点検',start);
  btn('停止',()=>{state.stopped=true;info.textContent='中断を要求しました。';});
  btn('再検出',()=>{state.people=employees();info.textContent='現在の社員候補：'+state.people.length+'人';});
  btn('CSV保存',()=>{
    const rows=[['社員','判定','内容'],...state.results.map(x=>[x.name,({error:'要確認',unknown:'判定不能',ok:'丸め正常',none:'申請なし'}[x.kind]),x.notes.join(' / ')])];
    const escapeCell=v=>'"'+String(v).replace(/"/g,'""')+'"';
    const csv='\ufeff'+rows.map(a=>a.map(escapeCell).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='xsion_manager_check.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  });
  btn('閉じる',()=>{state.stopped=true;root.remove();});
  const init=employees();
  info.textContent='従業員候補：'+init.length+'人（試作版：画面構造によって要調整）';
    return true;
  }
  if (initPanel()) return;
  // 管理者画面へのSPA遷移・遅延表示を待ち、対象ページだけでパネルを起動
  const observer = new MutationObserver(() => {
    if (initPanel()) observer.disconnect();
  });
  observer.observe(document.documentElement, {childList:true,subtree:true});
  const retry = setInterval(() => {
    if (initPanel()) { clearInterval(retry); observer.disconnect(); }
  }, 1000);
  setTimeout(() => { clearInterval(retry); observer.disconnect(); }, 60000);
})();
