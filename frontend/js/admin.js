/* ==========================================================================
   HSC Aviation — Admin Dashboard Controller
   Tab 1: Website Analytics (Live 10s, Periods, Chart, Top Pages, 7x24 Heatmap, Real-time, Export)
   Tab 2: Contact Inquiries (Full Responsive Table + Detail/Resend Reply + SWR Cache)
   Tab 3: Security & Audit (TiDB/Resend Health, Email Logs, Bot Shield, RUM JS Errors)
   ========================================================================== */

(function () {
  const SESSION_KEY = 'hsc-admin-session-token';
  const EXCLUDE_DEVICE_KEY = 'hsc-analytics-exclude';
  const API_BASE =
    window.HSC_API_BASE
      ? window.HSC_API_BASE.replace(/\/$/, '')
      : window.location.protocol === 'file:'
      ? 'http://localhost:3000'
      : window.location.origin;

  let adminKey = sessionStorage.getItem(SESSION_KEY) || '';
  let activeMainTab = 'analytics'; // analytics | inquiries | security

  // Analytics state
  let rangeKey = '7d';
  let customFrom = '';
  let customTo = '';
  let deviceFilter = 'all';
  let chartMetric = 'uniqueVisitors';
  let liveEnabled = true;
  let liveTimer = null;
  let latestAnalytics = null;
  let analyticsAbort = null;

  // Inquiries state
  let activeStatus = 'all';
  let currentPage = 1;
  let totalPages = 1;
  let selectedId = null;
  let activeDetailTab = 'reply';
  let listAbort = null;
  let detailAbort = null;
  const detailCache = new Map();

  const $ = (id) => document.getElementById(id);

  const STATUS_LABELS = {
    new: 'ใหม่ (New)',
    in_progress: 'กำลังดำเนินการ',
    replied: 'ตอบกลับแล้ว',
    closed: 'ปิดเคส',
  };

  const EMAIL_TYPE_LABELS = {
    customer_confirmation: 'ยืนยันลูกค้าอัตโนมัติ',
    admin_notification: 'แจ้งเตือนทีมงาน',
    staff_reply: 'ตอบกลับจากทีมงาน',
  };

  const PAGE_LABELS = {
    '/': 'หน้าแรก (Home)',
    '/consultancy.html': 'บริการให้คำปรึกษา',
    '/compliance.html': 'บริการจัดทำมาตรฐานตามข้อกำหนด',
    '/training.html': 'หลักสูตรฝึกอบรมของเรา',
    '/clients.html': 'ลูกค้าของเรา',
    '/contact.html': 'ติดต่อเรา',
  };

  const QUICK_TEMPLATES = [
    {
      label: 'ยืนยันรับเรื่อง + ขอข้อมูลเพิ่ม',
      body: (d) =>
        `ขอบคุณที่ให้ความสนใจบริการของ HSC Aviation (${d.topic}) ทางทีมที่ปรึกษาได้รับรายละเอียดของท่านเรียบร้อยแล้ว\n\nเพื่อให้เราจัดทำข้อเสนอและแผนการดำเนินงานได้อย่างเหมาะสม รบกวนขอทราบข้อมูลเพิ่มเติมดังนี้:\n1. จำนวนบุคลากร / ขอบเขตหน่วยงานที่เกี่ยวข้อง\n2. ช่วงเวลาที่สะดวกหรือเป้าหมายในการดำเนินการ\n\nท่านสามารถตอบกลับอีเมลนี้หรือติดต่อโดยตรงได้ที่ 082-7961799, 082-7961834`,
    },
    {
      label: 'แจ้งส่งรายละเอียดหลักสูตร / ใบเสนอราคา',
      body: (d) =>
        `ตามที่ท่านได้สอบถามข้อมูลเรื่อง "${d.topic}" ทางสถาบันร่วมมือความปลอดภัยทางการบิน (ASCI) และทีมงาน HSC Aviation ยินดีจัดส่งรายละเอียดโครงสร้างหลักสูตรและใบเสนอราคาให้ท่านพิจารณา\n\nทั้งนี้เรามีบริการจัดอบรมทั้งแบบ Public Training, In-house Training และ Tailor-Made Training Course ให้ตรงตามมาตรฐาน CAAT / ICAO และความต้องการขององค์กรท่าน\n\nหากต้องการปรับเนื้อหาหรือกำหนดวันอบรมเพิ่มเติม สามารถแจ้งกลับได้ทันทีครับ`,
    },
    {
      label: 'นัดหมายพูดคุย / ประชุมเบื้องต้น',
      body: (d) =>
        `ทีมที่ปรึกษา HSC Aviation ยินดีเป็นอย่างยิ่งที่จะได้พูดคุยแลกเปลี่ยนรายละเอียดเกี่ยวกับ "${d.topic}" ร่วมกับหน่วยงานของท่าน\n\nรบกวนแจ้งวันและเวลาที่ท่านสะดวกสำหรับการประชุมออนไลน์หรือการติดต่อทางโทรศัพท์ เพื่อให้ทีมผู้เชี่ยวชาญของเราเตรียมข้อมูลประกอบการหารือครับ`,
    },
  ];

  function toast(msg) {
    if (typeof window.hscShowToast === 'function') window.hscShowToast(msg);
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(iso) {
    if (!iso) return '-';
    try {
      return new Date(iso).toLocaleString('th-TH', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }

  function formatTimeAgo(iso) {
    if (!iso) return '-';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 15) return 'เมื่อสักครู่';
    if (diffSec < 60) return `${diffSec} วิที่แล้ว`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins} นาทีที่แล้ว`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} ชม.ที่แล้ว`;
    return `${Math.floor(hrs / 24)} วันที่แล้ว`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s < 60) return `${s} วิ`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem ? `${m} นาที ${rem} วิ` : `${m} นาที`;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h} ชม. ${m} นาที`;
    return `${m} นาที ${s % 60} วิ`;
  }

  function updateTimestampLabel() {
    const el = $('lastUpdatedLabel');
    if (!el) return;
    const nowStr = new Date().toLocaleTimeString('th-TH', { hour12: false });
    el.textContent = `อัปเดตล่าสุด ${nowStr}`;
  }

  function showTooltip(evt, html) {
    const tip = $('chartTooltip');
    if (!tip) return;
    tip.innerHTML = html;
    tip.style.display = 'block';
    const x = Math.min(window.innerWidth - tip.offsetWidth - 14, evt.clientX + 14);
    const y = Math.max(12, evt.clientY - tip.offsetHeight - 12);
    tip.style.left = `${Math.max(10, x)}px`;
    tip.style.top = `${y}px`;
  }

  function hideTooltip() {
    const tip = $('chartTooltip');
    if (tip) tip.style.display = 'none';
  }

  function forceLogout(reason) {
    stopLivePolling();
    adminKey = '';
    selectedId = null;
    sessionStorage.removeItem(SESSION_KEY);
    showLoggedIn(false);
    if (reason) {
      $('loginError').hidden = false;
      $('loginError').textContent = reason;
    }
  }

  function showLoggedIn(loggedIn, adminProfile) {
    $('adminLoginSection').hidden = loggedIn;
    $('adminDashboard').hidden = !loggedIn;
    $('adminLogoutBtn').hidden = !loggedIn;
    const chip = $('adminUserChip');
    if (chip) {
      chip.hidden = !loggedIn || !adminProfile?.email;
      if (adminProfile?.email) chip.textContent = adminProfile.email;
    }
  }

  async function apiFetch(path, options = {}, { timeoutMs = 15000, signal: externalSignal } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (adminKey) headers.Authorization = `Bearer ${adminKey}`;

    try {
      const res = await fetch(`${API_BASE}${path}`, { ...options, headers, signal: controller.signal });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        const err = new Error(data.error || 'รหัสผ่านผู้ดูแลระบบไม่ถูกต้องหรือหมดอายุ');
        err.status = 401;
        throw err;
      }
      if (!res.ok) {
        const err = new Error(data.error || `HTTP ${res.status}`);
        err.status = res.status;
        err.code = data.code;
        throw err;
      }
      return data;
    } catch (err) {
      if (err.name === 'AbortError') {
        const abortErr = new Error(externalSignal?.aborted ? 'ABORTED' : 'การเชื่อมต่อใช้เวลานานเกินกำหนด');
        abortErr.isAborted = Boolean(externalSignal?.aborted);
        throw abortErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // ==========================================================================
  // Login Health Indicator
  // ==========================================================================
  async function checkLoginHealth() {
    try {
      const res = await fetch(`${API_BASE}/api/health`);
      const h = await res.json();
      $('dotServerLogin').className = 'status-dot ok';
      $('txtServerLogin').textContent = 'Backend: ออนไลน์';
      if (h.database?.connected) {
        $('dotDbLogin').className = 'status-dot ok';
        $('txtDbLogin').textContent = `TiDB: เชื่อมต่อแล้ว (${h.database.latencyMs || 0}ms)`;
      } else if (h.database?.configured) {
        $('dotDbLogin').className = 'status-dot err';
        $('txtDbLogin').textContent = 'TiDB: เชื่อมต่อไม่ได้';
      } else {
        $('dotDbLogin').className = 'status-dot warn';
        $('txtDbLogin').textContent = 'TiDB: รอตั้งค่า backend/.env';
      }
    } catch {
      $('dotServerLogin').className = 'status-dot err';
      $('txtServerLogin').textContent = 'Backend: ออฟไลน์ (รัน npm start ใน backend/)';
      $('dotDbLogin').className = 'status-dot err';
    }
  }

  // ==========================================================================
  // TAB 1: WEBSITE ANALYTICS
  // ==========================================================================
  function buildAnalyticsQuery(extra = '') {
    const params = new URLSearchParams();
    if (customFrom && customTo) {
      params.set('from', customFrom);
      params.set('to', customTo);
    } else {
      params.set('range', rangeKey);
    }
    params.set('device', deviceFilter);
    if (extra) {
      extra.split('&').forEach((pair) => {
        const [k, v] = pair.split('=');
        if (k) params.set(k, v || '');
      });
    }
    return params.toString();
  }

  function renderDeltaPill(elId, delta) {
    const el = $(elId);
    if (!el) return;
    const num = Number(delta) || 0;
    if (num > 0) {
      el.className = 'delta-pill up';
      el.textContent = `▲ +${num}%`;
    } else if (num < 0) {
      el.className = 'delta-pill down';
      el.textContent = `▼ ${num}%`;
    } else {
      el.className = 'delta-pill flat';
      el.textContent = '0%';
    }
  }

  function renderVisitorsChart(series, granularity) {
    const container = $('visitorsChartContainer');
    const sub = $('chartSubtitle');
    if (sub) {
      sub.textContent =
        granularity === 'hour'
          ? 'แสดงข้อมูลรายชั่วโมง (00:00–23:00 น.)'
          : granularity === 'month'
          ? 'แสดงข้อมูลรายเดือน (12 เดือนล่าสุด)'
          : `แสดงข้อมูลรายวัน (${series.length} วัน)`;
    }
    if (!series || !series.length) {
      container.innerHTML = '<div class="empty-state"><p>ยังไม่มีข้อมูลกราฟในช่วงเวลานี้</p></div>';
      return;
    }

    const W = 720;
    const H = 240;
    const padL = 42;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const chartW = W - padL - padR;
    const chartH = H - padT - padB;

    const vals = series.map((d) => Number(d[chartMetric]) || 0);
    const maxVal = Math.max(4, ...vals);
    const niceMax = Math.ceil(maxVal / 4) * 4;

    const xAt = (i) => (series.length === 1 ? padL + chartW / 2 : padL + (i / (series.length - 1)) * chartW);
    const yAt = (v) => padT + chartH - (v / niceMax) * chartH;

    // Gridlines (4 steps)
    let gridHtml = '';
    for (let step = 0; step <= 4; step++) {
      const v = Math.round((niceMax / 4) * step);
      const y = yAt(v);
      gridHtml += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid-line" />`;
      gridHtml += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" class="chart-axis-text">${v}</text>`;
    }

    // X-axis ticks (avoid crowding)
    const maxTicks = 8;
    const stepEvery = Math.max(1, Math.ceil(series.length / maxTicks));
    let xTicksHtml = '';
    series.forEach((d, i) => {
      if (i % stepEvery === 0 || i === series.length - 1) {
        xTicksHtml += `<text x="${xAt(i)}" y="${H - 10}" text-anchor="middle" class="chart-axis-text">${esc(d.label)}</text>`;
      }
    });

    const points = series.map((d, i) => [xAt(i), yAt(Number(d[chartMetric]) || 0)]);
    const linePath = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const areaPath =
      linePath +
      ` L${points[points.length - 1][0].toFixed(1)},${(padT + chartH).toFixed(1)}` +
      ` L${points[0][0].toFixed(1)},${(padT + chartH).toFixed(1)} Z`;

    const dotsHtml = series
      .map((d, i) => {
        const [cx, cy] = points[i];
        return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="#0284C7" stroke="var(--bg-surface)" stroke-width="2" class="chart-dot" data-pt-idx="${i}" style="cursor:pointer;" />`;
      })
      .join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="กราฟผู้เข้าชมตามช่วงเวลา">
        <defs>
          <linearGradient id="hscAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0284C7" stop-opacity="0.28" />
            <stop offset="100%" stop-color="#0284C7" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${gridHtml}
        <path d="${areaPath}" fill="url(#hscAreaGrad)" />
        <path d="${linePath}" fill="none" stroke="#0284C7" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
        ${dotsHtml}
        ${xTicksHtml}
      </svg>`;

    container.querySelectorAll('[data-pt-idx]').forEach((dot) => {
      const idx = Number(dot.getAttribute('data-pt-idx'));
      const item = series[idx];
      const html =
        `<strong>${esc(item.label)}</strong><br/>` +
        `Unique Visitors: <strong>${item.uniqueVisitors}</strong><br/>` +
        `Sessions: <strong>${item.sessions}</strong><br/>` +
        `Page Views: <strong>${item.pageViews}</strong>`;
      dot.addEventListener('mousemove', (evt) => showTooltip(evt, html));
      dot.addEventListener('click', (evt) => {
        evt.stopPropagation();
        showTooltip(evt, html);
      });
      dot.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderTopPages(pages) {
    const el = $('topPagesList');
    if (!pages || !pages.length) {
      el.innerHTML = '<div class="empty-state"><p>ยังไม่มีข้อมูลหน้าเว็บที่เข้าชมในช่วงเวลานี้</p></div>';
      return;
    }

    el.innerHTML = pages
      .map((p) => {
        const label = PAGE_LABELS[p.page_path] || p.page_title || p.page_path;
        return `
        <div class="top-page-item">
          <div class="top-page-row">
            <div style="min-width:0;">
              <div class="top-page-name">${esc(label)}</div>
              <div class="top-page-path">${esc(p.page_path)}</div>
            </div>
            <div style="text-align:right; flex-shrink:0;">
              <strong style="font-size:0.95rem; color:var(--text-primary);">${p.pageViews}</strong>
              <span style="font-size:0.75rem; color:var(--text-muted);"> views (${p.sharePercent}%)</span>
            </div>
          </div>
          <div class="top-page-bar-track">
            <div class="top-page-bar-fill" style="width:${Math.max(4, p.sharePercent)}%;"></div>
          </div>
          <div class="top-page-stats">
            <span>Unique: <strong>${p.uniqueVisitors}</strong></span>
            <span>อ่านเฉลี่ย: <strong>${formatDuration(p.avgDwellSeconds)}</strong></span>
            <span>เลื่อนอ่าน: <strong>${p.avgScrollDepth}%</strong></span>
          </div>
        </div>`;
      })
      .join('');
  }

  function renderHeatmap(hm) {
    const grid = $('heatmapGrid');
    if (!hm || !hm.matrix) return;

    const max = hm.maxCount || 0;
    let html = '<div></div>';
    for (let h = 0; h < 24; h++) {
      html += `<div class="hm-hour-head">${String(h).padStart(2, '0')}</div>`;
    }

    hm.days.forEach((dayName, dIdx) => {
      html += `<div class="hm-day-label">วัน${esc(dayName)}</div>`;
      for (let h = 0; h < 24; h++) {
        const val = hm.matrix[dIdx][h] || 0;
        let lvl = '';
        if (val > 0 && max > 0) {
          const ratio = val / max;
          if (ratio >= 0.75) lvl = 'hm-lvl-4';
          else if (ratio >= 0.5) lvl = 'hm-lvl-3';
          else if (ratio >= 0.25) lvl = 'hm-lvl-2';
          else lvl = 'hm-lvl-1';
        }
        html += `<div class="hm-cell ${lvl}" data-hm-day="วัน${esc(dayName)}" data-hm-hour="${h}" data-hm-val="${val}"></div>`;
      }
    });

    grid.innerHTML = html;

    grid.querySelectorAll('.hm-cell').forEach((cell) => {
      const d = cell.getAttribute('data-hm-day');
      const h = Number(cell.getAttribute('data-hm-hour'));
      const v = Number(cell.getAttribute('data-hm-val'));
      const nextH = (h + 1) % 24;
      const html =
        `<strong>${esc(d)} เวลา ${String(h).padStart(2, '0')}:00–${String(nextH).padStart(2, '0')}:00 น.</strong><br/>` +
        `การเข้าชม: <strong>${v} ครั้ง</strong>`;
      cell.addEventListener('mousemove', (evt) => showTooltip(evt, html));
      cell.addEventListener('click', (evt) => {
        evt.stopPropagation();
        showTooltip(evt, html);
      });
      cell.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderRealtimeAndBreakdown(data) {
    $('valActive5m').textContent = data.realtime?.activeNow5m ?? 0;
    const rtEl = $('realtimeList');
    const events = data.realtime?.events || [];

    if (!events.length) {
      rtEl.innerHTML = '<div class="empty-state"><p>ยังไม่มีกิจกรรมผู้เข้าชมแบบ Real-time</p></div>';
    } else {
      rtEl.innerHTML = events
        .map((ev) => {
          const pageLabel = PAGE_LABELS[ev.page_path] || ev.page_path;
          const badge = ev.is_returning
            ? '<span class="badge-status replied">กลับมาซ้ำ</span>'
            : '<span class="badge-status new">ใหม่</span>';
          return `
          <div class="realtime-row">
            <div class="realtime-left">
              <div class="realtime-page">${esc(pageLabel)} <span style="font-weight:400; font-family:var(--font-mono); font-size:0.74rem; color:var(--text-muted);">${esc(ev.page_path)}</span></div>
              <div class="realtime-meta">
                ${badge}
                <span>${esc(ev.device_type)} · ${esc(ev.browser)}</span>
                <span>ที่มา: ${esc(ev.referrer)}</span>
                <span>อ่าน ${formatDuration(ev.dwell_seconds)} · เลื่อน ${ev.scroll_depth}%</span>
              </div>
            </div>
            <div class="realtime-time">${formatTimeAgo(ev.created_at)}</div>
          </div>`;
        })
        .join('');
    }

    // Breakdown: Devices, Browsers, Referrers
    const dev = data.devices || { desktop: 0, mobile: 0, tablet: 0 };
    const devTotal = dev.desktop + dev.mobile + dev.tablet || 1;
    const pct = (n) => Math.round((n / devTotal) * 100);

    const browsersHtml = (data.browsers || []).length
      ? data.browsers
          .map(
            (b) =>
              `<div class="mini-stat-row"><span>${esc(b.name)}</span><strong>${b.count} (${b.percent}%)</strong></div>`
          )
          .join('')
      : '<div style="font-size:0.82rem; color:var(--text-muted);">ยังไม่มีข้อมูล</div>';

    const refHtml = (data.referrers || []).length
      ? data.referrers
          .map(
            (r) =>
              `<div class="mini-stat-row"><span>${esc(r.name)}</span><strong>${r.count} (${r.percent}%)</strong></div>`
          )
          .join('')
      : '<div style="font-size:0.82rem; color:var(--text-muted);">ยังไม่มีข้อมูล</div>';

    $('breakdownContainer').innerHTML = `
      <div style="margin-bottom:18px;">
        <div class="contact-item-label" style="margin-bottom:10px;">อุปกรณ์ที่ใช้เข้าชม (Devices)</div>
        <div class="mini-stat-list">
          <div>
            <div class="mini-stat-row"><span>Desktop</span><strong>${dev.desktop} (${pct(dev.desktop)}%)</strong></div>
            <div class="top-page-bar-track" style="margin-top:4px;"><div class="top-page-bar-fill" style="width:${pct(dev.desktop)}%;"></div></div>
          </div>
          <div>
            <div class="mini-stat-row"><span>Mobile</span><strong>${dev.mobile} (${pct(dev.mobile)}%)</strong></div>
            <div class="top-page-bar-track" style="margin-top:4px;"><div class="top-page-bar-fill" style="width:${pct(dev.mobile)}%; background:#10B981;"></div></div>
          </div>
          <div>
            <div class="mini-stat-row"><span>Tablet / iPad</span><strong>${dev.tablet} (${pct(dev.tablet)}%)</strong></div>
            <div class="top-page-bar-track" style="margin-top:4px;"><div class="top-page-bar-fill" style="width:${pct(dev.tablet)}%; background:#D9820B;"></div></div>
          </div>
        </div>
      </div>

      <div class="grid-2" style="gap:16px;">
        <div class="sub-service" style="padding:14px 16px; margin-bottom:0;">
          <div class="contact-item-label" style="margin-bottom:8px;">เบราว์เซอร์ยอดนิยม</div>
          <div class="mini-stat-list">${browsersHtml}</div>
        </div>
        <div class="sub-service" style="padding:14px 16px; margin-bottom:0;">
          <div class="contact-item-label" style="margin-bottom:8px;">แหล่งที่มา (Referrers)</div>
          <div class="mini-stat-list">${refHtml}</div>
        </div>
      </div>
    `;
  }

  function renderAnalytics(data) {
    latestAnalytics = data;
    $('analyticsErrorBox').hidden = true;

    // Sync date inputs if not custom
    if (data.filter?.from && !$('dateFromInput').value) $('dateFromInput').value = data.filter.from;
    if (data.filter?.to && !$('dateToInput').value) $('dateToInput').value = data.filter.to;
    if (data.filter?.range !== 'custom') {
      $('dateFromInput').value = data.filter.from;
      $('dateToInput').value = data.filter.to;
    }

    $('peakHourPill').textContent = `ช่วงเวลาทอง (Peak): ${data.peakHour?.label || '-'}`;

    // Row 1 Periods
    const p = data.periods;
    $('lblToday').textContent = p.today.label;
    $('uvToday').textContent = p.today.uniqueVisitors.toLocaleString();
    renderDeltaPill('deltaToday', p.today.deltaPercent);
    $('sessToday').textContent = p.today.sessions.toLocaleString();
    $('pvToday').textContent = p.today.pageViews.toLocaleString();

    $('lblWeek').textContent = p.thisWeek.label;
    $('uvWeek').textContent = p.thisWeek.uniqueVisitors.toLocaleString();
    renderDeltaPill('deltaWeek', p.thisWeek.deltaPercent);
    $('sessWeek').textContent = p.thisWeek.sessions.toLocaleString();
    $('pvWeek').textContent = p.thisWeek.pageViews.toLocaleString();

    $('lblMonth').textContent = p.thisMonth.label;
    $('uvMonth').textContent = p.thisMonth.uniqueVisitors.toLocaleString();
    renderDeltaPill('deltaMonth', p.thisMonth.deltaPercent);
    $('sessMonth').textContent = p.thisMonth.sessions.toLocaleString();
    $('pvMonth').textContent = p.thisMonth.pageViews.toLocaleString();

    $('lblYear').textContent = p.thisYear.label;
    $('uvYear').textContent = p.thisYear.uniqueVisitors.toLocaleString();
    renderDeltaPill('deltaYear', p.thisYear.deltaPercent);
    $('sessYear').textContent = p.thisYear.sessions.toLocaleString();
    $('pvYear').textContent = p.thisYear.pageViews.toLocaleString();

    $('uvAll').textContent = p.allTime.uniqueVisitors.toLocaleString();
    $('sessAll').textContent = p.allTime.sessions.toLocaleString();
    $('pvAll').textContent = p.allTime.pageViews.toLocaleString();

    // Row 2 Engagement
    const e = data.engagement;
    $('valAvgDwell').textContent = formatDuration(e.avgDwellSeconds);
    $('valAvgScroll').textContent = `${e.avgScrollDepth}%`;
    $('valBounceRate').textContent = `${e.bounceRate}%`;
    $('valPagesPerSess').textContent = e.pagesPerSession;
    $('valNewVsRet').textContent = `${e.newPercent}% ใหม่ · ${e.returningPercent}% ซ้ำ`;
    $('barNew').style.width = `${e.newPercent}%`;
    $('barRet').style.width = `${e.returningPercent}%`;
    $('valPageSpeed').textContent = `${Number(e.avgLoadTimeSec || 0).toFixed(2)}s`;
    $('valBotsToday').textContent = e.botsBlockedToday;

    const jsErrEl = $('valJsErrors');
    jsErrEl.textContent = `${e.jsErrorsToday} JS Errors`;
    jsErrEl.className = `js-err-pill ${e.jsErrorsToday > 0 ? 'has-err' : ''}`;

    // Row 3–5 Visualizations
    renderVisitorsChart(data.visitorsOverTime, data.filter.granularity);
    renderTopPages(data.topPages);
    renderHeatmap(data.heatmap);
    renderRealtimeAndBreakdown(data);
    updateTimestampLabel();
  }

  async function loadAnalytics({ fresh = false } = {}) {
    if (analyticsAbort) analyticsAbort.abort();
    analyticsAbort = new AbortController();

    try {
      const qs = buildAnalyticsQuery(fresh ? 'fresh=1' : '');
      const res = await apiFetch(`/api/analytics/overview?${qs}`, {}, { signal: analyticsAbort.signal });
      renderAnalytics(res.data);
    } catch (err) {
      if (err.isAborted) return;
      if (err.status === 401) return forceLogout(err.message);
      $('analyticsErrorBox').hidden = false;
      $('analyticsErrorBox').innerHTML = `<strong>ไม่สามารถโหลดข้อมูล Analytics ได้:</strong> ${esc(err.message)}`;
    }
  }

  async function downloadExport(format) {
    try {
      const qs = buildAnalyticsQuery(`format=${format}`);
      const res = await fetch(`${API_BASE}/api/analytics/export?${qs}`, {
        headers: { Authorization: `Bearer ${adminKey}` },
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hsc-aviation-analytics.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(`ดาวน์โหลดรายงาน ${format.toUpperCase()} เรียบร้อยแล้ว`);
    } catch (err) {
      toast('ไม่สามารถดาวน์โหลดรายงานได้: ' + err.message);
    }
  }

  function syncExcludeDeviceButton() {
    const excluded = localStorage.getItem(EXCLUDE_DEVICE_KEY) === '1';
    const btn = $('excludeDeviceBtn');
    btn.textContent = excluded ? 'ไม่นับเครื่องนี้: เปิด' : 'ไม่นับเครื่องนี้: ปิด';
    btn.classList.toggle('exclude-on', excluded);
  }

  function startLivePolling() {
    stopLivePolling();
    if (!liveEnabled || !adminKey) return;
    liveTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (activeMainTab === 'analytics') loadAnalytics();
      else if (activeMainTab === 'inquiries') loadInquiries();
    }, 10000);
  }

  function stopLivePolling() {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
  }

  function syncLiveButtons() {
    const badge = $('liveBadge');
    const toggleBtn = $('toggleLiveBtn');
    badge.classList.toggle('paused', !liveEnabled);
    $('liveBadgeText').textContent = liveEnabled ? 'LIVE 10S' : 'PAUSED';
    toggleBtn.classList.toggle('live-on', liveEnabled);
    toggleBtn.textContent = liveEnabled ? '● อัปเดตทุก 10 วิ' : '○ หยุดอัปเดตอัตโนมัติ';
  }

  // ==========================================================================
  // TAB 2: CONTACT INQUIRIES TABLE + DETAIL & RESEND REPLY
  // ==========================================================================
  function setStatusFilter(status) {
    activeStatus = status;
    currentPage = 1;
    $('adminStatusFilters').querySelectorAll('[data-status]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-status') === status);
    });
    $('adminKpiGrid').querySelectorAll('[data-kpi-status]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-kpi-status') === status);
    });
    loadInquiries();
  }

  function renderPagination() {
    const pager = $('adminPagination');
    if (totalPages <= 1) {
      pager.innerHTML = '';
      return;
    }
    pager.innerHTML = `
      <button type="button" class="btn btn-secondary btn-sm" id="prevPageBtn" ${currentPage <= 1 ? 'disabled' : ''}>← ก่อนหน้า</button>
      <span style="font-size:0.82rem; color:var(--text-muted); font-weight:600;">หน้า ${currentPage} / ${totalPages}</span>
      <button type="button" class="btn btn-secondary btn-sm" id="nextPageBtn" ${currentPage >= totalPages ? 'disabled' : ''}>ถัดไป →</button>
    `;
    $('prevPageBtn')?.addEventListener('click', () => {
      if (currentPage > 1) {
        currentPage -= 1;
        loadInquiries();
      }
    });
    $('nextPageBtn')?.addEventListener('click', () => {
      if (currentPage < totalPages) {
        currentPage += 1;
        loadInquiries();
      }
    });
  }

  async function loadInquiries() {
    if (listAbort) listAbort.abort();
    listAbort = new AbortController();

    const q = encodeURIComponent(($('adminSearch').value || '').trim());
    try {
      const data = await apiFetch(
        `/api/inquiries?status=${encodeURIComponent(activeStatus)}&q=${q}&page=${currentPage}&limit=25`,
        {},
        { signal: listAbort.signal }
      );

      const newCnt = data.counts?.new ?? 0;
      $('cntAll').textContent = data.counts?.all ?? 0;
      $('cntNew').textContent = newCnt;
      $('cntInProgress').textContent = data.counts?.in_progress ?? 0;
      $('cntReplied').textContent = data.counts?.replied ?? 0;

      const navBadge = $('navNewBadge');
      navBadge.hidden = newCnt <= 0;
      navBadge.textContent = String(newCnt);

      const items = data.data || [];
      const pag = data.pagination || { total: items.length, page: 1, totalPages: 1 };
      currentPage = pag.page;
      totalPages = pag.totalPages;
      $('adminListCount').textContent = `แสดง ${items.length} จากทั้งหมด ${pag.total} รายการ`;

      const tbody = $('inquiryTableBody');
      if (!items.length) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:32px; color:var(--text-muted);">ยังไม่มีข้อความติดต่อลูกค้าในหมวดหมู่นี้</td></tr>`;
        renderPagination();
        return;
      }

      tbody.innerHTML = items
        .map((item) => {
          const itemId = String(item.id);
          return `
          <tr class="${selectedId === itemId ? 'selected' : ''}" data-row-id="${esc(itemId)}">
            <td data-label="Ticket"><span class="ticket-tag">${esc(item.ticket_code)}</span></td>
            <td data-label="ผู้ติดต่อ">
              <div style="font-weight:700;">${esc(item.full_name)}</div>
              <div style="font-size:0.78rem; color:var(--text-muted);">${esc(item.organization || '-')}</div>
            </td>
            <td data-label="ช่องทางติดต่อ">
              <div style="font-size:0.84rem; word-break:break-all;">${esc(item.email)}</div>
              <div style="font-size:0.78rem; color:var(--text-muted);">${esc(item.phone)}</div>
            </td>
            <td data-label="บริการที่สนใจ" style="max-width:220px;">
              <div style="font-weight:600; font-size:0.84rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(item.topic)}</div>
              <div style="font-size:0.76rem; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(item.message_preview || '')}</div>
            </td>
            <td data-label="สถานะ"><span class="badge-status ${esc(item.status)}">${esc(STATUS_LABELS[item.status] || item.status)}</span></td>
            <td data-label="ตอบกลับ" style="font-family:var(--font-mono); font-size:0.82rem;">${item.reply_count || 0} ครั้ง</td>
            <td data-label="วันที่ส่ง" style="font-size:0.8rem; color:var(--text-muted); white-space:nowrap;">${formatDate(item.created_at)}</td>
            <td data-label="จัดการ">
              <button type="button" class="btn btn-secondary btn-sm" data-open-id="${esc(itemId)}">ดู / ตอบกลับ</button>
            </td>
          </tr>`;
        })
        .join('');

      tbody.querySelectorAll('tr[data-row-id]').forEach((tr) => {
        tr.addEventListener('click', () => {
          const id = tr.getAttribute('data-row-id');
          selectedId = id;
          tbody.querySelectorAll('tr').forEach((r) => r.classList.remove('selected'));
          tr.classList.add('selected');
          loadDetail(id, true);
        });
      });

      renderPagination();
      updateTimestampLabel();
    } catch (err) {
      if (err.isAborted) return;
      if (err.status === 401) return forceLogout(err.message);
      $('inquiryTableBody').innerHTML = `<tr><td colspan="8"><div class="form-alert error" style="margin:0;">${esc(err.message)}</div></td></tr>`;
    }
  }

  function renderDetailContent(d) {
    const inquiryId = String(d.id);
    const replies = d.replies || [];
    const logs = d.email_logs || [];

    const repliesHtml = replies.length
      ? replies
          .map(
            (r) => `
          <div class="reply-item">
            <div class="reply-meta">
              <span><strong>${esc(r.sender_name)}</strong> · ${esc(r.subject)}</span>
              <span>${formatDate(r.created_at)} · <span class="badge-status ${esc(r.delivery_status)}">${esc(r.delivery_status)}</span></span>
            </div>
            <div style="white-space:pre-wrap; font-size:0.93rem; color:var(--text-primary);">${esc(r.reply_message)}</div>
            ${r.resend_email_id ? `<div style="font-size:0.74rem; color:var(--text-muted); margin-top:6px; font-family:var(--font-mono);">Resend ID: ${esc(r.resend_email_id)}</div>` : ''}
            ${r.error_message ? `<div style="font-size:0.78rem; color:#DC2626; margin-top:6px;">หมายเหตุ: ${esc(r.error_message)}</div>` : ''}
            ${
              r.delivery_status !== 'sent'
                ? `<div style="margin-top:10px;"><button type="button" class="btn btn-secondary btn-sm" data-resend-reply="${esc(String(r.id))}">ส่งอีเมลซ้ำผ่าน Resend</button></div>`
                : ''
            }
          </div>`
          )
          .join('')
      : '<p style="font-size:0.88rem; color:var(--text-muted); margin:8px 0 0;">ยังไม่มีประวัติการตอบกลับลูกค้าสำหรับรายการนี้</p>';

    const logsHtml = logs.length
      ? logs
          .map(
            (l) => `
          <div class="reply-item" style="border-left-color:var(--border-strong);">
            <div class="reply-meta">
              <span><strong>${esc(EMAIL_TYPE_LABELS[l.email_type] || l.email_type)}</strong> → ${esc(l.recipient_email)}</span>
              <span>${formatDate(l.created_at)} · <span class="badge-status ${esc(l.status)}">${esc(l.status)}</span></span>
            </div>
            <div style="font-size:0.88rem; color:var(--text-secondary);">${esc(l.subject)}</div>
            ${l.resend_email_id ? `<div style="font-size:0.74rem; color:var(--text-muted); margin-top:4px; font-family:var(--font-mono);">Resend ID: ${esc(l.resend_email_id)}</div>` : ''}
          </div>`
          )
          .join('')
      : '<p style="font-size:0.88rem; color:var(--text-muted);">ยังไม่มีบันทึกการส่งอีเมล</p>';

    const templateButtons = QUICK_TEMPLATES.map(
      (t, idx) => `<button type="button" class="template-chip" data-tpl-idx="${idx}">+ ${esc(t.label)}</button>`
    ).join('');

    const pane = $('detailPane');
    pane.innerHTML = `
      <div style="display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:12px; padding-bottom:16px; border-bottom:1px solid var(--border-subtle); margin-bottom:18px;">
        <div>
          <span class="ticket-tag" style="font-size:0.85rem;">${esc(d.ticket_code)}</span>
          <h2 style="margin:4px 0 2px; font-size:clamp(1.18rem, 2vw, 1.4rem);">${esc(d.full_name)}</h2>
          <div style="font-size:0.86rem; color:var(--text-muted);">${esc(d.organization || 'ไม่ระบุหน่วยงาน')} · ส่งเมื่อ ${formatDate(d.created_at)}</div>
        </div>
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
          <label for="detailStatusSelect" style="font-size:0.82rem; font-weight:600;">สถานะ:</label>
          <select id="detailStatusSelect" class="form-control" style="width:auto; min-height:38px; padding:6px 12px; font-size:0.86rem;">
            <option value="new" ${d.status === 'new' ? 'selected' : ''}>ใหม่ (New)</option>
            <option value="in_progress" ${d.status === 'in_progress' ? 'selected' : ''}>กำลังดำเนินการ</option>
            <option value="replied" ${d.status === 'replied' ? 'selected' : ''}>ตอบกลับแล้ว</option>
            <option value="closed" ${d.status === 'closed' ? 'selected' : ''}>ปิดเคส</option>
          </select>
          <button type="button" class="btn btn-secondary btn-sm" id="deleteInquiryBtn" style="color:#DC2626;">ลบรายการ</button>
        </div>
      </div>

      <div class="detail-tabs" role="tablist">
        <button type="button" class="detail-tab ${activeDetailTab === 'reply' ? 'active' : ''}" data-tab="reply">รายละเอียด &amp; ตอบกลับ (${replies.length})</button>
        <button type="button" class="detail-tab ${activeDetailTab === 'logs' ? 'active' : ''}" data-tab="logs">ประวัติอีเมล Resend (${logs.length})</button>
      </div>

      <div id="tabReplyPanel" ${activeDetailTab !== 'reply' ? 'hidden' : ''}>
        <div class="grid-2" style="gap:12px; margin-bottom:16px;">
          <div class="sub-service" style="padding:13px 15px; margin-bottom:0;">
            <div class="contact-item-label">อีเมลลูกค้า</div>
            <div style="font-weight:600; word-break:break-all;"><a href="mailto:${esc(d.email)}">${esc(d.email)}</a></div>
          </div>
          <div class="sub-service" style="padding:13px 15px; margin-bottom:0;">
            <div class="contact-item-label">เบอร์โทรศัพท์</div>
            <div style="font-weight:600;"><a href="tel:${esc(d.phone)}">${esc(d.phone)}</a></div>
          </div>
        </div>

        <div class="sub-service" style="margin-bottom:22px;">
          <div class="contact-item-label">หัวข้อที่สนใจ</div>
          <div style="font-weight:700; color:var(--text-primary); margin-bottom:10px;">${esc(d.topic)}</div>
          <div class="contact-item-label">ข้อความจากลูกค้า</div>
          <div style="white-space:pre-wrap; font-size:0.94rem; color:var(--text-secondary);">${esc(d.message)}</div>
        </div>

        <div style="padding-top:18px; border-top:1px solid var(--border-subtle); margin-bottom:22px;">
          <h3 style="margin:0 0 10px; font-size:1.02rem;">ส่งอีเมลตอบกลับลูกค้า (ผ่าน Resend)</h3>
          <div style="font-size:0.8rem; color:var(--text-muted); margin-bottom:8px;">เทมเพลตข้อความด่วน:</div>
          <div class="quick-templates">${templateButtons}</div>

          <div id="replyFeedback" class="form-alert" hidden></div>
          <form id="replyForm">
            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="replySender">ชื่อผู้ตอบกลับ</label>
                <input type="text" id="replySender" class="form-control" value="ทีมงาน HSC Aviation" maxlength="120" required />
              </div>
              <div class="form-group">
                <label class="form-label" for="replySubject">หัวข้ออีเมล</label>
                <input type="text" id="replySubject" class="form-control" value="Re: [${esc(d.ticket_code)}] ${esc(d.topic)} — HSC Aviation" maxlength="255" required />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="replyMessage">ข้อความตอบกลับถึง ${esc(d.email)} *</label>
              <textarea id="replyMessage" class="form-control" maxlength="10000" required placeholder="พิมพ์รายละเอียดคำตอบที่ต้องการแจ้งลูกค้า..."></textarea>
            </div>
            <button type="submit" id="replySubmitBtn" class="btn btn-primary">ส่งอีเมลตอบกลับลูกค้าผ่าน Resend</button>
          </form>
        </div>

        <div style="padding-top:16px; border-top:1px solid var(--border-subtle);">
          <h3 style="margin:0 0 8px; font-size:0.98rem;">ประวัติการตอบกลับ (${replies.length})</h3>
          <div class="reply-thread">${repliesHtml}</div>
        </div>
      </div>

      <div id="tabLogsPanel" ${activeDetailTab !== 'logs' ? 'hidden' : ''}>
        <div class="reply-thread">${logsHtml}</div>
      </div>
    `;

    pane.querySelectorAll('[data-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        activeDetailTab = tabBtn.getAttribute('data-tab');
        pane.querySelectorAll('[data-tab]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-tab') === activeDetailTab)
        );
        $('tabReplyPanel').hidden = activeDetailTab !== 'reply';
        $('tabLogsPanel').hidden = activeDetailTab !== 'logs';
      });
    });

    pane.querySelectorAll('[data-tpl-idx]').forEach((tplBtn) => {
      tplBtn.addEventListener('click', () => {
        const tpl = QUICK_TEMPLATES[Number(tplBtn.getAttribute('data-tpl-idx'))];
        const ta = $('replyMessage');
        if (tpl && ta) {
          ta.value = tpl.body(d);
          ta.focus();
          toast('เติมเทมเพลตข้อความเรียบร้อยแล้ว');
        }
      });
    });

    pane.querySelectorAll('[data-resend-reply]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const replyId = btn.getAttribute('data-resend-reply');
        btn.disabled = true;
        btn.textContent = 'กำลังส่งซ้ำ...';
        try {
          const r = await apiFetch(
            `/api/inquiries/${encodeURIComponent(inquiryId)}/replies/${encodeURIComponent(replyId)}/resend`,
            { method: 'POST' }
          );
          toast(r.message || 'ส่งอีเมลซ้ำเรียบร้อยแล้ว');
          await loadInquiries();
          await loadDetail(inquiryId, false);
        } catch (err) {
          if (err.status === 401) return forceLogout(err.message);
          toast(err.message);
          btn.disabled = false;
          btn.textContent = 'ส่งอีเมลซ้ำผ่าน Resend';
        }
      });
    });

    $('detailStatusSelect').addEventListener('change', async (e) => {
      const nextStatus = e.target.value;
      try {
        await apiFetch(`/api/inquiries/${encodeURIComponent(inquiryId)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        });
        toast(`อัปเดตสถานะเป็น "${STATUS_LABELS[nextStatus]}" แล้ว`);
        await loadInquiries();
      } catch (err) {
        if (err.status === 401) return forceLogout(err.message);
        toast('อัปเดตสถานะไม่สำเร็จ: ' + err.message);
      }
    });

    $('deleteInquiryBtn').addEventListener('click', async () => {
      if (!window.confirm(`ยืนยันการลบรายการ ${d.ticket_code} (${d.full_name}) ออกจากฐานข้อมูลอย่างถาวร?`)) return;
      try {
        await apiFetch(`/api/inquiries/${encodeURIComponent(inquiryId)}`, { method: 'DELETE' });
        detailCache.delete(inquiryId);
        selectedId = null;
        pane.innerHTML = '<p style="text-align:center; padding:32px; color:var(--text-muted);">ลบรายการเรียบร้อยแล้ว</p>';
        toast(`ลบรายการ ${d.ticket_code} เรียบร้อยแล้ว`);
        await loadInquiries();
      } catch (err) {
        if (err.status === 401) return forceLogout(err.message);
        toast('ลบรายการไม่สำเร็จ: ' + err.message);
      }
    });

    $('replyForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fb = $('replyFeedback');
      const btn = $('replySubmitBtn');
      btn.disabled = true;
      btn.textContent = 'กำลังส่งอีเมลผ่าน Resend...';
      fb.hidden = true;
      try {
        const replyRes = await apiFetch(
          `/api/inquiries/${encodeURIComponent(inquiryId)}/reply`,
          {
            method: 'POST',
            body: JSON.stringify({
              sender_name: $('replySender').value.trim(),
              subject: $('replySubject').value.trim(),
              reply_message: $('replyMessage').value.trim(),
            }),
          },
          { timeoutMs: 25000 }
        );
        toast(replyRes.message || 'ส่งอีเมลตอบกลับเรียบร้อยแล้ว');
        await loadInquiries();
        await loadDetail(inquiryId, false);
      } catch (err) {
        if (err.status === 401) return forceLogout(err.message);
        fb.hidden = false;
        fb.className = 'form-alert error';
        fb.textContent = err.message;
      } finally {
        btn.disabled = false;
        btn.textContent = 'ส่งอีเมลตอบกลับลูกค้าผ่าน Resend';
      }
    });
  }

  async function loadDetail(id, scrollIntoView) {
    if (detailAbort) detailAbort.abort();
    detailAbort = new AbortController();

    const key = String(id);
    const cached = detailCache.get(key);
    if (cached) renderDetailContent(cached);
    else $('detailPane').innerHTML = '<p class="prose-text">กำลังโหลดรายละเอียด...</p>';

    if (scrollIntoView) {
      $('detailPane').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    try {
      const res = await apiFetch(`/api/inquiries/${encodeURIComponent(key)}`, {}, { signal: detailAbort.signal });
      if (detailCache.size >= 30) detailCache.delete(detailCache.keys().next().value);
      detailCache.set(key, res.data);
      const draft = $('replyMessage')?.value.trim();
      if (!cached || !draft) renderDetailContent(res.data);
    } catch (err) {
      if (err.isAborted) return;
      if (err.status === 401) return forceLogout(err.message);
      if (!cached) $('detailPane').innerHTML = `<div class="form-alert error">${esc(err.message)}</div>`;
    }
  }

  // ==========================================================================
  // TAB 3: SECURITY & AUDIT
  // ==========================================================================
  async function loadSecurityAudit() {
    try {
      const res = await apiFetch('/api/analytics/security');
      const { system, botLogs, jsErrors, emailLogs } = res.data;

      $('secUptime').textContent = formatUptime(system.uptimeSeconds);
      $('secServerSub').textContent = 'Express + Brotli + Rate Limit';

      const dbInfo = system.database || {};
      $('secDbVal').textContent = dbInfo.connected ? `ออนไลน์ (${dbInfo.latencyMs || 0}ms)` : 'ไม่เชื่อมต่อ';
      $('secDbSub').textContent = `Circuit: ${dbInfo.circuit?.state || 'CLOSED'} · ${dbInfo.version || dbInfo.message || ''}`;

      const q = system.emailQueue || {};
      const providerLabel = (system.emailProvider || 'smtp').toUpperCase();
      $('secResendVal').textContent = system.resendConfigured
        ? `พร้อมส่งอีเมล (${providerLabel})`
        : 'ยังไม่ตั้งค่าระบบอีเมล';
      $('secResendSub').textContent = `Queue: ${q.queued || 0} · Completed: ${q.completed || 0} · Failed: ${q.failed || 0}`;

      $('secAuthVal').textContent = system.usingDefaultAdminKey ? 'ควรเปลี่ยนรหัสผ่าน' : 'ปลอดภัย';
      $('secAuthSub').textContent = system.usingDefaultAdminKey
        ? 'ADMIN_API_KEY ยังเป็นค่าเริ่มต้น'
        : 'Constant-time Auth + Brute-force Guard';

      // Email logs table
      const emailBody = $('secEmailLogsBody');
      emailBody.innerHTML = emailLogs.length
        ? emailLogs
            .map(
              (l) => `
            <tr>
              <td style="white-space:nowrap; font-size:0.8rem; color:var(--text-muted);">${formatDate(l.created_at)}</td>
              <td>${esc(EMAIL_TYPE_LABELS[l.email_type] || l.email_type)}</td>
              <td>${esc(l.recipient_email)}</td>
              <td style="max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(l.subject)}</td>
              <td><span class="badge-status ${esc(l.status)}">${esc(l.status)}</span></td>
              <td style="font-family:var(--font-mono); font-size:0.75rem; color:var(--text-muted);">${esc(l.resend_email_id || l.error_message || '-')}</td>
            </tr>`
            )
            .join('')
        : '<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-muted);">ยังไม่มีประวัติการส่งอีเมล</td></tr>';

      // Bot logs
      $('secBotLogsList').innerHTML = botLogs.length
        ? botLogs
            .map(
              (b) => `
            <div class="realtime-row">
              <div class="realtime-left">
                <div class="realtime-page"><span class="badge-status in_progress">${esc(b.reason)}</span> ${esc(b.page_path || '/')}</div>
                <div class="realtime-meta"><span>${esc((b.user_agent || 'Unknown UA').slice(0, 95))}</span></div>
              </div>
              <div class="realtime-time">${formatTimeAgo(b.created_at)}</div>
            </div>`
            )
            .join('')
        : '<div class="empty-state"><p>ยังไม่มี Bot ที่ถูกบล็อก</p></div>';

      // JS Errors
      $('secJsErrorsList').innerHTML = jsErrors.length
        ? jsErrors
            .map(
              (e) => `
            <div class="realtime-row">
              <div class="realtime-left">
                <div class="realtime-page" style="color:#DC2626;">${esc(e.message)}</div>
                <div class="realtime-meta"><span>หน้า: ${esc(e.page_path)}</span><span>อุปกรณ์: ${esc(e.device_type)}</span><span>${esc(e.source || '')}</span></div>
              </div>
              <div class="realtime-time">${formatTimeAgo(e.created_at)}</div>
            </div>`
            )
            .join('')
        : '<div class="empty-state"><p>0 JS Errors — ไม่พบข้อผิดพลาดฝั่งเบราว์เซอร์</p></div>';

      updateTimestampLabel();
    } catch (err) {
      if (err.status === 401) return forceLogout(err.message);
      toast('โหลดข้อมูล Security & Audit ไม่สำเร็จ: ' + err.message);
    }
  }

  // ==========================================================================
  // Main Tab Switching & Login Lifecycle
  // ==========================================================================
  function switchMainTab(tab) {
    activeMainTab = tab;
    document.querySelectorAll('[data-main-tab]').forEach((btn) => {
      const isAct = btn.getAttribute('data-main-tab') === tab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });

    $('panelAnalytics').hidden = tab !== 'analytics';
    $('panelInquiries').hidden = tab !== 'inquiries';
    $('panelSecurity').hidden = tab !== 'security';

    if (tab === 'analytics') loadAnalytics();
    else if (tab === 'inquiries') loadInquiries();
    else if (tab === 'security') loadSecurityAudit();
  }

  async function loginWithEmailPassword(email, password) {
    $('loginError').hidden = true;
    $('loginSubmitBtn').disabled = true;
    $('loginSubmitBtn').textContent = 'กำลังเข้าสู่ระบบ...';

    try {
      const res = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.token) {
        throw new Error(data.error || 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
      }

      adminKey = data.token;
      sessionStorage.setItem(SESSION_KEY, adminKey);
      showLoggedIn(true, data.admin);
      syncExcludeDeviceButton();
      syncLiveButtons();
      await Promise.all([loadAnalytics({ fresh: true }), loadInquiries()]);
      startLivePolling();
      toast('เข้าสู่ระบบ HSC Admin Dashboard เรียบร้อยแล้ว');
    } catch (err) {
      adminKey = '';
      sessionStorage.removeItem(SESSION_KEY);
      showLoggedIn(false);
      $('loginError').hidden = false;
      $('loginError').textContent =
        err.name === 'TypeError'
          ? 'ไม่สามารถเชื่อมต่อ Backend ได้ กรุณารันเซิร์ฟเวอร์ (cd backend && npm start)'
          : err.message;
    } finally {
      $('loginSubmitBtn').disabled = false;
      $('loginSubmitBtn').textContent = 'เข้าสู่ระบบหลังบ้าน';
    }
  }

  async function restoreSession(token) {
    adminKey = token;
    try {
      const me = await apiFetch('/api/auth/me');
      showLoggedIn(true, me.admin);
      syncExcludeDeviceButton();
      syncLiveButtons();
      await Promise.all([loadAnalytics({ fresh: true }), loadInquiries()]);
      startLivePolling();
    } catch {
      adminKey = '';
      sessionStorage.removeItem(SESSION_KEY);
      showLoggedIn(false);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.addEventListener('click', hideTooltip);
    checkLoginHealth();

    $('toggleKeyVisibility')?.addEventListener('click', () => {
      const inp = $('adminPasswordInput');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    $('adminLoginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const email = $('adminEmailInput').value.trim();
      const password = $('adminPasswordInput').value;
      loginWithEmailPassword(email, password);
    });

    $('adminLogoutBtn').addEventListener('click', () => {
      forceLogout();
      $('adminPasswordInput').value = '';
      toast('ออกจากระบบเรียบร้อยแล้ว');
    });

    // Main Tabs
    document.querySelectorAll('[data-main-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchMainTab(btn.getAttribute('data-main-tab')));
    });

    // Global Refresh
    $('globalRefreshBtn').addEventListener('click', () => {
      if (activeMainTab === 'analytics') loadAnalytics({ fresh: true });
      else if (activeMainTab === 'inquiries') {
        loadInquiries();
        if (selectedId) loadDetail(selectedId, false);
      } else loadSecurityAudit();
      toast('รีเฟรชข้อมูลล่าสุดแล้ว');
    });

    // Analytics Toolbar Controls
    $('excludeDeviceBtn').addEventListener('click', () => {
      const next = localStorage.getItem(EXCLUDE_DEVICE_KEY) === '1' ? '0' : '1';
      localStorage.setItem(EXCLUDE_DEVICE_KEY, next);
      syncExcludeDeviceButton();
      toast(next === '1' ? 'เปิดโหมดไม่นับการเข้าชมจากเครื่องนี้แล้ว' : 'ปิดโหมดไม่นับเครื่องนี้แล้ว');
    });

    $('exportCsvBtn').addEventListener('click', () => downloadExport('csv'));
    $('exportJsonBtn').addEventListener('click', () => downloadExport('json'));

    $('toggleLiveBtn').addEventListener('click', () => {
      liveEnabled = !liveEnabled;
      syncLiveButtons();
      if (liveEnabled) {
        startLivePolling();
        toast('เปิดอัปเดตอัตโนมัติทุก 10 วินาที');
      } else {
        stopLivePolling();
        toast('หยุดอัปเดตอัตโนมัติชั่วคราว');
      }
    });

    // Range Segmented Buttons
    $('rangeSegGroup').querySelectorAll('[data-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rangeKey = btn.getAttribute('data-range');
        customFrom = '';
        customTo = '';
        $('rangeSegGroup').querySelectorAll('[data-range]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        loadAnalytics({ fresh: true });
      });
    });

    // Custom Date Range
    $('applyDateRangeBtn').addEventListener('click', () => {
      const f = $('dateFromInput').value;
      const t = $('dateToInput').value;
      if (!f || !t || f > t) {
        toast('กรุณาเลือกช่วงวันที่เริ่มต้นและสิ้นสุดให้ถูกต้อง');
        return;
      }
      customFrom = f;
      customTo = t;
      $('rangeSegGroup').querySelectorAll('[data-range]').forEach((b) => b.classList.remove('active'));
      loadAnalytics({ fresh: true });
    });

    // Device Filter
    $('deviceSegGroup').querySelectorAll('[data-device]').forEach((btn) => {
      btn.addEventListener('click', () => {
        deviceFilter = btn.getAttribute('data-device');
        $('deviceSegGroup').querySelectorAll('[data-device]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        loadAnalytics({ fresh: true });
      });
    });

    // Chart Metric Switcher
    $('chartMetricGroup').querySelectorAll('[data-chart-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chartMetric = btn.getAttribute('data-chart-metric');
        $('chartMetricGroup').querySelectorAll('[data-chart-metric]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (latestAnalytics) {
          renderVisitorsChart(latestAnalytics.visitorsOverTime, latestAnalytics.filter.granularity);
        }
      });
    });

    // Inquiries Filters
    let searchTimer = null;
    $('adminSearch').addEventListener('input', () => {
      currentPage = 1;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadInquiries, 260);
    });

    $('adminStatusFilters').querySelectorAll('[data-status]').forEach((btn) => {
      btn.addEventListener('click', () => setStatusFilter(btn.getAttribute('data-status')));
    });

    $('adminKpiGrid').querySelectorAll('[data-kpi-status]').forEach((btn) => {
      btn.addEventListener('click', () => setStatusFilter(btn.getAttribute('data-kpi-status')));
    });

    if (adminKey) {
      restoreSession(adminKey);
    }
  });
})();
