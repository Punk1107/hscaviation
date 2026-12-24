/* ==========================================================================
   HSC Aviation — Main Client Script
   Theme Toggle, Slide-Over Drawer, Scroll Progress, Back-to-Top,
   Smart Course/Topic Pre-fill, Filterable Lists & API Contact Form
   ========================================================================== */

(function () {
  const STORAGE_KEY = 'hsc-aviation-theme';
  const root = document.documentElement;

  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    const buttons = document.querySelectorAll('[data-theme-toggle]');
    buttons.forEach((btn) => {
      const label = btn.querySelector('.theme-label');
      const isDark = theme === 'dark';
      btn.setAttribute('aria-pressed', String(isDark));
      btn.setAttribute('aria-label', isDark ? 'สลับเป็นโหมดสว่าง (Light Mode)' : 'สลับเป็นโหมดมืด (Dark Mode)');
      if (label) {
        label.textContent = isDark ? 'Light' : 'Dark';
      }
    });
  }

  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEY);
    // Light mode is strictly default across all pages unless user explicitly chooses dark
    const initial = saved === 'dark' ? 'dark' : 'light';
    applyTheme(initial);

    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        localStorage.setItem(STORAGE_KEY, next);
        applyTheme(next);
      });
    });
  }

  function initScrollProgressAndTop() {
    // Scroll Progress Bar
    let bar = document.querySelector('.scroll-progress');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'scroll-progress';
      bar.setAttribute('aria-hidden', 'true');
      document.body.prepend(bar);
    }

    // Back to Top Button
    let topBtn = document.querySelector('.back-to-top');
    if (!topBtn) {
      topBtn = document.createElement('button');
      topBtn.type = 'button';
      topBtn.className = 'back-to-top';
      topBtn.setAttribute('aria-label', 'กลับขึ้นด้านบน');
      topBtn.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>';
      topBtn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      document.body.appendChild(topBtn);
    }

    const header = document.querySelector('.site-header');
    let scrollTicking = false;
    const updateScrollUi = () => {
      scrollTicking = false;
      const y = window.scrollY || 0;
      if (header) header.classList.toggle('scrolled', y > 12);
      topBtn.classList.toggle('show', y > 420);

      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const pct = docHeight > 0 ? Math.min(100, Math.max(0, (y / docHeight) * 100)) : 0;
      bar.style.width = `${pct}%`;
    };

    const onScroll = () => {
      if (!scrollTicking) {
        scrollTicking = true;
        window.requestAnimationFrame(updateScrollUi);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    updateScrollUi();
  }

  function initMobileMenu() {
    const btn = document.getElementById('mobileMenuBtn');
    const drawer = document.getElementById('mobileDrawer');
    if (!btn || !drawer) return;

    const iconMenu =
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>';
    const iconClose =
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

    if (!drawer.querySelector('.mobile-drawer-label')) {
      const label = document.createElement('div');
      label.className = 'mobile-drawer-label';
      label.textContent = 'เมนูนำทาง';
      drawer.prepend(label);
    }

    const drawerFooter = drawer.querySelector('.mobile-drawer-footer');
    if (drawerFooter && !drawer.querySelector('.mobile-drawer-cta') && !/admin\.html/i.test(window.location.pathname)) {
      const ctaWrap = document.createElement('div');
      ctaWrap.className = 'mobile-drawer-cta';
      ctaWrap.innerHTML =
        '<a href="tel:0827961799" class="btn btn-amber">โทรด่วน</a><a href="contact.html" class="btn btn-primary">ติดต่อเรา</a>';
      drawer.insertBefore(ctaWrap, drawerFooter);
    }

    let backdrop = document.getElementById('drawerBackdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'drawerBackdrop';
      backdrop.className = 'drawer-backdrop';
      document.body.appendChild(backdrop);
    }

    function setOpen(open) {
      drawer.classList.toggle('open', open);
      backdrop.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? 'ปิดเมนูนำทาง' : 'เปิดเมนูนำทาง');
      btn.innerHTML = open ? iconClose : iconMenu;
      document.body.style.overflow = open ? 'hidden' : '';
    }

    btn.addEventListener('click', () => {
      setOpen(!drawer.classList.contains('open'));
    });

    backdrop.addEventListener('click', () => setOpen(false));

    drawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => setOpen(false));
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawer.classList.contains('open')) {
        setOpen(false);
        btn.focus();
      }
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth > 1140 && drawer.classList.contains('open')) {
        setOpen(false);
      }
    });
  }

  function initScrollReveal() {
    const items = document.querySelectorAll('.reveal');
    if (!items.length) return;
    if (!('IntersectionObserver' in window)) {
      items.forEach((el) => el.classList.add('visible'));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.01, rootMargin: '0px 0px 40px 0px' }
    );
    items.forEach((el) => observer.observe(el));
  }

  function initSideNavSpy() {
    const links = document.querySelectorAll('.side-nav-link[href^="#"]');
    if (!links.length) return;
    const navList = document.querySelector('.side-nav-list');
    const sections = Array.from(links)
      .map((a) => document.querySelector(a.getAttribute('href')))
      .filter(Boolean);

    let lastActiveId = null;
    let spyTicking = false;
    const runSpy = () => {
      spyTicking = false;
      let currentId = sections[0]?.id;
      const offset = 180;
      sections.forEach((sec) => {
        if (sec.getBoundingClientRect().top <= offset) {
          currentId = sec.id;
        }
      });
      if (currentId === lastActiveId) return;
      lastActiveId = currentId;

      links.forEach((a) => {
        const active = a.getAttribute('href') === `#${currentId}`;
        a.classList.toggle('active', active);
        if (active && navList && window.innerWidth <= 1140) {
          const targetLeft = Math.max(0, a.offsetLeft - (navList.clientWidth - a.offsetWidth) / 2);
          navList.scrollTo({ left: targetLeft, behavior: 'smooth' });
        }
      });
    };

    const onScroll = () => {
      if (!spyTicking) {
        spyTicking = true;
        window.requestAnimationFrame(runSpy);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    runSpy();
  }

  function initFilterableList() {
    const searchInput = document.querySelector('[data-filter-search]');
    const pills = document.querySelectorAll('[data-filter-cat]');
    const items = document.querySelectorAll('[data-item-cat]');
    const counter = document.querySelector('[data-filter-count]');
    if (!items.length) return;

    const listParent = items[0].parentElement;
    let emptyBox = document.getElementById('filterEmptyState');
    if (!emptyBox && listParent) {
      emptyBox = document.createElement('div');
      emptyBox.id = 'filterEmptyState';
      emptyBox.className = 'empty-state';
      emptyBox.hidden = true;
      emptyBox.innerHTML =
        '<p>ไม่พบรายการที่ตรงกับคำค้นหาของคุณ</p><button type="button" class="btn btn-secondary btn-sm" id="resetFilterBtn">ล้างคำค้นหาและดูทั้งหมด</button>';
      listParent.insertAdjacentElement('afterend', emptyBox);
    }

    let activeCat = 'all';

    function resetAll() {
      if (searchInput) searchInput.value = '';
      activeCat = 'all';
      pills.forEach((p) => p.classList.toggle('active', p.getAttribute('data-filter-cat') === 'all'));
      update();
    }

    if (emptyBox) {
      const resetBtn = emptyBox.querySelector('#resetFilterBtn');
      if (resetBtn) resetBtn.addEventListener('click', resetAll);
    }

    function update() {
      const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
      let shown = 0;
      items.forEach((el) => {
        const cat = el.getAttribute('data-item-cat') || '';
        const text = (el.textContent || '').toLowerCase();
        const catMatch = activeCat === 'all' || cat === activeCat;
        const textMatch = !q || text.includes(q);
        const visible = catMatch && textMatch;
        el.style.display = visible ? '' : 'none';
        if (visible) shown += 1;
      });
      if (counter) {
        counter.textContent = `แสดง ${shown} จากทั้งหมด ${items.length} รายการ`;
      }
      if (emptyBox) {
        emptyBox.hidden = shown > 0;
      }
    }

    if (searchInput) {
      searchInput.addEventListener('input', update);
    }

    pills.forEach((pill) => {
      pill.addEventListener('click', () => {
        pills.forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        activeCat = pill.getAttribute('data-filter-cat') || 'all';
        update();
      });
    });

    update();
  }

  function initCourseQuickInquiryLinks() {
    const courseCards = document.querySelectorAll('.course-card');
    if (!courseCards.length) return;

    courseCards.forEach((card) => {
      const titleEl = card.querySelector('.course-title');
      const catEl = card.querySelector('.course-cat');
      if (!titleEl || !catEl || card.querySelector('.course-inquire-link')) return;

      const courseName = titleEl.textContent.trim();
      const row = document.createElement('div');
      row.className = 'course-meta-row';
      catEl.parentNode.insertBefore(row, catEl);
      row.appendChild(catEl);

      const link = document.createElement('a');
      link.className = 'course-inquire-link';
      link.href = `contact.html?course=${encodeURIComponent(courseName)}#contactForm`;
      link.textContent = 'สอบถามหลักสูตรนี้ →';
      row.appendChild(link);
    });
  }

  function showToast(message) {
    let toast = document.getElementById('hscToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'hscToast';
      toast.className = 'toast';
      toast.setAttribute('role', 'status');
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(window.__hscToastTimer);
    window.__hscToastTimer = setTimeout(() => {
      toast.classList.remove('show');
    }, 3400);
  }
  window.hscShowToast = showToast;

  function initCopyButtons() {
    document.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const text = btn.getAttribute('data-copy');
        try {
          await navigator.clipboard.writeText(text);
          showToast('คัดลอกข้อมูลเรียบร้อยแล้ว');
        } catch {
          showToast(text);
        }
      });
    });
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getApiBase() {
    if (window.HSC_API_BASE) return window.HSC_API_BASE.replace(/\/$/, '');
    if (window.location.protocol === 'file:') return 'http://localhost:3000';
    return window.location.origin;
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function setFormFeedback(el, type, htmlMessage) {
    if (!el) return;
    el.hidden = false;
    el.className = `form-alert ${type}`;
    el.innerHTML = htmlMessage;
  }

  function initContactForm() {
    const form = document.getElementById('contactForm');
    if (!form) return;
    const feedback = document.getElementById('formFeedback');
    const submitBtn = document.getElementById('cfSubmitBtn');
    const btnText = submitBtn ? submitBtn.querySelector('span') : null;
    const FIELD_IDS = {
      full_name: 'cfName',
      organization: 'cfOrg',
      email: 'cfEmail',
      phone: 'cfPhone',
      topic: 'cfTopic',
      message: 'cfMessage',
    };
    const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const PHONE_REGEX = /^[0-9+\-().\s]{6,50}$/;

    // Topic Quick-Select Pills + Editable Input sync
    const topicInput = form.querySelector('#cfTopic');
    const topicPills = Array.from(form.querySelectorAll('#topicPillGroup [data-topic-value]'));
    const msgInput = form.querySelector('#cfMessage');

    function selectTopicPill(targetValue) {
      if (topicInput) topicInput.value = targetValue;
      topicPills.forEach((pill) => {
        const isMatch = pill.getAttribute('data-topic-value') === targetValue;
        pill.classList.toggle('active', isMatch);
        pill.setAttribute('aria-pressed', String(isMatch));
      });
    }

    topicPills.forEach((pill) => {
      pill.addEventListener('click', () => {
        selectTopicPill(pill.getAttribute('data-topic-value') || '');
        if (topicInput) {
          topicInput.dispatchEvent(new Event('input', { bubbles: true }));
          topicInput.focus();
        }
      });
    });

    if (topicInput) {
      topicInput.addEventListener('input', () => {
        const cur = topicInput.value.trim();
        topicPills.forEach((pill) => {
          const isMatch = pill.getAttribute('data-topic-value') === cur;
          pill.classList.toggle('active', isMatch);
          pill.setAttribute('aria-pressed', String(isMatch));
        });
      });
    }

    // Pre-fill from URL query parameters (?course=... or ?topic=...)
    const params = new URLSearchParams(window.location.search);
    const courseParam = params.get('course');
    const topicParam = params.get('topic');

    if (courseParam && topicInput && msgInput) {
      selectTopicPill('ขอใบเสนอราคาหลักสูตรฝึกอบรม In-house / Tailor-Made');
      topicInput.value = `สอบถามหลักสูตรฝึกอบรม: ${courseParam}`;
      if (!msgInput.value.trim()) {
        msgInput.value = `สนใจสอบถามรายละเอียดและตารางอบรมหลักสูตร: ${courseParam}\nรูปแบบที่สนใจ (Public / In-house / Tailor-Made): \nจำนวนผู้เข้าอบรมโดยประมาณ: `;
      }
    } else if (topicParam && topicInput) {
      const matchedPill = topicPills.find((p) =>
        (p.getAttribute('data-topic-value') || '').toLowerCase().includes(topicParam.toLowerCase())
      );
      if (matchedPill) {
        selectTopicPill(matchedPill.getAttribute('data-topic-value'));
      } else {
        selectTopicPill(topicParam);
      }
    }

    function createIdempotencyKey() {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return `hsc-${window.crypto.randomUUID()}`;
      }
      return `hsc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }

    let isSubmitting = false;
    let currentIdemKey = createIdempotencyKey();

    // Regenerate idempotency key whenever the user edits form contents
    form.addEventListener('input', () => {
      currentIdemKey = createIdempotencyKey();
    });

    async function postInquiryWithRetry(payload, idemKey) {
      let lastErr = null;
      for (let attempt = 0; attempt <= 1; attempt++) {
        try {
          const res = await fetchWithTimeout(
            `${getApiBase()}/api/inquiries`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Idempotency-Key': idemKey,
              },
              body: JSON.stringify(payload),
            },
            15000
          );
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok) return data;

          const err = new Error(data.error || 'ไม่สามารถส่งข้อความได้ กรุณาลองใหม่อีกครั้ง');
          err.status = res.status;
          err.field = data.field || null;
          // Retry once ONLY on transient 502/503/504 errors (safe because X-Idempotency-Key deduplicates!)
          if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
            lastErr = err;
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          throw err;
        } catch (err) {
          lastErr = err;
          if (err.name === 'TypeError' && attempt === 0 && navigator.onLine !== false) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          throw err;
        }
      }
      throw lastErr;
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isSubmitting) return;

      if (navigator.onLine === false) {
        setFormFeedback(
          feedback,
          'error',
          '<strong>อุปกรณ์ของคุณไม่ได้เชื่อมต่ออินเทอร์เน็ต</strong> กรุณาตรวจสอบสัญญาณแล้วลองส่งใหม่อีกครั้ง'
        );
        return;
      }

      const payload = {
        full_name: form.querySelector('#cfName')?.value.trim() || '',
        organization: form.querySelector('#cfOrg')?.value.trim() || '',
        email: form.querySelector('#cfEmail')?.value.trim().toLowerCase() || '',
        phone: form.querySelector('#cfPhone')?.value.trim() || '',
        topic: form.querySelector('#cfTopic')?.value.trim() || '',
        message: form.querySelector('#cfMessage')?.value.trim() || '',
        website_hp: form.querySelector('#cfWebsiteHp')?.value || '',
      };

      // Client-side validation aligned 1-to-1 with backend schema
      let clientErr = null;
      let errField = null;
      if (payload.full_name.length < 2) {
        clientErr = 'กรุณาระบุชื่อ-นามสกุลผู้ติดต่อ (อย่างน้อย 2 ตัวอักษร)';
        errField = 'full_name';
      } else if (!EMAIL_REGEX.test(payload.email)) {
        clientErr = 'กรุณาระบุอีเมลที่ถูกต้องเพื่อให้ทีมงานติดต่อกลับได้';
        errField = 'email';
      } else if (!PHONE_REGEX.test(payload.phone)) {
        clientErr = 'กรุณาระบุเบอร์โทรศัพท์ที่ถูกต้อง (เช่น 082-7961799)';
        errField = 'phone';
      } else if (payload.message.length < 5) {
        clientErr = 'กรุณาระบุรายละเอียดที่ต้องการสอบถามอย่างน้อย 5 ตัวอักษร';
        errField = 'message';
      }

      if (clientErr) {
        setFormFeedback(feedback, 'error', `<strong>กรุณาตรวจสอบข้อมูล:</strong> ${escapeHtml(clientErr)}`);
        const focusEl = errField ? document.getElementById(FIELD_IDS[errField]) : null;
        if (focusEl) focusEl.focus();
        return;
      }

      isSubmitting = true;
      if (submitBtn) submitBtn.disabled = true;
      if (btnText) btnText.textContent = 'กำลังบันทึกและส่งข้อมูล...';
      if (feedback) feedback.hidden = true;

      try {
        const data = await postInquiryWithRetry(payload, currentIdemKey);

        const ticket = escapeHtml(data.data?.ticket_code || '');
        const emailStatus = data.data?.customer_email_status;
        const emailNote =
          emailStatus === 'sent'
            ? `ระบบได้ส่งอีเมลยืนยันไปยัง <strong>${escapeHtml(payload.email)}</strong> แล้ว ทีมงานจะติดต่อกลับโดยเร็วที่สุด`
            : emailStatus === 'queued'
            ? `ระบบกำลังจัดส่งอีเมลยืนยันไปยัง <strong>${escapeHtml(payload.email)}</strong> ทีมงานจะติดต่อกลับโดยเร็วที่สุด`
            : `ระบบได้บันทึกข้อมูลของท่านลงฐานข้อมูลเรียบร้อยแล้ว ทีมงานจะติดต่อกลับโดยเร็วที่สุด`;

        setFormFeedback(
          feedback,
          'success',
          `<strong>ส่งข้อความเรียบร้อยแล้ว</strong> (รหัสอ้างอิง: <code>${ticket}</code>)<br />${emailNote}`
        );
        form.reset();
        if (typeof window.hscTrackAction === 'function') {
          window.hscTrackAction('contact_submit', payload.topic || 'Contact Form');
        }
        if (topicPills.length) {
          selectTopicPill(topicPills[0].getAttribute('data-topic-value') || '');
        }
        currentIdemKey = createIdempotencyKey();
        showToast(`บันทึกข้อมูลเรียบร้อยแล้ว (${data.data?.ticket_code || ''})`);
      } catch (err) {
        const isTimeout = err.name === 'AbortError';
        const isNetwork = err.name === 'TypeError' || /Failed to fetch/i.test(err.message);
        if (isTimeout) {
          setFormFeedback(
            feedback,
            'error',
            '<strong>การเชื่อมต่อใช้เวลานานเกินกำหนด</strong> กรุณาลองส่งใหม่อีกครั้ง (ระบบป้องกันการส่งข้อมูลซ้ำให้อัตโนมัติ) หรือโทร 082-7961799'
          );
        } else if (isNetwork) {
          setFormFeedback(
            feedback,
            'error',
            '<strong>ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์หลังบ้านได้</strong> กรุณารัน Backend (<code>cd backend &amp;&amp; npm start</code>) หรือติดต่อโดยตรงที่ <a href="mailto:hscaviation@gmail.com">hscaviation@gmail.com</a> / โทร 082-7961799'
          );
        } else {
          setFormFeedback(feedback, 'error', `<strong>เกิดข้อผิดพลาด:</strong> ${escapeHtml(err.message)}`);
          if (err.field && FIELD_IDS[err.field]) {
            const focusEl = document.getElementById(FIELD_IDS[err.field]);
            if (focusEl) focusEl.focus();
          }
        }
      } finally {
        isSubmitting = false;
        if (submitBtn) submitBtn.disabled = false;
        if (btnText) btnText.textContent = 'ส่งข้อความติดต่อทีมงาน';
      }
    });
  }

  function initFirstPartyAnalytics() {
    // Skip admin console & skip when "ไม่นับเครื่องนี้" is turned ON
    const pathLower = (window.location.pathname || '/').toLowerCase();
    if (pathLower.includes('admin')) return;
    if (localStorage.getItem('hsc-analytics-exclude') === '1') return;

    function genId(prefix) {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return `${prefix}-${window.crypto.randomUUID()}`;
      }
      return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }

    // Anonymous first-party visitor ID (no PII, PDPA compliant)
    let visitorId = localStorage.getItem('hsc-visitor-id');
    const isReturning = Boolean(visitorId);
    if (!visitorId) {
      visitorId = genId('v');
      localStorage.setItem('hsc-visitor-id', visitorId);
    }

    // Rolling 30-min session ID
    const now = Date.now();
    const lastActive = Number(sessionStorage.getItem('hsc-session-ts') || 0);
    let sessionId = sessionStorage.getItem('hsc-session-id');
    if (!sessionId || now - lastActive > 30 * 60 * 1000) {
      sessionId = genId('s');
      sessionStorage.setItem('hsc-session-id', sessionId);
    }
    sessionStorage.setItem('hsc-session-ts', String(now));

    const eventId = genId('e');
    const collectUrl = `${getApiBase()}/api/analytics/collect`;
    const fileName = pathLower.split('/').pop() || '';
    const pagePath = !fileName || fileName === 'index.html' ? '/' : `/${fileName}`;

    function sendPayload(payload, useBeacon) {
      try {
        const body = JSON.stringify(payload);
        if (useBeacon && navigator.sendBeacon) {
          const blob = new Blob([body], { type: 'application/json' });
          navigator.sendBeacon(collectUrl, blob);
          return;
        }
        fetch(collectUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Never disrupt user experience
      }
    }

    function sendPageview() {
      let loadTimeMs = 0;
      try {
        const nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
        if (nav && nav.loadEventEnd > 0) {
          loadTimeMs = Math.round(nav.loadEventEnd - nav.startTime);
        } else if (performance.timing && performance.timing.loadEventEnd > 0) {
          loadTimeMs = Math.round(performance.timing.loadEventEnd - performance.timing.navigationStart);
        }
      } catch {}

      const urlParams = new URLSearchParams(window.location.search || '');
      const utmSource = urlParams.get('utm_source') || sessionStorage.getItem('hsc-utm-source') || '';
      const utmMedium = urlParams.get('utm_medium') || sessionStorage.getItem('hsc-utm-medium') || '';
      const utmCampaign = urlParams.get('utm_campaign') || sessionStorage.getItem('hsc-utm-campaign') || '';
      if (utmSource) sessionStorage.setItem('hsc-utm-source', utmSource);
      if (utmMedium) sessionStorage.setItem('hsc-utm-medium', utmMedium);
      if (utmCampaign) sessionStorage.setItem('hsc-utm-campaign', utmCampaign);

      sendPayload(
        {
          type: 'pageview',
          event_id: eventId,
          visitor_id: visitorId,
          session_id: sessionId,
          is_returning: isReturning,
          page_path: pagePath,
          page_title: document.title || pagePath,
          referrer: document.referrer || '',
          viewport_width: window.innerWidth || 0,
          load_time_ms: loadTimeMs,
          utm_source: utmSource,
          utm_medium: utmMedium,
          utm_campaign: utmCampaign,
          webdriver: Boolean(navigator.webdriver),
        },
        false
      );
    }

    function trackAction(actionType, actionLabel) {
      sendPayload(
        {
          type: 'action',
          visitor_id: visitorId,
          session_id: sessionId,
          action_type: actionType,
          action_label: String(actionLabel || '').slice(0, 255),
          page_path: pagePath,
        },
        true
      );
    }
    window.hscTrackAction = trackAction;

    // Auto-track lead & course interest clicks (tel, mailto, Facebook, LinkedIn, copy, course inquiry)
    document.addEventListener('click', (e) => {
      const target = e.target && e.target.closest ? e.target.closest('a, button, .course-card') : null;
      if (!target) return;

      if (target.matches('.course-inquire-link')) {
        const card = target.closest('.course-card');
        const title = card?.querySelector('.course-title')?.textContent?.trim() || 'Course Inquiry';
        trackAction('course_view', title);
        return;
      }
      if (target.matches('.course-card')) {
        const title = target.querySelector('.course-title')?.textContent?.trim() || 'Course View';
        trackAction('course_view', title);
        return;
      }
      if (target.matches('[data-copy]')) {
        trackAction('copy_action', target.getAttribute('data-copy') || 'copy');
        return;
      }
      if (target.tagName === 'A') {
        const href = (target.getAttribute('href') || '').trim();
        if (href.startsWith('tel:')) {
          trackAction('phone_click', href.replace('tel:', ''));
        } else if (href.startsWith('mailto:')) {
          trackAction('email_click', href.replace('mailto:', ''));
        } else if (/facebook\.com/i.test(href)) {
          trackAction('social_click', 'Facebook');
        } else if (/linkedin\.com/i.test(href)) {
          trackAction('social_click', 'LinkedIn');
        }
      }
    });

    if (document.readyState === 'complete') {
      setTimeout(sendPageview, 60);
    } else {
      window.addEventListener('load', () => setTimeout(sendPageview, 80), { once: true });
    }

    // Track max scroll depth & active dwell time
    const enteredAt = Date.now();
    let maxScroll = 0;
    let lastSentDwell = 0;
    let lastSentScroll = 0;

    function measureScroll() {
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      if (scrollable <= 0) {
        maxScroll = 100;
        return;
      }
      const pct = Math.min(100, Math.max(0, Math.round(((window.scrollY || 0) / scrollable) * 100)));
      if (pct > maxScroll) maxScroll = pct;
    }

    let scrollCheckTick = false;
    window.addEventListener(
      'scroll',
      () => {
        if (!scrollCheckTick) {
          scrollCheckTick = true;
          window.requestAnimationFrame(() => {
            scrollCheckTick = false;
            measureScroll();
          });
        }
      },
      { passive: true }
    );
    measureScroll();

    function flushEngagement(useBeacon) {
      const dwell = Math.max(1, Math.round((Date.now() - enteredAt) / 1000));
      sessionStorage.setItem('hsc-session-ts', String(Date.now()));
      if (dwell <= lastSentDwell && maxScroll <= lastSentScroll) return;
      lastSentDwell = dwell;
      lastSentScroll = maxScroll;
      sendPayload(
        {
          type: 'engage',
          event_id: eventId,
          page_path: pagePath,
          dwell_seconds: dwell,
          scroll_depth: maxScroll,
        },
        useBeacon
      );
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushEngagement(true);
    });
    window.addEventListener('pagehide', () => flushEngagement(true));

    // RUM Client JS Error reporting (max 3 per page load)
    let reportedErrors = 0;
    window.addEventListener('error', (evt) => {
      if (reportedErrors >= 3) return;
      reportedErrors += 1;
      sendPayload(
        {
          type: 'js_error',
          page_path: pagePath,
          message: evt.message || 'Script error',
          source: evt.filename ? `${evt.filename}:${evt.lineno || 0}` : '',
          viewport_width: window.innerWidth || 0,
        },
        false
      );
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (window.location.protocol === 'file:') {
      document.querySelectorAll('a[href="/"]').forEach((a) => a.setAttribute('href', 'index.html'));
    }
    initTheme();
    initScrollProgressAndTop();
    initMobileMenu();
    initScrollReveal();
    initSideNavSpy();
    initCourseQuickInquiryLinks();
    initFilterableList();
    initCopyButtons();
    initContactForm();
    initFirstPartyAnalytics();
  });
})();
