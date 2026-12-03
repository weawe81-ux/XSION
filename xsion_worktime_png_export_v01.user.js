// ==UserScript==
// @name         XSION 勤務時間表 PNG出力 試作 Ver.0.1
// @namespace    xsion-worktime-png-export
// @version      0.1.0
// @description  月間タイムカードを読み取り、提出用の勤務時間表をPNGで保存（勤怠変更・申請操作はしない）
// @match        https://xsion-service.com/nagashimaresort*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
(() => {
  'use strict';
  if (window.top !== window.self) return;

  const PANEL_ID = 'xsion-worktime-png-panel-v01';
  const OVERLAY_ID = 'xsion-worktime-png-preview-v01';
  const DEFAULT_REST = 60;
  const DEFAULT_BASE = 450; // 7時間30分
  const jpDays = ['日', '月', '火', '水', '木', '金', '土'];

  const visible = el => !!el && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden';
  const norm = x => String(x ?? '')
    .replace(/[０-９]/g, v => String(v.charCodeAt(0) - 0xff10))
    .replace(/[：﹕]/g, ':')
    .replace(/\s+/g, ' ').trim();
  const compact = x => norm(x).replace(/[\s:：]/g, '');
  const fmt = mins => {
    if (mins == null) return '';
    const n = Math.round(mins / 15) / 4;
    return String(+n.toFixed(2)); // 7.25、8.5などの10進時間
  };
  const timeString = mins => {
    const h = Math.floor(mins / 60), m = mins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };
  const parseTime = value => {
    const raw = norm(value).replace(/(\d{1,2})\s*時\s*([0-5]\d)\s*分?/g, '$1:$2');
    const found = [...raw.matchAll(/(^|[^\d])(\d{1,2}):([0-5]\d)(?!\d)/g)]
      .map(m => +m[2] * 60 + +m[3]);
    const distinct = [...new Set(found)];
    if (distinct.length === 1) return distinct[0];
    if (distinct.length > 1) {
      // 「承認(07:15)」のように承認値が明示されている場合はそちらを採用
      const approved = [...raw.matchAll(/承認\s*[（(]?\s*(\d{1,2}):([0-5]\d)/g)]
        .map(m => +m[1] * 60 + +m[2]);
      if (approved.length === 1) return approved[0];
    }
    return null;
  };
  const dateValue = d => {
    const s = d.split('/');
    return new Date(+s[0], +s[1] - 1, +s[2]);
  };

  function getMonth() {
    const all = new Set();
    for (const el of document.querySelectorAll('input,span,div,td,button,select')) {
      if (!visible(el) || el.closest(`#${PANEL_ID}`) || el.closest(`#${OVERLAY_ID}`)) continue;
      const t = norm(el.tagName === 'INPUT' ? el.value : el.textContent);
      const match = /^(20\d{2})年\s*(\d{1,2})月$/.exec(t);
      if (match) all.add(`${match[1]}/${match[2].padStart(2, '0')}`);
    }
    if (all.size !== 1) throw Error('表示月を特定できません。X’sionの月間タイムカードを開いてください。');
    return [...all][0];
  }

  function getTable() {
    const found = [];
    for (const table of document.querySelectorAll('table')) {
      if (!visible(table)) continue;
      for (const row of table.rows) {
        if (row.closest('table') !== table) continue;
        const h = [...row.cells].map(c => compact(c.textContent));
        const keys = ['出勤', '退勤', '申請出勤', '申請退勤', '状態'];
        if (!keys.every(k => h.filter(v => v === k).length === 1)) continue;
        if ([...row.cells].some(c => c.colSpan !== 1 || c.rowSpan !== 1)) continue;
        found.push({table, width: row.cells.length, ix: keys.map(k => h.indexOf(k))});
      }
    }
    if (found.length !== 1) throw Error('月間勤怠一覧の表を1つに特定できません。');
    return found[0];
  }

  function readMonth() {
    const month = getMonth(), t = getTable();
    const result = new Map();
    const warnings = [];
    for (const row of t.table.rows) {
      if (row.closest('table') !== t.table) continue;
      const mark = [...row.cells].map(c => norm(c.textContent))
        .find(s => /^\d{1,2}月\d{1,2}日[（(][日月火水木金土][）)]$/.test(s));
      if (!mark) continue;
      const m = /^(\d{1,2})月(\d{1,2})日/.exec(mark);
      if (+m[1] !== +month.slice(5)) throw Error('表の日付と表示月が一致しません。');
      if (row.cells.length !== t.width || [...row.cells].some(c => c.colSpan !== 1 || c.rowSpan !== 1))
        throw Error(`${mark} の表構造が異なります。`);
      const day = +m[2];
      if (result.has(day)) throw Error(`${day}日が重複しています。`);
      const [actualIn, actualOut, requestIn, requestOut, state] =
        t.ix.map(i => norm(row.cells[i].textContent));
      const reqStart = parseTime(requestIn), reqEnd = parseTime(requestOut);
      const rawStart = parseTime(actualIn), rawEnd = parseTime(actualOut);
      // 申請済みの時刻が両方ある場合は優先。それ以外は両方の実打刻を採用。
      let start = null, end = null, source = '';
      if (reqStart != null && reqEnd != null) {
        start = reqStart; end = reqEnd; source = '申請';
      } else if (rawStart != null && rawEnd != null) {
        start = rawStart; end = rawEnd; source = '実打刻';
      } else if (reqStart != null || reqEnd != null || rawStart != null || rawEnd != null) {
        warnings.push(`${day}日：片方の時刻しか確認できず、空欄にしました`);
      }
      if (start != null && (end < start || end - start > 24 * 60)) {
        warnings.push(`${day}日：日付またぎ・不正時刻の可能性があるため空欄にしました`);
        start = end = null;
      }
      // 申請値を読むだけであり、承認済みの確定時刻とは限らない。
      result.set(day, {start, end, source, state});
    }
    if (!result.size) throw Error('勤怠の日付行がありません。');
    return {month, records:result, warnings};
  }

  function button(label, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'background:#087f8c;color:white;border:0;border-radius:5px;' +
      'padding:8px 12px;font-size:13px;cursor:pointer';
    b.addEventListener('click', fn);
    return b;
  }

  function calculate(raw, rest, base) {
    const [y,m] = raw.month.split('/').map(Number);
    const count = new Date(y, m, 0).getDate();
    const rows = [];
    let actualSum = 0, baseSum = 0, diffSum = 0;
    for (let day = 1; day <= count; day++) {
      const entry = raw.records.get(day);
      const dt = new Date(y, m - 1, day);
      const valid = entry && entry.start !== null && entry.end !== null;
      const span = valid ? entry.end - entry.start : null;
      const working = valid ? span - rest : null;
      if (working != null && working < 0) {
        raw.warnings.push(`${day}日：休憩時間が拘束時間を上回るため空欄にしました`);
      }
      const accepted = working !== null && working >= 0;
      const actual = accepted ? working : null;
      const basic = accepted ? base : null;
      const diff = accepted ? actual - base : null;
      if (accepted) {
        actualSum += actual; baseSum += base; diffSum += diff;
      }
      rows.push({
        day, weekday: jpDays[dt.getDay()], holiday: dt.getDay() === 0 || dt.getDay() === 6,
        start:accepted ? entry.start : null, end:accepted ? entry.end : null,
        span:accepted ? span : null, rest:accepted ? rest : null, work:actual,
        cumulative:actualSum, basic, basicCumulative:baseSum, diff,
        overtimeCumulative:diffSum,
      });
    }
    return {rows, y, m, count, warnings:[...new Set(raw.warnings)],
      totalWork:actualSum, totalBasic:baseSum, totalDiff:diffSum};
  }

  function renderCanvas(report) {
    // 画像は横長。31日×約104px、ラベル欄164px。
    const left = 160, cw = 105, rh = 56, titleH = 88, footerH = 52;
    const labels = ['日付','曜日','出勤','退勤','拘束時間','食事休憩','実労働',
      '累計','基本時間','基本累計','差引','時間外累計','他部署応援等'];
    const height = titleH + labels.length * rh + footerH;
    const width = left + cw * report.count;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('画像の描画機能を利用できません。');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#151515';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 29px sans-serif';
    ctx.fillText(`勤務時間表（${report.y}年${report.m}月）`, 15, 36);
    ctx.font = '19px sans-serif';
    ctx.fillText('X’sion月間勤怠から作成／時間は10進数表記（例：7.5＝7時間30分）', 15, 69);

    const rows = [
      r => String(r.day),
      r => r.weekday,
      r => r.start == null ? '' : fmt(r.start),
      r => r.end == null ? '' : fmt(r.end),
      r => fmt(r.span),
      r => fmt(r.rest),
      r => fmt(r.work),
      r => fmt(r.cumulative),
      r => fmt(r.basic),
      r => fmt(r.basicCumulative),
      r => fmt(r.diff),
      r => fmt(r.overtimeCumulative),
      () => ''
    ];
    const top = titleH;
    // 曜日背景は薄いグレー、土日は列を薄く塗る
    for (let d = 0; d < report.count; d++) {
      if (report.rows[d].holiday) {
        ctx.fillStyle = '#f4f6f8';
        ctx.fillRect(left + cw*d, top, cw, rh*labels.length);
      }
    }
    for (let r = 0; r < labels.length; r++) {
      ctx.fillStyle = '#f0f0f0';
      ctx.fillRect(0, top + r*rh, left, rh);
      if (r === 0 || r === 6 || r === 11) {
        ctx.fillStyle = '#f5fafb';
        ctx.fillRect(left, top + r*rh, cw*report.count, rh);
      }
    }
    ctx.strokeStyle = '#555'; ctx.lineWidth = 1;
    for (let r = 0; r <= labels.length; r++) {
      const y = top + r * rh + .5;
      ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();
    }
    for (let d = 0; d <= report.count; d++) {
      const x = left + d*cw + .5;
      ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,top+labels.length*rh);ctx.stroke();
    }
    ctx.beginPath();ctx.moveTo(.5,top);ctx.lineTo(.5,top+labels.length*rh);ctx.stroke();
    ctx.fillStyle = '#111';ctx.textAlign='center';
    for (let ri = 0; ri < labels.length; ri++) {
      const centerY = top + ri*rh + rh/2;
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(labels[ri], left/2, centerY);
      for(let d = 0; d < report.count; d++){
        ctx.font = 'bold 22px sans-serif';
        ctx.fillText(rows[ri](report.rows[d]), left + cw*d + cw/2, centerY);
      }
    }
    ctx.textAlign = 'left';ctx.font = '19px sans-serif'; ctx.fillStyle='#222';
    ctx.fillText(`実労働合計 ${fmt(report.totalWork)}時間　 基本時間合計 ${fmt(report.totalBasic)}時間　 差引合計 ${fmt(report.totalDiff)}時間`,
      15, top + labels.length*rh + 29);
    return canvas;
  }

  function download(canvas, report) {
    const filename = `XSION_勤務時間表_${report.y}年${String(report.m).padStart(2,'0')}月.png`;
    canvas.toBlob(blob => {
      if (!blob) { alert('PNG生成に失敗しました。'); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    }, 'image/png');
  }

  function preview() {
    try {
      const raw = readMonth();
      const restValue = document.getElementById(`${PANEL_ID}-rest`).value;
      const baseValue = document.getElementById(`${PANEL_ID}-base`).value;
      if (!/^\d+(?:\.25|\.5|\.75)?$/.test(restValue) ||
          !/^\d+(?:\.25|\.5|\.75)?$/.test(baseValue))
        throw Error('休憩・基本時間は0.25時間単位で入力してください。');
      const rest = Math.round(Number(restValue)*60);
      const base = Math.round(Number(baseValue)*60);
      if (rest > 240 || base > 1440) throw Error('休憩・基本時間の設定が範囲外です。');
      const report = calculate(raw, rest, base);
      const canvas = renderCanvas(report);
      document.getElementById(OVERLAY_ID)?.remove();
      const overlay = document.createElement('div');overlay.id=OVERLAY_ID;
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#000b;' +
        'display:flex;flex-direction:column;padding:12px;box-sizing:border-box;color:#111';
      const bar = document.createElement('div');
      bar.style.cssText='display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:white;padding:10px;border-radius:7px';
      const desc=document.createElement('span');
      desc.style.cssText='font:14px sans-serif;flex:1';
      desc.textContent=`${report.y}年${report.m}月の勤務時間表／対象${raw.records.size}日`;
      const dl=button('PNGを保存',()=>download(canvas, report));
      const close=button('閉じる',()=>overlay.remove());
      bar.append(desc,dl,close);
      const scroll=document.createElement('div');
      scroll.style.cssText='overflow:auto;flex:1;margin-top:8px;background:white;border-radius:6px';
      canvas.style.cssText='display:block;width:100%;min-width:1000px;height:auto';
      scroll.append(canvas);
      const warning=document.createElement('div');
      warning.style.cssText='background:#fff7dd;padding:7px 12px;font:13px sans-serif;max-height:110px;overflow:auto';
      const caution=['試作版：表示されている月間タイムカードから読み取ります。会社提出前にすべての数値をご確認ください。',
        '食事休憩は設定値を勤務日に一律適用。基本時間は勤務日に一律適用。時間外累計は差引の累計であり、会社の正式な残業認定や相殺とは異なります。',
        ...report.warnings];
      warning.textContent=caution.join('　／　');
      overlay.append(bar,scroll,warning);document.body.append(overlay);
    } catch(e) { alert('勤務時間表を作成できません：\n'+e.message); }
  }

  function mount() {
    if (!document.body || document.getElementById(PANEL_ID)) return;
    const p=document.createElement('section');p.id=PANEL_ID;
    p.style.cssText='position:fixed;right:12px;bottom:15px;z-index:2147483600;' +
      'background:white;border:2px solid #087f8c;border-radius:8px;box-shadow:0 4px 16px #0004;' +
      'padding:9px;color:#111;font:13px sans-serif;max-width:94vw';
    const heading=document.createElement('div');heading.textContent='勤務時間表 PNG出力【試作】';
    heading.style.cssText='font-weight:bold;margin-bottom:7px';
    const settings=document.createElement('div');
    settings.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px';
    function numeric(title,id,value) {
      const l=document.createElement('label');l.textContent=title+' ';
      const input=document.createElement('input');input.type='number';input.step='0.25';
      input.min='0';input.max=id==='rest'?'4':'24';input.value=value;input.id=`${PANEL_ID}-${id}`;
      input.style.cssText='width:58px;font-size:14px;padding:4px';
      l.append(input);settings.append(l);
    }
    numeric('休憩(h)','rest','1');numeric('基本(h)','base','7.5');
    p.append(heading,settings,button('月間勤怠 → PNGプレビュー',preview));
    document.body.append(p);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});
  else mount();
  new MutationObserver(()=>{if(!document.getElementById(PANEL_ID))mount();})
    .observe(document.documentElement,{childList:true,subtree:true});
})();