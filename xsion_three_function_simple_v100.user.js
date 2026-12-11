// ==UserScript==
// @name         XSION 時間修正・年休・画像出力 シンプル版 Ver.1.0
// @namespace    xsion-three-function-mini
// @version      1.0.0
// @description  勤怠時間修正・年休指定・勤務時間表PNG出力の3機能だけ。小型ドラッグパネル。
// @match        https://xsion-service.com/nagashimaresort*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
(() => {
  'use strict';
  if(window.top!==window.self)return;
  const overtimeActive=()=>false;
  const attendance = (() => {

    'use strict';

    if (window.top !== window.self) return;

    const KEY = 'xsion-monthly-v4';

    sessionStorage.removeItem('xsion-monthly-v3');

    const clean = s =>
        s.replace(/[\s\u200b：:]/g, '');

    const visible = el =>
        el.getClientRects().length > 0;

    const sleep = ms =>
        new Promise(resolve => setTimeout(resolve, ms));

    const fail = message => {
        throw new Error(message);
    };

    const read = () =>
        JSON.parse(sessionStorage.getItem(KEY) || 'null');

    const write = job =>
        sessionStorage.setItem(KEY, JSON.stringify(job));

    let running = false;
    let cancelled = false;
    let note = '';

    function month() {
        const found = new Set();

        for (const el of document.querySelectorAll(
            'input,select,span,div,td,button'
        )) {
            if (!visible(el)) continue;

            const text = (
                el.tagName === 'INPUT'
                    ? el.value
                    : el.textContent
            ).trim();

            if (/^\d{4}年\s*\d{1,2}月$/.test(text)) {
                found.add(text.replace(/\s/g, ''));
            }
        }

        if (found.size !== 1) {
            fail('表示月を一つに特定できません。月一覧を開いてください。');
        }

        return [...found][0];
    }

    function dateOf(row) {
        return [...row.cells]
            .map(c => c.textContent.trim())
            .find(s =>
                /^\d{1,2}月\d{1,2}日[（(][日月火水木金土][）)]$/.test(s)
            );
    }

    function tableInfo() {
        const candidates = [];

        for (const table of document.querySelectorAll('table')) {
            if (!visible(table)) continue;

            for (const header of table.rows) {
                if (header.closest('table') !== table) continue;

                const labels = [...header.cells]
                    .map(c => clean(c.textContent));

                const names = [
                    '出勤', '退勤', '申請出勤', '申請退勤'
                ];

                if (!names.every(name =>
                    labels.filter(s => s === name).length === 1
                )) continue;

                if ([...header.cells].some(c =>
                    c.colSpan !== 1 || c.rowSpan !== 1
                )) continue;

                if (
                    labels.filter(s => s === '状態').length !== 1
                ) continue;

                candidates.push({
                    table,
                    header,
                    indices: names.map(n => labels.indexOf(n)),
                    statusIndex: labels.indexOf('状態')
                });
            }
        }

        if (candidates.length !== 1) {
            fail('打刻・申請時刻・状態の表を一つに特定できません。');
        }

        return candidates[0];
    }

    function rows(info) {
        return [...info.table.rows].filter(row =>
            row.closest('table') === info.table && dateOf(row)
        );
    }

    function cells(info, row) {
        if (
            row.cells.length !== info.header.cells.length ||
            [...row.cells].some(c =>
                c.colSpan !== 1 || c.rowSpan !== 1
            )
        ) {
            fail('表の列構造が想定と異なります。');
        }

        return info.indices.map(index =>
            row.cells[index].textContent.trim()
        );
    }

    function parse(text) {
        const match = /^(\d{1,2}):([0-5]\d)$/.exec(text);

        return match
            ? Number(match[1]) * 60 + Number(match[2])
            : null;
    }

    // 申請欄は「未申請 (07:00)」のように
    // ラベルや括弧が付くので、時刻の部分だけを読む。
    function parseRequested(text) {
        // 表示側が全角数字・全角コロン・「07時00分」でも読めるようにする。
        // 一つのセルに異なる時刻が複数ある場合は、誤判定防止のため停止。
        const normalized = String(text || '')
            .replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xFF10))
            .replace(/[：﹕]/g, ':')
            .replace(/(\d{1,2})\s*時\s*([0-5]\d)\s*分?/g, '$1:$2');
        const matches = [...normalized.matchAll(/(^|[^\d])(\d{1,2}):([0-5]\d)(?!\d)/g)]
            .map(m => parse(`${m[2]}:${m[3]}`))
            .filter(n => n !== null);
        const distinct = [...new Set(matches)];
        return distinct.length === 1 ? distinct[0] : null;
    }

    function rowState(info, row) {
        const cell = row.cells[info.statusIndex];
        const text = clean(cell.textContent);

        // 「取消」という状態表示と、
        // 取消操作を行うためのボタンを区別する。
        const controls = [
            cell,
            ...cell.querySelectorAll(
                'button,a,input,[role="button"],[onclick]'
            )
        ];

        const cancelAction = controls.some(el =>
            el.matches(
                'button,a,input,[role="button"],[onclick]'
            ) &&
            /取消|取り消/.test(
                (el.value || '') + el.textContent
            )
        );

        const isCancelled =
            /^(取消|取消し|取り消し)(済|済み)?$/.test(text) &&
            !cancelAction;

        return {
            text,
            cancelled: isCancelled,
            cancelAction
        };
    }

    function eligible(text, state) {
        // 出勤・退勤の両方がある日だけ。
        if (
            text.slice(0, 2).some(s => parse(s) === null)
        ) return false;

        // 取消操作のボタンがあるだけでは、
        // 取消済みとは判断しない。
        if (state.cancelAction) return false;

        // 取消済みなら、以前の申請時刻が残っていても対象。
        if (state.cancelled) return true;

        // それ以外は、未入力・未申請で申請欄が空の日だけ。
        return (
            /^(未申請|未入力)?$/.test(state.text) &&
            text.slice(2).every(s =>
                /^(?:[-－—–]{1,2})?$/.test(s)
            )
        );
    }

    function rounded(minutes, up) {
        return (
            up
                ? Math.ceil(minutes / 15)
                : Math.floor(minutes / 15)
        ) * 15;
    }

    function format(minutes) {
        const hour = String(
            Math.floor(minutes / 60)
        ).padStart(2, '0');

        const minute = String(
            minutes % 60
        ).padStart(2, '0');

        return `${hour}:${minute}`;
    }

    function field(label) {
        const pairs = [];

        for (const node of document.querySelectorAll(
            'label,td,th,div,span,p'
        )) {
            if (
                !visible(node) ||
                clean(node.textContent) !== label
            ) continue;

            let el = node;

            for (
                let depth = 0;
                el && depth < 5;
                depth++, el = el.parentElement
            ) {
                const selects = [
                    ...el.querySelectorAll('select')
                ].filter(visible);

                if (selects.length === 2) {
                    if (!pairs.some(pair =>
                        pair[0] === selects[0]
                    )) {
                        pairs.push(selects);
                    }
                    break;
                }

                if (selects.length > 2) break;
            }
        }

        return pairs.length === 1 ? pairs[0] : null;
    }

    function editor() {
        const arrival = field('申請出勤');
        const departure = field('申請退勤');

        if (
            !arrival ||
            !departure ||
            new Set([...arrival, ...departure]).size !== 4
        ) return null;

        return [...arrival, ...departure];
    }

    function editorDate(selects) {
        let row = selects[0].closest('tr');

        while (row) {
            const dates = [
                row,
                row.previousElementSibling
            ]
                .filter(r => r?.tagName === 'TR')
                .map(dateOf)
                .filter(Boolean);

            if (dates.length === 1) return dates[0];

            if (dates.length > 1) {
                fail('編集中の日付が曖昧です。');
            }

            row = row.parentElement?.closest('tr');
        }

        fail('編集欄の日付を確認できません。');
    }

    function editButton(row) {
        const date = dateOf(row);

        const dateCells = [...row.cells].filter(cell =>
            cell.textContent.trim() === date
        );

        if (dateCells.length !== 1) {
            fail('日付のセルを特定できません。');
        }

        const cell = dateCells[0].nextElementSibling;

        if (
            !cell ||
            !/^(TD|TH)$/.test(cell.tagName) ||
            cell.colSpan !== 1
        ) {
            fail(`${date}の鉛筆欄を特定できません。`);
        }

        const nodes = [
            cell,
            ...cell.querySelectorAll('*')
        ].filter(el =>
            visible(el) &&
            !el.closest(':disabled,[aria-disabled="true"]') &&
            !/承認|取消|取り消|削除|申請/.test(
                el.textContent + ' ' + (el.value || '')
            )
        );

        const marked = nodes.filter(el =>
            /編集|修正|edit|pencil|鉛筆/i.test([
                el.getAttribute('title'),
                el.getAttribute('aria-label'),
                el.getAttribute('class'),
                el.getAttribute('alt'),
                el.getAttribute('src')
            ].join(' '))
        );

        const actionable = nodes.filter(el =>
            el.matches(
                'button,a[href],input[type="button"],' +
                'input[type="image"],[role="button"],[onclick]'
            )
        );

        const images = nodes.filter(el =>
            el.matches('img,svg')
        );

        const candidates = marked.length
            ? marked
            : actionable.length
                ? actionable
                : images;

        const targets = candidates.filter(el =>
            !candidates.some(other =>
                other !== el && el.contains(other)
            )
        );

        if (targets.length !== 1) {
            fail(
                `${date}の鉛筆欄：候補${targets.length}個のため停止しました。`
            );
        }

        return targets[0];
    }

    function changeButton() {
        const found = [
            ...document.querySelectorAll(
                'button,a,input[type="submit"],' +
                'input[type="button"],[role="button"]'
            )
        ].filter(el => {
            const text = el.tagName === 'INPUT'
                ? el.value
                : el.textContent;

            return visible(el) &&
                clean(text) === 'タイムカードを変更する';
        });

        if (
            found.length !== 1 ||
            found[0].matches(':disabled,[aria-disabled="true"]')
        ) {
            fail(
                'タイムカード変更ボタンを一つに特定できないか、押せない状態です。'
            );
        }

        return found[0];
    }

    function check(job) {
        if (cancelled || !read()) {
            fail('停止しました。');
        }

        if (
            location.pathname !== job.path ||
            month() !== job.month
        ) {
            fail('ページまたは表示月が変わったため停止しました。');
        }
    }

    // 止まったときに、どこで何が見えていたかを表示するための記録。
    let seen = '';

    async function waitFor(job, get, label) {
        const end = Date.now() + 20000;

        seen = '';

        while (Date.now() < end) {
            check(job);

            const result = get();

            if (result) return result;

            await sleep(300);
        }

        fail(
            `画面の変化を確認できず停止しました。\n` +
            `【待っていたもの】${label}\n` +
            `【最後に見えた内容】${seen || '（記録なし）'}\n`
        );
    }

    function targetRow(job, item) {
        const info = tableInfo();

        const matches = rows(info).filter(row =>
            dateOf(row) === item.date
        );

        if (matches.length !== 1) {
            fail(`${item.date}の行を一つに特定できません。`);
        }

        return {
            info,
            row: matches[0]
        };
    }

    async function run() {
        if (running) return;

        running = true;

        try {
            let job = read();

            while (job && job.index < job.items.length) {
                check(job);

                const item = job.items[job.index];

                note =
                    `${job.month} ` +
                    `${job.index + 1}/${job.items.length}：` +
                    item.date;

                draw();

                if (job.phase === 'saving') {
                    await waitFor(job, () => {
                        if (editor()) {
                            seen = '編集欄が開いたままです';
                            return false;
                        }

                        const { info, row } =
                            targetRow(job, item);

                        const text = cells(info, row);
                        const state = rowState(info, row);

                        seen =
                            `状態「${state.text}」` +
                            `申請出勤「${text[2]}」` +
                            `申請退勤「${text[3]}」`;

                        const recognizedStart = parseRequested(text[2]);
                        const recognizedEnd = parseRequested(text[3]);
                        const correct = !state.cancelled &&
                            recognizedStart === item.out[0] &&
                            recognizedEnd === item.out[1];

                        // この記録はタイムアウト時にも表示する。
                        seen += ` / 読取 ${recognizedStart === null ? '不明' : format(recognizedStart)}` +
                            `～${recognizedEnd === null ? '不明' : format(recognizedEnd)}` +
                            ` / 期待 ${format(item.out[0])}～${format(item.out[1])}` +
                            ` / 取消状態 ${state.cancelled}`;
                        return correct;
                    }, `${item.date}の変更が一覧に反映されること`);

                    job.index++;
                    job.phase = 'next';
                    write(job);

                    continue;
                }

                if (job.phase === 'next') {
                    if (editor()) {
                        fail(
                            '編集欄が開いています。一度閉じてから開始してください。'
                        );
                    }

                    const { info, row } =
                        targetRow(job, item);

                    const text = cells(info, row);
                    const state = rowState(info, row);

                    if (
                        !eligible(text, state) ||
                        state.text !== item.status ||
                        text[2] !== item.requested[0] ||
                        text[3] !== item.requested[1] ||
                        parse(text[0]) !== item.actual[0] ||
                        parse(text[1]) !== item.actual[1]
                    ) {
                        fail(
                            `${item.date}の打刻または申請内容が開始時から変わりました。`
                        );
                    }

                    const button = editButton(row);

                    job.phase = 'editing';
                    write(job);

                    if (typeof button.click === 'function') {
                        button.click();
                    } else {
                        button.dispatchEvent(
                            new MouseEvent('click', {
                                bubbles: true,
                                cancelable: true,
                                view: window
                            })
                        );
                    }
                }

                const selects = await waitFor(job, () => {
                    const found = editor();

                    if (!found) {
                        seen = '申請出勤・申請退勤の選択欄が見つかりません';
                    }

                    return found;
                }, `${item.date}の鉛筆を押した後の編集欄`);

                if (
                    editorDate(selects) !== item.date ||
                    selects.some(select => select.disabled)
                ) {
                    fail(
                        '対象日と編集欄が一致しないか、編集できません。'
                    );
                }

                const numbers = item.out.flatMap(minutes => [
                    Math.floor(minutes / 60),
                    minutes % 60
                ]);

                const values = selects.map((select, index) => {
                    const options = [
                        ...select.options
                    ].filter(option =>
                        !option.disabled &&
                        /^\d{1,2}(?:時|分)?$/.test(
                            option.textContent.trim()
                        ) &&
                        Number(
                            option.textContent
                                .trim()
                                .replace(/[時分]/g, '')
                        ) === numbers[index]
                    );

                    if (options.length !== 1) {
                        fail(
                            `${numbers[index]}の選択肢を一つに特定できません。`
                        );
                    }

                    return options[0].value;
                });

                changeButton();

                selects.forEach((select, index) => {
                    if (!select.isConnected) {
                        fail('入力欄が更新されました。');
                    }

                    select.value = values[index];

                    select.dispatchEvent(
                        new Event('input', {
                            bubbles: true
                        })
                    );

                    select.dispatchEvent(
                        new Event('change', {
                            bubbles: true
                        })
                    );
                });

                await sleep(300);

                check(job);

                if (
                    editorDate(selects) !== item.date ||
                    selects.some((select, index) =>
                        !select.isConnected ||
                        select.value !== values[index]
                    )
                ) {
                    fail(
                        '入力結果を確認できません。変更ボタンは押していません。'
                    );
                }

                const button = changeButton();

                job.phase = 'saving';
                write(job);

                button.click();

                await sleep(500);

                job = read();
            }

            if (job) {
                sessionStorage.removeItem(KEY);

                note =
                    `${job.items.length}日分の変更結果を確認しました。` +
                    '承認・取り消しは押していません。';

                alert(note);
            }

        } catch (error) {
            sessionStorage.removeItem(KEY);

            note =
                error.message +
                ' 変更済みの日はそのままです。';

            if (!cancelled) alert(note);

        } finally {
            running = false;
            draw();
        }
    }

    function start() {
        if (running || read()) return;
        if (overtimeActive()) return alert('残業届処理中は勤怠を変更できません。');

        try {
            if (editor()) {
                fail(
                    '開いている編集欄を閉じ、月一覧に戻ってから開始してください。'
                );
            }

            const currentMonth = month();
            const info = tableInfo();
            const items = [];

            for (const row of rows(info)) {
                const text = cells(info, row);
                const actual = text.slice(0, 2).map(parse);
                const state = rowState(info, row);

                if (!eligible(text, state)) continue;

                const date = dateOf(row);

                if (items.some(item => item.date === date)) {
                    fail('同じ日付の行が重複しています。');
                }

                editButton(row);

                items.push({
                    date,
                    actual,
                    requested: text.slice(2),
                    status: state.text,
                    cancelled: state.cancelled,
                    out: [
                        rounded(actual[0], true),
                        rounded(actual[1], false)
                    ]
                });
            }

            if (!items.length) {
                fail(
                    '対象はありません。両打刻がある未入力日・取消済みの日が対象です。申請中・承認済みの日や、取消操作のボタンしか確認できない日は処理しません。'
                );
            }

            const preview = items.map(item => {
                const label = item.cancelled
                    ? '（取消後の再入力）'
                    : '';

                return (
                    `${item.date}${label} ` +
                    `${format(item.out[0])}～` +
                    `${format(item.out[1])}`
                );
            }).join('\n');

            if (!confirm(
                `${currentMonth}：${items.length}日分\n\n` +
                preview +
                '\n\n鉛筆→入力→タイムカード変更まで' +
                '順に自動実行します。\n' +
                '承認・取り消しは押しません。\n' +
                '開始しますか？'
            )) return;

            cancelled = false;

            write({
                month: currentMonth,
                path: location.pathname,
                items,
                index: 0,
                phase: 'next'
            });

            run();

        } catch (error) {
            alert(error.message);
        }
    }

    function stop() {
        cancelled = true;
        sessionStorage.removeItem(KEY);
        note = '停止しました。送信済みの変更は取り消しません。';
        draw();
    }

    function draw() {
        const status = document.getElementById('xsion-v5-attendance-status');
        if (status) {
            status.textContent = note ||
                (read() ? '勤怠変更：処理を再開しています' : '勤怠変更：待機中');
        }
    }

    function boot() {
        draw();
        if (read()) run();
    }
    return {start, stop, draw, boot, isRunning: () => running || !!read()};


  })();
  // 勤務時間表のPNG画像出力
  const pngExporter = (() => {
  const PANEL_ID = 'xsion-three-function-mini';
  const OVERLAY_ID = 'xsion-worktime-png-preview-integrated-v53';
  const REST_KEY = "xsion-worktime-png-rest-by-day-v02";
  const WORK_BASIS_KEY = 'xsion-work-basis-v521:';
  function basisUserKey() {
    const id=String(document.querySelector('#headLoginUserId')?.value ||
      document.querySelector('#user-account')?.value || '').trim();
    return id ? WORK_BASIS_KEY+id : '';
  }
  function loadBasis() {
    const key=basisUserKey(); if(!key)return {rest:1,base:7.5};
    try {
      const data=JSON.parse(localStorage.getItem(key)||'null');
      if(data && Number.isFinite(data.rest)&&Number.isFinite(data.base) &&
        data.rest>=0&&data.rest<=4&&data.base>=0&&data.base<=24 &&
        Number.isInteger(data.rest*4)&&Number.isInteger(data.base*4))
        return {rest:data.rest,base:data.base};
    }catch(_){}
    return {rest:1,base:7.5};
  }
  function persistBasis(){
    const key=basisUserKey();
    if(!key)throw Error('ログインIDが不明なため、所定実働時間を保存できません。');
    const restInput=document.getElementById(PANEL_ID+'-rest');
    const baseInput=document.getElementById(PANEL_ID+'-base');
    const rest=Number(restInput?.value),base=Number(baseInput?.value);
    if(!Number.isFinite(rest)||!Number.isFinite(base)||rest<0||rest>4||base<0||base>24||
      !Number.isInteger(rest*4)||!Number.isInteger(base*4))
      throw Error('通常休憩・所定実働時間は0.25時間単位で設定してください。');
    localStorage.setItem(key,JSON.stringify({rest,base}));
    const status=document.getElementById(PANEL_ID+'-basis-status');
    if(status){status.textContent='✓ 設定保存済み（利用者別）。② 月間集計を押し直してください。';status.style.color='#087044';}
  }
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
      const annualTagged=[...row.cells].some(c=>/^(年休|有休|有給|年次有給休暇)$/.test(norm(c.textContent)));
      result.set(day, {start, end, source, state, annualTagged});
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

  function restStoreKey(month, person) {
    return `${REST_KEY}:${month}:${person}`;
  }
  function getOverrides(month, person) {
    try {
      const saved = JSON.parse(localStorage.getItem(restStoreKey(month, person)) || '{}');
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch (_) { return {}; }
  }
  function saveOverrides(month, person, overrides) {
    localStorage.setItem(restStoreKey(month, person), JSON.stringify(overrides));
  }
  // X’sion画面上のログイン利用者名を読み取る。IDやメールを氏名に流用しない。
  function validPerson(text) {
    const s = norm(text).replace(/^(氏名|名前|ユーザー名|利用者名|ログインユーザー|ログイン者)\s*[：:]\s*/, '').trim();
    if (!s || s.length > 50 || /\d{4}[\/年]|[@<>{}]/.test(s)) return '';
    if (/^(ログイン|ログアウト|マイページ|ホーム|設定|メニュー|勤怠|従業員|社員|氏名|名前|未設定)$/.test(s)) return '';
    if (/^[A-Za-z0-9._-]+$/.test(s)) return '';
    return s;
  }
  function detectPerson() {
    const selectors = [
      '#headLoginUserName', '#loginUserName', '#userName',
      '[id="loginUserName"]', '[id="user-name"]',
      '[data-user-name]', '[data-username]',
      '.login-user-name', '.loginUserName', '.user-name',
      '.header-user-name', '.headerUserName', '.userName',
      'input[name="userName"]', 'input[name="employeeName"]'
    ];
    const candidates = [];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.closest(`#${PANEL_ID}, #${OVERLAY_ID}`)) continue;
        const val = validPerson(el.value || el.getAttribute('data-user-name') ||
          el.getAttribute('data-username') || el.textContent);
        if (val) candidates.push(val);
      }
    }
    const labels = /^(氏名|ログインユーザー|利用者名|ユーザー名)\s*[：:]\s*(.{2,50})$/;
    for (const el of document.querySelectorAll('header span, header div, nav span, nav div, #header span, #header div, th, dt')) {
      if (!visible(el) || el.closest(`#${PANEL_ID}, #${OVERLAY_ID}`)) continue;
      const text = norm(el.textContent);
      if (text.length > 65) continue;
      const match = labels.exec(text);
      if (match) {
        const val = validPerson(match[2]);
        if (val) candidates.push(val);
      }
    }
    const unique = [...new Set(candidates)];
    return unique.length === 1 ? unique[0] : '';
  }
  function readSettings(requireRealName=false) {
    const actualName=detectPerson();
    const accountId=String(document.querySelector('#headLoginUserId')?.value ||
      document.querySelector('#user-account')?.value || '').trim();
    // 年休・休憩・残業計算には本人を識別できるIDがあれば十分。
    // 氏名表示するPNG出力時だけ、実際の名前の確認を必須とする。
    if(requireRealName && !actualName)
      throw Error('X’sionからログイン氏名を読み取れません。誤った氏名でPNGを出力しないため停止しました。');
    if(!actualName && !accountId)
      throw Error('ログイン利用者の氏名・IDを確認できません。別の利用者の設定との混同を避けるため停止しました。');
    const person=actualName || 'uid:'+accountId;
    const restValue = document.getElementById(PANEL_ID + '-rest').value;
    const baseValue = document.getElementById(PANEL_ID + '-base').value;
    if (!/^\d+(?:\.25|\.5|\.75)?$/.test(restValue) || !/^\d+(?:\.25|\.5|\.75)?$/.test(baseValue)) throw Error('休憩・所定実働時間は0.25時間単位で入力してください。');
    const rest = Math.round(Number(restValue)*60), base = Math.round(Number(baseValue)*60);
    if (rest > 240 || base > 1440) throw Error('休憩・基本時間の設定が範囲外です。');
    return {person, rest, base};
  }


  const ANNUAL_KEY='xsion-v56-annual-days';
  const ANNUAL_LAST='xsion-annual-last-month-v518:';
  // 年休保存は画面ごとに表示が変わり得る氏名ではなく、ログインIDで統一する。
  function annualIdentity() {
    const id=String(document.querySelector('#headLoginUserId')?.value ||
      document.querySelector('#user-account')?.value || '').trim();
    if(!id)throw Error('ログインIDを確認できません。年休指定の混同を防ぐため停止しました。');
    return 'uid:'+id;
  }
  const annualKey=(month,person)=>ANNUAL_KEY+':'+month+':'+person;
  function readAnnualDays(month,person) {
    try { const saved=JSON.parse(localStorage.getItem(annualKey(month,person))||'{}');
      return saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{}; }catch(_){return {}}
  }
  function editAnnualDays() {
    try {
      const raw=readMonth(), person=annualIdentity();
      const saved=readAnnualDays(raw.month,person);
      // 旧版でログイン氏名をキーに保存した指定があれば、同一画面でだけ安全に移行。
      const legacyName=detectPerson();
      if(legacyName && legacyName!==person) {
        const legacy=readAnnualDays(raw.month,legacyName);
        for(const key of Object.keys(legacy))if(legacy[key]===true)saved[key]=true;
      }
      localStorage.setItem(annualKey(raw.month,person),JSON.stringify(saved));
      localStorage.setItem(ANNUAL_LAST+person,raw.month);
      const holder=document.getElementById(PANEL_ID+'-annual-editor');
      holder.replaceChildren();holder.style.display='block';
      const [y,m]=raw.month.split('/').map(Number);
      const daysInMonth=new Date(y,m,0).getDate();
      const heading=document.createElement('div');
      heading.textContent=raw.month+' 年休処理：対象日をプルダウンから選択';
      heading.style.cssText='font-weight:bold;margin:7px 0';holder.append(heading);
      const line=document.createElement('div');
      line.style.cssText='display:flex;flex-wrap:wrap;align-items:center;gap:7px';
      const select=document.createElement('select');
      select.style.cssText='min-width:100px;padding:8px;font-size:14px;max-width:45%';
      for(let day=1;day<=daysInMonth;day++) {
        const op=document.createElement('option');
        op.value=String(day);op.textContent=day+'日';select.append(op);
      }
      const add=button('年休処理を追加',()=>{
        const day=Number(select.value);
        const entry=raw.records.get(day);
        if(entry && entry.start!==null && entry.end!==null &&
           !confirm(day+'日は勤務時刻が入力されています。年休の二重加算はしませんが、指定しますか？'))return;
        saved[day]=true;
        localStorage.setItem(annualKey(raw.month,person),JSON.stringify(saved));
        showSelected();
      });
      line.append(select,add);holder.append(line);
      const current=document.createElement('div');
      current.style.cssText='display:flex;flex-wrap:wrap;gap:5px;margin:8px 0';
      holder.append(current);
      function showSelected() {
        current.replaceChildren();
        const sorted=Object.keys(saved).filter(k=>saved[k]).map(Number)
          .filter(x=>Number.isInteger(x)&&x>=1&&x<=daysInMonth).sort((a,b)=>a-b);
        if(!sorted.length) {current.textContent='年休指定なし';return;}
        for(const day of sorted) {
          const chip=document.createElement('button');chip.type='button';
          chip.textContent=day+'日 年休 ×';
          chip.title=day+'日の年休指定を解除';
          chip.style.cssText='border:1px solid #087f8c;color:#075e68;background:#eef9fa;border-radius:15px;padding:5px 9px;cursor:pointer';
          chip.onclick=()=>{
            delete saved[day];
            localStorage.setItem(annualKey(raw.month,person),JSON.stringify(saved));
            showSelected();
          };
          current.append(chip);
        }
      }
      showSelected();
      const note=document.createElement('div');
      note.textContent='指定は月・利用者ごとに保存。PNGの年休時間は「所定実働時間」と同じ時間で計上します。この画面は年休指定とPNG計上のみ対応し、年休申請の送信は行いません。';
      note.style.cssText='font-size:12px;margin-top:6px';holder.append(note);
    } catch(e) {alert('年休設定：'+e.message)}
  }
  function editRestByDay() {
    try {
      const raw = readMonth(), {person, rest} = readSettings();
      const overrides = getOverrides(raw.month, person);
      const area = document.getElementById(`${PANEL_ID}-rest-editor`);
      area.replaceChildren();
      area.style.display = 'block';
      const heading = document.createElement('div');
      heading.textContent = `${raw.month}／休憩時間を日別に選択（変更は自動保存）`;
      heading.style.cssText = 'font-weight:bold;margin:8px 0';
      area.append(heading);
      const days = [...raw.records].filter(([, r]) => r.start !== null && r.end !== null)
        .sort((a, b) => a[0] - b[0]);
      for (const [day, entry] of days) {
        const line = document.createElement('label');
        line.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 2px;border-bottom:1px solid #ddd';
        const span = entry.end - entry.start;
        const hint = document.createElement('span');
        hint.textContent = `${day}日 ${timeString(entry.start)}〜${timeString(entry.end)}` +
          (span - rest > 720 ? '（12時間超の可能性）' : '');
        const select = document.createElement('select');
        select.style.cssText = 'padding:5px;min-width:128px;font-size:14px';
        const options = [['', `通常 ${fmt(rest)}時間`], ['0','0時間'],['30','0.5時間'],
          ['60','1時間'],['90','1.5時間'],['120','2時間'],['150','2.5時間'],['180','3時間']];
        for (const [v, label] of options) {
          const option = document.createElement('option'); option.value = v;option.textContent = label;
          select.append(option);
        }
        select.value = Object.hasOwn(overrides, String(day)) ? String(overrides[day]) : '';
        select.addEventListener('change', () => {
          if (select.value === '') delete overrides[day];
          else overrides[day] = Number(select.value);
          saveOverrides(raw.month, person, overrides);
        });
        line.append(hint, select);area.append(line);
      }
      if (!days.length) throw Error('勤務日を読み取れませんでした。');
      const note = document.createElement('div');
      note.textContent = '通常は1時間です。例外の日だけ1.5時間などを選択してください。12時間超の日も自動変更はせず、目印を表示します。';
      note.style.cssText='font-size:12px;margin:8px 0';area.append(note);
      area.scrollIntoView({block:'nearest'});
    } catch (e) { alert('休憩時間の日別設定：' + e.message); }
  }

  function calculate(raw, rest, base, person, overrides = {}, annualDays = {}) {
    const [y,m] = raw.month.split('/').map(Number);
    const count = new Date(y, m, 0).getDate();
    const rows = [];
    let actualSum = 0, baseSum = 0, diffSum = 0, annualTotal=0;
    for (let day = 1; day <= count; day++) {
      const entry = raw.records.get(day);
      const dt = new Date(y, m - 1, day);
      const valid = entry && entry.start !== null && entry.end !== null;
      const span = valid ? entry.end - entry.start : null;
      // 標準休憩を使い、指定した日だけ日別の休憩時間を優先する。
      const specified = Object.hasOwn(overrides, String(day)) ? Number(overrides[day]) : null;
      const actualRest = specified !== null && Number.isFinite(specified) && specified >= 0 && specified <= 240
        ? specified : rest;
      const working = valid ? span - actualRest : null;
      if (working != null && working < 0) {
        raw.warnings.push(`${day}日：休憩時間が拘束時間を上回るため空欄にしました`);
      }

      const accepted = working !== null && working >= 0;
      const annualRequested=!!(annualDays[day] || (entry && entry.annualTagged));
      const credited=annualRequested && !accepted;
      if(annualRequested && accepted)
        raw.warnings.push(day+'日：勤務時間と年休が重複。年休の加算を保留しました');
      // 年休は本人が設定した所定実働時間と同じ時間を計上する（6hなら6h、7.5hなら7.5h）。
      const actual=accepted ? working : (credited ? base : null);
      const basic=accepted ? base : (credited ? base : null);
      const diff=accepted ? actual-base : (credited ? 0 : null);
      if(accepted){actualSum+=actual;baseSum+=base;diffSum+=diff;}
      else if(credited){annualTotal+=base;actualSum+=base;baseSum+=base;}
      rows.push({
        day, weekday: jpDays[dt.getDay()], holiday: dt.getDay() === 0 || dt.getDay() === 6,
        annual:credited,start:accepted ? entry.start : null, end:accepted ? entry.end : null,
        span:accepted ? span : null, rest:accepted ? actualRest : null, work:actual,
        cumulative:actualSum, basic, basicCumulative:baseSum, diff,
        overtimeCumulative:diffSum,
      });
    }
    return {rows, y, m, count, person, warnings:[...new Set(raw.warnings)],
      annualTotal,totalWork:actualSum, totalBasic:baseSum, totalDiff:diffSum};
  }

  function renderCanvas(report) {
    // セル縦幅・数値フォントを拡大し、5日単位での閲覧を見やすくする。
    const left = 175, cw = 105, rh = 80, titleH = 88, footerH = 52;
    const labels = ['日付','曜日','出勤','退勤','拘束時間','食事休憩','実働/年休',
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
    const name = String(report.person || '').trim() || '（未入力）';
    ctx.fillText(`氏名　${name}　　 ${report.y}年${report.m}月`, 15, 36);
    ctx.font = '19px sans-serif';
    ctx.fillText('X’sion月間勤怠から作成／時間は10進数表記（例：7.5＝7時間30分）', 15, 69);
    // 5日ごとに切り取って共有するため、表の外側に元の見出しと同じ29pxの氏名を追加。
    // 1～5日は左上の既存氏名を使用。6、11、16、21、26日の各区切りで追加表示（31日は表示しない）。
    ctx.save();
    ctx.fillStyle='#151515';ctx.textAlign='left';ctx.font='bold 29px sans-serif';
    for(const firstDay of [6,11,16,21,26]) {
      if(firstDay > report.count)continue;
      const groupLeft = left+(firstDay-1)*cw;
      // 各5日ブロックの先頭列から表示。月末側は画像外へはみ出さない範囲で描く。
      const availableWidth = Math.min(cw*5-4, width-groupLeft-4);
      ctx.fillText('氏名　'+name, groupLeft+2, 36, availableWidth);
    }
    ctx.restore();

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
      row => row.annual?'年休':''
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
      ctx.font = 'bold 23px sans-serif';
      ctx.fillText(labels[ri], left/2, centerY, left-8);
      for(let d = 0; d < report.count; d++){
        const cellX = left + cw*d + cw/2;
        // 5日ごとの先頭日（1、6、11…）は、日付セル内の上段に氏名、
        // 下段に日付を配置して切り出した画像でも本人名を見えるようにする。
        if (report.rows[d].annual && (ri === 2 || ri === 3)) {
          // 年休日は空欄の「出勤」「退勤」2セルに「年」「休」を大きく表示。
          // 最下段の備考欄「年休」はこれまでどおり維持する。
          ctx.fillStyle = '#155ad7';
          ctx.font = 'bold 55px sans-serif';
          ctx.fillText(ri === 2 ? '年' : '休', cellX, centerY, cw - 10);
          ctx.fillStyle = '#111';
        } else {
          ctx.font = 'bold 27px sans-serif';
          ctx.fillText(rows[ri](report.rows[d]), cellX, centerY, cw-8);
        }
      }
    }
    ctx.textAlign = 'left';ctx.font = '19px sans-serif'; ctx.fillStyle='#222';
    ctx.fillText(`勤務＋年休計上 ${fmt(report.totalWork)}時間（年休 ${fmt(report.annualTotal)}時間）　 基本時間合計 ${fmt(report.totalBasic)}時間　 差引合計 ${fmt(report.totalDiff)}時間`,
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
      const {person, rest, base} = readSettings(true);
      const overrides = getOverrides(raw.month, person);
      const report = calculate(raw, rest, base, person, overrides, readAnnualDays(raw.month, annualIdentity()));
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
        '休憩は日別変更可能。年休は所定実働時間と同じ時間を計上して「年休」と表示します。この版は年休申請の送信は行いません。',
        ...report.warnings];
      warning.textContent=caution.join('　／　');
      overlay.append(bar,scroll,warning);document.body.append(overlay);
    } catch(e) { alert('勤務時間表を作成できません：\n'+e.message); }
  }

  function mountControls(parent) {
    if (document.getElementById(PANEL_ID + '-rest-editor')) return;
    // 休憩時間・所定実働時間はPNG出力と残業申請に共通するため、常に表示する。
    const section=document.createElement('div');section.id=PANEL_ID+'-settings';
    section.style.cssText='border:1px solid #cde2e6;border-radius:6px;margin:6px 0;padding:6px 8px;background:#f5fbfb;width:100%;box-sizing:border-box';
    const settings=document.createElement('div');
    settings.style.cssText='display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0';
    function numeric(label,id,value) {
      const holder=document.createElement('label');
      holder.textContent=label+' ';
      holder.style.cssText='display:inline-flex;align-items:center;gap:4px;white-space:nowrap';
      const field=document.createElement('input');
      field.type='number';field.step='0.25';field.min='0';
      field.max=id==='rest'?'4':'24';field.value=value;field.id=PANEL_ID+'-'+id;
      field.style.cssText='width:65px;font-size:14px;padding:4px;box-sizing:border-box';
      holder.append(field);settings.append(holder);
    }
    const savedBasis=loadBasis();
    numeric('通常休憩(h)','rest',String(savedBasis.rest));
    numeric('所定実働時間(h)','base',String(savedBasis.base));
    for(const id of ['rest','base']) {
      const input=document.getElementById(PANEL_ID+'-'+id) ||
        settings.querySelector('#'+PANEL_ID+'-'+id);
      input.addEventListener('input',()=>{
        const status=settings.parentElement?.querySelector('#'+PANEL_ID+'-basis-status');
        if(status){status.textContent='変更中…入力確定後に自動保存します。';status.style.color='#666';}
      });
      input.addEventListener('change',()=>{
        try {persistBasis()}catch(e){alert(e.message)}
      });
    }
    const basisStatus=document.createElement('small');
    basisStatus.id=PANEL_ID+'-basis-status';
    basisStatus.style.cssText='display:block;margin-top:3px;color:#555';
    basisStatus.textContent='数値変更後、自動保存します。変更したら「② 月間集計」を押し直してください。';
    const editor=document.createElement('div');editor.id=PANEL_ID+'-rest-editor';
    editor.style.cssText='display:none;max-height:43vh;overflow:auto;margin-top:8px';
    const annualEditor=document.createElement('div');annualEditor.id=PANEL_ID+'-annual-editor';
    annualEditor.style.cssText='display:none;max-height:35vh;overflow:auto;margin-top:8px';
    section.append(settings,basisStatus,editor,annualEditor);
    parent.append(section);
  }
  function showSettingEditor(kind) {
    const annual=document.getElementById(PANEL_ID+'-annual-editor');
    const rest=document.getElementById(PANEL_ID+'-rest-editor');
    if(!annual || !rest)
      return alert('設定画面を表示できません。ページを再読み込みしてください。');
    if(kind!=='annual' && kind!=='rest')return;
    const target=kind==='annual'?annual:rest;
    const other=kind==='annual'?rest:annual;
    // ボタンの再押下で対象編集欄だけ閉じ、共通時間設定は常時表示。
    if(target.style.display!=='none') {
      target.style.display='none';
      return;
    }
    other.style.display='none';
    if(kind==='annual')editAnnualDays();
    else editRestByDay();
    if(target.style.display!=='none')
      target.scrollIntoView({block:'nearest',behavior:'smooth'});
  }
  function annualSelection() {
    const person=annualIdentity();
    const month=localStorage.getItem(ANNUAL_LAST+person);
    if(!/^20\d{2}\/(0[1-9]|1[012])$/.test(month||''))
      throw Error('月間タイムカードで「年休」を開き、取得日を選択してください。');
    const [year,m]=month.split('/').map(Number);
    const last=new Date(year,m,0).getDate();
    const dates=Object.keys(readAnnualDays(month,person))
      .filter(d=>/^\d+$/.test(d) && Number(d)>=1 && Number(d)<=last)
      .filter(d=>readAnnualDays(month,person)[d]===true)
      .map(d=>month+'/'+String(Number(d)).padStart(2,'0')).sort();
    if(!dates.length)throw Error('年休の指定日がありません。月間タイムカードで指定してください。');
    return {person,month,dates};
  }
  function overtimeBasis(month) {
    const {person,base,rest}=readSettings();
    return {base,rest,overrides:getOverrides(month,person)};
  }
  return {mountControls,preview,showAnnual:()=>showSettingEditor('annual'),
    showRest:()=>showSettingEditor('rest'),overtimeBasis,annualSelection};
  })();

  const ID='xsion-three-function-mini',POS='xsion-three-function-mini-pos-v1';
  function mount(){
    if(!document.body||document.getElementById(ID))return;
    const p=document.createElement('div');p.id=ID;
    p.style.cssText='position:fixed;left:12px;top:90px;z-index:2147483647;'+
      'max-width:92vw;width:max-content;min-width:0;padding:5px;border:1px solid #087f8c;'+
      'border-radius:8px;background:#fff;color:#222;font:12px sans-serif;'+
      'box-shadow:0 3px 12px #0004;box-sizing:border-box';
    const row=document.createElement('div');
    row.style.cssText='display:flex;align-items:center;gap:3px;flex-wrap:nowrap';
    const handle=document.createElement('span');handle.textContent='⠿';handle.title='ドラッグで移動';
    handle.style.cssText='width:19px;min-width:19px;text-align:center;'+
      'font-size:19px;color:#6b7280;cursor:move;touch-action:none;user-select:none';
    function btn(label,callback,color){
      const b=document.createElement('button');b.type='button';b.textContent=label;
      b.style.cssText='border:0;border-radius:5px;background:'+color+';color:#fff;'+
        'font:bold 12px sans-serif;padding:7px 8px;white-space:nowrap;cursor:pointer';
      b.addEventListener('click',callback);return b;
    }
    const fix=btn('時間修正',()=>attendance.start(),'#087f8c');
    const more=document.createElement('details');more.style.cssText='margin-top:3px;max-width:320px';
    const summary=document.createElement('summary');summary.textContent='時間設定・休憩変更';
    summary.style.cssText='cursor:pointer;font-size:11px;color:#556;user-select:none';
    const settings=document.createElement('div');settings.style.cssText='max-height:50vh;overflow:auto';
    more.append(summary,settings);
    const annual=btn('年休',()=>{
      more.open=true;
      try{pngExporter.showAnnual()}catch(e){alert('年休設定：'+e.message)}
    },'#5067a7');
    const image=btn('画像出力',()=>pngExporter.preview(),'#28845f');
    const stop=btn('停止',()=>attendance.stop(),'#a64545');stop.style.display='none';
    const status=document.createElement('div');status.id='xsion-v5-attendance-status';
    status.style.cssText='max-width:300px;white-space:pre-wrap;overflow-wrap:anywhere;'+
      'font-size:11px;margin-top:3px;display:none';
    row.append(handle,fix,annual,image,stop);
    p.append(row,more,status);document.body.append(p);
    pngExporter.mountControls(settings);
    const update=()=>{
      const working=attendance.isRunning();
      stop.style.display=working?'inline-block':'none';
      fix.disabled=working;
      const message=status.textContent||'';
      status.style.display=working||(message&&!message.includes('勤怠変更：待機中'))?'block':'none';
    };
    new MutationObserver(update).observe(status,{childList:true,subtree:true,characterData:true});
    const prev=attendance.draw;
    attendance.draw=()=>{prev();update()};
    const locate=(x,y)=>{
      p.style.left=Math.max(0,Math.min(Math.max(0,innerWidth-p.offsetWidth),Math.round(x)))+'px';
      p.style.top=Math.max(0,Math.min(Math.max(0,innerHeight-36),Math.round(y)))+'px';
    };
    try{
      const old=JSON.parse(localStorage.getItem(POS)||'null');
      if(old&&Number.isFinite(old.x)&&Number.isFinite(old.y))locate(old.x,old.y);
    }catch(_){}
    let drag=null;
    handle.addEventListener('pointerdown',e=>{
      if(e.pointerType==='mouse'&&e.button!==0)return;
      const rect=p.getBoundingClientRect();
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:rect.left,top:rect.top};
      handle.setPointerCapture(e.pointerId);e.preventDefault();
    });
    handle.addEventListener('pointermove',e=>{
      if(drag&&drag.id===e.pointerId)
        locate(drag.left+e.clientX-drag.x,drag.top+e.clientY-drag.y);
    });
    function done(e){
      if(!drag||drag.id!==e.pointerId)return;
      drag=null;
      try{localStorage.setItem(POS,JSON.stringify({x:parseFloat(p.style.left),y:parseFloat(p.style.top)}))}catch(_){}
    }
    handle.addEventListener('pointerup',done);handle.addEventListener('pointercancel',done);
    addEventListener('resize',()=>{
      const rect=p.getBoundingClientRect();locate(rect.left,rect.top);
    });
    attendance.draw();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});
  else mount();
  new MutationObserver(()=>{if(!document.getElementById(ID))mount()})
    .observe(document.documentElement,{childList:true,subtree:true});
  attendance.boot();
})();
