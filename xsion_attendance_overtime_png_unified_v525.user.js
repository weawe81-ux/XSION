// ==UserScript==
// @name         XSION 勤怠・残業届 一括管理 Ver.5.25
// @namespace    xsion-attendance-overtime-unified-v5
// @version      5.25.0
// @description  勤怠15分丸め・月間残業集計/相殺・一括一時保存・一括正式申請を1パネルに統合
// @match        https://xsion-service.com/nagashimaresort*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
(() => {
  'use strict';
  if (window.top !== window.self) return;
  let overtimeActive = () => false;
  // 勤怠処理：Ver.3.2.4のロジックを維持（操作パネルのみ統合）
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
  const PANEL_ID = 'xsion-overtime-unified-v4';
  const OVERLAY_ID = 'xsion-worktime-png-preview-integrated-v53';
  const REST_KEY = "xsion-worktime-png-rest-by-day-v02";
  const AUTO_LONG_SPAN_MIN = 12 * 60 + 30;
  const AUTO_LONG_REST_MIN = 90;
  // 手動指定があればそちらを優先。指定なしで拘束12時間30分以上なら休憩90分。
  function resolveDailyRest(span, normalRest, overrides, day) {
    const explicit = Object.hasOwn(overrides, String(day)) ? Number(overrides[day]) : null;
    if (explicit !== null && Number.isFinite(explicit) && explicit >= 0 && explicit <= 240)
      return {minutes:explicit, source:'manual'};
    if (span !== null && Number.isFinite(span) && span >= AUTO_LONG_SPAN_MIN)
      return {minutes:AUTO_LONG_REST_MIN, source:'auto-long'};
    return {minutes:normalRest, source:'normal'};
  }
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
      note.textContent='指定は月・利用者ごとに保存。PNGの年休時間は「所定実働時間」と同じ時間で計上します。年休一括一時保存・正式申請は別途操作してください。';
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
        const automatic = resolveDailyRest(span, rest, {}, day);
        hint.textContent = `${day}日 ${timeString(entry.start)}〜${timeString(entry.end)}（拘束${fmt(span)}時間）` +
          (automatic.source === 'auto-long' ? '【自動休憩1.5時間】' : '');
        const select = document.createElement('select');
        select.style.cssText = 'padding:5px;min-width:128px;font-size:14px';
        const options = [['', `自動：${fmt(automatic.minutes)}時間`], ['0','0時間'],['30','0.5時間'],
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
      note.textContent = '拘束12時間29分までは通常休憩（基本1時間）、12時間30分以上は自動で休憩1.5時間。手動選択した日は設定値が優先され、自動判定で上書きされません。変更は自動保存します。';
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
      // 拘束12時間30分以上は自動で90分。日別手動指定が最優先。
      const actualRest = resolveDailyRest(span, rest, overrides, day).minutes;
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
        '休憩は拘束12時間30分以上で自動1.5時間（手動指定が優先）。年休は所定実働時間と同じ時間を計上し「年休」と表示します。年休の一時保存・正式申請は専用ボタンから操作してください。',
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
    showRest:()=>showSettingEditor('rest'),overtimeBasis,annualSelection,resolveDailyRest};
  })();
  // 残業処理：Ver.4.1.1のロジックを維持（操作パネルのみ統合）
  (() => {

  'use strict';
  if (window.top !== window.self) return;

  const ID = 'xsion-overtime-unified-v4';
  const STORE = 'xsion-overtime-unified-v4-state';
  const POS = 'xsion-overtime-unified-v4-pos';

  // 残業の基準はPNG出力設定の「基本時間」と「通常休憩」に一本化。
  // 追加の残業専用設定欄は設けない。
  const $ = s => document.querySelector(s);
  const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const norm = s => String(s ?? '').replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10)).replace(/[：﹕]/g, ':');
  const shown = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const matches = sel => [...document.querySelectorAll(sel)].filter(shown);
  const fmt = n => String(Math.floor(Math.abs(n) / 60)).padStart(2, '0') + ':' + String(Math.abs(n) % 60).padStart(2, '0');
  const minutes = s => { const m = /^(\d{1,2}):([0-5]\d)$/.exec(s); return m && +m[1] < 48 ? +m[1] * 60 + +m[2] : null; };
  const dateKey = s => {
    const m = norm(s).match(/(20\d{2})[\/年.\-]\s*(\d{1,2})[\/月.\-]\s*(\d{1,2})/);
    return m ? `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}` : '';
  };
  const account = () => $('#headLoginUserId')?.value || $('#user-account')?.value || '';
  // 初期値は利用者別に保存。日付別に手動変更した理由を一括上書きしない。
  const DEFAULT_REASON_KEY='xsion-default-overtime-reason-v514';
  const REASON_OVERRIDES_KEY='xsion-day-overtime-reasons-v524:';
  const reasonKey=(user,month)=>REASON_OVERRIDES_KEY+user+':'+month;
  function loadReasons(user,month) {
    try {
      const obj=JSON.parse(localStorage.getItem(reasonKey(user,month))||'{}');
      if(!obj||typeof obj!=='object'||Array.isArray(obj))return {};
      const out={};
      for(const [date,reason] of Object.entries(obj)){
        if(date.startsWith(month+'/')&&typeof reason==='string'&&reason.length<=200)
          out[date]=reason;
      }
      return out;
    }catch(_){return {}}
  }
  function saveReason(user,month,date,reason) {
    const overrides=loadReasons(user,month);
    overrides[date]=reason;
    localStorage.setItem(reasonKey(user,month),JSON.stringify(overrides));
  }
  function defaultReason() {
    const user=account();
    if(!user)return '仕込み、片付け';
    try {
      const saved=localStorage.getItem(DEFAULT_REASON_KEY+':'+user);
      return saved && saved.trim() ? saved : '仕込み、片付け';
    }catch(_){return '仕込み、片付け'}
  }
  function saveDefaultReason() {
    if(!['idle','complete'].includes(s.phase))return alert('申請処理中は残業理由の設定を変更できません。');
    const user=account();
    if(!user)return alert('ログイン利用者を確認できません。');
    const input=$('#xsion-default-ot-reason-v514');
    const status=$('#xsion-default-ot-reason-status-v514');
    if(!input || !status)return;
    const reason=input.value.trim();
    if(!reason || reason.length>200)return alert('デフォルトの残業理由は1～200文字で入力してください。');
    try {
      localStorage.setItem(DEFAULT_REASON_KEY+':'+user,reason);
      status.textContent='保存済み：次回の「② 月間集計」から反映します。現在の集計・日付別理由は変更しません。';
      status.style.color='#087044';
    }catch(e){alert('保存できません：'+e.message)}
  }
  const fresh = () => ({ owner: '', month: '', days: [], pair: {}, acknowledged: false,
    mode: '', phase: 'idle', queue: [], index: 0, sentDate: '', beforeNos: [],
    completed: [], skipped: [], logs: [], error: '', phaseAt: 0 });
  let s;
  try { s = { ...fresh(), ...JSON.parse(localStorage.getItem(STORE) || '{}') }; }
  catch (_) { s = fresh(); }
  let busy = false;
  overtimeActive = () => !['idle', 'complete', 'stopped'].includes(s.phase);
  const save = () => localStorage.setItem(STORE, JSON.stringify(s));
  const log = msg => { s.logs.push(new Date().toLocaleTimeString('ja-JP') + ' ' + msg); s.logs = s.logs.slice(-35); save(); draw(); };
  const phase = (p, msg = '') => { s.phase = p; s.phaseAt = Date.now(); s.error = ''; save(); if (msg) log(msg); else draw(); };
  const fail = msg => { s.error = msg; s.phase = 'stopped'; save(); draw(); console.warn('[XSION V4]', msg); };
  const expired = ms => Date.now() - s.phaseAt > ms;

  function requested(raw) {
    const t = norm(raw).replace(/(\d{1,2})\s*時\s*([0-5]\d)\s*分?/g, '$1:$2');
    const all = [...t.matchAll(/(^|[^\d])(\d{1,2}):([0-5]\d)(?!\d)/g)]
      .map(m => minutes(`${m[2]}:${m[3]}`)).filter(n => n !== null);
    if (all.length === 1) return { value: all[0], approved: false };
    if (!all.length) return { value: null, approved: false };
    const a = [...t.matchAll(/承認\s*[（(]?\s*(\d{1,2}):([0-5]\d)/g)]
      .map(m => minutes(`${m[1]}:${m[2]}`)).filter(n => n !== null);
    return a.length === 1 ? { value: a[0], approved: true } : { value: null, approved: false };
  }

  function scanMonth() {
    const found = new Set();
    for (const el of document.querySelectorAll('input,select,span,div,td,button')) {
      if (!shown(el) || el.closest('#' + ID) || el.closest('#xsion-monthly-panel')) continue;
      const t = (el.tagName === 'INPUT' ? el.value : el.textContent).trim();
      const m = /^(20\d{2})年\s*(\d{1,2})月$/.exec(t);
      if (m) found.add(`${m[1]}/${m[2].padStart(2, '0')}`);
    }
    if (found.size !== 1) throw Error('対象月を特定できません。月間タイムカードを表示してください。');
    return [...found][0];
  }

  function scanDays(month) {
    const basis=pngExporter.overtimeBasis(month);
    const tables = [];
    for (const table of document.querySelectorAll('table')) {
      if (!shown(table)) continue;
      for (const tr of table.rows) {
        if (tr.closest('table') !== table) continue;
        const names = [...tr.cells].map(c => norm(c.textContent).replace(/[\s:]/g, ''));
        const required = ['出勤', '退勤', '申請出勤', '申請退勤', '状態'];
        if (required.every(n => names.filter(x => x === n).length === 1) &&
            [...tr.cells].every(c => c.colSpan === 1 && c.rowSpan === 1)) {
          tables.push({ table, width: tr.cells.length, ix: required.map(n => names.indexOf(n)) });
        }
      }
    }
    if (tables.length !== 1) throw Error('月間タイムカードの表を特定できません。');
    const t = tables[0], out = [];
    for (const tr of t.table.rows) {
      if (tr.closest('table') !== t.table) continue;
      const label = [...tr.cells].map(c => clean(c.textContent))
        .find(v => /^\d{1,2}月\d{1,2}日[（(][日月火水木金土][）)]$/.test(v));
      if (!label) continue;
      const dm = /^(\d{1,2})月(\d{1,2})日/.exec(label);
      if (+dm[1] !== +month.slice(5)) throw Error('表示月とタイムカードの日付が一致しません。');
      const date = month + '/' + dm[2].padStart(2, '0');
      if (tr.cells.length !== t.width || [...tr.cells].some(c => c.colSpan !== 1 || c.rowSpan !== 1))
        throw Error(date + ' の列構造が異なります。');
      const [rawIn, rawOut, reqIn, reqOut] = t.ix.map(i => clean(tr.cells[i].textContent));
      const a = requested(reqIn), b = requested(reqOut);
      if (a.value === null && b.value === null && ((!rawIn && !rawOut) || /^(休|休日|公休)$/.test(rawIn))) continue;
      if (a.value === null || b.value === null) { out.push({ date, error: '申請時刻不明' }); continue; }
      if (b.value < a.value || b.value - a.value > 1440) { out.push({ date, error: '日付またぎ・異常値' }); continue; }
      const day=Number(dm[2]);
      const rest=pngExporter.resolveDailyRest(b.value-a.value,basis.rest,basis.overrides,day).minutes;
      const threshold=basis.base+rest;
      out.push({ date, start: a.value, end: b.value, threshold,
        diff: b.value - a.value - threshold,
        approved: a.approved || b.approved,
        reason: defaultReason() });
    }
    if (!out.length || new Set(out.map(d => d.date)).size !== out.length)
      throw Error('日付の重複またはデータ不足があります。');
    return out;
  }

  function suggestPairs() {
    s.pair = {};
    const plus = s.days.filter(d => !d.error && d.diff > 0).sort((a, b) => a.diff - b.diff);
    const minus = s.days.filter(d => !d.error && d.diff < 0).sort((a, b) => b.diff - a.diff);
    const used = new Set();
    for (const n of minus) {
      const goal = -n.diff, opts = plus.filter(p => !used.has(p.date) && p.diff <= goal);
      const exact = opts.find(p => p.diff === goal);
      let chosen = exact ? [exact] : null;
      if (!chosen) {
        const dp = new Map([[0, []]]);
        for (const p of opts) for (const [sum, group] of [...dp]) {
          const next = sum + p.diff;
          if (next <= goal && (!dp.has(next) || group.length + 1 < dp.get(next).length))
            dp.set(next, [...group, p]);
        }
        chosen = dp.get(goal) || [];
      }
      s.pair[n.date] = chosen.map(d => d.date);
      chosen.forEach(p => used.add(p.date));
    }
  }

  function analyze() {
    const plus = s.days.filter(d => !d.error && d.diff > 0);
    const minus = s.days.filter(d => !d.error && d.diff < 0);
    const unknown = s.days.filter(d => d.error);
    const used = new Set(), issues = [];
    let offset = 0;
    for (const n of minus) {
      let sum = 0;
      for (const d of s.pair[n.date] || []) {
        const p = plus.find(x => x.date === d);
        if (!p || used.has(d)) { issues.push(n.date + ' の相殺先が不正・重複'); continue; }
        used.add(d); sum += p.diff;
      }
      if (sum !== -n.diff) issues.push(n.date + ' の相殺時間が不一致');
      offset += sum;
    }
    const positive = plus.reduce((a, b) => a + b.diff, 0);
    const negative = minus.reduce((a, b) => a - b.diff, 0);
    if (offset !== negative) issues.push('マイナス時間の相殺未完了');
    const items = plus.filter(d => !used.has(d.date)).map(d => ({
      date: d.date, start: fmt(d.start + d.threshold), end: fmt(d.end), mins: d.diff, reason: d.reason
    }));
    const total = items.reduce((a, b) => a + b.mins, 0);
    if (total !== positive - offset) issues.push('集計合計が不一致');
    if (items.some(x => x.mins <= 0 || x.mins % 15 !== 0 || !String(x.reason || '').trim())) issues.push('申請値が不正');
    return { plus, minus, unknown, positive, negative, offset, items, total, issues,
      approved: s.days.filter(d => d.approved) };
  }

  function reportText() {
    if (!s.month) return '月間タイムカードで「月間集計」を押してください。';
    const a = analyze();
    return [
      `【${s.month} 残業届】`,
      `計算基準：所定実働時間 ${fmt(s.basisBase??450)}／通常休憩 ${fmt(s.basisRest??60)}（日別変更は各日優先）`,
      ...s.days.filter(d=>!d.error).map(d=>`${d.date} 出勤${fmt(d.start)}～退勤${fmt(d.end)} / 基準${fmt(d.threshold)} / 差引${d.diff<0?'-':'+'}${fmt(d.diff)}`),
      `相殺前 +${fmt(a.positive)} / マイナス -${fmt(a.negative)} / 相殺 ${fmt(a.offset)}`,
      `申請候補 ${a.items.length}件 / ${fmt(a.total)}`,
      `申請時刻未確認 ${a.unknown.length}日 / 承認時刻採用 ${a.approved.length}日`,
      ...a.issues.map(x => '【申請停止条件】' + x), '',
      '【相殺】', ...Object.entries(s.pair).map(([d, p]) => `${d} ← ${p.join('、') || '未設定'}`), '',
      '【申請候補】', ...a.items.map(x => `${x.date} ${x.start}～${x.end} ${fmt(x.mins)} ${x.reason}`),
      '', ...a.unknown.map(x => `${x.date} 要確認：${x.error}`)
    ].join('\n');
  }

  function renderPairs() {
    const target = $('#xsion-v4-pairs');
    if (!target) return;
    target.replaceChildren();
    const a = analyze();
    for (const n of a.minus) {
      const div = document.createElement('div');
      div.style.cssText = 'border-top:1px solid #ccc;padding:5px 0';
      const b = document.createElement('b'); b.textContent = `${n.date} −${fmt(-n.diff)}：`;
      div.append(b);
      for (const p of a.plus) {
        const label = document.createElement('label'); label.style.cssText = 'display:inline-block;margin:4px';
        const input = document.createElement('input'); input.type = 'checkbox';
        input.checked = (s.pair[n.date] || []).includes(p.date);
        input.onchange = () => {
          const set = new Set(s.pair[n.date] || []);
          input.checked ? set.add(p.date) : set.delete(p.date);
          s.pair[n.date] = [...set]; s.acknowledged = false;
          save(); renderPairs(); renderReasons(); draw();
        };
        label.append(input, document.createTextNode(`${p.date.slice(-2)}日（+${fmt(p.diff)}）`));
        div.append(label);
      }
      target.append(div);
    }
  }

  // 集計・相殺後、実際に申請する日だけを日付順で表示。
  // 理由はs.days内に保存するため、画面移動や再表示でも保持される。
  function renderReasons() {
    const target = $('#xsion-v5-reasons');
    const info = $('#xsion-v5-reasons-info');
    if (!target) return;
    target.replaceChildren();
    if (!s.month || !s.days.length) {
      if (info) info.textContent = '月間集計後に申請候補を表示します。';
      return;
    }
    const items = analyze().items.sort((a, b) => a.date.localeCompare(b.date));
    if (info) info.textContent = `${s.month}：${items.length}件。日別理由は利用者・日付別に自動保存され、再集計後も保持されます。変更後は「確認済み」に再チェックしてください。`;
    for (const item of items) {
      const row = document.createElement('div');
      row.style.cssText = 'border-bottom:1px solid #ddd;padding:7px 0;display:flex;flex-wrap:wrap;gap:5px;align-items:center';
      const caption = document.createElement('label');
      caption.style.cssText = 'flex:0 0 100%;font-weight:bold';
      caption.textContent = `${item.date}　${item.start}～${item.end}（${fmt(item.mins)}）`;
      const input = document.createElement('input');
      input.type = 'text';
      input.value = item.reason;
      input.maxLength = 200;
      input.setAttribute('aria-label', `${item.date}の残業理由`);
      input.style.cssText = 'width:100%;box-sizing:border-box;padding:7px;font-size:13px';
      input.disabled = !['idle', 'complete'].includes(s.phase);
      input.addEventListener('input', () => {
        const day = s.days.find(d => d.date === item.date);
        if (!day || !['idle', 'complete'].includes(s.phase)) return;
        day.reason = input.value;
        saveReason(s.owner,s.month,item.date,input.value);
        s.acknowledged = false;
        save();
        draw();
      });
      row.append(caption, input);
      target.append(row);
    }
  }

  function scan() {
    if (attendance.isRunning()) return alert('勤怠変更中です。完了後に残業届を操作してください。');
    if (s.phase !== 'idle' && s.phase !== 'complete') return alert('処理中のため集計できません。');
    const who = account();
    if (!who) return alert('ログイン利用者を特定できません。');
    try {
      const month = scanMonth();
      const basis=pngExporter.overtimeBasis(month);
      const days = scanDays(month);
      const reasons=loadReasons(who,month);
      // 旧版で編集した理由も、同一利用者・同一月の保存済み集計から引き継ぐ。
      if(s.owner===who&&s.month===month) {
        for(const old of s.days||[]) {
          if(!old||!old.date||typeof old.reason!=='string')continue;
          if(!Object.hasOwn(reasons,old.date)&&old.reason!==defaultReason()) {
            reasons[old.date]=old.reason;
            saveReason(who,month,old.date,old.reason);
          }
        }
      }
      for(const day of days) {
        if(!day.error&&Object.hasOwn(reasons,day.date))day.reason=reasons[day.date];
      }
      s = { ...fresh(), owner: who, month, days,
        basisBase:basis.base,basisRest:basis.rest };
      suggestPairs(); save(); renderPairs(); renderReasons(); draw(); log(month + ' を集計しました');
    } catch (e) { alert('集計できません：' + e.message); }
  }


  // 有休申請の一時保存テスト（残業のキューとは完全に分離）。
  // フォーム固有のIDが未確認なため、あいまいな場合は保存ボタンを押さず停止する。
  const ANNUAL_RUN_KEY='xsion-annual-draft-run-v518';
  const annualFresh=()=>({owner:'',month:'',dates:[],index:0,phase:'idle',
    phaseAt:0,beforeNos:[],sentDate:'',completed:[],skipped:[],error:''});
  let annualRun;
  try {annualRun={...annualFresh(),...JSON.parse(localStorage.getItem(ANNUAL_RUN_KEY)||'{}')}} 
  catch(_){annualRun=annualFresh()}
  let annualBusy=false;
  const annualSave=()=>localStorage.setItem(ANNUAL_RUN_KEY,JSON.stringify(annualRun));
  function annualDraw(){
    const box=$('#xsion-v518-annual-status');
    if(box)box.textContent='【年休一時保存】'+(annualRun.month||'未指定')+
      ' ／ '+annualRun.phase+' ／ '+annualRun.index+'/'+annualRun.dates.length+
      (annualRun.sentDate?' ／ 保存結果確認中：'+annualRun.sentDate:'')+
      (annualRun.error?'\n停止理由：'+annualRun.error:'')+
      (annualRun.completed.length?'\n完了：'+annualRun.completed.join('、'):'')+
      (annualRun.skipped.length?'\n除外：'+annualRun.skipped.join('、'):'');
    const btn=$('#xsion-v518-annual-draft');
    if(btn)btn.disabled=!['idle','complete','stopped'].includes(annualRun.phase);
  }
  function annualPhase(p) {
    annualRun.phase=p;annualRun.phaseAt=Date.now();annualSave();annualDraw();
  }
  function annualFail(reason) {
    annualRun.error=reason;annualRun.phase='stopped';annualSave();annualDraw();
    alert('年休の自動一時保存を停止しました。\n'+reason+'\n保存状況はX’sionの申請一覧で確認してください。');
  }
  function annualHistory(){
    const tables=[];
    for(const table of document.querySelectorAll('table')){
      if(!shown(table))continue;
      const rows=[...table.rows].filter(tr=>tr.closest('table')===table);
      for(let i=0;i<Math.min(rows.length,5);i++){
        const head=[...rows[i].cells].map(c=>clean(c.textContent));
        const req=['申請No','申請日','申請名','対象日','申請状態'];
        const ix=req.map(n=>head.findIndex(h=>h===n||h.startsWith(n)));
        if(!ix.includes(-1)){tables.push({rows,start:i+1,ix});break}
      }
    }
    if(tables.length!==1)return null;
    const t=tables[0],out=[];
    for(const row of t.rows.slice(t.start)){
      if(row.cells.length<=Math.max(...t.ix))continue;
      const fields=t.ix.map(i=>clean(row.cells[i].textContent));
      if(!/^(有休|年休|有給休暇|年次有給休暇)$/.test(fields[2]))continue;
      const date=dateKey(fields[3]);
      if(!date||!fields[0])continue;
      const link=[...row.querySelectorAll('a')].filter(shown)
        .find(el=>/^(有休|年休|有給休暇|年次有給休暇)$/.test(clean(el.textContent)))||null;
      out.push({no:fields[0],date,status:fields[4],link});
    }
    return [...new Map(out.map(x=>[x.no,x])).values()];
  }
  function startAnnualDraft(){
    if(attendance.isRunning() || !['idle','complete','stopped'].includes(s.phase))
      return alert('勤怠変更・残業申請の実行中は年休一時保存を開始できません。');
    if(!['idle','complete','stopped'].includes(annualRun.phase))
      return alert('年休の一時保存が処理中です。');
    if(annualRun.phase==='stopped' && annualRun.sentDate)
      return alert('前回の保存結果が未確認です。二重登録防止のため申請一覧で確認してください。');
    let selection;try{selection=pngExporter.annualSelection()}catch(e){return alert(e.message)}
    const owner=account();if(!owner)return alert('ログイン利用者を確認できません。');
    const records=annualHistory();
    if(!records)return alert('「ワークフロー → 申請一覧 → 送信した申請」を開いてください。');
    // 却下済みも重複防止のため自動再保存しない。
    const pending=selection.dates.filter(date=>!records.some(r=>r.date===date));
    if(!pending.length)return alert('指定日に既存の有休申請があるか、未保存の日付がありません。');
    const message='【年休一括一時保存・テスト】\n取得日：\n'+
      pending.join('\n')+'\n\nフォームで「有休／終日」を確認できた場合のみ一時保存します。'+
      '\n既存の有休申請がある日は除外します。正式申請はしません。\n開始しますか？';
    if(!confirm(message))return;
    annualRun={...annualFresh(),owner,month:selection.month,dates:pending,
      skipped:selection.dates.filter(date=>!pending.includes(date))};
    annualPhase('list');annualTick();
  }
  const annualExpired=(ms)=>Date.now()-annualRun.phaseAt>ms;
  function annualInput(selector) {
    const inputs=matches(selector).filter(el=>!el.closest('#xsion-overtime-unified-v4'));
    if(inputs.length!==1)throw Error('有休フォームの入力欄が特定できません：'+selector+' ('+inputs.length+'件)');
    return inputs[0];
  }
  function annualSet(el,value){
    el.value=value;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    if(el.value!==value)throw Error('有休フォームへの入力を確認できません：'+(el.id||el.name));
  }
  function annualFill(date){
    const pull=annualInput('#formPullDown');
    const selected=[...pull.options].find(o=>/^(有休|年休|有給休暇|年次有給休暇)$/.test(clean(o.textContent)));
    if(!selected)throw Error('申請書の選択肢に「有休」がありません。');
    if(pull.value!==selected.value){
      annualSet(pull,selected.value);
      return false; // フォーム切替後の描画を次のtickで待つ
    }
    const dates=matches('input[id^="calendar"][id$="Date"]').filter(e=>!e.closest('#xsion-overtime-unified-v4'));
    if(dates.length!==1)throw Error('有休の「取得日」欄を一意に識別できません：'+dates.length+'件');
    const dateInput=dates[0];
    annualSet(dateInput,date);
    if(dateKey(dateInput.value)!==date)throw Error('有休の取得日が一致しません。');
    // 「事由」の有休・午前休・午後休を選べるセレクトを自動識別。
    const selects=matches('select').filter(e=>!e.closest('#xsion-overtime-unified-v4') && e!==pull);
    const reasons=selects.filter(el=>{
      const names=[...el.options].map(o=>clean(o.textContent));
      return names.includes('有休')&&names.includes('午前休')&&names.includes('午後休');
    });
    if(reasons.length!==1)throw Error('「事由（有休・午前休・午後休）」を一意に識別できません：'+reasons.length+'件');
    const reason=reasons[0],opt=[...reason.options].find(o=>clean(o.textContent)==='有休');
    annualSet(reason,opt.value);
    if(clean(reason.selectedOptions[0]?.textContent)!=='有休')throw Error('有休区分の確認に失敗しました。');
    // 日付・申請書・事由の照合が完了するまで保存しない。
    if(pull.value!==selected.value || dateKey(dateInput.value)!==date)
      throw Error('保存前の有休申請内容が一致しません。');
    return true;
  }
  function annualTick(){
    if(annualBusy||['idle','stopped','complete'].includes(annualRun.phase))return;
    annualBusy=true;
    try {
      if(annualRun.owner!==account())throw Error('年休を指定したときとログイン利用者が違います。');
      const date=annualRun.dates[annualRun.index];
      if(!date){annualPhase('complete');return}
      if(annualRun.phase==='list'){
        const records=annualHistory();
        if(!records){if(annualExpired(25000))throw Error('「送信した申請」の一覧を確認できません。');return}
        if(records.some(r=>r.date===date)){
          annualRun.skipped.push(date+' 既存有休申請');annualRun.index++;annualPhase('list');return;
        }
        annualRun.beforeNos=records.map(r=>r.no);
        const btn=button('新規申請',true);
        if(!btn)throw Error('「新規申請」ボタンが見つかりません。');
        annualPhase('wait-form');btn.click();return;
      }
      if(annualRun.phase==='wait-form'){
        if(matches('#formPullDown').length!==1){
          if(annualExpired(25000))throw Error('有休の申請フォームを表示できません。');
          return;
        }
        annualPhase('form');return;
      }
      if(annualRun.phase==='form'){
        if(matches('#formPullDown').length!==1){
          if(annualExpired(25000))throw Error('申請フォームを識別できません。');return;
        }
        if(!annualFill(date)){
          annualRun.phaseAt=Date.now();annualSave();return;
        }
        const saveButton=matches('#saveButton');
        if(saveButton.length!==1||saveButton[0].disabled)
          throw Error('一時保存ボタンを一意に特定できません。');
        // フォームの全値を検証した後、一時保存だけ実行。正式申請には進まない。
        annualRun.sentDate=date;annualPhase('verify-draft');saveButton[0].click();return;
      }
      if(annualRun.phase==='verify-draft'){
        const records=annualHistory();
        if(!records){
          if(annualExpired(25000))throw Error('保存後の申請一覧を確認できません。再保存はしません。');
          return;
        }
        const found=records.find(r=>r.date===date&&!annualRun.beforeNos.includes(r.no)&&isDraft(r));
        if(found){
          annualRun.completed.push(date+' No.'+found.no);
          annualRun.index++;annualRun.sentDate='';annualRun.beforeNos=[];
          annualPhase('list');return;
        }
        if(annualExpired(25000))throw Error(date+' の一時保存が一覧で確認できません。再保存はしません。');
      }
    }catch(e){annualFail(e.message)}
    finally{annualBusy=false}
  }

  // 表示中の「送信した申請」のテーブルを読む。同一表の二重見出しは無視。
  function history() {
    const candidates = [];
    for (const table of document.querySelectorAll('table')) {
      if (!shown(table)) continue;
      const rows = [...table.rows].filter(r => r.closest('table') === table);
      for (let i = 0; i < Math.min(rows.length, 5); i++) {
        const h = [...rows[i].cells].map(c => clean(c.textContent));
        const req = ['申請No', '申請日', '申請名', '対象日', '申請状態'];
        const ix = req.map(n => h.findIndex(v => v === n || v.startsWith(n)));
        if (ix.includes(-1)) continue;
        candidates.push({ rows, start: i + 1, ix }); break;
      }
    }
    if (candidates.length !== 1) return null;
    const t = candidates[0], found = [];
    for (const row of t.rows.slice(t.start)) {
      if (row.cells.length <= Math.max(...t.ix)) continue;
      const v = t.ix.map(i => clean(row.cells[i].textContent));
      if (v[2] !== '残業届') continue;
      const date = dateKey(v[3]);
      if (!date || !v[0]) continue;
      const link = [...row.querySelectorAll('a')].find(a => clean(a.textContent) === '残業届') || null;
      found.push({ no: v[0], date, status: v[4], link });
    }
    return [...new Map(found.map(r => [r.no, r])).values()];
  }

  const recordsOf = (records, date) => records.filter(r => r.date === date);
  const isReject = r => clean(r.status) === '却下';
  const hasBlocking = (records, date) => recordsOf(records, date).some(r => !isReject(r));
  const isDraft = r => clean(r.status) === '未申請';
  const isSubmitted = r => /^(進行中|承認|決裁中|決裁済)$/.test(clean(r.status));
  function requireAccount() {
    if (!s.owner || !account() || s.owner !== account()) throw Error('集計時とログイン利用者が違います。再集計してください。');
  }
  function field(sel) {
    const found = matches(sel);
    if (found.length !== 1) throw Error(`${sel}：表示中の入力欄が${found.length}件です。`);
    return found[0];
  }
  function put(sel, value) {
    const el = field(sel);
    if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === value))
      throw Error(`${sel}：選択肢${value}がありません。`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (el.value !== value) throw Error(`${sel}：入力値を反映できません。`);
  }
  const button = (label, partial = false) => {
    const hit = [...document.querySelectorAll('button,a,input[type="submit"],input[type="button"]')]
      .filter(el => shown(el) && !el.disabled && !el.closest('#' + ID))
      .filter(el => {
        const v = clean(el.innerText || el.value || el.textContent);
        return partial ? v.includes(label) : v === label;
      });
    return hit.length === 1 ? hit[0] : null;
  };

  // 新規一時保存では入力し、正式申請では保存済みの入力値を変更せず検証する。
  function formFill(item, verifyOnly = false) {
    const [fh, fm] = item.start.split(':').map(Number);
    const [th, tm] = item.end.split(':').map(Number);
    const values = [
      ['#workflowName', '残業届'], ['#calendar680Date', item.date],
      ['.xs-form-item679-hour-from', String(fh)],
      ['.xs-form-item679-minute-from', String(fm)],
      ['.xs-form-item679-hour-to', String(th)],
      ['.xs-form-item679-minute-to', String(tm)],
      ['.xs-form-item681-hour', String(Math.floor(item.mins / 60))],
      ['.xs-form-item681-minute', String(item.mins % 60)],
      ['.xs-form-item678', item.reason]
    ];
    values.forEach(([selector]) => field(selector));
    if (!verifyOnly) values.forEach(([selector, value]) => put(selector, value));
    for (const [selector, value] of values) {
      const actual = field(selector).value;
      const isNumber = /xs-form-item(679|681)-(hour|minute)/.test(selector);
      const equal = selector === '#calendar680Date'
        ? dateKey(actual) === item.date
        : isNumber ? Number(actual) === Number(value)
        : clean(actual) === clean(value);
      if (!equal) throw Error(`${item.date}：${selector} が保存済みの内容と一致しません。`);
    }
  }

  function labelFields() {
    const result = {};
    for (const tr of document.querySelectorAll('tr')) {
      if (!shown(tr) || tr.cells.length < 2) continue;
      const k = clean(tr.cells[0].textContent);
      const v = clean([...tr.cells].slice(1).map(c => c.textContent).join(' '));
      if (k === '申請名') result.name = v;
      else if (k === '日付') result.date = v;
      else if (k === '残業時刻') result.period = v;
      else if (k === '残業時間数') result.duration = v;
      else if (k.startsWith('残業理由')) result.reason = v;
    }
    return result;
  }
  function confirmMatches(item, detail = false, compareReason = true) {
    const d = labelFields();
    const period = clean(d.period).replace(/\s/g, '').replace(/[〜～]/g, '~')
      .replace(/時/g, ':').replace(/分/g, '').replace(/(\d{1,2}):(\d{2})/g, (_, h, m) => `${h.padStart(2, '0')}:${m}`);
    const expected = `${item.start}~${item.end}`;
    let timeOK = period === expected;
    if (detail) {
      // 詳細画面の表示：16時30分 ～ 19時45分
      const raw = norm(d.period).replace(/\s/g, '');
      const m = /^(\d{1,2})時([0-5]\d)分[〜～~](\d{1,2})時([0-5]\d)分$/.exec(raw);
      timeOK = !!m && `${m[1].padStart(2, '0')}:${m[2]}~${m[3].padStart(2, '0')}:${m[4]}` === expected;
    }
    const durationRaw = clean(d.duration).replace(/\s/g, '');
    const durationOK = detail
      ? durationRaw === `${String(Math.floor(item.mins / 60)).padStart(2, '0')}時間${String(item.mins % 60).padStart(2, '0')}分`
      : durationRaw === fmt(item.mins);
    return d.name !== '有休' && dateKey(d.date) === item.date &&
      timeOK && durationOK && (!compareReason || d.reason === item.reason);
  }

  function getItems() {
    if (!s.month || !s.days.length) throw Error('先に月間タイムカードを集計してください。');
    if(s.days.some(d=>!d.error && !Number.isFinite(d.threshold)))
      throw Error('旧版の集計データです。「② 月間集計」で再計算してください。');
    requireAccount();
    const a = analyze();
    if (a.issues.length) throw Error('相殺・計算に問題があります：' + a.issues.join('／'));
    if (!s.acknowledged) throw Error('集計・相殺結果の「確認済み」にチェックしてください。');
    if (a.items.some(x => x.date.slice(0, 7) !== s.month)) throw Error('対象月が一致しません。');
    return a.items;
  }

  // 保存用：却下だけなら再保存対象。未申請・進行中・承認などは既存として除外。
  function startDraft() {
    if (attendance.isRunning()) return alert('勤怠変更中です。完了後に残業届を操作してください。');
    if (!['idle','complete','stopped'].includes(annualRun.phase)) return alert('年休一時保存の処理中です。');
    if (s.phase !== 'idle' && s.phase !== 'complete') return alert('進行中の処理があります。');
    let items;
    try { items = getItems(); } catch (e) { return alert(e.message); }
    const records = history();
    if (!records) return alert('「ワークフロー → 申請一覧 → 送信した申請」を開いてください。');
    const pending = items.filter(x => !hasBlocking(records, x.date));
    const queue = pending;
    if (!queue.length) return alert('表示中の申請一覧に基づく未保存候補はありません。');
    const total = queue.reduce((n, x) => n + x.mins, 0);
    const msg = `${s.month} の残業届を一時保存します。\n対象 ${queue.length}件・${fmt(total)}\n` +
      '却下だけの記録は再保存候補にします。\n\n' +
      queue.map(x => `${x.date} ${x.start}～${x.end} ${x.reason}`).join('\n') +
      '\n\n正式申請は行いません。続けますか？';
    if (!confirm(msg)) return;
    s.mode = 'draft'; s.queue = queue; s.index = 0; s.completed = []; s.skipped = [];
    s.sentDate = ''; s.beforeNos = []; s.logs = []; phase('list', '一括一時保存を開始'); tick();
  }


  // 残業・年休をまとめて正式申請する。指定日の「未申請」だけを処理する。
  function startSubmit() {
    if(attendance.isRunning())return alert('勤怠変更中です。');
    if(!['idle','complete','stopped'].includes(annualRun.phase))return alert('年休の一時保存処理中です。');
    if(!['idle','complete'].includes(s.phase))return alert('別の申請処理中です。');
    const owner=account();
    if(!owner)return alert('ログインIDを確認できません。');
    const otRecords=history(), leaveRecords=annualHistory();
    if(!otRecords||!leaveRecords)
      return alert('「ワークフロー → 申請一覧 → 送信した申請」を開いてください。');
    const queue=[],excluded=[];
    if(s.month&&s.days.length) {
      let items;
      try{items=getItems()}catch(e){return alert('残業届の確認：'+e.message)}
      for(const item of items){
        const rows=recordsOf(otRecords,item.date),drafts=rows.filter(isDraft);
        if(rows.some(isSubmitted)){excluded.push(item.date+' 残業：提出済み');continue}
        if(!drafts.length)continue;
        if(drafts.length!==1||rows.some(x=>!isDraft(x)&&!isReject(x)))
          return alert(item.date+' の残業届は状態が重複・不明です。');
        queue.push({...item,kind:'overtime',no:drafts[0].no});
      }
    }
    let annualDates=[];
    try{annualDates=pngExporter.annualSelection().dates}
    catch(e){
      if(!/年休の指定日がありません|月間タイムカードで「年休」を開き/.test(e.message))
        return alert('年休指定の確認：'+e.message);
    }
    for(const date of annualDates){
      const rows=recordsOf(leaveRecords,date);
      if(rows.some(isSubmitted)){excluded.push(date+' 年休：提出済み');continue}
      const drafts=rows.filter(isDraft);
      if(!drafts.length){excluded.push(date+' 年休：未保存');continue}
      if(drafts.length!==1||rows.length!==1)
        return alert(date+' の年休は申請履歴が複数あるため停止します。');
      queue.push({kind:'annual',date,no:drafts[0].no,reason:'有休'});
    }
    if(!queue.length)return alert('未申請の残業届・年休が見つかりません。');
    queue.sort((a,b)=>a.date.localeCompare(b.date)||(a.kind==='overtime'?-1:1));
    const otCount=queue.filter(x=>x.kind==='overtime').length,leaveCount=queue.length-otCount;
    const msg='【④ 残業・年休 一括正式申請】\n残業 '+otCount+'件／年休 '+leaveCount+'件\n\n'+
      queue.map(x=>x.date+' '+(x.kind==='annual'?'年休（終日）':'残業 '+x.start+'～'+x.end)+' No.'+x.no).join('\n')+
      (excluded.length?'\n\n【対象外】\n'+excluded.join('\n'):'')+
      '\n\n「OK」で正式申請します（一時保存ではありません）。続けますか？';
    if(!confirm(msg))return;
    s.owner=owner;s.mode='submit';s.phase='idle';s.queue=queue;s.index=0;
    s.completed=[];s.skipped=excluded;s.logs=[];s.error='';s.sentDate='';s.beforeNos=[];
    phase('list','残業・年休の一括正式申請を開始');tick();
  }
  function annualReadLabels(){
    const labels={};
    for(const tr of document.querySelectorAll('tr')){
      if(!shown(tr)||tr.cells.length<2)continue;
      const key=clean(tr.cells[0].textContent);
      if(!['申請名','日付','対象日','取得日','事由'].includes(key))continue;
      const val=clean([...tr.cells].slice(1).map(x=>x.textContent).join(' '));
      if(val)labels[key]=val;
    }
    return labels;
  }
  function annualCheckLabels(item){
    const labels=annualReadLabels(),name=labels['申請名'];
    const day=labels['対象日']||labels['取得日']||labels['日付'];
    if(!/^(有休|年休|有給休暇|年次有給休暇)$/.test(name||''))
      throw Error('年休の申請名を確認できません。');
    if(dateKey(day)!==item.date)
      throw Error('保存済み年休の取得日を照合できません。期待：'+item.date);
    if(labels['事由']&&labels['事由']!=='有休')
      throw Error('年休の事由が「有休（終日）」ではありません。');
  }
  function annualCheckSavedForm(item){
    const pull=field('#formPullDown');
    const option=[...pull.options].find(o=>o.value===pull.value);
    if(!option||!/^(有休|年休|有給休暇|年次有給休暇)$/.test(clean(option.textContent)))
      throw Error('年休の申請フォームではありません。');
    const dates=matches('input[id^="calendar"][id$="Date"]');
    if(dates.length!==1||dateKey(dates[0].value)!==item.date)
      throw Error('年休フォームの取得日が指定日と一致しません。');
    const choices=matches('select').filter(el=>el!==pull)
      .filter(el=>['有休','午前休','午後休'].every(x=>[...el.options].some(o=>clean(o.textContent)===x)));
    if(choices.length!==1||clean(choices[0].selectedOptions[0]?.textContent)!=='有休')
      throw Error('年休の事由が「有休（終日）」と確認できません。');
  }

  function tick() {
    if (busy || ['idle', 'stopped', 'complete'].includes(s.phase)) return;
    busy = true;
    try {
      requireAccount();
      const item = s.queue[s.index];
      if (!item) { phase('complete', '対象の処理が終了しました'); return; }

      if(item.kind==='annual'){
        if(s.mode!=='submit')throw Error('年休は正式申請キューからのみ処理できます。');
        if(s.phase==='list'){
          const records=annualHistory();
          if(!records){if(expired(20000))throw Error('年休の申請一覧を確認できません。');return}
          const rows=recordsOf(records,item.date),target=rows.find(x=>x.no===item.no);
          if(!target)throw Error(item.date+' No.'+item.no+' の年休が一覧にありません。');
          if(isSubmitted(target)){s.skipped.push(item.date+' 年休：提出済み');s.index++;phase('list');return}
          if(!isDraft(target)||rows.length!==1)throw Error(item.date+' の年休の保存状態が一致しません。');
          if(!target.link)throw Error('年休の申請詳細リンクがありません。');
          phase('wait-detail');target.link.click();return;
        }
        if(s.phase==='wait-detail'){
          const b=button('再入力する');
          if(!b){if(expired(20000))throw Error('年休の「再入力する」がありません。');return}
          const body=clean(document.body.innerText);
          if(!body.includes('No.'+item.no)&&!body.includes('No. '+item.no))
            throw Error('年休の申請番号が一致しません。');
          annualCheckLabels(item);
          phase('wait-reentry');b.click();return;
        }
        if(s.phase==='wait-reentry'){
          if(matches('#formPullDown').length!==1){
            if(expired(20000))throw Error('年休の再入力画面が表示されません。');return;
          }
          phase('form');return;
        }
        if(s.phase==='form'){
          if(matches('#formPullDown').length!==1){
            if(expired(20000))throw Error('年休フォームを確認できません。');return;
          }
          annualCheckSavedForm(item);
          const next=matches('#workflowNext');
          if(next.length!==1||next[0].disabled)throw Error('年休の申請確認ボタンがありません。');
          phase('wait-confirm');next[0].click();return;
        }
        if(s.phase==='wait-confirm'){
          if(!button('この内容で申請する')){
            if(expired(20000))throw Error('年休の確認画面が表示されません。');return;
          }
          phase('confirm');return;
        }
        if(s.phase==='confirm'){
          const b=button('この内容で申請する');
          if(!b)throw Error('年休の正式申請ボタンがありません。');
          annualCheckLabels(item);
          s.sentDate=item.date;phase('verify-submit');b.click();return;
        }
        if(s.phase==='verify-submit'){
          const records=annualHistory();
          if(!records){
            if(expired(25000))throw Error('年休の送信後一覧を確認できません。再送信しません。');return;
          }
          const done=recordsOf(records,item.date).find(x=>x.no===item.no&&isSubmitted(x));
          if(done){
            s.completed.push(item.date+' 年休 No.'+done.no+' 正式申請（'+done.status+'）');
            s.index++;s.sentDate='';phase('list');return;
          }
          if(expired(25000))throw Error(item.date+' 年休の正式申請完了を確認できません。再送信しません。');
          return;
        }
        throw Error('年休の処理状態が不明：'+s.phase);
      }
      if (s.phase === 'list') {
        const records = history();
        if (!records) { if (expired(20000)) throw Error('申請一覧を表示できません。'); return; }
        const rows = recordsOf(records, item.date);
        if (s.mode === 'draft') {
          if (hasBlocking(records, item.date)) {
            s.skipped.push(`${item.date} 既存申請のため除外`); s.index++; phase('list'); return;
          }
          s.beforeNos = rows.map(r => r.no);
          const b = button('新規申請', true);
          if (!b) throw Error('「＋新規申請」を特定できません。');
          phase('wait-form'); b.click(); return;
        }
        if (s.mode === 'submit') {
          const target = rows.find(r => r.no === item.no);
          if (!target) throw Error(`${item.date} No.${item.no} が一覧にありません。`);
          if (isSubmitted(target)) { s.skipped.push(`${item.date} は提出済み`); s.index++; phase('list'); return; }
          if (!isDraft(target)) throw Error(`${item.date} の申請状態が未申請ではありません。`);
          if (!target.link || !shown(target.link)) throw Error(`${item.date} の申請詳細リンクがありません。`);
          phase('wait-detail'); target.link.click(); return;
        }
        throw Error('処理モードが不明です。');
      }
      if (s.phase === 'wait-detail') {
        const b = button('再入力する');
        if (!b) { if (expired(20000)) throw Error('保存済み申請の「再入力する」が見つかりません。'); return; }
        const body = clean(document.body.innerText);
        if (!body.includes('No.' + item.no) && !body.includes('No. ' + item.no))
          throw Error('開いた申請番号が予定と一致しません。');
        if (!confirmMatches(item, true, false)) throw Error(`${item.date} の保存済み詳細の日時・時間数が予定と一致しません。`);
        const savedReason = labelFields().reason;
        if (!savedReason || !savedReason.trim()) throw Error(`${item.date} の保存済み残業理由が空欄、または読み取れません。`);
        item.reason = savedReason;
        save(); // 手動修正した残業理由を、画面遷移・再読み込み後にも保持する
        phase('wait-reentry'); b.click(); return;
      }
      if (s.phase === 'wait-reentry') {
        if (matches('#formPullDown').length !== 1) {
          if (expired(20000)) throw Error('再入力画面が表示されません。'); return;
        }
        phase('form'); return;
      }
      if (s.phase === 'wait-form') {
        if (matches('#formPullDown').length !== 1) {
          if (expired(20000)) throw Error('新規申請画面が表示されません。'); return;
        }
        phase('form'); return;
      }
      if (s.phase === 'form') {
        if (matches('#formPullDown').length !== 1) {
          if (expired(20000)) throw Error('残業届フォームが表示されません。'); return;
        }
        if (field('#formPullDown').value !== '168') {
          if (s.mode === 'submit') throw Error('保存済みの申請フォームが残業届ではありません。');
          put('#formPullDown', '168'); s.phaseAt = Date.now(); save(); return;
        }
        if (matches('.xs-form-item679-hour-from').length !== 1) {
          if (expired(20000)) throw Error('残業届の入力欄が表示されません。'); return;
        }
        // 正式申請では一時保存済みの理由を上書きせず、全項目を照合する。
        formFill(item, s.mode === 'submit');
        if (s.mode === 'draft') {
          const b = matches('#saveButton');
          if (b.length !== 1 || b[0].disabled) throw Error('一時保存ボタンがありません。');
          s.sentDate = item.date; phase('verify-draft'); b[0].click(); return;
        }
        const b = matches('#workflowNext');
        if (b.length !== 1 || b[0].disabled) throw Error('「申請確認へ進む」がありません。');
        phase('wait-confirm'); b[0].click(); return;
      }
      if (s.phase === 'wait-confirm') {
        if (!button('この内容で申請する')) {
          if (expired(20000)) throw Error('正式申請の確認画面が表示されません。'); return;
        }
        phase('confirm'); return;
      }
      if (s.phase === 'confirm') {
        const b = button('この内容で申請する');
        if (!b) throw Error('正式申請ボタンを特定できません。');
        if (!confirmMatches(item)) throw Error(`${item.date} の確認画面が予定と一致しません。正式送信しません。`);
        s.sentDate = item.date; phase('verify-submit'); b.click(); return;
      }
      if (s.phase === 'verify-draft') {
        const records = history();
        if (!records) { if (expired(25000)) throw Error('一時保存後の一覧が表示されません。再保存しません。'); return; }
        const saved = recordsOf(records, item.date).find(r => !s.beforeNos.includes(r.no) && isDraft(r));
        if (saved) {
          s.completed.push(`${item.date} No.${saved.no} 一時保存`);
          s.index++; s.sentDate = ''; s.beforeNos = []; phase('list'); return;
        }
        if (expired(25000)) throw Error(`${item.date} の新規一時保存記録が未確認です。再保存しません。`);
      }
      if (s.phase === 'verify-submit') {
        const records = history();
        if (!records) { if (expired(25000)) throw Error('正式申請後の一覧が表示されません。再申請しません。'); return; }
        const r = recordsOf(records, item.date).find(x => x.no === item.no && isSubmitted(x));
        if (r) {
          s.completed.push(`${item.date} No.${r.no} 正式申請（${r.status}）`);
          s.index++; s.sentDate = ''; phase('list'); return;
        }
        if (expired(25000)) throw Error(`${item.date} No.${item.no} の正式申請完了が未確認です。再送信しません。`);
      }
    } catch (e) { fail(e.message); }
    finally { busy = false; }
  }

  function pause() {
    if (['idle', 'stopped', 'complete'].includes(s.phase)) return;
    fail('手動停止しました。');
  }
  function resume() {
    if (s.phase !== 'stopped') return;
    try { requireAccount(); } catch (e) { return alert(e.message); }
    const item = s.queue[s.index];
    const records = item?.kind==='annual'?annualHistory():history();
    if (!records) return alert('まず「送信した申請」の一覧を開いてください。');
    if (!item) { phase('complete'); return; }
    if (s.sentDate) {
      const found = s.mode === 'draft'
        ? recordsOf(records, item.date).find(r => !s.beforeNos.includes(r.no) && isDraft(r))
        : recordsOf(records, item.date).find(r => r.no === item.no && isSubmitted(r));
      if (!found) return alert('前回の保存・申請結果が未確認です。二重送信防止のため再開できません。');
      s.completed.push(`${item.date} No.${found.no} 確認済み`);
      s.index++; s.sentDate = ''; s.beforeNos = [];
    }
    phase('list', '申請一覧から再開'); tick();
  }
  function reset() {
    if (!['idle', 'complete', 'stopped'].includes(s.phase)) return alert('先に処理を停止してください。');
    if (s.sentDate) return alert('送信結果が未確認です。状態を初期化できません。');
    if (!confirm('申請履歴を確認しましたか？ 操作進捗のみ初期化します。')) return;
    s.mode = ''; s.phase = 'idle'; s.queue = []; s.index = 0;
    s.completed = []; s.skipped = []; s.logs = []; s.error = ''; save(); draw();
  }

  function draw() {
    const p = $('#' + ID); if (!p) return;
    const a = s.month && s.days.length ? analyze() : null;
    const current = s.queue[s.index];
    const status = $('#xsion-v4-status');
    if (status) status.textContent = `残業集計月：${s.month || '未集計'}\n` +
      (a ? `残業申請候補：${a.items.length}件／${fmt(a.total)}\n` : '') +
      `処理：${s.mode || 'なし'} ／ ${s.phase} ／ ${s.index}/${s.queue.length}\n` +
      (current ? `現在：${current.date} ${current.kind==='annual'?'年休':current.start+'～'+current.end}\n` : '') +
      (s.error ? '注意：' + s.error : '');
    const report = $('#xsion-v4-report'); if (report) report.value = reportText();
    const logs = $('#xsion-v4-log'); if (logs) logs.value =
      ['【処理完了】', ...s.completed, '【既存記録で除外】', ...s.skipped, '【ログ】', ...s.logs].join('\n');
    const ack = $('#xsion-v4-ack'); if (ack) ack.checked = s.acknowledged;
    const draft = $('#xsion-v4-draft'); if (draft) draft.disabled = !['idle', 'complete'].includes(s.phase);
    const submit = $('#xsion-v4-submit'); if (submit) submit.disabled = !['idle', 'complete'].includes(s.phase);
    const resumeButton = $('#xsion-v4-resume'); if (resumeButton) resumeButton.disabled = s.phase !== 'stopped';
    const canEdit = ['idle', 'complete'].includes(s.phase);
    $('#xsion-v5-reasons')?.querySelectorAll('input').forEach(input => { input.disabled = !canEdit; });
    const defaultInput=$('#xsion-default-ot-reason-v514');
    const defaultSave=defaultInput?.nextElementSibling;
    if(defaultInput)defaultInput.disabled=!canEdit;
    if(defaultSave)defaultSave.disabled=!canEdit;
  }

  function mount() {
    if (!document.body || $('#' + ID) || !shown(document.body)) return;
    const p = document.createElement('section'); p.id = ID;
    p.style.cssText = 'position:fixed;left:12px;top:95px;z-index:2147483647;width:450px;' +
      'max-width:94vw;max-height:82vh;overflow:auto;background:white;color:#222;' +
      'border:2px solid #087f8c;border-radius:10px;padding:10px;font:13px sans-serif;' +
      'box-shadow:0 3px 15px #0005';
    const bar = document.createElement('div'); bar.textContent = '☰ X’sion 勤怠・残業届 一括管理 Ver.5.24';
    bar.style.cssText = 'background:#087f8c;color:white;padding:10px;border-radius:5px;' +
      'font-weight:bold;cursor:move;touch-action:none;user-select:none';
    const controls = document.createElement('div'); controls.style.margin = '8px 0';
    const mk = (name, fn, id) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
      b.style.cssText = 'padding:7px;margin:3px'; b.onclick = fn;
      if (id) b.id = id;
      controls.append(b); return b;
    };
    const topRow = document.createElement('div');
    topRow.style.cssText = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap';
    controls.append(topRow);
    const attendanceButton = mk('① 勤怠一括変更', attendance.start);
    attendanceButton.style.margin = '0';
    topRow.append(attendanceButton);
    const annualButton = mk('年休', pngExporter.showAnnual);
    annualButton.style.margin = '0';
    topRow.append(annualButton);
    const restButton = mk('休憩時間変更日（12.5h以上は自動1.5h）', pngExporter.showRest);
    restButton.style.margin = '0';
    topRow.append(restButton);
    const pngButton = mk('画像出力', pngExporter.preview);
    pngButton.style.margin = '0';
    topRow.append(pngButton);
    // 詳細設定は上段の4ボタンの直下。各ボタンから直接開ける。
    pngExporter.mountControls(controls);
    const separator = document.createElement('div');
    separator.style.cssText = 'border-top:1px solid #ddd;margin:8px 0 6px';
    controls.append(separator);

    mk('② 月間集計', scan);
    mk('③ 一括一時保存', startDraft, 'xsion-v4-draft');
    mk('年休一括一時保存', startAnnualDraft, 'xsion-v518-annual-draft');
    mk('年休停止', ()=>{if(!['idle','complete','stopped'].includes(annualRun.phase))annualFail('手動停止しました。')});
    mk('④ 一括正式申請', startSubmit, 'xsion-v4-submit');
    mk('残業停止', pause);
    mk('残業再開', resume, 'xsion-v4-resume');
    mk('終了後初期化', reset);
    const content = document.createElement('div');
    const fold = mk('折りたたむ', () => {
      const open = content.style.display === 'none';
      content.style.display = open ? 'block' : 'none'; fold.textContent = open ? '折りたたむ' : '開く';
    });
    const annualStatus=document.createElement('pre');annualStatus.id='xsion-v518-annual-status';
    annualStatus.style.cssText='white-space:pre-wrap;font:12px sans-serif;background:#f5faf4;padding:6px';
    const attendStatus = document.createElement('pre'); attendStatus.id = 'xsion-v5-attendance-status';
    attendStatus.style.cssText = 'white-space:pre-wrap;font:12px sans-serif;background:#f3fafb;padding:6px';
    const status = document.createElement('pre'); status.id = 'xsion-v4-status';
    status.style.cssText = 'white-space:pre-wrap;font:12px sans-serif';
    const ackLabel = document.createElement('label'); ackLabel.style.cssText = 'display:block;margin:8px 0';
    const ack = document.createElement('input'); ack.type = 'checkbox'; ack.id = 'xsion-v4-ack';
    ack.onchange = () => { s.acknowledged = ack.checked; save(); draw(); };
    ackLabel.append(ack, document.createTextNode(' 集計・休日・承認時刻・相殺・残業理由を確認済み'));
    const details = document.createElement('details'); const summary = document.createElement('summary');
    summary.textContent = '相殺する日を変更する'; details.append(summary);
    const pairs = document.createElement('div'); pairs.id = 'xsion-v4-pairs'; details.append(pairs);
    const reasonSection = document.createElement('section');
    reasonSection.style.cssText = 'margin:10px 0;padding:9px;border:1px solid #087f8c;border-radius:6px;background:#f5fbfb';
    const reasonTitle = document.createElement('div');
    reasonTitle.textContent = '③ 一時保存前：申請候補日ごとの残業理由';
    reasonTitle.style.cssText = 'font-weight:bold;margin-bottom:5px';
    // 申請理由の既定値を設定できる欄。保存ボタンを押した時だけ永続化する。
    const defaultBox=document.createElement('div');
    defaultBox.style.cssText='padding:7px 0 10px;border-bottom:1px solid #cde2e6;margin-bottom:8px';
    const defaultLabel=document.createElement('label');
    defaultLabel.textContent='デフォルトの残業理由';
    defaultLabel.style.cssText='display:block;font-weight:bold;margin-bottom:5px';
    defaultLabel.htmlFor='xsion-default-ot-reason-v514';
    const defaultRow=document.createElement('div');
    defaultRow.style.cssText='display:flex;gap:6px;align-items:center';
    const defaultInput=document.createElement('input');
    defaultInput.id='xsion-default-ot-reason-v514';
    defaultInput.type='text';defaultInput.maxLength=200;
    defaultInput.value=defaultReason();
    defaultInput.style.cssText='flex:1;min-width:0;padding:7px;font-size:13px';
    const defaultSave=document.createElement('button');
    defaultSave.type='button';defaultSave.textContent='保存';
    defaultSave.style.cssText='padding:7px 12px;cursor:pointer';
    defaultSave.onclick=saveDefaultReason;
    defaultRow.append(defaultInput,defaultSave);
    const defaultStatus=document.createElement('div');
    defaultStatus.id='xsion-default-ot-reason-status-v514';
    defaultStatus.style.cssText='font-size:11px;color:#555;margin-top:4px';
    defaultStatus.textContent='保存すると、次回の月間集計から新しい理由を使います。';
    defaultBox.append(defaultLabel,defaultRow,defaultStatus);
    const reasonInfo = document.createElement('div');
    reasonInfo.id = 'xsion-v5-reasons-info';
    reasonInfo.style.cssText = 'font-size:12px;margin-bottom:5px';
    const reasonList = document.createElement('div');
    reasonList.id = 'xsion-v5-reasons';
    reasonSection.append(reasonTitle, defaultBox, reasonInfo, reasonList);
    const report = document.createElement('textarea'); report.id = 'xsion-v4-report'; report.readOnly = true;
    report.rows = 12; report.style.cssText = 'width:100%;box-sizing:border-box;font:12px monospace;margin-top:7px';
    const logs = document.createElement('textarea'); logs.id = 'xsion-v4-log'; logs.readOnly = true;
    logs.rows = 6; logs.style.cssText = 'width:100%;box-sizing:border-box;font:12px monospace;margin-top:7px';
    content.append(annualStatus, attendStatus, status, details, reasonSection, ackLabel);
    content.append(report, logs);
    p.append(bar, controls, content); document.body.append(p);
    let drag = null;
    bar.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const r = p.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top };
      bar.setPointerCapture(e.pointerId); e.preventDefault();
    });
    bar.addEventListener('pointermove', e => {
      if (!drag || drag.id !== e.pointerId) return;
      p.style.left = Math.max(0, Math.min(innerWidth - p.offsetWidth, drag.left + e.clientX - drag.x)) + 'px';
      p.style.top = Math.max(0, Math.min(innerHeight - 45, drag.top + e.clientY - drag.y)) + 'px';
    });
    const end = e => {
      if (!drag || drag.id !== e.pointerId) return;
      drag = null;
      try { localStorage.setItem(POS, JSON.stringify({ x: parseFloat(p.style.left), y: parseFloat(p.style.top) })); }
      catch (_) {}
    };
    bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
    try {
      const pos = JSON.parse(localStorage.getItem(POS) || 'null');
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        p.style.left = Math.max(0, Math.min(innerWidth - p.offsetWidth, pos.x)) + 'px';
        p.style.top = Math.max(0, Math.min(innerHeight - 45, pos.y)) + 'px';
      }
    } catch (_) {}
    renderPairs(); renderReasons(); draw(); annualDraw(); attendance.draw();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
  new MutationObserver(() => { if (!$('#' + ID)) mount(); })
    .observe(document.documentElement, { childList: true, subtree: true });
  setInterval(tick, 1000);
  setInterval(annualTick, 1000);

  })();
  attendance.boot();
})();
