/* 睡眠記録 — 端末内保存のPWA */
(function () {
  'use strict';

  const KEY = 'sleepTracker.v1';
  const CANCEL_WINDOW_MS = 60 * 60 * 1000; // 60分以内の再タップでキャンセル
  const STALE_MS = 18 * 60 * 60 * 1000;
  const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

  const state = { version: 1, records: [], session: null };
  let range = '30d';
  let editingId = null;
  let toastTimer = null;
  let toastActionFn = null;
  let tickTimer = null;
  let wipeArmed = false;
  let wipeArmTimer = null;
  let lastDay = '';

  const $ = (id) => document.getElementById(id);
  const el = {
    avgSleep: $('avgSleep'), avgBed: $('avgBed'), avgWake: $('avgWake'),
    daysCount: $('daysCount'), longest: $('longest'), avgCaption: $('avgCaption'),
    sleepStatus: $('sleepStatus'), sleepStatusText: $('sleepStatusText'),
    mainBtn: $('mainBtn'), mainIcon: $('mainIcon'), mainTitle: $('mainTitle'), mainSub: $('mainSub'),
    wakeNowBtn: $('wakeNowBtn'), underLinks: $('underLinks'), fixBedBtn: $('fixBedBtn'),
    cancelSleepBtn: $('cancelSleepBtn'), underSep: $('underSep'), lastHint: $('lastHint'),
    chart: $('chart'), chartCaption: $('chartCaption'),
    historyList: $('historyList'), addBtn: $('addBtn'),
    toast: $('toast'), toastMsg: $('toastMsg'), toastAction: $('toastAction'),
    editBackdrop: $('editBackdrop'), editTitle: $('editTitle'), editDate: $('editDate'),
    editBed: $('editBed'), editWake: $('editWake'), editNote: $('editNote'),
    editSave: $('editSave'), editCancel: $('editCancel'), editDelete: $('editDelete'),
    bedBackdrop: $('bedBackdrop'), bedFixTime: $('bedFixTime'), bedFixNote: $('bedFixNote'),
    bedFixSave: $('bedFixSave'), bedFixCancel: $('bedFixCancel'),
    settingsBackdrop: $('settingsBackdrop'), settingsClose: $('settingsClose'),
    dataInfo: $('dataInfo'), exportBtn: $('exportBtn'), importBtn: $('importBtn'),
    importFile: $('importFile'), wipeBtn: $('wipeBtn')
  };

  /* ---------------- helpers ---------------- */
  const pad = (n) => String(n).padStart(2, '0');

  function hhmm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  function fmtDur(ms) {
    const total = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h <= 0) return m + '分';
    return m === 0 ? h + '時間' : h + '時間' + m + '分';
  }

  function durParts(ms) {
    const total = Math.max(0, Math.round(ms / 60000));
    return [Math.floor(total / 60), total % 60];
  }

  function startOfDay(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
  }

  function addDays(d, n) {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  }

  function ymd(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function toast(msg, actionLabel, actionFn) {
    clearTimeout(toastTimer);
    el.toastMsg.textContent = msg;
    toastActionFn = actionFn || null;
    if (actionLabel && actionFn) {
      el.toastAction.textContent = actionLabel;
      el.toastAction.hidden = false;
    } else {
      el.toastAction.hidden = true;
    }
    el.toast.classList.add('show');
    toastTimer = setTimeout(() => {
      el.toast.classList.remove('show');
      toastActionFn = null;
    }, actionFn ? 6000 : 3200);
  }

  el.toastAction.addEventListener('click', () => {
    const fn = toastActionFn;
    toastActionFn = null;
    el.toastAction.hidden = true;
    el.toast.classList.remove('show');
    if (fn) fn();
  });

  /* ---------------- storage ---------------- */
  function isValidRecord(r) {
    if (!r || typeof r !== 'object') return false;
    const bed = Date.parse(r.bed), wake = Date.parse(r.wake);
    if (!isFinite(bed) || !isFinite(wake)) return false;
    const d = wake - bed;
    return d > 0 && d <= 24 * 3600 * 1000;
  }

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (Array.isArray(p.records)) {
        state.records = p.records.filter(isValidRecord).map((r) => ({ id: r.id || uid(), bed: r.bed, wake: r.wake }));
      }
      if (p.session && typeof p.session.bed === 'string' && isFinite(Date.parse(p.session.bed))) {
        state.session = { bed: p.session.bed };
      }
    } catch (e) {
      console.warn('読み込みに失敗しました', e);
    }
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      toast('保存できませんでした。空き容量を確認してください');
    }
  }

  /* ---------------- ranges & stats ---------------- */
  function getRange(key) {
    const now = new Date();
    if (key === 'thisMonth') {
      const s = new Date(now.getFullYear(), now.getMonth(), 1);
      const e = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      return { start: s, end: e, label: (now.getMonth() + 1) + '月' };
    }
    if (key === 'lastMonth') {
      const s = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const e = new Date(now.getFullYear(), now.getMonth(), 1);
      return { start: s, end: e, label: (s.getMonth() + 1) + '月' };
    }
    if (key === 'all') {
      return { start: null, end: null, label: '全期間' };
    }
    const s = startOfDay(addDays(now, -29));
    const e = addDays(startOfDay(now), 1);
    return { start: s, end: e, label: '直近30日間' };
  }

  function recordsIn(key) {
    const { start, end } = getRange(key);
    return state.records
      .filter((r) => {
        const w = new Date(r.wake);
        if (start && w < start) return false;
        if (end && w >= end) return false;
        return true;
      })
      .sort((a, b) => new Date(a.wake) - new Date(b.wake));
  }

  // 時刻（時計）の平均。23:30と01:30が12:30にならないよう、1440分の円環上で平均する。
  // 起床時刻は早朝5時〜昼14時あたりに集まるが、3時台・15時台が混ざっても自然な値になる
  // （「04:00基準で+24時間補正」を日跨ぎの境目に依存しない形に一般化したもの）。
  function avgClockMinutes(dates) {
    if (!dates.length) return null;
    let sx = 0, sy = 0;
    dates.forEach((d) => {
      const a = ((d.getHours() * 60 + d.getMinutes()) / 1440) * Math.PI * 2;
      sx += Math.cos(a);
      sy += Math.sin(a);
    });
    if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) return null;
    let turn = Math.atan2(sy, sx) / (Math.PI * 2);
    if (turn < 0) turn += 1;
    return Math.round(turn * 1440) % 1440;
  }

  function fmtMinutes(m) {
    m = ((m % 1440) + 1440) % 1440;
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  }

  /* ---------------- render: summary ---------------- */
  function renderSummary() {
    const list = recordsIn(range);
    const { label } = getRange(range);
    el.avgCaption.textContent = label + 'の平均';

    if (!list.length) {
      el.avgSleep.innerHTML = '<span class="empty">記録なし</span>';
      el.avgBed.innerHTML = '<span class="empty">—</span>';
      el.avgWake.innerHTML = '<span class="empty">—</span>';
      el.daysCount.textContent = '0日';
      el.longest.textContent = '—';
      return;
    }

    let total = 0, max = 0;
    list.forEach((r) => {
      const d = new Date(r.wake) - new Date(r.bed);
      total += d;
      if (d > max) max = d;
    });

    const [h, m] = durParts(total / list.length);
    el.avgSleep.innerHTML = h + '<span class="unit">時間</span>' + m + '<span class="unit">分</span>';
    el.avgBed.textContent = fmtMinutes(avgClockMinutes(list.map((r) => new Date(r.bed))));
    el.avgWake.textContent = fmtMinutes(avgClockMinutes(list.map((r) => new Date(r.wake))));
    el.daysCount.textContent = list.length + '日';
    el.longest.textContent = fmtDur(max);
  }

  /* ---------------- render: chart ---------------- */
  function renderChart() {
    const list = recordsIn(range);
    el.chart.innerHTML = '';

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty';
      empty.textContent = 'まだ記録がありません';
      el.chart.appendChild(empty);
      el.chartCaption.textContent = '';
      return;
    }

    const recent = list.slice(-14);
    const durations = recent.map((r) => new Date(r.wake) - new Date(r.bed));
    const maxDur = Math.max.apply(null, durations.concat([9 * 3600000]));
    const scale = maxDur;

    el.chartCaption.textContent = recent.length >= 14 ? '直近14件' : recent.length + '件';

    const plot = document.createElement('div');
    plot.className = 'chart-plot';

    const goal = document.createElement('div');
    goal.className = 'chart-goal';
    goal.style.bottom = ((8 * 3600000 / scale) * 100) + '%';
    const goalLabel = document.createElement('span');
    goalLabel.textContent = '8h';
    goal.appendChild(goalLabel);
    plot.appendChild(goal);

    const todayStr = ymd(new Date());

    recent.forEach((r) => {
      const col = document.createElement('div');
      col.className = 'bar-col';
      const bar = document.createElement('div');
      const dur = new Date(r.wake) - new Date(r.bed);
      const pct = Math.max(3, Math.min(100, (dur / scale) * 100));
      bar.className = 'bar';
      if (ymd(new Date(r.wake)) === todayStr) bar.classList.add('today');
      else if (dur < 6 * 3600000) bar.classList.add('low');
      bar.style.height = pct + '%';
      bar.title = fmtDur(dur);
      col.appendChild(bar);
      plot.appendChild(col);
    });

    const labels = document.createElement('div');
    labels.className = 'chart-labels';
    recent.forEach((r) => {
      const s = document.createElement('span');
      s.textContent = String(new Date(r.wake).getDate());
      labels.appendChild(s);
    });

    el.chart.appendChild(plot);
    el.chart.appendChild(labels);
  }

  /* ---------------- render: history ---------------- */
  function renderHistory() {
    const list = recordsIn(range).slice().reverse();
    el.historyList.innerHTML = '';

    if (!list.length) {
      const li = document.createElement('li');
      li.className = 'empty-state';
      li.textContent = 'この期間の記録はまだありません。';
      el.historyList.appendChild(li);
      return;
    }

    list.forEach((r) => {
      const bed = new Date(r.bed);
      const wake = new Date(r.wake);
      const dur = wake - bed;

      const li = document.createElement('li');
      li.className = 'rec';
      li.setAttribute('role', 'button');
      li.setAttribute('tabindex', '0');

      const dateBox = document.createElement('div');
      dateBox.className = 'rec-date';
      const b = document.createElement('b');
      b.textContent = (wake.getMonth() + 1) + '/' + wake.getDate();
      const wd = document.createElement('span');
      wd.textContent = WEEKDAYS[wake.getDay()] + '曜';
      dateBox.appendChild(b);
      dateBox.appendChild(wd);

      const mid = document.createElement('div');
      mid.className = 'rec-mid';
      const durEl = document.createElement('div');
      durEl.className = 'rec-dur';
      durEl.textContent = fmtDur(dur);
      const timesEl = document.createElement('div');
      timesEl.className = 'rec-times';
      timesEl.textContent = hhmm(bed) + ' → ' + hhmm(wake);
      mid.appendChild(durEl);
      mid.appendChild(timesEl);

      const chev = document.createElement('div');
      chev.className = 'rec-chev';
      chev.textContent = '›';

      li.appendChild(dateBox);
      li.appendChild(mid);
      li.appendChild(chev);

      const open = () => openEdit(r.id);
      li.addEventListener('click', open);
      li.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
      });

      el.historyList.appendChild(li);
    });
  }

  /* ---------------- render: main action ---------------- */
  function elapsedMs() {
    if (!state.session) return 0;
    return Math.max(0, Date.now() - Date.parse(state.session.bed));
  }

  function renderAction() {
    const active = !!state.session;
    const ms = elapsedMs();
    const canCancel = active && ms < CANCEL_WINDOW_MS;
    const stale = active && ms >= STALE_MS;

    el.mainBtn.classList.toggle('sleeping', active);
    el.mainBtn.classList.toggle('cancel', canCancel);

    if (!active) {
      el.sleepStatus.hidden = true;
      el.mainIcon.textContent = '🌙';
      el.mainTitle.textContent = '今から寝る';
      el.mainSub.textContent = '就寝を記録';
      el.wakeNowBtn.hidden = true;
      el.underLinks.hidden = true;

      const latest = state.records.length
        ? state.records.reduce((a, b) => (Date.parse(a.wake) > Date.parse(b.wake) ? a : b))
        : null;
      if (latest) {
        const bed = new Date(latest.bed), wake = new Date(latest.wake);
        const dateStr = (wake.getMonth() + 1) + '/' + wake.getDate();
        el.lastHint.textContent = '前回: ' + dateStr + ' ' + hhmm(bed) + ' → ' + hhmm(wake) +
          '（' + fmtDur(wake - bed) + '）';
      } else {
        el.lastHint.textContent = '就寝時と起床時にボタンを押すだけ';
      }
      return;
    }

    const bed = new Date(state.session.bed);
    el.sleepStatus.hidden = false;
    el.sleepStatusText.textContent = hhmm(bed) + ' 就寝 · 経過 ' + fmtDur(ms);

    if (canCancel) {
      const remain = Math.max(1, Math.ceil((CANCEL_WINDOW_MS - ms) / 60000));
      el.mainIcon.textContent = '🌙';
      el.mainTitle.textContent = '寝る';
      el.mainSub.textContent = '再タップでキャンセル（残り' + remain + '分）';
      el.wakeNowBtn.hidden = false;
      el.underLinks.hidden = false;
      el.underSep.hidden = true;
      el.cancelSleepBtn.hidden = true;
      el.lastHint.textContent = '60分以内にもう一度押すと、この就寝記録を取り消せます';
      return;
    }

    el.mainIcon.textContent = '☀️';
    el.mainTitle.textContent = 'おはよう';
    el.mainSub.textContent = '起床を記録';
    el.wakeNowBtn.hidden = true;
    el.underLinks.hidden = false;
    el.cancelSleepBtn.hidden = !stale;
    el.underSep.hidden = !stale;
    el.lastHint.textContent = stale
      ? '就寝から18時間以上経っています。時刻を修正するか、記録を破棄してください'
      : '';
  }

  /* ---------------- actions ---------------- */
  function startSleep() {
    state.session = { bed: new Date().toISOString() };
    save();
    renderAction();
    toast('🌙 就寝を記録しました');
  }

  function cancelSleep() {
    const backup = state.session;
    state.session = null;
    save();
    renderAction();
    toast('就寝記録をキャンセルしました', '元に戻す', () => {
      state.session = backup;
      save();
      renderAction();
      toast('就寝記録を元に戻しました');
    });
  }

  function wakeUp() {
    if (!state.session) return;
    const bed = new Date(state.session.bed);
    const wake = new Date();
    const dur = wake - bed;
    if (dur > 24 * 3600 * 1000) {
      toast('24時間以上経過しています。先に就寝時刻を修正してください');
      openBedFix();
      return;
    }
    const rec = { id: uid(), bed: bed.toISOString(), wake: wake.toISOString() };
    state.records.push(rec);
    state.session = null;
    save();
    renderAll();
    toast('☀️ おはようございます · ' + fmtDur(dur));
  }

  function discardSleep() {
    if (!state.session) return;
    const backup = state.session;
    state.session = null;
    save();
    renderAction();
    toast('就寝記録を破棄しました', '元に戻す', () => {
      state.session = backup;
      save();
      renderAction();
    });
  }

  /* ---------------- edit sheet ---------------- */
  function openEdit(id) {
    editingId = id || null;
    let bed, wake;

    if (editingId) {
      const r = state.records.find((x) => x.id === editingId);
      if (!r) return;
      bed = new Date(r.bed);
      wake = new Date(r.wake);
      el.editTitle.textContent = '記録を編集';
      el.editDelete.hidden = false;
    } else {
      wake = new Date();
      wake.setSeconds(0, 0);
      wake.setMinutes(Math.floor(wake.getMinutes() / 5) * 5);
      bed = new Date(wake.getTime() - 7.5 * 3600000);
      el.editTitle.textContent = '記録を手入力で追加';
      el.editDelete.hidden = true;
    }

    el.editDate.value = ymd(wake);
    el.editBed.value = hhmm(bed);
    el.editWake.value = hhmm(wake);
    updateEditNote();
    el.editBackdrop.hidden = false;
  }

  function editTimestamps() {
    const dv = el.editDate.value, bv = el.editBed.value, wv = el.editWake.value;
    if (!dv || !bv || !wv) return null;
    const [y, mo, d] = dv.split('-').map(Number);
    const [bh, bm] = bv.split(':').map(Number);
    const [wh, wm] = wv.split(':').map(Number);
    if ([y, mo, d, bh, bm, wh, wm].some((n) => !isFinite(n))) return null;
    const wake = new Date(y, mo - 1, d, wh, wm, 0, 0);
    const bed = new Date(y, mo - 1, d, bh, bm, 0, 0);
    if (bed >= wake) bed.setDate(bed.getDate() - 1);
    return { bed, wake };
  }

  function updateEditNote() {
    const ts = editTimestamps();
    if (!ts) { el.editNote.textContent = '日付と時刻を入力してください'; return; }
    const dur = ts.wake - ts.bed;
    const future = ts.wake.getTime() > Date.now() + 60000;
    if (future) {
      el.editNote.textContent = '起床時刻が未来になっています';
      return;
    }
    const bedDay = (ts.bed.getMonth() + 1) + '/' + ts.bed.getDate();
    el.editNote.textContent = '睡眠時間 ' + fmtDur(dur) +
      (ymd(ts.bed) !== ymd(ts.wake) ? '（' + bedDay + ' ' + hhmm(ts.bed) + ' 就寝）' : '');
  }

  function saveEdit() {
    const ts = editTimestamps();
    if (!ts) { el.editNote.textContent = '日付と時刻を入力してください'; return; }
    if (ts.wake.getTime() > Date.now() + 60000) {
      el.editNote.textContent = '起床時刻が未来になっています';
      return;
    }
    if (editingId) {
      const r = state.records.find((x) => x.id === editingId);
      if (r) { r.bed = ts.bed.toISOString(); r.wake = ts.wake.toISOString(); }
    } else {
      state.records.push({ id: uid(), bed: ts.bed.toISOString(), wake: ts.wake.toISOString() });
    }
    save();
    el.editBackdrop.hidden = true;
    renderAll();
    toast(editingId ? '記録を更新しました' : '記録を追加しました');
    editingId = null;
  }

  function deleteEdit() {
    if (!editingId) return;
    if (!window.confirm('この記録を削除しますか？')) return;
    state.records = state.records.filter((x) => x.id !== editingId);
    save();
    el.editBackdrop.hidden = true;
    editingId = null;
    renderAll();
    toast('記録を削除しました');
  }

  /* ---------------- bed fix sheet ---------------- */
  function openBedFix() {
    if (!state.session) return;
    el.bedFixTime.value = hhmm(new Date(state.session.bed));
    updateBedFixNote();
    el.bedBackdrop.hidden = false;
  }

  function bedFixCandidate() {
    const v = el.bedFixTime.value;
    if (!v) return null;
    const [h, m] = v.split(':').map(Number);
    if (!isFinite(h) || !isFinite(m)) return null;
    const now = new Date();
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
    // 直近の就寝記録に近い日付（今日/昨日）を選ぶ。未来は不可
    const ref = state.session ? Date.parse(state.session.bed) : now.getTime();
    let best = null;
    [base, new Date(base.getTime() - 86400000)].forEach((c) => {
      if (c.getTime() > now.getTime()) return;
      if (!best || Math.abs(c.getTime() - ref) < Math.abs(best.getTime() - ref)) best = c;
    });
    return best;
  }

  function updateBedFixNote() {
    const c = bedFixCandidate();
    if (!c) { el.bedFixNote.textContent = '時刻を入力してください'; return; }
    const ms = Date.now() - c.getTime();
    el.bedFixNote.textContent = '経過 ' + fmtDur(ms) + '（' + (c.getMonth() + 1) + '/' + c.getDate() + ' ' + hhmm(c) + ' 就寝）';
  }

  function saveBedFix() {
    const c = bedFixCandidate();
    if (!c) { el.bedFixNote.textContent = '時刻を入力してください'; return; }
    if (c.getTime() > Date.now()) { el.bedFixNote.textContent = '未来の時刻は指定できません'; return; }
    state.session = { bed: c.toISOString() };
    save();
    el.bedBackdrop.hidden = true;
    renderAction();
    toast('就寝時刻を ' + hhmm(c) + ' に修正しました');
  }

  /* ---------------- settings ---------------- */
  function openSettings() {
    updateDataInfo();
    el.settingsBackdrop.hidden = false;
  }

  function updateDataInfo() {
    if (!state.records.length) {
      el.dataInfo.textContent = '記録はまだありません';
      el.wipeBtn.disabled = true;
      el.wipeBtn.style.opacity = '0.45';
      return;
    }
    el.wipeBtn.disabled = false;
    el.wipeBtn.style.opacity = '1';
    const sorted = state.records.slice().sort((a, b) => Date.parse(a.wake) - Date.parse(b.wake));
    const first = new Date(sorted[0].wake);
    const last = new Date(sorted[sorted.length - 1].wake);
    const f = (d) => d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate());
    el.dataInfo.textContent = state.records.length + '件 · ' + f(first) + ' 〜 ' + f(last);
  }

  function exportJson() {
    const payload = {
      app: 'sleep-tracker',
      version: 1,
      exportedAt: new Date().toISOString(),
      session: state.session,
      records: state.records.slice().sort((a, b) => Date.parse(a.bed) - Date.parse(b.bed))
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    a.href = url;
    a.download = 'sleep-backup-' + ymd(d) + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('バックアップを書き出しました');
  }

  function importJson(file) {
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const data = JSON.parse(String(reader.result));
        const incoming = Array.isArray(data) ? data : (data && Array.isArray(data.records) ? data.records : null);
        if (!incoming) throw new Error('形式が違います');
        let added = 0;
        incoming.forEach((r) => {
          if (!isValidRecord(r)) return;
          const dup = state.records.some((x) =>
            Math.abs(Date.parse(x.bed) - Date.parse(r.bed)) < 1000 &&
            Math.abs(Date.parse(x.wake) - Date.parse(r.wake)) < 1000);
          if (dup) return;
          state.records.push({ id: uid(), bed: new Date(r.bed).toISOString(), wake: new Date(r.wake).toISOString() });
          added++;
        });
        save();
        renderAll();
        updateDataInfo();
        toast(added ? added + '件の記録を読み込みました' : '新しい記録はありませんでした');
      } catch (e) {
        toast('読み込めませんでした。バックアップのJSONを選んでください');
      }
    };
    reader.onerror = function () { toast('ファイルを読めませんでした'); };
    reader.readAsText(file);
  }

  function armWipe() {
    if (!state.records.length) return;
    if (!wipeArmed) {
      wipeArmed = true;
      el.wipeBtn.textContent = 'もう一度押すと全削除';
      clearTimeout(wipeArmTimer);
      wipeArmTimer = setTimeout(() => {
        wipeArmed = false;
        el.wipeBtn.textContent = '全削除';
      }, 4000);
      return;
    }
    clearTimeout(wipeArmTimer);
    wipeArmed = false;
    el.wipeBtn.textContent = '全削除';
    state.records = [];
    state.session = null;
    save();
    renderAll();
    updateDataInfo();
    toast('すべての記録を削除しました');
  }

  /* ---------------- events ---------------- */
  el.mainBtn.addEventListener('click', function () {
    if (!state.session) { startSleep(); return; }
    if (elapsedMs() < CANCEL_WINDOW_MS) { cancelSleep(); return; }
    wakeUp();
  });

  el.wakeNowBtn.addEventListener('click', wakeUp);
  el.cancelSleepBtn.addEventListener('click', discardSleep);
  el.fixBedBtn.addEventListener('click', openBedFix);

  document.querySelectorAll('.range-tab').forEach((btn) => {
    btn.addEventListener('click', function () {
      range = btn.dataset.range;
      document.querySelectorAll('.range-tab').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      renderSummary();
      renderChart();
      renderHistory();
    });
  });

  el.addBtn.addEventListener('click', () => openEdit(null));
  el.editSave.addEventListener('click', saveEdit);
  el.editDelete.addEventListener('click', deleteEdit);
  el.editCancel.addEventListener('click', () => { el.editBackdrop.hidden = true; editingId = null; });
  [el.editDate, el.editBed, el.editWake].forEach((i) => i.addEventListener('input', updateEditNote));

  el.bedFixSave.addEventListener('click', saveBedFix);
  el.bedFixCancel.addEventListener('click', () => { el.bedBackdrop.hidden = true; });
  el.bedFixTime.addEventListener('input', updateBedFixNote);

  $('settingsBtn').addEventListener('click', openSettings);
  el.settingsClose.addEventListener('click', () => { el.settingsBackdrop.hidden = true; });
  el.exportBtn.addEventListener('click', exportJson);
  el.importBtn.addEventListener('click', () => el.importFile.click());
  el.importFile.addEventListener('change', function () {
    if (el.importFile.files && el.importFile.files[0]) importJson(el.importFile.files[0]);
    el.importFile.value = '';
  });
  el.wipeBtn.addEventListener('click', armWipe);

  document.querySelectorAll('.sheet-backdrop').forEach((bd) => {
    bd.addEventListener('click', function (e) {
      if (e.target === bd) bd.hidden = true;
    });
  });

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { renderAll(); lastDay = ymd(new Date()); }
  });
  window.addEventListener('focus', function () {
    renderAll();
    lastDay = ymd(new Date());
  });

  /* ---------------- loop ---------------- */
  function renderAll() {
    renderSummary();
    renderChart();
    renderHistory();
    renderAction();
  }

  function tick() {
    if (!state.session) {
      const today = ymd(new Date());
      if (today !== lastDay) { lastDay = today; renderAll(); }
      return;
    }
    renderAction();
  }

  /* ---------------- init ---------------- */
  load();
  lastDay = ymd(new Date());
  renderAll();
  tickTimer = setInterval(tick, 1000);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* offlineでなくても動作に影響なし */ });
    });
  }
})();
